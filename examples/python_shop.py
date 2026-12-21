"""Exercise the Node CLI against two standard-library Python receivers."""

import json
import re
import sqlite3
import subprocess
import threading
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory


class Shop(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        key = self.headers.get("Idempotency-Key", "")
        if (self.path != "/orders" or "Origin" in self.headers
                or not re.fullmatch(r"test_[a-f0-9-]{36}", key)):
            return self.send_error(400)
        length = self.headers.get("Content-Length", "")
        if not re.fullmatch(r"[0-9]{1,5}", length) or int(length) > 16384:
            return self.send_error(413)
        try:
            body = json.loads(self.rfile.read(int(length)))
        except (ValueError, UnicodeError):
            return self.send_error(400)
        if not isinstance(body, dict) or body.get("id") != key:
            return self.send_error(400)
        with closing(sqlite3.connect(self.server.database)) as db, db:
            db.execute("INSERT OR IGNORE INTO orders VALUES (?)", (key,))
        self.send_response(204)
        self.end_headers()


def experiment(folder, protected, run=None):
    path = folder / ("unique.sqlite" if protected else "broken.sqlite")
    with closing(sqlite3.connect(path)) as db:
        db.execute("CREATE TABLE orders(event TEXT NOT NULL" + (" UNIQUE" if protected else "") + ")")
    with ThreadingHTTPServer(("127.0.0.1", 0), Shop) as server:
        server.database = path
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            url = f"http://127.0.0.1:{server.server_port}/orders"
            args = ["replay-run", run] if protected else ["search", "--concurrency", "6"]
            cli = Path(__file__).resolve().parents[1] / "cli.js"
            result = subprocess.run(["node", cli, *args, url, "--sqlite", path],
                                    cwd=folder, capture_output=True, text=True, timeout=30)
        finally:
            server.shutdown()
            thread.join()
    report = json.loads(result.stdout)
    row = report["rows"][0]
    with closing(sqlite3.connect(path)) as db:
        count = db.execute("SELECT count(*) FROM orders WHERE event=?", (row["id"],)).fetchone()[0]
    expected = (2, 1, 2) if protected else (1, 6, 6)
    if (result.returncode, count, len(row["attempts"])) != expected or row["count"] != count:
        raise RuntimeError(f"Unexpected result {result.returncode}, count {count}. {result.stderr}")
    if not protected and len(report["reduced"]["order"]) != 2:
        raise RuntimeError("Missing two-delivery reproduction")
    print(f"{path.stem} | {len(row['attempts'])} deliveries | {count} saved | exit {result.returncode}")
    return report["run"]


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        root = Path(directory)
        experiment(root, True, experiment(root, False))
