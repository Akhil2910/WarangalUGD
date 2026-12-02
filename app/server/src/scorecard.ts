/**
 * Reform scorecard, following the Telangana UCF reform scorecard:
 *  - each indicator scores Complied 1, Partially complied 0.5, Not complied 0; Not applicable is left out;
 *    a project indicator uses its newest counted report; a work indicator uses the newest counted report on each
 *    stretch (all its stages together);
 *  - a reform's score is the weighted average of its indicators (their weights in the master, or equal shares);
 *  - its applicable weight is its portfolio weight times the share of its indicators that have results;
 *  - RAG: no data grey; a critical indicator Not complied makes it red; else green ≥ 90%, amber ≥ 75%, red below;
 *  - the portfolio compliance index is the weighted average of the reforms with data.
 * "Counted" reports are those the Commissioner has approved (or the PDMC reviewed); with ?pending=1 also those
 * still going through the chain.
 */
import type { FastifyInstance } from 'fastify';
import { complianceScore, ragOf, REFORMS, type ReformResult } from 'shared';
import type { Q } from './works.ts';
import type { Db } from './db.ts';
import { indicatorsOf, reformWeights } from './workind.ts';
import { openActionsByReform } from './actions.ts';
import { cur } from './ulbctx.ts';
const U = () => Number(cur());

interface Tally { complied: number; partial: number; not_complied: number; na: number; with_evidence: number; reports: number }
const empty = (): Tally => ({ complied: 0, partial: 0, not_complied: 0, na: 0, with_evidence: 0, reports: 0 });
const add = (t: Tally, result: ReformResult, files: unknown[]) => {
  t.reports++;
  if (result === 'na') { t.na++; return; }
  if (result === 'pass') t.complied++; else if (result === 'partial') t.partial++; else t.not_complied++;
  if (files.length) t.with_evidence++;
};

export async function scorecard(q: Q, pending = false) {
  const statuses = pending ? `('submitted','checked','approved','reviewed')` : `('approved','reviewed')`;
  const inds = await indicatorsOf(q, null);
  const weights = await reformWeights(q);
  const actions = await openActionsByReform(q);
  // newest counted report of each project indicator (any period)
  const proj = await q<{ indicator: string; result: ReformResult; files: unknown[] }>(
    `SELECT DISTINCT ON (indicator) indicator, result, files FROM reform_reports WHERE ulb_id = ${U()} AND status IN ${statuses}
     ORDER BY indicator, period DESC, id DESC`);
  // newest counted report on each stretch for each work indicator code
  const work = await q<{ code: string; result: ReformResult; files: unknown[] }>(
    `SELECT DISTINCT ON (r.stretch_code, i.code) i.code, r.result, r.files FROM work_reports r JOIN indicator_master i ON i.id = r.indicator_id
     JOIN stretches s ON s.code = r.stretch_code AND s.ulb_id = r.ulb_id AND s.deleted_at IS NULL AND NOT s.hidden
     WHERE r.ulb_id = ${U()} AND r.status IN ${statuses} ORDER BY r.stretch_code, i.code, r.id DESC`);

  const reforms = REFORMS.map((rf) => {
    // one item per indicator code (a work indicator checked at several stages is one item)
    const codes = [...new Set(inds.filter((i) => i.reform === rf.code).map((i) => `${i.kind}|${i.code}`))];
    const items = codes.map((key) => {
      const [kind, code] = key.split('|') as ['project' | 'work', string];
      const rows = inds.filter((i) => i.kind === kind && i.code === code);
      const t = empty();
      if (kind === 'project') { const r = proj.find((p) => p.indicator === code); if (r) add(t, r.result, r.files); }
      else for (const r of work.filter((w) => w.code === code)) add(t, r.result, r.files);
      const score = complianceScore(t);
      return {
        kind, code, name: rows[0].name, critical: rows.some((r) => r.critical),
        weight: rows.find((r) => r.weight !== null)?.weight ?? null, tally: t, score,
        critical_breach: rows.some((r) => r.critical) && t.not_complied > 0,
      };
    });
    // indicator weights: as set in the master, the rest share what is left equally
    const set = items.filter((i) => i.weight !== null).reduce((a, i) => a + (i.weight as number), 0);
    const unset = items.filter((i) => i.weight === null).length;
    const share = unset ? Math.max(0, 100 - set) / unset : 0;
    const w = items.map((i) => (i.weight ?? share));
    const totalW = w.reduce((a, x) => a + x, 0) || 1;
    const scored = items.map((i, k) => ({ ...i, eff_weight: (w[k] / totalW) * 100 }));
    const withData = scored.filter((i) => i.score !== null);
    const wData = withData.reduce((a, i) => a + i.eff_weight, 0);
    const score = wData ? withData.reduce((a, i) => a + i.eff_weight * (i.score as number), 0) / wData : null;
    const crit = scored.filter((i) => i.critical_breach).length;
    const tally = scored.reduce((a, i) => ({
      complied: a.complied + i.tally.complied, partial: a.partial + i.tally.partial, not_complied: a.not_complied + i.tally.not_complied,
      na: a.na + i.tally.na, with_evidence: a.with_evidence + i.tally.with_evidence, reports: a.reports + i.tally.reports,
    }), empty());
    const counted = tally.complied + tally.partial + tally.not_complied;
    const weight = weights[rf.code] ?? 0;
    return {
      code: rf.code, title: rf.title, weight, applicable_weight: weight * (wData / 100), score, rag: ragOf(score, crit), critical: crit,
      evidence: counted ? tally.with_evidence / counted : null, tally, indicators: scored, actions: actions[rf.code] ?? { open: 0, overdue: 0 },
    };
  });
  const live = reforms.filter((r) => r.score !== null);
  const lw = live.reduce((a, r) => a + r.weight, 0);
  const index = lw ? live.reduce((a, r) => a + r.weight * (r.score as number), 0) / lw : null;
  const crit = reforms.reduce((a, r) => a + r.critical, 0);
  const counted = reforms.reduce((a, r) => a + r.tally.complied + r.tally.partial + r.tally.not_complied, 0);
  return {
    pending, index, rag: ragOf(index, crit), critical: crit,
    evidence: counted ? reforms.reduce((a, r) => a + r.tally.with_evidence, 0) / counted : null,
    weight_total: reforms.reduce((a, r) => a + r.weight, 0),
    counts: { green: reforms.filter((r) => r.rag === 'green').length, amber: reforms.filter((r) => r.rag === 'amber').length, red: reforms.filter((r) => r.rag === 'red').length, grey: reforms.filter((r) => r.rag === 'grey').length },
    actions: { open: Object.values(await openActionsByReform(q)).reduce((a, x) => a + x.open, 0), overdue: Object.values(await openActionsByReform(q)).reduce((a, x) => a + x.overdue, 0) },
    reforms,
  };
}


export function registerScorecard(app: FastifyInstance, db: Db) {
  const q: Q = db.query.bind(db);
  app.get<{ Querystring: { pending?: string } }>('/api/reforms/scorecard', async (req) => scorecard(q, req.query.pending === '1'));
}
