/** Reform scorecard: counts of the results (no score, no weights), what is not reported yet, evidence and open actions. */
import { Fragment, useEffect, useState } from 'react';
import { api } from '../api.ts';
import { ICode } from './Parts.tsx';

interface Tally { complied: number; partial: number; not_complied: number; na: number; not_reported: number; with_evidence: number }
interface Item { kind: 'project' | 'work'; code: string; show: string; was: string; name: string; tally: Tally }
interface Row { code: string; title: string; tally: Tally; evidence: number | null; indicators: Item[]; actions: { open: number; overdue: number } }
interface Card { pending: boolean; tally: Tally; evidence: number | null; actions: { open: number; overdue: number }; reforms: Row[] }

const n0 = (n: number) => n.toLocaleString('en-IN');
const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`);
const COLS: { key: 'complied' | 'partial' | 'not_complied' | 'na' | 'not_reported'; label: string; cls: string }[] = [
  { key: 'complied', label: 'Complied', cls: 'ok-t' }, { key: 'partial', label: 'Partially complied', cls: 'due-t' }, { key: 'not_complied', label: 'Not complied', cls: 'bad-t' },
  { key: 'na', label: 'Not applicable', cls: '' }, { key: 'not_reported', label: 'Not reported', cls: '' },
];
const Counts = ({ t }: { t: Tally }) => <>{COLS.map((c) => <td key={c.key} className="r">{t[c.key] ? <b className={c.cls}>{n0(t[c.key])}</b> : <span className="muted">0</span>}</td>)}</>;

export function ScorecardPage({ onActions, onReform }: { onActions: (f: { reform?: string; status?: string }) => void; onReform: (code: string) => void }) {
  const [d, setD] = useState<Card | null>(null);
  const [err, setErr] = useState('');
  const [pending, setPending] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    setD(null); setErr('');
    api<Card>(`/api/reforms/scorecard${pending ? '?pending=1' : ''}`).then((x) => { if (on) setD(x); }).catch((e) => { if (on) setErr((e as Error).message); });
    return () => { on = false; };
  }, [pending]);
  return (
    <div className="page"><div className="sc">
      <div className="sc-head">
        <div><span className="ms-kicker">Reports</span><h2>Reform scorecard</h2><p className="muted small">The number of results of each kind, {pending ? 'including reports still in approval' : 'once approved by the Commissioner'}. A project indicator counts once; a work indicator counts once for each work stretch.</p></div>
        <div className="sc-dl"><a className="ms-btn" href="/api/reports/reform-scorecard.csv" download>⭳ Scorecard (CSV)</a><a className="ms-btn" href="/api/reports/indicator-compliance.csv" download>⭳ Indicator-wise (CSV)</a></div>
        <label className="ms-check sc-toggle"><input type="checkbox" checked={pending} onChange={(e) => setPending(e.target.checked)} /> Include reports still in approval</label>
      </div>
      {err ? <p className="error">{err}</p> : !d ? <p className="muted">Loading…</p> : (
        <>
          <div className="sc-kpis counts">
            {COLS.map((c) => <div key={c.key} className="sc-kpi"><span>{c.label}</span><b className={d.tally[c.key] ? c.cls : ''}>{n0(d.tally[c.key])}</b></div>)}
            <button className="sc-kpi act" onClick={() => onActions({ status: d.actions.overdue ? 'overdue' : 'active' })}><span>Corrective actions</span><b>{d.actions.open}<em> open</em></b><small className={d.actions.overdue ? 'bad-t' : ''}>{d.actions.overdue} overdue ›</small></button>
          </div>
          <section className="ms-card sc-card">
            <div className="sc-card-h"><h3>By reform</h3><span className="muted small">Select a reform to see its indicators</span></div>
            <div className="table-wrap"><table className="ms-table sc-table">
              <thead><tr><th>Reform</th>{COLS.map((c) => <th key={c.key} className="r">{c.label}</th>)}<th className="r">With evidence</th><th className="r">Actions</th></tr></thead>
              <tbody>
                {d.reforms.map((r) => (
                  <Fragment key={r.code}>
                    <tr className={`click ${open === r.code ? 'open' : ''}`} onClick={() => setOpen(open === r.code ? null : r.code)}>
                      <td><button className="sc-name" aria-expanded={open === r.code} onClick={(e) => { e.stopPropagation(); setOpen(open === r.code ? null : r.code); }}><span className="ms-code">{r.code}</span> <b>{r.title}</b></button></td>
                      <Counts t={r.tally} />
                      <td className="r">{pct(r.evidence)}</td>
                      <td className="r">{r.actions.open ? <button className={`ms-link ${r.actions.overdue ? 'bad-t' : ''}`} onClick={(e) => { e.stopPropagation(); onActions({ reform: r.code, status: 'active' }); }}>{r.actions.open}{r.actions.overdue ? ` (${r.actions.overdue} late)` : ''}</button> : <span className="muted">0</span>}</td>
                    </tr>
                    {open === r.code && r.indicators.map((i) => (
                      <tr key={`${i.kind}${i.code}`} className="sc-ind">
                        <td><ICode i={i} cls="ms-code soft" /> {i.name} <span className="muted small">{i.kind === 'project' ? 'Project' : 'Work stretches'}</span></td>
                        <Counts t={i.tally} /><td /><td />
                      </tr>
                    ))}
                    {open === r.code && <tr className="sc-ind"><td colSpan={8}>{!r.indicators.length && <span className="muted small">No indicators in the master for this reform. </span>}<button className="ms-link" onClick={() => onReform(r.code)}>Open {r.code} on the Reforms page ›</button></td></tr>}
                  </Fragment>
                ))}
                <tr className="sc-total"><td><b>All reforms</b></td><Counts t={d.tally} /><td className="r">{pct(d.evidence)}</td><td className="r">{d.actions.open}</td></tr>
              </tbody>
            </table></div>
          </section>
        </>
      )}
    </div></div>
  );
}
