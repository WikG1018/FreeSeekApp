"""Build page-size-compatible Android libraries for the pinned CPython wheels."""
import argparse
import base64
import csv
import hashlib
import io
from pathlib import Path
import subprocess
import tarfile
from concurrent.futures import ThreadPoolExecutor
from zipfile import ZIP_DEFLATED, ZipFile

from build_guest import download


SOURCES = {
    "libxml2": ("https://download.gnome.org/sources/libxml2/2.15/libxml2-2.15.4.tar.xz",
                "98087fd181d9070724f3fbc65c7377db03038eb92bd882374daff44940138821"),
    "libxslt": ("https://download.gnome.org/sources/libxslt/1.1/libxslt-1.1.45.tar.xz",
                "9acfe68419c4d06a45c550321b3212762d92f41465062ca4ea19e632ee5d216e"),
    "freetype": ("https://codeload.github.com/freetype/freetype/tar.gz/refs/tags/VER-2-14-3",
                 "dc49de6b01a266eef4876a4dd34d9842c475d3e28ff2eff63bd2fb760ab56261"),
    "libjpeg": ("https://github.com/libjpeg-turbo/libjpeg-turbo/releases/download/3.2.1/libjpeg-turbo-3.2.1.tar.gz",
                "c27ad72a68da151177929aa969ae773a2da5ac2af9ce946079314fdac8cece7f"),
}
TARGETS = {"libxml2": ("LibXml2",), "libxslt": ("LibXslt", "LibExslt"),
           "freetype": ("freetype",), "libjpeg": ("jpeg",)}
WHEELS = {
    "libxml2": ("chaquopy_libxml2", "2.9.8+freeseek.2.15.4", ("libxml2.so",), "Copyright", ()),
    "libxslt": ("chaquopy_libxslt", "1.1.32+freeseek.1.1.45", ("libxslt.so", "libexslt.so"),
                "Copyright", ("chaquopy-libxml2==2.9.8+freeseek.2.15.4",)),
    "freetype": ("chaquopy_freetype", "2.9.1+freeseek.2.14.3", ("libfreetype.so",),
                 "docs/FTL.TXT", ()),
    "libjpeg": ("chaquopy_libjpeg", "1.5.3+freeseek.3.2.1", ("libjpeg_chaquopy.so",),
                "LICENSE.md", ()),
}
LXML_VERSION = "6.2.1+freeseek.1"
LXML_SOURCE = (
    "https://files.pythonhosted.org/packages/7c/b6/bf9f4746ced527642368ca56a9afe7f8c640fbf672c0f3d64d90f3d4a11f/lxml-6.2.1.tar.gz",
    "6cb01e7459e7a99d0e446ef323ec4e2c50549407d606756d1ed5f3e0dc82b8c6",
)
TARGET_VERSION = "3.13.16-0"  # Chaquopy 17.2.0 target artifact.
TARGET_HASHES = {
    "arm64-v8a": "fae8cfd4d3910b6f978b22279fe820c0c6ba49d0ea20f7b106aa6130f1c8f355",
    "x86_64": "77a6a3325aff0a171c36c11c8c3b2204a53783a3d42c29cff10a5ddecee5bfb6",
}


def source(name, cache):
    url, sha = SOURCES[name]
    archive = "freetype-2.14.3.tar.gz" if name == "freetype" else url.rsplit("/", 1)[-1]
    path = download(url, cache / archive, sha)
    with tarfile.open(path) as contents:
        prefix = contents.getmembers()[0].name.split("/")[0]
        root = cache / prefix
        if not (root / "CMakeLists.txt").exists():
            contents.extractall(cache, filter="data")
    cmake = root / "CMakeLists.txt"
    original = cmake.read_text("utf-8")
    if "# FreeSeek stable Android sonames" not in original:
        text = original + "\n# FreeSeek stable Android sonames\n"
        for target, soname in zip(TARGETS[name], WHEELS[name][2]):
            text += f"set_target_properties({target} PROPERTIES NO_SONAME ON VERSION \"\" SOVERSION \"\")\n"
            text += f'target_link_options({target} PRIVATE "-Wl,-soname,{soname}")\n'
            if name == "libjpeg":
                text += f'set_target_properties({target} PROPERTIES OUTPUT_NAME "jpeg_chaquopy")\n'
        cmake.write_text(text, "utf-8")
    return root


def write_wheel(dist, version, tag, entries, requirements, out):
    info = f"{dist}-{version}.dist-info/"
    metadata = f"Metadata-Version: 2.1\nName: {dist.replace('_', '-')}\nVersion: {version}\n"
    for dependency in requirements:
        metadata += f"Requires-Dist: {dependency}\n"
    entries[info + "METADATA"] = metadata.encode()
    entries[info + "WHEEL"] = f"Wheel-Version: 1.0\nRoot-Is-Purelib: false\nTag: {tag}\n".encode()
    record = io.StringIO()
    csv_out = csv.writer(record, lineterminator="\n")
    for filename, data in entries.items():
        digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).decode().rstrip("=")
        csv_out.writerow((filename, "sha256=" + digest, len(data)))
    csv_out.writerow((info + "RECORD", "", ""))
    entries[info + "RECORD"] = record.getvalue().encode()
    with ZipFile(out / f"{dist}-{version}-{tag}.whl", "w", ZIP_DEFLATED) as wheel:
        for filename, data in entries.items():
            wheel.writestr(filename, data)


def build_lxml(abi, source_dir, prefix, ndk, cache, out):
    tag = "cp313-cp313-android_24_" + abi.replace("-", "_")
    wheel = out / f"lxml-{LXML_VERSION}-{tag}.whl"
    if wheel.is_file():
        return
    filename = f"target-{TARGET_VERSION}-{abi}.zip"
    url = f"https://repo.maven.apache.org/maven2/com/chaquo/python/target/{TARGET_VERSION}/{filename}"
    target = cache / f"cpython-{abi}"
    with ZipFile(download(url, cache / filename, TARGET_HASHES[abi])) as package:
        for name in package.namelist():
            if name.startswith("include/python3.13/") or name == f"jniLibs/{abi}/libpython3.13.so":
                package.extract(name, target)
    compiler = ndk / "toolchains/llvm/prebuilt/windows-x86_64/bin/clang.exe"
    arch = "aarch64" if abi == "arm64-v8a" else "x86_64"
    package = source_dir / "src/lxml"
    result = cache / f"lxml-{abi}"
    result.mkdir(exist_ok=True)
    (result / "lxml-version.h").write_text('#define LXML_VERSION_STRING "6.2.1"\n', encoding="ascii")
    entries = {
        p.relative_to(package.parent).as_posix(): p.read_bytes()
        for p in package.rglob("*")
        if p.is_file() and p.suffix in {".py", ".h", ".pxd", ".xsl", ".rng", ".pyi"}
        and "tests" not in p.parts
    }
    options = [str(compiler), f"--target={arch}-linux-android24", "-fPIC", "-shared", "-O2",
               "-DNDEBUG", "-Wl,-z,max-page-size=16384", "-Wl,--no-undefined",
               f"-I{result}", f"-I{package / 'includes'}",
               f"-I{target / 'include/python3.13'}", f"-I{prefix / 'include/libxml2'}",
               f"-I{prefix / 'include'}", f"-L{prefix / 'lib'}", f"-L{target / 'jniLibs' / abi}"]
    for module in ("etree", "_elementpath", "objectify", "builder", "sax", "html/diff"):
        binary = result / (module.replace("/", "-") + ".so")
        subprocess.run([*options, str(package / (module + ".c")), "-o", str(binary),
                        "-lpython3.13", "-lexslt", "-lxslt", "-lxml2", "-lz", "-lm"], check=True)
        entries["lxml/" + module + ".so"] = binary.read_bytes()
    for name in ("LICENSE.txt", "LICENSES.txt"):
        entries[f"lxml-{LXML_VERSION}.dist-info/licenses/{name}"] = (source_dir / name).read_bytes()
    write_wheel("lxml", LXML_VERSION, tag, entries,
                [f"{WHEELS[k][0].replace('_', '-')}=={WHEELS[k][1]}" for k in ("libxml2", "libxslt")], out)


def compile_for(abi, sources, ndk, cmake, cache, out):
    prefix = cache / ("install-" + abi)
    for name in SOURCES:
        build = cache / f"{name}-{abi}"
        flags = {"libxml2": ["-DLIBXML2_WITH_LEGACY=ON", "-DLIBXML2_WITH_HTTP=OFF",
                            "-DLIBXML2_WITH_ICONV=OFF", "-DLIBXML2_WITH_MODULES=OFF",
                            "-DLIBXML2_WITH_PROGRAMS=OFF", "-DLIBXML2_WITH_TESTS=OFF"],
                 "libxslt": ["-DLIBXSLT_WITH_PROGRAMS=OFF", "-DLIBXSLT_WITH_TESTS=OFF",
                             "-DLIBXSLT_WITH_PYTHON=OFF",
                             f"-DLibXml2_DIR={prefix / 'lib/cmake/libxml2'}"],
                 "freetype": ["-DFT_DISABLE_BZIP2=ON", "-DFT_DISABLE_PNG=ON",
                              "-DFT_DISABLE_HARFBUZZ=ON", "-DFT_DISABLE_BROTLI=ON"],
                 "libjpeg": ["-DWITH_SIMD=OFF", "-DWITH_TURBOJPEG=OFF", "-DWITH_TOOLS=OFF",
                             "-DWITH_TESTS=OFF", "-DENABLE_STATIC=OFF", "-DENABLE_SHARED=ON"]}[name]
        subprocess.run([str(cmake), "-S", str(sources[name]), "-B", str(build), "-G", "Ninja",
                        f"-DCMAKE_MAKE_PROGRAM={cmake.with_name('ninja.exe')}",
                        f"-DCMAKE_TOOLCHAIN_FILE={ndk / 'build/cmake/android.toolchain.cmake'}",
                        f"-DANDROID_ABI={abi}", "-DANDROID_PLATFORM=24", "-DCMAKE_BUILD_TYPE=Release",
                        "-DBUILD_SHARED_LIBS=ON", "-DCMAKE_INSTALL_LIBDIR=lib",
                        f"-DCMAKE_INSTALL_PREFIX={prefix}", *flags], check=True)
        subprocess.run([str(cmake), "--build", str(build), "--parallel", "4"], check=True)
        subprocess.run([str(cmake), "--install", str(build), "--strip"], check=True)
        dist, version, names, license_file, requirements = WHEELS[name]
        info = f"{dist}-{version}.dist-info/licenses/"
        entries = {"chaquopy/lib/" + lib: (prefix / "lib" / lib).read_bytes() for lib in names}
        entries[info + "LICENSE"] = (sources[name] / license_file).read_bytes()
        if name == "libjpeg":
            entries[info + "README.ijg"] = (sources[name] / "README.ijg").read_bytes()
        write_wheel(dist, version, "py3-none-android_24_" + abi.replace("-", "_"), entries, requirements, out)
    build_lxml(abi, sources["lxml"], prefix, ndk, cache, out)


def main():
    parser = argparse.ArgumentParser()
    for key in ("ndk", "cmake", "cache", "out"):
        parser.add_argument("--" + key, type=Path, required=True)
    args = parser.parse_args()
    args.cache = args.cache.resolve()
    args.out.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(3) as executor:
        roots = dict(zip(SOURCES, executor.map(lambda name: source(name, args.cache), SOURCES)))
    lxml_url, lxml_hash = LXML_SOURCE
    with tarfile.open(download(lxml_url, args.cache / "lxml-6.2.1.tar.gz", lxml_hash)) as archive:
        roots["lxml"] = args.cache / "lxml-6.2.1"
        if not (roots["lxml"] / "src/lxml/etree.c").is_file():
            archive.extractall(args.cache, filter="data")
    with ThreadPoolExecutor(2) as executor:
        list(executor.map(lambda abi: compile_for(abi, roots, args.ndk, args.cmake, args.cache, args.out),
                          ("arm64-v8a", "x86_64")))


if __name__ == "__main__":
    main()
