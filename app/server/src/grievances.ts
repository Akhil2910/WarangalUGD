/**
 * Citizen grievances.
 *  - Each work stretch has a QR code (random token). Scanning it opens the public form /g/<token> (no account).
 *  - Public API (/api/public/...): work stretch summary, photo upload, submit, check status (number + mobile).
 *    Limited per address to stop misuse. Citizens' details are seen only by signed-in staff; the mobile number
 *    is shown in full only to AEE and above.
 *  - Staff: list, detail, assign (DEE and above), resolve / close / reopen / turn into an issue (AEE and above of the area).
 *  - The PIU also enters complaints that come by phone, letter or in person ("office.record"), and asks the complainant whether a
 *    resolved one is really resolved (migration 031). Harassment is restricted: only the PIU Officer and the PDMC login open it, every
 *    opening is logged, and it is left out of every list, count and download that others see.
 * A new grievance goes to the AEE of the ward and is due in GRIEVANCE_DUE_DAYS days.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import {
  addDays, categoryLabel, CHANNELS, CONFIRM_TRIES, OFFICE_CATEGORIES, opensRestricted, URGENT_CATEGORIES, GRIEVANCE_CATEGORIES, GRIEVANCE_DUE_DAYS, GRIEVANCE_STATUS, indiaDate, maskMobile, NO_CITIZEN_DATA, normaliseMobile, ROLE_RANK, stageLabel,
} from 'shared';
import { audit, HttpError, type SessionUser } from './auth.ts';
import type { Db } from './db.ts';
import { checkFiles, gpsSchema, storeFile } from './files.ts';
import { codeOf, inArea, iso, loadStretch, midpoint, parse, type Q } from './works.ts';
import { reportIssue } from './issues.ts';
import { has, ulbOf } from './perms.ts';
import { cur, curPrefix, prefixFor, withUlb } from './ulbctx.ts';
/** The current ULB as a plain number (safe to put straight into SQL). */
const U = () => Number(cur());

// ---------- limits for the public form (per address, in memory) ----------
const hits = new Map<string, number[]>();
function limit(req: FastifyRequest, kind: string, max: number, perMinutes: number) {
  const key = `${kind}:${req.ip}`;
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < perMinutes * 60000);
  if (recent.length >= max) throw new HttpError(429, 'Too many requests from this device. Please try again later. / చాలా ప్రయత్నాలు జరిగాయి. కొంతసేపటి తర్వాత ప్రయత్నించండి.');
  recent.push(now);
  hits.set(key, recent);
}
export function resetPublicLimits() {
  hits.clear();
}

/** The random token behind a work stretch's QR code (made the first time it is needed). */
async function qrToken(q: Q, code: string) {
  const r = await q<{ qr_token: string | null }>(`SELECT qr_token FROM stretches WHERE code = $1 AND ulb_id = ${Number(cur())} AND deleted_at IS NULL AND NOT hidden`, [code]);
  if (!r.length) throw new HttpError(404, 'Work stretch not found.');
  if (r[0].qr_token) return r[0].qr_token;
  const t = randomBytes(9).toString('base64url');
  await q('UPDATE stretches SET qr_token = $2 WHERE code = $1 AND qr_token IS NULL', [code, t]);
  return (await q<{ qr_token: string }>('SELECT qr_token FROM stretches WHERE code = $1', [code]))[0].qr_token;
}
const baseUrl = (req: FastifyRequest) => process.env.PUBLIC_BASE_URL?.replace(/\/$/, '') || `${req.protocol}://${req.headers.host}`;

async function nextNumber(q: Q, restricted = false) {
  await q('SELECT pg_advisory_xact_lock(hashtext($1))', [`grievances:${U()}`]);
  const r = await q<{ n: number | null }>(`SELECT max((substring(number from '(\\d+)$'))::int) AS n FROM grievances WHERE ulb_id = ${U()} AND number ${restricted ? '~' : '!~'} '(^|-)RG-[0-9]+$'`);
  return `${curPrefix()}${restricted ? 'RG' : 'G'}-${String((r[0].n ?? 0) + 1).padStart(6, '0')}`;
}

/** The AEE responsible for a ward: an active AEE whose areas include it (first by name). */
async function aeeFor(q: Q, ward: number | null, zone: string) {
  const rows = await q<{ id: string; name: string; areas: { all?: boolean; wards?: (number | string)[]; admin_zones?: string[] } }>(
    `SELECT id, name, areas FROM users WHERE role = 'aee' AND active AND ulb_id = ${U()} ORDER BY name`);
  const a = rows.find((u) => u.areas?.all || (ward !== null && (u.areas?.wards ?? []).map(Number).includes(ward)) || (u.areas?.admin_zones ?? []).includes(zone));
  return a?.id ?? null;
}

async function event(q: Q, id: number, by: string | null, action: string, note = '', pub = false, photos: string[] = []) {
  await q('INSERT INTO grievance_events (grievance_id, by_user, action, note, public_note, photos) VALUES ($1,$2,$3,$4,$5,$6)', [id, by, action, note, pub, JSON.stringify(photos)]);
}

/** My tasks of the PIU: asking the complainant, and restricted complaints (named only by their number). */
export async function complaintTasks(q: Q, u: SessionUser) {
  const tasks: { kind: string; tone: 'bad' | 'due' | 'wait'; title: string; detail: string; due: string | null; link: Record<string, string>; n?: number; since?: string | null }[] = [];
  if (!has(u, 'office.record') || !has(u, 'grievance.view')) return tasks;
  const rows = await q<{ number: string; restricted: boolean; confirmed: string; status: string; due: string; since: unknown }>(
    `SELECT number, restricted, confirmed, status, to_char(due_date, 'YYYY-MM-DD') AS due, resolved_at AS since FROM grievances WHERE ulb_id = ${U()} AND (confirmed = 'waiting' OR (restricted AND status = 'new')) ORDER BY resolved_at, id`);
  const ask = rows.filter((r) => r.confirmed === 'waiting' && (!r.restricted || opensRestricted(u.role)));
  if (ask.length) tasks.push({ kind: 'grievance', tone: 'due', title: ask.length === 1 ? `Ask the complainant: is ${ask[0].number} resolved?` : `Ask ${ask.length} complainants whether it is resolved`, detail: 'Grievances · to confirm', due: null, n: ask.length, since: iso(ask[0].since), link: { type: 'grievance', number: ask[0].number, ...(ask.length > 1 ? { confirm: '1' } : {}) } });
  if (opensRestricted(u.role)) for (const r of rows.filter((x) => x.restricted && x.status === 'new')) tasks.push({ kind: 'grievance', tone: r.due < indiaDate() ? 'bad' : 'due', title: `Restricted complaint ${r.number}`, detail: 'Grievances', due: r.due, link: { type: 'grievance', number: r.number } });
  return tasks;
}

const catKeys = GRIEVANCE_CATEGORIES.map((c) => c.key) as [string, ...string[]];

export function registerGrievances(app: FastifyInstance, db: Db) {
  const q: Q = db.query.bind(db);

  // ---------------- QR code (staff) ----------------
  app.get<{ Params: { code: string } }>('/api/stretches/:code/qr', async (req) => {
    const code = codeOf(req.params);
    const url = `${baseUrl(req)}/g/${await qrToken(q, code)}`;
    const svg = await QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 1, color: { dark: '#000000', light: '#ffffff' } });
    return { url, svg };
  });

  // ---------------- public (citizens, no account) ----------------
  const byToken = async (token: string) => {
    if (!/^[A-Za-z0-9_-]{8,24}$/.test(token)) throw new HttpError(404, 'This QR code is not valid. / ఈ QR కోడ్ చెల్లదు.');
    const r = await q<{ ulb_id: number; code: string; road_name: string; ward: number; admin_zone: string; stage: string; geom: { type: string; coordinates: unknown }; length_m: number; start_point: unknown; end_point: unknown }>(
      `SELECT ulb_id, code, road_name, ward, admin_zone, stage, geom, length_m, start_point, end_point FROM stretches WHERE qr_token = $1 AND deleted_at IS NULL AND NOT hidden`, [token]);
    if (!r.length) throw new HttpError(404, 'This QR code is not valid. / ఈ QR కోడ్ చెల్లదు.');
    return r[0];
  };
  /** Citizens have no account: their request works in the ULB of the road behind the QR code. */
  const inUlbOf = async <T>(s: { ulb_id: number }, fn: () => Promise<T>): Promise<T> =>
    withUlb(s.ulb_id, prefixFor(s.ulb_id, (await ulbOf(q, s.ulb_id)).code), fn);
  app.get<{ Params: { token: string } }>('/api/public/w/:token', async (req) => {
    limit(req, 'view', 120, 10);
    const s = await byToken(req.params.token);
    return { code: s.code, name: s.road_name, ward: s.ward, zone: s.admin_zone, stage: stageLabel(s.stage), length_m: Math.round(s.length_m), categories: GRIEVANCE_CATEGORIES, due_days: (await ulbOf(q, s.ulb_id)).settings.grievance_due_days };
  });

  const photoBody = z.object({ name: z.string().max(200).default(''), mime: z.string().max(60), data: z.string().min(10), token: z.string().max(24) });
  app.post('/api/public/photos', { bodyLimit: 6 * 1024 * 1024 }, async (req) => {
    limit(req, 'photo', 15, 60);
    const b = parse(photoBody, req.body);
    const s = await byToken(b.token);
    return { id: await inUlbOf(s, () => storeFile(db, { kind: 'photo', name: b.name, mime: b.mime, data: b.data }, null, true)) };
  });

  const gBody = z.object({
    token: z.string().max(24), category: z.enum(catKeys), description: z.string().trim().min(10, 'Please describe the problem (at least 10 letters). / సమస్యను వివరించండి.').max(2000),
    name: z.string().trim().min(2, 'Please enter your name. / మీ పేరు రాయండి.').max(100), mobile: z.string().max(20), house_no: z.string().trim().max(60).default(''),
    language: z.enum(['en', 'te']).default('en'), consent: z.literal(true, { error: 'Please tick the consent box. / అంగీకార పెట్టెలో టిక్ చేయండి.' }),
    photos: z.array(z.string().uuid()).max(3).default([]), gps: gpsSchema,
  });
  app.post('/api/public/grievances', async (req) => {
    limit(req, 'grievance', 5, 60);
    const b = parse(gBody, req.body);
    const mobile = normaliseMobile(b.mobile);
    if (!mobile) throw new HttpError(400, 'Please enter a 10-digit mobile number. / 10 అంకెల మొబైల్ నంబర్ రాయండి.');
    const s = await byToken(b.token);
    if (b.photos.length) {
      const ok = await q('SELECT id FROM files WHERE id = ANY($1::uuid[]) AND public_upload', [b.photos]);
      if (ok.length !== new Set(b.photos).size) throw new HttpError(400, 'A photo was not received. Please add it again.');
    }
    const [lon, lat] = b.gps ? [b.gps.lon, b.gps.lat] : midpoint(s.geom);
    const out = await inUlbOf(s, () => db.tx(async (t) => {
      const number = await nextNumber(t);
      const urgent = URGENT_CATEGORIES.includes(b.category), due = addDays(indiaDate(), urgent ? 1 : (await ulbOf(t)).settings.grievance_due_days);
      const aee = await aeeFor(t, s.ward, s.admin_zone);
      const r = await t<{ id: string }>(
        `INSERT INTO grievances (number, stretch_code, lon, lat, ward, admin_zone, category, description, photos, name, mobile, house_no, language, consent, status, assignee, due_date, client_ip, urgent, ulb_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,true,$14,$15,$16,$17,${urgent},${U()}) RETURNING id`,
        [number, s.code, lon, lat, s.ward, s.admin_zone, b.category, b.description, JSON.stringify(b.photos), b.name, mobile, b.house_no, b.language,
          aee ? 'assigned' : 'new', aee, due, req.ip]);
      const id = Number(r[0].id);
      await event(t, id, null, 'received', 'Received from the QR code at the work site', true);
      if (aee) await event(t, id, null, 'assigned', 'Sent to the AEE of the ward');
      return { number, due_date: due };
    }));
    return { ok: true, ...out };
  });

  app.get<{ Params: { number: string }; Querystring: { mobile?: string } }>('/api/public/grievances/:number', async (req) => {
    limit(req, 'status', 30, 10);
    const mobile = normaliseMobile(req.query.mobile ?? '');
    const notFound = new HttpError(404, 'No complaint found with this number and mobile. / ఈ నంబర్ మరియు మొబైల్‌తో ఫిర్యాదు లేదు.');
    if (!/^([A-Z][A-Z0-9]{1,9}-)?R?G-\d{6}$/.test(req.params.number) || !mobile) throw notFound;
    const r = await q<Record<string, unknown>>(`SELECT id, number, category, status, created_at, due_date, resolved_at, stretch_code FROM grievances WHERE number = $1 AND mobile = $2`, [req.params.number, mobile]);
    if (!r.length) throw notFound;
    const ev = await q<{ at: unknown; action: string; note: string }>(`SELECT at, action, note FROM grievance_events WHERE grievance_id = $1 AND public_note ORDER BY at`, [r[0].id]);
    const st = GRIEVANCE_STATUS.find((x) => x.key === r[0].status)!;
    return {
      number: r[0].number, category: GRIEVANCE_CATEGORIES.find((c) => c.key === r[0].category) ?? { key: 'other', en: r[0].category === 'harassment' ? 'Complaint' : categoryLabel(String(r[0].category)), te: 'ఫిర్యాదు' }, status: { key: st.key, en: st.en, te: st.te },
      received: iso(r[0].created_at), due_date: String(iso(r[0].due_date)).slice(0, 10), resolved: iso(r[0].resolved_at), work: r[0].stretch_code,
      updates: ev.map((e) => ({ at: iso(e.at), action: e.action, note: e.note })),
    };
  });

  // ---------------- staff ----------------
  const staffOnly = (u: SessionUser) => {
    if (!has(u, 'grievance.view')) throw new HttpError(403, "Grievances hold citizens' personal details; your role does not see them.");
    return u;
  };
  const seeMobile = (u: SessionUser) => has(u, 'grievance.mobile');
  const hide = (u: SessionUser) => (opensRestricted(u.role) ? '' : ' AND NOT g.restricted');
  const shape = (u: SessionUser, r: Record<string, unknown>) => ({
    ...r, client_ip: undefined, confirmed_at: iso(r.confirmed_at), id: Number(r.id), created_at: iso(r.created_at), updated_at: iso(r.updated_at), resolved_at: iso(r.resolved_at),
    due_date: r.due_date ? String(iso(r.due_date)).slice(0, 10) : null,
    mobile: !r.mobile || seeMobile(u) || (r.restricted && opensRestricted(u.role)) ? r.mobile : maskMobile(String(r.mobile)),
    overdue: !['resolved', 'rejected'].includes(String(r.status)) && indiaDate() > String(iso(r.due_date)).slice(0, 10),
    category_label: categoryLabel(String(r.category)), channel_label: CHANNELS[r.channel as keyof typeof CHANNELS] ?? r.channel,
  });
  /** In a list a restricted complaint is only named; what is in it is read by opening it, and that is logged. */
  const listed = (u: SessionUser, r: Record<string, unknown>) => (r.restricted ? { ...shape(u, r), description: 'Restricted: open it to read it. Every opening is recorded.', name: '', mobile: '', house_no: '', photos: [], resolution_note: '' } : shape(u, r));
  const COLS = `g.*, a.name AS assignee_name, rb.name AS resolved_by_name`;
  const FROM = `grievances g LEFT JOIN users a ON a.id = g.assignee LEFT JOIN users rb ON rb.id = g.resolved_by`;

  const listQ = z.object({
    status: z.enum(['open', 'new', 'assigned', 'resolved', 'rejected', 'all']).default('open'), zone: z.string().max(10).optional(), ward: z.coerce.number().int().optional(),
    category: z.string().max(40).optional(), overdue: z.enum(['1']).optional(), mine: z.enum(['1']).optional(), confirm: z.enum(['1']).optional(), q: z.string().max(80).optional(),
    limit: z.coerce.number().int().min(1).max(2000).default(300),
  });
  app.get('/api/grievances', async (req) => {
    const u = staffOnly(req.user!);
    const f = parse(listQ, req.query);
    const where: string[] = [`g.ulb_id = ${U()}${hide(u)}`];
    const params: unknown[] = [];
    const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replaceAll('?', `$${params.length}`)); };
    if (f.status === 'open') where.push(`g.status IN ('new','assigned')`);
    else if (f.status !== 'all') add('g.status = ?', f.status);
    if (f.zone) add('g.admin_zone = ?', f.zone);
    if (f.ward) add('g.ward = ?', f.ward);
    if (f.category) add('g.category = ?', f.category);
    if (f.overdue) add(`g.status IN ('new','assigned') AND g.due_date < ?::date`, indiaDate());
    if (f.confirm) where.push(`g.confirmed = 'waiting'`);
    if (f.mine) add('g.assignee = ?', u.id);
    if (f.q) add('(g.number ILIKE ? OR (NOT g.restricted AND (g.description ILIKE ? OR g.stretch_code ILIKE ? OR g.name ILIKE ?)))', `%${f.q}%`);
    const rows = await q<Record<string, unknown>>(`SELECT ${COLS} FROM ${FROM} WHERE ${where.join(' AND ')} ORDER BY g.created_at DESC LIMIT ${f.limit}`, params);
    const counts = await q<{ status: string; n: string; overdue: string }>(
      `SELECT status, count(*) AS n, count(*) FILTER (WHERE status IN ('new','assigned') AND due_date < $1::date) AS overdue FROM grievances g WHERE ulb_id = ${U()}${hide(u)} GROUP BY 1`, [indiaDate()]);
    return { rows: rows.map((r) => listed(u, r)), counts: counts.map((c) => ({ status: c.status, n: Number(c.n), overdue: Number(c.overdue) })),
      to_confirm: Number((await q<{ n: string }>(`SELECT count(*) AS n FROM grievances g WHERE ulb_id = ${U()} AND confirmed = 'waiting'${hide(u)}`))[0].n), can: { register: has(u, 'office.record') && has(u, 'grievance.view') } };
  });

  const load = async (t: Q, u: SessionUser, number: string, lock = false) => {
    if (!/^([A-Z][A-Z0-9]{1,9}-)?R?G-\d{6}$/.test(number)) throw new HttpError(404, 'Grievance not found.');
    const r = await t<Record<string, unknown> & { id: string; ward: number; admin_zone: string; status: string; stretch_code: string | null; lon: number; lat: number; description: string; category: string; restricted: boolean; confirmed: string; confirm_tries: number; photos: string[]; resolution_photos: string[] }>(
      `SELECT * FROM grievances WHERE number = $1 AND ulb_id = ${U()} ${lock ? 'FOR UPDATE' : ''}`, [number]);
    if (!r.length || (r[0].restricted && !opensRestricted(u.role))) throw new HttpError(404, 'Grievance not found.');
    return { ...r[0], id: Number(r[0].id) };
  };
  const area = (g: { ward: number; admin_zone: string }) => ({ ward: g.ward, admin_zone: g.admin_zone });

  app.get<{ Params: { number: string } }>('/api/grievances/:number', async (req, reply) => {
    const u = staffOnly(req.user!);
    const g = await load(q, u, req.params.number);
    if (g.restricted) { await event(q, g.id, u.id, 'opened'); await audit(db, u.id, 'restricted_complaint_opened', { number: req.params.number }); reply.header('Cache-Control', 'no-store'); }
    const row = (await q<Record<string, unknown>>(`SELECT ${COLS} FROM ${FROM} WHERE g.id = $1`, [g.id]))[0];
    const ev = await q<Record<string, unknown>>(`SELECT e.*, u.name AS by_name FROM grievance_events e LEFT JOIN users u ON u.id = e.by_user WHERE e.grievance_id = $1 ORDER BY e.at`, [g.id]);
    const c = rights(u, g);
    return {
      grievance: shape(u, row), events: ev.map((e) => ({ ...e, id: Number(e.id), at: iso(e.at) })),
      can: { act: c.act, assign: c.assign, confirm: c.confirm && g.confirmed === 'waiting', restrict: opensRestricted(u.role) && has(u, 'office.record') && !g.restricted },
    };
  });

  /** A restricted complaint is worked on by the PIU Officer only; the PDMC login reads it. */
  const rights = (u: SessionUser, g: { ward: number; admin_zone: string; restricted: boolean }) => (g.restricted
    ? { act: opensRestricted(u.role) && has(u, 'office.record'), assign: false, confirm: opensRestricted(u.role) && has(u, 'office.record') }
    : { act: has(u, 'grievance.act') && inArea(u, area(g)), assign: has(u, 'grievance.assign') && inArea(u, area(g)), confirm: has(u, 'office.record') && inArea(u, area(g)) });
  const act = async (req: FastifyRequest<{ Params: { number: string } }>, fn: (t: Q, g: Awaited<ReturnType<typeof load>>, u: SessionUser) => Promise<void>, who: 'act' | 'assign' | 'confirm') => {
    const u = staffOnly(req.user!);
    await db.tx(async (t) => {
      const g = await load(t, u, req.params.number, true), c = rights(u, g);
      if (g.restricted && who === 'assign') throw new HttpError(400, 'A restricted complaint is not passed to others.');
      if (who === 'confirm' && !c.confirm) throw new HttpError(403, 'Only the PIU asks the complainant.');
      if (who === 'act' && !c.act) throw new HttpError(403, 'Only the AEE or DEE of the area, or the Commissioner, can act on grievances.');
      if (who === 'assign' && !c.assign) throw new HttpError(403, 'Only the DEE of the area or the Commissioner can reassign grievances.');
      await fn(t, g, u);
      await t('UPDATE grievances SET updated_at = now() WHERE id = $1', [g.id]);
    });
    return { ok: true };
  };

  app.post<{ Params: { number: string } }>('/api/grievances/:number/assign', async (req) => {
    const b = parse(z.object({ assignee: z.string().uuid(), due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), note: z.string().max(2000).default('') }), req.body);
    return act(req, async (t, g, u) => {
      if (['resolved', 'rejected'].includes(g.status)) throw new HttpError(400, 'This grievance is closed. Re-open it first.');
      const a = await t<{ name: string }>(`SELECT name FROM users WHERE id = $1 AND active AND role <> 'viewer' AND ulb_id = ${U()}`, [b.assignee]);
      if (!a.length) throw new HttpError(400, 'Choose an active officer.');
      await t(`UPDATE grievances SET assignee = $2, status = 'assigned', due_date = coalesce($3::date, due_date) WHERE id = $1`, [g.id, b.assignee, b.due_date ?? null]);
      await event(t, g.id, u.id, 'assigned', `To ${a[0].name}${b.note ? `: ${b.note}` : ''}`);
    }, 'assign');
  });

  const resolveBody = z.object({ note: z.string().trim().min(3, 'Write what was done.').max(2000), photos: z.array(z.string().uuid()).max(10).default([]), public_note: z.string().max(500).optional() });
  app.post<{ Params: { number: string } }>('/api/grievances/:number/resolve', async (req) => {
    const b = parse(resolveBody, req.body);
    await checkFiles(db, b.photos, 'photo');
    return act(req, async (t, g, u) => {
      if (['resolved', 'rejected'].includes(g.status)) throw new HttpError(400, 'This grievance is already closed.');
      await t(`UPDATE grievances SET status = 'resolved', resolved_at = now(), resolved_by = $2, resolution_note = $3, resolution_photos = $4, confirmed = 'waiting', confirm_tries = 0, confirmed_at = NULL WHERE id = $1`,
        [g.id, u.id, b.note, JSON.stringify(b.photos)]);
      if (g.restricted) await t('UPDATE files SET restricted_grievance = $1 WHERE id = ANY($2::uuid[]) AND uploaded_by = $3', [g.id, b.photos, u.id]);
      await event(t, g.id, u.id, 'resolved', b.public_note?.trim() || b.note, true, b.photos);
    }, 'act');
  });
  app.post<{ Params: { number: string } }>('/api/grievances/:number/reject', async (req) => {
    const b = parse(z.object({ note: z.string().trim().min(3, 'Give the reason.').max(2000) }), req.body);
    return act(req, async (t, g, u) => {
      if (['resolved', 'rejected'].includes(g.status)) throw new HttpError(400, 'This grievance is already closed.');
      await t(`UPDATE grievances SET status = 'rejected', resolved_at = now(), resolved_by = $2, resolution_note = $3 WHERE id = $1`, [g.id, u.id, b.note]);
      await event(t, g.id, u.id, 'rejected', b.note, true);
    }, 'act');
  });
  app.post<{ Params: { number: string } }>('/api/grievances/:number/reopen', async (req) => {
    const b = parse(z.object({ note: z.string().trim().min(3, 'Say why it is re-opened.').max(2000) }), req.body);
    return act(req, async (t, g, u) => {
      if (!['resolved', 'rejected'].includes(g.status)) throw new HttpError(400, 'This grievance is not closed.');
      await t(`UPDATE grievances SET status = CASE WHEN assignee IS NULL THEN 'new' ELSE 'assigned' END, resolved_at = NULL, resolved_by = NULL, resolution_note = '', confirmed = 'not_asked', confirmed_at = NULL WHERE id = $1`, [g.id]);
      await event(t, g.id, u.id, 'reopened', b.note, true);
    }, 'act');
  });
  /** After it is resolved the PIU asks the complainant. "No" opens it again, with its first due date; the third failed attempt closes it. */
  app.post<{ Params: { number: string } }>('/api/grievances/:number/confirm', async (req) => {
    const b = parse(z.object({ result: z.enum(['yes', 'no', 'unreached']), note: z.string().trim().max(2000).default('') }), req.body);
    return act(req, async (t, g, u) => {
      if (g.status !== 'resolved' || g.confirmed !== 'waiting') throw new HttpError(409, 'This complaint is not waiting for the complainant.');
      if (b.result === 'no') {
        if (b.note.length < 3) throw new HttpError(400, 'Write what is still wrong.');
        await t(`UPDATE grievances SET status = CASE WHEN assignee IS NULL THEN 'new' ELSE 'assigned' END, resolved_at = NULL, resolved_by = NULL, resolution_note = '', confirmed = 'not_asked' WHERE id = $1`, [g.id]);
        return event(t, g.id, u.id, 'reopened', `The complainant says it is not resolved: ${b.note}`, true);
      }
      const tries = g.confirm_tries + (b.result === 'unreached' ? 1 : 0), end = b.result === 'yes' ? 'yes' : tries >= CONFIRM_TRIES ? 'unreached' : 'waiting';
      await t(`UPDATE grievances SET confirmed = $2, confirm_tries = $3, confirmed_at = CASE WHEN $2 = 'waiting' THEN NULL ELSE now() END WHERE id = $1`, [g.id, end, tries]);
      await event(t, g.id, u.id, b.result === 'yes' ? 'confirmed' : 'not_reached', `${b.result === 'yes' ? 'The complainant confirms it' : `Attempt ${tries} of ${CONFIRM_TRIES}${end === 'unreached' ? ': closed without an answer' : ''}`}${b.note ? `. ${b.note}` : ''}`);
    }, 'confirm');
  });

  /** A complaint that came by phone, in person, by letter or through a portal. */
  const regBody = z.object({
    channel: z.enum(['phone', 'walk_in', 'portal', 'letter', 'app']), received_at: z.string().datetime(), category: z.enum(OFFICE_CATEGORIES.map((c) => c.key) as [string, ...string[]]), ward: z.number().int().min(1).max(999).optional(),
    stretch_code: z.string().max(30).optional(), description: z.string().trim().min(3, 'Write what the complaint is about.').max(2000), name: z.string().trim().max(100).default(''), mobile: z.string().max(20).default(''), consent: z.boolean().default(false),
  });
  app.post('/api/grievances', async (req) => {
    const u = staffOnly(req.user!), b = parse(regBody, req.body);
    if (!has(u, 'office.record')) throw new HttpError(403, 'Your role does not register complaints.');
    const at = Date.parse(b.received_at), mobile = b.mobile.trim() ? normaliseMobile(b.mobile) : '';
    if (at > Date.now() + 60000 || at < Date.now() - 60 * 86400000) throw new HttpError(400, 'Received: give a time in the last 60 days.');
    if (mobile === null) throw new HttpError(400, 'Give a 10-digit mobile number, or leave it empty.');
    if ((b.name || mobile) && !b.consent) throw new HttpError(400, 'The name and number are kept only if the complainant agrees.');
    const restricted = b.category === 'harassment', urgent = URGENT_CATEGORIES.includes(b.category);
    const out = await db.tx(async (t) => {
      const st = b.stretch_code ? await loadStretch(t, b.stretch_code) : null;
      if (!st && !b.ward) throw new HttpError(400, 'Give the ward, or the work stretch.');
      const zone = st?.admin_zone ?? (await t<{ admin_zone: string }>(`SELECT admin_zone FROM stretches WHERE ulb_id = ${U()} AND ward = $1 LIMIT 1`, [b.ward]))[0]?.admin_zone;
      if (zone === undefined) throw new HttpError(400, 'That ward was not found.');
      const ward = Number(st?.ward ?? b.ward);
      if (!restricted && !inArea(u, { ward, admin_zone: zone })) throw new HttpError(403, 'That ward is outside your area.');
      const [lon, lat] = st ? midpoint(st.geom as { type: string; coordinates: unknown }) : [null, null], number = await nextNumber(t, restricted), aee = restricted ? null : await aeeFor(t, ward, zone);
      const due = addDays(indiaDate(new Date(at)), urgent || restricted ? 1 : (await ulbOf(t)).settings.grievance_due_days);
      const [r] = await t<{ id: string }>(
        `INSERT INTO grievances (number, stretch_code, lon, lat, ward, admin_zone, category, description, name, mobile, consent, status, assignee, due_date, created_at, channel, urgent, restricted, recorded_by, ulb_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,${U()}) RETURNING id`,
        [number, st?.code ?? null, lon, lat, ward, zone, b.category, b.description, b.name, mobile, b.consent, aee ? 'assigned' : 'new', aee, due, new Date(at).toISOString(), b.channel, urgent, restricted, u.id]);
      await event(t, Number(r.id), u.id, 'received', `Received: ${CHANNELS[b.channel]}. Entered by the PIU.`, true);
      if (aee) await event(t, Number(r.id), null, 'assigned', 'Sent to the AEE of the ward');
      return { number, due_date: due, restricted };
    });
    await audit(db, u.id, restricted ? 'restricted_complaint_added' : 'grievance_registered', { number: out.number });
    return { ok: true, ...out };
  });

  /** A complaint that turns out to be harassment (a citizen can only choose "Other"): from now on it is restricted. */
  app.post<{ Params: { number: string } }>('/api/grievances/:number/restrict', async (req) => {
    const u = staffOnly(req.user!);
    if (!opensRestricted(u.role) || !has(u, 'office.record')) throw new HttpError(403, 'Only the PIU Officer restricts a complaint.');
    const issue = await db.tx(async (t) => {
      const g = await load(t, u, req.params.number, true);
      if (g.restricted) throw new HttpError(409, 'It is restricted already.');
      await t(`UPDATE grievances SET restricted = true, category = 'harassment', assignee = NULL, status = CASE WHEN status = 'assigned' THEN 'new' ELSE status END, updated_at = now() WHERE id = $1`, [g.id]);
      await t('UPDATE files SET restricted_grievance = $1 WHERE id = ANY($2::uuid[])', [g.id, [...(g.photos ?? []), ...(g.resolution_photos ?? [])]]);
      await event(t, g.id, u.id, 'restricted', 'From now on only the PIU Officer and the PDMC open it.');
      return (g as unknown as { issue_code: string | null }).issue_code;
    });
    await audit(db, u.id, 'restricted_complaint_added', { number: req.params.number });
    return { ok: true, issue_with_text: issue };
  });
  // turn a grievance into an issue on its work stretch (the work stretch's issue list then tracks the repair)
  const ISSUE_OF: Record<string, string> = { drain_blocked: 'drain_clogged', water_cut: 'water_leak', road_damage: 'potholes', open_trench: 'other' };
  app.post<{ Params: { number: string } }>('/api/grievances/:number/to-issue', async (req) => {
    let code = '';
    await act(req, async (t, g, u) => {
      if (g.restricted) throw new HttpError(400, 'Issues are seen by others: a restricted complaint is not turned into one.');
      if (g.status !== 'assigned' && g.status !== 'new') throw new HttpError(400, 'Only an open grievance can be turned into an issue.');
      code = await reportIssue(t, u, {
        stretch_code: g.stretch_code ?? undefined, lon: g.lon, lat: g.lat, kind: ISSUE_OF[g.category] ?? 'other', count: 1, photos: [],
        remark: `Grievance ${req.params.number}: ${g.description}`,
      });
      await t('UPDATE grievances SET issue_code = $2 WHERE id = $1', [g.id, code]);
      await event(t, g.id, u.id, 'to_issue', `Issue ${code} raised on the work stretch`, true);
    }, 'act');
    return { ok: true, issue: code };
  });
}
