import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { decodeSel, encodeSel, readUrl, urlQuery } from '../src/app/state';
import { changeMarks, changeWalk, DIFF_CLASS, diffRows, findChange, statusWord, topReasons, walkAt } from '../src/logic/changes';
import { normalizeChangeDetail } from '../src/data/normalize';
import { ChangeLayer } from '../src/scene/changes';
import { buildFixtureWorld } from '../src/data/fixtureWorld';
import { COLOURS_PR, fixtureTurn } from '../src/data/fixtureTurn';
import { fixtureChangeDetail } from '../src/data/fixtureChange';
import { FixtureSource } from '../src/data/fixtureSource';
import { ApiError } from '../src/data/source';
import type { ChangeReason } from '../src/types';

const world = buildFixtureWorld();

describe('change selection in the URL', () => {
  it('round-trips ch: with a path holding slashes and spaces', () => {
    const path = 'web/src/features/my cart/Discount Field.tsx';
    const q = urlQuery({ project: 'kramik', pr: 'pr-42', sel: { t: 'ch', id: path }, fixture: true });
    expect(q).toContain('sel=ch%3Aweb%2Fsrc%2Ffeatures%2Fmy+cart%2FDiscount+Field.tsx');
    const back = readUrl('?' + q);
    expect(back.sel).toEqual({ t: 'ch', id: path });
    expect(back.pr).toBe('pr-42');
    expect(encodeSel({ t: 'ch', id: path })).toBe('ch:' + path);
    // a path with a colon keeps everything after the first one
    expect(decodeSel('ch:docs/a:b.md')).toEqual({ t: 'ch', id: 'docs/a:b.md' });
  });
});

describe('change icons', () => {
  const turn = fixtureTurn(COLOURS_PR, world)!;
  const byId = new Map(world.buildings.map((b, i) => [b.id, i]));
  const { marks, arrows } = changeMarks(turn.steps.flatMap((s) => s.changes), (id) => world.buildings[byId.get(id)!]);
  const layer = new ChangeLayer(world.buildings);
  layer.set(marks, arrows, byId);

  it('maps every icon instance to the path of its mark', () => {
    expect(layer.spots.length).toBeGreaterThan(5);
    layer.spots.forEach((s, i) => expect(layer.pathOfIcon(i)).toBe(s.path));
    expect(layer.pathOfIcon(layer.spots.length)).toBeNull();
    // a satellite's change (the stories file of Button) has its icon over the garden and is the annex's change
    const story = marks.find((m) => m.annex === 'stories')!;
    expect(layer.spots.some((s) => s.path === story.path)).toBe(true);
    expect(layer.pathOfAnnex(story.buildingId!, 'stories')).toBe(story.path);
    expect(layer.pathOfAnnex(story.buildingId!, 'tests')).toBeNull();
  });

  it('picks an icon on screen where the shader draws it, and nothing beside it', () => {
    const target = marks.find((m) => m.status === 'modified' && !m.annex && m.buildingId)!;
    const b = world.buildings[byId.get(target.buildingId!)!];
    const W = 800, H = 600;
    const cam = new THREE.PerspectiveCamera(45, W / H, 0.5, 5000);
    cam.position.set(b.x + b.w / 2, 60, b.z + b.d / 2 + 40);
    cam.lookAt(b.x + b.w / 2, 0, b.z + b.d / 2);
    cam.updateMatrixWorld();
    layer.group.updateMatrixWorld();
    const i = layer.spots.findIndex((s) => s.path === target.path);
    // where the icon's centre lands: its anchor, lifted by 1.05 s in view space
    const anchor = new THREE.Vector3(layer.spots[i].x, 0, layer.spots[i].z);
    const top = (layer as unknown as { iconAt: THREE.Vector3[] }).iconAt[i];
    anchor.y = top.y;
    const v = anchor.clone().applyMatrix4(cam.matrixWorldInverse);
    const s = Math.max(0.55, -v.z * 0.024);
    v.y += s * 1.05;
    v.applyMatrix4(cam.projectionMatrix);
    const px = (v.x + 1) / 2 * W, py = (1 - v.y) / 2 * H;
    expect(layer.pickIcon(cam, px, py, W, H)?.path).toBe(target.path);
    expect(layer.pickIcon(cam, px, py, W, H)?.instanceId).toBe(i);
    expect(layer.pickIcon(cam, px + 200, py + 200, W, H)).toBeNull();
  });

  it('maps a ghost building hit to its change', () => {
    const ghost = marks.find((m) => m.ghost && !m.buildingId)!;
    const g = ghost.ghost!;
    const ray = new THREE.Raycaster(new THREE.Vector3(g.x + g.w / 2, 50, g.z + g.d / 2), new THREE.Vector3(0, -1, 0));
    layer.group.updateMatrixWorld(true);
    const hits = ray.intersectObject(layer.ghostMesh, false);
    expect(hits.length).toBeGreaterThan(0);
    expect(layer.pathOfGhost(hits[0])).toBe(ghost.path);
  });
});

describe('walk through the changes of a turn', () => {
  it('goes in step order, once per path, with files that have no building', () => {
    const turn = fixtureTurn('pr-42', world)!;
    const walk = changeWalk(turn);
    expect(walk.map((w) => w.path)).toEqual(turn.steps.flatMap((s) => s.changes.map((c) => c.path)));
    expect(walk[0]).toEqual({ path: 'api/app/cart/models.py', step: 0 });
    expect(findChange(turn, 'api/app/cart/models.py')?.buildingId).toBeNull();
    const at = walkAt(walk, 'api/app/cart/schemas.py');
    expect(at.i).toBe(5);
    expect(at.prev?.path).toBe('api/app/cart/router.py');
    expect(at.next).toEqual({ path: 'web/src/features/cart/DiscountField.tsx', step: 3 });
    expect(walkAt(walk, walk[0].path).prev).toBeNull();
    expect(walkAt(walk, walk[walk.length - 1].path).next).toBeNull();
    expect(walkAt(walk, 'nope').i).toBe(-1);
  });
  it('lists a path changed in two steps once, at its first step', () => {
    const c = (path: string) => ({ path, buildingId: null, status: 'modified' as const, additions: 1, deletions: 0, from: null, site: null, shapeIds: [] });
    const walk = changeWalk({ steps: [{ index: 0, title: 'a', layer: 'logic', changes: [c('x'), c('y')] }, { index: 1, title: 'b', layer: 'ui', changes: [c('y'), c('z')] }] });
    expect(walk).toEqual([{ path: 'x', step: 0 }, { path: 'y', step: 0 }, { path: 'z', step: 1 }]);
  });
});

describe('change card', () => {
  it('shows at most three reasons, worst first, the rest in "Więcej"', () => {
    const r = (tone: ChangeReason['tone'], text: string): ChangeReason => ({ kind: 'x', tone, text, ref: null });
    const { top, rest } = topReasons([r('ok', 'a'), r('warn', 'b'), r('bad', 'c'), r('warn', 'd'), r('bad', 'e')]);
    expect(top.map((x) => x.text)).toEqual(['c', 'e', 'b']);
    expect(rest.map((x) => x.text)).toEqual(['d', 'a']);
    expect(topReasons([]).top).toEqual([]);
  });

  it('says the status in Polish', () => {
    expect(['modified', 'added', 'deleted', 'renamed', 'unknown'].map((s) => statusWord(s as never))).toEqual(['zmieniony', 'nowy', 'usunięty', 'przeniesiony', 'zmieniony']);
  });

  it('normalises a ChangeDetail with missing optional fields', () => {
    const d = normalizeChangeDetail({ status: 'modified', reasons: [{ kind: 'finding', tone: 'bad', text: 'Błąd', ref: { t: 'ev', id: 'ev-1' } },
      { text: 'bez tonu', ref: { t: 'zz', id: 'q' } }, { tone: 'ok' }, { kind: 'dependency', tone: 'warn', text: 'zależność', ref: { t: 'dep', id: 2 } }],
    diff: { hunks: [{ header: '@@ -1 +1 @@', lines: ['+a', 3] }] } }, 'api/x.py');
    expect(d.path).toBe('api/x.py');
    expect(d.from).toBeNull();
    expect(d.buildingId).toBeNull();
    expect(d.basis).toBe('unavailable');
    expect(d.nature).toBe('unknown');
    expect(d.additions).toBeNull();
    expect(d.verdict).toEqual({ text: 'Zmieniony plik', tone: 'bad' });
    expect(d.reasons).toEqual([
      { kind: 'finding', tone: 'bad', text: 'Błąd', ref: { t: 'ev', id: 'ev-1' } },
      { kind: 'other', tone: 'warn', text: 'bez tonu', ref: null },
      { kind: 'dependency', tone: 'warn', text: 'zależność', ref: { t: 'dep', id: '2' } }]);
    expect(d.role).toBeNull();
    expect(d.functions).toEqual([]); expect(d.imports).toEqual([]); expect(d.endpoints).toEqual([]); expect(d.shapes).toEqual([]);
    expect(d.tests).toEqual({ changed: [], hasTests: null });
    expect(d.diff).toEqual({ hunks: [{ header: '@@ -1 +1 @@', oldStart: 0, newStart: 0, lines: ['+a'] }], truncated: false });
    const empty = normalizeChangeDetail(null, 'p');
    expect(empty).toMatchObject({ path: 'p', status: 'unknown', diff: null, reasons: [], verdict: { tone: 'ok' } });
  });

  it('renders a hunk: header, added lines green, removed red, context with line numbers', () => {
    const rows = diffRows({ truncated: false, hunks: [{ header: '@@ -10,3 +10,4 @@ def f():', oldStart: 10, newStart: 10, lines: [' a', '-b', '+c', '+d', ' e', '\\ No newline at end of file'] }] });
    expect(rows.map((r) => [DIFF_CLASS[r.kind], r.text, r.no])).toEqual([
      ['dl dl-hunk', '@@ -10,3 +10,4 @@ def f():', null],
      ['dl dl-ctx', 'a', 10],
      ['dl dl-del', 'b', null],
      ['dl dl-add', 'c', 11],
      ['dl dl-add', 'd', 12],
      ['dl dl-ctx', 'e', 13],
      ['dl dl-meta', '\\ No newline at end of file', null]]);
    expect(diffRows(null)).toEqual([]);
  });
});

describe('fixture change source', () => {
  it('tells the change of a file with findings worst first, linked to its events', () => {
    const turn = fixtureTurn('pr-42', world)!;
    const d = fixtureChangeDetail(turn, world, 'api/app/cart/service.py');
    expect(d.basis).toBe('diff');
    expect(d.verdict.tone).toBe('bad');
    expect(d.reasons[0]).toMatchObject({ kind: 'finding', tone: 'bad', ref: { t: 'ev', id: 'ev-1' } });
    expect(d.diff?.hunks.length).toBeGreaterThan(0);
    expect(d.role).toBeTruthy();
    // a file with no building (data) still has a card
    expect(fixtureChangeDetail(turn, world, 'api/app/cart/models.py').buildingId).toBeNull();
  });
  it('answers through the data source and refuses a file the PR does not change', async () => {
    const src = new FixtureSource();
    const d = await src.change('kramik', 'pr-42', 'api/app/cart/router.py');
    expect(d.reasons.some((r) => r.ref?.t === 'ep')).toBe(true);
    await expect(src.change('kramik', 'pr-42', 'nope.py')).rejects.toBeInstanceOf(ApiError);
    const scen = await src.change('kramik', 'pr-superadmin', (await src.turn('kramik', 'pr-superadmin')).steps[0].changes[0].path);
    expect(scen.diff).toBeNull();
    expect(scen.note).toBeTruthy();
  });
});
