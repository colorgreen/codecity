"""Paths that are never read nor served (contract, hard rules)."""
from __future__ import annotations

from fnmatch import fnmatch

_NAME_PATTERNS = (".env*", "*.key", "*.pem", "*.crt", "*.psw", "*secret*", "*credentials*")


def is_sensitive(path: str) -> bool:
    p = path.replace("\\", "/").strip("/").lower()
    parts = p.split("/")
    if "certs" in parts[:-1] or parts[-1] == "certs":
        return True
    if any(fnmatch(part, pat) for part in parts for pat in _NAME_PATTERNS):
        return True
    return False
