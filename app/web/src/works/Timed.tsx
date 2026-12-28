/**
 * Timed activities:
 * - TimedPage (Your work → Timed activities): what is late, due soon, waiting for a check or done, with who does it.
 * - TimedStrip: the clocks running on one work stretch (on its Work indicators tab).
 * - ActivitiesList (Masters → Activities): each activity, its time limit and the roles that do it, check it and are told.
 */
import { useEffect, useState } from 'react';
import { ACTIVITY_EVERY, ACTIVITY_KIND, STANDARD_STATUS, type Activity, type ActivityEvery, type ActivityKind, type StandardStatus, type TimedItem } from 'shared';
import { api } from '../api.ts';
import { Modal } from './Modal.tsx';
import { Icon } from '../ui.tsx';
import { fmtDate, fmtTime } from './util.tsx';

interface RoleOpt { key: string; label: string }
const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;
const names = (keys: string[], roles: RoleOpt[]) => keys.map((k) => roles.find((r) => r.key === k)?.label ?? k).join(', ');

function When({ i, today }: { i: TimedItem; today: string }) {
  if (i.state === 'open' || i.state === 'returned') {
    if (i.late_days) return <span className="pchip bad">{days(i.late_days)} late</span>;
    const left = Math.round((Date.parse(i.due_on) - Date.parse(today)) / 86400000);
    return <span className={`pchip ${i.soon ? 'due' : 'none'}`}>{left === 0 ? 'Due today' : `${days(left)} left`}</span>;
  }
  return <span className={`pchip ${i.late_days ? 'bad' : 'ok'}`}>{i.late_days ? `Done ${days(i.late_days)} late` : 'Done in time'}</span>;
}

// ======================= Your work → Timed activities =======================
type View = 'mine' | 'late' | 'soon' | 'running' | 'check' | 'done';
interface Data { today: string; roles: RoleOpt[]; totals: Record<'late' | 'soon' | 'running' | 'check' | 'in_time' | 'done_late' | 'unassigned', number>; items: TimedItem[] }
const running = (i: TimedItem) => i.state === 'open' || i.state === 'returned';
const PICK: Record<View, (i: TimedItem) => boolean> = {
  mine: (i) => i.mine, late: (i) => running(i) && i.late_days > 0, soon: (i) => i.soon, running, check: (i) => i.state === 'done', done: (i) => i.state === 'done' || i.state === 'closed',
};
export function TimedPage({ view: start, refresh, onStretch, onChanged, onMasters }: { view?: string; /** changes when a stretch card is opened or closed */ refresh?: string; onStretch: (code: string) => void; onChanged: () => void; onMasters: () => void }) {
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState('');
  const [tick, setTick] = useState(0);
  const [view, setView] = useState<View>(start && start in PICK ? (start as View) : 'running');
  const [act, setAct] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { api<Data>('/api/timed').then(setD).catch((e) => setErr((e as Error).message)); }, [tick, refresh]);
  if (err) return <div className="page"><p className="error">{err}</p></div>;
  if (!d) return <p className="muted" style={{ padding: 16 }}>Loading…</p>;
  const t = d.totals;
  const mine = d.items.filter((i) => i.mine).length;
  const cards: { v: View; n: number; label: string; sub?: string; cls?: string }[] = [
    { v: 'late', n: t.late, label: 'Late', cls: t.late ? 'bad-t' : '' }, { v: 'soon', n: t.soon, label: 'Due soon', cls: t.soon ? 'due-t' : '' }, { v: 'running', n: t.running, label: 'All running' },
    { v: 'check', n: t.check, label: 'Waiting for a check' }, { v: 'done', n: t.in_time + t.done_late, label: 'Done', sub: `${t.in_time} in time · ${t.done_late} late` }, { v: 'mine', n: mine, label: 'Mine to do or check' },
  ];
  const acts = [...new Map(d.items.map((i) => [i.code, i.name])).entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const rows = d.items.filter(PICK[view]).filter((i) => !act || i.code === act);
  const sel = d.items.find((i) => i.key === open);
  return (
    <div className="page"><div className="sc">
      <div className="sc-head"><div><span className="ms-kicker">Your work</span><h2>Timed activities</h2><p className="muted small">What has to be done by when. The clock on a work stretch starts and stops with its work stage; the others follow the calendar.</p></div>
        <button className="ms-btn" onClick={onMasters}><Icon name="admin" size={15} /> Activities and roles</button></div>
      {t.unassigned > 0 && <div className="ms-note"><Icon name="info" size={16} /><span><b>{t.unassigned} activit{t.unassigned === 1 ? 'y has' : 'ies have'} no role yet.</b> They are shown here, but nobody is reminded until a role is chosen in Masters → Activities.</span></div>}
      <div className="sc-kpis counts">
        {cards.map((c) => <button key={c.v} aria-pressed={view === c.v} className={`sc-kpi act ${view === c.v ? 'tm-on' : ''}`} onClick={() => setView(c.v)}><span>{c.label}</span><b className={c.cls}>{c.n}</b>{c.sub && <small>{c.sub}</small>}</button>)}
      </div>
      <section className="ms-card sc-card">
        <div className="sc-card-h"><h3>{cards.find((c) => c.v === view)!.label}</h3><span className="grow" />
          <select aria-label="Activity" value={act} onChange={(e) => setAct(e.target.value)}><option value="">All activities</option>{acts.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></div>
        <div className="table-wrap"><table className="ms-table">
          <thead><tr><th>Activity</th><th>For</th><th>Due</th><th>Where it stands</th><th>Done by</th><th /></tr></thead>
          <tbody>
            {rows.map((i) => (
              <tr key={i.key}>
                <td><b>{i.name}</b>{i.trunk && <span className="ms-chip">Trunk sewer</span>}</td>
                <td>{i.stretch_code ? <><button className="ms-link" onClick={() => onStretch(i.stretch_code)}>{i.stretch_code}</button><div className="muted small">{i.road_name} · Ward {i.ward}</div></> : i.period_label}</td>
                <td className="tm-day">{fmtDate(i.due_on)}{i.started_on && <div className="muted small">from {fmtDate(i.started_on)}</div>}</td>
                <td><When i={i} today={d.today} />{i.state === 'returned' && <span className="pchip bad">Returned</span>}{i.state === 'done' && <span className="pchip wait">To be checked</span>}</td>
                <td className="small">{i.done_on ? <>{i.done_by_name ?? '—'}<div className="muted">{fmtDate(i.done_on)}</div></> : i.assigned ? names(i.done_roles, d.roles) : <span className="muted">Role not assigned</span>}</td>
                <td className="r">{i.can_done || i.can_check ? <button className="ms-btn sm primary" onClick={() => setOpen(i.key)}>{i.can_check ? 'Check' : 'Mark done'}</button> : i.mine && i.stretch_code ? <button className="ms-btn sm" onClick={() => onStretch(i.stretch_code)}>Record the stage</button> : i.history.length ? <button className="ms-btn sm" onClick={() => setOpen(i.key)}>History</button> : null}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={6} className="muted">Nothing here.</td></tr>}
          </tbody>
        </table></div>
      </section>
      {sel && <ItemModal i={sel} today={d.today} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); setTick((x) => x + 1); onChanged(); }} />}
    </div></div>
  );
}

const STEP: Record<string, string> = { done: 'Done', checked: 'Checked and accepted', returned: 'Returned' };
function ItemModal({ i, today, onClose, onSaved }: { i: TimedItem; today: string; onClose: () => void; onSaved: () => void }) {
  const [note, setNote] = useState('');
  const [on, setOn] = useState(today);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const send = async (url: string, body: unknown) => { setBusy(true); setMsg(''); try { await api(url, body); onSaved(); } catch (e) { setMsg((e as Error).message); setBusy(false); } };
  return (
    <Modal title={`${i.name} · ${i.stretch_code || i.period_label}`} onClose={onClose}>
      <div className="rf-det">
        <p>Due {fmtDate(i.due_on)} <When i={i} today={today} /></p>
        {i.history.length > 0 && <ul className="d11-vals">{i.history.map((h, k) => <li key={k}><b>{STEP[h.step] ?? h.step}</b> · {h.by} · {fmtTime(h.at)}{h.note && <div className="muted small">{h.note}</div>}</li>)}</ul>}
        {i.can_done && (
          <div className="pc-form">
            <label className="field">Done on<input type="date" max={today} value={on} onChange={(e) => setOn(e.target.value)} /></label>
            <label className="field">Note (optional)<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
            <div className="row-btns"><button className="btn primary" disabled={busy || !on} onClick={() => send('/api/timed/done', { activity_id: i.activity_id, period: i.period, stretch_code: i.stretch_code, done_on: on, note })}>Mark done</button></div>
          </div>
        )}
        {i.can_check && (
          <div className="pc-form">
            <label className="field">Note (needed to return it)<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
            <div className="row-btns"><button className="btn" disabled={busy || !note.trim()} onClick={() => send(`/api/timed/${i.id}/check`, { decision: 'return', note })}>Return</button><button className="btn primary" disabled={busy} onClick={() => send(`/api/timed/${i.id}/check`, { decision: 'accept', note })}>Accept</button></div>
          </div>
        )}
        {msg && <p className="error">{msg}</p>}
      </div>
    </Modal>
  );
}

/** The clocks running on one work stretch. */
export function TimedStrip({ items, today }: { items: TimedItem[]; today: string }) {
  if (!items.length) return null;
  return (
    <ul className="tm-strip">
      {items.map((i) => <li key={i.key}><b>{i.name}</b> <span className="muted small">by {fmtDate(i.due_on)}{i.trunk ? ' (trunk sewer)' : ''}</span> <When i={i} today={today} />{i.state === 'returned' && <span className="pchip bad">Returned</span>}{i.state === 'done' && <span className="pchip wait">To be checked</span>}</li>)}
    </ul>
  );
}

// ======================= Masters → Activities =======================
interface Std { code: string; standard: string; value: string; status: StandardStatus }
interface MData { activities: Activity[]; roles: RoleOpt[]; stages: { no: number; label: string; throughout: boolean }[]; standards: Std[]; can_edit: boolean }
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ord = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
const starts = (a: Activity, d: MData) => {
  const st = (n: number | null) => d.stages.find((s) => s.no === n)?.label ?? `stage ${n}`;
  if (a.kind === 'stage') return `From “${st(a.start_stage)}” to “${st(a.end_stage)}”`;
  if (a.kind === 'calendar') return ACTIVITY_EVERY[a.every!];
  return a.starts_text;
};
const allowedText = (a: Activity) => {
  if (a.kind === 'stage') return `${days(a.days!)}${a.trunk_days !== null ? `; ${a.trunk_days} on trunk sewers` : ''}`;
  if (a.kind !== 'calendar') return a.limit_text;
  if (a.every === 'year') return `By ${a.due_day} ${MONTHS[a.due_month! - 1]}`;
  return a.every === 'month' ? `By the ${ord(a.due_day!)} of the next month` : `Within ${days(a.due_day!)} of its end`;
};
export function ActivitiesList({ onChanged }: { onChanged: () => void }) {
  const [d, setD] = useState<MData | null>(null);
  const [err, setErr] = useState('');
  const [tick, setTick] = useState(0);
  const [edit, setEdit] = useState<Activity | 'new' | null>(null);
  useEffect(() => { api<MData>('/api/masters/activities').then(setD).catch((e) => setErr((e as Error).message)); }, [tick]);
  if (err) return <p className="error">{err}</p>;
  if (!d) return <p className="muted">Loading…</p>;
  const live = d.activities.filter((a) => a.active && (a.kind === 'stage' || a.kind === 'calendar'));
  const no = live.filter((a) => !a.done_roles.length).length;
  const who = (keys: string[], draft: string) => (keys.length ? <b>{names(keys, d.roles)}</b> : <><span className="ms-chip warn">Not assigned</span>{draft && <div className="muted small">Draft 11: {draft}</div>}</>);
  return (
    <>
      <div className="ms-note"><Icon name="info" size={16} /><span>Choose who does each activity, who checks it, and who is told when it is late. Until a role is chosen, the activity is listed but <b>nobody is reminded</b>. The roles here are those in Admin → Roles and permissions.</span></div>
      <div className="ms-bar"><span className="ms-chip">{live.length} with a clock</span>{no > 0 ? <span className="ms-chip warn">{no} without a role</span> : <span className="ms-chip ok"><i />All have a role</span>}<span className="grow" />{d.can_edit && <button className="ms-btn primary" onClick={() => setEdit('new')}>+ Add activity</button>}</div>
      {(Object.keys(ACTIVITY_KIND) as ActivityKind[]).map((k) => {
        const rows = d.activities.filter((a) => a.kind === k);
        if (!rows.length) return null;
        return (
          <section key={k}>
            <h4 className="ms-sec">{ACTIVITY_KIND[k]} <span>{k === 'stage' ? 'the clock starts and stops with the work stage' : k === 'calendar' ? 'comes round by itself' : k === 'later' ? 'no clock yet' : 'no clock here; shown so the list is complete'}</span></h4>
            <div className="ms-card"><div className="table-wrap"><table className="ms-table tm-acts">
              <thead><tr><th>Activity</th><th>Clock starts</th><th>Time allowed</th><th>Done by</th><th>Checked by</th><th>{k === 'later' ? 'Waits for' : k === 'elsewhere' ? 'Page' : 'If late, tell'}</th>{d.can_edit && <th />}</tr></thead>
              <tbody>
                {rows.map((a) => {
                  const std = d.standards.find((s) => s.code === a.standard);
                  return (
                    <tr key={a.id} className={a.active ? '' : 'off'}>
                      <td><span className="ms-code soft">{a.code}</span> <b>{a.name}</b>{!a.active && <span className="ms-chip bad">Switched off</span>}{a.kind === 'stage' && a.starts_text && <div className="muted small">{a.starts_text}</div>}</td>
                      <td className="small">{starts(a, d)}</td>
                      <td>{allowedText(a)}{a.standard && <div className="muted small" title={std?.value}>{a.standard}{std ? ` · ${STANDARD_STATUS[std.status]}` : ''}</div>}</td>
                      <td>{who(a.done_roles, a.draft_who)}</td>
                      <td>{a.check_roles.length ? <b>{names(a.check_roles, d.roles)}</b> : <span className="muted small">{a.draft_check ? `Draft 11: ${a.draft_check}` : 'No check'}</span>}</td>
                      <td className="small">{k === 'later' || k === 'elsewhere' ? a.waits : <>{a.late1_roles.length > 0 && <div>{names(a.late1_roles, d.roles)}, after {days(a.late1_days)}</div>}{a.late2_roles.length > 0 && <div>{names(a.late2_roles, d.roles)}, after {days(a.late2_days)}</div>}{!a.late1_roles.length && !a.late2_roles.length && <span className="muted">Nobody yet</span>}</>}</td>
                      {d.can_edit && <td><button className="ms-btn sm" onClick={() => setEdit(a)}>Edit</button></td>}
                    </tr>
                  );
                })}
              </tbody>
            </table></div></div>
          </section>
        );
      })}
      {edit && <ActivityForm a={edit === 'new' ? null : edit} d={d} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setTick((t) => t + 1); onChanged(); }} />}
    </>
  );
}

function RolePick({ label, value, roles, onToggle }: { label: string; value: string[]; roles: RoleOpt[]; onToggle: (key: string) => void }) {
  return (
    <div className="field" role="group" aria-label={label}><span>{label}</span>
      <div className="tm-roles">{roles.map((r) => <button key={r.key} type="button" aria-pressed={value.includes(r.key)} className={`chip ${value.includes(r.key) ? 'on' : ''}`} onClick={() => onToggle(r.key)}>{r.label}</button>)}</div>
    </div>
  );
}

function ActivityForm({ a, d, onClose, onSaved }: { a: Activity | null; d: MData; onClose: () => void; onSaved: () => void }) {
  // a role switched off since it was chosen drops out here
  const known = (keys?: string[]) => (keys ?? []).filter((k) => d.roles.some((r) => r.key === k));
  const s = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(v));
  const regular = d.stages.filter((x) => !x.throughout);
  const [f, setF] = useState({
    code: a?.code ?? '', name: a?.name ?? '', kind: a?.kind ?? ('calendar' as ActivityKind), start_stage: s(a?.start_stage ?? regular[0]?.no), end_stage: s(a?.end_stage ?? regular[1]?.no), days: s(a?.days), trunk_days: s(a?.trunk_days),
    every: a?.every ?? ('month' as ActivityEvery), due_day: s(a?.due_day), due_month: s(a?.due_month ?? 4), standard: a?.standard ?? '', done_roles: known(a?.done_roles), check_roles: known(a?.check_roles), late1_roles: known(a?.late1_roles), late1_days: s(a?.late1_days ?? 7),
    late2_roles: known(a?.late2_roles), late2_days: s(a?.late2_days ?? 15), remind_days: s(a?.remind_days ?? 3), active: a?.active ?? true,
  });
  const toggle = (k: 'done_roles' | 'check_roles' | 'late1_roles' | 'late2_roles') => (r: string) => setF((x) => ({ ...x, [k]: x[k].includes(r) ? x[k].filter((y) => y !== r) : [...x[k], r] }));
  const [msg, setMsg] = useState('');
  const n = (v: string) => (v.trim() === '' ? null : Number(v));
  const clock = f.kind === 'stage' || f.kind === 'calendar';
  const save = async () => {
    setMsg('');
    try {
      await api('/api/masters/activities', { ...f, id: a?.id, code: f.code.trim().toUpperCase(), start_stage: n(f.start_stage), end_stage: n(f.end_stage), days: n(f.days), trunk_days: n(f.trunk_days), due_day: n(f.due_day), due_month: n(f.due_month),
        every: f.kind === 'calendar' ? f.every : null, late1_days: n(f.late1_days) ?? 7, late2_days: n(f.late2_days) ?? 15, remind_days: n(f.remind_days) ?? 3 });
      onSaved();
    } catch (e) { setMsg((e as Error).message); }
  };
  const num = (k: 'days' | 'trunk_days' | 'due_day' | 'late1_days' | 'late2_days' | 'remind_days', label: string) => <label className="field">{label}<input type="number" min={0} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>;
  const std = d.standards.find((x) => x.code === f.standard);
  return (
    <Modal size="large" title={a ? `${a.code} · ${a.name}` : 'Add an activity'} onClose={onClose} footer={<>{msg && <span className="error">{msg}</span>}<span className="grow" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save</button></>}>
      <div className="ms-form">
        <div className="ms-row2">
          <label className="field">Code<input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="T-03" /></label>
          <label className="field">Kind<select value={f.kind} disabled={!!a} onChange={(e) => setF({ ...f, kind: e.target.value as ActivityKind })}>{(Object.keys(ACTIVITY_KIND) as ActivityKind[]).filter((k) => a || k === 'stage' || k === 'calendar').map((k) => <option key={k} value={k}>{ACTIVITY_KIND[k]}</option>)}</select></label>
        </div>
        <label className="field">Activity<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        {f.kind === 'stage' && <>
          <div className="ms-row2">
            {(['start_stage', 'end_stage'] as const).map((k) => <label key={k} className="field">{k === 'start_stage' ? 'Clock starts when the stretch reaches' : 'Clock stops when it reaches'}<select value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })}>{regular.map((x) => <option key={x.no} value={x.no}>{x.no} · {x.label}</option>)}</select></label>)}
          </div>
          <div className="ms-row2">{num('days', 'Days allowed')}{num('trunk_days', 'Days on trunk sewers (empty: the same)')}</div>
        </>}
        {f.kind === 'calendar' && (
          <div className="ms-row3">
            <label className="field">How often<select value={f.every} onChange={(e) => setF({ ...f, every: e.target.value as ActivityEvery })}>{(Object.keys(ACTIVITY_EVERY) as ActivityEvery[]).map((k) => <option key={k} value={k}>{ACTIVITY_EVERY[k]}</option>)}</select></label>
            {num('due_day', f.every === 'year' ? 'Day' : f.every === 'month' ? 'By which day of the next month' : 'Days after it ends')}
            {f.every === 'year' && <label className="field">Month<select value={f.due_month} onChange={(e) => setF({ ...f, due_month: e.target.value })}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></label>}
          </div>
        )}
        <label className="field">Service standard<select value={f.standard} onChange={(e) => setF({ ...f, standard: e.target.value })}><option value="">None</option>{d.standards.map((x) => <option key={x.code} value={x.code}>{x.code} · {x.standard}</option>)}</select></label>
        {std && <p className="muted small">{std.code} ({STANDARD_STATUS[std.status]}): {std.value}{f.kind === 'stage' ? '. If this changes, change the days above too.' : ''}</p>}
        {a?.draft_who && <p className="muted small">Draft 11 names: {a.draft_who}{a.draft_check ? `; checked by ${a.draft_check}` : ''}.</p>}
        <RolePick label="Done by" value={f.done_roles} roles={d.roles} onToggle={toggle('done_roles')} />
        <RolePick label="Checked by (none: no check)" value={f.check_roles} roles={d.roles} onToggle={toggle('check_roles')} />
        {clock && <>
          <RolePick label="If late, first tell" value={f.late1_roles} roles={d.roles} onToggle={toggle('late1_roles')} />
          <RolePick label="If still late, then tell" value={f.late2_roles} roles={d.roles} onToggle={toggle('late2_roles')} />
          <div className="ms-row3">{num('late1_days', 'First tell after (days late)')}{num('late2_days', 'Then tell after (days late)')}{num('remind_days', 'Remind before (days)')}</div>
        </>}
        <label className="ms-check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> In use (switch off instead of deleting)</label>
      </div>
    </Modal>
  );
}
