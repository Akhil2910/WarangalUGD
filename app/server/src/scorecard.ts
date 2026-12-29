/**
 * Reform scorecard: plain counts, no score and no weights. For each indicator and reform: how many results are Complied,
 * Partially complied, Not complied and Not applicable, and how many are not reported yet.
 *  - a project indicator counts once, by its newest counted report;
 *  - a work indicator counts once for each work stretch, by its newest counted report there (all its stages together);
 *    "not reported" are the stretches where it is due now and has no counted report.
 * A project indicator with nothing due yet (e.g. before commissioning) is not counted as "not reported".
 * "Counted" reports are those the Commissioner has approved (or the PDMC reviewed); with ?pending=1 also those
 * still going through the chain.
 */
import type { FastifyInstance } from 'fastify';
import { REFORMS, type ReformResult } from 'shared';
import type { Q } from './works.ts';
import type { Db } from './db.ts';
import { dueAt, firstStage, stagesOf } from './workind.ts';
import { liveIndicators, openRow } from './combined.ts';
import { reformState } from './reforms.ts';
import { openActionsByReform } from './actions.ts';
import { cur } from './ulbctx.ts';
const U = () => Number(cur());

interface Tally { complied: number; partial: number; not_complied: number; na: number; not_reported: number; with_evidence: number }
const empty = (): Tally => ({ complied: 0, partial: 0, not_complied: 0, na: 0, not_reported: 0, with_evidence: 0 });
const add = (t: Tally, result: ReformResult, files: unknown[]) => {
  if (result === 'na') { t.na++; return; }
  if (result === 'pass') t.complied++; else if (result === 'partial') t.partial++; else t.not_complied++;
  if (files.length) t.with_evidence++;
};
const sum = (list: Tally[]) => list.reduce((a, t) => {
  for (const k of Object.keys(a) as (keyof Tally)[]) a[k] += t[k];
  return a;
}, empty());
/** Share of the results (Not applicable left out) that have evidence attached. */
const evidence = (t: Tally) => { const n = t.complied + t.partial + t.not_complied; return n ? t.with_evidence / n : null; };

export async function scorecard(q: Q, pending = false) {
  const statuses = pending ? `('submitted','checked','approved','reviewed')` : `('approved','reviewed')`;
  const inds = await liveIndicators(q, null);
  const stages = await stagesOf(q, true);
  const first = firstStage(stages);
  const actions = await openActionsByReform(q);
  // newest counted report of each project indicator (any period)
  const proj = await q<{ indicator: string; result: ReformResult; files: unknown[] }>(
    `SELECT DISTINCT ON (indicator) indicator, result, files FROM reform_reports WHERE ulb_id = ${U()} AND status IN ${statuses}
     ORDER BY indicator, period DESC, id DESC`);
  // newest counted report on each stretch for each work indicator code, with the stretch's work stage now
  const work = await q<{ code: string; result: ReformResult; files: unknown[]; work_stage: number }>(
    `SELECT DISTINCT ON (r.stretch_code, i.code) i.code, r.result, r.files, coalesce(s.work_stage, ${first}) AS work_stage FROM work_reports r JOIN indicator_master i ON i.id = r.indicator_id
     JOIN stretches s ON s.code = r.stretch_code AND s.ulb_id = r.ulb_id AND s.deleted_at IS NULL AND NOT s.hidden
     WHERE r.ulb_id = ${U()} AND r.status IN ${statuses} ORDER BY r.stretch_code, i.code, r.id DESC`);
  const perStage = (await q<{ work_stage: number; n: string }>(
    `SELECT coalesce(work_stage, ${first}) AS work_stage, count(*) AS n FROM stretches WHERE ulb_id = ${U()} AND deleted_at IS NULL AND NOT hidden GROUP BY 1`))
    .map((r) => ({ no: Number(r.work_stage), n: Number(r.n) }));

  const notDue = new Set((await reformState(q, null)).reforms.flatMap((r) => r.indicators).filter((i) => i.status === 'not_due').map((i) => i.code));
  const reforms = REFORMS.map((rf) => {
    // one item per indicator code (a work indicator checked at several stages is one item)
    const codes = [...new Set(inds.filter((i) => i.reform === rf.code).map((i) => `${i.kind}|${i.code}`))];
    const indicators = codes.map((key) => {
      const [kind, code] = key.split('|') as ['project' | 'work', string];
      const rows = inds.filter((i) => i.kind === kind && i.code === code);
      const t = empty();
      if (kind === 'project') {
        const r = proj.find((p) => p.indicator === code) ?? proj.find((p) => rows[0].folded.includes(p.indicator));
        if (r) add(t, r.result, r.files); else t.not_reported = notDue.has(code) ? 0 : 1;
      } else {
        const mine = work.filter((w) => w.code === code);
        for (const r of mine) add(t, r.result, r.files);
        const dueNow = (no: number) => (rows[0].cycle === 'monthly' ? !!openRow(rows, no, stages) : rows.some((i) => dueAt(i, no, stages)));
        t.not_reported = perStage.filter((s) => dueNow(s.no)).reduce((a, s) => a + s.n, 0) - mine.filter((w) => dueNow(Number(w.work_stage))).length;
      }
      return { kind, code, show: rows[0].show, was: rows[0].was, name: rows[0].name, tally: t };
    });
    const tally = sum(indicators.map((i) => i.tally));
    return { code: rf.code, title: rf.title, tally, evidence: evidence(tally), indicators, actions: actions[rf.code] ?? { open: 0, overdue: 0 } };
  });
  const tally = sum(reforms.map((r) => r.tally));
  const open = Object.values(actions);
  return {
    pending, tally, evidence: evidence(tally), reforms,
    actions: { open: open.reduce((a, x) => a + x.open, 0), overdue: open.reduce((a, x) => a + x.overdue, 0) },
  };
}

export function registerScorecard(app: FastifyInstance, db: Db) {
  const q: Q = db.query.bind(db);
  app.get<{ Querystring: { pending?: string } }>('/api/reforms/scorecard', async (req) => scorecard(q, req.query.pending === '1'));
}
