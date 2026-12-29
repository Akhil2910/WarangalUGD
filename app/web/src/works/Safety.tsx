/**
 * Site → Safety checks: the weekly work-zone check of every work front that has something open, the PIU's night checks, and the
 * stretches being dug that no check covers. SafetyNote: what these records hold, shown on a work-indicator report.
 */
import { useEffect, useState } from 'react';
import { CHECK_GROUPS, CHECK_ITEMS, checkMissing, OPEN_TRENCH_LIMIT_M, PERMIT_TYPES, type Answer, type CheckData, type CheckPermit } from 'shared';
import { api } from '../api.ts';
import { FilesField } from './Fronts.tsx';
import { IssueDetail } from './IssuesPage.tsx';
import { Modal } from './Modal.tsx';
import { fmtDate, fmtTime, GpsBadge, useGps } from './util.tsx';

interface Small { id: number; front_id: number; night: boolean; week: string; checked_at: string; status: 'submitted' | 'returned' | 'confirmed'; by_name: string; faults: number; flags: string[] }
interface St { code: string; road_name: string; deep: boolean; length_m: number }
interface FrontRow {
  id: number; name: string; ward: number; admin_zone: string; paused: boolean; deep: boolean; since: string; stretches: St[]; state: Small['status'] | 'due' | 'next'; check: Small | null; returned: Small | null; missed: string[];
  can: { check: boolean; night: boolean; officer_only: boolean };
}
interface List { today: string; week: string; week_end: string; fronts: FrontRow[]; loose: { code: string; road_name: string; ward: number; since: string; deep: boolean }[]; nights: { zone: string; n: number; target: number }[]; checks: (Small & { front_name: string; ward: number })[] }
interface Detail {
  check: Small & { data: CheckData; front_name: string; ward: number; reason: string; decided_name: string | null; decided_at: string | null; stretches: string[]; distance_m: number | null; faults: { key: string; text: string; remark: string; stretch?: string }[] };
  issues: { code: string; title: string; status: string; fixed: boolean; voided: boolean }[]; stretches: St[]; events: { id: number; at: string; kind: string; note: string; by_name: string | null }[]; can: { decide: boolean; redo: boolean };
}
const CHIP: Record<string, [string, string]> = { due: ['due', 'Due this week'], next: ['none', 'First check next week'], submitted: ['wait', 'Sent, to be confirmed'], returned: ['bad', 'Returned'], confirmed: ['ok', 'Done this week'] };
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

function Choice<T extends string>({ label, value, opts, onPick }: { label: string; value?: T; opts: [T, string][]; onPick: (v: T) => void }) {
  return <div className="field" role="group" aria-label={label}><span>{label}</span><div className="fr-chips">{opts.map(([k, l]) => <button type="button" key={k} className={`chip ${value === k ? 'on' : ''}`} aria-pressed={value === k} onClick={() => onPick(k)}>{l}</button>)}</div></div>;
}
const YN: ['yes' | 'no', string][] = [['yes', 'Yes'], ['no', 'No']];

/** The form, for the weekly check and the night check. */
function CheckForm({ front, stretches, night, start, checkId, returned, onClose, onDone }: { front: { id: number; name: string }; stretches: St[]; night: boolean; start?: CheckData; checkId?: number; returned?: string; onClose: () => void; onDone: (raised: string[]) => void }) {
  const { gps, state } = useGps(true);
  const [d, setD] = useState<CheckData>(start ?? {});
  const [dirty, setDirty] = useState(false);
  const [ups, setUps] = useState(0);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [tried, setTried] = useState(false);
  const put = (fn: (o: CheckData) => CheckData) => { setDirty(true); setD(fn); };
  const set = (o: Partial<CheckData>) => put((x) => ({ ...x, ...o }));
  // an answer that follows from the questions above is filled in
  const answer = (o: CheckData, n: number, a?: Answer): CheckData => ({ ...o, answers: { ...o.answers, [n]: { ...o.answers?.[n], a } } });
  const follow = (o: CheckData, applies: boolean, ...items: number[]) => items.reduce((x, n) => (!applies ? answer(x, n, 'na') : x.answers?.[n]?.a === 'na' ? answer(x, n, undefined) : x), o);
  const num = (k: 'open_trench_m' | 'workers_seen' | 'without_ppe', label: string) => <label className="field">{label}<input type="number" inputMode="numeric" min={0} value={d[k] ?? ''} onChange={(e) => {
    const v = e.target.value === '' ? null : Math.max(0, k === 'open_trench_m' ? Number(e.target.value) : Math.round(Number(e.target.value)));
    put((o) => { const x = { ...o, [k]: v }; return k === 'workers_seen' && v !== null ? follow(x, v > 0, 16) : x; });
  }} /></label>;
  const miss = checkMissing(d, night), left = (s: string) => miss.filter((m) => m.section === s).length;
  const permit = (i: number, o: Partial<CheckPermit>) => put((x) => ({ ...x, permits: (x.permits ?? []).map((p, j) => (j === i ? { ...p, ...o } : p)) }));
  const send = async () => {
    setTried(true);
    if (miss.length) return;
    setBusy(true); setMsg('');
    try { onDone((await api<{ raised: string[] }>(`/api/safety/fronts/${front.id}/check`, { data: d, gps, night, ...(checkId ? { check_id: checkId } : {}) })).raised); } catch (e) { setMsg((e as Error).message); setBusy(false); }
  };
  const Sec = (key: string, title: string) => <h4>{title}<span className={`pchip ${left(key) ? 'due' : 'ok'}`}>{left(key) ? `${left(key)} to fill in` : 'Complete'}</span></h4>;
  return (
    <Modal title={`${night ? 'Night check' : 'Weekly safety check'}: ${front.name}`} size="large" onClose={() => { if (!dirty || confirm('Close without sending what you filled in? It is not kept.')) onClose(); }} footer={<>
      {msg && <p className="error grow">{msg}</p>}
      <button className="btn primary" disabled={busy || ups > 0} onClick={() => void send()}>{busy ? 'Sending…' : ups > 0 ? 'Uploading…' : night ? 'Send the night check' : 'Send to the Site Engineer'}</button></>}>
      <div className="ms-form fr-form">
        {returned && <div className="fr-returned"><b>Returned:</b> {returned}</div>}
        <p className="muted small">Fill this in at the site. Each “No” raises an issue that has to be put right at once.</p>
        <div className="row-btns"><GpsBadge state={state} gps={gps} />{state === 'none' && <span className="muted small">{night ? 'You can send it without a location; that is noted on the check.' : 'You can send it without a location, but the Site Engineer has to explain it.'}</span>}</div>
        <section className="fr-sec">{Sec('site', 'The site now')}
          {night && <Choice label="Has work stopped for the day?" value={d.work_stopped} opts={YN} onPick={(v) => set({ work_stopped: v })} />}
          <Choice label="Is a trench deeper than 1.2 m open (or a shallower one in fill, wet or black cotton soil)?" value={d.deep_open} opts={YN} onPick={(v) => put((o) => follow({ ...o, deep_open: v }, v === 'yes', 6, 17))} />
          <Choice label="Is anybody in a manhole, chamber, wet well or sump?" value={d.confined} opts={YN} onPick={(v) => put((o) => follow({ ...o, confined: v }, v === 'yes', 18))} />
          <Choice label="Is a tie-in into a live sewer going on?" value={d.tie_in} opts={YN} onPick={(v) => put((o) => (v === 'yes' ? follow({ ...o, tie_in: v, confined: 'yes' }, true, 18) : { ...o, tie_in: v, bypass_ok: undefined }))} />
          {d.tie_in === 'yes' && <Choice label="Is bypass pumping in place?" value={d.bypass_ok} opts={YN} onPick={(v) => set({ bypass_ok: v })} />}
          <div className="sf-nums">{num('open_trench_m', 'Trench open now (m)')}{num('workers_seen', 'Workers seen')}{num('without_ppe', 'Of these, without full protective gear')}</div>
          {(d.open_trench_m ?? 0) > OPEN_TRENCH_LIMIT_M && <label className="field">More than {OPEN_TRENCH_LIMIT_M} m is open: reference of the Engineer’s written approval<input value={d.approval_ref ?? ''} onChange={(e) => set({ approval_ref: e.target.value })} /><span className="muted small fr-hint">Without it, an issue is raised.</span></label>}
        </section>
        {CHECK_GROUPS.map((g) => <section key={g} className="fr-sec">{Sec(g, g)}
          {CHECK_ITEMS.filter((i) => i.group === g).map((i) => {
            const x = d.answers?.[i.no] ?? {}, opts: [Answer, string][] = [['yes', 'Yes'], ['no', 'No'], ...(i.na ? [['na', 'Not applicable'] as [Answer, string]] : [])];
            return <div key={i.no} className={`sf-item ${x.a === 'no' ? 'no' : ''}`}><div className="sf-q" role="group" aria-label={`Item ${i.no}`}><span><b>{i.no}.</b> {i.text}{i.na && <span className="muted small"> (Not applicable if {i.na}.)</span>}</span>
              <div className="fr-chips">{opts.map(([k, l]) => <button type="button" key={k} className={`chip ${x.a === k ? 'on' : ''} ${k}`} aria-pressed={x.a === k} onClick={() => put((o) => answer(o, i.no, k))}>{l}</button>)}</div></div>
              {x.a === 'no' && <div className="sf-no"><label className="field">What is wrong?<textarea rows={2} value={x.remark ?? ''} onChange={(e) => put((o) => ({ ...o, answers: { ...o.answers, [i.no]: { ...o.answers?.[i.no], remark: e.target.value } } }))} /></label>
                {stretches.length > 1 && <label className="field">On which work stretch?<select value={x.stretch ?? stretches[0].code} onChange={(e) => put((o) => ({ ...o, answers: { ...o.answers, [i.no]: { ...o.answers?.[i.no], stretch: e.target.value } } }))}>{stretches.map((s) => <option key={s.code} value={s.code}>{s.code} · {s.road_name}</option>)}</select></label>}</div>}</div>;
          })}</section>)}
        {(d.deep_open === 'yes' || d.confined === 'yes') && <section className="fr-sec">{Sec('permits', 'Permits seen at the spot')}
          {(d.permits ?? []).map((p, i) => <fieldset key={i} className="fr-row"><legend>Permit {i + 1}</legend>
            <Choice label="Kind" value={p.type as 'deep' | 'confined' | undefined} opts={Object.entries(PERMIT_TYPES) as ['deep' | 'confined', string][]} onPick={(v) => permit(i, { type: v })} />
            <label className="field">Permit number<input value={p.number ?? ''} onChange={(e) => permit(i, { number: e.target.value })} /></label><label className="field">Where<input value={p.location ?? ''} onChange={(e) => permit(i, { location: e.target.value })} /></label>
            <div className="field"><span>Photo of the permit</span><FilesField photo value={p.photos ?? []} gps={gps} onBusy={(n) => setUps((c) => c + n)} onChange={(add, drop) => put((x) => ({ ...x, permits: (x.permits ?? []).map((y, j) => (j === i ? { ...y, photos: [...(y.photos ?? []).filter((f) => f.id !== drop), ...add] } : y)) }))} /></div>
            <button type="button" className="link fr-del" onClick={() => set({ permits: (d.permits ?? []).filter((_, j) => j !== i) })}>Remove this permit</button></fieldset>)}
          <button type="button" className="ms-btn" onClick={() => set({ permits: [...(d.permits ?? []), { type: d.deep_open === 'yes' && !(d.permits ?? []).some((p) => p.type === 'deep') ? 'deep' : d.confined === 'yes' ? 'confined' : 'deep' }] })}>+ Add a permit</button></section>}
        <section className="fr-sec">{Sec('photos', 'Photos and note')}
          <div className="field"><span>At least 2 photos of the site</span><FilesField photo value={d.photos ?? []} gps={gps} onBusy={(n) => setUps((c) => c + n)} onChange={(add, drop) => put((o) => ({ ...o, photos: [...(o.photos ?? []).filter((f) => f.id !== drop), ...add] }))} /></div>
          <label className="field">Note (optional)<textarea rows={2} value={d.note ?? ''} onChange={(e) => set({ note: e.target.value })} /></label></section>
        {tried && miss.length > 0 && <div className="fr-miss" role="alert"><b>Still to fill in</b><ul>{miss.slice(0, 8).map((m, i) => <li key={i}>{m.text}</li>)}{miss.length > 8 && <li>and {miss.length - 8} more</li>}</ul></div>}
      </div>
    </Modal>
  );
}

function CheckDetail({ id, onClose, onChanged, onIssue }: { id: number; onClose: () => void; onChanged: () => void; onIssue: (code: string) => void }) {
  const [x, setX] = useState<Detail | null>(null);
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState('');
  const [redo, setRedo] = useState(false);
  const load = () => api<Detail>(`/api/safety/checks/${id}`).then(setX).catch((e) => setMsg((e as Error).message));
  useEffect(() => { void load(); }, [id]);
  if (!x) return <Modal title="Safety check" onClose={onClose}>{msg ? <p className="error">{msg}</p> : <p className="muted">Loading…</p>}</Modal>;
  const c = x.check, d = c.data;
  if (redo) return <CheckForm front={{ id: c.front_id, name: c.front_name }} stretches={x.stretches} night={false} start={d} checkId={c.id} returned={c.reason} onClose={() => setRedo(false)} onDone={() => { setRedo(false); void load(); onChanged(); }} />;
  const decide = async (decision: 'confirm' | 'return') => {
    setMsg('');
    try { await api(`/api/safety/checks/${id}/decide`, { decision, note }); setNote(''); await load(); onChanged(); } catch (e) { setMsg((e as Error).message); }
  };
  const list = (a: Answer) => CHECK_ITEMS.filter((i) => d.answers?.[i.no]?.a === a);
  const pics = [...(d.photos ?? []), ...(d.permits ?? []).flatMap((p) => p.photos ?? [])];
  return (
    <Modal title={`${c.night ? 'Night check' : 'Weekly safety check'}: ${c.front_name}`} size="large" onClose={onClose}>
      <div className="fr-det">
        <div className="fr-facts"><span className={`pchip ${c.night ? 'ok' : c.status === 'submitted' ? 'wait' : CHIP[c.status][0]}`}>{c.night ? 'Final' : c.status === 'submitted' ? 'To be confirmed' : c.status === 'returned' ? 'Returned' : 'Confirmed'}</span><span>Ward {c.ward}</span><span>{fmtTime(c.checked_at)} by {c.by_name}</span>{c.decided_name && <span>{c.status === 'returned' ? 'Returned' : 'Confirmed'} by {c.decided_name}, {fmtTime(c.decided_at)}</span>}</div>
        {c.status === 'returned' && <div className="fr-returned"><b>Returned:</b> {c.reason}</div>}
        {c.flags.length > 0 && <div className="fr-miss"><b>Look at this</b><ul>{c.flags.map((f) => <li key={f}>{f}</li>)}</ul>{c.status === 'confirmed' && c.reason && <p className="small">Explained: {c.reason}</p>}</div>}
        <section className="ms-card fr-block"><header><h4>Found wrong</h4><span className={`pchip ${c.faults.length ? 'bad' : 'ok'}`}>{c.faults.length || 'Nothing'}</span></header>
          {c.faults.map((f) => <p key={f.key}><b>{f.text}</b><br /><span className="small">{f.remark}{f.stretch && ` · ${f.stretch}`}</span></p>)}
          {x.issues.length > 0 && <><b className="small">Issues of this front from checks</b><div className="fr-lines sf-tight">{x.issues.map((i) => <button key={i.code} onClick={() => onIssue(i.code)}><span className="grow"><b>{i.code}</b> <span className="small">{i.title}</span></span><span className={`pchip ${i.voided ? 'none' : i.status === 'resolved' ? 'ok' : i.fixed ? 'wait' : 'bad'}`}>{i.voided ? 'Voided' : i.status === 'resolved' ? 'Closed' : i.fixed ? 'Fix to confirm' : 'Open'}</span></button>)}</div></>}</section>
        <section className="ms-card fr-block"><h4>The site at the time</h4><dl className="fr-dl">
          {([['Deep trench open', d.deep_open === 'yes' ? 'Yes' : 'No'], ['Somebody in a confined space', d.confined === 'yes' ? 'Yes' : 'No'], ['Tie-in into a live sewer', d.tie_in === 'yes' ? `Yes, bypass pumping ${d.bypass_ok === 'yes' ? 'in place' : 'not in place'}` : 'No'], ['Trench open', `${d.open_trench_m} m${d.approval_ref ? `, approval ${d.approval_ref}` : ''}`],
            ['Workers seen', `${d.workers_seen}, without full protective gear ${d.without_ppe}`], ['In order', list('yes').map((i) => i.no).join(', ') || '—'], ['Not applicable', list('na').map((i) => i.no).join(', ') || '—'], ['Work stretches open', c.stretches.join(', ')], ['Location', c.distance_m === null ? 'None' : `${c.distance_m} m from the front`], ['Note', d.note || '—']] as const).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          {(d.permits ?? []).map((p, i) => <div key={i}><dt>Permit seen</dt><dd>{PERMIT_TYPES[p.type as 'deep']} · {p.number} · {p.location}</dd></div>)}</dl>
          <span className="fr-files">{pics.map((p) => <a key={p.id} href={`/api/files/${p.id}`} target="_blank" rel="noreferrer"><img src={`/api/files/${p.id}`} alt={p.name} loading="lazy" /></a>)}</span></section>
        {x.can.decide && <div className="pc-form"><b>Confirm this check?</b><label className="field">Note ({c.flags.length ? 'needed: explain the point above' : 'needed to return it'})<textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <div className="row-btns"><button className="btn" onClick={() => void decide('return')}>Return</button><button className="btn primary" onClick={() => void decide('confirm')}>Confirm</button></div></div>}
        {x.can.redo && <div className="row-btns"><button className="btn primary" onClick={() => setRedo(true)}>Correct it and send again</button></div>}
        {msg && <p className="error">{msg}</p>}
        <details className="fr-hist"><summary>History</summary><ul>{x.events.map((e) => <li key={e.id}><b>{e.kind === 'submitted' ? 'Sent' : e.kind === 'returned' ? 'Returned' : 'Confirmed'}</b> · {fmtTime(e.at)} · {e.by_name}{e.note && <div>“{e.note}”</div>}</li>)}</ul></details>
      </div>
    </Modal>
  );
}

export interface SafetyFocus { check?: number; front?: number; view?: string; n: number }
export function SafetyPage({ focus, onStretch, onFronts, onChanged }: { focus?: SafetyFocus; onStretch: (code: string) => void; onFronts: () => void; onChanged: () => void }) {
  const [d, setD] = useState<List | null>(null);
  const [err, setErr] = useState('');
  const [tick, setTick] = useState(0);
  const [view, setView] = useState<'fronts' | 'checks' | 'loose'>(focus?.view === 'loose' ? 'loose' : 'fronts');
  const [only, setOnly] = useState<'all' | 'due' | 'missed'>('all');
  const [open, setOpen] = useState<number | null>(focus?.check ?? null);
  const [form, setForm] = useState<{ id: number; night: boolean } | null>(focus?.front ? { id: focus.front, night: false } : null);
  const [issue, setIssue] = useState<string | null>(null);
  const [done, setDone] = useState('');
  useEffect(() => { api<List>('/api/safety').then(setD).catch((e) => setErr((e as Error).message)); }, [tick]);
  if (err) return <div className="page"><p className="error">{err}</p></div>;
  if (!d) return <p className="muted" style={{ padding: 16 }}>Loading…</p>;
  const changed = () => { setTick((t) => t + 1); onChanged(); };
  const PICK = { all: d.fronts, due: d.fronts.filter((f) => f.state === 'due' || f.state === 'returned'), missed: d.fronts.filter((f) => f.missed.length) };
  const go = form && d.fronts.find((f) => f.id === form.id && (form.night ? f.can.night : f.can.check));
  return (
    <div className="page"><div className="sc">
      <div className="sc-head"><div><span className="ms-kicker">Site</span><h2>Safety checks</h2><p className="muted small">Every work front with something dug needs a check each week, from its first cut until the road is reopened. This week runs from {fmtDate(d.week)} to {fmtDate(d.week_end)}.</p></div></div>
      {done && <p className="ok" role="status">{done}</p>}
      <div className="sc-kpis counts">
        {([['all', 'Fronts to check', ''], ['due', 'Still due this week', 'due-t'], ['missed', 'With a missed week', 'bad-t']] as const).map(([k, l, c]) => <button key={k} aria-pressed={view === 'fronts' && only === k} className={`sc-kpi act ${view === 'fronts' && only === k ? 'tm-on' : ''}`} onClick={() => { setView('fronts'); setOnly(k); }}><span>{l}</span><b className={PICK[k].length ? c : ''}>{PICK[k].length}</b></button>)}
        <button aria-pressed={view === 'loose'} className={`sc-kpi act ${view === 'loose' ? 'tm-on' : ''}`} onClick={() => setView('loose')}><span>Dug, but no check covers it</span><b className={d.loose.length ? 'bad-t' : ''}>{d.loose.length}</b></button>
      </div>
      {d.nights.length > 0 && <p className="sf-nights"><b>Night checks by the PIU this month:</b> {d.nights.map((n) => <span key={n.zone} className={`pchip ${n.n >= n.target ? 'ok' : 'due'}`}>{n.zone || 'No zone'}: {n.n} of {n.target}</span>)}</p>}
      <div className="ms-seg fr-seg">{([['fronts', 'Work fronts'], ['checks', 'Checks made'], ['loose', 'Not covered']] as const).map(([k, l]) => <button key={k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{l}</button>)}</div>

      {view === 'fronts' && <div className="fr-list">{PICK[only].map((f) => <section key={f.id} className="ms-card fr-block sf-front">
        <span className="fr-top"><b>{f.name}</b><span className={`pchip ${CHIP[f.state][0]}`}>{CHIP[f.state][1]}</span>{f.deep && <span className="pchip bad">Deep trench open</span>}{f.paused && <span className="pchip none">Paused</span>}{f.missed.length > 0 && <span className="pchip bad">{plural(f.missed.length, 'week')} missed</span>}</span>
        <p className="muted small">Ward {f.ward} · {plural(f.stretches.length, 'open work stretch').replace('stretchs', 'stretches')}: {f.stretches.map((s) => s.code).join(', ')} · checked from {fmtDate(f.since)}{f.missed.length > 0 && ` · no check in the week of ${f.missed.slice(-3).map(fmtDate).join(', ')}`}</p>
        {f.deep && f.can.check && <p className="small">Look for the deep-trench permit at the spot.</p>}
        <div className="row-btns">{f.can.check && f.state !== 'returned' && <button className="ms-btn primary" onClick={() => setForm({ id: f.id, night: false })}>Do this week’s check</button>}
          {f.returned && <button className="ms-btn primary" onClick={() => setOpen(f.returned!.id)}>See why it was returned</button>}
          {f.check && f.check.status !== 'returned' && <button className="ms-btn" onClick={() => setOpen(f.check!.id)}>Open this week’s check</button>}
          {f.can.night && <button className="ms-btn" onClick={() => setForm({ id: f.id, night: true })}>Record a night check</button>}</div>
        {f.can.officer_only && <p className="muted small">The Contractor Safety Officer of this area makes the check.</p>}
      </section>)}{!PICK[only].length && <p className="muted">{d.fronts.length ? 'None.' : 'No work front has anything open now.'}</p>}</div>}

      {view === 'checks' && <section className="ms-card sc-card"><div className="sc-card-h"><h3>Checks made, last 4 months</h3></div><div className="fr-lines">
        {d.checks.map((c) => <button key={c.id} onClick={() => setOpen(c.id)}><span className="grow"><b>{c.front_name}</b> {c.night && <span className="pchip none">Night</span>}<span className="muted small fr-block-line">Ward {c.ward} · {fmtTime(c.checked_at)} · {c.by_name} · {c.faults ? `${c.faults} found wrong` : 'nothing found wrong'}</span></span><span className={`pchip ${c.night || c.status === 'confirmed' ? 'ok' : c.status === 'returned' ? 'bad' : 'wait'}`}>{c.night ? 'Final' : c.status === 'confirmed' ? 'Confirmed' : c.status === 'returned' ? 'Returned' : 'To be confirmed'}</span></button>)}
        {!d.checks.length && <p className="muted">None yet.</p>}</div></section>}

      {view === 'loose' && <section className="ms-card sc-card"><div className="sc-card-h"><h3>Being dug, but in no work front</h3><span className="grow" /><button className="ms-btn sm" onClick={onFronts}>Open “Before digging” ›</button></div>
        <p className="muted small sf-pad">The weekly check is made by work front, so no check covers these stretches. Put them in a work front.</p>
        <div className="fr-lines">{d.loose.map((s) => <button key={s.code} onClick={() => onStretch(s.code)}><span className="grow"><b>{s.code}</b> {s.road_name}<span className="muted small fr-block-line">Ward {s.ward} · open since {fmtDate(s.since)}</span></span>{s.deep && <span className="pchip bad">Deep trench</span>}</button>)}
          {!d.loose.length && <p className="muted">None. Every open stretch is in a work front.</p>}</div></section>}

      {go && <CheckForm key={`${go.id}|${form!.night}`} front={go} stretches={go.stretches} night={form!.night} onClose={() => setForm(null)} onDone={(r) => { setForm(null); setDone(`Sent.${r.length ? ` ${plural(r.length, 'issue')} raised: ${r.join(', ')}.` : ' Nothing was found wrong.'}`); changed(); }} />}
      {open !== null && !issue && <CheckDetail id={open} onClose={() => setOpen(null)} onChanged={changed} onIssue={setIssue} />}
      {issue && <IssueDetail code={issue} onClose={() => setIssue(null)} onChanged={changed} onOpenStretch={onStretch} />}
    </div></div>
  );
}

/** On a work-indicator report: what the safety checks, issues and incidents hold for this stretch in that month. */
export function SafetyNote({ code, show, month }: { code: string; show: string; month?: string }) {
  const [x, setX] = useState<string[] | null>(null);
  useEffect(() => { let live = true; setX(null); api<{ indicators: Record<string, string[]>; earlier: Record<string, string> }>(`/api/stretches/${code}/safety${month ? `?month=${month}` : ''}`).then((r) => { if (live) setX(r.indicators[show] ?? r.indicators[r.earlier[show]] ?? null); }).catch(() => {}); return () => { live = false; }; }, [code, show, month]);
  if (!x) return null;
  return <div className="of-sum"><p><b>From the safety checks, issues and incidents{month ? '' : ', this month'}</b></p><ul>{x.map((l) => <li key={l}>{l}</li>)}</ul><p className="muted small">For information. The result is still yours to decide.</p></div>;
}
