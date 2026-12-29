/**
 * Corrective actions. Every Not complied or Partially complied report gets one when the Commissioner gives its final approval
 * (project indicators and work indicators alike). It has a severity, a due date (by severity), and an owner set by
 * the PMU or the Commissioner ("action.manage"). The owner — or the PIU when no owner is set — marks it done with a
 * note and evidence; then someone with "action.manage" or the PMU's super-check right closes it, or reopens it with a
 * reason. A different person must close it than marked it done. Overdue actions show in My tasks, and the
 * Commissioner sees how many are overdue.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ACTION_DUE_DAYS, ACTION_STATUS, actionSeverity, addDays, indiaDate, type ActionSeverity, type ActionStatus } from 'shared';
import { audit, HttpError, type SessionUser } from './auth.ts';
import type { Db } from './db.ts';
import { iso, type Q } from './works.ts';
import { has } from './perms.ts';
import { combined, type Combined } from './combined.ts';
import { cur } from './ulbctx.ts';
const U = () => Number(cur());

export interface NewAction {
  source: 'project' | 'work' | 'incident'; report_id: number; reform: string; indicator: string; indicator_id: number | null;
  stretch_code: string | null; period: string; result: string; finding: string; critical: boolean; by: string;
}

/** Open the action for an approved finding (once per report). Call inside the approving transaction. */
export async function openAction(t: Q, a: NewAction): Promise<number | null> {
  const sev = actionSeverity(a.result as 'partial' | 'fail', a.critical);
  const due = addDays(indiaDate(), ACTION_DUE_DAYS[sev]);
  const rows = await t<{ id: string }>(
    `INSERT INTO corrective_actions (ulb_id, source, report_id, reform, indicator, indicator_id, stretch_code, period, result, finding, severity, due_date, created_by)
     VALUES (${U()},$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (source, report_id) DO NOTHING RETURNING id`,
    [a.source, a.report_id, a.reform, a.indicator, a.indicator_id, a.stretch_code, a.period, a.result, a.finding, sev, due, a.by]);
  if (rows[0]) await t(`INSERT INTO action_events (action_id, kind, note, detail, by_user) VALUES ($1, 'opened', $2, $3, $4)`,
    [rows[0].id, a.finding, JSON.stringify({ severity: sev, due }), a.by]);
  return rows[0] ? Number(rows[0].id) : null;
}

interface Row {
  id: string; source: 'project' | 'work' | 'incident'; report_id: string; reform: string; indicator: string; indicator_id: string | null; stretch_code: string | null;
  period: string; result: string; finding: string; severity: ActionSeverity; owner_id: string | null; owner_name: string | null; due_date: unknown;
  status: ActionStatus; closure_note: string; closure_files: { id: string; name: string; kind: string }[]; created_at: unknown; done_at: unknown; done_by: string | null; done_by_name: string | null;
  closed_at: unknown; ind_name: string | null; road_name: string | null;
}
const dateOf = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10));
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

function shape(r: Row, u: SessionUser, cb: Combined, today = indiaDate()) {
  const named = cb.show(r.indicator, r.ind_name ?? '');
  const due = dateOf(r.due_date);
  const opened = (iso(r.created_at) ?? '').slice(0, 10);
  const end = r.status === 'closed' ? (iso(r.closed_at) ?? '').slice(0, 10) : today;
  const manage = has(u, 'action.manage');
  const mineToDo = r.status === 'open' && (r.owner_id ? r.owner_id === u.id : has(u, 'reform.report'));
  return {
    id: Number(r.id), ref: `CA-${String(r.id).padStart(4, '0')}`, source: r.source, report_id: Number(r.report_id), reform: r.reform, indicator: named.show, indicator_was: named.was,
    indicator_name: named.name, stretch_code: r.stretch_code, road_name: r.road_name, period: r.period, result: r.result, finding: r.finding,
    severity: r.severity, owner_id: r.owner_id, owner_name: r.owner_name, due_date: due, status: r.status, status_label: ACTION_STATUS[r.status],
    overdue: r.status !== 'closed' && due < today, ageing: daysBetween(opened, end), done_at: iso(r.done_at), done_by_name: r.done_by_name, closure_note: r.closure_note, closure_files: r.closure_files,
    can: {
      manage: manage && r.status !== 'closed',
      done: mineToDo,
      close: r.status === 'done' && (manage || has(u, 'reform.check')) && r.done_by !== u.id,
      reopen: (r.status === 'done' || r.status === 'closed') && (manage || has(u, 'reform.check')),
    },
  };
}

const SELECT = `SELECT a.*, o.name AS owner_name, d.name AS done_by_name, i.name AS ind_name, s.road_name FROM corrective_actions a
  LEFT JOIN users o ON o.id = a.owner_id LEFT JOIN users d ON d.id = a.done_by
  LEFT JOIN LATERAL (SELECT name FROM indicator_master m WHERE m.ulb_id = a.ulb_id AND m.code = a.indicator ORDER BY (m.id = a.indicator_id) DESC, m.id LIMIT 1) i ON true
  LEFT JOIN stretches s ON s.code = a.stretch_code AND s.ulb_id = a.ulb_id`;

/** Open actions per reform (for the scorecard). */
export async function openActionsByReform(q: Q) {
  const rows = await q<{ reform: string; n: string; overdue: string }>(
    `SELECT reform, count(*) AS n, count(*) FILTER (WHERE due_date < $1::date) AS overdue FROM corrective_actions WHERE ulb_id = ${U()} AND status <> 'closed' GROUP BY reform`, [indiaDate()]);
  return Object.fromEntries(rows.map((r) => [r.reform, { open: Number(r.n), overdue: Number(r.overdue) }]));
}

/** My-tasks lines: my open actions (overdue first), actions waiting for a closing check, and overdue ones for those who manage them. */
export async function actionTasks(q: Q, u: SessionUser) {
  const tasks: { kind: string; tone: 'bad' | 'due' | 'wait'; title: string; detail: string; due: string | null; link: Record<string, string>; n?: number; since?: string | null }[] = [];
  const today = indiaDate();
  const mine = await q<Row>(`${SELECT} WHERE a.ulb_id = ${U()} AND a.status = 'open' AND (a.owner_id = $1 OR ($2 AND a.owner_id IS NULL)) ORDER BY a.due_date LIMIT 50`, [u.id, has(u, 'reform.report')]);
  const cb = await combined(q);
  for (const r of mine) {
    const named = cb.show(r.indicator, r.ind_name ?? '');
    const due = dateOf(r.due_date);
    tasks.push({ kind: 'action', tone: due < today ? 'bad' : 'due', title: `Put right: ${named.show} ${named.name}`.trim(), detail: `CA-${String(r.id).padStart(4, '0')} · ${r.stretch_code ?? (r.period || 'project')} · due ${due}`, due, link: { type: 'action', id: String(r.id) } });
  }
  if (has(u, 'action.manage') || has(u, 'reform.check')) {
    const [d] = await q<{ n: string; since: unknown }>(`SELECT count(*) AS n, min(done_at) AS since FROM corrective_actions WHERE ulb_id = ${U()} AND status = 'done' AND coalesce(done_by::text, '') <> $1`, [u.id]);
    if (Number(d.n)) tasks.push({ kind: 'action', tone: 'wait', title: `Check and close: ${d.n} corrective action${Number(d.n) === 1 ? '' : 's'} marked done`, detail: 'Corrective actions', due: null, n: Number(d.n), since: iso(d.since), link: { type: 'action', status: 'done' } });
  }
  if (has(u, 'action.manage')) {
    const [o] = await q<{ n: string }>(`SELECT count(*) AS n FROM corrective_actions WHERE ulb_id = ${U()} AND status = 'open' AND due_date < $1::date`, [today]);
    if (Number(o.n)) tasks.push({ kind: 'action', tone: 'bad', title: `Overdue: ${o.n} corrective action${Number(o.n) === 1 ? '' : 's'} past the due date`, detail: 'Escalated to you', due: null, link: { type: 'action', status: 'overdue' } });
  }
  return tasks;
}

const fileRef = z.object({ id: z.string().regex(/^[0-9a-f-]{36}$/), name: z.string().max(200).default(''), kind: z.enum(['photo', 'document']) });
const updateBody = z.object({
  owner_id: z.string().uuid().nullable().optional(), due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  severity: z.enum(['low', 'medium', 'high']).optional(), note: z.string().trim().max(2000).default(''),
});
const doneBody = z.object({ note: z.string().trim().min(3, 'Say what was done to put it right.').max(3000), files: z.array(fileRef).min(1, 'Attach the evidence that it was put right.').max(10) });
const verifyBody = z.object({ decision: z.enum(['close', 'reopen']), note: z.string().trim().max(2000).default('') });

export function registerActions(app: FastifyInstance, db: Db) {
  const q: Q = db.query.bind(db);
  const parse = <T>(s: z.ZodType<T>, v: unknown): T => {
    const r = s.safeParse(v);
    if (!r.success) { const i = r.error.issues[0]; throw new HttpError(400, i?.message && !i.message.startsWith('Invalid') && !i.message.startsWith('Expected') ? i.message : `Check the field "${i?.path.join('.') || 'input'}".`); }
    return r.data;
  };
  const one = async (t: Q, id: number, lock = false) => {
    const [r] = await t<Row>(`${SELECT} WHERE a.id = $1 AND a.ulb_id = ${U()} ${lock ? 'FOR UPDATE OF a' : ''}`, [id]);
    if (!r) throw new HttpError(404, 'Corrective action not found.');
    return r;
  };
  const event = (t: Q, id: number, kind: string, note: string, detail: Record<string, unknown>, by: string) =>
    t('INSERT INTO action_events (action_id, kind, note, detail, by_user) VALUES ($1, $2, $3, $4, $5)', [id, kind, note, JSON.stringify(detail), by]);

  app.get<{ Querystring: { status?: string; severity?: string; reform?: string } }>('/api/actions', async (req) => {
    const u = req.user!;
    const f = req.query;
    const where = [`a.ulb_id = ${U()}`];
    const args: unknown[] = [];
    if (f.status === 'overdue') { args.push(indiaDate()); where.push(`a.status <> 'closed' AND a.due_date < $${args.length}::date`); }
    else if (f.status === 'active') where.push(`a.status <> 'closed'`);
    else if (f.status && /^(open|done|closed)$/.test(f.status)) { args.push(f.status); where.push(`a.status = $${args.length}`); }
    if (f.severity && /^(low|medium|high)$/.test(f.severity)) { args.push(f.severity); where.push(`a.severity = $${args.length}`); }
    if (f.reform && /^R\d\d$/.test(f.reform)) { args.push(f.reform); where.push(`a.reform = $${args.length}`); }
    const rows = await q<Row>(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY (a.status = 'closed'), a.due_date, a.id LIMIT 500`, args);
    const all = await q<{ status: ActionStatus; severity: ActionSeverity; due_date: unknown }>(`SELECT status, severity, due_date FROM corrective_actions WHERE ulb_id = ${U()}`);
    const today = indiaDate();
    const cb = await combined(q);
    return {
      actions: rows.map((r) => shape(r, u, cb, today)),
      totals: {
        open: all.filter((a) => a.status === 'open').length, done: all.filter((a) => a.status === 'done').length,
        overdue: all.filter((a) => a.status !== 'closed' && dateOf(a.due_date) < today).length,
        high_open: all.filter((a) => a.status !== 'closed' && a.severity === 'high').length, closed: all.filter((a) => a.status === 'closed').length,
      },
      can_manage: has(u, 'action.manage'),
    };
  });

  app.get<{ Params: { id: string } }>('/api/actions/:id', async (req) => {
    const r = await one(q, Number(req.params.id));
    const events = await q<{ kind: string; note: string; detail: Record<string, unknown>; at: unknown; by_name: string | null }>(
      `SELECT e.kind, e.note, e.detail, e.at, us.name AS by_name FROM action_events e LEFT JOIN users us ON us.id = e.by_user WHERE e.action_id = $1 ORDER BY e.at, e.id`, [r.id]);
    return { action: shape(r, req.user!, await combined(q)), events: events.map((e) => ({ ...e, at: iso(e.at) })) };
  });

  /** People an action can be given to (active users of this ULB). */
  app.get('/api/actions-owners', async (req) => {
    if (!has(req.user!, 'action.manage')) throw new HttpError(403, 'Only those who manage corrective actions assign them.');
    const rows = await q<{ id: string; name: string; designation: string; role: string }>(`SELECT id, name, designation, role FROM users WHERE ulb_id = ${U()} AND active ORDER BY name`);
    return { owners: rows };
  });

  app.post<{ Params: { id: string } }>('/api/actions/:id/update', async (req) => {
    const u = req.user!;
    if (!has(u, 'action.manage')) throw new HttpError(403, 'The PMU Officer or the Commissioner manages corrective actions.');
    const b = parse(updateBody, req.body);
    const changed = await db.tx(async (t) => {
      const r = await one(t, Number(req.params.id), true);
      if (r.status === 'closed') throw new HttpError(409, 'This action is closed. Reopen it first.');
      const ch: Record<string, unknown> = {};
      if (b.owner_id !== undefined && b.owner_id !== r.owner_id) {
        if (b.owner_id && !(await t(`SELECT 1 FROM users WHERE id = $1 AND ulb_id = ${U()} AND active`, [b.owner_id])).length) throw new HttpError(400, 'That person was not found.');
        ch.owner_id = b.owner_id;
      }
      if (b.due_date && b.due_date !== dateOf(r.due_date)) ch.due_date = b.due_date;
      if (b.severity && b.severity !== r.severity) ch.severity = b.severity;
      if (!Object.keys(ch).length && !b.note) return null;
      if (ch.owner_id !== undefined) await t('UPDATE corrective_actions SET owner_id = $2 WHERE id = $1', [r.id, ch.owner_id]);
      if (ch.due_date) await t('UPDATE corrective_actions SET due_date = $2 WHERE id = $1', [r.id, ch.due_date]);
      if (ch.severity) await t('UPDATE corrective_actions SET severity = $2 WHERE id = $1', [r.id, ch.severity]);
      await event(t, Number(r.id), ch.owner_id !== undefined ? 'assigned' : 'changed', b.note, ch, u.id);
      return ch;
    });
    if (changed) await audit(db, u.id, 'corrective_action_changed', { id: Number(req.params.id), ...changed });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/actions/:id/done', async (req) => {
    const u = req.user!;
    const b = parse(doneBody, req.body);
    await db.tx(async (t) => {
      const r = await one(t, Number(req.params.id), true);
      if (r.status !== 'open') throw new HttpError(409, r.status === 'done' ? 'Already marked done; waiting for the check.' : 'This action is closed.');
      const allowed = r.owner_id ? r.owner_id === u.id || has(u, 'action.manage') : has(u, 'reform.report') || has(u, 'action.manage');
      if (!allowed) throw new HttpError(403, r.owner_id ? `This action is with ${r.owner_name ?? 'its owner'}.` : 'The PIU marks an unassigned action done.');
      for (const f of b.files) if (!(await t(`SELECT 1 FROM files WHERE id = $1 AND ulb_id = ${U()}`, [f.id])).length) throw new HttpError(400, 'An attached file was not found. Attach it again.');
      await t(`UPDATE corrective_actions SET status = 'done', closure_note = $2, closure_files = $3, done_at = now(), done_by = $4 WHERE id = $1`, [r.id, b.note, JSON.stringify(b.files), u.id]);
      await event(t, Number(r.id), 'done', b.note, { files: b.files.length }, u.id);
    });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/actions/:id/verify', async (req) => {
    const u = req.user!;
    if (!has(u, 'action.manage') && !has(u, 'reform.check')) throw new HttpError(403, 'The PMU Officer or the Commissioner checks corrective actions.');
    const b = parse(verifyBody, req.body);
    await db.tx(async (t) => {
      const r = await one(t, Number(req.params.id), true);
      if (b.decision === 'close') {
        if (r.status !== 'done') throw new HttpError(409, 'Only an action marked done can be closed.');
        if (r.done_by === u.id) throw new HttpError(403, 'You marked it done; another person must check and close it.');
        await t(`UPDATE corrective_actions SET status = 'closed', closed_at = now(), closed_by = $2 WHERE id = $1`, [r.id, u.id]);
      } else {
        if (r.status === 'open') throw new HttpError(409, 'This action is already open.');
        if (!b.note) throw new HttpError(400, 'Give the reason for reopening it.');
        await t(`UPDATE corrective_actions SET status = 'open', closed_at = NULL, closed_by = NULL, done_at = NULL, done_by = NULL WHERE id = $1`, [r.id]);
      }
      await event(t, Number(r.id), b.decision === 'close' ? 'closed' : 'reopened', b.note, {}, u.id);
    });
    return { ok: true };
  });
}
