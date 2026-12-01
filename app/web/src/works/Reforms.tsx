/** Reforms: the 12 reforms with their indicators; an indicator report goes PIU → PMU → Commissioner → PDMC. */
import { useEffect, useMemo, useState } from 'react';
import { INDICATOR_FREQ, REFORM_RESULT, REFORM_STEPS, REPORT_STATUS, ROLE_LABEL, type IndicatorFreq, type PeriodStatus, type ReformResult } from 'shared';
import { api } from '../api.ts';
import { Modal } from './Modal.tsx';
import { Icon } from '../ui.tsx';
import { fmtTime, uploadFile, type Uploaded } from './util.tsx';

interface Step { step: string; note: string; by_name: string | null; by_role: string | null; at: string | null }
interface Report {
  id: number; result: ReformResult; achieved: number | null; out_of: number | null; note: string; files: Uploaded[]; status: PeriodStatus;
  observation: boolean; submitted_at: string | null; steps: Step[]; can_act: boolean; blocked_reason: string;
}
interface Period { key: string; label: string; status: PeriodStatus; status_label: string; report: Report | null; can_report: boolean }
interface Ind { code: string; name: string; rule: string; measure: string; freq: IndicatorFreq; periods: Period[]; status: PeriodStatus; status_label: string; head_period: string; result: ReformResult | null }
export interface WorkSum { id: number; code: string; reform: string; stage_no: number; stage_label: string; name: string; checked: string; due: number; to_report: number; submitted: number; checked_n: number; approved: number; reviewed: number; returned: number; passed: number; failed: number }
interface Reform { code: string; title: string; summary: string; indicators: Ind[]; work: WorkSum[]; counts: Record<'total' | 'passed' | 'failed' | 'waiting' | 'reviewed' | 'returned' | 'not_reported', number> }

const chip = (s: PeriodStatus) => `pchip ${REPORT_STATUS[s].tone}`;
const resChip = (r: ReformResult) => `rf-res ${r}`;
const pct = (a: number | null, b: number | null) => (a !== null && b ? `${Math.round((a / b) * 1000) / 10}%` : null);

/** Where a report is in the chain: the step it waits at (0 PIU … 3 PDMC, 4 done). */
const STEP_AT: Record<PeriodStatus, number> = { not_reported: 0, returned: 0, submitted: 1, checked: 2, approved: 3, reviewed: 4 };
const SHORT = ['PIU', 'PMU', 'Comm.', 'PDMC'];
type Stage = 'all' | 'mine' | 0 | 1 | 2 | 3 | 4;
const STAGES: { key: 0 | 1 | 2 | 3 | 4; title: string; who: string }[] = [
  { key: 0, title: 'To report', who: 'PIU Officer · Level 1' },
  { key: 1, title: 'Super check', who: 'PMU Officer' },
  { key: 2, title: 'Approval', who: 'Commissioner' },
  { key: 3, title: 'Review', who: 'PDMC' },
  { key: 4, title: 'Done', who: 'Reviewed by PDMC' },
];
const needsMe = (i: Ind) => i.periods.some((p) => p.report?.can_act || (p.status === 'returned' && p.can_report));

export function ReformsPage({ focus, onChanged, onOpenWork, onMasters }: { focus?: { code: string; period?: string } | null; onChanged: () => void; onOpenWork: (f: { indicator?: string; stage?: number }) => void; onMasters: () => void }) {
  const [data, setData] = useState<{ reforms: Reform[] } | null>(null);
  const [open, setOpen] = useState<{ code: string; period?: string } | null>(focus ?? null);
  const [tick, setTick] = useState(0);
  const [stage, setStage] = useState<Stage>('all');
  const [q, setQ] = useState('');
  useEffect(() => { api<{ reforms: Reform[] }>('/api/reforms').then(setData); }, [tick]);
  useEffect(() => { if (focus) setOpen(focus); }, [focus]);
  const all = useMemo(() => (data?.reforms ?? []).flatMap((r) => r.indicators), [data]);
  if (!data) return <p className="muted" style={{ padding: 16 }}>Loading…</p>;
  const sel = open ? all.find((i) => i.code === open.code) : null;
  const reformOf = (code: string) => data.reforms.find((r) => r.indicators.some((i) => i.code === code))!;
  const at = (n: number) => all.filter((i) => STEP_AT[i.status] === n);
  const mine = all.filter(needsMe).length;
  const text = q.trim().toLowerCase();
  const keep = (r: Reform, i: Ind) =>
    (stage === 'all' || (stage === 'mine' ? needsMe(i) : STEP_AT[i.status] === stage)) &&
    (!text || `${i.code} ${i.name} ${r.code} ${r.title}`.toLowerCase().includes(text));
  const filtering = stage !== 'all' || !!text;
  const shown = data.reforms.map((r) => ({ r, inds: r.indicators.filter((i) => keep(r, i)) }))
    .filter(({ r, inds }) => inds.length > 0 || !filtering || (stage === 'all' && `${r.code} ${r.title}`.toLowerCase().includes(text)));
  const done = at(4);
  return (
    <div className="page"><div className="rf">
      <div className="rf-top">
        <div>
          <h2>Reforms</h2>
          <p className="muted small">{data.reforms.length} reforms · {all.length} project indicators · {data.reforms.reduce((a, r) => a + new Set(r.work.map((w) => w.code)).size, 0)} work indicators on the work stretches · each report is checked by four people in turn</p>
        </div>
        <div className="rf-top-btns">
          <button className="btn" onClick={() => onOpenWork({})}><Icon name="works" size={16} /> Work-indicator reports</button>
          <button className="btn" onClick={onMasters}><Icon name="admin" size={16} /> Masters</button>
        </div>
        <label className="rf-search"><Icon name="search" size={16} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a reform or indicator" /></label>
      </div>

      <div className="rf-flow" role="group" aria-label="Where the reports are">
        {STAGES.map((s) => {
          const n = at(s.key).length;
          const ret = s.key === 0 ? at(0).filter((i) => i.status === 'returned').length : 0;
          return (
            <button key={s.key} className={`rf-stage s${s.key} ${stage === s.key ? 'on' : ''}`} onClick={() => setStage(stage === s.key ? 'all' : s.key)} aria-pressed={stage === s.key}>
              <span className="rf-stage-n">{n}</span>
              <span className="rf-stage-t">{s.title}</span>
              <span className="rf-stage-w">{s.who}</span>
              {s.key === 0 && ret > 0 && <span className="rf-stage-x bad-t">{ret} returned</span>}
              {s.key === 4 && n > 0 && <span className="rf-stage-x">{done.filter((i) => i.result === 'pass').length} pass · {done.filter((i) => i.result === 'fail').length} fail</span>}
            </button>
          );
        })}
      </div>

      <div className="rf-filters">
        <button className={stage === 'all' ? 'on' : ''} onClick={() => setStage('all')}>All indicators</button>
        <button className={stage === 'mine' ? 'on' : ''} onClick={() => setStage('mine')}>Needs my action{mine > 0 && <b className="count">{mine}</b>}</button>
        {filtering && <button className="link" onClick={() => { setStage('all'); setQ(''); }}>Clear filter</button>}
      </div>

      <div className="rf-list">
        {!shown.length && <p className="muted rf-empty">Nothing matches.</p>}
        {shown.map(({ r, inds }) => {
          const total = r.indicators.length;
          const ret = r.indicators.filter((i) => i.status === 'returned').length;
          const seg = [4, 3, 2, 1, 0].map((k) => ({ k, n: r.indicators.filter((i) => STEP_AT[i.status] === k && i.status !== 'returned').length }));
          return (
            <section key={r.code} className={`rf-row ${total || r.work.length ? '' : 'rf-none-row'}`}>
              <div className="rf-side">
                <div className="rf-side-top"><span className="rf-code">{r.code}</span><h3>{r.title}</h3></div>
                <p>{r.summary}</p>
                {total > 0 && (
                  <>
                    <div className="rf-bar" aria-hidden="true">
                      {seg.filter((s) => s.n).map((s) => <span key={s.k} className={`b${s.k}`} style={{ flexGrow: s.n }} />)}
                      {ret > 0 && <span className="bret" style={{ flexGrow: ret }} />}
                    </div>
                    <div className="rf-side-foot small">
                      <span><b>{r.counts.reviewed}</b> of {total} done</span>
                      {r.counts.waiting > 0 && <span className="wait-t">{r.counts.waiting} in approval</span>}
                      {ret > 0 && <span className="bad-t">{ret} returned</span>}
                      {r.counts.not_reported > 0 && <span className="muted">{r.counts.not_reported} to report</span>}
                    </div>
                  </>
                )}
              </div>
              <div className="rf-main">
                {total === 0 && !r.work.length && <div className="rf-noind">No indicators in the list for this reform yet.</div>}
                {total > 0 && r.work.length > 0 && <div className="rf-sub">Project indicators <span className="muted">· reported for the whole project</span></div>}
                {inds.map((i) => {
                  const k = STEP_AT[i.status];
                  const obs = i.status === 'reviewed' && i.periods.find((p) => p.report)?.report?.observation;
                  return (
                    <button key={i.code} className={`rf-ind ${needsMe(i) ? 'mine' : ''}`} onClick={() => setOpen({ code: i.code })}>
                      <span className="rf-icode">{i.code}</span>
                      <span className="rf-iwhat">
                        <span className="rf-iname">{i.name}</span>
                        <span className="muted small">{INDICATOR_FREQ[i.freq]}{i.head_period ? ` · ${i.head_period}` : ''}</span>
                      </span>
                      <span className="rf-ires">{i.result && i.status !== 'returned' ? <span className={resChip(i.result)} title={REFORM_RESULT[i.result]}>{i.result === 'na' ? 'N/A' : REFORM_RESULT[i.result]}</span> : null}</span>
                      <span className="rf-steps" title={i.status_label} aria-label={i.status_label}>
                        {SHORT.map((s, n) => {
                          const cls = n < k ? 'done' : n === k ? (i.status === 'returned' ? 'back' : i.status === 'not_reported' ? 'due' : 'now') : '';
                          return <span key={s} className={`rf-dot ${cls}`}><i>{n < k ? '✓' : ''}</i>{s}</span>;
                        })}
                      </span>
                      <span className="rf-istat">
                        <span className={chip(i.status)}>{obs ? 'Reviewed · observations' : i.status_label}</span>
                        {needsMe(i) && <span className="rf-yours">Your turn</span>}
                      </span>
                    </button>
                  );
                })}
                {r.work.length > 0 && stage === 'all' && <WorkRows rows={r.work.filter((w) => !text || `${w.code} ${w.name} ${r.code} ${r.title}`.toLowerCase().includes(text))} onOpen={onOpenWork} />}
              </div>
            </section>
          );
        })}
      </div>
      {sel && <IndicatorModal key={sel.code} ind={sel} reform={reformOf(sel.code)} period={open?.period} onClose={() => setOpen(null)} onDone={() => { setTick((t) => t + 1); onChanged(); }} />}
    </div></div>
  );
}

/** A reform's work indicators: one line per indicator, with the stages it is checked at and where the stretch reports are. */
function WorkRows({ rows, onOpen }: { rows: WorkSum[]; onOpen: (f: { indicator?: string; stage?: number }) => void }) {
  const codes = [...new Set(rows.map((w) => w.code))];
  return (
    <>
      <div className="rf-sub">Work indicators <span className="muted">· checked on each work stretch, at its stage</span></div>
      {codes.map((c) => {
        const at = rows.filter((w) => w.code === c);
        const sum = (k: keyof WorkSum) => at.reduce((a, w) => a + (w[k] as number), 0);
        const chain = sum('submitted') + sum('checked_n') + sum('approved');
        return (
          <button key={c} className="rf-ind rf-work" onClick={() => onOpen({ indicator: c })}>
            <span className="rf-icode">{c}</span>
            <span className="rf-iwhat">
              <span className="rf-iname">{at[0].name}</span>
              <span className="rf-wstages">{at.map((w) => <span key={w.id} className="rf-wst" title={w.checked}>{w.stage_no} · {w.stage_label}</span>)}</span>
            </span>
            <span className="rf-wnums">
              <span title="Stretches where it is due now"><b>{sum('due').toLocaleString('en-IN')}</b> due</span>
              <span className={sum('to_report') ? 'due-t' : 'muted'}><b>{sum('to_report').toLocaleString('en-IN')}</b> to report</span>
              <span className={chain ? 'wait-t' : 'muted'}><b>{chain}</b> in approval</span>
              {sum('returned') > 0 && <span className="bad-t"><b>{sum('returned')}</b> returned</span>}
              <span className="muted"><b>{sum('reviewed')}</b> done · {sum('passed')} pass · {sum('failed')} fail</span>
            </span>
          </button>
        );
      })}
    </>
  );
}

function IndicatorModal({ ind, reform, period, onClose, onDone }: { ind: Ind; reform: Reform; period?: string; onClose: () => void; onDone: () => void }) {
  const first = ind.periods.find((p) => p.key === period) ?? ind.periods.find((p) => p.report?.can_act || p.status === 'returned') ?? ind.periods.find((p) => p.report) ?? ind.periods[0];
  const [pk, setPk] = useState(first.key);
  const [reporting, setReporting] = useState(false);
  const p = ind.periods.find((x) => x.key === pk) ?? ind.periods[0];
  const r = p.report;
  return (
    <Modal size="large" title={<>{ind.code} · {ind.name}</>} onClose={onClose}>
      <div className="rf-det">
        <div className="muted small">{reform.code} {reform.title} · {INDICATOR_FREQ[ind.freq]}</div>
        <div className="rf-rule"><span>Pass rule</span><p>{ind.rule}</p></div>
        <div className="rf-rule"><span>How it is measured</span><p>{ind.measure}</p></div>
        {ind.periods.length > 1 && (
          <div className="pc-periods">
            {ind.periods.map((x) => <button key={x.key} className={`pc-per ${x.key === pk ? 'on' : ''}`} onClick={() => { setPk(x.key); setReporting(false); }}><span>{x.label}</span><i className={`dotk ${REPORT_STATUS[x.status].tone}`} title={x.status_label} /></button>)}
          </div>
        )}
        <div className="rf-status"><b>{p.label || 'Report'}</b> <span className={chip(p.status)}>{p.status_label}</span></div>
        <Track report={r} />
        {r && (
          <div className="pc-rec">
            <div><span>Result</span> <span className={resChip(r.result)}>{REFORM_RESULT[r.result]}</span>{r.achieved !== null && <> · {r.achieved} of {r.out_of} ({pct(r.achieved, r.out_of)})</>}</div>
            {r.note && <div><span>PIU note</span> {r.note}</div>}
            {r.files.length > 0 && <div><span>Evidence</span> {r.files.map((f) => <a key={f.id} href={`/api/files/${f.id}`} target="_blank" rel="noreferrer">{f.name || f.kind}</a>)}</div>}
          </div>
        )}
        {r?.can_act && <Decide report={r} onDone={onDone} />}
        {r?.blocked_reason && <p className="muted small">{r.blocked_reason}</p>}
        {p.can_report && !reporting && <div className="row-btns"><button className="btn primary" onClick={() => setReporting(true)}>{p.status === 'returned' ? 'Report again' : 'Report this indicator'}</button></div>}
        {reporting && <ReportForm ind={ind} period={p.key} onCancel={() => setReporting(false)} onDone={() => { setReporting(false); onDone(); }} />}
        {!r && !p.can_report && <p className="muted small">Not reported yet. The PIU Officer reports it.</p>}
      </div>
    </Modal>
  );
}

/** The four steps of a report: who took each, when, and what they wrote. */
export function Track({ report }: { report: Pick<Report, 'steps' | 'observation'> | null }) {
  const steps = report?.steps ?? [];
  const returned = steps.find((s) => s.step === 'returned');
  return (
    <ol className="rf-track">
      {REFORM_STEPS.map((s, i) => {
        const done = steps.find((x) => x.step === s.key);
        const isNext = !done && !returned && (i === 0 ? !report : !!steps.find((x) => x.step === REFORM_STEPS[i - 1].key));
        return (
          <li key={s.key} className={done ? 'done' : isNext ? 'next' : ''}>
            <i>{done ? '✓' : i + 1}</i>
            <div>
              <b>{s.label}</b> <span className="muted small">{i === 0 ? 'Reports (Level 1)' : s.role}</span>
              {done && <div className="small">{done.by_name ?? '—'}{done.by_role ? ` (${ROLE_LABEL[done.by_role as keyof typeof ROLE_LABEL] ?? done.by_role})` : ''} · {fmtTime(done.at)}</div>}
              {done?.note && i > 0 && <div className={`small ${s.key === 'reviewed' && report?.observation ? 'rf-obs' : ''}`}>{s.key === 'reviewed' && report?.observation ? 'Observations: ' : ''}“{done.note}”</div>}
              {isNext && <div className="small wait-t">Waiting</div>}
            </div>
          </li>
        );
      })}
      {returned && (
        <li className="returned"><i>↩</i><div><b>Returned to the PIU</b><div className="small">{returned.by_name} · {fmtTime(returned.at)}</div><div className="small bad-t">“{returned.note}”</div></div></li>
      )}
    </ol>
  );
}

export function Decide({ report, url, onDone }: { report: Pick<Report, 'id' | 'status'>; url?: string; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async (decision: 'forward' | 'return' | 'observation') => {
    setBusy(true); setMsg('');
    try { await api(url ?? `/api/reforms/reports/${report.id}/decide`, { decision, note }); onDone(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  const isReview = report.status === 'approved';
  const forward = report.status === 'submitted' ? 'Super-checked: send to the Commissioner' : report.status === 'checked' ? 'Approve' : 'Reviewed: no observations';
  return (
    <div className="pc-form">
      <label className="field">{isReview ? 'Observations (needed to record observations)' : 'Remark (needed to return it)'}
        <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={isReview ? 'What should be looked into' : 'What was checked, or what to correct'} />
      </label>
      {msg && <p className="error">{msg}</p>}
      <div className="row-btns">
        {isReview ? <button className="btn" disabled={busy} onClick={() => go('observation')}>Record observations</button>
          : <button className="btn danger" disabled={busy} onClick={() => go('return')}>Return to the PIU</button>}
        <button className="btn primary" disabled={busy} onClick={() => go('forward')}>{forward}</button>
      </div>
    </div>
  );
}

/** The PIU's report: result, optional numbers (project indicators), a note and the evidence. */
export function ReportForm({ ind, period, postUrl, numbers = true, onCancel, onDone }: { ind?: Pick<Ind, 'code'>; period?: string; postUrl?: string; numbers?: boolean; onCancel: () => void; onDone: () => void }) {
  const [result, setResult] = useState<ReformResult | ''>('');
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<{ name: string; state: 'uploading' | 'ok' | 'failed'; reason?: string; up?: Uploaded }[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const add = async (list: FileList | null) => {
    if (!list) return;
    for (const file of Array.from(list)) {
      const isImg = file.type.startsWith('image/');
      if (!isImg && file.type !== 'application/pdf') { setFiles((x) => [...x, { name: file.name, state: 'failed', reason: 'Only PDF files or photos can be attached.' }]); continue; }
      setFiles((x) => [...x, { name: file.name, state: 'uploading' }]);
      try {
        const up = await uploadFile(file, 'document', null);
        setFiles((x) => x.map((y) => (y.name === file.name && y.state === 'uploading' ? { ...y, state: 'ok', up } : y)));
      } catch (e) {
        setFiles((x) => x.map((y) => (y.name === file.name && y.state === 'uploading' ? { ...y, state: 'failed', reason: (e as Error).message } : y)));
      }
    }
  };
  const num = (s: string) => (s.trim() === '' ? null : Number(s));
  const send = async () => {
    if (!result) { setMsg('Choose the result: pass, fail or not applicable yet.'); return; }
    setBusy(true); setMsg('');
    try {
      const up = files.filter((f) => f.state === 'ok').map((f) => f.up!);
      if (postUrl) await api(postUrl, { result, note, files: up });
      else await api(`/api/reforms/indicators/${ind!.code}/report`, { period, result, achieved: num(a), out_of: num(b), note, files: up });
      onDone();
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="pc-form">
      <div className="field"><span>Result against the pass rule</span>
        <div className="rf-pick">
          {(Object.keys(REFORM_RESULT) as ReformResult[]).map((k) => <button key={k} className={`chip ${result === k ? 'on' : ''}`} onClick={() => setResult(k)}>{REFORM_RESULT[k]}</button>)}
        </div>
      </div>
      {numbers && <><div className="rf-nums">
        <label className="field">Achieved<input type="number" min={0} value={a} onChange={(e) => setA(e.target.value)} /></label>
        <label className="field">Out of<input type="number" min={0} value={b} onChange={(e) => setB(e.target.value)} /></label>
        <span className="rf-pct">{pct(num(a), num(b)) ?? ''}</span>
      </div>
      <p className="muted small">Optional: the numbers from “How it is measured”.</p></>}
      <label className="field">{result === 'na' ? 'Why it does not apply yet' : 'Note'}<textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <div className="field">
        <span>Evidence {result === 'na' ? '(optional)' : '(needed)'} <span className="muted small">· PDF or photo</span></span>
        <label className="file-pick"><input type="file" multiple accept="application/pdf,image/*" onChange={(e) => { void add(e.target.files); e.target.value = ''; }} /><span className="btn">Choose file…</span></label>
        {files.length > 0 && (
          <ul className="file-list">
            {files.map((x, i) => (
              <li key={i} className={x.state}><span className="grow"><b>{x.name}</b>{x.reason && <div className="error small">{x.reason}</div>}</span>
                <span className="small">{x.state === 'uploading' ? 'Uploading…' : x.state === 'ok' ? 'Attached ✓' : 'Not attached'}</span>
                {x.state !== 'uploading' && <button className="link" onClick={() => setFiles(files.filter((_, j) => j !== i))}>Remove</button>}</li>
            ))}
          </ul>
        )}
      </div>
      {msg && <p className="error">{msg}</p>}
      <div className="row-btns"><button className="btn" onClick={onCancel}>Cancel</button><button className="btn primary" disabled={busy || files.some((f) => f.state === 'uploading')} onClick={send}>Send to the PMU</button></div>
    </div>
  );
}
