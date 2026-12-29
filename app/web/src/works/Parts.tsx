/**
 * The combined indicators on screen (rules in shared/combined.ts):
 *  - ICode: an indicator's code in the combined list, with its earlier code;
 *  - PartsForm / PartsView: answering the parts of an indicator on a report, and reading them on one;
 *  - ChangeOver: the day the combined list takes over (Masters);
 *  - MonthlySummary: the work indicators month by month, over all work stretches.
 */
import { Fragment, useEffect, useState } from 'react';
import { judgePart, PART_ANSWER, partCounts, partNumbers, REFORM_RESULT, RESULT_SHORT, suggestResult, type IndicatorPart, type PartAnswer, type PartEffect, type PartInput, type PartRecord, type ProjectDates, type ReformResult } from 'shared';
import { api } from '../api.ts';
import { Icon } from '../ui.tsx';
import { fmtDate } from './util.tsx';

const n0 = (n: number) => n.toLocaleString('en-IN');

export const ICode = ({ i, cls = 'rf-icode' }: { i: { code: string; show?: string; was?: string }; cls?: string }) => (
  <><span className={cls}>{i.show ?? i.code}</span>{i.was && <span className="muted small pt-was"> earlier {i.was}</span>}</>
);

/** Why a part does not decide the result. */
const aside = (p: { effect: PartEffect; counts: boolean }) => (p.counts ? '' : p.effect === 'flag' ? 'Flag: does not change the result' : p.effect === 'report' ? 'For information' : 'To confirm: not counted');
/** The pass mark to show; a flag has none, only the wording of its effect. */
const markOf = (p: { effect: PartEffect; pass_mark: string }) => (p.effect === 'flag' ? '' : p.pass_mark);

export type Answers = Record<number, PartInput>;
const blank = (no: number): PartInput => ({ no, answer: null, achieved: null, out_of: null, remark: '' });
/** The answers as sent: what the numbers decide, or what was chosen. */
export const answersOf = (parts: IndicatorPart[], a: Answers) => parts.map((p) => { const x = a[p.no] ?? blank(p.no); return { ...x, counts: partCounts(p), must: p.must, answer: p.effect === 'report' ? null : judgePart(p, x.achieved, x.out_of) ?? x.answer }; });
export const suggestedOf = (parts: IndicatorPart[], a: Answers) => suggestResult(answersOf(parts, a));

export function PartsForm({ parts, value, onChange }: { parts: IndicatorPart[]; value: Answers; onChange: (a: Answers) => void }) {
  const all = answersOf(parts, value);
  const set = (no: number, x: Partial<PartInput>) => onChange({ ...value, [no]: { ...(value[no] ?? blank(no)), ...x } });
  const num = (s: string) => (s.trim() === '' ? null : Number(s));
  return (
    <div className="pt-list">
      <div className="pt-h"><b>Answer each part</b><span className="muted small">{all.filter((x) => x.counts && x.answer).length} of {all.filter((x) => x.counts).length} that decide the result</span></div>
      {parts.map((p, i) => {
        const v = value[p.no] ?? blank(p.no), kind = partNumbers(p.pass_type), byNumber = judgePart(p, v.achieved, v.out_of), ans = all[i].answer, info = p.effect === 'report';
        return (
          <fieldset key={p.no} className={`pt ${ans ?? ''}`}>
            <legend className="pt-q"><i>{p.no}</i><span>{p.what}</span></legend>
            <div className="pt-meta small">{markOf(p) && <span>Pass mark: <b>{markOf(p)}</b></span>}{p.must && all[i].counts && <span className="ms-chip crit">Must pass</span>}{!all[i].counts && <span className="ms-chip warn">{aside({ effect: p.effect, counts: false })}</span>}</div>
            {!info && (
              <div className="pt-a">
                <div className="pt-btns" role="group" aria-label={`Part ${p.no}`}>
                  {(Object.keys(PART_ANSWER) as PartAnswer[]).map((k) => <button key={k} type="button" className={`${k} ${ans === k ? 'on' : ''}`} aria-pressed={ans === k} disabled={!!byNumber && byNumber !== k} onClick={() => set(p.no, { answer: v.answer === k ? null : k })}>{PART_ANSWER[k]}</button>)}
                </div>
                {kind && (
                  <span className="pt-nums small">
                    <input type="number" min={0} inputMode="numeric" aria-label={kind === 'share' ? `Part ${p.no}: how many met it` : `Part ${p.no}: how many found`} value={v.achieved ?? ''} onChange={(e) => set(p.no, { achieved: num(e.target.value) })} />
                    {kind === 'share' ? <>out of <input type="number" min={0} inputMode="numeric" aria-label={`Part ${p.no}: out of`} value={v.out_of ?? ''} onChange={(e) => set(p.no, { out_of: num(e.target.value) })} /></> : 'found'}
                    <span className="muted">{byNumber && v.out_of ? `${Math.round((v.achieved! / v.out_of) * 1000) / 10}%` : 'numbers, if you have them'}</span>
                  </span>
                )}
              </div>
            )}
            {(info || ans === 'no' || v.remark) && <input className="pt-r" aria-label={`Part ${p.no}: remark`} placeholder={info ? 'What was found (optional)' : 'Remark (optional)'} maxLength={500} value={v.remark} onChange={(e) => set(p.no, { remark: e.target.value })} />}
          </fieldset>
        );
      })}
    </div>
  );
}

/** The parts of a report as answered. */
export function PartsView({ parts, suggested, result }: { parts?: PartRecord[]; suggested?: ReformResult | null; result: string }) {
  if (!parts?.length) return null;
  return (
    <div className="pt-view">
      <div className="pt-h"><b>Parts</b>{suggested && <span className={`small ${suggested === result ? 'muted' : 'due-t'}`}>{suggested === result ? 'The result follows the answers' : `The answers point to “${REFORM_RESULT[suggested]}”; the PIU chose “${REFORM_RESULT[result as ReformResult] ?? result}”`}</span>}</div>
      <ul>
        {parts.map((p) => (
          <li key={p.no}>
            <span className={`pt-dot ${p.answer ?? ''}`}>{p.answer ? PART_ANSWER[p.answer] : p.effect === 'report' ? 'Noted' : 'Not answered'}</span>
            <span className="small"><b>{p.no}.</b> {p.what}
              <span className="muted">{markOf(p) ? ` · ${markOf(p)}` : ''}{p.achieved !== null ? ` · ${p.achieved}${p.out_of !== null ? ` out of ${p.out_of}` : ' found'}` : ''}{p.counts ? '' : ` · ${aside(p)}`}</span>
              {p.must && p.counts && <span className="ms-chip crit">Must pass</span>}{p.remark && <em> “{p.remark}”</em>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ======================= Masters: the change-over day =======================
interface Change { dates: ProjectDates; dates_set: ProjectDates; from: string | null; on: boolean; started: boolean; today: string; can_edit: boolean }
export function ChangeOver({ onChanged }: { onChanged: () => void }) {
  const [c, setC] = useState<Change | null>(null);
  const [pick, setPick] = useState('');
  const [ask, setAsk] = useState(false);
  const [msg, setMsg] = useState('');
  const load = () => api<Change>('/api/masters/combined').then((x) => { setC(x); setAsk(false); setPick(''); }).catch((e) => setMsg((e as Error).message));
  useEffect(() => { void load(); }, []);
  if (!c) return msg ? <p className="error">{msg}</p> : null;
  const months = Array.from({ length: 13 }, (_, i) => { const [y, m] = c.today.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 10); });
  const save = async (from: string | null) => { setMsg(''); try { await api('/api/masters/combined', { from }); await load(); onChanged(); } catch (e) { setMsg((e as Error).message); } };
  return (<>
    <section className={`ms-card pt-change ${c.on ? 'on' : ''}`}>
      <div className="grow">
        <h3>{c.on ? `In use since ${fmtDate(c.from!)}` : c.from ? `Takes over on ${fmtDate(c.from)}` : 'Not in use yet'}</h3>
        <p className="small">{c.on ? 'Every indicator shows its code and name in this list, and reports answer its parts.' : 'From the day you choose, every indicator shows its code and name in this list, with the earlier code beside it, and new reports answer its parts.'} Reports made before keep their results. A period that began before the day is still reported the earlier way, so choose the start of a quarter if you can.</p>
        {c.started && <p className="muted small">Reports have been made by parts, so the day can no longer be changed.</p>}
        {msg && <p className="error">{msg}</p>}
      </div>
      {c.can_edit && !c.started && (ask ? (
        <div className="pt-change-f"><span>{pick ? <>Use the combined list from <b>{fmtDate(pick)}</b> for everyone?</> : 'Go back to the earlier list?'}</span>
          <div className="row-btns"><button className="btn" onClick={() => setAsk(false)}>Cancel</button><button className="btn primary" onClick={() => save(pick || null)}>Yes</button></div></div>
      ) : (
        <div className="pt-change-f">
          <label className="field">{c.from ? 'Change the day to' : 'Use it from'}<select value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Choose…</option>{months.filter((m) => m !== c.from).map((m) => <option key={m} value={m}>{fmtDate(m)}{['01', '04', '07', '10'].includes(m.slice(5, 7)) ? ' (start of a quarter)' : ''}</option>)}</select></label>
          <div className="row-btns">{c.from && <button className="btn" onClick={() => { setPick(''); setAsk(true); }}>Do not use it</button>}<button className="btn primary" disabled={!pick} onClick={() => setAsk(true)}>Set the day</button></div>
        </div>
      ))}
    </section>
    <ProjectDatesBox key={`${c.dates_set.works_start}|${c.dates_set.commissioned}`} c={c} onSaved={() => { void load(); onChanged(); }} />
  </>);
}

/** The two dates that decide what is due: some parts belong to the time before works, others to the time after commissioning. */
function ProjectDatesBox({ c, onSaved }: { c: Change; onSaved: () => void }) {
  const [ws, setWs] = useState(c.dates_set.works_start ?? '');
  const [cm, setCm] = useState(c.dates_set.commissioned ?? '');
  const [msg, setMsg] = useState('');
  const same = ws === (c.dates_set.works_start ?? '') && cm === (c.dates_set.commissioned ?? '');
  const save = async () => { setMsg(''); try { await api('/api/masters/project-dates', { works_start: ws || null, commissioned: cm || null }); onSaved(); } catch (e) { setMsg((e as Error).message); } };
  const auto = !c.dates_set.works_start && c.dates.works_start;
  return (
    <section className="ms-card pt-change">
      <div className="grow">
        <h3>Project dates</h3>
        <p className="small">Works start: <b>{c.dates.works_start ? fmtDate(c.dates.works_start) : 'not yet'}</b>{auto && ' (the first work stretch that started; enter the contract date if it differs)'}. Commissioning: <b>{c.dates.commissioned ? fmtDate(c.dates.commissioned) : 'not yet'}</b>.</p>
        <p className="muted small">Parts asked only before works, or only after commissioning, follow these dates. Until then they show “Not due yet”.</p>
        {msg && <p className="error">{msg}</p>}
      </div>
      {c.can_edit && (
        <div className="pt-change-f">
          <label className="field">Works start<input type="date" max={c.today} value={ws} onChange={(e) => setWs(e.target.value)} /></label>
          <label className="field">Commissioned on<input type="date" max={c.today} value={cm} onChange={(e) => setCm(e.target.value)} /></label>
          <div className="row-btns"><button className="btn primary" disabled={same} onClick={save}>Save dates</button></div>
        </div>
      )}
    </section>
  );
}

// ======================= work indicators, month by month =======================
interface MPart { no: number; what: string; pass_mark: string; effect: PartEffect; counts: boolean; yes: number; no_: number; na: number; achieved: number; out_of: number; numbers: boolean; answer: PartAnswer | null }
interface MInd { /** one report for the whole project */ whole: boolean; code: string; show: string; was: string; name: string; reform: string; stretches: number; reports: number; in_approval: number; complied: number; partial: number; not_complied: number; na: number; parts: MPart[]; month_result: ReformResult | null }
interface MData { month: string; combined: boolean; from: string | null; indicators: MInd[] }
export function MonthlySummary({ onOpen }: { onOpen: (code: string) => void }) {
  const now = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 7);
  const [month, setMonth] = useState(now);
  const [pending, setPending] = useState(false);
  const [d, setD] = useState<MData | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setD(null); setErr('');
    api<MData>(`/api/work-monthly?month=${month}${pending ? '&pending=1' : ''}`).then((x) => live && setD(x)).catch((e) => live && setErr((e as Error).message));
    return () => { live = false; };
  }, [month, pending]);
  const months = Array.from({ length: 12 }, (_, i) => { const [y, m] = now.split('-').map(Number); return new Date(Date.UTC(y, m - 1 - i, 1)); });
  const cell = (v: number, cls = '') => <td className="r">{v ? <b className={cls}>{n0(v)}</b> : <span className="muted">0</span>}</td>;
  return (
    <section>
      <div className="rf-filters">
        <select value={month} onChange={(e) => { setMonth(e.target.value); setOpen(null); }} aria-label="Month">{months.map((m) => <option key={m.toISOString()} value={m.toISOString().slice(0, 7)}>{m.toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</option>)}</select>
        <label className="ms-check"><input type="checkbox" checked={pending} onChange={(e) => setPending(e.target.checked)} /> Include reports still in approval</label>
      </div>
      <p className="muted small">The newest report of the month for each work stretch and stage check. {d?.combined && 'The month’s result compares the parts, over all stretches together, with their pass marks. '}Select an indicator to see its parts.</p>
      {err ? <p className="error">{err}</p> : !d ? <p className="muted">Loading…</p> : (
        <div className="table-wrap"><table className="ms-table">
          <thead><tr><th>Indicator</th><th className="r">Stretches</th><th className="r">Complied</th><th className="r">Partial</th><th className="r">Not complied</th><th className="r">N/A</th><th className="r">In approval</th>{d.combined && <th>Month’s result</th>}</tr></thead>
          <tbody>
            {d.indicators.map((i) => (
              <Fragment key={i.code}>
                <tr className={`click ${open === i.code ? 'open' : ''}`} onClick={() => setOpen(open === i.code ? null : i.code)}>
                  <td><button className="sc-name" aria-expanded={open === i.code} onClick={(e) => { e.stopPropagation(); setOpen(open === i.code ? null : i.code); }}><ICode i={i} cls="ms-code soft" /> {i.name}</button></td>
                  {i.whole && !i.stretches ? <td className="r small muted">Whole project</td> : cell(i.stretches)}{cell(i.complied, 'ok-t')}{cell(i.partial, 'due-t')}{cell(i.not_complied, 'bad-t')}{cell(i.na)}{cell(i.in_approval)}
                  {d.combined && <td>{i.month_result ? <span className={`rf-res ${i.month_result}`}>{RESULT_SHORT[i.month_result]}</span> : <span className="muted small">No parts answered</span>}</td>}
                </tr>
                {open === i.code && (
                  <tr className="sc-ind"><td colSpan={d.combined ? 8 : 7}>
                    {i.parts.length > 0 && <ul className="pt-month">{i.parts.map((p) => (
                      <li key={p.no}><span className={`pt-dot ${p.answer ?? ''}`}>{p.answer ? PART_ANSWER[p.answer] : '—'}</span>
                        <span className="small"><b>{p.no}.</b> {p.what}<span className="muted"> · {markOf(p) || 'No pass mark'}{p.yes + p.no_ > 0 && p.out_of > 0 ? ` · ${n0(p.achieved)} of ${n0(p.out_of)}${p.numbers ? '' : ' checks'} (${Math.round((p.achieved / p.out_of) * 1000) / 10}%)` : ''}{p.counts ? '' : ` · ${aside(p)}`}</span></span></li>
                    ))}</ul>}
                    {i.whole ? <span className="muted small">Reported once a month for the whole project, on the Reforms page.</span> : <button className="ms-link" onClick={() => onOpen(i.code)}>See the stretch reports of {i.show} ›</button>}
                  </td></tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table></div>
      )}
      {d && !d.combined && <p className="muted small"><Icon name="info" size={14} /> {d.from ? `Parts and pass marks appear from ${fmtDate(d.from)}, when the combined list takes over.` : 'Parts and pass marks appear once the combined list is in use (Masters).'}</p>}
    </section>
  );
}
