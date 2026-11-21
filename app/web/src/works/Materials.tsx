/**
 * Material tracking screens.
 *  MaterialsPage (Works → Materials): material received at the site stores (record, verify, test certificates),
 *    transfers between stores, write-offs and adjustments to a stock check, the monthly stock check, and the material list
 *    with norms, wastage allowances and the start date.
 *  MaterialRecon (Reports → Material reconciliation): received, used, what the work should have used, stock and flags.
 */
import { useEffect, useMemo, useState } from 'react';
import { MATERIAL_BASIS, MATERIAL_GROUPS, STOCK_CHECK_DAYS, type Material } from 'shared';
import { api } from '../api.ts';
import { Icon } from '../ui.tsx';
import { KpiCard, nf } from '../charts.tsx';
import { allowed } from '../perm.ts';
import { QuickPhotos } from './CardParts.tsx';
import { fmtDate, fmtTime, uploadFile, useGps, type Uploaded } from './util.tsx';

interface Store { id: number | null; code: string; name: string; wards: number[] | null; access: boolean }
interface Info { materials: Material[]; start_date: string | null; stores: Store[]; today: string; can: { receive: boolean; verify: boolean; settings: boolean } }
interface Receipt {
  id: number; package_id: number | null; store_code: string; material_id: number; material_name: string; unit: string; needs_cert: boolean;
  qty: number; rejected_qty: number; received_on: string; supplier: string; invoice_no: string; photos: string[]; cert_files: string[]; cert_ref: string; remark: string;
  status: 'submitted' | 'accepted' | 'returned'; submitted_by: string; submitted_by_name: string | null; submitted_at: string; decided_by_name: string | null; decided_at: string | null; decision_note: string;
}
interface ReconRow {
  id: number; name: string; unit: string; grp: string; basis: string; wastage_pct: number | null; needs_cert: boolean;
  received: number; rejected: number; certified: number; uncertified: number; used: number; norm: number; stock: number; wastage: number | null;
  pending_receipts: number; counted: number | null; count_diff: number | null; flags: string[];
  moved_in: number; moved_out: number; written_off: number; adjusted: number; pending_moves: number;
}
interface Move {
  id: number; kind: 'transfer' | 'writeoff' | 'adjust'; material_id: number; material_name: string; unit: string; pkg: number | null; to_pkg: number | null; store_code: string; to_code: string | null;
  qty: number; cert_qty: number; moved_on: string; reason: string; photos: string[]; count_id: number | null; status: 'submitted' | 'accepted' | 'rejected';
  submitted_by: string; submitted_by_name: string | null; submitted_at: string; decided_by_name: string | null; decided_at: string | null; decision_note: string;
}
interface Recon { store: { id: number | null; code: string; name: string }; upto: string; start_date: string | null; last_count: { counted_on: string; by: string | null; note: string } | null; count_due: boolean; rows: ReconRow[]; flagged: number }

const FLAG: Record<string, [string, 'bad' | 'due' | 'none']> = {
  used_over_received: ['Used more than received', 'bad'], over_allowance: ['Wastage over the allowance', 'bad'], no_certificate: ['Stock without test certificate', 'due'],
  count_differs: ['Stock check differs', 'bad'], no_allowance: ['No allowance set', 'none'],
};
const sid = (id: number | null) => String(id ?? 0);
const chip = (s: Receipt['status']) => (s === 'accepted' ? 'ok' : s === 'returned' ? 'bad' : 'wait');
const stLabel = (s: Receipt['status']) => (s === 'accepted' ? 'Accepted' : s === 'returned' ? 'Returned for correction' : 'Waiting for verification');

function useInfo(tick = 0) {
  const [d, setD] = useState<Info | null>(null);
  useEffect(() => { api<Info>('/api/materials').then(setD); }, [tick]);
  return d;
}

// ---------------- Works → Materials ----------------
type View = 'receipts' | 'moves' | 'count' | 'list';
export function MaterialsPage({ initialView, meId }: { initialView?: string; meId: string }) {
  const [tick, setTick] = useState(0);
  const d = useInfo(tick);
  const [view, setView] = useState<View>((initialView as View) || 'receipts');
  if (!d) return <div className="page"><p className="muted">Loading…</p></div>;
  const views: [View, string, string][] = [['receipts', 'Material received', 'works'], ['moves', 'Transfers and write-offs', 'boundary'], ...(d.can.verify ? [['count', 'Stock check', 'check'] as [View, string, string]] : []), ['list', 'Material list and norms', 'pencil']];
  return (
    <div className="page dash mat-page">
      <div className="dash-hero no-print">
        <div className="dash-hero-text">
          <span className="dash-kicker">Materials</span>
          <h2>Material received, used and in stock</h2>
          <span className="dash-asof">Deliveries to each package store are recorded with the invoice and test certificate and checked by the AEE. Material used comes from the accepted daily logs.</span>
        </div>
      </div>
      {!d.start_date && (
        <section className="dsec mat-start">
          <b>Material tracking has not started yet.</b>{' '}
          {d.can.settings ? 'Set the start date (Material list and norms) when the stores are ready. Daily logs before it are not counted against stock.' : 'The PMU or the Commissioner sets the start date. Deliveries can already be recorded.'}
        </section>
      )}
      <nav className="dash-tabs no-print">{views.map(([k, l, ic]) => <button key={k} className={view === k ? 'on' : ''} onClick={() => setView(k)}><Icon name={ic} />{l}</button>)}</nav>
      {view === 'receipts' && <Receipts d={d} meId={meId} onChanged={() => setTick((t) => t + 1)} />}
      {view === 'moves' && <Moves d={d} meId={meId} />}
      {view === 'count' && <StockCheck d={d} />}
      {view === 'list' && <MaterialList d={d} onChanged={() => setTick((t) => t + 1)} />}
    </div>
  );
}

function StorePick({ stores, value, onChange, all }: { stores: Store[]; value: string; onChange: (v: string) => void; all?: boolean }) {
  if (stores.length < 2 && !all) return null;
  return (
    <label className="field">Store
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {all && <option value="">All stores</option>}
        {stores.map((s) => <option key={sid(s.id)} value={sid(s.id)}>{s.id == null ? s.name : `${s.code} · ${s.name}`}</option>)}
      </select>
    </label>
  );
}

function Receipts({ d, meId, onChanged }: { d: Info; meId: string; onChanged: () => void }) {
  const [view, setView] = useState<'verify' | 'all' | 'mine'>(d.can.verify ? 'verify' : d.can.receive ? 'mine' : 'all');
  const [store, setStore] = useState('');
  const [rows, setRows] = useState<Receipt[] | null>(null);
  const [tick, setTick] = useState(0);
  const [form, setForm] = useState<Receipt | 'new' | null>(null);
  useEffect(() => { setRows(null); api<{ receipts: Receipt[] }>(`/api/materials/receipts?view=${view}${store ? `&package=${store}` : ''}`).then((r) => setRows(r.receipts)); }, [view, store, tick]);
  const reload = () => { setTick((t) => t + 1); onChanged(); };
  return (
    <section className="dsec">
      <div className="dsec-head">
        <div className="dsec-titles"><span className="dsec-ico"><Icon name="works" /></span><div>
          <h3>Material received at site</h3>
          <div className="dsec-sub">Only accepted quantity (less anything rejected or damaged) counts as stock. Material that needs a test certificate cannot be used without one.</div>
        </div></div>
        {d.can.receive && !form && <button className="btn primary" onClick={() => setForm('new')}>+ Material received</button>}
      </div>
      {form && <ReceiptForm d={d} was={form === 'new' ? null : form} onDone={(ch) => { setForm(null); if (ch) reload(); }} />}
      <div className="mat-bar">
        <div className="seg">
          {d.can.verify && <button className={view === 'verify' ? 'on' : ''} onClick={() => setView('verify')}>To verify</button>}
          {d.can.receive && <button className={view === 'mine' ? 'on' : ''} onClick={() => setView('mine')}>Recorded by me</button>}
          <button className={view === 'all' ? 'on' : ''} onClick={() => setView('all')}>All</button>
        </div>
        <StorePick stores={d.stores} value={store} onChange={setStore} all />
      </div>
      {!rows ? <p className="muted">Loading…</p> : rows.length ? rows.map((r) => (
        <ReceiptCard key={r.id} r={r} canVerify={d.can.verify && view !== 'mine' && (r.submitted_by !== meId || allowed('compliance.verify_own'))}
          canCert={d.can.receive || d.can.verify} canCorrect={d.can.settings} onEdit={r.submitted_by === meId && r.status !== 'accepted' ? () => setForm(r) : undefined} onChanged={reload} />
      )) : <p className="muted">{view === 'verify' ? 'Nothing waiting. All material received in your area is checked.' : 'No material recorded yet.'}</p>}
    </section>
  );
}

function ReceiptForm({ d, was, onDone }: { d: Info; was: Receipt | null; onDone: (changed: boolean) => void }) {
  const mine = d.stores.filter((s) => s.access);
  const mats = d.materials.filter((m) => m.active);
  const [f, setF] = useState({
    package_id: was ? sid(was.package_id) : sid(mine[0]?.id ?? null), material_id: was?.material_id ?? mats[0]?.id ?? 0, qty: was ? String(was.qty) : '',
    received_on: was?.received_on ?? d.today, supplier: was?.supplier ?? '', invoice_no: was?.invoice_no ?? '', cert_ref: was?.cert_ref ?? '', remark: was?.remark ?? '',
  });
  const [photos, setPhotos] = useState<Uploaded[]>((was?.photos ?? []).map((id) => ({ id, name: '', kind: 'photo' as const })));
  const [certs, setCerts] = useState<Uploaded[]>((was?.cert_files ?? []).map((id) => ({ id, name: 'Test certificate', kind: 'document' as const })));
  const { gps, state: gpsState } = useGps(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const m = mats.find((x) => x.id === Number(f.material_id));
  const save = async () => {
    setBusy(true); setMsg('');
    try {
      await api('/api/materials/receipts', {
        ...(was ? { id: was.id } : {}), package_id: f.package_id === '0' ? null : Number(f.package_id), material_id: Number(f.material_id), qty: Number(f.qty),
        received_on: f.received_on, supplier: f.supplier, invoice_no: f.invoice_no, photos: photos.map((p) => p.id), cert_files: certs.map((c) => c.id), cert_ref: f.cert_ref, remark: f.remark,
      });
      onDone(true);
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  if (!mine.length) return <p className="warn">No store is in your area. Ask the admin to set your wards, or the PMU to set the package wards.</p>;
  return (
    <div className="daily-form mat-form">
      {was?.status === 'returned' && was.decision_note && <p className="warn small">Returned: {was.decision_note}</p>}
      <div className="daily-grid">
        {mine.length > 1 && <label className="field">Store<select value={f.package_id} onChange={(e) => setF({ ...f, package_id: e.target.value })}>{mine.map((s) => <option key={sid(s.id)} value={sid(s.id)}>{s.code} · {s.name}</option>)}</select></label>}
        <label className="field">Material<select value={f.material_id} onChange={(e) => setF({ ...f, material_id: Number(e.target.value) })}>
          {MATERIAL_GROUPS.map((g) => <optgroup key={g.key} label={g.label}>{mats.filter((x) => x.grp === g.key).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>)}
        </select></label>
        <label className="field">Quantity{m ? ` (${m.unit})` : ''}<input type="number" inputMode="decimal" min={0} value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></label>
        <label className="field">Date received<input type="date" value={f.received_on} max={d.today} onChange={(e) => setF({ ...f, received_on: e.target.value })} /></label>
        <label className="field">Supplier<input value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} /></label>
        <label className="field">Invoice / challan no.<input value={f.invoice_no} onChange={(e) => setF({ ...f, invoice_no: e.target.value })} /></label>
      </div>
      <h4>Photos of the delivery and challan</h4>
      <QuickPhotos photos={photos} setPhotos={setPhotos} gps={gps} gpsState={gpsState} />
      <h4>Test certificate{m?.needs_cert ? '' : ' (not needed for this material)'}</h4>
      <CertPicker files={certs} setFiles={setCerts} />
      <div className="daily-grid">
        <label className="field">Certificate no. / lab<input value={f.cert_ref} onChange={(e) => setF({ ...f, cert_ref: e.target.value })} placeholder="e.g. ISI test report 4471" /></label>
        <label className="field">Remarks<input value={f.remark} onChange={(e) => setF({ ...f, remark: e.target.value })} /></label>
      </div>
      {m?.needs_cert && !certs.length && <p className="warn small">Without a test certificate this material can be stocked but not used. You can add the certificate later.</p>}
      {msg && <p className="error">{msg}</p>}
      <div className="row-btns">
        <button className="btn" onClick={() => onDone(false)}>Cancel</button>
        <button className="btn primary" disabled={busy || !(Number(f.qty) > 0)} onClick={save}>{busy ? 'Saving…' : was ? 'Submit again' : 'Submit'}</button>
      </div>
    </div>
  );
}

function CertPicker({ files, setFiles }: { files: Uploaded[]; setFiles: (f: Uploaded[]) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return (
    <div className="qphotos">
      {files.map((c) => <span key={c.id} className="pchip ok"><a href={`/api/files/${c.id}`} target="_blank" rel="noreferrer">{c.name || 'Certificate'}</a> <button className="link" aria-label="Remove" onClick={() => setFiles(files.filter((x) => x.id !== c.id))}>×</button></span>)}
      <label className="btn ghost">{busy ? 'Adding…' : '+ Add certificate (PDF or photo)'}
        <input type="file" accept="application/pdf,image/*" hidden onChange={async (e) => {
          const file = e.target.files?.[0]; e.target.value = '';
          if (!file) return;
          setBusy(true); setErr('');
          try { setFiles([...files, await uploadFile(file, 'document', null)]); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
        }} />
      </label>
      {err && <span className="error small">{err}</span>}
    </div>
  );
}

function ReceiptCard({ r, canVerify, canCert, canCorrect, onEdit, onChanged }: { r: Receipt; canVerify: boolean; canCert: boolean; canCorrect?: boolean; onEdit?: () => void; onChanged: () => void }) {
  const [mode, setMode] = useState<'' | 'accept' | 'return' | 'cert' | 'correct'>('');
  const [cq, setCq] = useState({ qty: String(r.qty), rej: String(r.rejected_qty) });
  const [hist, setHist] = useState<{ at: string; action: string; note: string; name: string | null }[] | null>(null);
  const [note, setNote] = useState('');
  const [rej, setRej] = useState('');
  const [certs, setCerts] = useState<Uploaded[]>([]);
  const [ref, setRef] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const act = async (url: string, body: object) => {
    setBusy(true); setMsg('');
    try { await api(url, body); setMode(''); onChanged(); } catch (x) { setMsg((x as Error).message); } finally { setBusy(false); }
  };
  const net = r.qty - r.rejected_qty;
  return (
    <div className={`daily-entry st-${r.status}`}>
      <div className="daily-entry-head">
        <b>{r.material_name}</b><span>{nf(r.qty, 2)} {r.unit}{r.rejected_qty ? ` (${nf(r.rejected_qty, 2)} rejected, ${nf(net, 2)} stocked)` : ''}</span>
        <span className="muted">{r.store_code} · {fmtDate(r.received_on)}</span>
        <span className={`pchip ${chip(r.status)}`}>{stLabel(r.status)}</span>
        {r.needs_cert && (r.cert_files.length ? <span className="pchip ok">Test certificate</span> : <span className="pchip due">No test certificate</span>)}
      </div>
      <div className="small muted">{[r.supplier, r.invoice_no && `Invoice ${r.invoice_no}`, r.cert_ref && `Certificate ${r.cert_ref}`].filter(Boolean).join(' · ')}{r.remark ? ` · “${r.remark}”` : ''}</div>
      {(r.photos.length > 0 || r.cert_files.length > 0) && (
        <div className="daily-photos">
          {r.photos.map((p) => <a key={p} href={`/api/files/${p}`} target="_blank" rel="noreferrer"><img src={`/api/files/${p}`} alt="Delivery photo" /></a>)}
          {r.cert_files.map((c, i) => <a key={c} className="pchip none" href={`/api/files/${c}`} target="_blank" rel="noreferrer">Certificate {i + 1}</a>)}
        </div>
      )}
      <div className="small muted">By {r.submitted_by_name ?? '—'}, {fmtTime(r.submitted_at)}{r.decided_at ? ` · ${r.status === 'accepted' ? 'accepted' : 'returned'} by ${r.decided_by_name ?? '—'}, ${fmtTime(r.decided_at)}` : ''}</div>
      {r.decision_note && <div className={r.status === 'returned' ? 'warn small' : 'small'}>Note: {r.decision_note}</div>}
      {msg && <p className="error small">{msg}</p>}
      <div className="row-btns">
        {onEdit && <button className="btn ghost" onClick={onEdit}>{r.status === 'returned' ? 'Correct and submit again' : 'Change'}</button>}
        {canCert && r.needs_cert && !r.cert_files.length && !mode && <button className="btn ghost" onClick={() => setMode('cert')}>Add test certificate</button>}
        {canCorrect && r.status === 'accepted' && !mode && <button className="btn ghost" onClick={() => setMode('correct')}>Correct…</button>}
        <button className="link small" onClick={() => (hist ? setHist(null) : api<{ events: NonNullable<typeof hist> }>(`/api/materials/receipts/${r.id}/history`).then((x) => setHist(x.events)))}>{hist ? 'Hide history' : 'History'}</button>
        {canVerify && r.status === 'submitted' && !mode && (<>
          <button className="btn primary" disabled={busy} onClick={() => setMode('accept')}>Accept…</button>
          <button className="btn" disabled={busy} onClick={() => setMode('return')}>Return…</button>
        </>)}
      </div>
      {mode === 'accept' && (
        <div className="daily-decide">
          <input type="number" min={0} max={r.qty} placeholder={`Rejected / damaged (${r.unit}), if any`} value={rej} onChange={(x) => setRej(x.target.value)} />
          <input placeholder={Number(rej) > 0 ? 'Why rejected / what was damaged?' : 'Note (optional)'} value={note} onChange={(x) => setNote(x.target.value)} />
          <button className="btn" onClick={() => setMode('')}>Cancel</button>
          <button className="btn primary" disabled={busy || (Number(rej) > 0 && !note.trim())} onClick={() => act(`/api/materials/receipts/${r.id}/decide`, { decision: 'accept', rejected_qty: Number(rej) || 0, note })}>Accept</button>
        </div>
      )}
      {mode === 'return' && (
        <div className="daily-decide">
          <input placeholder="What needs correcting?" value={note} onChange={(x) => setNote(x.target.value)} />
          <button className="btn" onClick={() => setMode('')}>Cancel</button>
          <button className="btn primary" disabled={busy || !note.trim()} onClick={() => act(`/api/materials/receipts/${r.id}/decide`, { decision: 'return', note })}>Return</button>
        </div>
      )}
      {hist && <ul className="pj-list small">{hist.map((h, i) => <li key={i}><span className="pchip none">{fmtTime(h.at)}</span><span>{h.action}{h.note ? `: ${h.note}` : ''}</span><span className="muted">{h.name}</span></li>)}</ul>}
      {mode === 'correct' && (
        <div className="daily-decide">
          <input type="number" min={0} placeholder={`Received (${r.unit})`} value={cq.qty} onChange={(x) => setCq({ ...cq, qty: x.target.value })} />
          <input type="number" min={0} placeholder="Rejected" value={cq.rej} onChange={(x) => setCq({ ...cq, rej: x.target.value })} />
          <input placeholder="Reason for the correction" value={note} onChange={(x) => setNote(x.target.value)} />
          <button className="btn" onClick={() => setMode('')}>Cancel</button>
          <button className="btn primary" disabled={busy || note.trim().length < 5 || !(Number(cq.qty) > 0)} onClick={() => act(`/api/materials/receipts/${r.id}/correct`, { qty: Number(cq.qty), rejected_qty: Number(cq.rej) || 0, reason: note })}>Save correction</button>
        </div>
      )}
      {mode === 'cert' && (
        <div className="daily-decide">
          <CertPicker files={certs} setFiles={setCerts} />
          <input placeholder="Certificate no. / lab" value={ref} onChange={(x) => setRef(x.target.value)} />
          <button className="btn" onClick={() => setMode('')}>Cancel</button>
          <button className="btn primary" disabled={busy || !certs.length} onClick={() => act(`/api/materials/receipts/${r.id}/certificate`, { cert_files: certs.map((c) => c.id), cert_ref: ref })}>Save</button>
        </div>
      )}
    </div>
  );
}

const moveLine = (x: ReconRow) => [
  x.moved_in ? `+${nf(x.moved_in, 2)} transferred in` : '', x.moved_out ? `−${nf(x.moved_out, 2)} transferred out` : '',
  x.written_off ? `−${nf(x.written_off, 2)} written off` : '', x.adjusted ? `${x.adjusted > 0 ? '+' : '−'}${nf(Math.abs(x.adjusted), 2)} adjusted to stock check` : '',
  x.pending_moves ? `${x.pending_moves} movement${x.pending_moves === 1 ? '' : 's'} waiting` : '',
].filter(Boolean).join(' · ');

const MOVE_LABEL = { transfer: 'Transfer', writeoff: 'Write-off', adjust: 'Adjustment to stock check' } as const;
function Moves({ d, meId }: { d: Info; meId: string }) {
  const canApprove = d.can.verify || d.can.settings;
  const [view, setView] = useState<'verify' | 'all'>(canApprove ? 'verify' : 'all');
  const [rows, setRows] = useState<Move[] | null>(null);
  const [tick, setTick] = useState(0);
  const [form, setForm] = useState(false);
  useEffect(() => { setRows(null); api<{ moves: Move[] }>(`/api/materials/moves?view=${view}`).then((r) => setRows(r.moves)); }, [view, tick]);
  return (
    <section className="dsec">
      <div className="dsec-head">
        <div className="dsec-titles"><span className="dsec-ico"><Icon name="boundary" /></span><div>
          <h3>Transfers, write-offs and adjustments</h3>
          <div className="dsec-sub">Stock changes only once approved: transfers and write-offs by the AEE / DEE, adjustments to a stock check by the PMU / Commissioner. Never by the person who recorded it.</div>
        </div></div>
        {(d.can.receive || d.can.verify) && !form && <button className="btn primary" onClick={() => setForm(true)}>+ Transfer or write-off</button>}
      </div>
      {form && <MoveForm d={d} onDone={(ch) => { setForm(false); if (ch) setTick((t) => t + 1); }} />}
      <div className="mat-bar">
        <div className="seg">
          {canApprove && <button className={view === 'verify' ? 'on' : ''} onClick={() => setView('verify')}>To approve</button>}
          <button className={view === 'all' ? 'on' : ''} onClick={() => setView('all')}>All</button>
        </div>
      </div>
      {!rows ? <p className="muted">Loading…</p> : rows.length ? rows.map((m) => (
        <MoveCard key={m.id} m={m} canDecide={view === 'verify' && m.status === 'submitted' && (m.submitted_by !== meId || allowed('compliance.verify_own')) && (m.kind === 'adjust' ? d.can.settings : d.can.verify)} onChanged={() => setTick((t) => t + 1)} />
      )) : <p className="muted">{view === 'verify' ? 'Nothing waiting for your approval.' : 'No transfers, write-offs or adjustments yet.'}</p>}
    </section>
  );
}

function MoveForm({ d, onDone }: { d: Info; onDone: (changed: boolean) => void }) {
  const mine = d.stores.filter((s) => s.access);
  const mats = d.materials.filter((m) => m.active);
  const [f, setF] = useState({ kind: 'transfer' as 'transfer' | 'writeoff', from: sid(mine[0]?.id ?? null), to: '', material_id: mats[0]?.id ?? 0, qty: '', moved_on: d.today, reason: '' });
  const [photos, setPhotos] = useState<Uploaded[]>([]);
  const { gps, state: gpsState } = useGps(true);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const others = d.stores.filter((s) => sid(s.id) !== f.from && s.id != null);
  const m = mats.find((x) => x.id === Number(f.material_id));
  const save = async () => {
    setBusy(true); setMsg('');
    try {
      await api('/api/materials/moves', { kind: f.kind, material_id: Number(f.material_id), from: f.from === '0' ? null : Number(f.from), to: f.kind === 'transfer' ? Number(f.to || others[0]?.id) : null, qty: Number(f.qty), moved_on: f.moved_on, reason: f.reason, photos: photos.map((p) => p.id) });
      onDone(true);
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  if (!mine.length) return <p className="warn">No store is in your area.</p>;
  return (
    <div className="daily-form mat-form">
      <div className="seg">
        <button className={f.kind === 'transfer' ? 'on' : ''} disabled={d.stores.length < 2} onClick={() => setF({ ...f, kind: 'transfer' })}>Transfer to another store</button>
        <button className={f.kind === 'writeoff' ? 'on' : ''} onClick={() => setF({ ...f, kind: 'writeoff' })}>Write off (damaged / lost in store)</button>
      </div>
      {d.stores.length < 2 && <p className="muted small">Transfers need two or more package stores.</p>}
      <div className="daily-grid">
        <label className="field">{f.kind === 'transfer' ? 'From store' : 'Store'}<select value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })}>{mine.map((s) => <option key={sid(s.id)} value={sid(s.id)}>{s.code}</option>)}</select></label>
        {f.kind === 'transfer' && <label className="field">To store<select value={f.to || sid(others[0]?.id ?? null)} onChange={(e) => setF({ ...f, to: e.target.value })}>{others.map((s) => <option key={sid(s.id)} value={sid(s.id)}>{s.code} · {s.name}</option>)}</select></label>}
        <label className="field">Material<select value={f.material_id} onChange={(e) => setF({ ...f, material_id: Number(e.target.value) })}>
          {MATERIAL_GROUPS.map((g) => <optgroup key={g.key} label={g.label}>{mats.filter((x) => x.grp === g.key).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>)}
        </select></label>
        <label className="field">Quantity{m ? ` (${m.unit})` : ''}<input type="number" inputMode="decimal" min={0} value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></label>
        <label className="field">Date<input type="date" value={f.moved_on} max={d.today} onChange={(e) => setF({ ...f, moved_on: e.target.value })} /></label>
      </div>
      <label className="field">Reason<input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder={f.kind === 'transfer' ? 'e.g. Needed at the south zone site, north has extra' : 'e.g. Cover cracked while unloading in the store'} /></label>
      {f.kind === 'writeoff' && <><h4>Photos of the damage</h4><QuickPhotos photos={photos} setPhotos={setPhotos} gps={gps} gpsState={gpsState} /></>}
      {msg && <p className="error">{msg}</p>}
      <div className="row-btns">
        <button className="btn" onClick={() => onDone(false)}>Cancel</button>
        <button className="btn primary" disabled={busy || !(Number(f.qty) > 0) || f.reason.trim().length < 5} onClick={save}>{busy ? 'Saving…' : 'Send for approval'}</button>
      </div>
    </div>
  );
}

function MoveCard({ m, canDecide, onChanged }: { m: Move; canDecide: boolean; onChanged: () => void }) {
  const [mode, setMode] = useState<'' | 'reject'>('');
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const decide = async (decision: 'accept' | 'reject') => {
    setBusy(true); setMsg('');
    try { await api(`/api/materials/moves/${m.id}/decide`, { decision, note }); onChanged(); } catch (x) { setMsg((x as Error).message); } finally { setBusy(false); }
  };
  const st = m.status === 'accepted' ? ['ok', 'Approved'] : m.status === 'rejected' ? ['bad', 'Rejected'] : ['wait', 'Waiting for approval'];
  return (
    <div className={`daily-entry st-${m.status === 'rejected' ? 'returned' : m.status}`}>
      <div className="daily-entry-head">
        <b>{MOVE_LABEL[m.kind]}</b>
        <span><b>{m.material_name}</b> {m.qty > 0 && m.kind === 'adjust' ? '+' : ''}{nf(m.qty, 2)} {m.unit}</span>
        <span className="muted">{m.kind === 'transfer' ? `${m.store_code} → ${m.to_code}` : m.store_code} · {fmtDate(m.moved_on)}</span>
        <span className={`pchip ${st[0]}`}>{st[1]}</span>
      </div>
      <div className="small">{m.reason}</div>
      {m.photos.length > 0 && <div className="daily-photos">{m.photos.map((p) => <a key={p} href={`/api/files/${p}`} target="_blank" rel="noreferrer"><img src={`/api/files/${p}`} alt="Photo" /></a>)}</div>}
      <div className="small muted">By {m.submitted_by_name ?? '—'}, {fmtTime(m.submitted_at)}{m.decided_at ? ` · ${m.status === 'accepted' ? 'approved' : 'rejected'} by ${m.decided_by_name ?? '—'}, ${fmtTime(m.decided_at)}` : ''}</div>
      {m.decision_note && <div className={m.status === 'rejected' ? 'warn small' : 'small'}>Note: {m.decision_note}</div>}
      {msg && <p className="error small">{msg}</p>}
      {canDecide && !mode && (
        <div className="row-btns">
          <button className="btn primary" disabled={busy} onClick={() => decide('accept')}>Approve</button>
          <button className="btn" disabled={busy} onClick={() => setMode('reject')}>Reject…</button>
        </div>
      )}
      {mode === 'reject' && (
        <div className="daily-decide">
          <input placeholder="Why is it rejected?" value={note} onChange={(x) => setNote(x.target.value)} />
          <button className="btn" onClick={() => setMode('')}>Cancel</button>
          <button className="btn primary" disabled={busy || !note.trim()} onClick={() => decide('reject')}>Reject</button>
        </div>
      )}
    </div>
  );
}

function StockCheck({ d }: { d: Info }) {
  const mine = d.stores.filter((s) => s.access);
  const [store, setStore] = useState(sid(mine[0]?.id ?? null));
  const [rec, setRec] = useState<Recon | null>(null);
  const [hist, setHist] = useState<{ id: number; counted_on: string; counts: Record<string, number>; book: Record<string, number>; note: string; counted_by_name: string | null }[]>([]);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [day, setDay] = useState(d.today);
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState('');
  const [tick, setTick] = useState(0);
  const [adj, setAdj] = useState<{ id: number; reason: string } | null>(null);
  const proposeAdj = async () => { setMsg(''); try { await api(`/api/materials/counts/${adj!.id}/adjust`, { reason: adj!.reason }); setAdj(null); setMsg('Adjustment sent to the PMU / Commissioner for approval.'); } catch (e) { setMsg((e as Error).message); } };
  useEffect(() => {
    setRec(null);
    api<{ stores: Recon[] }>(`/api/materials/reconciliation?package=${store}`).then((r) => setRec(r.stores[0]));
    api<{ counts: typeof hist }>(`/api/materials/counts?package=${store}`).then((r) => setHist(r.counts));
  }, [store, tick]);
  const name = (id: string) => d.materials.find((m) => String(m.id) === id);
  const items = useMemo(() => {
    const seen = new Set(rec?.rows.map((r) => r.id) ?? []);
    return [...(rec?.rows ?? []), ...d.materials.filter((m) => m.active && !seen.has(m.id)).map((m) => ({ id: m.id, name: m.name, unit: m.unit, stock: 0 }))];
  }, [rec, d.materials]);
  const save = async () => {
    setMsg('');
    const c = Object.fromEntries(Object.entries(counts).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)]));
    try { await api('/api/materials/counts', { package_id: store === '0' ? null : Number(store), counted_on: day, counts: c, note }); setCounts({}); setNote(''); setTick((t) => t + 1); }
    catch (e) { setMsg((e as Error).message); }
  };
  if (!mine.length) return <p className="muted">No store is in your area.</p>;
  return (
    <section className="dsec">
      <div className="dsec-head">
        <div className="dsec-titles"><span className="dsec-ico"><Icon name="check" /></span><div>
          <h3>Stock check</h3>
          <div className="dsec-sub">Count what is physically in the store at least every {STOCK_CHECK_DAYS} days. The difference from the books is shown in the reconciliation.</div>
        </div></div>
      </div>
      <div className="mat-bar">
        <StorePick stores={mine} value={store} onChange={setStore} />
        <label className="field">Date counted<input type="date" value={day} max={d.today} onChange={(e) => setDay(e.target.value)} /></label>
        {rec?.last_count ? <span className="muted small">Last check {fmtDate(rec.last_count.counted_on)} by {rec.last_count.by ?? '—'}</span> : <span className="pchip due">No stock check yet</span>}
      </div>
      {!rec ? <p className="muted">Loading…</p> : (
        <div className="table-wrap"><table className="grid">
          <thead><tr><th>Material</th><th className="fig">In stock (books, today)</th><th className="fig">Counted</th></tr></thead>
          <tbody>{items.map((r) => (
            <tr key={r.id}><td>{r.name}</td><td className="fig">{nf(r.stock, 2)} {r.unit}</td>
              <td className="fig"><input className="mat-count" type="number" inputMode="decimal" min={0} value={counts[r.id] ?? ''} onChange={(e) => setCounts({ ...counts, [r.id]: e.target.value })} /></td></tr>
          ))}</tbody>
        </table></div>
      )}
      <label className="field">Note<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Store at ward office, counted with the contractor's storekeeper" /></label>
      {msg && <p className="error">{msg}</p>}
      <div className="row-btns"><button className="btn primary" disabled={!Object.values(counts).some((v) => v !== '')} onClick={save}>Save stock check</button></div>
      {hist.length > 0 && (<>
        <h4>Earlier checks</h4>
        <ul className="pj-list">{hist.slice(0, 12).map((h) => (
          <li key={h.id}><span className="pchip none">{fmtDate(h.counted_on)}</span>
            <span>{Object.entries(h.counts).map(([id, v]) => { const m = name(id); const diff = v - (h.book[id] ?? 0); return `${m?.name ?? id}: ${nf(v, 2)}${diff ? ` (${diff > 0 ? '+' : ''}${nf(diff, 2)})` : ''}`; }).join(' · ')}</span>
            <span className="muted small">{h.counted_by_name}{Object.entries(h.counts).some(([id, v]) => Math.abs(v - (h.book[id] ?? 0)) > 1e-6) && <> · <button className="link" onClick={() => setAdj({ id: h.id, reason: '' })}>Adjust the books to this check…</button></>}</span></li>
        ))}</ul>
        {adj && (
          <div className="daily-decide">
            <input placeholder="Why do the books differ? (e.g. chamber stolen, police complaint filed)" value={adj.reason} onChange={(e) => setAdj({ ...adj, reason: e.target.value })} />
            <button className="btn" onClick={() => setAdj(null)}>Cancel</button>
            <button className="btn primary" disabled={adj.reason.trim().length < 5} onClick={proposeAdj}>Send for approval</button>
          </div>
        )}
      </>)}
    </section>
  );
}

function MaterialList({ d, onChanged }: { d: Info; onChanged: () => void }) {
  const [edit, setEdit] = useState<Partial<Material> | null>(null);
  const [start, setStart] = useState(d.start_date ?? '');
  const [msg, setMsg] = useState('');
  const can = d.can.settings;
  const saveStart = async (v: string | null) => { setMsg(''); try { await api('/api/materials/settings', { start_date: v }); onChanged(); } catch (e) { setMsg((e as Error).message); } };
  const save = async () => {
    setMsg('');
    try {
      const e = edit!;
      await api('/api/materials', { ...(e.id ? { id: e.id } : {}), name: e.name, unit: e.unit, grp: e.grp ?? 'civil', dia_mm: e.dia_mm ?? null, basis: e.basis ?? 'none', rate: e.rate ?? null, wastage_pct: e.wastage_pct ?? null, needs_cert: e.needs_cert ?? true, active: e.active ?? true });
      setEdit(null); onChanged();
    } catch (x) { setMsg((x as Error).message); }
  };
  const numOrNull = (v: string) => (v === '' ? null : Number(v));
  const normText = (m: Material) => (m.basis === 'none' || m.rate == null ? '—' : `${nf(m.rate, 3)} ${m.unit} ${MATERIAL_BASIS.find((b) => b.key === m.basis)!.label}`);
  return (
    <>
      <section className="dsec">
        <div className="dsec-head"><div className="dsec-titles"><span className="dsec-ico"><Icon name="calendar" /></span><div>
          <h3>Start date</h3>
          <div className="dsec-sub">Daily logs from this date are counted against stock and need material in stock with a test certificate to be accepted.</div>
        </div></div></div>
        {can ? (
          <div className="mat-bar">
            <label className="field">Count material from<input type="date" value={start} max={d.today} onChange={(e) => setStart(e.target.value)} /></label>
            <button className="btn primary" disabled={!start || start === d.start_date} onClick={() => saveStart(start)}>Save</button>
            {d.start_date && <button className="btn ghost" onClick={() => { setStart(''); saveStart(null); }}>Stop tracking</button>}
          </div>
        ) : <p>{d.start_date ? `Counting from ${fmtDate(d.start_date)}.` : 'Not started.'}</p>}
      </section>
      <section className="dsec">
        <div className="dsec-head">
          <div className="dsec-titles"><span className="dsec-ico"><Icon name="pencil" /></span><div>
            <h3>Material list, norms and wastage allowances</h3>
            <div className="dsec-sub">The norm says how much verified work should use; the allowance (from the contract) is how much over the norm is accepted before it is flagged.</div>
          </div></div>
          {can && !edit && <button className="btn" onClick={() => setEdit({ grp: 'civil', basis: 'none', needs_cert: true, active: true, unit: '' })}>+ Add material</button>}
        </div>
        {edit && (
          <div className="daily-form">
            <div className="daily-grid">
              <label className="field">Name<input value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
              <label className="field">Unit<input value={edit.unit ?? ''} onChange={(e) => setEdit({ ...edit, unit: e.target.value })} placeholder="m, no., bags, kg…" /></label>
              <label className="field">Group<select value={edit.grp} onChange={(e) => setEdit({ ...edit, grp: e.target.value })}>{MATERIAL_GROUPS.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}</select></label>
              <label className="field">Norm based on<select value={edit.basis} onChange={(e) => setEdit({ ...edit, basis: e.target.value as Material['basis'] })}>{MATERIAL_BASIS.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}</select></label>
              {edit.basis === 'pipe_m' && <label className="field">Pipe diameter (mm)<input type="number" value={edit.dia_mm ?? ''} onChange={(e) => setEdit({ ...edit, dia_mm: numOrNull(e.target.value) })} /></label>}
              {edit.basis !== 'none' && <label className="field">Norm ({edit.unit || 'units'} {MATERIAL_BASIS.find((b) => b.key === edit.basis)?.label})<input type="number" step="any" value={edit.rate ?? ''} onChange={(e) => setEdit({ ...edit, rate: numOrNull(e.target.value) })} /></label>}
              <label className="field">Wastage allowance (%) from the contract<input type="number" step="any" min={0} max={100} value={edit.wastage_pct ?? ''} onChange={(e) => setEdit({ ...edit, wastage_pct: numOrNull(e.target.value) })} /></label>
            </div>
            <label className="check"><input type="checkbox" checked={edit.needs_cert ?? true} onChange={(e) => setEdit({ ...edit, needs_cert: e.target.checked })} /> Needs a test certificate before use</label>
            {edit.id && <label className="check"><input type="checkbox" checked={edit.active ?? true} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> In use</label>}
            {msg && <p className="error">{msg}</p>}
            <div className="row-btns"><button className="btn" onClick={() => { setEdit(null); setMsg(''); }}>Cancel</button><button className="btn primary" onClick={save}>Save</button></div>
          </div>
        )}
        {!edit && msg && <p className="error">{msg}</p>}
        <div className="table-wrap"><table className="grid">
          <thead><tr><th>Material</th><th>Unit</th><th>Norm</th><th className="fig">Wastage allowance</th><th>Test certificate</th>{can && <th />}</tr></thead>
          <tbody>{d.materials.map((m) => (
            <tr key={m.id} className={m.active ? '' : 'muted'}><td>{m.name}{!m.active && ' (not in use)'}</td><td>{m.unit}</td><td className="small">{normText(m)}</td>
              <td className="fig">{m.wastage_pct == null ? <span className="pchip none">Not set</span> : `${nf(m.wastage_pct, 2)}%`}</td>
              <td>{m.needs_cert ? 'Needed' : '—'}</td>{can && <td><button className="link" onClick={() => setEdit(m)}>Edit</button></td>}</tr>
          ))}</tbody>
        </table></div>
      </section>
    </>
  );
}

// ---------------- Reports → Material reconciliation ----------------
export function MaterialRecon() {
  const d = useInfo();
  const [store, setStore] = useState('');
  const [upto, setUpto] = useState('');
  const [r, setR] = useState<{ upto: string; stores: Recon[] } | null>(null);
  const [err, setErr] = useState('');
  const qs = `${store ? `package=${store}&` : ''}${upto ? `upto=${upto}` : ''}`;
  useEffect(() => { setR(null); setErr(''); api<typeof r>(`/api/materials/reconciliation?${qs}`).then(setR).catch((e) => setErr((e as Error).message)); }, [qs]);
  if (!d) return <div className="page"><p className="muted">Loading…</p></div>;
  const rows = r?.stores.flatMap((s) => s.rows) ?? [];
  const flagged = r?.stores.reduce((a, s) => a + s.flagged, 0) ?? 0;
  return (
    <div className="page dash mat-page">
      <div className="dash-hero no-print">
        <div className="dash-hero-text">
          <span className="dash-kicker">Material reconciliation</span>
          <h2>Received, used, and what the work should have used</h2>
          <span className="dash-asof">{d.start_date ? `Counting from ${fmtDate(d.start_date)}.` : 'Material tracking has not started: only deliveries are shown.'} Wastage = used over the norm, against the allowance from the contract.</span>
        </div>
      </div>
      <section className="dsec no-print">
        <div className="daily-rep-bar">
          <StorePick stores={d.stores} value={store} onChange={setStore} all />
          <label className="field">As of<input type="date" value={upto || d.today} max={d.today} onChange={(e) => setUpto(e.target.value === d.today ? '' : e.target.value)} /></label>
          <span className="grow" />
          <a className="btn" href={`/api/materials/reconciliation?${qs}&format=xlsx`} download>Excel</a>
          <button className="btn primary" onClick={() => window.print()}>Print / PDF</button>
        </div>
      </section>
      {err && <p className="error">{err}</p>}
      {!r ? !err && <p className="muted">Loading…</p> : (
        <div className="daily-report">
          <div className="print-head"><h2>Material reconciliation</h2><div>As of {fmtDate(r.upto)} · printed {fmtTime(new Date().toISOString())}</div></div>
          <div className="kpi-row">
            <KpiCard label="Materials flagged" value={nf(flagged)} status={flagged ? 'bad' : 'good'} statusText={flagged ? 'See the flags below' : 'Nothing out of line'} />
            <KpiCard label="Stock without test certificate" value={nf(rows.filter((x) => x.flags.includes('no_certificate')).length)} unit=" materials" status={rows.some((x) => x.flags.includes('no_certificate')) ? 'watch' : undefined} />
            <KpiCard label="Receipts waiting" value={nf(rows.reduce((a, x) => a + x.pending_receipts, 0))} note="Not counted until verified" />
            <KpiCard label="Allowances not set" value={nf(new Set(rows.filter((x) => x.basis !== 'none' && x.wastage_pct == null).map((x) => x.id)).size)} unit=" materials" note="Of those in stock or used · from the contract" />
          </div>
          {r.stores.map((s) => (
            <section key={sid(s.store.id)} className="dsec">
              <div className="dsec-head">
                <div className="dsec-titles"><div>
                  <h3>{s.store.id == null ? s.store.name : `${s.store.code} · ${s.store.name}`}</h3>
                  <div className="dsec-sub">{s.last_count ? `Last stock check ${fmtDate(s.last_count.counted_on)}${s.last_count.by ? ` by ${s.last_count.by}` : ''}` : 'No stock check yet'}{s.count_due ? ' · stock check due' : ''}</div>
                </div></div>
              </div>
              {s.rows.length ? (
                <div className="table-wrap"><table className="grid mat-recon">
                  <thead><tr><th>Material</th><th className="fig">Received</th><th className="fig">Used (daily log)</th><th className="fig">Should use (norm)</th><th className="fig">In stock</th><th className="fig">Wastage</th><th className="fig">Stock check</th><th>Flags</th></tr></thead>
                  <tbody>{s.rows.map((x) => (
                    <tr key={x.id} className={x.flags.some((f) => FLAG[f]?.[1] === 'bad') ? 'mat-bad' : ''}>
                      <td><b>{x.name}</b><div className="muted small">{x.unit}{x.rejected ? ` · ${nf(x.rejected, 2)} rejected` : ''}{x.pending_receipts ? ` · ${x.pending_receipts} receipt${x.pending_receipts === 1 ? '' : 's'} waiting` : ''}</div>{moveLine(x) && <div className="muted small">{moveLine(x)}</div>}</td>
                      <td className="fig">{nf(x.received, 2)}</td><td className="fig">{nf(x.used, 2)}</td>
                      <td className="fig">{x.basis === 'none' ? '—' : nf(x.norm, 2)}</td><td className="fig">{nf(x.stock, 2)}</td>
                      <td className="fig">{x.wastage == null ? '—' : `${nf(x.wastage, 1)}%`}<div className="muted small">{x.wastage_pct == null ? (x.basis === 'none' ? '' : 'no allowance') : `allowed ${nf(x.wastage_pct, 2)}%`}</div></td>
                      <td className="fig">{x.counted == null ? '—' : nf(x.counted, 2)}{x.count_diff ? <div className={`small ${x.count_diff < 0 ? 'error' : ''}`}>{x.count_diff > 0 ? '+' : ''}{nf(x.count_diff, 2)}</div> : null}</td>
                      <td>{x.flags.map((f) => <span key={f} className={`pchip ${FLAG[f]?.[1] ?? 'none'}`}>{FLAG[f]?.[0] ?? f}</span>)}</td>
                    </tr>
                  ))}</tbody>
                </table></div>
              ) : <p className="muted">Nothing received or used yet.</p>}
            </section>
          ))}
          <p className="muted small">Received = accepted deliveries less rejected or damaged quantity. Used = material reported in daily logs accepted by the AEE / DEE. Should use = verified work × the norm in the material list.</p>
        </div>
      )}
    </div>
  );
}
