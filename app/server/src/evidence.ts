/**
 * Rule-based evidence checks on reports (they warn the checkers; nothing is blocked):
 *  - location: a photo's GPS is within 500 m of the work stretch (work indicators); a photo without a location is flagged;
 *  - time: a photo was taken in the reporting period or up to 30 days after it (project indicators), or within the
 *    30 days before the report was made (work indicators);
 *  - duplicate: the same file (same content fingerprint) is already evidence in another report.
 * Checks for many reports are worked out together, with a few queries.
 */
import { addDays, EVIDENCE_GPS_M, EVIDENCE_LATE_DAYS, periodRange, type EvidenceCheck } from 'shared';
import { distanceToLine, type Q } from './works.ts';
import { cur } from './ulbctx.ts';
const U = () => Number(cur());

export interface CheckInput {
  key: string;                                  // 'w<id>' or 'p<id>' — the report
  files: { id: string; name: string }[];
  stretch_code?: string | null;                 // work indicators
  period?: string | null;                       // project indicators
  submitted_at?: unknown;
}
interface FileRow { id: string; name: string; mime: string; sha256: string; gps: { lat: number; lon: number } | null; taken_at: unknown }

const dateOf = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : '').slice(0, 10);
const fmtD = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const km = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${m} m`);

export async function evidenceChecks(q: Q, reports: CheckInput[]): Promise<Map<string, EvidenceCheck[]>> {
  const out = new Map<string, EvidenceCheck[]>();
  const ids = [...new Set(reports.flatMap((r) => r.files.map((f) => f.id)))];
  if (!ids.length) return out;
  const files = await q<FileRow>(`SELECT id, name, mime, sha256, gps, taken_at FROM files WHERE id = ANY($1::uuid[]) AND ulb_id = ${U()}`, [ids]);
  const byId = new Map(files.map((f) => [String(f.id), f]));
  // other files with the same content, and the reports they are evidence in
  const shas = [...new Set(files.map((f) => f.sha256))];
  const twins = shas.length ? await q<{ id: string; sha256: string }>(`SELECT id, sha256 FROM files WHERE sha256 = ANY($1::text[]) AND ulb_id = ${U()}`, [shas]) : [];
  const twinIds = twins.map((t) => String(t.id));
  const uses = twinIds.length ? await q<{ fid: string; ref: string }>(
    `SELECT e->>'id' AS fid, 'w' || r.id || '|' || r.stretch_code AS ref FROM work_reports r, jsonb_array_elements(r.files) e WHERE r.ulb_id = ${U()} AND e->>'id' = ANY($1::text[])
     UNION ALL
     SELECT e->>'id' AS fid, 'p' || r.id || '|' || r.indicator || CASE WHEN r.period <> '' THEN ' ' || r.period ELSE '' END FROM reform_reports r, jsonb_array_elements(r.files) e WHERE r.ulb_id = ${U()} AND e->>'id' = ANY($1::text[])
     UNION ALL
     SELECT e->>'id' AS fid, 'a' || a.id || '|CA-' || lpad(a.id::text, 4, '0') FROM corrective_actions a, jsonb_array_elements(a.closure_files) e WHERE a.ulb_id = ${U()} AND e->>'id' = ANY($1::text[])`, [twinIds]) : [];
  const shaOf = new Map(twins.map((t) => [String(t.id), t.sha256]));
  const usesBySha = new Map<string, { fid: string; ref: string }[]>();
  for (const u of uses) { const s = shaOf.get(u.fid); if (s) usesBySha.set(s, [...(usesBySha.get(s) ?? []), u]); }
  // stretch lines for the location check
  const codes = [...new Set(reports.map((r) => r.stretch_code).filter(Boolean))] as string[];
  const geoms = codes.length ? await q<{ code: string; geom: { type: string; coordinates: unknown } }>(`SELECT code, geom FROM stretches WHERE code = ANY($1::text[]) AND ulb_id = ${U()}`, [codes]) : [];
  const geomOf = new Map(geoms.map((g) => [g.code, g.geom]));

  for (const r of reports) {
    const res: EvidenceCheck[] = [];
    for (const ref of r.files) {
      const f = byId.get(ref.id);
      if (!f) continue;
      const name = ref.name || f.name || 'file';
      const isImage = f.mime.startsWith('image/');
      // location (work indicators: against the stretch)
      if (isImage && r.stretch_code) {
        const g = geomOf.get(r.stretch_code);
        if (!f.gps) res.push({ file_id: ref.id, name, check: 'gps', ok: false, text: 'No location on the photo' });
        else if (g) {
          const d = distanceToLine(g, f.gps.lon, f.gps.lat);
          res.push({ file_id: ref.id, name, check: 'gps', ok: d <= EVIDENCE_GPS_M, text: d <= EVIDENCE_GPS_M ? `Taken ${km(d)} from the stretch` : `Taken ${km(d)} from the stretch (more than ${EVIDENCE_GPS_M} m)` });
        }
      }
      // time
      const taken = dateOf(f.taken_at);
      if (isImage && taken) {
        const range = r.period ? periodRange(r.period) : null;
        if (range) {
          const late = addDays(range.to, EVIDENCE_LATE_DAYS);
          const ok = taken >= range.from && taken <= late;
          res.push({ file_id: ref.id, name, check: 'time', ok, text: ok ? `Taken ${fmtD(taken)}, in the period` : `Taken ${fmtD(taken)}, outside the period (${fmtD(range.from)} – ${fmtD(range.to)})` });
        } else if (r.stretch_code && r.submitted_at) {
          const sub = dateOf(r.submitted_at);
          const ok = taken <= sub && taken >= addDays(sub, -EVIDENCE_LATE_DAYS);
          res.push({ file_id: ref.id, name, check: 'time', ok, text: ok ? `Taken ${fmtD(taken)}` : `Taken ${fmtD(taken)}, more than ${EVIDENCE_LATE_DAYS} days before the report` });
        }
      }
      // duplicate: the same content in another report
      const others = (usesBySha.get(f.sha256) ?? []).filter((u) => !u.ref.startsWith(`${r.key}|`));
      if (others.length) {
        const where = [...new Set(others.map((u) => u.ref.split('|')[1]))].slice(0, 3).join(', ');
        res.push({ file_id: ref.id, name, check: 'duplicate', ok: false, text: `Same file as in another report (${where})` });
      }
    }
    out.set(r.key, res);
  }
  return out;
}
