"""Has Paperless-ngx get the text, the searchable PDF and the thumbnail of a paper from the papers service.

Nothing is read here. When the service is off, a new paper goes in without a text, and the service finds it there
later and asks Paperless to process it again.
"""

import base64
import logging
import os
import shutil
import tempfile
from io import BytesIO
from pathlib import Path

import httpx
from django.conf import settings
from django.utils import timezone
from PIL import Image

from documents.parsers import ParseError
from paperless.parsers.utils import extract_pdf_metadata, get_page_count_for_pdf

log = logging.getLogger("paperless.parsing.papers")

PDF = "application/pdf"
# The service reads at most a few pages while Paperless waits. Paperless itself stops a task after 30 minutes.
TIMEOUT = httpx.Timeout(1500, connect=5)


class PapersParser:
    name = "Papers"
    version = "1.0.0"
    author = "nepeat"
    url = "https://github.com/nepeat/nepeat/tree/master/aislop/papers"

    can_produce_archive = True
    requires_pdf_rendition = False

    @classmethod
    def supported_mime_types(cls):
        return {PDF: ".pdf", "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}

    @classmethod
    def score(cls, mime_type, filename, path=None):
        return 100 if os.getenv("PAPERS_URL") else None

    def __init__(self, logging_group=None):
        settings.SCRATCH_DIR.mkdir(parents=True, exist_ok=True)
        self._dir = Path(tempfile.mkdtemp(prefix="papers-", dir=settings.SCRATCH_DIR))
        self._answer = None

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        shutil.rmtree(self._dir, ignore_errors=True)

    def configure(self, context):
        pass

    def parse(self, document_path, mime_type, *, produce_archive=True):
        self._answer = self._ask(document_path, produce_archive)

    def _ask(self, path, pdf):
        try:
            with path.open("rb") as file:
                answer = httpx.post(
                    f"{os.environ['PAPERS_URL']}/paperless/read",
                    params={"pdf": str(pdf).lower()},
                    headers={"Authorization": f"Bearer {os.environ['PAPERS_KEY']}"},
                    content=file,
                    timeout=TIMEOUT,
                )
            answer.raise_for_status()
            if answer.status_code == httpx.codes.OK:
                return answer.json()
            reason = "it is long and will be read later"
        except httpx.HTTPError as error:
            reason = str(error)
        # A new paper is a copy in the scratch folder. One that Paperless already has keeps its text when this fails.
        if not Path(path).is_relative_to(settings.SCRATCH_DIR):
            raise ParseError(f"The papers service gave no text: {reason}")
        log.warning("The paper goes in without a text for now: %s", reason)
        return {}

    def get_text(self):
        return self._answer.get("text", "")

    def get_date(self):
        # Paperless would guess one otherwise. The papers service writes the right one when it knows it.
        return timezone.now()

    def get_archive_path(self):
        if not self._answer.get("pdf"):
            return None
        path = self._dir / "archive.pdf"
        path.write_bytes(base64.b64decode(self._answer["pdf"]))
        return path

    def get_page_count(self, document_path, mime_type):
        return get_page_count_for_pdf(document_path) if mime_type == PDF else 1

    def get_thumbnail(self, document_path, mime_type):
        # Paperless can ask for it without having the paper parsed.
        if self._answer is None:
            self._answer = self._ask(document_path, pdf=False)
        path = self._dir / "thumbnail.webp"
        if self._answer.get("thumbnail"):
            with Image.open(BytesIO(base64.b64decode(self._answer["thumbnail"]))) as picture:
                picture.save(path, "WEBP", quality=80)
        else:
            Image.new("RGB", (500, 700), "white").save(path, "WEBP")
        return path

    def extract_metadata(self, document_path, mime_type):
        return extract_pdf_metadata(document_path) if mime_type == PDF else []
