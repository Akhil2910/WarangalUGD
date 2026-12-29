/** Corrective actions register: every Not complied / Partially complied finding, its owner, due date, ageing and closure. */
import { useEffect, useState } from 'react';
import { ACTION_SEVERITY, ACTION_STATUS, REFORMS, RESULT_SHORT, type ActionSeverity, type ActionStatus, type ReformResult } from 'shared';
import { api } from '../api.ts';
import { Modal } from './Modal.tsx';
import { fmtDate, fmtTime, uploadFile, useGps, type Uploaded } from './util.tsx';

interface Act {
  id: number; ref: string; source: 'project' | 'work' | 'incident'; reform: string; indicator: string; indicator_was: string; indicator_name: string; stretch_code: string | null; road_name: string | null;
  period: string; result: ReformResult; finding: string; severity: ActionSeverity; owner_id: string | null; owner_name: string | null; due_date: string;
  status: ActionStatus; status_label: string; overdue: boolean; ageing: number; closure_note: string; closure_files: Uploaded[];
  can: { manage: boolean; done: boolean; close: boolean; reopen: boolean };
}
interface List { actions: Act[]; totals: { open: number; done: number; overdue: number; high_open: number; closed: number }; can_manage: boolean }
export interface ActionFilter { status?: string; reform?: string; id?: number }

const sevChip = (s: ActionSeverity) => <span className={`ca-sev ${s}`}><i />{ACTION_SEVERITY[s]}</span>;
const where = (a: Act) => (a.source === 'work' ? `${a.stretch_code}${a.road_name ? ` · ${a.road_name}` : ''}` : a.source === 'incident' ? 'Incident' : `Project${a.period ? ` · ${a.period}` : ''}`);

export function ActionsPage({ focus, onOpenStretch, onChanged }: { focus?: ActionFilter | null; onOpenStretch: (code: string) => void; onChanged: () => void }) {
  const [f, setF] = useState<{ status: string; severity: string; reform: string }>({ status: focus?.status ?? 'active', severity: '', reform: focus?.reform ?? '' });
  const [d, setD] = useState<List | null>(null);
  const [open, setOpen] = useState<number | null>(focus?.id ?? null);
  const [tick, setTick] = useState(0);
  useEffect(() => { if (focus) { setF((x) => ({ ...x, status: focus.status ?? x.status, reform: focus.reform ?? '' })); if (focus.id) setOpen(focus.id); } }, [focus]);
  useEffect(() => {
    const p = new URLSearchParams();
    if (f.status) p.set('status', f.status);
    if (f.severity) p.set('severity', f.severity);
    if (f.reform) p.set('reform', f.reform);
    api<List>(`/api/actions?${p}`).then(setD);
  }, [f, tick]);
  const done = () => { setTick((t) => t + 1); onChanged(); };
  const tile = (k: string, label: string, n: number, cls = '', sev = '') => (
    <button className={`ca-tile ${cls} ${f.status === k && f.severity === sev ? 'on' : ''}`} onClick={() => setF({ ...f, status: k, severity: sev })}><span>{label}</span><b>{n}</b></button>
  );
  return (
    <div className="page"><div className="sc">
      <div className="sc-head">
        <a className="ms-btn" href="/api/reports/corrective-actions.csv" download>⭳ Download (Excel CSV)</a>
        <div><span className="ms-kicker">Assurance</span><h2>Corrective actions</h2><p className="muted small">Every Not complied or Partially complied finding gets an action once the Commissioner gives the report its final approval: an owner, a due date by severity, and closure with evidence checked by another person. Overdue actions escalate to the PMU and the Commissioner.</p></div>
      </div>
      {!d ? <p className="muted">Loading…</p> : (
        <>
          <div className="ca-tiles">
            {tile('open', 'Open', d.totals.open)}
            {tile('overdue', 'Overdue', d.totals.overdue, d.totals.overdue ? 'bad' : '')}
            {tile('active', 'High severity open', d.totals.high_open, d.totals.high_open ? 'warn' : '', 'high')}
            {tile('done', 'Done · awaiting check', d.totals.done)}
            {tile('closed', 'Closed', d.totals.closed, 'ok')}
          </div>
          <div className="ms-bar ca-filters">
            <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} aria-label="Status">
              <option value="active">Open and done (not closed)</option><option value="open">Open</option><option value="overdue">Overdue</option><option value="done">Done · awaiting check</option><option value="closed">Closed</option><option value="">All</option>
            </select>
            <select value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })} aria-label="Severity"><option value="">All severity</option>{(['high', 'medium', 'low'] as ActionSeverity[]).map((s) => <option key={s} value={s}>{ACTION_SEVERITY[s]}</option>)}</select>
            <select value={f.reform} onChange={(e) => setF({ ...f, reform: e.target.value })} aria-label="Reform"><option value="">All reforms</option>{REFORMS.map((r) => <option key={r.code} value={r.code}>{r.code} · {r.title}</option>)}</select>
          </div>
          <section className="ms-card sc-card">
            <div className="sc-card-h"><h3>Corrective action register</h3><span className="muted small">Ageing = days open (or days to closure)</span></div>
            {!d.actions.length ? <p className="ms-empty">No corrective actions here. They open when a Not complied or Partially complied report is approved.</p> : (
              <div className="table-wrap"><table className="ms-table ca-table">
                <thead><tr><th>ID</th><th>Indicator</th><th>Where</th><th>Finding</th><th>Severity</th><th>Owner</th><th>Due</th><th className="r">Ageing</th><th>Status</th></tr></thead>
                <tbody>
                  {d.actions.map((a) => (
                    <tr key={a.id} className={`click ${a.overdue ? 'late' : ''}`} onClick={() => setOpen(a.id)}>
                      <td><b>{a.ref}</b></td>
                      <td>{a.source === 'incident' ? <span>From an incident</span> : <span className="ms-code soft">{a.indicator}</span>}{a.indicator_was && <span className="muted small"> earlier {a.indicator_was}</span>} <span className="small">{a.indicator_name}</span><div className="muted small">{a.source === 'incident' ? a.finding : `${a.reform} · ${RESULT_SHORT[a.result]}`}</div></td>
                      <td className="small">{where(a)}</td>
                      <td className="ca-finding">{a.finding || '—'}</td>
                      <td>{sevChip(a.severity)}</td>
                      <td className="small">{a.owner_name ?? <span className="muted">PIU (not assigned)</span>}</td>
                      <td className={`small ${a.overdue ? 'bad-t' : ''}`}>{fmtDate(a.due_date)}{a.overdue && <div><b>Overdue</b></div>}</td>
                      <td className="r">{a.ageing}d</td>
                      <td><span className={`ca-st ${a.status}`}>{a.status_label}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </section>
        </>
      )}
      {open !== null && <ActionModal id={open} onClose={() => setOpen(null)} onDone={done} onOpenStretch={(c) => { setOpen(null); onOpenStretch(c); }} />}
    </div></div>
  );
}

function ActionModal({ id, onClose, onDone, onOpenStretch }: { id: number; onClose: () => void; onDone: () => void; onOpenStretch: (c: string) => void }) {
  const [d, setD] = useState<{ action: Act; events: { kind: string; note: string; detail: Record<string, unknown>; at: string; by_name: string | null }[] } | null>(null);
  const [owners, setOwners] = useState<{ id: string; name: string; designation: string }[]>([]);
  const [tick, setTick] = useState(0);
  const [msg, setMsg] = useState('');
  const [m, setM] = useState({ owner_id: '', due_date: '', severity: '' as ActionSeverity | '', note: '' });
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<{ name: string; state: 'uploading' | 'ok' | 'failed'; up?: Uploaded; reason?: string }[]>([]);
  const { gps } = useGps(true);
  useEffect(() => { api<NonNullable<typeof d>>(`/api/actions/${id}`).then((x) => { setD(x); setM({ owner_id: x.action.owner_id ?? '', due_date: x.action.due_date, severity: x.action.severity, note: '' }); }); }, [id, tick]);
  useEffect(() => { if (d?.action.can.manage && !owners.length) api<{ owners: typeof owners }>('/api/actions-owners').then((x) => setOwners(x.owners)).catch(() => {}); }, [d]);
  if (!d) return <Modal title="Corrective action" onClose={onClose}><p className="muted">Loading…</p></Modal>;
  const a = d.action;
  const run = async (fn: () => Promise<unknown>) => { setMsg(''); try { await fn(); setTick((t) => t + 1); onDone(); setNote(''); setFiles([]); } catch (e) { setMsg((e as Error).message); } };
  const add = async (list: FileList | null) => {
    for (const file of Array.from(list ?? [])) {
      if (!file.type.startsWith('image/') && file.type !== 'application/pdf') { setFiles((x) => [...x, { name: file.name, state: 'failed', reason: 'Only PDF files or photos.' }]); continue; }
      setFiles((x) => [...x, { name: file.name, state: 'uploading' }]);
      try { const img = file.type.startsWith('image/'); const up = await uploadFile(file, img ? 'photo' : 'document', img ? gps : null); setFiles((x) => x.map((y) => (y.name === file.name && y.state === 'uploading' ? { ...y, state: 'ok', up } : y))); }
      catch (e) { setFiles((x) => x.map((y) => (y.name === file.name && y.state === 'uploading' ? { ...y, state: 'failed', reason: (e as Error).message } : y))); }
    }
  };
  const KIND: Record<string, string> = { opened: 'Opened', assigned: 'Assigned', changed: 'Changed', done: 'Marked done', closed: 'Closed', reopened: 'Reopened' };
  return (
    <Modal size="large" title={a.source === 'incident' ? `${a.ref} · from an incident` : <>{a.ref} · {a.indicator} {a.indicator_name}</>} onClose={onClose}>
      <div className="ca-det">
        <div className="ca-det-top">{sevChip(a.severity)}<span className={`ca-st ${a.status}`}>{a.status_label}</span>{a.overdue && <span className="ca-sev high"><i />Overdue</span>}<span className="muted small">{a.reform} · {RESULT_SHORT[a.result]} · opened {a.ageing} days ago</span></div>
        <div className="ca-grid">
          <div><span>Where</span>{a.source === 'work' && a.stretch_code ? <button className="ms-link" onClick={() => onOpenStretch(a.stretch_code!)}>{where(a)} ›</button> : where(a)}</div>
          <div><span>Owner</span>{a.owner_name ?? 'PIU (not assigned)'}</div>
          <div><span>Due</span><b className={a.overdue ? 'bad-t' : ''}>{fmtDate(a.due_date)}</b></div>
        </div>
        <div className="rf-rule"><span>Finding</span><p>{a.finding || '—'}</p></div>
        {a.closure_note && <div className="rf-rule"><span>What was done</span><p>{a.closure_note}</p>{a.closure_files.map((x) => <a key={x.id} href={`/api/files/${x.id}`} target="_blank" rel="noreferrer" className="small">{x.name || 'evidence'}</a>)}</div>}

        {a.can.manage && (
          <div className="pc-form">
            <b className="small">Manage</b>
            <div className="ms-row3">
              <label className="field">Owner<select value={m.owner_id} onChange={(e) => setM({ ...m, owner_id: e.target.value })}><option value="">PIU (not assigned)</option>{owners.map((o) => <option key={o.id} value={o.id}>{o.name}{o.designation ? ` · ${o.designation}` : ''}</option>)}</select></label>
              <label className="field">Due date<input type="date" value={m.due_date} onChange={(e) => setM({ ...m, due_date: e.target.value })} /></label>
              <label className="field">Severity<select value={m.severity} onChange={(e) => setM({ ...m, severity: e.target.value as ActionSeverity })}>{(['high', 'medium', 'low'] as ActionSeverity[]).map((s) => <option key={s} value={s}>{ACTION_SEVERITY[s]}</option>)}</select></label>
            </div>
            <label className="field">Note (optional)<input value={m.note} onChange={(e) => setM({ ...m, note: e.target.value })} /></label>
            <div className="row-btns"><button className="btn" onClick={() => run(() => api(`/api/actions/${a.id}/update`, { owner_id: m.owner_id || null, due_date: m.due_date, severity: m.severity || undefined, note: m.note }))}>Save changes</button></div>
          </div>
        )}
        {a.can.done && (
          <div className="pc-form">
            <b className="small">Mark done</b>
            <label className="field">What was done to put it right (needed)<textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></label>
            <div className="field"><span>Evidence (needed) <span className="muted small">· PDF or photo</span></span>
              <label className="file-pick"><input type="file" multiple accept="application/pdf,image/*" onChange={(e) => { void add(e.target.files); e.target.value = ''; }} /><span className="btn">Choose file…</span></label>
              {files.length > 0 && <ul className="file-list">{files.map((x, i) => <li key={i} className={x.state}><span className="grow"><b>{x.name}</b>{x.reason && <div className="error small">{x.reason}</div>}</span><span className="small">{x.state === 'uploading' ? 'Uploading…' : x.state === 'ok' ? 'Attached ✓' : 'Not attached'}</span></li>)}</ul>}
            </div>
            <div className="row-btns"><button className="btn primary" disabled={files.some((x) => x.state === 'uploading')} onClick={() => run(() => api(`/api/actions/${a.id}/done`, { note, files: files.filter((x) => x.state === 'ok').map((x) => x.up!) }))}>Mark done · send for check</button></div>
          </div>
        )}
        {(a.can.close || a.can.reopen) && (
          <div className="pc-form">
            <b className="small">{a.status === 'done' ? 'Check and close' : 'Reopen'}</b>
            <label className="field">{a.can.close ? 'Remark (needed to reopen)' : 'Reason for reopening (needed)'}<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
            <div className="row-btns">
              {a.can.reopen && <button className="btn danger" onClick={() => run(() => api(`/api/actions/${a.id}/verify`, { decision: 'reopen', note }))}>Reopen</button>}
              {a.can.close && <button className="btn primary" onClick={() => run(() => api(`/api/actions/${a.id}/verify`, { decision: 'close', note }))}>Checked · close</button>}
            </div>
          </div>
        )}
        {msg && <p className="error">{msg}</p>}
        <div>
          <b className="small">History</b>
          <ol className="ca-hist">{d.events.map((e, i) => <li key={i}><b>{KIND[e.kind] ?? e.kind}</b> · {e.by_name ?? '—'} · <span className="muted">{fmtTime(e.at)}</span>{e.note && <div className="small">“{e.note}”</div>}</li>)}</ol>
        </div>
      </div>
    </Modal>
  );
}
