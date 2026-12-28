/**
 * Timed activities: the clocks behind "what is due, by when, whose turn, and who is told when it is late".
 *  - What is open is worked out live: a 'stage' activity from the stage changes of each work stretch, a 'calendar' one from
 *    the calendar. What was done is kept in activity_items with its due date of that time.
 *  - The roles come from the Activities master. With no role set an activity is shown, but nobody is reminded.
 *  - A stage activity is done by recording the stage; a calendar one is marked done. Where a role checks it, another person
 *    accepts it or returns it with a reason.
 *  - Late items are passed up: to the first role after late1_days, to the second after late2_days.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { addDays, daysAllowed, daysBetween, indiaDate, isTrunk, reachedOn, ROLE_LABEL, timedPeriods, type Activity, type Role, type TimedItem, type TimedState } from 'shared';
import { audit, HttpError, type SessionUser } from './auth.ts';
import type { Db } from './db.ts';
import { inArea, type Q } from './works.ts';
import { has } from './perms.ts';
import { cur } from './ulbctx.ts';
import { firstStage, stagesOf } from './workind.ts';
import { serviceStandards } from './draft11.ts';
const U = () => Number(cur());

const COLS = `id, code, name, kind, start_stage, end_stage, days, trunk_days, every, due_day, due_month, limit_text, standard, starts_text, draft_who, draft_check, waits,
  done_roles, check_roles, late1_roles, late1_days, late2_roles, late2_days, remind_days, to_char(from_date, 'YYYY-MM-DD') AS from_date, active`;
async function activities(q: Q, all = false): Promise<Activity[]> {
  const rows = await q<Activity>(`SELECT ${COLS} FROM activity_master WHERE ulb_id = ${U()} ${all ? '' : 'AND active'} ORDER BY sort, code`);
  return rows.map((r) => ({ ...r, id: Number(r.id) }));
}
/** The roles an activity can be given to: the built-in ones (renamed or switched off as this ULB has set) and its own added ones. */
async function roleList(q: Q): Promise<{ key: string; label: string }[]> {
  const rows = await q<{ key: string; label: string; active: boolean }>(`SELECT key, label, active FROM roles WHERE ulb_id = ${U()} ORDER BY sort, label`);
  const builtin = Object.keys(ROLE_LABEL) as Role[];
  const list = [
    ...builtin.map((key) => rows.find((r) => r.key === key) ?? { key, label: ROLE_LABEL[key], active: true }),
    ...rows.filter((r) => !(builtin as string[]).includes(r.key)),
  ];
  return list.filter((r) => r.active && r.key !== 'super_admin' && r.key !== 'viewer').map(({ key, label }) => ({ key, label }));
}

interface St { code: string; road_name: string | null; ward: number; admin_zone: string; work_stage: number; max_dia_mm: number | null; max_depth_m: number | null }
interface MoveRow { stretch_code: string; from_no: number | null; to_no: number; on: string }
interface ItemRow { id: string; activity_id: string; stretch_code: string; period: string; due_on: string; done_on: string; done_by: string | null; done_by_name: string | null; note: string; status: 'done' | 'checked' | 'returned'; needs_check: boolean; history: TimedItem['history'] }
const DAY = `to_char(coalesce(on_date, (at AT TIME ZONE 'Asia/Kolkata')::date), 'YYYY-MM-DD')`;

/** Every timed item, open and recorded, as this person sees it (one stretch only when a code is given). */
export async function timedItems(q: Q, u: SessionUser, code?: string): Promise<TimedItem[]> {
  const acts = (await activities(q)).filter((a) => a.kind === 'stage' || a.kind === 'calendar');
  const only = code ? 'AND stretch_code = $1' : '';
  const args = code ? [code] : [];
  const today = indiaDate();
  const first = firstStage(await stagesOf(q, true));
  const stretches = await q<St>(
    `SELECT code, road_name, ward, admin_zone, work_stage, max_dia_mm, max_depth_m FROM stretches WHERE ulb_id = ${U()} AND deleted_at IS NULL AND NOT hidden AND work_stage IS NOT NULL ${code ? 'AND code = $1' : ''}`, args);
  const moves = new Map<string, { from: number; to: number; on: string }[]>();
  for (const m of await q<MoveRow>(`SELECT stretch_code, from_no, to_no, ${DAY} AS on FROM stage_moves WHERE ulb_id = ${U()} ${only} ORDER BY id`, args))
    moves.set(m.stretch_code, [...(moves.get(m.stretch_code) ?? []), { from: m.from_no ?? first, to: m.to_no, on: m.on }]);
  const rows = await q<ItemRow>(
    `SELECT i.id, i.activity_id, i.stretch_code, i.period, to_char(i.due_on, 'YYYY-MM-DD') AS due_on, to_char(i.done_on, 'YYYY-MM-DD') AS done_on, i.done_by, us.name AS done_by_name, i.note, i.status, i.needs_check, i.history
     FROM activity_items i LEFT JOIN users us ON us.id = i.done_by WHERE i.ulb_id = ${U()} ${code ? 'AND i.stretch_code = $1' : ''} ORDER BY i.id DESC`, args);
  const byCode = new Map(stretches.map((s) => [s.code, s]));
  const byKey = new Map(rows.map((r) => [`${r.activity_id}|${r.stretch_code}|${r.period}`, r]));
  const out: TimedItem[] = [];

  const build = (a: Activity, st: St | null, period: string, label: string, started: string | null, due: string, row: ItemRow | null): TimedItem => {
    const state: TimedState = !row ? 'open' : row.status === 'returned' ? 'returned' : row.status === 'done' && row.needs_check && a.check_roles.length ? 'done' : 'closed';
    const running = state === 'open' || state === 'returned';
    const area = !st || inArea(u, st);
    const doer = a.done_roles.includes(u.role_key) && area;
    const canCheck = state === 'done' && a.check_roles.includes(u.role_key) && area && row!.done_by !== u.id;
    const late = Math.max(0, daysBetween(due, running ? today : row!.done_on));
    return {
      key: `${a.id}|${st?.code ?? ''}|${period}`, id: row ? Number(row.id) : null, activity_id: a.id, code: a.code, name: a.name, kind: a.kind,
      stretch_code: st?.code ?? '', road_name: st?.road_name ?? '', ward: st?.ward ?? null, admin_zone: st?.admin_zone ?? '', trunk: !!st && isTrunk(st),
      period, period_label: label, started_on: started, due_on: due, state, done_on: row?.done_on ?? null, done_by_name: row?.done_by_name ?? null, note: row?.note ?? '', history: row?.history ?? [],
      late_days: late, soon: running && !late && daysBetween(today, due) <= a.remind_days, assigned: a.done_roles.length > 0, done_roles: a.done_roles,
      mine: (running && doer) || canCheck, can_done: doer && (state === 'returned' || (state === 'open' && a.kind === 'calendar')), can_check: canCheck,
    };
  };

  for (const a of acts) {
    if (a.kind === 'stage') {
      for (const st of stretches) {
        if (st.work_stage < a.start_stage! || st.work_stage >= a.end_stage!) continue;
        const on = reachedOn(moves.get(st.code) ?? [], a.start_stage!);
        if (!on) continue; // set before stage changes were kept: no start day to count from
        out.push(build(a, st, on, '', on, addDays(on, daysAllowed(a, isTrunk(st))), null));
      }
    } else if (!code) {
      // with no role yet only the coming period is shown; the count starts the day a role is given
      const from = a.done_roles.length ? a.from_date ?? today : today;
      for (const p of timedPeriods({ every: a.every!, due_day: a.due_day!, due_month: a.due_month }, from, today))
        if (!byKey.has(`${a.id}||${p.key}`)) out.push(build(a, null, p.key, p.label, null, p.due, null));
    }
  }
  const open = new Set(out.map((i) => i.key));
  for (const r of rows) {
    const a = acts.find((x) => x.id === Number(r.activity_id));
    const st = r.stretch_code ? byCode.get(r.stretch_code) : null;
    if (!a || st === undefined) continue; // switched off, or the stretch was removed
    if (open.has(`${a.id}|${r.stretch_code}|${r.period}`)) continue; // the stretch was moved back: running again
    const label = a.kind === 'calendar' ? timedPeriods({ every: a.every!, due_day: a.due_day!, due_month: a.due_month }, r.due_on, r.due_on)[0]?.label ?? r.period : '';
    out.push(build(a, st, r.period, a.kind === 'calendar' ? label : '', a.kind === 'stage' ? r.period : null, r.due_on, r));
  }
  return out;
}

/** Called when a work stretch changes stage: closes the clocks that end there, keeping the due date of the day. */
export async function closeStageClocks(t: Q, u: SessionUser, st: { code: string; max_dia_mm: number | null; max_depth_m: number | null }, from: number, to: number) {
  const ending = (await activities(t)).filter((a) => a.kind === 'stage' && from >= a.start_stage! && from < a.end_stage! && to >= a.end_stage!);
  if (!ending.length) return; // (a move that skips both ends has no time to measure)
  const first = firstStage(await stagesOf(t, true));
  const moves = (await t<MoveRow>(`SELECT stretch_code, from_no, to_no, ${DAY} AS on FROM stage_moves WHERE ulb_id = ${U()} AND stretch_code = $1 ORDER BY id`, [st.code])).map((m) => ({ from: m.from_no ?? first, to: m.to_no, on: m.on }));
  const doneOn = moves[moves.length - 1].on;
  for (const a of ending) {
    const start = reachedOn(moves, a.start_stage!);
    if (!start) continue;
    const step = [{ step: 'done', by: u.name, at: new Date().toISOString(), note: 'Recorded with the work stage' }];
    await t(`INSERT INTO activity_items (ulb_id, activity_id, stretch_code, period, due_on, done_on, done_by, needs_check, history) VALUES (${U()},$1,$2,$3,$4,$5,$6,$7,$8::jsonb)
             ON CONFLICT (ulb_id, activity_id, stretch_code, period) DO UPDATE SET due_on = $4, done_on = $5, done_by = $6, needs_check = $7, status = 'done', note = '', history = activity_items.history || $8::jsonb, updated_at = now()`,
      [a.id, st.code, start, addDays(start, daysAllowed(a, isTrunk(st))), doneOn, u.id, a.check_roles.length > 0, JSON.stringify(step)]);
  }
}

/** My-tasks lines: what my role has to do (late or due soon) or check, and late items passed up to my role. */
export async function timedTasks(q: Q, u: SessionUser) {
  const tasks: { kind: string; tone: 'bad' | 'due' | 'wait'; title: string; detail: string; due: string | null; link: Record<string, string>; n?: number; since?: string | null }[] = [];
  const acts = (await activities(q)).filter((a) => [a.done_roles, a.check_roles, a.late1_roles, a.late2_roles].some((r) => r.includes(u.role_key)));
  if (!acts.length) return tasks;
  const items = (await timedItems(q, u)).filter((i) => i.state !== 'closed');
  const s = (n: number) => (n === 1 ? '' : 's');
  for (const a of acts) {
    const mine = items.filter((i) => i.activity_id === a.id);
    const todo = mine.filter((i) => i.state !== 'done' && i.mine && (i.late_days || i.soon || i.state === 'returned')).sort((x, y) => x.due_on.localeCompare(y.due_on));
    const link = (i: TimedItem): Record<string, string> => (i.kind === 'stage' && i.state === 'open' ? { type: 'timed', code: i.stretch_code } : { type: 'timed' });
    for (const i of todo.slice(0, 5))
      tasks.push({ kind: 'timed', tone: i.late_days || i.state === 'returned' ? 'bad' : 'due', title: `${i.name}${i.stretch_code ? `: ${i.stretch_code}` : `, ${i.period_label}`}`,
        detail: `${i.state === 'returned' ? 'Returned · ' : ''}${i.late_days ? `${i.late_days} day${s(i.late_days)} late · ` : ''}due ${i.due_on}`, due: i.due_on, link: link(i) });
    if (todo.length > 5) tasks.push({ kind: 'timed', tone: todo.slice(5).some((i) => i.late_days) ? 'bad' : 'due', title: `${a.name}: ${todo.length - 5} more`, detail: 'Timed activities', due: null, n: todo.length - 5, link: { type: 'timed' } });
    const checks = mine.filter((i) => i.can_check);
    const check = checks.length;
    if (check) tasks.push({ kind: 'timed', tone: 'wait', title: `Check: ${a.name} (${check})`, detail: 'Marked done; waiting for your check', due: null, n: check, since: checks.map((i) => i.history.at(-1)?.at ?? '').filter(Boolean).sort()[0] ?? null, link: { type: 'timed', view: 'check' } });
    // passed up: not my own work, late for as long as my role's limit says
    const limit = a.late2_roles.includes(u.role_key) ? (a.late1_roles.includes(u.role_key) ? Math.min(a.late1_days, a.late2_days) : a.late2_days) : a.late1_roles.includes(u.role_key) ? a.late1_days : null;
    if (limit === null) continue;
    const up = mine.filter((i) => i.assigned && (i.state === 'open' || i.state === 'returned') && !i.mine && i.late_days > 0 && i.late_days >= limit && (!i.stretch_code || inArea(u, { admin_zone: i.admin_zone, ward: i.ward ?? -1 })));
    if (up.length) tasks.push({ kind: 'timed', tone: 'bad', title: `Late: ${a.name} (${up.length})`, detail: `Passed up to you: ${limit} day${s(limit)} or more late, the longest ${Math.max(...up.map((i) => i.late_days))} days`, due: null, n: up.length, link: { type: 'timed', view: 'late' } });
  }
  return tasks;
}

const day = z.string().regex(/^\d{4}-\d\d-\d\d$/).refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d));
const doneBody = z.object({ activity_id: z.number().int().positive(), period: z.string().min(1).max(20), stretch_code: z.string().max(60).default(''), done_on: day.optional(), note: z.string().trim().max(1000).default('') });
const checkBody = z.object({ decision: z.enum(['accept', 'return']), note: z.string().trim().max(1000).default('') });
const roles = z.array(z.string().max(60)).max(12).default([]);
const int = (min: number, max: number) => z.number().int().min(min).max(max);
const masterBody = z.object({
  id: z.number().int().positive().optional(), code: z.string().trim().regex(/^[A-Z]{1,3}-\d{2,3}$/, 'Code: a letter, - and a number, e.g. T-03.'), name: z.string().trim().min(3, 'Write the activity.').max(200),
  kind: z.enum(['stage', 'calendar', 'later', 'elsewhere']), start_stage: int(0, 99).nullable().default(null), end_stage: int(0, 99).nullable().default(null), days: int(0, 1000).nullable().default(null), trunk_days: int(0, 1000).nullable().default(null),
  every: z.enum(['month', 'quarter', 'half', 'year']).nullable().default(null), due_day: int(1, 90).nullable().default(null), due_month: int(1, 12).nullable().default(null),
  standard: z.string().trim().max(20).default(''), done_roles: roles, check_roles: roles, late1_roles: roles, late1_days: int(0, 365).default(7), late2_roles: roles, late2_days: int(0, 365).default(15), remind_days: int(0, 60).default(3), active: z.boolean().default(true),
});

export function registerTimed(app: FastifyInstance, db: Db) {
  const q: Q = db.query.bind(db);
  const parse = <T>(s: z.ZodType<T>, v: unknown): T => {
    const r = s.safeParse(v);
    if (r.success) return r.data;
    const i = r.error.issues[0];
    throw new HttpError(400, i?.message && !/^(Invalid|Expected|Too|String|Required|Number)/.test(i.message) ? i.message : `Check the field "${i?.path.join('.') || 'input'}".`);
  };

  app.get('/api/timed', async (req) => {
    const items = await timedItems(q, req.user!);
    const running = items.filter((i) => i.state === 'open' || i.state === 'returned');
    const closed = items.filter((i) => i.state === 'done' || i.state === 'closed').sort((a, b) => b.done_on!.localeCompare(a.done_on!));
    return {
      today: indiaDate(), roles: await roleList(q),
      totals: { late: running.filter((i) => i.late_days).length, soon: running.filter((i) => i.soon).length, running: running.length, check: closed.filter((i) => i.state === 'done').length,
        in_time: closed.filter((i) => !i.late_days).length, done_late: closed.filter((i) => i.late_days).length, unassigned: (await activities(q)).filter((a) => (a.kind === 'stage' || a.kind === 'calendar') && !a.done_roles.length).length },
      items: [...running.sort((a, b) => a.due_on.localeCompare(b.due_on)), ...closed.filter((i) => i.state === 'done'), ...closed.filter((i) => i.state === 'closed').slice(0, 300)],
    };
  });

  app.post('/api/timed/done', async (req) => {
    const u = req.user!;
    const b = parse(doneBody, req.body);
    const today = indiaDate();
    const on = b.done_on ?? today;
    if (on > today) throw new HttpError(400, 'The day it was done cannot be in the future.');
    const item = await db.tx(async (t) => {
      const it = (await timedItems(t, u, b.stretch_code || undefined)).find((i) => i.activity_id === b.activity_id && i.period === b.period && i.stretch_code === b.stretch_code);
      if (!it) throw new HttpError(404, 'That activity is not due.');
      if (it.state === 'done' || it.state === 'closed') throw new HttpError(409, 'This is already marked done.');
      if (it.kind === 'stage' && it.state === 'open') throw new HttpError(400, 'Record the work stage on the stretch; that closes this activity.');
      if (!it.can_done) throw new HttpError(403, it.assigned ? 'Your role is not the one that does this activity.' : 'No role has been given to this activity yet.');
      if (it.started_on && on < it.started_on) throw new HttpError(400, `The day it was done cannot be before it started (${it.started_on}).`);
      const a = (await activities(t)).find((x) => x.id === b.activity_id)!;
      const step = JSON.stringify([{ step: 'done', by: u.name, at: new Date().toISOString(), note: b.note }]);
      const [r] = await t<{ id: string }>(
        `INSERT INTO activity_items (ulb_id, activity_id, stretch_code, period, due_on, done_on, done_by, note, needs_check, history) VALUES (${U()},$1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
         ON CONFLICT (ulb_id, activity_id, stretch_code, period) DO UPDATE SET done_on = $5, done_by = $6, note = $7, needs_check = $8, status = 'done', history = activity_items.history || $9::jsonb, updated_at = now()
         WHERE activity_items.status = 'returned' RETURNING id`,
        [a.id, b.stretch_code, b.period, it.due_on, on, u.id, b.note, a.check_roles.length > 0, step]);
      if (!r) throw new HttpError(409, 'This is already marked done.');
      return { id: Number(r.id), code: a.code, period: b.period, stretch: b.stretch_code, done_on: on };
    });
    await audit(db, u.id, 'timed_done', item);
    return { ok: true, id: item.id };
  });

  app.post<{ Params: { id: string } }>('/api/timed/:id/check', async (req) => {
    const u = req.user!;
    const b = parse(checkBody, req.body);
    if (!/^\d{1,15}$/.test(req.params.id)) throw new HttpError(404, 'Not found.');
    if (b.decision === 'return' && !b.note) throw new HttpError(400, 'Give the reason for returning it.');
    await db.tx(async (t) => {
      const [row] = await t<{ stretch_code: string }>(`SELECT stretch_code FROM activity_items WHERE id = $1 AND ulb_id = ${U()} FOR UPDATE`, [req.params.id]);
      const it = row && (await timedItems(t, u, row.stretch_code || undefined)).find((i) => i.id === Number(req.params.id));
      if (!it) throw new HttpError(404, 'Not found.');
      if (it.state !== 'done') throw new HttpError(409, 'This is not waiting for a check.');
      if (!it.can_check) throw new HttpError(403, 'Another person, in the role that checks this activity, must check it.');
      await t(`UPDATE activity_items SET status = $2, history = history || $3::jsonb, updated_at = now() WHERE id = $1`,
        [it.id, b.decision === 'accept' ? 'checked' : 'returned', JSON.stringify([{ step: b.decision === 'accept' ? 'checked' : 'returned', by: u.name, at: new Date().toISOString(), note: b.note }])]);
    });
    await audit(db, u.id, 'timed_checked', { id: Number(req.params.id), ...b });
    return { ok: true };
  });

  // ---------- the Activities master ----------
  app.get('/api/masters/activities', async (req) => ({
    activities: await activities(q, true), roles: await roleList(q), stages: (await stagesOf(q, true)).map((s) => ({ no: s.no, label: s.label, throughout: s.throughout })), can_edit: has(req.user!, 'reform.masters'),
    standards: (await serviceStandards(q)).map((s) => ({ code: s.code, standard: s.standard, value: (s.in_force ?? s.latest)?.value ?? '', status: s.in_force ? 'approved' : s.latest?.status ?? 'confirm' })),
  }));

  app.post('/api/masters/activities', async (req) => {
    const u = req.user!;
    if (!has(u, 'reform.masters')) throw new HttpError(403, 'Only those who keep the masters can change the activities.');
    const b = parse(masterBody, req.body);
    const known = new Set((await roleList(q)).map((r) => r.key));
    if ([...b.done_roles, ...b.check_roles, ...b.late1_roles, ...b.late2_roles].some((r) => !known.has(r))) throw new HttpError(400, 'A chosen role is not in the list of roles.');
    if (b.late1_roles.length && b.late2_roles.length && b.late2_days < b.late1_days) throw new HttpError(400, 'The second step for late work cannot come before the first.');
    const stage = b.kind === 'stage', cal = b.kind === 'calendar';
    if (stage) {
      const ok = new Set((await stagesOf(q)).filter((s) => !s.throughout).map((s) => s.no));
      if (b.start_stage === null || b.end_stage === null || !ok.has(b.start_stage) || !ok.has(b.end_stage)) throw new HttpError(400, 'Choose the stage where the clock starts and the stage where it stops.');
      if (b.end_stage <= b.start_stage) throw new HttpError(400, 'The clock must stop at a later stage than it starts.');
      if (b.days === null) throw new HttpError(400, 'Give the number of days allowed.');
    }
    if (cal && (!b.every || !b.due_day || (b.every === 'year' && (!b.due_month || b.due_day > 31)) || (b.every === 'month' && b.due_day > 28))) throw new HttpError(400, 'Say how often it comes round and when it is due (for every month, day 1 to 28).');
    const res = await db.tx(async (t) => {
      const [old] = b.id ? await t<Activity>(`SELECT ${COLS} FROM activity_master WHERE id = $1 AND ulb_id = ${U()} FOR UPDATE`, [b.id]) : [];
      if (b.id && !old) throw new HttpError(404, 'Activity not found.');
      if (old && old.kind !== b.kind) throw new HttpError(400, 'The kind of an activity stays as it is; add a new one instead.');
      if (!old && !stage && !cal) throw new HttpError(400, 'A new activity is on a work stretch or on the calendar.');
      if ((await t(`SELECT 1 FROM activity_master WHERE ulb_id = ${U()} AND code = $1 AND id <> $2`, [b.code, b.id ?? 0])).length) throw new HttpError(409, `${b.code} is already in the list.`);
      const used = old ? (await t(`SELECT 1 FROM activity_items WHERE activity_id = $1 LIMIT 1`, [old.id])).length > 0 : false;
      if (used && (old.every !== (cal ? b.every : null))) throw new HttpError(409, 'It has been recorded already, so how often it comes round cannot change. Switch it off and add a new one.');
      // the calendar is counted from the day a role (or a switched-off activity) starts, so nothing begins already late
      const starting = b.done_roles.length > 0 && b.active && (!old || !old.done_roles.length || !old.active || !old.from_date);
      const from = starting ? indiaDate() : old?.from_date ?? null;
      const v = [b.code, b.name, stage ? b.start_stage : null, stage ? b.end_stage : null, stage ? b.days : null, stage ? b.trunk_days : null, cal ? b.every : null, cal ? b.due_day : null, cal && b.every === 'year' ? b.due_month : null,
        b.standard, JSON.stringify(b.done_roles), JSON.stringify(b.check_roles), JSON.stringify(b.late1_roles), b.late1_days, JSON.stringify(b.late2_roles), b.late2_days, b.remind_days, from, b.active, u.id];
      if (old) {
        await t(`UPDATE activity_master SET code = $1, name = $2, start_stage = $3, end_stage = $4, days = $5, trunk_days = $6, every = $7, due_day = $8, due_month = $9, standard = $10, done_roles = $11::jsonb, check_roles = $12::jsonb,
                   late1_roles = $13::jsonb, late1_days = $14, late2_roles = $15::jsonb, late2_days = $16, remind_days = $17, from_date = $18, active = $19, updated_by = $20, updated_at = now() WHERE id = $21`, [...v, old.id]);
        return { id: Number(old.id), before: old };
      }
      const [r] = await t<{ id: string }>(
        `INSERT INTO activity_master (ulb_id, code, name, start_stage, end_stage, days, trunk_days, every, due_day, due_month, standard, done_roles, check_roles, late1_roles, late1_days, late2_roles, late2_days, remind_days, from_date, active, updated_by, kind, sort)
         SELECT ${U()},$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13::jsonb,$14,$15::jsonb,$16,$17,$18,$19,$20,$21, coalesce(max(sort), 0) + 10 FROM activity_master WHERE ulb_id = ${U()} RETURNING id`, [...v, b.kind]);
      return { id: Number(r.id), before: null };
    });
    await audit(db, u.id, res.before ? 'activity_changed' : 'activity_added', { before: res.before, after: b });
    return { ok: true, id: res.id };
  });
}
