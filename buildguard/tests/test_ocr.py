"""OCR-path tests: the upload guards in ocr_image_bytes / ocr_pdf_bytes, and a real
end-to-end Stage 1 run (rendered bill -> Tesseract -> extract_line_items).

The guard tests need only Pillow + PyMuPDF. The end-to-end tests need the tesseract
binary: they skip locally when it is missing, but never in CI (CI installs it, and a
silently-skipped OCR test would be worse than a failing one)."""

import io
from contextlib import contextmanager
from pathlib import Path
import os
import shutil
import sys

import fitz  # PyMuPDF
import pytest
from fastapi import HTTPException
from PIL import Image, ImageDraw, ImageFont

import backend

needs_tesseract = pytest.mark.skipif(
    shutil.which("tesseract") is None and not os.environ.get("CI"),
    reason="tesseract binary not installed",
)

BILL_LINES = [
    "ST. MARY HOSPITAL  AUSTIN TX 78704",
    "Account No 45219",
    "99213 Office visit, established patient 250.00",
    "70450 CT head without contrast 1,450.00",
    "36415 Routine venipuncture 22.00",
    "TOTAL CHARGES 1,722.00",
]
EXPECTED = [("99213", 250.0), ("70450", 1450.0), ("36415", 22.0)]


def png_bytes(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def render_bill_png() -> bytes:
    font = ImageFont.load_default(size=32)
    img = Image.new("RGB", (1400, 80 + 60 * len(BILL_LINES)), "white")
    draw = ImageDraw.Draw(img)
    for i, line in enumerate(BILL_LINES):
        draw.text((40, 40 + 60 * i), line, fill="black", font=font)
    return png_bytes(img)


def make_pdf(pages=1, width=612, height=792, lines=()) -> bytes:
    doc = fitz.open()
    for _ in range(pages):
        page = doc.new_page(width=width, height=height)
        for i, line in enumerate(lines):
            page.insert_text((50, 80 + 24 * i), line, fontsize=14)
    data = doc.tobytes()
    doc.close()
    return data


@contextmanager
def no_file_writes():
    """Let this process and anything it starts write zero bytes to any file (pipes still
    work). Privacy says a bill is never written to disk, and a temp file that is deleted
    afterwards leaves nothing to find, so the write itself has to be what fails."""
    resource = pytest.importorskip("resource", reason="file-size limits need Linux or macOS")
    soft, hard = resource.getrlimit(resource.RLIMIT_FSIZE)
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, hard))
    try:
        yield
    finally:
        resource.setrlimit(resource.RLIMIT_FSIZE, (soft, hard))


@pytest.fixture
def fake_tesseract(tmp_path, monkeypatch):
    """A stand-in `tesseract` that says what it was given, so these run without the real one."""
    if sys.platform == "win32":
        pytest.skip("the stand-in is a POSIX script")

    def install(body):
        exe = tmp_path / "tesseract"
        exe.write_text(f"#!{sys.executable}\nimport sys\n{body}\n")
        exe.chmod(0o755)
        monkeypatch.setenv("PATH", str(tmp_path))

    install(
        "from PIL import Image\n"
        "img = Image.open(sys.stdin.buffer)\n"
        "print('args', *sys.argv[1:])\n"
        "print('size', *img.size)\n"
        "print('corner', *img.convert('RGB').getpixel((0, 0)))"
    )
    return install


def extracted(text):
    return [(i["code"], i["charged"]) for i in backend.extract_line_items(text)]


class TestImageGuards:
    def test_unreadable_image_is_a_400(self):
        with pytest.raises(HTTPException) as exc:
            backend.ocr_image_bytes(b"\x89PNG\r\n\x1a\n" + b"truncated garbage")
        assert exc.value.status_code == 400

    def test_oversized_dimension_rejected_before_decode(self):
        img = Image.new("1", (backend.MAX_IMAGE_DIMENSION + 1, 1))
        with pytest.raises(HTTPException) as exc:
            backend.ocr_image_bytes(png_bytes(img))
        assert exc.value.status_code == 400
        assert "too large" in exc.value.detail

    @pytest.mark.filterwarnings("ignore::PIL.Image.DecompressionBombWarning")  # expected: it is one
    def test_pixel_bomb_rejected_before_decode(self):
        # Each side is under the dimension cap; the area is not. A 1-bit PNG this size
        # is a few KB on the wire and ~45 MP once decoded.
        img = Image.new("1", (9_000, 5_000))
        with pytest.raises(HTTPException) as exc:
            backend.ocr_image_bytes(png_bytes(img))
        assert exc.value.status_code == 400


class TestPdfGuards:
    def test_corrupt_pdf_is_a_400(self):
        with pytest.raises(HTTPException) as exc:
            backend.ocr_pdf_bytes(b"%PDF-1.7 not really a pdf")
        assert exc.value.status_code == 400

    def test_page_cap_enforced_before_rendering(self):
        with pytest.raises(HTTPException) as exc:
            backend.ocr_pdf_bytes(make_pdf(pages=backend.MAX_PDF_PAGES + 1))
        assert exc.value.status_code == 400
        assert str(backend.MAX_PDF_PAGES) in exc.value.detail

    def test_giant_page_rejected_before_rasterizing(self):
        # 14400pt at 200 DPI projects to 40,000 px: over the dimension cap.
        with pytest.raises(HTTPException) as exc:
            backend.ocr_pdf_bytes(make_pdf(width=14_400, height=200))
        assert exc.value.status_code == 400
        assert "too large" in exc.value.detail


class TestBillNeverTouchesDisk:
    """The Privacy page's promise, for the OCR step."""

    def test_image_goes_to_tesseract_without_a_file(self, fake_tesseract):
        data = png_bytes(Image.new("RGB", (300, 200), (10, 20, 30)))
        with no_file_writes():
            text = backend.ocr_image_bytes(data)
        assert text.splitlines() == ["args stdin stdout --psm 4", "size 300 200", "corner 10 20 30"]

    def test_pdf_pages_go_to_tesseract_without_a_file(self, fake_tesseract):
        with no_file_writes():
            text = backend.ocr_pdf_bytes(make_pdf(pages=2))
        assert text.count("args stdin stdout --psm 4") == 2
        assert text.count("size 1700 2200") == 2  # US Letter at 200 DPI


class TestTesseractInput:
    """Image kinds people upload that need converting on the way to Tesseract."""

    def test_transparent_background_becomes_white(self, fake_tesseract):
        # Left transparent, black text would sit on black.
        text = backend.ocr_image_bytes(png_bytes(Image.new("RGBA", (30, 20), (0, 0, 0, 0))))
        assert "corner 255 255 255" in text

    def test_cmyk_jpeg_is_readable(self, fake_tesseract):
        buf = io.BytesIO()
        Image.new("CMYK", (30, 20)).save(buf, format="JPEG")
        assert "size 30 20" in backend.ocr_image_bytes(buf.getvalue())

    def test_multi_picture_phone_jpeg_is_readable(self, fake_tesseract):
        # Some phones save a second picture inside the JPEG; Pillow calls that format MPO.
        buf = io.BytesIO()
        Image.new("RGB", (30, 20)).save(buf, format="MPO", save_all=True, append_images=[Image.new("RGB", (8, 8))])
        assert backend.sniff_file_type(buf.getvalue()) == "jpeg"
        assert "size 30 20" in backend.ocr_image_bytes(buf.getvalue())


class TestTesseractFailure:
    def test_image_is_a_400_without_tesseracts_output(self, fake_tesseract):
        fake_tesseract("sys.stdin.buffer.read(); print('JANE EXAMPLE'); sys.exit('JANE EXAMPLE')")
        with pytest.raises(HTTPException) as exc:
            backend.ocr_image_bytes(png_bytes(Image.new("RGB", (30, 20))))
        assert exc.value.status_code == 400
        assert "JANE" not in exc.value.detail

    def test_unreadable_pdf_page_is_skipped(self, fake_tesseract):
        fake_tesseract("sys.stdin.buffer.read(); sys.exit(1)")
        assert backend.ocr_pdf_bytes(make_pdf()) == "--- Page 1 ---\n"


# A browser-rendered ruled table with a narrow Qty column (all data made up). The
# default page segmentation dropped its Qty column on Tesseract 5.3; PIL-drawn tables
# didn't reproduce that, so this is the real image.
RULED_TABLE_BILL = Path(__file__).parent / "fixtures" / "ruled_table_bill.png"


@needs_tesseract
class TestStage1EndToEnd:
    """Real OCR on a synthetic bill. The header, account and total lines carry 5-digit
    numbers next to money-shaped values, so these also prove the non-item filters hold
    on actual Tesseract output, not just on hand-typed strings."""

    def test_real_tesseract_writes_no_file_either(self):
        with no_file_writes():
            assert extracted(backend.ocr_image_bytes(render_bill_png())) == EXPECTED
            assert extracted(backend.ocr_pdf_bytes(make_pdf(lines=BILL_LINES))) == EXPECTED

    def test_png_bill(self):
        text = backend.ocr_image_bytes(render_bill_png())
        assert extracted(text) == EXPECTED

    def test_ruled_table_keeps_the_qty_column(self):
        items = backend.extract_line_items(backend.ocr_image_bytes(RULED_TABLE_BILL.read_bytes()))
        by_code = {i["code"]: i for i in items}
        assert by_code["85025"]["charged"] == 90.0
        assert by_code["85025"]["units_hint"] == 3
        assert by_code["99213"]["units_hint"] is None
        assert by_code["70450"]["charged"] == 1450.0

    def test_pdf_bill(self):
        text = backend.ocr_pdf_bytes(make_pdf(lines=BILL_LINES))
        assert text.startswith("--- Page 1 ---")
        assert extracted(text) == EXPECTED
