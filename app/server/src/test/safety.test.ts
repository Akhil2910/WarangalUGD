/**
 * The weekly work-zone check and the night check, issues with time limits (fixed by the contractor, confirmed by the Site Engineer,
 * more time, void, escalation), the issue raised when a road is cut without an approved card, and the tasks that follow.
 * Run:  npm run test:safety -w server
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';

process.env.STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'wgl-test-safety-'));
const { buildApp } = await import('../app.ts');
const { migrate, openDb } = await import('../db.ts');
const { seedAccounts } = await import('../auth.ts');
const { loadComplianceItems } = await import('../seed.ts');
const { DATA_DIR } = await import('../config.ts');
const { addDays, CHECK_ITEMS, checkFaults, checkMissing, endOfDay, indiaDate, SAFETY_OFFICER, stretchLive, EMPTY_STATUS, weekOf, weeksDue } = await import('shared');
type CheckData = import('shared').CheckData;

const full = JSON.parse(readFileSync(path.join(DATA_DIR, 'stretches_seed.json'), 'utf8')) as { stretches: { ward: number; max_depth_m: number | null; pipes: unknown[][]; outside_ward: boolean }[] };
const db = await openDb();
await migrate(db, () => {});
await seedAccounts(db, () => {});
await loadComplianceItems(db, () => {});
const app = await buildApp(db);
await db.query(`INSERT INTO project_records (item_key, period, status, valid_to, note, override) SELECT key, '', 'verified', '2099-12-31', 'test set-up', 'test set-up' FROM project_items WHERE gate = 'block'`);

const H = { 'x-wgl-request': '1', 'content-type': 'application/json' };
const PW = 'test-password-123', HASH = await bcrypt.hash(PW, 4);
let n = 0;
async function user(role: string, o: { key?: string; areas?: unknown; ulb?: number } = {}) {
  const email = `${role}${++n}@test.local`;
  const [{ id }] = await db.query<{ id: string }>(`INSERT INTO users (email, name, role, role_key, areas, password_hash, must_change_password, ulb_id) VALUES ($1,$2,$3,$4,$5,$6,false,$7) RETURNING id`,
    [email, `${role} ${n}`, role, o.key ?? role, JSON.stringify(o.areas ?? { all: true }), HASH, o.ulb ?? 1]);
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email, password: PW } });
  assert.equal(r.statusCode, 200, r.body);
  const cookie = `wgl_session=${r.cookies.find((c) => c.name === 'wgl_session')!.value}`;
  return { id, get: (url: string) => app.inject({ url, headers: { cookie } }), post: (url: string, payload: unknown) => app.inject({ method: 'POST', url, headers: { ...H, cookie }, payload: payload as object }) };
}
type Who = Awaited<ReturnType<typeof user>>;
let passed = 0;
async function check(name: string, fn: () => Promise<void>) { await fn(); passed++; console.log(`  ok  ${name}`); }
const ok = async (p: Promise<{ statusCode: number; body: string; json: () => any }>, code = 200) => { const r = await p; assert.equal(r.statusCode, code, r.body); return r.json(); };

const contractor = await user('contractor'), aee = await user('aee'), dee = await user('dee'), piu = await user('piu_officer'), com = await user('commissioner'), viewer = await user('viewer');
const today = indiaDate();
const tasks = async (w: Who, kind: string) => (await ok(w.get('/api/my-tasks'))).tasks.filter((t: { kind: string }) => t.kind === kind) as { tone: string; title: string; detail: string; link: Record<string, string> }[];
const ward = full.stretches.find((s) => !s.outside_ward && full.stretches.filter((x) => x.ward === s.ward && x.pipes.length && !x.outside_ward).length >= 5)!.ward;
const inWard = full.stretches.filter((s) => s.ward === ward && s.pipes.length && !s.outside_ward);
const make = async (name: string, n: number, depth: number) => {
  const code = (await ok(aee.post('/api/site/stretches', { name, dpr_pipes: inWard[n].pipes.map((p) => p[0]) }))).code as string;
  await db.query('UPDATE stretches SET max_depth_m = $2 WHERE code = $1', [code, depth]);
  return code;
};
const A = await make('Lane A', 0, 1), B = await make('Deep road', 1, 2.5), LOOSE = await make('No front lane', 2, 1), C = await make('Carded lane', 3, 1);
const [{ geom }] = await db.query<{ geom: { type: string; coordinates: number[][] | number[][][] } }>('SELECT geom FROM stretches WHERE code = $1', [A]);
const [LON, LAT] = (geom.type === 'MultiLineString' ? (geom.coordinates as number[][][])[0][0] : (geom.coordinates as number[][])[0]);
const gps = { lat: LAT, lon: LON, accuracy_m: 6 };
let shots = 0;
const photo = async (w: Who = contractor) => ({ id: (await ok(w.post('/api/files', { kind: 'photo', name: 'p.jpg', mime: 'image/jpeg', gps, data: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`photo ${++shots}`)]).toString('base64') }))).id as string, name: 'p.jpg', kind: 'photo' as const });
const P1 = await photo(), P2 = await photo();
const front = async (name: string, stretches: string[]) => (await ok(contractor.post('/api/fronts', { name, planned_start: addDays(today, 5), stretches }))).id as number;
const stage = (code: string, to: number, w: Who = aee) => ok(w.post(`/api/stretches/${code}/work-stage`, { to, note: 'test' }));
const answers = (o: Record<string, { a: string; remark?: string; stretch?: string }> = {}) => ({ ...Object.fromEntries(CHECK_ITEMS.map((i) => [i.no, { a: [6, 17, 18].includes(i.no) ? 'na' : 'yes' }])), ...o });
const good = (o: object = {}, a = {}) => ({ answers: answers(a), deep_open: 'no', confined: 'no', tie_in: 'no', open_trench_m: 40, workers_seen: 6, without_ppe: 0, photos: [P1, P2], ...o }) as CheckData;
const safety = () => ok(aee.get('/api/safety'));
const frontRow = async (id: number) => (await safety()).fronts.find((f: { id: number }) => f.id === id);
const issues = async (qs = '') => (await ok(viewer.get(`/api/issues?limit=500${qs}`))).rows as Record<string, any>[];
const issue = async (code: string, w: Who = aee) => ok(w.get(`/api/issues/${code}`));

await check('rules: what a check needs, what it finds wrong, and which weeks need one', async () => {
  const miss = (d: CheckData, night = false) => checkMissing(d, night).map((m) => m.text).join(' | ');
  assert.equal(miss(good()), '');
  assert.match(miss({}), /Item 1: not answered/);
  assert.match(miss(good({}, { 3: { a: 'no' } })), /Item 3: say what is wrong/);
  assert.match(miss(good({}, { 1: { a: 'na' } })), /Item 1 has to be answered Yes or No/);
  assert.match(miss(good({ deep_open: 'yes' })), /Item 17 applies/);
  assert.match(miss(good({}, { 17: { a: 'yes' } })), /Item 17 is “Not applicable”/);
  assert.match(miss(good({ deep_open: 'yes' }, { 6: { a: 'yes' }, 17: { a: 'yes' } })), /add the deep trench permit/);
  assert.match(miss(good({ tie_in: 'yes' })), /bypass pumping.*confined space/);
  assert.match(miss(good({ without_ppe: 7 })), /cannot be more/); assert.match(miss(good({ without_ppe: 1 })), /Item 16 is No/);
  assert.match(miss(good({ photos: [P1] })), /At least 2 photos/); assert.match(miss(good(), true), /after work has stopped/);
  assert.deepEqual(checkFaults(good({ open_trench_m: 120 }, { 4: { a: 'no', remark: 'open' } })).map((f) => f.key), ['4', 'length']);
  assert.deepEqual(checkFaults(good({ open_trench_m: 120, approval_ref: 'EE/12' })), []);
  assert.equal(weekOf('2026-12-27'), '2026-12-21'); assert.equal(weekOf('2026-12-21'), '2026-12-21');
  assert.deepEqual(weeksDue('2026-12-11', '2026-12-29'), ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']); // a Friday
  assert.deepEqual(weeksDue('2026-12-12', '2026-12-29'), ['2026-12-14', '2026-12-21', '2026-12-28']); // a Saturday: from the next week
  assert.equal(stretchLive(0, EMPTY_STATUS), false); assert.equal(stretchLive(0, { ...EMPTY_STATUS, cutting: 'road_cut' }), true); assert.equal(stretchLive(6, EMPTY_STATUS), true);
  assert.equal(stretchLive(6, { ...EMPTY_STATUS, restoration: 'done' }), false); assert.equal(stretchLive(7, EMPTY_STATUS), false);
});

const F = await front('Lane A and the deep road', [A, B]);
await check('digging without a front or a card raises one issue, and is never stopped', async () => {
  await stage(LOOSE, 1); await stage(A, 1); await stage(B, 2);
  const list = await issues('&kind=no_card');
  assert.deepEqual(list.map((i) => i.stretch_code).sort(), [A, B, LOOSE].sort());
  const i = list.find((x) => x.stretch_code === LOOSE)!;
  assert.equal(i.created_by_name, null); assert.equal(i.due_date, today); assert.match(i.remark, /no work front/);
  await stage(LOOSE, 0); await stage(LOOSE, 1); // corrected and dug again: still one
  assert.equal((await issues(`&kind=no_card&stretch=${LOOSE}`)).length, 1);
  await ok(contractor.post(`/api/issues/${i.code}/fix`, { note: 'done', photos: [P1.id] }), 400); // only an approved card puts it right
  await db.query("UPDATE stage_moves SET at = at - interval '14 days', on_date = $1", [addDays(today, -14)]);
});

await check('fronts to check: due, deep trenches, stretches no check covers; missed weeks from the day the front was made', async () => {
  let s = await safety();
  assert.equal(s.fronts.length, 1); assert.equal(s.fronts[0].deep, true);
  assert.deepEqual(s.loose.map((l: { code: string }) => l.code), [LOOSE]);
  assert.deepEqual(s.fronts[0].missed, []); // the front and the check are new today
  await db.query("UPDATE work_fronts SET created_at = created_at - interval '14 days'"); await db.query("UPDATE schema_migrations SET applied_at = applied_at - interval '14 days' WHERE id = 30");
  s = await safety();
  assert.equal(s.fronts[0].state, 'due'); assert.equal(s.fronts[0].missed.length, weeksDue(addDays(today, -14), today).length - 1);
  const t = await tasks(contractor, 'safety');
  assert.equal(t.length, 1); assert.match(t[0].title, /Weekly safety check due/); assert.match(t[0].detail, /deep trench/);
  const a = (await tasks(aee, 'safety')).map((x) => x.title).join(' | ');
  assert.match(a, /Weekly safety checks/); assert.match(a, /No safety check covers 1 work stretch/);
  assert.match((await tasks(piu, 'safety')).map((x) => x.title).join(), /Night checks in zone .*0 of 2/);
  assert.equal((await tasks(viewer, 'safety')).length, 0);
});

let CHECK = 0;
await check('who fills it in: the Contractor only while there is no Contractor Safety Officer', async () => {
  const bad = good({}, { 3: { a: 'no', remark: 'Two blinkers do not work', stretch: B }, 9: { a: 'no', remark: 'Gravel in the drain', stretch: A } });
  for (const w of [aee, piu, viewer, com]) await ok(w.post(`/api/safety/fronts/${F}/check`, { data: bad, gps }), 403);
  await ok(contractor.post(`/api/safety/fronts/${F}/check`, { data: good({ photos: [] }), gps }), 400);
  await ok(contractor.post(`/api/safety/fronts/${F}/check`, { data: { ...bad, photos: [P1, { ...P2, id: '00000000-0000-4000-8000-000000000000' }] }, gps }), 400);
  await ok(contractor.post(`/api/safety/fronts/99999/check`, { data: bad, gps }), 404);
  assert.equal((await frontRow(F)).can.check, false); // the AEE does not
  assert.equal((await ok(contractor.get('/api/safety'))).fronts[0].can.check, true);
  const officer = await user('contractor', { key: SAFETY_OFFICER.key });
  assert.match((await ok(contractor.post(`/api/safety/fronts/${F}/check`, { data: bad, gps }), 403)).error, /Safety Officer/);
  assert.equal((await tasks(contractor, 'safety')).length, 0); assert.equal((await tasks(officer, 'safety')).length, 1);
  const away = await user('contractor', { key: SAFETY_OFFICER.key, areas: { wards: [9999] } });
  await ok(away.post(`/api/safety/fronts/${F}/check`, { data: bad, gps }), 403);
  const r = await ok(officer.post(`/api/safety/fronts/${F}/check`, { data: bad, gps }));
  CHECK = r.id; assert.equal(r.raised.length, 2);
  await ok(officer.post(`/api/safety/fronts/${F}/check`, { data: bad, gps }), 409); // one a week
  await db.query('UPDATE users SET active = false WHERE role_key = $1', [SAFETY_OFFICER.key]);
});

const failed = async () => (await issues('&kind=check_failed')).filter((i) => i.state !== 'resolved' && i.state !== 'voided');
await check('each No raises one issue, on the stretch named; a second sending raises only what is new', async () => {
  let list = await failed();
  assert.deepEqual(list.map((i) => i.stretch_code).sort(), [A, B].sort()); assert.match(list.find((i) => i.stretch_code === B)!.title, /^Item 3/); assert.equal(list[0].due_hours, 0);
  await ok(contractor.post(`/api/safety/checks/${CHECK}/decide`, { decision: 'confirm' }), 403);
  await ok(aee.post(`/api/safety/checks/${CHECK}/decide`, { decision: 'return', note: 'no' }), 400);
  const d = await ok(aee.get(`/api/safety/checks/${CHECK}`)); assert.equal(d.can.decide, true); assert.equal(d.issues.length, 2); assert.equal(d.check.flags.length, 1); // deep according to the app, not to the check
  assert.match((await tasks(aee, 'safety')).find((t) => t.tone === 'wait')!.title, /to confirm/);
  await ok(aee.post(`/api/safety/checks/${CHECK}/decide`, { decision: 'return', note: 'Item 4 was also open' }));
  assert.equal((await tasks(contractor, 'safety')).find((t) => t.tone === 'bad')!.detail, 'Item 4 was also open');
  const r = await ok(contractor.post(`/api/safety/fronts/${F}/check`, { gps, data: good({ open_trench_m: 130 }, { 3: { a: 'no', remark: 'Two blinkers do not work' }, 4: { a: 'no', remark: 'Manhole open' } }) }));
  assert.equal(r.id, CHECK); assert.equal(r.raised.length, 2); // item 4 and the length
  list = await failed(); assert.equal(list.length, 4);
  const nine = await issue(list.find((i) => /^Item 9/.test(i.title))!.code); assert.match(nine.events.at(-1).note, /no longer answered No/);
  await ok(aee.post(`/api/safety/checks/${CHECK}/decide`, { decision: 'confirm' }), 400); // the difference has to be explained
  await ok(aee.post(`/api/safety/checks/${CHECK}/decide`, { decision: 'confirm', note: 'The deep part was back-filled yesterday' }));
  await ok(aee.post(`/api/safety/checks/${CHECK}/decide`, { decision: 'confirm', note: 'again' }), 409);
  assert.equal((await frontRow(F)).state, 'confirmed');
});

await check('next week: the same No does not raise a second issue, and takes back a fix that waits', async () => {
  await db.query("UPDATE front_checks SET week = week - 7, checked_at = checked_at - interval '7 days'");
  const three = (await failed()).find((i) => /^Item 3/.test(i.title))!;
  await ok(contractor.post(`/api/issues/${three.code}/fix`, { note: 'New blinkers', photos: [P1.id] }));
  const r = await ok(contractor.post(`/api/safety/fronts/${F}/check`, { data: good({}, { 3: { a: 'no', remark: 'Still dark' } }), gps: null }));
  assert.deepEqual(r.raised, [three.code]); assert.equal((await failed()).length, 4);
  const d = await issue(three.code); assert.equal(d.issue.state, 'open'); assert.equal(d.events.at(-1).action, 'fix_refused');
  const c = await ok(aee.get(`/api/safety/checks/${r.id}`)); assert.ok(c.check.flags.includes('Sent without a location'));
  await ok(aee.post(`/api/safety/checks/${r.id}/decide`, { decision: 'confirm', note: 'No signal in the lane' }));
});

await check('an issue from a check: the contractor marks it fixed, only the AEE or DEE closes it', async () => {
  const i = (await failed()).find((x) => /^Item 4/.test(x.title))!;
  await ok(aee.post(`/api/issues/${i.code}/resolve`, { note: 'Looks closed', photos: [P1.id] }), 400); // not marked fixed yet
  await ok(contractor.post(`/api/issues/${i.code}/fix`, { note: 'Cover put back', photos: [] }), 400);
  await ok(viewer.post(`/api/issues/${i.code}/fix`, { note: 'Cover put back', photos: [P1.id] }), 403);
  await ok(contractor.post(`/api/issues/${i.code}/fix`, { note: 'Cover put back', photos: [P2.id] }));
  for (const w of [contractor, piu, com]) await ok(w.post(`/api/issues/${i.code}/resolve`, { note: 'Seen' }), 403);
  assert.match((await tasks(aee, 'issue')).find((t) => t.tone === 'wait')!.title, /Confirm the fix of 1 issue/);
  const at = (await issue(i.code)).issue.fixed_at;
  await ok(dee.post(`/api/issues/${i.code}/resolve`, { note: 'Seen on site' }));
  const d = (await issue(i.code)).issue; assert.equal(d.state, 'resolved'); assert.equal(d.fixed_at, at); assert.equal(d.in_time, true); assert.deepEqual(d.resolution_photos, [P2.id]);
});

await check('time limits by kind; a drain blocked by dumped waste is due the same day; building damage has no limit', async () => {
  const report = async (kind: string, o: object = {}) => (await issue((await ok(contractor.post('/api/issues', { stretch_code: A, kind, remark: `Test ${kind}`, ...o }))).code)).issue;
  const h = (i: Record<string, any>) => Math.round((Date.parse(i.due_at) - Date.parse(i.created_at)) / 3600000);
  for (const [k, n] of Object.entries({ access_blocked: 4, dumped_waste: 24, taps_broken: 48, potholes: 72, culvert_damaged: 168 })) assert.equal(h(await report(k)), n, k);
  assert.equal(Date.parse((await report('opening_unprotected')).due_at), endOfDay(today).getTime());
  assert.equal(Date.parse((await report('dumped_waste', { blocks_drain: true })).due_at), endOfDay(today).getTime());
  const b = await report('building_damage', { spot_note: 'House 4-12' }); assert.equal(b.due_at, null); assert.equal(b.overdue, false); assert.equal(b.spot_note, 'House 4-12');
  for (const k of ['check_failed', 'no_card', 'compliance']) await ok(contractor.post('/api/issues', { stretch_code: A, kind: k, remark: 'by hand' }), 400);
  await ok(piu.post(`/api/issues/${b.code}/extend`, { due_date: addDays(today, 5), reason: 'Needs a survey' }), 403);
  await ok(aee.post(`/api/issues/${b.code}/resolve`, { note: 'Settled', photos: [P1.id] }), 400); // compared with the baseline first
  await ok(contractor.post(`/api/issues/${b.code}/finding`, { finding: 'new' }), 403);
  await ok(aee.post(`/api/issues/${b.code}/finding`, { finding: 'before', note: 'Seen in the survey photo' }));
  await ok(aee.post(`/api/issues/${b.code}/resolve`, { note: 'Settled', photos: [P1.id] }));
});

await check('late, escalated, more time, voided', async () => {
  const pot = (await issues('&kind=potholes'))[0].code as string, tap = (await issues('&kind=taps_broken'))[0].code as string;
  const back = (code: string, days: number) => db.query("UPDATE issues SET due_at = now() - make_interval(days => $2::int), due_date = $3 WHERE code = $1", [code, days, addDays(today, -days)]);
  await back(pot, 8); await back(tap, 16);
  assert.equal((await issues('&overdue=1')).filter((i) => [pot, tap].includes(i.code)).length, 2); assert.deepEqual((await issues('&overdue=15')).map((i) => i.code), [tap]);
  assert.match((await tasks(piu, 'issue')).map((t) => t.title).join(), /more than 7 days: 2 issues/); assert.match((await tasks(com, 'issue')).map((t) => t.title).join(), /more than 15 days: 1 issue/);
  assert.match((await tasks(contractor, 'issue')).map((t) => t.title).join(), /Overdue: 2 issues/);
  // more time: the PIU only, forwards only; assigning cannot give it
  await ok(dee.post(`/api/issues/${pot}/assign`, { assignee: contractor.id, due_date: addDays(today, 9) }), 400);
  await ok(aee.post(`/api/issues/${pot}/extend`, { due_date: addDays(today, 3), reason: 'Rain all week' }), 403); await ok(piu.post(`/api/issues/${pot}/extend`, { due_date: addDays(today, 3), reason: '' }), 400);
  await ok(piu.post(`/api/issues/${pot}/extend`, { due_date: addDays(today, -1), reason: 'Rain all week' }), 400); await ok(piu.post(`/api/issues/${pot}/extend`, { due_date: addDays(today, 3), reason: 'Rain all week' }));
  const p = (await issue(pot)).issue; assert.equal(p.overdue, false); assert.equal(p.extensions.length, 1); assert.equal(p.extensions[0].reason, 'Rain all week'); assert.deepEqual((await issues('&extended=1')).map((i) => i.code), [pot]);
  // a fix that waits stops the clock; refused, it runs on
  await ok(contractor.post(`/api/issues/${tap}/fix`, { note: 'New tap fitted', photos: [P1.id] })); assert.equal((await issue(tap)).issue.overdue, false);
  await ok(aee.post(`/api/issues/${tap}/reopen`, { note: 'It still drips' })); assert.equal((await issue(tap)).issue.overdue, true);
  // void: listed, not counted as open or resolved
  await ok(aee.post(`/api/issues/${tap}/void`, { reason: 'Reported twice' }), 403); await ok(piu.post(`/api/issues/${tap}/void`, { reason: '' }), 400); await ok(piu.post(`/api/issues/${tap}/void`, { reason: 'Reported twice' }));
  assert.deepEqual((await issues('&status=voided')).map((i) => i.code), [tap]); assert.ok(!(await issues('&status=active')).some((i) => i.code === tap)); assert.ok(!(await issues('&status=resolved')).some((i) => i.code === tap));
  await ok(aee.post(`/api/issues/${tap}/reopen`, { note: 'Still there' }), 400);
  const csv = (await viewer.get('/api/issues?format=csv&limit=500')).body; assert.match(csv, /Reported twice/);
});

await check('an issue raised before keeps its old rules', async () => {
  const [{ id }] = await db.query<{ id: string }>(`INSERT INTO issues (code, kind, source, stretch_code, ward, severity, title, due_date, ulb_id) VALUES ('I-9001', 'potholes', 'manual', $1, $2, 'low', 'Old one', $3, 1) RETURNING id`, [A, ward, addDays(today, -1)]);
  let i = (await issue('I-9001')).issue; assert.equal(i.flow, 1); assert.equal(i.overdue, true); assert.equal(i.due_at, null);
  await ok(contractor.post('/api/issues/I-9001/fix', { note: 'Filled', photos: [P1.id] }), 400); await ok(piu.post('/api/issues/I-9001/void', { reason: 'Not needed' }), 400);
  await ok(dee.post('/api/issues/I-9001/assign', { assignee: contractor.id, due_date: addDays(today, 9) })); i = (await issue('I-9001')).issue; assert.equal(i.due_date, addDays(today, 9));
  await ok(aee.post('/api/issues/I-9001/resolve', { note: 'Filled' })); assert.ok(id);
});

await check('night checks: the PIU, after work has stopped, final when sent', async () => {
  await ok(contractor.post(`/api/safety/fronts/${F}/check`, { data: good({ work_stopped: 'yes' }), gps, night: true }), 403);
  await ok(piu.post(`/api/safety/fronts/${F}/check`, { data: good(), gps, night: true }), 400);
  const shot = [await photo(piu), await photo(piu)], none = { workers_seen: 0, photos: shot, work_stopped: 'yes' };
  for (let k = 0; k < 2; k++) await ok(piu.post(`/api/safety/fronts/${F}/check`, { data: good(none, { 16: { a: 'na' }, 3: { a: 'no', remark: 'Dark' } }), gps, night: true }));
  const s = await safety(); assert.equal(s.nights[0].n, 2); assert.equal(s.checks[0].status, 'confirmed'); assert.equal((await failed()).filter((i) => /^Item 3/.test(i.title)).length, 1);
  assert.equal((await tasks(piu, 'safety')).length, 0);
});

await check('a card approved later marks the issue fixed; the Site Engineer closes it. A card in time raises nothing', async () => {
  const G = await front('Carded lane', [C]);
  await db.query(`INSERT INTO front_records (ulb_id, kind, front_id, ward, status, data, stretches, planned_start, authors, created_by, submitted_by, submitted_at, decided_by, decided_at) VALUES (1,'card',$1,$2,'accepted','{}',$3,$4,'[]',$5,$5,now(),$6,now())`, [G, ward, JSON.stringify([C]), today, contractor.id, piu.id]);
  await stage(C, 1); assert.equal((await issues(`&kind=no_card&stretch=${C}`)).length, 0);
  const { cardCame } = await import('../issues.ts');
  await db.tx((t) => cardCame(t, [A], piu.id));
  const i = (await issues(`&kind=no_card&stretch=${A}`))[0]; assert.equal(i.state, 'fixed');
  await ok(aee.post(`/api/issues/${i.code}/resolve`, { note: 'The card is in order now' }));
});

await check('what the records hold, on a work-indicator report', async () => {
  const s = await ok(viewer.get(`/api/stretches/${A}/safety`));
  assert.deepEqual(Object.keys(s.indicators), ['W-01', 'W-02', 'W-03', 'W-05', 'W-07', 'W-08']);
  assert.equal(s.earlier['R06-S1'], 'W-03'); // also on reports made under the earlier codes
  assert.match(s.indicators['W-02'][0], /Lane A and the deep road.*confirmed/); assert.match(s.indicators['W-02'].join(' '), /Item 3, .*No \d/); assert.match(s.indicators['W-08'].join(' '), /limit not set/);
  assert.match((await ok(viewer.get(`/api/stretches/${LOOSE}/safety`))).indicators['W-02'][0], /in no work front/);
});

console.log(`\n${passed} checks passed`);
await app.close();
await db.close();
process.exit(0);
