"""Collect the pinned Alpine and SeaBIOS corresponding sources for the runtime download."""

import hashlib
import json
import re
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from time import sleep


HERE = Path(__file__).resolve().parent
MIRRORS = (
    "https://distfiles.alpinelinux.org/distfiles/v3.22/",
    "https://dl-cdn.alpinelinux.org/alpine/distfiles/v3.22/",
    "https://distfiles.alpinelinux.org/distfiles/edge/",
)
V86_BIOS = "3d290f2fcdde31e41a70374fc87fc6ba19bc6849"


def fetch(urls, destination, expected=None, algorithm="sha512"):
    destination.parent.mkdir(parents=True, exist_ok=True)
    partial = destination.with_suffix(destination.suffix + ".part")
    for attempt in range(2):
        for url in urls:
            try:
                request = urllib.request.Request(url, headers={"User-Agent": "FreeSeek-Source-Archive"})
                digest = hashlib.new(algorithm)
                with urllib.request.urlopen(request, timeout=45) as response, partial.open("wb") as output:
                    while chunk := response.read(256 * 1024):
                        digest.update(chunk)
                        output.write(chunk)
                if expected and digest.hexdigest() != expected:
                    raise ValueError("Source digest did not match")
                partial.replace(destination)
                return
            except (ValueError, OSError) as error:
                print(f"{destination.name}: {error}", file=sys.stderr)
                partial.unlink(missing_ok=True)
        sleep(attempt + 1)
    raise RuntimeError(f"Could not retrieve {destination.name}")


def collect_alpine(root, recipe):
    if not re.fullmatch(r"[0-9a-f]{40}/(?:main|community)/[A-Za-z0-9._+-]+", recipe):
        raise ValueError("Unexpected Alpine recipe location")
    _, section, name = recipe.split("/")
    recipe_url = "https://raw.githubusercontent.com/alpinelinux/aports/" + recipe + "/"
    directory = root / "alpine" / section / name
    fetch([recipe_url + "APKBUILD"], directory / "APKBUILD")
    build = (directory / "APKBUILD").read_text(encoding="utf-8")
    inputs = re.findall(r"^\s*([0-9a-f]{128})[ \t]+([^ \t\r\n\"]+)\s*$", build, re.M)
    if not inputs:
        raise ValueError(f"No source hashes in {recipe}")
    for digest, filename in inputs:
        if not re.fullmatch(r"[A-Za-z0-9._+-]+", filename):
            raise ValueError(f"Unexpected source filename in {recipe}")
        mirrors = [mirror + filename for mirror in MIRRORS]
        urls = [recipe_url + filename, *mirrors]
        if re.search(r"\.(?:tar|tgz|zip|jar|xz)", filename):
            urls = [*mirrors, recipe_url + filename]
        fetch(urls, directory / filename, digest)
    (directory / "alpine-source.txt").write_text(recipe_url + "APKBUILD\n", encoding="utf-8")
    print(f"{section}/{name}: {len(inputs)} verified inputs", flush=True)


def collect(root):
    lock = json.loads((HERE / "guest-lock.json").read_text(encoding="utf-8"))
    recipes = sorted({item["source"].split("/-/tree/", 1)[1] for item in lock if "GPL" in item.get("license", "")})
    with ThreadPoolExecutor(max_workers=10) as workers:
        inputs = [workers.submit(collect_alpine, root, recipe) for recipe in recipes]
        for result in inputs:
            result.result()
    bios_url = f"https://raw.githubusercontent.com/copy/v86/{V86_BIOS}/bios/"
    for name in ("COPYING.LESSER", "seabios.config", "fetch-and-build-seabios.sh"):
        fetch([bios_url + name], root / "seabios" / name)
    fetch(
        ["https://codeload.github.com/coreboot/seabios/tar.gz/refs/tags/rel-1.16.2"],
        root / "seabios" / "seabios-1.16.2.tar.gz",
    )
    v86 = next(item for item in lock if item["name"] == "v86.tgz")
    fetch([v86["url"]], root / "v86" / "v86-0.5.494.tgz", v86["sha256"], "sha256")


if __name__ == "__main__":
    collect(Path(sys.argv[1]))
