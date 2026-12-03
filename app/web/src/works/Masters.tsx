/**
 * Masters, laid out like the Telangana UCF compliance design:
 * - Reform master: the 12 reforms with their weights in the portfolio index (must total 100%).
 * - Indicator library: pick a reform, then manage its project and work indicators as cards (weight, critical, how
 *   often / stages); switch rows off instead of deleting them.
 * - Stages: the stage list a work stretch is set to.
 */
import { useEffect, useState } from 'react';
import { INDICATOR_FREQ, type IndicatorFreq } from 'shared';
import { api } from '../api.ts';
import { Modal } from './Modal.tsx';
import { Icon } from '../ui.tsx';

interface Stage { no: number; label: string; what: string; records: string; color: string; throughout: boolean; active: boolean }
interface Ind { id: number; kind: 'project' | 'work'; code: string; reform: string; stage_no: number | null; name: string; checked: string; rule: string; measure: string; recorded_in: string; freq: IndicatorFreq; sort: number; active: boolean; weight: number | null; critical: boolean }
interface Data { reforms: { code: string; title: string; summary: string }[]; weights: Record<string, number>; stages: Stage[]; indicators: Ind[]; can_edit: boolean; editors?: string[] }
type Tab = 'reforms' | 'library' | 'stages';

export function MastersPage({ onChanged }: { onChanged: () => void }) {
  const [d, setD] = useState<Data | null>(null);
  const [tab, setTab] = useState<Tab>('library');
  const [pick, setPick] = useState('R01');
  const [tick, setTick] = useState(0);
  const [editStage, setEditStage] = useState<Stage | 'new' | null>(null);
  const [editInd, setEditInd] = useState<{ i: Ind | null; kind: 'project' | 'work'; reform: string; code?: string } | null>(null);
  const [weights, setWeights] = useState(false);
  const [showOff, setShowOff] = useState(false);
  useEffect(() => { api<Data>('/api/masters').then(setD); }, [tick]);
  if (!d) return <p className="muted" style={{ padding: 16 }}>Loading…</p>;
  const saved = () => { setEditStage(null); setEditInd(null); setWeights(false); setTick((t) => t + 1); onChanged(); };
  const live = d.indicators.filter((i) => i.active);
  const codesOf = (rf: string, kind?: 'project' | 'work') => [...new Set(live.filter((i) => i.reform === rf && (!kind || i.kind === kind)).map((i) => i.code))];
  const total = d.reforms.reduce((a, r) => a + (d.weights[r.code] ?? 0), 0);
  return (
    <div className="page"><div className="ms">
      <div className="ms-head">
        <div><span className="ms-kicker">Masters</span><h2>Reforms, indicators and stages</h2></div>
        <div className="ms-seg" role="tablist">
          {([['library', 'Indicator library'], ['reforms', 'Reform master'], ['stages', 'Stages']] as [Tab, string][]).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
          ))}
        </div>
      </div>

      {!d.can_edit && (
        <div className="ms-lock"><Icon name="info" size={16} /><span><b>Read only for your role.</b> Adding and changing reforms, indicators and stages is open to: {d.editors?.length ? d.editors.join(', ') : 'PMU Officer, Commissioner, System Admin'}. The System Admin can give it to other roles in Admin → Roles and permissions (“Add and change the masters”).</span></div>
      )}
      {tab === 'reforms' && (
        <>
          <div className="ms-note"><Icon name="info" size={16} /><span>The 12 reforms, each with its <b>weight</b> in the portfolio compliance index (from the Telangana UCF reform list). Weights must add up to 100%.</span></div>
          <div className="ms-bar">
            <span className={`ms-chip ${Math.abs(total - 100) < 0.05 ? 'ok' : 'bad'}`}><i />Weights total {Math.round(total * 100) / 100}%</span>
            <span className="grow" />
            {d.can_edit && <button className="ms-btn primary" onClick={() => setWeights(true)}><Icon name="admin" size={15} /> Edit weights</button>}
          </div>
          <div className="ms-card"><div className="table-wrap"><table className="ms-table">
            <thead><tr><th>Code</th><th>Reform</th><th>Description</th><th className="r">Weight</th><th className="r">Project indicators</th><th className="r">Work indicators</th><th /></tr></thead>
            <tbody>
              {d.reforms.map((r) => (
                <tr key={r.code}>
                  <td><span className="ms-code">{r.code}</span></td>
                  <td><b>{r.title}</b></td>
                  <td className="ms-desc">{r.summary}</td>
                  <td className="r"><b>{d.weights[r.code] ?? 0}%</b></td>
                  <td className="r">{codesOf(r.code, 'project').length}</td>
                  <td className="r">{codesOf(r.code, 'work').length}</td>
                  <td><button className="ms-link" onClick={() => { setPick(r.code); setTab('library'); }}>Indicators ›</button></td>
                </tr>
              ))}
            </tbody>
          </table></div></div>
        </>
      )}

      {tab === 'library' && <Library d={d} pick={pick} setPick={setPick} showOff={showOff} setShowOff={setShowOff}
        onAdd={(kind) => setEditInd({ i: null, kind, reform: pick })} onEdit={(i) => setEditInd({ i, kind: i.kind, reform: i.reform })}
        onAddStage={(code) => setEditInd({ i: null, kind: 'work', reform: pick, code })} onToggle={async (i) => { await api('/api/masters/indicators', { ...i, active: !i.active }); saved(); }} />}

      {tab === 'stages' && (
        <>
          <div className="ms-note"><Icon name="info" size={16} /><span>Each work stretch is set by hand to one of these stages; its work indicators follow. A stage marked <b>all through the works</b> holds checks due on every started stretch.</span></div>
          <div className="ms-bar"><span className="grow" />{d.can_edit && <button className="ms-btn primary" onClick={() => setEditStage('new')}>+ Add stage</button>}</div>
          <div className="ms-stages">
            {d.stages.map((s) => (
              <div key={s.no} className={`ms-stage ${s.active ? '' : 'off'}`}>
                <span className="ms-stage-no" style={{ background: s.color }}>{s.no}</span>
                <div className="grow">
                  <div className="ms-stage-t"><b>{s.label}</b>{s.throughout && <span className="ms-chip">All through the works</span>}{!s.active && <span className="ms-chip bad">Switched off</span>}</div>
                  <p>{s.what}</p>
                  {s.records && <p className="muted small"><b>Record made:</b> {s.records}</p>}
                  <div className="ms-meta">{live.filter((i) => i.kind === 'work' && i.stage_no === s.no).map((i) => <span key={i.id} className="ms-tag">{i.code}</span>)}</div>
                </div>
                {d.can_edit && <button className="ms-btn" onClick={() => setEditStage(s)}>Edit</button>}
              </div>
            ))}
          </div>
        </>
      )}

      {weights && <WeightsForm d={d} onClose={() => setWeights(false)} onSaved={saved} />}
      {editStage && <StageForm s={editStage === 'new' ? null : editStage} next={Math.max(-1, ...d.stages.map((s) => s.no)) + 1} onClose={() => setEditStage(null)} onSaved={saved} />}
      {editInd && <IndForm i={editInd.i} kind={editInd.kind} reform={editInd.reform} code={editInd.code} stages={d.stages} reforms={d.reforms} onClose={() => setEditInd(null)} onSaved={saved} />}
    </div></div>
  );
}

function Library({ d, pick, setPick, showOff, setShowOff, onAdd, onEdit, onAddStage, onToggle }: {
  d: Data; pick: string; setPick: (c: string) => void; showOff: boolean; setShowOff: (v: boolean) => void;
  onAdd: (kind: 'project' | 'work') => void; onEdit: (i: Ind) => void; onAddStage: (code: string) => void; onToggle: (i: Ind) => void;
}) {
  const rf = d.reforms.find((r) => r.code === pick)!;
  const rows = d.indicators.filter((i) => i.reform === pick && (showOff || i.active));
  const proj = rows.filter((i) => i.kind === 'project');
  const workCodes = [...new Set(rows.filter((i) => i.kind === 'work').map((i) => i.code))];
  const items = [...proj.map((i) => ({ code: i.code, w: i.weight })), ...workCodes.map((c) => ({ code: c, w: rows.find((i) => i.code === c && i.weight !== null)?.weight ?? null }))];
  const set = items.filter((x) => x.w !== null).reduce((a, x) => a + (x.w as number), 0);
  const unset = items.filter((x) => x.w === null).length;
  const share = unset ? Math.max(0, 100 - set) / unset : 0;
  const eff = (w: number | null) => Math.round((w ?? share) * 10) / 10;
  const total = items.reduce((a, x) => a + (x.w ?? share), 0);
  const stageOf = (n: number | null) => d.stages.find((s) => s.no === n);
  return (
    <div className="ms-lib">
      <aside className="ms-card ms-reflist">
        <h3>Reforms</h3>
        {d.reforms.map((r) => {
          const n = new Set(d.indicators.filter((i) => i.reform === r.code && i.active).map((i) => `${i.kind}${i.code}`)).size;
          return (
            <button key={r.code} className={`ms-ref ${r.code === pick ? 'on' : ''}`} onClick={() => setPick(r.code)}>
              <span className="ms-ref-code">{r.code}</span>
              <span className="grow"><b>{r.title}</b><small>{n} indicator{n === 1 ? '' : 's'} · weight {d.weights[r.code] ?? 0}%</small></span>
            </button>
          );
        })}
      </aside>
      <section className="ms-card ms-detail">
        <div className="ms-detail-h">
          <div className="grow"><h3><span className="ms-code">{rf.code}</span> {rf.title}</h3><p>{rf.summary}</p></div>
          {d.can_edit && <div className="ms-actions"><button className="ms-btn primary" onClick={() => onAdd('project')}>+ Project indicator</button><button className="ms-btn primary" onClick={() => onAdd('work')}>+ Work indicator</button></div>}
        </div>
        <div className="ms-bar">
          {items.length > 0 && <span className={`ms-chip ${Math.abs(total - 100) < 0.5 ? 'ok' : 'bad'}`}><i />Indicator weights total {Math.round(total * 10) / 10}%{unset === items.length ? ' (equal shares)' : ''}</span>}
          <span className="ms-chip">Reform weight in portfolio: {d.weights[rf.code] ?? 0}%</span>
          <span className="grow" />
          <label className="ms-check"><input type="checkbox" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} /> Show switched-off</label>
        </div>

        <h4 className="ms-sec">Project indicators <span>reported for the whole project, each period</span></h4>
        {!proj.length && <p className="ms-empty">No project indicator for this reform.</p>}
        {proj.map((i) => (
          <article key={i.id} className={`ms-ind ${i.active ? '' : 'off'}`}>
            <div className="ms-ind-h"><span className="ms-code soft">{i.code}</span><b>{i.name}</b>{i.critical && <span className="ms-chip crit">Critical</span>}{!i.active && <span className="ms-chip bad">Switched off</span>}</div>
            <p className="ms-rule">{i.rule || '—'}</p>
            <div className="ms-meta"><span><em>How often</em> {INDICATOR_FREQ[i.freq]}</span><span><em>Weight</em> <b>{eff(i.weight)}%</b>{i.weight === null ? ' (equal share)' : ''}</span>{i.measure && <span className="ms-measure"><em>Measured</em> {i.measure}</span>}</div>
            {d.can_edit && <div className="ms-ind-btns"><button className="ms-btn" onClick={() => onEdit(i)}><Icon name="admin" size={14} /> Edit details</button><span className="grow" /><button className={`ms-btn ${i.active ? 'danger' : ''}`} onClick={() => onToggle(i)}>{i.active ? 'Switch off' : 'Switch on'}</button></div>}
          </article>
        ))}

        <h4 className="ms-sec">Work indicators <span>checked on each work stretch, at its stage</span></h4>
        {!workCodes.length && <p className="ms-empty">No work indicator for this reform.</p>}
        {workCodes.map((c) => {
          const at = rows.filter((i) => i.kind === 'work' && i.code === c).sort((a, b) => (a.stage_no ?? 0) - (b.stage_no ?? 0));
          const first = at[0];
          const w = at.find((i) => i.weight !== null)?.weight ?? null;
          return (
            <article key={c} className="ms-ind">
              <div className="ms-ind-h"><span className="ms-code soft">{c}</span><b>{first.name}</b>{at.some((i) => i.critical) && <span className="ms-chip crit">Critical</span>}</div>
              <p className="ms-rule">{first.rule || '—'}</p>
              <div className="ms-meta"><span><em>Weight</em> <b>{eff(w)}%</b>{w === null ? ' (equal share)' : ''}</span><span><em>Checked at</em> {at.length} stage{at.length === 1 ? '' : 's'}</span></div>
              <ul className="ms-stagelist">
                {at.map((i) => {
                  const st = stageOf(i.stage_no);
                  return (
                    <li key={i.id} className={i.active ? '' : 'off'}>
                      <span className="ms-stage-no sm" style={{ background: st?.color ?? '#94a3b8' }}>{i.stage_no}</span>
                      <span className="grow"><b>{st?.label ?? `Stage ${i.stage_no}`}</b><small>{i.checked || '—'}</small>{i.recorded_in && <small className="muted">Recorded in: {i.recorded_in}</small>}</span>
                      {!i.active && <span className="ms-chip bad">Off</span>}
                      {d.can_edit && <><button className="ms-btn sm" onClick={() => onEdit(i)}>Edit</button><button className="ms-btn sm" onClick={() => onToggle(i)}>{i.active ? 'Off' : 'On'}</button></>}
                    </li>
                  );
                })}
              </ul>
              {d.can_edit && <div className="ms-ind-btns"><button className="ms-btn" onClick={() => onAddStage(c)}>+ Check at another stage</button></div>}
            </article>
          );
        })}
      </section>
    </div>
  );
}

function WeightsForm({ d, onClose, onSaved }: { d: Data; onClose: () => void; onSaved: () => void }) {
  const [w, setW] = useState<Record<string, string>>(Object.fromEntries(d.reforms.map((r) => [r.code, String(d.weights[r.code] ?? 0)])));
  const [msg, setMsg] = useState('');
  const total = Object.values(w).reduce((a, x) => a + (Number(x) || 0), 0);
  const save = async () => {
    setMsg('');
    try { await api('/api/masters/reform-weights', { weights: Object.fromEntries(Object.entries(w).map(([k, v]) => [k, Number(v) || 0])) }); onSaved(); } catch (e) { setMsg((e as Error).message); }
  };
  return (
    <Modal title="Reform weights" onClose={onClose} footer={<><span className={`ms-chip ${Math.abs(total - 100) < 0.05 ? 'ok' : 'bad'}`}><i />Total {Math.round(total * 100) / 100}%</span><span className="grow" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={Math.abs(total - 100) >= 0.05} onClick={save}>Save</button></>}>
      <div className="ms-weights">
        {d.reforms.map((r) => (
          <label key={r.code} className="ms-wrow"><span className="ms-code">{r.code}</span><span className="grow">{r.title}</span>
            <span className="ms-pct"><input type="number" min={0} max={100} step={0.5} value={w[r.code]} onChange={(e) => setW({ ...w, [r.code]: e.target.value })} />%</span></label>
        ))}
        {msg && <p className="error">{msg}</p>}
      </div>
    </Modal>
  );
}

function StageForm({ s, next, onClose, onSaved }: { s: Stage | null; next: number; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Stage>(s ?? { no: next, label: '', what: '', records: '', color: '#64748b', throughout: false, active: true });
  const [msg, setMsg] = useState('');
  const save = async () => { setMsg(''); try { await api('/api/masters/stages', f); onSaved(); } catch (e) { setMsg((e as Error).message); } };
  return (
    <Modal title={s ? `Stage ${s.no}: ${s.label}` : 'Add a stage'} onClose={onClose}
      footer={<><span className="grow" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save</button></>}>
      <div className="ms-form">
        <div className="ms-row2">
          <label className="field">Number<input type="number" min={0} max={99} value={f.no} disabled={!!s} onChange={(e) => setF({ ...f, no: Number(e.target.value) })} /></label>
          <label className="field">Colour<input type="color" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} /></label>
        </div>
        <label className="field">Stage<input value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></label>
        <label className="field">What happens<textarea rows={3} value={f.what} onChange={(e) => setF({ ...f, what: e.target.value })} /></label>
        <label className="field">Record made<textarea rows={3} value={f.records} onChange={(e) => setF({ ...f, records: e.target.value })} /></label>
        <label className="ms-check"><input type="checkbox" checked={f.throughout} onChange={(e) => setF({ ...f, throughout: e.target.checked })} /> Checks made all through the works (due on every started stretch; a stretch is not set to this stage)</label>
        <label className="ms-check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> In use</label>
        {msg && <p className="error">{msg}</p>}
      </div>
    </Modal>
  );
}

function IndForm({ i, kind, reform, code, stages, reforms, onClose, onSaved }: { i: Ind | null; kind: 'project' | 'work'; reform: string; code?: string; stages: Stage[]; reforms: { code: string; title: string }[]; onClose: () => void; onSaved: () => void }) {
  const k = i?.kind ?? kind;
  const [f, setF] = useState({
    code: i?.code ?? code ?? '', reform: i?.reform ?? reform, stage_no: i?.stage_no ?? (k === 'work' ? stages.find((s) => !s.throughout)?.no ?? 0 : null), name: i?.name ?? '', checked: i?.checked ?? '',
    rule: i?.rule ?? '', measure: i?.measure ?? '', recorded_in: i?.recorded_in ?? '', freq: i?.freq ?? 'once', sort: i?.sort ?? 0, active: i?.active ?? true,
    weight: i?.weight === null || i?.weight === undefined ? '' : String(i.weight), critical: i?.critical ?? false,
  });
  const [msg, setMsg] = useState('');
  const save = async () => {
    setMsg('');
    try {
      await api('/api/masters/indicators', { ...f, id: i?.id, kind: k, code: f.code.trim().toUpperCase(), weight: f.weight.trim() === '' ? null : Number(f.weight) });
      onSaved();
    } catch (e) { setMsg((e as Error).message); }
  };
  return (
    <Modal size="large" title={i ? `${i.code} · ${k === 'work' ? `stage ${i.stage_no}` : 'project indicator'}` : k === 'work' ? (code ? `${code} · check at another stage` : 'Add a work indicator') : 'Add a project indicator'} onClose={onClose}
      footer={<><span className="grow" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save</button></>}>
      <div className="ms-form">
        <div className="ms-row3">
          <label className="field">Indicator code<input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="R04-S3" /></label>
          <label className="field">Reform<select value={f.reform} onChange={(e) => setF({ ...f, reform: e.target.value })}>{reforms.map((r) => <option key={r.code} value={r.code}>{r.code} · {r.title}</option>)}</select></label>
          {k === 'work'
            ? <label className="field">Checked at stage<select value={f.stage_no ?? ''} onChange={(e) => setF({ ...f, stage_no: Number(e.target.value) })}>{stages.map((s) => <option key={s.no} value={s.no}>{s.no} · {s.label}</option>)}</select></label>
            : <label className="field">How often reported<select value={f.freq} onChange={(e) => setF({ ...f, freq: e.target.value as IndicatorFreq })}>{(Object.keys(INDICATOR_FREQ) as IndicatorFreq[]).map((x) => <option key={x} value={x}>{INDICATOR_FREQ[x]}</option>)}</select></label>}
        </div>
        <label className="field">Indicator<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        {k === 'work' && <label className="field">What is checked at this stage<textarea rows={3} value={f.checked} onChange={(e) => setF({ ...f, checked: e.target.value })} /></label>}
        <label className="field">Pass rule<textarea rows={5} value={f.rule} onChange={(e) => setF({ ...f, rule: e.target.value })} /></label>
        <label className="field">How it is measured<textarea rows={3} value={f.measure} onChange={(e) => setF({ ...f, measure: e.target.value })} /></label>
        {k === 'work' && <label className="field">Recorded in<input value={f.recorded_in} onChange={(e) => setF({ ...f, recorded_in: e.target.value })} /></label>}
        <div className="ms-row2">
          <label className="field">Weight within the reform (%)<input type="number" min={0} max={100} step={0.5} value={f.weight} placeholder="Equal share" onChange={(e) => setF({ ...f, weight: e.target.value })} /></label>
          <label className="ms-check pad"><input type="checkbox" checked={f.critical} onChange={(e) => setF({ ...f, critical: e.target.checked })} /> Critical: a Not complied result turns the reform Red</label>
        </div>
        <label className="ms-check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> In use (switch off instead of deleting; reports made against it are kept)</label>
        {msg && <p className="error">{msg}</p>}
      </div>
    </Modal>
  );
}
