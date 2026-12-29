/** Reforms: the 12 reforms with their indicators; an indicator report goes PIU → PMU → PDMC → Commissioner. */
import { useEffect, useMemo, useState } from 'react';
import { INDICATOR_FREQ, REFORM_RESULT, REFORM_STEPS, REPORT_STATUS, RESULT_SHORT, ROLE_LABEL, type EvidenceCheck, type IndicatorFreq, type IndicatorPart, type PartRecord, type PeriodStatus, type ReformResult } from 'shared';
import { api } from '../api.ts';
import { live, PassMarks, ReformChecks, type Draft } from './Draft11.tsx';
import { answersOf, ICode, PartsForm, PartsView, suggestedOf, type Answers } from './Parts.tsx';
import { OfficeNote } from './Office.tsx';
import { Modal } from './Modal.tsx';
import { Icon } from '../ui.tsx';
import { fmtTime, uploadFile, useGps, type Uploaded } from './util.tsx';

interface Step { step: string; note: string; by_name: string | null; by_role: string | null; at: string | null }
interface Report {
  id: number; result: ReformResult; achieved: number | null; out_of: number | null; note: string; files: Uploaded[]; status: PeriodStatus;
  observation: boolean; submitted_at: string | null; steps: Step[]; can_act: boolean; blocked_reason: string; checks?: EvidenceCheck[]; flags?: number; parts?: PartRecord[]; suggested?: ReformResult | null;
}
interface Period { /** the indicator and period it is stored under (an earlier indicator's, for its reports) */ code: string; period: string; ask: IndicatorPart[]; key: string; label: string; status: PeriodStatus; status_label: string; report: Report | null; can_report: boolean }
interface Ind { code: string; show: string; was: string; head_key: string; name: string; rule: string; measure: string; freq: IndicatorFreq; periods: Period[]; status: PeriodStatus; status_label: string; head_period: string; result: ReformResult | null }
export interface WorkSum { id: number; code: string; show: string; was: string; reform: string; stage_no: number; stage_label: string; monthly: boolean; name: string; checked: string; due: number; to_report: number; submitted: number; checked_n: number; approved: number; reviewed: number; returned: number; complied: number; partial: number; not_complied: number }
interface Reform { code: string; title: string; summary: string; indicators: Ind[]; work: WorkSum[]; counts: Record<'total' | 'complied' | 'partial' | 'not_complied' | 'waiting' | 'reviewed' | 'returned' | 'not_reported' | 'not_due', number> }

const chip = (s: PeriodStatus) => `pchip ${REPORT_STATUS[s].tone}`;
const resChip = (r: ReformResult) => `rf-res ${r}`;
const pct = (a: number | null, b: number | null) => (a !== null && b ? `${Math.round((a / b) * 1000) / 10}%` : null);

/** Where a report is in the chain: the step it waits at (0 PIU … 3 Commissioner, 4 done). */
const STEP_AT: Record<PeriodStatus, number> = { not_due: -1, not_reported: 0, returned: 0, submitted: 1, checked: 2, approved: 3, reviewed: 4 };
const SHORT = ['PIU', 'PMU', 'PDMC', 'Comm.'];
type Stage = 'all' | 'mine' | 0 | 1 | 2 | 3 | 4;
const STAGES: { key: 0 | 1 | 2 | 3 | 4; title: string; who: string }[] = [
  { key: 0, title: 'To report', who: 'PIU Officer · Level 1' },
  { key: 1, title: 'Super check', who: 'PMU Officer' },
  { key: 2, title: 'Approval', who: 'PDMC' },
  { key: 3, title: 'Final approval', who: 'Commissioner' },
  { key: 4, title: 'Done', who: 'Approved by the Commissioner' },
];
const needsMe = (i: Ind) => i.periods.some((p) => p.report?.can_act || (p.status === 'returned' && p.can_report));
const n0 = (n: number) => n.toLocaleString('en-IN');
const wsum = (rows: WorkSum[], k: keyof WorkSum) => rows.reduce((a, w) => a + (w[k] as number), 0);
const workCodes = (r: Reform) => [...new Set(r.work.map((w) => w.code))];

/** How a reform stands, for its card: the most pressing thing first. */
function standing(r: Reform, mine: number): { tone: 'bad' | 'due' | 'wait' | 'ok' | 'none'; label: string } {
  const wRet = wsum(r.work, 'returned');
  if (!r.indicators.length && !r.work.length) return { tone: 'none', label: 'No indicators yet' };
  if (r.counts.returned + wRet) return { tone: 'bad', label: `${r.counts.returned + wRet} returned` };
  if (mine) return { tone: 'due', label: `${mine} need your action` };
  const wChain = wsum(r.work, 'submitted') + wsum(r.work, 'checked_n') + wsum(r.work, 'approved');
  if (r.counts.waiting + wChain) return { tone: 'wait', label: `${r.counts.waiting + wChain} in approval` };
  if (r.indicators.length && r.counts.not_due === r.indicators.length && !wsum(r.work, 'to_report')) return { tone: 'none', label: 'Nothing due yet' };
  if (r.indicators.length && r.counts.reviewed + r.counts.not_due === r.indicators.length) return { tone: 'ok', label: 'All approved' };
  return { tone: 'due', label: 'To report' };
}

/** Share done: project indicators reviewed; for a reform with only work indicators, the share of due stretch reports made. */
function progress(r: Reform) {
  const now = r.indicators.length - r.counts.not_due;
  if (now) return { v: r.counts.reviewed / now, label: `${r.counts.reviewed}/${now} approved` };
  const due = wsum(r.work, 'due');
  if (!due) return { v: 0, label: r.work.length || r.indicators.length ? 'Nothing due yet' : '—' };
  return { v: (due - wsum(r.work, 'to_report')) / due, label: `${n0(due - wsum(r.work, 'to_report'))}/${n0(due)} stretch reports made` };
}

function Ring({ v, tone }: { v: number; tone: string }) {
  const R = 22, C = 2 * Math.PI * R;
  return (
    <svg className={`rf-ring ${tone}`} viewBox="0 0 56 56" aria-hidden>
      <circle cx="28" cy="28" r={R} className="trk" />
      <circle cx="28" cy="28" r={R} className="val" strokeDasharray={`${C * Math.max(0, Math.min(1, v))} ${C}`} transform="rotate(-90 28 28)" />
      <text x="28" y="32" textAnchor="middle">{Math.round(v * 100)}%</text>
    </svg>
  );
}

export function ReformsPage({ focus, pickReform, onChanged, onOpenWork, onMasters, onOffice }: { focus?: { code: string; period?: string } | null; pickReform?: { code: string } | null; onChanged: () => void; onOpenWork: (f: { indicator?: string; stage?: number }) => void; onMasters: () => void; onOffice: (tab: string) => void }) {
  const [data, setData] = useState<{ reforms: Reform[] } | null>(null);
  const [open, setOpen] = useState<{ code: string; period?: string } | null>(focus ?? null);
  const [tick, setTick] = useState(0);
  const [stage, setStage] = useState<Stage>('all');
  const [q, setQ] = useState('');
  const [pick, setPick] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ list: Draft[]; on: boolean }>({ list: [], on: false });
  useEffect(() => { Promise.all([api<{ indicators: Draft[] }>('/api/masters/draft11'), api<{ on: boolean }>('/api/masters/combined')]).then(([a, b]) => setDraft({ list: a.indicators, on: b.on })).catch(() => {}); }, [tick]);
  const [ages, setAges] = useState<Record<string, { n: number; oldest_days: number | null }> | null>(null);
  useEffect(() => { api<{ reforms: Reform[] }>('/api/reforms').then(setData); api<{ project: Record<string, { n: number; oldest_days: number | null }> }>('/api/reforms/pipeline').then((x) => setAges(x.project)).catch(() => {}); }, [tick]);
  useEffect(() => { if (focus) setOpen(focus); }, [focus]);
  useEffect(() => { if (pickReform) { setPick(pickReform.code); setStage('all'); } }, [pickReform]);
  const all = useMemo(() => (data?.reforms ?? []).flatMap((r) => r.indicators), [data]);
  if (!data) return <p className="muted" style={{ padding: 16 }}>Loading…</p>;
  const sel = open ? all.find((i) => i.code === open.code) : null;
  const reformOf = (code: string) => data.reforms.find((r) => r.indicators.some((i) => i.code === code))!;
  const at = (n: number) => all.filter((i) => STEP_AT[i.status] === n);
  const mine = all.filter(needsMe).length;
  const work = data.reforms.flatMap((r) => r.work);
  const wChain = wsum(work, 'submitted') + wsum(work, 'checked_n') + wsum(work, 'approved');
  const tally = (k: 'complied' | 'partial' | 'not_complied') => data.reforms.reduce((a, r) => a + r.counts[k], 0) + wsum(work, k);
  const res = { complied: tally('complied'), partial: tally('partial'), not_complied: tally('not_complied') };
  const covered = new Set(draft.list.flatMap((d) => d.earlier));
  /** a reform's indicators in the combined list, with any added in Masters that the list does not hold */
  const inList = (r: Reform) => draft.list.filter((d) => d.reform === r.code);
  const held = (r: Reform) => {
    const l = inList(r), own = new Set([...r.indicators, ...r.work].map((i) => i.code).filter((c) => !covered.has(c)));
    return { n: l.length + own.size, checks: l.reduce((a, d) => a + live(d).length, 0) };
  };
  const tot = data.reforms.reduce((a, r) => { const h = held(r); return { n: a.n + h.n, checks: a.checks + h.checks }; }, { n: 0, checks: 0 });
  const text = q.trim().toLowerCase();
  const matches = (r: Reform) => !text || `${r.code} ${r.title} ${r.summary} ${r.indicators.map((i) => `${i.show} ${i.code} ${i.was} ${i.name}`).join(' ')} ${r.work.map((w) => `${w.show} ${w.code} ${w.name}`).join(' ')} ${inList(r).map((d) => `${d.code} ${d.name} ${d.rule} ${live(d).map((p) => p.what).join(' ')}`).join(' ')}`.toLowerCase().includes(text);
  const detail = pick ? data.reforms.find((r) => r.code === pick) ?? null : null;
  const idx = detail ? data.reforms.indexOf(detail) : -1;
  const done = at(4);
  const listMode = stage !== 'all';
  const listed = listMode ? data.reforms.flatMap((r) => r.indicators.filter((i) => (stage === 'mine' ? needsMe(i) : STEP_AT[i.status] === stage)).map((i) => ({ r, i }))) : [];
  const done_ = () => { setTick((t) => t + 1); onChanged(); };

  return (
    <div className="page"><div className="rf rf3">
      <header className="rf-hero">
        <div className="rf-hero-top">
          <div>
            <span className="rf-kicker">Reform monitoring</span>
            <h2>Reforms</h2>
            <p>{data.reforms.length} reforms, tracked through project indicators reported each period and work indicators checked on every work stretch. Each report passes PIU Officer → PMU Officer → PDMC → Commissioner.</p>
          </div>
          <div className="rf-hero-btns">
            <button className="rf-hbtn" onClick={() => onOpenWork({})}><Icon name="works" size={16} /> Work-indicator reports</button>
            <button className="rf-hbtn" onClick={onMasters}><Icon name="admin" size={16} /> Masters</button>
          </div>
        </div>
        <div className="rf-kpis">
          <div className="rf-kpi"><b>{data.reforms.length}</b><span>Reforms</span></div>
          {tot.checks > 0 ? <>
            <div className="rf-kpi"><b>{tot.n}</b><span>Indicators in the combined list</span></div>
            <div className="rf-kpi"><b>{tot.checks}</b><span>Checks inside them</span></div>
          </> : <>
            <div className="rf-kpi"><b>{all.length}</b><span>Project indicators</span></div>
            <div className="rf-kpi"><b>{new Set(work.map((w) => w.code)).size}</b><span>Work indicators · {work.length} stage checks</span></div>
          </>}
          <div className="rf-kpi"><b>{n0(res.complied)}</b><span>Complied · {n0(res.partial)} partial, {n0(res.not_complied)} not complied (approved)</span></div>
          <div className="rf-kpi"><b>{n0(r0(data.reforms) + wChain)}</b><span>Awaiting a step in the chain</span></div>
          <button className={`rf-kpi act ${mine ? 'hot' : ''}`} onClick={() => { setPick(null); setStage(stage === 'mine' ? 'all' : 'mine'); }}><b>{mine}</b><span>Need my action ›</span></button>
        </div>
      </header>

      <section className="rf-pipe" aria-label="Where the project-indicator reports are">
        <div className="rf-sec-h"><h3>Report pipeline</h3><span className="muted small">Project indicators · select a step to list what is there</span></div>
        <div className="rf-pipe-row">
          {STAGES.map((s) => {
            const n = at(s.key).length;
            const ret = s.key === 0 ? at(0).filter((i) => i.status === 'returned').length : 0;
            return (
              <button key={s.key} className={`rf-pstep s${s.key} ${stage === s.key ? 'on' : ''}`} onClick={() => { setPick(null); setStage(stage === s.key ? 'all' : s.key); }} aria-pressed={stage === s.key}>
                <span className="rf-pstep-n">{n}</span>
                <span className="rf-pstep-t">{s.title}</span>
                <span className="rf-pstep-w">{s.who}</span>
                {s.key === 0 && ret > 0 && <span className="rf-pstep-x bad-t">{ret} returned</span>}
                {s.key >= 1 && s.key <= 3 && ages && ages[['', 'submitted', 'checked', 'approved'][s.key]]?.oldest_days !== null && n > 0 && <span className={`rf-pstep-x ${(ages[['', 'submitted', 'checked', 'approved'][s.key]]?.oldest_days ?? 0) > 7 ? 'bad-t' : 'muted'}`}>Oldest waiting {ages[['', 'submitted', 'checked', 'approved'][s.key]]?.oldest_days} day{ages[['', 'submitted', 'checked', 'approved'][s.key]]?.oldest_days === 1 ? '' : 's'}</span>}
                {s.key === 4 && n > 0 && <span className="rf-pstep-x">{done.filter((i) => i.result === 'pass').length} complied · {done.filter((i) => i.result === 'partial').length} partial · {done.filter((i) => i.result === 'fail').length} not</span>}
              </button>
            );
          })}
        </div>
      </section>

      {listMode ? (
        <section className="rf-panel">
          <div className="rf-panel-h">
            <div><h3>{stage === 'mine' ? 'Needs my action' : `${STAGES[stage].title}`}</h3><span className="muted small">{listed.length} project indicator{listed.length === 1 ? '' : 's'}{stage !== 'mine' ? ` · ${STAGES[stage].who}` : ''}</span></div>
            <button className="btn" onClick={() => setStage('all')}>‹ All reforms</button>
          </div>
          {!listed.length ? <p className="muted rf-empty">Nothing here right now.</p> : listed.map(({ r, i }) => <IndRow key={i.code} i={i} reform={r} onOpen={() => setOpen({ code: i.code })} />)}
          {stage === 'mine' && <p className="muted small rf-note">Work-indicator reports waiting for you are on the <button className="link" onClick={() => onOpenWork({})}>Work-indicator reports</button> page.</p>}
        </section>
      ) : detail ? (
        <section className="rf-panel rf-detail">
          <div className="rf-crumbs">
            <button className="link" onClick={() => setPick(null)}>Reforms</button><span>/</span><b>{detail.code}</b>
            <span className="grow" />
            <button className="btn" disabled={idx <= 0} onClick={() => setPick(data.reforms[idx - 1].code)}>‹ {idx > 0 ? data.reforms[idx - 1].code : ''}</button>
            <button className="btn" disabled={idx >= data.reforms.length - 1} onClick={() => setPick(data.reforms[idx + 1].code)}>{idx < data.reforms.length - 1 ? data.reforms[idx + 1].code : ''} ›</button>
          </div>
          <div className="rf-dhead">
            <span className="rf-badge big">{detail.code}</span>
            <div className="grow"><h3>{detail.title}</h3><p>{detail.summary}</p></div>
            <div className="rf-dring"><Ring v={progress(detail).v} tone={standing(detail, detail.indicators.filter(needsMe).length).tone} /><span className="small muted">{progress(detail).label}</span></div>
          </div>
          <ReformChecks key={detail.code} list={inList(detail)} on={draft.on} onMasters={onMasters} />
          <div className="rf-dsec">
            <div className="rf-sec-h"><h4>Project indicators</h4><span className="muted small">Reported for the whole project, each period</span></div>
            {detail.indicators.length ? detail.indicators.map((i) => <IndRow key={i.code} i={i} onOpen={() => setOpen({ code: i.code })} />) : <p className="rf-noind">No project indicator for this reform. Add one in Masters.</p>}
          </div>
          <div className="rf-dsec">
            <div className="rf-sec-h"><h4>Work indicators</h4><span className="muted small">Checked on each work stretch at its work stage · select one to see the stretch reports</span></div>
            {detail.work.length ? <WorkTable rows={detail.work} onOpen={onOpenWork} /> : <p className="rf-noind">No work indicator for this reform. Add one in Masters.</p>}
          </div>
        </section>
      ) : (
        <section>
          <div className="rf-toolbar">
            <div className="rf-sec-h"><h3>All reforms</h3><span className="muted small">Select a reform to see its indicators</span></div>
            <label className="rf-search"><Icon name="search" size={16} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a reform, indicator or check" /></label>
          </div>
          <div className="rf-grid">
            {data.reforms.filter(matches).map((r) => {
              const m = r.indicators.filter(needsMe).length;
              const st = standing(r, m);
              const pr = progress(r);
              const wc = workCodes(r).length, h = held(r);
              return (
                <button key={r.code} className={`rf-card t-${st.tone}`} onClick={() => setPick(r.code)}>
                  <div className="rf-card-top"><span className="rf-badge">{r.code}</span><span className={`rf-state ${st.tone}`}>{st.label}</span></div>
                  <div className="rf-card-mid">
                    <div className="grow"><h4>{r.title}</h4><p>{r.summary}</p></div>
                    <Ring v={pr.v} tone={st.tone} />
                  </div>
                  <div className="rf-card-foot">
                    {h.checks ? <span><b>{h.n}</b> {h.n === 1 ? 'indicator' : 'indicators'} · <b>{h.checks}</b> checks</span>
                      : <><span><b>{r.indicators.length}</b> project</span><span><b>{wc}</b> work</span></>}
                    <span className="grow muted small rf-card-pr">{pr.label}</span>
                    <span className="rf-go" aria-hidden>›</span>
                  </div>
                </button>
              );
            })}
          </div>
          {!data.reforms.some(matches) && <p className="muted rf-empty">Nothing matches.</p>}
        </section>
      )}
      {sel && <IndicatorModal key={sel.code} ind={sel} reform={reformOf(sel.code)} period={open?.period} onOffice={onOffice} onClose={() => setOpen(null)} onDone={done_} />}
    </div></div>
  );
}
const r0 = (rs: Reform[]) => rs.reduce((a, r) => a + r.counts.waiting, 0);

/** One project indicator: code, name and period, result, the four people as dots, and where it is. */
function IndRow({ i, reform, onOpen }: { i: Ind; reform?: Reform; onOpen: () => void }) {
  const k = STEP_AT[i.status];
  const obs = i.status === 'reviewed' && i.periods.find((p) => p.report)?.report?.observation;
  return (
    <button className={`rf-ind ${needsMe(i) ? 'mine' : ''}`} onClick={onOpen}>
      <span className="rf-icode">{i.show}</span>
      <span className="rf-iwhat">
        <span className="rf-iname">{i.name}</span>
        <span className="muted small">{reform ? `${reform.code} ${reform.title} · ` : ''}{INDICATOR_FREQ[i.freq]}{i.head_period ? ` · ${i.head_period}` : ''}{i.was && ` · earlier ${i.was}`}</span>
      </span>
      <span className="rf-ires">{i.result && i.status !== 'returned' ? <span className={resChip(i.result)} title={REFORM_RESULT[i.result]}>{RESULT_SHORT[i.result]}</span> : null}</span>
      <span className="rf-steps" title={i.status_label} aria-label={i.status_label}>
        {SHORT.map((s, n) => {
          const cls = n < k ? 'done' : n === k ? (i.status === 'returned' ? 'back' : i.status === 'not_reported' ? 'due' : 'now') : '';
          return <span key={s} className={`rf-dot ${cls}`}><i>{n < k ? '✓' : ''}</i>{s}</span>;
        })}
      </span>
      <span className="rf-istat">
        <span className={chip(i.status)}>{obs ? 'Approved · observations' : i.status_label}</span>
        {needsMe(i) && <span className="rf-yours">Your turn</span>}
        <FlagChip n={i.periods.find((p) => p.report)?.report?.flags} />
      </span>
    </button>
  );
}

/** A reform's work indicators as a table: the stages each is checked at and where the stretch reports are. */
function WorkTable({ rows, onOpen }: { rows: WorkSum[]; onOpen: (f: { indicator?: string; stage?: number }) => void }) {
  const codes = [...new Set(rows.map((w) => w.code))];
  return (
    <div className="rf-wt">
      <div className="rf-wt-h"><span>Indicator</span><span>Due now</span><span>To report</span><span>In approval</span><span>Returned</span><span>Complied · partial · not</span></div>
      {codes.map((c) => {
        const at = rows.filter((w) => w.code === c);
        const s = (k: keyof WorkSum) => wsum(at, k);
        const chain = s('submitted') + s('checked_n') + s('approved');
        return (
          <button key={c} className="rf-wt-r" onClick={() => onOpen({ indicator: c })}>
            <span className="rf-wt-ind">
              <span><ICode i={at[0]} /> <b>{at[0].name}</b></span>
              <span className="rf-wstages">{at.map((w) => <span key={w.id} className="rf-wst" title={w.checked}>{w.monthly ? w.stage_label : `${w.stage_no} · ${w.stage_label}`}</span>)}</span>
            </span>
            <span data-l="Due now">{n0(s('due'))}</span>
            <span data-l="To report" className={s('to_report') ? 'due-t' : 'muted'}>{n0(s('to_report'))}</span>
            <span data-l="In approval" className={chain ? 'wait-t' : 'muted'}>{chain}</span>
            <span data-l="Returned" className={s('returned') ? 'bad-t' : 'muted'}>{s('returned')}</span>
            <span data-l="Complied · partial · not"><span className="ok-t">{s('complied')}</span> · <span className={s('partial') ? 'due-t' : ''}>{s('partial')}</span> · <span className={s('not_complied') ? 'bad-t' : ''}>{s('not_complied')}</span></span>
          </button>
        );
      })}
    </div>
  );
}

function IndicatorModal({ ind, reform, period, onOffice, onClose, onDone }: { ind: Ind; reform: Reform; period?: string; onOffice: (tab: string) => void; onClose: () => void; onDone: () => void }) {
  const first = ind.periods.find((p) => p.key === period) ?? ind.periods.find((p) => p.report?.can_act || p.status === 'returned') ?? ind.periods.find((p) => p.report) ?? ind.periods.find((p) => p.key === ind.head_key) ?? ind.periods[0];
  const [pk, setPk] = useState(first.key);
  const [reporting, setReporting] = useState(false);
  const p = ind.periods.find((x) => x.key === pk) ?? ind.periods[0];
  const r = p.report;
  return (
    <Modal size="large" title={<>{ind.show} · {ind.name}</>} onClose={onClose}>
      <div className="rf-det">
        <div className="muted small">{reform.code} {reform.title} · {INDICATOR_FREQ[ind.freq]}{ind.was && ` · earlier ${ind.was}`}</div>
        <div className="rf-rule"><span>Pass rule</span><p>{ind.rule}</p></div>
        <div className="rf-rule"><span>How it is measured</span><p>{ind.measure}</p></div>
        <OfficeNote code={ind.code} onOpen={onOffice} />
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
        {r && <PartsView parts={r.parts} suggested={r.suggested} result={r.result} />}
        {r && <ChecksBox checks={r.checks} />}
        {r?.can_act && <Decide report={r} onDone={onDone} />}
        {r?.blocked_reason && <p className="muted small">{r.blocked_reason}</p>}
        {p.can_report && !reporting && <div className="row-btns"><button className="btn primary" onClick={() => setReporting(true)}>{p.status === 'returned' ? 'Report again' : 'Report this indicator'}</button></div>}
        {reporting && <ReportForm key={p.key} code={p.code} period={p.period} ask={p.ask} onCancel={() => setReporting(false)} onDone={() => { setReporting(false); onDone(); }} />}
        {!r && !p.can_report && <p className="muted small">{p.status === 'not_due' ? 'Nothing is due on this indicator for this period (it starts later in the project, belongs to other months, or was already met).' : 'Not reported yet. The PIU Officer reports it.'}</p>}
      </div>
    </Modal>
  );
}

/** Rule-based checks on the evidence: location, time taken, duplicate. They warn; they do not block. */
export function ChecksBox({ checks }: { checks?: EvidenceCheck[] }) {
  if (!checks?.length) return null;
  const bad = checks.filter((c) => !c.ok).length;
  return (
    <div className={`ev-checks ${bad ? 'warn' : 'ok'}`}>
      <div className="ev-checks-h">{bad ? `⚠ ${bad} evidence check${bad === 1 ? '' : 's'} to look at` : '✓ Evidence checks passed'}<span className="muted small"> · location, when the photo was taken, and whether the file is used in another report</span></div>
      <ul>{checks.map((c, i) => <li key={i} className={c.ok ? 'ok' : 'bad'}><b>{c.ok ? '✓' : '⚠'}</b> <span className="muted">{c.name}:</span> {c.text}</li>)}</ul>
    </div>
  );
}
export const FlagChip = ({ n }: { n?: number }) => (n ? <span className="ev-flag" title="Evidence checks to look at">⚠ {n}</span> : null);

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
  const forward = report.status === 'submitted' ? 'Super-checked: send to PDMC' : report.status === 'checked' ? 'Approve: send to the Commissioner' : 'Final approval';
  return (
    <div className="pc-form">
      <label className="field">{isReview ? 'Reason or observations (needed to return it, or to approve with observations)' : 'Remark (needed to return it)'}
        <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={isReview ? 'What should be looked into' : 'What was checked, or what to correct'} />
      </label>
      {msg && <p className="error">{msg}</p>}
      <div className="row-btns">
        <button className="btn danger" disabled={busy} onClick={() => go('return')}>Return to the PIU</button>
        {isReview && <button className="btn" disabled={busy} onClick={() => go('observation')}>Approve with observations</button>}
        <button className="btn primary" disabled={busy} onClick={() => go('forward')}>{forward}</button>
      </div>
    </div>
  );
}

/** The PIU's report: result, optional numbers (project indicators), a note and the evidence. */
export function ReportForm({ code, period, ask = [], postUrl, month, numbers = true, onCancel, onDone }: { code: string; period?: string; /** the parts to answer, from the change-over on */ ask?: IndicatorPart[]; postUrl?: string; /** the month of a monthly work indicator */ month?: string; numbers?: boolean; onCancel: () => void; onDone: () => void }) {
  const { gps } = useGps(true); // photos carry the device location, for the location check
  const [result, setResult] = useState<ReformResult | ''>('');
  const [answers, setAnswers] = useState<Answers>({});
  const byParts = ask.length > 0;
  const suggested = suggestedOf(ask, answers);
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
        const up = await uploadFile(file, isImg ? 'photo' : 'document', isImg ? gps : null);
        setFiles((x) => x.map((y) => (y.name === file.name && y.state === 'uploading' ? { ...y, state: 'ok', up } : y)));
      } catch (e) {
        setFiles((x) => x.map((y) => (y.name === file.name && y.state === 'uploading' ? { ...y, state: 'failed', reason: (e as Error).message } : y)));
      }
    }
  };
  const num = (s: string) => (s.trim() === '' ? null : Number(s));
  const send = async () => {
    const open = byParts && answersOf(ask, answers).find((x) => x.counts && !x.answer);
    if (open) { setMsg(`Answer part ${open.no}.`); return; }
    if (!result) { setMsg('Choose: complied, partially complied, not complied or not applicable.'); return; }
    setBusy(true); setMsg('');
    try {
      const up = files.filter((f) => f.state === 'ok').map((f) => f.up!);
      const parts = answersOf(ask, answers).map(({ counts: _c, ...x }) => x);
      if (postUrl) await api(postUrl, { result, note, files: up, parts, period: month ?? '' });
      else await api(`/api/reforms/indicators/${code}/report`, { period, result, achieved: num(a), out_of: num(b), note, files: up, parts });
      onDone();
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="pc-form">
      {byParts ? <PartsForm parts={ask} value={answers} onChange={setAnswers} /> : <PassMarks code={code} />}
      <div className="field"><span>{byParts ? 'Result' : 'Compliance against the rule'}</span>
        {byParts && <p className="small pt-sug">{suggested ? <>The answers point to <b>{REFORM_RESULT[suggested]}</b>. You choose the result.{result && result !== suggested ? ' Say in the note why it differs.' : ''}</> : 'Once the parts are answered, the result they point to is shown here.'}</p>}
        <div className="rf-pick">
          {(Object.keys(REFORM_RESULT) as ReformResult[]).map((k) => <button key={k} className={`chip res-${k} ${result === k ? 'on' : ''} ${suggested === k ? 'sug' : ''}`} aria-pressed={result === k} onClick={() => setResult(k)}>{REFORM_RESULT[k]}</button>)}
        </div>
      </div>
      {numbers && !byParts && <><div className="rf-nums">
        <label className="field">Achieved<input type="number" min={0} value={a} onChange={(e) => setA(e.target.value)} /></label>
        <label className="field">Out of<input type="number" min={0} value={b} onChange={(e) => setB(e.target.value)} /></label>
        <span className="rf-pct">{pct(num(a), num(b)) ?? ''}</span>
      </div>
      <p className="muted small">Optional: the numbers from “How it is measured”.</p></>}
      <label className="field">{result === 'na' ? 'Why it does not apply (needed)' : result === 'partial' || result === 'fail' ? 'What is not met yet (needed)' : 'Note'}<textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></label>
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
