"""Only the built-in template is callable from Android's native Python interpreter."""
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import shutil
from zipfile import ZipFile, ZIP_STORED


def generate_archive(input_path, output_path, font, scratch, listener):
    from report import generate, names_for
    with TemporaryDirectory(dir=scratch, prefix="office-") as temp:
        root = Path(temp)
        with ZipFile(input_path) as archive:
            items = archive.infolist()
            if (sorted(i.filename for i in items) != ["inputs/1.xlsx", "inputs/2.xlsx", "request.json"] or
                    sum(i.file_size for i in items) > 70*1024**2):
                raise ValueError("Unexpected office job inputs")
            (root / "inputs").mkdir()
            for item in items:
                with archive.open(item) as src, (root / item.filename).open("xb") as dest:
                    shutil.copyfileobj(src, dest, 65536)
        try:
            receipt = generate(root, Path(font), listener.progress)
            result = {"exitCode": 0, "receipt": receipt}
        except (ValueError, KeyError, ArithmeticError) as error:
            result = {"exitCode": 2, "output": str(error)[:600]}
        with ZipFile(output_path, "w", compression=ZIP_STORED) as archive:
            archive.writestr("result.json",json.dumps(result,ensure_ascii=False))
            if result["exitCode"] == 0:
                for name in names_for(receipt).values():
                    archive.write(root / "out" / name, name)
