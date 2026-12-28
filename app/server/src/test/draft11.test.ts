/**
 * Draft 11 lists (migration 023): the 22 indicators and 101 parts loaded but not in use; the link to the codes reported so
 * far; changing a part; the service standards with proposed / approved values and dates; the work stage in order, with
 * skips flagged and explained by the Site Engineer (AEE / DEE); a new ULB gets its own copy.
 * Run:  npm run test:draft11 -w server
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'wgl-test-draft11-'));
const { buildApp } = await import('../app.ts');
const { migrate, openDb } = await import('../db.ts');
const { seedAccounts } = await import('../auth.ts');
const { loadComplianceItems } = await import('../seed.ts');
const { DATA_DIR } = await import('../config.ts');

const full = JSON.parse(readFileSync(path.join(DATA_DIR, 'stretches_seed.json'), 'utf8'));
const db = await openDb();
await migrate(db, () => {});
await seedAccounts(db, () => {});
await loadComplianceItems(db, () => {});
const app = await buildApp(db);
await db.query(`INSERT INTO project_records (item_key, period, status, valid_to, note, override) SELECT key, '', 'verified', '2099-12-31', 'test set-up', 'test set-up' FROM project_items WHERE gate = 'block'`);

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
const piu = await signIn('piu@gwmc.local');
const pmu = await signIn('pmu@gwmc.local');
const comm = await signIn('commissioner@gwmc.local');
const pdmc = await signIn('pgdmc@gwmc.local');
const aee = await signIn('aee@gwmc.local');
const insp = await signIn('inspector@gwmc.local');
const doc = async () => ({ id: (await piu.post('/api/files', { kind: 'document', name: 'proof.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4\n%test\n').toString('base64') })).json().id as string, name: 'proof.pdf', kind: 'document' as const });

type Part = { indicator: string; no: number; what: string; measure: string; pass_mark: string; pass_type: string; threshold: string; effect: string; records: string; to_confirm: boolean; active: boolean };
type Draft = { code: string; grp: string; name: string; earlier: string[]; in_use: boolean; parts: Part[] };
type Val = { id: number; value: string; status: string; effective_from: string | null };
type Std = { code: string; values: Val[]; in_force: Val | null; latest: Val | null };
const draft = async (who = piu) => (await who.get('/api/masters/draft11')).json() as { indicators: Draft[]; can_edit: boolean };
const std = async (code: string) => ((await piu.get('/api/masters/standards')).json() as { standards: Std[] }).standards.find((s) => s.code === code)!;

await check('22 indicators (11 works, 11 project) and 101 parts are loaded, none in use; the indicators in use are unchanged', async () => {
  const d = await draft();
  assert.equal(d.indicators.length, 22);
  assert.equal(d.indicators.filter((i) => i.grp === 'W').length, 11);
  const parts = d.indicators.flatMap((i) => i.parts);
  assert.equal(parts.length, 101);
  assert.deepEqual(['status', 'report', 'flag', 'none'].map((e) => parts.filter((p) => p.effect === e).length), [87, 7, 5, 2]);
  assert.deepEqual(parts.filter((p) => p.to_confirm).map((p) => `${p.indicator}.${p.no}`), ['P-06.4', 'W-01.6', 'W-04.3', 'W-07.3', 'W-08.5', 'W-08.6'].sort((a, b) => (d.indicators.findIndex((i) => a.startsWith(i.code)) - d.indicators.findIndex((i) => b.startsWith(i.code))) || a.localeCompare(b)));
  assert.ok(d.indicators.every((i) => !i.in_use && i.parts.length > 0));
  const m = (await piu.get('/api/masters')).json() as { indicators: { kind: string; code: string }[] };
  assert.equal(m.indicators.filter((i) => i.kind === 'project').length, 12);
  assert.equal(m.indicators.filter((i) => i.kind === 'work').length, 25);
  // every code reports are made under today is continued by exactly one Draft 11 indicator
  for (const c of new Set(m.indicators.map((i) => i.code))) assert.equal(d.indicators.filter((i) => i.earlier.includes(c)).length, 1, c);
});

await check('the report form can ask for the pass marks that continue an indicator', async () => {
  const f = async (c: string) => ((await piu.get(`/api/draft11/for/${c}`)).json() as { indicators: Draft[] }).indicators.map((i) => i.code);
  assert.deepEqual(await f('R04-S1'), ['W-01']);
  assert.deepEqual(await f('R05-S2'), ['P-08']);
  assert.deepEqual(await f('R99-S9'), []);
});

await check('a part is changed or added only by those who keep the masters', async () => {
  const p = (await draft()).indicators.find((i) => i.code === 'W-01')!.parts.find((x) => x.no === 6)!;
  assert.equal((await piu.post('/api/masters/draft11/parts', p)).statusCode, 403);
  assert.equal((await pmu.post('/api/masters/draft11/parts', { ...p, indicator: 'W-99' })).statusCode, 404);
  assert.equal((await pmu.post('/api/masters/draft11/parts', { ...p, pass_mark: '100%', to_confirm: false })).statusCode, 200);
  const got = (await draft()).indicators.find((i) => i.code === 'W-01')!.parts.find((x) => x.no === 6)!;
  assert.equal(got.pass_mark, '100%');
  assert.equal(got.to_confirm, false);
  assert.equal(got.what, p.what);
});

await check('service standards: 35, three to confirm; proposed by the PMU, approved by the Commissioner from a date; old values kept', async () => {
  const all = ((await piu.get('/api/masters/standards')).json() as { standards: Std[] }).standards;
  assert.equal(all.length, 35);
  assert.deepEqual(all.filter((s) => s.latest!.status === 'confirm').map((s) => s.code).sort(), ['SS-16', 'SS-60', 'SS-63']);
  assert.ok(all.every((s) => s.in_force === null));
  const { indiaDate, addDays } = await import('shared');
  const today = indiaDate();
  const ap = (who: typeof piu, code: string, value_id: number, effective_from: string) => who.post(`/api/masters/standards/${code}/approve`, { value_id, effective_from });
  const s16 = await std('SS-16');
  assert.equal((await ap(comm, 'SS-16', s16.latest!.id, today)).statusCode, 400); // still to be confirmed
  assert.equal((await piu.post('/api/masters/standards/SS-16/value', { value: '10' })).statusCode, 403);
  assert.equal((await pmu.post('/api/masters/standards/SS-16/value', { value: 'Ten days' })).statusCode, 200);
  assert.equal((await ap(comm, 'SS-16', s16.latest!.id, today)).statusCode, 409); // a newer value was proposed
  const v = (await std('SS-16')).latest!;
  assert.equal((await ap(pmu, 'SS-16', v.id, today)).statusCode, 403);
  assert.equal((await ap(comm, 'SS-16', v.id, '2026-02-31')).statusCode, 400);
  assert.equal((await ap(comm, 'SS-16', v.id, today)).statusCode, 200);
  assert.equal((await ap(comm, 'SS-16', v.id, today)).statusCode, 409);
  assert.equal((await std('SS-16')).in_force!.value, 'Ten days');
  // a value approved for a later date leaves today's in force
  await pmu.post('/api/masters/standards/SS-16/value', { value: 'Seven days' });
  assert.equal((await ap(comm, 'SS-16', (await std('SS-16')).latest!.id, addDays(today, 30))).statusCode, 200);
  const s = await std('SS-16');
  assert.equal(s.in_force!.value, 'Ten days');
  assert.equal(s.latest!.value, 'Seven days');
  assert.equal(s.latest!.effective_from, addDays(today, 30));
  assert.equal(s.values.length, 3);
  // the one who proposes does not approve
  await comm.post('/api/masters/standards/SS-60/value', { value: '1' });
  assert.equal((await ap(comm, 'SS-60', (await std('SS-60')).latest!.id, today)).statusCode, 403);
  const add = { code: 'SS-64', area: 'Test', standard: 'A new time limit', value: '5 days' };
  assert.equal((await pmu.post('/api/masters/standards', add)).statusCode, 200);
  assert.equal((await pmu.post('/api/masters/standards', add)).statusCode, 409);
});

type Move = { id: number; from_no: number | null; to_no: number; skipped: number[]; explanation: string; explained_by_name: string | null };
type Work = { stage_no: number; moves: Move[]; can: { explain: boolean } };
await check('work stage: in order is not flagged; a skip is saved and flagged; the AEE explains it once; it leaves My tasks', async () => {
  const CODE = (await aee.post('/api/site/stretches', { name: 'Skip lane', dpr_pipes: full.stretches[0].pipes.map((p: unknown[]) => p[0]) })).json().code as string;
  const go = async (to: number, who = insp, extra = {}) => { const r = await who.post(`/api/stretches/${CODE}/work-stage`, { to, ...extra }); assert.equal(r.statusCode, 200, r.body); return (r.json() as { skipped: number[] }).skipped; };
  const work = async (who = aee) => (await who.get(`/api/stretches/${CODE}/work`)).json() as Work;
  const tasks = async (who = aee) => ((await who.get('/api/my-tasks')).json() as { tasks: { link: { type: string; code?: string } }[] }).tasks.filter((t) => t.link.type === 'stage_skip' && t.link.code === CODE).length;
  const flagged = async () => ((await piu.get('/api/work-summary')).json() as { skips: { stretch_code: string }[] }).skips.filter((s) => s.stretch_code === CODE).length;
  assert.deepEqual(await go(1), []);
  assert.deepEqual(await go(4, insp, { explanation: 'I am not the engineer' }), [2, 3]);
  let m = (await work()).moves[0];
  assert.deepEqual(m.skipped, [2, 3]);
  assert.equal(m.explanation, ''); // only the Site Engineer explains
  assert.equal(await tasks(), 1);
  assert.equal(await tasks(piu), 0);
  assert.equal(await flagged(), 1);
  assert.equal((await work(insp)).can.explain, false);
  const ex = (who: typeof piu, id: number, explanation: string) => who.post(`/api/stretches/${CODE}/stage-moves/${id}/explain`, { explanation });
  assert.equal((await ex(insp, m.id, 'Pipe already laid')).statusCode, 403);
  assert.equal((await ex(aee, m.id, '')).statusCode, 400);
  assert.equal((await ex(aee, m.id, 'Pipe already laid under an earlier contract')).statusCode, 200);
  assert.equal((await ex(aee, m.id, 'Something else')).statusCode, 409);
  m = (await work()).moves[0];
  assert.ok(m.explained_by_name);
  assert.equal(await tasks(), 0);
  assert.equal(await flagged(), 0);
  // going back and forward again does not flag stages already passed or explained
  assert.deepEqual(await go(1), []);
  assert.deepEqual(await go(4), []);
  assert.equal((await ex(aee, (await work()).moves[0].id, 'Nothing to explain')).statusCode, 400);
  // the engineer may explain while moving
  assert.deepEqual(await go(6, aee, { explanation: 'Restored the same night' }), [5]);
  assert.equal((await work()).moves[0].explanation, 'Restored the same night');
  assert.equal(await flagged(), 0);
});

console.log(`draft11: ${passed} checks passed`);
await app.close();
await db.close();
