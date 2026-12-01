/**
 * Material tracking: material list, receipts (verify, reject, return), test certificates, material used from the daily log,
 * the use check on accepting a daily log (and the Commissioner's override), reconciliation, stock check, My tasks, Excel, package stores.
 * Run:  npm run test:materials -w server
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';

process.env.STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'wgl-test14-'));
const { buildApp } = await import('../app.ts');
const { migrate, openDb } = await import('../db.ts');
const { seedAccounts } = await import('../auth.ts');
const { loadComplianceItems } = await import('../seed.ts');
const { DATA_DIR } = await import('../config.ts');
const { indiaDate, addDays } = await import('shared');

const full = JSON.parse(readFileSync(path.join(DATA_DIR, 'stretches_seed.json'), 'utf8'));
const db = await openDb();
await migrate(db, () => {});
await seedAccounts(db, () => {});
await loadComplianceItems(db, () => {});
// these checks are about the older 22-item stretch checklist, which the reform work indicators replace by default
await db.query(`UPDATE ulbs SET settings = settings || '{"stretch_checks":"checklist"}'::jsonb`);
const app = await buildApp(db);
await db.query(`INSERT INTO project_records (item_key, period, status, valid_to, note, override) SELECT key, '', 'verified', '2099-12-31', 'test set-up', 'test set-up' FROM project_items WHERE gate = 'block'`);
// work-stretch compliance gates are tested elsewhere: here they only warn
await db.query(`UPDATE compliance_items SET gate = 'warn' WHERE gate = 'block'`);

const pwFile = readFileSync(path.join(process.env.STATE_DIR, 'initial-passwords.txt'), 'utf8');
const otp = (email: string) => pwFile.split('\n').find((l) => l.includes(email))!.split('one-time password: ')[1].trim();
const H = { 'x-wgl-request': '1', 'content-type': 'application/json' };
async function signIn(email: string) {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email, password: otp(email) } });
  let cookie = `wgl_session=${r.cookies.find((c) => c.name === 'wgl_session')!.value}`;
  const r2 = await app.inject({ method: 'POST', url: '/api/auth/change-password', headers: { ...H, cookie }, payload: { currentPassword: otp(email), newPassword: 'test-password-123' } });
  cookie = `wgl_session=${r2.cookies.find((c) => c.name === 'wgl_session')!.value}`;
  return { get: (url: string) => app.inject({ url, headers: { cookie } }), post: (url: string, payload: unknown) => app.inject({ method: 'POST', url, headers: { ...H, cookie }, payload: payload as object }) };
}
let passed = 0;
async function check(name: string, fn: () => Promise<void>) { await fn(); passed++; console.log(`  ok  ${name}`); }
const today = indiaDate();
const D = (n: number) => addDays(today, n);
const aee = await signIn('aee@gwmc.local');
const contractor = await signIn('contractor@gwmc.local');
const comm = await signIn('commissioner@gwmc.local');
const viewer = await signIn('viewer@gwmc.local');

// a drawn work stretch of 3 pipes (200 mm)
const [lon0, lat0] = full.stretches[0].geom.coordinates[0][0] as [number, number];
const ids: number[] = [];
for (let i = 0; i < 4; i++) ids.push((await aee.post('/api/site/manholes', { lon: lon0 + 0.0006 * i, lat: lat0 + 0.0002 })).json().id);
const pipes: number[] = [];
for (let i = 0; i < 3; i++) pipes.push((await aee.post('/api/site/pipes', { from_mh: ids[i], to_mh: ids[i + 1], dia_mm: 200 })).json().id);
const CODE = (await aee.post('/api/site/stretches', { name: 'Material lane', pipes })).json().code as string;
const WARD = Number((await db.query<{ ward: number }>('SELECT ward FROM stretches WHERE code = $1', [CODE]))[0].ward);
const entry = (date: string, pipe: number, extra: Record<string, unknown> = {}) => ({
  log_date: date, quantities: { excavation_m: pipe, pipe: { 200: pipe }, bedding_m: pipe, manholes: 1, ics: 2, backfill_m: 0, road_m: 0 },
  labour: { skilled: 2, unskilled: 6 }, machines: { excavator: 1 }, hindrances: [], remark: '', ...extra,
});
const queue = async () => (await aee.get('/api/daily/queue')).json().entries as { id: number; log_date: string }[];
const pdf = async (who = contractor) => (await who.post('/api/files', { kind: 'document', name: 'test-cert.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4\n% test certificate\n%%EOF').toString('base64') })).json().id as string;
const photo = async () => (await contractor.post('/api/files', { kind: 'photo', name: 'challan.png', mime: 'image/png', data: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]).toString('base64') })).json().id as string;

let M: { id: number; key: string }[] = [];
const mid = (key: string) => M.find((m) => m.key === key)!.id;

await check('material list: the starting list with no wastage allowances; only the PMU / Commissioner change it', async () => {
  const g = (await contractor.get('/api/materials')).json();
  M = g.materials;
  assert.ok(M.length >= 10);
  assert.ok(g.materials.every((m: { wastage_pct: unknown }) => m.wastage_pct === null));
  assert.equal(g.start_date, null);
  assert.deepEqual(g.can, { receive: true, verify: false, settings: false });
  assert.equal(g.stores.length, 1); assert.equal(g.stores[0].id, null);
  assert.equal((await contractor.post('/api/materials', { id: mid('pipe_200'), name: 'Sewer pipe 200 mm', unit: 'm', grp: 'pipe', dia_mm: 200, basis: 'pipe_m', rate: 1, wastage_pct: 2 })).statusCode, 403);
  assert.equal((await comm.post('/api/materials', { name: 'Odd pipe', unit: 'm', basis: 'pipe_m', rate: 1 })).statusCode, 400); // pipe norm needs a diameter
  const r = await comm.post('/api/materials', { id: mid('pipe_200'), name: 'Sewer pipe 200 mm', unit: 'm', grp: 'pipe', dia_mm: 200, basis: 'pipe_m', rate: 1, wastage_pct: 2 });
  assert.equal(r.statusCode, 200, r.body);
  const n = await comm.post('/api/materials', { name: 'Bitumen', unit: 'kg', basis: 'road_m', rate: 3.5, wastage_pct: 5, needs_cert: false });
  assert.equal(n.statusCode, 200);
});

await check('before the start date nothing changes: daily logs are accepted with no material check', async () => {
  assert.equal((await contractor.post(`/api/stretches/${CODE}/daily`, entry(D(-20), 10))).statusCode, 200);
  const e = (await queue())[0];
  assert.equal((await comm.post(`/api/daily/${e.id}/decide`, { decision: 'accept' })).statusCode, 200);
  const row = (await db.query<{ materials: object }>('SELECT materials FROM daily_logs WHERE id = $1', [e.id]))[0];
  assert.deepEqual(row.materials, {});
  assert.equal((await aee.get(`/api/stretches/${CODE}/daily`)).json().materials, null);
});

await check('start date: only the PMU / Commissioner set it; the daily log then fills material used from the quantities', async () => {
  assert.equal((await aee.post('/api/materials/settings', { start_date: D(-10) })).statusCode, 403);
  assert.equal((await comm.post('/api/materials/settings', { start_date: D(-10) })).statusCode, 200);
  const g = (await contractor.get(`/api/stretches/${CODE}/daily`)).json();
  assert.equal(g.materials.start_date, D(-10)); assert.equal(g.materials.store, 'Project');
  assert.equal((await contractor.post(`/api/stretches/${CODE}/daily`, entry(D(-3), 20))).statusCode, 200);
  const row = (await db.query<{ materials: Record<string, number> }>('SELECT materials FROM daily_logs WHERE log_date = $1', [D(-3)]))[0];
  assert.equal(row.materials[String(mid('pipe_200'))], 20);
  assert.equal(row.materials[String(mid('mh_cover'))], 1);
  assert.equal(row.materials[String(mid('ic_chamber'))], 2);
  assert.equal(row.materials[String(mid('cement'))], undefined); // no norm set
});

await check('accepting is refused while the material was not received with a test certificate', async () => {
  const e = (await queue()).find((x) => x.log_date === D(-3))!;
  const r = await aee.post(`/api/daily/${e.id}/decide`, { decision: 'accept' });
  assert.equal(r.statusCode, 409);
  assert.match(r.json().error, /Material check: Sewer pipe 200 mm: 20 m used, but only 0 m in stock with a test certificate/);
  assert.equal((await queue()).length, 1); // nothing changed
  // the AEE has no override; the error does not offer one
  assert.doesNotMatch(r.json().error, /override/);
});

let rPipe = 0;
await check('material received: recorded by the contractor, verified by the AEE (never the recorder); rejected quantity needs a reason', async () => {
  assert.equal((await viewer.post('/api/materials/receipts', { material_id: mid('pipe_200'), qty: 100, received_on: D(-8), invoice_no: 'INV-1' })).statusCode, 403);
  assert.equal((await contractor.post('/api/materials/receipts', { material_id: mid('pipe_200'), qty: 100, received_on: D(-8) })).statusCode, 400); // no invoice or photo
  assert.equal((await contractor.post('/api/materials/receipts', { material_id: mid('pipe_200'), qty: 100, received_on: D(1), invoice_no: 'INV-1' })).statusCode, 400); // future
  const r = await contractor.post('/api/materials/receipts', { material_id: mid('pipe_200'), qty: 100, received_on: D(-8), supplier: 'Pipe Co', invoice_no: 'INV-1', photos: [await photo()] });
  assert.equal(r.statusCode, 200, r.body);
  rPipe = r.json().id;
  assert.ok(((await aee.get('/api/my-tasks')).json().tasks as { title: string }[]).some((t) => /Verify 1 material receipt/.test(t.title)));
  assert.equal((await contractor.post(`/api/materials/receipts/${rPipe}/decide`, { decision: 'accept' })).statusCode, 403);
  assert.equal((await aee.post(`/api/materials/receipts/${rPipe}/decide`, { decision: 'return' })).statusCode, 400);
  assert.equal((await aee.post(`/api/materials/receipts/${rPipe}/decide`, { decision: 'return', note: 'Quantity does not match the challan' })).statusCode, 200);
  assert.ok(((await contractor.get('/api/my-tasks')).json().tasks as { title: string }[]).some((t) => /material receipt returned/.test(t.title)));
  assert.equal((await contractor.post('/api/materials/receipts', { id: rPipe, material_id: mid('pipe_200'), qty: 102, received_on: D(-8), supplier: 'Pipe Co', invoice_no: 'INV-1' })).statusCode, 200);
  assert.equal((await aee.post(`/api/materials/receipts/${rPipe}/decide`, { decision: 'accept', rejected_qty: 2 })).statusCode, 400); // no reason
  assert.equal((await aee.post(`/api/materials/receipts/${rPipe}/decide`, { decision: 'accept', rejected_qty: 2, note: 'Two metres cracked in transit' })).statusCode, 200);
  assert.equal((await contractor.post('/api/materials/receipts', { id: rPipe, material_id: mid('pipe_200'), qty: 5, received_on: D(-8), invoice_no: 'X' })).statusCode, 409); // accepted is final
});

await check('a test certificate can be added later; then the daily log is accepted and stock goes down', async () => {
  const e = (await queue())[0];
  let r = await aee.post(`/api/daily/${e.id}/decide`, { decision: 'accept' });
  assert.equal(r.statusCode, 409); assert.match(r.json().error, /with a test certificate/);
  assert.equal((await contractor.post(`/api/materials/receipts/${rPipe}/certificate`, { cert_files: [await pdf()], cert_ref: 'ISI test 4471' })).statusCode, 200);
  r = await aee.post(`/api/daily/${e.id}/decide`, { decision: 'accept' });
  assert.equal(r.statusCode, 409); assert.match(r.json().error, /Manhole cover and frame: 1 no\. used, but only 0 no\./); // pipes fine now
  for (const [key, qty] of [['mh_cover', 10], ['ic_chamber', 30]] as const) {
    const x = (await contractor.post('/api/materials/receipts', { material_id: mid(key), qty, received_on: D(-7), invoice_no: `INV-${key}`, cert_files: [await pdf()] })).json().id;
    assert.equal((await aee.post(`/api/materials/receipts/${x}/decide`, { decision: 'accept' })).statusCode, 200);
  }
  r = await aee.post(`/api/daily/${e.id}/decide`, { decision: 'accept' });
  assert.equal(r.statusCode, 200, r.body);
  const rec = (await aee.get('/api/materials/reconciliation?package=0')).json().stores[0];
  const pipe = rec.rows.find((x: { id: number }) => x.id === mid('pipe_200'));
  assert.deepEqual([pipe.received, pipe.rejected, pipe.used, pipe.norm, pipe.stock, pipe.wastage], [100, 2, 20, 20, 80, 0]);
  assert.deepEqual(pipe.flags, []);
});

await check('reconciliation flags wastage over the allowance; the Commissioner may override a short stock with a reason', async () => {
  // 20 m laid but 23 m of pipe reported used (breakage): 15% against a 2% allowance
  assert.equal((await contractor.post(`/api/stretches/${CODE}/daily`, entry(D(-2), 20, { materials: { [mid('pipe_200')]: 23, [mid('mh_cover')]: 1, [mid('ic_chamber')]: 2 } }))).statusCode, 200);
  let e = (await queue())[0];
  assert.equal((await aee.post(`/api/daily/${e.id}/decide`, { decision: 'accept' })).statusCode, 200);
  const rec = (await comm.get('/api/materials/reconciliation')).json().stores[0];
  const pipe = rec.rows.find((x: { id: number }) => x.id === mid('pipe_200'));
  assert.equal(pipe.used, 43); assert.equal(pipe.norm, 40); assert.equal(pipe.wastage, 7.5);
  assert.ok(pipe.flags.includes('over_allowance'));
  const cover = rec.rows.find((x: { id: number }) => x.id === mid('mh_cover'));
  assert.ok(cover.flags.includes('no_allowance')); // a norm but no allowance from the contract yet
  assert.ok(((await comm.get('/api/my-tasks')).json().tasks as { title: string }[]).some((t) => /flagged in the reconciliation/.test(t.title)));
  // more pipe than in stock: refused for the AEE, overridden by the Commissioner (noted on the entry)
  assert.equal((await contractor.post(`/api/stretches/${CODE}/daily`, entry(D(-1), 30, { materials: { [mid('pipe_200')]: 90 } }))).statusCode, 200);
  e = (await queue())[0];
  assert.equal((await aee.post(`/api/daily/${e.id}/decide`, { decision: 'accept' })).statusCode, 409);
  const r = await comm.post(`/api/daily/${e.id}/decide`, { decision: 'accept', override_reason: 'Delivery of 18 Nov not yet entered' });
  assert.equal(r.statusCode, 200, r.body);
  const note = (await db.query<{ material_note: string }>('SELECT material_note FROM daily_logs WHERE id = $1', [e.id]))[0].material_note;
  assert.match(note, /Material override: Delivery of 18 Nov not yet entered/);
  const after = (await comm.get('/api/materials/reconciliation?package=0')).json().stores[0].rows.find((x: { id: number }) => x.id === mid('pipe_200'));
  assert.ok(after.flags.includes('used_over_received'));
});

await check('stock check: by the AEE; the difference from the books is shown and flagged; a check is due when none was done', async () => {
  const before = (await aee.get('/api/materials/reconciliation?package=0')).json().stores[0];
  assert.equal(before.count_due, true);
  assert.ok(((await aee.get('/api/my-tasks')).json().tasks as { title: string }[]).some((t) => /Stock check due/.test(t.title)));
  assert.equal((await contractor.post('/api/materials/counts', { counted_on: today, counts: { [mid('mh_cover')]: 7 } })).statusCode, 403);
  const r = await aee.post('/api/materials/counts', { counted_on: today, counts: { [mid('mh_cover')]: 7, [mid('ic_chamber')]: 24 }, note: 'Store at ward office' });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().book[String(mid('mh_cover'))], 8); // 10 received − 2 used
  assert.equal(r.json().book[String(mid('ic_chamber'))], 26);
  const rec = (await aee.get('/api/materials/reconciliation?package=0')).json().stores[0];
  assert.equal(rec.count_due, false);
  const ic = rec.rows.find((x: { id: number }) => x.id === mid('ic_chamber'));
  assert.equal(ic.counted, 24); assert.equal(ic.count_diff, -2); assert.ok(ic.flags.includes('count_differs'));
  assert.equal((await aee.get('/api/materials/counts')).json().counts.length, 1);
});

await check('Excel: reconciliation, material received and notes', async () => {
  const x = await comm.get('/api/materials/reconciliation?format=xlsx');
  assert.equal(x.statusCode, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(x.rawPayload as unknown as ArrayBuffer);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['Reconciliation', 'Material received', 'Notes']);
  assert.equal(wb.getWorksheet('Material received')!.rowCount, 4);
});

await check('package stores: a ward draws from its package; a ward in no package has no store to draw from', async () => {
  assert.equal((await comm.post('/api/project/packages', { code: 'PKG-A', name: 'Package A', wards: [WARD] })).statusCode, 200);
  assert.equal((await comm.post('/api/project/packages', { code: 'PKG-B', name: 'Package B', wards: [WARD === 1 ? 2 : 1] })).statusCode, 200);
  const g = (await comm.get('/api/materials')).json();
  assert.deepEqual(g.stores.map((s: { code: string }) => s.code), ['PKG-A', 'PKG-B']);
  assert.equal((await contractor.get(`/api/stretches/${CODE}/daily`)).json().materials.store, 'PKG-A');
  // the earlier receipts were in the project store, so PKG-A has no stock: the next entry is refused
  // (the ward's earlier use now counts against PKG-A too)
  assert.equal((await contractor.post(`/api/stretches/${CODE}/daily`, entry(D(0), 2))).statusCode, 200);
  const e = (await queue())[0];
  const r = await aee.post(`/api/daily/${e.id}/decide`, { decision: 'accept' });
  assert.equal(r.statusCode, 409); assert.match(r.json().error, /only 0 m in stock/);
  const pa = g.stores[0].id;
  const x = (await contractor.post('/api/materials/receipts', { package_id: pa, material_id: mid('pipe_200'), qty: 200, received_on: D(0), invoice_no: 'A-1', cert_files: [await pdf()] })).json().id;
  for (const [key, qty] of [['mh_cover', 5], ['ic_chamber', 10]] as const) {
    const y = (await contractor.post('/api/materials/receipts', { package_id: pa, material_id: mid(key), qty, received_on: D(0), invoice_no: `A-${key}`, cert_files: [await pdf()] })).json().id;
    await aee.post(`/api/materials/receipts/${y}/decide`, { decision: 'accept' });
  }
  await aee.post(`/api/materials/receipts/${x}/decide`, { decision: 'accept' });
  { const rr = await aee.post(`/api/daily/${e.id}/decide`, { decision: 'accept' }); assert.equal(rr.statusCode, 200, rr.body); }
  const all = (await comm.get('/api/materials/reconciliation')).json().stores;
  assert.equal(all.length, 2);
  assert.equal(all[0].rows.find((r: { id: number }) => r.id === mid('pipe_200')).stock, 65); // 200 received − (20 + 23 + 90 + 2) used
});

const recon = async (who = comm) => (await who.get('/api/materials/reconciliation')).json().stores as { store: { code: string; id: number }; rows: { id: number; stock: number; moved_in: number; moved_out: number; written_off: number; adjusted: number; flags: string[] }[] }[];
const row = (all: Awaited<ReturnType<typeof recon>>, code: string, key: string) => all.find((x) => x.store.code === code)!.rows.find((r) => r.id === mid(key))!;
const ST = (await comm.get('/api/materials')).json().stores as { id: number; code: string }[];
const PA = ST.find((x) => x.code === 'PKG-A')!.id, PB = ST.find((x) => x.code === 'PKG-B')!.id;

await check('transfer between package stores: recorded with a reason, never more than the books, approved by the AEE; the certificate goes with it', async () => {
  assert.equal(row(await recon(), 'PKG-A', 'pipe_200').stock, 65);
  assert.equal((await contractor.post('/api/materials/moves', { kind: 'transfer', material_id: mid('pipe_200'), from: PA, to: PB, qty: 20, moved_on: today, reason: '' })).statusCode, 400);
  assert.equal((await contractor.post('/api/materials/moves', { kind: 'transfer', material_id: mid('pipe_200'), from: PA, to: PB, qty: 100, moved_on: today, reason: 'Needed at the south site' })).statusCode, 400);
  assert.equal((await contractor.post('/api/materials/moves', { kind: 'transfer', material_id: mid('pipe_200'), from: PA, to: PA, qty: 5, moved_on: today, reason: 'Needed at the south site' })).statusCode, 400);
  const r = await contractor.post('/api/materials/moves', { kind: 'transfer', material_id: mid('pipe_200'), from: PA, to: PB, qty: 20, moved_on: today, reason: 'Needed at the south site' });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(row(await recon(), 'PKG-A', 'pipe_200').stock, 65); // not counted until approved
  assert.ok(((await aee.get('/api/my-tasks')).json().tasks as { title: string }[]).some((t) => /Approve 1 material transfer/.test(t.title)));
  assert.equal((await contractor.post(`/api/materials/moves/${r.json().id}/decide`, { decision: 'accept' })).statusCode, 403);
  assert.equal((await aee.post(`/api/materials/moves/${r.json().id}/decide`, { decision: 'reject' })).statusCode, 400); // needs a reason
  assert.equal((await aee.post(`/api/materials/moves/${r.json().id}/decide`, { decision: 'accept' })).statusCode, 200);
  const all = await recon();
  const a = row(all, 'PKG-A', 'pipe_200'), b = row(all, 'PKG-B', 'pipe_200');
  assert.deepEqual([a.stock, a.moved_out, b.stock, b.moved_in], [45, 20, 20, 20]);
  assert.ok(!b.flags.includes('no_certificate')); // certified pipe moved with its certificate
});

await check('write-off of material damaged in the store: approved by another person; lowers the stock', async () => {
  const r = await aee.post('/api/materials/moves', { kind: 'writeoff', material_id: mid('mh_cover'), from: PA, qty: 1, moved_on: today, reason: 'Cover cracked in the store' });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal((await aee.post(`/api/materials/moves/${r.json().id}/decide`, { decision: 'accept' })).statusCode, 403); // own record
  assert.equal((await comm.post(`/api/materials/moves/${r.json().id}/decide`, { decision: 'accept' })).statusCode, 200);
  const c = row(await recon(), 'PKG-A', 'mh_cover');
  assert.deepEqual([c.written_off, c.stock], [1, 1]);
});

await check('adjusting the books to a stock check: proposed by the AEE, approved by the PMU / Commissioner, once per check', async () => {
  const cnt = await aee.post('/api/materials/counts', { package_id: PA, counted_on: today, counts: { [mid('ic_chamber')]: 3 }, note: 'One chamber missing' });
  assert.equal(cnt.statusCode, 200); assert.equal(cnt.json().book[String(mid('ic_chamber'))], 4);
  const cid = Number((await db.query<{ id: number }>('SELECT max(id) AS id FROM material_counts'))[0].id);
  assert.equal((await contractor.post(`/api/materials/counts/${cid}/adjust`, { reason: 'Missing chamber' })).statusCode, 403);
  const a = await aee.post(`/api/materials/counts/${cid}/adjust`, { reason: 'One chamber not found, police complaint filed' });
  assert.equal(a.statusCode, 200, a.body); assert.equal(a.json().adjustments, 1);
  assert.equal((await aee.post(`/api/materials/counts/${cid}/adjust`, { reason: 'Again please' })).statusCode, 409);
  assert.ok(((await comm.get('/api/my-tasks')).json().tasks as { title: string }[]).some((t) => /Approve 1 stock adjustment/.test(t.title)));
  const mv = ((await comm.get('/api/materials/moves?view=verify')).json().moves as { id: number; kind: string; qty: number }[]).find((x) => x.kind === 'adjust')!;
  assert.equal(mv.qty, -1);
  assert.equal((await aee.post(`/api/materials/moves/${mv.id}/decide`, { decision: 'accept' })).statusCode, 403); // AEE cannot approve adjustments
  assert.equal((await comm.post(`/api/materials/moves/${mv.id}/decide`, { decision: 'accept' })).statusCode, 200);
  const ic = row(await recon(), 'PKG-A', 'ic_chamber');
  assert.deepEqual([ic.adjusted, ic.stock], [-1, 3]);
});

await check('correcting an accepted receipt: PMU / Commissioner only, with a reason kept in its history', async () => {
  const rid = Number((await db.query<{ id: number }>(`SELECT id FROM material_receipts WHERE invoice_no = 'A-1'`))[0].id);
  assert.equal((await aee.post(`/api/materials/receipts/${rid}/correct`, { qty: 190, reason: 'Challan says 190 m' })).statusCode, 403);
  assert.equal((await comm.post(`/api/materials/receipts/${rid}/correct`, { qty: 190, rejected_qty: 0, reason: 'Challan says 190 m' })).statusCode, 200);
  assert.equal(row(await recon(), 'PKG-A', 'pipe_200').stock, 35);
  const h = (await comm.get(`/api/materials/receipts/${rid}/history`)).json().events as { action: string; note: string }[];
  assert.ok(h.some((e) => e.action === 'corrected' && /was 200 received/.test(e.note)));
});

await check('the work stretch card shows material used against what the work should use', async () => {
  const m = (await aee.get(`/api/stretches/${CODE}/daily`)).json().materials;
  const pipe = m.used.find((x: { id: number }) => x.id === mid('pipe_200'));
  assert.deepEqual([pipe.used, pipe.norm], [135, 72]);
});

console.log(`\n${passed} checks passed (${process.env.DATABASE_URL ? 'postgres' : 'pglite'})`);
await app.close();
process.exit(0);
