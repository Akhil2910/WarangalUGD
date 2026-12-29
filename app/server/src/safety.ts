/**
 * Weekly work-zone check and night check (Draft 11: F-12).
 * Every work front with an open stretch needs one check a week (Monday to Sunday). The Contractor Safety Officer fills it in; a
 * Contractor may do it only while no Contractor Safety Officer covers the area. The Site Engineer (AEE or DEE) confirms or returns
 * it. Night checks are made by the PIU and are final when sent. Each No raises one issue, also before the check is confirmed.
 * Stretches being dug outside any work front have no check: they are listed as not covered.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  addDays, CHECK_ITEMS, checkFaults, checkMissing, deepOpen, indiaDate, NIGHT_CHECKS_PER_ZONE, SAFETY_OFFICER, stretchLive, weekOf, weeksDue,
  type CheckData, type FrontFile, type WorkStatus,
} from 'shared';
import { audit, HttpError, type SessionUser } from './auth.ts';
import type { Db } from './db.ts';
import { checkFiles, gpsSchema } from './files.ts';
import { distanceToLine, inArea, iso, loadStretch, parse, type Q } from './works.ts';
import { has } from './perms.ts';
import { raiseOnce } from './issues.ts';
import { draftIndicators } from './draft11.ts';
import { cur } from './ulbctx.ts';
const U = () => Number(cur());

const FAR_M = 500; // a check made further than this from the front is flagged
const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : '');
const dayOf = (v: unknown) => indiaDate(new Date(v as string));
const dmy = (d: string) => d.split('-').reverse().join('-');

interface Live { code: string; road_name: string; ward: number; admin_zone: string; length_m: number; stage: number; depth: number | null; deep: boolean; since: string; front_id: number | null }
interface Front { id: number; name: string; ward: number; admin_zone: string; status: string; live: Live[]; deep: boolean; since: string; weeks: string[] }
interface Check {
  id: number; front_id: number; night: boolean; week: string; checked_at: string; status: 'submitted' | 'returned' | 'confirmed'; data: CheckData; stretches: string[]; deep: boolean; gps: unknown; distance_m: number | null;
  created_by: string; submitted_by: string; submitted_at: string; decided_at: string | null; reason: string; by_name: string; decided_name: string | null;
}

/** The fronts with something open, and the open stretches that are in no front. */
async function open(q: Q): Promise<{ fronts: Front[]; loose: Live[]; today: string }> {
  const today = indiaDate();
  const rows = await q<Record<string, unknown>>(`SELECT s.code, s.road_name, s.ward, s.admin_zone, s.length_m, s.max_depth_m, COALESCE(s.work_stage, 0) AS stage, s.status, s.created_at, f.front_id,
      (SELECT COALESCE(m.on_date, (m.at AT TIME ZONE 'Asia/Kolkata')::date) FROM stage_moves m WHERE m.stretch_code = s.code AND m.ulb_id = ${U()} AND m.to_no >= 1 AND COALESCE(m.from_no, 0) < 1 ORDER BY m.id DESC LIMIT 1) AS cut_on
    FROM stretches s LEFT JOIN front_stretches f ON f.stretch_code = s.code AND f.removed_at IS NULL AND f.front_id IN (SELECT id FROM work_fronts WHERE ulb_id = ${U()} AND status <> 'cancelled')
    WHERE s.ulb_id = ${U()} AND s.source = 'site' AND s.deleted_at IS NULL AND NOT s.hidden AND (COALESCE(s.work_stage, 0) >= 1 OR s.status->>'cutting' <> 'none') ORDER BY s.code`);
  const live = rows.filter((r) => stretchLive(Number(r.stage), r.status as WorkStatus)).map((r): Live => {
    const depth = r.max_depth_m === null ? null : Number(r.max_depth_m), stage = Number(r.stage);
    return { code: r.code as string, road_name: r.road_name as string, ward: Number(r.ward), admin_zone: r.admin_zone as string, length_m: Number(r.length_m), stage, depth, deep: deepOpen(stage, r.status as WorkStatus, depth), since: day(r.cut_on) || dayOf(r.created_at), front_id: r.front_id === null ? null : Number(r.front_id) };
  });
  const ids = [...new Set(live.map((l) => l.front_id).filter((x) => x !== null))];
  const fr = ids.length ? await q<Record<string, unknown>>(`SELECT id, name, ward, status, created_at, (SELECT applied_at FROM schema_migrations WHERE id = 30) AS from_day FROM work_fronts WHERE id = ANY($1) ORDER BY ward, name`, [ids]) : [];
  const fronts = fr.map((f): Front => {
    const mine = live.filter((l) => l.front_id === Number(f.id));
    // not before the front was made, nor before the app had this check
    const since = [mine.map((l) => l.since).sort()[0], dayOf(f.created_at), dayOf(f.from_day)].sort().pop()!;
    return { id: Number(f.id), name: f.name as string, ward: Number(f.ward), admin_zone: mine[0].admin_zone, status: f.status as string, live: mine, deep: mine.some((l) => l.deep), since, weeks: weeksDue(since, today) };
  });
  return { fronts, loose: live.filter((l) => l.front_id === null), today };
}

const checkOf = (r: Record<string, unknown>) => ({ ...r, id: Number(r.id), front_id: Number(r.front_id), week: day(r.week), distance_m: r.distance_m === null ? null : Number(r.distance_m), checked_at: iso(r.checked_at), submitted_at: iso(r.submitted_at), decided_at: iso(r.decided_at) }) as unknown as Check;
const CHECKS = `SELECT c.id, c.front_id, c.night, c.week, c.checked_at, c.status, c.data, c.stretches, c.deep, c.gps, c.distance_m, c.created_by, c.submitted_by, c.submitted_at, c.decided_at, c.reason, u.name AS by_name, d.name AS decided_name
  FROM front_checks c JOIN users u ON u.id = c.submitted_by LEFT JOIN users d ON d.id = c.decided_by`;
const checksOf = async (q: Q, where: string, vals: unknown[] = []) => (await q<Record<string, unknown>>(`${CHECKS} WHERE c.ulb_id = ${U()} AND ${where} ORDER BY c.checked_at DESC, c.id DESC`, vals)).map(checkOf);

/** Does a Contractor Safety Officer look after this area? Then the check is theirs, not the Contractor's. */
async function officerFor(q: Q) {
  const us = await q<{ role: string; areas: Record<string, unknown> }>(`SELECT role, areas FROM users WHERE ulb_id = ${U()} AND active AND role_key = $1`, [SAFETY_OFFICER.key]);
  return (f: { ward: number; admin_zone: string }) => us.some((x) => inArea(x as unknown as SessionUser, f));
}
const mayFill = (u: SessionUser, officer: boolean, f: { ward: number; admin_zone: string }) => has(u, 'check.record') && inArea(u, f) && (u.role_key === SAFETY_OFFICER.key || !officer);

/** What the Site Engineer has to look at before confirming. */
function flags(c: Check) {
  const out: string[] = [];
  if (!c.gps) out.push('Sent without a location');
  else if ((c.distance_m ?? 0) > FAR_M) out.push(`Sent ${c.distance_m} m away from the front`);
  if (c.deep && c.data.deep_open === 'no') out.push('The app has a deep trench open on this front, but the check says none is open');
  return out;
}

function week(f: Front, checks: Check[], today: string) {
  const mine = checks.filter((c) => c.front_id === f.id && !c.night), now = mine.find((c) => c.week === weekOf(today));
  const missed = f.weeks.filter((w) => w < weekOf(today) && !mine.some((c) => c.week === w));
  return { now, missed, returned: mine.find((c) => c.status === 'returned'), state: now ? now.status : f.weeks.includes(weekOf(today)) ? 'due' as const : 'next' as const };
}

export async function safetyTasks(q: Q, u: SessionUser) {
  type T = { kind: string; tone: 'bad' | 'due' | 'wait'; title: string; detail: string; due: string | null; since?: string | null; n?: number; link: Record<string, string> };
  const out: T[] = [], add = (tone: T['tone'], title: string, detail: string, link: Record<string, string>, more: Partial<T> = {}) => out.push({ kind: 'safety', tone, title, detail, due: null, ...more, link: { type: 'safety', ...link } });
  const record = has(u, 'check.record'), confirm = has(u, 'check.confirm'), night = has(u, 'check.night');
  if (!record && !confirm && !night) return out;
  const { fronts, loose, today } = await open(q), officer = record ? await officerFor(q) : () => false;
  const mine = fronts.filter((f) => inArea(u, f)), sunday = addDays(weekOf(today), 6);
  const checks = await checksOf(q, `(c.status IN ('submitted', 'returned') OR c.checked_at > now() - interval '120 days')`);
  let due = 0, missed = 0;
  for (const f of mine) {
    const w = week(f, checks, today), fill = mayFill(u, officer(f), f), last = w.missed.includes(addDays(weekOf(today), -7));
    if (fill && w.returned) add('bad', `Weekly safety check returned: ${f.name}`, w.returned.reason, { check: String(w.returned.id) });
    if (fill && w.state === 'due') add(last ? 'bad' : 'due', `Weekly safety check due: ${f.name}`, [`Ward ${f.ward}`, last && 'last week’s check was missed', f.deep && 'a deep trench is open: look for the permits'].filter(Boolean).join(' · '), { front: String(f.id) }, { due: sunday });
    if (w.state === 'due') due++;
    if (last) missed++;
  }
  if (confirm) {
    for (const c of checks.filter((x) => x.status === 'submitted' && x.submitted_by !== u.id && x.created_by !== u.id)) {
      const f = await frontArea(q, c.front_id);
      if (f && inArea(u, f)) add('wait', `Weekly safety check to confirm: ${f.name}`, `Ward ${f.ward} · sent by ${c.by_name} · ${checkFaults(c.data).length || 'nothing'} found wrong`, { check: String(c.id) }, { since: c.submitted_at });
    }
    if (due || missed) add(missed ? 'bad' : 'due', missed ? `Weekly safety checks missed last week: ${missed}` : `Weekly safety checks due this week: ${due}`, missed ? `Due this week: ${due}` : 'Work fronts in your area that have no check yet', { view: 'fronts' }, { due: sunday, n: missed || due });
    const l = loose.filter((x) => inArea(u, x)).length;
    if (l) add('due', `No safety check covers ${l} work stretch${l === 1 ? '' : 'es'} being dug`, 'They are in no work front. Add them to one under “Before digging”.', { view: 'loose' }, { n: l });
  }
  if (night) for (const [zone, n] of nights(mine, checks, today)) if (n < NIGHT_CHECKS_PER_ZONE) add('due', `Night checks in zone ${zone}: ${n} of ${NIGHT_CHECKS_PER_ZONE} this month`, 'Make them after work has stopped for the day', { view: 'fronts' });
  return out;
}
const frontArea = async (q: Q, id: number) => (await q<{ name: string; ward: number; admin_zone: string }>(`SELECT f.name, f.ward, COALESCE((SELECT s.admin_zone FROM front_stretches x JOIN stretches s ON s.code = x.stretch_code WHERE x.front_id = f.id ORDER BY (x.removed_at IS NULL) DESC, x.stretch_code LIMIT 1), '') AS admin_zone
  FROM work_fronts f WHERE f.id = $1 AND f.ulb_id = ${U()}`, [id])).map((f) => ({ ...f, ward: Number(f.ward) }))[0];
/** Night checks made this month in every zone that has an open front. */
function nights(fronts: Front[], checks: Check[], today: string) {
  const out = new Map(fronts.map((f) => [f.admin_zone, 0]));
  for (const c of checks) { const f = fronts.find((x) => x.id === c.front_id); if (c.night && f && dayOf(c.checked_at).slice(0, 7) === today.slice(0, 7)) out.set(f.admin_zone, out.get(f.admin_zone)! + 1); }
  return [...out].sort((a, b) => a[0].localeCompare(b[0]));
}

// ---------- what the form sends ----------
const yn = z.enum(['yes', 'no']).optional(), text = (n: number) => z.string().trim().max(n).optional(), count = z.number().int().min(0).max(100000).nullable().optional();
const photos = z.array(z.object({ id: z.string().uuid(), name: z.string().trim().max(200), kind: z.literal('photo') })).max(20).optional();
const dataBody = z.object({
  answers: z.record(z.string().regex(/^([1-9]|1[0-8])$/), z.object({ a: z.enum(['yes', 'no', 'na']).optional(), remark: text(1000), stretch: text(40) })).optional(),
  deep_open: yn, confined: yn, tie_in: yn, bypass_ok: yn, open_trench_m: z.number().min(0).max(100000).nullable().optional(), approval_ref: text(200), workers_seen: count, without_ppe: count,
  permits: z.array(z.object({ type: z.enum(['deep', 'confined']).optional(), number: text(100), location: text(300), photos })).max(20).optional(), photos, work_stopped: yn, note: text(2000),
});
const sendBody = z.object({ data: dataBody, gps: gpsSchema, night: z.boolean().default(false), check_id: z.number().int().positive().optional() });
const decideBody = z.object({ decision: z.enum(['confirm', 'return']), note: z.string().trim().max(2000).default('') });

export function registerSafety(app: FastifyInstance, db: Db) {
  const q: Q = db.query.bind(db);
  const num = (v: string) => { const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > 2147483647) throw new HttpError(404, 'Not found.'); return n; };

  app.get('/api/safety', async (req) => {
    const u = req.user!, { fronts, loose, today } = await open(q), officer = await officerFor(q);
    const checks = await checksOf(q, `(c.status IN ('submitted', 'returned') OR c.checked_at > now() - interval '120 days')`);
    const small = (c: Check) => ({ id: c.id, front_id: c.front_id, night: c.night, week: c.week, checked_at: c.checked_at, status: c.status, by_name: c.by_name, faults: checkFaults(c.data).length, flags: flags(c) });
    const names = new Map((await q<{ id: number; name: string; ward: number }>(`SELECT id, name, ward FROM work_fronts WHERE ulb_id = ${U()}`)).map((f) => [Number(f.id), f]));
    return {
      today, week: weekOf(today), week_end: addDays(weekOf(today), 6),
      fronts: fronts.map((f) => {
        const w = week(f, checks, today), area = inArea(u, f);
        return {
          id: f.id, name: f.name, ward: f.ward, admin_zone: f.admin_zone, paused: f.status === 'paused', deep: f.deep, since: f.since, stretches: f.live.map((l) => ({ code: l.code, road_name: l.road_name, deep: l.deep, length_m: l.length_m })),
          state: w.state, check: w.now ? small(w.now) : null, returned: w.returned ? small(w.returned) : null, missed: w.missed,
          can: { check: mayFill(u, officer(f), f) && (w.state === 'due' || w.state === 'next' || w.state === 'returned'), night: area && has(u, 'check.night'), officer_only: has(u, 'check.record') && area && officer(f) && u.role_key !== SAFETY_OFFICER.key },
        };
      }),
      loose: loose.map((l) => ({ code: l.code, road_name: l.road_name, ward: l.ward, admin_zone: l.admin_zone, since: l.since, deep: l.deep })),
      nights: nights(fronts, checks, today).map(([zone, n]) => ({ zone, n, target: NIGHT_CHECKS_PER_ZONE })),
      checks: checks.slice(0, 300).map((c) => ({ ...small(c), front_name: names.get(c.front_id)?.name ?? '', ward: Number(names.get(c.front_id)?.ward ?? 0) })),
    };
  });

  const one = async (t: Q, id: number) => { const [c] = await checksOf(t, 'c.id = $1', [id]); if (!c) throw new HttpError(404, 'Check not found.'); return c; };
  app.get<{ Params: { id: string } }>('/api/safety/checks/:id', async (req) => {
    const u = req.user!, c = await one(q, num(req.params.id)), f = (await frontArea(q, c.front_id))!;
    const issues = await q<{ code: string; title: string; status: string; fixed: boolean; voided: boolean }>(`SELECT code, title, status, fixed_at IS NOT NULL AS fixed, voided_at IS NOT NULL AS voided FROM issues WHERE ulb_id = ${U()} AND origin = 'check' AND front_id = $1 AND (status <> 'resolved' OR resolved_at >= $2) ORDER BY id`, [c.front_id, c.checked_at]);
    const events = await q<Record<string, unknown>>(`SELECT e.id, e.at, e.kind, e.note, x.name AS by_name FROM front_check_events e LEFT JOIN users x ON x.id = e.by_user WHERE e.check_id = $1 ORDER BY e.id`, [c.id]);
    const area = inArea(u, f), live = (await open(q)).fronts.find((x) => x.id === c.front_id)?.live.map((l) => ({ code: l.code, road_name: l.road_name, deep: l.deep, length_m: l.length_m })) ?? [];
    return {
      check: { ...c, front_name: f.name, ward: f.ward, flags: flags(c), faults: checkFaults(c.data) }, issues, stretches: live, events: events.map((e) => ({ ...e, id: Number(e.id), at: iso(e.at) })),
      can: { decide: c.status === 'submitted' && area && has(u, 'check.confirm') && c.submitted_by !== u.id && c.created_by !== u.id, redo: c.status === 'returned' && mayFill(u, (await officerFor(q))(f), f) },
    };
  });

  app.post<{ Params: { id: string } }>('/api/safety/fronts/:id/check', async (req) => {
    const u = req.user!, id = num(req.params.id), b = parse(sendBody, req.body), d = b.data as CheckData, today = indiaDate();
    const refs = [...(d.photos ?? []), ...(d.permits ?? []).flatMap((p) => p.photos ?? [])] as FrontFile[];
    await checkFiles(db, refs.map((f) => f.id), 'photo');
    const res = await db.tx(async (t) => {
      if (!(await t(`SELECT 1 FROM work_fronts WHERE id = $1 AND ulb_id = ${U()} FOR UPDATE`, [id])).length) throw new HttpError(404, 'Work front not found.');
      const area = (await frontArea(t, id))!, f = (await open(t)).fronts.find((x) => x.id === id);
      const again = b.check_id ? (await one(t, b.check_id)) : undefined;
      if (again && (again.front_id !== id || again.status !== 'returned' || again.night)) throw new HttpError(409, 'This check is not waiting to be corrected.');
      if (!f && !again) throw new HttpError(409, 'Nothing is open on this front, so there is nothing to check.');
      if (b.night) { if (!has(u, 'check.night') || !inArea(u, area)) throw new HttpError(403, 'Night checks are made by the PIU Officer.'); }
      else {
        if (!has(u, 'check.record') || !inArea(u, area)) throw new HttpError(403, 'The weekly check is made by the Contractor Safety Officer.');
        if (!mayFill(u, (await officerFor(t))(area), area)) throw new HttpError(403, 'A Contractor Safety Officer looks after this area and makes the weekly check.');
      }
      const miss = checkMissing(d, b.night);
      if (miss.length) throw new HttpError(400, `The check is not complete. ${miss.slice(0, 3).map((m) => m.text).join(' ')}${miss.length > 3 ? ` And ${miss.length - 3} more.` : ''}`);
      const [now] = b.night || again ? [] : await checksOf(t, 'c.front_id = $1 AND c.week = $2 AND NOT c.night', [id, weekOf(today)]);
      if (now && now.status !== 'returned') throw new HttpError(409, 'This week’s check of this front is already sent.');
      const old = again ?? now, codes = f?.live.map((l) => l.code) ?? old!.stretches;
      let distance: number | null = null;
      if (b.gps && codes.length) { const g = await t<{ geom: { type: string; coordinates: unknown } }>(`SELECT geom FROM stretches WHERE code = ANY($1) AND ulb_id = ${U()}`, [codes]); distance = Math.min(...g.map((x) => distanceToLine(x.geom, b.gps!.lon, b.gps!.lat))); }
      const vals = [JSON.stringify(d), JSON.stringify(codes), f?.deep ?? false, b.gps ? JSON.stringify(b.gps) : null, distance, u.id];
      const [r] = old
        ? await t<{ id: string }>(`UPDATE front_checks SET data = $1, stretches = $2, deep = $3, gps = $4, distance_m = $5, submitted_by = $6, submitted_at = now(), status = 'submitted', rev = rev + 1, decided_by = NULL, decided_at = NULL WHERE id = $7 RETURNING id`, [...vals, old.id])
        : await t<{ id: string }>(`INSERT INTO front_checks (data, stretches, deep, gps, distance_m, created_by, submitted_by, ulb_id, front_id, night, week, status) VALUES ($1,$2,$3,$4,$5,$6,$6,${U()},$7,$8,$9,$10) RETURNING id`, [...vals, id, b.night, weekOf(today), b.night ? 'confirmed' : 'submitted']);
      await t(`INSERT INTO front_check_events (ulb_id, check_id, by_user, kind, data) VALUES (${U()},$1,$2,'submitted',$3)`, [r.id, u.id, old ? JSON.stringify(old.data) : null]);
      // each thing found wrong is one issue; a second sending of the same check does not raise it again
      const before = new Set(old ? checkFaults(old.data).map((x) => x.key) : []), found = checkFaults(d), what = `${b.night ? 'Night' : 'Weekly'} check of ${dmy(today)}, ${area.name}`;
      const raised: string[] = [];
      for (const x of found.filter((y) => !before.has(y.key))) {
        const st = await loadStretch(t, x.stretch && codes.includes(x.stretch) ? x.stretch : codes[0]);
        raised.push((await raiseOnce(t, st, { origin: 'check', ref: `${id}|${x.key}`, kind: 'check_failed', title: x.text, remark: x.remark, front_id: id, by: u.id, note: `${what}: found wrong` })).code);
      }
      for (const key of before) if (!found.some((x) => x.key === key)) {
        await t(`INSERT INTO issue_events (issue_id, by_user, action, note) SELECT id, $1, 'note', $2 FROM issues WHERE ulb_id = ${U()} AND origin = 'check' AND origin_ref = $3 AND status <> 'resolved'`, [u.id, `${what} was corrected: this is no longer answered No`, `${id}|${key}`]);
      }
      return { id: Number(r.id), raised };
    });
    await audit(db, u.id, b.night ? 'night_check_sent' : 'weekly_check_sent', { front: id, check: res.id, issues: res.raised });
    return res;
  });

  app.post<{ Params: { id: string } }>('/api/safety/checks/:id/decide', async (req) => {
    const u = req.user!, id = num(req.params.id), b = parse(decideBody, req.body);
    await db.tx(async (t) => {
      if (!(await t(`SELECT 1 FROM front_checks WHERE id = $1 AND ulb_id = ${U()} FOR UPDATE`, [id])).length) throw new HttpError(404, 'Check not found.');
      const c = await one(t, id), f = (await frontArea(t, c.front_id))!;
      if (!has(u, 'check.confirm') || !inArea(u, f)) throw new HttpError(403, 'The Site Engineer (AEE or DEE) of the area confirms the weekly check.');
      if (c.status !== 'submitted') throw new HttpError(409, 'This check is not waiting to be confirmed.');
      if (c.submitted_by === u.id || c.created_by === u.id) throw new HttpError(403, 'You filled this in yourself. Another person confirms it.');
      if (b.decision === 'return' && b.note.length < 5) throw new HttpError(400, 'Say what has to be put right.');
      if (b.decision === 'confirm' && flags(c).length && b.note.length < 5) throw new HttpError(400, `Explain in the note: ${flags(c)[0].toLowerCase()}.`);
      const status = b.decision === 'confirm' ? 'confirmed' : 'returned';
      await t('UPDATE front_checks SET status = $2, reason = $3, decided_by = $4, decided_at = now() WHERE id = $1', [id, status, b.note, u.id]);
      await t(`INSERT INTO front_check_events (ulb_id, check_id, by_user, kind, note) VALUES (${U()},$1,$2,$3,$4)`, [id, u.id, status, b.note]);
    });
    await audit(db, u.id, `weekly_check_${b.decision === 'confirm' ? 'confirmed' : 'returned'}`, { check: id, note: b.note });
    return { ok: true };
  });

  /**
   * On a work-indicator report: what these records hold for the stretch in a month. Only what was recorded, no result.
   */
  app.get<{ Params: { code: string }; Querystring: { month?: string } }>('/api/stretches/:code/safety', async (req) => {
    const code = (await loadStretch(q, req.params.code)).code, today = indiaDate(), month = /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query.month ?? '') ? req.query.month! : today.slice(0, 7);
    const inMonth = (v: unknown) => !!v && dayOf(v).slice(0, 7) === month;
    const [fr] = await q<{ id: number; name: string }>(`SELECT f.id, f.name FROM front_stretches x JOIN work_fronts f ON f.id = x.front_id AND f.status <> 'cancelled' WHERE x.stretch_code = $1 AND x.removed_at IS NULL AND f.ulb_id = ${U()}`, [code]);
    const live = (await open(q)).fronts.find((f) => f.id === Number(fr?.id)), all = fr ? await checksOf(q, 'c.front_id = $1', [fr.id]) : [];
    const checks = all.filter((c) => c.status !== 'returned' && inMonth(c.checked_at)), weekly = checks.filter((c) => !c.night), night = checks.length - weekly.length;
    const missed = (live?.weeks ?? []).filter((w) => w.slice(0, 7) === month && w < weekOf(today) && !all.some((c) => !c.night && c.week === w));
    const waiting = weekly.filter((c) => c.status === 'submitted').length;
    const head = !fr ? ['This stretch is in no work front, so no weekly check covers it.'] : [`Weekly checks of the front “${fr.name}”: ${weekly.length - waiting} confirmed, ${waiting} waiting for the Site Engineer, ${missed.length} missed.`, ...(night ? [`Night checks: ${night}.`] : [])];
    const items = (nos: number[]) => (checks.length ? nos.map((n) => {
      const by = (a: string) => checks.filter((c) => c.data.answers?.[n]?.a === a), no = by('no');
      return `Item ${n}, “${CHECK_ITEMS.find((i) => i.no === n)!.text}”: Yes ${by('yes').length}, No ${no.length}${no.length ? ` (${no.map((c) => dmy(dayOf(c.checked_at)).slice(0, 5)).join(', ')})` : ''}, not applicable ${by('na').length}.`;
    }) : []);
    const issues = (await q<Record<string, unknown>>(`SELECT kind, status, created_at, due_at, fixed_at, resolved_at, flow, origin FROM issues WHERE stretch_code = $1 AND ulb_id = ${U()} AND voided_at IS NULL`, [code])).filter((i) => Number(i.flow) === 2 && (inMonth(i.created_at) || i.status !== 'resolved'));
    const count = (list: typeof issues, what: string) => {
      if (!list.length) return [`${what}: none.`];
      const done = list.filter((i) => i.status === 'resolved'), late = (i: (typeof issues)[number], at: unknown) => !!i.due_at && Date.parse(iso(at)!) > Date.parse(iso(i.due_at)!);
      return [`${what}: ${list.length}. Confirmed fixed in time: ${done.filter((i) => i.due_at && !late(i, i.fixed_at ?? i.resolved_at)).length}; fixed late: ${done.filter((i) => late(i, i.fixed_at ?? i.resolved_at)).length}; still open: ${list.length - done.length}, of which overdue: ${list.filter((i) => i.status !== 'resolved' && !i.fixed_at && late(i, new Date().toISOString())).length}.`];
    };
    // restricted cases are left out, and not counted either
    const inc = (await q<Record<string, unknown>>(`SELECT type, person_type, severity, occurred_at, reported_at, completed_at, spill_cleaned_at FROM incidents WHERE stretch_code = $1 AND ulb_id = ${U()} AND NOT restricted`, [code])).filter((i) => inMonth(i.occurred_at));
    const intime = (l: typeof inc) => l.filter((i) => Date.parse(iso(i.reported_at)!) - Date.parse(iso(i.occurred_at)!) <= 86400000).length, inv = (l: typeof inc) => l.filter((i) => i.completed_at && Date.parse(iso(i.completed_at)!) - Date.parse(iso(i.reported_at)!) <= 7 * 86400000).length;
    const incidents = (l: typeof inc, what: string) => [l.length ? `${what}: ${l.length}. Reported within 24 hours: ${intime(l)}; investigated within 7 days: ${inv(l)}.` : `${what}: none.`];
    const kinds = (...k: string[]) => issues.filter((i) => k.includes(i.kind as string));
    const long = checks.filter((c) => checkFaults(c.data).some((x) => x.key === 'length')).length, ppe = checks.reduce((a, c) => a + (c.data.without_ppe ?? 0), 0), tie = checks.filter((c) => c.data.tie_in === 'yes');
    const spills = inc.filter((i) => i.type === 'spill');
    return {
      month, front: fr ? { id: Number(fr.id), name: fr.name } : null,
      // the codes in use before the combined list
      earlier: Object.fromEntries((await draftIndicators(q)).flatMap((i) => i.earlier.map((e) => [e, i.code]))),
      indicators: {
        'W-01': [...head, ...items([14])],
        'W-02': [...head, ...items([1, 2, 3, 4, 5]), ...(checks.length ? [`Checks with more than 100 m open without approval: ${long}.`] : []), ...incidents(inc.filter((i) => i.person_type === 'public'), 'Accidents to members of the public on this stretch')],
        'W-03': [...head, ...items([6, 7, 8, 16, 17, 18]), ...(checks.length ? [`Workers seen without full protective gear: ${ppe}.`, ...(tie.length ? [`Checks during a live-sewer tie-in: ${tie.length}, with bypass pumping: ${tie.filter((c) => c.data.bypass_ok === 'yes').length}.`] : [])] : []), 'The distance in item 7 is not confirmed yet (SS-16: limit not set).'],
        'W-05': [...incidents(inc, 'Incidents on this stretch'), `Deaths or permanent disability: ${inc.filter((i) => i.type === 'death' || i.severity === 'death' || i.severity === 'disability').length}.`],
        'W-07': [...count(issues.filter((i) => !i.origin && !['building_damage', 'dumped_waste', 'other', 'compliance'].includes(i.kind as string)), 'Damage and hazards on this stretch'), ...count(kinds('access_blocked'), 'Access to an essential facility blocked'), ...items([15]), `Claims of building damage: ${kinds('building_damage').length} (SS-63: limit not set).`],
        'W-08': [...head, ...items([9, 10, 11, 12, 13]), ...count(kinds('dumped_waste'), 'Dumped soil or waste'), `Sewage spills: ${spills.length}, cleaned up: ${spills.filter((i) => i.spill_cleaned_at).length} (SS-60: limit not set).`],
      } as Record<string, string[]>,
    };
  });
}
