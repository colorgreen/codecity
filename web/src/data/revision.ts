// Freshness of a project (docs/contract.md "Freshness"): `GET /api/projects/{key}/revision`, normalised.

export interface RevisionStatus {
  /** bumped on every new world and every change of Friday's data */
  revision: number;
  /** `World.project.revision` of the world the server serves now (null before its first scan) */
  worldRevision: number | null;
  sha: string | null; scannedAt: string | null;
  friday: { fingerprint: string; changedAt: string | null } | null;
  /** GitHub's head of the followed branch as Friday last saw it; `behind`: the clone (or mirror) lacks it */
  upstream: { sha: string; ref: string; syncedAt: string | null; behind: boolean } | null;
  /** the project is read from Code City's own mirror (`mirror = true`), not from the configured checkout */
  mirror: boolean;
  /** Code City's own mirror: the last fetch (null without a mirror or before the first one) */
  fetch: { at: string; ok: boolean; error: string | null } | null;
  rebuilding: boolean;
}

type Loose = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function normalizeRevision(v: unknown): RevisionStatus {
  const r = (v && typeof v === 'object' ? v : {}) as Loose;
  const f = r.friday as Loose | null | undefined;
  const u = r.upstream as Loose | null | undefined;
  const x = r.fetch as Loose | null | undefined;
  return {
    revision: int(r.revision) ?? 0, worldRevision: int(r.worldRevision),
    sha: str(r.sha), scannedAt: str(r.scannedAt),
    friday: f && typeof f === 'object' ? { fingerprint: str(f.fingerprint) ?? '', changedAt: str(f.changedAt) } : null,
    upstream: u && typeof u === 'object' && str(u.sha)
      ? { sha: str(u.sha)!, ref: str(u.ref) ?? '', syncedAt: str(u.syncedAt), behind: u.behind === true } : null,
    mirror: r.mirror === true,
    fetch: x && typeof x === 'object' ? { at: str(x.at) ?? '', ok: x.ok === true, error: str(x.error) } : null,
    rebuilding: r.rebuilding === true,
  };
}
