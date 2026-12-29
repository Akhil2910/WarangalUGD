/** Compliance → Incidents: report, confirm, investigate and sign off. Restricted cases (harassment or abuse) open only to the PIU Officer and the PDMC login. */
import { useEffect, useState, type ReactNode } from 'react';
import { INCIDENT_SEVERITY, INCIDENT_TYPES, isRestricted, isSerious, PERSON_TYPES, REPORT_WITHIN_H, type FrontFile, type IncidentStatus } from 'shared';
import { api } from '../api.ts';
import { FilesField } from './Fronts.tsx';
import { Modal } from './Modal.tsx';
import { fmtDate, fmtTime, useGps } from './util.tsx';

interface Row {
  id: number; code: string; restricted: boolean; type: keyof typeof INCIDENT_TYPES; type_label: string; person_type: keyof typeof PERSON_TYPES; severity: keyof typeof INCIDENT_SEVERITY; serious: boolean; sewer_death: boolean; occurred_at: string; reported_at: string; late: boolean; stretch_code: string | null; road_name: string | null;
  place: string; ward: number; status: IncidentStatus; status_label: string; investigate_by: string; investigation_late: boolean; reported_name: string;
}
interface Full extends Row {
  description: string; immediate_action: string; photos: FrontFile[]; spill_cleaned_at: string | null; confirmed_at: string | null; confirmed_name: string | null; reason: string; police_at: string | null; labour_dept_at: string | null; kfw_notified_at: string | null; root_cause: string; case_actions: string;
  investigation_files: FrontFile[]; completed_at: string | null; completed_name: string | null; piu_signed_at: string | null; piu_name: string | null; tufidc_signed_at: string | null; tufidc_name: string | null; compensation_amount: number | null; compensation_paid_on: string | null;
}
type Can = Record<'edit' | 'decide' | 'work' | 'complete' | 'compensation' | 'action' | 'sign' | 'kfw' | 'send_back', boolean>;
interface Detail { incident: Full; events: { id: number; at: string; kind: string; note: string; by_name: string | null }[]; actions: { id: number; ref: string; finding: string; status: string; due_date: string; owner: string | null }[]; can: Can }
const TONE: Record<IncidentStatus, string> = { reported: 'wait', returned: 'bad', confirmed: 'due', investigated: 'wait', signed: 'wait', closed: 'ok' };
const EVENT: Record<string, string> = { reported: 'Reported', corrected: 'Corrected and sent again', confirmed: 'Confirmed', returned: 'Returned', saved: 'Investigation saved', investigated: 'Investigation completed', investigation_returned: 'Investigation sent back', action: 'Corrective action added', kfw: 'KfW told', signed_piu: 'Signed off by the PIU', signed_tufidc: 'Signed off by TUFIDC', compensation: 'Compensation recorded', opened: 'Opened' };
/** datetime-local works in the clock of the phone or computer. */
const toLocal = (v: string | null | undefined) => { if (!v) return ''; const d = new Date(v); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const toIso = (v: string) => (v ? new Date(v).toISOString() : '');

function Pick({ label, value, opts, onPick }: { label: string; value: string; opts: Record<string, string>; onPick: (v: string) => void }) {
  return <div className="field" role="group" aria-label={label}><span>{label}</span><div className="fr-chips">{Object.entries(opts).map(([k, l]) => <button type="button" key={k} className={`chip ${value === k ? 'on' : ''}`} aria-pressed={value === k} onClick={() => onPick(k)}>{l}</button>)}</div></div>;
}
const When = ({ label, value, onChange, hint }: { label: string; value: string; onChange: (v: string) => void; hint?: string }) => <label className="field fr-short">{label}<input type="datetime-local" max={toLocal(new Date().toISOString())} value={value} onChange={(e) => onChange(e.target.value)} />{hint && <span className="muted small fr-hint">{hint}</span>}</label>;

/** Finds a work stretch by its code or road. */
function StretchPick({ value, onPick }: { value: string; onPick: (code: string) => void }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<{ code: string; road_name: string; ward: number }[]>([]);
  useEffect(() => { if (q.trim().length < 2) return setRows([]); const t = setTimeout(() => { api<{ rows: typeof rows }>(`/api/works?limit=8&q=${encodeURIComponent(q.trim())}`).then((r) => setRows(r.rows.slice(0, 8))).catch(() => {}); }, 250); return () => clearTimeout(t); }, [q]);
  if (value) return <div className="field"><span>Work stretch</span><div className="row-btns"><b>{value}</b><button type="button" className="link" onClick={() => onPick('')}>Change</button></div></div>;
  return <div className="field"><label className="field">Work stretch<input value={q} placeholder="Code or road name" onChange={(e) => setQ(e.target.value)} /></label>
    {rows.length > 0 && <div className="fr-lines sf-tight">{rows.map((r) => <button type="button" key={r.code} onClick={() => { onPick(r.code); setQ(''); }}><span className="grow"><b>{r.code}</b> {r.road_name} <span className="muted small">ward {r.ward}</span></span></button>)}</div>}</div>;
}

function ReportForm({ old, onClose, onDone }: { old?: Full; onClose: () => void; onDone: (r: { code: string; opens: boolean }) => void }) {
  const { gps } = useGps(true);
  const [f, setF] = useState({ type: old?.type as string ?? '', person_type: old?.person_type as string ?? '', severity: old?.severity as string ?? '', sewer_death: old?.sewer_death ?? false, occurred_at: toLocal(old?.occurred_at), stretch_code: old?.stretch_code ?? '', place: old?.place ?? '', ward: old && !old.stretch_code ? String(old.ward) : '', description: old?.description ?? '', immediate_action: old?.immediate_action ?? '', spill: toLocal(old?.spill_cleaned_at) });
  const [photos, setPhotos] = useState<FrontFile[]>(old?.photos ?? []);
  const [ups, setUps] = useState(0);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const set = (o: Partial<typeof f>) => setF((x) => ({ ...x, ...o }));
  const sealed = isRestricted(f.type), serious = !!f.type && isSerious(f), late = !!f.occurred_at && Date.now() - Date.parse(f.occurred_at) > REPORT_WITHIN_H * 3600000;
  const ready = f.type && f.person_type && f.severity && f.occurred_at && (f.stretch_code || (f.ward && f.place.trim().length > 2)) && f.description.trim().length > 9 && f.immediate_action.trim().length > 2;
  const send = async () => {
    setBusy(true); setMsg('');
    try {
      onDone(await api('/api/incidents', { ...(old ? { code: old.code } : {}), type: f.type, person_type: f.person_type, severity: f.severity, sewer_death: f.sewer_death, occurred_at: toIso(f.occurred_at), stretch_code: f.stretch_code, place: f.place, ward: !f.stretch_code && f.ward ? Number(f.ward) : null, description: f.description, immediate_action: f.immediate_action, spill_cleaned_at: toIso(f.spill), photos }));
    } catch (e) { setMsg((e as Error).message); setBusy(false); }
  };
  return (
    <Modal title={old ? `Correct ${old.code}` : 'Report an incident'} size="large" onClose={() => { if (!f.description || confirm('Close without sending the report?')) onClose(); }} footer={<>{msg && <p className="error grow">{msg}</p>}<button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!ready || busy || ups > 0} onClick={() => void send()}>{busy ? 'Sending…' : 'Send the report'}</button></>}>
      <div className="ms-form fr-form">
        {old?.reason && <div className="fr-returned"><b>Returned:</b> {old.reason}</div>}
        <p className="muted small">Report within {REPORT_WITHIN_H} hours. Tell the PIU about a serious incident by phone at once, then report it here.</p>
        <label className="field">What happened?<select value={f.type} disabled={!!old && old.restricted} onChange={(e) => { const t = e.target.value; set({ type: t, ...(t === 'near_miss' ? { severity: 'none' } : t === 'death' ? { severity: 'death' } : {}) }); }}><option value="">Choose…</option>{Object.entries(INCIDENT_TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        {sealed && <div className="sf-sealed" role="note"><b>This report is restricted from the moment you send it.</b><p>Only the PIU Officer and the PDMC login (for TUFIDC) can open it, and every opening is logged. After sending you will see that it was received, but you cannot open it again. Do not write anybody’s name.</p></div>}
        <Pick label="Who was affected?" value={f.person_type} opts={PERSON_TYPES} onPick={(v) => set({ person_type: v })} />
        <Pick label="How serious is the harm?" value={f.severity} opts={INCIDENT_SEVERITY} onPick={(v) => set({ severity: v })} />
        {f.severity === 'death' && <label className="ms-check"><input type="checkbox" checked={f.sewer_death} onChange={(e) => set({ sewer_death: e.target.checked })} /><span>The death happened in a sewer, manhole or other sewer work (compensation is followed until it is paid)</span></label>}
        {serious && !sealed && <p className="fr-returned"><b>This is a serious incident.</b> The PIU, the Commissioner and TUFIDC are shown it at once.</p>}
        <When label="When did it happen?" value={f.occurred_at} onChange={(v) => set({ occurred_at: v })} hint={late ? 'More than 24 hours ago: it will be marked as reported late.' : undefined} />
        <StretchPick value={f.stretch_code} onPick={(v) => set({ stretch_code: v })} />
        {!f.stretch_code && <div className="two"><label className="field">Or: ward<input type="number" min={1} value={f.ward} onChange={(e) => set({ ward: e.target.value })} /></label><label className="field">and place<input value={f.place} onChange={(e) => set({ place: e.target.value })} /></label></div>}
        <label className="field">Describe what happened<textarea rows={4} value={f.description} onChange={(e) => set({ description: e.target.value })} /><span className="muted small fr-hint">Do not write the names of the people concerned.</span></label>
        <label className="field">What was done at once?<textarea rows={2} value={f.immediate_action} onChange={(e) => set({ immediate_action: e.target.value })} /></label>
        {f.type === 'spill' && <When label="When was the spill cleaned up? (leave empty if not yet)" value={f.spill} onChange={(v) => set({ spill: v })} hint="Time limit: not set yet." />}
        <div className="field"><span>Photos (optional)</span><FilesField photo value={photos} gps={gps} onBusy={(n) => setUps((c) => c + n)} onChange={(add, drop) => setPhotos((p) => [...p.filter((x) => x.id !== drop), ...add])} /></div>
      </div>
    </Modal>
  );
}

function Work({ i, can, onSaved }: { i: Full; can: Can; onSaved: () => void }) {
  const [f, setF] = useState({ cause: i.root_cause, inside: i.case_actions, police: toLocal(i.police_at), labour: toLocal(i.labour_dept_at), spill: toLocal(i.spill_cleaned_at), amount: i.compensation_amount === null ? '' : String(i.compensation_amount), paid: i.compensation_paid_on ?? '' });
  const [files, setFiles] = useState(i.investigation_files);
  const [ups, setUps] = useState(0);
  const [msg, setMsg] = useState('');
  const set = (o: Partial<typeof f>) => setF((x) => ({ ...x, ...o }));
  const send = async (complete: boolean) => {
    setMsg('');
    try { await api(`/api/incidents/${i.code}/investigate`, { root_cause: f.cause, case_actions: f.inside, files, police_at: toIso(f.police), labour_dept_at: toIso(f.labour), spill_cleaned_at: toIso(f.spill), compensation_amount: f.amount === '' ? null : Number(f.amount), compensation_paid_on: f.paid, complete }); setMsg('Saved.'); onSaved(); } catch (e) { setMsg((e as Error).message); }
  };
  return <div className="pc-form fr-form"><b>{can.work ? 'Investigation' : 'Compensation'}</b>
    {can.work && <>
      <label className="field">Cause that was found<textarea rows={3} value={f.cause} onChange={(e) => set({ cause: e.target.value })} /></label>
      {i.restricted && <label className="field">What was decided (kept inside this case)<textarea rows={2} value={f.inside} onChange={(e) => set({ inside: e.target.value })} /></label>}
      <div className="field"><span>Investigation report</span><FilesField photo={false} value={files} gps={null} onBusy={(n) => setUps((c) => c + n)} onChange={(add, drop) => setFiles((p) => [...p.filter((x) => x.id !== drop), ...add])} /></div>
      {i.serious && <div className="two"><When label="Police told on" value={f.police} onChange={(v) => set({ police: v })} /><When label="Labour department told on" value={f.labour} onChange={(v) => set({ labour: v })} /></div>}
      {i.type === 'spill' && <When label="Spill cleaned up on" value={f.spill} onChange={(v) => set({ spill: v })} hint="Time limit: not set yet, so it is never marked late." />}</>}
    {i.sewer_death && <div className="two"><label className="field">Compensation (₹)<input type="number" min={0} value={f.amount} onChange={(e) => set({ amount: e.target.value })} /></label><label className="field">Paid on<input type="date" value={f.paid} onChange={(e) => set({ paid: e.target.value })} /></label></div>}
    {msg && <p className={msg === 'Saved.' ? 'ok' : 'error'} role="status">{msg}</p>}
    <div className="row-btns"><button className="btn" disabled={ups > 0} onClick={() => void send(false)}>Save</button>{can.complete && <button className="btn primary" disabled={ups > 0} onClick={() => void send(true)}>Complete the investigation</button>}</div>
    {can.work && !can.complete && i.status !== 'investigated' && <p className="muted small">It can be completed once the Site Engineer has confirmed the incident.</p>}</div>;
}

function IncidentDetail({ code, onClose, onChanged, onStretch, onAction }: { code: string; onClose: () => void; onChanged: () => void; onStretch: (c: string) => void; onAction: (id: number) => void }) {
  const [x, setX] = useState<Detail | null>(null);
  const [msg, setMsg] = useState('');
  const [note, setNote] = useState('');
  const [act, setAct] = useState('');
  const [kfw, setKfw] = useState('');
  const [edit, setEdit] = useState(false);
  const load = () => api<Detail>(`/api/incidents/${code}`).then(setX).catch((e) => setMsg((e as Error).message));
  useEffect(() => { void load(); }, [code]);
  if (!x) return <Modal title={code} onClose={onClose}>{msg ? <p className="error">{msg}</p> : <p className="muted">Loading…</p>}</Modal>;
  const i = x.incident, can = x.can;
  if (edit) return <ReportForm old={i} onClose={() => setEdit(false)} onDone={() => { setEdit(false); void load(); onChanged(); }} />;
  const post = async (path: string, body: object, clear: () => void) => { setMsg(''); try { await api(`/api/incidents/${code}/${path}`, body); clear(); await load(); onChanged(); } catch (e) { setMsg((e as Error).message); } };
  const line = (k: string, v: ReactNode, show = true) => show && <div><dt>{k}</dt><dd>{v || '—'}</dd></div>;
  const by = (at: string | null, name: string | null) => (at ? `${fmtTime(at)}${name ? ` by ${name}` : ''}` : 'Not yet');
  const files = (l: FrontFile[]) => (l.length ? <span className="fr-files">{l.map((p) => <a key={p.id} href={`/api/files/${p.id}`} target="_blank" rel="noreferrer">{p.kind === 'photo' && !i.restricted ? <img src={`/api/files/${p.id}`} alt={p.name} loading="lazy" /> : <span className="fr-doc">{p.name || 'File'}</span>}</a>)}</span> : '—');
  return (
    <Modal title={`${i.code} · ${i.type_label}`} size="large" onClose={onClose}>
      <div className="fr-det">
        <div className="fr-facts"><span className={`pchip ${TONE[i.status]}`}>{i.status_label}</span>{i.serious && <span className="pchip bad">Serious</span>}{i.restricted && <span className="pchip none">Restricted</span>}{i.late && <span className="pchip due">Reported late</span>}{i.investigation_late && !['reported', 'returned'].includes(i.status) && <span className="pchip bad">Investigation late</span>}</div>
        {i.restricted && <div className="sf-sealed"><b>Restricted case.</b> <span className="small">Your opening of this case was logged. Do not tell others what it says.</span></div>}
        {i.reason && (i.status === 'returned' || i.status === 'confirmed') && <div className={i.status === 'returned' ? 'fr-returned' : 'fr-miss'}><b>{i.status === 'returned' ? 'Returned:' : 'Note:'}</b> {i.reason}</div>}
        <section className="ms-card fr-block"><h4>What happened</h4><dl className="fr-dl">
          {line('When', fmtTime(i.occurred_at))}{line('Where', <>{i.stretch_code ? <button className="ms-link" onClick={() => onStretch(i.stretch_code!)}>{i.stretch_code}</button> : null} {i.road_name} {i.place} · ward {i.ward}</>)}{line('Who was affected', PERSON_TYPES[i.person_type])}{line('Harm', INCIDENT_SEVERITY[i.severity])}
          {line('Description', i.description)}{line('Done at once', i.immediate_action)}{line('Photos', files(i.photos))}{line('Reported', by(i.reported_at, i.reported_name))}{line('Confirmed', by(i.confirmed_at, i.confirmed_name), !i.restricted)}</dl></section>
        <section className="ms-card fr-block"><h4>Investigation</h4><dl className="fr-dl">
          {line('Due', `${fmtDate(i.investigate_by)} (7 days after the report)`)}{line('Completed', by(i.completed_at, i.completed_name))}{line('Cause', i.root_cause)}{line('Decided', i.case_actions, i.restricted)}{line('Report', files(i.investigation_files))}
          {line('Police told', by(i.police_at, null), i.serious)}{line('Labour department told', by(i.labour_dept_at, null), i.serious)}{line('KfW told', by(i.kfw_notified_at, null), i.serious)}{line('Spill cleaned up', `${by(i.spill_cleaned_at, null)} · time limit not set`, i.type === 'spill')}
          {line('Compensation', i.compensation_amount === null ? 'Not recorded' : `₹ ${i.compensation_amount.toLocaleString('en-IN')} · ${i.compensation_paid_on ? `paid on ${fmtDate(i.compensation_paid_on)}` : 'not paid yet'}`, i.sewer_death)}{line('Signed off by the PIU', by(i.piu_signed_at, i.piu_name))}{line('Signed off by TUFIDC', by(i.tufidc_signed_at, i.tufidc_name), i.serious)}</dl></section>
        {!i.restricted && (x.actions.length > 0 || can.action) && <section className="ms-card fr-block"><h4>Corrective actions</h4><div className="fr-lines sf-tight">{x.actions.map((a) => <button key={a.id} onClick={() => onAction(a.id)}><span className="grow"><b>{a.ref}</b> {a.finding}<span className="muted small fr-block-line">due {fmtDate(a.due_date)} · {a.owner ?? 'no owner yet'}</span></span><span className={`pchip ${a.status === 'closed' ? 'ok' : a.status === 'done' ? 'wait' : 'due'}`}>{a.status === 'closed' ? 'Closed' : a.status === 'done' ? 'To be checked' : 'Open'}</span></button>)}</div>
          {can.action && <><label className="field">Add a corrective action<textarea rows={2} value={act} onChange={(e) => setAct(e.target.value)} placeholder="What has to be put right" /></label><div className="row-btns"><button className="btn" disabled={act.trim().length < 5} onClick={() => void post('action', { finding: act }, () => setAct(''))}>Add it</button></div></>}
          {i.status === 'investigated' && x.actions.some((a) => a.status !== 'closed') && <p className="muted small">The PIU can sign off once these are closed.</p>}</section>}
        {can.edit && <div className="row-btns"><button className="btn primary" onClick={() => setEdit(true)}>Correct it and send again</button></div>}
        {(can.work || can.compensation) && <Work key={`${i.status}|${i.completed_at}`} i={i} can={can} onSaved={() => { void load(); onChanged(); }} />}
        {can.kfw && <div className="pc-form"><b>Notice to KfW</b><When label="KfW was told on" value={kfw} onChange={setKfw} /><div className="row-btns"><button className="btn primary" disabled={!kfw} onClick={() => void post('kfw', { at: toIso(kfw) }, () => setKfw(''))}>Record it</button></div></div>}
        {(can.decide || can.sign || can.send_back) && <div className="pc-form"><b>{can.decide ? 'Confirm this incident?' : 'Sign off this incident?'}</b><label className="field">Note (needed to send it back)<textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <div className="row-btns"><button className="btn" onClick={() => void post(can.decide ? 'decide' : 'sign', { decision: 'return', note }, () => setNote(''))}>{can.decide ? 'Return to the reporter' : 'Send the investigation back'}</button>{(can.decide || can.sign) && <button className="btn primary" onClick={() => void post(can.decide ? 'decide' : 'sign', { decision: can.decide ? 'confirm' : 'sign', note }, () => setNote(''))}>{can.decide ? 'Confirm' : 'Sign off'}</button>}</div></div>}
        {msg && <p className="error">{msg}</p>}
        <details className="fr-hist"><summary>History</summary><ul>{x.events.map((e) => <li key={e.id}><b>{EVENT[e.kind] ?? e.kind}</b> · {fmtTime(e.at)} · {e.by_name}{e.note && <div>“{e.note}”</div>}</li>)}</ul></details>
      </div>
    </Modal>
  );
}

export function IncidentsPage({ focus, onStretch, onAction, onChanged }: { focus?: { code: string; n: number }; onStretch: (c: string) => void; onAction: (id: number) => void; onChanged: () => void }) {
  const [d, setD] = useState<{ incidents: Row[]; received: { code: string; reported_at: string }[]; can: { report: boolean; restricted: boolean } } | null>(null);
  const [err, setErr] = useState('');
  const [tick, setTick] = useState(0);
  const [show, setShow] = useState<'open' | 'serious' | 'late' | 'closed'>('open');
  const [open, setOpen] = useState<string | null>(focus?.code ?? null);
  const [adding, setAdding] = useState(false);
  const [done, setDone] = useState('');
  useEffect(() => { api<NonNullable<typeof d>>('/api/incidents').then(setD).catch((e) => setErr((e as Error).message)); }, [tick]);
  if (err) return <div className="page"><p className="muted">{err}</p></div>;
  if (!d) return <p className="muted" style={{ padding: 16 }}>Loading…</p>;
  const changed = () => { setTick((t) => t + 1); onChanged(); };
  const live = d.incidents.filter((i) => i.status !== 'closed');
  const PICK = { open: live, serious: live.filter((i) => i.serious), late: live.filter((i) => i.investigation_late && ['reported', 'returned', 'confirmed'].includes(i.status)), closed: d.incidents.filter((i) => i.status === 'closed') };
  return (
    <div className="page"><div className="sc">
      <div className="sc-head"><div><span className="ms-kicker">Compliance</span><h2>Incidents</h2><p className="muted small">Accidents, near misses, struck utilities, spills and other incidents. Report within 24 hours; the PIU investigates within 7 days.</p></div>{d.can.report && <button className="ms-btn primary" onClick={() => setAdding(true)}>+ Report an incident</button>}</div>
      {done && <p className="ok" role="status">{done}</p>}
      <div className="sc-kpis counts">{([['open', 'Open', ''], ['serious', 'Serious, open', 'bad-t'], ['late', 'Investigation late', 'bad-t'], ['closed', 'Closed', '']] as const).map(([k, l, c]) => <button key={k} aria-pressed={show === k} className={`sc-kpi act ${show === k ? 'tm-on' : ''}`} onClick={() => setShow(k)}><span>{l}</span><b className={PICK[k].length ? c : ''}>{PICK[k].length}</b></button>)}</div>
      <section className="ms-card sc-card"><div className="fr-lines">{PICK[show].map((i) => <button key={i.code} onClick={() => setOpen(i.code)}><span className="grow"><b>{i.code}</b> {i.restricted ? 'Restricted case' : i.type_label} {i.serious && <span className="pchip bad">Serious</span>}{i.late && <span className="pchip due">Reported late</span>}<span className="muted small fr-block-line">{fmtTime(i.occurred_at)} · ward {i.ward}{!i.restricted && i.stretch_code && ` · ${i.stretch_code}`}{!['signed', 'closed', 'investigated'].includes(i.status) && ` · investigate by ${fmtDate(i.investigate_by)}`}</span></span><span className={`pchip ${TONE[i.status]}`}>{i.status_label}</span></button>)}
        {!PICK[show].length && <p className="muted">None.</p>}</div></section>
      {d.received.length > 0 && <section className="ms-card sc-card"><div className="sc-card-h"><h3>Restricted reports you sent</h3></div><div className="fr-lines">{d.received.map((r) => <p key={r.code}><b>{r.code}</b> was received on {fmtTime(r.reported_at)}. <span className="muted small">Only the PIU Officer and the PDMC login can open it.</span></p>)}</div></section>}
      {adding && <ReportForm onClose={() => setAdding(false)} onDone={(r) => { setAdding(false); setDone(r.opens ? `${r.code} was sent.` : `${r.code} was received. It is restricted: you cannot open it again.`); changed(); }} />}
      {open && <IncidentDetail key={open} code={open} onClose={() => setOpen(null)} onChanged={changed} onStretch={onStretch} onAction={onAction} />}
    </div></div>
  );
}
