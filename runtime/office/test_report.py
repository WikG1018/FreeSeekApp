import json
import os
from pathlib import Path
import tempfile
import unittest

import xlsxwriter
from openpyxl import load_workbook
from reconcile import fingerprint, reconcile
from report import generate, NAMES


def sample(root, count=2, missing=False, duplicate=False, same=False):
    folder = root / "inputs"
    folder.mkdir()
    sources = []
    for pos in (1, 2):
        path = folder / f"{pos}.xlsx"
        start = (18 if pos == 1 else 21) - count if count == 2 else 2
        with xlsxwriter.Workbook(path) as book:
            tab = book.add_worksheet("设备表")
            tab.write_row(start - 2, 0, ["物料编码", "品名", "单位", "数量", "税率", "金额"])
            gross = 8000 if pos == 1 or same else 8600
            for i in range(count):
                row = start - 1 + i
                tab.write_string(row, 0, f"{0 if duplicate else i:05d}")
                tab.write_number(row, 4, .25)
                if not (missing and pos == 1 and i == 0):
                    value = gross / count if pos == 1 else gross / count / 1.25
                    tab.write_number(row, 5, value)
            tab.write_string(start + count - 1, 0, "合计")
            tab.write_number(start + count - 1, 5, gross)
            book.add_worksheet("说明").write(0, 0, "此表为附件说明")
        sources.append({"fileId": str(pos), "name": f"清单 {'AB'[pos-1]}.xlsx", "sha256": fingerprint(path),
            "excludeSheets": ["说明"], "sheets": [{"name": "设备表", "firstRow": start,
            "lastRow": start + count - 1, "controlCell": f"F{start+count}", "controlBasis": "gross",
            "idColumn": "A", "amountColumn": "F", "taxColumn": "E", "basis": "gross" if pos == 1 else "net"}]})
    request = {"sources": sources, "basis": "gross", "currency": "CNY"}
    (root / "request.json").write_text(json.dumps(request, ensure_ascii=False), encoding="utf-8")
    return request


class TestOffice(unittest.TestCase):
    def test_reopen_four_artifacts(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample(root)
            font = Path(os.environ["FREESEEK_OFFICE_TEST_FONT"])
            receipt = generate(root, font)
            self.assertEqual([x["cents"] for x in receipt["sources"]], [800000, 860000])
            self.assertEqual([x["cell"] for x in receipt["sources"]], ["F18", "F21"])
            self.assertTrue(all(x["controlVerified"] for x in receipt["sources"]))
            self.assertEqual(receipt["differenceCents"], 60000)
            self.assertEqual(receipt["unresolved"], 0)
            self.assertEqual({k: fingerprint(root / "out" / v) for k, v in NAMES.items()}, receipt["outputs"])
            book = load_workbook(root / "out" / NAMES["xlsx"], data_only=True)
            self.assertEqual(book["按编码比较"]["A2"].value, "00000")
            self.assertEqual(book["按编码比较"]["D2"].value, 300)
            book.close()

    def test_equal_distinct_sources(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            request = sample(root, same=True)
            self.assertEqual(reconcile(root, request)[0]["differenceCents"], 0)

    def test_incomplete_rows_and_duplicates_require_review(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            request = sample(root, missing=True, duplicate=True)
            self.assertGreaterEqual(reconcile(root, request)[0]["unresolved"], 3)
            request["sources"][0]["excludeSheets"] = []
            with self.assertRaisesRegex(ValueError, "worksheet"):
                reconcile(root, request)

    def test_unmapped_amounts_and_missing_control_do_not_verify(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            request = sample(root)
            request["sources"][1]["sheets"][0].pop("controlCell")
            result, material = reconcile(root, request)
            self.assertEqual(result["differenceCents"], 60000)
            self.assertFalse(result["sources"][1]["controlVerified"])
            self.assertEqual(result["unresolved"], 1)
            self.assertEqual(material[1][2][0][0], "设备表")

            path = root / "inputs" / "1.xlsx"
            book = load_workbook(path)
            book["说明"].append(["物料编码", "金额"])
            book["说明"].append(["00003", 1200])
            book.save(path)
            book.close()
            request["sources"][0]["sha256"] = fingerprint(path)
            result, material = reconcile(root, request)
            self.assertEqual(result["unresolved"], 2)
            self.assertEqual(material[0][2][0][0], "说明")

    def test_10000_rows_and_changed_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            request = sample(root, count=10000)
            result, material = reconcile(root, request)
            self.assertEqual(result["sources"][0]["rows"], 10000)
            self.assertEqual(result["differenceCents"], 60000)
            self.assertEqual(material[1][1][-1][0], "09999")
            request["sources"][1]["sha256"] = "a" * 64
            with self.assertRaisesRegex(ValueError, "changed"):
                reconcile(root, request)


if __name__ == "__main__":
    unittest.main()
