/**
 * The combined indicators on the server (the rules are in shared/combined.ts):
 *  - `combined`: the change-over day, and how each earlier code is shown from then on;
 *  - `liveIndicators`: the indicators in use, shown by the combined list, with the parts to answer. Where two earlier
 *    indicators became one (R05-S1 and R05-S2 are P-08), the last one carries it and the others are folded into it;
 *  - `readParts`: checks the answers of a report and works out the suggested result;
 *  - the change-over day in Masters, and the monthly summary of the work-indicator reports.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { indiaDate, judgePart, partCounts, partNumbers, partsAsked, REFORM_RESULT, suggestResult, type Indicator, type IndicatorPart, type PartAnswer, type PartInput, type PartRecord, type ReformResult, type Shown } from 'shared';
import { audit, HttpError } from './auth.ts';
import type { Db } from './db.ts';
import type { Q } from './works.ts';
import { has } from './perms.ts';
import { cur } from './ulbctx.ts';
import { draftIndicators } from './draft11.ts';
import { indicatorsOf } from './workind.ts';
const U = () => Number(cur());

export interface Combined {
  from: string | null; on: boolean;
  /** how an earlier code is shown (its own code and name when the change-over is not reached, or it is not in the list) */
  show: (code: string, name?: string) => Shown & { name: string };
  parts: (code: string) => IndicatorPart[];
}
export async function combined(q: Q, today = indiaDate()): Promise<Combined> {
  const [s] = await q<{ d: string | null }>(`SELECT settings->>'combined_from' AS d FROM ulbs WHERE id = ${U()}`);
  const from = s?.d || null;
  const on = !!from && today >= from;
  const list = on ? await draftIndicators(q) : [];
  const by = new Map(list.flatMap((i) => i.earlier.map((e) => [e, i] as const)));
  return {
    from, on,
    show: (code, name = '') => { const i = by.get(code); return i ? { show: i.code, was: i.earlier.join(', '), name: i.name } : { show: code, was: '', name }; },
    parts: (code) => by.get(code)?.parts ?? [],
  };
}

export type LiveIndicator = Indicator & Shown & { parts: IndicatorPart[]; /** earlier indicators now part of this one */ folded: string[] };
export async function liveIndicators(q: Q, kind: 'project' | 'work' | null, all = false, c?: Combined): Promise<LiveIndicator[]> {
  const cb = c ?? await combined(q);
  const rows = (await indicatorsOf(q, kind, all)).map((i): LiveIndicator => {
    const s = cb.show(i.code, i.name);
    return { ...i, ...s, parts: i.kind === 'work' ? partsAsked(s.show, cb.parts(i.code), { stage: i.stage_no }) : cb.parts(i.code), folded: [] };
  });
  if (!cb.on) return rows;
  const carrier = new Map<string, string>();
  for (const r of rows) if (r.kind === 'project' && r.was && r.active) carrier.set(r.show, r.code); // in code order, so the last one
  const folded = (r: LiveIndicator) => r.kind === 'project' && carrier.has(r.show) && carrier.get(r.show) !== r.code;
  return rows.filter((r) => !folded(r)).map((r) => ({ ...r, folded: r.kind === 'project' ? rows.filter((x) => folded(x) && x.show === r.show).map((x) => x.code) : [] }));
}

export const partsBody = z.array(z.object({
  no: z.number().int().min(1).max(50), answer: z.enum(['yes', 'no', 'na']).nullable().default(null),
  achieved: z.number().min(0).max(1e12).nullable().default(null), out_of: z.number().min(0).max(1e12).nullable().default(null), remark: z.string().trim().max(500).default(''),
})).max(50).default([]);

/** The answers of a report against the parts asked: kept with the wording of today; numbers decide the answer where they can. */
export function readParts(asked: IndicatorPart[], given: PartInput[], result: ReformResult, note: string): { parts: PartRecord[]; suggested: ReformResult | null } {
  const extra = given.find((g) => !asked.some((p) => p.no === g.no));
  if (extra) throw new HttpError(409, 'The parts of this indicator have changed. Open the report again.');
  const parts = asked.map((p): PartRecord => {
    const g = given.find((x) => x.no === p.no);
    const counts = partCounts(p), kind = partNumbers(p.pass_type);
    const achieved = kind ? g?.achieved ?? null : null, out_of = kind === 'share' ? g?.out_of ?? null : null;
    if (kind === 'share' && (achieved === null) !== (out_of === null)) throw new HttpError(400, `Part ${p.no}: enter both numbers, or neither.`);
    if (achieved !== null && out_of !== null && achieved > out_of) throw new HttpError(400, `Part ${p.no}: the first number is more than the number it is out of.`);
    const answer = p.effect === 'report' ? null : judgePart(p, achieved, out_of) ?? g?.answer ?? null;
    if (counts && !answer) throw new HttpError(400, `Answer part ${p.no}.`);
    return { no: p.no, answer, achieved, out_of, remark: g?.remark ?? '', what: p.what, pass_mark: p.pass_mark, effect: p.effect, counts };
  });
  const suggested = suggestResult(parts);
  if (suggested && suggested !== result && !note) throw new HttpError(400, `The answers point to "${REFORM_RESULT[suggested]}". Say in the note why you chose "${REFORM_RESULT[result]}".`);
  return { parts, suggested };
}
/** A finding for the corrective action: the note, and the parts not met. */
export const findingOf = (note: string, parts: PartRecord[]) => [note, ...(parts ?? []).filter((p) => p.counts && p.answer === 'no').map((p) => `Part ${p.no} not met: ${p.what}`)].filter(Boolean).join('\n').slice(0, 3000);

// ---------------- monthly summary of the work indicators ----------------
export async function monthly(q: Q, month: string, pending = false) {
  const cb = await combined(q);
  const inds = await liveIndicators(q, 'work', true, cb);
  const rows = await q<{ code: string; stretch_code: string; status: string; result: ReformResult; parts: PartRecord[] }>(
    `SELECT DISTINCT ON (r.stretch_code, r.indicator_id) i.code, r.stretch_code, r.status, r.result, r.parts FROM work_reports r JOIN indicator_master i ON i.id = r.indicator_id
     JOIN stretches s ON s.code = r.stretch_code AND s.ulb_id = r.ulb_id AND s.deleted_at IS NULL AND NOT s.hidden
     WHERE r.ulb_id = ${U()} AND r.status <> 'returned' AND to_char(r.submitted_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') = $1 ORDER BY r.stretch_code, r.indicator_id, r.id DESC`, [month]);
  const settled = (s: string) => s === 'approved' || s === 'reviewed';
  const codes = [...new Set(inds.filter((i) => i.active || rows.some((r) => r.code === i.code)).map((i) => i.code))];
  const indicators = codes.map((code) => {
    const { show, was, name, reform } = inds.find((i) => i.code === code)!;
    const mine = rows.filter((r) => r.code === code), use = mine.filter((r) => pending || settled(r.status));
    const n = (x: ReformResult) => use.filter((r) => r.result === x).length;
    const parts = cb.parts(code).filter((p) => p.active && p.effect !== 'none').map((p) => {
      const a = use.flatMap((r) => r.parts.filter((x) => x.no === p.no));
      const c = (k: PartAnswer) => a.filter((x) => x.answer === k).length;
      const yes = c('yes'), no = c('no');
      // the month's share: from the numbers when every answer has them, otherwise the share of checks that met the part
      const due = a.filter((x) => x.answer === 'yes' || x.answer === 'no');
      const numbers = partNumbers(p.pass_type) === 'share' && due.length > 0 && due.every((x) => x.out_of !== null);
      const sum = (k: 'achieved' | 'out_of') => due.reduce((t, x) => t + (x[k] ?? 0), 0);
      const achieved = numbers ? sum('achieved') : yes, out_of = numbers ? sum('out_of') : yes + no;
      const answer: PartAnswer | null = !a.length || p.effect === 'report' ? null : !(yes + no) ? 'na' : (judgePart(p.pass_type === 'None' ? { pass_type: 'All', threshold: '' } : p, achieved, out_of) ?? (no ? 'no' : 'yes'));
      return { no: p.no, what: p.what, pass_mark: p.pass_mark, effect: p.effect, counts: partCounts(p), yes, no_: no, na: c('na'), achieved, out_of, numbers, answer };
    });
    // parts nobody was asked this month do not hold the month's result back
    const answered = parts.filter((p) => p.answer);
    return { code, show, was, name, reform, stretches: new Set(use.map((r) => r.stretch_code)).size, reports: use.length, in_approval: mine.filter((r) => !settled(r.status)).length,
      complied: n('pass'), partial: n('partial'), not_complied: n('fail'), na: n('na'), parts, month_result: suggestResult(answered) };
  });
  return { month, pending, combined: cb.on, from: cb.from, indicators: indicators.sort((a, b) => a.show.localeCompare(b.show)) };
}

const monthOf = (v: unknown) => { const m = String(v ?? ''); return /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? m : indiaDate().slice(0, 7); };

export function registerCombined(app: FastifyInstance, db: Db) {
  const q: Q = db.query.bind(db);
  /** Once a report has been answered by parts, the day stays. */
  const started = async (t: Q) => (await t(`SELECT 1 FROM reform_reports WHERE ulb_id = ${U()} AND parts <> '[]'::jsonb UNION ALL SELECT 1 FROM work_reports WHERE ulb_id = ${U()} AND parts <> '[]'::jsonb LIMIT 1`)).length > 0;

  app.get('/api/masters/combined', async (req) => {
    const c = await combined(q);
    return { from: c.from, on: c.on, started: await started(q), today: indiaDate(), can_edit: has(req.user!, 'reform.masters') };
  });
  app.post('/api/masters/combined', async (req) => {
    const u = req.user!;
    if (!has(u, 'reform.masters')) throw new HttpError(403, 'Only those who keep the masters can set the change-over.');
    const r = z.object({ from: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-01$/).nullable() }).safeParse(req.body);
    if (!r.success) throw new HttpError(400, 'Choose the first day of a month, so that no reporting period mixes the two ways.');
    const from = r.data.from;
    if (from && from < `${indiaDate().slice(0, 7)}-01`) throw new HttpError(400, 'Choose this month or a later one.');
    const before = await db.tx(async (t) => {
      const [s] = await t<{ d: string | null }>(`SELECT settings->>'combined_from' AS d FROM ulbs WHERE id = ${U()} FOR UPDATE`);
      if (await started(t)) throw new HttpError(409, 'Reports have already been made by parts, so the day can no longer be changed.');
      await t(`UPDATE ulbs SET settings = CASE WHEN $1::text IS NULL THEN settings - 'combined_from' ELSE settings || jsonb_build_object('combined_from', $1::text) END, updated_at = now() WHERE id = ${U()}`, [from]);
      return s?.d ?? null;
    });
    await audit(db, u.id, 'combined_list_day_set', { before, after: from });
    return { ok: true };
  });

  app.get<{ Querystring: { month?: string; pending?: string } }>('/api/work-monthly', async (req) => monthly(q, monthOf(req.query.month), req.query.pending === '1'));
}
