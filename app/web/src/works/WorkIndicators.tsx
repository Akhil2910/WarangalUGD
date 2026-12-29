/**
 * Work indicators and masters.
 * - WorkTab: on a work stretch, its work stage (in order; skips are flagged and explained) and the work indicators due at that stage; each report
 *   goes PIU → PMU → PDMC → Commissioner.
 * - WorkReportsPage: every stretch report, filtered; approvers pass many on at once.
 * (Masters are in Masters.tsx.)
 * - WorkSummary: the dashboard panel, by reform and indicator.
 */
import { useEffect, useMemo, useState } from 'react';
import { indiaDate, INDICATOR_FREQ, REFORM_RESULT, REPORT_STATUS, RESULT_SHORT, skippedStages, type EvidenceCheck, type IndicatorFreq, type IndicatorPart, type PartRecord, type PeriodStatus, type ReformResult, type TimedItem } from 'shared';
import { api } from '../api.ts';
import { FrontStrip } from './Fronts.tsx';
import { Modal } from './Modal.tsx';
import { Icon } from '../ui.tsx';
import { allowed, allowedAny } from '../perm.ts';
import { fmtDate, fmtTime } from './util.tsx';
import { SafetyNote } from './Safety.tsx';
import { TimedStrip } from './Timed.tsx';
import { ICode, MonthlySummary, PartsView } from './Parts.tsx';
import { ChecksBox, Decide, FlagChip, ReportForm, Track, type WorkSum } from './Reforms.tsx';

export const fmtMonth = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const n0 = (n: number) => n.toLocaleString('en-IN');
interface Step { step: string; note: string; by_name: string | null; by_role: string | null; at: string | null }
interface Rep { parts?: PartRecord[]; suggested?: ReformResult | null; id: number; indicator_id: number; result: ReformResult; note: string; files: { id: string; name: string; kind: string }[]; status: PeriodStatus; status_label: string; observation: boolean; period: string; submitted_at: string | null; steps: Step[]; can_act: boolean; blocked_reason: string; checks?: EvidenceCheck[]; flags?: number }
interface Stage { no: number; label: string; what: string; records: string; color: string; throughout: boolean; active: boolean }
interface Ind { id: number; kind: 'project' | 'work'; code: string; show: string; was: string; parts: IndicatorPart[]; reform: string; stage_no: number | null; name: string; checked: string; rule: string; measure: string; recorded_in: string; freq: IndicatorFreq; sort: number; active: boolean }
interface Month { key: string; label: string; period: string; status: PeriodStatus; status_label: string; report: Rep | null; ask: IndicatorPart[]; can_report: boolean }
interface Due extends Ind { cycle: '' | 'monthly' | 'project'; /** a monthly indicator's months, newest first */ months: Month[] | null; status: PeriodStatus; status_label: string; report: Rep | null; history: Rep[]; can_report: boolean }
interface Move { id: number; on: string; from_no: number | null; to_no: number; note: string; at: string; by_name: string | null; skipped: number[]; explanation: string; explained_by_name: string | null }
interface Work { code: string; stage_no: number; stages: Stage[]; suggested_stage: number | null; due: Due[]; earlier: Due[]; timed: TimedItem[]; moves: Move[]; can: { set_stage: boolean; report: boolean; explain: boolean } }

const chip = (s: PeriodStatus) => `pchip ${REPORT_STATUS[s].tone}`;
const resChip = (r: ReformResult) => `rf-res ${r}`;
const SHORT = ['PIU', 'PMU', 'PDMC', 'Comm.'];
const STEP_AT: Record<PeriodStatus, number> = { not_due: -1, not_reported: 0, returned: 0, submitted: 1, checked: 2, approved: 3, reviewed: 4 };
function Dots({ status }: { status: PeriodStatus }) {
  const k = STEP_AT[status];
  return (
    <span className="rf-steps" title={REPORT_STATUS[status].label}>
      {SHORT.map((s, n) => <span key={s} className={`rf-dot ${n < k ? 'done' : n === k ? (status === 'returned' ? 'back' : status === 'not_reported' ? 'due' : 'now') : ''}`}><i>{n < k ? '✓' : ''}</i>{s}</span>)}
    </span>
  );
}

// ======================= on a work stretch =======================
export function WorkTab({ code, onChanged, onFront }: { code: string; onChanged: () => void; onFront?: (id: number) => void }) {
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
  const monthly = w.due.filter((d) => d.months);
  const regular = w.due.filter((d) => !d.months && !w.stages.find((s) => s.no === d.stage_no)?.throughout);
  const through = w.due.filter((d) => !d.months && w.stages.find((s) => s.no === d.stage_no)?.throughout);
  return (
    <div className="wk">
      <StageBox w={w} onDone={done} />
      <FrontStrip key={tick} code={code} onOpen={onFront} />
      {monthly.length > 0 && <><h4 className="wk-h">Every month <span className="muted small">· while work is open here</span></h4><IndList rows={monthly} onOpen={setOpen} /></>}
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
            <span className="rf-icode">{d.show}</span>
            <span className="wk-what"><b>{d.name}</b><span className="muted small">{d.checked}{d.was && ` · earlier ${d.was}`}</span></span>
            <span className="wk-side">
              {d.report && d.status !== 'returned' && <span className={resChip(d.report.result)} title={REFORM_RESULT[d.report.result]}>{RESULT_SHORT[d.report.result]}</span>}
              <Dots status={d.status} />
              <span className={chip(d.status)}>{d.status_label}</span>
              {mine && <span className="rf-yours">Your turn</span>}
              <FlagChip n={d.report?.flags} />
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
  const [why, setWhy] = useState('');
  const today = indiaDate();
  const [on, setOn] = useState(today);
  const [msg, setMsg] = useState('');
  const regular = w.stages.filter((s) => !s.throughout && s.active);
  const cur = w.stages.find((s) => s.no === w.stage_no);
  const hint = w.suggested_stage !== null && w.suggested_stage !== w.stage_no ? w.stages.find((s) => s.no === w.suggested_stage) : null;
  // the server decides what counts as skipped; this is the same rule, to say so before saving
  const skips = skippedStages(w.stage_no, to, w.stages, w.moves.flatMap((m) => [...(m.from_no === null ? [] : [m.from_no]), m.to_no, ...m.skipped]));
  const open = w.moves.filter((m) => m.skipped.length && !m.explanation);
  const save = async () => {
    setMsg('');
    try { await api(`/api/stretches/${w.code}/work-stage`, { to, note, on, explanation: w.can.explain && skips.length ? why : '' }); setEdit(false); setNote(''); setWhy(''); onDone(); } catch (e) { setMsg((e as Error).message); }
  };
  return (
    <div className="wk-stage">
      <div className="wk-stage-top">
        <span className="wk-stage-dot" style={{ background: cur?.color ?? '#94a3b8' }} />
        <div className="grow">
          <span className="muted small">Work stage (in order)</span>
          <b>{w.stage_no} · {cur?.label ?? 'Not in the stage list'}</b>
          {cur?.what && <div className="muted small">{cur.what}</div>}
        </div>
        {w.can.set_stage && !edit && <button className="btn" onClick={() => setEdit(true)}>Change stage</button>}
      </div>
      <TimedStrip items={w.timed} today={today} />
      {open.map((m) => <SkipFlag key={m.id} code={w.code} m={m} canExplain={w.can.explain} onDone={onDone} />)}
      {hint && <p className="small wk-hint"><Icon name="info" size={14} /> The work recorded on this stretch points to <b>{hint.no} · {hint.label}</b>.</p>}
      {edit && (
        <div className="pc-form">
          <div className="wk-stage-pick">
            {regular.map((s) => <button key={s.no} className={`chip ${to === s.no ? 'on' : ''}`} onClick={() => setTo(s.no)}><i className="wk-sw" style={{ background: s.color }} />{s.no} · {s.label}</button>)}
          </div>
          <label className="field">Reached on<input type="date" value={on} max={today} min={w.moves[0]?.on} onChange={(e) => setOn(e.target.value)} /></label>
          <label className="field">Note (optional)<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. road cut today" /></label>
          {skips.length > 0 && <p className="wk-skip"><Icon name="info" size={14} /> This skips stage{skips.length === 1 ? '' : 's'} {skips.join(', ')}. You can save it; it is flagged for the Site Engineer (AEE or DEE) to explain.</p>}
          {skips.length > 0 && w.can.explain && <label className="field">Why {skips.length === 1 ? 'it was' : 'they were'} skipped (can be given later)<input value={why} onChange={(e) => setWhy(e.target.value)} /></label>}
          {msg && <p className="error">{msg}</p>}
          <div className="row-btns"><button className="btn" onClick={() => { setEdit(false); setTo(w.stage_no); }}>Cancel</button><button className="btn primary" disabled={to === w.stage_no || !on} onClick={save}>Set stage</button></div>
        </div>
      )}
      {w.moves.length > 0 && (
        <details className="wk-moves"><summary className="small">Stage changes ({w.moves.length})</summary>
          <ul>{w.moves.map((m, i) => <li key={i} className="small">{fmtTime(m.at)} · {m.by_name ?? '—'}: {m.from_no ?? '—'} → {m.to_no}{m.on !== indiaDate(new Date(m.at)) ? ` · reached on ${fmtDate(m.on)}` : ''}{m.note ? ` · “${m.note}”` : ''}{m.skipped.length > 0 && <div className="muted">Skipped {m.skipped.join(', ')}: {m.explanation ? `“${m.explanation}” · ${m.explained_by_name ?? '—'}` : 'not explained yet'}</div>}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

function SkipFlag({ code, m, canExplain, onDone }: { code: string; m: Move; canExplain: boolean; onDone: () => void }) {
  const [text, setText] = useState('');
  const [msg, setMsg] = useState('');
  const send = async () => { setMsg(''); try { await api(`/api/stretches/${code}/stage-moves/${m.id}/explain`, { explanation: text }); onDone(); } catch (e) { setMsg((e as Error).message); } };
  return (
    <div className="wk-skip block">
      <span><Icon name="info" size={14} /> <b>Skipped stage{m.skipped.length === 1 ? '' : 's'} {m.skipped.join(', ')}</b> when moved to {m.to_no} on {fmtTime(m.at)}. {canExplain ? 'Say why.' : 'Waiting for the Site Engineer (AEE or DEE) to explain.'}</span>
      {canExplain && <div className="wk-skip-f"><input aria-label="Why the stage was skipped" value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. pipe already laid under an earlier contract" /><button className="btn" disabled={text.trim().length < 5} onClick={send}>Save explanation</button></div>}
      {msg && <p className="error">{msg}</p>}
    </div>
  );
}

function WorkModal({ code, ind, stages, onClose, onDone }: { code: string; ind: Due; stages: Stage[]; onClose: () => void; onDone: () => void }) {
  const [reporting, setReporting] = useState(false);
  const [pick, setPick] = useState<number | null>(ind.report?.id ?? null);
  const [mk, setMk] = useState(ind.months?.find((m) => (ind.report ? m.report?.id === ind.report.id : m.status === ind.status))?.key ?? ind.months?.[0]?.key ?? '');
  const month = ind.months?.find((m) => m.key === mk) ?? null;
  const r = month ? month.report : ind.history.find((h) => h.id === pick) ?? ind.report;
  const canReport = month ? month.can_report : ind.can_report, status = month ? month.status : ind.status;
  const st = stages.find((s) => s.no === ind.stage_no);
  return (
    <Modal size="large" title={<>{ind.show} · {ind.name}</>} onClose={onClose}>
      <div className="rf-det">
        <div className="muted small">{ind.reform}{ind.was && ` · earlier ${ind.was}`} · {month ? 'reported every month while work is open' : `checked at stage ${ind.stage_no} · ${st?.label}`} · work stretch {code}</div>
        <div className="rf-rule"><span>What is checked at this stage</span><p>{ind.checked || '—'}</p></div>
        <details><summary className="small">Pass rule, how it is measured, where it is recorded</summary>
          <div className="rf-rule"><span>Pass rule</span><p>{ind.rule || '—'}</p></div>
          <div className="rf-rule"><span>How it is measured</span><p>{ind.measure || '—'}</p></div>
          <div className="rf-rule"><span>Recorded in</span><p>{ind.recorded_in || '—'}</p></div>
        </details>
        {ind.months && (
          <div className="pc-periods">
            {ind.months.map((m) => <button key={m.key} className={`pc-per ${m.key === mk ? 'on' : ''}`} aria-pressed={m.key === mk} onClick={() => { setMk(m.key); setReporting(false); }}><span>{m.label}</span><i className={`dotk ${REPORT_STATUS[m.status].tone}`} title={m.status_label} /></button>)}
          </div>
        )}
        {!ind.months && ind.history.length > 1 && (
          <div className="pc-periods">
            {ind.history.map((h, i) => <button key={h.id} className={`pc-per ${h.id === r?.id ? 'on' : ''}`} onClick={() => setPick(h.id)}><span>{i === 0 ? 'Latest' : fmtTime(h.submitted_at)}</span><i className={`dotk ${REPORT_STATUS[h.status].tone}`} /></button>)}
          </div>
        )}
        <div className="rf-status">{month && <b>{month.label} </b>}<span className={chip(r ? r.status : status)}>{r ? r.status_label : REPORT_STATUS[status].label}</span></div>
        <Track report={r ?? null} />
        {r && (
          <div className="pc-rec">
            <div><span>Result</span> <span className={resChip(r.result)}>{REFORM_RESULT[r.result]}</span></div>
            {r.note && <div><span>PIU note</span> {r.note}</div>}
            {r.files.length > 0 && <div><span>Evidence</span> {r.files.map((f) => <a key={f.id} href={`/api/files/${f.id}`} target="_blank" rel="noreferrer">{f.name || f.kind}</a>)}</div>}
          </div>
        )}
        {r && <PartsView parts={r.parts} suggested={r.suggested} result={r.result} />}
        {r && <ChecksBox checks={r.checks} />}
        {r?.can_act && (month || r.id === ind.report?.id) && <Decide report={r} url={`/api/work-reports/${r.id}/decide`} onDone={onDone} />}
        {r?.blocked_reason && <p className="muted small">{r.blocked_reason}</p>}
        {canReport && !reporting && <div className="row-btns"><button className="btn primary" onClick={() => setReporting(true)}>{status === 'returned' ? 'Report again' : month ? `Report ${month.label}` : status === 'reviewed' ? 'Report the next check' : 'Report this check'}</button></div>}
        {(reporting || r?.can_act) && <SafetyNote code={code} show={ind.show} month={month?.key} />}
        {reporting && <ReportForm key={mk} code={ind.code} ask={month ? month.ask : ind.parts} month={month?.key} postUrl={`/api/stretches/${code}/work/${ind.id}/report`} numbers={false} onCancel={() => setReporting(false)} onDone={() => { setReporting(false); onDone(); }} />}
        {!r && !canReport && <p className="muted small">Not reported yet. The PIU Officer of this area reports it.</p>}
      </div>
    </Modal>
  );
}

// ======================= the list of stretch reports =======================
interface Row extends Rep { stretch_code: string; road_name: string | null; admin_zone: string; ward: number; work_stage: number | null; code: string; show: string; was: string; name: string; stage_no: number; reform: string }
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
  const [monthly, setMonthly] = useState(false);
  useEffect(() => { if (focus) setMonthly(false); }, [focus]);
  const [ages, setAges] = useState<Record<string, { n: number; oldest_days: number | null }> | null>(null);
  useEffect(() => { api<{ stages: Stage[]; indicators: WorkSum[] }>('/api/work-summary').then(setSum); api<{ work: Record<string, { n: number; oldest_days: number | null }> }>('/api/reforms/pipeline').then((x) => setAges(x.work)).catch(() => {}); }, [tick]);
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
  const verb = (s: PeriodStatus) => (s === 'submitted' ? 'Super-checked: send to PDMC' : s === 'checked' ? 'Approve: send to the Commissioner' : 'Final approval');
  const pickedRows = (rows ?? []).filter((r) => picked.has(r.id));
  const oneStep = new Set(pickedRows.map((r) => r.status)).size === 1;
  return (
    <div className="page"><div className="rf">
      <div className="rf-top">
        <div><h2>Work-indicator reports</h2><p className="muted small">Reports made on work stretches, at their work stage · each goes PIU → PMU → PDMC → Commissioner</p></div>
        <div className="ms-seg" role="group" aria-label="Show">
          <button className={monthly ? '' : 'on'} aria-pressed={!monthly} onClick={() => setMonthly(false)}>Reports</button><button className={monthly ? 'on' : ''} aria-pressed={monthly} onClick={() => setMonthly(true)}>Monthly summary</button>
        </div>
        {!monthly && <label className="rf-search"><Icon name="search" size={16} /><input value={f.q ?? ''} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Stretch code or road" /></label>}
      </div>
      {monthly ? <MonthlySummary onOpen={(indicator) => { setF({ indicator, mine: false }); setMonthly(false); }} /> : <>
      {ages && (
        <div className="wk-pipe">
          {([['submitted', 'Super check', 'PMU Officer'], ['checked', 'Approval', 'PDMC'], ['approved', 'Final approval', 'Commissioner'], ['returned', 'Returned', 'To the PIU'], ['reviewed', 'Verified', 'Approved by the Commissioner']] as const).map(([k, t, w]) => (
            <button key={k} className={`wk-pstep ${k} ${f.status === k ? 'on' : ''}`} onClick={() => setF({ ...f, status: f.status === k ? undefined : k, mine: false })}>
              <b>{ages[k]?.n ?? 0}</b><span>{t}</span><small>{w}</small>
              {k !== 'reviewed' && (ages[k]?.n ?? 0) > 0 && <em className={(ages[k]?.oldest_days ?? 0) > 7 ? 'bad-t' : ''}>Oldest waiting {ages[k]?.oldest_days} day{ages[k]?.oldest_days === 1 ? '' : 's'}</em>}
            </button>
          ))}
        </div>
      )}
      <div className="rf-filters">
        <button className={f.mine ? 'on' : ''} onClick={() => setF({ ...f, mine: !f.mine })}>Needs my action</button>
        <select value={f.status ?? ''} onChange={(e) => setF({ ...f, status: e.target.value || undefined })} aria-label="Where it is">
          <option value="">Anywhere in the chain</option>
          {(['submitted', 'checked', 'approved', 'reviewed', 'returned'] as const).map((s) => <option key={s} value={s}>{REPORT_STATUS[s].label}</option>)}
        </select>
        <select value={f.indicator ?? ''} onChange={(e) => setF({ ...f, indicator: e.target.value || undefined })} aria-label="Indicator">
          <option value="">All work indicators</option>
          {codes.map((c) => { const i = sum!.indicators.find((x) => x.code === c)!; return <option key={c} value={c}>{i.show} · {i.name.slice(0, 50)}</option>; })}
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
                <td><ICode i={r} /> {r.name}</td>
                <td>{r.stage_no}</td>
                <td><span className={resChip(r.result)} title={REFORM_RESULT[r.result]}>{RESULT_SHORT[r.result]}</span> <FlagChip n={r.flags} /></td>
                <td><Dots status={r.status} /><div><span className={chip(r.status)}>{r.status_label}</span></div></td>
                <td className="small">{r.period && <div><b>For {fmtMonth(r.period)}</b></div>}{fmtTime(r.submitted_at)}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {more && <p className="muted small">Showing the newest 200. Narrow the filter to see others.</p>}
      </>}
    </div></div>
  );
}

// ======================= dashboard panel =======================
interface SumData { stages: Stage[]; indicators: WorkSum[]; skips: { id: number; stretch_code: string; skipped: number[]; road_name: string | null }[] }
export function WorkSummary({ onOpen, onStretch }: { onOpen: (f: WorkFilter) => void; onStretch: (code: string) => void }) {
  const [d, setD] = useState<SumData | null>(null);
  useEffect(() => { api<SumData>('/api/work-summary').then(setD); }, []);
  if (!d) return null;
  const codes = [...new Set(d.indicators.map((i) => i.code))];
  const tot = (k: keyof WorkSum) => d.indicators.reduce((a, i) => a + (i[k] as number), 0);
  return (
    <section className="dash-card wk-dash">
      <header className="wk-dash-h"><h3>Reform work indicators</h3><span className="muted small">on the work stretches · {codes.length} indicators at {d.indicators.length} stage checks</span></header>
      <div className="wk-dash-tiles">
        <button onClick={() => onOpen({ status: 'submitted' })}><b>{tot('submitted')}</b><span>With PMU</span></button>
        <button onClick={() => onOpen({ status: 'checked' })}><b>{tot('checked_n')}</b><span>With PDMC</span></button>
        <button onClick={() => onOpen({ status: 'approved' })}><b>{tot('approved')}</b><span>With the Commissioner</span></button>
        <button onClick={() => onOpen({ status: 'returned' })} className={tot('returned') ? 'bad' : ''}><b>{tot('returned')}</b><span>Returned</span></button>
        <button onClick={() => onOpen({ status: 'reviewed' })}><b>{n0(tot('complied'))}</b><span>Complied · {n0(tot('partial'))} partial, {n0(tot('not_complied'))} not complied</span></button>
      </div>
      {d.skips.length > 0 && (
        <details className="wk-skip block"><summary><b>{d.skips.length} stage change{d.skips.length === 1 ? '' : 's'} skipped a stage</b> and wait{d.skips.length === 1 ? 's' : ''} for the Site Engineer to explain</summary>
          <ul>{d.skips.slice(0, 50).map((s) => <li key={s.id}><button className="ms-link" onClick={() => onStretch(s.stretch_code)}>{s.stretch_code}</button> <span className="small">{s.road_name || ''} · skipped {s.skipped.join(', ')}</span></li>)}</ul>
          {d.skips.length > 50 && <p className="small muted">Showing the newest 50.</p>}
        </details>
      )}
      <div className="table-wrap"><table className="grid">
        <thead><tr><th>Indicator</th><th>Stages</th><th className="wk-num">Due now</th><th className="wk-num">To report</th><th className="wk-num">In approval</th><th className="wk-num">Complied</th><th className="wk-num">Partial</th><th className="wk-num">Not complied</th></tr></thead>
        <tbody>
          {codes.map((c) => {
            const at = d.indicators.filter((i) => i.code === c);
            const s = (k: keyof WorkSum) => at.reduce((a, i) => a + (i[k] as number), 0);
            return (
              <tr key={c} onClick={() => onOpen({ indicator: c })} className="click">
                <td><ICode i={at[0]} /> {at[0].name}</td>
                <td className="small">{at[0].monthly ? 'Every month' : at.map((i) => i.stage_no).join(', ')}</td>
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
