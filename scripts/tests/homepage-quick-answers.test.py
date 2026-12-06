"""Compare reviewed homepage copy with its baseline: python3 FILE NEW_HTML OLD_HTML."""

import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path


class Page(HTMLParser):
    def __init__(self, text):
        super().__init__(convert_charrefs=True)
        self.tags = []
        self.paragraphs = []
        self.paragraph = None
        self.scripts = []
        self.script = None
        self.feed(text)

    def handle_starttag(self, tag, attrs):
        self.tags.append((tag, attrs))
        if tag == "p":
            self.paragraph = ""
        if tag == "script":
            self.script = [dict(attrs), ""]

    def handle_data(self, text):
        if self.paragraph is not None:
            self.paragraph += text
        if self.script is not None:
            self.script[1] += text

    def handle_endtag(self, tag):
        if tag == "p" and self.paragraph is not None:
            self.paragraphs.append(self.paragraph)
            self.paragraph = None
        if tag == "script" and self.script is not None:
            self.scripts.append(self.script)
            self.script = None


new_text, old_text = (Path(p).read_text() for p in sys.argv[1:3])
new, old = Page(new_text), Page(old_text)
assert new.tags == old.tags, "Markup, metadata attributes or link destinations changed"
assert new.scripts == old.scripts, "Tracking or structured data changed"
assert len(new.paragraphs) == len(old.paragraphs)
changes = [(a, b) for a, b in zip(old.paragraphs, new.paragraphs) if a != b]
assert len(changes) == 3, "Expected exactly three revised answer paragraphs"
restored = new_text
for previous, revised in changes:
    restored = restored.replace(revised, previous, 1)
assert restored == old_text, "Unexpected edit outside the three paragraphs"
assert re.findall(r"\d+(?:[.,]\d+)*", new_text) == re.findall(r"\d+(?:[.,]\d+)*", old_text), "Numbers changed"
for attrs, content in new.scripts:
    if attrs.get("type") == "application/ld+json":
        json.loads(content)
for fact in ("2201 East Mills Ave, 2nd Floor, El Paso, TX 79901", "info@jordanliconphotography.com", "+1 915 226 6037", "Professional Photographers of America", "El Paso Hispanic Chamber of Commerce"):
    assert fact in new_text
print("PASS: exactly three copy edits; markup, metadata, links, numbers and scripts unchanged")
