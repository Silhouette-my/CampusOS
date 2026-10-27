#!/usr/bin/env python3
"""Explicit, read-only historical export of dtlocal's existing cache.

Never syncs, decrypts, starts a watcher, sends a message, or calls an AI service.
Private output belongs in an ignored local directory, not implementation logs.
"""
import argparse
from collections import Counter
from datetime import datetime
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import sys


def milliseconds(value):
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        raise ValueError("time boundaries must include a timezone")
    return int(parsed.timestamp() * 1000)


def window_rows(conn, since, until):
    """Fixed shard names; inclusive start, exclusive end, no hidden limit."""
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    for number in range(128):
        table = f"tbmsg_{number:03d}"
        if table not in tables:
            continue
        for row in conn.execute(
            f'SELECT * FROM "{table}" WHERE createdAt >= ? AND createdAt < ? '
            'AND recallStatus = 0 ORDER BY createdAt, primaryKey', (since, until)
        ):
            yield table, row


def write_private(path, value):
    with open(path, "x", encoding="utf-8") as handle:
        os.chmod(path, 0o600)
        json.dump(value, handle, ensure_ascii=False, indent=2)
        handle.write("\n")


def export_history(root, output, since_text, until_text):
    since, until = milliseconds(since_text), milliseconds(until_text)
    if since >= until:
        raise ValueError("since must precede until")
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    os.chmod(output, 0o700)
    sys.path.insert(0, str(root))
    spec = importlib.util.spec_from_file_location("campus_dtlocal_core", root / "dtlocal_core.py")
    core = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(core)
    account = core.Account()
    parser = core.import_parser(account)
    database = Path(core.DEC_DB)
    before = database.stat()
    fresh_before = not core.is_stale(account)
    with sqlite3.connect(database.as_uri() + "?mode=ro", uri=True) as source:
        # SQLite backup provides a stable in-memory view; no second plaintext DB.
        conn = sqlite3.connect(":memory:")
        source.backup(conn)
    after = database.stat()
    if (before.st_ino, before.st_size, before.st_mtime_ns) != (after.st_ino, after.st_size, after.st_mtime_ns):
        conn.close()
        raise RuntimeError("cache changed during snapshot; export not published")
    conn.row_factory = sqlite3.Row
    types, counts = Counter(), Counter()
    failures = []
    conversations = {str(r["cid"]): {"title": r["title"] or "", "type": r["type"], "status": r["status"]}
                     for r in conn.execute("SELECT cid,title,type,status FROM tbconversation")}
    messages_path = output / "messages.jsonl"
    with open(messages_path, "x", encoding="utf-8") as handle:
        os.chmod(messages_path, 0o600)
        for table, row in window_rows(conn, since, until):
            identity = f"{table}:{row['primaryKey']}"
            try:
                msg = parser._parse_message(row, conn)
            except (ValueError, TypeError, AttributeError, KeyError, sqlite3.DatabaseError) as exc:
                # Preserve unparsed evidence and explicitly count it, never omit a row.
                msg = None
                failures.append({"sourceId": identity, "errorType": type(exc).__name__})
            cid = str(row["cid"])
            record = {
                "sourceId": identity, "cid": cid, "mid": row["mid"],
                "createdAt": core.ms_to_iso(row["createdAt"]), "createdAtMs": row["createdAt"],
                "conversation": conversations.get(cid), "contentType": row["contentType"],
                "content": msg["text"] if msg else None,
                "senderName": msg["sender_name"] if msg else None,
                "attachments": msg["attachments"] if msg else None,
                "raw": {key: row[key] for key in ("content", "attachments", "extension")},
                "parseStatus": "ok" if msg else "failed",
            }
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
            counts[cid] += 1
            types[str(row["contentType"])] += 1
    conn.close()
    manifest = {
        "version": 1, "source": "dtlocal-existing-cache", "sinceInclusive": since_text,
        "untilExclusive": until_text, "readOnly": True, "syncPerformed": False,
        "resolvedAccount": {"uid": str(account.uid), "dataDirectory": account.data_dir},
        "cachePath": str(database),
        "cacheStat": {"inode": before.st_ino, "bytes": before.st_size, "mtimeNs": before.st_mtime_ns},
        "freshAtSnapshot": fresh_before, "messageCount": sum(counts.values()),
        "conversationCount": len(counts), "contentTypes": dict(types),
        "parseFailures": failures,
        "conversations": [{"cid": cid, **(conversations.get(cid) or {}), "count": count}
                          for cid, count in counts.items()],
        "coverage": "all non-recalled rows in all existing message shards within window; local cache only",
        "limitations": ["unsynced server history is unavailable", "image/voice/file contents are not OCR/transcribed/read"],
    }
    write_private(output / "manifest.json", manifest)
    return {key: manifest[key] for key in ("messageCount", "conversationCount", "freshAtSnapshot", "contentTypes")} | {"parseFailureCount": len(failures)}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--dtlocal-root", type=Path, required=True)
    cli.add_argument("--output", type=Path, required=True)
    cli.add_argument("--since", required=True)
    cli.add_argument("--until", required=True, help="exclusive, timezone required")
    args = cli.parse_args()
    print(json.dumps(export_history(args.dtlocal_root.resolve(), args.output.resolve(), args.since, args.until), ensure_ascii=False))


if __name__ == "__main__":
    main()
