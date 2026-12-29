/**
 * Issues (brief §6.9; rules in shared/issues.ts).
 *  - syncIssues(): run on every stretch refresh. Raises, re-counts and closes the status-raised and the
 *    compliance-raised issues of a stretch.
 *  - Issues raised since 030 (flow 2) have a time limit by kind. The contractor marks one fixed with a photo and the Site
 *    Engineer confirms it: it then counts as fixed at the time it was marked. Only the PIU gives more time or voids an issue.
 *  - Routes: list (+ CSV for Excel), one issue with its history, report, assign, resolve, re-open,
 *    permanent delete (Commissioner, with a reason kept in the admin log).
 * Permissions (docs/01 §7.4): report = staff of the area; resolve / re-open = AEE and above of the area;
 * assign = DEE and above of the area; delete = Commissioner.
 */
import { existsSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  DUE_DAYS, dueMoment, endOfDay, ESCALATE_COMM_DAYS, ESCALATE_PIU_DAYS, FINDINGS, hoursText, ISSUE_KINDS, REPORT_KINDS, ROLE_RANK, STATUS_KINDS, addDays, clearStatusFor, deriveStage, indiaDate, issueKind, issueOverdue,
  restoreStatusFor, statusChanges, statusIssueCounts, type ItemStatus, type Severity, type WorkStatus,
} from 'shared';
import { audit, HttpError, type SessionUser } from './auth.ts';
import type { Db } from './db.ts';
import { checkFiles, FILES_DIR, gpsSchema } from './files.ts';
import { nextNo } from './site.ts';
import { nearCity, wardAt } from './geo.ts';
import { can, card, codeOf, distanceToLine, inArea, loadStretch, midpoint, parse, refresh, sweep, type Q, type StretchRow } from './works.ts';
import { has, ulbOf } from './perms.ts';
import { cur, curPrefix } from './ulbctx.ts';
/** The current ULB as a plain number (safe to put straight into SQL). */
const U = () => Number(cur());

interface IssueRow {
  id: number; code: string; kind: string; source: string; item_key: string; stretch_code: string | null; count: number;
  severity: Severity; status: string; title: string; assignee: string | null; due_date: string | null;
  flow: number; due_at: unknown; origin: string; origin_ref: string; fixed_at: unknown; fixed_by: string | null; fix_photos: string[]; voided_at: unknown; finding: string;
}
/** SQL: is this issue past its limit? A fix that waits for the Site Engineer stops the clock. p = the parameter with today's date. */
export const LATE = (a: string, p: string) => `(${a}.status <> 'resolved' AND CASE WHEN ${a}.flow = 2 THEN coalesce(${a}.due_at < now(), false) AND ${a}.fixed_at IS NULL ELSE coalesce(${a}.due_date < ${p}::date, false) END)`;
const STATE = `CASE WHEN i.voided_at IS NOT NULL THEN 'voided' WHEN i.status = 'resolved' THEN 'resolved' WHEN i.fixed_at IS NOT NULL THEN 'fixed' ELSE i.status END`;

const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);
const dateStr = (d: unknown) => (d ? (d instanceof Date ? indiaDate(d) : String(d).slice(0, 10)) : null);

async function newCode(q: Q) {
  return `${curPrefix()}I-${String(await nextNo(q, 'issues', '^I-(\\d+)$')).padStart(4, '0')}`;
}

async function event(q: Q, issueId: number, by: string | null, action: string, note = '', photos: string[] = [], detail: Record<string, unknown> = {}) {
  await q('INSERT INTO issue_events (issue_id, by_user, action, note, photos, detail) VALUES ($1,$2,$3,$4,$5,$6)',
    [issueId, by, action, note, JSON.stringify(photos), JSON.stringify(detail)]);
}

async function createIssue(q: Q, st: StretchRow | null, f: { kind: string; source: string; item_key?: string; count: number; severity: Severity; title: string;
  remark?: string; photos?: string[]; lon?: number; lat?: number; by: string | null; note: string; ward?: number; admin_zone?: string;
  hours?: number | null; origin?: string; origin_ref?: string; front_id?: number | null; spot_note?: string }) {
  const [lon, lat] = f.lon !== undefined && f.lat !== undefined ? [f.lon, f.lat] : midpoint(st!.geom);
  const set = (await ulbOf(q)).settings, bySeverity = f.kind === 'compliance'; // that kind closes by itself and keeps its days by severity
  const hours = bySeverity ? null : f.hours !== undefined ? f.hours : f.kind in set.issue_due_hours ? set.issue_due_hours[f.kind] : 0;
  const dueAt = dueMoment(hours);
  const due = bySeverity ? addDays(indiaDate(), set.issue_due_days[f.severity] ?? DUE_DAYS[f.severity]) : dueAt ? indiaDate(dueAt) : null;
  const rows = await q<{ id: string }>(
    `INSERT INTO issues (code, kind, source, item_key, stretch_code, lon, lat, ward, admin_zone, package, count, severity, title, remark, photos, due_date, created_by,
       flow, due_at, due_hours, origin, origin_ref, front_id, spot_note, ulb_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,${U()}) RETURNING id`,
    [await newCode(q), f.kind, f.source, f.item_key ?? '', st?.code ?? null, lon, lat, st?.ward ?? f.ward, st?.admin_zone ?? f.admin_zone ?? '', st?.package ?? '', f.count, f.severity, f.title,
      f.remark ?? '', JSON.stringify(f.photos ?? []), due, f.source === 'manual' && !f.origin ? f.by : null,
      bySeverity ? 1 : 2, dueAt?.toISOString() ?? null, hours, f.origin ?? '', f.origin_ref ?? '', f.front_id ?? null, f.spot_note ?? ''],
  );
  const id = Number(rows[0].id);
  await event(q, id, f.by, 'opened', f.note, f.photos ?? [], { count: f.count });
  return id;
}

/**
 * An issue the app raises itself: a check item answered No, or a road cut without an approved card. While one is open for the
 * same thing no second one is made; it is noted on the first, and a fix that was waiting for confirmation is taken back.
 */
export async function raiseOnce(t: Q, st: StretchRow, f: { origin: 'check' | 'card'; ref: string; kind: string; title: string; remark: string; photos?: string[]; front_id: number | null; by: string; note: string }) {
  const [open] = await t<IssueRow>(`SELECT * FROM issues WHERE ulb_id = ${U()} AND origin = $1 AND origin_ref = $2 AND status <> 'resolved' FOR UPDATE`, [f.origin, f.ref]);
  if (open) {
    if (open.fixed_at) await t(`UPDATE issues SET fixed_at = NULL, fixed_by = NULL, fix_note = '', fix_photos = '[]'::jsonb, updated_at = now() WHERE id = $1`, [open.id]);
    await event(t, open.id, f.by, open.fixed_at ? 'fix_refused' : 'seen_again', `${f.note}${f.remark ? `: ${f.remark}` : ''}`);
    return { id: Number(open.id), code: open.code, fresh: false };
  }
  const id = await createIssue(t, st, { kind: f.kind, source: 'manual', count: 1, severity: issueKind(f.kind)!.severity, title: f.title, remark: f.remark, photos: f.photos, by: f.by, note: f.note, origin: f.origin, origin_ref: f.ref, front_id: f.front_id });
  await refresh(t, st.code, f.by);
  return { id, code: (await t<{ code: string }>('SELECT code FROM issues WHERE id = $1', [id]))[0].code, fresh: true };
}
/** The card of a stretch dug without one is approved now: the Site Engineer can close the issue. */
export async function cardCame(t: Q, stretches: string[], by: string) {
  for (const i of await t<IssueRow>(`UPDATE issues SET fixed_at = now(), fixed_by = $2, fix_note = 'Its pre-start card is approved now', updated_at = now()
    WHERE ulb_id = ${U()} AND origin = 'card' AND origin_ref = ANY($1) AND status <> 'resolved' AND fixed_at IS NULL RETURNING id`, [stretches, by])) await event(t, i.id, by, 'fixed', 'Its pre-start card is approved now');
}

/** Report an issue by hand (at a place, at the phone's GPS, or on a work stretch). Returns its code. Used by the issue form and by grievances. */
export async function reportIssue(t: Q, u: SessionUser, b: {
  stretch_code?: string; lon?: number; lat?: number; kind: string; remark: string; severity?: Severity; count: number; photos: string[]; gps?: { lon: number; lat: number } | null; spot_note?: string; blocks_drain?: boolean;
}) {
  const st = b.stretch_code ? await loadStretch(t, codeOf({ code: b.stretch_code })) : null;
  const k = issueKind(b.kind)!;
  let lon = b.lon, lat = b.lat;
  if (st && (lon === undefined || lat === undefined) && b.gps && distanceToLine(st.geom, b.gps.lon, b.gps.lat) <= 200) [lon, lat] = [b.gps.lon, b.gps.lat];
  if (!st && (lon === undefined || lat === undefined)) {
    if (!b.gps) throw new HttpError(400, 'Tap the place of the issue on the map, or turn on GPS.');
    [lon, lat] = [b.gps.lon, b.gps.lat];
  }
  if (lon !== undefined && lat !== undefined && !nearCity(lon, lat)) throw new HttpError(400, 'That place is outside the city area.');
  const w = st ? { ward: st.ward, admin_zone: st.admin_zone } : wardAt(lon!, lat!);
  if (!can(u, w).report_issue) throw new HttpError(403, 'You cannot report issues outside your area.');
  const id = await createIssue(t, st, {
    kind: k.key, source: 'manual', count: b.count, severity: b.severity ?? k.severity, title: k.label, remark: b.remark, photos: b.photos,
    lon, lat, by: u.id, note: b.remark, ward: w.ward, admin_zone: w.admin_zone, spot_note: b.spot_note,
    ...(b.kind === 'dumped_waste' && b.blocks_drain ? { hours: 0 } : {}), // SS-42: a drain it blocks is cleared the same day
  });
  if (st) await refresh(t, st.code, u.id);
  return (await t<{ code: string }>('SELECT code FROM issues WHERE id = $1', [id]))[0].code;
}

/** Bring the automatic issues of a stretch in line with its status and compliance. Returns its open-issue count. */
export async function syncIssues(q: Q, st: StretchRow, items: ItemStatus[], actor: string | null): Promise<number> {
  const open = await q<IssueRow>(`SELECT id, code, kind, source, item_key, count, severity, status FROM issues
                                  WHERE stretch_code = $1 AND status <> 'resolved' AND source <> 'manual'`, [st.code]);
  // status-raised: one per kind, with a count
  const counts = statusIssueCounts(st.status);
  for (const k of STATUS_KINDS) {
    const n = counts[k.key];
    const cur = open.find((i) => i.source === 'status' && i.kind === k.key);
    if (n > 0 && !cur) {
      await createIssue(q, st, { kind: k.key, source: 'status', count: n, severity: k.severity, title: k.label, by: actor, note: 'Raised from the status recorded on the stretch' });
    } else if (cur && n > 0 && n !== cur.count) {
      await q('UPDATE issues SET count = $2, updated_at = now() WHERE id = $1', [cur.id, n]);
      await event(q, cur.id, actor, 'count', '', [], { from: cur.count, to: n });
    } else if (cur && n === 0) {
      await q(`UPDATE issues SET status = 'resolved', resolved_at = now(), resolved_by = $2, resolution_note = $3, updated_at = now(), fixed_at = CASE WHEN flow = 2 THEN coalesce(fixed_at, now()) END WHERE id = $1`,
        [cur.id, actor, 'Cleared on the stretch status']);
      await event(q, cur.id, actor, 'auto_resolved', 'Cleared on the stretch status');
    }
  }
  // compliance-raised: a non-compliance, or a mandatory item overdue; closes when complied and verified
  for (const it of items) {
    const cur = open.find((i) => i.source === 'compliance' && i.item_key === it.item.key);
    const failing = it.units.filter((u) => u.state === 'not_complied' || (it.item.mandatory && u.state === 'overdue')).length;
    const remaining = it.units.filter((u) => !['verified', 'not_applicable'].includes(u.state)).length;
    if (!cur && it.applies && failing > 0) {
      const what = it.units.some((u) => u.state === 'not_complied') ? 'not complied' : 'overdue';
      await createIssue(q, st, { kind: 'compliance', source: 'compliance', item_key: it.item.key, count: failing, severity: it.item.severity,
        title: `Compliance not met: ${it.item.name}`, by: actor, note: `Item ${what}` });
    } else if (cur && (!it.applies || remaining === 0)) {
      await q(`UPDATE issues SET status = 'resolved', resolved_at = now(), resolved_by = $2, resolution_note = $3, updated_at = now() WHERE id = $1`,
        [cur.id, actor, it.applies ? 'Complied and verified' : 'Item no longer applies']);
      await event(q, cur.id, actor, 'auto_resolved', it.applies ? 'Complied and verified' : 'Item no longer applies');
    } else if (cur && remaining !== cur.count) {
      await q('UPDATE issues SET count = $2, updated_at = now() WHERE id = $1', [cur.id, remaining]);
      await event(q, cur.id, actor, 'count', '', [], { from: cur.count, to: remaining });
    }
  }
  // compliance issues of retired items close too
  for (const cur of open.filter((i) => i.source === 'compliance' && !items.some((it) => it.item.key === i.item_key))) {
    await q(`UPDATE issues SET status = 'resolved', resolved_at = now(), resolution_note = 'Item retired from the compliance list', updated_at = now() WHERE id = $1`, [cur.id]);
    await event(q, cur.id, actor, 'auto_resolved', 'Item retired from the compliance list');
  }
  const n = await q<{ n: string }>(`SELECT count(*) AS n FROM issues WHERE stretch_code = $1 AND status <> 'resolved'`, [st.code]);
  return Number(n[0].n);
}

const LIST_COLS = `i.id, i.code, i.kind, i.source, i.item_key, i.stretch_code, i.lon, i.lat, i.ward, i.admin_zone, i.package, i.count, i.severity,
  i.status, i.title, i.remark, i.photos, i.assignee, a.name AS assignee_name, i.due_date, i.created_at, c.name AS created_by_name, i.updated_at,
  i.resolved_at, r.name AS resolved_by_name, i.resolution_note, i.resolution_photos, i.flow, i.due_at, i.due_hours, i.origin, i.front_id, i.spot_note, i.finding, i.fixed_at, fx.name AS fixed_by_name, i.fix_note, i.fix_photos,
  i.voided_at, i.void_reason, i.extensions, ${STATE} AS state`;
const LIST_FROM = `issues i LEFT JOIN stretches hs ON hs.code = i.stretch_code LEFT JOIN users a ON a.id = i.assignee LEFT JOIN users c ON c.id = i.created_by LEFT JOIN users r ON r.id = i.resolved_by LEFT JOIN users fx ON fx.id = i.fixed_by`;

function shape(r: Record<string, unknown>): Record<string, unknown> & { overdue: boolean } {
  const due = dateStr(r.due_date), at = iso(r.due_at);
  return {
    ...r, id: Number(r.id), due_date: due, created_at: iso(r.created_at), updated_at: iso(r.updated_at), resolved_at: iso(r.resolved_at),
    kind_label: issueKind(r.kind as string)?.label ?? r.kind, due_at: at, fixed_at: iso(r.fixed_at), voided_at: iso(r.voided_at),
    overdue: Number(r.flow) === 2 ? r.status !== 'resolved' && !r.fixed_at && !!at && Date.parse(at) < Date.now() : issueOverdue(due, r.status as string),
    /** fixed in time: counted from when it was marked fixed, once confirmed */
    in_time: Number(r.flow) === 2 && r.state === 'resolved' && at ? Date.parse((iso(r.fixed_at) ?? iso(r.resolved_at))!) <= Date.parse(at) : null,
  };
}

export async function issuesForCard(q: Q, code: string) {
  const rows = await q<Record<string, unknown>>(
    `SELECT ${LIST_COLS} FROM ${LIST_FROM} WHERE i.stretch_code = $1
     ORDER BY (i.status = 'resolved'), i.created_at DESC LIMIT 50`, [code]);
  return rows.map(shape);
}

const listQuery = z.object({
  kind: z.string().max(40).optional(), source: z.enum(['status', 'compliance', 'manual']).optional(),
  zone: z.string().max(10).optional(), ward: z.coerce.number().int().optional(), package: z.string().max(40).optional(),
  severity: z.enum(['low', 'medium', 'high']).optional(), status: z.enum(['open', 'assigned', 'fixed', 'resolved', 'voided', 'active']).optional(),
  overdue: z.enum(['1', '7', '15']).optional(), due: z.enum(['soon']).optional(), extended: z.enum(['1']).optional(), assignee: z.enum(['me']).optional(), stretch: z.string().max(20).optional(), q: z.string().max(80).optional(),
  sort: z.enum(['code', 'kind', 'stretch_code', 'ward', 'admin_zone', 'count', 'severity', 'status', 'assignee_name', 'due_date', 'created_at', 'updated_at']).default('created_at'),
  dir: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(5000).default(100), offset: z.coerce.number().int().min(0).default(0),
  format: z.enum(['json', 'csv']).default('json'),
});

const SEV_ORDER = "CASE i.severity WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END";

function csvCell(v: unknown) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function registerIssues(app: FastifyInstance, db: Db) {
  const q: Q = db.query.bind(db);

  app.get('/api/issues', async (req, reply) => {
    await sweep(db);
    const f = parse(listQuery, req.query);
    const u = req.user!;
    const where: string[] = ['NOT coalesce(hs.hidden, false)', `i.ulb_id = ${U()}`];
    const params: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replaceAll('?', `$${params.length}`));
    };
    if (f.kind) add('i.kind = ?', f.kind);
    if (f.source) add('i.source = ?', f.source);
    if (f.zone) add('i.admin_zone = ?', f.zone);
    if (f.ward) add('i.ward = ?', f.ward);
    if (f.package) add('i.package = ?', f.package);
    if (f.severity) add('i.severity = ?', f.severity);
    if (f.status === 'active') where.push("i.status <> 'resolved'");
    else if (f.status) add(`${STATE} = ?`, f.status);
    if (f.overdue) add(LATE('i', '?'), indiaDate());
    if (f.overdue === '7' || f.overdue === '15') add('i.flow = 2 AND i.due_at < now() - make_interval(days => ?::int)', f.overdue);
    if (f.due) where.push(`i.status <> 'resolved' AND i.fixed_at IS NULL AND i.due_at BETWEEN now() AND now() + interval '24 hours'`);
    if (f.extended) where.push("i.extensions <> '[]'::jsonb");
    if (f.assignee === 'me') add('i.assignee = ?', u.id);
    if (f.stretch) add('i.stretch_code = ?', f.stretch);
    if (f.q) add('(i.code ILIKE ? OR i.title ILIKE ? OR i.remark ILIKE ? OR i.stretch_code ILIKE ?)', `%${f.q}%`);
    const order = f.sort === 'severity' ? SEV_ORDER : f.sort === 'assignee_name' ? 'a.name' : `i.${f.sort}`;
    const sql = `SELECT ${LIST_COLS}, count(*) OVER () AS total FROM ${LIST_FROM} WHERE ${where.join(' AND ')}
                 ORDER BY ${order} ${f.dir.toUpperCase()} NULLS LAST, i.id DESC LIMIT ${f.limit} OFFSET ${f.offset}`;
    const rows = (await q<Record<string, unknown>>(sql, params)).map(shape);
    if (f.format === 'csv') {
      const head = ['Issue', 'Kind', 'Title', 'Stretch', 'Ward', 'Zone', 'Package', 'Count', 'Severity', 'Status', 'Overdue', 'Assigned to', 'Due date',
        'Raised', 'Raised by', 'Remark', 'Resolved', 'Resolved by', 'Resolution note', 'Latitude', 'Longitude', 'Due at', 'Marked fixed', 'Fixed in time', 'Times given more time', 'Void reason'];
      const lines = rows.map((r) => [r.code, r.kind_label, r.title, r.stretch_code, r.ward, r.admin_zone, r.package, r.count, r.severity, r.state,
        r.overdue ? 'Yes' : 'No', r.assignee_name, r.due_date, r.created_at, r.created_by_name ?? 'System', r.remark, r.resolved_at, r.resolved_by_name,
        r.resolution_note, r.lat, r.lon, r.due_at, r.fixed_at, r.in_time === null ? '' : r.in_time ? 'Yes' : 'No', (r.extensions as unknown[]).length, r.void_reason].map(csvCell).join(','));
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="issues-${indiaDate()}.csv"`);
      return '﻿' + [head.join(','), ...lines].join('\r\n'); // BOM so Excel reads the text correctly
    }
    const counts = await q<{ status: string; severity: string; n: string; overdue: string }>(
      `SELECT ${STATE} AS status, i.severity, count(*) AS n, count(*) FILTER (WHERE ${LATE('i', '$1')}) AS overdue FROM issues i WHERE ulb_id = ${U()} AND (stretch_code IS NULL OR stretch_code IN (SELECT code FROM stretches WHERE NOT hidden)) GROUP BY 1, 2`, [indiaDate()]);
    return {
      total: rows.length ? Number(rows[0].total) : 0,
      rows: rows.map(({ total: _t, ...r }) => r),
      counts: counts.map((c) => ({ status: c.status, severity: c.severity, n: Number(c.n), overdue: Number(c.overdue) })),
    };
  });

  app.get('/api/users/assignable', async () => {
    const rows = await q<{ id: string; name: string; role: string; designation: string }>(
      `SELECT id, name, role, designation FROM users WHERE active AND role <> 'viewer' AND ulb_id = ${U()} ORDER BY name`);
    return { users: rows };
  });

  async function loadIssue(t: Q, code: string, lock = false) {
    if (!/^([A-Z][A-Z0-9]{1,9}-)?I-\d{4,7}$/.test(code)) throw new HttpError(404, 'Issue not found.');
    const rows = await t<IssueRow & { ward: number; admin_zone: string }>(`SELECT * FROM issues WHERE code = $1 AND ulb_id = ${U()} AND (stretch_code IS NULL OR stretch_code IN (SELECT code FROM stretches WHERE NOT hidden)) ${lock ? 'FOR UPDATE' : ''}`, [code]);
    if (!rows.length) throw new HttpError(404, 'Issue not found.');
    return rows[0];
  }
  const areaOf = (i: { ward: number; admin_zone: string }) => ({ ward: i.ward, admin_zone: i.admin_zone });

  app.get<{ Params: { code: string } }>('/api/issues/:code', async (req) => {
    const i = await loadIssue(q, req.params.code);
    const row = (await q<Record<string, unknown>>(`SELECT ${LIST_COLS} FROM ${LIST_FROM} WHERE i.id = $1`, [i.id]))[0];
    const events = await q<Record<string, unknown>>(
      `SELECT e.id, e.at, e.action, e.note, e.photos, e.detail, u.name AS by_name FROM issue_events e LEFT JOIN users u ON u.id = e.by_user
       WHERE e.issue_id = $1 ORDER BY e.at, e.id`, [i.id]);
    // building damage: the baseline survey of its front, to compare with
    const [base] = i.kind === 'building_damage' && i.stretch_code ? await q<{ id: string; version: number; data: Record<string, unknown> }>(
      `SELECT r.id, r.version, r.data FROM front_records r JOIN front_stretches s ON s.front_id = r.front_id AND s.removed_at IS NULL WHERE s.stretch_code = $1 AND r.kind = 'baseline' AND r.status = 'accepted' AND r.ulb_id = ${U()} LIMIT 1`, [i.stretch_code]) : [];
    return { issue: shape(row), events: events.map((e) => ({ ...e, id: Number(e.id), at: iso(e.at) })), can: { ...can(req.user!, areaOf(i)), ...acts(req.user!, i) },
      baseline: base ? { id: Number(base.id), cracks: base.data.building_cracks ?? '', photos: base.data.building_photos ?? [], surveyed_on: base.data.surveyed_on ?? '' } : null };
  });

  /** What this person may do with an issue that has a time limit. */
  const acts = (u: SessionUser, i: IssueRow & { ward: number; admin_zone: string }) => {
    const live = Number(i.flow) === 2 && i.status !== 'resolved' && inArea(u, areaOf(i)), own = i.fixed_by === u.id;
    const closes = has(u, i.origin === 'check' ? 'check.confirm' : 'issue.resolve');
    return {
      fix: live && !i.fixed_at && i.origin !== 'card' && (has(u, 'issue.fix') || i.assignee === u.id),
      confirm: live && !!i.fixed_at && !own && closes,
      close_direct: live && !i.fixed_at && i.origin !== 'check' && closes,
      extend: live && !i.fixed_at && !!i.due_at && has(u, 'issue.extend'),
      void: live && i.source === 'manual' && has(u, 'issue.void'),
      finding: live && i.kind === 'building_damage' && has(u, 'issue.resolve'),
    };
  };

  // ---- report (manual) ----
  // reported anywhere on the map (a point), or on a work stretch; any kind except "compliance not met" (raised by the app).
  // A report stands on its own: it does not change the work stretch's status counts.
  const reportBody = z.object({
    stretch_code: z.string().max(20).optional(), lon: z.number().min(-180).max(180).optional(), lat: z.number().min(-90).max(90).optional(),
    kind: z.enum(REPORT_KINDS.map((k) => k.key) as [string, ...string[]]), spot_note: z.string().trim().max(500).optional(), blocks_drain: z.boolean().optional(),
    remark: z.string().trim().min(3, 'Write a remark describing the issue.').max(2000), severity: z.enum(['low', 'medium', 'high']).optional(),
    count: z.number().int().min(1).max(10000).default(1), photos: z.array(z.string().uuid()).max(10).default([]), gps: gpsSchema,
  });
  app.post('/api/issues', async (req) => {
    const u = req.user!;
    const b = parse(reportBody, req.body);
    await checkFiles(db, b.photos, 'photo');
    const out = await db.tx((t) => reportIssue(t, u, b));
    return { ok: true, code: out };
  });

  // ---- assign ----
  const assignBody = z.object({ assignee: z.string().uuid().nullable(), due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), note: z.string().max(2000).default('') });
  app.post<{ Params: { code: string } }>('/api/issues/:code/assign', async (req) => {
    const u = req.user!;
    const b = parse(assignBody, req.body);
    await db.tx(async (t) => {
      const i = await loadIssue(t, req.params.code, true);
      if (!can(u, areaOf(i)).assign_issue) throw new HttpError(403, 'Only the DEE of the area or the Commissioner can assign issues.');
      if (i.status === 'resolved') throw new HttpError(400, 'This issue is resolved. Re-open it first.');
      let name = '';
      if (b.assignee) {
        const a = await t<{ name: string; role: string }>(`SELECT name, role FROM users WHERE id = $1 AND active AND ulb_id = ${U()}`, [b.assignee]);
        if (!a.length || a[0].role === 'viewer') throw new HttpError(400, 'Choose an active officer or field staff member.');
        name = a[0].name;
      }
      let due = b.due_date === undefined ? i.due_date : b.due_date, at = i.due_at;
      if (Number(i.flow) === 2) {
        due = dateStr(i.due_date);
        if (b.due_date && b.due_date !== due) {
          const next = endOfDay(b.due_date);
          if (i.due_at && next > new Date(i.due_at as string)) throw new HttpError(400, 'A later date gives the issue more time. Only the PIU Officer does that, under “Give more time”, with a reason.');
          [due, at] = [b.due_date, next.toISOString()];
        }
      }
      await t(`UPDATE issues SET assignee = $2, status = $3, due_date = $4, due_at = $5, updated_at = now() WHERE id = $1`,
        [i.id, b.assignee, b.assignee ? 'assigned' : 'open', due, at]);
      await event(t, i.id, u.id, 'assigned', b.note, [], { to: name || 'nobody', due_date: due });
    });
    return { ok: true };
  });

  // ---- resolve ----
  const resolveBody = z.object({ note: z.string().trim().min(3, 'Write a note on how it was resolved.').max(2000), photos: z.array(z.string().uuid()).max(10).default([]) });
  app.post<{ Params: { code: string } }>('/api/issues/:code/resolve', async (req) => {
    const u = req.user!;
    const b = parse(resolveBody, req.body);
    await checkFiles(db, b.photos, 'photo');
    await db.tx(async (t) => {
      const i = await loadIssue(t, req.params.code, true);
      if (!can(u, areaOf(i)).resolve_issue) throw new HttpError(403, 'Only the AEE or DEE of the area, or the Commissioner, can resolve issues.');
      if (i.status === 'resolved') throw new HttpError(400, 'This issue is already resolved.');
      if (i.source === 'compliance') throw new HttpError(400, 'A compliance issue closes by itself when the item is complied and verified. Record the compliance on the stretch.');
      if (Number(i.flow) === 2) {
        const a = acts(u, i);
        if (i.fixed_at && i.fixed_by === u.id && i.origin !== 'card') throw new HttpError(403, 'You marked it fixed yourself. Another person confirms the fix.');
        if (i.origin === 'check' && !has(u, 'check.confirm')) throw new HttpError(403, 'An issue from a site check is closed by the Site Engineer (AEE or DEE) of the area.');
        if (i.origin === 'check' && !i.fixed_at) throw new HttpError(400, 'The contractor first marks it fixed, with a photo. Then you confirm the fix.');
        if (!a.confirm && !a.close_direct && i.origin !== 'card') throw new HttpError(403, 'You cannot close this issue.');
        if (!i.fixed_at && !b.photos.length) throw new HttpError(400, 'Add a photo of the fix.');
        if (i.kind === 'building_damage' && !i.finding) throw new HttpError(400, 'First compare it with the baseline survey and record what you found.');
      }
      await t(`UPDATE issues SET status = 'resolved', resolved_at = now(), resolved_by = $2, resolution_note = $3, resolution_photos = $4, updated_at = now(),
        fixed_by = CASE WHEN flow = 2 AND fixed_at IS NULL THEN $2::uuid ELSE fixed_by END, fixed_at = CASE WHEN flow = 2 THEN coalesce(fixed_at, now()) END WHERE id = $1`,
        [i.id, u.id, b.note, JSON.stringify(b.photos.length ? b.photos : i.fix_photos)]);
      await event(t, i.id, u.id, i.fixed_at ? 'confirmed' : 'resolved', b.note, b.photos);
      if (i.source === 'status' && i.stretch_code) {
        // resolving clears the damage on the stretch (e.g. restored = broken)
        await changeStretchStatus(t, i.stretch_code, u.id, (s) => clearStatusFor(i.kind, s), `Issue ${i.code} resolved: ${b.note}`, b.photos);
      }
      if (i.stretch_code) await refresh(t, i.stretch_code, u.id);
    });
    return { ok: true };
  });

  // ---- re-open ----
  const reopenBody = z.object({ note: z.string().trim().min(3, 'Say why it is re-opened.').max(2000) });
  app.post<{ Params: { code: string } }>('/api/issues/:code/reopen', async (req) => {
    const u = req.user!;
    const b = parse(reopenBody, req.body);
    await db.tx(async (t) => {
      const i = await loadIssue(t, req.params.code, true);
      if (!can(u, areaOf(i)).resolve_issue) throw new HttpError(403, 'Only the AEE or DEE of the area, or the Commissioner, can re-open issues.');
      if (i.voided_at) throw new HttpError(400, 'This issue was voided. Report it again if it is still there.');
      if (i.status !== 'resolved' && i.fixed_at) { // the fix is not accepted: the clock runs on
        await t(`UPDATE issues SET fixed_at = NULL, fixed_by = NULL, fix_note = '', fix_photos = '[]'::jsonb, updated_at = now() WHERE id = $1`, [i.id]);
        await event(t, i.id, u.id, 'fix_refused', b.note);
        return;
      }
      if (i.status !== 'resolved') throw new HttpError(400, 'This issue is not resolved.');
      if (i.origin && (await t(`SELECT 1 FROM issues WHERE ulb_id = ${U()} AND origin = $1 AND origin_ref = $2 AND status <> 'resolved'`, [i.origin, i.origin_ref])).length) throw new HttpError(400, 'A newer issue is open for the same thing.');
      if (i.source === 'compliance') throw new HttpError(400, 'A compliance issue is raised again by itself if the item is not met. Record "not complied" on the stretch instead.');
      if (i.source === 'status' && i.stretch_code) {
        const other = await t('SELECT 1 FROM issues WHERE stretch_code = $1 AND kind = $2 AND status <> $3 AND id <> $4', [i.stretch_code, i.kind, 'resolved', i.id]);
        if (other.length) throw new HttpError(400, 'This damage already has an open issue on the stretch.');
      }
      await t(`UPDATE issues SET status = $2, resolved_at = NULL, resolved_by = NULL, resolution_note = '', updated_at = now(),
        fixed_at = NULL, fixed_by = NULL, fix_note = '', fix_photos = '[]'::jsonb WHERE id = $1`,
        [i.id, i.assignee ? 'assigned' : 'open']);
      await event(t, i.id, u.id, 'reopened', b.note);
      if (i.source === 'status' && i.stretch_code) {
        // re-opening brings the damage back on the stretch, so the next save does not close it again
        await changeStretchStatus(t, i.stretch_code, u.id, (s) => restoreStatusFor(i.kind, s, i.count), `Issue ${i.code} re-opened: ${b.note}`, []);
      }
      if (i.stretch_code) await refresh(t, i.stretch_code, u.id);
    });
    return { ok: true };
  });

  // ---- marked fixed by the contractor, with a photo; the Site Engineer confirms or refuses it ----
  app.post<{ Params: { code: string } }>('/api/issues/:code/fix', async (req) => {
    const u = req.user!, b = parse(z.object({ note: z.string().trim().min(3, 'Say what was done.').max(2000), photos: z.array(z.string().uuid()).min(1, 'Add a photo of the fix.').max(10) }), req.body);
    await checkFiles(db, b.photos, 'photo');
    await db.tx(async (t) => {
      const i = await loadIssue(t, req.params.code, true);
      if (i.status === 'resolved' || i.fixed_at) throw new HttpError(409, i.fixed_at ? 'It is already marked fixed.' : 'This issue is closed.');
      if (Number(i.flow) !== 2) throw new HttpError(400, 'This issue was raised before issues had time limits. The Site Engineer resolves it.');
      if (i.origin === 'card') throw new HttpError(400, 'This one is put right by an approved pre-start card.');
      if (!acts(u, i).fix) throw new HttpError(403, 'You cannot mark this issue as fixed.');
      await t(`UPDATE issues SET fixed_at = now(), fixed_by = $2, fix_note = $3, fix_photos = $4, updated_at = now() WHERE id = $1`, [i.id, u.id, b.note, JSON.stringify(b.photos)]);
      await event(t, i.id, u.id, 'fixed', b.note, b.photos);
    });
    return { ok: true };
  });

  // ---- more time (PIU) ----
  app.post<{ Params: { code: string } }>('/api/issues/:code/extend', async (req) => {
    const u = req.user!, b = parse(z.object({ due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)), 'Give a date.'), reason: z.string().trim().min(5, 'Give the reason for more time.').max(1000) }), req.body);
    const out = await db.tx(async (t) => {
      const i = await loadIssue(t, req.params.code, true);
      if (!acts(u, i).extend) throw new HttpError(403, 'Only the PIU Officer gives an open issue with a time limit more time.');
      const from = new Date(i.due_at as string), to = endOfDay(b.due_date);
      if (to <= from || to < new Date()) throw new HttpError(400, 'Choose a day after the present limit, and not in the past.');
      const x = { from: from.toISOString(), to: to.toISOString(), reason: b.reason, by: u.name, at: new Date().toISOString() };
      await t(`UPDATE issues SET due_at = $2, due_date = $3, extensions = extensions || $4::jsonb, updated_at = now() WHERE id = $1`, [i.id, x.to, b.due_date, JSON.stringify([x])]);
      await event(t, i.id, u.id, 'extended', b.reason, [], { from: x.from, to: x.to });
      return { code: i.code, ...x };
    });
    await audit(db, u.id, 'issue_extended', out);
    return { ok: true };
  });

  // ---- void a duplicate or a mistake (PIU): it stays listed ----
  app.post<{ Params: { code: string } }>('/api/issues/:code/void', async (req) => {
    const u = req.user!, b = parse(z.object({ reason: z.string().trim().min(5, 'Give the reason for voiding it.').max(1000) }), req.body);
    await db.tx(async (t) => {
      const i = await loadIssue(t, req.params.code, true);
      if (!has(u, 'issue.void') || !inArea(u, areaOf(i))) throw new HttpError(403, 'Only the PIU Officer voids an issue.');
      if (i.source !== 'manual') throw new HttpError(400, 'This issue follows the record of the work stretch. Correct the stretch, and it closes by itself.');
      if (!acts(u, i).void) throw new HttpError(400, 'Only an open issue with a time limit can be voided.');
      await t(`UPDATE issues SET status = 'resolved', resolved_at = now(), resolved_by = $2, resolution_note = $3, voided_at = now(), void_reason = $4, updated_at = now() WHERE id = $1`, [i.id, u.id, `Voided: ${b.reason}`, b.reason]);
      await event(t, i.id, u.id, 'voided', b.reason);
      if (i.stretch_code) await refresh(t, i.stretch_code, u.id);
    });
    await audit(db, u.id, 'issue_voided', { code: req.params.code, reason: b.reason });
    return { ok: true };
  });

  // ---- building damage compared with the baseline ----
  app.post<{ Params: { code: string } }>('/api/issues/:code/finding', async (req) => {
    const u = req.user!, b = parse(z.object({ finding: z.enum(Object.keys(FINDINGS) as [string, ...string[]]), note: z.string().trim().max(1000).default('') }), req.body);
    await db.tx(async (t) => {
      const i = await loadIssue(t, req.params.code, true);
      if (!acts(u, i).finding) throw new HttpError(403, 'The Site Engineer of the area records this for an open claim of building damage.');
      await t(`UPDATE issues SET finding = $2, updated_at = now(), baseline_id = (SELECT r.id FROM front_records r JOIN front_stretches s ON s.front_id = r.front_id AND s.removed_at IS NULL
        WHERE s.stretch_code = issues.stretch_code AND r.kind = 'baseline' AND r.status = 'accepted' AND r.ulb_id = ${U()} LIMIT 1) WHERE id = $1`, [i.id, b.finding]);
      await event(t, i.id, u.id, 'finding', b.note, [], { finding: b.finding });
    });
    return { ok: true };
  });

  // ---- permanent delete (Commissioner) ----
  const deleteBody = z.object({ codes: z.array(z.string()).min(1).max(500), reason: z.string().trim().min(5, 'Give the reason for deleting.').max(2000) });
  app.post('/api/issues/delete', async (req) => {
    const u = req.user!;
    if (!has(u, 'issue.delete')) throw new HttpError(403, 'Your role cannot delete issues.');
    const b = parse(deleteBody, req.body);
    const removedFiles: string[] = [];
    const deleted = await db.tx(async (t) => {
      const out: string[] = [];
      for (const code of b.codes) {
        const i = await loadIssue(t, code, true);
        const full = (await t<Record<string, unknown>>('SELECT * FROM issues WHERE id = $1', [i.id]))[0];
        const events = await t<{ photos: string[] }>('SELECT photos FROM issue_events WHERE issue_id = $1', [i.id]);
        if (i.source === 'status' && i.status !== 'resolved' && i.stretch_code) {
          await changeStretchStatus(t, i.stretch_code, u.id, (s) => clearStatusFor(i.kind, s), `Issue ${i.code} deleted by the Commissioner: ${b.reason}`, []);
        }
        await t('DELETE FROM issue_events WHERE issue_id = $1', [i.id]);
        await t('DELETE FROM issues WHERE id = $1', [i.id]);
        // photos used only by this issue are removed
        const ids = new Set<string>([...(full.photos as string[]), ...(full.resolution_photos as string[]), ...(full.fix_photos as string[]), ...events.flatMap((e) => e.photos)]);
        for (const id of ids) {
          const used = await t(
            `SELECT 1 FROM stretch_history WHERE photos ? $1
             UNION ALL SELECT 1 FROM compliance_records WHERE photos ? $1 OR documents ? $1
             UNION ALL SELECT 1 FROM issues WHERE photos ? $1 OR resolution_photos ? $1 OR fix_photos ? $1
             UNION ALL SELECT 1 FROM front_checks WHERE strpos(data::text, $1) > 0
             UNION ALL SELECT 1 FROM incidents WHERE strpos(photos::text, $1) > 0 OR strpos(investigation_files::text, $1) > 0
             UNION ALL SELECT 1 FROM issue_events WHERE photos ? $1 LIMIT 1`, [id]);
          if (!used.length) {
            await t('DELETE FROM files WHERE id = $1', [id]);
            removedFiles.push(id);
          }
        }
        await t('INSERT INTO audit_log (actor, action, detail) VALUES ($1, $2, $3)',
          [u.id, 'issue_deleted', JSON.stringify({ code: i.code, reason: b.reason, issue: full, events: events.length })]);
        if (i.stretch_code) await refresh(t, i.stretch_code, u.id);
        out.push(i.code);
      }
      return out;
    });
    for (const id of removedFiles) {
      const f = path.join(FILES_DIR, id);
      if (existsSync(f)) unlinkSync(f);
    }
    return { ok: true, deleted, photos_removed: removedFiles.length };
  });

  // stretch card refresh for the web app after an issue action
  app.get<{ Params: { code: string } }>('/api/issues/:code/stretch', async (req) => {
    const i = await loadIssue(q, req.params.code);
    if (!i.stretch_code) throw new HttpError(404, 'This issue is not on a stretch.');
    return card(q, req.user!, i.stretch_code);
  });
}

/** My tasks: my own issues, and what waits for the contractor, the Site Engineer, the PIU and the Commissioner. */
export async function issueTasks(q: Q, u: SessionUser) {
  type T = { kind: string; tone: 'bad' | 'due' | 'wait'; title: string; detail: string; due: string | null; link: Record<string, string>; n?: number; since?: string | null };
  const out: T[] = [], today = indiaDate(), now = Date.now();
  const rows = (await q<IssueRow & { ward: number; admin_zone: string; title: string; remark: string; late: boolean }>(
    `SELECT i.id, i.code, i.kind, i.title, i.remark, i.stretch_code, i.ward, i.admin_zone, i.assignee, i.due_date, i.due_at, i.due_hours, i.fixed_at, i.fixed_by, i.flow, i.origin, ${LATE('i', '$1')} AS late
     FROM issues i LEFT JOIN stretches s ON s.code = i.stretch_code WHERE i.ulb_id = ${U()} AND i.status <> 'resolved' AND NOT coalesce(s.hidden, false) ORDER BY coalesce(i.due_at, i.due_date::timestamptz) NULLS LAST, i.id`, [today]));
  const at = (i: IssueRow) => (i.due_at ? Date.parse(iso(i.due_at)!) : null), soon = (i: IssueRow) => { const d = at(i); return d !== null && !i.fixed_at && d >= now && d < now + 86400000; };
  for (const i of rows.filter((r) => r.assignee === u.id && !r.fixed_at).slice(0, 20)) out.push({ kind: 'issue', tone: i.late ? 'bad' : 'due', title: `Issue ${i.code}: ${String(i.remark || i.title).slice(0, 80)}`,
    detail: `${i.stretch_code ? `Work stretch ${i.stretch_code}` : 'Issue'}${i.late ? ' · overdue' : soon(i) ? ' · due within 24 hours' : ''}`, due: dateStr(i.due_date), link: { type: 'issue', code: i.code } });
  const group = (list: IssueRow[], tone: T['tone'], title: (n: string) => string, detail: string, view: string, since: string | null = null) => {
    if (list.length) out.push({ kind: 'issue', tone, title: title(`${list.length} issue${list.length === 1 ? '' : 's'}`), detail, due: null, n: list.length, since, link: list.length === 1 ? { type: 'issue', code: list[0].code } : { type: 'issue', view } });
  };
  const mine = rows.filter((r) => Number(r.flow) === 2 && inArea(u, r)), late = mine.filter((r) => r.late), days = (n: number) => late.filter((r) => at(r)! < now - n * 86400000);
  if (has(u, 'issue.fix')) {
    const free = mine.filter((r) => !r.assignee && !r.fixed_at && r.origin !== 'card');
    group(free.filter((r) => r.late), 'bad', (n) => `Overdue: ${n} to put right`, 'Put it right and mark it fixed, with a photo', 'late');
    group(free.filter((r) => !r.late), 'due', (n) => `Put right: ${n}`, free.some(soon) ? 'Some are due within 24 hours' : 'Mark each one fixed, with a photo', 'active');
  }
  if (has(u, 'check.confirm')) {
    const fixed = mine.filter((r) => r.fixed_at && r.fixed_by !== u.id);
    group(fixed, 'wait', (n) => `Confirm the fix of ${n}`, 'Marked fixed; check it on site', 'fixed', fixed.map((r) => iso(r.fixed_at)!).sort()[0] ?? null);
    group(late.filter((r) => r.assignee !== u.id), 'bad', (n) => `Overdue: ${n} in your area`, 'Past the time limit and not marked fixed', 'late');
    group(mine.filter((r) => soon(r) && r.assignee !== u.id), 'due', (n) => `Due within 24 hours: ${n}`, 'Not marked fixed yet', 'soon');
  }
  if (has(u, 'issue.extend')) group(days(ESCALATE_PIU_DAYS), 'bad', (n) => `Overdue for more than ${ESCALATE_PIU_DAYS} days: ${n}`, 'Escalated to the PIU', 'late7');
  if (u.role === 'commissioner') group(days(ESCALATE_COMM_DAYS), 'bad', (n) => `Overdue for more than ${ESCALATE_COMM_DAYS} days: ${n}`, 'Escalated to the Commissioner', 'late15');
  return out;
}

/** Change a stretch's status as a side effect of an issue action; recorded as a new version with history. */
async function changeStretchStatus(t: Q, code: string, by: string, fn: (s: WorkStatus) => WorkStatus, note: string, photos: string[]) {
  const st = await loadStretch(t, code, true);
  const next = fn(st.status);
  const changes = statusChanges(st.status, next);
  if (!changes.length) return;
  const stage = deriveStage(next, st.approval);
  const version = st.version + 1;
  await t('UPDATE stretches SET status = $2, stage = $3, version = $4, updated_at = now(), updated_by = $5 WHERE code = $1',
    [code, JSON.stringify(next), stage, version, by]);
  await t(`INSERT INTO stretch_history (stretch_code, version, kind, by_user, changes, snapshot, note, photos)
           VALUES ($1, $2, 'issue', $3, $4, $5, $6, $7)`,
    [code, version, by, JSON.stringify(changes), JSON.stringify({ status: next, approval: st.approval, stage }), note, JSON.stringify(photos)]);
}

