/** Verified compliances: every report with the Commissioner’s final approval (fully verified), with who signed off and how long it took. */
import { useEffect, useState } from 'react';
import { RESULT_SHORT, type ReformResult } from 'shared';
import { api } from '../api.ts';
import { ICode } from './Parts.tsx';
import { fmtDate } from './util.tsx';

interface Row { kind: 'project' | 'work'; id: number; code: string; show: string; was: string; name: string; reform: string; place: string; period: string; result: ReformResult; result_label: string; evidence: number; observation: boolean; submitted_at: string | null; reviewed_at: string | null; reviewed_by: string | null; days_to_verify: number }
interface Data { totals: { verified: number; complied: number; partial: number; not_complied: number; na: number; avg_days: number | null }; reports: Row[] }

export function VerifiedPage({ onOpenStretch }: { onOpenStretch: (code: string) => void }) {
  const [f, setF] = useState({ kind: '', result: '' });
  const [d, setD] = useState<Data | null>(null);
  useEffect(() => {
    const p = new URLSearchParams();
    if (f.kind) p.set('kind', f.kind);
    if (f.result) p.set('result', f.result);
    api<Data>(`/api/reforms/verified?${p}`).then(setD);
  }, [f]);
  const tile = (label: string, n: number | string, result: string, cls = '') => (
    <button className={`ca-tile ${cls} ${f.result === result ? 'on' : ''}`} onClick={() => setF({ ...f, result: f.result === result ? '' : result })}><span>{label}</span><b>{n}</b></button>
  );
  return (
    <div className="page"><div className="sc">
      <div className="sc-head">
        <div><span className="ms-kicker">Reports</span><h2>Verified compliances</h2><p className="muted small">Reports that have passed all four steps — PIU, PMU super check, PDMC approval and the Commissioner’s final approval — and so count as verified compliance.</p></div>
        <a className="ms-btn" href="/api/reports/verified-compliances.csv" download>⭳ Download (Excel CSV)</a>
      </div>
      {!d ? <p className="muted">Loading…</p> : (
        <>
          <div className="ca-tiles">
            {tile('Verified reports', d.totals.verified, '')}
            {tile('Complied', d.totals.complied, 'pass', 'ok')}
            {tile('Partially complied', d.totals.partial, 'partial', 'warn')}
            {tile('Not complied', d.totals.not_complied, 'fail', d.totals.not_complied ? 'bad' : '')}
            <div className="ca-tile"><span>Average days to verify</span><b>{d.totals.avg_days ?? '—'}</b></div>
          </div>
          <div className="ms-bar ca-filters">
            <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} aria-label="Reported for"><option value="">Project and work indicators</option><option value="project">Project indicators</option><option value="work">Work indicators (stretches)</option></select>
            <select value={f.result} onChange={(e) => setF({ ...f, result: e.target.value })} aria-label="Result"><option value="">Any result</option><option value="pass">Complied</option><option value="partial">Partially complied</option><option value="fail">Not complied</option><option value="na">Not applicable</option></select>
          </div>
          <section className="ms-card sc-card">
            <div className="sc-card-h"><h3>Verified reports</h3><span className="muted small">Newest first</span></div>
            {!d.reports.length ? <p className="ms-empty">Nothing verified yet. A report counts here once the Commissioner has given the final approval.</p> : (
              <div className="table-wrap"><table className="ms-table">
                <thead><tr><th>Indicator</th><th>Period / stretch</th><th>Verified result</th><th className="r">Evidence</th><th>Final approval by</th><th>Approved on</th><th className="r">Days to verify</th></tr></thead>
                <tbody>
                  {d.reports.map((r) => (
                    <tr key={`${r.kind}${r.id}`}>
                      <td><ICode i={r} cls="ms-code soft" /> <span className="small">{r.name}</span><div className="muted small">{r.reform} · {r.kind === 'project' ? 'Project' : 'Work stretch'}</div></td>
                      <td className="small">{r.kind === 'work' ? <button className="ms-link" onClick={() => onOpenStretch(r.place)}>{r.place}{r.period && `, ${r.period}`}</button> : (r.place || 'Once')}</td>
                      <td><span className={`rf-res ${r.result}`}>{RESULT_SHORT[r.result]}</span>{r.observation && <div className="small rf-obs">With observations</div>}</td>
                      <td className="r">{r.evidence}</td>
                      <td className="small">{r.reviewed_by ?? '—'}</td>
                      <td className="small" style={{ whiteSpace: 'nowrap' }}>{fmtDate(r.reviewed_at)}</td>
                      <td className="r">{r.days_to_verify}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </section>
        </>
      )}
    </div></div>
  );
}
