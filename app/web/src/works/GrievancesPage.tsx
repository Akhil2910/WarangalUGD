/** Grievances from citizens (via the QR boards): list, filters, detail with actions. */
import { useEffect, useState } from 'react';
import { CHANNELS, CONFIRM_TRIES, GRIEVANCE_STATUS, OFFICE_CATEGORIES, opensRestricted } from 'shared';
import { Insights } from './Insights.tsx';
import { api } from '../api.ts';
import { Modal } from './Modal.tsx';
import { PhotoPicker } from './StretchCard.tsx';
import { fmtDate, fmtTime, useGps, type Uploaded } from './util.tsx';

interface G {
  number: string; stretch_code: string | null; ward: number; admin_zone: string; category: string; category_label: string; description: string; photos: string[];
  name: string; mobile: string; house_no: string; language: string; status: string; assignee_name: string | null; due_date: string; overdue: boolean;
  created_at: string; resolved_at: string | null; resolved_by_name: string | null; resolution_note: string; issue_code: string | null; lon: number | null; lat: number | null; urgent: boolean; restricted: boolean; channel: string; channel_label: string; confirmed: string; confirm_tries: number;
}
const stOf = (k: string) => GRIEVANCE_STATUS.find((s) => s.key === k)!;

export function GrievancesPage({ zones, onOpenStretch, onGoTo, refreshKey, onChanged, focus, role }: {
  focus?: { number?: string; confirm?: boolean } | null; role: string;
  zones: { id: string }[]; onOpenStretch: (c: string) => void; onGoTo: (lon: number, lat: number) => void; refreshKey: number; onChanged: () => void;
}) {
  const [f, setF] = useState({ status: 'open', zone: '', ward: '', category: '', overdue: '', mine: '', confirm: '', q: '' });
  const [data, setData] = useState<{ rows: G[]; counts: { status: string; n: number; overdue: number }[]; to_confirm: number; can: { register: boolean } } | null>(null);
  const [add, setAdd] = useState(false);
  useEffect(() => { if (focus?.number && !focus.confirm) setOpen(focus.number); if (focus?.confirm) setF((o) => ({ ...o, status: 'resolved', overdue: '', confirm: '1' })); }, [focus]);
  const [open, setOpen] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
    const t = setTimeout(() => api<typeof data>(`/api/grievances?${p}`).then(setData), f.q ? 250 : 0);
    return () => clearTimeout(t);
  }, [f, tick, refreshKey]);
  const n = (s: string) => data?.counts.filter((c) => c.status === s).reduce((a, c) => a + c.n, 0) ?? 0;
  const over = data?.counts.reduce((a, c) => a + c.overdue, 0) ?? 0;
  const set = (k: keyof typeof f, v: string) => setF({ ...f, [k]: v });
  return (
    <div className="page">
      <div className="page-head"><h2>Grievances</h2><span className="muted">From citizens, through the QR board at each work stretch, and entered by the PIU</span>{data?.can.register && <button className="btn primary" onClick={() => setAdd(true)}>Register a complaint</button>}</div>
      <Insights kind="grievances" refreshKey={refreshKey} />
      <div className="cards">
        {[['open', 'Open', n('new') + n('assigned'), '#f59e0b'], ['overdue', 'Overdue', over, '#dc2626'], ['resolved', 'Resolved', n('resolved'), '#16a34a'], ['rejected', 'Closed (not for this work)', n('rejected'), '#6b7280']].map(([k, label, v, c]) => (
          <button key={k as string} className={`stat ${(k === 'overdue' ? f.overdue === '1' : f.status === k && !f.overdue && !f.confirm) ? 'on' : ''}`}
            onClick={() => (k === 'overdue' ? setF({ ...f, status: 'open', confirm: '', overdue: f.overdue ? '' : '1' }) : setF({ ...f, status: k as string, overdue: '', confirm: '' }))}>
            <span className="stat-bar" style={{ background: c as string }} /><b>{v as number}</b><span>{label as string}</span>
          </button>
        ))}
        {!!data && (data.to_confirm > 0 || f.confirm) && <button className={`stat ${f.confirm ? 'on' : ''}`} onClick={() => setF({ ...f, status: f.confirm ? 'open' : 'resolved', overdue: '', confirm: f.confirm ? '' : '1' })}><span className="stat-bar" style={{ background: '#3f4393' }} /><b>{data.to_confirm}</b><span>To confirm with the complainant</span></button>}
      </div>
      <div className="filters">
        <input className="grow" placeholder="Number, text, work or name" value={f.q} onChange={(e) => set('q', e.target.value)} />
        <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value, confirm: '' })}><option value="open">Open</option><option value="all">All</option>{GRIEVANCE_STATUS.map((s) => <option key={s.key} value={s.key}>{s.en}</option>)}</select>
        <select value={f.category} onChange={(e) => set('category', e.target.value)}><option value="">All problems</option>{OFFICE_CATEGORIES.filter((c) => c.key !== 'harassment' || opensRestricted(role)).map((c) => <option key={c.key} value={c.key}>{c.en}</option>)}</select>
        <select value={f.zone} onChange={(e) => set('zone', e.target.value)}><option value="">All zones</option>{zones.map((z) => <option key={z.id}>{z.id}</option>)}</select>
        <input type="number" placeholder="Ward" value={f.ward} onChange={(e) => set('ward', e.target.value)} />
        <label className="check-inline"><input type="checkbox" checked={!!f.mine} onChange={(e) => set('mine', e.target.checked ? '1' : '')} /> Sent to me</label>
      </div>
      {data && !data.rows.length && <div className="empty">No grievances here. Citizens send them by scanning the QR board at a work site (open a work stretch → “QR board”).</div>}
      <div className="list">
        {data?.rows.map((g) => (
          <div key={g.number} className="list-row" onClick={() => setOpen(g.number)}>
            <span className="stage-dot" style={{ background: stOf(g.status).color }} />
            <div className="grow">
              <div className="row-title"><b>{g.number}</b> {g.category_label}</div>
              <div>{g.description.slice(0, 140)}</div>
              <div className="muted small">{g.name || (g.restricted ? 'Restricted' : 'Anonymous')} · {g.stretch_code ?? '—'} · ward {g.ward} · {fmtTime(g.created_at)}{g.assignee_name ? ` · ${g.assignee_name}` : ''}</div>
            </div>
            <div className="row-side">
              <span className={`tag ${g.overdue ? 'bad' : ''}`}>{stOf(g.status).en}{g.overdue ? ' · overdue' : ''}</span>{g.urgent && g.status !== 'resolved' && g.status !== 'rejected' && <span className="tag bad">Urgent</span>}
              <small className="muted">due {fmtDate(g.due_date)}</small>
              {g.lon !== null && g.lat !== null && <button className="btn" onClick={(e) => { e.stopPropagation(); onGoTo(g.lon!, g.lat!); }}>Map</button>}
            </div>
          </div>
        ))}
      </div>
      {add && <Register role={role} onClose={() => setAdd(false)} onDone={(num, opens) => { setAdd(false); setTick((t) => t + 1); onChanged(); if (opens) setOpen(num); }} />}
      {open && <GrievanceDetail number={open} onClose={() => setOpen(null)} onChanged={() => { setTick((t) => t + 1); onChanged(); }} onOpenStretch={onOpenStretch} />}
    </div>
  );
}

/** A complaint that came by phone, in person, by letter or through a portal. */
function Register({ role, onClose, onDone }: { role: string; onClose: () => void; onDone: (number: string, opens: boolean) => void }) {
  const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const [v, setV] = useState({ channel: '', at: now, category: '', ward: '', stretch: '', description: '', name: '', mobile: '', consent: false });
  const [msg, setMsg] = useState(''), [busy, setBusy] = useState(false);
  const set = (k: keyof typeof v, x: string | boolean) => setV({ ...v, [k]: x });
  const ready = v.channel && v.at && v.category && (v.ward || v.stretch.trim()) && v.description.trim().length >= 3 && (!(v.name.trim() || v.mobile.trim()) || v.consent);
  const save = async () => {
    setBusy(true); setMsg('');
    try {
      const r = await api<{ number: string; restricted: boolean }>('/api/grievances', { channel: v.channel, received_at: new Date(v.at).toISOString(), category: v.category, ward: v.ward ? Number(v.ward) : undefined, stretch_code: v.stretch.trim().toUpperCase() || undefined, description: v.description, name: v.name, mobile: v.mobile, consent: v.consent });
      onDone(r.number, !r.restricted || opensRestricted(role));
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Modal title="Register a complaint" size="medium" onClose={onClose} footer={<>{msg && <span className="error">{msg}</span>}<span className="grow" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!ready || busy} onClick={save}>Register</button></>}>
      <div className="of-form">
        <label className="field">How it came<select value={v.channel} onChange={(e) => set('channel', e.target.value)}><option value="">Choose…</option>{Object.entries(CHANNELS).filter(([k]) => k !== 'qr').map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="field">Received<input type="datetime-local" max={now} value={v.at} onChange={(e) => set('at', e.target.value)} /></label>
        <label className="field wide">About<select value={v.category} onChange={(e) => set('category', e.target.value)}><option value="">Choose…</option>{OFFICE_CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.en}</option>)}</select></label>
        {v.category === 'harassment' && <p className="of-auto due wide"><b>Restricted.</b> After you save it, only the PIU Officer and the PDMC can open it, and every opening is recorded.</p>}
        <label className="field">Ward<input inputMode="numeric" value={v.ward} onChange={(e) => set('ward', e.target.value.replace(/\D/g, ''))} /></label>
        <label className="field">Work stretch, if known<input placeholder="W58-S040" value={v.stretch} onChange={(e) => set('stretch', e.target.value)} /></label>
        <label className="field wide">What the complaint is<textarea rows={3} value={v.description} onChange={(e) => set('description', e.target.value)} /></label>
        <label className="field">Name (optional)<input value={v.name} onChange={(e) => set('name', e.target.value)} /></label>
        <label className="field">Mobile (optional)<input inputMode="tel" value={v.mobile} onChange={(e) => set('mobile', e.target.value)} /></label>
        {(v.name.trim() || v.mobile.trim()) && <label className="check-inline wide"><input type="checkbox" checked={v.consent} onChange={(e) => set('consent', e.target.checked)} /> The complainant agrees that their name and number are kept</label>}
      </div>
    </Modal>
  );
}

function GrievanceDetail({ number, onClose, onChanged, onOpenStretch }: { number: string; onClose: () => void; onChanged: () => void; onOpenStretch: (c: string) => void }) {
  const [d, setD] = useState<{ grievance: G; events: { id: number; at: string; action: string; note: string; public_note: boolean; by_name: string | null }[]; can: { act: boolean; assign: boolean; confirm: boolean; restrict: boolean } } | null>(null);
  const [note, setNote] = useState('');
  const [pub, setPub] = useState('');
  const [photos, setPhotos] = useState<Uploaded[]>([]);
  const [users, setUsers] = useState<{ id: string; name: string }[]>([]);
  const [msg, setMsg] = useState(''), [err, setErr] = useState(''), [ask, setAsk] = useState(false);
  const { gps } = useGps(true);
  const load = () => api<typeof d>(`/api/grievances/${number}`).then(setD);
  useEffect(() => {
    setD(null); setErr('');
    load().catch((e) => setErr((e as Error).message));
    api<{ users: { id: string; name: string }[] }>('/api/users/assignable').then((r) => setUsers(r.users)).catch(() => {});
  }, [number]);
  const run = async (path: string, body: unknown) => {
    setMsg('');
    try {
      const r = await api<{ issue?: string; issue_with_text?: string | null }>(`/api/grievances/${number}/${path}`, body);
      if (r.issue) setMsg(`Issue ${r.issue} raised on the work stretch.`);
      if (r.issue_with_text) setMsg(`Issue ${r.issue_with_text} still carries the text of this complaint and is seen by others. Void it.`);
      setAsk(false);
      setNote('');
      setPub('');
      await load();
      onChanged();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  if (!d) return <Modal title={number} onClose={onClose}>{err ? <p className="error">{err}</p> : <p className="muted">Loading…</p>}</Modal>;
  const g = d.grievance;
  const closed = g.status === 'resolved' || g.status === 'rejected';
  return (
    <Modal title={`${g.number} · ${g.category_label}`} onClose={onClose} size="medium">
      <div className="pills"><span className="pill" style={{ background: stOf(g.status).color, color: '#fff' }}>{stOf(g.status).en}</span>{g.overdue && <span className="pill" style={{ background: '#fee2e2' }}>Overdue</span>}{g.urgent && !closed && <span className="pill" style={{ background: '#fee2e2' }}>Urgent: within 24 hours</span>}</div>
      {g.restricted && <p className="of-auto due"><b>Restricted.</b> Only the PIU Officer and the PDMC open this complaint, and every opening is recorded.</p>}
      <p>{g.description}</p>
      {g.photos.length > 0 && <div className="thumbs">{g.photos.map((p) => <a key={p} href={`/api/files/${p}`} target="_blank" rel="noreferrer"><img src={`/api/files/${p}`} alt="" /></a>)}</div>}
      <table className="pop kv">
        <tbody>
          <tr><th>Citizen</th><td>{[g.name || 'Anonymous', g.mobile, g.house_no && `door ${g.house_no}`, g.channel === 'qr' && (g.language === 'te' ? 'Telugu' : 'English')].filter(Boolean).join(' · ')}</td></tr>
          <tr><th>Work stretch</th><td>{g.stretch_code ? <button className="btn ghost" onClick={() => { onClose(); onOpenStretch(g.stretch_code!); }}>{g.stretch_code}</button> : '—'} · ward {g.ward} · {g.admin_zone}</td></tr>
          <tr><th>Received</th><td>{fmtTime(g.created_at)} · {g.channel_label} · due {fmtDate(g.due_date)}</td></tr>
          <tr><th>With</th><td>{g.assignee_name ?? 'not assigned'}</td></tr>
          {g.issue_code && <tr><th>Issue</th><td>{g.issue_code}</td></tr>}
          {closed && <tr><th>Answer</th><td>{g.resolution_note} {g.resolved_by_name ? `(${g.resolved_by_name}, ${fmtTime(g.resolved_at)})` : ''}</td></tr>}
        </tbody>
      </table>
      {g.status === 'resolved' && g.confirmed !== 'not_asked' && !d.can.confirm && <p className="muted small">{g.confirmed === 'yes' ? 'The complainant confirmed that it is resolved.' : g.confirmed === 'unreached' ? `The complainant could not be reached in ${CONFIRM_TRIES} attempts.` : 'The PIU has still to ask the complainant.'}</p>}
      {d.can.confirm && <div className="record-form"><b>Ask the complainant: is it resolved?</b>{g.confirm_tries > 0 && <span className="muted small"> {g.confirm_tries} of {CONFIRM_TRIES} attempts made</span>}
        <label className="field">What they said (needed if it is not resolved)<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <div className="row-btns"><button className="btn primary" onClick={() => run('confirm', { result: 'yes', note })}>Yes, resolved</button><button className="btn" onClick={() => run('confirm', { result: 'unreached', note })}>Could not reach them</button><button className="btn danger" disabled={note.trim().length < 3} onClick={() => run('confirm', { result: 'no', note })}>No: open it again</button></div></div>}
      {d.can.assign && !closed && (
        <label className="field">Send to
          <select defaultValue="" onChange={(e) => e.target.value && run('assign', { assignee: e.target.value })}>
            <option value="">Choose an officer…</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </label>
      )}
      {d.can.act && !d.can.confirm && (
        <div className="record-form">
          {!closed ? (
            <>
              <label className="field">What was done (required)<textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></label>
              <label className="field">Message to the citizen (optional, shown when they check the status)<input value={pub} onChange={(e) => setPub(e.target.value)} placeholder="e.g. Barricading done. Thank you for telling us." /></label>
              <PhotoPicker label="Photo of the fix (optional)" kind="photo" files={photos} setFiles={setPhotos} gps={gps} />
              <div className="row-btns">
                <button className="btn primary" disabled={note.trim().length < 3} onClick={() => run('resolve', { note, public_note: pub || undefined, photos: photos.map((p) => p.id) })}>Resolve</button>
                {!g.issue_code && !g.restricted && <button className="btn" onClick={() => run('to-issue', {})}>Raise an issue on the work stretch</button>}
                <button className="btn danger" disabled={note.trim().length < 3} onClick={() => run('reject', { note })}>Close: not for this work</button>
              </div>
            </>
          ) : (
            <div className="row-btns">
              <input className="grow" placeholder="Why re-open?" value={note} onChange={(e) => setNote(e.target.value)} />
              <button className="btn" disabled={note.trim().length < 3} onClick={() => run('reopen', { note })}>Re-open</button>
            </div>
          )}
        </div>
      )}
      {d.can.restrict && (ask ? <div className="record-form"><p>Restrict it if it is about harassment. From then on only the PIU Officer and the PDMC can open it. This cannot be undone.</p><div className="row-btns"><button className="btn" onClick={() => setAsk(false)}>Cancel</button><button className="btn danger" onClick={() => run('restrict', {})}>Restrict this complaint</button></div></div> : <button className="link" onClick={() => setAsk(true)}>This is about harassment…</button>)}
      {msg && <p className={msg.startsWith('Issue') ? 'ok' : 'error'}>{msg}</p>}
      <h4>History</h4>
      <ol className="history">
        {d.events.map((e) => <li key={e.id} className="small"><b>{e.action}</b> · {fmtTime(e.at)} · {e.by_name ?? 'citizen / system'}{e.public_note ? ' · shown to citizen' : ''}{e.note && <div>{e.note}</div>}</li>)}
      </ol>
    </Modal>
  );
}
