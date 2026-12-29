"""Synthetic, in-memory checks for the private provenance catalog proposal."""

import sqlite3
import unittest
from pathlib import Path


def sql(name):
    return Path(__file__).with_name(name + ".sql").read_text(encoding="utf8")


class Provenance(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(sql("schema"))
        self.db.executescript(sql("example"))
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def inputs(self, revision):
        return self.db.execute(sql("observations"), {"revision": revision}).fetchall()

    def test_multiple_visits_and_public_dates(self):
        sources = self.inputs("splat-v1")
        self.assertEqual([r["source"] for r in sources], ["frame-b", "photo-a", "photo-c"])
        self.assertEqual([r["origin"] for r in sources], ["autumn", "spring", "autumn"])
        self.assertEqual([r["claim"] for r in sources], ["b-clock", "a-exif", "c-unknown"])
        self.assertIsNone(sources[2]["start_us"])
        aerial = self.inputs("map-v1")[0]
        self.assertEqual((aerial["claim"], aerial["source_text"]), ("flight", "2023-05"))
        self.assertIsNone(aerial["start_us"])
        self.assertEqual(aerial["last_day"], "2023-05-31")
        # A clip without an absolute time remains undated, even with a timed frame.
        self.assertIsNone(self.inputs("clip-b")[0]["claim"])
        self.db.execute("INSERT INTO asset VALUES (12,'device-frame',2,'frame',1,NULL,NULL)")
        self.db.execute("INSERT INTO frame_clock VALUES (12,2,'device',9007199254740993,1,1000000000)")
        ticks = self.db.execute("SELECT ticks FROM frame_clock WHERE frame_id=12").fetchone()[0]
        self.assertEqual(ticks, 9007199254740993)
        self.assertIsNone(self.inputs("device-frame")[0]["start_us"])

    def test_identical_bytes_do_not_merge_origins(self):
        self.db.execute("INSERT INTO asset VALUES (12,'copy',2,'photo',1,'bytes-a','item-copy')")
        self.db.execute("""
            INSERT INTO time_claim (revision,asset_id,event,basis,source_text,precision,
                                    first_day,last_day)
            VALUES ('copy-import',12,'imported','import log','2026-01-01','day',
                    '2026-01-01','2026-01-01')
        """)
        self.assertIsNone(self.inputs("copy")[0]["claim"])
        self.assertEqual(self.inputs("photo-a")[0]["claim"], "a-exif")
        self.assertEqual(self.inputs("copy")[0]["origin"], "autumn")
        self.assertEqual(len(self.inputs("splat-v1")), 3)

    def test_patch_mapping_is_local_to_specific_bytes(self):
        def lookup(revision, target, mapping, digest, slot):
            return self.db.execute("""
                SELECT s.revision FROM support_map m
                JOIN asset a ON a.id = m.target_id JOIN asset b ON b.id = m.map_id
                JOIN support_slot p ON p.map_id = m.map_id JOIN asset s ON s.id = p.set_id
                WHERE a.revision = ? AND a.digest = ? AND b.revision = ? AND b.digest = ?
                  AND p.slot = ?
            """, (revision, target, mapping, digest, slot)).fetchone()

        model = ("splat-v1", "bytes-model")
        index = ("splat-support", "bytes-index")
        mask = ("pixel-support", "bytes-mask")
        group = lookup(*model, *index, 1)[0]
        self.assertEqual(group, lookup("map-v1", "bytes-map", *mask, 1)[0])
        self.assertEqual([r["source"] for r in self.inputs(group)], ["frame-b", "photo-a"])
        self.assertIsNone(lookup("splat-v1", "reordered-model", *index, 1))
        self.assertIsNone(lookup(*model, *mask, 1))
        self.assertIsNone(lookup(*model, *index, 0))
        self.assertIsNone(lookup(*model, "different-map", "bytes-index", 1))

    def test_disjoint_acquisitions_and_unzoned_clock(self):
        self.db.execute("""
            INSERT INTO time_claim (revision,asset_id,event,basis,source_text,precision,
                                    first_day,last_day)
            VALUES ('wall',4,'acquired','camera without offset','2025:10:02 16:30:01',
                    'second','2025-10-02','2025-10-02')
        """)
        wall = next(r for r in self.inputs("splat-v1") if r["claim"] == "wall")
        self.assertIsNone(wall["start_us"])
        self.assertEqual(wall["first_day"], "2025-10-02")
        self.db.execute("""
            INSERT INTO time_claim (revision,asset_id,event,basis,source_text,precision,
                                    first_day,last_day)
            VALUES ('flight-2',5,'acquired','flight log','2023-08-10/2023-08-12',
                    'interval','2023-08-10','2023-08-12')
        """)
        windows = [(r["first_day"], r["last_day"]) for r in self.inputs("map-v1")
                   if r["source"] == "aerial"]
        self.assertEqual(windows, [("2023-05-01", "2023-05-31"), ("2023-08-10", "2023-08-12")])

    def test_correction_preserves_alternatives_and_prior_computation(self):
        self.db.execute("INSERT INTO time_input SELECT 7,id FROM time_claim WHERE revision='a-exif'")
        insert = """
            INSERT INTO time_claim
              (revision, asset_id, event, basis, source_text, precision, first_day, last_day, supersedes)
            VALUES (?,1,'acquired','field note',?,'day',?,?,(SELECT id FROM time_claim WHERE revision=?))
        """
        for key, day, prior in [("other", "2025-04-03", None), ("fixed", "2025-04-02", "a-exif")]:
            self.db.execute(insert, (key, day, day, day, prior))
        self.assertEqual([r["claim"] for r in self.inputs("photo-a")], ["fixed", "other"])
        original = self.db.execute("""
            SELECT c.revision FROM time_input t JOIN time_claim c ON c.id = t.claim_id
            WHERE t.output_id=7
        """).fetchone()
        self.assertEqual(original[0], "a-exif")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(insert, ("bad", day, day, day, "flight"))

    def test_reject_inconsistent_dates_and_lineage(self):
        insert = """
            INSERT INTO time_claim
              (revision,asset_id,event,basis,source_text,precision,start_us,end_us,first_day,last_day)
            VALUES ('bad',?,'acquired','test','test',?,?,?,?,?)
        """
        for args in [
            (7, "second", 0, 0, None, None), (1, "unknown", 0, 0, None, None),
            (1, "interval", 2, 1, None, None), (1, "second", 1, None, None, None),
            (1, "day", None, None, "2025-02-29", "2025-03-01"),
            (1, "day", None, None, "2025-03-01", "2025-02-01"),
        ]:
            with self.subTest(args=args), self.assertRaises(sqlite3.IntegrityError):
                self.db.execute(insert, args)
        for command in [
            "UPDATE asset SET digest='changed' WHERE id=7",
            "UPDATE time_claim SET source_text='changed'",
            "INSERT INTO dependency VALUES (7,'member',7)",
            "INSERT INTO dependency VALUES (6,'member',7)",
            "INSERT INTO dependency VALUES (99,'member',1)",
            "INSERT INTO support_slot VALUES (10,0,6)",
            "INSERT INTO support_map VALUES (9,6)",
        ]:
            with self.subTest(command=command), self.assertRaises(sqlite3.IntegrityError):
                self.db.execute(command)

    def test_shared_inputs_and_indexed_lookups(self):
        # 50,000 tiles reuse one set. No per-tile copies of its member list.
        count = 50_000
        self.db.executemany("INSERT INTO asset (id,revision,origin_id,kind,format_version) "
                            "VALUES (?,?,4,'gaussian-tile',1)",
                            ((n + 100, f"t{n}") for n in range(count)))
        self.db.execute("INSERT INTO dependency SELECT id,'training',6 FROM asset WHERE id>=100")
        self.db.execute("INSERT INTO tile SELECT id,'grid-2',2,revision FROM asset WHERE id>=100")
        self.assertEqual(len(self.inputs("t49999")), 3)
        self.assertEqual(self.db.execute("SELECT count(*) FROM time_claim").fetchone()[0], 7)
        for query, index in [
            ("SELECT asset_id FROM tile WHERE grid_revision='grid-2' AND level=2 AND cell='t49999'",
             "tile_location"),
            ("SELECT output_id FROM dependency WHERE input_id=6", "dependency_reverse"),
            ("SELECT id FROM time_claim WHERE event='acquired' AND start_us>1", "claim_clock"),
            ("SELECT id FROM time_claim WHERE event='acquired' AND first_day>'2020'", "claim_calendar"),
        ]:
            plan = " ".join(row[3] for row in self.db.execute("EXPLAIN QUERY PLAN " + query))
            self.assertIn("SEARCH", plan)
            self.assertIn(index, plan)


if __name__ == "__main__":
    unittest.main()
