"""Check Android ELF segment alignment, including Chaquopy's embedded archives."""
import io
import struct
import sys
from zipfile import ZipFile


def inspect(archive, prefix=""):
    for entry in archive.infolist():
        name = prefix + entry.filename
        if entry.filename.endswith(".so"):
            data = archive.read(entry)
            if data[:6] != b"\x7fELF\x02\x01":
                raise ValueError(f"Unsupported native binary: {name}")
            offset = struct.unpack_from("<Q", data, 32)[0]
            size, count = struct.unpack_from("<HH", data, 54)
            segments = [struct.unpack_from("<II6Q", data, offset + i * size) for i in range(count)]
            loads = [segment for segment in segments if segment[0] == 1]
            if not loads or any(s[-1] < 16384 or (s[3] - s[2]) % 16384 for s in loads):
                raise ValueError(f"Unaligned native binary: {name}")
            yield name
        if entry.filename.endswith(".imy") and not prefix:
            data = archive.read(entry)
            if data[:2] == b"PK":
                with ZipFile(io.BytesIO(data)) as nested:
                    yield from inspect(nested, name + "/")


if __name__ == "__main__":
    with ZipFile(sys.argv[1]) as apk:
        checked = list(inspect(apk))
    if not checked:
        raise SystemExit("Runtime APK has no native libraries")
    print(f"{len(checked)} native libraries passed the 16 KiB alignment check")
