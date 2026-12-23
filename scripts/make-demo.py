"""Regenerate the synthetic fixtures with reportlab, Pillow and pypdfium2."""
import json
import random
from pathlib import Path
from tempfile import TemporaryDirectory

from PIL import Image, ImageEnhance, ImageFilter
from pypdfium2 import PdfDocument
from reportlab.lib import colors
from reportlab.lib.pagesizes import A5
from reportlab.pdfgen import canvas

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "output" / "pdf"
DEMO = ROOT / "public" / "demo"

CASES = [
    {
        "name": "invoice", "mime": "application/pdf", "file": "output/pdf/invoice.pdf",
        "issues": [],
        "expected": {
            "type": "invoice", "number": "OSK-1042", "date": "2026-03-16",
            "counterparty": "Demo North Supply", "currency": "RUB", "total": "13400.00",
            "items": [
                {"name": "Desk lamp", "quantity": "3", "price": "2400.00", "amount": "7200.00"},
                {"name": "Monitor stand", "quantity": "2", "price": "3100.00", "amount": "6200.00"},
            ],
        },
    },
    {
        "name": "delivery", "mime": "image/png", "file": "public/demo/delivery.png",
        "issues": ["line_amount", "document_total"],
        "expected": {
            "type": "delivery", "number": "ND-0083", "date": "2026-03-18",
            "counterparty": "Demo River Works", "currency": "RUB", "total": "6000.00",
            "items": [
                {"name": "Storage box", "quantity": "4", "price": "950.00", "amount": "3650.00"},
                {"name": "Shelf bracket", "quantity": "2", "price": "1200.00", "amount": "2400.00"},
            ],
        },
    },
    {
        "name": "incomplete", "mime": "application/pdf", "file": "output/pdf/incomplete.pdf",
        "issues": ["date"],
        "expected": {
            "type": "invoice", "number": "OSK-1043", "date": "",
            "counterparty": "Demo North Supply", "currency": "RUB", "total": "1575.00",
            "items": [{"name": "Cable tray", "quantity": "2.5", "price": "630.00", "amount": "1575.00"}],
        },
    },
]


def make_page(path, data):
    page = canvas.Canvas(str(path), pagesize=A5, invariant=1)
    width, height = A5
    accent = colors.HexColor("#202020")
    ink = colors.HexColor("#191919")
    muted = colors.HexColor("#555555")
    page.setTitle("OSK Documents | Synthetic sample")
    page.setFillColor(accent)
    page.roundRect(29, height - 79, 45, 37, 6, fill=1, stroke=0)
    page.setFillColor(colors.white)
    page.setFont("Helvetica-Bold", 14)
    page.drawCentredString(51.5, height - 64, "OSK")
    page.setFillColor(muted)
    page.setFont("Helvetica-Bold", 8)
    page.drawRightString(width - 30, height - 62, "SYNTHETIC TEST DOCUMENT")
    page.setFillColor(ink)
    page.setFont("Helvetica-Bold", 25)
    title = "Invoice" if data["type"] == "invoice" else "Delivery note"
    page.drawString(29, height - 123, title)
    page.setFont("Helvetica", 12)
    page.drawString(29, height - 143, data["number"])
    for x, label, value in [(29, "Supplier", data["counterparty"]), (240, "Document date", data["date"] or "—")]:
        page.setFillColor(muted)
        page.setFont("Helvetica-Bold", 8)
        page.drawString(x, height - 190, label.upper())
        page.setFillColor(ink)
        page.setFont("Helvetica", 11)
        page.drawString(x, height - 207, value)
    page.setFillColor(colors.HexColor("#eeeeee"))
    page.roundRect(29, height - 258, width - 58, 24, 4, fill=1, stroke=0)
    page.setFillColor(accent)
    page.setFont("Helvetica-Bold", 9)
    page.drawString(38, height - 249, "DESCRIPTION")
    for x, label in [(224, "QTY"), (301, "PRICE"), (width - 38, "AMOUNT")]:
        page.drawRightString(x, height - 249, label)
    for index, row in enumerate(data["items"]):
        y = height - 281 - index * 30
        page.setFillColor(ink)
        page.setFont("Helvetica", 11)
        page.drawString(38, y, row["name"])
        for x, key in [(224, "quantity"), (301, "price"), (width - 38, "amount")]:
            page.drawRightString(x, y, row[key])
        page.setStrokeColor(colors.HexColor("#dedede"))
        page.line(29, y - 10, width - 29, y - 10)
    y = height - 303 - len(data["items"]) * 30
    page.setFillColor(accent)
    page.setFont("Helvetica-Bold", 13)
    page.drawString(29, y, "TOTAL")
    page.drawRightString(width - 29, y, f'{data["total"]} {data["currency"]}')
    page.setFillColor(muted)
    page.setFont("Helvetica", 8)
    page.drawString(29, 34, "OSK AI Documents demo / fictional data")
    page.drawRightString(width - 29, 34, "1 / 1")
    page.save()


def make_scan(path, data):
    with TemporaryDirectory() as folder:
        source = Path(folder) / "delivery.pdf"
        make_page(source, data)
        pdf = PdfDocument(source)
        bitmap = pdf[0].render(scale=68 / 72)
        image = bitmap.to_pil().convert("L")
        image = image.rotate(-1.3, resample=Image.Resampling.BICUBIC, expand=False, fillcolor=232)
        image = ImageEnhance.Contrast(image).enhance(0.65).filter(ImageFilter.GaussianBlur(0.65))
        rng = random.Random(83)
        image.putdata([max(0, min(255, px + rng.randint(-7, 7))) for px in image.getdata()])
        image.save(path, optimize=True)
        pdf.close()



def main():
    OUT.mkdir(parents=True, exist_ok=True)
    DEMO.mkdir(parents=True, exist_ok=True)
    for case in CASES:
        path = ROOT / case["file"]
        if case["mime"] == "image/png":
            make_scan(path, case["expected"])
        else:
            make_page(path, case["expected"])
    with (ROOT / "test" / "fixtures.json").open("w") as file:
        json.dump(CASES, file, indent=2)
        file.write("\n")


if __name__ == "__main__":
    main()
