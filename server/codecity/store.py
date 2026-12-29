"""Code City's own SQLite state: analysis cache, persisted geography, player decisions.

Geography (islands, areas, lots, placements, bridges and the gates they carry) is versioned per project in
`layout_meta` and discarded when the layout model changes (`layout.LAYOUT_VERSION`); the `districts`, `cities` and
`gates` tables are leftovers of earlier layout versions (emptied, never read). `areas.moved` marks an area placed by
hand and `placements.size, depth` are a homestead's footprint (width, depth; depth NULL: square) and `house` the edge of its house (NULL: the footprint). `areas.plan_x, plan_z` keep the corner the planner gave it before its first manual move (added to older files
by `ALTER TABLE`; NULL when never moved or moved before they existed). `parked_lots` keeps the empty lots (and the
placements of deleted files on them) that a moved sub-area covered, so they come back when the ground is free again.
Turns and decisions never depend on the geography and are kept."""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS analysis_cache (blob TEXT, version TEXT, kind TEXT, data TEXT,
    PRIMARY KEY (blob, version, kind));
CREATE TABLE IF NOT EXISTS cities (project TEXT, name TEXT, x REAL, z REAL, w REAL, d REAL, d0 REAL,
    annex_x REAL, annex_z REAL, annex_row REAL, created_at REAL, PRIMARY KEY (project, name));
CREATE TABLE IF NOT EXISTS districts (project TEXT, id TEXT, city TEXT, name TEXT, rules TEXT,
    x REAL, z REAL, w REAL, d REAL, cols INTEGER, rows INTEGER, created_at REAL, PRIMARY KEY (project, id));
CREATE TABLE IF NOT EXISTS placements (project TEXT, path TEXT, district TEXT, lot INTEGER, size REAL,
    present INTEGER, created_at REAL, removed_at REAL, PRIMARY KEY (project, path));
CREATE INDEX IF NOT EXISTS placements_lot ON placements (project, district, lot);
CREATE TABLE IF NOT EXISTS gates (project TEXT, id TEXT, city TEXT, side TEXT, slot INTEGER, x REAL, z REAL,
    width REAL, created_at REAL, PRIMARY KEY (project, id));
CREATE TABLE IF NOT EXISTS areas (project TEXT, id TEXT, city TEXT, path TEXT, name TEXT, parent TEXT,
    x REAL, z REAL, w REAL, d REAL, central INTEGER, annex INTEGER, created_at REAL, moved INTEGER DEFAULT 0,
    plan_x REAL, plan_z REAL, PRIMARY KEY (project, id));
CREATE TABLE IF NOT EXISTS islands (project TEXT, name TEXT, role TEXT, side INTEGER, lattice REAL, created_at REAL,
    PRIMARY KEY (project, name));
CREATE TABLE IF NOT EXISTS bridges (project TEXT, id TEXT, city TEXT, to_city TEXT, pos REAL, pier INTEGER,
    created_at REAL, PRIMARY KEY (project, id));
CREATE TABLE IF NOT EXISTS bridge_gates (project TEXT, gate TEXT, bridge TEXT, slot INTEGER, PRIMARY KEY (project, gate));
CREATE TABLE IF NOT EXISTS resources (project TEXT, id TEXT, city TEXT, x REAL, z REAL, w REAL, d REAL,
    created_at REAL, PRIMARY KEY (project, id));
CREATE TABLE IF NOT EXISTS lots (project TEXT, area TEXT, idx INTEGER, x REAL, z REAL, w REAL, d REAL,
    PRIMARY KEY (project, area, idx));
CREATE TABLE IF NOT EXISTS parked_lots (project TEXT, area TEXT, idx INTEGER, x REAL, z REAL, w REAL, d REAL,
    placements TEXT, PRIMARY KEY (project, area, idx));
CREATE TABLE IF NOT EXISTS layout_meta (project TEXT PRIMARY KEY, version INTEGER, updated_at REAL);
CREATE TABLE IF NOT EXISTS turns (project TEXT, pr TEXT, phase TEXT, updated_at REAL, PRIMARY KEY (project, pr));
CREATE TABLE IF NOT EXISTS decisions (project TEXT, pr TEXT, event TEXT, action TEXT, updated_at REAL,
    PRIMARY KEY (project, pr, event));
CREATE TABLE IF NOT EXISTS flow_rules (project TEXT, id TEXT, from_area TEXT, to_area TEXT, verdict TEXT, note TEXT,
    created_at REAL, PRIMARY KEY (project, from_area, to_area));
CREATE TABLE IF NOT EXISTS ignored_findings (project TEXT, key TEXT, at REAL, PRIMARY KEY (project, key));
CREATE TABLE IF NOT EXISTS tour_ratings (project TEXT, stop TEXT, rating TEXT, rated_at REAL,
    PRIMARY KEY (project, stop));
"""


class Store:
    def __init__(self, path: str | Path):
        path = Path(path)
        if str(path) != ":memory:":
            path.parent.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.conn = sqlite3.connect(str(path), check_same_thread=False, isolation_level=None)
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute("PRAGMA synchronous=NORMAL")
        self.conn.executescript(SCHEMA)
        cols = {r[1] for r in self.conn.execute("PRAGMA table_info(areas)")}
        if "moved" not in cols:
            self.conn.execute("ALTER TABLE areas ADD COLUMN moved INTEGER DEFAULT 0")
        for col in ("plan_x", "plan_z"):
            if col not in cols:
                self.conn.execute(f"ALTER TABLE areas ADD COLUMN {col} REAL")
        pcols = {r[1] for r in self.conn.execute("PRAGMA table_info(placements)")}
        for col in ("house", "depth"):
            if col not in pcols:
                self.conn.execute(f"ALTER TABLE placements ADD COLUMN {col} REAL")

    def close(self):
        with self.lock:
            self.conn.close()

    def q(self, sql: str, args=()) -> list[tuple]:
        with self.lock:
            return self.conn.execute(sql, args).fetchall()

    def x(self, sql: str, args=()) -> None:
        with self.lock:
            self.conn.execute(sql, args)

    def tx(self):
        return _Tx(self)

    # -- analysis cache -------------------------------------------------------------------------------------------
    def cache_get_many(self, blobs: list[str], version: str, kind: str) -> dict[str, dict]:
        out = {}
        with self.lock:
            for i in range(0, len(blobs), 500):
                chunk = blobs[i:i + 500]
                qs = ",".join("?" * len(chunk))
                for blob, data in self.conn.execute(
                        f"SELECT blob, data FROM analysis_cache WHERE version=? AND kind=? AND blob IN ({qs})",
                        [version, kind, *chunk]):
                    out[blob] = json.loads(data)
        return out

    def cache_put_many(self, rows: list[tuple[str, dict]], version: str, kind: str) -> None:
        with self.lock:
            self.conn.execute("BEGIN")
            self.conn.executemany("INSERT OR REPLACE INTO analysis_cache VALUES (?,?,?,?)",
                                  [(b, version, kind, json.dumps(d, separators=(",", ":"))) for b, d in rows])
            self.conn.execute("COMMIT")

    def cache_prune(self, keep: list[str]) -> int:
        """Drop analysis results of other analyzer versions (they can never be read again)."""
        with self.lock:
            qs = ",".join("?" * len(keep))
            cur = self.conn.execute(f"DELETE FROM analysis_cache WHERE version NOT IN ({qs})", keep)
            return cur.rowcount

    # -- turn -----------------------------------------------------------------------------------------------------
    def phase(self, project: str, pr: str) -> str:
        rows = self.q("SELECT phase FROM turns WHERE project=? AND pr=?", (project, pr))
        return rows[0][0] if rows else "build"

    def set_phase(self, project: str, pr: str, phase: str) -> None:
        self.x("INSERT OR REPLACE INTO turns VALUES (?,?,?,?)", (project, pr, phase, time.time()))

    def decisions(self, project: str, pr: str) -> dict[str, str]:
        return dict(self.q("SELECT event, action FROM decisions WHERE project=? AND pr=?", (project, pr)))

    def set_decision(self, project: str, pr: str, event: str, action: str | None) -> None:
        if action is None:
            self.x("DELETE FROM decisions WHERE project=? AND pr=? AND event=?", (project, pr, event))
        else:
            self.x("INSERT OR REPLACE INTO decisions VALUES (?,?,?,?,?)", (project, pr, event, action, time.time()))

    # -- owner's view: flow rules and tour ratings ------------------------------------------------------------------
    def flow_rules(self, project: str) -> list[dict]:
        rows = self.q("SELECT id, from_area, to_area, verdict, note, created_at FROM flow_rules WHERE project=? "
                      "ORDER BY created_at, id", (project,))
        return [{"id": r[0], "fromAreaId": r[1], "toAreaId": r[2], "verdict": r[3], "note": r[4] or "",
                 "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(r[5]))} for r in rows]

    def put_flow_rule(self, project: str, rule_id: str, from_area: str, to_area: str, verdict: str, note: str) -> None:
        self.x("INSERT OR REPLACE INTO flow_rules VALUES (?,?,?,?,?,?,?)",
               (project, rule_id, from_area, to_area, verdict, note, time.time()))

    def delete_flow_rule(self, project: str, rule_id: str) -> bool:
        with self.lock:
            return self.conn.execute("DELETE FROM flow_rules WHERE project=? AND id=?", (project, rule_id)).rowcount > 0

    def tour_ratings(self, project: str) -> dict[str, tuple[str, float]]:
        return {r[0]: (r[1], r[2]) for r in self.q("SELECT stop, rating, rated_at FROM tour_ratings WHERE project=?",
                                                   (project,))}

    def set_tour_rating(self, project: str, stop: str, rating: str | None, at: float | None = None) -> None:
        if rating is None:
            self.x("DELETE FROM tour_ratings WHERE project=? AND stop=?", (project, stop))
        else:
            self.x("INSERT OR REPLACE INTO tour_ratings VALUES (?,?,?,?)",
                   (project, stop, rating, time.time() if at is None else at))

    def reset_turn(self, project: str, pr: str) -> None:
        with self.tx():
            self.conn.execute("DELETE FROM decisions WHERE project=? AND pr=?", (project, pr))
            self.conn.execute("INSERT OR REPLACE INTO turns VALUES (?,?,?,?)", (project, pr, "build", time.time()))


class _Tx:
    def __init__(self, store: Store):
        self.store = store

    def __enter__(self):
        self.store.lock.acquire()
        self.store.conn.execute("BEGIN")
        return self.store.conn

    def __exit__(self, exc_type, exc, tb):
        try:
            self.store.conn.execute("ROLLBACK" if exc_type else "COMMIT")
        finally:
            self.store.lock.release()
        return False
