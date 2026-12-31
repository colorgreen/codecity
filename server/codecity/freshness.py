"""Freshness (docs/contract.md "Freshness: where the map comes from and how it refreshes").

A background watcher checks every project every `[server] watch_seconds`: it fetches Code City's own mirror when
asked to (`mirror = true`), re-resolves the ref (a moved ref rebuilds the world in the background, the old one is
served meanwhile) and reads a cheap fingerprint of Friday's data (a change drops the caches built on it). Every
change bumps the project's revision (`world.Revisions`), which `GET /api/projects/{key}/revision` reports and long-polls.
"""
from __future__ import annotations

import sys
import threading
import time
import traceback
from dataclasses import dataclass, field

from .gitrepo import GitError, MirrorRepo, origin_url, strip_credentials
from .multirepo import open_repo

FETCH_MIN_GAP = 60          # seconds between two fetches of one project, whatever the reason


def _iso(t: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))


def branch_of(ref: str | None) -> str | None:
    """The branch a configured ref follows (`origin/main`, `refs/remotes/origin/main`, `refs/heads/main`, `main`),
    None for `HEAD` or a commit."""
    if not ref or ref == "HEAD":
        return None
    for prefix in ("refs/remotes/origin/", "origin/", "refs/heads/"):
        if ref.startswith(prefix):
            return ref[len(prefix):] or None
    return None if ref.startswith("refs/") else ref


@dataclass
class _State:
    fingerprint: str | None = None
    changed_at: float | None = None
    upstream: dict | None = None
    fetch: dict | None = None              # {at, ok, error} of the last fetch (mirrors only)
    last_fetch: float = 0.0
    last_reason: tuple | None = None
    behind: dict = field(default_factory=dict)   # (upstream sha, scanned sha) -> behind


class Freshness:
    def __init__(self, conf, worlds, friday, has_friday, on_friday_change, on_fetched, clock=time.time,
                 log=None):
        self.conf = conf
        self.worlds = worlds
        self.friday = friday
        self.has_friday = has_friday
        self.on_friday_change = on_friday_change   # (project key): Friday's data changed, the world did not
        self.on_fetched = on_fetched               # (project key): a fetch brought PR heads the turns lacked
        self.clock = clock
        self.log = log or (lambda msg: print("codecity: " + msg, file=sys.stderr, flush=True))
        self._state: dict[str, _State] = {}
        self._fetch_lock = threading.Lock()        # one fetch at a time
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def state(self, key: str) -> _State:
        return self._state.setdefault(key, _State())

    # -- the thread -------------------------------------------------------------------------------------------------
    def start(self) -> None:
        if self.conf.watch_seconds <= 0 or self._thread is not None:
            return
        self._thread = threading.Thread(target=self._loop, name="codecity-watch", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def _loop(self) -> None:
        while not self._stop.wait(self.conf.watch_seconds):
            self.tick()

    def tick(self) -> None:
        for p in self.conf.projects:
            if self._stop.is_set():
                return
            try:
                self.check(p)
            except Exception:  # noqa: BLE001 - one broken project must not stop the watcher
                traceback.print_exc()

    # -- one project --------------------------------------------------------------------------------------------------
    def check(self, project) -> None:
        """Fetch (mirror), rebuild on a moved ref, notice Friday's changes; each bumps the revision once."""
        st = self.state(project.key)
        friday_changed = False
        if self.has_friday(project):
            fp, st.upstream = self.friday.freshness(project.friday_repo)
            if st.fingerprint is not None and fp != st.fingerprint:
                friday_changed = True
                st.changed_at = self.clock()
            st.fingerprint = fp
        ok_before = st.fetch["ok"] if st.fetch else None
        fetched_heads = self._maybe_fetch(project, st) if project.mirror else False
        fetch_flipped = st.fetch is not None and st.fetch["ok"] != ok_before   # a fetch began or stopped failing
        swapped = False
        try:
            sha = open_repo(project).resolve(project.ref)
        except GitError:
            sha = ""
        if sha and self.worlds.stale(project, sha):
            t0 = self.clock()
            try:
                built, _sc, _ = self.worlds.get(project)
                swapped = True
                self.log(f"{project.key}: przeliczono {sha[:7]} w {self.clock() - t0:.1f} s "
                         f"(rewizja {built.world['project']['revision']})")
            except GitError as e:
                self.log(f"{project.key}: nie udało się przeliczyć: {e}")
        if fetched_heads and not swapped:
            self.on_fetched(project.key)
        elif friday_changed and not swapped:
            self.on_friday_change(project.key)
        elif fetch_flipped and not swapped:
            self.worlds.revisions.bump(project.key)      # the badge ("Nie udało się pobrać") follows

    # -- mirrors ------------------------------------------------------------------------------------------------------
    def ensure_mirror(self, project) -> bool:
        """Clone the project's mirror on first use; False (and the error kept for `/revision`) when it cannot."""
        m = MirrorRepo(project.repo)
        if m.exists():
            return True
        st = self.state(project.key)
        if st.fetch and not st.fetch["ok"] and self.clock() - st.last_fetch < FETCH_MIN_GAP:
            return False                          # failed a moment ago: do not hammer the remote
        with self._fetch_lock:
            if m.exists():
                return True
            now = self.clock()
            st.last_fetch = now
            url = project.mirror_url or (origin_url(project.checkout) if project.checkout else None)
            if not url:
                st.fetch = {"at": _iso(now), "ok": False,
                            "error": f"brak remote.origin.url w {project.checkout}"}
                return False
            try:
                m.clone(url)
            except GitError as e:
                st.fetch = {"at": _iso(now), "ok": False, "error": strip_credentials(str(e))}
                self.log(f"{project.key}: mirror: {st.fetch['error']}")
                return False
            st.fetch = {"at": _iso(now), "ok": True, "error": None}
            self.log(f"{project.key}: utworzono mirror {project.repo} ({self.clock() - now:.1f} s)")
            return True

    def _maybe_fetch(self, project, st: _State) -> bool:
        """Fetch the mirror when GitHub's head (Friday's `sync_state`) or an open PR's head is not in it, or without
        Friday data every `fetch_minutes`; at most once a minute, the same unmet reason again only after
        `fetch_minutes`. True when the fetch brought PR heads that were missing."""
        if not MirrorRepo(project.repo).exists():
            if self.clock() - st.last_fetch >= FETCH_MIN_GAP:
                self.ensure_mirror(project)
            return False
        now = self.clock()
        if now - st.last_fetch < FETCH_MIN_GAP:
            return False
        git = open_repo(project)
        missing: list[str] = []
        if self.has_friday(project):
            want = []
            up = st.upstream
            if up and branch_of(project.configured_ref or project.ref) == up.get("ref"):
                want.append(up["sha"])
            heads = self.friday.open_pr_heads(project.friday_repo)
            missing = git.missing_commits(heads)
            reason = tuple(sorted(set(git.missing_commits(want)) | set(missing)))
            if not reason:
                return False
            if reason == st.last_reason and now - st.last_fetch < self.conf.fetch_minutes * 60:
                return False
        else:
            reason = ("timer",)
            if now - st.last_fetch < self.conf.fetch_minutes * 60:
                return False
        with self._fetch_lock:
            st.last_fetch = now
            st.last_reason = reason
            try:
                MirrorRepo(project.repo).fetch()
            except GitError as e:
                st.fetch = {"at": _iso(now), "ok": False, "error": strip_credentials(str(e))}
                self.log(f"{project.key}: fetch: {st.fetch['error']}")
                return False
            st.fetch = {"at": _iso(now), "ok": True, "error": None}
        self.log(f"{project.key}: pobrano mirror ({self.clock() - now:.1f} s)")
        return bool(missing) and len(git.missing_commits(missing)) < len(missing)

    # -- `GET /api/projects/{key}/revision` ---------------------------------------------------------------------------
    def status(self, project) -> dict:
        key = project.key
        st = self.state(key)
        cur = self.worlds.cached(key)
        sha = cur[0] if cur else None
        scanned = cur[1].world["project"]["scannedAt"] if cur else None
        friday = upstream = None
        if self.has_friday(project):
            if st.fingerprint is None:            # the watcher is off or has not run yet
                st.fingerprint, st.upstream = self.friday.freshness(project.friday_repo)
            friday = {"fingerprint": st.fingerprint,
                      "changedAt": _iso(st.changed_at) if st.changed_at is not None else None}
            if st.upstream:
                behind = [u for u in st.upstream.get("all") or [st.upstream] if self._behind(project, st, sha, u)]
                upstream = {k: v for k, v in (behind[0] if behind else st.upstream).items() if k != "all"}
                upstream["behind"] = bool(behind)
        return {"revision": self.worlds.revisions.peek(key), "worldRevision": self.worlds.revisions.world(key),
                "sha": sha, "scannedAt": scanned, "friday": friday, "upstream": upstream,
                "mirror": bool(project.mirror), "fetch": st.fetch if project.mirror else None, "rebuilding": self.worlds.rebuilding(key)}

    def _behind(self, project, st: _State, sha: str | None, up: dict) -> bool:
        """GitHub's head of the followed branch is neither the scanned commit nor one of its ancestors: the clone (or
        the mirror) has not got it yet. False when the configured ref does not follow that branch."""
        if branch_of(project.configured_ref or project.ref) != up.get("ref"):
            return False
        git = open_repo(project)
        if sha is None:
            try:
                sha = git.resolve(project.ref)
            except GitError:
                return False
        if not sha or up["sha"] == sha:
            return False
        k = (up["sha"], sha)
        if k not in st.behind:
            if len(st.behind) > 16:
                st.behind.clear()
            st.behind[k] = not git.is_ancestor(up["sha"], sha)
        return st.behind[k]
