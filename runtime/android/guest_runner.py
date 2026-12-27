"""Invoked inside a fresh offline guest. The app receives a bounded JSON result and named files."""
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
import json
import hashlib
import os
import re
import shutil
import signal
import stat
import struct
import subprocess
import base64
import sys
import time
import zipfile


def run(argv, cwd, timeout=150):
    env = {**os.environ, "HOME": str(cwd), "PYTHONUNBUFFERED": "1",
           "PIP_NO_INDEX": "1", "PIP_DISABLE_PIP_VERSION_CHECK": "1",
           "npm_config_offline": "true", "npm_config_audit": "false", "npm_config_fund": "false"}
    log = cwd.parent / "process.log"
    with log.open("wb") as out, log.open("rb") as progress:
        proc = subprocess.Popen(argv, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                stdout=out, stderr=subprocess.STDOUT, start_new_session=True)
        last_activity = time.monotonic()
        while proc.poll() is None:
            data = progress.read(990)
            if data:
                print("FREESEEK_LOG " + base64.b64encode(data).decode(), flush=True)
                last_activity = time.monotonic()
                if log.stat().st_size - progress.tell() > 8000: progress.seek(-8000,os.SEEK_END)
            if time.monotonic()-last_activity > timeout or log.stat().st_size > 8*1024**2:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait()
                raise ValueError("Process stopped after no progress or excessive log output")
            time.sleep(.3)
        code = proc.returncode
    with log.open("rb") as out:
        out.seek(max(0, log.stat().st_size - 16000))
        return code, out.read().decode("utf-8", errors="replace")


def unpack(archive, root):
    with zipfile.ZipFile(archive) as z:
        if len(z.infolist()) > 300 or sum(x.file_size for x in z.infolist()) > 72 * 1024**2:
            raise ValueError("Input archive exceeds job limit")
        for item in z.infolist():
            parts = PurePosixPath(item.filename).parts
            if not parts or ".." in parts or "\\" in item.filename or item.filename.startswith("/") or stat.S_ISLNK(item.external_attr >> 16):
                raise ValueError("Invalid job input")
            path = root.joinpath(*parts)
            if not item.is_dir():
                path.parent.mkdir(parents=True, exist_ok=True)
                with path.open("xb") as out, z.open(item) as src: shutil.copyfileobj(src, out)


def install_locked_wheels(paths, target):
    """Use PyPA's wheel installer when all selected Python dependencies are pinned."""
    from email.parser import Parser
    from sysconfig import get_path

    sys.path.append(get_path("purelib"))
    from installer import install
    from installer.destinations import SchemeDictionaryDestination
    from installer.sources import WheelFile
    from packaging.requirements import Requirement
    from packaging.specifiers import SpecifierSet
    from packaging.tags import compatible_tags
    from packaging.utils import canonicalize_name, parse_wheel_filename

    supported = set(compatible_tags(platforms=["any"]))
    versions, requirements = {}, []
    for path in paths:
        name, version, _, tags = parse_wheel_filename(path.name)
        if name in versions or not (tags & supported) or not path.name.endswith("-none-any.whl"):
            return False
        with WheelFile.open(path) as source:
            meta = Parser().parsestr(source.read_dist_info("METADATA"))
            python = meta.get("Requires-Python")
            if python and not SpecifierSet(python).contains(".".join(map(str, sys.version_info[:3]))):
                return False
            versions[name] = version
            requirements.extend(Requirement(r) for r in meta.get_all("Requires-Dist", []))
    for requirement in requirements:
        if requirement.marker and not requirement.marker.evaluate({"extra": ""}):
            continue
        installed = versions.get(canonicalize_name(requirement.name))
        if requirement.url or requirement.extras or installed is None or not requirement.specifier.contains(installed):
            return False

    destination = SchemeDictionaryDestination(
        {"purelib": str(target), "platlib": str(target), "scripts": str(target / "bin"),
         "data": str(target), "headers": str(target / "include")},
        interpreter="/usr/bin/python3", script_kind="posix",
    )
    for path in paths:
        with WheelFile.open(path) as source:
            source.validate_record()
            install(source, destination, {"INSTALLER": b"FreeSeek\n"})
        print("FREESEEK_LOG " + base64.b64encode(f"Installed {path.name}\n".encode()).decode(), flush=True)
    return True


def test_counts(runtime, output):
    """A test discovered by the runner may have been skipped or expected to fail."""
    if runtime == "python":
        match = re.search(r"(?m)^Ran (\d+) tests? in [^\n]+\n\s*(?:OK|FAILED)(?: \(([^()\n]*)\))?\s*\Z", output)
        if not match:
            return None
        total = int(match.group(1))
        values = {}
        for entry in match.group(2).split(", ") if match.group(2) else []:
            field, _, count = entry.partition("=")
            if field not in {"skipped", "expected failures", "unexpected successes", "failures", "errors"} or not count.isdigit():
                return None
            values[field] = int(count)
        failed = sum(values.get(key, 0) for key in ("failures", "errors", "unexpected successes"))
        skipped, expected = values.get("skipped", 0), values.get("expected failures", 0)
        passed = total - failed - skipped - expected
        not_run = 0
    else:
        values = dict(re.findall(r"(?m)^# (tests|pass|fail|cancelled|skipped|todo) (\d+)\s*$", output))
        if len(values) != 6:
            return None
        total, passed, failed, skipped = (int(values[k]) for k in ("tests", "pass", "fail", "skipped"))
        expected = 0
        not_run = int(values["cancelled"]) + int(values["todo"])
    if passed < 0 or total != passed + failed + skipped + expected + not_run:
        return None
    return dict(passed=passed, failed=failed, skipped=skipped, expectedFailures=expected, notRun=not_run)


def execute(root):
    req = json.loads((root / "request.json").read_text())
    files = root / "project"
    files.mkdir(exist_ok=True)
    runtime = req["operation"]
    if runtime not in ("python", "node", "pip", "npm"):
        raise ValueError("Unsupported runtime")
    entry = req.get("entry", "")
    if runtime in ("node", "python"):
        path = files / entry
        if not entry or not path.is_file() or not path.resolve().is_relative_to(files):
            raise ValueError("Selected project file is missing")
        args = ["/usr/bin/python3", str(path)] if runtime == "python" else ["/usr/bin/node", str(path)]
        if req.get("tests") is True:
            args = ["/usr/bin/python3", "-m", "unittest", entry] if runtime == "python" else ["/usr/bin/node", "--test", "--test-reporter=tap", str(path)]
    else:
        args = ["/usr/bin/python3", "-m", "pip", "--version"] if runtime == "pip" else ["/usr/bin/node", "/usr/lib/node_modules/npm/bin/npm-cli.js", "--version"]
    packages = sorted((root / "packages").glob("*"))
    python_pkgs = [p for p in packages if p.name.endswith(".whl")]
    node_pkgs = [str(p) for p in packages if p.name.endswith(".tgz")]
    if python_pkgs:
        print("FREESEEK_PHASE packages", flush=True)
        target = files / ".pylibs"
        if not install_locked_wheels(python_pkgs, target):
            rc, msg = run(["/usr/bin/python3", "-m", "pip", "install", "--verbose",
                           "--no-index", "--no-compile", "--no-cache-dir", "--progress-bar", "off",
                           "--target", str(target), "--find-links", str(root / "packages"),
                           *map(str, python_pkgs)], files, timeout=280)
            if rc:
                return {"exitCode": rc, "output": msg}
        os.environ["PYTHONPATH"] = str(target)
        os.environ["PATH"] = str(target / "bin") + os.pathsep + os.environ["PATH"]
    if node_pkgs:
        print("FREESEEK_PHASE packages", flush=True)
        rc, msg = run(["/usr/bin/node", "/usr/lib/node_modules/npm/bin/npm-cli.js", "install", "--offline",
                       "--ignore-scripts", "--no-audit", "--no-save", *node_pkgs], files, timeout=280)
        if rc: return {"exitCode": rc, "output": msg}
    print("FREESEEK_PHASE " + ("testing" if req.get("tests") else "executing"), flush=True)
    code, output = run(args, files)
    counts = test_counts(runtime, output) if req.get("tests") is True else None
    result = {"exitCode": code, "output": output, "assertions": counts["passed"] if counts and code == 0 else 0}
    if counts:
        result["testCounts"] = counts
    if code == 0 and req.get("outputs"):
        print("FREESEEK_PHASE writing", flush=True)
        paths = req["outputs"]
        if not isinstance(paths,list) or len(paths) > 8: raise ValueError("Export up to eight files")
        dest = root / "out"
        dest.mkdir(exist_ok=True)
        hashes, total = {}, 0
        for rel in paths:
            if not isinstance(rel,str): raise ValueError("Invalid output path")
            file = (files / rel).resolve()
            if file.name == "result.json":
                raise ValueError("Rename result.json. This file name is reserved for the runtime receipt.")
            if not file.is_relative_to(files) or not file.is_file() or file.name in hashes or file.suffix.lower() not in {".md",".txt",".csv",".json",".docx",".xlsx",".pptx",".pdf",".stl",".glb",".zip"}:
                raise ValueError("Requested output is missing or unsupported")
            limit = 32*1024**2 if file.suffix.lower() in {".docx",".xlsx",".pptx",".pdf"} else 2*1024**2
            if not 0 < file.stat().st_size <= limit: raise ValueError("Output size limit exceeded")
            total += file.stat().st_size
            if total > 32*1024**2: raise ValueError("Combined outputs exceed 32 MiB")
            copy = dest / file.name
            shutil.copyfile(file,copy)
            hashes[file.name] = hashlib.sha256(copy.read_bytes()).hexdigest()
        result["files"] = hashes
    return result


def main():
    import fcntl

    channel = Path("/job")
    entropy = channel / "entropy"
    seed = entropy.read_bytes()
    if len(seed) != 64:
        raise ValueError("Guest entropy unavailable")
    with open("/dev/random", "wb", buffering=0) as random_device:
        fcntl.ioctl(random_device, 0x40085203, struct.pack("ii", len(seed)*8, len(seed)) + seed)
    entropy.unlink()
    os.environ.pop("PYTHONHASHSEED", None)
    with TemporaryDirectory(prefix="fs-", dir="/tmp") as tmp:
        root = Path(tmp)
        try:
            unpack(channel / "request.zip", root)
            result = execute(root)
        except Exception as e:
            result = {"exitCode": 1, "output": str(e)[:1500]}
        with zipfile.ZipFile(channel / "result.zip", "w", compression=zipfile.ZIP_DEFLATED) as z:
            z.writestr("result.json", json.dumps(result, ensure_ascii=False))
            if result.get("files") and result["exitCode"] == 0:
                for name in sorted(result["files"]):
                    z.write(root / "out" / name, name)


if __name__ == "__main__":
    main()
