/**
 * Monthly office forms (Step 6, migration 031): the welfare return, interviews, labour terms, camps, worker grievances, the contractor's
 * two reports against the registers, what is due or late, complaints entered by the PIU, and restricted cases.
 * Run:  npm run test:monthly -w server
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'wgl-test-monthly-'));
const { DATA_DIR } = await import('../config.ts');
const { buildApp } = await import('../app.ts');
const { migrate, openDb } = await import('../db.ts');
const { seedAccounts } = await import('../auth.ts');
const { loadComplianceItems, loadStretches } = await import('../seed.ts');
const { invalidatePerms } = await import('../perms.ts');
const { resetPublicLimits } = await import('../grievances.ts');
const { addDays, formDue, indiaDate, monthsBack, monthState, nextMonth, officeFindings, officeMissing, officePublic, workerGrievance } = await import('shared');
type Data = Record<string, unknown>;

const db = await openDb();
await migrate(db, () => {});
await seedAccounts(db, () => {});
await loadComplianceItems(db, () => {});
const seed = JSON.parse(readFileSync(path.join(DATA_DIR, 'stretches_seed.json'), 'utf8')) as { version: number; stretches: { ward: number }[] }, few = path.join(process.env.STATE_DIR, 'few.json');
writeFileSync(few, JSON.stringify({ version: seed.version, stretches: seed.stretches.filter((x) => x.ward === 56).slice(0, 5) }));
await loadStretches(db, () => {}, few);
const app = await buildApp(db);
const pwFile = readFileSync(path.join(process.env.STATE_DIR, 'initial-passwords.txt'), 'utf8');
const otp = (email: string) => pwFile.split('\n').find((l) => l.includes(email))!.split('one-time password: ')[1].trim();
const H = { 'x-wgl-request': '1', 'content-type': 'application/json' };
async function signIn(email: string) {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email, password: otp(email) } });
  let cookie = `wgl_session=${r.cookies.find((c) => c.name === 'wgl_session')!.value}`;
  const r2 = await app.inject({ method: 'POST', url: '/api/auth/change-password', headers: { ...H, cookie }, payload: { currentPassword: otp(email), newPassword: 'test-password-123' } });
  cookie = `wgl_session=${r2.cookies.find((c) => c.name === 'wgl_session')!.value}`;
  return { get: (url: string) => app.inject({ url, headers: { cookie } }), post: (url: string, payload: unknown = {}) => app.inject({ method: 'POST', url, headers: { ...H, cookie }, payload: payload as object }) };
}
type Who = Awaited<ReturnType<typeof signIn>>;
let passed = 0;
async function check(name: string, fn: () => Promise<void>) { await fn(); passed++; console.log(`  ok  ${name}`); }
const [piu, pmu, comm, pdmc, aee, contractor] = [await signIn('piu@gwmc.local'), await signIn('pmu@gwmc.local'), await signIn('commissioner@gwmc.local'), await signIn('pgdmc@gwmc.local'), await signIn('aee@gwmc.local'), await signIn('contractor@gwmc.local')];
const today = indiaDate(), ago = (n: number) => addDays(today, -n), now = today.slice(0, 7), last = monthsBack('2026-01', now, 2)[1], before = monthsBack('2026-01', now, 3)[2];
const up = async (kind: 'document' | 'photo', w: Who = piu) => ({ id: (await w.post('/api/files', kind === 'document' ? { kind, name: 'p.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4\n%t\n').toString('base64') }
  : { kind, name: 'p.jpg', mime: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array(40).fill(1)]).toString('base64') })).json().id as string, name: 'p', kind });
const doc = [await up('document')], photo = [await up('photo')];
type Rec = { id: number; kind: string; rev: number; data: Data; restricted: boolean; findings?: number; can: Record<string, boolean> };
type Line = { kind: string; state: string; note: string; id: number | null };
type List = { records: Rec[]; summary: Record<string, string[]>; monthly: { month: string; package: string; lines: Line[] }[] };
const list = async (w: Who = piu) => (await w.get('/api/office')).json() as List;
type One = { record: Rec; compared: { what: string; report: string; register: string | null; differs: boolean }[]; findings: string[] };
const rec = async (id: number, w: Who = piu) => (await w.get(`/api/office/${id}`)).json() as One;
const save = (kind: string, data: Data, more: Data = {}, w: Who = piu) => w.post('/api/office', { kind, data, ...more });
const change = async (id: number, x: Data) => { const r = (await rec(id)).record; return save(r.kind, { ...r.data, ...x }, { id, rev: r.rev }); };
const ok = async <T = { id: number }>(p: Promise<{ statusCode: number; body: string; json: () => unknown }>) => { const r = await p; assert.equal(r.statusCode, 200, r.body); return r.json() as T; };
const no = async (p: Promise<{ statusCode: number; body: string }>, code: number, re?: RegExp) => { const r = await p; assert.equal(r.statusCode, code, r.body); if (re) assert.match(r.body, re); };
const tasks = async (w: Who) => ((await w.get('/api/my-tasks')).json() as { tasks: { title: string; tone: string; detail: string; link: Record<string, string> }[] }).tasks.filter((t) => ['office', 'grievance'].includes(t.link.type));
const cell = async (kind: string, month = last, p = '') => (await list()).monthly.find((m) => m.month === month && m.package === p)!.lines.find((l) => l.kind === kind)!;

const WEL = { month: last, workers: 40, women: 10, unskilled: 30, local: 20, inducted: 5, ids_issued: 5, water: true, water_test_on: ago(40), water_test: doc, shade: 'na', children: 0, creche: 'na', toilets: true, first_aid: true, ages_checked: true };
const CHK = { checked_on: today, ...Object.fromEntries(['numbers', 'induction', 'water', 'shade', 'creche', 'toilets', 'ages'].map((k) => [`chk_${k}`, true])) };
const INT = { on: `${last}-15`, worker_ref: 'TEST-7', gender: 'woman', adult: true, has_id: true, inducted: true, ppe: true, knows_grm: true, water: 'yes', shade: 'na', creche: 'na', camp_ok: 'na', fee_paid: false, documents_held: false, debt_bound: false, wages_on_time: true, min_wage: true, equal_pay: true, concerns: 'None' };
const CAMP = { camp: 'TEST – Camp A', on: `${before}-10`, homes_m: 800, water_m: 900, noc: doc, ...Object.fromEntries(['space', 'ventilation', 'lighting', 'cooking', 'waste', 'water', 'toilets', 'first_aid', 'fire'].map((k) => [k, true])), creche: 'na', photos: photo, result: 'pass' };
const WG = { received_on: today, channel: 'box', category: 'living', details: 'TEST – Leaking roof' };

await check('the rules: months, due days, findings, sums that cannot be', async () => {
  assert.equal(nextMonth('2026-12'), '2027-01'); assert.equal(formDue('2026-12', 5), '2027-01-05');
  assert.deepEqual(monthsBack('2026-11', '2027-02', 3), ['2027-02', '2027-01', '2026-12']);
  assert.deepEqual([monthState('2026-12', 5, '2026-12-31'), monthState('2026-12', 5, '2027-01-05'), monthState('2026-12', 5, '2027-01-06')], ['open', 'due', 'late']);
  assert.deepEqual(officeMissing('welfare', WEL, today), []);
  assert.ok(officeMissing('welfare', { ...WEL, women: 41 }, today).some((m) => /Women/.test(m)));
  assert.ok(officeMissing('welfare', { ...WEL, local: 31 }, today).some((m) => /nearby/.test(m)));
  assert.ok(officeMissing('welfare', { ...WEL, children: 2 }, today).some((m) => /Crèche/.test(m)));
  assert.ok(officeMissing('welfare', { ...WEL, month: nextMonth(now) }, today).some((m) => /not started/.test(m)));
  assert.deepEqual(officeFindings('welfare', { ...WEL, local: 14 }), ['Fewer than half are local workers (SS-61)']);
  assert.deepEqual(officeFindings('interview', { ...INT, debt_bound: true, equal_pay: false }), ['Debt to work off', 'Not the same pay for the same work']);
  assert.ok(officeMissing('camp', { ...CAMP, fire: false, follow_up: 'x' }, today).some((m) => /cannot pass/.test(m)));
  assert.equal(officePublic('welfare', { ...WEL, shade_photos: photo }).shade_photos, undefined);
  assert.deepEqual([0, 2, 16].map((n) => workerGrievance({ received_on: ago(n) }, today)), ['open', 'late', 'escalate']);
  assert.equal(workerGrievance({ received_on: ago(16), escalated_on: today }, today), 'passed');
});
await check('nothing is asked before the works start; then each form, month by month, in My tasks', async () => {
  assert.deepEqual((await list()).monthly, []);
  assert.equal((await tasks(piu)).length, 0);
  await ok(pmu.post('/api/masters/project-dates', { works_start: `${before}-03`, commissioned: null }));
  assert.deepEqual((await list()).monthly.map((m) => m.month), [now, last, before]);
  assert.equal((await cell('welfare', before)).state, 'late'); assert.equal((await cell('welfare', now)).state, 'open'); assert.equal((await cell('camp')).state, 'none');
  const t = await tasks(piu);
  assert.ok(t.some((x) => /^Fill: Worker welfare return \(2 missing\)$/.test(x.title) && x.tone === 'bad'), JSON.stringify(t));
  assert.equal(t.some((x) => /camps/.test(x.title)), false);
  assert.equal((await tasks(pmu)).length + (await tasks(contractor)).length, 0);
});
let wel = 0;
await check('the welfare return: one a month, filed, then each item checked; a No is followed up until put right', async () => {
  await no(save('welfare', WEL, {}, contractor), 403);
  wel = (await ok(save('welfare', WEL))).id;
  await no(save('welfare', WEL), 409, /already/);
  assert.deepEqual([(await cell('welfare')).state, (await cell('welfare')).id], ['filled', wel]);
  assert.ok((await tasks(piu)).some((x) => /Check a worker welfare return/.test(x.title)));
  await no(change(wel, { checked_on: today }), 400, /found as reported/);
  await no(change(wel, { ...CHK, chk_water: false }), 400, /Remark on drinking water/);
  await no(change(wel, { ...CHK, chk_water: false, chk_water_note: 'Tank dirty' }), 400, /asked to do/);
  await ok(change(wel, { ...CHK, chk_water: false, chk_water_note: 'Tank dirty', follow_up: 'Clean the tank' }));
  assert.ok((await tasks(piu)).some((x) => /finding on workers/.test(x.title)));
  await ok(change(wel, { corrected_on: today }));
  assert.equal((await tasks(piu)).some((x) => /finding on workers|Check a worker/.test(x.title)), false);
});
await check('interviews: ten a month, closed to the contractor; child or forced labour needs its incident', async () => {
  const { id } = await ok(save('interview', INT));
  assert.match((await cell('interview')).note, /^1 of 10$/);
  for (const w of [contractor, aee]) { assert.equal((await list(w)).records.some((r) => r.kind === 'interview'), false); assert.equal((await w.get(`/api/office/${id}`)).statusCode, 404); }
  const seen = await list(contractor); // nor how far the check has got
  assert.deepEqual([...new Set(seen.monthly.flatMap((m) => m.lines.map((l) => l.kind)))], ['welfare', 'eshs_report', 'grievance_report']);
  assert.equal((await contractor.get('/api/office/summary')).statusCode, 200);
  assert.doesNotMatch(seen.summary['W-04'].join(' ') + (await contractor.get('/api/office/summary')).body, /Interviews in|camps inspected|Findings/);
  assert.equal((await rec(id, comm)).record.data.worker_ref, 'TEST-7');
  const bad = (await ok(save('interview', { ...INT, documents_held: true, follow_up: 'Return the documents' }))).id;
  assert.ok((await tasks(piu)).some((x) => /Report a serious incident/.test(x.title) && x.tone === 'bad'));
  await no(change(bad, { corrected_on: today }), 400, /serious incident/);
  await no(change(bad, { incident: 'INC-9999' }), 400, /No incident/);
  const inc = await ok<{ code: string }>(piu.post('/api/incidents', { type: 'labour', person_type: 'worker', severity: 'none', occurred_at: `${last}-15T06:00:00.000Z`, ward: 56, place: 'TEST – Yard', description: 'TEST – documents held', immediate_action: 'Asked for their return', photos: [] }));
  await ok(change(bad, { incident: inc.code, corrected_on: today }));
  assert.equal((await tasks(piu)).some((x) => /serious incident/.test(x.title)), false);
  for (let i = 0; i < 8; i++) await ok(save('interview', { ...INT, worker_ref: `TEST-${i}` }));
  assert.equal((await cell('interview')).state, 'filled');
});
await check('labour terms and camps: a known camp is asked for each month until it closes', async () => {
  await no(save('labour_terms', { month: last, checked_on: today, licence: true, code_signed: false, posh_ic: true }), 400, /asked to do/);
  await ok(save('labour_terms', { month: last, checked_on: today, licence: true, code_signed: true, posh_ic: true }));
  await no(save('camp', { ...CAMP, homes_m: 300 }), 400, /in writing/);
  const a = (await ok(save('camp', CAMP))).id;
  assert.deepEqual([(await cell('camp', before)).state, (await cell('camp')).state, (await cell('camp')).note], ['filled', 'late', 'not inspected: TEST – Camp A']);
  await ok(change(a, { closed_camp: true }));
  assert.equal((await cell('camp')).state, 'none');
  await ok(save('camp', { ...CAMP, camp: 'test – camp a', on: `${last}-10`, fire: false, result: 'fail', follow_up: 'Extinguishers' }));
  assert.match((await list()).summary['W-04'].join(' '), /Interviews in .*: 10 of 10; camps inspected: 1, 1 failed/);
});
await check('worker grievances: 1 day, then after 15 days passed on', async () => {
  const { id } = await ok(save('worker_grievance', WG));
  assert.equal((await contractor.get(`/api/office/${id}`)).statusCode, 404);
  const old = (await ok(save('worker_grievance', { ...WG, received_on: ago(16) }))).id;
  assert.ok((await tasks(piu)).some((x) => /Pass on a worker grievance/.test(x.title) && x.tone === 'bad'));
  await no(change(old, { escalated_on: today }), 400, /Passed to/);
  await ok(change(old, { escalated_on: today, escalated_to: 'nodal' }));
  await no(change(id, { closed_on: today }), 400, /Action taken.*told/);
  await no(change(id, { closed_on: ago(1), action: 'Roof repaired', informed: true }), 400, /before it was received/);
  for (const x of [id, old]) await ok(change(x, { closed_on: today, action: 'Roof repaired', informed: true }));
  assert.equal((await tasks(piu)).some((x) => /worker grievance/i.test(x.title)), false);
});
await check('a harassment grievance of a worker: opened only by the PIU Officer and the PDMC, every opening logged', async () => {
  await no(save('worker_grievance', { ...WG, category: 'harassment' }), 400, /POSH/);
  const { id } = await ok(save('worker_grievance', { ...WG, category: 'harassment', posh_on: today, worker_ref: 'SECRET-W', details: 'SECRET-D' }));
  for (const w of [comm, pmu, aee, contractor]) {
    for (const url of ['/api/office', '/api/my-tasks', '/api/office/summary']) assert.equal((await w.get(url)).body.includes(`"id":${id},`) || (await w.get(url)).body.includes('SECRET'), false);
    assert.equal((await w.get(`/api/office/${id}`)).statusCode, 404);
  }
  await db.query(`INSERT INTO role_permissions (ulb_id, role_key, action, allowed) VALUES (1, 'commissioner', 'office.record', true)`); invalidatePerms(); // a tick in the grid does not open it
  assert.equal((await comm.get(`/api/office/${id}`)).statusCode, 404); await no(comm.post(`/api/office/${id}/remove`, { reason: 'try' }), 404); await no(save('worker_grievance', WG, { id, rev: 1 }, comm), 404);
  await db.query(`DELETE FROM role_permissions WHERE role_key = 'commissioner' AND action = 'office.record'`); invalidatePerms();
  const l = (await list(pdmc)).records.find((r) => r.id === id)!;
  assert.equal(l.restricted, true); assert.equal(JSON.stringify(l).includes('SECRET'), false);
  assert.equal((await rec(id, pdmc)).record.data.details, 'SECRET-D'); assert.equal((await rec(id)).record.data.worker_ref, 'SECRET-W');
  assert.equal((await db.query(`SELECT 1 FROM office_events WHERE record_id = $1 AND action = 'opened'`, [id])).length, 2);
  const log = await db.query<{ action: string; detail: unknown }>(`SELECT action, detail FROM audit_log WHERE action LIKE 'restricted_grievance%'`);
  assert.equal(log.length, 3); assert.equal(JSON.stringify(log).includes('SECRET'), false);
  await no(change(id, { category: 'other' }), 400, /stays restricted/);
  const plain = (await ok(save('worker_grievance', WG))).id;
  await no(change(plain, { category: 'harassment', posh_on: today }), 400, /new grievance/);
  assert.match((await list()).summary['W-04'].join(' '), /Worker grievances: 3 recorded, 1 open/);
  await ok(piu.post(`/api/office/${plain}/remove`, { reason: 'Test over' }));
});
await check('the contractor’s reports are compared with the registers; “no difference” is refused when there is one', async () => {
  const E = { month: last, report: doc, incidents: 0, serious: 0, workers: 40, women: 10, local: 20, inductions: 2, trainings: 1, monitoring: false, cesmp: 'On track' };
  const { id } = await ok(save('eshs_report', E));
  const c = (await rec(id)).compared, d = (w: string) => c.find((x) => x.what === w)!;
  assert.deepEqual([d('Incidents').register, d('Serious incidents').register, d('Workers').differs, d('Environmental monitoring').differs], ['1', '1', false, false]);
  assert.equal((await rec(id, contractor)).compared.length, 0);
  await no(change(id, { checked_on: today, outcome: 'none' }), 400, /Incidents 0, register 1/);
  await ok(change(id, { checked_on: today, outcome: 'open', differences: 'One incident left out' }));
  assert.ok((await tasks(piu)).some((x) => /Settle the differences/.test(x.title)));
  await ok(change(id, { incidents: 1, serious: 1, outcome: 'none' }));
  const G = { month: last, pub_received: 0, pub_resolved: 0, pub_open: 0, wrk_received: 0, wrk_resolved: 0, wrk_open: 0, referred: 0, report: doc };
  const g = (await ok(save('grievance_report', G))).id, cmp = (await rec(g)).compared;
  assert.equal(cmp.length, 7); assert.equal(cmp.find((x) => x.what === 'Public: received')!.register, '0'); assert.equal(cmp.find((x) => /committee/.test(x.what))!.register, null);
});
await check('with packages: one line for each, and a package without wards is not compared', async () => {
  await db.query(`INSERT INTO project_packages (ulb_id, code, name, wards) VALUES (1, 'P1', 'TEST one', '{56}'), (1, 'P2', 'TEST two', '{}')`);
  await no(save('welfare', { ...WEL, month: before }), 400, /Package/);
  await ok(save('welfare', { ...WEL, month: before, package: 'P1' }));
  assert.deepEqual([(await cell('welfare', before, 'P1')).state, (await cell('welfare', before, 'P2')).state], ['filled', 'late']);
  const x = (await ok(save('eshs_report', { month: last, package: 'P2', report: doc, incidents: 3, serious: 0, workers: 1, women: 0, local: 0, inductions: 0, trainings: 0, monitoring: false, cesmp: 'x' }))).id;
  assert.equal((await rec(x)).compared.find((c) => c.what === 'Incidents')!.register, null);
});
const REG = { channel: 'phone', received_at: new Date().toISOString(), category: 'access', ward: 56, description: 'TEST – Shop door blocked' };
await check('complaints by phone or in person: urgent ones due next day, then the complainant is asked', async () => {
  await no(aee.post('/api/grievances', REG), 403);
  await no(piu.post('/api/grievances', { ...REG, name: 'TEST – Person' }), 400, /agrees/);
  await no(piu.post('/api/grievances', { ...REG, ward: undefined }), 400, /ward/);
  await no(piu.post('/api/grievances', { ...REG, received_at: new Date(Date.now() + 9e6).toISOString() }), 400, /60 days/);
  const a = await ok<{ number: string; due_date: string }>(piu.post('/api/grievances', { ...REG, name: 'TEST – Person', mobile: '9876543210', consent: true }));
  assert.equal(a.due_date, addDays(today, 1));
  assert.equal((await ok<{ due_date: string }>(piu.post('/api/grievances', { ...REG, category: 'dust_noise' }))).due_date, addDays(today, 3));
  const g = async () => ((await piu.get(`/api/grievances/${a.number}`)).json() as { grievance: Record<string, unknown>; can: Record<string, boolean> });
  assert.deepEqual([(await g()).grievance.status, (await g()).grievance.urgent, (await g()).grievance.channel_label, (await g()).can.confirm], ['assigned', true, 'Phone', false]);
  const done = () => ok(aee.post(`/api/grievances/${a.number}/resolve`, { note: 'Planks laid' }));
  await done();
  assert.ok((await tasks(piu)).some((x) => /Ask the complainant/.test(x.title)));
  await no(aee.post(`/api/grievances/${a.number}/confirm`, { result: 'yes' }), 403);
  await no(piu.post(`/api/grievances/${a.number}/confirm`, { result: 'no' }), 400, /still wrong/);
  await ok(piu.post(`/api/grievances/${a.number}/confirm`, { result: 'no', note: 'Plank broken' }));
  assert.deepEqual([(await g()).grievance.status, (await g()).grievance.due_date], ['assigned', addDays(today, 1)]);
  await done();
  for (let i = 0; i < 3; i++) await ok(piu.post(`/api/grievances/${a.number}/confirm`, { result: 'unreached' }));
  assert.deepEqual([(await g()).grievance.confirmed, (await g()).grievance.confirm_tries], ['unreached', 3]);
  await no(piu.post(`/api/grievances/${a.number}/confirm`, { result: 'yes' }), 409);
});
await check('a harassment complaint: nobody else sees it in a list, count, dashboard or file', async () => {
  const counts = async (w: Who) => JSON.stringify(((await w.get('/api/grievances?status=all')).json() as { counts: unknown }).counts);
  const was = await counts(aee), dash = async () => ((await aee.get('/api/dashboard')).json() as { overall: { grievances: { total: number } } }).overall.grievances.total, dashWas = await dash();
  const r = await ok<{ number: string }>(piu.post('/api/grievances', { ...REG, category: 'harassment', description: 'SECRET-C', name: 'SECRET-N', consent: true }));
  assert.equal(r.number, 'RG-000001');
  for (const w of [aee, comm, pmu, contractor]) {
    assert.equal((await w.get(`/api/grievances/${r.number}`)).statusCode, 404);
    for (const url of ['/api/grievances?status=all', '/api/grievances?q=SECRET', '/api/my-tasks']) { const body = (await w.get(url)).body; assert.equal(body.includes('RG-') || body.includes('SECRET'), false); }
  }
  assert.equal(await counts(aee), was); assert.equal(await dash(), dashWas);
  assert.ok((await tasks(piu)).some((t) => t.title === `Restricted complaint ${r.number}`));
  const l = (await pdmc.get('/api/grievances?status=all')).body; assert.ok(l.includes('RG-000001')); assert.equal(l.includes('SECRET'), false);
  assert.ok((await pdmc.get(`/api/grievances/${r.number}`)).body.includes('SECRET-C'));
  await no(pdmc.post(`/api/grievances/${r.number}/resolve`, { note: 'try it' }), 403);
  await no(piu.post(`/api/grievances/${r.number}/to-issue`), 400, /seen by others/);
  await ok(piu.post(`/api/grievances/${r.number}/resolve`, { note: 'Passed to the committee' }));
  assert.equal((await db.query(`SELECT 1 FROM grievance_events e JOIN grievances g ON g.id = e.grievance_id WHERE g.number = $1 AND e.action = 'opened'`, [r.number])).length, 1);
  const next = await ok<{ number: string }>(piu.post('/api/grievances', REG)); assert.match(next.number, /^G-0000\d\d$/); // no gap in the ordinary numbers
  // a town whose code ends in RG: its ordinary numbers (WRG-G-…) are not taken for restricted ones (RG-…)
  await db.query(`UPDATE grievances SET number = 'WRG-' || number`);
  const after = await ok<{ number: string }>(piu.post('/api/grievances', REG)); assert.equal(Number(after.number.slice(-6)), Number(next.number.slice(-6)) + 1);
  await db.query(`UPDATE grievances SET number = substr(number, 5) WHERE number LIKE 'WRG-%'`);
});
await check('a citizen’s complaint that is about harassment can be restricted, with its photo', async () => {
  resetPublicLimits();
  const code = ((await db.query<{ code: string }>(`SELECT code FROM stretches WHERE ward = 56 ORDER BY code LIMIT 1`))[0]).code;
  const token = ((await aee.get(`/api/stretches/${code}/qr`)).json() as { url: string }).url.split('/g/')[1];
  const pub = (url: string, payload: object) => app.inject({ method: 'POST', url, headers: H, payload });
  const f = (await pub('/api/public/photos', { name: 'a.jpg', mime: 'image/jpeg', token, data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array(40).fill(1)]).toString('base64') })).json().id as string;
  const { number } = (await pub('/api/public/grievances', { token, category: 'other', description: 'SECRET words here', name: 'TEST – Citizen', mobile: '9876543211', consent: true, photos: [f] })).json() as { number: string };
  assert.equal((await aee.get(`/api/files/${f}`)).statusCode, 200);
  await no(comm.post(`/api/grievances/${number}/restrict`), 403); await no(pdmc.post(`/api/grievances/${number}/restrict`), 403);
  await ok(piu.post(`/api/grievances/${number}/restrict`));
  assert.deepEqual([(await aee.get(`/api/files/${f}`)).statusCode, (await aee.get(`/api/grievances/${number}`)).statusCode, (await pdmc.get(`/api/files/${f}`)).statusCode], [404, 404, 200]);
  const s = (await app.inject({ url: `/api/public/grievances/${number}?mobile=9876543211` })).json() as { category: { en: string } };
  assert.equal(s.category.en, 'Complaint');
  const audit = (await comm.get('/api/admin/audit')).body; assert.equal(audit.includes('restricted_'), false);
});
console.log(`monthly: ${passed} checks passed`);
await app.close();
await db.close();
process.exit(0);
