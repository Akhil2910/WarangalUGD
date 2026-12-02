/** Reform scorecard: portfolio compliance index, each reform's score, RAG, evidence coverage and open actions, and score against the 90% target. */
import { Fragment, useEffect, useState } from 'react';
import { RAG_LABEL, RAG_TARGET, RAG_AMBER, type Rag } from 'shared';
import { api } from '../api.ts';
import { Icon } from '../ui.tsx';

interface Tally { complied: number; partial: number; not_complied: number; na: number; with_evidence: number; reports: number }
interface Item { kind: 'project' | 'work'; code: string; name: string; critical: boolean; eff_weight: number; score: number | null; tally: Tally; critical_breach: boolean }
interface Row { code: string; title: string; weight: number; applicable_weight: number; score: number | null; rag: Rag; critical: number; evidence: number | null; tally: Tally; indicators: Item[]; actions: { open: number; overdue: number } }
interface Card { pending: boolean; index: number | null; rag: Rag; critical: number; evidence: number | null; weight_total: number; counts: Record<Rag, number>; actions: { open: number; overdue: number }; reforms: Row[] }

const pct = (v: number | null, d = 1) => (v === null ? '—' : `${(Math.round(v * 1000 * 10 ** (d - 1)) / (10 * 10 ** (d - 1))).toFixed(d)}%`);
const Chip = ({ rag }: { rag: Rag }) => <span className={`sc-rag ${rag}`}><i />{RAG_LABEL[rag]}</span>;

export function ScorecardPage({ onActions, onReform }: { onActions: (f: { reform?: string; status?: string }) => void; onReform: (code: string) => void }) {
  const [d, setD] = useState<Card | null>(null);
  const [pending, setPending] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { setD(null); api<Card>(`/api/reforms/scorecard${pending ? '?pending=1' : ''}`).then(setD); }, [pending]);
  return (
    <div className="page"><div className="sc">
      <div className="sc-head">
        <div><span className="ms-kicker">Reforms</span><h2>Reform scorecard</h2><p className="muted small">Complied counts 1, Partially complied ½, Not complied 0; Not applicable is left out. Green at {RAG_TARGET * 100}% or more, Amber at {RAG_AMBER * 100}% or more; a critical indicator Not complied makes the reform Red.</p></div>
        <div className="sc-dl"><a className="ms-btn" href="/api/reports/reform-scorecard.csv" download>⭳ Scorecard (CSV)</a><a className="ms-btn" href="/api/reports/indicator-compliance.csv" download>⭳ Indicator-wise (CSV)</a></div>
        <label className="ms-check sc-toggle"><input type="checkbox" checked={pending} onChange={(e) => setPending(e.target.checked)} /> Include reports still in approval</label>
      </div>
      {!d ? <p className="muted">Loading…</p> : (
        <>
          <div className="sc-kpis">
            <div className={`sc-kpi hero ${d.rag}`}><span>Portfolio compliance index</span><b>{pct(d.index)}</b><small>{d.index === null ? 'No approved results yet' : `Weighted across ${d.reforms.filter((r) => r.score !== null).length} reforms with results`}{d.critical ? ` · ${d.critical} critical breach${d.critical === 1 ? '' : 'es'} force Red` : ''}</small></div>
            <div className="sc-kpi"><span>Reforms at Green</span><b>{d.counts.green}<em>/{d.reforms.length}</em></b><small>{d.counts.amber} Amber · {d.counts.red} Red · {d.counts.grey} no data</small></div>
            <div className="sc-kpi"><span>Critical non-compliance</span><b className={d.critical ? 'bad-t' : ''}>{d.critical}</b><small>Critical indicators found Not complied</small></div>
            <div className="sc-kpi"><span>Evidence coverage</span><b>{pct(d.evidence, 0)}</b><small>Counted results with evidence attached</small></div>
            <button className="sc-kpi act" onClick={() => onActions({ status: d.actions.overdue ? 'overdue' : 'active' })}><span>Corrective actions</span><b>{d.actions.open}<em> open</em></b><small className={d.actions.overdue ? 'bad-t' : ''}>{d.actions.overdue} overdue ›</small></button>
          </div>

          <section className="ms-card sc-card">
            <div className="sc-card-h"><h3>Reform scorecard</h3><span className="muted small">Weights total {d.weight_total}% · select a reform to see its indicators</span></div>
            <div className="table-wrap"><table className="ms-table sc-table">
              <thead><tr><th>Reform</th><th className="r">Weight</th><th className="r">Applicable weight</th><th className="r">Score</th><th>RAG</th><th className="r">Evidence</th><th className="r">Critical</th><th>Complied · Partial · Not · N/A</th><th className="r">Actions</th></tr></thead>
              <tbody>
                {d.reforms.map((r) => (
                  <Fragment key={r.code}>
                    <tr className={`click ${open === r.code ? 'open' : ''}`} onClick={() => setOpen(open === r.code ? null : r.code)}>
                      <td><span className="ms-code">{r.code}</span> <b>{r.title}</b></td>
                      <td className="r">{r.weight}%</td>
                      <td className="r">{Math.round(r.applicable_weight * 10) / 10}</td>
                      <td className="r"><b>{pct(r.score)}</b></td>
                      <td><Chip rag={r.rag} /></td>
                      <td className="r">{pct(r.evidence, 0)}</td>
                      <td className={`r ${r.critical ? 'bad-t' : 'muted'}`}>{r.critical}</td>
                      <td><span className="sc-tally"><b className="ok-t">{r.tally.complied}</b> · <b className="due-t">{r.tally.partial}</b> · <b className="bad-t">{r.tally.not_complied}</b> · <span className="muted">{r.tally.na}</span></span></td>
                      <td className="r">{r.actions.open ? <button className={`ms-link ${r.actions.overdue ? 'bad-t' : ''}`} onClick={(e) => { e.stopPropagation(); onActions({ reform: r.code, status: 'active' }); }}>{r.actions.open}{r.actions.overdue ? ` (${r.actions.overdue} late)` : ''}</button> : <span className="muted">0</span>}</td>
                    </tr>
                    {open === r.code && (
                      <tr className="sc-sub"><td colSpan={9}>
                        {r.indicators.length ? (
                          <table className="sc-inds"><tbody>
                            {r.indicators.map((i) => (
                              <tr key={`${i.kind}${i.code}`}>
                                <td><span className="ms-code soft">{i.code}</span> {i.name}{i.critical && <span className="ms-chip crit">Critical</span>}</td>
                                <td className="muted small">{i.kind === 'project' ? 'Project' : 'Work stretches'}</td>
                                <td className="r small">weight {Math.round(i.eff_weight * 10) / 10}%</td>
                                <td className="r"><b>{pct(i.score)}</b></td>
                                <td className="small"><span className="ok-t">{i.tally.complied}</span> · <span className="due-t">{i.tally.partial}</span> · <span className="bad-t">{i.tally.not_complied}</span> · <span className="muted">{i.tally.na} N/A</span></td>
                              </tr>
                            ))}
                          </tbody></table>
                        ) : <p className="muted small">No indicators in the master for this reform.</p>}
                        <button className="ms-link" onClick={() => onReform(r.code)}>Open {r.code} on the Reforms page ›</button>
                      </td></tr>
                    )}
                  </Fragment>
                ))}
                <tr className="sc-total"><td><b>Portfolio compliance index</b></td><td className="r">{d.weight_total}%</td><td /><td className="r"><b>{pct(d.index)}</b></td><td><Chip rag={d.rag} /></td><td className="r">{pct(d.evidence, 0)}</td><td className={`r ${d.critical ? 'bad-t' : 'muted'}`}>{d.critical}</td><td /><td className="r">{d.actions.open}</td></tr>
              </tbody>
            </table></div>
          </section>

          <section className="ms-card sc-card">
            <div className="sc-card-h"><h3>Score against target</h3><span className="muted small">Green threshold {RAG_TARGET * 100}%</span></div>
            <div className="sc-bars">
              {d.reforms.map((r) => (
                <div key={r.code} className="sc-barrow">
                  <span className="sc-barlbl"><b>{r.code}</b> {r.title}</span>
                  <span className="sc-track"><span className={`sc-fill ${r.rag}`} style={{ width: `${(r.score ?? 0) * 100}%` }} /><span className="sc-target" style={{ left: `${RAG_TARGET * 100}%` }} /></span>
                  <span className="sc-barval">{pct(r.score, 0)}</span>
                </div>
              ))}
            </div>
            <p className="muted small sc-legend"><span className="sc-target-k" /> target {RAG_TARGET * 100}% · <Icon name="info" size={13} /> a reform without approved results shows no bar.</p>
          </section>
        </>
      )}
    </div></div>
  );
}
