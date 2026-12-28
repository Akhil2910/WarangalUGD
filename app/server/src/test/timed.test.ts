/**
 * Timed activities (migration 024): the list starts without roles and reminds nobody; giving roles; the clock on a work
 * stretch (7 days, 14 on trunk sewers) from the stage changes and their dates; the calendar; doing, checking and returning;
 * late items passed up after 7 and 15 days; the due date kept when a rule changes later.
 * Run:  npm run test:timed -w server
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'wgl-test-timed-'));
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

import type { Activity, TimedItem } from 'shared';
const { addDays, indiaDate, timedPeriods, reachedOn, isTrunk } = await import('shared');
const today = indiaDate();
const ago = (n: number) => addDays(today, -n);
type Task = { kind: string; tone: string; title: string; detail: string; link: { type: string; code?: string } };
type Who = typeof piu;
const list = async (who = piu) => (await who.get('/api/timed')).json() as { items: TimedItem[]; totals: Record<string, number> };
const tasks = async (who: Who) => ((await who.get('/api/my-tasks')).json() as { tasks: Task[] }).tasks.filter((t) => t.kind === 'timed');
const master = async () => ((await pmu.get('/api/masters/activities')).json() as { activities: Activity[] }).activities;
const set = async (code: string, change: Partial<Activity>, who: Who = pmu) => who.post('/api/masters/activities', { ...(await master()).find((a) => a.code === code)!, ...change });
const make = async (name: string) => (await aee.post('/api/site/stretches', { name, dpr_pipes: full.stretches[pick++].pipes.map((p: unknown[]) => p[0]) })).json().code as string;
let pick = 0;
const move = async (code: string, to: number, on?: string, who: Who = insp) => who.post(`/api/stretches/${code}/work-stage`, { to, ...(on ? { on } : {}) });
const ok = (r: { statusCode: number; body: string }) => assert.equal(r.statusCode, 200, r.body);

await check('the rules: calendar periods, the day a stage was reached, trunk sewers', async () => {
  const p = (every: 'month' | 'quarter' | 'half' | 'year', due_day: number, from: string, to: string, due_month: number | null = null) => timedPeriods({ every, due_day, due_month }, from, to).map((x) => [x.key, x.label, x.due]);
  assert.deepEqual(p('month', 3, '2026-12-28', '2026-12-28'), [['2026-12', 'Dec 2026', '2027-01-03']]);
  assert.deepEqual(p('month', 3, '2027-01-03', '2027-02-04').map((x) => x[2]), ['2027-01-03', '2027-02-03', '2027-03-03']);
  assert.deepEqual(p('quarter', 10, '2026-12-28', '2026-12-28'), [['2026-Q4', 'Oct–Dec 2026', '2027-01-10']]);
  assert.deepEqual(p('half', 21, '2026-12-28', '2026-12-28'), [['2026-H2', 'Jul–Dec 2026', '2027-01-21']]);
  assert.deepEqual(p('year', 30, '2026-12-28', '2026-12-28', 4), [['2027', '2027', '2027-04-30']]);
  assert.deepEqual(p('year', 31, '2027-01-01', '2027-01-01', 2)[0][2], '2027-02-28');
  assert.equal(reachedOn([{ from: 0, to: 1, on: 'a' }, { from: 1, to: 0, on: 'b' }, { from: 0, to: 2, on: 'c' }], 1), 'c');
  assert.equal(reachedOn([{ from: 0, to: 0, on: 'a' }], 1), null);
  assert.deepEqual([isTrunk({ max_dia_mm: 300, max_depth_m: 3 }), isTrunk({ max_dia_mm: 315, max_depth_m: null }), isTrunk({ max_dia_mm: 200, max_depth_m: 3.1 })], [false, true, true]);
});

await check('30 activities from Draft 11, none with a role; they are listed, and nobody is reminded', async () => {
  const m = await master();
  assert.equal(m.length, 30);
  assert.ok(m.every((a) => !a.done_roles.length && !a.check_roles.length && !a.late1_roles.length && !a.late2_roles.length));
  assert.deepEqual([m.find((a) => a.code === 'T-01')!.days, m.find((a) => a.code === 'T-01')!.trunk_days, m.find((a) => a.code === 'T-02')!.days], [7, 14, 21]);
  const d = await list();
  assert.equal(d.items.length, 12); // the coming period of each calendar activity
  assert.ok(d.items.every((i) => !i.assigned && i.late_days === 0));
  assert.equal(d.totals.unassigned, 14);
  for (const who of [piu, pmu, comm, aee, insp]) assert.equal((await tasks(who)).length, 0);
});

let A = '', B = '';
await check('stage clock: 7 days, 14 on trunk sewers, from the day the road was cut; dates are checked', async () => {
  A = await make('Clock lane'); B = await make('Trunk lane');
  await db.query('UPDATE stretches SET max_dia_mm = 200, max_depth_m = 2 WHERE code = $1', [A]);
  await db.query('UPDATE stretches SET max_dia_mm = 400, max_depth_m = 2 WHERE code = $1', [B]);
  assert.equal((await move(A, 1, addDays(today, 1))).statusCode, 400);
  assert.equal((await move(A, 1, '2026-02-31')).statusCode, 400);
  ok(await move(A, 1, ago(16)));
  ok(await move(B, 1, ago(16)));
  assert.equal((await move(A, 2, ago(17))).statusCode, 400); // before the stage it is at
  const it = (await list()).items;
  const a = it.find((i) => i.stretch_code === A)!, b = it.find((i) => i.stretch_code === B)!;
  assert.deepEqual([a.code, a.started_on, a.due_on, a.late_days, a.trunk, a.assigned], ['T-01', ago(16), ago(9), 9, false, false]);
  assert.deepEqual([b.due_on, b.late_days, b.trunk], [ago(2), 2, true]);
  assert.equal((await tasks(aee)).length, 0);
});

await check('roles: only those who keep the masters set them; unknown roles and wrong rules are refused', async () => {
  assert.equal((await set('T-01', { done_roles: ['aee'] }, piu)).statusCode, 403);
  assert.equal((await set('T-01', { done_roles: ['nobody'] })).statusCode, 400);
  assert.equal((await set('T-01', { end_stage: 1 })).statusCode, 400);
  assert.equal((await set('T-01', { days: null })).statusCode, 400);
  assert.equal((await set('T-01', { late1_roles: ['pmu_officer'], late1_days: 9, late2_roles: ['commissioner'], late2_days: 3 })).statusCode, 400);
  ok(await set('T-01', { done_roles: ['aee', 'contractor'], check_roles: ['aee', 'piu_officer'], late1_roles: ['pmu_officer'], late2_roles: ['commissioner'] }));
});

await check('reminders and passing up: the AEE is told at once, the PMU after 7 days late, the Commissioner after 15', async () => {
  const t = await tasks(aee);
  assert.deepEqual(t.map((x) => [x.tone, x.link.code]).sort(), [['bad', A], ['bad', B]].sort());
  let p = await tasks(pmu);
  assert.equal(p.length, 1);
  assert.match(p[0].title, /Late: Back-fill the trench \(1\)/); // 9 days late; the trunk one only 2
  assert.equal((p[0] as { n?: number }).n, 1); // the menu and the PMU home count records, not lines
  assert.equal((await tasks(comm)).length, 0);
  assert.equal((await tasks(insp)).length, 0);
  ok(await set('T-01', { days: 1 })); // 15 days late now
  assert.equal((await tasks(comm)).length, 1);
  ok(await set('T-01', { days: 7 }));
  p = await tasks(comm);
  assert.equal(p.length, 0);
});

await check('recording the back-fill closes the clock with its due date; another person checks it; a return comes back', async () => {
  const id = (await list()).items.find((i) => i.stretch_code === A)!;
  assert.equal((await aee.post('/api/timed/done', { activity_id: id.activity_id, period: id.period, stretch_code: A })).statusCode, 400); // by the stage, not by a tick
  ok(await move(A, 2, ago(12))); ok(await move(A, 3, ago(11)));
  ok(await move(A, 4, ago(8), aee));
  let all = (await list(aee)).items.filter((i) => i.stretch_code === A);
  let x = all.find((i) => i.code === 'T-01')!;
  assert.deepEqual([x.state, x.done_on, x.due_on, x.late_days, x.can_check], ['done', ago(8), ago(9), 1, false]); // the AEE did it
  const r = all.find((i) => i.code === 'T-02')!;
  assert.deepEqual([r.state, r.started_on, r.due_on], ['open', ago(8), addDays(ago(8), 21)]);
  assert.equal((await aee.post(`/api/timed/${x.id}/check`, { decision: 'accept' })).statusCode, 403);
  assert.equal((await tasks(piu)).filter((t) => t.tone === 'wait').length, 1);
  assert.equal((await piu.post(`/api/timed/${x.id}/check`, { decision: 'return' })).statusCode, 400);
  ok(await piu.post(`/api/timed/${x.id}/check`, { decision: 'return', note: 'Layers not rolled' }));
  x = (await list(aee)).items.find((i) => i.id === x.id)!;
  assert.deepEqual([x.state, x.can_done, x.late_days], ['returned', true, 9]);
  assert.equal((await insp.post('/api/timed/done', { activity_id: x.activity_id, period: x.period, stretch_code: A })).statusCode, 403);
  assert.equal((await aee.post('/api/timed/done', { activity_id: x.activity_id, period: x.period, stretch_code: A, done_on: ago(17) })).statusCode, 400);
  ok(await aee.post('/api/timed/done', { activity_id: x.activity_id, period: x.period, stretch_code: A, note: 'Rolled again' }));
  assert.equal((await aee.post('/api/timed/done', { activity_id: x.activity_id, period: x.period, stretch_code: A })).statusCode, 409);
  ok(await piu.post(`/api/timed/${x.id}/check`, { decision: 'accept' }));
  x = (await list()).items.find((i) => i.id === x.id)!;
  assert.equal(x.state, 'closed');
  assert.deepEqual(x.history.map((h) => h.step), ['done', 'returned', 'done', 'checked']);
  // a later change of the rule does not rewrite what was done
  ok(await set('T-01', { days: 30 }));
  assert.equal((await list()).items.find((i) => i.id === x.id)!.due_on, ago(9));
  ok(await set('T-01', { days: 7 }));
  // moved back before the back-fill: the clock runs again, from the same day
  ok(await move(A, 3, undefined, aee));
  all = (await list()).items.filter((i) => i.stretch_code === A);
  assert.deepEqual(all.map((i) => [i.code, i.state, i.started_on]), [['T-01', 'open', ago(16)]]);
  const w = (await aee.get(`/api/stretches/${A}/work`)).json() as { timed: TimedItem[] };
  assert.equal(w.timed.length, 1);
});

await check('calendar: counted from the day a role is given; marked done once, by that role; the next period follows', async () => {
  ok(await set('C-01', { done_roles: ['field_inspector'] }));
  const c = async (who: Who = insp) => (await list(who)).items.filter((i) => i.code === 'C-01');
  let i = (await c())[0];
  assert.equal((await c()).length, 1);
  assert.ok(i.due_on >= today && i.can_done && i.late_days === 0);
  assert.equal((await aee.post('/api/timed/done', { activity_id: i.activity_id, period: i.period })).statusCode, 403);
  assert.equal((await insp.post('/api/timed/done', { activity_id: i.activity_id, period: '2020-01' })).statusCode, 404);
  assert.equal((await insp.post('/api/timed/done', { activity_id: i.activity_id, period: i.period, done_on: addDays(today, 1) })).statusCode, 400);
  ok(await insp.post('/api/timed/done', { activity_id: i.activity_id, period: i.period, note: 'All in' }));
  assert.equal((await insp.post('/api/timed/done', { activity_id: i.activity_id, period: i.period })).statusCode, 409);
  i = (await c())[0];
  assert.deepEqual([i.state, i.late_days, i.done_by_name !== null], ['closed', 0, true]); // no role checks it
  // three months on: the missed ones are late
  await db.query(`UPDATE activity_master SET from_date = $1 WHERE code = 'C-01'`, [ago(70)]);
  const late = (await c()).filter((x) => x.state === 'open');
  assert.ok(late.length >= 2 && late.every((x) => x.late_days > 0 || x.due_on >= today));
  assert.ok((await tasks(insp)).some((t) => t.tone === 'bad'));
  assert.equal((await set('C-01', { every: 'quarter' })).statusCode, 409); // recorded already
});

await check('an added role joins the built-in ones: it can be given an activity, and its person is reminded', async () => {
  const keys = async () => ((await pmu.get('/api/masters/activities')).json() as { roles: { key: string }[] }).roles.map((r) => r.key);
  const before = await keys();
  await db.query(`INSERT INTO roles (ulb_id, key, label, base_role, builtin, active, sort) VALUES (1, 'r_accounts', 'PIU Accounts Officer', 'piu_officer', false, true, 100)`);
  assert.deepEqual(await keys(), [...before, 'r_accounts']);
  ok(await set('C-05', { done_roles: ['r_accounts', 'dee'], check_roles: ['pmu_officer'], remind_days: 60 }));
  assert.equal((await tasks(piu)).filter((t) => /returns filed/.test(t.title)).length, 0);
  await db.query(`UPDATE users SET role_key = 'r_accounts' WHERE role = 'piu_officer'`);
  assert.equal((await tasks(piu)).filter((t) => /returns filed/.test(t.title)).length, 1);
  await db.query(`UPDATE users SET role_key = NULL WHERE role_key = 'r_accounts'`);
  await db.query(`UPDATE roles SET active = false WHERE key = 'r_accounts'`);
  assert.deepEqual(await keys(), before);
});

await check('activities can be added and switched off', async () => {
  const add = { code: 'T-03', name: 'Lay the pipe', kind: 'stage', start_stage: 1, end_stage: 3, days: 4 };
  ok(await pmu.post('/api/masters/activities', add));
  assert.equal((await pmu.post('/api/masters/activities', add)).statusCode, 409);
  assert.equal((await pmu.post('/api/masters/activities', { ...add, code: 'T-04', kind: 'later' })).statusCode, 400);
  assert.equal((await list()).items.filter((i) => i.code === 'T-03').length, 1); // the trunk lane is still at stage 1
  ok(await set('T-03', { active: false }));
  assert.equal((await list()).items.filter((i) => i.code === 'T-03').length, 0);
});

console.log(`timed: ${passed} checks passed`);
await app.close();
await db.close();
