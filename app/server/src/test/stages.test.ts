/**
 * Stages of the works (Pass Rules Draft 9): before digging → dug → trench open → pipe laid → back-filled → motorable →
 * road laid → finished; trench depth and soil (deep trench), the rolled-and-motorable tick, re-cuts with a reason,
 * and migration 018 sorting existing stretches into the new stages.
 * Run:  npm run test:stages -w server
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'wgl-test15-'));
const { buildApp } = await import('../app.ts');
const { migrate, openDb } = await import('../db.ts');
const { seedAccounts } = await import('../auth.ts');
const { loadComplianceItems } = await import('../seed.ts');
const { DATA_DIR } = await import('../config.ts');
const { EMPTY_STATUS, deriveStage, isDeepTrench } = await import('shared');

const full = JSON.parse(readFileSync(path.join(DATA_DIR, 'stretches_seed.json'), 'utf8'));
const db = await openDb();
await migrate(db, () => {});
await seedAccounts(db, () => {});
await loadComplianceItems(db, () => {});
// these checks are about the older 22-item stretch checklist, which the reform work indicators replace by default
await db.query(`UPDATE ulbs SET settings = settings || '{"stretch_checks":"checklist"}'::jsonb`);
const app = await buildApp(db);
// gates are tested elsewhere: here they only warn
await db.query(`INSERT INTO project_records (item_key, period, status, valid_to, note, override) SELECT key, '', 'verified', '2099-12-31', 'test set-up', 'test set-up' FROM project_items WHERE gate = 'block'`);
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
const insp = await signIn('inspector@gwmc.local');
const aee = await signIn('aee@gwmc.local');
const dee = await signIn('dee@gwmc.local');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]).toString('base64');
const photo = async () => (await insp.post('/api/files', { kind: 'photo', name: 's.jpg', mime: 'image/jpeg', data: JPEG })).json().id as string;

const CODE = (await aee.post('/api/site/stretches', { name: 'Stage lane', dpr_pipes: full.stretches[0].pipes.map((p: unknown[]) => p[0]) })).json().code as string;
let card = (await insp.get(`/api/stretches/${CODE}`)).json();
/** Save a status change on top of the current status. */
async function save(set: Record<string, unknown>, o: { photos?: string[]; note?: string } = {}) {
  const r = await insp.post(`/api/stretches/${CODE}/status`, { status: { ...card.stretch.status, ...set }, version: card.stretch.version, photos: o.photos ?? [], note: o.note ?? '' });
  if (r.statusCode === 200) card = r.json().card;
  return r;
}
const stage = () => card.stretch.stage as string;

await check('the eight stages in order, with what each needs', async () => {
  assert.equal(stage(), 'not_started');
  assert.equal((await save({ cutting: 'road_cut' })).statusCode, 200); assert.equal(stage(), 'dug');
  const t = await save({ cutting: 'trench_open' });
  assert.equal(t.statusCode, 200);
  assert.ok(t.json().warnings.some((w: string) => /trench depth and the soil/.test(w))); // asked for, not refused
  assert.equal(stage(), 'trench_open');
  assert.equal((await save({ trench_depth_m: 20 })).statusCode, 400); // out of range
  assert.equal((await save({ trench_depth_m: 1.8, soil: 'normal' })).statusCode, 200);
  assert.ok(card.tags.includes('Deep trench'));
  assert.equal((await save({ pipeline: 'partly', pipe_laid_m: 10 })).statusCode, 200); assert.equal(stage(), 'trench_open');
  assert.equal((await save({ pipeline: 'laid', pipe_laid_m: null })).statusCode, 200); assert.equal(stage(), 'pipe_laid');
  assert.equal((await save({ cutting: 'backfilled' })).statusCode, 200); assert.equal(stage(), 'backfilled');
  assert.equal(card.stretch.status.restoration, 'pending');
  assert.equal((await save({ rolled: true, motorability: 'not_motorable' })).statusCode, 400); // contradicts the tick
  assert.equal((await save({ rolled: true })).statusCode, 200); assert.equal(stage(), 'motorable');
  assert.equal((await save({ road_type: 'cc', restoration: 'middle' }, { photos: [await photo()] })).statusCode, 200); assert.equal(stage(), 'road_laid');
  assert.equal((await save({ restoration: 'done' }, { photos: [await photo()] })).statusCode, 200);
  assert.equal(stage(), 'road_laid'); assert.equal(card.stretch.approval, 'pending'); // decided next
  const a = await dee.post(`/api/stretches/${CODE}/approval`, { decision: 'approve', note: 'Seen on site' });
  assert.equal(a.statusCode, 200, a.body);
  card = a.json().card;
  assert.equal(stage(), 'completed');
});

await check('cutting a finished road again is a re-cut: a reason is needed; the road is open again over the laid pipe (back-fill, rolling and restoration start again)', async () => {
  const r = await save({ cutting: 'road_cut' });
  assert.equal(r.statusCode, 400); assert.match(r.json().error, /re-cut/);
  const ok = await save({ cutting: 'road_cut', recuts: 99 }, { note: 'Water main burst under the new road' });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(stage(), 'pipe_laid');
  assert.equal(card.stretch.status.recuts, 1); // counted by the server, not taken from the form
  assert.equal(card.stretch.status.restoration, 'not_due');
  assert.equal(card.stretch.approval, 'none');
  assert.equal(card.stretch.status.rolled, false);
  assert.ok(card.tags.includes('Re-cut 1×'));
  const h = (await insp.get(`/api/stretches/${CODE}/history`)).json();
  assert.ok(JSON.stringify(h).includes('Water main burst under the new road'));
});

await check('deep trench: deeper than 1.2 m, or fill, wet or black cotton soil at any depth', async () => {
  assert.equal(isDeepTrench({ trench_depth_m: 1.2, soil: 'normal' }), false);
  assert.equal(isDeepTrench({ trench_depth_m: 1.3, soil: 'normal' }), true);
  assert.equal(isDeepTrench({ trench_depth_m: 0.8, soil: 'black_cotton' }), true);
  assert.equal(isDeepTrench({ trench_depth_m: null, soil: null }), false);
});

await check('migration 018 sorts existing stretches into the new stages by their status (same rule as the app)', async () => {
  const sql = readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'migrations', '018_stages_draft9.sql'), 'utf8');
  const cases: [Record<string, unknown>, string][] = [
    [{}, 'none'], [{ cutting: 'road_cut' }, 'none'], [{ manholes_built: 2 }, 'none'], [{ pipeline: 'laid', cutting: 'trench_open' }, 'none'],
    [{ cutting: 'backfilled', restoration: 'pending' }, 'none'], [{ cutting: 'backfilled', restoration: 'pending', rolled: true }, 'none'],
    [{ cutting: 'backfilled', restoration: 'done' }, 'pending'], [{ cutting: 'backfilled', restoration: 'done' }, 'approved'],
  ];
  const codes: string[] = [];
  for (let i = 1; i <= cases.length; i++) codes.push((await aee.post('/api/site/stretches', { name: `Old lane ${i}`, dpr_pipes: full.stretches[i].pipes.map((p: unknown[]) => p[0]) })).json().code);
  assert.equal(codes.length, cases.length);
  // old-style statuses (without the new fields) and an old stage name
  for (const [i, [st, appr]] of cases.entries()) {
    const old = { ...EMPTY_STATUS, ...st } as Record<string, unknown>;
    if (!('rolled' in st)) { delete old.rolled; delete old.trench_depth_m; delete old.soil; delete old.recuts; }
    await db.query(`UPDATE stretches SET status = $2, approval = $3, stage = 'in_progress' WHERE code = $1`, [codes[i], JSON.stringify(old), appr]);
  }
  await db.query(sql);
  const got = await db.query<{ code: string; stage: string }>(`SELECT code, stage FROM stretches WHERE code = ANY($1::text[])`, [codes]);
  for (const [i, [st, appr]] of cases.entries()) {
    const want = deriveStage({ ...EMPTY_STATUS, ...st } as never, appr as never);
    assert.equal(got.find((g) => g.code === codes[i])!.stage, want, JSON.stringify(st));
  }
  assert.deepEqual(cases.map(([st, appr]) => deriveStage({ ...EMPTY_STATUS, ...st } as never, appr as never)),
    ['not_started', 'dug', 'trench_open', 'pipe_laid', 'backfilled', 'motorable', 'road_laid', 'completed']);
  // an old stretch without the new fields opens and saves normally
  const c = (await insp.get(`/api/stretches/${codes[1]}`)).json();
  assert.equal(c.stretch.status.rolled, false);
  assert.equal(c.stretch.status.recuts, 0);
});

console.log(`\n${passed} checks passed (${process.env.DATABASE_URL ? 'postgres' : 'pglite'})`);
await app.close();
process.exit(0);
