/** The PMU Officer's first page: what waits for them, what is late, where the reports are held up, and how the works stand. */
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { Icon } from '../ui.tsx';
import { countOf as count, greeting, TaskRows, type Task } from './MyTasks.tsx';

type Ages = Record<string, { n: number; oldest_days: number | null }>;
interface Dash { overall: { works: { count: number; km: number; pipe_laid_m: number; restored_m: number; manholes_planned: number; manholes_built: number }; issues: { open: number; overdue: number }; grievances: { open: number; overdue: number } } }
interface Data { pipe: { project: Ages; work: Ages } | null; toReport: number | null; dash: Dash['overall'] | null; actions: { open: number; late: number } | null; /** timed activities that are late, whoever does them */ timed: { late: number; longest: number } | null }
export type HomePage = 'verify' | 'timed' | 'issues' | 'grievances' | 'actions' | 'reforms' | 'wreports' | 'works' | 'dashboard';

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

export function PmuHome({ tasks, name, refresh, onGo, onPage }: { tasks: Task[]; name: string; refresh: number; onGo: (t: Task) => void; onPage: (p: HomePage) => void }) {
  const [d, setD] = useState<Data>({ pipe: null, toReport: null, dash: null, actions: null, timed: null });
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    const put = (x: Partial<Data>) => live && setD((o) => ({ ...o, ...x }));
    const bad = () => live && setFailed(true);
    setFailed(false);
    api<NonNullable<Data['pipe']>>('/api/reforms/pipeline').then((pipe) => put({ pipe })).catch(bad);
    api<{ reforms: { indicators: { status: string }[] }[] }>('/api/reforms').then((r) => put({ toReport: r.reforms.flatMap((x) => x.indicators).filter((i) => !['submitted', 'checked', 'approved', 'reviewed', 'returned'].includes(i.status)).length })).catch(bad);
    api<Dash>('/api/dashboard').then((x) => put({ dash: x.overall })).catch(bad);
    api<{ actions: { status: string; due_date: string }[] }>('/api/actions?status=active').then((r) => put({ actions: { open: r.actions.length, late: r.actions.filter((a) => a.due_date < today()).length } })).catch(bad);
    api<{ items: { late_days: number; state: string }[] }>('/api/timed').then((r) => { const l = r.items.filter((i) => i.late_days > 0 && (i.state === 'open' || i.state === 'returned')); put({ timed: { late: l.length, longest: Math.max(0, ...l.map((i) => i.late_days)) } }); }).catch(bad);
    return () => { live = false; };
  }, [refresh]);
  const wait = tasks.filter((t) => t.tone === 'wait'), bad = tasks.filter((t) => t.tone === 'bad'), due = tasks.filter((t) => t.tone === 'due');
  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const w = d.dash?.works;
  const pct = (a: number, b: number) => (b > 0 ? Math.min(100, Math.round((a / b) * 100)) : 0);
  const kpi = (label: string, n: number | null | undefined, sub: string, go: () => void, cls = '') => (
    <button className="hm-kpi" onClick={go}><span>{label}</span><b className={cls}>{n ?? '…'}</b><small>{sub}</small></button>
  );
  const steps: [string, string, string, boolean][] = [['returned', 'PIU', 'returned for correction', false], ['submitted', 'You (PMU)', 'super check', true], ['checked', 'PDMC', 'approval', false], ['approved', 'Commissioner', 'final approval', false]];
  const cell = (a: Ages | undefined, k: string) => {
    const x = a?.[k];
    return <td>{x ? <b className={x.n ? '' : 'muted'}>{x.n}</b> : '…'}{x && x.n > 0 && x.oldest_days !== null && <small className={x.oldest_days > 7 ? 'bad-t' : 'muted'}>{x.oldest_days === 0 ? 'since today' : `oldest ${x.oldest_days} day${x.oldest_days === 1 ? '' : 's'}`}</small>}</td>;
  };
  return (
    <div className="page dash today-page hm">
      <div className="dash-hero">
        <div className="dash-hero-text">
          <span className="dash-kicker">PMU home</span>
          <h2>{greeting()}, {name.replace(/^trial\s+/i, '')}</h2>
          <span className="dash-asof">{tasks.length ? `${count(wait)} to verify, ${count(bad)} late or returned.` : 'Nothing is waiting for you.'}</span>
        </div>
      </div>
      {failed && <p className="error">Some figures could not be loaded. Refresh the page to try again.</p>}
      <div className="hm-kpis">
        {kpi('To verify', count(wait), 'waiting for you', () => onPage('verify'), wait.length ? 'wait-t' : '')}
        {kpi('Late or returned', count(bad), d.timed ? `in your list, ${d.timed.late} timed activit${d.timed.late === 1 ? 'y' : 'ies'} late in all` : 'in your list', () => jump('hm-late'), bad.length ? 'bad-t' : '')}
        {kpi('Open issues', d.dash?.issues.open, d.dash ? `${d.dash.issues.overdue} past the due date` : '', () => onPage('issues'))}
        {kpi('Corrective actions', d.actions?.open, d.actions ? `${d.actions.late} past the due date` : '', () => onPage('actions'))}
        {kpi('Citizen grievances', d.dash?.grievances.open, d.dash ? `open, ${d.dash.grievances.overdue} past the due date` : '', () => onPage('grievances'))}
      </div>
      <div className="hm-cols">
        <div className="hm-col">
          <section className="dsec" id="hm-wait"><div className="dsec-head"><h3>Waiting for you</h3>{wait.length > 0 && <button className="ms-btn sm" onClick={() => onPage('verify')}>Verify them all</button>}</div>{wait.length ? <TaskRows list={wait} tone="wait" onGo={onGo} /> : <p className="muted small">Nothing to verify now.</p>}</section>
          <section className="dsec" id="hm-late"><div className="dsec-head"><h3>Late, returned or passed up to you</h3><button className="ms-btn sm" onClick={() => onPage('timed')}>Timed activities</button></div>{bad.length > 0 && <TaskRows list={bad} tone="bad" onGo={onGo} />}
            {!bad.length && <p className="muted small">Nothing late has been passed up to you.</p>}
            {!!d.timed?.late && !tasks.some((t) => t.link.type === 'timed' && t.tone === 'bad') && <TaskRows tone="due" onGo={() => onPage('timed')} list={[{ kind: 'timed', tone: 'due', title: `${d.timed.late} timed activit${d.timed.late === 1 ? 'y is' : 'ies are'} late on the project`, detail: `The longest by ${d.timed.longest} day${d.timed.longest === 1 ? '' : 's'}. See who has to act`, due: null, link: {} }]} />}</section>
          {due.length > 0 && <section className="dsec"><h3>Coming up</h3><TaskRows list={due} tone="due" onGo={onGo} /></section>}
        </div>
        <div className="hm-col">
          <section className="dsec">
            <div><h3>Where the reports are</h3><p className="dsec-sub">Reform reports, by who has them now</p></div>
            <table className="hm-pipe">
              <thead><tr><th>With</th><th><button className="ms-link" onClick={() => onPage('reforms')}>Project indicators</button></th><th><button className="ms-link" onClick={() => onPage('wreports')}>Work stretches</button></th></tr></thead>
              <tbody>
                <tr><th>PIU<small className="muted">not reported yet</small></th><td><b>{d.toReport ?? '…'}</b></td><td className="muted" title="Work stretches are reported stage by stage; see Work-indicator reports">—</td></tr>
                {steps.map(([k, who, what, me]) => <tr key={k} className={me ? 'me' : ''}><th>{who}<small className="muted">{what}</small></th>{cell(d.pipe?.project, k)}{cell(d.pipe?.work, k)}</tr>)}
              </tbody>
            </table>
          </section>
          <section className="dsec">
            <div className="dsec-head"><div><h3>How the works stand</h3><p className="dsec-sub">{w ? `${w.count} work stretch${w.count === 1 ? '' : 'es'}, ${w.km} km` : 'Loading…'}</p></div><button className="ms-btn sm" onClick={() => onPage('dashboard')}>Dashboard</button></div>
            {w && ([['Pipe laid', w.pipe_laid_m, w.km * 1000, 'm'], ['Road restored', w.restored_m, w.km * 1000, 'm'], ['Manholes built', w.manholes_built, w.manholes_planned, '']] as const).map(([l, a, b, u]) => (
              <div key={l} className="hm-bar"><span>{l}</span><i role="img" aria-label={`${pct(a, b)}%`}><em style={{ width: `${pct(a, b)}%` }} /></i><b>{pct(a, b)}%</b><small className="muted">{Math.round(a).toLocaleString('en-IN')} of {Math.round(b).toLocaleString('en-IN')}{u && ` ${u}`}</small></div>
            ))}
          </section>
        </div>
      </div>
      <p className="muted small hm-foot"><Icon name="info" size={14} /> Every page is in the menu on the side. Press Ctrl K to jump to a page, a work stretch or an issue.</p>
    </div>
  );
}
