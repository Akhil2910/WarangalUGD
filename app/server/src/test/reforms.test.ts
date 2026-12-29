/**
 * Reforms: 12 reform cards with the indicators from the GWMC list; a report goes PIU → PMU → PDMC → Commissioner;
 * returns, observations, who may take each step, one person never takes two steps, My tasks.
 * Run:  npm run test:reforms -w server
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'wgl-test-reforms-'));
const { buildApp } = await import('../app.ts');
const { migrate, openDb } = await import('../db.ts');
const { seedAccounts } = await import('../auth.ts');
const { indiaDate, reformPeriods } = await import('shared');

const db = await openDb();
await migrate(db, () => {});
await seedAccounts(db, () => {});
const app = await buildApp(db);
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
type Ind = { code: string; status: string; result: string | null; periods: { key: string; status: string; can_report: boolean; report: { id: number; status: string; can_act: boolean; observation: boolean; steps: { step: string; by_role: string }[] } | null }[] };
type Rf = { code: string; title: string; indicators: Ind[]; counts: Record<string, number> };
const state = async (who = piu) => (await who.get('/api/reforms')).json() as { reforms: Rf[] };
const ind = async (code: string, who = piu) => (await state(who)).reforms.flatMap((r) => r.indicators).find((i) => i.code === code)!;
const photo = async () => ({ id: (await piu.post('/api/files', { kind: 'document', name: 'proof.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4\n%test\n').toString('base64') })).json().id as string, name: 'proof.pdf', kind: 'document' as const });
const Q = reformPeriods('quarterly', indiaDate())[0].key;
const M = reformPeriods('monthly', indiaDate())[1].key;

await check('12 reform cards; the 12 indicators from the GWMC list sit under their reforms', async () => {
  const s = await state();
  assert.equal(s.reforms.length, 12);
  assert.deepEqual(s.reforms.map((r) => r.code), ['R01', 'R02', 'R03', 'R04', 'R05', 'R06', 'R07', 'R08', 'R09', 'R10', 'R11', 'R12']);
  assert.equal(s.reforms.flatMap((r) => r.indicators).length, 12);
  assert.deepEqual(s.reforms.find((r) => r.code === 'R11')!.indicators.map((i) => i.code), ['R11-S1', 'R11-S2', 'R11-S3']);
  assert.equal(s.reforms.find((r) => r.code === 'R01')!.indicators.length, 0);
  const r02 = (await ind('R02-S1')).periods;
  assert.equal(r02.length, 4); // quarterly: the last four quarters
  assert.equal((await ind('R03-S1')).periods.length, 1); // once
  assert.equal((await ind('R09-S2')).periods.length, 12); // monthly
});

let id = 0;
await check('only the PIU reports; evidence needed for pass or fail, a reason for "not applicable"', async () => {
  const f = await photo();
  let r = await aee.post('/api/reforms/indicators/R02-S1/report', { period: Q, result: 'pass', files: [f] });
  assert.equal(r.statusCode, 403);
  r = await piu.post('/api/reforms/indicators/R02-S1/report', { period: Q, result: 'pass' });
  assert.equal(r.statusCode, 400);
  r = await piu.post('/api/reforms/indicators/R02-S1/report', { period: Q, result: 'na' });
  assert.equal(r.statusCode, 400);
  r = await piu.post('/api/reforms/indicators/R02-S1/report', { period: Q, result: 'pass', achieved: 9, out_of: 8, files: [f] });
  assert.equal(r.statusCode, 400);
  r = await piu.post('/api/reforms/indicators/R02-S1/report', { period: '1999-Q1', result: 'pass', files: [f] });
  assert.equal(r.statusCode, 400);
  r = await piu.post('/api/reforms/indicators/R02-S1/report', { period: Q, result: 'pass', achieved: 7, out_of: 8, note: 'All posts filled', files: [f] });
  assert.equal(r.statusCode, 200, r.body);
  id = r.json().id;
  r = await piu.post('/api/reforms/indicators/R02-S1/report', { period: Q, result: 'pass', files: [f] });
  assert.equal(r.statusCode, 409);
  assert.equal((await ind('R02-S1')).status, 'submitted');
});

await check('steps in order: the Commissioner and PDMC cannot act before the PMU', async () => {
  assert.equal((await comm.post(`/api/reforms/reports/${id}/decide`, { decision: 'forward' })).statusCode, 403);
  assert.equal((await pdmc.post(`/api/reforms/reports/${id}/decide`, { decision: 'forward' })).statusCode, 403);
  assert.equal((await ind('R02-S1', pmu)).periods[0].report!.can_act, true);
  assert.equal((await ind('R02-S1', comm)).periods[0].report!.can_act, false);
});

await check('PMU super-checks, PDMC approves, the Commissioner gives the final approval; each step recorded with who', async () => {
  let r = await pmu.post(`/api/reforms/reports/${id}/decide`, { decision: 'forward', note: 'Staff list seen' });
  assert.equal(r.json().status, 'checked');
  assert.equal((await pmu.post(`/api/reforms/reports/${id}/decide`, { decision: 'forward' })).statusCode, 403);
  assert.equal((await comm.post(`/api/reforms/reports/${id}/decide`, { decision: 'forward' })).statusCode, 403); // the PDMC comes first
  assert.equal((await pdmc.post(`/api/reforms/reports/${id}/decide`, { decision: 'observation', note: 'x' })).statusCode, 400);
  r = await pdmc.post(`/api/reforms/reports/${id}/decide`, { decision: 'forward' });
  assert.equal(r.json().status, 'approved');
  assert.equal((await state()).reforms.find((x) => x.code === 'R02')!.counts.complied, 0); // counts only from the final approval
  assert.equal((await pdmc.post(`/api/reforms/reports/${id}/decide`, { decision: 'forward' })).statusCode, 403);
  assert.equal((await comm.post(`/api/reforms/reports/${id}/decide`, { decision: 'return' })).statusCode, 400); // needs a reason
  assert.equal((await comm.post(`/api/reforms/reports/${id}/decide`, { decision: 'observation' })).statusCode, 400);
  r = await comm.post(`/api/reforms/reports/${id}/decide`, { decision: 'observation', note: 'Field-day logs to be attached next quarter' });
  assert.equal(r.json().status, 'reviewed');
  const p = (await ind('R02-S1')).periods[0];
  assert.equal(p.status, 'reviewed');
  assert.equal(p.report!.observation, true);
  assert.deepEqual(p.report!.steps.map((s) => s.step), ['submitted', 'checked', 'approved', 'reviewed']);
  assert.deepEqual(p.report!.steps.map((s) => s.by_role), ['piu_officer', 'pmu_officer', 'pgdmc_officer', 'commissioner']);
  assert.equal((await pdmc.post(`/api/reforms/reports/${id}/decide`, { decision: 'forward' })).statusCode, 409);
  const rf = (await state()).reforms.find((x) => x.code === 'R02')!;
  assert.equal(rf.counts.complied, 1);
  assert.equal(rf.counts.reviewed, 1);
});

await check('a return needs a reason, goes back to the PIU, shows in My tasks, and the PIU reports again', async () => {
  let r = await piu.post('/api/reforms/indicators/R09-S2/report', { period: M, result: 'fail', achieved: 70, out_of: 100, note: '70 of 100 resolved in time', files: [await photo()] });
  const rid = r.json().id;
  assert.equal((await pmu.post(`/api/reforms/reports/${rid}/decide`, { decision: 'return' })).statusCode, 400);
  r = await pmu.post(`/api/reforms/reports/${rid}/decide`, { decision: 'return', note: 'Attach the grievance register extract' });
  assert.equal(r.json().status, 'returned');
  const p = (await ind('R09-S2')).periods.find((x) => x.key === M)!;
  assert.equal(p.status, 'returned');
  assert.equal(p.can_report, true);
  const tasks = (await piu.get('/api/my-tasks')).json().tasks as { kind: string; title: string }[];
  assert.ok(tasks.some((t) => t.kind === 'reform' && t.title.startsWith('Report again: R09-S2')));
  r = await piu.post('/api/reforms/indicators/R09-S2/report', { period: M, result: 'fail', achieved: 70, out_of: 100, note: 'Register attached', files: [await photo()] });
  assert.equal(r.statusCode, 200);
  const pmuTasks = (await pmu.get('/api/my-tasks')).json().tasks as { kind: string; title: string }[];
  assert.ok(pmuTasks.some((t) => t.kind === 'reform' && t.title.startsWith('Super-check: R09-S2')));
});

await check('a person given two roles cannot take two steps on one report', async () => {
  // give the PMU officer the approve permission too: they still cannot approve what they super-checked
  await db.query(`INSERT INTO roles (ulb_id, key, label, base_role) VALUES (1, 'pmu_officer', 'PMU Officer', 'pmu_officer') ON CONFLICT DO NOTHING`);
  await db.query(`INSERT INTO role_permissions (ulb_id, role_key, action, allowed) VALUES (1, 'pmu_officer', 'reform.review', true) ON CONFLICT DO NOTHING`);
  const { invalidatePerms } = await import('../perms.ts');
  invalidatePerms();
  const p = (await ind('R09-S2', pmu)).periods.find((x) => x.key === M)!;
  assert.equal((await pmu.post(`/api/reforms/reports/${p.report!.id}/decide`, { decision: 'forward' })).json().status, 'checked');
  const r = await pmu.post(`/api/reforms/reports/${p.report!.id}/decide`, { decision: 'forward' });
  assert.equal(r.statusCode, 403);
  assert.match(r.json().error ?? r.body, /earlier step/);
});

console.log(`reforms: ${passed} checks passed`);
await check('a report the Commissioner approved under the first order still gets the final approval', async () => {
  const per = reformPeriods('quarterly', indiaDate())[2].key;
  const rid = (await piu.post('/api/reforms/indicators/R02-S1/report', { period: per, result: 'pass', files: [await photo()] })).json().id as number;
  assert.equal((await pmu.post(`/api/reforms/reports/${rid}/decide`, { decision: 'forward' })).statusCode, 200);
  await db.query(`UPDATE reform_reports SET status = 'approved' WHERE id = $1`, [rid]);
  await db.query(`INSERT INTO reform_steps (report_id, step, note, by_user) SELECT $1, 'approved', '', id FROM users WHERE email = 'commissioner@gwmc.local'`, [rid]);
  assert.equal((await comm.post(`/api/reforms/reports/${rid}/decide`, { decision: 'forward' })).json().status, 'reviewed');
});

await app.close();
process.exit(0);
