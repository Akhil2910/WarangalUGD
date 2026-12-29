/**
 * Office records (Step 6, before works start): who may record and approve, what is still missing, versions, consents and limits, tasks.
 * Run:  npm run test:office -w server
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'wgl-test-office-'));
const { buildApp } = await import('../app.ts');
const { migrate, openDb } = await import('../db.ts');
const { seedAccounts } = await import('../auth.ts');
const { loadComplianceItems } = await import('../seed.ts');
const { addDays, indiaDate, officeClean, officeMissing, quarterLabel, quartersAround, withinLimit } = await import('shared');
type Data = Record<string, unknown>;

const db = await openDb();
await migrate(db, () => {});
await seedAccounts(db, () => {});
await loadComplianceItems(db, () => {});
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
const piu = await signIn('piu@gwmc.local'), pmu = await signIn('pmu@gwmc.local'), comm = await signIn('commissioner@gwmc.local'), aee = await signIn('aee@gwmc.local'), contractor = await signIn('contractor@gwmc.local');
const today = indiaDate(), ago = (n: number) => addDays(today, -n);
const up = async (kind: 'document' | 'photo') => ({ id: (await piu.post('/api/files', kind === 'document' ? { kind, name: 'p.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4\n%t\n').toString('base64') }
  : { kind, name: 'p.jpg', mime: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array(40).fill(1)]).toString('base64') })).json().id as string, name: 'p', kind });
const doc = [await up('document')], photo = [await up('photo')];
type Rec = { id: number; kind: string; status: string; rev: number; version: number; data: Data; can: Record<string, boolean>; consent?: { state: string; until: string | null }; within?: boolean };
type List = { records: Rec[]; recs: Data; summary: Record<string, string[]>; not_yet: Record<string, string>; can: Record<string, boolean> };
const list = async (w: Who = piu) => (await w.get('/api/office')).json() as List;
const rec = async (id: number, w: Who = piu) => ((await w.get(`/api/office/${id}`)).json() as { record: Rec }).record;
const save = (kind: string, data: Data, more: Data = {}, w: Who = piu) => w.post('/api/office', { kind, data, ...more });
const ok = async (p: ReturnType<typeof save>) => { const r = await p; assert.equal(r.statusCode, 200, r.body); return r.json() as { id: number; status: string }; };
const no = async (p: Promise<{ statusCode: number; body: string }>, code: number, re?: RegExp) => { const r = await p; assert.equal(r.statusCode, code, r.body); if (re) assert.match(r.body, re); };
const tasks = async (w: Who) => ((await w.get('/api/my-tasks')).json() as { tasks: { title: string; tone: string; link: Record<string, string> }[] }).tasks.filter((t) => t.link.type === 'office');

const CONS = { held_on: ago(40), venue: 'TEST – Hall', ward: 12, groups: ['women', 'vendors'], women: 20, men: 10, other: 0, method: 'meeting', issues: 'Access', attendance: doc, photos: photo };
const REC = { text: 'TEST – Keep a step-free path', source: 'esia', source_ref: 'p. 4', group: 'disabled', phase: 'design' };
const DEC = { decision: 'adopted', responsible: 'Technical SME', reflected_in: 'drawing', reference: 'D-12' };
const MAN = { title: 'TEST – PIU manual', edition: '1.0', file: doc, ...Object.fromEntries(['roles', 'approvals', 'workflows', 'monitoring'].flatMap((k) => [[`${k}_ok`, true], [`${k}_ref`, 'Chapter 2']])) };
const DES = { dpr_version: 'Final', dpr_approved_on: ago(20), dpr_file: doc, crr_ref: 'Vol 5', assessment_ref: 'Ch 3', scenarios: 'IMD', dig_once: true, dig_once_ref: 'Minutes', measures: [{ risk: 'Flood', measure: 'Raised covers', dpr_ref: 'BoQ 4' }], esia_file: doc, periods_ok: true, land: [{ site: 'STP', in_possession: true }] };
const SAMPLE = { parameter: 'pm10', location: 'TEST – Hanamkonda', sampled_on: ago(5), lab: 'Lab', accredited: true, value: 80, unit: 'µg/m³', limit_type: 'max', limit: 100, limit_source: 'TEST – ESIA p. 9', report: doc };
const CONSENT = { type: 'dewatering', covers: 'Ward 12', stage: 'obtained', issuer: 'Ground Water Dept', ref: 'GW/1', issued_on: ago(100), expires: true, valid_until: addDays(today, 200), conditions: 'None', file: doc };

await check('the rules: limits, hidden answers, quarters', async () => {
  assert.equal(withinLimit({ value: 5, limit_type: 'max', limit: 5 }), true);
  assert.equal(withinLimit({ value: 4, limit_type: 'min', limit_low: 5 }), false);
  assert.equal(withinLimit({ value: 9, limit_type: 'range', limit_low: 6.5, limit: 8.5 }), false);
  assert.equal(withinLimit({ value: 9, limit_type: 'range', limit: 8.5 }), null);
  assert.deepEqual(officeClean('recommendation', { ...REC, reason: 'x', reference: 'y', nonsense: 1 }), REC); // the reason and place belong to a decision
  assert.deepEqual(quartersAround('2027-02-10', 1, 1), ['2026-Q3', '2026-Q4', '2027-Q1']);
  assert.equal(quarterLabel('2026-Q4'), 'Jan–Mar 2027');
  assert.ok(officeMissing('consultation', { ...CONS, held_on: addDays(today, 1) }, today).some((m) => /future/.test(m)));
  assert.deepEqual(officeMissing('consultation', CONS, today), []);
});
await check('only the PIU records, everyone else reads without names and lists', async () => {
  await no(save('consultation', CONS, {}, aee), 403);
  await no(save('consultation', CONS, {}, comm), 403);
  await no(save('consultation', { ...CONS, venue: '' }), 400, /Venue/);
  await no(save('consultation', { ...CONS, women: '20' }), 400, /Women/);
  await no(save('consultation', { ...CONS, photos: doc }), 400, /Photos/);
  await no(save('consultation', { ...CONS, attendance: [{ ...doc[0], id: '00000000-0000-4000-8000-000000000000' }] }), 400, /not found/);
  const { id } = await ok(save('consultation', CONS));
  assert.ok((await rec(id)).data.attendance);
  assert.ok((await rec(id, comm)).data.photos);
  for (const w of [aee, contractor]) { const r = await rec(id, w); assert.equal(r.data.venue, CONS.venue); assert.equal(r.data.attendance, undefined); assert.equal(r.data.photos, undefined); assert.equal(r.can.edit, false); }
  assert.equal((await list(aee)).can.record, false);
  assert.equal((await app.inject({ url: '/api/office' })).statusCode, 401);
});
await check('a recommendation: logged, decided with who and where, carried out, checked by another person', async () => {
  const consult = (await list()).records.find((r) => r.kind === 'consultation')!;
  await no(save('recommendation', { ...REC, source: 'consultation' }), 400, /Which consultation/);
  await no(save('recommendation', { ...REC, source: 'consultation', consultation: '999999' }), 400, /not found/);
  const { id } = await ok(save('recommendation', { ...REC, source: 'consultation', consultation: String(consult.id) }));
  assert.ok((await tasks(piu)).some((t) => /Decide 1 recommendation/.test(t.title)));
  await no(piu.post(`/api/office/${consult.id}/remove`, { reason: 'mistake' }), 409, /points to this one/);
  const r = await rec(id), base = r.data;
  await no(save('recommendation', { ...base, decision: 'not' }, { id, rev: r.rev }), 400, /Reason.*Person responsible/);
  await no(save('recommendation', { ...base, decision: 'adopted', responsible: 'X' }, { id, rev: r.rev }), 400, /Where it is taken up/);
  await ok(save('recommendation', { ...base, ...DEC }, { id, rev: r.rev }));
  await no(save('recommendation', { ...base, ...DEC }, { id, rev: r.rev }), 409, /meanwhile/); // an old copy
  assert.equal((await tasks(piu)).some((t) => /Decide/.test(t.title)), false);
  await no(comm.post(`/api/office/${id}/check`), 409);
  await ok(save('recommendation', { ...base, ...DEC, done: true }, { id, rev: (await rec(id)).rev }));
  assert.ok((await tasks(comm)).some((t) => /Check 1 recommendation/.test(t.title) && t.tone === 'wait'));
  await no(piu.post(`/api/office/${id}/check`), 403);
  assert.equal((await comm.post(`/api/office/${id}/check`)).statusCode, 200);
  assert.equal((await tasks(comm)).length, 0);
});
await check('the operations manual: draft, sent, returned, approved, and a new version keeps the old', async () => {
  const { id } = await ok(save('manual', { title: 'TEST – PIU manual' }));
  await no(save('manual', { title: 'Another' }), 409, /already/);
  await no(save('manual', { ...MAN, roles_ok: false }, { id, rev: (await rec(id)).rev, submit: true }), 400, /the answer is No/);
  assert.equal((await ok(save('manual', MAN, { id, rev: (await rec(id)).rev, submit: true }))).status, 'submitted');
  await no(save('manual', MAN, { id, rev: (await rec(id)).rev }), 409);
  await no(piu.post(`/api/office/${id}/approve`), 403);
  await no(pmu.post(`/api/office/${id}/approve`), 403);
  const t = (await tasks(comm)).find((x) => x.tone === 'wait')!;
  assert.deepEqual(t.link, { type: 'office', tab: 'piu', id: String(id) });
  await no(comm.post(`/api/office/${id}/return`), 400, /reason/);
  assert.equal((await comm.post(`/api/office/${id}/return`, { reason: 'Add the approval matrix' })).statusCode, 200);
  assert.ok((await tasks(piu)).some((x) => x.tone === 'bad' && /Correct and send again/.test(x.title)));
  assert.equal((await ok(save('manual', { ...MAN, edition: '1.1' }, { id, rev: (await rec(id)).rev }))).status, 'returned');
  await ok(save('manual', { ...MAN, edition: '1.1' }, { id, rev: (await rec(id)).rev, submit: true }));
  assert.equal((await comm.post(`/api/office/${id}/approve`)).statusCode, 200);
  await no(save('manual', MAN, { id, rev: (await rec(id)).rev }), 409, /new version/);
  await no(piu.post(`/api/office/${id}/remove`, { reason: 'mistake' }), 409);
  await no(save('manual', MAN), 409, /approved one already/);
  const v2 = (await piu.post(`/api/office/${id}/new-version`)).json().id as number;
  await no(piu.post(`/api/office/${id}/new-version`), 409);
  assert.match((await list()).summary['P-04'][0], /approved on .*new version is being prepared/);
  await ok(save('manual', { ...MAN, edition: '2.0' }, { id: v2, rev: (await rec(v2)).rev, submit: true }));
  assert.equal((await rec(id)).status, 'approved'); // the old one stays in force until the new one is approved
  assert.equal((await comm.post(`/api/office/${v2}/approve`)).statusCode, 200);
  const old = await rec(id);
  assert.equal(old.status, 'superseded'); assert.equal(old.data.edition, '1.1'); assert.equal((await rec(v2)).version, 2);
});
await check('nobody approves their own, even with both rights', async () => {
  await db.query(`INSERT INTO role_permissions (ulb_id, role_key, action, allowed) VALUES (1, 'commissioner', 'office.record', true)`);
  const { invalidatePerms } = await import('../perms.ts'); invalidatePerms();
  assert.deepEqual([(await list(comm)).can.record, (await list(comm)).can.approve], [true, true]);
  const { id } = await ok(save('manual_review', { reviewed_on: today, changes: 'No change' }, {}, comm));
  assert.equal((await comm.post(`/api/office/${id}/remove`, { reason: 'test over' })).statusCode, 200);
  await ok(save('design', { dpr_version: 'x' }, {}, comm));
  const d = (await list()).records.find((r) => r.kind === 'design')!;
  await db.query(`UPDATE office_records SET data = $2, status = 'submitted' WHERE id = $1`, [d.id, JSON.stringify(DES)]);
  await no(comm.post(`/api/office/${d.id}/approve`), 403, /another person/);
  await db.query(`UPDATE office_records SET status = 'removed' WHERE id = $1`, [d.id]);
});
await check('the design check waits for the planning and design recommendations', async () => {
  const { id } = await ok(save('recommendation', { ...REC, phase: 'planning' }));
  const x = await ok(save('design', DES));
  await no(save('design', DES, { id: x.id, rev: (await rec(x.id)).rev, submit: true }), 400, /1 of 2 not decided/);
  await ok(save('recommendation', { ...REC, phase: 'planning', decision: 'not', reason: 'Not in the scope', responsible: 'PM' }, { id, rev: (await rec(id)).rev }));
  await ok(save('design', DES, { id: x.id, rev: (await rec(x.id)).rev, submit: true }));
  const late = await ok(save('recommendation', { ...REC, text: 'TEST – late' })); // logged after it was sent: looked at again on approval
  await no(comm.post(`/api/office/${x.id}/approve`), 409, /not decided/);
  await piu.post(`/api/office/${late.id}/remove`, { reason: 'Entered twice' });
  assert.equal((await comm.post(`/api/office/${x.id}/approve`)).statusCode, 200);
});
await check('O&M: the concept now, handover and review only after commissioning', async () => {
  await no(save('om_handover', { part: 'Zone 1' }), 409, /commissioning date/);
  await no(save('om_review', {}), 409, /12 months/);
  const con = { ...Object.fromEntries(['technical', 'institutional', 'financial'].flatMap((k) => [[`${k}_ok`, true], [`${k}_ref`, 'Ch 1']])), om_contract: 'works', om_contract_ref: 'Cl 9', in_bid: true, bid_ref: 'Sec 6', adopted_by: 'council', adopted_on: ago(3), adoption_file: doc, screened: true };
  await no(save('om_concept', con, { submit: true }), 400, /none of this phase/);
  await ok(save('recommendation', { ...REC, ...DEC, reflected_in: 'om_plan', phase: 'om' }));
  const { id } = await ok(save('om_concept', con, { submit: true }));
  assert.equal((await comm.post(`/api/office/${id}/approve`)).statusCode, 200);
  assert.equal((await pmu.post('/api/masters/project-dates', { works_start: ago(800), commissioned: ago(400) })).statusCode, 200);
  assert.deepEqual((await list()).not_yet, { om_handover: '', om_review: '' });
  await ok(save('om_handover', { part: 'Zone 1' })); await ok(save('om_handover', { part: 'Zone 2' }));
  await no(save('om_handover', { part: 'Zone 2' }), 409);
});
await check('consents: expiry, renewal, planting, and the paper already under Compliance items', async () => {
  await no(save('consent', { ...CONSENT, valid_until: ago(200) }), 400, /before the day it was issued/);
  const a = await ok(save('consent', { ...CONSENT, valid_until: addDays(today, 10) })), b = await ok(save('consent', { ...CONSENT, valid_until: ago(1) }));
  const state = async (id: number) => (await list()).records.find((r) => r.id === id)!.consent!.state;
  assert.deepEqual([await state(a.id), await state(b.id)], ['expiring', 'expired']);
  const t = await tasks(piu);
  assert.ok(t.some((x) => /^Renew/.test(x.title) && x.tone === 'due') && t.some((x) => /^Expired/.test(x.title) && x.tone === 'bad'));
  await ok(save('consent', { ...CONSENT, renews: String(b.id) }));
  assert.equal(await state(b.id), 'closed');
  await no(save('consent', { ...CONSENT, type: 'tree' }), 400, /Trees felled/);
  const tree = await ok(save('consent', { type: 'tree', covers: 'Ward 12', stage: 'obtained', use_item: true, trees_felled: 2, saplings_planted: 20 }));
  assert.equal(await state(tree.id), 'waiting');
  await db.query(`INSERT INTO project_records (item_key, period, status, reference, valid_to) VALUES ('tree_permission', '', 'verified', 'FD/7', $1)`, [addDays(today, 5)]);
  assert.equal(await state(tree.id), 'expiring');
  await ok(save('consent', { type: 'stp', covers: 'STP', stage: 'needed', needed_by: ago(1) }));
  assert.ok((await tasks(piu)).some((x) => /^Obtain/.test(x.title) && x.tone === 'bad'));
});
await check('monitoring: a result outside its limit needs the action, and stays open until put right', async () => {
  await no(save('sample', { ...SAMPLE, limit_source: '' }), 400, /Where the limit comes from/);
  await ok(save('sample', SAMPLE));
  await no(save('sample', { ...SAMPLE, value: 130 }), 400, /Action taken/);
  const { id } = await ok(save('sample', { ...SAMPLE, value: 130, action_taken: 'Water sprinkled' }));
  assert.ok((await tasks(piu)).some((x) => /1 monitoring result outside/.test(x.title)));
  await no(save('sample', { ...SAMPLE, value: 130, action_taken: 'x', corrected_on: ago(9) }, { id, rev: (await rec(id)).rev }), 400, /before the sample/);
  await ok(save('sample', { ...SAMPLE, value: 130, action_taken: 'Water sprinkled', corrected_on: today }, { id, rev: (await rec(id)).rev }));
  assert.equal((await tasks(piu)).some((x) => /outside/.test(x.title)), false);
});
await check('PIU: one staff return a quarter, a plan for vacancies, training held with its list', async () => {
  const quarter = quartersAround(today, 0, 0)[0], posts = [{ post: 'GESI Expert', approved: 2, filled: 1, name: 'TEST – Name' }];
  await no(save('staff', { quarter, posts }), 400, /vacant posts/);
  await no(save('staff', { quarter, posts: [{ post: 'GESI Expert', approved: 1, filled: 2 }] }), 400, /more filled than approved/);
  const { id } = await ok(save('staff', { quarter, posts, vacancy_plan: 'Advertise' }));
  await no(save('staff', { quarter, posts, vacancy_plan: 'Advertise' }), 409, /already/);
  assert.equal((await rec(id, aee)).data.posts instanceof Array && ((await rec(id, aee)).data.posts as Data[])[0].name, undefined);
  await no(save('training', { title: 'TEST – GRM', type: 'training', target: 'PIU', quarter, held_on: today }), 400, /attended.*attendance list/i);
  await ok(save('training', { title: 'TEST – GRM', type: 'training', target: 'PIU', quarter, held_on: today, provider: 'AM', attended: 9, attendance: doc }));
  assert.match((await list()).summary['P-04'].join(' '), /1 of 2.*1 of 1 held/);
});
await check('the indicator pages find their lines by the new and the earlier codes', async () => {
  const { indicators } = (await aee.get('/api/office/summary')).json() as { indicators: Record<string, { tab: string; lines: string[] }> };
  for (const [a, b, tab] of [['P-01', 'R12-S1', 'design'], ['P-02', 'R03-S1', 'recommendations'], ['P-03', 'R11-S1', 'om'], ['P-04', 'R02-S1', 'piu'], ['P-05', 'R10-S1', 'environment']]) { assert.equal(indicators[a].tab, tab); assert.deepEqual(indicators[a], indicators[b]); }
  assert.match(indicators['P-05'].lines[0], /^Consents: 3 of 4 valid, 2 expiring soon$/);
});
await check('a change keeps the value before it; another ULB sees nothing', async () => {
  const r = (await list()).records.find((x) => x.kind === 'consultation')!;
  await ok(save('consultation', { ...r.data, venue: 'TEST – Other hall' }, { id: r.id, rev: r.rev }));
  const ev = ((await piu.get(`/api/office/${r.id}`)).json() as { events: { action: string; before: Data | null }[] }).events.pop()!;
  assert.deepEqual([ev.action, ev.before], ['changed', { venue: CONS.venue }]);
  await db.query(`INSERT INTO ulbs (id, code, name, state) VALUES (77, 'TST', 'TEST', 'Telangana')`);
  await db.query(`UPDATE users SET ulb_id = 77 WHERE email = 'aee@gwmc.local'`);
  const other = await list(aee);
  assert.equal((other.records ?? []).length, 0);
  assert.equal((await aee.get(`/api/office/${r.id}`)).statusCode === 200, false);
});
console.log(`office: ${passed} checks passed`);
await app.close();
await db.close();
