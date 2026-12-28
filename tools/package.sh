#!/usr/bin/env bash
# Build a release archive of Code City.
#
#   tools/package.sh <version> [outdir]
#
# Writes <outdir>/codecity-<version>.zip (default outdir: dist) and its .sha256. The archive has one top directory
# codecity-<version>/ with server/codecity/*.py, web/dist/, install.sh, README.md, docs/contract.md,
# config.example.toml and VERSION (version, commit sha, UTC build time). It needs an existing web/dist
# (cd web && npm run build); it does not build the client itself.
set -euo pipefail

if [ $# -lt 1 ] || [ $# -gt 2 ] || [ -z "$1" ]; then
    echo "usage: tools/package.sh <version> [outdir]" >&2
    exit 2
fi
version=$1
outdir=${2:-dist}
case $version in
    *[!A-Za-z0-9._+-]*) echo "invalid version: $version" >&2; exit 2 ;;
esac

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
if [ ! -f "$root/web/dist/index.html" ]; then
    echo "web/dist/index.html is missing: build the client first (cd web && npm ci && npm run build)" >&2
    exit 1
fi

sha=${GITHUB_SHA:-$(git -C "$root" rev-parse HEAD 2>/dev/null || echo unknown)}
built=$(date -u +%Y-%m-%dT%H:%M:%SZ)
mkdir -p "$outdir"
zip_path="$(cd "$outdir" && pwd)/codecity-$version.zip"

python3 - "$root" "$zip_path" "$version" "$sha" "$built" <<'PY'
import sys
import zipfile
from pathlib import Path

root, zip_path, version, sha, built = Path(sys.argv[1]), Path(sys.argv[2]), *sys.argv[3:]
top = f"codecity-{version}"
files = sorted(p for p in (root / "server" / "codecity").rglob("*.py") if "__pycache__" not in p.parts)
files += sorted(p for p in (root / "web" / "dist").rglob("*") if p.is_file())
files += [root / n for n in ("install.sh", "README.md", "docs/contract.md", "config.example.toml")]


def add(zf: zipfile.ZipFile, name: str, data: bytes, mode: int) -> None:
    info = zipfile.ZipInfo(f"{top}/{name}", date_time=(1980, 1, 1, 0, 0, 0))
    info.compress_type = zipfile.ZIP_DEFLATED
    info.external_attr = (0o100000 | mode) << 16
    zf.writestr(info, data)


tmp = zip_path.with_suffix(".zip.tmp")
with zipfile.ZipFile(tmp, "w") as zf:
    for p in files:
        add(zf, p.relative_to(root).as_posix(), p.read_bytes(), 0o755 if p.name == "install.sh" else 0o644)
    add(zf, "VERSION", f"{version}\n{sha}\n{built}\n".encode(), 0o644)
tmp.replace(zip_path)
print(f"{zip_path}: {len(files) + 1} files")
PY

(cd "$(dirname "$zip_path")" && sha256sum "$(basename "$zip_path")" > "$(basename "$zip_path").sha256")
echo "$zip_path.sha256"
