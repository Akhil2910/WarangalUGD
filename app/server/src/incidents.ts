/**
 * Incidents and their investigation (Draft 11: F-09).
 *   reported (contractor, field staff, or an officer) → confirmed by the Site Engineer (AEE or DEE) → investigated by the PIU within
 *   7 days → signed off by the PIU, once its corrective actions are closed → a serious one also signed off by TUFIDC (PDMC login).
 * Harassment or abuse is restricted from the first save: only the PIU Officer and the PDMC login open it (shared: RESTRICTED_ROLES), and
 * every opening is logged. Others are not shown it anywhere; the person who reported it sees only that it was received. It skips the
 * Site Engineer. Its photos and documents are closed in files.ts, its lines in the audit log ("restricted…") in admin.ts.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  addDays, INCIDENT_SEVERITY, INCIDENT_STATUS, INCIDENT_TYPES, INVESTIGATE_DAYS, indiaDate, isRestricted, isSerious, NO_CITIZEN_DATA, opensRestricted, PERSON_TYPES, reportedLate, type IncidentStatus, type Role,
} from 'shared';
import { audit, HttpError, type SessionUser } from './auth.ts';
import type { Db } from './db.ts';
import { checkFiles } from './files.ts';
import { nextNo } from './site.ts';
import { inArea, iso, loadStretch, parse, type Q } from './works.ts';
import { has } from './perms.ts';
import { openAction } from './actions.ts';
import { cur, curPrefix } from './ulbctx.ts';
const U = () => Number(cur());

interface FileRef { id: string; name: string; kind: 'photo' | 'document' }
interface Row {
  id: string; code: string; restricted: boolean; type: keyof typeof INCIDENT_TYPES; person_type: string; severity: string; serious: boolean; sewer_death: boolean; occurred_at: unknown; stretch_code: string | null; place: string; ward: number; admin_zone: string;
  description: string; immediate_action: string; photos: FileRef[]; spill_cleaned_at: unknown; status: IncidentStatus; reported_at: unknown; reported_by: string; confirmed_at: unknown; reason: string; police_at: unknown; labour_dept_at: unknown; kfw_notified_at: unknown;
  root_cause: string; case_actions: string; investigation_files: FileRef[]; completed_at: unknown; completed_by: string | null; piu_signed_at: unknown; piu_signed_by: string | null; tufidc_signed_at: unknown; compensation_amount: string | null; compensation_paid_on: unknown;
  reported_name: string; confirmed_name: string | null; completed_name: string | null; piu_name: string | null; tufidc_name: string | null; road_name: string | null;
}
const SELECT = `SELECT i.*, a.name AS reported_name, b.name AS confirmed_name, c.name AS completed_name, d.name AS piu_name, e.name AS tufidc_name, s.road_name FROM incidents i JOIN users a ON a.id = i.reported_by
  LEFT JOIN users b ON b.id = i.confirmed_by LEFT JOIN users c ON c.id = i.completed_by LEFT JOIN users d ON d.id = i.piu_signed_by LEFT JOIN users e ON e.id = i.tufidc_signed_by LEFT JOIN stretches s ON s.code = i.stretch_code AND s.ulb_id = i.ulb_id`;
const day = (v: unknown) => (v ? (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10) : null);
const dueOf = (r: Row) => addDays(indiaDate(new Date(iso(r.reported_at)!)), INVESTIGATE_DAYS);
/** Incidents are not for logins that see no personal data (Finance). */
const mayRead = (u: SessionUser) => !(NO_CITIZEN_DATA as readonly Role[]).includes(u.role);

function shape(r: Row) {
  const due = dueOf(r), done = r.completed_at ? indiaDate(new Date(iso(r.completed_at)!)) : null;
  return {
    id: Number(r.id), code: r.code, restricted: r.restricted, type: r.type, type_label: INCIDENT_TYPES[r.type], person_type: r.person_type, severity: r.severity, serious: r.serious, sewer_death: r.sewer_death, occurred_at: iso(r.occurred_at), reported_at: iso(r.reported_at),
    late: reportedLate(iso(r.occurred_at)!, iso(r.reported_at)!), stretch_code: r.stretch_code, road_name: r.road_name, place: r.place, ward: Number(r.ward), admin_zone: r.admin_zone, status: r.status,
    status_label: r.restricted && r.status === 'returned' ? 'Being investigated' : INCIDENT_STATUS[r.status], investigate_by: due, investigation_late: done ? done > due : indiaDate() > due, reported_name: r.reported_name,
  };
}
const full = (r: Row) => ({
  ...shape(r), description: r.description, immediate_action: r.immediate_action, photos: r.photos, spill_cleaned_at: iso(r.spill_cleaned_at), confirmed_at: iso(r.confirmed_at), confirmed_name: r.confirmed_name, reason: r.reason, police_at: iso(r.police_at),
  labour_dept_at: iso(r.labour_dept_at), kfw_notified_at: iso(r.kfw_notified_at), root_cause: r.root_cause, case_actions: r.case_actions, investigation_files: r.investigation_files, completed_at: iso(r.completed_at), completed_name: r.completed_name,
  piu_signed_at: iso(r.piu_signed_at), piu_name: r.piu_name, tufidc_signed_at: iso(r.tufidc_signed_at), tufidc_name: r.tufidc_name, compensation_amount: r.compensation_amount === null ? null : Number(r.compensation_amount), compensation_paid_on: day(r.compensation_paid_on),
});

/** My tasks. A restricted case is named only by its number. */
export async function incidentTasks(q: Q, u: SessionUser) {
  type T = { kind: string; tone: 'bad' | 'due' | 'wait'; title: string; detail: string; due: string | null; since?: string | null; link: Record<string, string> };
  const out: T[] = [], confirm = has(u, 'incident.confirm'), piu = has(u, 'incident.investigate'), sign = has(u, 'incident.signoff'), today = indiaDate();
  const add = (r: Row, tone: T['tone'], title: string, detail: string, more: Partial<T> = {}) => out.push({ kind: 'incident', tone, title: `${title}: ${r.code}`, detail, due: null, ...more, link: { type: 'incident', code: r.code } });
  if (!mayRead(u)) return out;
  for (const r of await q<Row>(`${SELECT} WHERE i.ulb_id = ${U()} AND (i.status <> 'closed' OR (i.sewer_death AND i.compensation_paid_on IS NULL)) ORDER BY i.serious DESC, i.reported_at`)) {
    if (r.restricted && !opensRestricted(u.role)) continue;
    const area = inArea(u, r), what = r.restricted ? 'Restricted case' : `${INCIDENT_TYPES[r.type]}${r.serious ? ' · serious' : ''} · ward ${r.ward}`, due = dueOf(r), late = today > due;
    if (r.status === 'returned' && r.reported_by === u.id) add(r, 'bad', 'Incident report returned', r.reason);
    if (r.status === 'reported' && confirm && area && r.reported_by !== u.id) add(r, r.serious ? 'bad' : 'wait', r.serious ? 'Serious incident to confirm' : 'Incident to confirm', what, { since: iso(r.reported_at) });
    if (piu && area) {
      if (r.status === 'confirmed') add(r, late || r.serious ? 'bad' : 'due', r.serious ? 'Serious incident to investigate' : 'Incident to investigate', `${what}${late ? ' · the 7 days are over' : ''}`, { due });
      else if (r.serious && (r.status === 'reported' || r.status === 'returned')) add(r, 'bad', 'Serious incident reported', `${what} · waiting for the Site Engineer`, { due });
      if (r.status === 'investigated') add(r, 'wait', 'Incident to sign off', what, { since: iso(r.completed_at) });
      if (r.sewer_death && !r.compensation_paid_on) add(r, 'due', 'Compensation not recorded as paid', what);
    }
    if (sign && r.serious) {
      if (r.status === 'signed') add(r, 'wait', 'Serious incident to sign off', what, { since: iso(r.piu_signed_at) });
      if (!r.kfw_notified_at) add(r, 'bad', 'Tell KfW about a serious incident', `${what} · record when KfW was told`);
    }
    if (u.role === 'commissioner' && r.serious && !['signed', 'closed'].includes(r.status)) add(r, 'bad', 'Serious incident', `${what} · ${INCIDENT_STATUS[r.status].toLowerCase()}`, { due });
  }
  return out;
}

const moment = z.string().datetime({ offset: true }), when = z.union([z.literal(''), moment]).nullable().optional();
const fileRef = z.object({ id: z.string().uuid(), name: z.string().trim().max(200).default(''), kind: z.enum(['photo', 'document']) });
const key = (o: object) => z.enum(Object.keys(o) as [string, ...string[]]);
const reportBody = z.object({
  code: z.string().max(40).optional(), type: key(INCIDENT_TYPES), person_type: key(PERSON_TYPES), severity: key(INCIDENT_SEVERITY), sewer_death: z.boolean().default(false), occurred_at: moment,
  stretch_code: z.string().trim().max(40).default(''), place: z.string().trim().max(300).default(''), ward: z.number().int().min(1).max(200).nullable().optional(),
  description: z.string().trim().min(10, 'Describe what happened.').max(4000), immediate_action: z.string().trim().min(3, 'Say what was done at once.').max(3000), spill_cleaned_at: when, photos: z.array(fileRef).max(10).default([]),
});
const workBody = z.object({
  root_cause: z.string().trim().max(5000).default(''), case_actions: z.string().trim().max(3000).default(''), files: z.array(fileRef).max(10).default([]), police_at: when, labour_dept_at: when, spill_cleaned_at: when,
  compensation_amount: z.number().min(0).max(1e9).nullable().optional(), compensation_paid_on: z.union([z.literal(''), z.string().regex(/^\d{4}-\d\d-\d\d$/).refine((d) => !Number.isNaN(Date.parse(d)))]).nullable().optional(), complete: z.boolean().default(false),
});
const actionBody = z.object({ finding: z.string().trim().min(5, 'Say what has to be put right.').max(2000), result: z.enum(['partial', 'fail']).default('fail') });

export function registerIncidents(app: FastifyInstance, db: Db) {
  const q: Q = db.query.bind(db);
  const event = (t: Q, id: string | number, by: string, kind: string, note = '', detail: object = {}) => t(`INSERT INTO incident_events (ulb_id, incident_id, by_user, kind, note, detail) VALUES (${U()},$1,$2,$3,$4,$5)`, [id, by, kind, note, JSON.stringify(detail)]);
  /** In the audit log a restricted case leaves only its number, on lines that others do not see. */
  const log = (u: SessionUser, r: { restricted: boolean; code: string }, what: string, detail: Record<string, unknown> = {}) => audit(db, u.id, r.restricted ? `restricted_case_${what}` : `incident_${what}`, r.restricted ? { code: r.code } : { code: r.code, ...detail });
  const opens = (u: SessionUser, r: Row) => (r.restricted ? opensRestricted(u.role) : mayRead(u));
  /** For somebody who may not open it, a restricted case does not exist. */
  const load = async (t: Q, u: SessionUser, code: string, lock = false) => {
    const [r] = await t<Row>(`${SELECT} WHERE i.code = $1 AND i.ulb_id = ${U()} ${lock ? 'FOR UPDATE OF i' : ''}`, [code]);
    if (!r || !opens(u, r)) throw new HttpError(404, 'Incident not found.');
    return r;
  };
  const past = (v: string | null | undefined, what: string) => { if (v && Date.parse(v) > Date.now() + 60000) throw new HttpError(400, `${what} cannot be in the future.`); return v || null; };
  const actionsOf = (t: Q, id: string) => t<{ id: string; finding: string; status: string; due_date: unknown; owner: string | null }>(`SELECT a.id, a.finding, a.status, a.due_date, o.name AS owner FROM incident_actions x JOIN corrective_actions a ON a.id = x.action_id LEFT JOIN users o ON o.id = a.owner_id WHERE x.incident_id = $1 ORDER BY a.id`, [id]);
  /** Files of a restricted case: they must be this person's own, and from then on they open only with the case. */
  const seal = async (t: Q, u: SessionUser, id: string | number, files: FileRef[]) => {
    for (const f of files) if (!(await t(`UPDATE files SET restricted_incident = $1 WHERE id = $2 AND ulb_id = ${U()} AND (restricted_incident = $1 OR (restricted_incident IS NULL AND uploaded_by = $3 AND uploaded_at > now() - interval '1 day')) RETURNING id`, [id, f.id, u.id])).length)
      throw new HttpError(400, 'Attach the file again: for this kind of report it has to be a new file of your own.');
  };
  const checkRefs = async (files: FileRef[]) => { for (const k of ['photo', 'document'] as const) await checkFiles(db, files.filter((f) => f.kind === k).map((f) => f.id), k); };

  app.get('/api/incidents', async (req) => {
    const u = req.user!;
    if (!mayRead(u)) throw new HttpError(403, 'Your login does not show incidents.');
    const rows = await q<Row>(`${SELECT} WHERE i.ulb_id = ${U()} ORDER BY i.reported_at DESC, i.id DESC`);
    return {
      incidents: rows.filter((r) => opens(u, r)).map(shape),
      // what I reported and may not open again: only that it was received
      received: rows.filter((r) => !opens(u, r) && r.reported_by === u.id).map((r) => ({ code: r.code, reported_at: iso(r.reported_at) })),
      can: { report: has(u, 'incident.report'), restricted: opensRestricted(u.role) },
    };
  });

  app.get<{ Params: { code: string } }>('/api/incidents/:code', async (req, reply) => {
    const u = req.user!, r = await load(q, u, req.params.code);
    if (r.restricted) { await event(q, r.id, u.id, 'opened'); await log(u, r, 'opened'); reply.header('Cache-Control', 'no-store'); }
    const events = await q<Record<string, unknown>>(`SELECT e.id, e.at, e.kind, e.note, x.name AS by_name FROM incident_events e LEFT JOIN users x ON x.id = e.by_user WHERE e.incident_id = $1 ORDER BY e.id`, [r.id]);
    const actions = await actionsOf(q, r.id), area = inArea(u, r), piu = has(u, 'incident.investigate') && area;
    return {
      incident: full(r), events: events.map((e) => ({ ...e, id: Number(e.id), at: iso(e.at) })), actions: actions.map((a) => ({ id: Number(a.id), ref: `CA-${String(a.id).padStart(4, '0')}`, finding: a.finding, status: a.status, due_date: day(a.due_date), owner: a.owner })),
      can: {
        edit: r.status === 'returned' && r.reported_by === u.id, decide: r.status === 'reported' && has(u, 'incident.confirm') && area && r.reported_by !== u.id,
        work: piu && r.status !== 'closed' && r.status !== 'signed', complete: piu && r.status === 'confirmed', compensation: piu && r.sewer_death, action: piu && !r.restricted && ['confirmed', 'investigated'].includes(r.status),
        sign: (piu && r.status === 'investigated' && actions.every((a) => a.status === 'closed')) || (has(u, 'incident.signoff') && r.serious && r.status === 'signed'), kfw: has(u, 'incident.signoff') && r.serious && !r.kfw_notified_at,
        send_back: (piu && r.status === 'investigated') || (has(u, 'incident.signoff') && r.serious && r.status === 'signed'),
      },
    };
  });

  /** Report an incident, or correct one that was returned. */
  app.post('/api/incidents', async (req) => {
    const u = req.user!, b = parse(reportBody, req.body);
    if (!has(u, 'incident.report')) throw new HttpError(403, 'Your role cannot report incidents.');
    past(b.occurred_at, 'The time of the incident'); past(b.spill_cleaned_at, 'The time of the clean-up');
    if (Date.parse(b.occurred_at) < Date.now() - 366 * 86400000) throw new HttpError(400, 'Check the date of the incident.');
    if (b.type === 'death' && b.severity !== 'death') b.severity = 'death';
    if (b.severity !== 'none' && b.type !== 'harassment' && b.person_type === 'none') throw new HttpError(400, 'Somebody was hurt: say whether it was a worker or a member of the public.');
    if (b.type === 'injury' && b.severity === 'none') throw new HttpError(400, 'Say how serious the injury is.');
    await checkRefs(b.photos);
    const res = await db.tx(async (t) => {
      const old = b.code ? await load(t, u, b.code, true) : null;
      if (old && (old.status !== 'returned' || old.reported_by !== u.id)) throw new HttpError(409, 'Only a returned report can be corrected, by the person who sent it.');
      const restricted = isRestricted(b.type);
      if (old && restricted !== old.restricted) throw new HttpError(400, 'Report harassment or abuse as a new incident, so that nothing about it is shown to others.');
      const st = b.stretch_code ? await loadStretch(t, b.stretch_code) : null;
      if (!st && (!b.ward || b.place.length < 3)) throw new HttpError(400, 'Choose the work stretch, or give the ward and the place.');
      const area = st ?? (await t<{ ward: number; admin_zone: string }>(`SELECT ward, admin_zone FROM stretches WHERE ulb_id = ${U()} AND ward = $1 LIMIT 1`, [b.ward]))[0] ?? { ward: b.ward!, admin_zone: '' };
      if (!inArea(u, { ward: Number(area.ward), admin_zone: area.admin_zone })) throw new HttpError(403, 'You cannot report an incident outside your area.');
      // everybody must be able to report harassment: its status goes straight to the PIU
      const vals = [b.type, b.person_type, b.severity, isSerious(b), b.sewer_death && b.severity === 'death', b.occurred_at, st?.code ?? null, b.place, Number(area.ward), area.admin_zone, b.description, b.immediate_action, JSON.stringify(b.photos), b.type === 'spill' ? b.spill_cleaned_at || null : null, restricted ? 'confirmed' : 'reported'];
      const cols = 'type, person_type, severity, serious, sewer_death, occurred_at, stretch_code, place, ward, admin_zone, description, immediate_action, photos, spill_cleaned_at, status'.split(', ');
      let id = old?.id, code = old?.code;
      if (old) await t(`UPDATE incidents SET ${cols.map((c, n) => `${c} = $${n + 1}`).join(', ')}, updated_at = now() WHERE id = $${cols.length + 1}`, [...vals, old.id]);
      else {
        // restricted cases have their own numbers, so that a gap in the others gives nothing away
        const pre = restricted ? 'RC' : 'INC';
        code = `${curPrefix()}${pre}-${String(await nextNo(t, 'incidents', `^${pre}-(\\d+)$`)).padStart(4, '0')}`;
        [{ id }] = await t<{ id: string }>(`INSERT INTO incidents (${cols.join(', ')}, code, restricted, reported_by, ulb_id) VALUES (${cols.map((_, n) => `$${n + 1}`).join(', ')}, $${cols.length + 1}, $${cols.length + 2}, $${cols.length + 3}, ${U()}) RETURNING id`, [...vals, code, restricted, u.id]);
      }
      if (restricted) await seal(t, u, id!, b.photos);
      await event(t, id!, u.id, old ? 'corrected' : 'reported', '', old ? { before: { type: old.type, severity: old.severity, person_type: old.person_type, description: old.description, immediate_action: old.immediate_action, occurred_at: iso(old.occurred_at) } } : {});
      return { code: code!, restricted, serious: isSerious(b) };
    });
    await log(u, res, b.code ? 'corrected' : 'reported', { type: b.type, serious: res.serious });
    return { ...res, opens: !res.restricted || opensRestricted(u.role) };
  });

  const act = async (u: SessionUser, code: string, what: string, fn: (t: Q, r: Row) => Promise<string | void>) => {
    let r!: Row;
    const note = await db.tx(async (t) => { r = await load(t, u, code, true); return fn(t, r); });
    await log(u, r, what, note ? { note } : {});
    return { ok: true };
  };
  const only = (ok: boolean, msg: string) => { if (!ok) throw new HttpError(403, msg); };

  app.post<{ Params: { code: string } }>('/api/incidents/:code/decide', async (req) => {
    const u = req.user!, b = parse(z.object({ decision: z.enum(['confirm', 'return']), note: z.string().trim().max(2000).default('') }), req.body);
    return act(u, req.params.code, b.decision === 'confirm' ? 'confirmed' : 'returned', async (t, r) => {
      only(has(u, 'incident.confirm') && inArea(u, r), 'The Site Engineer (AEE or DEE) of the area confirms incidents.');
      if (r.status !== 'reported') throw new HttpError(409, 'This incident is not waiting to be confirmed.');
      only(r.reported_by !== u.id, 'You reported this yourself. Another person confirms it.');
      if (b.decision === 'return' && b.note.length < 5) throw new HttpError(400, 'Say what has to be put right.');
      if (b.decision === 'confirm') await t(`UPDATE incidents SET status = 'confirmed', confirmed_at = now(), confirmed_by = $2, reason = $3, updated_at = now() WHERE id = $1`, [r.id, u.id, b.note]);
      else await t(`UPDATE incidents SET status = 'returned', reason = $2, updated_at = now() WHERE id = $1`, [r.id, b.note]);
      await event(t, r.id, u.id, b.decision === 'confirm' ? 'confirmed' : 'returned', b.note);
      return b.note;
    });
  });

  /** The PIU's investigation: saved in steps, then completed. */
  app.post<{ Params: { code: string } }>('/api/incidents/:code/investigate', async (req) => {
    const u = req.user!, b = parse(workBody, req.body);
    await checkRefs(b.files);
    return act(u, req.params.code, b.complete ? 'investigated' : 'investigation_saved', async (t, r) => {
      only(has(u, 'incident.investigate') && inArea(u, r), 'The PIU Officer investigates incidents.');
      const closed = r.status === 'closed' || r.status === 'signed';
      if (closed && !r.sewer_death) throw new HttpError(409, 'This incident is signed off.');
      const since = Date.parse(iso(r.occurred_at)!);
      for (const [v, what] of [[b.police_at, 'The time the police were told'], [b.labour_dept_at, 'The time the labour department was told'], [b.spill_cleaned_at, 'The time of the clean-up']] as const) if (past(v, what) && Date.parse(v!) < since) throw new HttpError(400, `${what} cannot be before the incident.`);
      if (b.compensation_paid_on && b.compensation_paid_on > indiaDate()) throw new HttpError(400, 'The day of the payment cannot be in the future.');
      if (r.sewer_death) await t('UPDATE incidents SET compensation_amount = $2, compensation_paid_on = $3, updated_at = now() WHERE id = $1', [r.id, b.compensation_amount ?? null, b.compensation_paid_on || null]);
      if (closed) { await event(t, r.id, u.id, 'compensation'); return; }
      if (r.restricted) await seal(t, u, r.id, b.files);
      await t(`UPDATE incidents SET root_cause = $2, case_actions = $3, investigation_files = $4, police_at = $5, labour_dept_at = $6, spill_cleaned_at = $7, updated_at = now() WHERE id = $1`,
        [r.id, b.root_cause, r.restricted ? b.case_actions : '', JSON.stringify(b.files), r.serious ? b.police_at || null : null, r.serious ? b.labour_dept_at || null : null, r.type === 'spill' ? b.spill_cleaned_at || null : null]);
      if (b.complete) {
        if (r.status !== 'confirmed') throw new HttpError(409, r.status === 'investigated' ? 'The investigation is already complete.' : 'The Site Engineer has to confirm the incident first.');
        if (b.root_cause.length < 5) throw new HttpError(400, 'Give the cause that was found.');
        if (!b.files.length) throw new HttpError(400, 'Attach the investigation report.');
        await t(`UPDATE incidents SET status = 'investigated', completed_at = now(), completed_by = $2 WHERE id = $1`, [r.id, u.id]);
      }
      await event(t, r.id, u.id, b.complete ? 'investigated' : 'saved');
    });
  });

  /** A corrective action from the incident: it is assigned, done and closed on the Corrective actions page. */
  app.post<{ Params: { code: string } }>('/api/incidents/:code/action', async (req) => {
    const u = req.user!, b = parse(actionBody, req.body);
    return act(u, req.params.code, 'action_added', async (t, r) => {
      only(has(u, 'incident.investigate') && inArea(u, r), 'The PIU Officer adds corrective actions to an incident.');
      if (r.restricted) throw new HttpError(400, 'Corrective actions are seen by others. Write what was decided inside the case.');
      if (!['confirmed', 'investigated'].includes(r.status)) throw new HttpError(409, 'Corrective actions are added while the incident is being investigated.');
      const n = (await actionsOf(t, r.id)).length;
      if (n >= 50) throw new HttpError(400, 'That is too many corrective actions for one incident.');
      const id = await openAction(t, { source: 'incident', report_id: Number(r.id) * 100 + n, reform: '', indicator: '', indicator_id: null, stretch_code: r.stretch_code, period: '', result: b.result, finding: `${r.code}: ${b.finding}`, critical: r.serious, by: u.id });
      await t('INSERT INTO incident_actions (incident_id, action_id) VALUES ($1, $2)', [r.id, id]);
      await event(t, r.id, u.id, 'action', b.finding);
    });
  });

  app.post<{ Params: { code: string } }>('/api/incidents/:code/kfw', async (req) => {
    const u = req.user!, b = parse(z.object({ at: moment }), req.body);
    return act(u, req.params.code, 'kfw_told', async (t, r) => {
      only(has(u, 'incident.signoff'), 'TUFIDC (the PDMC login) records when KfW was told.');
      if (!r.serious) throw new HttpError(400, 'KfW is told about serious incidents only.');
      if (r.kfw_notified_at) throw new HttpError(409, 'This is already recorded.');
      if (Date.parse(past(b.at, 'The time KfW was told')!) < Date.parse(iso(r.occurred_at)!)) throw new HttpError(400, 'The time KfW was told cannot be before the incident.');
      await t('UPDATE incidents SET kfw_notified_at = $2, updated_at = now() WHERE id = $1', [r.id, b.at]);
      await event(t, r.id, u.id, 'kfw');
    });
  });

  /** Sign off (the PIU, then TUFIDC for a serious one), or send the investigation back. */
  app.post<{ Params: { code: string } }>('/api/incidents/:code/sign', async (req) => {
    const u = req.user!, b = parse(z.object({ decision: z.enum(['sign', 'return']), note: z.string().trim().max(2000).default('') }), req.body);
    return act(u, req.params.code, b.decision === 'sign' ? 'signed_off' : 'investigation_returned', async (t, r) => {
      const tufidc = r.status === 'signed';
      if (r.status !== 'investigated' && !tufidc) throw new HttpError(409, r.status === 'closed' ? 'This incident is closed.' : 'The investigation is not complete yet.');
      only(tufidc ? has(u, 'incident.signoff') : has(u, 'incident.investigate') && inArea(u, r), tufidc ? 'TUFIDC (the PDMC login) signs off serious incidents.' : 'The PIU Officer signs off the investigation.');
      if (b.decision === 'return') {
        if (b.note.length < 5) throw new HttpError(400, 'Say what is missing.');
        await t(`UPDATE incidents SET status = 'confirmed', completed_at = NULL, completed_by = NULL, piu_signed_at = NULL, piu_signed_by = NULL, reason = $2, updated_at = now() WHERE id = $1`, [r.id, b.note]);
        await event(t, r.id, u.id, 'investigation_returned', b.note);
        return b.note;
      }
      const left = (await actionsOf(t, r.id)).filter((a) => a.status !== 'closed').length;
      if (left) throw new HttpError(409, `${left} corrective action${left === 1 ? ' is' : 's are'} not closed yet.`);
      if (tufidc) await t(`UPDATE incidents SET status = 'closed', tufidc_signed_at = now(), tufidc_signed_by = $2, updated_at = now() WHERE id = $1`, [r.id, u.id]);
      else await t(`UPDATE incidents SET status = $3, piu_signed_at = now(), piu_signed_by = $2, updated_at = now() WHERE id = $1`, [r.id, u.id, r.serious ? 'signed' : 'closed']);
      await event(t, r.id, u.id, tufidc ? 'signed_tufidc' : 'signed_piu', b.note);
      return b.note;
    });
  });
}
