"""Validate the research CSVs offline. Run with --urls to list publisher links."""
import argparse
import csv
from collections import Counter
from datetime import date
from pathlib import Path
import re
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
TOPICS = set("""Agriculture Cover Elevation GIS Geology Hazards History Imagery Maps
                Parks Pollution Sensors Soils Utilities Water Weather Wildlife""".split())
AREAS = set("""AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN
               MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA
               WV WI WY AS GU MP PR VI""".split())
FIELDS = {
    "sources": ("id topic tags source publisher scope coverage contents evidence scale "
                "period access delivery reuse attribution limitation url reference checked"),
    "jurisdictions": "code jurisdiction directory focus url checked",
    "rights": "id basis keep commercial share service conditions url reference checked",
}
DECISIONS = {"Yes", "Conditional", "Review", "No"}
CHOICES = {
    "keep": DECISIONS,
    "commercial": DECISIONS,
    "share": DECISIONS,
    "topic": TOPICS,
    "scope": {"US", "Global", "Regional"},
    "access": {"anonymous", "viewer", "account", "key"},
    "reuse": {"public-domain", "open", "conditional", "check"},
    "evidence": set("measured reported mapped derived modeled mixed directory".split()),
}


def read(name):
    keys = FIELDS[name].split()
    with (ROOT / (name + ".csv")).open(encoding="utf-8", newline="") as file:
        reader = csv.DictReader(file, strict=True)
        if reader.fieldnames != keys:
            raise ValueError(f"{name} needs columns {keys}")
        seen = set()
        urls = set()
        for row in reader:
            key = row[keys[0]]
            where = f"{name}.csv line {reader.line_num} ({key})"
            if None in row or None in row.values():
                raise ValueError(f"{where} has the wrong field count")
            for field, value in row.items():
                if not value and field == "reference":
                    continue
                if (not value or value != value.strip() or value.startswith(("=", "+", "-", "@"))
                        or not value.isprintable()):
                    raise ValueError(f"{where} invalid {field}")
                if field in CHOICES and value not in CHOICES[field]:
                    raise ValueError(f"{where} unknown {field} {value}")
                if field in ("url", "reference"):
                    link = urlsplit(value)
                    if (link.scheme != "https" or not link.hostname or link.username is not None
                            or " " in value or '"' in value):
                        raise ValueError(f"{where} invalid {field}")
            if key in seen or (name != "rights" and row["url"] in urls):
                raise ValueError(f"{where} duplicate ID or primary URL")
            seen.add(key)
            urls.add(row["url"])
            if "id" in row and not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", key):
                raise ValueError(f"{where} invalid ID")
            if "tags" in row and any(not t or t != t.strip().lower() for t in row["tags"].split("|")):
                raise ValueError(f"{where} invalid tags")
            checked = date.fromisoformat(row["checked"])
            if checked.isoformat() != row["checked"] or checked > date.today():
                raise ValueError(f"{where} invalid review date")
            yield row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--urls", action="store_true", help="print only distinct links")
    args = parser.parse_args()
    sources = list(read("sources"))
    areas = list(read("jurisdictions"))
    rights = list(read("rights"))
    mismatch = {r["id"] for r in sources} ^ {r["id"] for r in rights}
    if mismatch:
        raise ValueError(f"Unmatched source and rights IDs {sorted(mismatch)}")
    missing = TOPICS - {r["topic"] for r in sources}
    changed = AREAS ^ {r["code"] for r in areas}
    if missing or changed:
        raise ValueError(f"Missing topics {sorted(missing)}, unexpected or absent areas {sorted(changed)}")
    rows = sources + areas + rights
    links = {r[k] for r in rows for k in ("url", "reference") if r.get(k)}
    if args.urls:
        print(*sorted(links), sep="\n")
        return
    print(f"{len(sources)} sources, {len(areas)} jurisdictions, {len(links)} distinct links")
    for field in ("topic", "scope", "access", "reuse"):
        counts = Counter(r[field] for r in sources)
        print(field, ", ".join(f"{k} {counts[k]}" for k in sorted(counts)))
    for field in ("keep", "commercial", "share"):
        counts = Counter(r[field] for r in rights)
        print(field, ", ".join(f"{k} {counts[k]}" for k in sorted(counts)))
    for r in rows:
        age = (date.today() - date.fromisoformat(r["checked"])).days
        if age >= 180:
            print("Review due", "rights" if "keep" in r else "catalog", r.get("id") or r["code"], r["checked"])


if __name__ == "__main__":
    main()
