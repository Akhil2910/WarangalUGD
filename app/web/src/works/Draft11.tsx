/**
 * The Draft 11 lists in the Masters: the 22 indicators with their parts and pass marks (the combined list), and the
 * service standards. Also the reference box on a report form that shows the coming pass marks of an indicator.
 */
import { useEffect, useState } from 'react';
import { PART_EFFECT, PART_EVERY, PART_PHASE, STANDARD_STATUS, WORK_CYCLE, type DraftIndicator, type IndicatorPart, type PartEffect, type PartEvery, type PartPhase, type WorkCycle, type ServiceStandard } from 'shared';
import { api } from '../api.ts';
import { Modal } from './Modal.tsx';
import { Icon } from '../ui.tsx';
import { ChangeOver } from './Parts.tsx';
import { fmtDate } from './util.tsx';

export type Draft = DraftIndicator & { parts: IndicatorPart[] };
export const live = (d: Draft) => d.parts.filter((p) => p.active);
export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** When a part is asked, in words; empty when it is in every report. */
const whenText = (p: IndicatorPart, staged: boolean) => [staged && p.stages.length > 0 && `at stage ${p.stages.join(', ')}`, p.phase && PART_PHASE[p.phase].toLowerCase(), p.every && PART_EVERY[p.every].toLowerCase(), p.months.length > 0 && `only in ${p.months.map((m) => MONTHS[m - 1]).join(', ')}`].filter(Boolean).join(' · ');

function PartsTable({ parts, cycle, onEdit }: { parts: IndicatorPart[]; cycle: WorkCycle; onEdit?: (p: IndicatorPart) => void }) {
  return (
    <div className="table-wrap"><table className="ms-table d11-parts">
      <thead><tr><th>No.</th><th>What is checked</th><th>Pass mark</th><th>Effect</th>{onEdit && <th />}</tr></thead>
      <tbody>
        {parts.map((p) => (
          <tr key={p.no} className={p.active ? '' : 'off'}>
            <td>{p.no}</td>
            <td>{p.what}{whenText(p, cycle !== 'project') && <div className="small pt-when">Asked {whenText(p, cycle !== 'project')}</div>}{p.measure && <div className="muted small">{p.measure}</div>}</td>
            <td><b>{p.pass_mark || '—'}</b>{p.to_confirm && <span className="ms-chip warn">To confirm</span>}{!p.active && <span className="ms-chip bad">Switched off</span>}</td>
            <td className="small">{PART_EFFECT[p.effect]}{p.must && <span className="ms-chip crit">Must pass</span>}</td>
            {onEdit && <td><button className="ms-btn sm" onClick={() => onEdit(p)}>Edit</button></td>}
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}

/** Every indicator of a reform in the combined list, each opening to the checks inside it. Reading only; Masters changes them. */
export function ReformChecks({ list, on, onMasters }: { list: Draft[]; on: boolean; onMasters: () => void }) {
  if (!list.length) return null;
  const n = list.reduce((a, d) => a + live(d).length, 0);
  return (
    <div className="rf-dsec">
      <div className="rf-sec-h"><h4>All indicators and checks</h4><span className="muted small">{plural(list.length, 'indicator')} · {plural(n, 'check')} · select one to see its checks</span></div>
      {!on && <p className="rf-lnote">This is the combined list. Until its start date is set in <button className="link" onClick={onMasters}>Masters</button>, reports are still made under the earlier codes shown in the sections below.</p>}
      {list.map((d) => {
        const parts = live(d), tc = parts.filter((p) => p.to_confirm).length;
        return (
          <details key={d.code} className="rf-chk">
            <summary>
              <span className="rf-icode">{d.code}</span>
              <span className="rf-iwhat"><span className="rf-iname">{d.name}</span>
                <span className="muted small">{d.grp === 'W' ? 'Work indicator' : 'Project indicator'}{d.period && ` · ${d.period}`}{d.earlier.length > 0 && ` · earlier ${d.earlier.join(', ')}`}</span></span>
              <span className="rf-chk-n"><b>{parts.length}</b> {parts.length === 1 ? 'check' : 'checks'}{tc > 0 && <span className="ms-chip warn">{tc} to confirm</span>}</span>
            </summary>
            {d.rule && <div className="rf-rule"><span>Pass rule</span><p>{d.rule}</p></div>}
            <PartsTable parts={parts} cycle={d.cycle} />
          </details>
        );
      })}
    </div>
  );
}

// ======================= Masters → Combined list =======================
const PASS_TYPES = ['All', 'At least', 'At most', 'None', 'Yes', 'Flag', 'Reported only', 'As written'];
export function DraftList({ onChanged }: { onChanged: () => void }) {
  const [on, setOn] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const [d, setD] = useState<{ indicators: Draft[]; can_edit: boolean } | null>(null);
  const [err, setErr] = useState('');
  const [tick, setTick] = useState(0);
  const [pick, setPick] = useState('W-01');
  const [edit, setEdit] = useState<{ p: IndicatorPart; isNew: boolean } | null>(null);
  useEffect(() => { api<{ on: boolean }>('/api/masters/combined').then((x) => setOn(x.on)).catch(() => {}); }, [tick]);
  useEffect(() => { api<{ indicators: Draft[]; can_edit: boolean }>('/api/masters/draft11').then(setD).catch((e) => setErr((e as Error).message)); }, [tick]);
  if (err) return <p className="error">{err}</p>;
  if (!d) return <p className="muted">Loading…</p>;
  const sel = d.indicators.find((i) => i.code === pick) ?? d.indicators[0];
  if (!sel) return <p className="ms-empty">The Draft 11 list is empty.</p>;
  const parts = d.indicators.flatMap(live);
  const facts: [string, string][] = [['Theme', sel.theme], ['Checked on', sel.checked_on], ['Period', sel.period], ['Starts', sel.starts], ['Work stage', sel.work_stage], ['KfW link', sel.kfw], ['Records', sel.records], ['Reviews', sel.reviews], ['Verifies', sel.verifies]];
  const text: [string, string][] = [['Why it matters', sel.why], ['Records used', sel.records_used], ['How it is worked out', sel.measure], ['How the parts combine', sel.combine], ['When there is nothing to check', sel.nothing_due], ['Evidence kept', sel.evidence]];
  return (
    <>
      <div className="ms-note"><Icon name="info" size={16} /><span>The indicators in use and Draft 11 as one list: {d.indicators.length} indicators with {parts.length} parts. Each one continues the earlier one named on it. {plural(parts.filter((p) => p.to_confirm).length, 'part')} still to be confirmed: shown on reports, but not counted in the result.</span></div>
      <ChangeOver onChanged={() => { setTick((t) => t + 1); onChanged(); }} />
      <div className="ms-lib">
        <aside className="ms-card ms-reflist">
          {(['W', 'P'] as const).map((g) => (
            <div key={g}>
              <h3>{g === 'W' ? 'Tied to the works' : 'Project'}</h3>
              {d.indicators.filter((i) => i.grp === g).map((i) => {
                const tc = live(i).filter((p) => p.to_confirm).length;
                return (
                  <button key={i.code} className={`ms-ref ${i.code === sel.code ? 'on' : ''}`} onClick={() => setPick(i.code)}>
                    <span className="ms-ref-code">{i.code}</span>
                    <span className="grow"><b>{i.name}</b><small>{plural(live(i).length, 'part')}{tc ? ` · ${tc} to confirm` : ''}</small></span>
                  </button>
                );
              })}
            </div>
          ))}
        </aside>
        <section className="ms-card ms-detail">
          <div className="ms-detail-h">
            <div className="grow"><h3><span className="ms-code">{sel.code}</span> {sel.name}</h3><p>{sel.rule}</p></div>
            {d.can_edit && <div className="ms-actions"><button className="ms-btn primary" onClick={() => setEdit({ isNew: true, p: { indicator: sel.code, no: Math.max(0, ...sel.parts.map((p) => p.no)) + 1, what: '', measure: '', pass_mark: '', pass_type: 'As written', threshold: '', effect: 'status', records: '', to_confirm: false, active: true, stages: [], phase: '', every: '', months: [], must: false } })}>+ Part</button><button className="ms-btn" onClick={() => setName(sel.name)}>Rename</button></div>}
          </div>
          <div className="ms-bar"><span className={`ms-chip ${on ? 'ok' : ''}`}>{on ? 'In use' : 'Not in use yet'}</span><span className="ms-chip">Continues {sel.earlier.join(' and ')}</span></div>
          {sel.grp === 'W' && <label className="field">How often it is reported<select value={sel.cycle} disabled={!d.can_edit} onChange={(e) => api('/api/masters/draft11/cycle', { code: sel.code, cycle: e.target.value }).then(() => { setTick((t) => t + 1); onChanged(); }).catch((x) => setErr((x as Error).message))}>{(Object.keys(WORK_CYCLE) as WorkCycle[]).map((k) => <option key={k} value={k}>{WORK_CYCLE[k]}</option>)}</select></label>}
          <div className="d11-facts">{facts.filter(([, v]) => v).map(([k, v]) => <div key={k}><em>{k}</em><span>{v}</span></div>)}</div>
          <h4 className="ms-sec">Parts and pass marks</h4>
          <PartsTable parts={sel.parts} cycle={sel.cycle} onEdit={d.can_edit ? (p) => setEdit({ p, isNew: false }) : undefined} />
          {text.filter(([, v]) => v).map(([k, v]) => <div key={k} className="rf-rule"><span>{k}</span><p>{v}</p></div>)}
        </section>
      </div>
      {name !== null && (
        <Modal title={`${sel.code} · name`} onClose={() => setName(null)} footer={<><span className="grow" /><button className="btn" onClick={() => setName(null)}>Cancel</button><button className="btn primary" disabled={name.trim().length < 3} onClick={() => api('/api/masters/draft11/name', { code: sel.code, name }).then(() => { setName(null); setTick((t) => t + 1); }).catch((e) => { setName(null); setErr((e as Error).message); })}>Save</button></>}>
          <div className="ms-form"><label className="field">Name in the combined list<input value={name} onChange={(e) => setName(e.target.value)} /></label></div>
        </Modal>
      )}
      {edit && <PartForm {...edit} cycle={sel.cycle} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setTick((t) => t + 1); }} />}
    </>
  );
}

function PartForm({ p, cycle, isNew, onClose, onSaved }: { cycle: WorkCycle; p: IndicatorPart; isNew: boolean; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState(p);
  const [st, setSt] = useState(p.stages.join(', '));
  const [msg, setMsg] = useState('');
  const save = async () => { setMsg(''); try { await api('/api/masters/draft11/parts', f); onSaved(); } catch (e) { setMsg((e as Error).message); } };
  return (
    <Modal size="large" title={isNew ? `${p.indicator} · add part ${p.no}` : `${p.indicator} · part ${p.no}`} onClose={onClose}
      footer={<><span className="grow" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save</button></>}>
      <div className="ms-form">
        <label className="field">What is checked<textarea rows={3} value={f.what} onChange={(e) => setF({ ...f, what: e.target.value })} /></label>
        <label className="field">How it is measured<textarea rows={3} value={f.measure} onChange={(e) => setF({ ...f, measure: e.target.value })} /></label>
        <div className="ms-row2">
          <label className="field">Pass mark<input value={f.pass_mark} onChange={(e) => setF({ ...f, pass_mark: e.target.value })} /></label>
          <label className="field">Effect<select value={f.effect} onChange={(e) => setF({ ...f, effect: e.target.value as PartEffect })}>{(Object.keys(PART_EFFECT) as PartEffect[]).map((k) => <option key={k} value={k}>{PART_EFFECT[k]}</option>)}</select></label>
        </div>
        <div className="ms-row2">
          <label className="field">How the numbers are judged<select value={f.pass_type} onChange={(e) => setF({ ...f, pass_type: e.target.value })}>{[...new Set([...PASS_TYPES, f.pass_type])].map((k) => <option key={k} value={k}>{k}</option>)}</select></label>
          {['All', 'At least', 'At most'].includes(f.pass_type) && <label className="field">Share needed (%)<input value={f.threshold} onChange={(e) => setF({ ...f, threshold: e.target.value })} placeholder="90%" /></label>}
        </div>
        {(p.indicator.startsWith('P') || cycle) && (<>
          <div className="ms-row2">
            <label className="field">Asked in this phase of the project<select value={f.phase} onChange={(e) => setF({ ...f, phase: e.target.value as PartPhase })}>{(Object.keys(PART_PHASE) as PartPhase[]).map((k) => <option key={k} value={k}>{PART_PHASE[k]}</option>)}</select></label>
            <label className="field">How often<select value={f.every} onChange={(e) => setF({ ...f, every: e.target.value as PartEvery })}>{(Object.keys(PART_EVERY) as PartEvery[]).map((k) => <option key={k} value={k}>{PART_EVERY[k]}</option>)}</select></label>
          </div>
          <fieldset className="pt-months"><legend>Only in these months (none ticked = every month)</legend>{MONTHS.map((m, i) => <label key={m} className="ms-check"><input type="checkbox" checked={f.months.includes(i + 1)} onChange={(e) => setF({ ...f, months: e.target.checked ? [...f.months, i + 1].sort((a, b) => a - b) : f.months.filter((x) => x !== i + 1) })} /> {m}</label>)}</fieldset>
        </>)}
        {p.indicator.startsWith('W') && cycle !== 'project' && <label className="field">Asked at stages (numbers with commas; empty = every stage the indicator is checked at)<input value={st} onChange={(e) => { setSt(e.target.value); setF({ ...f, stages: e.target.value.split(/[^0-9]+/).filter(Boolean).map(Number) }); }} placeholder="1, 4" /></label>}
        <label className="field">Records<input value={f.records} onChange={(e) => setF({ ...f, records: e.target.value })} /></label>
        {f.effect === 'status' && <label className="ms-check"><input type="checkbox" checked={f.must} onChange={(e) => setF({ ...f, must: e.target.checked })} /> Must pass: if it is not met, the app suggests “Not complied”</label>}
        <label className="ms-check"><input type="checkbox" checked={f.to_confirm} onChange={(e) => setF({ ...f, to_confirm: e.target.checked })} /> Still to be confirmed</label>
        <label className="ms-check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Keep this part (switch off instead of deleting)</label>
        {msg && <p className="error">{msg}</p>}
      </div>
    </Modal>
  );
}

// ======================= Masters → Service standards =======================
interface Standards { standards: ServiceStandard[]; can_edit: boolean; can_approve: boolean }
export function StandardsList() {
  const [d, setD] = useState<Standards | null>(null);
  const [err, setErr] = useState('');
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [only, setOnly] = useState(false);
  useEffect(() => { api<Standards>('/api/masters/standards').then(setD).catch((e) => setErr((e as Error).message)); }, [tick]);
  if (err) return <p className="error">{err}</p>;
  if (!d) return <p className="muted">Loading…</p>;
  const n = (s: string) => d.standards.filter((x) => x.latest?.status === s).length;
  const rows = d.standards.filter((s) => !only || s.latest?.status === 'confirm');
  const sel = d.standards.find((s) => s.code === open);
  const saved = () => { setAdding(false); setTick((t) => t + 1); };
  return (
    <>
      <div className="ms-note"><Icon name="info" size={16} /><span>The time limits and other numbers the indicators use. A value is proposed by those who keep the masters, and applies from the date the <b>Commissioner</b> approves it. Earlier values are kept.</span></div>
      <div className="ms-bar">
        <span className="ms-chip ok"><i />{n('approved')} approved</span><span className="ms-chip">{n('proposed')} proposed</span>{n('confirm') > 0 && <span className="ms-chip warn">{n('confirm')} to confirm</span>}
        <label className="ms-check"><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} /> Only those to confirm</label>
        <span className="grow" />
        {d.can_edit && <button className="ms-btn primary" onClick={() => setAdding(true)}>+ Add standard</button>}
      </div>
      <div className="ms-card"><div className="table-wrap"><table className="ms-table">
        <thead><tr><th>Code</th><th>Standard</th><th>Value</th><th>Basis</th><th>Used by</th><th>Status</th></tr></thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.code} className="click" onClick={() => setOpen(s.code)}>
              <td><button className="ms-link" onClick={(e) => { e.stopPropagation(); setOpen(s.code); }}>{s.code}</button></td>
              <td><b>{s.standard}</b><div className="muted small">{s.area}</div></td>
              <td><b>{(s.in_force ?? s.latest)?.value}</b>{s.in_force && s.latest && s.latest.id !== s.in_force.id && <div className="small muted">{s.latest.status === 'approved' ? `From ${fmtDate(s.latest.effective_from!)}` : 'Proposed'}: {s.latest.value}</div>}</td>
              <td className="small">{s.basis}</td>
              <td className="small">{s.used_by}</td>
              <td><StatusChip s={s} /></td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={6} className="muted">None to confirm.</td></tr>}
        </tbody>
      </table></div></div>
      {sel && <StandardModal key={`${sel.code}-${sel.latest?.id}-${sel.latest?.status}`} s={sel} canEdit={d.can_edit} canApprove={d.can_approve} onClose={() => setOpen(null)} onSaved={saved} />}
      {adding && <AddStandard onClose={() => setAdding(false)} onSaved={saved} />}
    </>
  );
}
function StatusChip({ s }: { s: ServiceStandard }) {
  const st = s.latest?.status ?? 'confirm';
  return <span className={`ms-chip ${st === 'approved' ? 'ok' : st === 'confirm' ? 'warn' : ''}`}>{STANDARD_STATUS[st]}{st === 'approved' && s.latest?.effective_from ? ` from ${fmtDate(s.latest.effective_from)}` : ''}</span>;
}

function StandardModal({ s, canEdit, canApprove, onClose, onSaved }: { s: ServiceStandard; canEdit: boolean; canApprove: boolean; onClose: () => void; onSaved: () => void }) {
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  const [from, setFrom] = useState('');
  const [msg, setMsg] = useState('');
  const send = async (url: string, body: unknown) => { setMsg(''); try { await api(url, body); onSaved(); } catch (e) { setMsg((e as Error).message); } };
  return (
    <Modal size="large" title={`${s.code} · ${s.standard}`} onClose={onClose}>
      <div className="rf-det">
        <div className="muted small">{s.area}{s.used_by ? ` · used by ${s.used_by}` : ''}</div>
        {s.basis && <div className="rf-rule"><span>Basis</span><p>{s.basis}</p></div>}
        <h4 className="ms-sec">Values, newest first</h4>
        <ul className="d11-vals">
          {s.values.map((v) => (
            <li key={v.id}><b>{v.value}</b> <span className={`ms-chip ${v.status === 'approved' ? 'ok' : v.status === 'confirm' ? 'warn' : ''}`}>{STANDARD_STATUS[v.status]}{v.effective_from ? ` from ${fmtDate(v.effective_from)}` : ''}</span>
              {s.in_force?.id === v.id && <span className="ms-chip ok"><i />In force</span>}
              <div className="muted small">{[v.set_by_name && `Proposed by ${v.set_by_name}`, v.approved_by_name && `approved by ${v.approved_by_name}`, v.note].filter(Boolean).join(' · ')}</div></li>
          ))}
        </ul>
        {canApprove && s.latest?.status === 'proposed' && (
          <div className="pc-form">
            <label className="field">Applies from<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <div className="row-btns"><button className="btn primary" disabled={!from} onClick={() => send(`/api/masters/standards/${s.code}/approve`, { value_id: s.latest!.id, effective_from: from })}>Approve “{s.latest.value}”</button></div>
          </div>
        )}
        {canEdit && (
          <div className="pc-form">
            <label className="field">New value<input value={value} onChange={(e) => setValue(e.target.value)} /></label>
            <label className="field">Why it changes (optional)<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
            <div className="row-btns"><button className="btn" disabled={!value.trim()} onClick={() => send(`/api/masters/standards/${s.code}/value`, { value, note })}>Propose this value</button></div>
          </div>
        )}
        {msg && <p className="error">{msg}</p>}
      </div>
    </Modal>
  );
}

function AddStandard({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ code: 'SS-', area: '', standard: '', value: '', basis: '', used_by: '' });
  const [msg, setMsg] = useState('');
  const save = async () => { setMsg(''); try { await api('/api/masters/standards', { ...f, code: f.code.trim().toUpperCase() }); onSaved(); } catch (e) { setMsg((e as Error).message); } };
  const field = (k: keyof typeof f, label: string) => <label className="field">{label}<input value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>;
  return (
    <Modal title="Add a service standard" onClose={onClose} footer={<><span className="grow" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save</button></>}>
      <div className="ms-form">
        <div className="ms-row2">{field('code', 'Code')}{field('area', 'Area')}</div>
        {field('standard', 'Standard')}{field('value', 'Value')}{field('basis', 'Basis')}{field('used_by', 'Used by')}
        {msg && <p className="error">{msg}</p>}
      </div>
    </Modal>
  );
}

// ======================= on a report form =======================
/** The coming pass marks of an indicator, for the person choosing the result. They do not decide it. */
export function PassMarks({ code }: { code: string }) {
  const [list, setList] = useState<Draft[]>([]);
  useEffect(() => { api<{ indicators: Draft[] }>(`/api/draft11/for/${encodeURIComponent(code)}`).then((r) => setList(r.indicators)).catch(() => setList([])); }, [code]);
  if (!list.length) return null;
  return (
    <details className="d11-ref">
      <summary className="small">Pass marks of the combined list (for reference, not in use yet)</summary>
      {list.map((i) => <div key={i.code}><p className="small"><b>{i.code}</b> {i.name}</p><PartsTable parts={live(i)} cycle={i.cycle} /></div>)}
    </details>
  );
}
