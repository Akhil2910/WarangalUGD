/**
 * Reforms: the 12 reforms with their project indicators (the indicator master, Reforms → Masters) and the reports for each
 * period, and a summary of their work indicators (checked on each work stretch, workind.ts).
 * Each report goes PIU Officer (reports, Level 1) → PMU Officer (super check) → Commissioner (approves) → PDMC (reviews).
 * The PMU or the Commissioner may return it to the PIU with a reason; the PDMC records the review, with observations if any.
 * One person never takes two steps on the same report.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { GATES, indiaDate, periodRange, REFORMS, REPORT_STATUS, reformPeriods, type IndicatorPart, type PartRecord, type PeriodStatus, type ReformResult, type ReportStatus } from 'shared';
import { HttpError, type SessionUser } from './auth.ts';
import type { Db } from './db.ts';
import { iso, type Q } from './works.ts';
import { has } from './perms.ts';
import { cur } from './ulbctx.ts';
import { workSummary } from './workind.ts';
import { combined, findingOf, liveIndicators, partsBody, projectAsk, readParts, type Combined, type LiveIndicator } from './combined.ts';
import { openAction } from './actions.ts';
import { evidenceChecks } from './evidence.ts';
const U = () => Number(cur());

/** Which permission takes the next step on a report in this status, and the status it moves to. */
const NEXT: Partial<Record<ReportStatus, { action: 'reform.check' | 'reform.approve' | 'reform.review'; to: ReportStatus; who: string }>> = {
  submitted: { action: 'reform.check', to: 'checked', who: 'the PMU Officer' },
  checked: { action: 'reform.approve', to: 'approved', who: 'the Commissioner' },
  approved: { action: 'reform.review', to: 'reviewed', who: 'the PDMC' },
};

interface StepRow { report_id: string; step: string; note: string; by_user: string; by_name: string | null; by_role: string | null; at: unknown }
interface RepRow {
  id: string; indicator: string; period: string; result: string; achieved: unknown; out_of: unknown; note: string; files: { id: string; name: string; kind: string }[];
  status: ReportStatus; observation: boolean; submitted_by: string; submitted_at: unknown; parts: PartRecord[]; suggested: ReformResult | null;
}
/** The periods of an indicator: a gated one is reported once at each gate; one that was reported on the stretches before starts at the change-over. */
const periodsOf = (i: LiveIndicator, cb: Combined, today: string) => GATES[i.show]?.map(({ key, label }) => ({ key, label }))
  ?? reformPeriods(i.freq, today).filter((p) => i.cycle !== 'project' || (periodRange(p.key)?.from ?? '') >= cb.from!);

export async function reformState(q: Q, u: SessionUser | null, today = indiaDate()) {
  const reps = await q<RepRow>(`SELECT * FROM reform_reports WHERE ulb_id = ${U()} ORDER BY id DESC`);
  const steps = await q<StepRow>(
    `SELECT s.report_id, s.step, s.note, s.by_user, s.at, us.name AS by_name, us.role AS by_role FROM reform_steps s
     JOIN reform_reports r ON r.id = s.report_id LEFT JOIN users us ON us.id = s.by_user WHERE r.ulb_id = ${U()} ORDER BY s.at, s.id`);
  const stepsOf = new Map<string, StepRow[]>();
  for (const s of steps) stepsOf.set(String(s.report_id), [...(stepsOf.get(String(s.report_id)) ?? []), s]);
  const latest = new Map<string, RepRow>();
  for (const r of reps) if (!latest.has(`${r.indicator}|${r.period}`)) latest.set(`${r.indicator}|${r.period}`, r);
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const ck = await evidenceChecks(q, [...latest.values()].map((r) => ({ key: `p${r.id}`, files: r.files, period: r.period, submitted_at: r.submitted_at })));
  const shape = (r: RepRow) => {
    const st = (stepsOf.get(String(r.id)) ?? []).map((s) => ({ step: s.step, note: s.note, by_name: s.by_name, by_role: s.by_role, at: iso(s.at), mine: !!u && s.by_user === u.id }));
    const next = NEXT[r.status];
    const tookPart = st.some((s) => s.mine && s.step !== 'returned');
    return {
      id: Number(r.id), result: r.result, achieved: num(r.achieved), out_of: num(r.out_of), note: r.note, files: r.files, status: r.status, parts: r.parts ?? [], suggested: r.suggested,
      observation: r.observation, submitted_at: iso(r.submitted_at), steps: st.map(({ mine: _m, ...s }) => s),
      can_act: !!u && !!next && has(u, next.action) && !tookPart,
      blocked_reason: !!u && !!next && has(u, next.action) && tookPart ? 'You took an earlier step on this report; another person must take this one.' : '',
      checks: ck.get(`p${r.id}`) ?? [], flags: (ck.get(`p${r.id}`) ?? []).filter((c) => !c.ok).length,
    };
  };
  const canReport = !!u && has(u, 'reform.report');
  const cb = await combined(q, today);
  const INDICATORS = await liveIndicators(q, 'project', false, cb);
  const work = await workSummary(q);
  const reforms = REFORMS.map((rf) => {
    const indicators = INDICATORS.filter((i) => i.reform === rf.code).map((ind) => {
      const reps = [...latest.values()].filter((r) => r.indicator === ind.code);
      const own = periodsOf(ind, cb, today).map((p) => {
        const r = latest.get(`${ind.code}|${p.key}`);
        const { due, ask } = projectAsk(ind, p.key, cb, reps, today);
        const status: PeriodStatus = r ? r.status : due ? 'not_reported' : 'not_due';
        return { ...p, code: ind.code, period: p.key, status, status_label: REPORT_STATUS[status].label, report: r ? shape(r) : null, can_report: canReport && (status === 'not_reported' || status === 'returned'),
          /** the parts to answer; none before the change-over */ ask };
      });
      // reports made under an indicator that is now part of this one
      const before = [...latest.values()].filter((r) => ind.folded.includes(r.indicator)).sort((a, b) => b.period.localeCompare(a.period)).map((r) => ({
        key: `${r.indicator}|${r.period}`, label: `${r.period ? `${r.period}, ` : ''}earlier ${r.indicator}`, code: r.indicator, period: r.period, status: r.status as PeriodStatus, status_label: REPORT_STATUS[r.status].label,
        report: shape(r), can_report: canReport && r.status === 'returned', ask: [] as IndicatorPart[] }));
      const periods = [...own, ...before];
      // the indicator's headline: the newest period that has a report, otherwise the newest period
      const head = periods.find((p) => p.report) ?? (GATES[ind.show] ? own[own.length - 1] : own.find((p) => p.status === 'not_reported' && p.ask.length) ?? periods[0]);
      const { parts: _parts, ...rest } = ind;
      return { ...rest, periods, status: head.status, status_label: head.status_label, head_key: head.key, head_period: head.label, result: head.report?.result ?? null };
    });
    const count = (f: (s: PeriodStatus) => boolean) => indicators.filter((i) => f(i.status)).length;
    return {
      ...rf, indicators, work: work.filter((w) => w.reform === rf.code),
      counts: {
        total: indicators.length,
        // results count once the Commissioner has approved the report
        complied: indicators.filter((i) => i.result === 'pass' && (i.status === 'approved' || i.status === 'reviewed')).length,
        partial: indicators.filter((i) => i.result === 'partial' && (i.status === 'approved' || i.status === 'reviewed')).length,
        not_complied: indicators.filter((i) => i.result === 'fail' && (i.status === 'approved' || i.status === 'reviewed')).length,
        waiting: count((s) => s === 'submitted' || s === 'checked' || s === 'approved'),
        reviewed: count((s) => s === 'reviewed'),
        returned: count((s) => s === 'returned'),
        not_reported: count((s) => s === 'not_reported'),
        not_due: count((s) => s === 'not_due'),
      },
    };
  });
  return { reforms, today };
}

/** My-tasks entries: reports waiting for this person's step, and returned reports for the PIU. */
export async function reformTasks(q: Q, u: SessionUser) {
  const tasks: { kind: string; tone: 'bad' | 'due' | 'wait'; title: string; detail: string; due: string | null; link: Record<string, string>; n?: number; since?: string | null }[] = [];
  if (!['reform.report', 'reform.check', 'reform.approve', 'reform.review'].some((a) => has(u, a as never))) return tasks;
  const st = await reformState(q, u);
  for (const rf of st.reforms) for (const ind of rf.indicators) for (const p of ind.periods) {
    const what = `${ind.show} ${ind.name}${p.label ? `, ${p.label}` : ''}`;
    if (p.report?.can_act) {
      const verb = { submitted: 'Super-check', checked: 'Approve', approved: 'Review' }[p.report.status as 'submitted'] ?? 'Act on';
      tasks.push({ kind: 'reform', tone: 'wait', title: `${verb}: ${what}`, detail: `${rf.code} ${rf.title}`, due: null, link: { type: 'reform', code: ind.code, period: p.key } });
    } else if (p.status === 'returned' && p.can_report) {
      tasks.push({ kind: 'reform', tone: 'bad', title: `Report again: ${what}`, detail: 'Returned to the PIU', due: null, link: { type: 'reform', code: ind.code, period: p.key } });
    }
  }
  // from the change-over: the last period that ended without its report (an older one is not asked for again)
  const today = indiaDate();
  for (const rf of st.reforms) for (const ind of rf.indicators) {
    const p = ind.periods.find((x) => x.code === ind.code && (periodRange(x.period)?.to ?? today) < today);
    if (p?.status === 'not_reported' && p.ask.length && p.can_report)
      tasks.push({ kind: 'reform', tone: 'due', title: `Report: ${ind.show} ${ind.name}, ${p.label}`, detail: `${rf.code} ${rf.title} · the period has ended`, due: null, link: { type: 'reform', code: ind.code, period: p.key } });
  }
  return tasks;
}

const fileRef = z.object({ id: z.string().regex(/^[0-9a-f-]{36}$/), name: z.string().max(200).default(''), kind: z.enum(['photo', 'document']) });
const reportBody = z.object({
  period: z.string().max(20).default(''),
  result: z.enum(['pass', 'partial', 'fail', 'na']),
  achieved: z.number().min(0).max(1e12).nullable().default(null),
  out_of: z.number().min(0).max(1e12).nullable().default(null),
  note: z.string().trim().max(3000).default(''),
  files: z.array(fileRef).max(10).default([]),
  parts: partsBody,
});
const decideBody = z.object({ decision: z.enum(['forward', 'return', 'observation']), note: z.string().trim().max(2000).default('') });

export function registerReforms(app: FastifyInstance, db: Db) {
  const q: Q = db.query.bind(db);
  const parse = <T>(s: z.ZodType<T>, v: unknown): T => {
    const r = s.safeParse(v);
    if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; '));
    return r.data;
  };

  app.get('/api/reforms', async (req) => reformState(q, req.user!));

  app.post<{ Params: { code: string } }>('/api/reforms/indicators/:code/report', async (req) => {
    const u = req.user!;
    if (!has(u, 'reform.report')) throw new HttpError(403, 'The PIU Officer reports reform indicators.');
    const b = parse(reportBody, req.body);
    const today = indiaDate();
    const cb = await combined(q, today);
    const live = await liveIndicators(q, 'project', false, cb);
    const code = req.params.code;
    // an indicator folded into another one takes no new report; one that was returned can still be put right
    const ind = live.find((i) => i.code === code), folded = !ind && live.some((i) => i.folded.includes(code));
    if (!ind && !folded) throw new HttpError(404, 'Indicator not found.');
    if (ind && !periodsOf(ind, cb, today).some((p) => p.key === b.period)) throw new HttpError(400, 'That period cannot be reported.');
    if (b.result === 'na' && !b.note) throw new HttpError(400, 'Say why it does not apply.');
    if ((b.result === 'partial' || b.result === 'fail') && !b.note) throw new HttpError(400, 'Say what is not met yet.');
    if (b.result !== 'na' && !b.files.length) throw new HttpError(400, 'Attach the evidence (a document or photo).');
    if (b.achieved !== null && b.out_of !== null && b.achieved > b.out_of) throw new HttpError(400, 'The number achieved is more than the number it is out of.');
    if ((b.achieved === null) !== (b.out_of === null)) throw new HttpError(400, 'Enter both numbers (achieved and out of), or neither.');
    const reps = await q<{ period: string; status: string; parts: PartRecord[] }>(`SELECT DISTINCT ON (period) period, status, parts FROM reform_reports WHERE ulb_id = ${U()} AND indicator = $1 ORDER BY period, id DESC`, [code]);
    const { due, ask } = ind ? projectAsk(ind, b.period, cb, reps, today) : { due: true, ask: [] };
    if (!due && !reps.some((r) => r.period === b.period)) throw new HttpError(409, 'Nothing is due on this indicator for that period.');
    const { parts, suggested } = readParts(ask, b.parts, b.result, b.note);
    return db.tx(async (t) => {
      const prev = await t<{ status: string }>(`SELECT status FROM reform_reports WHERE ulb_id = ${U()} AND indicator = $1 AND period = $2 ORDER BY id DESC LIMIT 1 FOR UPDATE`, [code, b.period]);
      if (folded && prev[0]?.status !== 'returned') throw new HttpError(409, `This is now reported as ${cb.show(code).show}.`);
      if (prev[0] && prev[0].status !== 'returned') throw new HttpError(409, `This period is already reported (${REPORT_STATUS[prev[0].status as ReportStatus].label.toLowerCase()}).`);
      for (const f of b.files) if (!(await t(`SELECT 1 FROM files WHERE id = $1 AND ulb_id = ${U()}`, [f.id])).length) throw new HttpError(400, 'An attached file was not found. Attach it again.');
      const [r] = await t<{ id: string }>(
        `INSERT INTO reform_reports (ulb_id, indicator, period, result, achieved, out_of, note, files, submitted_by, parts, suggested) VALUES (${U()},$1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) RETURNING id`,
        [code, b.period, b.result, b.achieved, b.out_of, b.note, JSON.stringify(b.files), u.id, JSON.stringify(parts), suggested]);
      await t('INSERT INTO reform_steps (report_id, step, note, by_user) VALUES ($1, $2, $3, $4)', [r.id, 'submitted', b.note, u.id]);
      return { ok: true, id: Number(r.id) };
    });
  });

  app.post<{ Params: { id: string } }>('/api/reforms/reports/:id/decide', async (req) => {
    const u = req.user!;
    const b = parse(decideBody, req.body);
    return db.tx(async (t) => {
      const [r] = await t<{ id: string; status: ReportStatus; result: string; note: string; indicator: string; period: string; parts: PartRecord[] }>(`SELECT id, status, result, note, indicator, period, parts FROM reform_reports WHERE id = $1 AND ulb_id = ${U()} FOR UPDATE`, [Number(req.params.id)]);
      if (!r) throw new HttpError(404, 'Report not found.');
      const next = NEXT[r.status];
      if (!next) throw new HttpError(409, r.status === 'reviewed' ? 'This report is already reviewed.' : 'This report was returned to the PIU.');
      if (!has(u, next.action)) throw new HttpError(403, `This step is for ${next.who}.`);
      const mine = await t(`SELECT 1 FROM reform_steps WHERE report_id = $1 AND by_user = $2 AND step <> 'returned'`, [r.id, u.id]);
      if (mine.length) throw new HttpError(403, 'You took an earlier step on this report; another person must take this one.');
      if (b.decision === 'return') {
        if (r.status === 'approved') throw new HttpError(400, 'The PDMC reviews an approved report; record observations instead of returning it.');
        if (!b.note) throw new HttpError(400, 'Give the reason for returning it, so the PIU can correct it.');
        await t(`UPDATE reform_reports SET status = 'returned' WHERE id = $1`, [r.id]);
        await t('INSERT INTO reform_steps (report_id, step, note, by_user) VALUES ($1, $2, $3, $4)', [r.id, 'returned', b.note, u.id]);
        return { ok: true, status: 'returned' };
      }
      if (b.decision === 'observation') {
        if (r.status !== 'approved') throw new HttpError(400, 'Observations are recorded at the PDMC review.');
        if (!b.note) throw new HttpError(400, 'Write the observations.');
      }
      await t('UPDATE reform_reports SET status = $2, observation = $3 WHERE id = $1', [r.id, next.to, b.decision === 'observation']);
      await t('INSERT INTO reform_steps (report_id, step, note, by_user) VALUES ($1, $2, $3, $4)', [r.id, next.to, b.note, u.id]);
      // an approved Not complied / Partially complied finding gets a corrective action
      if (next.to === 'approved' && (r.result === 'fail' || r.result === 'partial')) {
        const [ind] = await t<{ id: string; reform: string; critical: boolean }>(`SELECT id, reform, critical FROM indicator_master WHERE ulb_id = ${U()} AND code = $1 ORDER BY kind, active DESC, id LIMIT 1`, [r.indicator]);
        if (ind) await openAction(t, { source: 'project', report_id: Number(r.id), reform: ind.reform, indicator: r.indicator, indicator_id: Number(ind.id), stretch_code: null, period: r.period, result: r.result, finding: findingOf(r.note, r.parts), critical: ind.critical, by: u.id });
      }
      return { ok: true, status: next.to };
    });
  });
}
