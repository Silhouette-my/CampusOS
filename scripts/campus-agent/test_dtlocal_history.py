import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("dtlocal_history", Path(__file__).with_name("dtlocal_history.py"))
history = importlib.util.module_from_spec(spec)
spec.loader.exec_module(history)


class HistoryTests(unittest.TestCase):
    def test_readonly_export_keeps_raw_links_and_source_identity(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            database = root / "cache.db"
            with sqlite3.connect(database) as conn:
                conn.execute("CREATE TABLE tbconversation(cid,title,type,status)")
                conn.execute("INSERT INTO tbconversation VALUES ('one','synthetic',2,0)")
                conn.execute("CREATE TABLE tbmsg_127(primaryKey,cid,createdAt,recallStatus,mid,contentType,content,attachments,extension)")
                conn.execute("INSERT INTO tbmsg_127 VALUES (1,'one',?,0,'mid',1,?,?,'')", (
                    history.milliseconds("2026-09-14T00:00:00+08:00"),
                    '{"text":"synthetic task"}', '{"url":"https://example.com/notice"}'))
            # A synthetic dtlocal module: any unexpected sync/decrypt access fails.
            (root / "dtlocal_core.py").write_text('''
from pathlib import Path
from datetime import datetime, timezone
from types import SimpleNamespace
DEC_DB = str(Path(__file__).with_name("cache.db"))
def Account(): return SimpleNamespace(uid="synthetic-account",data_dir="synthetic-directory")
def is_stale(account): return False
def ms_to_iso(value): return datetime.fromtimestamp(value/1000,timezone.utc).isoformat()
def import_parser(account):
    return SimpleNamespace(_parse_message=lambda row,conn: {"text":"synthetic task","sender_name":"fixture","attachments":[]})
''')
            original = database.read_bytes()
            output = root / "private-output"
            summary = history.export_history(root, output, "2026-09-14T00:00:00+08:00", "2026-10-26T00:00:00+08:00")
            self.assertEqual(summary["messageCount"], 1)
            self.assertEqual(database.read_bytes(), original)
            manifest = json.loads((output / "manifest.json").read_text())
            self.assertEqual(manifest["resolvedAccount"]["uid"], "synthetic-account")
            record = json.loads((output / "messages.jsonl").read_text())
            self.assertEqual(record["conversation"]["status"], 0)
            self.assertIn("https://example.com/notice", record["raw"]["attachments"])
            self.assertEqual(os.stat(output).st_mode & 0o777, 0o700)
            self.assertEqual(os.stat(output / "messages.jsonl").st_mode & 0o777, 0o600)

    def test_time_requires_timezone(self):
        with self.assertRaises(ValueError):
            history.milliseconds("2026-09-14T00:00:00")
        self.assertEqual(history.milliseconds("2026-09-14T00:00:00+08:00"), history.milliseconds("2026-09-13T16:00:00Z"))

    def test_all_shards_boundaries_recall_and_no_limit(self):
        with sqlite3.connect(":memory:") as conn:
            conn.row_factory = sqlite3.Row
            for table in ("tbmsg_000", "tbmsg_127"):
                conn.execute(f'CREATE TABLE "{table}" (primaryKey INTEGER, cid TEXT, createdAt INTEGER, recallStatus INTEGER)')
                conn.executemany(f'INSERT INTO "{table}" VALUES (?,?,?,?)', [(i, "cid", 100 + i, 0) for i in range(80)])
                conn.execute(f'INSERT INTO "{table}" VALUES (99,"cid",110,1)')
            rows = list(history.window_rows(conn, 100, 179))
            self.assertEqual(len(rows), 158)
            self.assertEqual({table for table, _ in rows}, {"tbmsg_000", "tbmsg_127"})
            self.assertTrue(all(100 <= row["createdAt"] < 179 and row["recallStatus"] == 0 for _, row in rows))


if __name__ == "__main__":
    unittest.main()
