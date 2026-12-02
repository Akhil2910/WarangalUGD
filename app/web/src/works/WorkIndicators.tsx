/**
 * Work indicators and masters.
 * - WorkTab: on a work stretch, its work stage (set by hand) and the work indicators due at that stage; each report
 *   goes PIU → PMU → Commissioner → PDMC.
 * - WorkReportsPage: every stretch report, filtered; approvers pass many on at once.
 * - MastersPage: the stage list, project indicators and work indicators; added to and changed by those who keep them.
 * - WorkSummary: the dashboard panel, by reform and indicator.
 */
import { useEffect, useMemo, useState } from 'react';
import { complianceScore, INDICATOR_FREQ, REFORM_RESULT, REPORT_STATUS, RESULT_SHORT, type IndicatorFreq, type PeriodStatus, type ReformResult } from 'shared';
import { api } from '../api.ts';
import { Modal } from './Modal.tsx';
import { Icon } from '../ui.tsx';
import { allowed, allowedAny } from '../perm.ts';
import { fmtTime } from './util.tsx';
import { Decide, ReportForm, Track, type WorkSum } from './Reforms.tsx';

interface Step { step: string; note: string; by_name: string | null; by_role: string | null; at: string | null }
interface Rep { id: number; indicator_id: number; result: ReformResult; note: string; files: { id: string; name: string; kind: string }[]; status: PeriodStatus; status_label: string; observation: boolean; submitted_at: string | null; steps: Step[]; can_act: boolean; blocked_reason: string }
interface Stage { no: number; label: string; what: string; records: string; color: string; throughout: boolean; active: boolean }
interface Ind { id: number; kind: 'project' | 'work'; code: string; reform: string; stage_no: number | null; name: string; checked: string; rule: string; measure: string; recorded_in: string; freq: IndicatorFreq; sort: number; active: boolean }
interface Due extends Ind { status: PeriodStatus; status_label: string; report: Rep | null; history: Rep[]; can_report: boolean }
interface Work { code: string; stage_no: number; stages: Stage[]; suggested_stage: number | null; due: Due[]; earlier: Due[]; moves: { from_no: number | null; to_no: number; note: string; at: string; by_name: string | null }[]; can: { set_stage: boolean; report: boolean } }

const chip = (s: PeriodStatus) => `pchip ${REPORT_STATUS[s].tone}`;
const resChip = (r: ReformResult) => `rf-res ${r}`;
const SHORT = ['PIU', 'PMU', 'Comm.', 'PDMC'];
const STEP_AT: Record<PeriodStatus, number> = { not_reported: 0, returned: 0, submitted: 1, checked: 2, approved: 3, reviewed: 4 };
function Dots({ status }: { status: PeriodStatus }) {
  const k = STEP_AT[status];
  return (
    <span className="rf-steps" title={REPORT_STATUS[status].label}>
      {SHORT.map((s, n) => <span key={s} className={`rf-dot ${n < k ? 'done' : n === k ? (status === 'returned' ? 'back' : status === 'not_reported' ? 'due' : 'now') : ''}`}><i>{n < k ? '✓' : ''}</i>{s}</span>)}
    </span>
  );
}

// ======================= on a work stretch =======================
export function WorkTab({ code, onChanged }: { code: string; onChanged: () => void }) {
  const [w, setW] = useState<Work | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => { api<Work>(`/api/stretches/${code}/work`).then(setW).catch((e) => setErr((e as Error).message)); }, [code, tick]);
  if (err) return <p className="error">{err}</p>;
  if (!w) return <p className="muted">Loading…</p>;
  const done = () => { setTick((t) => t + 1); onChanged(); };
  const stage = w.stages.find((s) => s.no === w.stage_no);
  const sel = [...w.due, ...w.earlier].find((d) => d.id === open);
  const regular = w.due.filter((d) => !w.stages.find((s) => s.no === d.stage_no)?.throughout);
  const through = w.due.filter((d) => w.stages.find((s) => s.no === d.stage_no)?.throughout);
  return (
    <div className="wk">
      <StageBox w={w} onDone={done} />
      <h4 className="wk-h">Due at this stage <span className="muted small">· {stage?.label ?? `Stage ${w.stage_no}`}</span></h4>
      {!regular.length && <p className="muted small">No work indicator is checked at this stage.</p>}
      <IndList rows={regular} onOpen={setOpen} />
      {through.length > 0 && <><h4 className="wk-h">All through the works</h4><IndList rows={through} onOpen={setOpen} /></>}
      {w.earlier.length > 0 && <><h4 className="wk-h">Reported at earlier stages</h4><IndList rows={w.earlier} onOpen={setOpen} /></>}
      {sel && <WorkModal code={code} ind={sel} stages={w.stages} onClose={() => setOpen(null)} onDone={() => { done(); }} />}
    </div>
  );
}

function IndList({ rows, onOpen }: { rows: Due[]; onOpen: (id: number) => void }) {
  return (
    <div className="wk-list">
      {rows.map((d) => {
        const mine = !!d.report?.can_act || (d.status === 'returned' && d.can_report);
        return (
          <button key={d.id} className={`wk-row ${mine ? 'mine' : ''}`} onClick={() => onOpen(d.id)}>
            <span className="rf-icode">{d.code}</span>
            <span className="wk-what"><b>{d.name}</b><span className="muted small">{d.checked}</span></span>
            <span className="wk-side">
              {d.report && d.status !== 'returned' && <span className={resChip(d.report.result)} title={REFORM_RESULT[d.report.result]}>{RESULT_SHORT[d.report.result]}</span>}
              <Dots status={d.status} />
              <span className={chip(d.status)}>{d.status_label}</span>
              {mine && <span className="rf-yours">Your turn</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function StageBox({ w, onDone }: { w: Work; onDone: () => void }) {
  const [edit, setEdit] = useState(false);
  const [to, setTo] = useState(w.stage_no);
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState('');
  const regular = w.stages.filter((s) => !s.throughout && s.active);
  const cur = w.stages.find((s) => s.no === w.stage_no);
  const hint = w.suggested_stage !== null && w.suggested_stage !== w.stage_no ? w.stages.find((s) => s.no === w.suggested_stage) : null;
  const save = async () => {
    setMsg('');
    try { await api(`/api/stretches/${w.code}/work-stage`, { to, note }); setEdit(false); setNote(''); onDone(); } catch (e) { setMsg((e as Error).message); }
  };
  return (
    <div className="wk-stage">
      <div className="wk-stage-top">
        <span className="wk-stage-dot" style={{ background: cur?.color ?? '#94a3b8' }} />
        <div className="grow">
          <span className="muted small">Work stage (set by hand)</span>
          <b>{w.stage_no} · {cur?.label ?? 'Not in the stage list'}</b>
          {cur?.what && <div className="muted small">{cur.what}</div>}
        </div>
        {w.can.set_stage && !edit && <button className="btn" onClick={() => setEdit(true)}>Change stage</button>}
      </div>
      {hint && <p className="small wk-hint"><Icon name="info" size={14} /> The work recorded on this stretch points to <b>{hint.no} · {hint.label}</b>.</p>}
      {edit && (
        <div className="pc-form">
          <div className="wk-stage-pick">
            {regular.map((s) => <button key={s.no} className={`chip ${to === s.no ? 'on' : ''}`} onClick={() => setTo(s.no)}><i className="wk-sw" style={{ background: s.color }} />{s.no} · {s.label}</button>)}
          </div>
          <label className="field">Note (optional)<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. road cut today" /></label>
          {msg && <p className="error">{msg}</p>}
          <div className="row-btns"><button className="btn" onClick={() => { setEdit(false); setTo(w.stage_no); }}>Cancel</button><button className="btn primary" disabled={to === w.stage_no} onClick={save}>Set stage</button></div>
        </div>
      )}
      {w.moves.length > 0 && (
        <details className="wk-moves"><summary className="small">Stage changes ({w.moves.length})</summary>
          <ul>{w.moves.map((m, i) => <li key={i} className="small">{fmtTime(m.at)} · {m.by_name ?? '—'}: {m.from_no ?? '—'} → {m.to_no}{m.note ? ` · “${m.note}”` : ''}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

function WorkModal({ code, ind, stages, onClose, onDone }: { code: string; ind: Due; stages: Stage[]; onClose: () => void; onDone: () => void }) {
  const [reporting, setReporting] = useState(false);
  const [pick, setPick] = useState<number | null>(ind.report?.id ?? null);
  const r = ind.history.find((h) => h.id === pick) ?? ind.report;
  const st = stages.find((s) => s.no === ind.stage_no);
  return (
    <Modal size="large" title={<>{ind.code} · {ind.name}</>} onClose={onClose}>
      <div className="rf-det">
        <div className="muted small">{ind.reform} · checked at stage {ind.stage_no} · {st?.label} · work stretch {code}</div>
        <div className="rf-rule"><span>What is checked at this stage</span><p>{ind.checked || '—'}</p></div>
        <details><summary className="small">Pass rule, how it is measured, where it is recorded</summary>
          <div className="rf-rule"><span>Pass rule</span><p>{ind.rule || '—'}</p></div>
          <div className="rf-rule"><span>How it is measured</span><p>{ind.measure || '—'}</p></div>
          <div className="rf-rule"><span>Recorded in</span><p>{ind.recorded_in || '—'}</p></div>
        </details>
        {ind.history.length > 1 && (
          <div className="pc-periods">
            {ind.history.map((h, i) => <button key={h.id} className={`pc-per ${h.id === r?.id ? 'on' : ''}`} onClick={() => setPick(h.id)}><span>{i === 0 ? 'Latest' : fmtTime(h.submitted_at)}</span><i className={`dotk ${REPORT_STATUS[h.status].tone}`} /></button>)}
          </div>
        )}
        <div className="rf-status"><span className={chip(r ? r.status : 'not_reported')}>{r ? r.status_label : 'Not reported'}</span></div>
        <Track report={r ?? null} />
        {r && (
          <div className="pc-rec">
            <div><span>Result</span> <span className={resChip(r.result)}>{REFORM_RESULT[r.result]}</span></div>
            {r.note && <div><span>PIU note</span> {r.note}</div>}
            {r.files.length > 0 && <div><span>Evidence</span> {r.files.map((f) => <a key={f.id} href={`/api/files/${f.id}`} target="_blank" rel="noreferrer">{f.name || f.kind}</a>)}</div>}
          </div>
        )}
        {r?.can_act && r.id === ind.report?.id && <Decide report={r} url={`/api/work-reports/${r.id}/decide`} onDone={onDone} />}
        {r?.blocked_reason && <p className="muted small">{r.blocked_reason}</p>}
        {ind.can_report && !reporting && <div className="row-btns"><button className="btn primary" onClick={() => setReporting(true)}>{ind.status === 'returned' ? 'Report again' : ind.status === 'reviewed' ? 'Report the next check' : 'Report this check'}</button></div>}
        {reporting && <ReportForm postUrl={`/api/stretches/${code}/work/${ind.id}/report`} numbers={false} onCancel={() => setReporting(false)} onDone={() => { setReporting(false); onDone(); }} />}
        {!r && !ind.can_report && <p className="muted small">Not reported yet. The PIU Officer of this area reports it.</p>}
      </div>
    </Modal>
  );
}

// ======================= the list of stretch reports =======================
interface Row extends Rep { stretch_code: string; road_name: string | null; admin_zone: string; ward: number; work_stage: number | null; code: string; name: string; stage_no: number; reform: string }
export interface WorkFilter { indicator?: string; stage?: number; status?: string; reform?: string; mine?: boolean }

export function WorkReportsPage({ focus, onOpen, onChanged, zones }: { focus?: WorkFilter | null; onOpen: (code: string) => void; onChanged: () => void; zones: string[] }) {
  const approver = allowedAny('reform.check', 'reform.approve', 'reform.review');
  const [f, setF] = useState<WorkFilter & { zone?: string; q?: string }>(focus ?? { mine: approver || allowed('reform.report') });
  const [rows, setRows] = useState<Row[] | null>(null);
  const [more, setMore] = useState(false);
  const [sum, setSum] = useState<{ stages: Stage[]; indicators: WorkSum[] } | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [tick, setTick] = useState(0);
  const [msg, setMsg] = useState('');
  useEffect(() => { if (focus) setF(focus); }, [focus]);
  useEffect(() => { api<{ stages: Stage[]; indicators: WorkSum[] }>('/api/work-summary').then(setSum); }, [tick]);
  useEffect(() => {
    const p = new URLSearchParams();
    if (f.indicator) p.set('indicator', f.indicator);
    if (f.stage !== undefined) p.set('stage', String(f.stage));
    if (f.status) p.set('status', f.status);
    if (f.reform) p.set('reform', f.reform);
    if (f.zone) p.set('zone', f.zone);
    if (f.q) p.set('q', f.q);
    if (f.mine) p.set('mine', '1');
    setRows(null);
    const t = setTimeout(() => api<{ reports: Row[]; more: boolean }>(`/api/work-reports?${p}`).then((x) => { setRows(x.reports); setMore(x.more); setPicked(new Set()); }), 150);
    return () => clearTimeout(t);
  }, [f, tick]);
  const codes = useMemo(() => [...new Set((sum?.indicators ?? []).map((i) => i.code))].sort(), [sum]);
  const actable = (rows ?? []).filter((r) => r.can_act);
  const forward = async () => {
    setMsg('');
    const x = await api<{ done: number; skipped: { id: number; reason: string }[] }>('/api/work-reports/forward-many', { ids: [...picked] });
    setMsg(`${x.done} passed on${x.skipped.length ? `; ${x.skipped.length} not: ${[...new Set(x.skipped.map((s) => s.reason))].join(' ')}` : ''}.`);
    setTick((t) => t + 1); onChanged();
  };
  const verb = (s: PeriodStatus) => (s === 'submitted' ? 'Super-checked: send to the Commissioner' : s === 'checked' ? 'Approve' : 'Reviewed: no observations');
  const pickedRows = (rows ?? []).filter((r) => picked.has(r.id));
  const oneStep = new Set(pickedRows.map((r) => r.status)).size === 1;
  return (
    <div className="page"><div className="rf">
      <div className="rf-top">
        <div><h2>Work-indicator reports</h2><p className="muted small">Reports made on work stretches, at their work stage · each goes PIU → PMU → Commissioner → PDMC</p></div>
        <label className="rf-search"><Icon name="search" size={16} /><input value={f.q ?? ''} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Stretch code or road" /></label>
      </div>
      <div className="rf-filters">
        <button className={f.mine ? 'on' : ''} onClick={() => setF({ ...f, mine: !f.mine })}>Needs my action</button>
        <select value={f.status ?? ''} onChange={(e) => setF({ ...f, status: e.target.value || undefined })} aria-label="Where it is">
          <option value="">Anywhere in the chain</option>
          {(['submitted', 'checked', 'approved', 'reviewed', 'returned'] as const).map((s) => <option key={s} value={s}>{REPORT_STATUS[s].label}</option>)}
        </select>
        <select value={f.indicator ?? ''} onChange={(e) => setF({ ...f, indicator: e.target.value || undefined })} aria-label="Indicator">
          <option value="">All work indicators</option>
          {codes.map((c) => <option key={c} value={c}>{c} · {sum!.indicators.find((i) => i.code === c)!.name.slice(0, 50)}</option>)}
        </select>
        <select value={f.stage ?? ''} onChange={(e) => setF({ ...f, stage: e.target.value === '' ? undefined : Number(e.target.value) })} aria-label="Stage">
          <option value="">All stages</option>
          {(sum?.stages ?? []).map((s) => <option key={s.no} value={s.no}>{s.no} · {s.label}</option>)}
        </select>
        <select value={f.zone ?? ''} onChange={(e) => setF({ ...f, zone: e.target.value || undefined })} aria-label="Zone">
          <option value="">All zones</option>
          {zones.map((z) => <option key={z} value={z}>Zone {z}</option>)}
        </select>
        {(f.indicator || f.stage !== undefined || f.status || f.zone || f.q || f.reform) && <button className="link" onClick={() => setF({ mine: f.mine })}>Clear filter</button>}
      </div>
      {actable.length > 0 && (
        <div className="wk-bulk">
          <label><input type="checkbox" checked={actable.every((r) => picked.has(r.id))} onChange={(e) => setPicked(new Set(e.target.checked ? actable.map((r) => r.id) : []))} /> Select all I can act on ({actable.length})</label>
          <span className="grow" />
          {picked.size > 0 && <button className="btn primary" disabled={!oneStep} title={oneStep ? '' : 'Choose reports at the same step'} onClick={forward}>{oneStep ? verb(pickedRows[0].status) : 'Pass on'} · {picked.size}</button>}
        </div>
      )}
      {msg && <p className="small ok-t">{msg}</p>}
      {!rows ? <p className="muted">Loading…</p> : !rows.length ? <p className="muted rf-empty">No reports match. Reports are made on each work stretch (open it from the map or the Works list → Work indicators).</p> : (
        <div className="table-wrap"><table className="grid wk-tbl">
          <thead><tr><th /><th>Work stretch</th><th>Indicator</th><th>Stage</th><th>Result</th><th>Where it is</th><th>Reported</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={r.can_act ? 'mine' : ''} onClick={() => onOpen(r.stretch_code)}>
                <td onClick={(e) => e.stopPropagation()}>{r.can_act && <input type="checkbox" aria-label="Select" checked={picked.has(r.id)} onChange={(e) => { const n = new Set(picked); if (e.target.checked) n.add(r.id); else n.delete(r.id); setPicked(n); }} />}</td>
                <td><b>{r.stretch_code}</b><div className="muted small">{r.road_name || '—'} · Zone {r.admin_zone} · Ward {r.ward}</div></td>
                <td><span className="rf-icode">{r.code}</span> {r.name}</td>
                <td>{r.stage_no}</td>
                <td><span className={resChip(r.result)} title={REFORM_RESULT[r.result]}>{RESULT_SHORT[r.result]}</span></td>
                <td><Dots status={r.status} /><div><span className={chip(r.status)}>{r.status_label}</span></div></td>
                <td className="small">{fmtTime(r.submitted_at)}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {more && <p className="muted small">Showing the newest 200. Narrow the filter to see others.</p>}
    </div></div>
  );
}

// ======================= dashboard panel =======================
export function WorkSummary({ onOpen }: { onOpen: (f: WorkFilter) => void }) {
  const [d, setD] = useState<{ stages: Stage[]; indicators: WorkSum[] } | null>(null);
  useEffect(() => { api<{ stages: Stage[]; indicators: WorkSum[] }>('/api/work-summary').then(setD); }, []);
  if (!d) return null;
  const codes = [...new Set(d.indicators.map((i) => i.code))];
  const tot = (k: keyof WorkSum) => d.indicators.reduce((a, i) => a + (i[k] as number), 0);
  return (
    <section className="dash-card wk-dash">
      <header className="wk-dash-h"><h3>Reform work indicators</h3><span className="muted small">on the work stretches · {codes.length} indicators at {d.indicators.length} stage checks</span></header>
      <div className="wk-dash-tiles">
        <button onClick={() => onOpen({ status: 'submitted' })}><b>{tot('submitted')}</b><span>With PMU</span></button>
        <button onClick={() => onOpen({ status: 'checked' })}><b>{tot('checked_n')}</b><span>With the Commissioner</span></button>
        <button onClick={() => onOpen({ status: 'approved' })}><b>{tot('approved')}</b><span>With PDMC</span></button>
        <button onClick={() => onOpen({ status: 'returned' })} className={tot('returned') ? 'bad' : ''}><b>{tot('returned')}</b><span>Returned</span></button>
        <button onClick={() => onOpen({ status: 'reviewed' })}><b>{(() => { const sc = complianceScore({ complied: tot('complied'), partial: tot('partial'), not_complied: tot('not_complied') }); return sc === null ? '—' : `${Math.round(sc * 100)}%`; })()}</b><span>Compliance score · {tot('complied')} complied, {tot('partial')} partial, {tot('not_complied')} not</span></button>
      </div>
      <div className="table-wrap"><table className="grid">
        <thead><tr><th>Indicator</th><th>Stages</th><th className="wk-num">Due now</th><th className="wk-num">To report</th><th className="wk-num">In approval</th><th className="wk-num">Complied</th><th className="wk-num">Partial</th><th className="wk-num">Not complied</th></tr></thead>
        <tbody>
          {codes.map((c) => {
            const at = d.indicators.filter((i) => i.code === c);
            const s = (k: keyof WorkSum) => at.reduce((a, i) => a + (i[k] as number), 0);
            return (
              <tr key={c} onClick={() => onOpen({ indicator: c })} className="click">
                <td><span className="rf-icode">{c}</span> {at[0].name}</td>
                <td className="small">{at.map((i) => i.stage_no).join(', ')}</td>
                <td className="wk-num">{s('due').toLocaleString('en-IN')}</td>
                <td className="wk-num">{s('to_report').toLocaleString('en-IN')}</td>
                <td className="wk-num">{s('submitted') + s('checked_n') + s('approved')}</td>
                <td className="wk-num">{s('complied')}</td>
                <td className="wk-num">{s('partial')}</td>
                <td className="wk-num">{s('not_complied')}</td>
              </tr>
            );
          })}
        </tbody>
      </table></div>
    </section>
  );
}

// ======================= masters =======================
const REFORM_CODES = ['R01', 'R02', 'R03', 'R04', 'R05', 'R06', 'R07', 'R08', 'R09', 'R10', 'R11', 'R12'];
type MTab = 'stages' | 'work' | 'project';

export function MastersPage({ onChanged }: { onChanged: () => void }) {
  const [d, setD] = useState<{ reforms: { code: string; title: string }[]; stages: Stage[]; indicators: Ind[]; can_edit: boolean } | null>(null);
  const [tab, setTab] = useState<MTab>('work');
  const [tick, setTick] = useState(0);
  const [editStage, setEditStage] = useState<Stage | 'new' | null>(null);
  const [editInd, setEditInd] = useState<Ind | 'new' | null>(null);
  const [q, setQ] = useState('');
  const [showOff, setShowOff] = useState(false);
  useEffect(() => { api<NonNullable<typeof d>>('/api/masters').then(setD); }, [tick]);
  if (!d) return <p className="muted" style={{ padding: 16 }}>Loading…</p>;
  const saved = () => { setEditStage(null); setEditInd(null); setTick((t) => t + 1); onChanged(); };
  const title = (c: string) => d.reforms.find((r) => r.code === c)?.title ?? c;
  const text = q.trim().toLowerCase();
  const inds = d.indicators.filter((i) => i.kind === tab && (showOff || i.active) && (!text || `${i.code} ${i.name} ${i.checked} ${i.reform}`.toLowerCase().includes(text)));
  const count = (k: 'work' | 'project') => d.indicators.filter((i) => i.kind === k && i.active).length;
  return (
    <div className="page"><div className="rf">
      <div className="rf-top">
        <div><h2>Masters</h2><p className="muted small">The stage list and the indicator lists the app works from. {d.can_edit ? 'You can add and change them; nothing is deleted — switch a row off instead.' : 'Read only: the PMU Officer or the Commissioner keeps them.'}</p></div>
        {tab !== 'stages' && <label className="rf-search"><Icon name="search" size={16} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an indicator" /></label>}
      </div>
      <nav className="tabs">
        <button className={tab === 'work' ? 'on' : ''} onClick={() => setTab('work')}>Work indicators ({count('work')})</button>
        <button className={tab === 'project' ? 'on' : ''} onClick={() => setTab('project')}>Project indicators ({count('project')})</button>
        <button className={tab === 'stages' ? 'on' : ''} onClick={() => setTab('stages')}>Stages ({d.stages.filter((s) => s.active).length})</button>
      </nav>
      <div className="rf-filters">
        {d.can_edit && <button className="on" onClick={() => (tab === 'stages' ? setEditStage('new') : setEditInd('new'))}>+ Add {tab === 'stages' ? 'a stage' : tab === 'work' ? 'a work indicator' : 'a project indicator'}</button>}
        {tab !== 'stages' && <label className="small"><input type="checkbox" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} /> Show switched-off rows</label>}
      </div>
      {tab === 'stages' ? (
        <div className="table-wrap"><table className="grid ms-tbl">
          <thead><tr><th>No.</th><th>Stage</th><th>What happens</th><th>Record made</th><th>Work indicators</th><th /></tr></thead>
          <tbody>
            {d.stages.map((s) => (
              <tr key={s.no} className={s.active ? '' : 'off'}>
                <td><span className="wk-sw big" style={{ background: s.color }} /> {s.no}</td>
                <td><b>{s.label}</b>{s.throughout && <div className="small muted">All through the works</div>}{!s.active && <div className="small bad-t">Switched off</div>}</td>
                <td className="small">{s.what}</td>
                <td className="small">{s.records}</td>
                <td className="small">{d.indicators.filter((i) => i.kind === 'work' && i.active && i.stage_no === s.no).map((i) => i.code).join(', ') || '—'}</td>
                <td>{d.can_edit && <button className="link" onClick={() => setEditStage(s)}>Change</button>}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      ) : (
        <div className="table-wrap"><table className="grid ms-tbl">
          <thead><tr><th>Code</th><th>Reform</th>{tab === 'work' ? <th>Stage</th> : <th>How often</th>}<th>Indicator</th>{tab === 'work' && <th>What is checked at this stage</th>}<th>Pass rule</th><th /></tr></thead>
          <tbody>
            {inds.map((i) => (
              <tr key={i.id} className={i.active ? '' : 'off'}>
                <td><b>{i.code}</b></td>
                <td className="small">{i.reform} · {title(i.reform)}</td>
                {tab === 'work' ? <td className="small">{i.stage_no} · {d.stages.find((s) => s.no === i.stage_no)?.label}</td> : <td className="small">{INDICATOR_FREQ[i.freq]}</td>}
                <td>{i.name}{!i.active && <div className="small bad-t">Switched off</div>}</td>
                {tab === 'work' && <td className="small">{i.checked}</td>}
                <td className="small"><div className="ms-rule">{i.rule}</div></td>
                <td>{d.can_edit && <button className="link" onClick={() => setEditInd(i)}>Change</button>}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {editStage && <StageForm s={editStage === 'new' ? null : editStage} next={Math.max(-1, ...d.stages.map((s) => s.no)) + 1} onClose={() => setEditStage(null)} onSaved={saved} />}
      {editInd && <IndForm i={editInd === 'new' ? null : editInd} kind={tab === 'project' ? 'project' : 'work'} stages={d.stages} reforms={d.reforms} onClose={() => setEditInd(null)} onSaved={saved} />}
    </div></div>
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
        <label className="field">Number<input type="number" min={0} max={99} value={f.no} disabled={!!s} onChange={(e) => setF({ ...f, no: Number(e.target.value) })} /></label>
        <label className="field">Stage<input value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></label>
        <label className="field">What happens<textarea rows={3} value={f.what} onChange={(e) => setF({ ...f, what: e.target.value })} /></label>
        <label className="field">Record made<textarea rows={3} value={f.records} onChange={(e) => setF({ ...f, records: e.target.value })} /></label>
        <label className="field">Colour on the work-stage pill<input type="color" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} /></label>
        <label className="small"><input type="checkbox" checked={f.throughout} onChange={(e) => setF({ ...f, throughout: e.target.checked })} /> Checks made all through the works (due on every started stretch; a stretch is not set to this stage)</label>
        <label className="small"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> In use</label>
        {msg && <p className="error">{msg}</p>}
      </div>
    </Modal>
  );
}

function IndForm({ i, kind, stages, reforms, onClose, onSaved }: { i: Ind | null; kind: 'project' | 'work'; stages: Stage[]; reforms: { code: string; title: string }[]; onClose: () => void; onSaved: () => void }) {
  const k = i?.kind ?? kind;
  const [f, setF] = useState({
    code: i?.code ?? '', reform: i?.reform ?? 'R01', stage_no: i?.stage_no ?? (k === 'work' ? stages[0]?.no ?? 0 : null), name: i?.name ?? '', checked: i?.checked ?? '',
    rule: i?.rule ?? '', measure: i?.measure ?? '', recorded_in: i?.recorded_in ?? '', freq: i?.freq ?? 'once', sort: i?.sort ?? 0, active: i?.active ?? true,
  });
  const [msg, setMsg] = useState('');
  const save = async () => {
    setMsg('');
    try { await api('/api/masters/indicators', { ...f, id: i?.id, kind: k, code: f.code.trim().toUpperCase() }); onSaved(); } catch (e) { setMsg((e as Error).message); }
  };
  return (
    <Modal size="large" title={i ? `${i.code} · ${k === 'work' ? `stage ${i.stage_no}` : 'project indicator'}` : k === 'work' ? 'Add a work indicator' : 'Add a project indicator'} onClose={onClose}
      footer={<><span className="grow" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save</button></>}>
      <div className="ms-form">
        <div className="ms-row">
          <label className="field">Indicator code<input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="R04-S3" /></label>
          <label className="field">Reform<select value={f.reform} onChange={(e) => setF({ ...f, reform: e.target.value })}>{REFORM_CODES.map((c) => <option key={c} value={c}>{c} · {reforms.find((r) => r.code === c)?.title}</option>)}</select></label>
          {k === 'work'
            ? <label className="field">Stage it is checked at<select value={f.stage_no ?? ''} onChange={(e) => setF({ ...f, stage_no: Number(e.target.value) })}>{stages.map((s) => <option key={s.no} value={s.no}>{s.no} · {s.label}</option>)}</select></label>
            : <label className="field">How often reported<select value={f.freq} onChange={(e) => setF({ ...f, freq: e.target.value as IndicatorFreq })}>{(Object.keys(INDICATOR_FREQ) as IndicatorFreq[]).map((x) => <option key={x} value={x}>{INDICATOR_FREQ[x]}</option>)}</select></label>}
        </div>
        <label className="field">Indicator<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        {k === 'work' && <label className="field">What is checked at this stage<textarea rows={3} value={f.checked} onChange={(e) => setF({ ...f, checked: e.target.value })} /></label>}
        <label className="field">Pass rule<textarea rows={5} value={f.rule} onChange={(e) => setF({ ...f, rule: e.target.value })} /></label>
        <label className="field">How it is measured<textarea rows={3} value={f.measure} onChange={(e) => setF({ ...f, measure: e.target.value })} /></label>
        {k === 'work' && <label className="field">Recorded in<input value={f.recorded_in} onChange={(e) => setF({ ...f, recorded_in: e.target.value })} /></label>}
        <label className="small"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> In use (switch off instead of deleting; reports made against it are kept)</label>
        {msg && <p className="error">{msg}</p>}
      </div>
    </Modal>
  );
}
