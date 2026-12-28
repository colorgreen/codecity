"""Code City: a software project shown as walled cities, with the review of a pull request played as a turn."""
from pathlib import Path


def release_version(app_root: Path = Path(__file__).resolve().parents[2]) -> str:
    """First line of the `VERSION` file of a packaged release (at the app root), `dev` without one."""
    try:
        line = (app_root / "VERSION").read_text(encoding="utf-8").splitlines()[0].strip()
    except (OSError, IndexError, UnicodeDecodeError):
        return "dev"
    return line or "dev"


VERSION = release_version()
