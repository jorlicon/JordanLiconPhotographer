"""Check homepage metadata; optional second argument is the unchanged baseline HTML."""

import json
import sys
from html.parser import HTMLParser
from pathlib import Path


class Page(HTMLParser):
    def __init__(self, text):
        super().__init__(convert_charrefs=True)
        self.meta = []
        self.canonicals = []
        self.scripts = []
        self.script = None
        self.feed(text)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "meta":
            self.meta.append(attrs)
        if tag == "link" and attrs.get("rel") == "canonical":
            self.canonicals.append(attrs.get("href"))
        if tag == "script":
            self.script = [attrs, ""]

    def handle_data(self, data):
        if self.script is not None:
            self.script[1] += data

    def handle_endtag(self, tag):
        if tag == "script" and self.script is not None:
            self.scripts.append(self.script)
            self.script = None


root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path.cwd()
text = (root / "index.html").read_text()
page = Page(text)
descriptions = [m["content"] for m in page.meta if m.get("name") == "description"]
assert len(descriptions) == 1 and 50 <= len(descriptions[0]) <= 160
assert "El Paso" in descriptions[0] and "headshots" in descriptions[0]
assert page.canonicals == ["https://www.jordanliconphotography.com/"]
assert not any("noindex" in m.get("content", "") for m in page.meta if m.get("name") == "robots")
schemas = [json.loads(s) for a, s in page.scripts if a.get("type") == "application/ld+json"]
businesses = [n for data in schemas for n in data.get("@graph", []) if n.get("@id") == "https://www.jordanliconphotography.com/#business"]
assert len(businesses) == 1
business = businesses[0]
assert set(business["@type"]) == {"Organization", "LocalBusiness", "ProfessionalService"}
assert business["name"] == "Jordan Licon Photography"
assert business["url"] == page.canonicals[0]
assert business["logo"].startswith(page.canonicals[0])
assert "https://www.instagram.com/jordanliconphotography/" in business["sameAs"]
assert "https://www.facebook.com/JordanLiconPhotography/" in business["sameAs"]
if len(sys.argv) > 2:
    baseline = Path(sys.argv[2]).read_text()
    old = Page(baseline)
    assert text.split("</head>", 1)[1] == baseline.split("</head>", 1)[1], "Visible page or body scripts changed"
    normalized = text.replace(descriptions[0], next(m["content"] for m in old.meta if m.get("name") == "description"), 1)
    normalized = normalized.replace('"@type":["Organization","LocalBusiness","ProfessionalService"]', '"@type":["LocalBusiness","ProfessionalService"]', 1)
    assert normalized == baseline, "Unexpected change outside the two metadata fixes"
print("PASS: description, JSON-LD, single business entity, canonical, indexability and baseline preservation")
