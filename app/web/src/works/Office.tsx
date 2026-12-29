/**
 * Compliance → Office records: consultations and recommendations, environment, PIU, design check, O&M checklist; and every month
 * during works, the returns on workers and the contractor's two reports.
 * The fields and the "what is still missing" check come from shared/office.ts, so the form and the server always agree.
 */
import { useEffect, useRef, useState } from 'react';
import {
  CONSENT_ITEM, CONSENT_STATE, OFFICE_FORMS, OFFICE_STATUS, OFFICE_TABS, monthLabel, MONTH_STATE, monthsBack, needsIncident, officeFindings, openFindings, workerGrievance, type MonthState, officeClean, officeMissing, PIU_POSTS, quarterLabel, quartersAround, recState, shown, vacant, withinLimit,
  type ConsentState, type LinkedItem, type OfficeData, type OfficeField, type OfficeFile, type OfficeKind, type OfficeStatus, type OfficeTab, type RecCount,
} from 'shared';
import { api } from '../api.ts';
import { Icon } from '../ui.tsx';
import { Modal } from './Modal.tsx';
import { fmtDate, fmtTime, uploadFile, useGps } from './util.tsx';

interface Rec {
  id: number; kind: OfficeKind; key: string; version: number; rev: number; status: OfficeStatus; status_label: string; reason: string; restricted: boolean; findings?: number; data: OfficeData; updated_at: string; by_name: string | null;
  submitted_at: string | null; submitted_name: string | null; decided_at: string | null; decided_name: string | null; consent?: { state: ConsentState; until: string | null }; within?: boolean | null;
  can: { edit: boolean; remove: boolean; new_version: boolean; close: boolean; decide: boolean; check: boolean };
}
interface MonthRow { month: string; package: string; lines: { kind: OfficeKind; label: string; state: MonthState; note: string; due: string; id: number | null }[] }
interface Compared { what: string; report: string; register: string | null; differs: boolean; note?: string }
interface Data {
  monthly: MonthRow[];
  today: string; dates: { commissioned: string | null }; packages: { id: number; code: string; name: string }[]; items: Record<string, LinkedItem>; recs: RecCount; summary: Record<string, string[]>; records: Rec[];
  not_yet: Partial<Record<OfficeKind, string>>; rounds: { label: string; every: string; last: string | null; next: string | null }[]; can: { record: boolean; approve: boolean; personal: boolean };
}
export interface OfficeFocus { tab?: string; id?: number }
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const opt = (f: OfficeField | undefined, v: unknown) => f?.options?.find(([k]) => k === v)?.[1] ?? str(v);
const field = (kind: OfficeKind, key: string) => OFFICE_FORMS[kind].fields.find((f) => f.key === key);
const cap = (x: string) => x[0].toUpperCase() + x.slice(1);
const CODE: Record<OfficeTab, string> = { workers: 'W-04', contractor: 'contractor', design: 'P-01', recommendations: 'P-02', om: 'P-03', piu: 'P-04', environment: 'P-05' };

/** One record in a list: its name, a line below it, and where it stands. */
function lineOf(r: Rec, d: Data): { title: string; sub: string; chip: [string, string] } {
  const x = r.data, st: [string, string] = [OFFICE_STATUS[r.status].tone, r.status_label];
  const pk = x.package ? ` · ${str(x.package)}` : '', found = officeFindings(r.kind, x).length, follow: [string, string] | null = found ? (openFindings(r.kind, x) ? ['bad', `${found} to put right`] : ['due', 'Put right']) : null;
  switch (r.kind) {
    case 'consultation': return { title: `${str(x.venue)}, ward ${x.ward}`, sub: `${fmtDate(str(x.held_on))} · ${Number(x.women) + Number(x.men) + Number(x.other)} people (${x.women} women) · ${((x.groups as string[]) ?? []).map((g) => opt(field('consultation', 'groups'), g)).join(', ')}`, chip: ['none', opt(field('consultation', 'method'), x.method)] };
    case 'nts': return { title: 'ESIA summary in Telugu', sub: `Published ${fmtDate(str(x.published_on))} · comments until ${fmtDate(str(x.comment_until))}`, chip: st };
    case 'recommendation': return { title: str(x.text), sub: `${opt(field('recommendation', 'phase'), x.phase)} · ${opt(field('recommendation', 'group'), x.group)}${x.responsible ? ` · ${x.responsible}` : ''}${x.reference ? ` · ${opt(field('recommendation', 'reflected_in'), x.reflected_in)} ${x.reference}` : ''}`,
      chip: !x.decision ? ['due', 'To decide'] : r.decided_at ? ['ok', 'Carried out, checked'] : x.done === true ? ['wait', 'Carried out, to check'] : [x.decision === 'not' ? 'none' : 'ok', opt(field('recommendation', 'decision'), x.decision)] };
    case 'consent': { const c = r.consent!; return { title: x.type === 'other' ? str(x.type_other) : opt(field('consent', 'type'), x.type), sub: `${str(x.covers)}${x.issuer ? ` · ${x.issuer}, ${x.ref}` : x.use_item ? ' · paper under Compliance items' : ''}${x.needed_by && (c.state === 'needed' || c.state === 'applied') ? ` · needed by ${fmtDate(str(x.needed_by))}` : ''}`, chip: [CONSENT_STATE[c.state].tone, CONSENT_STATE[c.state].label + (c.until ? ` · until ${fmtDate(c.until)}` : '')] }; }
    case 'screening': return { title: str(x.package) || 'Whole project', sub: `Screened ${fmtDate(str(x.screened_on))} · ${str(x.found)}`, chip: st };
    case 'sample': return { title: `${x.parameter === 'other' ? str(x.parameter_other) : opt(field('sample', 'parameter'), x.parameter)}: ${x.value} ${x.unit}`, sub: `${str(x.location)} · ${fmtDate(str(x.sampled_on))} · limit ${limitText(x)}${x.accredited === false ? ' · laboratory not NABL-accredited' : ''}`,
      chip: r.within === false ? (x.corrected_on ? ['due', 'Outside the limit, put right'] : ['bad', 'Outside the limit']) : ['ok', 'Within the limit'] };
    case 'staff': { const p = (x.posts as OfficeData[]) ?? [], v = vacant(x); return { title: quarterLabel(r.key), sub: `${p.reduce((a, y) => a + Number(y.filled ?? 0), 0)} of ${p.reduce((a, y) => a + Number(y.approved ?? 0), 0)} posts filled`, chip: v ? ['due', `${v} vacant`] : ['ok', 'All filled'] }; }
    case 'gaps': return { title: `Assessed ${fmtDate(str(x.assessed_on))}`, sub: str(x.gaps).replace(/\n+/g, ' · '), chip: st };
    case 'training': return { title: str(x.title), sub: `${quarterLabel(str(x.quarter))} · ${str(x.target)}${x.held_on ? ` · ${x.attended} attended` : ''}`, chip: x.held_on ? ['ok', `Held ${fmtDate(str(x.held_on))}`] : quartersAround(d.today, 0, 0)[0] > str(x.quarter) ? ['bad', 'Not held in its quarter'] : ['due', 'Planned'] };
    case 'manual': return { title: `${str(x.title) || 'Operations manual'}${x.edition ? ` (${x.edition})` : ''}`, sub: when(r), chip: st };
    case 'manual_review': return { title: `Reviewed ${fmtDate(str(x.reviewed_on))}`, sub: str(x.changes), chip: st };
    case 'design': return { title: `Design check${x.dpr_version ? `: DPR ${x.dpr_version}` : ''}`, sub: when(r), chip: st };
    case 'om_handover': return { title: str(x.part) || 'Handover check', sub: when(r), chip: st };
    case 'om_review': return { title: `12-month review${r.status === 'approved' ? (['technical_in', 'institutional_in', 'financial_in'].every((k) => x[k] === 'yes') ? ': the concept is in practice' : ': not fully in practice') : ''}`, sub: when(r), chip: st };
    case 'welfare': return { title: `${monthLabel(str(x.month))}${pk}`, sub: `${x.workers} workers (${x.women} women) · ${x.checked_on ? `checked ${fmtDate(str(x.checked_on))}` : 'not checked yet'}`, chip: !x.checked_on ? ['due', 'To check'] : follow ?? ['ok', 'Checked'] };
    case 'interview': return { title: `Interview, ${fmtDate(str(x.on))}${pk}`, sub: `${opt(field('interview', 'gender'), x.gender)}${x.worker_ref ? ` · ${x.worker_ref}` : ''}${needsIncident(r.kind, x) ? (x.incident ? ` · ${x.incident}` : ' · report it as a serious incident') : ''}`, chip: follow ?? ['ok', 'Nothing to follow up'] };
    case 'labour_terms': return { title: `${monthLabel(str(x.month))}${pk}`, sub: `Checked ${fmtDate(str(x.checked_on))}`, chip: follow ?? ['ok', 'In order'] };
    case 'camp': return { title: `${str(x.camp)}${pk}`, sub: `Inspected ${fmtDate(str(x.on))}${x.closed_camp ? ' · camp closed since' : ''}`, chip: follow ?? ['ok', 'Passed'] };
    case 'worker_grievance': { const w = workerGrievance(x, d.today), c = (OFFICE_FORMS.worker_grievance.fields.find((f) => f.key === 'category')!.options!.find(([k]) => k === x.category)?.[1] ?? '');
      return { title: r.restricted ? 'Restricted case' : c, sub: `Received ${fmtDate(str(x.received_on))}${pk}${r.restricted ? ' · every opening is recorded' : ''}`, chip: ({ closed: ['ok', 'Resolved'], escalate: ['bad', 'Pass it on'], late: ['bad', 'Over 1 day'], passed: ['bad', 'Passed on, still open'], open: ['due', 'Open'] } as Record<string, [string, string]>)[w] }; }
    case 'eshs_report': case 'grievance_report': return { title: `${monthLabel(str(x.month))}${pk}`, sub: x.checked_on ? `Checked ${fmtDate(str(x.checked_on))}` : 'Not checked against the registers yet', chip: !x.checked_on ? ['due', 'To check'] : x.outcome === 'open' ? ['bad', 'Differences to settle'] : ['ok', x.outcome === 'settled' ? 'Differences settled' : 'No difference'] };
    default: return { title: cap(OFFICE_FORMS[r.kind].one), sub: when(r), chip: st };
  }
}
const when = (r: Rec) => `Version ${r.version} · ${r.status === 'approved' ? `approved by ${r.decided_name ?? '—'}, ${fmtTime(r.decided_at)}` : r.status === 'submitted' ? `sent by ${r.submitted_name ?? '—'}, ${fmtTime(r.submitted_at)}` : r.status === 'returned' ? `returned: ${r.reason}` : `last change ${fmtTime(r.updated_at)}`}`;
const limitText = (x: OfficeData) => (x.limit_type === 'min' ? `at least ${x.limit_low}` : x.limit_type === 'range' ? `${x.limit_low} to ${x.limit}` : `at most ${x.limit}`);
const ITEM_STATE: Record<LinkedItem['status'], string> = { none: 'not submitted yet', submitted: 'waiting for verification', verified: 'verified', rejected: 'rejected' };
const Chip = ({ c }: { c: [string, string] }) => <span className={`pchip ${c[0]}`}>{c[1]}</span>;

export function OfficePage({ focus, onChanged, onItems }: { focus?: OfficeFocus | null; onChanged: () => void; onItems: () => void }) {
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState<OfficeTab>('recommendations');
  const [open, setOpen] = useState<number | null>(null);
  const [edit, setEdit] = useState<{ kind: OfficeKind; rec?: Rec } | null>(null);
  const [preset, setPreset] = useState<OfficeData>({});
  const [tick, setTick] = useState(0);
  useEffect(() => { if (!focus) return; if (OFFICE_TABS.some((t) => t.key === focus.tab)) setTab(focus.tab as OfficeTab); setOpen(focus.id ?? null); }, [focus]);
  useEffect(() => { api<Data>('/api/office').then(setD).catch((e) => setErr((e as Error).message)); }, [tick]);
  const done = () => { setTick((t) => t + 1); onChanged(); };
  if (!d) return <div className="page"><div className="sc">{err ? <p className="error">{err}</p> : <p className="muted">Loading…</p>}</div></div>;
  const t = OFFICE_TABS.find((x) => x.key === tab)!;
  const add = (kind: OfficeKind, x: OfficeData = {}) => { setPreset(x); setEdit({ kind }); };
  const kinds = (Object.keys(OFFICE_FORMS) as OfficeKind[]).filter((k) => OFFICE_FORMS[k].tab === tab);
  const mine = (k: OfficeTab) => d.records.filter((r) => OFFICE_FORMS[r.kind].tab === k && (r.can.decide || r.can.check || (r.status === 'returned' && r.can.edit))).length;
  return (
    <div className="page"><div className="sc of">
      <div className="sc-head"><div><span className="ms-kicker">{t.monthly ? 'Every month during works' : 'Before works start'}</span><h2>Office records</h2>
        <p className="muted small">Kept by the PIU. The operations manual, the design check and the O&M checklist are approved by the Commissioner; an approved record is changed only by a new version.</p></div></div>
      <div className="of-tabs" role="tablist">{OFFICE_TABS.map((x) => <button key={x.key} role="tab" aria-selected={tab === x.key} className={tab === x.key ? 'on' : ''} onClick={() => setTab(x.key)}>{x.label}{mine(x.key) > 0 && <b className="count">{mine(x.key)}</b>}</button>)}</div>
      <div className="of-sum"><p>{t.hint}</p><ul>{(d.summary[CODE[tab]] ?? []).map((l) => <li key={l}>{l}</li>)}</ul></div>
      {t.monthly && <Monthly tab={tab} d={d} onOpen={setOpen} onAdd={add} />}
      {kinds.map((k) => <Section key={k} kind={k} d={d} onOpen={setOpen} onAdd={() => add(k)} onItems={onItems} />)}
      {open !== null && !edit && <Detail id={open} d={d} onOpen={setOpen} onClose={() => setOpen(null)} onEdit={(rec) => setEdit({ kind: rec.kind, rec })} onDone={done} />}
      {edit && <EditForm key={edit.rec?.id ?? edit.kind} kind={edit.kind} rec={edit.rec} preset={preset} d={d} onClose={() => setEdit(null)} onSaved={(id) => { setEdit(null); setOpen(edit.rec ? id : null); done(); }} />}
    </div></div>
  );
}

/** Which of the month's forms are filled, due or late. */
function Monthly({ tab, d, onOpen, onAdd }: { tab: OfficeTab; d: Data; onOpen: (id: number) => void; onAdd: (k: OfficeKind, x: OfficeData) => void }) {
  const rows = d.monthly.map((m) => ({ ...m, lines: m.lines.filter((l) => OFFICE_FORMS[l.kind].tab === tab) }));
  if (!rows.length) return <section className="ms-card of-sec"><p className="ms-empty">The monthly forms are asked from the month the works start, or from the change-over month if one is set in Masters. You can add records before that.</p></section>;
  const heads = rows[0].lines, pk = rows.some((r) => r.package);
  return (
    <section className="ms-card of-sec"><div className="of-sec-h"><div><h3>Month by month</h3><p className="muted small">The forms for a month are due early in the next one.</p></div></div>
      <div className="table-wrap"><table className="ms-table of-months"><thead><tr><th>Month</th>{pk && <th>Package</th>}{heads.map((l) => <th key={l.kind}>{l.label}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.month + r.package}><td>{monthLabel(r.month)}</td>{pk && <td>{r.package}</td>}{r.lines.map((l) => {
          const go = l.id ? () => onOpen(l.id!) : d.can.record && l.state !== 'filled' ? () => onAdd(l.kind, { ...(OFFICE_FORMS[l.kind].fields.some((f) => f.key === 'month') ? { month: r.month } : {}), ...(r.package ? { package: r.package } : {}) }) : null;
          const inner = <><Chip c={[MONTH_STATE[l.state].tone, MONTH_STATE[l.state].label]} /><small>{l.note || (l.state === 'due' || l.state === 'late' ? `by ${fmtDate(l.due)}` : '')}</small></>;
          return <td key={l.kind}>{go ? <button className="of-cell" title={l.id ? 'Open it' : 'Fill it'} onClick={go}>{inner}</button> : <span className="of-cell">{inner}</span>}</td>;
        })}</tr>)}</tbody></table></div></section>
  );
}
/** The contractor's figures beside those of the registers. */
function CompareTable({ rows }: { rows: Compared[] }) {
  return <div className="table-wrap"><table className="ms-table"><thead><tr><th>Figure</th><th>Report</th><th>Register</th><th /></tr></thead>
    <tbody>{rows.map((c) => <tr key={c.what}><td>{c.what}{c.note && <div className="muted small">{c.note}</div>}</td><td>{c.report}</td><td>{c.register ?? '—'}</td><td>{c.register === null ? <span className="muted small">Not compared</span> : <Chip c={c.differs ? ['bad', 'Differs'] : ['ok', 'Same']} />}</td></tr>)}</tbody></table></div>;
}

function Section({ kind, d, onOpen, onAdd, onItems }: { kind: OfficeKind; d: Data; onOpen: (id: number) => void; onAdd: () => void; onItems: () => void }) {
  const f = OFFICE_FORMS[kind], [all, setAll] = useState(false), [ph, setPh] = useState('');
  const wait = d.not_yet[kind];
  let rows = d.records.filter((r) => r.kind === kind);
  if (kind === 'staff') rows = [...rows].sort((a, b) => b.key.localeCompare(a.key));
  if (kind === 'sample') rows = [...rows].sort((a, b) => str(b.data.sampled_on).localeCompare(str(a.data.sampled_on)));
  if (kind === 'worker_grievance') rows = [...rows].sort((a, b) => str(b.data.received_on).localeCompare(str(a.data.received_on)));
  if (OFFICE_FORMS[kind].tab === 'workers' || OFFICE_FORMS[kind].tab === 'contractor') { if (kind !== 'worker_grievance') rows = [...rows].sort((a, b) => str(b.data.month ?? b.data.on).localeCompare(str(a.data.month ?? a.data.on))); }
  if (f.closed && !d.can.personal) return <section className="ms-card of-sec"><div className="of-sec-h"><h3>{f.label}</h3></div><p className="ms-empty">Shown only to those who record, check or approve.</p></section>;
  if (kind === 'recommendation' && ph) rows = rows.filter((r) => (ph === 'open' ? !r.data.decision : r.data.phase === ph));
  const full = f.single === true && rows.length > 0;
  const linked = kind === 'consent' ? Object.values(CONSENT_ITEM).map((k) => d.items[k]) : kind === 'sample' ? [d.items.env_monitoring] : [];
  return (
    <section className="ms-card of-sec">
      <div className="of-sec-h"><div><h3>{f.label}</h3>{f.help && <p className="muted small">{f.help}</p>}</div>
        {d.can.record && !wait && !full && <button className="ms-btn" onClick={onAdd}>+ Add</button>}</div>
      {wait && !rows.length ? <p className="ms-empty">{wait}</p> : <>
        {kind === 'recommendation' && (rows.length > 0 || ph) && <div className="chips of-pick">{([['', 'All'], ['open', 'To decide'], ...field(kind, 'phase')!.options!] as [string, string][]).map(([k, l]) => <button key={k} aria-pressed={ph === k} className={`chip ${ph === k ? 'on' : ''}`} onClick={() => setPh(k)}>{l}</button>)}</div>}
        {kind === 'sample' && <Rounds d={d} />}
        {linked.filter(Boolean).map((i) => <p key={i.key} className="of-link small"><Icon name="compliance" size={15} /><span>Also kept under <button className="link" onClick={onItems}>Compliance items</button>: {i.name}, {ITEM_STATE[i.status]}{i.reference && `, ${i.reference}`}{i.valid_to && `, valid until ${fmtDate(i.valid_to)}`}</span></p>)}
        {!rows.length ? <p className="ms-empty">{ph ? 'None here.' : 'Nothing recorded yet.'}</p> : (
          <ul className="of-list">{(all ? rows : rows.slice(0, 8)).map((r) => { const l = lineOf(r, d); return <li key={r.id}><button onClick={() => onOpen(r.id)}><span className="grow"><b>{l.title}</b><small>{l.sub}</small></span><Chip c={l.chip} /></button></li>; })}</ul>
        )}
        {rows.length > 8 && <button className="link of-more" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</button>}
      </>}
    </section>
  );
}

/** What is sampled, how often (SS-48), and when it was last done. */
function Rounds({ d }: { d: Data }) {
  return <details className="of-rounds"><summary>How often each is sampled (service standard SS-48, proposed)</summary>
    <ul>{d.rounds.map((r) => <li key={r.label}><b>{r.label}</b> {r.every}<span className={r.next && r.next < d.today ? 'due-t' : 'muted'}>{r.last ? `last ${fmtDate(r.last)}, next by ${fmtDate(r.next)}` : 'no result yet'}</span></li>)}</ul></details>;
}

const Files = ({ v }: { v: unknown }) => <>{((v as OfficeFile[]) ?? []).map((f) => <a key={f.id} className="of-file" href={`/api/files/${f.id}`} target="_blank" rel="noreferrer">{f.name || 'file'}</a>)}</>;
function Value({ f, v, d }: { f: OfficeField; v: unknown; d: Data }) {
  if (v === undefined || v === null || v === '') return <span className="muted">—</span>;
  if (f.type === 'date') return <>{fmtDate(String(v))}</>;
  if (f.type === 'yesno') return <>{v ? 'Yes' : <b className="bad-t">No</b>}</>;
  if (f.type === 'choice') return <>{opt(f, v)}</>;
  if (f.type === 'multi') return <>{(v as string[]).map((x) => opt(f, x)).join(', ')}</>;
  if (f.type === 'month') return <>{monthLabel(String(v))}</>;
  if (f.type === 'quarter') return <>{quarterLabel(String(v))}</>;
  if (f.type === 'file' || f.type === 'photos') return <Files v={v} />;
  if (f.type === 'consultation' || f.type === 'consent') { const r = d.records.find((x) => x.id === Number(v)); return <>{r ? lineOf(r, d).title : `Record ${v}`}</>; }
  if (f.type === 'rows') return <div className="table-wrap"><table className="ms-table of-rows"><thead><tr>{f.cols!.map((c) => <th key={c.key}>{c.label}</th>)}</tr></thead><tbody>{(v as OfficeData[]).map((r, i) => <tr key={i}>{f.cols!.map((c) => <td key={c.key}><Value f={c} v={r[c.key]} d={d} /></td>)}</tr>)}</tbody></table></div>;
  return <span className="of-text">{String(v)}</span>;
}

function RecsNote({ kind, d }: { kind: OfficeKind; d: Data }) {
  const r = recState(kind, d.recs);
  if (!r) return null;
  const ok = r.total > 0 && !r.open;
  return <p className={`of-auto ${ok ? 'ok' : 'due'}`}><b>Counted by the app:</b> {r.total ? `recommendations decided for this phase: ${r.decided} of ${r.total}.` : 'no recommendation of this phase is in the register yet.'}{!ok && ' It cannot be sent for approval before they are all decided.'}</p>;
}

function Detail({ id, d, onOpen, onClose, onEdit, onDone }: { id: number; d: Data; onOpen: (id: number) => void; onClose: () => void; onEdit: (r: Rec) => void; onDone: () => void }) {
  const [x, setX] = useState<{ record: Rec; compared: Compared[]; findings: string[]; versions: { id: number; version: number; status: OfficeStatus; decided_at: string | null }[]; events: { at: string; action: string; note: string; by_name: string | null; before: OfficeData | null }[] } | null>(null);
  const [msg, setMsg] = useState(''), [reason, setReason] = useState(''), [ask, setAsk] = useState<'' | 'remove' | 'close'>(''), [busy, setBusy] = useState(false), [tick, setTick] = useState(0);
  useEffect(() => { setX(null); setMsg(''); setAsk(''); setReason(''); api<NonNullable<typeof x>>(`/api/office/${id}`).then(setX).catch((e) => setMsg((e as Error).message)); }, [id, tick]);
  if (!x) return <Modal title="Office record" onClose={onClose}>{msg ? <p className="error">{msg}</p> : <p className="muted">Loading…</p>}</Modal>;
  const r = x.record, form = OFFICE_FORMS[r.kind], full = d.records.find((y) => y.id === r.id);
  const act = async (a: string) => {
    setBusy(true); setMsg('');
    try { const y = await api<{ id: number }>(`/api/office/${r.id}/${a}`, { reason, rev: r.rev }); onDone(); if (a === 'remove') onClose(); else if (y.id !== r.id) onOpen(y.id); else setTick((t) => t + 1); }
    catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  const ACT: Record<string, string> = { added: 'Recorded', changed: 'Changed', submitted: 'Sent for approval', approved: 'Approved', returned: 'Returned', superseded: 'Replaced', closed: 'Closed', removed: 'Removed', checked: 'Checked', opened: 'Opened' };
  const item = r.kind === 'consent' && r.data.use_item === true ? d.items[CONSENT_ITEM[str(r.data.type)]] : null;
  return (
    <Modal size="large" title={`${cap(form.one)}${form.approval ? ` · version ${r.version}` : ''}`} onClose={onClose} footer={<>
      {r.can.remove && ask !== 'remove' && <button className="btn" onClick={() => { setAsk('remove'); setReason(''); }}>Remove</button>}
      {r.can.close && ask !== 'close' && <button className="btn" onClick={() => { setAsk('close'); setReason(''); }}>Close this consent</button>}
      <span className="grow" />
      {r.can.new_version && !d.records.some((y) => y.kind === r.kind && y.key === r.key && y.id !== r.id) && <button className="btn" disabled={busy} onClick={() => act('new-version')}>Start a new version</button>}
      {r.can.check && <button className="btn primary" disabled={busy} onClick={() => act('check')}>Checked: it is carried out</button>}
      {r.can.edit && <button className="btn primary" onClick={() => onEdit(r)}>{r.kind === 'recommendation' && !r.data.decision ? 'Record the decision' : r.kind === 'training' && !r.data.held_on ? 'Change, or record that it was held' : r.kind === 'worker_grievance' && !r.data.closed_on ? 'Record what was done' : ['welfare', 'eshs_report', 'grievance_report'].includes(r.kind) && !r.data.checked_on ? 'Check it' : 'Change'}</button>}
    </>}>
      <div className="of-det">
        <div className="of-det-top">{full ? <Chip c={lineOf({ ...full, ...r, consent: full.consent, within: full.within }, d).chip} /> : <Chip c={[OFFICE_STATUS[r.status].tone, r.status_label]} />}<span className="muted small">{form.approval ? when(r) : `Last change ${fmtTime(r.updated_at)} by ${r.by_name ?? '—'}`}</span></div>
        {(r.status === 'returned' || r.status === 'closed' || r.status === 'removed') && r.reason && <p className="of-auto due"><b>{r.status_label}:</b> {r.reason}</p>}
        {r.restricted && <p className="of-auto due"><b>Restricted.</b> Only the PIU Officer and the PDMC open this case, and every opening is recorded.</p>}
        {x.findings.length > 0 && <div className={`of-auto ${r.data.corrected_on ? 'ok' : 'due'}`}><b>{r.data.corrected_on ? 'Found, and put right:' : 'To put right:'}</b> {x.findings.join('; ')}.{needsIncident(r.kind, r.data) && !r.data.incident && ' Report it under Incidents as child or forced labour, then enter its number here.'}</div>}
        {x.compared.length > 0 && <CompareTable rows={x.compared} />}
        {['draft', 'submitted', 'returned'].includes(r.status) && <RecsNote kind={r.kind} d={d} />}
        {item && <div className="of-auto ok"><b>Paper under Compliance items:</b> {item.name}, {ITEM_STATE[item.status]}{item.reference && `, ${item.reference}`}{item.valid_to && `, valid until ${fmtDate(item.valid_to)}`} <Files v={item.files} /></div>}
        {r.kind === 'consent' && r.data.type === 'tree' && r.data.trees_felled !== undefined && Number(r.data.saplings_planted ?? 0) < 10 * Number(r.data.trees_felled) && <p className="of-auto due">Planted {Number(r.data.saplings_planted ?? 0)} saplings for {Number(r.data.trees_felled)} trees felled; SS-49 asks for at least {10 * Number(r.data.trees_felled)}.</p>}
        <dl className="of-dl">{form.fields.filter((f) => shown(f, r.data)).map((f) => (f.personal && !d.can.personal ? null : <div key={f.key} className={f.type === 'rows' ? 'wide' : ''}>{f.section && <h4>{f.section}</h4>}<dt>{f.label}</dt><dd><Value f={f} v={r.data[f.key]} d={d} /></dd></div>))}</dl>
        {!d.can.personal && form.fields.some((f) => f.personal || f.cols?.some((c) => c.personal)) && <p className="muted small">Names, photos and signed lists are shown only to those who record, check or approve.</p>}
        {ask && <div className="pc-form"><label className="field">{ask === 'remove' ? 'Why is it removed? (kept in the history)' : 'Why is it closed?'}<input value={reason} onChange={(e) => setReason(e.target.value)} /></label><div className="row-btns"><button className="btn" onClick={() => setAsk('')}>Cancel</button><button className="btn danger" disabled={busy} onClick={() => act(ask)}>{ask === 'remove' ? 'Remove' : 'Close'}</button></div></div>}
        {r.can.decide && <div className="pc-form"><label className="field">Remark (needed to return it)<textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></label><div className="row-btns"><button className="btn danger" disabled={busy} onClick={() => act('return')}>Return to the PIU</button><button className="btn primary" disabled={busy} onClick={() => act('approve')}>Approve</button></div></div>}
        {msg && <p className="error">{msg}</p>}
        {x.versions.length > 1 && <div><b className="small">Versions</b><div className="chips">{x.versions.map((v) => <button key={v.id} className={`chip ${v.id === r.id ? 'on' : ''}`} onClick={() => onOpen(v.id)}>{v.version} · {OFFICE_STATUS[v.status].label}</button>)}</div></div>}
        <details><summary className="small">History</summary><ol className="ca-hist">{x.events.map((e, i) => <li key={i}><b>{ACT[e.action] ?? e.action}</b> · {e.by_name ?? '—'} · <span className="muted">{fmtTime(e.at)}</span>{e.note && <div className="small">“{e.note}”</div>}
          {e.before && Object.keys(e.before).length > 0 && <div className="small of-before">{form.fields.filter((f) => f.key in e.before!).map((f) => <div key={f.key}><span className="muted">{f.label}, before:</span> {f.type === 'rows' ? `${((e.before![f.key] as unknown[]) ?? []).length} lines` : <Value f={f} v={e.before![f.key]} d={d} />}</div>)}</div>}</li>)}</ol></details>
      </div>
    </Modal>
  );
}

function start(kind: OfficeKind, d: Data): OfficeData {
  if (kind !== 'staff') return {};
  const last = d.records.filter((r) => r.kind === 'staff').sort((a, b) => b.key.localeCompare(a.key))[0];
  return { posts: last ? (last.data.posts as OfficeData[]).map(({ field_days: _f, ...p }) => p) : PIU_POSTS.map((post) => ({ post })) };
}

function EditForm({ kind, rec, preset, d, onClose, onSaved }: { kind: OfficeKind; rec?: Rec; preset: OfficeData; d: Data; onClose: () => void; onSaved: (id: number) => void }) {
  const form = OFFICE_FORMS[kind];
  const [v, setV] = useState<OfficeData>(() => rec?.data ?? { ...start(kind, d), ...(d.packages.length === 1 && ['workers', 'contractor'].includes(form.tab) ? { package: d.packages[0].code } : {}), ...preset });
  const [compared, setCompared] = useState<Compared[]>([]);
  useEffect(() => { if (rec && form.tab === 'contractor') api<{ compared: Compared[] }>(`/api/office/${rec.id}`).then((x) => setCompared(x.compared)).catch(() => {}); }, []);
  const [tried, setTried] = useState(false), [msg, setMsg] = useState(''), [busy, setBusy] = useState(false), [uploading, setUploading] = useState(0);
  const { gps } = useGps(form.fields.some((f) => f.type === 'photos'));
  const clean = officeClean(kind, v), missing = officeMissing(kind, clean, d.today, d.recs);
  const set = (k: string, x: unknown) => setV((o) => {
    const y = { ...o, [k]: x };
    // the same measurement usually has the same unit and limit as last time
    if (kind === 'sample' && k === 'parameter') { const p = d.records.find((r) => r.kind === 'sample' && r.data.parameter === x); if (p && !o.limit_type) for (const f of ['unit', 'limit_type', 'limit', 'limit_low', 'limit_source', 'lab', 'accredited']) if (y[f] === undefined && p.data[f] !== undefined) y[f] = p.data[f]; }
    return y;
  });
  const save = async (submit: boolean) => {
    setTried(true); setMsg('');
    if ((submit || !form.approval) && missing.length) return;
    setBusy(true);
    try { const r = await api<{ id: number }>('/api/office', { kind, id: rec?.id, rev: rec?.rev, data: clean, submit }); onSaved(r.id); } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  const within = kind === 'sample' ? withinLimit(clean) : null;
  return (
    <Modal size="large" title={rec ? `Change: ${form.one}` : `Add: ${form.one}`} onClose={onClose} footer={<>
      {msg && <span className="error">{msg}</span>}<span className="grow" /><button className="btn" onClick={onClose}>Cancel</button>
      {form.approval ? <><button className="btn" disabled={busy || uploading > 0} onClick={() => save(false)}>Save draft</button><button className="btn primary" disabled={busy || uploading > 0} onClick={() => save(true)}>Send to the Commissioner</button></>
        : <button className="btn primary" disabled={busy || uploading > 0} onClick={() => save(false)}>{uploading ? 'Uploading…' : 'Save'}</button>}
    </>}>
      <div className="of-form">
        {form.help && <p className="muted small wide">{form.help}</p>}
        <div className="wide"><RecsNote kind={kind} d={d} /></div>
        {form.fields.filter((f) => shown(f, v)).map((f) => <Input key={f.key} f={f} v={v[f.key]} data={v} d={d} self={rec?.id} gps={gps} onChange={(x) => set(f.key, x)} onBusy={(n) => setUploading((u) => u + n)} />)}
        {compared.length > 0 && <div className="wide"><b className="small">As saved, beside the registers</b><CompareTable rows={compared} /></div>}
        {within !== null && <p className={`of-auto wide ${within ? 'ok' : 'due'}`}>{within ? 'The result is within the limit.' : 'The result is outside the limit: write the action taken.'}</p>}
        {(tried || form.approval) && missing.length > 0 && <div className={`of-miss wide ${tried ? 'bad' : ''}`}><b>{form.approval ? 'Before it can be sent for approval:' : 'Still to fill:'}</b><ul>{missing.slice(0, 12).map((m) => <li key={m}>{m}</li>)}{missing.length > 12 && <li>and {missing.length - 12} more</li>}</ul></div>}
      </div>
    </Modal>
  );
}

function Input({ f, v, data, d, self, gps, onChange, onBusy, small }: { f: OfficeField; v: unknown; data: OfficeData; d: Data; self?: number; gps: ReturnType<typeof useGps>['gps']; onChange: (v: unknown) => void; onBusy: (n: number) => void; small?: boolean }) {
  const must = typeof f.need === 'function' ? f.need(data) : f.need;
  const label = <span>{f.label}{!must && f.type !== 'rows' && !small && !/optional/i.test(f.label) && <i className="muted"> (optional)</i>}</span>;
  const hint = f.hint && <small className="muted">{f.hint}</small>;
  const wide = ['area', 'rows', 'multi', 'file', 'photos'].includes(f.type) || f.label.length > 45;
  const wrap = (inner: React.ReactNode, group = false) => <>{f.section && <h4 className="wide">{f.section}</h4>}{group ? <div className={`field ${wide ? 'wide' : ''}`} role="group" aria-label={f.label}>{label}{inner}{hint}</div> : <label className={`field ${wide ? 'wide' : ''}`}>{label}{inner}{hint}</label>}</>;
  const pick = (options: readonly (readonly [string, string])[], none = 'Choose…') => wrap(<select value={str(v)} onChange={(e) => onChange(e.target.value || undefined)}><option value="">{none}</option>{options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>);
  switch (f.type) {
    case 'area': return wrap(<textarea rows={3} value={str(v)} onChange={(e) => onChange(e.target.value)} />);
    case 'date': return wrap(<input type="date" max={f.past ? d.today : undefined} value={str(v)} onChange={(e) => onChange(e.target.value || undefined)} />);
    case 'number': return wrap(<Num v={v} whole={f.whole} onChange={onChange} />);
    case 'choice': return pick(f.options!);
    case 'package': return pick(d.packages.map((p) => [p.code, `${p.code} · ${p.name}`]), d.packages.length ? 'None' : 'No packages entered yet');
    case 'month': { const ms = monthsBack('2026-01', d.today.slice(0, 7), 12); return pick((v && !ms.includes(str(v)) ? [str(v), ...ms] : ms).map((k) => [k, monthLabel(k)])); }
    case 'quarter': { const qs = quartersAround(d.today, 4, 8); return pick((v && !qs.includes(str(v)) ? [str(v), ...qs] : qs).map((k) => [k, quarterLabel(k)])); }
    case 'consultation': case 'consent': return pick(d.records.filter((r) => r.kind === f.type && r.id !== self && (r.status === 'saved' || String(r.id) === v)).map((r) => { const l = lineOf(r, d); return [String(r.id), `${l.title} · ${l.sub}`.slice(0, 90)]; }), f.type === 'consent' ? 'No' : 'Choose…');
    case 'yesno': return wrap(<div className="of-yn">{([[true, 'Yes'], [false, 'No']] as const).map(([k, l]) => <button key={l} type="button" aria-pressed={v === k} className={`chip ${v === k ? 'on' : ''}`} onClick={() => onChange(v === k ? undefined : k)}>{l}</button>)}</div>, true);
    case 'multi': return wrap(<div className="chips">{f.options!.map(([k, l]) => { const on = ((v as string[]) ?? []).includes(k); return <button key={k} type="button" aria-pressed={on} className={`chip ${on ? 'on' : ''}`} onClick={() => onChange(on ? (v as string[]).filter((x) => x !== k) : [...((v as string[]) ?? []), k])}>{l}</button>; })}</div>, true);
    case 'file': case 'photos': return wrap(<FileInput photo={f.type === 'photos'} v={(v as OfficeFile[]) ?? []} gps={gps} onChange={onChange} onBusy={onBusy} />, true);
    case 'rows': { const rows = (v as OfficeData[]) ?? []; return wrap(<div className="of-lines">{rows.map((r, i) => <div key={i} className="of-line">{f.cols!.map((c) => <Input key={c.key} small f={c} v={r[c.key]} data={r} d={d} gps={gps} onBusy={onBusy} onChange={(x) => onChange(rows.map((y, j) => (j === i ? { ...y, [c.key]: x } : y)))} />)}<button type="button" className="link" onClick={() => onChange(rows.filter((_, j) => j !== i))}>Remove line</button></div>)}<button type="button" className="ms-btn sm" onClick={() => onChange([...rows, {}])}>Add a line</button></div>, true); }
    default: return wrap(<input value={str(v)} onChange={(e) => onChange(e.target.value)} />);
  }
}
/** A number box that lets a decimal point or a minus sign be typed first. */
function Num({ v, whole, onChange }: { v: unknown; whole?: boolean; onChange: (v: unknown) => void }) {
  const [t, setT] = useState(typeof v === 'number' ? String(v) : '');
  useEffect(() => { setT((o) => (typeof v === 'number' ? (Number(o) === v && o.trim() ? o : String(v)) : /^[-.]*$/.test(o) ? o : '')); }, [v]);
  return <input inputMode={whole ? 'numeric' : 'text'} value={t} onChange={(e) => { const x = e.target.value.replace(',', '.'); if (!/^-?\d*\.?\d*$/.test(x)) return; setT(x); onChange(/\d/.test(x) ? Number(x) : undefined); }} />;
}
function FileInput({ v, photo, gps, onChange, onBusy }: { v: OfficeFile[]; photo: boolean; gps: ReturnType<typeof useGps>['gps']; onChange: (v: unknown) => void; onBusy: (n: number) => void }) {
  const [bad, setBad] = useState<string[]>([]), [n, setN] = useState(0), now = useRef(v);
  now.current = v;
  const add = async (list: File[]) => {
    setBad([]);
    for (const file of list) {
      const img = file.type.startsWith('image/');
      if (!img && (photo || file.type !== 'application/pdf')) { setBad((b) => [...b, `${file.name}: only ${photo ? 'photos' : 'PDF files or photos'}.`]); continue; }
      setN((x) => x + 1); onBusy(1);
      try { const up = await uploadFile(file, img ? 'photo' : 'document', photo ? gps : null); now.current = [...now.current, up]; onChange(now.current); } catch (e) { setBad((b) => [...b, `${file.name}: ${(e as Error).message}`]); } finally { setN((x) => x - 1); onBusy(-1); }
    }
  };
  return <><label className="file-pick"><input type="file" multiple accept={photo ? 'image/*' : 'application/pdf,image/*'} onChange={(e) => { void add(Array.from(e.target.files ?? [])); e.target.value = ''; }} /><span className="btn">{photo ? 'Choose photos…' : 'Choose file…'}</span></label>
    {(v.length > 0 || n > 0 || bad.length > 0) && <ul className="file-list">{v.map((f) => <li key={f.id} className="ok"><span className="grow"><b>{f.name || 'file'}</b></span><span className="small">Attached ✓</span><button type="button" className="link" onClick={() => onChange(v.filter((x) => x.id !== f.id))}>Remove</button></li>)}{n > 0 && <li className="uploading">Uploading…</li>}{bad.map((b) => <li key={b} className="failed small">{b}</li>)}</ul>}</>;
}

/** On a project indicator: what the office records hold for it. */
export function OfficeNote({ code, onOpen }: { code: string; onOpen: (tab: string) => void }) {
  const [x, setX] = useState<{ tab: string; lines: string[] } | null>(null);
  useEffect(() => { let on = true; api<{ indicators: Record<string, { tab: string; lines: string[] }> }>('/api/office/summary').then((r) => { if (on) setX(r.indicators[code] ?? null); }).catch(() => {}); return () => { on = false; }; }, [code]);
  if (!x) return null;
  return <div className="of-sum"><p><b>From the office records</b> <button className="link" onClick={() => onOpen(x.tab)}>Open them ›</button></p><ul>{x.lines.map((l) => <li key={l}>{l}</li>)}</ul></div>;
}
