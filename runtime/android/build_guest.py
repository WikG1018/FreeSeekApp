"""Build the offline execution component. Every distributed input is pinned by SHA-256.

--update-lock is an explicit maintainer operation. Normal builds consume the checked-in
lock and do not consult a moving package index. No host interpreter runs guest scripts.
"""
import argparse
import gzip
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import tarfile
import time
from concurrent.futures import ThreadPoolExecutor
import requests

HERE = Path(__file__).resolve().parent
BASE = "https://dl-cdn.alpinelinux.org/alpine/v3.22"
V86 = "0.5.494"
BIOS_REF = "3d290f2fcdde31e41a70374fc87fc6ba19bc6849"
ROOTS = ["py3-installer", "busybox", "musl", "nodejs", "npm", "python3", "py3-pip",
         "ca-certificates-bundle", "libstdc++", "font-wqy-zenhei", "linux-virt", "busybox-static"]


def download(url, dest, expected=None, alternatives=()):
    if dest.is_file() and dest.stat().st_size and (expected is None or hash_file(dest) == expected):
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    temp = dest.with_suffix(dest.suffix + ".part")
    for attempt in range(3):
        for address in (url, *alternatives):
            try:
                with requests.get(address, headers={"Accept": "application/octet-stream"}, stream=True,
                                  timeout=(8, 55)) as response:
                    response.raise_for_status()
                    with temp.open("wb") as out:
                        for chunk in response.iter_content(256 * 1024):
                            out.write(chunk)
                if expected and hash_file(temp) != expected:
                    raise ValueError("SHA-256 mismatch for " + dest.name)
                temp.replace(dest)
                return dest
            except (requests.RequestException, OSError, ValueError) as error:
                last = error
        time.sleep(attempt + 1)
    raise RuntimeError(dest.name + ": " + str(last))


def hash_file(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def index_records(group, cache):
    path = download(f"{BASE}/{group}/x86/APKINDEX.tar.gz", cache / (group + "-index.tgz"))
    with tarfile.open(path, ignore_zeros=True) as archive:
        contents = archive.extractfile("APKINDEX").read().decode()
    for block in contents.strip().split("\n\n"):
        item = dict(line.split(":", 1) for line in block.splitlines() if ":" in line)
        item["group"] = group
        yield item


def resolve(cache):
    pkgs, provides = {}, {}
    for group in ("main", "community"):
        for p in index_records(group, cache):
            pkgs[p["P"]] = p
            for alias in p.get("p", "").split():
                provides.setdefault(alias.split("=")[0], p["P"])
    providers = {"/bin/sh": "busybox", "cmd:sh": "busybox"}
    needed, todo = {}, list(ROOTS)
    while todo:
        dep = re.split(r"[<>=~]", todo.pop(), maxsplit=1)[0]
        if not dep or dep.startswith("!"):
            continue
        name = providers.get(dep) or (dep if dep in pkgs else provides.get(dep))
        if name in needed:
            continue
        if not name:
            raise ValueError("Missing Alpine dependency: " + dep)
        p = pkgs[name]
        filename = f"{name}-{p['V']}.apk"
        needed[name] = {"name": filename, "url": f"{BASE}/{p['group']}/x86/{filename}", "license": p["L"],
                        "source": f"https://gitlab.alpinelinux.org/alpine/aports/-/tree/{p['c']}/{p['group']}/{p['o']}"}
        todo.extend(p.get("D", "").split())
    files = list(needed.values())
    files.extend([
        {"name": "v86.tgz", "url": f"https://registry.npmjs.org/v86/-/v86-{V86}.tgz",
         "mirrors": [f"https://registry.npmmirror.com/v86/-/v86-{V86}.tgz"]},
        *[{"name": name, "url": f"https://raw.githubusercontent.com/copy/v86/{BIOS_REF}/bios/{name}",
           "mirrors": [f"https://cdn.jsdelivr.net/gh/copy/v86@{BIOS_REF}/bios/{name}"]} for name in ("seabios.bin", "vgabios.bin")],
    ])
    return files


class FileSystem:
    def __init__(self, assets):
        self.assets = assets
        self.entries = {}
        self.assets.mkdir(parents=True, exist_ok=True)

    def put(self, name, mode, data=b""):
        if name.startswith("/") or ".." in PurePosixPath(name).parts:
            raise ValueError("Unexpected package path")
        key = "/".join(PurePosixPath(name).parts)
        if not key:
            return
        if "/" in key:
            parent = key.rsplit("/", 1)[0]
            if parent not in self.entries:
                self.put(parent, stat.S_IFDIR | 0o755)
        if stat.S_ISREG(mode):
            digest = hashlib.sha256(data).hexdigest()
            output = self.assets / digest
            if not output.exists():
                output.write_bytes(data)
            target, size = digest, len(data)
        else:
            target, size = ([], 0) if stat.S_ISDIR(mode) else (data, len(data))
        self.entries[key] = [key.rsplit("/", 1)[-1], size, 1700000000, mode, 0, 0, target]

    def pack(self, out):
        roots = []
        size = 0
        for name, node in sorted(self.entries.items()):
            size += node[1]
            if "/" in name:
                parent = self.entries[name.rsplit("/", 1)[0]]
                if not isinstance(parent[6], list):
                    raise ValueError("Package directory conflict: " + name)
                parent[6].append(node)
            else:
                roots.append(node)
        out.write_text(json.dumps({"fsroot": roots, "version": 3, "size": size}, separators=(",", ":")), encoding="utf-8")


def cpio(files):
    result = bytearray()
    for index, (path, (mode, data)) in enumerate([*files.items(), ("TRAILER!!!", (0, b""))], 1):
        name = path.encode() + b"\0"
        fields = (index, mode, 0, 0, 1, 0, len(data), 0, 0, 0, 0, len(name), 0)
        result.extend(b"070701" + "".join(f"{v:08x}" for v in fields).encode() + name)
        result.extend(b"\0" * (-len(result) % 4))
        result.extend(data)
        result.extend(b"\0" * (-len(result) % 4))
    return gzip.compress(result, compresslevel=6, mtime=0)


def build(cache, out, lock):
    fs = FileSystem(out / "base")
    modules, hardlinks = {}, []
    busybox = None
    for record in lock:
        path = cache / record["name"]
        if path.name.endswith(".apk"):
            with tarfile.open(path, ignore_zeros=True) as tar:
                for m in tar:
                    name = m.name.lstrip("./") if m.name.startswith("./") else m.name
                    if not name or name.startswith(".") or name.startswith(("usr/share/man/", "usr/share/doc/", "usr/share/locale/")):
                        continue
                    if path.name.startswith("linux-virt-"):
                        if m.isfile() and name == "boot/vmlinuz-virt":
                            (out / "kernel.bin").write_bytes(tar.extractfile(m).read())
                        elif m.isfile() and re.search(r"/(?:9p|9pnet|9pnet_virtio|virtio|virtio_ring|virtio_pci|virtio_pci_modern_dev|virtio_pci_legacy_dev|netfs|fscache)\.ko(?:\.\w+)?$", name):
                            modules[name] = tar.extractfile(m).read()
                        continue
                    if path.name.startswith("busybox-static-"):
                        if m.isfile() and "busybox" in name and m.size > 100000:
                            busybox = tar.extractfile(m).read()
                        continue
                    if m.isdir(): fs.put(name, stat.S_IFDIR | m.mode)
                    elif m.issym(): fs.put(name, stat.S_IFLNK | 0o777, m.linkname)
                    elif m.islnk(): hardlinks.append((name, m.linkname))
                    elif m.isfile():
                        content = tar.extractfile(m).read()
                        if name.endswith("/wqy-zenhei.ttc"):
                            (out / "office-font.ttc").write_bytes(content)
                        else:
                            fs.put(name, stat.S_IFREG | m.mode, content)
        elif path.name == "v86.tgz":
            with tarfile.open(path) as tar:
                for n in ("libv86.js", "v86.wasm", "v86-fallback.wasm"):
                    (out / n).write_bytes(tar.extractfile("package/build/" + n).read())
                (out / "v86.LICENSE").write_bytes(tar.extractfile("package/LICENSE").read())
        elif path.name.endswith(".bin"):
            shutil.copyfile(path, out / path.name)
    for name, target in hardlinks:
        node = fs.entries.get(target.lstrip("./"))
        if node and stat.S_ISREG(node[3]):
            fs.put(name, node[3], (fs.assets / node[6]).read_bytes())
    for n in ("job", "dev", "proc", "sys", "tmp", "root"):
        fs.put(n, stat.S_IFDIR | 0o755)
    for n in ("sh", "mount", "mkdir", "chmod", "sleep", "cat", "poweroff", "ln"):
        fs.put("bin/" + n, stat.S_IFLNK | 0o777, "busybox")
    fs.put("sbin/freeseek-init", stat.S_IFREG | 0o755, (HERE / "guest-init.sh").read_bytes().replace(b"\r\n", b"\n"))
    fs.put("opt/runner.py", stat.S_IFREG | 0o644, (HERE / "guest_runner.py").read_bytes())
    if not busybox or not (out / "kernel.bin").exists():
        raise ValueError("The guest kernel or bootstrap is missing")
    initial = {"bin": (0o40755, b""), "bin/busybox": (0o100755, busybox), "bin/sh": (0o120777, b"busybox"),
               "root": (0o40755, b""), "dev": (0o40755, b""), "proc": (0o40755, b""), "sys": (0o40755, b""),
               "mods": (0o40755, b"")}
    init = ["#!/bin/sh", "B=/bin/busybox", "$B mount -t proc proc /proc", "$B mount -t sysfs sysfs /sys",
            "$B mount -t devtmpfs dev /dev", "for i in 1 2 3; do for m in /mods/*; do $B insmod \"$m\" 2>/dev/null; done; done",
            "$B mount -t 9p -o trans=virtio,version=9p2000.L host9p /root || { echo FS_BOOT_FAILED; exec $B poweroff -f; }",
            "exec $B switch_root /root /sbin/freeseek-init"]
    for _path, data in modules.items():
        initial["mods/" + _path.rsplit("/", 1)[-1]] = (0o100644, data)
    initial["init"] = (0o100755, ("\n".join(init) + "\n").encode())
    (out / "initrd.bin").write_bytes(cpio(initial))
    fs.pack(out / "fs.json")
    (out / "licenses.json").write_text(json.dumps(lock, indent=2), encoding="utf-8")
    for name in ("index.html", "guest.js", "start.js"):
        shutil.copyfile(HERE / name, out / name)
    subprocess.run(["node",str(HERE/"legacy.cjs"),str(out)],check=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--update-lock", action="store_true")
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    path = HERE / "guest-lock.json"
    records = resolve(args.cache) if args.update_lock else json.loads(path.read_text("utf-8"))
    def get(record):
        dest = download(record["url"], args.cache / record["name"], record.get("sha256"), record.get("mirrors", ()))
        record["sha256"] = hash_file(dest)
        return record
    with ThreadPoolExecutor(8) as pool:
        lock = list(pool.map(get, records))
    if args.update_lock: path.write_text(json.dumps(lock, indent=2) + "\n", encoding="utf-8")
    build(args.cache, args.out, lock)


if __name__ == "__main__":
    main()
