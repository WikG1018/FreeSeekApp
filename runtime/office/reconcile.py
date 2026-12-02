"""Read the two selected XLSX files. All currency calculations are in integer minor units."""
from collections import defaultdict
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from hashlib import sha256
from pathlib import Path
from zipfile import ZipFile
import re

from openpyxl import load_workbook
from openpyxl.utils import column_index_from_string, get_column_letter


def fingerprint(path):
    with path.open("rb") as stream:
        digest = sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def decimal_value(value):
    if isinstance(value, bool) or value is None:
        raise ValueError("Missing amount")
    try:
        result = Decimal(str(value).strip().replace(",", ""))
    except InvalidOperation as exc:
        raise ValueError("Invalid number") from exc
    if not result.is_finite() or abs(result) >= Decimal("1000000000000"):
        raise ValueError("Amount outside supported range")
    return result


def minor(value):
    return int((value * 100).quantize(Decimal(1), rounding=ROUND_HALF_UP))


def column(value):
    if not isinstance(value, str) or not re.fullmatch("[A-Z]{1,3}", value):
        raise ValueError("Supply a worksheet column such as F")
    index = column_index_from_string(value)
    if index > 256:
        raise ValueError("Column outside supported range")
    return index


def identifier(cell):
    value = cell.value
    if value is None or isinstance(value, bool):
        return ""
    if isinstance(value, int) and re.fullmatch("0{1,32}", cell.number_format or ""):
        return str(value).zfill(len(cell.number_format))
    return str(value).strip()


def exact_input(root, position):
    path = Path(root, "inputs", str(position) + ".xlsx")
    if not path.is_file() or path.is_symlink() or path.stat().st_size > 32 * 1024**2:
        raise ValueError("Selected workbook missing or larger than 32 MiB")
    with ZipFile(path) as archive:
        info = archive.infolist()
        if len(info) > 4096 or sum(x.file_size for x in info) > 128 * 1024**2:
            raise ValueError("Workbook expands beyond the reading limit")
    return path


def rate(value):
    if isinstance(value, str) and value.strip().endswith("%"):
        value = decimal_value(value.strip()[:-1]) / 100
    value = decimal_value(value)
    if value < 0 or value > 1:
        raise ValueError("Tax rate must be a percentage or a decimal from 0 to 1")
    return value


def check_excluded(sheet):
    """Flag likely amount rows in worksheets excluded from comparison."""
    if sheet.max_row is None or sheet.max_row > 100005:
        return True
    amount_header = re.compile(r"金额|单价|合计|价税|总额|\b(?:amount|price|subtotal|total)\b", re.I)
    for row in sheet.iter_rows(max_col=min(sheet.max_column or 1, 64), values_only=True):
        if any(isinstance(value, str) and amount_header.search(value) for value in row):
            return True
        if sum(isinstance(value, (int, float)) and not isinstance(value, bool) for value in row) >= 2:
            return True
    return False


def read_source(root, position, descriptor, basis):
    path = exact_input(root, position)
    file_hash = fingerprint(path)
    if file_hash != descriptor["sha256"]:
        raise ValueError("A source file has changed")
    wb = load_workbook(path, read_only=True, data_only=True, keep_links=False)
    try:
        selections = descriptor["sheets"]
        by_sheet = {s["name"]: s for s in selections}
        excluded = descriptor.get("excludeSheets", [])
        if (not selections or len(selections) != len(by_sheet) or len(wb.sheetnames) > 50 or
                set(by_sheet) & set(excluded) or set(by_sheet) | set(excluded) != set(wb.sheetnames)):
            raise ValueError("Account for each worksheet once, including sheets excluded from comparison")
        lines, issues, totals, seen = [], [], [], defaultdict(int)
        for name in excluded:
            if check_excluded(wb[name]):
                issues.append((name, "", "未参与比较的工作表可能包含金额，请核实"))
        anchor = None
        anchors = []
        for name, mapping in by_sheet.items():
            sheet = wb[name]
            if sheet.max_row is None or sheet.max_row > 100005:
                raise ValueError("The sheet is too large or has no row bounds")
            start = mapping["firstRow"]
            end = mapping.get("lastRow") or sheet.max_row
            if not isinstance(start, int) or not isinstance(end, int) or not 1 <= start <= end <= 100001:
                raise ValueError("Invalid or unsupported row range")
            id_col, amount_col = column(mapping["idColumn"]), column(mapping["amountColumn"])
            tax_col = column(mapping["taxColumn"]) if mapping.get("taxColumn") else 0
            source_basis = mapping["basis"]
            if source_basis not in ("gross", "net"):
                raise ValueError("Choose the tax basis of the source amount")
            control = mapping.get("controlCell")
            if control is not None and (not isinstance(control,str) or not re.fullmatch(r"[A-Z]{1,3}[1-9]\d{0,6}",control)):
                raise ValueError("Invalid control total cell")
            sheet_start = len(totals)
            for row_num, row in enumerate(sheet.iter_rows(min_row=1, max_row=sheet.max_row,
                    max_col=max(id_col, amount_col, tax_col)), 1):
                if not any(c.value is not None for c in row):
                    continue
                if len(lines) >= 100000:
                    raise ValueError("Workbook has more than 100000 data rows")
                code = identifier(row[id_col - 1])
                address = get_column_letter(amount_col) + str(row_num)
                summary_row = re.fullmatch(r"(小计|合计|总计|subtotal|total)", code, re.I)
                if address == control:
                    continue
                if not start <= row_num <= end:
                    if code and not summary_row:
                        try:
                            decimal_value(row[amount_col - 1].value)
                        except ValueError:
                            pass
                        else:
                            issues.append((name, address, "选定行范围外还有金额，请核实"))
                    continue
                if summary_row:
                    issues.append((name,address,"汇总行未作为明细计入，请确认汇总范围"))
                    continue
                raw, cents, problem = row[amount_col - 1].value, None, ""
                try:
                    amount = decimal_value(raw)
                    if source_basis != basis:
                        tax = rate(row[tax_col - 1].value if tax_col else mapping.get("taxRate"))
                        amount = amount * (1 + tax) if basis == "gross" else amount / (1 + tax)
                    cents = minor(amount)
                except ValueError:
                    problem = "金额或税率缺失，或公式没有已保存的数值"
                if not code:
                    problem = (problem + " " if problem else "") + "缺少物料编码"
                if problem:
                    issues.append((name, address, problem))
                if cents is not None:
                    totals.append(cents)
                    anchor = (name, address)
                seen[code] += 1
                lines.append((code, cents, name, address, problem))
            if not control:
                issues.append((name, "", "原表合计未核对，请核实重算金额"))
            elif mapping.get("controlBasis", source_basis) != basis:
                issues.append((name, control, "原表合计的税额口径不同，请核实"))
            else:
                try:
                    stated = minor(decimal_value(sheet[control].value))
                    if stated != sum(totals[sheet_start:]):
                        issues.append((name,control,"原表合计与逐行重算金额不符"))
                    else:
                        anchors.append((name,control,stated))
                except ValueError:
                    issues.append((name,control,"原表合计没有可核对的数值"))
        if not lines or anchor is None:
            raise ValueError("No comparable amounts found in the selected ranges")
        if descriptor.get("duplicatePolicy", "review") != "sum":
            for code, count in seen.items():
                if code and count > 1:
                    issues.append(("", code, "编码重复，请确认是否合并"))
        total = sum(totals)
        if abs(total) > 9007199254740991:
            raise ValueError("Total exceeds exact currency precision")
        control_verified = len(by_sheet) == 1 and len(anchors) == 1
        locator = anchors[0] if control_verified else anchor
        return ({"fileId": descriptor["fileId"], "name": descriptor["name"], "sha256": file_hash,
                 "sheet": locator[0], "cell": locator[1], "cents": total, "rows": len(lines),
                 "controlVerified": control_verified},
                lines, issues)
    finally:
        wb.close()


def reconcile(root, request):
    basis, currency = request["basis"], request.get("currency", "CNY")
    sources = request["sources"]
    if (basis not in ("gross", "net") or currency != "CNY" or len(sources) != 2 or
            sources[0]["fileId"] == sources[1]["fileId"]):
        raise ValueError("Select two different workbooks and a common tax basis in CNY")
    material = [read_source(root, n, s, basis) for n, s in enumerate(sources, 1)]
    references = [m[0] for m in material]
    return ({"version": 1, "basis": basis, "currency": currency, "sources": references,
             "differenceCents": references[1]["cents"] - references[0]["cents"],
             "unresolved": sum(len(m[2]) for m in material)}, material)
