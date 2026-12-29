/**
 * Site → Before digging: work fronts with their baseline survey, ward utility clearance and pre-start card, the designated
 * waste sites, and the stretches dug without an approved card. The forms are described once (fields below) and used both to
 * fill in and to read. What is still missing comes from the same rules as on the server.
 */
import { useEffect, useState, type ReactNode } from 'react';
import {
  baselineMissing, BASELINE_SECTIONS, BUFFER, busyRoad, cardMissing, CARD_SECTIONS, CARD_UNUSED_DAYS, clearanceMissing, CONDITIONS, deepOnes, DRAINS, indiaDate, needsMonsoon, NOTICE_LANGUAGES, NOTICE_METHODS,
  OWNERS, RECORD_LABEL, recordStatusLabel, ROAD_CLASS, ROAD_OWNER, SURFACES, TMP_TYPE, TREES, UTILITIES_SEEN, YES_NO, YES_NO_NA,
  type BaselineData, type CardCtx, type CardData, type Choice, type ClearanceData, type FrontFile, type FrontRecordKind, type FrontRecordStatus, type FrontStretch, type Missing, type PhotoPlaces,
} from 'shared';
import { api } from '../api.ts';
import { Icon } from '../ui.tsx';
import { Modal } from './Modal.tsx';
import { fmtDate, fmtTime, GpsBadge, uploadFile, useGps, type Gps } from './util.tsx';

type Data = BaselineData & CardData & ClearanceData;
type Any = Record<string, unknown>;
interface FStretch { code: string; road_name: string; length_m: number; max_depth_m: number | null; work_stage: number }
interface Front {
  id: number; name: string; package_id: number; package_name: string; ward: number; planned_start: string; status: 'planned' | 'paused' | 'cancelled'; ask: { to: string; reason: string } | null; note: string; length_m: number; stretches: FStretch[];
  baseline: { now: boolean; gaps: boolean; open: FrontRecordStatus | null }; clearance: FrontRecordStatus | null;
  card: { now: boolean; expired: boolean; open: FrontRecordStatus | null; valid_until: string | null; used: string | null };
  can: Record<'edit' | 'baseline' | 'card' | 'card_submit' | 'baseline_decide' | 'card_decide' | 'ask' | 'ask_decide', boolean>;
}
interface Rec { id: number; kind: FrontRecordKind; version: number; status: FrontRecordStatus; data: Data; gps: Gps | null; reason: string; missing?: Missing[]; created_name: string; submitted_name: string | null; submitted_at: string | null; decided_name: string | null; decided_at: string | null; updated_at: string }
interface Clearance extends Rec { ward: number; package_id: number; package_name: string; can: { save: boolean; decide: boolean } }
interface Site { id: number; name: string; location: string; approval_ref: string; active: boolean }
interface List {
  today: string; packages: { id: number; code: string; name: string }[]; sites: Site[]; wards: number[]; fronts: Front[]; clearances: Clearance[];
  uncarded: { code: string; day: string; by_name: string | null; road_name: string; ward: number; front_id: number | null; front_name: string | null; later: boolean }[]; can: { create: boolean; clearance: boolean; sites: boolean };
}
interface Detail { front: Front; ctx: CardCtx & { stretches: FrontStretch[]; photos: PhotoPlaces }; records: Rec[]; clearance: Rec | null; events: { id: number; kind: string; note: string; at: string; by_name: string; record_kind: FrontRecordKind | null; version: number | null }[] }

// ---------- the forms ----------
interface Env { stretches: FrontStretch[]; sites: Site[] }
interface Field {
  k: string; label: string; type: 'one' | 'many' | 'text' | 'area' | 'date' | 'moment' | 'time' | 'count' | 'metres' | 'photos' | 'files' | 'rows' | 'sites' | 'stretches';
  opts?: Choice; hint?: string; show?: (d: Data, e: Env) => boolean; of?: Field[]; add?: string; section: string;
}
const f = (section: string, k: string, label: string, type: Field['type'], more: Partial<Field> = {}): Field => ({ section, k, label, type, ...more });
const deep = (_: Data, e: Env) => deepOnes(e.stretches).length > 0;
const FIELDS: Record<FrontRecordKind, { sections: Choice; fields: Field[] }> = {
  baseline: { sections: BASELINE_SECTIONS, fields: [
    f('survey', 'surveyed_on', 'Date of the survey', 'date'),
    f('roads', 'roads', 'Road', 'rows', { add: 'Add a road', of: [
      f('', 'name', 'Name of the road', 'text'), f('', 'stretches', 'Work stretches on it', 'stretches'), f('', 'surface', 'Surface now', 'one', { opts: SURFACES }), f('', 'width_m', 'Width of the road (m)', 'metres'),
      f('', 'condition', 'Condition', 'one', { opts: CONDITIONS }), f('', 'photos', 'Photos of the road', 'photos', { hint: 'Taken at the road, with location on.' })] }),
    f('around', 'drains', 'Drains', 'one', { opts: DRAINS }), f('around', 'culvert_count', 'Culverts', 'count'), f('around', 'tree_count', 'Trees', 'count', { hint: 'If any, the pre-start card asks for the permission.' }),
    f('around', 'utilities_seen', 'Utilities seen', 'many', { opts: UTILITIES_SEEN }), f('around', 'video', 'Video stills or drawings (optional)', 'files'),
    f('buildings', 'buildings_surveyed', 'Were the buildings along the road surveyed?', 'one', { opts: YES_NO_NA, hint: 'Needed where the trench is deeper than 1.2 m.' }),
    f('buildings', 'building_cracks', 'Cracks seen in the buildings', 'area', { show: (d, e) => deep(d, e) || d.buildings_surveyed === 'yes', hint: 'Write “none seen” if there are none.' }),
    f('buildings', 'building_photos', 'Photos of the buildings', 'photos', { show: (d, e) => deep(d, e) || d.buildings_surveyed === 'yes' }), f('buildings', 'note', 'Note (optional)', 'area')] },
  clearance: { sections: { survey: 'The joint survey', nocs: 'No-objection letters (NOC)' }, fields: [
    f('survey', 'survey_on', 'Date of the joint survey', 'date'), f('survey', 'participants', 'Utility owners who took part', 'many', { opts: OWNERS }), f('survey', 'map_files', 'Maps of the utilities (optional)', 'files'), f('survey', 'note', 'Note (optional)', 'area'),
    f('nocs', 'nocs', 'NOC', 'rows', { add: 'Add a NOC', of: [f('', 'owner', 'Owner', 'one', { opts: OWNERS }), f('', 'ref', 'Reference number', 'text'), f('', 'date', 'Date', 'date'), f('', 'conditions', 'Conditions (if any)', 'area'), f('', 'files', 'The letter', 'files')] })] },
  card: { sections: CARD_SECTIONS, fields: [
    f('start', 'start_time', 'Work starts on the first day at', 'time', { hint: 'The 48 hours of the notices are counted up to this time.' }), f('start', 'road_class', 'Kind of road', 'one', { opts: ROAD_CLASS }), f('start', 'road_owner', 'Who owns the road?', 'one', { opts: ROAD_OWNER }),
    f('start', 'flood_prone', 'Does the place flood in the monsoon?', 'one', { opts: YES_NO }),
    f('traffic', 'tmp_type', 'Traffic management plan', 'one', { opts: TMP_TYPE }), f('traffic', 'tmp_files', 'The plan for this site', 'files', { show: (d) => d.tmp_type === 'specific' }),
    f('traffic', 'police_ref', 'Traffic police permission: reference', 'text', { show: busyRoad }), f('traffic', 'police_date', 'Date of the police permission', 'date', { show: busyRoad }), f('traffic', 'police_files', 'The police permission', 'files', { show: busyRoad }), f('traffic', 'diversion_route', 'Diversion route', 'area', { show: busyRoad }),
    f('traffic', 'owner_ref', 'Road owner’s permission: reference', 'text', { show: (d) => d.road_owner === 'other' }), f('traffic', 'owner_date', 'Date of the owner’s permission', 'date', { show: (d) => d.road_owner === 'other' }), f('traffic', 'owner_files', 'The owner’s permission', 'files', { show: (d) => d.road_owner === 'other' }),
    f('utilities', 'crossings', 'Utility crossings marked on the road', 'count'), f('utilities', 'trial_pits_count', 'Trial pits dug', 'count'), f('utilities', 'trial_photos', 'Photos of the trial pits', 'photos', { hint: 'At least one for each marked crossing.' }), f('utilities', 'utility_notice_at', 'Utility owners were told on', 'moment', { hint: 'At least 48 hours before work starts.' }),
    f('utilities', 'utilities_marked', 'Utilities marked on the road', 'one', { opts: YES_NO_NA }), f('utilities', 'trees_marked', 'Trees to be protected are marked', 'one', { opts: YES_NO_NA }), f('utilities', 'overhead_marked', 'Zone under overhead lines is marked', 'one', { opts: YES_NO_NA }),
    f('utilities', 'shifting_needed', 'Does a utility have to be shifted?', 'one', { opts: YES_NO }), f('utilities', 'shifting_done', 'Is the shifting done?', 'one', { opts: YES_NO, show: (d) => d.shifting_needed === 'yes' }),
    f('notice', 'notice_at', 'Residents were told on', 'moment', { hint: 'At least 48 hours before work starts.' }), f('notice', 'notice_methods', 'How', 'many', { opts: NOTICE_METHODS }), f('notice', 'notice_languages', 'Languages', 'many', { opts: NOTICE_LANGUAGES, hint: 'Telugu and English are needed; Urdu where it is spoken.' }),
    f('notice', 'notice_photos', 'Photo of the notice', 'photos'), f('notice', 'board_photos', 'Photo of the information board', 'photos'), f('notice', 'shops_count', 'Shops and vendors affected', 'count'), f('notice', 'shops_arrangement', 'What is arranged for them', 'area', { show: (d) => (d.shops_count ?? 0) > 0 }),
    f('trees', 'trees_status', 'Trees', 'one', { opts: TREES }), f('trees', 'trees_ref', 'Tree permission: reference', 'text', { show: (d) => d.trees_status === 'permission' }), f('trees', 'site_ids', 'Where the surplus soil and debris goes', 'sites'),
    f('trees', 'buffer_status', 'Heritage or lake buffer', 'one', { opts: BUFFER }), f('trees', 'buffer_ref', 'Buffer permission: reference', 'text', { show: (d) => d.buffer_status === 'permission' }),
    f('access', 'facilities', 'Is there a hospital, school, fire station or the like on the road?', 'one', { opts: YES_NO }), f('access', 'facilities_list', 'Which ones', 'area', { show: (d) => d.facilities === 'yes' }), f('access', 'access_plan', 'How people and ambulances reach them', 'area', { show: (d) => d.facilities === 'yes' }), f('access', 'note', 'Note (optional)', 'area')] },
};

const metres = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(2)} km` : `${Math.round(n)} m`);

export function FilesField({ value, onChange, photo, gps, onBusy }: { value: FrontFile[]; onChange: (add: FrontFile[], drop?: string) => void; photo: boolean; gps: Gps | null; onBusy: (n: number) => void }) {
  const [pend, setPend] = useState<{ name: string; error?: string }[]>([]);
  const add = async (list: File[]) => {
    for (const file of list) {
      const img = file.type.startsWith('image/');
      if (!img && (photo || file.type !== 'application/pdf')) { setPend((x) => [...x, { name: file.name, error: photo ? 'Only photos can be added here.' : 'Only PDF files or photos can be added.' }]); continue; }
      const row = { name: file.name };
      setPend((x) => [...x, row]); onBusy(1);
      try { const up = await uploadFile(file, img ? 'photo' : 'document', img ? gps : null); onChange([up]); setPend((x) => x.filter((y) => y !== row)); }
      catch (e) { setPend((x) => x.map((y) => (y === row ? { ...y, error: (e as Error).message } : y))); }
      finally { onBusy(-1); }
    }
  };
  return (
    <div>
      <label className="file-pick"><input type="file" multiple accept={photo ? 'image/*' : 'application/pdf,image/*'} onChange={(e) => { void add(Array.from(e.target.files ?? [])); e.target.value = ''; }} /><span className="btn">{photo ? 'Add photos…' : 'Add files…'}</span></label>
      {(value.length > 0 || pend.length > 0) && <ul className="file-list">
        {value.map((x) => <li key={x.id} className="ok"><span className="grow"><a href={`/api/files/${x.id}`} target="_blank" rel="noreferrer">{x.name || 'File'}</a></span><button type="button" className="link" onClick={() => onChange([], x.id)}>Remove</button></li>)}
        {pend.map((x, i) => <li key={i} className={x.error ? 'failed' : 'uploading'}><span className="grow"><b>{x.name}</b>{x.error && <div className="error small">{x.error}</div>}</span><span className="small">{x.error ? 'Not added' : 'Uploading…'}</span>{x.error && <button type="button" className="link" onClick={() => setPend(pend.filter((y) => y !== x))}>Remove</button>}</li>)}
      </ul>}
    </div>
  );
}

type Update = (fn: (d: Any) => Any) => void;
function Input({ x, d, set, env, gps, onBusy }: { x: Field; d: Any; set: Update; env: Env; gps: Gps | null; onBusy: (n: number) => void }) {
  const v = d[x.k];
  const put = (val: unknown) => set((o) => ({ ...o, [x.k]: val }));
  const flip = (val: unknown) => set((o) => { const l = (o[x.k] as unknown[]) ?? []; return { ...o, [x.k]: l.includes(val) ? l.filter((y) => y !== val) : [...l, val] }; });
  const has = (val: unknown) => ((v as unknown[]) ?? []).includes(val);
  const hint = x.hint && <span className="muted small fr-hint">{x.hint}</span>;
  const box = (inner: ReactNode) => <div className="field" role="group" aria-label={x.label}><span>{x.label}</span>{inner}{hint}</div>;
  switch (x.type) {
    case 'one': return box(<div className="fr-chips">{Object.entries(x.opts!).map(([k, l]) => <button type="button" key={k} className={`chip ${v === k ? 'on' : ''}`} aria-pressed={v === k} onClick={() => put(k)}>{l}</button>)}</div>);
    case 'many': return box(<div className="fr-chips">{Object.entries(x.opts!).map(([k, l]) => <button type="button" key={k} className={`chip ${has(k) ? 'on' : ''}`} aria-pressed={has(k)} onClick={() => flip(k)}>{has(k) ? '✓ ' : ''}{l}</button>)}</div>);
    case 'stretches': return box(<div className="fr-checks">{env.stretches.map((s) => <label key={s.code} className="ms-check"><input type="checkbox" checked={has(s.code)} onChange={() => flip(s.code)} /><span><b>{s.code}</b> {s.road_name}</span></label>)}</div>);
    case 'sites': { const list = env.sites.filter((s) => s.active || has(s.id)); return box(list.length ? <div className="fr-checks">{list.map((s) => <label key={s.id} className="ms-check"><input type="checkbox" checked={has(s.id)} onChange={() => flip(s.id)} /><span><b>{s.name}</b> <span className="muted">{s.location}{!s.active && ' · no longer in use'}</span></span></label>)}</div> : <span className="muted small">No designated waste site is listed yet. The Site Engineer or the PIU adds them under “Waste sites”.</span>); }
    case 'photos': case 'files': return box(<FilesField photo={x.type === 'photos'} value={(v as FrontFile[]) ?? []} gps={gps} onBusy={onBusy} onChange={(add, drop) => set((o) => ({ ...o, [x.k]: [...((o[x.k] as FrontFile[]) ?? []).filter((y) => y.id !== drop), ...add] }))} />);
    case 'area': return <label className="field">{x.label}<textarea rows={2} value={(v as string) ?? ''} onChange={(e) => put(e.target.value)} />{hint}</label>;
    case 'count': case 'metres': return <label className="field fr-short">{x.label}<input type="number" inputMode="decimal" min={0} step={x.type === 'count' ? 1 : 0.1} value={(v as number) ?? ''} onChange={(e) => put(e.target.value === '' ? null : x.type === 'count' ? Math.round(Number(e.target.value)) : Number(e.target.value))} />{hint}</label>;
    case 'rows': {
      const rows = (v as Any[]) ?? [];
      return <div className="fr-rows">
        {rows.map((r, i) => <fieldset key={i} className="fr-row"><legend>{x.label} {i + 1}</legend>
          {x.of!.map((y) => <Input key={y.k} x={y} d={r} env={env} gps={gps} onBusy={onBusy} set={(fn) => set((o) => ({ ...o, [x.k]: ((o[x.k] as Any[]) ?? []).map((z, j) => (j === i ? fn(z) : z)) }))} />)}
          <button type="button" className="link fr-del" onClick={() => put(rows.filter((_, j) => j !== i))}>Remove this {x.label === 'NOC' ? 'NOC' : x.label.toLowerCase()}</button></fieldset>)}
        <button type="button" className="ms-btn" onClick={() => set((o) => ({ ...o, [x.k]: [...((o[x.k] as Any[]) ?? []), {}] }))}>+ {x.add}</button>
      </div>;
    }
    default: return <label className="field fr-short">{x.label}<input type={x.type === 'date' ? 'date' : x.type === 'moment' ? 'datetime-local' : x.type === 'time' ? 'time' : 'text'} max={x.type === 'date' ? indiaDate() : undefined} value={(v as string) ?? ''} onChange={(e) => put(e.target.value)} />{hint}</label>;
  }
}

/** The answers of a form, to read. */
function Answers({ kind, data, env, photos }: { kind: FrontRecordKind; data: Data; env: Env; photos?: PhotoPlaces }) {
  const show = (x: Field, d: Any): ReactNode => {
    const v = d[x.k];
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) return <span className="muted">—</span>;
    switch (x.type) {
      case 'one': return x.opts![v as string] ?? String(v);
      case 'many': return (v as string[]).map((k) => x.opts![k] ?? k).join(', ');
      case 'stretches': return (v as string[]).join(', ');
      case 'sites': return (v as number[]).map((id) => env.sites.find((s) => s.id === id)?.name ?? `Site ${id}`).join(', ');
      case 'date': return fmtDate(v as string);
      case 'moment': return fmtTime(`${v as string}:00+05:30`);
      case 'metres': return `${v as number} m`;
      case 'photos': case 'files': return <span className="fr-files">{(v as FrontFile[]).map((p) => {
        const far = photos?.[p.id];
        return <a key={p.id} href={`/api/files/${p.id}`} target="_blank" rel="noreferrer">{p.kind === 'photo' ? <img src={`/api/files/${p.id}`} alt={p.name} loading="lazy" /> : <span className="fr-doc">{p.name || 'File'}</span>}
          {photos && p.id in photos && <small className={far === null ? 'warn' : 'muted'}>{far === null ? 'No location' : `${far} m away`}</small>}</a>;
      })}</span>;
      default: return String(v);
    }
  };
  const rowsOf = (fields: Field[], d: Any) => <dl className="fr-dl">{fields.map((x) => <div key={x.k}><dt>{x.label}</dt><dd>{show(x, d)}</dd></div>)}</dl>;
  const { sections, fields } = FIELDS[kind];
  return <div className="fr-read">{Object.entries(sections).map(([key, title]) => {
    const list = fields.filter((x) => x.section === key && (!x.show || x.show(data, env)));
    return list.length ? <section key={key}><h4>{title}</h4>{list.map((x) => x.type === 'rows'
      ? <div key={x.k}>{((data as Any)[x.k] as Any[] ?? []).map((r, i) => <div key={i} className="fr-sub"><b>{x.label} {i + 1}</b>{rowsOf(x.of!, r)}</div>)}</div>
      : null)}{rowsOf(list.filter((x) => x.type !== 'rows'), data as Any)}</section> : null;
  })}{data.monsoon_approved && <p className="small"><b>7. Monsoon:</b> the PIU approved work in the monsoon at this place.</p>}</div>;
}

function MissingList({ list, title }: { list: Missing[]; title: string }) {
  if (!list.length) return null;
  return <div className="fr-miss"><b>{title}</b><ul>{list.map((m, i) => <li key={i}>{m.text}</li>)}</ul></div>;
}

/** Fill in a baseline, a clearance or a card: save it as a draft, or send it. */
function RecordForm({ kind, title, start, env, missing, canSend, sendLabel, saveHint, postUrl, extra, returned, onClose, onDone, children }: {
  kind: FrontRecordKind; title: string; start: Data; env: Env; missing: (d: Data) => Missing[]; canSend: boolean; sendLabel: string; saveHint?: string; postUrl: string; extra?: Any; returned?: string; onClose: () => void; onDone: () => void; children?: ReactNode;
}) {
  const { gps, state } = useGps(true);
  const [d, setD] = useState<Data>(start);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ups, setUps] = useState(0);
  const [msg, setMsg] = useState('');
  const miss = missing(d), own = miss.filter((m) => m.own), others = miss.filter((m) => !m.own);
  const { sections, fields } = FIELDS[kind];
  const send = async (submit: boolean) => {
    setBusy(true); setMsg('');
    try { await api(postUrl, { ...extra, data: d, gps, submit }); onDone(); } catch (e) { setMsg((e as Error).message); setBusy(false); }
  };
  const close = () => { if (!dirty || confirm('Close without saving what you filled in?')) onClose(); };
  return (
    <Modal title={title} size="large" onClose={close} footer={<>
      {msg && <p className="error grow">{msg}</p>}
      <button className="btn" disabled={busy || ups > 0} onClick={() => void send(false)}>Save draft</button>
      {canSend && <button className="btn primary" disabled={busy || ups > 0 || own.length > 0} onClick={() => void send(true)}>{sendLabel}</button>}</>}>
      <div className="ms-form fr-form">
        {returned && <div className="fr-returned"><b>Returned:</b> {returned}</div>}
        {children}
        <div className="row-btns"><GpsBadge state={state} gps={gps} />{state === 'none' && <span className="muted small">You can save without a location, but it is flagged.</span>}</div>
        {Object.entries(sections).map(([key, name]) => {
          const list = fields.filter((x) => x.section === key && (!x.show || x.show(d, env))), n = own.filter((m) => m.section === key).length;
          return list.length ? <section key={key} className="fr-sec"><h4>{name}<span className={`pchip ${n ? 'due' : 'ok'}`}>{n ? `${n} to fill in` : 'Complete'}</span></h4>
            {list.map((x) => <Input key={x.k} x={x} d={d as Any} env={env} gps={gps} onBusy={(n2) => setUps((c) => c + n2)} set={(fn) => { setDirty(true); setD((o) => fn(o as Any) as Data); }} />)}</section> : null;
        })}
        <MissingList list={own} title="Still to fill in" />
        <MissingList list={others} title="Also needed before the approval" />
        {!canSend && saveHint && <p className="muted small">{saveHint}</p>}
      </div>
    </Modal>
  );
}

function Decide({ label, okLabel, url, tick, onDone }: { label: string; okLabel: string; url: string; tick?: string; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [ok, setOk] = useState(false);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async (decision: 'accept' | 'return') => {
    if (decision === 'return' && note.trim().length < 5) return setMsg('Say what has to be put right.');
    setBusy(true); setMsg('');
    try { await api(url, { decision, note, monsoon_ok: ok }); onDone(); } catch (e) { setMsg((e as Error).message); setBusy(false); }
  };
  return <div className="pc-form"><b>{label}</b>
    {tick && <label className="ms-check"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} /><span>{tick}</span></label>}
    <label className="field">Note (needed to return it)<textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></label>
    {msg && <p className="error">{msg}</p>}
    <div className="row-btns"><button className="btn" disabled={busy} onClick={() => void go('return')}>Return</button><button className="btn primary" disabled={busy} onClick={() => void go('accept')}>{okLabel}</button></div></div>;
}

// ---------- status at a glance ----------
const OPEN_CHIP: Record<string, [string, string]> = { draft: ['none', 'Draft'], submitted: ['wait', 'Sent'], returned: ['bad', 'Returned'] };
const chipOf = (now: boolean, open: FrontRecordStatus | null, done: string): [string, string] => (now ? ['ok', done] : open ? OPEN_CHIP[open] ?? ['none', open] : ['due', 'Missing']);
const baseChip = (x: Front): [string, string] => (x.baseline.now && x.baseline.gaps ? ['bad', 'New survey needed'] : chipOf(x.baseline.now, x.baseline.open, 'Accepted'));
const clearChip = (x: Front): [string, string] => chipOf(x.clearance === 'accepted', x.clearance, 'Accepted');
const cardChip = (x: Front): [string, string] => (x.card.now && x.card.expired ? ['bad', 'Fresh notice needed'] : chipOf(x.card.now, x.card.open, 'Approved'));
const ready = (x: Front) => x.status === 'planned' && x.card.now && !x.card.expired;
const STATE = { planned: '', paused: 'Paused', cancelled: 'Cancelled' };
const Glance = ({ x }: { x: Front }) => <div className="fr-steps">{([['Baseline', baseChip(x)], ['Ward clearance', clearChip(x)], ['Pre-start card', cardChip(x)]] as const).map(([l, [c, t]]) => <div key={l}><span className="muted small">{l}</span><span className={`pchip ${c}`}>{t}</span></div>)}</div>;

function FrontForm({ front, list, onClose, onDone }: { front?: Front; list: List; onClose: () => void; onDone: (id: number) => void }) {
  const [name, setName] = useState(front?.name ?? '');
  const [pkg, setPkg] = useState(front?.package_id ?? 0);
  const [ward, setWard] = useState(front?.ward ?? 0);
  const [start, setStart] = useState(front?.planned_start ?? '');
  const [note, setNote] = useState(front?.note ?? '');
  const [free, setFree] = useState<FStretch[]>([]);
  const [sel, setSel] = useState<string[]>(front?.stretches.map((s) => s.code) ?? []);
  const [find, setFind] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (ward) api<{ stretches: FStretch[] }>(`/api/fronts/free-stretches?ward=${ward}`).then((r) => setFree(r.stretches)).catch((e) => setMsg((e as Error).message)); }, [ward]);
  const all = [...(front && ward === front.ward ? front.stretches : []), ...free];
  const rows = all.filter((s) => sel.includes(s.code) || `${s.code} ${s.road_name}`.toLowerCase().includes(find.toLowerCase()));
  const save = async () => {
    setBusy(true); setMsg('');
    try { const r = await api<{ id: number }>(front ? `/api/fronts/${front.id}` : '/api/fronts', { name, package_id: pkg, planned_start: start, stretches: sel, note }); onDone(r.id); } catch (e) { setMsg((e as Error).message); setBusy(false); }
  };
  return (
    <Modal title={front ? `Change ${front.name}` : 'New work front'} onClose={onClose} footer={<>{msg && <p className="error grow">{msg}</p>}<button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !name.trim() || !start || !sel.length} onClick={() => void save()}>Save</button></>}>
      <div className="ms-form">
        {front?.card.now && <div className="ms-note"><Icon name="info" size={16} /><span>This front has an approved card. Changing its stretches, planned start or package means <b>a new card is needed</b>. If work only slips by up to {CARD_UNUSED_DAYS} days, nothing has to be changed.</span></div>}
        <label className="field">Name<input value={name} maxLength={120} placeholder="For example: Kazipet Market lanes, part 1" onChange={(e) => setName(e.target.value)} /></label>
        <div className="ms-row2">
          <label className="field">Ward<select value={ward} onChange={(e) => { setWard(Number(e.target.value)); setSel([]); }}><option value={0}>Choose…</option>{list.wards.map((w) => <option key={w} value={w}>Ward {w}</option>)}</select></label>
          <label className="field">Planned start<input type="date" min={list.today} value={start} onChange={(e) => setStart(e.target.value)} /></label>
        </div>
        <label className="field">Package<select value={pkg} onChange={(e) => setPkg(Number(e.target.value))}><option value={0}>No package</option>{list.packages.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></label>
        {ward > 0 && <div className="field"><span>Work stretches <span className="muted small">· {sel.length} chosen</span></span>
          {all.length > 8 && <input type="search" placeholder="Find by code or road" aria-label="Find a stretch" value={find} onChange={(e) => setFind(e.target.value)} />}
          <div className="fr-checks fr-scroll">{rows.map((s) => <label key={s.code} className="ms-check"><input type="checkbox" checked={sel.includes(s.code)} onChange={() => setSel(sel.includes(s.code) ? sel.filter((c) => c !== s.code) : [...sel, s.code])} />
            <span><b>{s.code}</b> {s.road_name} <span className="muted small">· {metres(s.length_m)}{s.max_depth_m ? ` · up to ${s.max_depth_m} m deep` : ''}{s.work_stage >= 1 ? ' · already being dug' : ''}</span></span></label>)}
            {!rows.length && <span className="muted small">No free work stretch in this ward. Create one on the map first.</span>}</div></div>}
        <label className="field">Note (optional)<textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      </div>
    </Modal>
  );
}

const EVENT: Record<string, string> = { created: 'Front created', changed: 'Front changed', started: 'started', submitted: 'sent', accepted: 'accepted', returned: 'returned', corrected: 'corrected', superseded: 'replaced', reopened: 'back to draft', ask_pause: 'Asked to pause', ask_cancel: 'Asked to cancel', ask_refused: 'Pause or cancellation refused', paused: 'Paused', cancelled: 'Cancelled', resumed: 'Work can go on' };
const eventText = (e: Detail['events'][number]) => (e.record_kind ? `${RECORD_LABEL[e.record_kind]} ${e.version && e.version > 1 ? `(version ${e.version}) ` : ''}${e.record_kind === 'card' && e.kind === 'accepted' ? 'approved' : EVENT[e.kind] ?? e.kind}` : EVENT[e.kind] ?? e.kind);

function FrontDetail({ id, open, list, onClose, onChanged, onStretch, onClearance }: { id: number; open?: string; list: List; onClose: () => void; onChanged: () => void; onStretch: (code: string) => void; onClearance: (ward: number, pkg: number) => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState('');
  const [tick, setTick] = useState(0);
  const [form, setForm] = useState<'baseline' | 'card' | 'edit' | null>(null);
  const [read, setRead] = useState<number | null>(null);
  const [ask, setAsk] = useState<'paused' | 'cancelled' | 'planned' | null>(null);
  const [why, setWhy] = useState('');
  useEffect(() => { api<Detail>(`/api/fronts/${id}`).then(setD).catch((e) => setErr((e as Error).message)); }, [id, tick]);
  if (err || !d) return <Modal title="Work front" onClose={onClose}>{err ? <p className="error">{err}</p> : <p className="muted">Loading…</p>}</Modal>;
  const x = d.front, env: Env = { stretches: d.ctx.stretches, sites: list.sites };
  const done = () => { setForm(null); setAsk(null); setWhy(''); setErr(''); setTick((t) => t + 1); onChanged(); };
  const openRec = (k: FrontRecordKind) => d.records.find((r) => r.kind === k && ['draft', 'submitted', 'returned'].includes(r.status));
  const nowRec = (k: FrontRecordKind) => d.records.find((r) => r.kind === k && r.status === 'accepted');

  if (form === 'edit') return <FrontForm front={x} list={list} onClose={() => setForm(null)} onDone={done} />;
  if (form) {
    const cur = openRec(form), last = nowRec(form) ?? d.records.find((r) => r.kind === form);
    let start: Data = cur?.data ?? last?.data ?? {};
    // a new card keeps what stays true of the place; notices and permissions are given afresh
    if (!cur && form === 'card') { const { notice_at: _a, notice_photos: _b, utility_notice_at: _c, monsoon_approved: _d, ...keep } = start; start = keep; }
    if (!cur && form === 'baseline') start = last ? { ...start, surveyed_on: undefined, roads: start.roads?.map((r) => ({ ...r, photos: [], stretches: r.stretches?.filter((c) => env.stretches.some((s) => s.code === c)) })) } : { roads: [{ stretches: env.stretches.length === 1 ? [env.stretches[0].code] : [] }] };
    return <RecordForm kind={form} title={`${RECORD_LABEL[form]}: ${x.name}`} start={start} env={env} missing={(v) => (form === 'card' ? cardMissing(v, d.ctx) : baselineMissing(v, d.ctx))} returned={cur && cur.status !== 'submitted' ? cur.reason || undefined : undefined}
      canSend={form === 'baseline' || x.can.card_submit} sendLabel={form === 'baseline' ? 'Send for acceptance' : 'Send to the PIU'} saveHint="The Site Engineer (AEE or DEE) checks the card and sends it to the PIU. When everything is filled in, it appears in their tasks."
      postUrl={`/api/fronts/${id}/records/${form}`} onClose={() => setForm(null)} onDone={done}>
      <p className="muted small">Ward {x.ward} · planned start {fmtDate(x.planned_start)} · {x.stretches.map((s) => s.code).join(', ')}{form === 'baseline' && deepOnes(env.stretches).length > 0 && <> · <b>deep trench: the buildings must be surveyed</b></>}</p></RecordForm>;
  }

  const block = (k: 'baseline' | 'card') => {
    const cur = openRec(k), now = nowRec(k), [cls, text] = k === 'baseline' ? baseChip(x) : cardChip(x);
    const shown = cur ?? now, decide = k === 'baseline' ? x.can.baseline_decide : x.can.card_decide;
    const expanded = shown && (read === shown.id || (decide && read !== -shown.id));
    const missing = cur?.missing ?? [];
    return (
      <section className="ms-card fr-block">
        <header><h4>{RECORD_LABEL[k]}</h4><span className={`pchip ${cls}`}>{text}</span>{cur && now && <span className={`pchip ${OPEN_CHIP[cur.status]?.[0] ?? 'none'}`}>New version: {recordStatusLabel(k, cur.status).toLowerCase()}</span>}<span className="grow" />
          {shown && <button className="ms-btn sm" onClick={() => setRead(expanded ? -shown.id : shown.id)}>{expanded ? 'Hide' : 'Read'}</button>}
          {x.can[k] && <button className="ms-btn sm primary" onClick={() => setForm(k)}>{cur ? 'Continue' : now ? (k === 'baseline' ? 'New survey' : 'New card') : 'Fill in'}</button>}</header>
        {shown && <p className="muted small">{shown.status === 'draft' ? `Being filled in by ${shown.created_name}, last saved ${fmtTime(shown.updated_at)}` : <>Sent by {shown.submitted_name} on {fmtTime(shown.submitted_at)}{shown.decided_name && ` · ${shown.status === 'returned' ? 'returned' : k === 'card' ? 'approved' : 'accepted'} by ${shown.decided_name} on ${fmtTime(shown.decided_at)}`}</>}{!shown.gps && <span className="warn"> · filled in without a location</span>}</p>}
        {!shown && <p className="muted small">{k === 'baseline' ? 'The state of the road and its surroundings before any digging. Field staff record it, the Site Engineer accepts it.' : 'The last check before digging. The contractor fills it in, the Site Engineer sends it, the PIU approves it.'}</p>}
        {cur && cur.status !== 'submitted' && cur.reason && <div className="fr-returned"><b>{cur.status === 'returned' ? 'Returned:' : 'Returned earlier:'}</b> {cur.reason}</div>}
        {k === 'baseline' && x.baseline.now && x.baseline.gaps && <p className="error small">{d.ctx.baseline_gaps?.[0]?.text} A new survey is needed.</p>}
        {k === 'card' && now && !x.card.expired && <p className="small">{x.card.used ? `In use since ${fmtDate(x.card.used)}.` : `Good for a start until ${fmtDate(x.card.valid_until)}.`}</p>}
        {k === 'card' && x.card.expired && <p className="error small">The card was not used within {CARD_UNUSED_DAYS} days of the planned start. Set a new date, give a fresh notice and fill in a new card.</p>}
        {expanded && <Answers kind={k} data={shown.data} env={env} photos={k === 'baseline' ? d.ctx.photos : undefined} />}
        {cur?.status === 'submitted' && <MissingList list={missing} title={k === 'card' ? 'Missing before it can be approved' : 'Missing before it can be accepted'} />}
        {decide && cur && <Decide label={k === 'baseline' ? 'Accept this survey?' : 'Approve this card?'} okLabel={k === 'baseline' ? 'Accept' : 'Approve'} url={`/api/fronts/records/${cur.id}/decide`} onDone={done}
          tick={k === 'card' && needsMonsoon(cur.data, x.planned_start) ? 'Work is planned in the monsoon at a place that floods. I approve this.' : undefined} />}
      </section>
    );
  };
  const [cc, ct] = clearChip(x);
  return (
    <Modal title={x.name} size="large" onClose={onClose}>
      <div className="fr-det">
        <div className="fr-facts"><span>Ward <b>{x.ward}</b></span><span>Planned start <b>{fmtDate(x.planned_start)}</b></span><span>{x.package_name || 'No package'}</span><span>{metres(x.length_m)}</span>{x.status !== 'planned' && <span className="pchip bad">{STATE[x.status]}</span>}<span className="grow" />{x.can.edit && <button className="ms-btn sm" onClick={() => setForm('edit')}>Change</button>}</div>
        <div className="fr-str">{x.stretches.map((s) => <button key={s.code} className="ms-chip" title={s.road_name} onClick={() => onStretch(s.code)}>{s.code} · {s.road_name}</button>)}</div>
        {x.note && <p className="small">{x.note}</p>}
        {x.ask && <div className="fr-returned"><b>{x.ask.to === 'paused' ? 'Pause' : 'Cancellation'} waiting for the PIU:</b> {x.ask.reason}</div>}
        {x.can.ask_decide && <Decide label={x.ask!.to === 'paused' ? 'Pause this front?' : 'Cancel this front? Its stretches become free for another front.'} okLabel="Confirm" url={`/api/fronts/${id}/state/decide`} onDone={done} />}
        {block('baseline')}
        <section className="ms-card fr-block"><header><h4>Utility clearance of ward {x.ward}</h4><span className={`pchip ${cc}`}>{ct}</span><span className="grow" /><button className="ms-btn sm" onClick={() => onClearance(x.ward, x.package_id)}>Open</button></header>
          <p className="muted small">One for each ward and package. It serves every front there.</p></section>
        {block('card')}
        {x.can.ask && <div className="row-btns">{x.status === 'planned' ? <><button className="ms-btn sm" onClick={() => setAsk('paused')}>Pause this front</button><button className="ms-btn sm danger" onClick={() => setAsk('cancelled')}>Cancel this front</button></> : <button className="ms-btn sm" onClick={() => setAsk('planned')}>Go on with this front</button>}</div>}
        {ask && <div className="pc-form"><label className="field">{ask === 'planned' ? 'Why work can go on' : ask === 'paused' ? 'Why it is paused' : 'Why it is cancelled'}<textarea rows={2} value={why} onChange={(e) => setWhy(e.target.value)} /></label>
          {ask !== 'planned' && <p className="muted small">The PIU confirms this.</p>}{err && <p className="error">{err}</p>}
          <div className="row-btns"><button className="btn" onClick={() => setAsk(null)}>Back</button><AsyncButton label="Send" run={async () => { await api(`/api/fronts/${id}/state`, { to: ask, reason: why }); done(); }} /></div></div>}
        <details className="fr-hist"><summary>History</summary><ul>{d.events.map((e) => <li key={e.id}><b>{eventText(e)}</b> <span className="muted small">{e.by_name} · {fmtTime(e.at)}</span>{e.note && <div className="small">{e.note}</div>}</li>)}</ul></details>
      </div>
    </Modal>
  );
}

function AsyncButton({ label, run }: { label: string; run: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  return <><button className="btn primary" disabled={busy} onClick={() => { setBusy(true); setMsg(''); run().catch((e) => { setMsg((e as Error).message); setBusy(false); }); }}>{label}</button>{msg && <span className="error small">{msg}</span>}</>;
}

function ClearanceModal({ start, list, onClose, onDone }: { start: { id?: number; ward?: number; pkg?: number }; list: List; onClose: () => void; onDone: () => void }) {
  const at0 = list.clearances.find((c) => c.id === start.id);
  const [ward, setWard] = useState(at0?.ward ?? start.ward ?? 0);
  const [pkg, setPkg] = useState(at0?.package_id ?? start.pkg ?? 0);
  const [form, setForm] = useState(false);
  const mine = list.clearances.filter((c) => c.ward === ward && c.package_id === pkg);
  const open = mine.find((c) => ['draft', 'submitted', 'returned'].includes(c.status)), now = mine.find((c) => c.status === 'accepted');
  const env: Env = { stretches: [], sites: list.sites };
  const place = <div className="ms-row2">
    <label className="field">Ward<select value={ward} onChange={(e) => setWard(Number(e.target.value))}><option value={0}>Choose…</option>{[...new Set([...list.wards, ...(ward ? [ward] : [])])].sort((a, b) => a - b).map((w) => <option key={w} value={w}>Ward {w}</option>)}</select></label>
    <label className="field">Package<select value={pkg} onChange={(e) => setPkg(Number(e.target.value))}><option value={0}>No package</option>{list.packages.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></label></div>;
  const mayFill = list.can.clearance && list.wards.includes(ward) && open?.status !== 'submitted';
  if (form) return <RecordForm kind="clearance" title={`Utility clearance: ward ${ward}`} start={open?.data ?? {}} env={env} missing={(d) => clearanceMissing(d)} canSend sendLabel="Send to the PIU" postUrl="/api/fronts/clearances" extra={{ ward, package_id: pkg }} returned={open?.status === 'returned' ? open.reason : undefined} onClose={() => setForm(false)} onDone={onDone} />;
  return (
    <Modal title="Ward utility clearance" size="large" onClose={onClose}>
      <div className="fr-det">{place}
        {ward > 0 && !mine.length && <p className="muted">No clearance is recorded for this ward and package yet.</p>}
        {[open, now].filter((r): r is Clearance => !!r).map((r) => <section key={r.id} className="ms-card fr-block"><header><h4>{r.version > 1 ? `Version ${r.version}` : 'Clearance'}</h4><span className={`pchip ${r.status === 'accepted' ? 'ok' : OPEN_CHIP[r.status][0]}`}>{recordStatusLabel('clearance', r.status)}</span></header>
          <p className="muted small">{r.submitted_name ? `Sent by ${r.submitted_name} on ${fmtTime(r.submitted_at)}` : `Being filled in by ${r.created_name}`}{r.status === 'accepted' && ` · accepted by ${r.decided_name} on ${fmtTime(r.decided_at)}`}</p>
          {r.status === 'returned' && <div className="fr-returned"><b>Returned:</b> {r.reason}</div>}
          <Answers kind="clearance" data={r.data} env={env} />
          {r.can.decide && <Decide label="Accept this clearance?" okLabel="Accept" url={`/api/fronts/records/${r.id}/decide`} onDone={onDone} />}</section>)}
        {ward > 0 && mayFill && <div className="row-btns"><button className="btn primary" onClick={() => setForm(true)}>{open ? 'Continue' : now ? 'Record a new clearance' : 'Record the clearance'}</button></div>}
      </div>
    </Modal>
  );
}

function SiteForm({ site, onClose, onDone }: { site?: Site; onClose: () => void; onDone: () => void }) {
  const [s, setS] = useState({ name: site?.name ?? '', location: site?.location ?? '', approval_ref: site?.approval_ref ?? '', active: site?.active ?? true });
  return <Modal title={site ? 'Change waste site' : 'Add a waste site'} size="small" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><AsyncButton label="Save" run={async () => { await api('/api/fronts/sites', { ...s, ...(site ? { id: site.id } : {}) }); onDone(); }} /></>}>
    <div className="ms-form"><label className="field">Name<input value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} /></label><label className="field">Where it is<input value={s.location} onChange={(e) => setS({ ...s, location: e.target.value })} /></label>
      <label className="field">Reference of its approval<input value={s.approval_ref} onChange={(e) => setS({ ...s, approval_ref: e.target.value })} /></label>
      <label className="ms-check"><input type="checkbox" checked={s.active} onChange={(e) => setS({ ...s, active: e.target.checked })} /><span>In use</span></label></div></Modal>;
}

// ======================= Site → Before digging =======================
type View = 'fronts' | 'clearances' | 'sites' | 'uncarded';
export interface FrontFocus { id?: number; open?: string; clearance?: number }
export function FrontsPage({ focus, onStretch, onChanged }: { focus?: FrontFocus; onStretch: (code: string) => void; onChanged: () => void }) {
  const [d, setD] = useState<List | null>(null);
  const [err, setErr] = useState('');
  const [tick, setTick] = useState(0);
  const [view, setView] = useState<View>(focus?.clearance ? 'clearances' : 'fronts');
  const [show, setShow] = useState<'live' | 'todo' | 'ready' | 'stopped'>('live');
  const [open, setOpen] = useState<number | null>(focus?.id ?? null);
  const [clr, setClr] = useState<{ id?: number; ward?: number; pkg?: number } | null>(focus?.clearance ? { id: focus.clearance } : null);
  const [adding, setAdding] = useState(false);
  const [site, setSite] = useState<Site | 'new' | null>(null);
  useEffect(() => { api<List>('/api/fronts').then(setD).catch((e) => setErr((e as Error).message)); }, [tick]);
  if (err) return <div className="page"><p className="error">{err}</p></div>;
  if (!d) return <p className="muted" style={{ padding: 16 }}>Loading…</p>;
  const changed = () => { setTick((t) => t + 1); onChanged(); };
  const live = d.fronts.filter((x) => x.status === 'planned');
  const PICK = { live, todo: live.filter((x) => !ready(x)), ready: live.filter(ready), stopped: d.fronts.filter((x) => x.status !== 'planned') };
  const rows = PICK[show], none = d.uncarded.filter((c) => !c.later).length;
  return (
    <div className="page"><div className="sc">
      <div className="sc-head"><div><span className="ms-kicker">Site</span><h2>Before digging</h2><p className="muted small">A work front is a group of work stretches opened together. Before it is dug it needs an accepted baseline survey, the utility clearance of its ward and an approved pre-start card.</p></div>
        {d.can.create && <button className="ms-btn primary" onClick={() => setAdding(true)}>+ New work front</button>}</div>
      <div className="sc-kpis counts">
        {([['live', 'Work fronts', ''], ['todo', 'Not ready to dig', 'due-t'], ['ready', 'Ready to dig', ''], ['stopped', 'Paused or cancelled', '']] as const).map(([k, l, c]) => <button key={k} aria-pressed={view === 'fronts' && show === k} className={`sc-kpi act ${view === 'fronts' && show === k ? 'tm-on' : ''}`} onClick={() => { setView('fronts'); setShow(k); }}><span>{l}</span><b className={PICK[k].length ? c : ''}>{PICK[k].length}</b></button>)}
        <button aria-pressed={view === 'uncarded'} className={`sc-kpi act ${view === 'uncarded' ? 'tm-on' : ''}`} onClick={() => setView('uncarded')}><span>Dug without an approved card</span><b className={none ? 'bad-t' : ''}>{d.uncarded.length}</b></button>
      </div>
      <div className="ms-seg fr-seg">{([['fronts', 'Work fronts'], ['clearances', 'Ward clearances'], ['sites', 'Waste sites'], ['uncarded', 'Dug without a card']] as const).map(([k, l]) => <button key={k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{l}</button>)}</div>

      {view === 'fronts' && <div className="fr-list">
        {rows.map((x) => <button key={x.id} className="ms-card fr-card" onClick={() => setOpen(x.id)}>
          <span className="fr-top"><b>{x.name}</b>{x.status !== 'planned' && <span className="pchip bad">{STATE[x.status]}</span>}{x.ask && <span className="pchip wait">{x.ask.to === 'paused' ? 'Pause' : 'Cancellation'} to confirm</span>}{(x.can.baseline_decide || x.can.card_decide || x.can.ask_decide) && <span className="rf-yours">Your turn</span>}</span>
          <span className="muted small">Ward {x.ward} · {x.stretches.length} work stretch{x.stretches.length === 1 ? '' : 'es'}, {metres(x.length_m)} · planned start {fmtDate(x.planned_start)}{x.package_name && ` · ${x.package_name}`}</span>
          {x.status !== 'cancelled' && <Glance x={x} />}</button>)}
        {!rows.length && <p className="muted">{d.fronts.length ? 'No work front here.' : d.can.create ? 'No work front yet. Start with “New work front”.' : 'No work front yet.'}</p>}
      </div>}

      {view === 'clearances' && <section className="ms-card sc-card"><div className="sc-card-h"><h3>Ward utility clearances</h3><span className="grow" />{d.can.clearance && <button className="ms-btn sm primary" onClick={() => setClr({})}>+ Record a clearance</button>}</div>
        <div className="fr-lines">{d.clearances.filter((c) => c.status !== 'superseded').map((c) => <button key={c.id} onClick={() => setClr({ id: c.id })}><span className="grow"><b>Ward {c.ward}</b> <span className="muted small">{c.package_name || 'No package'}{c.data.survey_on && ` · survey ${fmtDate(c.data.survey_on)}`}</span></span>{c.can.decide && <span className="rf-yours">Your turn</span>}<span className={`pchip ${c.status === 'accepted' ? 'ok' : OPEN_CHIP[c.status][0]}`}>{recordStatusLabel('clearance', c.status)}</span></button>)}
          {!d.clearances.length && <p className="muted">None recorded yet. The Site Engineer records the joint survey with the utility owners and their no-objection letters; the PIU reviews it.</p>}</div></section>}

      {view === 'sites' && <section className="ms-card sc-card"><div className="sc-card-h"><h3>Designated waste sites</h3><span className="grow" />{d.can.sites && <button className="ms-btn sm primary" onClick={() => setSite('new')}>+ Add a site</button>}</div>
        <div className="fr-lines">{d.sites.map((s) => <button key={s.id} disabled={!d.can.sites} onClick={() => setSite(s)}><span className="grow"><b>{s.name}</b> <span className="muted small">{s.location}{s.location && ' · '}approval {s.approval_ref}</span></span><span className={`pchip ${s.active ? 'ok' : 'none'}`}>{s.active ? 'In use' : 'Not in use'}</span></button>)}
          {!d.sites.length && <p className="muted">None listed yet. A pre-start card needs at least one place where surplus soil and debris may be taken.</p>}</div></section>}

      {view === 'uncarded' && <section className="ms-card sc-card"><div className="sc-card-h"><h3>Dug without an approved card</h3></div>
        <div className="fr-lines">{d.uncarded.map((c) => <button key={c.code} onClick={() => onStretch(c.code)}><span className="grow"><b>{c.code}</b> {c.road_name}<span className="muted small fr-block-line">Ward {c.ward} · dug from {fmtDate(c.day)}{c.by_name && ` · recorded by ${c.by_name}`} · {c.front_name ? `front “${c.front_name}”` : 'in no work front'}</span></span><span className={`pchip ${c.later ? 'due' : 'bad'}`}>{c.later ? 'Card came later' : 'No approved card'}</span></button>)}
          {!d.uncarded.length && <p className="muted">None. Work stretches that were already being dug before the first work front was made are not counted.</p>}</div></section>}

      {adding && <FrontForm list={d} onClose={() => setAdding(false)} onDone={(id) => { setAdding(false); changed(); setView('fronts'); setOpen(id); }} />}
      {clr ? <ClearanceModal key={`${clr.id}|${clr.ward}|${clr.pkg}`} start={clr} list={d} onClose={() => setClr(null)} onDone={() => { setClr(null); changed(); }} />
        : open !== null && <FrontDetail key={open} id={open} list={d} onClose={() => setOpen(null)} onChanged={changed} onStretch={(c) => { setOpen(null); onStretch(c); }} onClearance={(ward, pkg) => setClr({ ward, pkg })} />}
      {site && <SiteForm site={site === 'new' ? undefined : site} onClose={() => setSite(null)} onDone={() => { setSite(null); changed(); }} />}
    </div></div>
  );
}

/** On the Work indicators tab: the front of this stretch, and a warning when it was dug without an approved card. */
export function FrontStrip({ code, onOpen }: { code: string; onOpen?: (id: number) => void }) {
  const [d, setD] = useState<{ front: Pick<Front, 'id' | 'name' | 'status' | 'planned_start' | 'card' | 'baseline'> | null; surface: string | null; uncarded: { day: string; later: boolean } | null } | null>(null);
  useEffect(() => { setD(null); api<typeof d>(`/api/stretches/${code}/front`).then(setD).catch(() => {}); }, [code]);
  if (!d || (!d.front && !d.uncarded)) return null;
  const x = d.front;
  return <div className={`fr-strip ${d.uncarded ? (d.uncarded.later ? 'due' : 'bad') : ''}`}>
    {d.uncarded && <p><b>{d.uncarded.later ? 'Dug before its pre-start card was approved' : 'Dug without an approved pre-start card'}</b> <span className="small">(from {fmtDate(d.uncarded.day)}). {!d.uncarded.later && (x ? 'Fill in the card of its work front.' : 'Put it in a work front and fill in the card.')}</span></p>}
    {x && <p className="small">Work front <button className="ms-link" disabled={!onOpen} onClick={() => onOpen?.(x.id)}>{x.name}</button> · planned start {fmtDate(x.planned_start)} · card {cardChip(x as Front)[1].toLowerCase()}{d.surface && ` · road before digging: ${SURFACES[d.surface] ?? d.surface}`}</p>}
  </div>;
}
