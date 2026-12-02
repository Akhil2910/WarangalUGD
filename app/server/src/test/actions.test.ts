/**
 * Reform scorecard and corrective actions (migration 022): reform weights; indicator weight and critical flag;
 * an approved Not complied / Partially complied report opens an action with severity and due date; the owner (or
 * the PIU) marks it done with evidence; another person closes or reopens it; My tasks; the scorecard's scores,
 * applicable weights, RAG (critical breach = red) and the portfolio index.
 * Run:  npm run test:actions -w server
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'wgl-test-actions-'));
const { buildApp } = await import('../app.ts');
const { migrate, openDb } = await import('../db.ts');
const { seedAccounts } = await import('../auth.ts');
const { DATA_DIR } = await import('../config.ts');
const { indiaDate, addDays, reformPeriods } = await import('shared');

const full = JSON.parse(readFileSync(path.join(DATA_DIR, 'stretches_seed.json'), 'utf8'));
const db = await openDb();
await migrate(db, () => {});
await seedAccounts(db, () => {});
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
  const me = (await app.inject({ url: '/api/auth/me', headers: { cookie } })).json().user as { id: string };
  return { id: me.id, get: (url: string) => app.inject({ url, headers: { cookie } }), post: (url: string, payload: unknown) => app.inject({ method: 'POST', url, headers: { ...H, cookie }, payload: payload as object }) };
}
let passed = 0;
async function check(name: string, fn: () => Promise<void>) { await fn(); passed++; console.log(`  ok  ${name}`); }
const piu = await signIn('piu@gwmc.local');
const pmu = await signIn('pmu@gwmc.local');
const comm = await signIn('commissioner@gwmc.local');
const aee = await signIn('aee@gwmc.local');
const insp = await signIn('inspector@gwmc.local');
const doc = async () => ({ id: (await piu.post('/api/files', { kind: 'document', name: 'proof.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4\n%t\n').toString('base64') })).json().id as string, name: 'proof.pdf', kind: 'document' as const });
type Act = { id: number; ref: string; status: string; severity: string; due_date: string; overdue: boolean; owner_id: string | null; reform: string; indicator: string; result: string; can: Record<string, boolean> };
const acts = async (who = pmu, qs = '') => (await who.get(`/api/actions${qs}`)).json() as { actions: Act[]; totals: Record<string, number> };
type Sc = { index: number | null; rag: string; critical: number; weight_total: number; reforms: { code: string; weight: number; applicable_weight: number; score: number | null; rag: string; critical: number; evidence: number | null; actions: { open: number } }[] };
const sc = async (qs = '') => (await piu.get(`/api/reforms/scorecard${qs}`)).json() as Sc;

/** Report a project indicator and take it to the Commissioner's approval. */
async function approveProject(code: string, period: string, result: string, note = 'gap noted') {
  const r = await piu.post(`/api/reforms/indicators/${code}/report`, { period, result, note, files: result === 'na' ? [] : [await doc()] });
  assert.equal(r.statusCode, 200, r.body);
  const id = r.json().id as number;
  assert.equal((await pmu.post(`/api/reforms/reports/${id}/decide`, { decision: 'forward' })).statusCode, 200);
  assert.equal((await comm.post(`/api/reforms/reports/${id}/decide`, { decision: 'forward' })).statusCode, 200);
  return id;
}
const Q = (i = 0) => reformPeriods('quarterly', indiaDate())[i].key;

await check('reform weights from the UCF list add up to 100%; only PMU / Commissioner change them, and only to a total of 100%', async () => {
  const m = (await piu.get('/api/masters')).json() as { weights: Record<string, number> };
  assert.equal(m.weights.R05, 14);
  assert.equal(m.weights.R12, 5);
  assert.equal(Object.values(m.weights).reduce((a, x) => a + x, 0), 100);
  assert.equal((await piu.post('/api/masters/reform-weights', { weights: { R01: 9, R12: 4 } })).statusCode, 403);
  assert.equal((await pmu.post('/api/masters/reform-weights', { weights: { R01: 20 } })).statusCode, 400);
  assert.equal((await pmu.post('/api/masters/reform-weights', { weights: { R01: 9, R12: 4 } })).statusCode, 200);
  assert.equal((await sc()).weight_total, 100);
});

await check('no result, no score: every reform grey and the index empty before anything is approved', async () => {
  const s = await sc();
  assert.equal(s.index, null);
  assert.ok(s.reforms.every((r) => r.rag === 'grey'));
});

let actId = 0;
await check('an approved Not complied report opens a corrective action (medium, due in 15 days); Complied opens none; Partial is low', async () => {
  await approveProject('R02-S1', Q(1), 'pass');
  assert.equal((await acts()).actions.length, 0);
  await approveProject('R10-S1', Q(1), 'fail', 'Air monitoring missed this quarter');
  let a = (await acts()).actions;
  assert.equal(a.length, 1);
  assert.equal(a[0].severity, 'medium');
  assert.equal(a[0].due_date, addDays(indiaDate(), 15));
  assert.equal(a[0].reform, 'R10');
  assert.equal(a[0].ref, `CA-${String(a[0].id).padStart(4, '0')}`);
  actId = a[0].id;
  await approveProject('R05-S2', Q(1), 'partial', 'Billing at 70%');
  a = (await acts()).actions;
  assert.equal(a.find((x) => x.indicator === 'R05-S2')!.severity, 'low');
  // only after the Commissioner approves: a report still with the PMU opens nothing
  const r = await piu.post('/api/reforms/indicators/R10-S1/report', { period: Q(0), result: 'fail', note: 'pending', files: [await doc()] });
  assert.equal(r.statusCode, 200);
  assert.equal((await acts()).actions.length, 2);
});

await check('manage: PMU assigns the owner, moves the due date and severity; the PIU cannot; history kept', async () => {
  assert.equal((await piu.post(`/api/actions/${actId}/update`, { owner_id: aee.id })).statusCode, 403);
  assert.equal((await pmu.post(`/api/actions/${actId}/update`, { owner_id: aee.id, severity: 'high', due_date: addDays(indiaDate(), -1), note: 'AEE to arrange the lab' })).statusCode, 200);
  const d = (await pmu.get(`/api/actions/${actId}`)).json() as { action: Act; events: { kind: string }[] };
  assert.equal(d.action.owner_id, aee.id);
  assert.equal(d.action.severity, 'high');
  assert.equal(d.action.overdue, true);
  assert.deepEqual(d.events.map((e) => e.kind), ['opened', 'assigned']);
  const t = (await aee.get('/api/my-tasks')).json() as { tasks: { title: string; tone: string; link: { type: string } }[] };
  assert.ok(t.tasks.some((x) => x.link.type === 'action' && x.tone === 'bad' && x.title.startsWith('Put right: R10-S1')));
  const c = (await comm.get('/api/my-tasks')).json() as { tasks: { title: string }[] };
  assert.ok(c.tasks.some((x) => x.title.startsWith('Overdue: 1 corrective action')));
  assert.equal((await acts(pmu, '?status=overdue')).actions.length, 1);
});

await check('done: only the owner, with a note and evidence; closing needs another person; reopen needs a reason', async () => {
  assert.equal((await piu.post(`/api/actions/${actId}/done`, { note: 'done', files: [await doc()] })).statusCode, 403); // owned by the AEE
  assert.equal((await aee.post(`/api/actions/${actId}/done`, { note: 'Lab report attached', files: [] })).statusCode, 400);
  const f = (await aee.post('/api/files', { kind: 'document', name: 'lab.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4\n%l\n').toString('base64') })).json().id as string;
  assert.equal((await aee.post(`/api/actions/${actId}/done`, { note: 'Air monitoring done by NABL lab', files: [{ id: f, name: 'lab.pdf', kind: 'document' }] })).statusCode, 200);
  assert.equal((await aee.post(`/api/actions/${actId}/verify`, { decision: 'close' })).statusCode, 403);
  assert.equal((await pmu.post(`/api/actions/${actId}/verify`, { decision: 'reopen' })).statusCode, 400);
  assert.equal((await pmu.post(`/api/actions/${actId}/verify`, { decision: 'reopen', note: 'Report has no date' })).statusCode, 200);
  assert.equal((await aee.post(`/api/actions/${actId}/done`, { note: 'Dated report attached', files: [{ id: f, name: 'lab.pdf', kind: 'document' }] })).statusCode, 200);
  assert.equal((await pmu.post(`/api/actions/${actId}/verify`, { decision: 'close' })).statusCode, 200);
  const d = (await pmu.get(`/api/actions/${actId}`)).json() as { action: Act; events: { kind: string }[] };
  assert.equal(d.action.status, 'closed');
  assert.deepEqual(d.events.map((e) => e.kind), ['opened', 'assigned', 'done', 'reopened', 'done', 'closed']);
  // an unassigned action is the PIU's to mark done
  const low = (await acts()).actions.find((x) => x.indicator === 'R05-S2')!;
  assert.equal(low.can.done, false); // PMU view
  assert.equal((await acts(piu)).actions.find((x) => x.id === low.id)!.can.done, true);
});

await check('scorecard: scores per reform, applicable weight, partial counts half, evidence coverage, portfolio index', async () => {
  const s = await sc();
  const r02 = s.reforms.find((r) => r.code === 'R02')!;
  assert.equal(r02.score, 1);
  assert.equal(r02.rag, 'green');
  assert.equal(r02.evidence, 1);
  const r05 = s.reforms.find((r) => r.code === 'R05')!;
  assert.equal(r05.score, 0.5); // R05-S2 partial; R05-S1 has no result yet
  assert.equal(r05.applicable_weight, 14 * 0.5); // half its indicators have results
  assert.equal(r05.rag, 'red');
  assert.equal(r05.actions.open, 1);
  const r10 = s.reforms.find((r) => r.code === 'R10')!;
  assert.equal(r10.score, 0);
  // index: weighted by the reform weights of reforms with data (R02 8, R05 14, R10 8)
  assert.ok(Math.abs((s.index as number) - (8 * 1 + 14 * 0.5 + 8 * 0) / 30) < 1e-9);
  // reports still in the chain count only when asked
  const p = await sc('?pending=1');
  assert.equal(p.reforms.find((r) => r.code === 'R10')!.score, 0);
});

await check('a critical indicator Not complied turns its reform red even with a high score; work indicators count per stretch', async () => {
  const m = (await pmu.get('/api/masters')).json() as { indicators: { id: number; code: string; kind: string; stage_no: number | null; reform: string; name: string; rule: string; freq: string }[] };
  const row = m.indicators.find((i) => i.kind === 'work' && i.code === 'R04-S2' && i.stage_no === 1)!;
  assert.equal((await pmu.post('/api/masters/indicators', { ...row, critical: true, weight: null })).statusCode, 200);
  const CODE = (await aee.post('/api/site/stretches', { name: 'Scorecard lane', dpr_pipes: full.stretches[0].pipes.map((p: unknown[]) => p[0]) })).json().code as string;
  assert.equal((await insp.post(`/api/stretches/${CODE}/work-stage`, { to: 1 })).statusCode, 200);
  const r = await piu.post(`/api/stretches/${CODE}/work/${row.id}/report`, { result: 'fail', note: 'No barricades at the trench', files: [await doc()] });
  assert.equal(r.statusCode, 200, r.body);
  const id = r.json().id as number;
  await pmu.post(`/api/work-reports/${id}/decide`, { decision: 'forward' });
  await comm.post(`/api/work-reports/${id}/decide`, { decision: 'forward' });
  const s = await sc();
  const r04 = s.reforms.find((x) => x.code === 'R04')!;
  assert.equal(r04.critical, 1);
  assert.equal(r04.rag, 'red');
  assert.equal(s.rag, 'red');
  const a = (await acts()).actions.find((x) => x.indicator === 'R04-S2')!;
  assert.equal(a.severity, 'high'); // critical + Not complied
});

console.log(`actions: ${passed} checks passed`);
await app.close();
await db.close();
