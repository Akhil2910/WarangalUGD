/**
 * Masters and work indicators.
 *
 * Masters (Reforms → Masters): the stage list, the project indicators and the work indicators, seeded from the
 * GWMC workbook (migration 020) and kept up to date in the app by those with "reform.masters". Nothing is deleted:
 * a row no longer wanted is switched off, so reports made against it keep their meaning.
 *
 * Work indicators are checked on each work stretch. Each stretch has a work stage, set by hand from the stage list
 * ("stage.set"). The work indicators of that stage, and those of the "throughout the works" stages once the stretch
 * has started, are due on it. Each report goes PIU Officer (reports) → PMU Officer (super check) → Commissioner
 * (approves) → PDMC (reviews), as for project indicators; one person never takes two steps on the same report.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { addDays, indiaDate, periodRange, REFORMS, REPORT_STATUS, ROLE_LABEL, skippedStages, STAGES, type Action, type EvidenceCheck, type Indicator, type PartRecord, type PeriodStatus, type ReformResult, type ReportStatus, type Role, type WorkStage } from 'shared';
import { audit, HttpError, type SessionUser } from './auth.ts';
import type { Db } from './db.ts';
import { codeOf, inArea, iso, loadStretch, type Q } from './works.ts';
import { has, roleEntry } from './perms.ts';
import { cur } from './ulbctx.ts';
import { openAction } from './actions.ts';
import { evidenceChecks } from './evidence.ts';
import { closeStageClocks, timedItems } from './timed.ts';
import { combined, findingOf, liveIndicators, openRow, partsBody, readParts, stretchMonths, type LiveIndicator, type StretchMonth } from './combined.ts';
const U = () => Number(cur());

/** Which permission takes the next step on a report in this status, and the status it moves to. */
export const NEXT: Partial<Record<ReportStatus, { action: 'reform.check' | 'reform.approve' | 'reform.review'; to: ReportStatus; who: string }>> = {
  submitted: { action: 'reform.check', to: 'checked', who: 'the PMU Officer' },
  checked: { action: 'reform.approve', to: 'approved', who: 'the Commissioner' },
  approved: { action: 'reform.review', to: 'reviewed', who: 'the PDMC' },
};
const IN_CHAIN: ReportStatus[] = ['submitted', 'checked', 'approved'];

// ---------------- masters ----------------
export async function stagesOf(q: Q, all = false): Promise<WorkStage[]> {
  return q<WorkStage>(`SELECT no, label, what, records, color, throughout, active FROM stage_master WHERE ulb_id = ${U()} ${all ? '' : 'AND active'} ORDER BY no`);
}
export async function indicatorsOf(q: Q, kind: 'project' | 'work' | null, all = false): Promise<Indicator[]> {
  const rows = await q<Indicator & { id: string }>(
    `SELECT id, kind, code, reform, stage_no, name, checked, rule, measure, recorded_in, freq, sort, active, weight, critical FROM indicator_master
     WHERE ulb_id = ${U()} ${kind ? `AND kind = '${kind}'` : ''} ${all ? '' : 'AND active'} ORDER BY reform, code, stage_no NULLS FIRST, sort`);
  return rows.map((r) => ({ ...r, id: Number(r.id), weight: r.weight === null || r.weight === undefined ? null : Number(r.weight) }));
}

/** The combined-list code and name of each earlier code, for the masters. */
const linksOf = async (q: Q) => Object.fromEntries((await q<{ code: string; name: string; earlier: string[] }>(`SELECT code, name, earlier FROM draft_indicators WHERE ulb_id = ${U()}`)).flatMap((d) => d.earlier.map((e) => [e, { code: d.code, name: d.name }])));

/** The roles of this ULB that have an action (from the permission grid, or the role's defaults). */
async function editorsOf(q: Q, action: Action): Promise<string[]> {
  const roles = await q<{ key: string; label: string; base_role: string; active: boolean }>(`SELECT key, label, base_role, active FROM roles WHERE ulb_id = ${U()} ORDER BY sort, label`);
  // the table holds only the built-in roles this ULB has changed, and the ones it added
  const list = [...(Object.keys(ROLE_LABEL) as Role[]).filter((k) => !roles.some((r) => r.key === k)).map((k) => ({ key: k as string, label: ROLE_LABEL[k], base_role: k as string })), ...roles.filter((r) => r.active)];
  const out: string[] = [];
  for (const r of list) if ((await roleEntry(q, U(), r.key, r.base_role as Role)).grants.includes(action)) out.push(r.label);
  return out;
}

/** The first regular (not "throughout") stage: a stretch at it has not started. */
export const firstStage = (stages: WorkStage[]) => stages.filter((s) => !s.throughout).map((s) => s.no).sort((a, b) => a - b)[0] ?? 0;
/** Is this work indicator due on a stretch at this work stage? */
export function dueAt(ind: Pick<Indicator, 'stage_no'>, stageNo: number, stages: WorkStage[]) {
  const st = stages.find((s) => s.no === ind.stage_no);
  if (!st) return false;
  return st.throughout ? stageNo > firstStage(stages) : ind.stage_no === stageNo;
}

/** The stage the recorded work points to (the automatic progress stage), as a stage-list number; a hint for setting the work stage. */
const SUGGEST: Record<string, number> = Object.fromEntries(STAGES.map((s, i) => [s.key, i]));

// ---------------- reports ----------------
interface RepRow {
  id: string; stretch_code: string; indicator_id: string; result: string; note: string; files: { id: string; name: string; kind: string }[];
  status: ReportStatus; observation: boolean; submitted_by: string; submitted_at: unknown; parts: PartRecord[]; suggested: ReformResult | null; period: string;
}
interface StepRow { report_id: string; step: string; note: string; by_user: string; by_name: string | null; by_role: string | null; at: unknown }

async function stepsFor(q: Q, ids: string[]) {
  const map = new Map<string, StepRow[]>();
  if (!ids.length) return map;
  const rows = await q<StepRow>(
    `SELECT s.report_id, s.step, s.note, s.by_user, s.at, us.name AS by_name, us.role AS by_role FROM work_steps s
     LEFT JOIN users us ON us.id = s.by_user WHERE s.report_id = ANY($1::bigint[]) ORDER BY s.at, s.id`, [ids]);
  for (const s of rows) map.set(String(s.report_id), [...(map.get(String(s.report_id)) ?? []), s]);
  return map;
}
function shape(r: RepRow, steps: StepRow[], u: SessionUser | null, checks: EvidenceCheck[] = []) {
  const st = steps.map((s) => ({ step: s.step, note: s.note, by_name: s.by_name, by_role: s.by_role, at: iso(s.at), mine: !!u && s.by_user === u.id }));
  const next = NEXT[r.status];
  const tookPart = st.some((s) => s.mine && s.step !== 'returned');
  const allowed = !!u && !!next && has(u, next.action);
  return {
    id: Number(r.id), indicator_id: Number(r.indicator_id), result: r.result, note: r.note, files: r.files, status: r.status, status_label: REPORT_STATUS[r.status].label,
    parts: r.parts ?? [], suggested: r.suggested, period: r.period, observation: r.observation, submitted_at: iso(r.submitted_at), steps: st.map(({ mine: _m, ...s }) => s),
    can_act: allowed && !tookPart,
    blocked_reason: allowed && tookPart ? 'You took an earlier step on this report; another person must take this one.' : '',
    checks, flags: checks.filter((c) => !c.ok).length,
  };
}

/** The Site Engineer (AEE or DEE of the area) explains why a stage was skipped. */
const mayExplain = (u: SessionUser, st: { admin_zone: string; ward: number }) => (u.role === 'aee' || u.role === 'dee') && inArea(u, st);

/** Moves that skipped a stage and still wait for the Site Engineer's explanation, newest first. */
async function openSkips(q: Q) {
  const rows = await q<{ id: string; stretch_code: string; skipped: number[]; to_no: number; at: unknown; road_name: string | null; admin_zone: string; ward: number }>(
    `SELECT m.id, m.stretch_code, m.skipped, m.to_no, m.at, s.road_name, s.admin_zone, s.ward FROM stage_moves m
     JOIN stretches s ON s.code = m.stretch_code AND s.ulb_id = m.ulb_id AND s.deleted_at IS NULL AND NOT s.hidden
     WHERE m.ulb_id = ${U()} AND m.skipped <> '[]'::jsonb AND m.explanation = '' ORDER BY m.id DESC`);
  return rows.map((r) => ({ ...r, id: Number(r.id), at: iso(r.at) }));
}

/** For the rows of a monthly indicator: the day the stretch first reached one of its stages (null when that was not recorded). */
async function openedDays(q: Q, code: string) {
  const moves = await q<{ to_no: number; on: string }>(`SELECT to_no, to_char(coalesce(on_date, (at AT TIME ZONE 'Asia/Kolkata')::date), 'YYYY-MM-DD') AS on FROM stage_moves WHERE ulb_id = ${U()} AND stretch_code = $1 ORDER BY id`, [code]);
  return (rows: Pick<Indicator, 'stage_no'>[]) => { const from = Math.min(...rows.map((r) => r.stage_no ?? 0)); return moves.find((m) => Number(m.to_no) >= from)?.on ?? null; };
}

/** The work-indicator panel of one stretch: its work stage, the indicators due now, and every report made on it. */
export async function stretchWork(q: Q, u: SessionUser, code: string) {
  const st = await loadStretch(q, code);
  const stages = await stagesOf(q, true);
  const cb = await combined(q);
  const inds = await liveIndicators(q, 'work', true, cb, true);
  const stageNo = (st as unknown as { work_stage: number | null }).work_stage ?? firstStage(stages);
  const reps = await q<RepRow>(`SELECT * FROM work_reports WHERE ulb_id = ${U()} AND stretch_code = $1 ORDER BY id DESC`, [code]);
  const steps = await stepsFor(q, reps.map((r) => r.id));
  const ck = await evidenceChecks(q, reps.map((r) => ({ key: `w${r.id}`, files: r.files, stretch_code: r.stretch_code, period: r.period, submitted_at: r.submitted_at })));
  const shaped = reps.map((r) => shape(r, steps.get(String(r.id)) ?? [], u, ck.get(`w${r.id}`)));
  const latest = new Map<number, (typeof shaped)[number]>();
  for (const r of shaped) if (!latest.has(r.indicator_id)) latest.set(r.indicator_id, r);
  const area = inArea(u, st);
  const canReport = has(u, 'reform.report') && area;
  const row = (i: (typeof inds)[number]) => {
    const r = latest.get(i.id) ?? null;
    const status: PeriodStatus = r ? r.status : 'not_reported';
    return {
      ...i, status, status_label: REPORT_STATUS[status].label, report: r, months: null as (Omit<StretchMonth<(typeof shaped)[number]>, 'may_report'> & { can_report: boolean })[] | null,
      history: shaped.filter((x) => x.indicator_id === i.id),
      // a new report when none is going through the chain (a reviewed check may be reported again, e.g. the next weekly check)
      // one now reported for the whole project takes no new report here; a returned one can still be put right
      can_report: canReport && i.active && !IN_CHAIN.includes(status as ReportStatus) && (i.cycle !== 'project' || status === 'returned'),
    };
  };
  // monthly indicators: one row for the indicator, with its months
  const openedOn = await openedDays(q, code);
  const monthly = [...new Set(inds.filter((i) => i.cycle === 'monthly').map((i) => i.code))].map((c) => {
    const rows = inds.filter((i) => i.code === c);
    const months = stretchMonths(rows, shaped, stageNo, stages, openedOn(rows), cb, indiaDate()).map(({ may_report, ...m }) => ({ ...m, can_report: canReport && may_report }));
    const open = openRow(rows.filter((i) => i.active), stageNo, stages);
    // what needs someone first: a returned month, one waiting for this person, otherwise the newest
    const head = months.find((m) => m.status === 'returned') ?? months.find((m) => m.report?.can_act) ?? months[0];
    if (!head) return null;
    return { open: !!open && head.status !== 'not_due', row: { ...row(open ?? rows.find((i) => i.id === head.indicator_id)!), status: head.status, status_label: `${head.label}: ${head.status_label}`, report: head.report, history: shaped.filter((x) => rows.some((i) => i.id === x.indicator_id)),
      months, can_report: months.some((m) => m.can_report) } };
  }).filter((x) => x !== null);
  const staged = inds.filter((i) => i.cycle !== 'monthly');
  const due = [...staged.filter((i) => i.active && i.cycle === '' && dueAt(i, stageNo, stages)).map(row), ...monthly.filter((m) => m.open).map((m) => m.row)].sort((a, b) => a.show.localeCompare(b.show) || (a.stage_no ?? 0) - (b.stage_no ?? 0));
  const dueIds = new Set(due.map((d) => d.id));
  // indicators of other stages that already have reports on this stretch
  const earlier = [...staged.filter((i) => !dueIds.has(i.id) && latest.has(i.id)).map((i) => { const r = row(i); return { ...r, can_report: i.cycle === 'project' && r.can_report }; }),
    ...monthly.filter((m) => !m.open && m.row.report).map((m) => m.row)];
  const moves = await q<{ id: string; on: string; from_no: number | null; to_no: number; note: string; at: unknown; by_name: string | null; skipped: number[]; explanation: string; explained_by_name: string | null; explained_at: unknown }>(
    `SELECT m.id, m.from_no, m.to_no, m.note, m.at, to_char(coalesce(m.on_date, (m.at AT TIME ZONE 'Asia/Kolkata')::date), 'YYYY-MM-DD') AS on, us.name AS by_name, m.skipped, m.explanation, ex.name AS explained_by_name, m.explained_at
     FROM stage_moves m LEFT JOIN users us ON us.id = m.by_user LEFT JOIN users ex ON ex.id = m.explained_by
     WHERE m.ulb_id = ${U()} AND m.stretch_code = $1 ORDER BY m.id DESC`, [code]);
  return {
    code, stage_no: stageNo, stages, suggested_stage: SUGGEST[st.stage] ?? null,
    due, earlier, timed: (await timedItems(q, u, code)).filter((i) => i.state !== 'closed'), moves: moves.map((m) => ({ ...m, id: Number(m.id), at: iso(m.at), explained_at: iso(m.explained_at) })),
    can: { set_stage: has(u, 'stage.set') && area, report: canReport, explain: mayExplain(u, st) },
  };
}

/** Counts for each work indicator (row = an indicator at a stage): stretches it is due on, and where their reports are. */
export async function workSummary(q: Q) {
  const stages = await stagesOf(q, true);
  const inds = await liveIndicators(q, 'work');
  const first = firstStage(stages);
  const perStage = await q<{ work_stage: number; n: string }>(
    `SELECT coalesce(work_stage, ${first}) AS work_stage, count(*) AS n FROM stretches WHERE ulb_id = ${U()} AND deleted_at IS NULL AND NOT hidden GROUP BY 1`);
  const nAt = new Map(perStage.map((r) => [Number(r.work_stage), Number(r.n)]));
  const started = perStage.filter((r) => Number(r.work_stage) > first).reduce((a, r) => a + Number(r.n), 0);
  // the newest report of each stretch for each indicator, with the stretch's current work stage
  const all = await q<{ id: string; stretch_code: string; period: string; indicator_id: string; status: ReportStatus; result: string; work_stage: number }>(
    `SELECT DISTINCT ON (r.stretch_code, r.indicator_id, r.period) r.id, r.stretch_code, r.period, r.indicator_id, r.status, r.result, coalesce(s.work_stage, ${first}) AS work_stage
     FROM work_reports r JOIN stretches s ON s.code = r.stretch_code AND s.ulb_id = r.ulb_id AND s.deleted_at IS NULL AND NOT s.hidden
     WHERE r.ulb_id = ${U()} ORDER BY r.stretch_code, r.indicator_id, r.period, r.id DESC`);
  /** the newest of each group */
  const newest = <T extends { id: string }>(rows: T[], key: (r: T) => string) => { const m = new Map<string, T>(); for (const r of rows) { const o = m.get(key(r)); if (!o || Number(r.id) > Number(o.id)) m.set(key(r), r); } return [...m.values()]; };
  const latest = newest(all, (r) => `${r.stretch_code}|${r.indicator_id}`);
  const month = indiaDate().slice(0, 7);
  // a monthly indicator is one row: due now = the stretches where its work is open, to report = those without this month's report;
  // results are the newest approved one of each stretch
  const monthlyRow = (rows: LiveIndicator[]) => {
    const i = rows[0], ids = new Set(rows.map((r) => r.id));
    const mine = all.filter((l) => ids.has(Number(l.indicator_id)));
    const open = (no: number) => !!openRow(rows, no, stages);
    const due = perStage.filter((r) => open(Number(r.work_stage))).reduce((a, r) => a + Number(r.n), 0);
    const now = new Set(mine.filter((l) => l.period === month && l.status !== 'returned' && open(Number(l.work_stage))).map((l) => l.stretch_code));
    const c = (s: ReportStatus) => mine.filter((l) => l.status === s).length;
    const results = newest(mine.filter((l) => l.status === 'approved' || l.status === 'reviewed'), (l) => l.stretch_code);
    const n = (r: ReformResult) => results.filter((l) => l.result === r).length;
    return { id: i.id, code: i.code, show: i.show, was: i.was, reform: i.reform, stage_no: i.stage_no, stage_label: 'Every month while work is open', monthly: true, name: i.name, checked: i.checked, due, to_report: Math.max(0, due - now.size),
      submitted: c('submitted'), checked_n: c('checked'), approved: c('approved'), reviewed: c('reviewed'), returned: c('returned'), complied: n('pass'), partial: n('partial'), not_complied: n('fail') };
  };
  return inds.flatMap((i) => {
    if (i.cycle === 'monthly') { const rows = inds.filter((x) => x.code === i.code); return rows[0].id === i.id ? [monthlyRow(rows)] : []; }
    const st = stages.find((s) => s.no === i.stage_no);
    const due = st?.throughout ? started : nAt.get(i.stage_no ?? -1) ?? 0;
    const mine = latest.filter((l) => Number(l.indicator_id) === i.id);
    const c = (f: (l: (typeof mine)[number]) => boolean) => mine.filter(f).length;
    const reportedNow = c((l) => l.status !== 'returned' && dueAt(i, Number(l.work_stage), stages));
    return [{
      id: i.id, code: i.code, show: i.show, was: i.was, reform: i.reform, stage_no: i.stage_no, stage_label: st?.label ?? '', monthly: false, name: i.name, checked: i.checked,
      due, to_report: Math.max(0, due - reportedNow),
      submitted: c((l) => l.status === 'submitted'), checked_n: c((l) => l.status === 'checked'), approved: c((l) => l.status === 'approved'),
      reviewed: c((l) => l.status === 'reviewed'), returned: c((l) => l.status === 'returned'),
      complied: c((l) => l.result === 'pass' && (l.status === 'approved' || l.status === 'reviewed')),
      partial: c((l) => l.result === 'partial' && (l.status === 'approved' || l.status === 'reviewed')),
      not_complied: c((l) => l.result === 'fail' && (l.status === 'approved' || l.status === 'reviewed')),
    }];
  });
}

/** My-tasks entries: one line per step waiting for this person, and one for returned reports (counts, not every stretch). */
/** The monthly indicators with stretches whose work is open and that have no report for the month that ended last. */
async function monthMissing(q: Q) {
  const cb = await combined(q), last = addDays(`${indiaDate().slice(0, 7)}-01`, -1).slice(0, 7), end = periodRange(last)!.to;
  if (!cb.on || `${last}-01` < cb.from!) return [];
  const inds = (await liveIndicators(q, 'work', false, cb)).filter((i) => i.cycle === 'monthly');
  const stages = await stagesOf(q);
  const st = await q<{ code: string; work_stage: number }>(`SELECT code, work_stage FROM stretches WHERE ulb_id = ${U()} AND deleted_at IS NULL AND NOT hidden ORDER BY code`);
  const moves = await q<{ stretch_code: string; to_no: number; on: string }>(`SELECT stretch_code, to_no, to_char(coalesce(on_date, (at AT TIME ZONE 'Asia/Kolkata')::date), 'YYYY-MM-DD') AS on FROM stage_moves WHERE ulb_id = ${U()} ORDER BY id`);
  const reported = await q<{ stretch_code: string; indicator_id: string }>(`SELECT DISTINCT stretch_code, indicator_id FROM work_reports WHERE ulb_id = ${U()} AND period = $1`, [last]);
  return [...new Set(inds.map((i) => i.code))].map((code) => {
    const rows = inds.filter((i) => i.code === code), from = Math.min(...rows.map((r) => r.stage_no ?? 0));
    const done = new Set(reported.filter((r) => rows.some((i) => i.id === Number(r.indicator_id))).map((r) => r.stretch_code));
    const opened = new Map<string, string>();
    for (const m of moves) if (Number(m.to_no) >= from && !opened.has(m.stretch_code)) opened.set(m.stretch_code, m.on);
    return { code, show: rows[0].show, name: rows[0].name, label: new Date(`${last}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }),
      stretches: st.filter((s) => !done.has(s.code) && openRow(rows, Number(s.work_stage), stages) && (opened.get(s.code) ?? end) <= end).map((s) => s.code) };
  }).filter((m) => m.stretches.length);
}

export async function workTasks(q: Q, u: SessionUser) {
  const tasks: { kind: string; tone: 'bad' | 'due' | 'wait'; title: string; detail: string; due: string | null; link: Record<string, string>; n?: number; since?: string | null }[] = [];
  const steps: [ReportStatus, string][] = [['submitted', 'Super-check'], ['checked', 'Approve'], ['approved', 'Review']];
  for (const [status, verb] of steps) {
    const next = NEXT[status]!;
    if (!has(u, next.action)) continue;
    const [r] = await q<{ n: string }>(
      `SELECT count(*) AS n FROM work_reports r JOIN stretches st ON st.code = r.stretch_code AND st.ulb_id = r.ulb_id AND st.deleted_at IS NULL AND NOT st.hidden WHERE r.ulb_id = ${U()} AND r.status = $1
         AND NOT EXISTS (SELECT 1 FROM work_steps s WHERE s.report_id = r.id AND s.by_user = $2 AND s.step <> 'returned')`, [status, u.id]);
    const n = Number(r.n);
    if (n) tasks.push({ kind: 'work', tone: 'wait', title: `${verb}: ${n} work-indicator report${n === 1 ? '' : 's'} on work stretches`, detail: REPORT_STATUS[status].label, due: null, n, link: { type: 'work', status } });
  }
  if (u.role === 'aee' || u.role === 'dee') {
    const mine = (await openSkips(q)).filter((s) => mayExplain(u, s));
    for (const s of mine.slice(0, 10))
      tasks.push({ kind: 'work', tone: 'due', title: `Explain the skipped stage${s.skipped.length === 1 ? '' : 's'} ${s.skipped.join(', ')}: ${s.stretch_code}`, detail: `${s.road_name || 'Work stretch'} was moved to stage ${s.to_no}${mine.length > 10 ? ` · ${mine.length} stretches wait in all` : ''}`, due: null, link: { type: 'stage_skip', code: s.stretch_code } });
  }
  if (has(u, 'reform.report')) {
    const [r] = await q<{ n: string }>(
      `SELECT count(*) AS n FROM (SELECT DISTINCT ON (stretch_code, indicator_id, period) status FROM work_reports WHERE ulb_id = ${U()}
         ORDER BY stretch_code, indicator_id, period, id DESC) x WHERE status = 'returned'`);
    const n = Number(r.n);
    if (n) tasks.push({ kind: 'work', tone: 'bad', title: `Report again: ${n} work-indicator report${n === 1 ? '' : 's'} returned`, detail: 'Returned to the PIU', due: null, link: { type: 'work', status: 'returned' } });
    for (const m of await monthMissing(q)) {
      const c = m.stretches;
      tasks.push({ kind: 'work', tone: 'due', title: `Report ${m.show} ${m.name} for ${m.label}: ${c.length} work stretch${c.length === 1 ? '' : 'es'}`, detail: `${c.slice(0, 5).join(', ')}${c.length > 5 ? ` and ${c.length - 5} more` : ''} · the month has ended`, due: null, link: { type: 'work', indicator: m.code } });
    }
  }
  return tasks;
}

// ---------------- schemas ----------------
const fileRef = z.object({ id: z.string().regex(/^[0-9a-f-]{36}$/), name: z.string().max(200).default(''), kind: z.enum(['photo', 'document']) });
const reportBody = z.object({ result: z.enum(['pass', 'partial', 'fail', 'na']), note: z.string().trim().max(3000).default(''), files: z.array(fileRef).max(10).default([]), parts: partsBody,
  /** the month of a monthly indicator (this month if left out), or the key of an earlier check that was returned */ period: z.string().max(30).default('') });
const decideBody = z.object({ decision: z.enum(['forward', 'return', 'observation']), note: z.string().trim().max(2000).default('') });
const manyBody = z.object({ ids: z.array(z.number().int().positive()).min(1).max(500), note: z.string().trim().max(2000).default('') });
const stageMove = z.object({ to: z.number().int().min(0).max(99), note: z.string().trim().max(1000).default(''), explanation: z.string().trim().max(1000).default(''),
  /** the day the stage was reached on site, when it is recorded later (today if left out) */ on: z.string().regex(/^\d{4}-\d\d-\d\d$/, 'Give a date.').refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d), 'Give a real date.').optional() });
const explainBody = z.object({ explanation: z.string().trim().min(5, 'Say why the stage was skipped.').max(1000) });
const stageBody = z.object({
  no: z.number().int().min(0).max(99), label: z.string().trim().min(2).max(80), what: z.string().trim().max(2000).default(''),
  records: z.string().trim().max(2000).default(''), color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Colour: #rrggbb').default('#94a3b8'),
  throughout: z.boolean().default(false), active: z.boolean().default(true),
});
const indBody = z.object({
  id: z.number().int().positive().optional(),
  kind: z.enum(['project', 'work']),
  code: z.string().trim().regex(/^[A-Z0-9][A-Z0-9-]{1,19}$/, 'Indicator code: capital letters, digits and - only, e.g. R04-S3.'),
  reform: z.string().trim(),
  stage_no: z.number().int().min(0).max(99).nullable().default(null),
  name: z.string().trim().min(3).max(300), checked: z.string().trim().max(3000).default(''),
  rule: z.string().trim().max(6000).default(''), measure: z.string().trim().max(4000).default(''), recorded_in: z.string().trim().max(1000).default(''),
  freq: z.enum(['monthly', 'quarterly', 'yearly', 'once']).default('once'), sort: z.number().int().min(0).max(10000).default(0), active: z.boolean().default(true),
  weight: z.number().min(0).max(100).nullable().default(null), critical: z.boolean().default(false),
});

export function registerWorkIndicators(app: FastifyInstance, db: Db) {
  const q: Q = db.query.bind(db);
  const parse = <T>(s: z.ZodType<T>, v: unknown): T => {
    const r = s.safeParse(v);
    if (!r.success) {
      const i = r.error.issues[0];
      throw new HttpError(400, i?.message && !i.message.startsWith('Invalid') && !i.message.startsWith('Expected') ? i.message : `Check the field "${i?.path.join('.') || 'input'}".`);
    }
    return r.data;
  };

  // ---------- masters ----------
  app.get('/api/masters', async (req) => ({
    reforms: REFORMS, stages: await stagesOf(q, true), indicators: await indicatorsOf(q, null, true), links: await linksOf(q), can_edit: has(req.user!, 'reform.masters'),
    editors: await editorsOf(q, 'reform.masters'),
  }));

  app.post('/api/masters/stages', async (req) => {
    const u = req.user!;
    if (!has(u, 'reform.masters')) throw new HttpError(403, 'Only those who keep the masters can change the stages.');
    const b = parse(stageBody, req.body);
    const old = await q<WorkStage>(`SELECT * FROM stage_master WHERE ulb_id = ${U()} AND no = $1`, [b.no]);
    await q(
      `INSERT INTO stage_master (ulb_id, no, label, what, records, color, throughout, active, updated_by, updated_at) VALUES (${U()},$1,$2,$3,$4,$5,$6,$7,$8, now())
       ON CONFLICT (ulb_id, no) DO UPDATE SET label = $2, what = $3, records = $4, color = $5, throughout = $6, active = $7, updated_by = $8, updated_at = now()`,
      [b.no, b.label, b.what, b.records, b.color, b.throughout, b.active, u.id]);
    await audit(db, u.id, old.length ? 'stage_master_changed' : 'stage_master_added', { before: old[0] ?? null, after: b });
    return { ok: true };
  });

  app.post('/api/masters/indicators', async (req) => {
    const u = req.user!;
    if (!has(u, 'reform.masters')) throw new HttpError(403, 'Only those who keep the masters can change the indicators.');
    const b = parse(indBody, req.body);
    if (!REFORMS.some((r) => r.code === b.reform)) throw new HttpError(400, 'Choose the reform this indicator belongs to.');
    if (b.kind === 'work') {
      if (b.stage_no === null) throw new HttpError(400, 'Choose the stage at which this work indicator is checked.');
      if (!(await q(`SELECT 1 FROM stage_master WHERE ulb_id = ${U()} AND no = $1`, [b.stage_no])).length) throw new HttpError(400, 'That stage is not in the stage list.');
    } else b.stage_no = null;
    const res = await db.tx(async (t) => {
      const clash = await t<{ id: string }>(
        `SELECT id FROM indicator_master WHERE ulb_id = ${U()} AND kind = $1 AND code = $2 AND coalesce(stage_no, -1) = coalesce($3::int, -1)`, [b.kind, b.code, b.stage_no]);
      if (clash.length && Number(clash[0].id) !== b.id)
        throw new HttpError(409, b.kind === 'work' ? `${b.code} is already checked at that stage. Change that row instead.` : `${b.code} is already in the list.`);
      if (b.id) {
        const [old] = await t<Indicator & { id: string }>(`SELECT * FROM indicator_master WHERE id = $1 AND ulb_id = ${U()} FOR UPDATE`, [b.id]);
        if (!old) throw new HttpError(404, 'Indicator not found.');
        if (old.kind !== b.kind) throw new HttpError(400, 'A project indicator cannot become a work indicator; add a new one instead.');
        // project reports are kept by indicator code: the code stays once something has been reported
        if (old.kind === 'project' && old.code !== b.code && (await t(`SELECT 1 FROM reform_reports WHERE ulb_id = ${U()} AND indicator = $1 LIMIT 1`, [old.code])).length)
          throw new HttpError(409, 'Reports have been made under this code, so it cannot be changed. Switch this one off and add a new indicator.');
        await t(
          `UPDATE indicator_master SET code = $2, reform = $3, stage_no = $4, name = $5, checked = $6, rule = $7, measure = $8, recorded_in = $9, freq = $10,
             sort = $11, active = $12, updated_by = $13, updated_at = now(), weight = $14, critical = $15 WHERE id = $1`,
          [b.id, b.code, b.reform, b.stage_no, b.name, b.checked, b.rule, b.measure, b.recorded_in, b.freq, b.sort, b.active, u.id, b.weight, b.critical]);
        return { id: b.id, action: 'indicator_master_changed', detail: { before: old, after: b } as Record<string, unknown> };
      }
      const [r] = await t<{ id: string }>(
        `INSERT INTO indicator_master (ulb_id, kind, code, reform, stage_no, name, checked, rule, measure, recorded_in, freq, sort, active, updated_by, weight, critical)
         VALUES (${U()},$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [b.kind, b.code, b.reform, b.stage_no, b.name, b.checked, b.rule, b.measure, b.recorded_in, b.freq, b.sort, b.active, u.id, b.weight, b.critical]);
      return { id: Number(r.id), action: 'indicator_master_added', detail: b as Record<string, unknown> };
    });
    await audit(db, u.id, res.action, res.detail);
    return { ok: true, id: res.id };
  });

  // ---------- one stretch ----------
  app.get<{ Params: { code: string } }>('/api/stretches/:code/work', async (req) => stretchWork(q, req.user!, codeOf(req.params)));

  app.post<{ Params: { code: string } }>('/api/stretches/:code/work-stage', async (req) => {
    const u = req.user!;
    const code = codeOf(req.params);
    const b = parse(stageMove, req.body);
    const moved = await db.tx(async (t) => {
      const st = await loadStretch(t, code, true);
      if (!has(u, 'stage.set') || !inArea(u, st)) throw new HttpError(403, 'You cannot set the work stage of this stretch.');
      const [stage] = await t<{ label: string; throughout: boolean; active: boolean }>(`SELECT label, throughout, active FROM stage_master WHERE ulb_id = ${U()} AND no = $1`, [b.to]);
      if (!stage || !stage.active) throw new HttpError(400, 'That stage is not in the stage list.');
      if (stage.throughout) throw new HttpError(400, `"${stage.label}" holds checks made all through the works; a stretch is not set to it.`);
      const from = (st as unknown as { work_stage: number | null }).work_stage;
      if (from === b.to) return null;
      // stages are taken in order; a skip is saved, and flagged for the Site Engineer to explain
      const stages = await stagesOf(t);
      const past = await t<{ from_no: number | null; to_no: number; skipped: number[]; on: string }>(
        `SELECT from_no, to_no, skipped, to_char(coalesce(on_date, (at AT TIME ZONE 'Asia/Kolkata')::date), 'YYYY-MM-DD') AS on FROM stage_moves WHERE ulb_id = ${U()} AND stretch_code = $1 ORDER BY id`, [code]);
      const on = b.on ?? indiaDate();
      if (on > indiaDate()) throw new HttpError(400, 'The day of the change cannot be in the future.');
      const last = past[past.length - 1]?.on;
      if (last && on < last) throw new HttpError(400, `The stretch reached its present stage on ${last}; this change cannot be before that.`);
      const skipped = skippedStages(from ?? firstStage(stages), b.to, stages, past.flatMap((m) => [...(m.from_no === null ? [] : [m.from_no]), m.to_no, ...m.skipped]));
      const why = skipped.length && mayExplain(u, st) ? b.explanation : '';
      await t(`UPDATE stretches SET work_stage = $2 WHERE code = $1 AND ulb_id = ${U()}`, [code, b.to]);
      await t(`INSERT INTO stage_moves (ulb_id, stretch_code, from_no, to_no, note, by_user, skipped, explanation, explained_by, explained_at, on_date) VALUES (${U()},$1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10)`,
        [code, from, b.to, b.note, u.id, JSON.stringify(skipped), why, why ? u.id : null, why ? new Date().toISOString() : null, on]);
      if (b.to >= 1 && (from ?? 0) < 1) await (await import('./fronts.ts')).raiseUncarded(t, u.id, code); // loaded here: the two modules need each other
      await closeStageClocks(t, u, st as unknown as { code: string; max_dia_mm: number | null; max_depth_m: number | null }, from ?? firstStage(stages), b.to);
      return { code, from, on, to: b.to, note: b.note, skipped, explanation: why };
    });
    if (moved) await audit(db, u.id, 'work_stage_set', moved);
    return { ok: true, unchanged: !moved, skipped: moved?.skipped ?? [] };
  });

  /** The Site Engineer explains a skipped stage; the explanation is kept with the move and is given once. */
  app.post<{ Params: { code: string; id: string } }>('/api/stretches/:code/stage-moves/:id/explain', async (req) => {
    const u = req.user!;
    const code = codeOf(req.params);
    const b = parse(explainBody, req.body);
    if (!/^\d{1,15}$/.test(req.params.id)) throw new HttpError(404, 'Stage change not found.');
    await db.tx(async (t) => {
      const st = await loadStretch(t, code);
      if (!mayExplain(u, st)) throw new HttpError(403, 'The Site Engineer (AEE or DEE) of this area explains a skipped stage.');
      const [m] = await t<{ skipped: number[]; explanation: string }>(`SELECT skipped, explanation FROM stage_moves WHERE id = $1 AND ulb_id = ${U()} AND stretch_code = $2 FOR UPDATE`, [req.params.id, code]);
      if (!m) throw new HttpError(404, 'Stage change not found.');
      if (!m.skipped.length) throw new HttpError(400, 'No stage was skipped in this change.');
      if (m.explanation) throw new HttpError(409, 'This is already explained.');
      await t('UPDATE stage_moves SET explanation = $2, explained_by = $3, explained_at = now() WHERE id = $1', [req.params.id, b.explanation, u.id]);
    });
    await audit(db, u.id, 'stage_skip_explained', { code, move: Number(req.params.id), explanation: b.explanation });
    return { ok: true };
  });

  app.post<{ Params: { code: string; id: string } }>('/api/stretches/:code/work/:id/report', async (req) => {
    const u = req.user!;
    const code = codeOf(req.params);
    const b = parse(reportBody, req.body);
    if (b.result === 'na' && !b.note) throw new HttpError(400, 'Say why it does not apply.');
    if ((b.result === 'partial' || b.result === 'fail') && !b.note) throw new HttpError(400, 'Say what is not met yet.');
    if (b.result !== 'na' && !b.files.length) throw new HttpError(400, 'Attach the evidence (a photo or document).');
    return db.tx(async (t) => {
      const st = await loadStretch(t, code, true);
      if (!has(u, 'reform.report')) throw new HttpError(403, 'The PIU Officer reports work indicators.');
      if (!inArea(u, st)) throw new HttpError(403, 'This stretch is outside your area.');
      const cb = await combined(t);
      const live = await liveIndicators(t, 'work', false, cb, true);
      const ind = live.find((i) => i.id === Number(req.params.id));
      if (!ind) throw new HttpError(404, 'Work indicator not found.');
      const stages = await stagesOf(t, true);
      const stageNo = (st as unknown as { work_stage: number | null }).work_stage ?? firstStage(stages);
      let target = ind.id, period = '', ask = ind.parts;
      if (ind.cycle === 'monthly') {
        const rows = live.filter((i) => i.code === ind.code);
        const reps = (await t<RepRow>(`SELECT * FROM work_reports WHERE ulb_id = ${U()} AND stretch_code = $1 AND indicator_id = ANY($2::bigint[]) ORDER BY id DESC`, [code, rows.map((i) => i.id)])).map((r) => ({ ...r, id: Number(r.id), indicator_id: Number(r.indicator_id) }));
        const m = stretchMonths(rows, reps, stageNo, stages, (await openedDays(t, code))(rows), cb, indiaDate()).find((x) => x.key === (b.period || indiaDate().slice(0, 7)));
        if (!m || m.status === 'not_due') throw new HttpError(400, 'This work indicator is not due on the stretch for that month.');
        if (!m.may_report) throw new HttpError(409, `A report on this is already made for ${m.label} (${m.status_label.toLowerCase()}).`);
        ({ indicator_id: target, period, ask } = m);
      } else if (b.period) throw new HttpError(400, 'This work indicator is reported by stage, not by month.');
      else if (ind.cycle === '' && !dueAt(ind, stageNo, stages)) throw new HttpError(400, 'This work indicator is not checked at the stretch\'s current work stage.');
      const { parts, suggested } = readParts(ask, b.parts, b.result, b.note);
      const prev = await t<{ status: ReportStatus }>(`SELECT status FROM work_reports WHERE ulb_id = ${U()} AND stretch_code = $1 AND indicator_id = $2 AND ($3 = '' OR period = $3) ORDER BY id DESC LIMIT 1`, [code, target, period]);
      if (ind.cycle === 'project' && prev[0]?.status !== 'returned') throw new HttpError(409, `${ind.show} is now reported once a month for the whole project (Reforms).`);
      if (prev[0] && IN_CHAIN.includes(prev[0].status)) throw new HttpError(409, `A report on this is already going through (${REPORT_STATUS[prev[0].status].label.toLowerCase()}).`);
      for (const f of b.files) if (!(await t(`SELECT 1 FROM files WHERE id = $1 AND ulb_id = ${U()}`, [f.id])).length) throw new HttpError(400, 'An attached file was not found. Attach it again.');
      const [r] = await t<{ id: string }>(
        `INSERT INTO work_reports (ulb_id, stretch_code, indicator_id, result, note, files, submitted_by, parts, suggested, period) VALUES (${U()},$1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9) RETURNING id`,
        [code, target, b.result, b.note, JSON.stringify(b.files), u.id, JSON.stringify(parts), suggested, period]);
      await t('INSERT INTO work_steps (report_id, step, note, by_user) VALUES ($1, $2, $3, $4)', [r.id, 'submitted', b.note, u.id]);
      return { ok: true, id: Number(r.id) };
    });
  });

  // ---------- the chain ----------
  async function decide(t: Q, u: SessionUser, id: number, decision: 'forward' | 'return' | 'observation', note: string) {
    const [r] = await t<{ id: string; status: ReportStatus; result: string; note: string; stretch_code: string; indicator_id: string; period: string; parts: PartRecord[] }>(`SELECT id, status, result, note, stretch_code, indicator_id, period, parts FROM work_reports WHERE id = $1 AND ulb_id = ${U()} FOR UPDATE`, [id]);
    if (!r) throw new HttpError(404, 'Report not found.');
    const next = NEXT[r.status];
    if (!next) throw new HttpError(409, r.status === 'reviewed' ? 'This report is already reviewed.' : 'This report was returned to the PIU.');
    if (!has(u, next.action)) throw new HttpError(403, `This step is for ${next.who}.`);
    if ((await t(`SELECT 1 FROM work_steps WHERE report_id = $1 AND by_user = $2 AND step <> 'returned'`, [r.id, u.id])).length)
      throw new HttpError(403, 'You took an earlier step on this report; another person must take this one.');
    if (decision === 'return') {
      if (r.status === 'approved') throw new HttpError(400, 'The PDMC reviews an approved report; record observations instead of returning it.');
      if (!note) throw new HttpError(400, 'Give the reason for returning it, so the PIU can correct it.');
      await t(`UPDATE work_reports SET status = 'returned' WHERE id = $1`, [r.id]);
      await t('INSERT INTO work_steps (report_id, step, note, by_user) VALUES ($1, $2, $3, $4)', [r.id, 'returned', note, u.id]);
      return 'returned';
    }
    if (decision === 'observation') {
      if (r.status !== 'approved') throw new HttpError(400, 'Observations are recorded at the PDMC review.');
      if (!note) throw new HttpError(400, 'Write the observations.');
    }
    await t('UPDATE work_reports SET status = $2, observation = $3 WHERE id = $1', [r.id, next.to, decision === 'observation']);
    await t('INSERT INTO work_steps (report_id, step, note, by_user) VALUES ($1, $2, $3, $4)', [r.id, next.to, note, u.id]);
    // an approved Not complied / Partially complied finding gets a corrective action
    if (next.to === 'approved' && (r.result === 'fail' || r.result === 'partial')) {
      const [ind] = await t<{ code: string; reform: string; critical: boolean }>('SELECT code, reform, critical FROM indicator_master WHERE id = $1', [r.indicator_id]);
      if (ind) await openAction(t, { source: 'work', report_id: Number(r.id), reform: ind.reform, indicator: ind.code, indicator_id: Number(r.indicator_id), stretch_code: r.stretch_code, period: r.period, result: r.result, finding: findingOf(r.note, r.parts), critical: ind.critical, by: u.id });
    }
    return next.to;
  }

  app.post<{ Params: { id: string } }>('/api/work-reports/:id/decide', async (req) => {
    const b = parse(decideBody, req.body);
    const status = await db.tx((t) => decide(t, req.user!, Number(req.params.id), b.decision, b.note));
    return { ok: true, status };
  });

  /** Pass many reports on in one go (each one checked as if done alone); returns what was done and what was not. */
  app.post('/api/work-reports/forward-many', async (req) => {
    const u = req.user!;
    const b = parse(manyBody, req.body);
    let done = 0;
    const skipped: { id: number; reason: string }[] = [];
    for (const id of b.ids) {
      try { await db.tx((t) => decide(t, u, id, 'forward', b.note)); done++; }
      catch (e) { skipped.push({ id, reason: (e as Error).message }); }
    }
    if (done) await audit(db, u.id, 'work_reports_forwarded', { done, skipped: skipped.length });
    return { ok: true, done, skipped };
  });

  /** The list of reports (newest first), filtered; for the work-indicator pages, the dashboard and the approvers. */
  app.get<{ Querystring: { status?: string; indicator?: string; reform?: string; stage?: string; zone?: string; mine?: string; q?: string; limit?: string } }>('/api/work-reports', async (req) => {
    const u = req.user!;
    const f = req.query;
    const where = [`r.ulb_id = ${U()}`];
    const args: unknown[] = [];
    const arg = (v: unknown) => { args.push(v); return `$${args.length}`; };
    // the newest report for each stretch and indicator (and month)
    const latestOnly = `r.id = (SELECT max(id) FROM work_reports x WHERE x.ulb_id = r.ulb_id AND x.stretch_code = r.stretch_code AND x.indicator_id = r.indicator_id AND x.period = r.period)`;
    where.push(latestOnly);
    if (f.status && /^(submitted|checked|approved|reviewed|returned)$/.test(f.status)) where.push(`r.status = ${arg(f.status)}`);
    if (f.indicator) where.push(`i.code = ${arg(f.indicator)}`);
    if (f.reform) where.push(`i.reform = ${arg(f.reform)}`);
    if (f.stage && /^\d+$/.test(f.stage)) where.push(`i.stage_no = ${arg(Number(f.stage))}`);
    if (f.zone) where.push(`s.admin_zone = ${arg(f.zone)}`);
    if (f.q) where.push(`(s.code ILIKE ${arg(`%${f.q}%`)} OR coalesce(s.road_name, '') ILIKE $${args.length})`);
    if (f.mine === '1') {
      const st = (Object.entries(NEXT) as [ReportStatus, NonNullable<(typeof NEXT)[ReportStatus]>][]).filter(([, n]) => has(u, n.action)).map(([k]) => k);
      const ors = [st.length ? `(r.status = ANY(${arg(st)}::text[]) AND NOT EXISTS (SELECT 1 FROM work_steps w WHERE w.report_id = r.id AND w.by_user = ${arg(u.id)} AND w.step <> 'returned'))` : ''];
      if (has(u, 'reform.report')) ors.push(`r.status = 'returned'`);
      where.push(`(${ors.filter(Boolean).join(' OR ') || 'false'})`);
    }
    const limit = Math.min(500, Math.max(1, Number(f.limit) || 200));
    const rows = await q<RepRow & { road_name: string | null; admin_zone: string; ward: number; code: string; name: string; stage_no: number; reform: string; work_stage: number | null }>(
      `SELECT r.*, s.road_name, s.admin_zone, s.ward, s.work_stage, i.code, i.name, i.stage_no, i.reform
       FROM work_reports r JOIN stretches s ON s.code = r.stretch_code AND s.ulb_id = r.ulb_id AND s.deleted_at IS NULL AND NOT s.hidden
       JOIN indicator_master i ON i.id = r.indicator_id WHERE ${where.join(' AND ')} ORDER BY r.id DESC LIMIT ${limit + 1}`, args);
    const steps = await stepsFor(q, rows.slice(0, limit).map((r) => r.id));
    const ck = await evidenceChecks(q, rows.slice(0, limit).map((r) => ({ key: `w${r.id}`, files: r.files, stretch_code: r.stretch_code, period: r.period, submitted_at: r.submitted_at })));
    const cb = await combined(q);
    return {
      more: rows.length > limit,
      reports: rows.slice(0, limit).map((r) => ({
        ...shape(r, steps.get(String(r.id)) ?? [], u, ck.get(`w${r.id}`)),
        stretch_code: r.stretch_code, road_name: r.road_name, admin_zone: r.admin_zone, ward: r.ward, work_stage: r.work_stage,
        code: r.code, ...cb.show(r.code, r.name), stage_no: r.stage_no, reform: r.reform,
      })),
    };
  });

  app.get('/api/work-summary', async () => ({ stages: await stagesOf(q, true), indicators: await workSummary(q), skips: await openSkips(q) }));
}
