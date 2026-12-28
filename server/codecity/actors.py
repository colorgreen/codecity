"""Who starts a use case (docs/contract.md, "Use cases", actor): a guess from the entry point the code declares.

Deterministic and from the code alone: a screen or a user action is a person on the front end (an administrator when
the route, the page's file or a guard of an endpoint it calls says admin, a guest on login and sign-up pages); an
endpoint the front end calls is that person too, one nobody in the front end calls is an outside system (a monitoring
probe on health paths, the named system on webhook paths); a scheduled job or a systemd timer is the clock; a queue
task or a background thread is the queue; a command is the operator. Every actor is a guess (`guess: true`) with a
short reason in Polish, shown as such in the client.
"""
from __future__ import annotations

import re

from . import resources as res_mod

# roles a route, a page or a guard can name, strongest first
_ROLES = (
    ("superadmin", "Superadministrator", re.compile(r"(?i)super_?-?admin|superuser|super_?user")),
    ("admin", "Administrator", re.compile(r"(?i)admin|backoffice|back_?office|moderator|staff")),
)
_GUEST = re.compile(r"(?i)(^|[/_-])(login|log-?in|sign-?in|sign-?up|register|rejestracja|logowanie|welcome|landing|"
                    r"kontakt|contact|demo|forgot|reset-?password|onboard\w*|public)([/_-]|$)")
_HEALTH = re.compile(r"(?i)(^|/)(health\w*|healthz|readyz?|livez?|ping|metrics|status|version)(/|$)")
_HOOK = re.compile(r"(?i)(^|/)(webhooks?|hooks?|callbacks?|ipn)(/|$)|webhook")
# systems that call in (webhooks, bots): token -> name; the resources' systems first, then a few common senders
_SENDERS = {"github": "GitHub", "gitlab": "GitLab", "bitbucket": "Bitbucket", "telegram": "Telegram",
            "aiogram": "Telegram", "stripe": "Stripe", "slack": "Slack", "slack_bolt": "Slack", "discord": "Discord",
            "twilio": "Twilio", "sendgrid": "SendGrid", "mailgun": "Mailgun", "paypal": "PayPal", "payu": "PayU",
            "przelewy24": "Przelewy24", "p24": "Przelewy24", "tpay": "Tpay", "shopify": "Shopify", "jira": "Jira",
            "whatsapp": "WhatsApp", "messenger": "Messenger", "sentry": "Sentry", "ksef": "KSeF (MF)",
            "cloudflare": "Cloudflare", "google": "Google", "microsoft": "Microsoft", "teams": "Microsoft Teams"}
_VERBS = (
    (re.compile(r"^on(Click|Press|Tap|PointerUp|MouseUp)$"), "klika"),
    (re.compile(r"^onDoubleClick$"), "klika dwa razy"),
    (re.compile(r"^onSubmit$"), "klika"),
    (re.compile(r"^on(Change|Input|ValueChange|ValueCommitted|Commit)$"), "zmienia"),
    (re.compile(r"^on(Select|Pick|SelectionChange)$"), "wybiera"),
    (re.compile(r"^on(CheckedChange|Toggle|PressedChange)$"), "przełącza"),
    (re.compile(r"^onKey(Down|Up|Press)$"), "naciska klawisz w"),
    (re.compile(r"^onDrop$"), "upuszcza na"),
    (re.compile(r"^onDrag\w*$"), "przeciąga"),
    (re.compile(r"^on(Blur|FocusOut)$"), "opuszcza"),
    (re.compile(r"^onFocus\w*$"), "wchodzi w"),
    (re.compile(r"^on(Paste)$"), "wkleja w"),
    (re.compile(r"^on(Confirm|Accept|Approve)$"), "potwierdza"),
    (re.compile(r"^on(Scroll|Wheel)$"), "przewija"),
    (re.compile(r"^on(Open|OpenChange)$"), "otwiera"),
    (re.compile(r"^on(Close|Cancel|Dismiss)$"), "zamyka"),
)
_ELEMENTS = {"button": "przycisk", "a": "link", "link": "link", "navlink": "link", "form": "formularz",
             "input": "pole", "textarea": "pole", "select": "listę", "nativeselect": "listę", "checkbox": "pole wyboru",
             "switch": "przełącznik", "menuitem": "pozycję menu", "dropdownmenuitem": "pozycję menu", "tab": "zakładkę",
             "iconbutton": "przycisk", "li": "wiersz", "tr": "wiersz", "row": "wiersz"}


def verb_of(ev: str) -> str:
    """The Polish verb of a user's event: `onClick` -> "klika", `onChange` -> "zmienia"; a component's own event
    (`onSave`, `onSend`: a button inside it) -> "klika"."""
    for rx, v in _VERBS:
        if rx.match(ev or ""):
            return v
    return "klika"


def element_of(tag: str) -> str | None:
    """What the user acts on, by the tag: "przycisk", "link", "formularz"...; None for a component of the project."""
    t = (tag or "").split(".")[-1].lower()
    if t in _ELEMENTS:
        return _ELEMENTS[t]
    for k in ("button", "link", "input", "select", "checkbox", "switch", "menuitem", "tab"):
        if t.endswith(k):
            return _ELEMENTS.get(k)
    return None


def _tokens(text: str) -> list[str]:
    s = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", text or "")
    return [t for t in re.split(r"[^A-Za-z0-9]+", s.lower()) if t]


def role_of(signals: list[tuple[str, str]]) -> tuple[str, str, str] | None:
    """(key, label, reason) of the strongest role named by the signals [(text, reason)], else None."""
    for key, label, rx in _ROLES:
        for text, why in signals:
            if text and rx.search(text):
                return key, label, why
    return None


def sender_of(*texts: str, imports: list[str] | None = None) -> str | None:
    """The outside system named by a path, a function, a file or the modules a file imports."""
    toks: list[str] = []
    for t in texts:
        toks += _tokens(t)
    for m in imports or []:
        toks += _tokens(m.split(".")[0])
    for t in toks:
        if t in _SENDERS:
            return _SENDERS[t]
        key = res_mod.HINTS.get(t)
        if key and key in res_mod.SYSTEMS:
            return res_mod.SYSTEMS[key][1]
    return None


def actor(kind: str, label: str, reason: str) -> dict:
    return {"kind": kind, "label": label, "reason": reason, "guess": True}


def person(signals: list[tuple[str, str]], paths: list[str], default_reason: str) -> dict:
    """A person on the front end: the role the signals name, a guest on public pages, else "Osoba na froncie"."""
    r = role_of(signals)
    if r:
        return actor("admin", r[1], r[2])
    if paths and all(_GUEST.search(p) for p in paths):
        return actor("guest", "Gość (bez logowania)", f"ekran {paths[0]} jest dla niezalogowanych")
    return actor("person", "Osoba na froncie", default_reason)


def endpoint_actor(ep: dict, guards: list[str], callers: list[str], hook: bool, imports: list[str]) -> dict:
    """Who calls an endpoint: the front end when it does (with the role of its guards), else an outside system."""
    gsig = [(g, f"endpoint wymaga {g.split(':')[0].split('.')[-1]}") for g in guards]
    psig = [(ep["path"], f"ścieżka {ep['path']}")]
    if callers and not hook:
        who = callers[0].rsplit("/", 1)[-1]
        more = f" i jeszcze {len(callers) - 1}" if len(callers) > 1 else ""
        r = role_of(gsig + psig)
        if r:
            return actor("admin", r[1], r[2] + f", woła go {who}{more}")
        return actor("person", "Osoba na froncie", f"woła go frontend: {who}{more}")
    fn = ep.get("function") or ""
    if hook:
        name = sender_of(ep["path"], fn, ep.get("_path", ""), imports=imports)
        return actor("webhook", name or "System zewnętrzny",
                     f"webhook {ep['path']}" + (f", nazwa wskazuje {name}" if name else ""))
    if _HEALTH.search(ep["path"]):
        return actor("system", "Monitoring", f"ścieżka {ep['path']} to sprawdzenie stanu")
    r = role_of(gsig)
    if r:
        return actor("admin", r[1] + " (przez API)", r[2] + ", frontend go nie woła")
    name = sender_of(ep["path"], fn)
    if name:
        return actor("system", name, f"frontend go nie woła, ścieżka wskazuje {name}")
    return actor("system", "System zewnętrzny", "nie znalazłem wywołania w kodzie frontendu")


def is_hook_path(path: str) -> bool:
    return bool(_HOOK.search(path or ""))
