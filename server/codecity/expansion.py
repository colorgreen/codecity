"""Expanding an estate (docs/contract.md, "Expanding an estate"): the proposal is the town after `Layout.expand` on an
in-memory copy of the geography with a report of what grows and what makes room; accepting it runs the same
deterministic step on the persisted geography, provided the town is still the one the proposal was made on."""
from __future__ import annotations

from .layout import MoveError

STALE = "Mapa zmieniła się od czasu tej propozycji. Zaproponuj rozbudowę jeszcze raz."


class ExpansionService:
    def __init__(self, worlds):
        self.worlds = worlds

    def propose(self, project, area_id: str) -> tuple[dict, object]:
        """(Expansion, the world after it). Raises layout.MoveError."""
        (area, rep), after, now = self.worlds.try_out(
            project, lambda lay: lay.expand(area_id, *self.worlds.layout_inputs(project)))
        return self._out(area.id, area.path, rep, now, after, now.stamp), after

    def apply(self, project, area_id: str, stamp: str) -> dict:
        """Carry out the proposal made on the world `stamp`; `{area, previous}` like a move. Raises MoveError (409
        `stale` when the world is another one now)."""
        def change(lay):
            if self.worlds.stamp(project) != stamp:
                raise MoveError(409, "stale", STALE)
            area, _rep = lay.expand(area_id, *self.worlds.layout_inputs(project))
            return area, (area.rect.x, area.rect.z)
        return {"area": self.worlds.replan(project, change)["area"]}

    @staticmethod
    def _out(aid, path, rep: dict, now, after, stamp: str) -> dict:
        """The report with names, and how many buildings stand elsewhere than today."""
        names = {a["id"]: a for a in now.world["areas"]}
        names.update({a["id"]: a for a in after.world["areas"] if a["id"] not in names})
        old = {b["id"]: b for b in now.world["buildings"]}
        moved = [b["id"] for b in after.world["buildings"]
                 if b["id"] in old and (abs(b["x"] - old[b["id"]]["x"]) > 0.02 or abs(b["z"] - old[b["id"]]["z"]) > 0.02)]

        def ref(i):
            return {"id": i, "path": names[i]["path"], "name": names[i]["name"]}
        return {"areaId": aid, "path": path, "name": names[aid]["name"], "stamp": stamp, "mode": rep["mode"],
                "files": rep["files"], "spareLots": rep["spare"], "grow": rep["grow"], "annexes": rep["annexes"],
                "subEstates": rep["subEstates"], "grown": [ref(i) for i in rep["grown"]],
                "shifted": [{**ref(s["id"]), "dx": round(s["dx"], 2), "dz": round(s["dz"], 2)} for s in rep["shifted"]],
                "shiftedResources": rep["resources"], "movedBuildings": len(moved)}
