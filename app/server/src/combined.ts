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
import { addDays, indiaDate, judgePart, partDue, periodByParts, periodRange, REPORT_STATUS, type MetPart, type PeriodStatus, type ProjectDates, type ReportStatus, type WorkCycle, type WorkStage, partCounts, partNumbers, partsAsked, REFORM_RESULT, suggestResult, type Indicator, type IndicatorPart, type PartAnswer, type PartInput, type PartRecord, type ReformResult, type Shown } from 'shared';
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
  /** how often a work indicator is reported from the change-over day */
  cycle: (code: string) => WorkCycle;
  /** works start (as entered, or the first work stretch that was moved past the first stage) and commissioning */
  dates: ProjectDates; dates_set: ProjectDates;
}
/** The day the first work stretch was moved past the first stage; null when none was. */
async function firstWork(q: Q): Promise<string | null> {
  const [r] = await q<{ d: string | null }>(
    `SELECT to_char(min(coalesce(m.on_date, (m.at AT TIME ZONE 'Asia/Kolkata')::date)), 'YYYY-MM-DD') AS d FROM stage_moves m
     JOIN stretches s ON s.code = m.stretch_code AND s.ulb_id = m.ulb_id AND s.deleted_at IS NULL AND NOT s.hidden
     WHERE m.ulb_id = ${U()} AND m.to_no > (SELECT min(no) FROM stage_master WHERE ulb_id = ${U()} AND active AND NOT throughout)`);
  return r?.d ?? null;
}
export async function combined(q: Q, today = indiaDate()): Promise<Combined> {
  const [s] = await q<{ d: string | null; w: string | null; c: string | null }>(`SELECT settings->>'combined_from' AS d, settings->>'works_start' AS w, settings->>'commissioned' AS c FROM ulbs WHERE id = ${U()}`);
  const from = s?.d || null, dates_set = { works_start: s?.w || null, commissioned: s?.c || null };
  const dates = { ...dates_set, works_start: dates_set.works_start ?? await firstWork(q) };
  const on = !!from && today >= from;
  const list = on ? await draftIndicators(q) : [];
  const by = new Map(list.flatMap((i) => i.earlier.map((e) => [e, i] as const)));
  return {
    from, on, dates, dates_set,
    cycle: (code) => by.get(code)?.cycle ?? '',
    show: (code, name = '') => { const i = by.get(code); return i ? { show: i.code, was: i.earlier.join(', '), name: i.name } : { show: code, was: '', name }; },
    parts: (code) => by.get(code)?.parts ?? [],
  };
}

export type LiveIndicator = Indicator & Shown & { parts: IndicatorPart[]; /** earlier indicators now part of this one */ folded: string[]; cycle: WorkCycle };
/**
 * A work indicator reported once a month for the whole project is listed with the project indicators (monthly).
 * With `moved`, its rows are also given among the work indicators, for the stretch reports made before.
 */
export async function liveIndicators(q: Q, kind: 'project' | 'work' | null, all = false, c?: Combined, moved = false): Promise<LiveIndicator[]> {
  const cb = c ?? await combined(q);
  const list = await indicatorsOf(q, cb.on ? null : kind, all);
  const whole = new Set(list.filter((i) => i.kind === 'work' && cb.cycle(i.code) === 'project').map((i) => i.code));
  const out = fold(list.filter((i) => !whole.has(i.code)), cb);
  for (const code of whole) {
    const rows = list.filter((i) => i.code === code), i = rows.find((r) => r.active) ?? rows[0];
    out.push({ ...i, ...cb.show(code, i.name), kind: 'project', freq: 'monthly', stage_no: null, parts: cb.parts(code), folded: [], cycle: 'project' });
    if (moved) out.push(...rows.map((r) => ({ ...r, ...cb.show(code, r.name), parts: [], folded: [], cycle: 'project' as const })));
  }
  const rank = new Map(list.map((i, n) => [i.id, n]));
  return out.filter((i) => !kind || i.kind === kind).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
}
function fold(list: Indicator[], cb: Combined): LiveIndicator[] {
  const rows = list.map((i): LiveIndicator => {
    const cycle = i.kind === 'work' ? cb.cycle(i.code) : '';
    const s = cb.show(i.code, i.name);
    return { ...i, ...s, parts: i.kind === 'work' && !cycle ? partsAsked(s.show, cb.parts(i.code), { stage: i.stage_no }) : cb.parts(i.code), folded: [], cycle };
  });
  if (!cb.on) return rows;
  const carrier = new Map<string, string>();
  for (const r of rows) if (r.kind === 'project' && r.was && r.active) carrier.set(r.show, r.code); // in code order, so the last one
  const folded = (r: LiveIndicator) => r.kind === 'project' && carrier.has(r.show) && carrier.get(r.show) !== r.code;
  return rows.filter((r) => !folded(r)).map((r) => ({ ...r, folded: r.kind === 'project' ? rows.filter((x) => folded(x) && x.show === r.show).map((x) => x.code) : [] }));
}

/** The parts met in the reports of one indicator (newest per period, not returned). */
export const metOf = (reps: { period: string; status: string; parts: PartRecord[] }[]): MetPart[] =>
  reps.filter((r) => r.status !== 'returned').flatMap((r) => (r.parts ?? []).filter((p) => p.answer === 'yes').map((p) => ({ no: p.no, period: r.period })));
/** The parts of a returned report, as they stand now, when nothing else says what to ask. */
const askedBefore = (parts: IndicatorPart[], was: PartRecord[]) => parts.filter((p) => p.active && p.effect !== 'none' && was.some((x) => x.no === p.no));

/** What a project indicator is asked in a period: whether anything is due, and the parts to answer (none before the change-over). */
export function projectAsk(ind: Pick<LiveIndicator, 'show' | 'parts'>, period: string, cb: Combined, reps: { period: string; status: string; parts: PartRecord[] }[], today: string): { due: boolean; ask: IndicatorPart[] } {
  if (!cb.on || !ind.parts.length) return { due: true, ask: [] };
  const byParts = periodByParts(period, cb.from, today);
  const parts = partsAsked(ind.show, ind.parts, { period }).filter((p) => partDue(p, period, cb.dates, byParts ? metOf(reps) : [], today));
  const back = reps.find((r) => r.period === period && r.status === 'returned');
  return { due: parts.length > 0, ask: !byParts ? [] : parts.length || !back ? parts : askedBefore(ind.parts, back.parts ?? []) };
}

/** Of the rows of a monthly work indicator (one for each stage it was checked at), the one a stretch at this stage is reported under; undefined when no work is open. */
export function openRow<T extends { stage_no: number | null }>(rows: T[], stageNo: number, stages: WorkStage[]): T | undefined {
  const through = (r: T) => !!stages.find((s) => s.no === r.stage_no)?.throughout;
  const reg = rows.filter((r) => !through(r) && r.stage_no !== null).sort((a, b) => a.stage_no! - b.stage_no!);
  if (reg.length && stageNo >= reg[0].stage_no! && stageNo <= reg[reg.length - 1].stage_no!) return reg.filter((r) => r.stage_no! <= stageNo).pop();
  const first = Math.min(...stages.filter((s) => !s.throughout).map((s) => s.no));
  return stageNo > first ? rows.find(through) : undefined;
}
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
export interface StretchMonth<R> { key: string; label: string; period: string; indicator_id: number; status: PeriodStatus; status_label: string; report: R | null; ask: IndicatorPart[]; may_report: boolean }
/**
 * The months of a monthly work indicator on one stretch, newest first: this month and the last one (a month is often
 * reported in its first days after) while work is open, and every month or earlier check already reported.
 * `reps` are newest first; `openedOn` is the day the stretch reached the first of the indicator's stages.
 */
export function stretchMonths<R extends { id: number; indicator_id: number; period: string; status: ReportStatus; parts: PartRecord[] }>(
  rows: LiveIndicator[], reps: R[], stageNo: number, stages: WorkStage[], openedOn: string | null, cb: Combined, today: string): StretchMonth<R>[] {
  const open = openRow(rows.filter((r) => r.active), stageNo, stages);
  const month = today.slice(0, 7), last = addDays(`${month}-01`, -1).slice(0, 7);
  const mine = reps.filter((r) => rows.some((i) => i.id === r.indicator_id));
  const latest = new Map<string, R>();
  for (const r of mine) { const k = r.period || `stage${r.indicator_id}`; if (!latest.has(k)) latest.set(k, r); }
  const met = metOf([...latest.values()].filter((r) => r.period));
  const keys = new Set(latest.keys());
  if (open) for (const m of [month, last]) if (`${m}-01` >= cb.from! && (!openedOn || openedOn <= periodRange(m)!.to)) keys.add(m);
  return [...keys].sort((a, b) => Number(/^\d/.test(b)) - Number(/^\d/.test(a)) || b.localeCompare(a)).map((key) => {
    const r = latest.get(key) ?? null, byMonth = /^\d/.test(key);
    const parts = byMonth && open ? partsAsked(open.show, open.parts, { stage: stageNo }).filter((p) => partDue(p, key, cb.dates, met, today)) : [];
    const back = r?.status === 'returned';
    const status: PeriodStatus = r ? r.status : parts.length ? 'not_reported' : 'not_due';
    const row = rows.find((i) => i.id === r?.indicator_id);
    return { key, period: byMonth ? key : '', label: byMonth ? monthLabel(key) : `Stage ${row?.stage_no ?? ''} check`, indicator_id: r?.indicator_id ?? open!.id, status, status_label: REPORT_STATUS[status].label, report: r,
      ask: !byMonth ? [] : back && !parts.length ? askedBefore(rows[0].parts, r!.parts ?? []) : parts, may_report: status === 'not_reported' || back };
  });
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
    return { no: p.no, answer, achieved, out_of, remark: g?.remark ?? '', what: p.what, pass_mark: p.pass_mark, effect: p.effect, counts, must: p.must };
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
  const inds = await liveIndicators(q, 'work', true, cb, true);
  const rows = await q<{ code: string; stretch_code: string; status: string; result: ReformResult; parts: PartRecord[] }>(
    `SELECT DISTINCT ON (r.stretch_code, r.indicator_id) i.code, r.stretch_code, r.status, r.result, r.parts FROM work_reports r JOIN indicator_master i ON i.id = r.indicator_id
     JOIN stretches s ON s.code = r.stretch_code AND s.ulb_id = r.ulb_id AND s.deleted_at IS NULL AND NOT s.hidden
     WHERE r.ulb_id = ${U()} AND r.status <> 'returned' AND coalesce(nullif(r.period, ''), to_char(r.submitted_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM')) = $1 ORDER BY r.stretch_code, r.indicator_id, r.id DESC`, [month]);
  // those reported once a month for the whole project
  const whole = [...new Set(inds.filter((i) => i.cycle === 'project').map((i) => i.code))];
  if (whole.length) rows.push(...(await q<{ code: string; status: string; result: ReformResult; parts: PartRecord[] }>(
    `SELECT DISTINCT ON (indicator) indicator AS code, status, result, parts FROM reform_reports WHERE ulb_id = ${U()} AND status <> 'returned' AND period = $1 AND indicator = ANY($2::text[]) ORDER BY indicator, id DESC`, [month, whole])).map((r) => ({ ...r, stretch_code: '' })));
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
      return { no: p.no, what: p.what, pass_mark: p.pass_mark, effect: p.effect, counts: partCounts(p), must: p.must, yes, no_: no, na: c('na'), achieved, out_of, numbers, answer };
    });
    // parts nobody was asked this month do not hold the month's result back
    const answered = parts.filter((p) => p.answer);
    return { code, show, was, name, reform, whole: whole.includes(code), stretches: new Set(use.map((r) => r.stretch_code).filter(Boolean)).size, reports: use.length, in_approval: mine.filter((r) => !settled(r.status)).length,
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
    return { from: c.from, on: c.on, started: await started(q), dates: c.dates, dates_set: c.dates_set, today: indiaDate(), can_edit: has(req.user!, 'reform.masters') };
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

  /** The project's dates: entered once the day has come; null takes a date back. */
  app.post('/api/masters/project-dates', async (req) => {
    const u = req.user!;
    if (!has(u, 'reform.masters')) throw new HttpError(403, 'Only those who keep the masters can enter the project dates.');
    const day = z.string().regex(/^\d{4}-\d\d-\d\d$/).refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d)).nullable();
    const r = z.object({ works_start: day, commissioned: day }).safeParse(req.body);
    if (!r.success) throw new HttpError(400, 'Give a real date, or leave it empty.');
    const { works_start, commissioned } = r.data;
    if ([works_start, commissioned].some((d) => d && d > indiaDate())) throw new HttpError(400, 'Enter a date once it has come, not one in the future.');
    const before = await combined(q);
    const start = works_start ?? (before.dates_set.works_start ? null : before.dates.works_start);
    if (commissioned && start && commissioned < start) throw new HttpError(400, 'Commissioning cannot be before works start.');
    await q(`UPDATE ulbs SET settings = settings || jsonb_build_object('works_start', $1::text, 'commissioned', $2::text), updated_at = now() WHERE id = ${U()}`, [works_start, commissioned]);
    await audit(db, u.id, 'project_dates_set', { before: before.dates_set, after: r.data });
    return { ok: true };
  });

  app.get<{ Querystring: { month?: string; pending?: string } }>('/api/work-monthly', async (req) => monthly(q, monthOf(req.query.month), req.query.pending === '1'));
}
