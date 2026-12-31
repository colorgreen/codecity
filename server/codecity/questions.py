"""Questions about a place in the code (docs/contract.md, "Questions about the code"): the owner points at a building, an
estate, a dependency or a pull request and asks; Friday's model reads the files and answers.

Two kinds of conversation, both kept by Friday in its table `messages`: a file or directory of the map gets a thread of
its own (`POST /api/code-questions`, a negative number), a place looked at in an open pull request is asked about in the
conversation of that PR (`POST /api/items/{owner}/{repo}/{n}/messages`), where the model reads the PR's commit. The switch
is the one of the assessments (`[friday] assess`, never for `ask_friday = false`): both cost model money and write
nothing to GitHub. Answers are read from Friday's database (read-only).
"""
from __future__ import annotations

import re
import urllib.parse

from .assess import ASSESS_HEADER, OFF, BLOCKED
from .prod import ProdError
from .sensitive import is_sensitive

QUOTE = "> **Pytanie o kod:** "            # Friday's `pa_stages.codequestion.QUOTE`
QUESTION_MAX, LABEL_MAX, SHOWN = 4000, 200, 30
OLD_FRIDAY = "Ta wersja Friday nie odpowiada jeszcze na pytania o kod poza PR-em (POST /api/code-questions). Wdróż nowszą."


class QuestionService:
    def __init__(self, conf, friday_db, prod, assess):
        self.conf, self.friday, self.prod, self.assess = conf, friday_db, prod, assess

    def reason(self, project) -> str | None:
        """Why a question cannot be sent for the project (Polish), None when it can."""
        why = self.assess.reason(project)
        if why == BLOCKED:
            return "Pytania do Friday są wyłączone dla tego projektu (ask_friday = false w konfiguracji)."
        if why == OFF:
            return "Pytania do Friday są wyłączone w konfiguracji ([friday] assess)."
        if why is not None:
            return why.replace("Oceny refaktoru wymagają", "Pytania o kod wymagają")
        return None if isinstance(project.friday_repo, str) else "Ten projekt ma kilka repozytoriów: pytania o kod nie są w nim dostępne."

    def view(self, project, path: str | None, pr: str | None) -> dict:
        """`GET .../questions?path=&prId=`: may one be asked, and the conversation about the place: the newest thread of the path,
        or with `prId` the end of that PR's conversation."""
        why = self.reason(project)
        out = {"enabled": why is None, "reason": why, "thread": None, "pending": False, "messages": []}
        if not isinstance(project.friday_repo, str) or not self.friday or not self.friday.available():
            return out
        number = int(pr) if pr and pr.isdigit() else None
        if number is None and path:
            number = self._thread(project.friday_repo, path)
            out["thread"] = -number if number is not None else None
        if number is None:
            return out
        rows = self.friday.messages(project.friday_repo, number)
        out["pending"] = any(m["state"] == "pending" for m in rows)
        out["messages"] = [_message(m) for m in rows[-SHOWN:]]
        return out

    def _thread(self, repo: str, path: str) -> int | None:
        return next((n for n, text in self.friday.code_threads(repo) if quoted_path(text) == path), None)

    def ask(self, project, body: dict, header: str | None) -> dict:
        """`POST .../questions` {question, path?, line?, label?, prId?, thread?}: {thread}, the thread to go on with (None in a PR)."""
        if header != "1":
            raise ProdError(403, "assess_header", f"Brak nagłówka {ASSESS_HEADER}.")
        why = self.reason(project)
        if why is not None:
            raise ProdError(403 if not project.ask_friday else 409, "questions_off", why)
        q = _payload(body)
        repo, thread = project.friday_repo, q["thread"]
        if q["number"] is not None:
            text = (quote(q["path"], q["line"], q["label"]) + "\n\n" if q["path"] else "") + q["question"]
            url, payload, target = f"/api/items/{urllib.parse.quote(repo)}/{q['number']}/messages", {"text": text}, f"pr:{q['number']}"
        elif thread is not None:
            if self._thread(repo, q["path"]) != -thread:
                raise ProdError(404, "not_found", "Friday nie ma takiej rozmowy o tym miejscu.")
            url, payload, target = f"/api/code-questions/{thread}/messages", {"question": q["question"]}, f"file:{q['path']}"
        else:
            payload = {"repo": repo, "path": q["path"], "label": q["label"], "question": q["question"],
                       **({"line": q["line"]} if q["line"] else {})}
            url, target = "/api/code-questions", f"file:{q['path']}"
        try:
            with self.prod.lock:
                _status, data, _summary, _aid = self.prod.send(project, "question", target, "POST", url, payload,
                                                               lambda _d: "Pytanie o kod wysłane do Friday.")
        except ProdError as e:
            if q["number"] is None and thread is None and e.extra.get("fridayStatus") in (404, 405):
                raise ProdError(502, "friday_old", OLD_FRIDAY) from None
            raise
        new = data.get("id") if isinstance(data, dict) else None
        return {"thread": thread if thread is not None or q["number"] is not None else new}


def _code(s: str) -> str:
    return "`" + " ".join(s.replace("`", "'").split()) + "`"


def quote(path: str, line: int | None, label: str) -> str:
    """The first line of a question, as Friday writes it (`codequestion.quote`)."""
    return QUOTE + (f"{' '.join(label.split())} · " if label.strip() else "") + _code(path + (f":{line}" if line else ""))


def quoted_path(text: str) -> str | None:
    first = text.split("\n", 1)[0]
    m = re.search(r"`([^`]+?)(?::\d+)?`$", first) if first.startswith(QUOTE) else None
    return m.group(1) if m else None


def _message(m: dict) -> dict:
    """A message with the quote of the place taken out of the text (`about`)."""
    text, about = m["text"], None
    if m["role"] == "user" and text.startswith(QUOTE):
        first, _, rest = text.partition("\n")
        about, text = first[len(QUOTE):].replace("`", ""), rest.strip()
    return {"id": m["id"], "role": m["role"], "text": text, "about": about, "pending": m["state"] == "pending", "createdAt": m["created_at"]}


def _payload(b: dict) -> dict:
    def bad(msg):
        return ProdError(400, "bad_request", msg)
    question, path, line, label = b.get("question"), b.get("path"), b.get("line"), b.get("label") or ""
    pr, thread = b.get("prId"), b.get("thread")
    if not isinstance(question, str) or not question.strip():
        raise bad("Napisz pytanie.")
    if len(question) > QUESTION_MAX:
        raise bad(f"Pytanie jest za długie: najwyżej {QUESTION_MAX} znaków.")
    if pr is not None and not (isinstance(pr, str) and pr.isdigit()):
        raise bad("prId musi być numerem PR-a z Friday (hipotetyczne PR-y nie trafiają do Friday).")
    if path is None and pr is None:
        raise bad("Podaj miejsce w kodzie albo PR.")
    if path is not None:
        if not isinstance(path, str) or not path or not path.isprintable() or any(x in ("", "..") for x in path.split("/")):
            raise bad("Podaj ścieżkę pliku albo katalogu.")
        if is_sensitive(path):
            raise ProdError(403, "sensitive", "Ten plik może zawierać dane poufne: Code City o niego nie pyta.")
    if line is not None and (not isinstance(line, int) or isinstance(line, bool) or line < 1):
        raise bad("line musi być liczbą dodatnią.")
    if not isinstance(label, str) or len(label) > LABEL_MAX:
        raise bad("label: za długi opis miejsca.")
    if thread is not None and (not isinstance(thread, int) or isinstance(thread, bool) or thread < 1):
        raise bad("thread musi być liczbą dodatnią.")
    return {"question": question.strip(), "path": path, "line": line, "label": label, "number": int(pr) if pr else None, "thread": thread}
