/** Reforms: the 12 reforms as cards, each with its indicators; an indicator report goes PIU → PMU → Commissioner → PDMC. */
import { useEffect, useState } from 'react';
import { INDICATOR_FREQ, REFORM_RESULT, REFORM_STEPS, REPORT_STATUS, ROLE_LABEL, type IndicatorFreq, type PeriodStatus, type ReformResult } from 'shared';
import { api } from '../api.ts';
import { Modal } from './Modal.tsx';
import { fmtTime, uploadFile, type Uploaded } from './util.tsx';

interface Step { step: string; note: string; by_name: string | null; by_role: string | null; at: string | null }
interface Report {
  id: number; result: ReformResult; achieved: number | null; out_of: number | null; note: string; files: Uploaded[]; status: PeriodStatus;
  observation: boolean; submitted_at: string | null; steps: Step[]; can_act: boolean; blocked_reason: string;
}
interface Period { key: string; label: string; status: PeriodStatus; status_label: string; report: Report | null; can_report: boolean }
interface Ind { code: string; name: string; rule: string; measure: string; freq: IndicatorFreq; periods: Period[]; status: PeriodStatus; status_label: string; head_period: string; result: ReformResult | null }
interface Reform { code: string; title: string; summary: string; indicators: Ind[]; counts: Record<'total' | 'passed' | 'failed' | 'waiting' | 'reviewed' | 'returned' | 'not_reported', number> }

const chip = (s: PeriodStatus) => `pchip ${REPORT_STATUS[s].tone}`;
const resChip = (r: ReformResult) => `rf-res ${r}`;
const pct = (a: number | null, b: number | null) => (a !== null && b ? `${Math.round((a / b) * 1000) / 10}%` : null);

export function ReformsPage({ focus, onChanged }: { focus?: { code: string; period?: string } | null; onChanged: () => void }) {
  const [data, setData] = useState<{ reforms: Reform[] } | null>(null);
  const [open, setOpen] = useState<{ code: string; period?: string } | null>(focus ?? null);
  const [tick, setTick] = useState(0);
  useEffect(() => { api<{ reforms: Reform[] }>('/api/reforms').then(setData); }, [tick]);
  useEffect(() => { if (focus) setOpen(focus); }, [focus]);
  if (!data) return <p className="muted" style={{ padding: 16 }}>Loading…</p>;
  const all = data.reforms.flatMap((r) => r.indicators);
  const sel = open ? all.find((i) => i.code === open.code) : null;
  const reformOf = (code: string) => data.reforms.find((r) => r.indicators.some((i) => i.code === code))!;
  return (
    <div className="rf">
      <div className="rf-head">
        <div>
          <h2>Reforms</h2>
          <p className="muted small">12 reforms and their indicators. Each report passes through four people:</p>
        </div>
        <ol className="rf-chain">
          {REFORM_STEPS.map((s, i) => <li key={s.key}><b>{s.label}</b><span>{i === 0 ? 'Reports (Level 1)' : s.role}</span></li>)}
        </ol>
      </div>
      <div className="rf-grid">
        {data.reforms.map((r) => (
          <section key={r.code} className="rf-card">
            <header>
              <span className="rf-code">{r.code}</span>
              <div className="grow"><h3>{r.title}</h3><p>{r.summary}</p></div>
            </header>
            {r.indicators.length > 0 ? (
              <>
                <div className="rf-counts">
                  <span><b>{r.counts.total}</b> indicator{r.counts.total === 1 ? '' : 's'}</span>
                  {r.counts.passed > 0 && <span className="ok-t"><b>{r.counts.passed}</b> passed</span>}
                  {r.counts.failed > 0 && <span className="bad-t"><b>{r.counts.failed}</b> failed</span>}
                  {r.counts.waiting > 0 && <span className="wait-t"><b>{r.counts.waiting}</b> in approval</span>}
                  {r.counts.returned > 0 && <span className="bad-t"><b>{r.counts.returned}</b> returned</span>}
                  {r.counts.not_reported > 0 && <span className="muted"><b>{r.counts.not_reported}</b> not reported</span>}
                </div>
                <ul className="rf-inds">
                  {r.indicators.map((i) => (
                    <li key={i.code}>
                      <button onClick={() => setOpen({ code: i.code })}>
                        <span className="rf-icode">{i.code}</span>
                        <span className="grow">
                          <span className="rf-iname">{i.name}</span>
                          <span className="muted small">{INDICATOR_FREQ[i.freq]}{i.head_period ? ` · ${i.head_period}` : ''}</span>
                          <span className="rf-chips">
                            {i.result && i.status !== 'returned' && <span className={resChip(i.result)}>{REFORM_RESULT[i.result]}</span>}
                            <span className={chip(i.status)}>{i.status_label}</span>
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : <p className="muted small rf-none">No indicators in the list for this reform yet.</p>}
          </section>
        ))}
      </div>
      {sel && <IndicatorModal key={sel.code} ind={sel} reform={reformOf(sel.code)} period={open?.period} onClose={() => setOpen(null)} onDone={() => { setTick((t) => t + 1); onChanged(); }} />}
    </div>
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
function Track({ report }: { report: Report | null }) {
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

function Decide({ report, onDone }: { report: Report; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async (decision: 'forward' | 'return' | 'observation') => {
    setBusy(true); setMsg('');
    try { await api(`/api/reforms/reports/${report.id}/decide`, { decision, note }); onDone(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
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

function ReportForm({ ind, period, onCancel, onDone }: { ind: Ind; period: string; onCancel: () => void; onDone: () => void }) {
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
      await api(`/api/reforms/indicators/${ind.code}/report`, { period, result, achieved: num(a), out_of: num(b), note, files: files.filter((f) => f.state === 'ok').map((f) => f.up!) });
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
      <div className="rf-nums">
        <label className="field">Achieved<input type="number" min={0} value={a} onChange={(e) => setA(e.target.value)} /></label>
        <label className="field">Out of<input type="number" min={0} value={b} onChange={(e) => setB(e.target.value)} /></label>
        <span className="rf-pct">{pct(num(a), num(b)) ?? ''}</span>
      </div>
      <p className="muted small">Optional: the numbers from “How it is measured”.</p>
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
