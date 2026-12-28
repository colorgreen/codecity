#!/usr/bin/env bash
# Instalator Code City. Instaluje albo aktualizuje: ponowne uruchomienie instaluje nowe wydanie i restartuje usługę,
# a konfiguracji i stanu (<prefix>/local/) nie rusza.
#
#   install.sh [--zip FILE] [--version V] [--prefix DIR] [--friday DIR] [--from-local DIR]
#              [--host H] [--port P] [--no-service] [--no-start]
#
#   --zip FILE        wydanie z pliku zip (codecity-<wersja>.zip)
#                     bez --zip: katalog tego skryptu, gdy to rozpakowane wydanie, inaczej pobranie przez
#                     `gh release download` z repo ${CODECITY_REPO:-colorgreen/codecity}
#   --version V       pobiera wydanie v<V> (domyślnie najnowsze)
#   --prefix DIR      katalog instalacji (domyślnie: z istniejącej usługi, inaczej obok Friday, inaczej ~/codecity)
#   --friday DIR      katalog Friday (domyślnie ~/friday, gdy ma state/state.db); Friday jest opcjonalny
#   --from-local DIR  pierwsza instalacja: kopiuje config.toml, scenarios/, previews/ i codecity.db z katalogu
#                     local/ innej instancji
#   --host H          adres nasłuchu (tylko loopback albo adres prywatny/tailnet, nigdy 0.0.0.0 ani ::)
#   --port P          port (domyślnie 8791)
#   --no-service      bez usługi systemd --user: wypisuje komendę do ręcznego startu
#   --no-start        usługa włączona, ale nie (re)startowana
#
# Układ: <prefix>/releases/<wersja>/, <prefix>/current -> releases/<wersja>, <prefix>/local/ (config i stan).

# Test hooks (not for normal use): CODECITY_UNIT_DIR replaces ~/.config/systemd/user, CODECITY_SYSTEMCTL replaces
# `systemctl` and CODECITY_JOURNALCTL replaces `journalctl` (each is called with --user first).
set -euo pipefail

say()  { printf '==> %s\n' "$*"; }
ok()   { printf '  ok: %s\n' "$*"; }
warn() { printf '  uwaga: %s\n' "$*" >&2; }
die()  { printf 'Błąd: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

NOTE=""; ZIP=""; WANT_VERSION=""; PREFIX=""; FRIDAY=""; FROM_LOCAL=""; HOST=""; PORT=""; HOST_SET=0; PORT_SET=0
SERVICE=1; START=1
need_arg() { [ $# -ge 2 ] || die "opcja $1 wymaga wartości"; }
while [ $# -gt 0 ]; do
    case $1 in
        --zip) need_arg "$@"; ZIP=$2; shift ;;
        --version) need_arg "$@"; WANT_VERSION=${2#v}; shift ;;
        --prefix) need_arg "$@"; PREFIX=$2; shift ;;
        --friday) need_arg "$@"; FRIDAY=$2; shift ;;
        --from-local) need_arg "$@"; FROM_LOCAL=$2; shift ;;
        --host) need_arg "$@"; HOST=$2; HOST_SET=1; shift ;;
        --port) need_arg "$@"; PORT=$2; PORT_SET=1; shift ;;
        --no-service) SERVICE=0 ;;
        --no-start) START=0 ;;
        -h|--help) awk 'NR == 1 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "$0"; exit 0 ;;
        *) die "nieznana opcja: $1 (pomoc: install.sh --help)" ;;
    esac
    shift
done

if [ "$HOST_SET" = 1 ]; then
    case $HOST in
        ""|0.0.0.0|::|"[::]") die "adres '$HOST' odrzucony: Code City nie ma logowania i pokazuje kod źródłowy, więc słucha tylko na loopback (127.0.0.1) albo na adresie prywatnym/tailnet" ;;
    esac
    case $HOST in *[[:space:]]*) die "adres nie może zawierać spacji" ;; esac
fi
if [ "$PORT_SET" = 1 ]; then
    case $PORT in ""|*[!0-9]*) die "port musi być liczbą: '$PORT'" ;; esac
    [ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || die "port poza zakresem 1-65535: $PORT"
fi
[ -n "$ZIP" ] && { [ -f "$ZIP" ] || die "nie ma pliku $ZIP"; }
[ -n "$FROM_LOCAL" ] && { [ -f "$FROM_LOCAL/config.toml" ] || die "w $FROM_LOCAL nie ma config.toml (podaj katalog local/ innej instancji)"; }

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
UNIT_DIR=${CODECITY_UNIT_DIR:-$HOME/.config/systemd/user}
UNIT=$UNIT_DIR/codecity.service
SYSTEMCTL=${CODECITY_SYSTEMCTL:-systemctl}
JOURNALCTL=${CODECITY_JOURNALCTL:-journalctl}

# --- Friday --------------------------------------------------------------------------------------------------------
if [ -n "$FRIDAY" ]; then
    FRIDAY=$(cd "$FRIDAY" 2>/dev/null && pwd) || die "nie ma katalogu Friday: $FRIDAY"
    [ -f "$FRIDAY/state/state.db" ] || die "w $FRIDAY nie ma state/state.db (to nie jest katalog Friday?)"
elif [ -f "$HOME/friday/state/state.db" ]; then
    FRIDAY=$HOME/friday
fi
if [ -n "$FRIDAY" ]; then ok "Friday: $FRIDAY"; else ok "Friday nie znaleziony: Code City zadziała bez niego (tylko scenariusze)"; fi

# --- Python --------------------------------------------------------------------------------------------------------
py_ok() { [ -x "$1" ] && "$1" -c 'import sys; sys.exit(sys.version_info < (3, 14))' 2>/dev/null; }
PY=""
for cand in /usr/bin/python3 "$(command -v python3 || true)" ${FRIDAY:+"$FRIDAY/.venv/bin/python"}; do
    if [ -n "$cand" ] && py_ok "$cand"; then PY=$cand; break; fi
done
[ -n "$PY" ] || die "potrzebny Python 3.14 lub nowszy (sprawdzone: /usr/bin/python3, python3 z PATH${FRIDAY:+, $FRIDAY/.venv/bin/python})"
case $PY in *[[:space:]]*|*%*) die "ścieżka Pythona nie może zawierać spacji ani %: $PY" ;; esac
ok "Python: $PY ($("$PY" -c 'import platform; print(platform.python_version())'))"
"$PY" -c 'import lizard' 2>/dev/null || warn "brak modułu lizard dla $PY: metryki policzy prostszy wbudowany licznik (pip install lizard)"

# --- prefix --------------------------------------------------------------------------------------------------------
UNIT_HOME=""; UNIT_EXEC=""
if [ -f "$UNIT" ]; then
    UNIT_HOME=$(sed -n 's/^Environment=CODECITY_HOME=//p' "$UNIT" | tail -n 1)
    UNIT_EXEC=$(sed -n 's/^ExecStart=//p' "$UNIT" | tail -n 1)
fi
if [ -z "$PREFIX" ]; then
    if [ -n "$UNIT_HOME" ]; then PREFIX=$UNIT_HOME
    elif [ -n "$FRIDAY" ]; then PREFIX=$(dirname "$FRIDAY")/codecity
    else PREFIX=$HOME/codecity
    fi
fi
case $PREFIX in /*) ;; *) PREFIX=$PWD/$PREFIX ;; esac
PREFIX=${PREFIX%/}
case $PREFIX in *[[:space:]]*|*%*|*'"'*) die "ścieżka instalacji nie może zawierać spacji, % ani cudzysłowu: $PREFIX" ;; esac
[ -e "$PREFIX/.git" ] && die "$PREFIX to checkout gita (wersja deweloperska), nie instalacja: podaj inny katalog przez --prefix"
LOCAL=$PREFIX/local
CONFIG=$LOCAL/config.toml
[ -f "$CONFIG" ] && [ -n "$FROM_LOCAL" ] && die "$CONFIG już istnieje: --from-local działa tylko przy pierwszej instalacji (konfiguracji nie nadpisuję)"
ok "katalog instalacji: $PREFIX"

# --- systemd availability ------------------------------------------------------------------------------------------
if [ "$SERVICE" = 1 ] && ! { have "$SYSTEMCTL" && "$SYSTEMCTL" --user show-environment >/dev/null 2>&1; }; then
    warn "systemctl --user niedostępny: instaluję bez usługi"
    SERVICE=0
fi

# --- host/port -----------------------------------------------------------------------------------------------------
# The config owns host/port. Flags go into a newly written config; with an existing (or copied) config they become
# ExecStart arguments. Without flags, the arguments already in the unit's ExecStart are kept.
NEW_CONFIG=0
[ -f "$CONFIG" ] || [ -n "$FROM_LOCAL" ] || NEW_CONFIG=1
EXEC_HOST=""; EXEC_PORT=""
[ "$UNIT_HOME" = "$PREFIX" ] || UNIT_EXEC=""     # a unit of another installation says nothing about this one
if [[ $UNIT_EXEC =~ --host[[:space:]]+([^[:space:]]+) ]]; then EXEC_HOST=${BASH_REMATCH[1]}; fi
if [[ $UNIT_EXEC =~ --port[[:space:]]+([0-9]+) ]]; then EXEC_PORT=${BASH_REMATCH[1]}; fi
if [ "$HOST_SET" = 1 ]; then
    if [ "$NEW_CONFIG" = 1 ]; then EXEC_HOST=""; else EXEC_HOST=$HOST; fi
fi
if [ "$PORT_SET" = 1 ]; then
    if [ "$NEW_CONFIG" = 1 ]; then EXEC_PORT=""; else EXEC_PORT=$PORT; fi
fi
conf_value() {  # conf_value <config file> host|port
    "$PY" - "$1" "$2" <<'PY'
import sys
import tomllib
try:
    with open(sys.argv[1], "rb") as f:
        server = tomllib.load(f).get("server") or {}
except (OSError, tomllib.TOMLDecodeError):
    server = {}
print(server.get(sys.argv[2]) or {"host": "127.0.0.1", "port": 8791}[sys.argv[2]])
PY
}
if [ "$NEW_CONFIG" = 1 ]; then
    CONF_HOST=${HOST:-127.0.0.1}; CONF_PORT=${PORT:-8791}
    EFF_HOST=${EXEC_HOST:-$CONF_HOST}; EFF_PORT=${EXEC_PORT:-$CONF_PORT}
else
    src_conf=$CONFIG; [ -f "$CONFIG" ] || src_conf=$FROM_LOCAL/config.toml
    EFF_HOST=${EXEC_HOST:-$(conf_value "$src_conf" host)}; EFF_PORT=${EXEC_PORT:-$(conf_value "$src_conf" port)}
fi
case $EFF_HOST in ""|0.0.0.0|::|"[::]") die "konfiguracja słucha na '$EFF_HOST': ustaw host na 127.0.0.1 albo adres prywatny (--host)" ;; esac
URL_HOST=$EFF_HOST; case $EFF_HOST in *:*) URL_HOST="[$EFF_HOST]" ;; esac
URL="http://$URL_HOST:$EFF_PORT/"

port_busy() {
    "$PY" - "$EFF_HOST" "$EFF_PORT" <<'PY'
import socket
import sys
try:
    infos = socket.getaddrinfo(sys.argv[1], int(sys.argv[2]), type=socket.SOCK_STREAM)
except OSError:
    sys.exit(1)
for family, kind, proto, _, addr in infos:
    with socket.socket(family, kind, proto) as s:
        s.settimeout(1)
        if s.connect_ex(addr) == 0:
            sys.exit(0)
sys.exit(1)
PY
}
if [ "$SERVICE" = 1 ] && [ "$START" = 1 ] && port_busy && ! "$SYSTEMCTL" --user is-active --quiet codecity.service; then
    die "port $EFF_PORT na $EFF_HOST jest zajęty przez inny proces (nie przez usługę codecity), np. starsze demo. Zatrzymaj go albo wybierz inny port: --port P"
fi

# --- payload -------------------------------------------------------------------------------------------------------
TMP=$(mktemp -d)
STAGE=""
cleanup() { rm -rf "$TMP"; [ -z "$STAGE" ] || rm -rf "$STAGE"; }
trap cleanup EXIT

is_release() { [ -f "$1/server/codecity/__main__.py" ] && [ -f "$1/web/dist/index.html" ] && [ -f "$1/VERSION" ]; }
release_version() { head -n 1 "$1/VERSION" | tr -d '[:space:]'; }

SRC=""
if [ -z "$ZIP" ] && is_release "$SCRIPT_DIR" && { [ -z "$WANT_VERSION" ] || [ "$(release_version "$SCRIPT_DIR")" = "$WANT_VERSION" ]; }; then
    SRC=$SCRIPT_DIR
    ok "wydanie z katalogu: $SRC"
elif [ -z "$ZIP" ]; then
    repo=${CODECITY_REPO:-colorgreen/codecity}
    have gh || die "brak gh (GitHub CLI) do pobrania wydania: pobierz codecity-<wersja>.zip ręcznie i uruchom install.sh --zip FILE"
    gh auth status >/dev/null 2>&1 || die "gh nie jest zalogowany (gh auth login): albo pobierz codecity-<wersja>.zip ręcznie i uruchom install.sh --zip FILE"
    say "Pobieram wydanie ${WANT_VERSION:+v$WANT_VERSION }z $repo"
    gh release download ${WANT_VERSION:+"v$WANT_VERSION"} -R "$repo" -p 'codecity-*.zip' -p 'codecity-*.zip.sha256' -D "$TMP/dl" \
        || die "nie udało się pobrać wydania z $repo (sprawdź wersję albo użyj --zip FILE)"
    zips=("$TMP"/dl/codecity-*.zip)
    if [ "${#zips[@]}" != 1 ] || [ ! -f "${zips[0]}" ]; then die "wydanie nie ma dokładnie jednego pliku codecity-*.zip"; fi
    ZIP=${zips[0]}
    if [ -f "$ZIP.sha256" ]; then
        (cd "$TMP/dl" && sha256sum -c --quiet "$(basename "$ZIP").sha256") || die "suma kontrolna $ZIP się nie zgadza"
        ok "suma kontrolna zgodna"
    else
        warn "wydanie nie ma pliku .sha256: pomijam sprawdzenie sumy"
    fi
fi

RELEASES=$PREFIX/releases
mkdir -p "$RELEASES" "$LOCAL"
STAGE=$(mktemp -d "$RELEASES/.incoming.XXXXXX")
if [ -n "$ZIP" ]; then
    "$PY" - "$ZIP" "$STAGE" <<'PY' || die "nie udało się rozpakować $ZIP"
import sys
import zipfile
from pathlib import Path, PurePosixPath

zip_path, stage = sys.argv[1], Path(sys.argv[2])
with zipfile.ZipFile(zip_path) as zf:
    infos = [i for i in zf.infolist() if not i.is_dir()]
    tops = {PurePosixPath(i.filename).parts[0] for i in infos}
    if len(tops) != 1:
        sys.exit("archive must have one top directory")
    for i in infos:
        rel = PurePosixPath(i.filename).parts[1:]
        if not rel or any(p in ("", ".", "..") for p in rel) or i.filename.startswith("/"):
            sys.exit(f"bad path in archive: {i.filename}")
        dest = stage.joinpath(*rel)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(zf.read(i))
        dest.chmod(0o755 if (i.external_attr >> 16) & 0o111 else 0o644)
PY
else
    cp -a "$SRC/." "$STAGE/"
fi
is_release "$STAGE" || die "to nie jest wydanie Code City (brak server/codecity/__main__.py, web/dist/index.html albo VERSION)"
VERSION=$(release_version "$STAGE")
case $VERSION in ""|*[!A-Za-z0-9._+-]*|.*) die "niepoprawna wersja w pliku VERSION: '$VERSION'" ;; esac
[ -z "$WANT_VERSION" ] || [ "$VERSION" = "$WANT_VERSION" ] || die "wydanie ma wersję $VERSION, a podano --version $WANT_VERSION"

# --- release + current ---------------------------------------------------------------------------------------------
say "Instaluję Code City $VERSION"
DEST=$RELEASES/$VERSION
chmod 755 "$STAGE"
if [ -e "$DEST" ]; then
    mv -T "$DEST" "$RELEASES/.old.$VERSION.$$"
    mv -T "$STAGE" "$DEST"
    rm -rf "$RELEASES/.old.$VERSION.$$"
else
    mv -T "$STAGE" "$DEST"
fi
STAGE=""
touch "$DEST"
ln -sfn "releases/$VERSION" "$PREFIX/.current.$$"
mv -T "$PREFIX/.current.$$" "$PREFIX/current"
ok "$PREFIX/current -> releases/$VERSION"

# keep the three newest releases (by install time); the one `current` points to is never removed
n=0
current=$(readlink "$PREFIX/current")
while IFS= read -r dir; do
    name=$(basename "$dir")
    n=$((n + 1))
    if [ "$n" -gt 3 ] && [ "releases/$name" != "$current" ]; then rm -rf "$dir"; ok "usunięte stare wydanie $name"; fi
done < <(ls -1dt -- "$RELEASES"/*/)

# --- local/ (first install only) -----------------------------------------------------------------------------------
mkdir -p "$LOCAL/scenarios" "$LOCAL/previews"
if [ -f "$CONFIG" ]; then
    ok "konfiguracja bez zmian: $CONFIG"
elif [ -n "$FROM_LOCAL" ]; then
    say "Kopiuję konfigurację i stan z $FROM_LOCAL"
    cp "$FROM_LOCAL/config.toml" "$CONFIG.tmp" && mv "$CONFIG.tmp" "$CONFIG"
    for d in scenarios previews; do
        if [ -d "$FROM_LOCAL/$d" ]; then cp -a "$FROM_LOCAL/$d/." "$LOCAL/$d/"; fi
    done
    if [ -f "$FROM_LOCAL/codecity.db" ]; then
        "$PY" - "$FROM_LOCAL/codecity.db" "$LOCAL/codecity.db" <<'PY' || die "nie udało się skopiować bazy $FROM_LOCAL/codecity.db"
import os
import sqlite3
import sys
from pathlib import Path
from urllib.parse import quote

src_path, dst_path = Path(sys.argv[1]).resolve(), sys.argv[2]
tmp = dst_path + ".tmp"
if os.path.exists(tmp):
    os.remove(tmp)
src = sqlite3.connect(f"file:{quote(str(src_path))}?mode=ro", uri=True)
dst = sqlite3.connect(tmp)
with dst:
    src.backup(dst)
src.close()
dst.close()
os.replace(tmp, dst_path)
PY
        ok "baza stanu skopiowana (sqlite backup)"
    else
        warn "w $FROM_LOCAL nie ma codecity.db: stan zacznie się od zera"
    fi
    state_db=$("$PY" -c 'import sys, tomllib; print((tomllib.load(open(sys.argv[1], "rb")).get("server") or {}).get("state_db") or "")' "$CONFIG" 2>/dev/null || true)
    case $state_db in ""|local/codecity.db) ;; *) warn "config.toml ma state_db = \"$state_db\": skopiowana baza leży w local/codecity.db, popraw state_db" ;; esac
    ok "względne ścieżki w config.toml liczą się teraz od $PREFIX: sprawdź je"
else
    say "Tworzę $CONFIG"
    "$PY" - "$CONFIG" "$CONF_HOST" "$CONF_PORT" "$FRIDAY" <<'PY'
import json
import os
import sys

path, host, port, friday = sys.argv[1:]
friday_block = (f"[friday]\ndb = {json.dumps(friday + '/state/state.db')}\n" if friday else
                "# [friday]                        # optional: Friday's database (read-only)\n"
                "# db = \"/path/to/friday/state/state.db\"\n")
text = f"""# Code City configuration (written by install.sh; never changed by an upgrade).
# Relative paths resolve against CODECITY_HOME (the installation directory).

[server]
host = {json.dumps(host)}            # loopback or a private address only: there is no login
port = {int(port)}
state_db = "local/codecity.db"

[game]
crews = 3                         # how many events may be set to "fix" in one turn

{friday_block}
# Add one [[project]] section per repository:
# [[project]]
# key = "shop"
# name = "Shop"
# repo = "/path/to/clone"
# ref = "origin/main"
# friday_repo = "owner/shop"      # optional: repo name in Friday's database
# components = [
#   {{ name = "api", role = "backend",  path = "api",    stack = "python" }},
#   {{ name = "ui",  role = "frontend", path = "ui/src", stack = "node-web" }},
# ]
"""
with open(path + ".tmp", "w", encoding="utf-8") as f:
    f.write(text)
os.replace(path + ".tmp", path)
PY
    NOTE="Dopisz swoje projekty jako sekcje [[project]] w $CONFIG i zrestartuj Code City."
fi

# --- service -------------------------------------------------------------------------------------------------------
ARGS=""
[ -z "$EXEC_HOST" ] || ARGS="$ARGS --host $EXEC_HOST"
[ -z "$EXEC_PORT" ] || ARGS="$ARGS --port $EXEC_PORT"
MANUAL="CODECITY_HOME=$PREFIX PYTHONPATH=$PREFIX/current/server $PY -m codecity serve --config $CONFIG$ARGS"

if [ "$SERVICE" = 0 ]; then
    say "Gotowe: Code City $VERSION w $PREFIX (bez usługi)"
    echo "  Start ręczny:"
    echo "    $MANUAL"
    echo "  Adres: $URL"
    [ -z "$NOTE" ] || echo "  $NOTE"
    exit 0
fi

mkdir -p "$UNIT_DIR"
cat > "$UNIT.tmp" <<EOF
[Unit]
Description=Code City
[Service]
WorkingDirectory=$PREFIX/current
Environment=PYTHONPATH=$PREFIX/current/server
Environment=CODECITY_HOME=$PREFIX
ExecStart=$PY -m codecity serve --config $CONFIG$ARGS
Restart=on-failure
RestartSec=5
[Install]
WantedBy=default.target
EOF
mv "$UNIT.tmp" "$UNIT"
ok "usługa: $UNIT"
"$SYSTEMCTL" --user daemon-reload
"$SYSTEMCTL" --user enable codecity.service >/dev/null 2>&1 || die "systemctl --user enable codecity nie powiódł się"

if [ "$START" = 0 ]; then
    say "Gotowe: Code City $VERSION w $PREFIX (usługa włączona, nie uruchomiona)"
    echo "  Start: systemctl --user start codecity"
    echo "  Adres: $URL"
    [ -z "$NOTE" ] || echo "  $NOTE"
    exit 0
fi

"$SYSTEMCTL" --user restart codecity.service || true
got=$("$PY" - "${URL}api/health" "$VERSION" <<'PY' || true
import json
import sys
import time
import urllib.request

url, want = sys.argv[1:]
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
got = ""
deadline = time.time() + 20
while time.time() < deadline:
    try:
        with opener.open(url, timeout=2) as r:
            got = str(json.load(r).get("version") or "")
        if got == want:
            break
    except Exception:  # noqa: BLE001 - not up yet
        pass
    time.sleep(0.5)
print(got)
PY
)
if [ "$got" != "$VERSION" ]; then
    printf 'Błąd: Code City nie odpowiada poprawnie na %sapi/health po 20 s%s.\n' "$URL" "${got:+ (odpowiada wersja $got zamiast $VERSION)}" >&2
    echo "Ostatnie wpisy dziennika (journalctl --user -u codecity):" >&2
    "$JOURNALCTL" --user -u codecity.service -n 30 --no-pager >&2 || true
    exit 1
fi
say "Gotowe: Code City $VERSION działa na $URL"
[ -z "$NOTE" ] || echo "  $NOTE"
