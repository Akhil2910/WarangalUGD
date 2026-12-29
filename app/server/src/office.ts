/**
 * Office records kept before works start (migration 029) and every month during works (031); fields and checks in shared/office.ts.
 * The PIU keeps them ("office.record"); the operations manual, the design check and the O&M checklist are approved by the
 * Commissioner ("office.approve"), never by the person who wrote or sent them. An approved record is changed only by a new version.
 * The monthly forms are asked for each package from the month the works start. They are filled by the PIU and need no approval; the
 * contractor's two reports are compared with the registers. A worker's harassment grievance is restricted, as in incidents.ts.
 * Everyone who is signed in can read them, except the "closed" kinds, without people's names, photos and signed lists unless they record, check or approve.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  addDays, consentState, CONSENT_ITEM, indiaDate, OFFICE_FOR, OFFICE_FORMS, OFFICE_KINDS, OFFICE_STATUS, officeClean, officeMissing, officePublic, quarterLabel, quartersAround,
  recDecided, recState, ROUNDS, vacant, withinLimit, ESCALATE_DAYS, formDue, GRIEVANCE_DAYS, INTERVIEWS, MONTHLY, monthLabel, monthsBack, monthState, needsIncident, nextMonth, officeFindings, officeKey, officeMonth, openFindings, opensRestricted, workerGrievance,
  type MonthState, type LinkedItem, type OfficeData, type OfficeField, type OfficeFile, type OfficeKind, type OfficeStatus, type RecCount,
} from 'shared';
import { audit, HttpError, type SessionUser } from './auth.ts';
import type { Db } from './db.ts';
import { combined } from './combined.ts';
import { draftIndicators } from './draft11.ts';
import { has } from './perms.ts';
import { cur, curPrefix } from './ulbctx.ts';
import { iso, type Q } from './works.ts';
const U = () => Number(cur());

interface Row {
  id: string; restricted: boolean; kind: OfficeKind; key: string; version: number; rev: number; status: OfficeStatus; data: OfficeData; previous_id: string | null; reason: string;
  created_by: string | null; updated_by: string | null; submitted_by: string | null; decided_by: string | null;
  created_at: unknown; updated_at: unknown; submitted_at: unknown; decided_at: unknown; by_name: string | null; submitted_name: string | null; decided_name: string | null;
}
const SELECT = `SELECT r.*, a.name AS by_name, b.name AS submitted_name, c.name AS decided_name FROM office_records r
  LEFT JOIN users a ON a.id = r.updated_by LEFT JOIN users b ON b.id = r.submitted_by LEFT JOIN users c ON c.id = r.decided_by`;
const live = (q: Q) => q<Row>(`${SELECT} WHERE r.ulb_id = ${U()} AND r.status NOT IN ('superseded', 'removed') ORDER BY r.id DESC`);
const own = (r: Row, u: SessionUser) => [r.created_by, r.updated_by, r.submitted_by].includes(u.id);
const sees = (u: SessionUser) => has(u, 'office.record') || has(u, 'office.approve') || has(u, 'reform.check') || has(u, 'reform.approve') || has(u, 'reform.review');
const dmy = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const text = (d: OfficeData, k: string) => String(d[k] ?? '');
/** For somebody who may not open it, a restricted or closed record does not exist. */
const mayOpen = (r: Row, u: SessionUser) => (r.restricted ? opensRestricted(u.role) : !OFFICE_FORMS[r.kind].closed || sees(u));

function shape(r: Row, u: SessionUser, opened = false) {
  const approval = !!OFFICE_FORMS[r.kind].approval, record = has(u, 'office.record');
  const editable = ['saved', 'draft', 'returned'].includes(r.status);
  return {
    id: Number(r.id), kind: r.kind, key: r.key, version: r.version, rev: r.rev, status: r.status, status_label: OFFICE_STATUS[r.status].label, reason: r.reason,
    // a list names a restricted case only; what is in it is read by opening it, and that is logged
    restricted: r.restricted, data: r.restricted && !opened ? { package: r.data.package, received_on: r.data.received_on, closed_on: r.data.closed_on, category: r.data.category } : sees(u) ? r.data : officePublic(r.kind, r.data), updated_at: iso(r.updated_at), by_name: r.by_name, submitted_at: iso(r.submitted_at), submitted_name: r.submitted_name, decided_at: iso(r.decided_at), decided_name: r.decided_name,
    can: {
      edit: record && editable, remove: record && editable, new_version: record && approval && r.status === 'approved', close: record && r.kind === 'consent' && r.status === 'saved',
      decide: r.status === 'submitted' && has(u, 'office.approve') && !own(r, u),
      check: r.kind === 'recommendation' && r.status === 'saved' && r.data.done === true && !r.decided_at && has(u, 'office.approve') && !own(r, u),
    },
  };
}

export function recCounts(rows: { kind: string; data: OfficeData }[]): RecCount {
  const c: RecCount = {};
  for (const r of rows) if (r.kind === 'recommendation') { const x = (c[text(r.data, 'phase')] ??= { total: 0, decided: 0 }); x.total++; if (recDecided(r.data)) x.decided++; }
  return c;
}

/** The papers already kept under Compliance items that match these records. */
async function linkedItems(q: Q): Promise<Record<string, LinkedItem>> {
  const keys = [...Object.values(CONSENT_ITEM), 'env_monitoring'], pre = curPrefix();
  const rows = await q<{ key: string; name: string; status: LinkedItem['status'] | null; reference: string | null; valid_to: string | null; files: OfficeFile[] | null }>(
    `SELECT i.key, i.name, r.status, r.reference, to_char(r.valid_to, 'YYYY-MM-DD') AS valid_to, r.files FROM project_items i
     LEFT JOIN LATERAL (SELECT status, reference, valid_to, files FROM project_records p WHERE p.item_key = i.key ORDER BY p.id DESC LIMIT 1) r ON true
     WHERE i.ulb_id = ${U()} AND i.active AND i.key = ANY($1::text[])`, [keys.map((k) => pre + k)]);
  return Object.fromEntries(rows.map((r) => { const key = r.key.slice(pre.length); return [key, { key: r.key, name: r.name, status: r.status ?? 'none', reference: r.reference ?? '', valid_to: r.valid_to, files: r.files ?? [] }]; }));
}
const stateOf = (r: Row, items: Record<string, LinkedItem>, today: string) => consentState(r.data, r.status, today, items[CONSENT_ITEM[text(r.data, 'type')] ?? '']);

interface Pkg { id: number; code: string; name: string; wards: number[] }
/** The months the monthly forms are asked for: from the start of the works (or the change-over to the combined list, if later) to commissioning. */
async function monthsAsked(q: Q, today: string): Promise<string[]> {
  const { dates, from } = await combined(q, today);
  if (!dates.works_start) return [];
  const a = dates.works_start.slice(0, 7), first = from && from.slice(0, 7) > a ? from.slice(0, 7) : a;
  const now = today.slice(0, 7), end = dates.commissioned && dates.commissioned.slice(0, 7) < now ? dates.commissioned.slice(0, 7) : now;
  return monthsBack(first, end, 6);
}
interface MonthLine { kind: OfficeKind; label: string; state: MonthState; note: string; due: string; id: number | null }
/** Month by month and package by package: what is filled, due or late. Without packages in the register, one line for the whole project. */
function monthlyOf(rows: Row[], packages: Pkg[], months: string[], today: string): { month: string; package: string; lines: MonthLine[] }[] {
  const of = (kind: OfficeKind, m: string, p: string) => rows.filter((r) => r.kind === kind && officeMonth(r.data) === m && (text(r.data, 'package') === p || !r.data.package || !p));
  return months.flatMap((month) => (packages.length ? packages.map((p) => p.code) : ['']).map((p) => ({
    month, package: p, lines: MONTHLY.map(({ kind, label, day }): MonthLine => {
      const got = of(kind, month, p), line = (done: boolean, note = ''): MonthLine => ({ kind, label, state: done ? 'filled' : monthState(month, day, today), note, due: formDue(month, day), id: kind !== 'interview' && kind !== 'camp' && got[0] ? Number(got[0].id) : null });
      if (kind === 'interview') { const w = of('welfare', month, p)[0]?.data.workers, need = typeof w === 'number' ? Math.min(INTERVIEWS, w) : INTERVIEWS; return line(got.length >= need, `${got.length} of ${need}`); }
      if (kind === 'camp') {
        // the camps known from the last inspection of each, unless it has closed
        const last = new Map<string, Row>();
        for (const r of rows.filter((x) => x.kind === 'camp' && (text(x.data, 'package') === p || !p)).sort((a, b) => text(a.data, 'on').localeCompare(text(b.data, 'on')))) if (officeMonth(r.data) <= month) last.set(text(r.data, 'camp').toLowerCase(), r);
        const seen = new Set(got.map((r) => text(r.data, 'camp').toLowerCase())), miss = [...last].filter(([k, r]) => !seen.has(k) && r.data.closed_camp !== true).map(([, r]) => text(r.data, 'camp'));
        if (!got.length && !miss.length) return { ...line(true, 'none known'), state: 'none' };
        return line(!miss.length, miss.length ? `not inspected: ${miss.join(', ')}` : `${got.length} inspected`);
      }
      const late = got[0] && indiaDate(new Date(got[0].created_at as string)) > formDue(month, day);
      return line(!!got.length, late ? 'filled late' : '');
    }),
  })));
}
interface Compared { what: string; report: string; register: string | null; differs: boolean; note?: string }
/** The figures of a contractor's report beside those of the registers. Restricted cases are never counted here. */
async function compare(q: Q, kind: OfficeKind, d: OfficeData, packages: Pkg[]): Promise<Compared[]> {
  const month = text(d, 'month'), from = `${month}-01`, to = `${nextMonth(month)}-01`, p = text(d, 'package'), wards = p ? packages.find((x) => x.code === p)?.wards ?? [] : null;
  const known = !wards || wards.length > 0, area = wards ? `AND ward = ANY($3::int[])` : '', params = wards ? [from, to, wards] : [from, to], out: Compared[] = [];
  const row = (what: string, k: string, reg: number | null | undefined, note?: string) => out.push({ what, report: String(d[k] ?? '—'), register: reg === null || reg === undefined ? null : String(reg), differs: reg !== null && reg !== undefined && Number(d[k]) !== Number(reg), ...(note ? { note } : {}) });
  const noWards = 'the package has no wards in the project plan', day = (c: string) => `(${c} AT TIME ZONE 'Asia/Kolkata')::date`;
  const reg = (await live(q)).filter((r) => !r.restricted && (!p || text(r.data, 'package') === p));
  if (kind === 'eshs_report') {
    const [i] = known ? await q<{ n: string; s: string }>(`SELECT count(*) AS n, count(*) FILTER (WHERE serious) AS s FROM incidents WHERE ulb_id = ${U()} AND NOT restricted AND ${day('occurred_at')} >= $1::date AND ${day('occurred_at')} < $2::date ${area}`, params) : [];
    row('Incidents', 'incidents', i && Number(i.n), known ? 'incident register' : noWards); row('Serious incidents', 'serious', i && Number(i.s), known ? 'incident register' : noWards);
    const w = reg.find((r) => r.kind === 'welfare' && r.data.month === month)?.data;
    for (const [what, k] of [['Workers', 'workers'], ['Women', 'women'], ['Local workers', 'local']]) row(what, k, w ? Number(w[k]) : null, w ? 'welfare return' : 'no welfare return for this month yet');
    const n = reg.filter((r) => r.kind === 'sample' && text(r.data, 'sampled_on').startsWith(month)).length; // results are not kept by package
    out.push({ what: 'Environmental monitoring', report: d.monitoring === true ? 'Yes' : 'No', register: n ? `${n} result${n === 1 ? '' : 's'}` : 'none', differs: (d.monitoring === true) !== n > 0, note: 'environment register, whole project' });
  }
  if (kind === 'grievance_report') {
    const [g] = known ? await q<{ r: string; s: string; o: string }>(
      `SELECT count(*) FILTER (WHERE ${day('created_at')} >= $1::date) AS r, count(*) FILTER (WHERE ${day('resolved_at')} >= $1::date AND ${day('resolved_at')} < $2::date) AS s, count(*) FILTER (WHERE resolved_at IS NULL OR ${day('resolved_at')} >= $2::date) AS o
       FROM grievances WHERE ulb_id = ${U()} AND NOT restricted AND ${day('created_at')} < $2::date ${area}`, params) : [];
    const src = known ? 'grievance register' : noWards;
    row('Public: received', 'pub_received', g && Number(g.r), src); row('Public: resolved', 'pub_resolved', g && Number(g.s), src); row('Public: open', 'pub_open', g && Number(g.o), src);
    const w = reg.filter((r) => r.kind === 'worker_grievance' && text(r.data, 'received_on') < to).map((r) => r.data), wn = 'worker grievances, without restricted ones';
    row('Workers: received', 'wrk_received', w.filter((x) => text(x, 'received_on') >= from).length, wn); row('Workers: resolved', 'wrk_resolved', w.filter((x) => text(x, 'closed_on') >= from && text(x, 'closed_on') < to).length, wn);
    row('Workers: open', 'wrk_open', w.filter((x) => !x.closed_on || text(x, 'closed_on') >= to).length, wn);
    row('Referred to the committee', 'referred', null, 'the committee’s record is not in this system yet');
  }
  return out;
}
const toCheck = (r: Row) => ['welfare', 'eshs_report', 'grievance_report'].includes(r.kind) && !r.data.checked_on;
const openBreach = (r: Row) => r.kind === 'sample' && withinLimit(r.data) === false && !r.data.corrected_on;

/** In a few lines, what the register holds for each of the indicators P-01 to P-05. Facts only: no result is worked out. */
function summaryOf(all_: Row[], items: Record<string, LinkedItem>, packages: number, today: string, u: SessionUser): Record<string, string[]> {
  const rows = all_.filter((r) => !r.restricted), of = (k: OfficeKind) => rows.filter((r) => r.kind === k);
  const lm = monthsBack('2026-01', today.slice(0, 7), 2)[1] ?? today.slice(0, 7), inLast = (k: OfficeKind) => of(k).filter((r) => officeMonth(r.data) === lm), per = Math.max(1, packages);
  const wg = of('worker_grievance'), wst = wg.map((r) => workerGrievance(r.data, today)), found = rows.filter((r) => openFindings(r.kind, r.data)).length, camps = inLast('camp');
  const rep = (k: OfficeKind, what: string) => { const x = inLast(k); return `${what} for ${monthLabel(lm)}: ${x.length} of ${per} received, ${x.filter((r) => r.data.checked_on).length} checked${x.some((r) => r.data.outcome === 'open') ? ', differences still to settle' : ''}`; };
  const c = recCounts(rows), all = Object.values(c).reduce((a, x) => ({ total: a.total + x.total, decided: a.decided + x.decided }), { total: 0, decided: 0 });
  const approval = (k: OfficeKind, name: string) => {
    const a = of(k).find((r) => r.status === 'approved'), o = of(k).find((r) => r.status !== 'approved');
    return `${name}: ${a ? `approved on ${dmy(indiaDate(new Date(a.decided_at as string)))}` : o ? OFFICE_STATUS[o.status].label.toLowerCase() : 'not recorded'}${a && o ? ' (a new version is being prepared)' : ''}`;
  };
  const rec = (k: OfficeKind, what: string) => { const r = recState(k, c)!; return r.total ? `${what}: ${r.decided} of ${r.total} decided` : `${what}: none recorded`; };
  const groups = new Set(of('consultation').flatMap((r) => (r.data.groups as string[] | undefined) ?? []).filter((g) => g !== 'other'));
  const staff = of('staff').sort((a, b) => b.key.localeCompare(a.key))[0], posts = (staff?.data.posts as OfficeData[] | undefined) ?? [];
  const q0 = quartersAround(today, 0, 0)[0], plan = of('training').filter((r) => r.data.quarter === q0);
  const gaps = of('gaps').map((r) => text(r.data, 'assessed_on')).sort().pop(), rev = of('manual_review').map((r) => text(r.data, 'reviewed_on')).sort().pop();
  const cons = of('consent').filter((r) => r.status === 'saved').map((r) => stateOf(r, items, today).state), nc = (...st: string[]) => cons.filter((x) => st.includes(x)).length;
  const samples = of('sample'), out = samples.filter((r) => withinLimit(r.data) === false);
  return {
    'W-04': [rep('welfare', 'Welfare returns'), ...(sees(u) ? [`Interviews in ${monthLabel(lm)}: ${inLast('interview').length} of ${INTERVIEWS * per}; camps inspected: ${camps.length}${camps.some((r) => r.data.result === 'fail') ? `, ${camps.filter((r) => r.data.result === 'fail').length} failed` : ''}`] : []),
      `Worker grievances: ${wg.length} recorded, ${wst.filter((x) => x !== 'closed').length} open${wst.includes('escalate') ? `, ${wst.filter((x) => x === 'escalate').length} to be passed on` : ''}`, ...(sees(u) ? [found ? `Findings not put right yet: ${found}` : 'No finding is waiting to be put right'] : [])],
    contractor: [rep('eshs_report', 'ESHS and GEDSI reports'), rep('grievance_report', 'Grievance reports')],
    'P-01': [approval('design', 'Design check'), rec('design', 'Planning and design recommendations')],
    'P-02': [`${of('consultation').length} consultation${of('consultation').length === 1 ? '' : 's'} recorded, with ${groups.size} of the 5 groups present`, of('nts').length ? `ESIA summary in Telugu published on ${dmy(text(of('nts')[0].data, 'published_on'))}` : 'ESIA summary in Telugu: not recorded', all.total ? `Recommendations: ${all.decided} of ${all.total} decided` : 'Recommendations: none recorded'],
    'P-03': [approval('om_concept', 'O&M concept'), rec('om_concept', 'O&M recommendations')],
    'P-04': [approval('manual', 'Operations manual') + (rev ? `, last reviewed on ${dmy(rev)}` : ''), staff ? `Posts filled: ${posts.reduce((a, p) => a + Number(p.filled ?? 0), 0)} of ${posts.reduce((a, p) => a + Number(p.approved ?? 0), 0)} (${quarterLabel(staff.key)})` : 'Staff return: none recorded',
      `Training planned for ${quarterLabel(q0)}: ${plan.filter((r) => r.data.held_on).length} of ${plan.length} held`, gaps ? `Capacity gaps assessed on ${dmy(gaps)}` : 'Capacity gaps: not assessed'],
    'P-05': [cons.length ? `Consents: ${nc('valid', 'expiring')} of ${cons.length} valid${nc('expiring') ? `, ${nc('expiring')} expiring soon` : ''}${nc('expired') ? `, ${nc('expired')} expired` : ''}` : 'Consents: none recorded',
      `Sensitive places checked: ${of('screening').length} screening${of('screening').length === 1 ? '' : 's'} recorded${packages ? ` for ${packages} package${packages === 1 ? '' : 's'}` : ''}`,
      samples.length ? `Monitoring: ${samples.length} result${samples.length === 1 ? '' : 's'}, ${out.length} outside the limit${out.length ? `, ${out.filter(openBreach).length} not put right yet` : ''}` : 'Monitoring results: none recorded'],
  };
}

const packagesOf = async (q: Q): Promise<Pkg[]> => (await q<Pkg>(`SELECT id, code, name, wards FROM project_packages WHERE ulb_id = ${U()} AND active ORDER BY sort, code`)).map((p) => ({ ...p, id: Number(p.id), wards: (p.wards ?? []).map(Number) }));

/** My-tasks lines. */
export async function officeTasks(q: Q, u: SessionUser) {
  const tasks: { kind: string; tone: 'bad' | 'due' | 'wait'; title: string; detail: string; due: string | null; link: Record<string, string>; n?: number; since?: string | null }[] = [];
  const record = has(u, 'office.record'), approve = has(u, 'office.approve');
  if (!record && !approve) return tasks;
  const rows = await live(q), today = indiaDate();
  const link = (r: Row) => ({ type: 'office', tab: OFFICE_FORMS[r.kind].tab, id: String(r.id) });
  const name = (r: Row) => OFFICE_FORMS[r.kind].one + (r.kind === 'om_handover' ? ` (${r.key})` : '');
  if (approve) {
    for (const r of rows.filter((x) => x.status === 'submitted' && !own(x, u))) tasks.push({ kind: 'office', tone: 'wait', title: `Approve: ${name(r)}`, detail: `Office records · sent by ${r.submitted_name ?? 'the PIU'}`, due: null, since: iso(r.submitted_at), link: link(r) });
    const done = rows.filter((r) => shape(r, u).can.check);
    if (done.length) tasks.push({ kind: 'office', tone: 'wait', title: `Check ${done.length} recommendation${done.length === 1 ? '' : 's'} marked as carried out`, detail: 'Office records', due: null, n: done.length, link: { type: 'office', tab: 'recommendations' } });
  }
  if (record) {
    for (const r of rows.filter((x) => x.status === 'returned')) tasks.push({ kind: 'office', tone: 'bad', title: `Correct and send again: ${name(r)}`, detail: `Returned: ${r.reason}`, due: null, link: link(r) });
    const items = rows.some((r) => r.kind === 'consent') ? await linkedItems(q) : {};
    for (const r of rows.filter((x) => x.kind === 'consent' && x.status === 'saved')) {
      const c = stateOf(r, items, today);
      if (c.state === 'expired' || c.state === 'expiring') tasks.push({ kind: 'office', tone: c.state === 'expired' ? 'bad' : 'due', title: `${c.state === 'expired' ? 'Expired' : 'Renew'}: ${OFFICE_FORMS.consent.fields[0].options!.find(([k]) => k === r.data.type)?.[1] ?? 'consent'}`, detail: `Covers ${text(r.data, 'covers').slice(0, 80)}`, due: c.until, link: link(r) });
      const by = text(r.data, 'needed_by');
      if ((c.state === 'needed' || c.state === 'applied') && by && by <= addDays(today, 30)) tasks.push({ kind: 'office', tone: by < today ? 'bad' : 'due', title: `Obtain: ${OFFICE_FORMS.consent.fields[0].options!.find(([k]) => k === r.data.type)?.[1] ?? 'consent'}`, detail: `Needed by ${by}`, due: by, link: link(r) });
    }
    const undecided = rows.filter((r) => r.kind === 'recommendation' && !recDecided(r.data));
    if (undecided.length) tasks.push({ kind: 'office', tone: 'due', title: `Decide ${undecided.length} recommendation${undecided.length === 1 ? '' : 's'}`, detail: 'Office records · each needs a decision and who is responsible', due: null, n: undecided.length, link: { type: 'office', tab: 'recommendations' } });
    const breach = rows.filter(openBreach);
    // the monthly forms: one line for each form, however many months or packages are missing
    const months = monthlyOf(rows, await packagesOf(q), await monthsAsked(q, today), today);
    for (const m of MONTHLY) {
      const miss = months.flatMap((x) => x.lines.filter((l) => l.kind === m.kind && (l.state === 'due' || l.state === 'late')).map((l) => ({ ...l, month: x.month, package: x.package }))).reverse();
      if (miss.length) tasks.push({ kind: 'office', tone: miss.some((x) => x.state === 'late') ? 'bad' : 'due', title: `Fill: ${m.label}${miss.length > 1 ? ` (${miss.length} missing)` : ''}`, detail: miss.slice(0, 3).map((x) => `${monthLabel(x.month)}${x.package ? ` ${x.package}` : ''}`).join(', ') + (miss.length > 3 ? ' and more' : ''), due: miss[0].due, n: miss.length, link: { type: 'office', tab: OFFICE_FORMS[m.kind].tab } });
    }
    const say = (list: Row[], tone: 'bad' | 'due' | 'wait', one: string, many: string, detail: string, tab: string) => { if (list.length) tasks.push({ kind: 'office', tone, title: list.length === 1 ? one : many.replace('#', String(list.length)), detail, due: null, n: list.length, link: { type: 'office', tab, ...(list.length === 1 ? { id: String(list[0].id) } : {}) } }); };
    say(rows.filter((r) => toCheck(r) && r.kind === 'welfare'), 'due', 'Check a worker welfare return', 'Check # worker welfare returns', 'Office records · Workers', 'workers');
    say(rows.filter((r) => toCheck(r) && r.kind !== 'welfare'), 'due', 'Check a contractor’s monthly report', 'Check # contractor’s monthly reports', 'Office records · against the registers', 'contractor');
    say(rows.filter((r) => r.data.outcome === 'open'), 'due', 'Settle the differences in a contractor’s report', 'Settle the differences in # contractor’s reports', 'Office records', 'contractor');
    say(rows.filter((r) => needsIncident(r.kind, r.data) && !r.data.incident), 'bad', 'Report a serious incident found in an interview', 'Report # serious incidents found in interviews', 'Child or forced labour · Incidents', 'workers');
    say(rows.filter((r) => openFindings(r.kind, r.data)), 'due', 'A finding on workers is not put right yet', '# findings on workers are not put right yet', 'Office records · Workers', 'workers');
    // a restricted case is only counted, and only for those who may open it
    const wg = rows.filter((r) => r.kind === 'worker_grievance' && mayOpen(r, u)), at = (s: string) => wg.filter((r) => workerGrievance(r.data, today) === s);
    say(at('escalate'), 'bad', `Pass on a worker grievance open for more than ${ESCALATE_DAYS} days`, `Pass on # worker grievances open for more than ${ESCALATE_DAYS} days`, 'To the GEDSI Nodal Officer, then the Commissioner', 'workers');
    say([...at('late'), ...at('passed')], 'bad', `A worker grievance is open for more than ${GRIEVANCE_DAYS} day`, `# worker grievances are open for more than ${GRIEVANCE_DAYS} day`, 'Office records · Workers', 'workers');
    say(at('open'), 'due', 'Resolve a worker grievance', 'Resolve # worker grievances', 'Office records · within 1 day', 'workers');
    if (breach.length) tasks.push({ kind: 'office', tone: 'bad', title: `${breach.length} monitoring result${breach.length === 1 ? '' : 's'} outside the limit, not put right yet`, detail: 'Office records · Environment', due: null, n: breach.length, link: { type: 'office', tab: 'environment' } });
  }
  return tasks;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const realDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toJSON()?.slice(0, 10) === v;
/** Each value must have the type of its field; anything else in the request is dropped. */
function readData(fields: OfficeField[], d: Record<string, unknown>, files: { id: string; kind: string }[]): OfficeData {
  const out: OfficeData = {};
  for (const f of fields) {
    const v = d[f.key], bad = () => new HttpError(400, `${f.label}: check what was entered.`);
    if (v === undefined || v === null || v === '') continue;
    if (f.type === 'text' || f.type === 'area' || f.type === 'package' || f.type === 'consultation' || f.type === 'consent') { if (typeof v !== 'string' || v.length > (f.type === 'text' ? 500 : 5000)) throw bad(); if (v.trim()) out[f.key] = v.trim(); }
    else if (f.type === 'date') { if (typeof v !== 'string' || !realDate(v)) throw bad(); out[f.key] = v; }
    else if (f.type === 'number') { if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 1e9) throw bad(); out[f.key] = v; }
    else if (f.type === 'yesno') { if (typeof v !== 'boolean') throw bad(); out[f.key] = v; }
    else if (f.type === 'choice') { if (!f.options!.some(([k]) => k === v)) throw bad(); out[f.key] = v; }
    else if (f.type === 'quarter') { if (typeof v !== 'string' || !/^20\d\d-Q[1-4]$/.test(v)) throw bad(); out[f.key] = v; }
    else if (f.type === 'month') { if (typeof v !== 'string' || !/^20\d\d-(0[1-9]|1[0-2])$/.test(v)) throw bad(); out[f.key] = v; }
    else if (f.type === 'multi') { if (!Array.isArray(v) || v.some((x) => !f.options!.some(([k]) => k === x))) throw bad(); out[f.key] = [...new Set(v)]; }
    else if (f.type === 'rows') { if (!Array.isArray(v) || v.length > 300 || v.some((x) => !x || typeof x !== 'object' || Array.isArray(x))) throw bad(); out[f.key] = v.map((x) => readData(f.cols!, x, files)); }
    else {
      if (!Array.isArray(v) || v.length > 20) throw bad();
      out[f.key] = v.map((x: { id?: unknown; name?: unknown; kind?: unknown }) => {
        if (!x || typeof x.id !== 'string' || !UUID.test(x.id) || !['photo', 'document'].includes(String(x.kind)) || (f.type === 'photos' && x.kind !== 'photo')) throw bad();
        const file = { id: x.id, name: String(x.name ?? '').slice(0, 200), kind: String(x.kind) };
        files.push(file);
        return file;
      });
    }
  }
  return out;
}

/** The database keeps the keys of an object in its own order. */
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x)) ?? '';

const saveBody = z.object({ kind: z.enum(OFFICE_KINDS as [OfficeKind, ...OfficeKind[]]), id: z.number().int().positive().optional(), rev: z.number().int().optional(), data: z.record(z.string(), z.unknown()), submit: z.boolean().default(false) });
const noteBody = z.object({ reason: z.string().trim().max(2000).default(''), rev: z.number().int().optional() });

export function registerOffice(app: FastifyInstance, db: Db) {
  const q: Q = db.query.bind(db);
  const parse = <T>(sc: z.ZodType<T>, v: unknown): T => { const r = sc.safeParse(v); if (!r.success) throw new HttpError(400, 'Check what was entered.'); return r.data; };
  const need = (u: SessionUser, a: 'office.record' | 'office.approve') => { if (!has(u, a)) throw new HttpError(403, a === 'office.record' ? 'Your role does not keep the office records.' : 'Your role does not approve office records.'); };
  const one = async (t: Q, id: string | number, lock = false) => {
    if (!/^\d{1,15}$/.test(String(id))) throw new HttpError(404, 'Record not found.');
    const [r] = await t<Row>(`${SELECT} WHERE r.id = $1 AND r.ulb_id = ${U()} ${lock ? 'FOR UPDATE OF r' : ''}`, [Number(id)]);
    if (!r) throw new HttpError(404, 'Record not found.');
    return r;
  };
  const oneFor = async (t: Q, u: SessionUser, id: string | number, lock = false) => { const r = await one(t, id, lock); if (!mayOpen(r, u)) throw new HttpError(404, 'Record not found.'); return r; };
  /** In the audit log a restricted case leaves only its number, on lines that others do not see. */
  const log = (u: SessionUser, restricted: boolean, what: string, detail: Record<string, unknown>) => audit(db, u.id, restricted ? `restricted_grievance_${what}` : `office_record_${what}`, restricted ? { id: detail.id } : detail);
  const event = (t: Q, id: unknown, by: string, action: string, note = '', detail: OfficeData = {}) =>
    t(`INSERT INTO office_events (ulb_id, record_id, by_user, action, note, detail) VALUES (${U()}, $1, $2, $3, $4, $5)`, [Number(id), by, action, note, JSON.stringify(detail)]);
  // one writer at a time in a ULB, so that two "only one" records cannot be made together
  const locked = <T>(fn: (t: Q) => Promise<T>) => db.tx(async (t) => { await t(`SELECT pg_advisory_xact_lock(hashtext('office_records'), ${U()})`); return fn(t); });
  const sameRev = (r: Row, rev?: number) => { if (rev !== undefined && rev !== r.rev) throw new HttpError(409, 'Someone else changed this record meanwhile. Close it and open it again.'); };
  const datesOf = async (t: Q) => {
    const { dates } = await combined(t), y = dates.commissioned;
    return { ...dates, review_due: y ? new Date(Date.UTC(Number(y.slice(0, 4)) + 1, Number(y.slice(5, 7)) - 1, Number(y.slice(8, 10)))).toISOString().slice(0, 10) : null };
  };
  /** The parts that belong to a later time are not asked before it. */
  const notYet = (kind: OfficeKind, d: { commissioned: string | null; review_due: string | null }, today: string) =>
    kind === 'om_handover' && !d.commissioned ? 'This is asked once the commissioning date is entered in Masters.'
      : kind === 'om_review' && (!d.review_due || d.review_due > today) ? `This is asked 12 months after commissioning${d.review_due ? ` (${d.review_due})` : ''}.` : '';

  app.get('/api/office', async (req) => {
    const u = req.user!, today = indiaDate();
    const [rows, packages, items, dates] = [await live(q), await packagesOf(q), await linkedItems(q), await datesOf(q)];
    const samples = rows.filter((r) => r.kind === 'sample');
    // how far the PIU's own labour check has got is not shown to those it checks
    const monthly = monthlyOf(rows, packages, await monthsAsked(q, today), today).map((m) => ({ ...m, lines: m.lines.filter((l) => sees(u) || !OFFICE_FORMS[l.kind].closed) }));
    return {
      monthly,
      today, dates, packages: packages.map(({ id, code, name }) => ({ id, code, name })), items, recs: recCounts(rows), summary: summaryOf(rows, items, packages.length, today, u),
      records: rows.filter((r) => mayOpen(r, u)).map((r) => ({ ...shape(r, u), findings: r.restricted ? [] : officeFindings(r.kind, r.data).length, ...(r.kind === 'consent' ? { consent: stateOf(r, items, today) } : {}), ...(r.kind === 'sample' ? { within: withinLimit(r.data) } : {}) })),
      not_yet: { om_handover: notYet('om_handover', dates, today), om_review: notYet('om_review', dates, today) },
      rounds: ROUNDS.map((x) => {
        const last = samples.filter((r) => x.of.includes(text(r.data, 'parameter'))).map((r) => text(r.data, 'sampled_on')).sort().pop() ?? null;
        return { label: x.label, every: x.every, last, next: last ? addDays(last, x.days) : null };
      }),
      can: { record: has(u, 'office.record'), approve: has(u, 'office.approve'), personal: sees(u) },
    };
  });

  /** The short lines shown on the project indicators, by Draft 11 code and by the earlier codes they replace. */
  app.get('/api/office/summary', async (req) => {
    const rows = await live(q), sum = summaryOf(rows, await linkedItems(q), (await packagesOf(q)).length, indiaDate(), req.user!);
    const out: Record<string, { tab: string; lines: string[] }> = {};
    for (const i of await draftIndicators(q)) if (sum[i.code]) for (const c of [i.code, ...i.earlier]) out[c] = { tab: OFFICE_FOR[i.code], lines: sum[i.code] };
    return { indicators: out };
  });

  app.get<{ Params: { id: string } }>('/api/office/:id', async (req, reply) => {
    const u = req.user!, r = await oneFor(q, u, req.params.id);
    if (r.restricted) { await event(q, r.id, u.id, 'opened'); await log(u, true, 'opened', { id: Number(r.id) }); reply.header('Cache-Control', 'no-store'); }
    const versions = OFFICE_FORMS[r.kind].approval ? await q<Row>(`${SELECT} WHERE r.ulb_id = ${U()} AND r.kind = $1 AND r.key = $2 AND r.status <> 'removed' ORDER BY r.version DESC`, [r.kind, r.key]) : [];
    const events = await q<{ at: unknown; action: string; note: string; detail: OfficeData; by_name: string | null }>(
      `SELECT e.at, e.action, e.note, e.detail, p.name AS by_name FROM office_events e LEFT JOIN users p ON p.id = e.by_user WHERE e.record_id = $1 AND e.ulb_id = ${U()} ORDER BY e.id`, [Number(r.id)]);
    return {
      record: shape(r, u, true), compared: ['eshs_report', 'grievance_report'].includes(r.kind) && sees(u) ? await compare(q, r.kind, r.data, await packagesOf(q)) : [],
      findings: officeFindings(r.kind, r.data), versions: versions.map((v) => ({ id: Number(v.id), version: v.version, status: v.status, decided_at: iso(v.decided_at) })),
      events: events.map((e) => ({ at: iso(e.at), action: e.action, note: e.note, by_name: e.by_name, before: e.action === 'changed' ? (sees(u) ? e.detail : officePublic(r.kind, e.detail)) : null })),
    };
  });

  app.post('/api/office', async (req) => {
    const u = req.user!, today = indiaDate();
    need(u, 'office.record');
    const b = parse(saveBody, req.body), form = OFFICE_FORMS[b.kind], files: { id: string; kind: string }[] = [];
    const data = officeClean(b.kind, readData(form.fields, b.data, files));
    const key = officeKey(b.kind, data), restricted = b.kind === 'worker_grievance' && data.category === 'harassment';
    const res = await locked(async (t) => {
      const old = b.id ? await oneFor(t, u, b.id, true) : null;
      if (old && old.restricted !== restricted) throw new HttpError(400, restricted ? 'Record harassment as a new grievance, so that nothing about it is shown to others, and remove this one.' : 'A restricted grievance stays restricted.');
      if (old && old.kind !== b.kind) throw new HttpError(400, 'This record is of another kind.');
      if (old && !['saved', 'draft', 'returned'].includes(old.status)) throw new HttpError(409, old.status === 'approved' ? 'An approved record is not changed. Start a new version.' : 'This record can no longer be changed.');
      if (old) { if (b.rev === undefined) throw new HttpError(400, 'Open the record again before saving.'); sameRev(old, b.rev); }
      const wait = notYet(b.kind, await datesOf(t), today);
      if (wait) throw new HttpError(409, wait);
      for (const f of files) if (!(await t(`SELECT 1 FROM files WHERE id = $1 AND kind = $2 AND ulb_id = ${U()}`, [f.id, f.kind])).length) throw new HttpError(400, 'An attached file was not found. Attach it again.');
      if (!data.package && form.fields.some((f) => f.key === 'package') && ['workers', 'contractor'].includes(form.tab) && (await packagesOf(t)).length) throw new HttpError(400, 'Not complete. Package: not filled.');
      if (data.incident && !(await t(`SELECT 1 FROM incidents WHERE ulb_id = ${U()} AND NOT restricted AND code = $1`, [data.incident])).length) throw new HttpError(400, 'No incident with that number was found.');
      if (data.outcome === 'none' && data.checked_on) {
        const diff = (await compare(t, b.kind, data, await packagesOf(t))).filter((x) => x.differs);
        if (diff.length) throw new HttpError(400, `The figures differ from the registers: ${diff.map((x) => `${x.what} ${x.report}, register ${x.register}`).join('; ')}. Say how they are settled.`);
      }
      if (data.package && !(await t(`SELECT 1 FROM project_packages WHERE ulb_id = ${U()} AND code = $1`, [data.package])).length) throw new HttpError(400, 'That package was not found.');
      for (const [f, kind] of [['consultation', 'consultation'], ['renews', 'consent']] as const) {
        if (!data[f]) continue;
        const x = /^\d{1,15}$/.test(text(data, f)) ? (await t<Row>(`SELECT * FROM office_records WHERE id = $1 AND ulb_id = ${U()} AND kind = $2 AND status IN ('saved', 'closed')`, [Number(data[f]), kind]))[0] : undefined;
        if (!x || Number(x.id) === b.id) throw new HttpError(400, `The ${kind} it points to was not found.`);
      }
      if (form.single) {
        const others = await t<Row>(`SELECT id, status FROM office_records WHERE ulb_id = ${U()} AND kind = $1 AND key = $2 AND status NOT IN ('superseded', 'removed') AND id <> $3`, [b.kind, key, b.id ?? 0]);
        const clash = others.find((o) => !form.approval || o.status !== 'approved' || old?.previous_id !== o.id);
        if (clash) throw new HttpError(409, form.approval && clash.status === 'approved' ? 'There is an approved one already. Open it and start a new version.' : `There is already a ${form.one}${key ? ' for this one' : ''}. Open it and change it.`);
        if (old?.previous_id && old.key !== key) throw new HttpError(400, 'A new version belongs to the same part as the earlier one.');
      }
      const missing = officeMissing(b.kind, data, today, form.approval && b.submit ? recCounts(await live(t)) : {});
      if ((!form.approval || b.submit) && missing.length) throw new HttpError(400, `Not complete. ${missing.slice(0, 6).join('. ')}${missing.length > 6 ? `, and ${missing.length - 6} more` : ''}.`);
      const status = form.approval ? (b.submit ? 'submitted' : old?.status === 'returned' ? 'returned' : 'draft') : 'saved';
      const sent = status === 'submitted';
      let id = b.id ?? 0;
      if (old) {
        const before = Object.fromEntries(Object.keys({ ...old.data, ...data }).filter((k) => canon(old.data[k]) !== canon(data[k])).map((k) => [k, old.data[k] ?? null]));
        // a recommendation already checked is checked again after a change
        await t(`UPDATE office_records SET data = $2, key = $3, status = $4, rev = rev + 1, updated_by = $5, updated_at = now(), submitted_by = CASE WHEN $6 THEN $5 ELSE submitted_by END, submitted_at = CASE WHEN $6 THEN now() ELSE submitted_at END,
                 decided_by = CASE WHEN $6 OR $4 = 'saved' THEN NULL ELSE decided_by END, decided_at = CASE WHEN $6 OR $4 = 'saved' THEN NULL ELSE decided_at END, reason = CASE WHEN $6 THEN '' ELSE reason END WHERE id = $1`,
          [id, JSON.stringify(data), key, status, u.id, sent]);
        if (Object.keys(before).length) await event(t, id, u.id, 'changed', '', before);
      } else {
        const [r] = await t<{ id: string }>(`INSERT INTO office_records (ulb_id, restricted, kind, key, status, data, created_by, updated_by, submitted_by, submitted_at) VALUES (${U()}, ${restricted}, $1, $2, $3, $4, $5, $5, CASE WHEN $6 THEN $5::uuid END, CASE WHEN $6 THEN now() END) RETURNING id`,
          [b.kind, key, status, JSON.stringify(data), u.id, sent]);
        id = Number(r.id);
        await event(t, id, u.id, 'added');
      }
      if (sent) await event(t, id, u.id, 'submitted');
      if (data.renews) {
        const closed = await t(`UPDATE office_records SET status = 'closed', reason = 'Renewed', rev = rev + 1, updated_at = now(), updated_by = $2 WHERE id = $1 AND ulb_id = ${U()} AND kind = 'consent' AND status = 'saved' RETURNING id`, [Number(data.renews), u.id]);
        if (closed.length) await event(t, data.renews, u.id, 'closed', 'Renewed');
      }
      return { id, status };
    });
    await log(u, restricted, b.id ? 'changed' : 'added', { id: res.id, kind: b.kind, status: res.status });
    return { ok: true, ...res };
  });

  app.post<{ Params: { id: string; act: string } }>('/api/office/:id/:act', async (req) => {
    const u = req.user!, act = req.params.act, b = parse(noteBody, req.body ?? {});
    if (!['approve', 'return', 'new-version', 'remove', 'close', 'check'].includes(act)) throw new HttpError(404, 'Not found.');
    need(u, ['approve', 'return', 'check'].includes(act) ? 'office.approve' : 'office.record');
    if (['return', 'remove', 'close'].includes(act) && b.reason.length < 3) throw new HttpError(400, 'Give the reason.');
    let restricted = false;
    const res = await locked(async (t) => {
      const r = await oneFor(t, u, req.params.id, true), id = Number(r.id);
      restricted = r.restricted;
      sameRev(r, b.rev);
      if (act === 'approve' || act === 'return') {
        if (r.status !== 'submitted') throw new HttpError(409, 'This record is not waiting for approval.');
        if (own(r, u)) throw new HttpError(403, 'You wrote or sent this record; another person must decide it.');
        if (act === 'approve') {
          const missing = officeMissing(r.kind, r.data, indiaDate(), recCounts(await live(t)));
          if (missing.length) throw new HttpError(409, `It cannot be approved yet. ${missing.slice(0, 6).join('. ')}.`);
          const old = await t<{ id: string }>(`UPDATE office_records SET status = 'superseded' WHERE ulb_id = ${U()} AND kind = $1 AND key = $2 AND status = 'approved' RETURNING id`, [r.kind, r.key]);
          for (const o of old) await event(t, o.id, u.id, 'superseded', `Replaced by version ${r.version}`);
        }
        await t(`UPDATE office_records SET status = $2, decided_by = $3, decided_at = now(), reason = $4, rev = rev + 1 WHERE id = $1`, [id, act === 'approve' ? 'approved' : 'returned', u.id, b.reason]);
        await event(t, id, u.id, act === 'approve' ? 'approved' : 'returned', b.reason);
        return { id };
      }
      if (act === 'check') {
        if (r.kind !== 'recommendation' || r.status !== 'saved' || r.data.done !== true) throw new HttpError(409, 'Only a recommendation marked as carried out is checked.');
        if (own(r, u)) throw new HttpError(403, 'You recorded this; another person must check it.');
        await t('UPDATE office_records SET decided_by = $2, decided_at = now(), rev = rev + 1 WHERE id = $1', [id, u.id]);
        await event(t, id, u.id, 'checked', b.reason);
        return { id };
      }
      if (act === 'new-version') {
        if (r.status !== 'approved') throw new HttpError(409, 'A new version starts from the approved one.');
        if ((await t(`SELECT 1 FROM office_records WHERE ulb_id = ${U()} AND kind = $1 AND key = $2 AND status IN ('draft', 'submitted', 'returned')`, [r.kind, r.key])).length) throw new HttpError(409, 'A new version is already being prepared.');
        const [{ v }] = await t<{ v: number }>(`SELECT max(version) + 1 AS v FROM office_records WHERE ulb_id = ${U()} AND kind = $1 AND key = $2`, [r.kind, r.key]);
        const [x] = await t<{ id: string }>(`INSERT INTO office_records (ulb_id, kind, key, version, status, data, previous_id, created_by, updated_by) VALUES (${U()}, $1, $2, $3, 'draft', $4, $5, $6, $6) RETURNING id`, [r.kind, r.key, Number(v), JSON.stringify(r.data), id, u.id]);
        await event(t, x.id, u.id, 'added', `Version ${v}, from version ${r.version}`);
        return { id: Number(x.id) };
      }
      if (act === 'close') {
        if (r.kind !== 'consent' || r.status !== 'saved') throw new HttpError(409, 'Only an open consent is closed.');
      } else {
        if (!['saved', 'draft', 'returned'].includes(r.status)) throw new HttpError(409, 'This record is kept; it cannot be removed.');
        const field = r.kind === 'consultation' ? 'consultation' : r.kind === 'consent' ? 'renews' : '';
        if (field && (await t(`SELECT 1 FROM office_records WHERE ulb_id = ${U()} AND status <> 'removed' AND data->>$1::text = $2 LIMIT 1`, [field, String(id)])).length) throw new HttpError(409, 'Another record points to this one. Change that one first.');
      }
      await t(`UPDATE office_records SET status = $2, reason = $3, rev = rev + 1, updated_by = $4, updated_at = now() WHERE id = $1`, [id, act === 'close' ? 'closed' : 'removed', b.reason, u.id]);
      await event(t, id, u.id, act === 'close' ? 'closed' : 'removed', b.reason);
      return { id };
    });
    await log(u, restricted, act.replace('-', '_'), { id: Number(req.params.id), reason: b.reason });
    return { ok: true, ...res };
  });
}
