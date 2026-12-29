/**
 * Corrective actions and the reform scorecard: an approved Not / Partially complied report opens an action; managing it;
 * the owner (or the PIU) marks it done with evidence; another person closes or reopens it; My tasks; the scorecard as
 * plain counts (complied, partially, not complied, not applicable, not reported), with no score and no weights.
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
const pdmc = await signIn('pgdmc@gwmc.local');
const aee = await signIn('aee@gwmc.local');
const insp = await signIn('inspector@gwmc.local');
const doc = async () => ({ id: (await piu.post('/api/files', { kind: 'document', name: 'proof.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4\n%t\n').toString('base64') })).json().id as string, name: 'proof.pdf', kind: 'document' as const });
type Act = { id: number; ref: string; status: string; severity: string; due_date: string; overdue: boolean; owner_id: string | null; reform: string; indicator: string; result: string; can: Record<string, boolean> };
const acts = async (who = pmu, qs = '') => (await who.get(`/api/actions${qs}`)).json() as { actions: Act[]; totals: Record<string, number> };
type T = { complied: number; partial: number; not_complied: number; na: number; not_reported: number; with_evidence: number };
type Sc = { tally: T; evidence: number | null; actions: { open: number }; reforms: { code: string; tally: T; evidence: number | null; indicators: { code: string; tally: T }[]; actions: { open: number } }[] };
const sc = async (qs = '') => (await piu.get(`/api/reforms/scorecard${qs}`)).json() as Sc;

/** Report a project indicator and take it to the Commissioner's approval. */
async function approveProject(code: string, period: string, result: string, note = 'gap noted') {
  const r = await piu.post(`/api/reforms/indicators/${code}/report`, { period, result, note, files: result === 'na' ? [] : [await doc()] });
  assert.equal(r.statusCode, 200, r.body);
  const id = r.json().id as number;
  assert.equal((await pmu.post(`/api/reforms/reports/${id}/decide`, { decision: 'forward' })).statusCode, 200);
  for (const who of [pdmc, comm]) assert.equal((await who.post(`/api/reforms/reports/${id}/decide`, { decision: 'forward' })).statusCode, 200);
  return id;
}
const Q = (i = 0) => reformPeriods('quarterly', indiaDate())[i].key;

await check('scorecard before anything is approved: all project indicators not reported, no results', async () => {
  const s = await sc();
  assert.deepEqual([s.tally.complied, s.tally.partial, s.tally.not_complied, s.tally.na], [0, 0, 0, 0]);
  assert.equal(s.evidence, null);
  const r02 = s.reforms.find((r) => r.code === 'R02')!;
  assert.equal(r02.tally.not_reported, r02.indicators.length);
  assert.ok(!('index' in s) && !('weight' in r02) && !('rag' in r02));
  assert.equal((await pmu.post('/api/masters/reform-weights', { weights: { R01: 9, R12: 4 } })).statusCode, 404); // no weights any more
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

await check('scorecard: counts per reform and in all, evidence coverage, reports in approval only when asked', async () => {
  const s = await sc();
  const of = (x: Sc, c: string) => x.reforms.find((r) => r.code === c)!;
  assert.equal(of(s, 'R02').tally.complied, 1);
  assert.equal(of(s, 'R02').evidence, 1);
  assert.equal(of(s, 'R05').tally.partial, 1); // R05-S2; R05-S1 has no result yet
  assert.equal(of(s, 'R05').tally.not_reported, 1);
  assert.equal(of(s, 'R05').actions.open, 1);
  assert.equal(of(s, 'R10').indicators.find((i) => i.code === 'R10-S1')!.tally.not_complied, 1);
  for (const k of ['complied', 'partial', 'not_complied', 'na', 'not_reported'] as const)
    assert.equal(s.tally[k], s.reforms.reduce((a, r) => a + r.tally[k], 0), k);
  // a report still in the chain counts only when asked
  const rf = (await piu.get('/api/reforms')).json() as { reforms: { indicators: { code: string; periods: { key: string }[] }[] }[] };
  const period = rf.reforms.flatMap((x) => x.indicators).find((x) => x.code === 'R05-S1')!.periods[0].key;
  const r = await piu.post('/api/reforms/indicators/R05-S1/report', { period, result: 'pass', note: '', files: [await doc()] });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(of(await sc(), 'R05').tally.complied, 0);
  const p = of(await sc('?pending=1'), 'R05');
  assert.equal(p.tally.complied, 1);
  assert.equal(p.tally.not_reported, 0);
});

await check('work indicators count once per stretch, and due stretches without a result are not reported; critical + Not complied is a high action', async () => {
  const m = (await pmu.get('/api/masters')).json() as { indicators: { id: number; code: string; kind: string; stage_no: number | null; reform: string; name: string; rule: string; freq: string }[] };
  const row = m.indicators.find((i) => i.kind === 'work' && i.code === 'R04-S2' && i.stage_no === 1)!;
  assert.equal((await pmu.post('/api/masters/indicators', { ...row, critical: true, weight: null })).statusCode, 200);
  const CODE = (await aee.post('/api/site/stretches', { name: 'Scorecard lane', dpr_pipes: full.stretches[0].pipes.map((p: unknown[]) => p[0]) })).json().code as string;
  assert.equal((await insp.post(`/api/stretches/${CODE}/work-stage`, { to: 1 })).statusCode, 200);
  const s2 = async () => (await sc()).reforms.find((x) => x.code === 'R04')!.indicators.find((x) => x.code === 'R04-S2')!.tally;
  const before = await s2();
  assert.ok(before.not_reported >= 1);
  const r = await piu.post(`/api/stretches/${CODE}/work/${row.id}/report`, { result: 'fail', note: 'No barricades at the trench', files: [await doc()] });
  assert.equal(r.statusCode, 200, r.body);
  const id = r.json().id as number;
  await pmu.post(`/api/work-reports/${id}/decide`, { decision: 'forward' });
  for (const who of [pdmc, comm]) await who.post(`/api/work-reports/${id}/decide`, { decision: 'forward' });
  const after = await s2();
  assert.equal(after.not_complied, before.not_complied + 1);
  assert.equal(after.not_reported, before.not_reported - 1);
  const a = (await acts()).actions.find((x) => x.indicator === 'R04-S2')!;
  assert.equal(a.severity, 'high'); // critical + Not complied
});

console.log(`actions: ${passed} checks passed`);
await app.close();
await db.close();
