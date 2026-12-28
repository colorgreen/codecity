#!/usr/bin/env bash
# Smoke test of a release archive: unpack it, install it with --no-service into a temp prefix, start the server on a
# free loopback port with the printed command, check /api/health (version) and / (client), stop it.
#
#   tools/smoke.sh <codecity-<version>.zip>
set -euo pipefail

if [ $# -ne 1 ] || [ ! -f "$1" ]; then echo "usage: tools/smoke.sh <codecity-<version>.zip>" >&2; exit 2; fi
zip=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/codecity-smoke.XXXXXX")
pid=""
cleanup() {
    if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
    rm -rf "$work"
}
trap cleanup EXIT

python3 - "$zip" "$work/unpacked" <<'PY'
import sys
import zipfile
from pathlib import Path

with zipfile.ZipFile(sys.argv[1]) as zf:
    zf.extractall(sys.argv[2])
    for i in zf.infolist():
        if (i.external_attr >> 16) & 0o111:
            (Path(sys.argv[2]) / i.filename).chmod(0o755)
PY
tops=("$work"/unpacked/*)
[ "${#tops[@]}" -eq 1 ] || { echo "FAIL: archive must have one top directory" >&2; exit 1; }
release=${tops[0]}
version=$(head -n 1 "$release/VERSION")
[ -x "$release/install.sh" ] || { echo "FAIL: install.sh is not executable in the archive" >&2; exit 1; }

"$release/install.sh" --no-service --prefix "$work/cc" | tee "$work/install.log"
cmd=$(grep -m 1 -- '-m codecity serve' "$work/install.log" | sed 's/^ *//')
[ -n "$cmd" ] || { echo "FAIL: install.sh printed no start command" >&2; exit 1; }
[ "$(readlink "$work/cc/current")" = "releases/$version" ] || { echo "FAIL: current does not point to releases/$version" >&2; exit 1; }

port=$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
# the printed command is "CODECITY_HOME=... PYTHONPATH=... <python> -m codecity serve --config ..."
read -r -a words <<< "$cmd"
env "${words[@]}" --host 127.0.0.1 --port "$port" > "$work/server.log" 2>&1 &
pid=$!

base="http://127.0.0.1:$port"
for _ in $(seq 1 40); do
    if curl -fsS "$base/api/health" > "$work/health.json" 2>/dev/null; then break; fi
    kill -0 "$pid" 2>/dev/null || { cat "$work/server.log" >&2; echo "FAIL: server exited" >&2; exit 1; }
    sleep 0.5
done
got=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["version"])' "$work/health.json" 2>/dev/null || true)
[ "$got" = "$version" ] || { cat "$work/server.log" >&2; echo "FAIL: /api/health version '$got', expected '$version'" >&2; exit 1; }
curl -fsS "$base/api/projects" > /dev/null || { echo "FAIL: /api/projects" >&2; exit 1; }
curl -fsS "$base/" > "$work/index.html" || { echo "FAIL: /" >&2; exit 1; }
grep -q '<script type="module"' "$work/index.html" || { echo "FAIL: / does not serve the built client" >&2; exit 1; }
echo "smoke ok: Code City $version (health, projects, client)"
