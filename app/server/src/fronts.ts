/**
 * Before digging (Draft 11: FR-001, F-01, F-05, F-06).
 * A work front is a group of work stretches in one ward that is opened together. Before it is dug it needs:
 *   baseline survey (field staff record it, the Site Engineer — AEE or DEE — accepts it),
 *   the utility clearance of its ward and package (Site Engineer records it, the PIU reviews it),
 *   the pre-start card (the contractor fills it in, the Site Engineer submits it, the PIU approves it).
 * Nobody accepts or decides a record they filled in or submitted. A new version replaces the one in force only when it is
 * accepted itself. Changing the stretches, the planned start or the package of a front replaces its approved card.
 * Digging without an approved card is not blocked: it is shown on the stretch and on the fronts page.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  addDays, addWorkingDays, baselineMissing, BASELINE_LEAD_DAYS, cardMissing, CARD_DECIDE_DAYS, CARD_REMIND_DAYS, CARD_UNUSED_DAYS, clearanceMissing, indiaDate, needsMonsoon,
  RECORD_LABEL, type BaselineData, type CardCtx, type CardData, type ClearanceData, type FrontRecordKind, type FrontRecordStatus, type FrontStretch, type Missing, type PhotoPlaces,
} from 'shared';
import { audit, HttpError, type SessionUser } from './auth.ts';
import type { Db } from './db.ts';
import { checkFiles, gpsSchema } from './files.ts';
import { distanceToLine, inArea, iso, loadStretch, type Q } from './works.ts';
import { cardCame, raiseOnce } from './issues.ts';
import { has } from './perms.ts';
import { cur } from './ulbctx.ts';
const U = () => Number(cur());

const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : '');
const dayOf = (v: unknown) => indiaDate(new Date(v as string));
const dmy = (d: string) => d.split('-').reverse().join('-');

interface FrontRow { id: number; name: string; package_id: number; ward: number; planned_start: string; status: 'planned' | 'paused' | 'cancelled'; ask: { to: 'paused' | 'cancelled'; reason: string; by: string; at: string } | null; note: string; created_by: string; created_at: string }
interface Line extends FrontStretch { front_id: number; ward: number; admin_zone: string; length_m: number; work_stage: number }
interface Rec {
  id: number; kind: FrontRecordKind; front_id: number | null; ward: number; package_id: number; version: number; status: FrontRecordStatus; data: BaselineData & CardData & ClearanceData;
  stretches: string[]; planned_start: string; gps: { lat: number; lon: number } | null; authors: string[]; created_by: string; created_at: string; updated_at: string;
  submitted_by: string | null; submitted_at: string | null; decided_by: string | null; decided_at: string | null; reason: string; superseded_at: string | null;
  created_name: string; submitted_name: string | null; decided_name: string | null; author_role: string;
}
interface Cut { code: string; day: string; by_name: string | null; road_name: string; ward: number }
interface Site { id: number; name: string; location: string; approval_ref: string; active: boolean }
export interface Book { fronts: FrontRow[]; lines: Map<number, Line[]>; recs: Rec[]; sites: Site[]; packages: { id: number; code: string; name: string }[]; cuts: Map<string, Cut>; today: string }

const frontOf = (r: Record<string, unknown>) => ({ ...r, id: Number(r.id), package_id: Number(r.package_id), ward: Number(r.ward), planned_start: day(r.planned_start), created_at: iso(r.created_at) }) as FrontRow;

/** Everything about the fronts of this ULB. */
export async function book(q: Q): Promise<Book> {
  const fronts = (await q<Record<string, unknown>>(`SELECT id, name, package_id, ward, planned_start, status, ask, note, created_by, created_at FROM work_fronts WHERE ulb_id = ${U()} ORDER BY planned_start, id`)).map(frontOf);
  const lines = new Map<number, Line[]>();
  if (fronts.length) for (const r of await q<Line>(`SELECT f.front_id, s.code, s.road_name, s.max_depth_m, s.ward, s.admin_zone, s.length_m, COALESCE(s.work_stage, 0) AS work_stage
    FROM front_stretches f JOIN stretches s ON s.code = f.stretch_code AND s.deleted_at IS NULL AND NOT s.hidden WHERE f.ulb_id = ${U()} AND f.removed_at IS NULL ORDER BY s.code`)) {
    const l = { ...r, front_id: Number(r.front_id), ward: Number(r.ward), length_m: Number(r.length_m), work_stage: Number(r.work_stage), max_depth_m: r.max_depth_m === null ? null : Number(r.max_depth_m) };
    lines.set(l.front_id, [...(lines.get(l.front_id) ?? []), l]);
  }
  const recs = (await q<Record<string, unknown>>(`SELECT r.*, c.name AS created_name, COALESCE(c.role_key, c.role) AS author_role, s.name AS submitted_name, d.name AS decided_name FROM front_records r
    JOIN users c ON c.id = r.created_by LEFT JOIN users s ON s.id = r.submitted_by LEFT JOIN users d ON d.id = r.decided_by WHERE r.ulb_id = ${U()} ORDER BY r.version DESC, r.id DESC`))
    .map((r) => ({ ...r, id: Number(r.id), front_id: r.front_id === null ? null : Number(r.front_id), ward: Number(r.ward), package_id: Number(r.package_id), version: Number(r.version), planned_start: day(r.planned_start),
      created_at: iso(r.created_at), updated_at: iso(r.updated_at), submitted_at: iso(r.submitted_at), decided_at: iso(r.decided_at), superseded_at: iso(r.superseded_at) }) as unknown as Rec);
  const sites = await q<Site>(`SELECT id, name, location, approval_ref, active FROM designated_sites WHERE ulb_id = ${U()} ORDER BY active DESC, name`);
  const packages = await q<Book['packages'][number]>(`SELECT id, code, name FROM project_packages WHERE ulb_id = ${U()} ORDER BY sort, code`);
  const cuts = new Map<string, Cut>();
  // only stretches opened after the first front was made: older work never had a card to ask for
  if (fronts.length) for (const c of await q<{ stretch_code: string; at: unknown; on_date: unknown; by_name: string | null; road_name: string; ward: number }>(
    `SELECT DISTINCT ON (m.stretch_code) m.stretch_code, m.at, m.on_date, u.name AS by_name, s.road_name, s.ward FROM stage_moves m
     JOIN stretches s ON s.code = m.stretch_code AND s.ulb_id = ${U()} AND s.deleted_at IS NULL AND NOT s.hidden AND s.work_stage >= 1 LEFT JOIN users u ON u.id = m.by_user
     WHERE m.ulb_id = ${U()} AND m.to_no >= 1 AND COALESCE(m.from_no, 0) < 1 AND m.at >= (SELECT min(created_at) FROM work_fronts WHERE ulb_id = ${U()})
     ORDER BY m.stretch_code, m.at DESC, m.id DESC`)) cuts.set(c.stretch_code, { code: c.stretch_code, day: day(c.on_date) || dayOf(c.at), by_name: c.by_name, road_name: c.road_name, ward: Number(c.ward) });
  return { fronts, lines, recs, sites: sites.map((s) => ({ ...s, id: Number(s.id) })), packages: packages.map((p) => ({ ...p, id: Number(p.id) })), cuts, today: indiaDate() };
}

const of = (b: Book, front: number, kind: FrontRecordKind) => b.recs.filter((r) => r.front_id === front && r.kind === kind);
const isOpen = (r: Rec) => r.status === 'draft' || r.status === 'submitted' || r.status === 'returned';
const approvedOnce = (r: Rec) => r.kind === 'card' && (r.status === 'accepted' || r.status === 'superseded');
/** The day a stretch of the card was first dug under it, within the time the card is good for. */
const usedOn = (b: Book, r: Rec) => r.stretches.map((c) => b.cuts.get(c)?.day).filter((d): d is string => !!d && d >= dayOf(r.decided_at) && d <= addDays(r.planned_start, CARD_UNUSED_DAYS)).sort()[0];
const unusedTooLong = (b: Book, r: Rec) => !usedOn(b, r) && (r.superseded_at ? dayOf(r.superseded_at) : b.today) > addDays(r.planned_start, CARD_UNUSED_DAYS);
/** Was this stretch covered by an approved card on that day? */
const coveredOn = (b: Book, code: string, d: string) => b.recs.some((r) => approvedOnce(r) && r.stretches.includes(code) && dayOf(r.decided_at) <= d && (!r.superseded_at || dayOf(r.superseded_at) >= d)
  && (d <= addDays(r.planned_start, CARD_UNUSED_DAYS) || !!usedOn(b, r)));
const packageName = (b: Book, id: number) => { const p = b.packages.find((x) => x.id === id); return p ? `${p.code} · ${p.name}` : ''; };
const clearanceOf = (b: Book, ward: number, pkg: number) => b.recs.filter((r) => r.kind === 'clearance' && r.ward === ward && r.package_id === pkg);

function cardCtx(b: Book, f: FrontRow): CardCtx {
  const base = of(b, f.id, 'baseline').find((r) => r.status === 'accepted');
  const last = of(b, f.id, 'card').find(approvedOnce);
  return {
    planned_start: f.planned_start, baseline: base?.data ?? null, baseline_gaps: base ? baselineMissing(base.data, { stretches: b.lines.get(f.id) ?? [] }) : [],
    clearance: clearanceOf(b, f.ward, f.package_id).some((r) => r.status === 'accepted'), ward: f.ward, package_name: packageName(b, f.package_id),
    sites: b.sites.filter((s) => s.active).map((s) => s.id), old_notice: last && unusedTooLong(b, last) ? last.data.notice_at : undefined,
  };
}

const areaOf = (b: Book, f: FrontRow) => ({ ward: f.ward, admin_zone: b.lines.get(f.id)?.[0]?.admin_zone ?? '' });
function summary(b: Book, f: FrontRow, u: SessionUser) {
  const stretches = b.lines.get(f.id) ?? [];
  const area = inArea(u, areaOf(b, f)), live = f.status === 'planned' && area;
  const pick = (kind: 'baseline' | 'card') => { const all = of(b, f.id, kind); return { now: all.find((r) => r.status === 'accepted'), open: all.find(isOpen) }; };
  const base = pick('baseline'), card = pick('card'), clr = clearanceOf(b, f.ward, f.package_id);
  const used = card.now ? usedOn(b, card.now) ?? null : null;
  const mayDecide = (r: Rec | undefined, a: 'front.submit' | 'front.decide') => !!r && r.status === 'submitted' && area && has(u, a) && !r.authors.includes(u.id);
  return {
    ...f, package_name: packageName(b, f.package_id), stretches: stretches.map((s) => ({ code: s.code, road_name: s.road_name, length_m: s.length_m, max_depth_m: s.max_depth_m, work_stage: s.work_stage })),
    length_m: stretches.reduce((a, s) => a + s.length_m, 0),
    baseline: { now: !!base.now, gaps: cardCtx(b, f).baseline_gaps!.length > 0, open: base.open?.status ?? null },
    clearance: clr.some((r) => r.status === 'accepted') ? 'accepted' : clr.find(isOpen)?.status ?? null,
    card: { now: !!card.now, expired: !!card.now && unusedTooLong(b, card.now), open: card.open?.status ?? null, valid_until: card.now && !used ? addDays(card.now.planned_start, CARD_UNUSED_DAYS) : null, used },
    can: {
      edit: live && has(u, 'front.record'), baseline: live && has(u, 'front.record') && base.open?.status !== 'submitted', card: live && (has(u, 'front.record') || has(u, 'front.submit')) && card.open?.status !== 'submitted',
      card_submit: live && has(u, 'front.submit'), baseline_decide: f.status !== 'cancelled' && mayDecide(base.open, 'front.submit'), card_decide: f.status === 'planned' && mayDecide(card.open, 'front.decide'),
      ask: area && f.status !== 'cancelled' && !f.ask && has(u, 'front.submit'), ask_decide: !!f.ask && area && has(u, 'front.decide') && f.ask.by !== u.id,
    },
  };
}

function uncarded(b: Book) {
  const at = new Map<string, FrontRow>();
  for (const f of b.fronts) for (const l of b.lines.get(f.id) ?? []) at.set(l.code, f);
  return [...b.cuts.values()].filter((c) => !coveredOn(b, c.code, c.day))
    .map((c) => ({ ...c, front_id: at.get(c.code)?.id ?? null, front_name: at.get(c.code)?.name ?? null, /** a card covers it now, but it came after the digging */ later: coveredOn(b, c.code, b.today) }))
    .sort((x, y) => Number(x.later) - Number(y.later) || y.day.localeCompare(x.day));
}

const zoneOf = async (q: Q, ward: number) => (await q<{ admin_zone: string }>(`SELECT admin_zone FROM stretches WHERE ulb_id = ${U()} AND ward = $1 AND deleted_at IS NULL ORDER BY code LIMIT 1`, [ward]))[0]?.admin_zone ?? '';

/** A stretch is recorded as dug: when no approved card covers it, one issue is raised. Digging itself is never stopped. */
export async function raiseUncarded(t: Q, by: string, code: string) {
  const b = await book(t), c = uncarded(b).find((x) => x.code === code && !x.later);
  if (c) await raiseOnce(t, await loadStretch(t, code), { origin: 'card', ref: code, kind: 'no_card', title: 'Road cut without an approved pre-start card', remark: `Dug from ${dmy(c.day)}. ${c.front_name ? `Work front: ${c.front_name}` : 'It is in no work front'}`, front_id: c.front_id, by, note: 'Recorded as dug, with no approved pre-start card' });
}

/** My tasks: what waits for this person before digging. */
export async function frontTasks(q: Q, u: SessionUser) {
  type T = { kind: string; tone: 'bad' | 'due' | 'wait'; title: string; detail: string; due: string | null; since?: string | null; link: Record<string, string> };
  const out: T[] = [];
  const record = has(u, 'front.record'), submit = has(u, 'front.submit'), decide = has(u, 'front.decide');
  if (!record && !submit && !decide) return out;
  const b = await book(q);
  const myRole = (u as { role_key?: string | null }).role_key ?? u.role;
  const mine = (r: Rec) => r.authors.includes(u.id) || r.author_role === myRole;
  const add = (tone: T['tone'], title: string, detail: string, link: Record<string, string>, due: string | null = null, since: string | null = null) => out.push({ kind: 'front', tone, title, detail, due, since, link: { type: 'front', ...link } });
  for (const f of b.fronts) {
    if (f.status === 'cancelled' || !inArea(u, areaOf(b, f))) continue;
    const link = { id: String(f.id) }, base = of(b, f.id, 'baseline'), card = of(b, f.id, 'card');
    if (f.ask && decide && f.ask.by !== u.id) add('wait', `Confirm: ${f.ask.to === 'paused' ? 'pause' : 'cancel'} ${f.name}`, f.ask.reason, link, null, f.ask.at);
    if (f.status !== 'planned') continue;
    const bo = base.find(isOpen), co = card.find(isOpen);
    if (bo?.status === 'submitted' && submit && !bo.authors.includes(u.id)) add('wait', `Baseline survey to accept: ${f.name}`, `Ward ${f.ward} · sent by ${bo.submitted_name}`, { ...link, open: 'baseline' }, null, bo.submitted_at);
    if (co?.status === 'submitted' && decide && !co.authors.includes(u.id)) {
      const sent = dayOf(co.submitted_at), due = addWorkingDays(sent, CARD_DECIDE_DAYS), late = b.today > due;
      add(late ? 'bad' : 'wait', `Pre-start card to decide: ${f.name}`,
        late ? `Late: more than ${CARD_DECIDE_DAYS} working days since it was sent` : b.today >= addWorkingDays(sent, CARD_REMIND_DAYS) ? `Reminder: sent ${CARD_REMIND_DAYS} working days ago or more` : `Ward ${f.ward} · work planned from ${dmy(f.planned_start)}`,
        { ...link, open: 'card' }, due, co.submitted_at);
    }
    for (const r of [bo, co]) if (r?.status === 'returned' && mine(r) && (record || submit)) add('bad', `${RECORD_LABEL[r.kind]} returned: ${f.name}`, r.reason, { ...link, open: r.kind });
    // a card filled in by someone who cannot submit it: the Site Engineer sends it
    if (co?.status === 'draft' && submit && !cardMissing(co.data, cardCtx(b, f)).some((m) => m.own)) add('due', `Pre-start card ready to submit: ${f.name}`, `Filled in by ${co.created_name}. Check it and send it to the PIU.`, { ...link, open: 'card' });
    if (!base.some((r) => r.status === 'accepted') && (!bo || bo.status === 'draft') && record && !decide && b.today >= addDays(f.planned_start, -BASELINE_LEAD_DAYS))
      add(b.today > f.planned_start ? 'bad' : 'due', `Baseline survey missing: ${f.name}`, `Work is planned from ${dmy(f.planned_start)}. The survey is needed before any digging.`, { ...link, open: 'baseline' }, f.planned_start);
    const now = card.find((r) => r.status === 'accepted');
    if (now && !co && unusedTooLong(b, now) && record && !decide) add('bad', `Fresh notice needed: ${f.name}`, `The approved card was not used within ${CARD_UNUSED_DAYS} days of the planned start. Set a new date, give a new notice and fill in a new card.`, link);
  }
  for (const r of b.recs) {
    if (r.kind !== 'clearance' || (r.status !== 'submitted' && r.status !== 'returned') || !inArea(u, { ward: r.ward, admin_zone: await zoneOf(q, r.ward) })) continue;
    const link = { clearance: String(r.id) };
    if (r.status === 'submitted' && decide && !r.authors.includes(u.id)) add('wait', `Utility clearance to review: ward ${r.ward}`, `${packageName(b, r.package_id) || 'No package'} · sent by ${r.submitted_name}`, link, null, r.submitted_at);
    if (r.status === 'returned' && mine(r) && submit) add('bad', `Ward utility clearance returned: ward ${r.ward}`, r.reason, link);
  }
  return out;
}

// ---------- what the forms send ----------
const realDate = z.string().regex(/^\d{4}-\d\d-\d\d$/, 'Give a date.').refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d), 'Give a real date.');
const optDate = z.union([z.literal(''), realDate]).optional();
const optMoment = z.union([z.literal(''), z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/).refine((v) => !Number.isNaN(Date.parse(`${v}:00Z`)))]).optional();
const s = (max: number) => z.string().trim().max(max).optional();
const count = z.number().int().min(0).max(100000).nullable().optional();
const photos = z.array(z.object({ id: z.string().uuid(), name: z.string().trim().max(200), kind: z.literal('photo') })).max(40).optional();
const files = z.array(z.object({ id: z.string().uuid(), name: z.string().trim().max(200), kind: z.enum(['photo', 'document']) })).max(20).optional();
const keys = z.array(z.string().max(20)).max(10).optional();
const baselineData = z.object({
  surveyed_on: optDate, roads: z.array(z.object({ name: s(200), stretches: z.array(z.string().max(40)).max(200).optional(), surface: s(20), width_m: z.number().min(0).max(1000).nullable().optional(), condition: s(20), photos })).max(60).optional(),
  drains: s(20), culvert_count: count, tree_count: count, utilities_seen: keys, video: files, buildings_surveyed: s(10), building_cracks: s(3000), building_photos: photos, note: s(3000),
});
const clearanceData = z.object({ survey_on: optDate, participants: keys, nocs: z.array(z.object({ owner: s(20), ref: s(200), date: optDate, conditions: s(2000), files })).max(10).optional(), map_files: files, note: s(3000) });
const cardData = z.object({
  start_time: z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d)?$/).optional(), road_class: s(20), road_owner: s(20), flood_prone: s(10), tmp_type: s(20), tmp_files: files, police_ref: s(200), police_date: optDate, police_files: files, diversion_route: s(2000),
  owner_ref: s(200), owner_date: optDate, owner_files: files, crossings: count, trial_pits_count: count, trial_photos: photos, utility_notice_at: optMoment, utilities_marked: s(10), trees_marked: s(10), overhead_marked: s(10),
  shifting_needed: s(10), shifting_done: s(10), notice_at: optMoment, notice_methods: keys, notice_languages: keys, notice_photos: photos, board_photos: photos, shops_count: count, shops_arrangement: s(2000),
  trees_status: s(20), trees_ref: s(200), site_ids: z.array(z.number().int()).max(20).optional(), buffer_status: s(20), buffer_ref: s(200), facilities: s(10), facilities_list: s(2000), access_plan: s(2000), note: s(3000),
});
const frontBody = z.object({ name: z.string().trim().min(3, 'Give the front a name.').max(120), package_id: z.number().int().min(0).default(0), planned_start: realDate, stretches: z.array(z.string().max(40)).min(1, 'Choose at least one work stretch.').max(100), note: z.string().trim().max(2000).default('') });
const saveBody = z.object({ data: z.unknown(), gps: gpsSchema, submit: z.boolean().default(false) });
const decideBody = z.object({ decision: z.enum(['accept', 'return']), note: z.string().trim().max(2000).default(''), monsoon_ok: z.boolean().default(false) });
const askBody = z.object({ to: z.enum(['paused', 'cancelled', 'planned']), reason: z.string().trim().min(5, 'Give the reason.').max(1000) });
const siteBody = z.object({ id: z.number().int().positive().optional(), name: z.string().trim().min(3, 'Give the site a name.').max(200), location: z.string().trim().max(500).default(''), approval_ref: z.string().trim().min(2, 'Give the reference of its approval.').max(200), active: z.boolean().default(true) });

export function registerFronts(app: FastifyInstance, db: Db) {
  const q: Q = db.query.bind(db);
  const parse = <T>(sc: z.ZodType<T>, v: unknown): T => {
    const r = sc.safeParse(v);
    if (r.success) return r.data;
    const i = r.error.issues[0];
    throw new HttpError(400, i?.message && !/^(Invalid|Expected|Too|String|Required|Number)/.test(i.message) ? i.message : `Check the field "${i?.path.join('.') || 'input'}".`);
  };
  const num = (v: string) => { const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > 2147483647) throw new HttpError(404, 'Not found.'); return n; };
  const event = async (t: Q, u: SessionUser, front: number | null, record: number | null, kind: string, note = '') => {
    await t(`INSERT INTO front_events (ulb_id, front_id, record_id, kind, note, by_user) VALUES (${U()},$1,$2,$3,$4,$5)`, [front, record, kind, note, u.id]);
  };
  const lockFront = async (t: Q, id: number) => {
    if (!(await t(`SELECT id FROM work_fronts WHERE id = $1 AND ulb_id = ${U()} FOR UPDATE`, [id])).length) throw new HttpError(404, 'Work front not found.');
    const b = await book(t);
    return { b, f: b.fronts.find((x) => x.id === id)! };
  };
  /** One at a time: clearances of a ward have no front to lock. */
  const lockClearances = (t: Q) => t(`SELECT id FROM ulbs WHERE id = ${U()} FOR UPDATE`);
  const need = (ok: boolean, msg: string) => { if (!ok) throw new HttpError(403, msg); };
  const refuse = (m: Missing[], lead: string) => { if (m.length) throw new HttpError(400, `${lead} ${m.slice(0, 3).map((x) => x.text).join(' ')}${m.length > 3 ? ` And ${m.length - 3} more.` : ''}`); };

  /** Where the photos of a baseline were taken, against the stretches of the front (null = no location in the photo). */
  const places = async (t: Q, d: BaselineData, codes: string[]): Promise<PhotoPlaces> => {
    const ids = (d.roads ?? []).flatMap((r) => (r.photos ?? []).map((p) => p.id));
    if (!ids.length || !codes.length) return {};
    const fs = await t<{ id: string; gps: { lat: number; lon: number } | null }>(`SELECT id, gps FROM files WHERE id = ANY($1::uuid[]) AND ulb_id = ${U()}`, [ids]);
    const geoms = await t<{ geom: { type: string; coordinates: unknown } }>(`SELECT geom FROM stretches WHERE code = ANY($1) AND ulb_id = ${U()}`, [codes]);
    return Object.fromEntries(fs.map((f) => [f.id, f.gps ? Math.min(...geoms.map((g) => distanceToLine(g.geom, f.gps!.lon, f.gps!.lat))) : null]));
  };
  const filesIn = (v: unknown, out: { id: string; kind: string }[] = []) => {
    if (Array.isArray(v)) v.forEach((x) => filesIn(x, out));
    else if (v && typeof v === 'object') { const o = v as { id?: string; kind?: string }; if (o.id && o.kind) out.push({ id: o.id, kind: o.kind }); else Object.values(v).forEach((x) => filesIn(x, out)); }
    return out;
  };
  const checkAll = async (d: unknown) => { const fs = filesIn(d); for (const k of ['photo', 'document'] as const) await checkFiles(db, fs.filter((f) => f.kind === k).map((f) => f.id), k); };

  const missingOf = async (t: Q, b: Book, r: { kind: FrontRecordKind; data: Rec['data'] }, f?: FrontRow): Promise<Missing[]> => {
    if (r.kind === 'clearance') return clearanceMissing(r.data);
    if (r.kind === 'card') return cardMissing(r.data, cardCtx(b, f!));
    const stretches = b.lines.get(f!.id) ?? [];
    return baselineMissing(r.data, { stretches, photos: await places(t, r.data, stretches.map((x) => x.code)) });
  };

  app.get('/api/fronts', async (req) => {
    const u = req.user!, b = await book(q);
    const zones = new Map((await q<{ ward: number; admin_zone: string }>(`SELECT DISTINCT ON (ward) ward, admin_zone FROM stretches WHERE ulb_id = ${U()} AND deleted_at IS NULL AND NOT hidden ORDER BY ward, code`)).map((x) => [Number(x.ward), x.admin_zone]));
    return {
      today: b.today, packages: b.packages, sites: b.sites, wards: [...zones].filter(([w, zn]) => inArea(u, { ward: w, admin_zone: zn })).map(([w]) => w).sort((a, c) => a - c),
      fronts: b.fronts.map((f) => summary(b, f, u)), uncarded: uncarded(b),
      clearances: b.recs.filter((r) => r.kind === 'clearance').map((r) => {
        const area = inArea(u, { ward: r.ward, admin_zone: zones.get(r.ward) ?? '' });
        return { ...r, package_name: packageName(b, r.package_id), can: { save: area && has(u, 'front.submit') && (r.status === 'draft' || r.status === 'returned'), decide: r.status === 'submitted' && area && has(u, 'front.decide') && !r.authors.includes(u.id) } };
      }),
      can: { create: has(u, 'front.record'), clearance: has(u, 'front.submit'), sites: has(u, 'front.submit') || has(u, 'front.decide') },
    };
  });

  /** The work stretches of a ward that can go into a front. */
  app.get<{ Querystring: { ward?: string } }>('/api/fronts/free-stretches', async (req) => ({
    stretches: (await q<Record<string, unknown>>(`SELECT s.code, s.road_name, s.length_m, s.max_depth_m, COALESCE(s.work_stage, 0) AS work_stage FROM stretches s WHERE s.ulb_id = ${U()} AND s.ward = $1 AND s.deleted_at IS NULL AND NOT s.hidden
      AND NOT EXISTS (SELECT 1 FROM front_stretches f WHERE f.stretch_code = s.code AND f.removed_at IS NULL) ORDER BY s.code LIMIT 500`, [num(req.query.ward ?? '')]))
      .map((r) => ({ ...r, length_m: Number(r.length_m), max_depth_m: r.max_depth_m === null ? null : Number(r.max_depth_m), work_stage: Number(r.work_stage) })),
  }));

  app.get<{ Params: { id: string } }>('/api/fronts/:id', async (req) => {
    const u = req.user!, id = num(req.params.id), b = await book(q), f = b.fronts.find((x) => x.id === id);
    if (!f) throw new HttpError(404, 'Work front not found.');
    const recs = [...of(b, id, 'baseline'), ...of(b, id, 'card')];
    const stretches = b.lines.get(id) ?? [];
    const ph: PhotoPlaces = {};
    for (const r of recs) if (r.kind === 'baseline' && (isOpen(r) || r.status === 'accepted')) Object.assign(ph, await places(q, r.data, stretches.map((x) => x.code)));
    const events = await q<Record<string, unknown>>(`SELECT e.id, e.kind, e.note, e.at, e.record_id, u.name AS by_name, r.kind AS record_kind, r.version FROM front_events e JOIN users u ON u.id = e.by_user LEFT JOIN front_records r ON r.id = e.record_id
      WHERE e.front_id = $1 AND e.ulb_id = ${U()} ORDER BY e.at DESC, e.id DESC LIMIT 200`, [id]);
    const ctx = { ...cardCtx(b, f), stretches: stretches.map((x) => ({ code: x.code, road_name: x.road_name, max_depth_m: x.max_depth_m })), photos: ph };
    return {
      front: summary(b, f, u), ctx,
      records: recs.map((r) => ({ ...r, missing: !isOpen(r) ? [] : r.kind === 'card' ? cardMissing(r.data, ctx) : baselineMissing(r.data, ctx) })),
      clearance: clearanceOf(b, f.ward, f.package_id).find((r) => r.status === 'accepted') ?? null,
      events: events.map((e) => ({ ...e, id: Number(e.id), at: iso(e.at) })),
    };
  });

  /** Checks the stretches of a front: they exist, in one ward, in the person's area, and in no other live front. */
  const checkStretches = async (t: Q, u: SessionUser, codes: string[], front: number) => {
    const rows = await t<{ code: string; ward: number; admin_zone: string }>(`SELECT code, ward, admin_zone FROM stretches WHERE code = ANY($1) AND ulb_id = ${U()} AND deleted_at IS NULL AND NOT hidden ORDER BY code FOR UPDATE`, [codes]);
    const lost = codes.find((c) => !rows.some((r) => r.code === c));
    if (lost) throw new HttpError(400, `Work stretch ${lost} was not found.`);
    if (new Set(rows.map((r) => Number(r.ward))).size > 1) throw new HttpError(400, 'All stretches of a front must be in the same ward.');
    for (const r of rows) need(inArea(u, { ward: Number(r.ward), admin_zone: r.admin_zone }), `Work stretch ${r.code} is outside your area.`);
    const [other] = await t<{ stretch_code: string; name: string }>(`SELECT s.stretch_code, f.name FROM front_stretches s JOIN work_fronts f ON f.id = s.front_id WHERE s.stretch_code = ANY($1) AND s.removed_at IS NULL AND s.front_id <> $2 LIMIT 1`, [codes, front]);
    if (other) throw new HttpError(409, `Work stretch ${other.stretch_code} is already in the front “${other.name}”.`);
    return Number(rows[0].ward);
  };
  const checkPackage = async (t: Q, id: number) => { if (id && !(await t(`SELECT 1 FROM project_packages WHERE id = $1 AND ulb_id = ${U()}`, [id])).length) throw new HttpError(400, 'Package not found.'); };
  const supersede = (t: Q, front: number, kind: 'card' | 'baseline') =>
    t<{ id: string }>(`UPDATE front_records SET status = 'superseded', superseded_at = now(), updated_at = now() WHERE front_id = $1 AND kind = $2 AND status = 'accepted' AND ulb_id = ${U()} RETURNING id`, [front, kind]);

  app.post('/api/fronts', async (req) => {
    const u = req.user!, body = parse(frontBody, req.body), codes = [...new Set(body.stretches)];
    need(has(u, 'front.record'), 'You cannot create work fronts.');
    if (body.planned_start < indiaDate()) throw new HttpError(400, 'The planned start is in the past.');
    const id = await db.tx(async (t) => {
      const ward = await checkStretches(t, u, codes, 0);
      await checkPackage(t, body.package_id);
      const [r] = await t<{ id: number }>(`INSERT INTO work_fronts (ulb_id, name, package_id, ward, planned_start, note, created_by) VALUES (${U()},$1,$2,$3,$4,$5,$6) RETURNING id`, [body.name, body.package_id, ward, body.planned_start, body.note, u.id]);
      for (const c of codes) await t(`INSERT INTO front_stretches (ulb_id, front_id, stretch_code) VALUES (${U()},$1,$2)`, [r.id, c]);
      await event(t, u, Number(r.id), null, 'created', `${codes.length} work stretch${codes.length === 1 ? '' : 'es'}, planned start ${dmy(body.planned_start)}`);
      return Number(r.id);
    });
    await audit(db, u.id, 'front.created', { id, name: body.name, stretches: codes });
    return { id };
  });

  app.post<{ Params: { id: string } }>('/api/fronts/:id', async (req) => {
    const u = req.user!, id = num(req.params.id), body = parse(frontBody, req.body), codes = [...new Set(body.stretches)];
    const replaced = await db.tx(async (t) => {
      const { b, f } = await lockFront(t, id);
      need(has(u, 'front.record') && inArea(u, areaOf(b, f)), 'You cannot change this work front.');
      if (f.status !== 'planned') throw new HttpError(409, `This front is ${f.status}.`);
      const old = b.lines.get(id) ?? [];
      const ward = await checkStretches(t, u, codes, id);
      await checkPackage(t, body.package_id);
      const dropped = old.filter((l) => !codes.includes(l.code)), added = codes.filter((c) => !old.some((l) => l.code === c));
      const dug = dropped.find((l) => l.work_stage >= 1);
      if (dug) throw new HttpError(409, `Work stretch ${dug.code} is already being dug, so it stays in this front.`);
      const moved = body.planned_start !== f.planned_start;
      if (moved && body.planned_start < b.today) throw new HttpError(400, 'The planned start is in the past.');
      await t('UPDATE work_fronts SET name = $2, package_id = $3, ward = $4, planned_start = $5, note = $6, updated_at = now() WHERE id = $1', [id, body.name, body.package_id, ward, body.planned_start, body.note]);
      if (dropped.length) await t('UPDATE front_stretches SET removed_at = now() WHERE front_id = $1 AND stretch_code = ANY($2) AND removed_at IS NULL', [id, dropped.map((l) => l.code)]);
      for (const c of added) await t(`INSERT INTO front_stretches (ulb_id, front_id, stretch_code) VALUES (${U()},$1,$2)`, [id, c]);
      const what = [added.length && `added ${added.join(', ')}`, dropped.length && `removed ${dropped.map((l) => l.code).join(', ')}`, moved && `planned start ${dmy(f.planned_start)} → ${dmy(body.planned_start)}`, body.package_id !== f.package_id && 'package changed'].filter(Boolean).join('; ');
      await event(t, u, id, null, 'changed', what || 'name or note');
      if (!what) return false;
      // whoever has it to decide would be deciding something else now
      for (const r of await t<{ id: string }>(`UPDATE front_records SET status = 'draft', updated_at = now() WHERE front_id = $1 AND status = 'submitted' AND (kind = 'card' OR $2::boolean) RETURNING id`, [id, added.length + dropped.length > 0])) await event(t, u, id, Number(r.id), 'reopened', 'The front was changed');
      const gone = await supersede(t, id, 'card');
      for (const r of gone) await event(t, u, id, Number(r.id), 'superseded', 'The front was changed: a new card is needed');
      return gone.length > 0;
    });
    await audit(db, u.id, 'front.changed', { id, name: body.name, stretches: codes, planned_start: body.planned_start });
    return { id, card_replaced: replaced };
  });

  app.post<{ Params: { id: string } }>('/api/fronts/:id/state', async (req) => {
    const u = req.user!, id = num(req.params.id), body = parse(askBody, req.body);
    await db.tx(async (t) => {
      const { b, f } = await lockFront(t, id);
      need(has(u, 'front.submit') && inArea(u, areaOf(b, f)), 'You cannot pause or cancel this work front.');
      if (f.status === 'cancelled') throw new HttpError(409, 'This front is cancelled.');
      if (f.ask) throw new HttpError(409, 'A request is already waiting for the PIU.');
      if (body.to === f.status) throw new HttpError(409, `This front is already ${f.status}.`);
      if (body.to === 'planned') { await t(`UPDATE work_fronts SET status = 'planned', updated_at = now() WHERE id = $1`, [id]); return event(t, u, id, null, 'resumed', body.reason); }
      const dug = body.to === 'cancelled' && (b.lines.get(id) ?? []).find((l) => l.work_stage >= 1);
      if (dug) throw new HttpError(409, `Work stretch ${dug.code} is already being dug, so the front cannot be cancelled. Pause it instead.`);
      await t('UPDATE work_fronts SET ask = $2::jsonb, updated_at = now() WHERE id = $1', [id, JSON.stringify({ to: body.to, reason: body.reason, by: u.id, at: new Date().toISOString() })]);
      return event(t, u, id, null, body.to === 'paused' ? 'ask_pause' : 'ask_cancel', body.reason);
    });
    await audit(db, u.id, 'front.state_asked', { id, ...body });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/fronts/:id/state/decide', async (req) => {
    const u = req.user!, id = num(req.params.id), body = parse(decideBody, req.body);
    await db.tx(async (t) => {
      const { b, f } = await lockFront(t, id);
      need(has(u, 'front.decide') && inArea(u, areaOf(b, f)), 'You cannot decide this.');
      if (!f.ask) throw new HttpError(409, 'Nothing is waiting for a decision.');
      need(f.ask.by !== u.id, 'Another person must confirm your own request.');
      if (body.decision === 'return') {
        if (body.note.length < 5) throw new HttpError(400, 'Give the reason.');
        await t('UPDATE work_fronts SET ask = NULL, updated_at = now() WHERE id = $1', [id]);
        return event(t, u, id, null, 'ask_refused', body.note);
      }
      const dug = f.ask.to === 'cancelled' && (b.lines.get(id) ?? []).find((l) => l.work_stage >= 1);
      if (dug) throw new HttpError(409, `Work stretch ${dug.code} is already being dug, so the front cannot be cancelled.`);
      await t('UPDATE work_fronts SET status = $2, ask = NULL, updated_at = now() WHERE id = $1', [id, f.ask.to]);
      if (f.ask.to === 'cancelled') { await t('UPDATE front_stretches SET removed_at = now() WHERE front_id = $1 AND removed_at IS NULL', [id]); await supersede(t, id, 'card'); }
      return event(t, u, id, null, f.ask.to, body.note || f.ask.reason);
    });
    await audit(db, u.id, 'front.state_decided', { id, ...body });
    return { ok: true };
  });

  /** Saves (and submits) the open version of a record, or starts the next version. */
  const save = async (t: Q, u: SessionUser, b: Book, kind: FrontRecordKind, at: { front?: FrontRow; ward: number; package_id: number }, data: Rec['data'], gps: unknown, submit: boolean) => {
    const all = at.front ? of(b, at.front.id, kind) : clearanceOf(b, at.ward, at.package_id);
    const open = all.find(isOpen);
    if (open?.status === 'submitted') throw new HttpError(409, 'It has been sent and is waiting for a decision. It can be changed only if it is returned.');
    if (submit) refuse((await missingOf(t, b, { kind, data }, at.front)).filter((m) => m.own), 'It cannot be sent yet.');
    const codes = at.front ? (b.lines.get(at.front.id) ?? []).map((l) => l.code) : [];
    const id = open?.id ?? Number((await t<{ id: string }>(`INSERT INTO front_records (ulb_id, kind, front_id, ward, package_id, version, created_by) VALUES (${U()},$1,$2,$3,$4,$5,$6) RETURNING id`, [kind, at.front?.id ?? null, at.ward, at.package_id, (all[0]?.version ?? 0) + 1, u.id]))[0].id);
    const authors = [...new Set([...(open?.authors ?? []), u.id])];
    await t(`UPDATE front_records SET data = $2::jsonb, gps = COALESCE($3::jsonb, gps), authors = $4::jsonb, stretches = $5::jsonb, planned_start = $6, updated_at = now() WHERE id = $1`,
      [id, JSON.stringify(data), gps ? JSON.stringify(gps) : null, JSON.stringify(authors), JSON.stringify(codes), at.front?.planned_start ?? null]);
    if (submit) await t(`UPDATE front_records SET status = 'submitted', submitted_by = $2, submitted_at = now(), decided_by = NULL, decided_at = NULL, reason = '' WHERE id = $1`, [id, u.id]);
    // a returned card corrected by someone who cannot send it goes back to the Site Engineer's side
    const back = !submit && kind === 'card' && open?.status === 'returned' && !has(u, 'front.submit');
    if (back) { await t(`UPDATE front_records SET status = 'draft' WHERE id = $1`, [id]); await event(t, u, at.front!.id, id, 'corrected'); }
    if (submit || !open) await event(t, u, at.front?.id ?? null, id, submit ? 'submitted' : 'started');
    return { id, status: submit ? 'submitted' : back ? 'draft' : open?.status ?? 'draft' };
  };

  app.post<{ Params: { id: string; kind: string } }>('/api/fronts/:id/records/:kind', async (req) => {
    const u = req.user!, id = num(req.params.id), kind = req.params.kind, body = parse(saveBody, req.body);
    if (kind !== 'baseline' && kind !== 'card') throw new HttpError(404, 'Not found.');
    const data = (kind === 'baseline' ? parse(baselineData, body.data) : parse(cardData, body.data)) as Rec['data'];
    await checkAll(data);
    const r = await db.tx(async (t) => {
      const { b, f } = await lockFront(t, id);
      need(inArea(u, areaOf(b, f)) && (has(u, 'front.record') || (kind === 'card' && has(u, 'front.submit'))), `You cannot fill in the ${RECORD_LABEL[kind].toLowerCase()} of this front.`);
      if (kind === 'card' && body.submit) need(has(u, 'front.submit'), 'Save the card. The Site Engineer checks it and sends it to the PIU.');
      if (f.status !== 'planned') throw new HttpError(409, `This front is ${f.status}.`);
      return save(t, u, b, kind, { front: f, ward: f.ward, package_id: f.package_id }, data, body.gps, body.submit);
    });
    if (body.submit) await audit(db, u.id, `front.${kind}_submitted`, { front: id, record: r.id });
    return r;
  });

  app.post('/api/fronts/clearances', async (req) => {
    const u = req.user!;
    const body = parse(saveBody.extend({ ward: z.number().int().positive(), package_id: z.number().int().min(0).default(0) }), req.body);
    const data = parse(clearanceData, body.data) as Rec['data'];
    await checkAll(data);
    const r = await db.tx(async (t) => {
      await lockClearances(t);
      const zone = await zoneOf(t, body.ward);
      if (!zone) throw new HttpError(400, `Ward ${body.ward} has no work stretches.`);
      need(has(u, 'front.submit') && inArea(u, { ward: body.ward, admin_zone: zone }), 'You cannot record the utility clearance of this ward.');
      await checkPackage(t, body.package_id);
      return save(t, u, await book(t), 'clearance', { ward: body.ward, package_id: body.package_id }, data, body.gps, body.submit);
    });
    if (body.submit) await audit(db, u.id, 'front.clearance_submitted', { ward: body.ward, package_id: body.package_id, record: r.id });
    return r;
  });

  app.post<{ Params: { id: string } }>('/api/fronts/records/:id/decide', async (req) => {
    const u = req.user!, id = num(req.params.id), body = parse(decideBody, req.body);
    const done = await db.tx(async (t) => {
      const [x] = await t<{ front_id: number | null }>(`SELECT front_id FROM front_records WHERE id = $1 AND ulb_id = ${U()}`, [id]);
      if (!x) throw new HttpError(404, 'Record not found.');
      if (x.front_id) await lockFront(t, Number(x.front_id)); else await lockClearances(t);
      const b = await book(t), r = b.recs.find((y) => y.id === id)!, f = b.fronts.find((y) => y.id === r.front_id);
      const area = f ? areaOf(b, f) : { ward: r.ward, admin_zone: await zoneOf(t, r.ward) };
      need(has(u, r.kind === 'baseline' ? 'front.submit' : 'front.decide') && inArea(u, area), `You cannot decide this ${RECORD_LABEL[r.kind].toLowerCase()}.`);
      if (r.status !== 'submitted') throw new HttpError(409, 'It is not waiting for a decision.');
      need(!r.authors.includes(u.id), 'You filled in or sent this yourself. Another person must decide it.');
      if (f && (f.status === 'cancelled' || (r.kind === 'card' && f.status !== 'planned'))) throw new HttpError(409, `This front is ${f.status}.`);
      if (body.decision === 'return') {
        if (body.note.length < 5) throw new HttpError(400, 'Say what has to be put right.');
        await t(`UPDATE front_records SET status = 'returned', reason = $2, decided_by = $3, decided_at = now(), updated_at = now() WHERE id = $1`, [id, body.note, u.id]);
        await event(t, u, r.front_id, id, 'returned', body.note);
        return r;
      }
      refuse(await missingOf(t, b, r, f), r.kind === 'card' ? 'The card cannot be approved yet.' : 'It cannot be accepted yet.');
      const monsoon = r.kind === 'card' && needsMonsoon(r.data, f!.planned_start);
      if (monsoon && !body.monsoon_ok) throw new HttpError(400, 'Work is planned in the monsoon at a place that floods. Tick that you approve this, or return the card.');
      if (r.kind === 'card') await cardCame(t, r.stretches, u.id);
      if (f) await supersede(t, f.id, r.kind as 'card' | 'baseline');
      else await t(`UPDATE front_records SET status = 'superseded', superseded_at = now(), updated_at = now() WHERE kind = 'clearance' AND ulb_id = ${U()} AND ward = $1 AND package_id = $2 AND status = 'accepted'`, [r.ward, r.package_id]);
      await t(`UPDATE front_records SET status = 'accepted', reason = $2, decided_by = $3, decided_at = now(), updated_at = now(), data = data || $4::jsonb WHERE id = $1`, [id, body.note, u.id, JSON.stringify(monsoon ? { monsoon_approved: true } : {})]);
      await event(t, u, r.front_id, id, 'accepted', [body.note, monsoon && 'Work in the monsoon approved'].filter(Boolean).join(' · '));
      return r;
    });
    await audit(db, u.id, `front.${done.kind}_${body.decision === 'accept' ? 'accepted' : 'returned'}`, { front: done.front_id, ward: done.ward, record: id, note: body.note });
    return { ok: true };
  });

  app.post('/api/fronts/sites', async (req) => {
    const u = req.user!, body = parse(siteBody, req.body);
    need(has(u, 'front.submit') || has(u, 'front.decide'), 'You cannot change the designated waste sites.');
    const [r] = body.id
      ? await q<{ id: number }>(`UPDATE designated_sites SET name = $2, location = $3, approval_ref = $4, active = $5, updated_by = $6, updated_at = now() WHERE id = $1 AND ulb_id = ${U()} RETURNING id`, [body.id, body.name, body.location, body.approval_ref, body.active, u.id])
      : await q<{ id: number }>(`INSERT INTO designated_sites (ulb_id, name, location, approval_ref, active, updated_by) VALUES (${U()},$1,$2,$3,$4,$5) RETURNING id`, [body.name, body.location, body.approval_ref, body.active, u.id]);
    if (!r) throw new HttpError(404, 'Site not found.');
    await audit(db, u.id, 'front.site_saved', { ...body, id: Number(r.id) });
    return { id: Number(r.id) };
  });

  /** For the Work indicators tab: the front of a stretch, and whether it was dug without an approved card. */
  app.get<{ Params: { code: string } }>('/api/stretches/:code/front', async (req) => {
    const code = req.params.code, b = await book(q);
    const f = b.fronts.find((x) => (b.lines.get(x.id) ?? []).some((l) => l.code === code));
    const base = f && of(b, f.id, 'baseline').find((r) => r.status === 'accepted');
    const cut = uncarded(b).find((c) => c.code === code);
    const sm = f && summary(b, f, req.user!);
    return { front: sm ? { id: sm.id, name: sm.name, status: sm.status, planned_start: sm.planned_start, card: sm.card, baseline: sm.baseline } : null, surface: base?.data.roads?.find((r) => r.stretches?.includes(code))?.surface ?? null, uncarded: cut ? { day: cut.day, later: cut.later } : null };
  });
}
