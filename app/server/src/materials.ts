/**
 * Material tracking.
 *  - Each package has a site store (the project store when there are no packages). A work stretch draws from the store
 *    of the package its ward belongs to.
 *  - Material received: the contractor records each delivery (invoice, photos, test certificate); the AEE / DEE accepts
 *    it (noting any damaged or rejected quantity) or returns it for correction. Only accepted, undamaged quantity is stock.
 *  - Material used: recorded with each daily log entry (filled in from the quantities by the norms) and counted once the
 *    entry is accepted. Use beyond the stock received with a test certificate is blocked (the Commissioner may override).
 *  - Reconciliation: received, used, what the verified work should have used (norm), stock, wastage against the
 *    allowance from the contract, and the last physical stock check. Nothing is counted before the start date.
 */
import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { addDays, DEFAULT_MATERIALS, indiaDate, MATERIAL_BASIS, normUse, STOCK_CHECK_DAYS, type DailyQuantities, type Material } from 'shared';
import { HttpError, type SessionUser } from './auth.ts';
import type { Db } from './db.ts';
import { checkFiles } from './files.ts';
import { has } from './perms.ts';
import { cur } from './ulbctx.ts';
import { iso, parse, type Q } from './works.ts';

const U = () => Number(cur());
const d10 = (v: unknown) => (v ? String(iso(v)).slice(0, 10) : null);
const r2 = (n: number) => Math.round(n * 100) / 100;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-11-18.');

// ---------------- material list ----------------
const shapeMat = (r: Record<string, unknown>): Material => ({
  id: Number(r.id), key: String(r.key), name: String(r.name), unit: String(r.unit), grp: String(r.grp), dia_mm: r.dia_mm == null ? null : Number(r.dia_mm),
  basis: r.basis as Material['basis'], rate: r.rate == null ? null : Number(r.rate), wastage_pct: r.wastage_pct == null ? null : Number(r.wastage_pct),
  needs_cert: Boolean(r.needs_cert), active: Boolean(r.active), sort: Number(r.sort),
});
/** The ULB's material list (the starting list is added the first time). */
export async function materialList(q: Q, activeOnly = false): Promise<Material[]> {
  let rows = await q<Record<string, unknown>>(`SELECT * FROM materials WHERE ulb_id = ${U()} ORDER BY sort, name`);
  if (!rows.length) {
    for (const m of DEFAULT_MATERIALS) {
      await q(`INSERT INTO materials (ulb_id, key, name, unit, grp, dia_mm, basis, rate, wastage_pct, needs_cert, sort) VALUES (${U()}, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (ulb_id, key) DO NOTHING`,
        [m.key, m.name, m.unit, m.grp, m.dia_mm, m.basis, m.rate, m.wastage_pct, m.needs_cert, m.sort]);
    }
    rows = await q<Record<string, unknown>>(`SELECT * FROM materials WHERE ulb_id = ${U()} ORDER BY sort, name`);
  }
  const all = rows.map(shapeMat);
  return activeOnly ? all.filter((m) => m.active) : all;
}

/** The date checking starts (null = material tracking not started). */
export async function materialStart(q: Q): Promise<string | null> {
  const r = (await q<{ start_date: unknown }>(`SELECT start_date FROM material_settings WHERE ulb_id = ${U()}`))[0];
  return d10(r?.start_date);
}

/** Material use a daily entry's quantities call for, by the norms ({material id: quantity}). */
export function defaultUse(mats: Material[], qn: DailyQuantities): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of mats) { const v = r2(normUse(m, qn)); if (v > 0) out[String(m.id)] = v; }
  return out;
}

// ---------------- stores ----------------
interface Store { id: number | null; code: string; name: string; wards: number[] | null }
/** The package stores (or the single project store when there are no packages). */
export async function stores(q: Q): Promise<Store[]> {
  const p = await q<{ id: number; code: string; name: string; wards: number[] }>(`SELECT id, code, name, wards FROM project_packages WHERE ulb_id = ${U()} AND active ORDER BY sort, id`);
  if (!p.length) return [{ id: null, code: 'Project', name: 'Project store', wards: null }];
  return p.map((x) => ({ id: Number(x.id), code: x.code, name: x.name, wards: (x.wards ?? []).map(Number) }));
}
/** The store a ward draws from (the first package listing the ward). */
export function storeOfWard(list: Store[], ward: number): Store | null {
  if (list.length === 1 && list[0].id === null) return list[0];
  return list.find((s) => s.wards?.includes(ward)) ?? null;
}
async function storeAccess(q: Q, u: SessionUser, s: Store) {
  if (u.role === 'commissioner') return true;
  const a = u.areas as { all?: boolean; admin_zones?: string[]; wards?: (number | string)[] };
  if (a.all) return true;
  if (!s.wards) return false;
  if ((a.wards ?? []).map(Number).some((w) => s.wards!.includes(w))) return true;
  if (!(a.admin_zones ?? []).length) return false;
  const z2 = await q<{ admin_zone: string }>(`SELECT DISTINCT admin_zone FROM stretches WHERE ulb_id = ${U()} AND ward = ANY($1::int[])`, [s.wards]);
  return z2.some((x) => a.admin_zones!.includes(x.admin_zone));
}
async function storeById(q: Q, id: number | null) {
  const list = await stores(q);
  const s = list.find((x) => x.id === (id || null));
  if (!s) throw new HttpError(404, 'Store (package) not found.');
  return s;
}

// ---------------- stock ----------------
interface Ledger { received: number; certified: number; rejected: number; uncertified: number; used: number; norm: number; pending_receipts: number }
/**
 * For one store: per material, accepted receipts (and how much with a test certificate), use reported in accepted daily logs
 * and what the norm calls for, from the start date up to `upto`.
 */
export async function ledger(q: Q, store: Store, mats: Material[], upto: string, opts: { excludeLog?: number } = {}) {
  const start = await materialStart(q);
  const out = new Map<number, Ledger>(mats.map((m) => [m.id, { received: 0, certified: 0, rejected: 0, uncertified: 0, used: 0, norm: 0, pending_receipts: 0 }]));
  const pk = store.id == null ? 'package_id IS NULL' : `package_id = ${Number(store.id)}`;
  const rec = await q<{ material_id: number; qty: string; rejected_qty: string; cert_files: string[]; status: string }>(
    `SELECT material_id, qty, rejected_qty, cert_files, status FROM material_receipts WHERE ulb_id = ${U()} AND ${pk} AND received_on <= $1::date`, [upto]);
  for (const r of rec) {
    const l = out.get(Number(r.material_id)); if (!l) continue;
    if (r.status === 'submitted') { l.pending_receipts++; continue; }
    if (r.status !== 'accepted') continue;
    const net = Number(r.qty) - Number(r.rejected_qty);
    l.received += net; l.rejected += Number(r.rejected_qty);
    if ((r.cert_files ?? []).length) l.certified += net; else l.uncertified += net;
  }
  if (start) {
    const all = await stores(q);
    const logs = await q<{ id: string; ward: number; quantities: DailyQuantities; materials: Record<string, number> }>(
      `SELECT l.id, s.ward, l.quantities, l.materials FROM daily_logs l JOIN stretches s ON s.code = l.stretch_code
        WHERE l.ulb_id = ${U()} AND l.status = 'accepted' AND l.log_date >= $1::date AND l.log_date <= $2::date`, [start, upto]);
    for (const g of logs) {
      if (opts.excludeLog && Number(g.id) === opts.excludeLog) continue;
      if (storeOfWard(all, Number(g.ward))?.id !== store.id) continue;
      for (const m of mats) {
        const l = out.get(m.id)!;
        l.used += Number(g.materials?.[String(m.id)]) || 0;
        l.norm += normUse(m, g.quantities ?? {});
      }
    }
  }
  return out;
}

/**
 * Checks material use of a daily entry before it is accepted: use beyond the stock received with a test certificate
 * (for materials that need one; otherwise beyond the stock received) is refused, unless overridden with a reason.
 * Returns a note for the entry.
 */
export async function checkUse(q: Q, u: SessionUser, log: { id: number; ward: number; log_date: string; materials: Record<string, number> }, override?: string) {
  const start = await materialStart(q);
  if (!start || log.log_date < start) return '';
  const used = Object.entries(log.materials ?? {}).filter(([, v]) => Number(v) > 0);
  if (!used.length) return '';
  const mats = await materialList(q);
  const store = storeOfWard(await stores(q), log.ward);
  const short: string[] = [];
  if (!store) short.push('this ward is not in any package, so there is no store to draw from');
  else {
    const led = await ledger(q, store, mats, indiaDate(), { excludeLog: log.id });
    for (const [id, v] of used) {
      const m = mats.find((x) => x.id === Number(id)); if (!m) continue;
      const l = led.get(m.id)!;
      const avail = (m.needs_cert ? l.certified : l.received) - l.used;
      if (Number(v) > avail + 1e-6) short.push(`${m.name}: ${r2(Number(v))} ${m.unit} used, but only ${r2(Math.max(0, avail))} ${m.unit} in stock${m.needs_cert ? ' with a test certificate' : ''}`);
    }
  }
  if (!short.length) return '';
  if (override && has(u, 'override')) return `Material override: ${override} (${short.join('; ')})`;
  throw new HttpError(409, `Material check: ${short.join('; ')}. Record and verify the material received${short.some((s) => s.includes('certificate')) ? ' and its test certificate' : ''} first${has(u, 'override') ? ', or override with a reason' : ''}.`, 'MATERIAL_CHECK');
}

// ---------------- reconciliation ----------------
export async function reconciliation(q: Q, storeId: number | null, upto: string) {
  const store = await storeById(q, storeId);
  const mats = await materialList(q, true);
  const led = await ledger(q, store, mats, upto);
  const pk = store.id == null ? 'package_id IS NULL' : `package_id = ${Number(store.id)}`;
  const lastCount = (await q<{ counted_on: unknown; counts: Record<string, number>; book: Record<string, number>; note: string; name: string | null }>(
    `SELECT c.counted_on, c.counts, c.book, c.note, u.name FROM material_counts c LEFT JOIN users u ON u.id = c.counted_by WHERE c.ulb_id = ${U()} AND ${pk} ORDER BY c.counted_on DESC, c.id DESC LIMIT 1`))[0];
  const rows = mats.map((m) => {
    const l = led.get(m.id)!;
    const stock = l.received - l.used;
    const waste = m.basis !== 'none' && m.rate != null && l.norm > 0 ? ((l.used - l.norm) / l.norm) * 100 : null;
    const counted = lastCount && lastCount.counts?.[String(m.id)] != null ? Number(lastCount.counts[String(m.id)]) : null;
    const flags: string[] = [];
    if (l.used > l.received + 1e-6) flags.push('used_over_received');
    if (waste != null && m.wastage_pct != null && waste > Number(m.wastage_pct) + 1e-6) flags.push('over_allowance');
    if (m.needs_cert && l.uncertified > 0) flags.push('no_certificate');
    if (counted != null && Math.abs(counted - Number(lastCount!.book?.[String(m.id)] ?? 0)) > 1e-6) flags.push('count_differs');
    if (m.basis !== 'none' && m.wastage_pct == null && l.used > 0) flags.push('no_allowance');
    return {
      id: m.id, name: m.name, unit: m.unit, grp: m.grp, basis: m.basis, rate: m.rate, wastage_pct: m.wastage_pct, needs_cert: m.needs_cert,
      received: r2(l.received), rejected: r2(l.rejected), certified: r2(l.certified), uncertified: r2(l.uncertified), used: r2(l.used), norm: r2(l.norm),
      stock: r2(stock), wastage: waste == null ? null : Math.round(waste * 10) / 10, pending_receipts: l.pending_receipts,
      counted, count_diff: counted == null ? null : r2(counted - Number(lastCount!.book?.[String(m.id)] ?? 0)), flags,
    };
  }).filter((r) => r.received || r.used || r.norm || r.pending_receipts || r.counted != null || r.rejected);
  const start = await materialStart(q);
  return {
    store: { id: store.id, code: store.code, name: store.name }, upto, start_date: start,
    last_count: lastCount ? { counted_on: d10(lastCount.counted_on), by: lastCount.name, note: lastCount.note } : null,
    count_due: Boolean(start) && (!lastCount || d10(lastCount.counted_on)! < addDays(indiaDate(), -STOCK_CHECK_DAYS)),
    rows,
    flagged: rows.filter((r) => r.flags.some((f) => f !== 'no_allowance')).length,
  };
}

const FLAG_LABEL: Record<string, string> = {
  used_over_received: 'Used more than received', over_allowance: 'Wastage over the allowance', no_certificate: 'Stock without a test certificate',
  count_differs: 'Stock check differs from the books', no_allowance: 'No wastage allowance set',
};
async function reconWorkbook(reps: Awaited<ReturnType<typeof reconciliation>>[], recs: Record<string, unknown>[]) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'UGD Tracker';
  const head = (ws: ExcelJS.Worksheet) => { const h = ws.getRow(1); h.font = { bold: true, color: { argb: 'FFFFFFFF' } }; h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0E1E45' } }; ws.views = [{ state: 'frozen', ySplit: 1 }]; };
  const ws = wb.addWorksheet('Reconciliation');
  ws.columns = [{ header: 'Store', width: 14 }, { header: 'Material', width: 32 }, { header: 'Unit', width: 8 }, { header: 'Received', width: 11 }, { header: 'Rejected / damaged', width: 12 },
    { header: 'Used (daily log)', width: 14 }, { header: 'Should use (norm)', width: 15 }, { header: 'In stock (books)', width: 14 }, { header: 'Wastage %', width: 11 }, { header: 'Allowance %', width: 12 },
    { header: 'Last stock check', width: 14 }, { header: 'Difference', width: 11 }, { header: 'Flags', width: 50 }];
  head(ws);
  for (const rep of reps) for (const r of rep.rows) {
    ws.addRow([rep.store.code, r.name, r.unit, r.received, r.rejected, r.used, r.basis === 'none' ? '' : r.norm, r.stock, r.wastage ?? '', r.wastage_pct ?? '', r.counted ?? '', r.count_diff ?? '', r.flags.map((f) => FLAG_LABEL[f]).join(' · ')]);
  }
  const rz = wb.addWorksheet('Material received');
  rz.columns = [{ header: 'Date', width: 12 }, { header: 'Store', width: 12 }, { header: 'Material', width: 30 }, { header: 'Quantity', width: 10 }, { header: 'Rejected', width: 10 }, { header: 'Unit', width: 8 },
    { header: 'Supplier', width: 24 }, { header: 'Invoice / challan', width: 18 }, { header: 'Test certificate', width: 18 }, { header: 'Status', width: 12 }, { header: 'Recorded by', width: 20 }, { header: 'Verified by', width: 20 }];
  head(rz);
  for (const r of recs) rz.addRow([r.received_on, r.store_code, r.material_name, r.qty, r.rejected_qty, r.unit, r.supplier, r.invoice_no, (r.cert_files as string[]).length ? (r.cert_ref || 'Uploaded') : 'Missing', r.status, r.submitted_by_name, r.decided_by_name ?? '']);
  const note = wb.addWorksheet('Notes');
  note.addRow([`As of ${reps[0]?.upto ?? ''}. Counted from ${reps[0]?.start_date ?? '(not started)'}.`]);
  note.addRow(['Received = accepted deliveries less rejected or damaged quantity. Used = material reported in accepted daily logs.']);
  note.addRow(['Should use = verified work × the norm. Wastage = (used − should use) ÷ should use. Allowances come from the contract.']);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ---------------- tasks ----------------
export async function materialTasks(q: Q, u: SessionUser) {
  const out: { kind: string; tone: 'bad' | 'due' | 'wait'; title: string; detail: string; due: string | null; link: Record<string, string> }[] = [];
  const canV = has(u, 'materials.verify'), canR = has(u, 'materials.receive');
  if (!canV && !canR) return out;
  const list = await stores(q);
  const mine: Store[] = [];
  for (const s of list) if (await storeAccess(q, u, s)) mine.push(s);
  if (!mine.length) return out;
  const ids = mine.map((s) => s.id);
  const inMine = (pid: unknown) => ids.includes(pid == null ? null : Number(pid));
  if (canV) {
    const w = (await q<{ package_id: number | null; submitted_by: string }>(`SELECT package_id, submitted_by FROM material_receipts WHERE ulb_id = ${U()} AND status = 'submitted'`))
      .filter((r) => inMine(r.package_id) && (r.submitted_by !== u.id || has(u, 'compliance.verify_own')));
    if (w.length) out.push({ kind: 'materials', tone: 'wait', title: `Verify ${w.length} material receipt${w.length === 1 ? '' : 's'}`, detail: 'Works → Materials', due: null, link: { type: 'materials' } });
    if (await materialStart(q)) {
      let flagged = 0; const due: string[] = [];
      for (const s of mine) { const r = await reconciliation(q, s.id, indiaDate()); flagged += r.flagged; if (r.count_due) due.push(s.code); }
      if (flagged) out.push({ kind: 'materials', tone: 'bad', title: `${flagged} material${flagged === 1 ? '' : 's'} flagged in the reconciliation`, detail: 'Reports → Material reconciliation', due: null, link: { type: 'mrecon' } });
      if (due.length) out.push({ kind: 'materials', tone: 'due', title: `Stock check due: ${due.join(', ')}`, detail: `Count the store at least every ${STOCK_CHECK_DAYS} days · Works → Materials`, due: null, link: { type: 'materials', view: 'count' } });
    }
  }
  if (canR) {
    const [{ n }] = await q<{ n: string }>(`SELECT count(*) AS n FROM material_receipts WHERE ulb_id = ${U()} AND status = 'returned' AND submitted_by = $1`, [u.id]);
    if (+n) out.push({ kind: 'materials', tone: 'bad', title: `${n} material receipt${+n === 1 ? '' : 's'} returned for correction`, detail: 'Works → Materials', due: null, link: { type: 'materials' } });
  }
  return out;
}

// ---------------- routes ----------------
const matBody = z.object({
  id: z.number().int().optional(),
  name: z.string().trim().min(2).max(120), unit: z.string().trim().min(1).max(20), grp: z.enum(['pipe', 'manhole', 'ic', 'civil']).default('civil'),
  dia_mm: z.number().int().min(50).max(3000).nullable().default(null),
  basis: z.enum(MATERIAL_BASIS.map((b) => b.key) as [string, ...string[]]).default('none'),
  rate: z.number().min(0).max(100000).nullable().default(null),
  wastage_pct: z.number().min(0).max(100).nullable().default(null),
  needs_cert: z.boolean().default(true), active: z.boolean().default(true),
});
const receiptBody = z.object({
  id: z.number().int().optional(),
  package_id: z.number().int().nullable().default(null),
  material_id: z.number().int(),
  qty: z.number().positive().max(10000000),
  received_on: day,
  supplier: z.string().trim().max(200).default(''),
  invoice_no: z.string().trim().max(100).default(''),
  photos: z.array(z.string().uuid()).max(10).default([]),
  cert_files: z.array(z.string().uuid()).max(10).default([]),
  cert_ref: z.string().trim().max(200).default(''),
  remark: z.string().trim().max(1000).default(''),
});

const REC_SELECT = `SELECT r.*, m.name AS material_name, m.unit, m.needs_cert, p.code AS store_code, su.name AS submitted_by_name, du.name AS decided_by_name
  FROM material_receipts r JOIN materials m ON m.id = r.material_id LEFT JOIN project_packages p ON p.id = r.package_id
  LEFT JOIN users su ON su.id = r.submitted_by LEFT JOIN users du ON du.id = r.decided_by`;
const shapeRec = (r: Record<string, unknown>) => ({
  ...r, id: Number(r.id), package_id: r.package_id == null ? null : Number(r.package_id), material_id: Number(r.material_id), qty: Number(r.qty), rejected_qty: Number(r.rejected_qty),
  received_on: d10(r.received_on), submitted_at: iso(r.submitted_at), decided_at: iso(r.decided_at), store_code: r.store_code ?? 'Project', submitted_by: String(r.submitted_by),
});

export function registerMaterials(app: FastifyInstance, db: Db) {
  const q: Q = db.query.bind(db);
  const event = (t: Q, id: number, by: string, action: string, note = '') => t('INSERT INTO material_receipt_events (receipt_id, by_user, action, note) VALUES ($1, $2, $3, $4)', [id, by, action, note]);

  app.get('/api/materials', async (req) => {
    const u = req.user!;
    const list = await stores(q);
    const mine: (Store & { access: boolean })[] = [];
    for (const s of list) mine.push({ ...s, access: await storeAccess(q, u, s) });
    return {
      materials: await materialList(q), start_date: await materialStart(q), stores: mine, today: indiaDate(),
      can: { receive: has(u, 'materials.receive'), verify: has(u, 'materials.verify'), settings: has(u, 'materials.settings') },
    };
  });

  app.post('/api/materials', async (req) => {
    const u = req.user!;
    if (!has(u, 'materials.settings')) throw new HttpError(403, 'Your role does not change the material list.');
    const b = parse(matBody, req.body);
    if (b.basis === 'pipe_m' && !b.dia_mm) throw new HttpError(400, 'A pipe norm needs the pipe diameter.');
    await materialList(q);
    if (b.id) {
      const r = await q(`UPDATE materials SET name = $2, unit = $3, grp = $4, dia_mm = $5, basis = $6, rate = $7, wastage_pct = $8, needs_cert = $9, active = $10 WHERE id = $1 AND ulb_id = ${U()} RETURNING id`,
        [b.id, b.name, b.unit, b.grp, b.dia_mm, b.basis, b.rate, b.wastage_pct, b.needs_cert, b.active]);
      if (!r.length) throw new HttpError(404, 'Material not found.');
      return { ok: true, id: b.id };
    }
    const key = `${b.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40)}_${Date.now().toString(36)}`;
    const r = await q<{ id: number }>(`INSERT INTO materials (ulb_id, key, name, unit, grp, dia_mm, basis, rate, wastage_pct, needs_cert, active, sort) VALUES (${U()}, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 100) RETURNING id`,
      [key, b.name, b.unit, b.grp, b.dia_mm, b.basis, b.rate, b.wastage_pct, b.needs_cert, b.active]);
    return { ok: true, id: Number(r[0].id) };
  });

  app.post('/api/materials/settings', async (req) => {
    const u = req.user!;
    if (!has(u, 'materials.settings')) throw new HttpError(403, 'Your role does not change material settings.');
    const b = parse(z.object({ start_date: day.nullable() }), req.body);
    await q(`INSERT INTO material_settings (ulb_id, start_date, updated_by) VALUES (${U()}, $1, $2) ON CONFLICT (ulb_id) DO UPDATE SET start_date = $1, updated_by = $2, updated_at = now()`, [b.start_date, u.id]);
    return { ok: true };
  });

  app.get<{ Querystring: { view?: string; package?: string } }>('/api/materials/receipts', async (req) => {
    const u = req.user!;
    const view = req.query.view ?? 'all';
    const rows = (await q<Record<string, unknown>>(`${REC_SELECT} WHERE r.ulb_id = ${U()} ${view === 'verify' ? `AND r.status = 'submitted'` : view === 'mine' ? 'AND r.submitted_by = $1' : ''} ORDER BY r.received_on DESC, r.id DESC LIMIT 500`, view === 'mine' ? [u.id] : [])).map(shapeRec);
    const list = await stores(q);
    const ok = new Set<number | null>();
    for (const s of list) if (await storeAccess(q, u, s)) ok.add(s.id);
    let out = rows.filter((r) => ok.has(r.package_id) || view === 'mine');
    if (view === 'verify') out = out.filter((r) => r.submitted_by !== u.id || has(u, 'compliance.verify_own'));
    if (req.query.package) out = out.filter((r) => String(r.package_id ?? 0) === req.query.package);
    return { receipts: out };
  });

  // record a delivery (or correct one waiting / returned)
  app.post('/api/materials/receipts', async (req) => {
    const u = req.user!;
    if (!has(u, 'materials.receive')) throw new HttpError(403, 'Your role does not record material received.');
    const b = parse(receiptBody, req.body);
    await checkFiles(db, b.photos, 'photo');
    await checkFiles(db, b.cert_files, 'document');
    if (b.received_on > indiaDate()) throw new HttpError(400, 'The date cannot be in the future.');
    const store = await storeById(q, b.package_id);
    if (!(await storeAccess(q, u, store))) throw new HttpError(403, 'This store is outside your area.');
    const m = (await materialList(q)).find((x) => x.id === b.material_id && x.active);
    if (!m) throw new HttpError(400, 'Choose a material from the list.');
    if (!b.invoice_no && !b.photos.length) throw new HttpError(400, 'Give the invoice / challan number or a photo of it.');
    return db.tx(async (t) => {
      const vals = [store.id, b.material_id, b.qty, b.received_on, b.supplier, b.invoice_no, JSON.stringify(b.photos), JSON.stringify(b.cert_files), b.cert_ref, b.remark, u.id];
      if (b.id) {
        const was = (await t<{ status: string; submitted_by: string }>(`SELECT status, submitted_by FROM material_receipts WHERE id = $1 AND ulb_id = ${U()} FOR UPDATE`, [b.id]))[0];
        if (!was) throw new HttpError(404, 'Receipt not found.');
        if (was.status === 'accepted') throw new HttpError(409, 'This receipt is already accepted. Only a test certificate can still be added.');
        if (was.submitted_by !== u.id) throw new HttpError(403, 'Only the person who recorded it can correct it.');
        await t(`UPDATE material_receipts SET package_id = $2, material_id = $3, qty = $4, received_on = $5, supplier = $6, invoice_no = $7, photos = $8, cert_files = $9, cert_ref = $10, remark = $11,
                 submitted_by = $12, submitted_at = now(), status = 'submitted', decided_by = NULL, decided_at = NULL WHERE id = $1`, [b.id, ...vals]);
        await event(t, b.id, u.id, was.status === 'returned' ? 'resubmitted' : 'changed');
        return { ok: true, id: b.id };
      }
      const r = await t<{ id: string }>(`INSERT INTO material_receipts (ulb_id, package_id, material_id, qty, received_on, supplier, invoice_no, photos, cert_files, cert_ref, remark, submitted_by)
               VALUES (${U()}, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`, vals);
      await event(t, Number(r[0].id), u.id, 'submitted');
      return { ok: true, id: Number(r[0].id) };
    });
  });

  // accept (noting damaged / rejected quantity) or return
  app.post<{ Params: { id: string } }>('/api/materials/receipts/:id/decide', async (req) => {
    const u = req.user!;
    const b = parse(z.object({ decision: z.enum(['accept', 'return']), rejected_qty: z.number().min(0).default(0), note: z.string().trim().max(1000).default('') }), req.body);
    if (b.decision === 'return' && !b.note) throw new HttpError(400, 'Say what needs correcting, so it can be fixed.');
    if (b.rejected_qty > 0 && !b.note) throw new HttpError(400, 'Say why material was rejected or what was damaged.');
    return db.tx(async (t) => {
      const r = (await t<Record<string, unknown>>(`SELECT * FROM material_receipts WHERE id = $1 AND ulb_id = ${U()} FOR UPDATE`, [Number(req.params.id)]))[0];
      if (!r) throw new HttpError(404, 'Receipt not found.');
      if (r.status !== 'submitted') throw new HttpError(409, 'This receipt was already decided.');
      if (!has(u, 'materials.verify')) throw new HttpError(403, 'Only the AEE / DEE verifies material received.');
      const store = await storeById(t, r.package_id == null ? null : Number(r.package_id));
      if (!(await storeAccess(t, u, store))) throw new HttpError(403, 'This store is outside your area.');
      if (r.submitted_by === u.id && !has(u, 'compliance.verify_own')) throw new HttpError(403, 'Another person must verify your own record.');
      if (b.rejected_qty > Number(r.qty)) throw new HttpError(400, 'Rejected quantity is more than the quantity received.');
      await t(`UPDATE material_receipts SET status = $2, rejected_qty = $3, decided_by = $4, decided_at = now(), decision_note = $5 WHERE id = $1`,
        [r.id, b.decision === 'accept' ? 'accepted' : 'returned', b.decision === 'accept' ? b.rejected_qty : 0, u.id, b.note]);
      await event(t, Number(r.id), u.id, b.decision === 'accept' ? 'accepted' : 'returned', b.note + (b.rejected_qty ? ` (rejected ${b.rejected_qty})` : ''));
      return { ok: true };
    });
  });

  // add a test certificate later (to a waiting or accepted receipt)
  app.post<{ Params: { id: string } }>('/api/materials/receipts/:id/certificate', async (req) => {
    const u = req.user!;
    if (!has(u, 'materials.receive') && !has(u, 'materials.verify')) throw new HttpError(403, 'Your role does not add test certificates.');
    const b = parse(z.object({ cert_files: z.array(z.string().uuid()).min(1).max(10), cert_ref: z.string().trim().max(200).default('') }), req.body);
    await checkFiles(db, b.cert_files, 'document');
    const r = (await q<{ id: string; package_id: number | null; cert_files: string[] }>(`SELECT id, package_id, cert_files FROM material_receipts WHERE id = $1 AND ulb_id = ${U()}`, [Number(req.params.id)]))[0];
    if (!r) throw new HttpError(404, 'Receipt not found.');
    if (!(await storeAccess(q, u, await storeById(q, r.package_id == null ? null : Number(r.package_id))))) throw new HttpError(403, 'This store is outside your area.');
    const files = [...new Set([...(r.cert_files ?? []), ...b.cert_files])].slice(0, 10);
    await q(`UPDATE material_receipts SET cert_files = $2, cert_ref = CASE WHEN $3 = '' THEN cert_ref ELSE $3 END WHERE id = $1`, [r.id, JSON.stringify(files), b.cert_ref]);
    await event(q, Number(r.id), u.id, 'certificate added', b.cert_ref);
    return { ok: true };
  });

  // stock check
  app.post('/api/materials/counts', async (req) => {
    const u = req.user!;
    if (!has(u, 'materials.verify')) throw new HttpError(403, 'Only the AEE / DEE does the stock check.');
    const b = parse(z.object({ package_id: z.number().int().nullable().default(null), counted_on: day, counts: z.record(z.string().regex(/^\d+$/), z.number().min(0).max(1e8)), note: z.string().trim().max(1000).default('') }), req.body);
    if (b.counted_on > indiaDate()) throw new HttpError(400, 'The date cannot be in the future.');
    if (!Object.keys(b.counts).length) throw new HttpError(400, 'Enter at least one counted quantity.');
    const store = await storeById(q, b.package_id);
    if (!(await storeAccess(q, u, store))) throw new HttpError(403, 'This store is outside your area.');
    const led = await ledger(q, store, await materialList(q), b.counted_on);
    const book = Object.fromEntries(Object.keys(b.counts).map((id) => { const l = led.get(Number(id)); return [id, l ? r2(l.received - l.used) : 0]; }));
    await q(`INSERT INTO material_counts (ulb_id, package_id, counted_on, counts, book, note, counted_by) VALUES (${U()}, $1, $2, $3, $4, $5, $6)`,
      [store.id, b.counted_on, JSON.stringify(b.counts), JSON.stringify(book), b.note, u.id]);
    return { ok: true, book };
  });

  app.get<{ Querystring: { package?: string } }>('/api/materials/counts', async (req) => {
    const pid = req.query.package ? Number(req.query.package) || null : undefined;
    const rows = await q<Record<string, unknown>>(`SELECT c.*, u.name AS counted_by_name, p.code AS store_code FROM material_counts c LEFT JOIN users u ON u.id = c.counted_by LEFT JOIN project_packages p ON p.id = c.package_id
      WHERE c.ulb_id = ${U()} ${pid === undefined ? '' : pid === null ? 'AND c.package_id IS NULL' : `AND c.package_id = ${pid}`} ORDER BY c.counted_on DESC, c.id DESC LIMIT 100`);
    return { counts: rows.map((r) => ({ ...r, id: Number(r.id), counted_on: d10(r.counted_on), store_code: r.store_code ?? 'Project' })) };
  });

  // reconciliation: one store (package=id, 0 = project store) or all stores; Excel with format=xlsx
  app.get('/api/materials/reconciliation', async (req, reply) => {
    const f = parse(z.object({ package: z.coerce.number().int().min(0).optional(), upto: day.optional(), format: z.enum(['json', 'xlsx']).default('json') }), req.query);
    const upto = f.upto ?? indiaDate();
    const all = await stores(q);
    const pick = f.package === undefined ? all : [await storeById(q, f.package || null)];
    const reps = [];
    for (const s of pick) reps.push(await reconciliation(q, s.id, upto));
    if (f.format === 'json') return { upto, stores: reps };
    const recs = (await q<Record<string, unknown>>(`${REC_SELECT} WHERE r.ulb_id = ${U()} AND r.received_on <= $1::date ORDER BY r.received_on, r.id`, [upto])).map(shapeRec)
      .filter((r) => pick.some((s) => s.id === r.package_id));
    return reply.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', `attachment; filename="material-reconciliation-${upto}.xlsx"`).send(await reconWorkbook(reps, recs));
  });
}
