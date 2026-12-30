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
    "imagery-jurisdictions": ("code product edition coverage native_m season accuracy delivery status "
                             "rights action publisher_url service_url terms_url reviewed"),
    "imagery-deliveries": ("id product delivery publisher region native_m grid acquisition live "
                           "browser_cache persistent_cache storage commercial offline derived sharing "
                           "exports redistribution training attribution conditions traffic cost refresh "
                           "url terms_url checked"),
}
DECISIONS = {"Yes", "Conditional", "Review", "No"}
CHOICES = {
    "status": {"verified-product", "unavailable", "unverified", "blocked", "duplicate", "research-only"},
    "live": {"Display", "Analysis", "Catalog", "Original", "Off"},
    "browser_cache": {"No", "Memory"},
    "persistent_cache": {"No"},
    "storage": {"No", "Original"},
    "offline": {"No", "Original"},
    "derived": {"No", "Screen", "View", "Original"},
    "sharing": {"No", "Original"},
    "exports": {"No", "Original", "Print"},
    "redistribution": {"No"},
    "training": {"No"},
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
                if field in ("url", "reference") or field.endswith("_url"):
                    if (name == "imagery-jurisdictions" and value == "unknown"
                            and field in ("terms_url", "service_url")):
                        continue
                    link = urlsplit(value)
                    if (link.scheme != "https" or not link.hostname or link.username is not None
                            or " " in value or '"' in value):
                        raise ValueError(f"{where} invalid {field}")
            if key in seen or (name in ("sources", "jurisdictions") and row["url"] in urls):
                raise ValueError(f"{where} duplicate ID or primary URL")
            seen.add(key)
            urls.add(row.get("url"))
            if "id" in row and not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", key):
                raise ValueError(f"{where} invalid ID")
            if "tags" in row and any(not t or t != t.strip().lower() for t in row["tags"].split("|")):
                raise ValueError(f"{where} invalid tags")
            raw_date = row.get("reviewed") or row["checked"]
            checked = date.fromisoformat(raw_date)
            if checked.isoformat() != raw_date or checked > date.today():
                raise ValueError(f"{where} invalid review date")
            yield row


def check_imagery(products, regions, deliveries):
    changed = AREAS ^ {r["code"] for r in regions}
    if changed:
        raise ValueError(f"Unexpected or absent imagery areas {sorted(changed)}")
    for record in deliveries:
        key = record["id"]
        if record["product"] not in products:
            raise ValueError(f"Unmatched imagery product for {key}")
        live = record["live"]
        original = live == "Original"
        if original != (key in {"usgs-overview", "fpac-overview", "s2-overview"}):
            raise ValueError(f"Unexpected saved image path {key}")
        copy = "Original" if original else "No"
        export = "Print" if key == "worldcover-reference" and live == "Display" else copy
        if record["exports"] != export or any(record[k] != copy for k in ("offline", "storage", "sharing")):
            raise ValueError(f"Unreviewed imagery destination for {key}")
        expected = {"Original": "Original", "Analysis": "Screen", "Display": "View"}.get(live, "No")
        if (record["derived"] != expected or record["browser_cache"] != ("No" if live == "Off" else "Memory")
                or record["commercial"] != ("No" if live == "Off" else "Review")):
            raise ValueError(f"Unexpected live imagery permissions for {key}")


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
    regions = list(read("imagery-jurisdictions"))
    deliveries = list(read("imagery-deliveries"))
    check_imagery({r["id"] for r in sources}, regions, deliveries)
    rows = sources + areas + rights + regions + deliveries
    links = {v for row in rows for k, v in row.items()
             if (k in ("url", "reference") or k.endswith("_url")) and v and v != "unknown"}
    if args.urls:
        print(*sorted(links), sep="\n")
        return
    print(f"{len(sources)} sources, {len(areas)} jurisdictions, {len(links)} distinct links")
    print(f"{len(regions)} imagery areas, {len(deliveries)} delivery decisions")
    for field in ("topic", "scope", "access", "reuse"):
        counts = Counter(r[field] for r in sources)
        print(field, ", ".join(f"{k} {counts[k]}" for k in sorted(counts)))
    for field in ("keep", "commercial", "share"):
        counts = Counter(r[field] for r in rights)
        print(field, ", ".join(f"{k} {counts[k]}" for k in sorted(counts)))
    for r in rows:
        stamp = r.get("reviewed") or r["checked"]
        age = (date.today() - date.fromisoformat(stamp)).days
        if age >= 180:
            print("Review due", "rights" if "keep" in r else "catalog", r.get("id") or r["code"], stamp)


if __name__ == "__main__":
    main()
