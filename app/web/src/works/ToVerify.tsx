/**
 * To verify: every record waiting for this person's decision, of every kind, in one list (longest waiting first).
 * It reads the lists the other pages use and sends the decision to the same place, so who may decide what is settled there.
 */
import { useEffect, useMemo, useState } from 'react';
import { REFORM_RESULT, type EvidenceCheck, type PartRecord, type ReformResult } from 'shared';
import { api, ApiError } from '../api.ts';
import { allowed, allowedAny } from '../perm.ts';
import { Icon } from '../ui.tsx';
import { hLabel, people, workLine } from './Daily.tsx';
import { ChecksBox, FlagChip } from './Reforms.tsx';
import { PartsView } from './Parts.tsx';
import { fmtMonth } from './WorkIndicators.tsx';
import { useWide } from './SideNav.tsx';
import { fmtDate, fmtTime } from './util.tsx';

export type VKind = 'reform' | 'work' | 'compliance' | 'project' | 'daily' | 'materials' | 'moves' | 'restoration' | 'timed' | 'action';
/** What to open first (from My tasks and the PMU home). */
export interface VerifyFocus { kind?: VKind; id?: string }
/** What a person needs to have anything to verify; checks of timed activities go by role, so My tasks tells about those. */
export const canVerifySomething = () => allowedAny('reform.check', 'reform.approve', 'reform.review', 'compliance.verify', 'project.verify', 'daily.verify', 'materials.verify', 'materials.settings', 'restoration.approve', 'action.manage');

const KINDS: { key: VKind; label: string; one: string }[] = [
  { key: 'reform', label: 'Reform reports', one: 'Reform report' }, { key: 'work', label: 'Work-indicator reports', one: 'Work-indicator report' },
  { key: 'compliance', label: 'Work-stretch compliance', one: 'Work-stretch compliance' }, { key: 'project', label: 'Project compliance', one: 'Project compliance' },
  { key: 'restoration', label: 'Road restorations', one: 'Road restoration' }, { key: 'daily', label: 'Daily logs', one: 'Daily log' },
  { key: 'materials', label: 'Material receipts', one: 'Material receipt' }, { key: 'moves', label: 'Stock movements', one: 'Stock movement' },
  { key: 'timed', label: 'Timed activities', one: 'Timed activity' }, { key: 'action', label: 'Corrective actions', one: 'Corrective action' },
];

interface Choice { label: string; /** the decision word the server expects */ decision: string; needsNote?: boolean; tone?: 'primary' | 'danger' }
interface VRow {
  key: string; kind: VKind; /** matches a focus */ id: string; title: string; place: string; stretch: string; by: string; since: string | null;
  result?: { label: string; tone: 'ok' | 'bad' | 'due' | 'none' }; facts: [string, string][]; note: string;
  photos: string[]; docs: { id: string; name: string }[]; checks?: EvidenceCheck[]; steps?: { step: string; note: string; by_name: string | null; at: string | null }[];
  parts?: PartRecord[]; suggested?: ReformResult | null; rawResult?: string;
  url: string; choices: Choice[]; /** "accept" part of a delivery may be damaged */ rejectQty?: { unit: string; max: number }; /** photos come from the stretch's history */ lazyPhotos?: boolean;
}
type FileRef = { id: string; name: string; kind: string };
const split = (files: FileRef[]) => ({ photos: files.filter((f) => f.kind === 'photo').map((f) => f.id), docs: files.filter((f) => f.kind !== 'photo').map((f) => ({ id: f.id, name: f.name || 'Document' })) });
const facts = (...x: [string, unknown][]) => x.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => [k, String(v)] as [string, string]);
const res = (r: string) => ({ label: REFORM_RESULT[r as ReformResult] ?? r, tone: ({ pass: 'ok', partial: 'due', fail: 'bad' } as const)[r as 'pass'] ?? ('none' as const) });
const chain = (status: string): Choice[] => (status === 'approved'
  ? [{ label: 'Record observations', decision: 'observation', needsNote: true }, { label: 'Reviewed: no observations', decision: 'forward', tone: 'primary' }]
  : [{ label: 'Return to the PIU', decision: 'return', needsNote: true, tone: 'danger' }, { label: status === 'submitted' ? 'Checked: send to the Commissioner' : 'Approve', decision: 'forward', tone: 'primary' }]);
const pair = (yes: string, a: string, no: string, b: string): Choice[] => [{ label: no, decision: b, needsNote: true, tone: 'danger' }, { label: yes, decision: a, tone: 'primary' }];

interface ChainReport { parts?: PartRecord[]; suggested?: ReformResult | null; id: number; result: string; note: string; files: FileRef[]; status: string; submitted_at: string | null; can_act: boolean; checks?: EvidenceCheck[]; achieved?: number | null; out_of?: number | null; steps: NonNullable<VRow['steps']> }
const fromChain = (r: ChainReport) => ({ by: r.steps.find((s) => s.step === 'submitted')?.by_name ?? '', since: r.steps.at(-1)?.at ?? r.submitted_at, result: res(r.result), note: r.note, ...split(r.files), checks: r.checks, steps: r.steps, parts: r.parts, suggested: r.suggested, rawResult: r.result, choices: chain(r.status) });

/** Each kind: whether this person could have any, and how its list is read. `more` = the list was cut short. */
const SOURCES: { kind: VKind; may: () => boolean; load: () => Promise<{ rows: VRow[]; more?: boolean }> }[] = [
  { kind: 'reform', may: () => allowedAny('reform.check', 'reform.approve', 'reform.review'), load: async () => {
    const d = await api<{ reforms: { code: string; title: string; indicators: { code: string; show: string; name: string; periods: { key: string; label: string; report: ChainReport | null }[] }[] }[] }>('/api/reforms');
    return { rows: d.reforms.flatMap((rf) => rf.indicators.flatMap((i) => i.periods.filter((p) => p.report?.can_act).map((p): VRow => ({
      key: `reform${p.report!.id}`, kind: 'reform', id: `${i.code}|${p.key}`, title: `${i.show} ${i.name}`, place: `${rf.code} ${rf.title}${p.label ? ` · ${p.label}` : ''}`, stretch: '', ...fromChain(p.report!),
      facts: facts(['Period', p.label], ['Achieved', p.report!.achieved != null ? `${p.report!.achieved} out of ${p.report!.out_of}` : null]), url: `/api/reforms/reports/${p.report!.id}/decide`,
    })))) };
  } },
  { kind: 'work', may: () => allowedAny('reform.check', 'reform.approve', 'reform.review'), load: async () => {
    const d = await api<{ more: boolean; reports: (ChainReport & { stretch_code: string; road_name: string | null; ward: number; admin_zone: string; period: string; code: string; show: string; name: string; reform: string })[] }>('/api/work-reports?mine=1&limit=500');
    return { more: d.more, rows: d.reports.filter((r) => r.can_act).map((r): VRow => ({ key: `work${r.id}`, kind: 'work', id: String(r.id), title: `${r.show} ${r.name}`, place: `${r.stretch_code}${r.road_name ? ` · ${r.road_name}` : ''} · Ward ${r.ward}`, stretch: r.stretch_code,
      ...fromChain(r), facts: facts(['Reform', r.reform], ['Month', r.period ? fmtMonth(r.period) : null]), url: `/api/work-reports/${r.id}/decide` })) };
  } },
  { kind: 'compliance', may: () => allowed('compliance.verify'), load: async () => {
    type R = { id: number; stretch_code: string; ward: number; item_name: string; category: string; unit: string; result: string; value: number | null; design_value: number | null; value_date: string | null; reference: string; reason: string; photos: string[]; documents: string[]; distance_m: number | null; recorded_at: string; recorded_by_name: string; can_verify: boolean };
    const d = await api<{ total: number; rows: R[] }>('/api/compliance/records?verification=waiting&limit=500');
    return { more: d.total > d.rows.length, rows: d.rows.filter((r) => r.can_verify).map((r): VRow => ({ key: `compliance${r.id}`, kind: 'compliance', id: String(r.id), title: r.item_name, place: `${r.stretch_code} · Ward ${r.ward}`, stretch: r.stretch_code, by: r.recorded_by_name, since: r.recorded_at,
      result: { complied: { label: 'Complied', tone: 'ok' as const }, not_complied: { label: 'Not complied', tone: 'bad' as const }, not_applicable: { label: 'Not applicable', tone: 'none' as const } }[r.result],
      facts: facts(['Group', r.category], ['Part', r.unit === '*' ? 'Others together' : r.unit], ['Measured', r.value !== null ? `${r.value}${r.design_value !== null ? ` (design ${r.design_value})` : ''}` : null], ['Date', r.value_date ? fmtDate(r.value_date) : null], ['Reference', r.reference], ['Photo taken', r.distance_m !== null ? `${r.distance_m} m from the road` : null]),
      note: r.reason, photos: r.photos, docs: r.documents.map((id, n) => ({ id, name: `Document ${n + 1}` })), url: `/api/compliance/records/${r.id}/verify`, choices: pair('Verify', 'accept', 'Reject', 'reject') })) };
  } },
  { kind: 'project', may: () => allowed('project.verify'), load: async () => {
    type P = { key: string; label: string; due: string | null; can_verify: boolean; record: { id: number; reference: string; doc_date: string | null; valid_from: string | null; valid_to: string | null; note: string; files: FileRef[]; submitted_by_name: string | null; submitted_at: string | null } | null };
    const d = await api<{ items: { key: string; name: string; category: string; periods: P[] }[] }>('/api/project');
    return { rows: d.items.flatMap((i) => i.periods.filter((p) => p.can_verify && p.record).map((p): VRow => ({ key: `project${p.record!.id}`, kind: 'project', id: `${i.key}|${p.key}`, title: i.name, place: `Whole project${p.label ? ` · ${p.label}` : ''}`, stretch: '', by: p.record!.submitted_by_name ?? '', since: p.record!.submitted_at,
      facts: facts(['Group', i.category], ['Reference', p.record!.reference], ['Document date', p.record!.doc_date ? fmtDate(p.record!.doc_date) : null], ['Valid', p.record!.valid_to ? `${p.record!.valid_from ? `${fmtDate(p.record!.valid_from)} to ` : 'until '}${fmtDate(p.record!.valid_to)}` : null], ['Was due', p.due ? fmtDate(p.due) : null]),
      note: p.record!.note, ...split(p.record!.files), url: `/api/project/records/${p.record!.id}/decide`, choices: pair('Verify', 'verify', 'Reject', 'reject') }))) };
  } },
  { kind: 'restoration', may: () => allowed('restoration.approve'), load: async () => {
    const d = await api<{ total: number; rows: { code: string; ward: number; road_name: string; length_m: number; updated_at: string; updated_by_name: string | null; can_approve: boolean }[] }>('/api/works?approval=pending&limit=500');
    return { more: d.total > d.rows.length, rows: d.rows.filter((r) => r.can_approve).map((r): VRow => ({ key: `restoration${r.code}`, kind: 'restoration', id: r.code, title: `Road restored: ${r.road_name || r.code}`, place: `${r.code} · Ward ${r.ward}`, stretch: r.code, by: r.updated_by_name ?? '', since: r.updated_at,
      facts: facts(['Length', `${Math.round(r.length_m)} m`]), note: '', photos: [], docs: [], lazyPhotos: true, url: `/api/stretches/${r.code}/approval`, choices: pair('Approve', 'approve', 'Reject', 'reject') })) };
  } },
  { kind: 'daily', may: () => allowed('daily.verify'), load: async () => {
    type E = { id: number; stretch_code: string; road_name?: string; ward?: number; log_date: string; quantities: Parameters<typeof workLine>[0]; labour: Record<string, number>; hindrances: { reason: string; hours: number }[]; remark: string; photos: string[]; late: boolean; submitted_by_name: string | null; submitted_at: string };
    const d = await api<{ entries: E[] }>('/api/daily/queue');
    return { more: d.entries.length >= 500, rows: d.entries.map((e): VRow => ({ key: `daily${e.id}`, kind: 'daily', id: String(e.id), title: `Daily log of ${fmtDate(e.log_date)}`, place: `${e.stretch_code}${e.road_name ? ` · ${e.road_name}` : ''}${e.ward ? ` · Ward ${e.ward}` : ''}`, stretch: e.stretch_code, by: e.submitted_by_name ?? '', since: e.submitted_at,
      result: e.late ? { label: 'Late entry', tone: 'due' } : undefined, facts: facts(['Work done', workLine(e.quantities)], ['People', people(e.labour)], ['Time lost', (e.hindrances ?? []).map((h) => `${h.hours} h ${hLabel(h.reason).toLowerCase()}`).join(', ')]),
      note: e.remark, photos: e.photos ?? [], docs: [], url: `/api/daily/${e.id}/decide`, choices: pair('Accept', 'accept', 'Return', 'return') })) };
  } },
  { kind: 'materials', may: () => allowed('materials.verify'), load: async () => {
    type R = { id: number; store_code: string; material_name: string; unit: string; needs_cert: boolean; qty: number; received_on: string; supplier: string; invoice_no: string; photos: string[]; cert_files: string[]; cert_ref: string; remark: string; submitted_by_name: string | null; submitted_at: string };
    const d = await api<{ receipts: R[] }>('/api/materials/receipts?view=verify');
    return { more: d.receipts.length >= 500, rows: d.receipts.map((r): VRow => ({ key: `materials${r.id}`, kind: 'materials', id: String(r.id), title: `${r.qty} ${r.unit} of ${r.material_name}`, place: `Store ${r.store_code} · received ${fmtDate(r.received_on)}`, stretch: '', by: r.submitted_by_name ?? '', since: r.submitted_at,
      result: r.needs_cert && !r.cert_files.length ? { label: 'No test certificate', tone: 'due' } : undefined, facts: facts(['Supplier', r.supplier], ['Invoice / challan', r.invoice_no], ['Certificate', r.cert_ref]), note: r.remark, photos: r.photos,
      docs: r.cert_files.map((id, n) => ({ id, name: `Test certificate ${n + 1}` })), url: `/api/materials/receipts/${r.id}/decide`, choices: pair('Accept', 'accept', 'Return', 'return'), rejectQty: { unit: r.unit, max: r.qty } })) };
  } },
  { kind: 'moves', may: () => allowedAny('materials.verify', 'materials.settings'), load: async () => {
    type M = { id: number; kind: string; material_name: string; unit: string; store_code: string; to_code: string | null; qty: number; moved_on: string; reason: string; photos: string[]; submitted_by_name: string | null; submitted_at: string };
    const d = await api<{ moves: M[] }>('/api/materials/moves?view=verify');
    const what: Record<string, string> = { transfer: 'Transfer', writeoff: 'Write-off', adjust: 'Adjust to stock check' };
    return { rows: d.moves.map((m): VRow => ({ key: `moves${m.id}`, kind: 'moves', id: String(m.id), title: `${what[m.kind] ?? m.kind}: ${m.kind === 'adjust' && m.qty > 0 ? '+' : ''}${m.qty} ${m.unit} of ${m.material_name}`, place: `Store ${m.store_code}${m.to_code ? ` to ${m.to_code}` : ''} · ${fmtDate(m.moved_on)}`, stretch: '', by: m.submitted_by_name ?? '', since: m.submitted_at,
      facts: [], note: m.reason, photos: m.photos ?? [], docs: [], url: `/api/materials/moves/${m.id}/decide`, choices: pair('Approve', 'accept', 'Reject', 'reject') })) };
  } },
  { kind: 'timed', may: () => true, load: async () => {
    type I = { id: number; name: string; stretch_code: string; road_name: string; period_label: string; due_on: string; done_on: string; done_by_name: string | null; note: string; late_days: number; can_check: boolean; history: { step: string; by: string; at: string }[] };
    const d = await api<{ items: I[] }>('/api/timed');
    return { rows: d.items.filter((i) => i.can_check).map((i): VRow => ({ key: `timed${i.id}`, kind: 'timed', id: String(i.id), title: i.name, place: i.stretch_code ? `${i.stretch_code}${i.road_name ? ` · ${i.road_name}` : ''}` : i.period_label, stretch: i.stretch_code, by: i.done_by_name ?? '', since: i.history.at(-1)?.at ?? null,
      result: i.late_days ? { label: `Done ${i.late_days} day${i.late_days === 1 ? '' : 's'} late`, tone: 'bad' } : { label: 'Done in time', tone: 'ok' }, facts: facts(['Due', fmtDate(i.due_on)], ['Done', fmtDate(i.done_on)]), note: i.note, photos: [], docs: [], url: `/api/timed/${i.id}/check`, choices: pair('Accept', 'accept', 'Return', 'return') })) };
  } },
  { kind: 'action', may: () => allowedAny('action.manage', 'reform.check'), load: async () => {
    type A = { id: number; ref: string; indicator: string; indicator_name: string; stretch_code: string | null; road_name: string | null; period: string; finding: string; severity: string; due_date: string; closure_note: string; closure_files: FileRef[]; done_at: string | null; done_by_name: string | null; can: { close: boolean } };
    const d = await api<{ actions: A[] }>('/api/actions?status=done');
    return { more: d.actions.length >= 500, rows: d.actions.filter((a) => a.can.close).map((a): VRow => ({ key: `action${a.id}`, kind: 'action', id: String(a.id), title: `${a.ref}: ${a.indicator} ${a.indicator_name}`, place: a.stretch_code ? `${a.stretch_code}${a.road_name ? ` · ${a.road_name}` : ''}` : `Whole project${a.period ? ` · ${a.period}` : ''}`, stretch: a.stretch_code ?? '', by: a.done_by_name ?? '', since: a.done_at,
      facts: facts(['Finding', a.finding], ['Severity', a.severity], ['Was due', fmtDate(a.due_date)]), note: a.closure_note, ...split(a.closure_files ?? []), url: `/api/actions/${a.id}/verify`, choices: pair('Checked: close it', 'close', 'Reopen', 'reopen') })) };
  } },
];

const days = (since: string | null) => (since ? Math.max(0, Math.floor((Date.now() - Date.parse(since)) / 86400000)) : 0);
const ago = (since: string | null) => { const n = days(since); return n === 0 ? 'today' : `${n} day${n === 1 ? '' : 's'}`; };

export function ToVerifyPage({ focus, onChanged, onOpenStretch }: { focus: VerifyFocus | null; onChanged: () => void; onOpenStretch: (code: string) => void }) {
  const [rows, setRows] = useState<VRow[] | null>(null);
  const [trouble, setTrouble] = useState<string[]>([]);
  const [cut, setCut] = useState<string[]>([]);
  const [kind, setKind] = useState<VKind | ''>(focus?.kind ?? '');
  const [text, setText] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [done, setDone] = useState('');
  const [tick, setTick] = useState(0);
  const wide = useWide();
  useEffect(() => {
    let live = true;
    const use = SOURCES.filter((s) => s.may());
    Promise.allSettled(use.map((s) => s.load())).then((r) => {
      if (!live) return;
      const name = (i: number) => KINDS.find((k) => k.key === use[i].kind)!.label;
      const all = r.flatMap((x) => (x.status === 'fulfilled' ? x.value.rows : [])).sort((a, b) => (a.since ?? '9').localeCompare(b.since ?? '9'));
      setTrouble(r.flatMap((x, i) => (x.status === 'rejected' ? [name(i)] : [])));
      setCut(r.flatMap((x, i) => (x.status === 'fulfilled' && x.value.more ? [name(i)] : [])));
      setRows(all);
      const want = focus?.id ? all.find((x) => x.kind === focus.kind && x.id === focus.id) : null;
      setSel((s) => (want && tick === 0 ? want.key : s && all.some((x) => x.key === s) ? s : null));
    });
    return () => { live = false; };
  }, [tick]);
  const list = useMemo(() => {
    const t = text.trim().toLowerCase();
    return (rows ?? []).filter((r) => (!kind || r.kind === kind) && (!t || `${r.title} ${r.place} ${r.by}`.toLowerCase().includes(t)));
  }, [rows, kind, text]);
  // on a wide screen something is always open: the chosen record, or the longest waiting one
  const cur = list.find((r) => r.key === sel) ?? (wide ? list[0] : undefined);
  const decided = (r: VRow, label: string) => {
    const i = list.findIndex((x) => x.key === r.key);
    setSel(list[i + 1]?.key ?? list[i - 1]?.key ?? null);
    setRows((x) => (x ?? []).filter((y) => y.key !== r.key));
    setDone(`Saved (${label.toLowerCase()}): ${r.title}`);
    onChanged();
  };
  const detail = (r: VRow) => <Detail key={r.key} r={r} onDone={(l) => decided(r, l)} onStale={() => setTick((t) => t + 1)} onOpenStretch={onOpenStretch} />;
  return (
    <div className="page tv">
      <div className="sc-head">
        <div><span className="ms-kicker">Your work</span><h2>To verify</h2><p className="muted small">Everything waiting for your decision, the longest waiting first.</p></div>
        <button className="ms-btn" onClick={() => { setDone(''); setTick((t) => t + 1); }}>Refresh</button>
      </div>
      {trouble.length > 0 && <p className="error">Could not be loaded: {trouble.join(', ')}. Select Refresh to try again.</p>}
      {cut.length > 0 && <p className="muted small">There are more than can be shown at once: {cut.join(', ')}. The rest appear after you refresh, once these are decided.</p>}
      {done && <p className="tv-done" role="status"><Icon name="check" size={16} /> {done}</p>}
      {!rows ? <p className="muted">Loading…</p> : !rows.length ? (!trouble.length && <section className="dsec"><div className="all-good">Nothing is waiting for you.</div></section>) : (
        <>
          <div className="tv-bar">
            <div className="tv-kinds" role="group" aria-label="Kind of record">
              <button className={!kind ? 'on' : ''} aria-pressed={!kind} onClick={() => setKind('')}>All <b>{rows.length}</b></button>
              {KINDS.filter((k) => k.key === kind || rows.some((r) => r.kind === k.key)).map((k) => <button key={k.key} className={kind === k.key ? 'on' : ''} aria-pressed={kind === k.key} onClick={() => setKind(k.key)}>{k.label} <b>{rows.filter((r) => r.kind === k.key).length}</b></button>)}
            </div>
            <input type="search" placeholder="Search name, work stretch, person" value={text} onChange={(e) => setText(e.target.value)} aria-label="Search the list" />
          </div>
          <div className="tv-cols">
            <ul className="tv-list">
              {!list.length && <li className="muted small tv-none">Nothing here. Choose All to see the rest.</li>}
              {list.map((r) => (
                <li key={r.key}>
                  <button className={`tv-row ${cur?.key === r.key ? 'on' : ''}`} aria-expanded={cur?.key === r.key} onClick={() => setSel(!wide && sel === r.key ? null : r.key)}>
                    <span className="tv-kind">{KINDS.find((k) => k.key === r.kind)!.one}</span>
                    <span className={`tv-age ${days(r.since) > 7 ? 'bad-t' : ''}`}>{ago(r.since)}</span>
                    <b>{r.title}</b>
                    <span className="muted small">{r.place}{r.by ? ` · ${r.by}` : ''} <FlagChip n={r.checks?.filter((c) => !c.ok).length} /></span>
                  </button>
                  {!wide && cur?.key === r.key && detail(r)}
                </li>
              ))}
            </ul>
            {wide && cur && <aside className="tv-side" aria-label="The chosen record">{detail(cur)}</aside>}
          </div>
        </>
      )}
    </div>
  );
}

function Detail({ r, onDone, onStale, onOpenStretch }: { r: VRow; onDone: (label: string) => void; onStale: () => void; onOpenStretch: (code: string) => void }) {
  const [note, setNote] = useState('');
  const [qty, setQty] = useState('');
  const [why, setWhy] = useState('');
  const [blocked, setBlocked] = useState(false);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [photos, setPhotos] = useState<string[] | null>(r.lazyPhotos ? null : r.photos);
  useEffect(() => {
    if (!r.lazyPhotos) return;
    let live = true;
    api<{ history: { at: string; kind: string; photos: string[] }[] }>(`/api/stretches/${r.stretch}/history`)
      .then((h) => live && setPhotos([...h.history].filter((x) => x.kind === 'status' && x.photos.length).sort((a, b) => b.at.localeCompare(a.at))[0]?.photos ?? []))
      .catch(() => live && setPhotos([]));
    return () => { live = false; };
  }, []);
  const rejected = Number(qty) || 0;
  const go = async (c: Choice) => {
    setBusy(true); setMsg('');
    try {
      await api(r.url, { decision: c.decision, note: note.trim(), ...(r.rejectQty && c.decision === 'accept' ? { rejected_qty: rejected } : {}), ...(blocked && why.trim() ? { override_reason: why.trim() } : {}) });
      onDone(c.label.replace(/:.*$/, ''));
    } catch (e) {
      const m = (e as Error).message;
      setMsg(m); setBusy(false);
      if (allowed('override') && ((e as ApiError).code === 'GATE_BLOCK' || /override/i.test(m))) setBlocked(true);
      if (/already (been )?(decided|verified|reviewed)|not waiting/i.test(m)) onStale();
    }
  };
  const needs = r.choices.find((c) => c.needsNote);
  return (
    <div className="tv-det">
      <div className="tv-det-h">
        <span className="muted small">{KINDS.find((k) => k.key === r.kind)!.one}</span>
        <h3>{r.title}</h3>
        <span className="small">{r.place}</span>
        <span className="muted small">{r.by ? `By ${r.by}` : ''}{r.since ? `${r.by ? ' · ' : ''}waiting since ${fmtTime(r.since)}` : ''}</span>
      </div>
      {r.result && <span className={`pchip ${r.result.tone}`}>{r.result.label}</span>}
      {r.facts.length > 0 && <dl className="tv-facts">{r.facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
      {r.note && <p className="tv-note">“{r.note}”</p>}
      {photos === null ? <p className="muted small">Loading photos…</p> : photos.length > 0 && <div className="tv-photos">{photos.map((p, i) => <a key={p} href={`/api/files/${p}`} target="_blank" rel="noreferrer"><img src={`/api/files/${p}`} alt={`Photo ${i + 1}`} loading="lazy" /></a>)}</div>}
      {r.docs.map((d) => <a key={d.id} className="tv-doc" href={`/api/files/${d.id}`} target="_blank" rel="noreferrer">{d.name}</a>)}
      {photos !== null && !photos.length && !r.docs.length && <p className="muted small">No photo or document is attached.</p>}
      <PartsView parts={r.parts} suggested={r.suggested} result={r.rawResult ?? ''} />
      <ChecksBox checks={r.checks} />
      {(r.steps ?? []).filter((s) => s.step !== 'submitted').map((s, i) => <p key={i} className="small tv-step"><b>{{ checked: 'Super-checked', approved: 'Approved', returned: 'Returned' }[s.step] ?? s.step}</b> by {s.by_name ?? 'someone'}, {fmtTime(s.at)}{s.note ? `: “${s.note}”` : ''}</p>)}
      {r.stretch && <button className="ms-btn sm" onClick={() => onOpenStretch(r.stretch)}>Open work stretch {r.stretch}</button>}
      <div className="tv-act">
        {r.rejectQty && <label className="field">Damaged or rejected quantity ({r.rejectQty.unit})<input type="number" min={0} max={r.rejectQty.max} step="any" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="0" /></label>}
        <label className="field">Note{needs ? ` (needed to ${needs.label.charAt(0).toLowerCase()}${needs.label.slice(1)})` : ''}<textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        {blocked && <label className="field">Reason to override<input value={why} onChange={(e) => setWhy(e.target.value)} /></label>}
        {msg && <p className="error" role="alert">{msg}</p>}
        <div className="row-btns">{r.choices.map((c) => <button key={c.decision} className={`btn ${c.tone ?? ''}`} disabled={busy || (!!c.needsNote && !note.trim()) || (c.decision === 'accept' && rejected > 0 && !note.trim())} onClick={() => go(c)}>{c.label}</button>)}</div>
      </div>
    </div>
  );
}
