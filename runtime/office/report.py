"""Trusted local report writer. The model supplies mappings; it cannot supply totals or code."""
from collections import defaultdict
from decimal import Decimal
import json
from pathlib import Path
import sys
from xml.sax.saxutils import escape

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Pt as WordPt
from openpyxl import load_workbook
from pptx import Presentation
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.util import Inches, Pt
from pypdf import PdfReader
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
import xlsxwriter

from reconcile import fingerprint, reconcile


NAMES = {"xlsx": "差异明细.xlsx", "docx": "核对报告.docx", "pdf": "核对报告.pdf", "pptx": "汇报简报.pptx"}
EN_NAMES = {"xlsx":"Differences.xlsx", "docx":"Reconciliation report.docx", "pdf":"Reconciliation report.pdf", "pptx":"Executive summary.pptx"}
FONT = "Noto Sans SC"
EN = {"汇总":"Summary","按编码比较":"By item","待核实":"Needs review","清单":"List ",
      "核对项目":"Item","金额或结果":"Amount or result","物料编码":"Item code","折算金额":"Comparable amount",
      "原工作表":"Source sheet","原单元格":"Source cell","待核实原因":"Reason for review","附件":"File",
      "工作表":"Sheet","位置或编码":"Cell or item code","原因":"Reason","清单 A":"List A","清单 B":"List B",
      "差额（B 减 A）":"Difference (B minus A)","待核实项":"Items to review","采购清单核对报告":"Procurement reconciliation",
      "采购清单核对":"Procurement reconciliation","核对依据":"Source evidence",
      "未参与比较的工作表可能包含金额，请核实":"Excluded sheet may contain amounts",
      "选定行范围外还有金额，请核实":"Amounts found outside the selected rows",
      "汇总行未作为明细计入，请确认汇总范围":"Subtotal excluded from detail rows. Check its range.",
      "金额或税率缺失，或公式没有已保存的数值":"Missing amount, tax rate, or saved formula result",
      "缺少物料编码":"Missing item code",
      "原表合计未核对，请核实重算金额":"Original total not checked. Please review the recalculated amount.",
      "原表合计的税额口径不同，请核实":"Original total uses a different tax basis",
      "原表合计与逐行重算金额不符":"Original total differs from the sum of the rows",
      "原表合计没有可核对的数值":"Original total has no usable value",
      "编码重复，请确认是否合并":"Duplicate item code. Confirm whether to combine it."}


def names_for(receipt):
    return EN_NAMES if receipt.get("language") == "en" else NAMES


def translate(text, language):
    return EN.get(text,text) if language == "en" else text


def issue_text(problem, language):
    missing = " 缺少物料编码"
    if problem.endswith(missing):
        return translate(problem[:-len(missing)], language) + " " + translate(missing.strip(), language)
    return translate(problem, language)


def money(cents):
    return f"{Decimal(cents) / 100:,.2f}"


def summary_lines(receipt):
    a, b = receipt["sources"]
    if receipt.get("language") == "en":
        return [("Tax basis","Including tax (CNY)" if receipt["basis"] == "gross" else "Before tax (CNY)"),
                (a["name"],money(a["cents"])+" CNY"),(b["name"],money(b["cents"])+" CNY"),
                (EN["差额（B 减 A）"],money(receipt["differenceCents"])+" CNY"),(EN["待核实项"],str(receipt["unresolved"]))]
    basis = "含税" if receipt["basis"] == "gross" else "未税"
    return [("比较口径", basis + "金额（人民币）"),
            (a["name"], money(a["cents"]) + " 元"),
            (b["name"], money(b["cents"]) + " 元"),
            ("差额（B 减 A）", money(receipt["differenceCents"]) + " 元"),
            ("待核实项", str(receipt["unresolved"]))]


def grouped(material):
    amounts = defaultdict(lambda: [0, 0])
    for n, (_, lines, _) in enumerate(material):
        for code, value, *_ in lines:
            if value is not None:
                amounts[code][n] += value
    return amounts


def write_excel(path, receipt, material):
    tr = lambda text:translate(text,receipt.get("language"))
    # Explicit string writes keep item IDs and text beginning with =, + or @ as literals.
    with xlsxwriter.Workbook(str(path), {"strings_to_formulas": False, "strings_to_urls": False}) as book:
        heading = book.add_format({"bold": True, "bg_color": "#345DCC", "font_color": "#FFFFFF"})
        number = book.add_format({"num_format": '#,##0.00;[Red]-#,##0.00;0.00'})
        summary = book.add_worksheet(tr("汇总"))
        detail = book.add_worksheet(tr("按编码比较"))
        summary.set_column(0, 0, 28)
        summary.set_column(1, 1, 24)
        summary.write_row(0, 0, [tr("核对项目"), tr("金额或结果")], heading)
        summary.write_row(1, 0, list(summary_lines(receipt)[0]))
        detail.write_row(0, 0, list(map(tr,["物料编码", "清单 A", "清单 B", "差额（B 减 A）"])), heading)
        detail.set_column(0, 3, 21)
        detail.freeze_panes(1, 1)
        groups = []
        for n, (source, lines, _) in enumerate(material):
            tab = tr("清单") + "AB"[n]
            data = book.add_worksheet(tab)
            data.freeze_panes(1, 1)
            data.set_column(0, 4, 23)
            data.write_row(0, 0, list(map(tr,["物料编码", "折算金额", "原工作表", "原单元格", "待核实原因"])), heading)
            ranges = {}
            for row, (code, cents, sheet, address, problem) in enumerate(sorted(lines, key=lambda x: x[0]), 1):
                data.write_string(row, 0, code)
                if cents is not None:
                    data.write_number(row, 1, cents / 100, number)
                data.write_row(row, 2, [sheet, address, issue_text(problem, receipt.get("language"))])
                ranges.setdefault(code, [row + 1, row + 1])[1] = row + 1
            groups.append(ranges)
            data.autofilter(0, 0, len(lines), 4)
            summary.write_string(2 + n, 0, source["name"])
            summary.write_formula(2 + n, 1, f"=ROUND(SUM('{tab}'!B2:B{len(lines)+1}),2)", number, source["cents"] / 100)
        summary.write_string(4, 0, tr("差额（B 减 A）"))
        summary.write_formula(4, 1, "=ROUND(B4-B3,2)", number, receipt["differenceCents"] / 100)
        summary.write_row(5, 0, [tr("待核实项"), receipt["unresolved"]])
        for row, (code, values) in enumerate(sorted(grouped(material).items()), 1):
            detail.write_string(row, 0, code)
            for n, cents in enumerate(values):
                span = groups[n].get(code)
                if span:
                    tab = tr("清单") + "AB"[n]
                    formula = f"=ROUND(SUM('{tab}'!B{span[0]}:B{span[1]}),2)"
                    detail.write_formula(row, n + 1, formula, number, cents / 100)
                else:
                    detail.write_number(row, n + 1, 0, number)
            detail.write_formula(row, 3, f"=ROUND(C{row+1}-B{row+1},2)", number, (values[1]-values[0])/100)
        issues = book.add_worksheet(tr("待核实"))
        issues.set_column(0, 3, 32)
        issues.write_row(0, 0, list(map(tr,["附件", "工作表", "位置或编码", "原因"])), heading)
        row = 1
        for source, _, problems in material:
            for sheet, address, reason in problems:
                issues.write_row(row, 0, [source["name"], sheet, address, issue_text(reason, receipt.get("language"))])
                row += 1


def write_word(path, rows, notes, language):
    doc = Document()
    normal = doc.styles["Normal"]
    normal.font.name, normal.font.size = FONT, WordPt(11)
    normal.element.get_or_add_rPr().rFonts.set(qn("w:eastAsia"), FONT)
    doc.add_heading(translate("采购清单核对报告",language), 0)
    table = doc.add_table(rows=0, cols=2)
    table.style = "Light Shading Accent 1"
    for label, value in rows:
        a, b = table.add_row().cells
        a.text, b.text = label, value
        b.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.RIGHT
    doc.add_heading(translate("核对依据",language), level=1)
    for note in notes:
        doc.add_paragraph(note)
    doc.save(path)


def write_pdf(path, rows, notes, font, language):
    pdfmetrics.registerFont(TTFont("FreeSeekCJK", str(font)))
    body = ParagraphStyle("body", fontName="FreeSeekCJK", fontSize=11, leading=18, wordWrap="CJK")
    title = ParagraphStyle("title", parent=body, fontSize=20, leading=30, spaceAfter=16)
    paragraph = lambda text: Paragraph(escape(str(text)), body)
    table = Table([[paragraph(k), paragraph(v)] for k, v in rows], colWidths=[215, 215], repeatRows=1)
    table.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                               ("ROWBACKGROUNDS", (0, 0), (-1, -1), [colors.HexColor("#EEF2FC"), colors.white]),
                               ("TOPPADDING", (0, 0), (-1, -1), 9), ("BOTTOMPADDING", (0, 0), (-1, -1), 9)]))
    story = [Paragraph(translate("采购清单核对报告",language), title), table, Spacer(1, 22), Paragraph(translate("核对依据",language), title)]
    story.extend(paragraph(note) for note in notes)
    SimpleDocTemplate(str(path), pagesize=A4, title=translate("采购清单核对报告",language)).build(story)


def write_slides(path, rows, notes, language):
    slides = Presentation()
    slides.slide_width, slides.slide_height = Inches(12), Inches(6.75)
    for heading, entries in [("采购清单核对", rows), ("核对依据", [(str(i+1), v) for i, v in enumerate(notes)])]:
        slide = slides.slides.add_slide(slides.slide_layouts[6])
        title = slide.shapes.add_textbox(Inches(.65), Inches(.35), Inches(10.7), Inches(.8))
        title.text = translate(heading,language)
        p = title.text_frame.paragraphs[0]
        p.font.name, p.font.size, p.font.bold = FONT, Pt(30), True
        table = slide.shapes.add_table(len(entries), 2, Inches(.65), Inches(1.5), Inches(10.7), Inches(4.3)).table
        if heading == "核对依据":
            table.columns[0].width, table.columns[1].width = Inches(1), Inches(9.7)
        for row, pair in zip(table.rows, entries):
            for cell, value in zip(row.cells, pair):
                cell.text = value
                cell.vertical_anchor = MSO_ANCHOR.MIDDLE
                para = cell.text_frame.paragraphs[0]
                para.alignment = PP_ALIGN.CENTER
                para.font.name, para.font.size = FONT, Pt(17 if len(value) < 40 else 13)
    slides.save(path)


def verify_outputs(dest, receipt):
    names = names_for(receipt)
    path = lambda fmt: dest / names[fmt]
    summary_tab = translate("汇总",receipt.get("language"))
    book = load_workbook(path("xlsx"), read_only=True, data_only=True)
    formulas = load_workbook(path("xlsx"), read_only=True, data_only=False)
    try:
        cents = [receipt["sources"][0]["cents"], receipt["sources"][1]["cents"], receipt["differenceCents"]]
        for row, expected in enumerate(cents, 3):
            cell = f"B{row}"
            if (formulas[summary_tab][cell].data_type != "f" or
                    Decimal(str(book[summary_tab][cell].value)) * 100 != expected):
                raise ValueError("Reopened Excel total does not match")
    finally:
        book.close()
        formulas.close()
    word = Document(path("docx"))
    ppt = Presentation(path("pptx"))
    if len(ppt.slides) < 2 or not word.tables:
        raise ValueError("Missing editable report content")
    texts = [" ".join(c.text for table in word.tables for row in table.rows for c in row.cells),
             " ".join(page.extract_text() or "" for page in PdfReader(path("pdf")).pages),
             " ".join(c.text for slide in ppt.slides for shape in slide.shapes if shape.has_table
                      for row in shape.table.rows for c in row.cells)]
    for text in texts:
        if any(money(n) not in text for n in cents) or ("Difference" if receipt.get("language")=="en" else "差额") not in text:
            raise ValueError("A reopened report is missing its amounts")
    return {fmt: fingerprint(path(fmt)) for fmt in names}


def generate(root, font, progress=lambda _stage: None):
    req = json.loads((root / "request.json").read_text(encoding="utf-8"))
    progress("reading")
    receipt, material = reconcile(root, req)
    language = receipt["language"] = "en" if req.get("language") == "en" else "zh"
    names = names_for(receipt)
    dest = root / "out"
    dest.mkdir(exist_ok=True)
    rows = summary_lines(receipt)
    notes = [f"{s['name']}，纳入 {s['rows']} 行。{'原表合计' if s['controlVerified'] else '末笔有效金额'}在 {s['sheet']}!{s['cell']}。" for s in receipt["sources"]]
    notes.append(f"完整原表位置、按编码汇总和待核实项见《{NAMES['xlsx']}》。")
    if receipt["unresolved"]:
        notes.append("本次金额只包括可计算的行。请先处理待核实项，再确认核对结果。")
    if language == "en":
        notes = [f"{s['name']}: {s['rows']} rows. {'Control total' if s['controlVerified'] else 'Last amount'} at {s['sheet']}!{s['cell']}." for s in receipt["sources"]]
        notes.append(f"See {names['xlsx']} for the original cells, item totals and exceptions.")
        if receipt["unresolved"]: notes.append("Amounts cover calculable rows only. Resolve flagged items before confirming the comparison.")
    progress("writing")
    write_excel(dest / names["xlsx"], receipt, material)
    write_word(dest / names["docx"], rows, notes, language)
    write_pdf(dest / names["pdf"], rows, notes, font, language)
    write_slides(dest / names["pptx"], rows, notes, language)
    progress("verifying")
    receipt["outputs"] = verify_outputs(dest, receipt)
    (dest / "receipt.json").write_text(json.dumps(receipt, ensure_ascii=False), encoding="utf-8")
    return receipt


if __name__ == "__main__":
    generate(Path(sys.argv[1]), Path(sys.argv[2]), lambda stage: print(stage,flush=True))
