/**
 * Before digging: work fronts, the baseline survey, the ward utility clearance, the pre-start card, designated waste sites,
 * stretches dug without an approved card, the tasks that follow, and the role Contractor Safety Officer.
 * Run:  npm run test:fronts -w server
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';

process.env.STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'wgl-test-fronts-'));
const { buildApp } = await import('../app.ts');
const { migrate, openDb } = await import('../db.ts');
const { seedAccounts } = await import('../auth.ts');
const { loadComplianceItems } = await import('../seed.ts');
const { DATA_DIR } = await import('../config.ts');
const { ACTION_KEYS, addDays, addWorkingDays, baselineMissing, cardMissing, indiaDate, inMonsoon, SAFETY_OFFICER } = await import('shared');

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

const contractor = await user('contractor'), aee = await user('aee'), dee = await user('dee'), piu = await user('piu_officer'), piu2 = await user('piu_officer'), pmu = await user('pmu_officer'), viewer = await user('viewer');
const today = indiaDate(), start = addDays(today, 5), noticed = `${addDays(today, -1)}T10:00`;
const tasks = async (w: Who) => (await ok(w.get('/api/my-tasks'))).tasks.filter((t: { kind: string }) => t.kind === 'front') as { tone: string; title: string; detail: string; due: string | null; link: Record<string, string> }[];

// three stretches in one ward (two shallow in our own data, one deep), one in another ward
const ward = full.stretches.find((s) => !s.outside_ward && full.stretches.filter((x) => x.ward === s.ward && x.pipes.length && !x.outside_ward).length >= 5)!.ward;
const inWard = full.stretches.filter((s) => s.ward === ward && s.pipes.length && !s.outside_ward), away = full.stretches.find((s) => s.ward !== ward && s.pipes.length && !s.outside_ward)!;
const make = async (name: string, s: (typeof inWard)[number], depth: number) => {
  const code = (await ok(aee.post('/api/site/stretches', { name, dpr_pipes: s.pipes.map((p) => p[0]) }))).code as string;
  await db.query('UPDATE stretches SET max_depth_m = $2 WHERE code = $1', [code, depth]);
  return code;
};
const A = await make('Lane A', inWard[0], 1.0), B = await make('Lane B', inWard[1], 1.1), D = await make('Deep road', inWard[2], 2.5), E = await make('Early lane', inWard[3], 1), X = await make('Other ward', away, 1);
const W = Number((await db.query<{ ward: number }>('SELECT ward FROM stretches WHERE code = $1', [A]))[0].ward);
const geomOf = async (code: string) => { const [r] = await db.query<{ geom: { type: string; coordinates: number[][] | number[][][] } }>('SELECT geom FROM stretches WHERE code = $1', [code]); return (r.geom.type === 'MultiLineString' ? r.geom.coordinates[0] : r.geom.coordinates)[0] as number[]; };
const [LON, LAT] = await geomOf(A);
let shots = 0;
const photo = async (gps: { lat: number; lon: number } | null = { lat: LAT, lon: LON }) => ({ id: (await ok(contractor.post('/api/files', { kind: 'photo', name: 'p.jpg', mime: 'image/jpeg', gps, data: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`photo ${++shots}`)]).toString('base64') }))).id as string, name: 'p.jpg', kind: 'photo' as const });
const pdf = async () => ({ id: (await ok(contractor.post('/api/files', { kind: 'document', name: 'noc.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4\n%t\n').toString('base64') }))).id as string, name: 'noc.pdf', kind: 'document' as const });
const P = await photo(), DOC = await pdf();
const road = (stretches: string[], photos = [P]) => ({ name: 'Lane', stretches, surface: 'cc', width_m: 4, condition: 'good', photos });
const survey = (stretches: string[], o: object = {}) => ({ surveyed_on: today, roads: [road(stretches)], drains: 'open', culvert_count: 1, tree_count: 0, utilities_seen: ['water'], buildings_surveyed: 'no', ...o });
let SITE = 0;
const card = (o: object = {}) => ({
  start_time: '09:00', road_class: 'local', road_owner: 'ulb', flood_prone: 'no', tmp_type: 'standard', crossings: 1, trial_pits_count: 1, trial_photos: [P], utility_notice_at: noticed, utilities_marked: 'yes', trees_marked: 'na', overhead_marked: 'yes',
  shifting_needed: 'no', notice_at: noticed, notice_methods: ['door'], notice_languages: ['te', 'en'], notice_photos: [P], board_photos: [P], shops_count: 0, trees_status: 'none', site_ids: [SITE], buffer_status: 'na', facilities: 'no', ...o,
});
const detail = (id: number) => ok(piu.get(`/api/fronts/${id}`));
const latest = async (id: number, kind: string) => (await detail(id)).records.find((r: { kind: string }) => r.kind === kind);
const decide = (w: Who, id: number, decision: string, o: object = {}) => w.post(`/api/fronts/records/${id}/decide`, { decision, ...o });
const baselineOk = async (id: number, stretches: string[], o: object = {}) => { const [lon, lat] = await geomOf(stretches[0]); const r = await ok(contractor.post(`/api/fronts/${id}/records/baseline`, { data: { ...survey(stretches, o), roads: [road(stretches, [await photo({ lat, lon })])] }, submit: true })); await ok(decide(aee, r.id, 'accept')); };
const stage = (code: string, to: number, o: object = {}) => ok(aee.post(`/api/stretches/${code}/work-stage`, { to, note: 'test', ...o }));
const stageNos = (await db.query<{ no: number }>('SELECT no FROM stage_master WHERE ulb_id = 1 AND active ORDER BY no')).map((r) => Number(r.no));

await check('the rules: what is missing, 48 hours, monsoon, working days', async () => {
  const st = [{ code: 'S1', road_name: '', max_depth_m: 1.2 }], deep = [{ code: 'S1', road_name: '', max_depth_m: 1.3 }];
  const base = survey(['S1']) as never;
  assert.deepEqual(baselineMissing(base, { stretches: st }), []);
  assert.ok(baselineMissing(base, { stretches: deep }).some((m) => /must be surveyed/.test(m.text)));
  assert.ok(baselineMissing(base, { stretches: st, photos: { [P.id]: 201 } }).some((m) => /more than 200 m/.test(m.text)));
  assert.deepEqual(baselineMissing(base, { stretches: st, photos: { [P.id]: 200 } }), []);
  assert.deepEqual(baselineMissing(base, { stretches: st, photos: { [P.id]: null } }), []); // no location: flagged on the screen, not refused
  assert.ok(baselineMissing({ ...(base as object), surveyed_on: addDays(today, 1) }, { stretches: st }).length);
  const now = Date.parse('2026-12-20T06:00:00Z');
  const ctx = { planned_start: '2026-12-22', baseline: base, clearance: true, ward: 1, sites: [1], now };
  const c = (o: object) => cardMissing({ ...card({ site_ids: [1], utility_notice_at: '2026-12-20T09:00', notice_at: '2026-12-20T09:00' }), ...o } as never, ctx).map((m) => m.section);
  assert.deepEqual(c({}), []); // 48 hours to the minute
  assert.deepEqual(c({ notice_at: '2026-12-20T09:01' }), ['notice']);
  assert.deepEqual(c({ utility_notice_at: '2026-12-20T12:00' }), ['utilities']); // in the future
  assert.deepEqual(c({ notice_languages: ['te', 'ur'] }), ['notice']);
  assert.equal(c({ road_class: 'main' }).filter((s) => s === 'traffic').length, 4);
  assert.equal(c({ road_owner: 'other' }).filter((s) => s === 'traffic').length, 3);
  assert.deepEqual(c({ shifting_needed: 'yes', shifting_done: 'no' }), ['utilities']);
  assert.deepEqual(c({ crossings: 2 }), ['utilities']);
  assert.deepEqual(c({ site_ids: [2] }), ['trees']);
  assert.deepEqual(cardMissing(card({ site_ids: [1], utility_notice_at: '2026-12-19T09:00', notice_at: '2026-12-19T09:00' }) as never, { ...ctx, baseline: { ...(base as object), tree_count: 3 } }).map((m) => m.section), ['trees']);
  assert.deepEqual(['2026-05-31', '2026-06-01', '2026-09-30', '2026-10-01'].map(inMonsoon), [false, true, true, false]);
  assert.equal(addWorkingDays('2026-12-18', 2), '2026-12-21'); // Friday → Saturday, Monday
});

let F = 0;
await check('a front holds stretches of one ward; a stretch is in one live front only; areas and roles count', async () => {
  const early = { name: 'Front one', planned_start: start, stretches: [A, B] };
  await ok(viewer.post('/api/fronts', early), 403); await ok(pmu.post('/api/fronts', early), 403);
  const outsider = await user('contractor', { areas: { wards: [W + 1000] } });
  await ok(outsider.post('/api/fronts', early), 403);
  await ok(contractor.post('/api/fronts', { ...early, stretches: [A, X] }), 400);
  await ok(contractor.post('/api/fronts', { ...early, stretches: [] }), 400);
  await ok(contractor.post('/api/fronts', { ...early, planned_start: addDays(today, -1) }), 400);
  await ok(contractor.post('/api/fronts', { ...early, package_id: 999 }), 400);
  await stage(E, 1); // dug before the first front was made: never asked for a card
  F = (await ok(contractor.post('/api/fronts', early))).id;
  const again = await ok(contractor.post('/api/fronts', { ...early, name: 'Front two' }), 409);
  assert.match(again.error, /Front one/);
  const free = (await ok(contractor.get(`/api/fronts/free-stretches?ward=${W}`))).stretches.map((s: { code: string }) => s.code);
  assert.ok(free.includes(D) && !free.includes(A));
  const l = await ok(viewer.get('/api/fronts'));
  assert.equal(l.fronts.length, 1); assert.equal(l.can.create, false); assert.equal(l.fronts[0].ward, W); assert.deepEqual(l.uncarded, []);
  await ok(viewer.get('/api/fronts/99999999999'), 404); await ok(viewer.get('/api/fronts/abc'), 404);
});

await check('baseline: due 14 days ahead, refused while incomplete, accepted by another person, returned with a reason', async () => {
  assert.ok((await tasks(contractor)).some((t) => t.tone === 'due' && /Baseline survey missing/.test(t.title)));
  assert.equal((await tasks(piu)).length, 0);
  const url = `/api/fronts/${F}/records/baseline`;
  await ok(viewer.post(url, { data: {} }), 403);
  await ok(contractor.post(url, { data: { surveyed_on: today } })); // a draft may be incomplete
  assert.match((await ok(contractor.post(url, { data: survey([A]), submit: true }), 400)).error, new RegExp(B));
  const far = await photo({ lat: LAT + 0.01, lon: LON });
  assert.match((await ok(contractor.post(url, { data: { ...survey([A, B]), roads: [road([A, B], [far])] }, submit: true }), 400)).error, /200 m/);
  await ok(contractor.post(url, { data: { ...survey([A, B]), roads: [road([A, B], [{ ...P, id: '00000000-0000-4000-8000-000000000000' }])] } }), 400);
  await ok(aee.post(url, { data: survey([A, B]), gps: { lat: LAT, lon: LON }, submit: true }));
  const r = await latest(F, 'baseline');
  assert.equal(r.version, 1); assert.equal(r.status, 'submitted');
  await ok(contractor.post(url, { data: survey([A, B]) }), 409);
  await ok(decide(aee, r.id, 'accept'), 403); // sent it
  await ok(decide(contractor, r.id, 'accept'), 403); await ok(decide(piu, r.id, 'accept'), 403);
  assert.equal((await tasks(aee)).filter((t) => /to accept/.test(t.title)).length, 0);
  assert.equal((await tasks(dee)).find((t) => /to accept/.test(t.title))?.tone, 'wait');
  await ok(decide(dee, r.id, 'return'), 400);
  await ok(decide(dee, r.id, 'return', { note: 'Width is wrong' }));
  assert.ok((await tasks(contractor)).some((t) => t.tone === 'bad' && /returned/.test(t.title) && t.detail === 'Width is wrong'));
  await ok(contractor.post(url, { data: survey([A, B]), submit: true }));
  await ok(decide(dee, r.id, 'accept'));
  const f = (await detail(F)).front;
  assert.deepEqual(f.baseline, { now: true, gaps: false, open: null });
  assert.equal((await ok(viewer.get(`/api/stretches/${A}/front`))).surface, 'cc');
});

await check('designated waste sites and the ward utility clearance', async () => {
  await ok(contractor.post('/api/fronts/sites', { name: 'Dump yard', approval_ref: 'GWMC/1' }), 403);
  await ok(aee.post('/api/fronts/sites', { name: 'Dump yard', approval_ref: '' }), 400);
  SITE = (await ok(aee.post('/api/fronts/sites', { name: 'Dump yard', location: 'Rampur', approval_ref: 'GWMC/1' }))).id;
  const noc = (owner: string) => ({ owner, ref: 'N/1', date: today, files: [DOC] });
  const at = { ward: W, package_id: 0 };
  await ok(contractor.post('/api/fronts/clearances', { ...at, data: {} }), 403);
  await ok(aee.post('/api/fronts/clearances', { ward: 99999, data: {} }), 400);
  assert.match((await ok(aee.post('/api/fronts/clearances', { ...at, data: { survey_on: today, participants: ['water', 'power'], nocs: [noc('water')] }, submit: true }), 400)).error, /TGNPDCL/);
  const c = await ok(aee.post('/api/fronts/clearances', { ...at, data: { survey_on: today, participants: ['water', 'power'], nocs: [noc('water'), noc('power')] }, submit: true }));
  await ok(decide(dee, c.id, 'accept'), 403);
  const t = (await tasks(piu)).find((x) => /Utility clearance/.test(x.title))!;
  assert.equal(t.tone, 'wait'); assert.equal(t.link.clearance, String(c.id));
  await ok(decide(piu, c.id, 'accept'));
  const l = await ok(aee.get('/api/fronts'));
  assert.equal(l.clearances.length, 1); assert.equal(l.fronts[0].clearance, 'accepted');
});

await check('the card: the contractor fills it in, the Site Engineer sends it, the PIU decides; nobody decides their own', async () => {
  const url = `/api/fronts/${F}/records/card`;
  await ok(contractor.post(url, { data: card({ tmp_type: '' }) }));
  assert.ok(!(await tasks(aee)).some((t) => /ready to submit/.test(t.title)));
  await ok(contractor.post(url, { data: card() }));
  await ok(contractor.post(url, { data: card(), submit: true }), 403);
  assert.ok((await tasks(aee)).some((t) => /ready to submit/.test(t.title)));
  await ok(aee.post(url, { data: card({ notice_at: `${today}T00:00`, notice_languages: ['te'] }), submit: true }), 400);
  await ok(aee.post(url, { data: card(), submit: true }));
  const r = await latest(F, 'card');
  for (const w of [aee, dee, contractor, pmu]) await ok(decide(w, r.id, 'accept'), 403);
  await ok(decide(piu, r.id, 'return', { note: 'Photo of the board is not clear' }));
  assert.ok((await tasks(contractor)).some((t) => /card returned/i.test(t.title)));
  await ok(contractor.post(url, { data: card() })); // corrected: the Site Engineer's turn again
  assert.ok((await tasks(aee)).some((t) => /ready to submit/.test(t.title)) && !(await tasks(contractor)).some((t) => /card returned/i.test(t.title)));
  await ok(piu.post(url, { data: card() })); // the PIU officer corrects it: then another PIU officer decides
  await ok(aee.post(url, { data: card(), submit: true }));
  await ok(decide(piu, r.id, 'accept'), 403);
  assert.ok(!(await tasks(piu)).some((t) => /to decide/.test(t.title)));
  const t = (await tasks(piu2)).find((x) => /to decide/.test(x.title))!;
  assert.equal(t.tone, 'wait'); assert.equal(t.due, addWorkingDays(today, 3));
  await db.query(`UPDATE front_records SET submitted_at = $2 WHERE id = $1`, [r.id, `${addDays(today, -3)}T06:00:00Z`]);
  assert.match((await tasks(piu2)).find((x) => /to decide/.test(x.title))!.detail, /Reminder/);
  await db.query(`UPDATE front_records SET submitted_at = $2 WHERE id = $1`, [r.id, `${addDays(today, -8)}T06:00:00Z`]);
  assert.equal((await tasks(piu2)).find((x) => /to decide/.test(x.title))!.tone, 'bad');
  await ok(decide(piu2, r.id, 'accept')); await ok(decide(piu2, r.id, 'accept'), 409);
  const f = (await detail(F)).front;
  assert.equal(f.card.now, true); assert.equal(f.card.valid_until, addDays(start, 30));
});

await check('no card is approved without the baseline and the clearance', async () => {
  const id = (await ok(contractor.post('/api/fronts', { name: 'Deep front', planned_start: start, stretches: [D] }))).id;
  const r = await ok(aee.post(`/api/fronts/${id}/records/card`, { data: card(), submit: true }));
  assert.match((await ok(decide(piu, r.id, 'accept'), 400)).error, /baseline survey/i);
  assert.match((await ok(contractor.post(`/api/fronts/${id}/records/baseline`, { data: survey([D]), submit: true }), 400)).error, /buildings must be surveyed/i);
  await baselineOk(id, [D], { buildings_surveyed: 'yes', building_cracks: 'none seen', building_photos: [P], tree_count: 2 });
  assert.match((await ok(decide(piu, r.id, 'accept'), 400)).error, /2 trees/);
  await ok(decide(piu, r.id, 'return', { note: 'Tree permission' }));
  await ok(aee.post(`/api/fronts/${id}/records/card`, { data: card({ trees_status: 'permission', trees_ref: 'FD/22' }), submit: true }));
  await db.query(`UPDATE front_records SET status = 'draft' WHERE kind = 'clearance'`);
  assert.match((await ok(decide(piu, r.id, 'accept'), 400)).error, /utility clearance/i);
  await db.query(`UPDATE front_records SET status = 'accepted' WHERE kind = 'clearance'`);
  await ok(decide(piu, r.id, 'accept'));
});

await check('monsoon: a start in June to September at a place that floods needs the PIU to say so', async () => {
  const y = Number(today.slice(0, 4)) + 1;
  const m = await make('Low lane', inWard[4], 1);
  const id = (await ok(contractor.post('/api/fronts', { name: 'Low front', planned_start: `${y}-07-06`, stretches: [m] }))).id;
  await baselineOk(id, [m]);
  const r = await ok(aee.post(`/api/fronts/${id}/records/card`, { data: { ...card({ flood_prone: 'yes' }), monsoon_approved: true }, submit: true }));
  assert.equal((await latest(id, 'card')).data.monsoon_approved, undefined);
  assert.match((await ok(decide(piu, r.id, 'accept'), 400)).error, /monsoon/);
  await ok(decide(piu, r.id, 'accept', { monsoon_ok: true }));
  assert.equal((await latest(id, 'card')).data.monsoon_approved, true);
  // pause: the Site Engineer asks, the PIU confirms; cancelling frees the stretch
  await ok(contractor.post(`/api/fronts/${id}/state`, { to: 'paused', reason: 'Heavy rain' }), 403);
  await ok(aee.post(`/api/fronts/${id}/state`, { to: 'paused', reason: 'x' }), 400);
  await ok(aee.post(`/api/fronts/${id}/state`, { to: 'paused', reason: 'Heavy rain' }));
  assert.equal((await detail(id)).front.status, 'planned');
  assert.ok((await tasks(piu)).some((t) => t.tone === 'wait' && /Confirm: pause/.test(t.title)));
  await ok(piu.post(`/api/fronts/${id}/state/decide`, { decision: 'accept' }));
  assert.equal((await detail(id)).front.status, 'paused');
  await ok(contractor.post(`/api/fronts/${id}/records/card`, { data: {} }), 409);
  await ok(aee.post(`/api/fronts/${id}/state`, { to: 'planned', reason: 'Rain is over' }));
  await ok(aee.post(`/api/fronts/${id}/state`, { to: 'cancelled', reason: 'Not needed now' }));
  await ok(piu.post(`/api/fronts/${id}/state/decide`, { decision: 'accept' }));
  const free = (await ok(contractor.get(`/api/fronts/free-stretches?ward=${W}`))).stretches.map((s: { code: string }) => s.code);
  assert.ok(free.includes(m));
  assert.equal((await latest(id, 'card')).status, 'superseded');
});

await check('digging: covered by the card, or shown as dug without one; never blocked', async () => {
  await stage(A, 1);
  let l = await ok(piu.get('/api/fronts'));
  assert.deepEqual(l.uncarded, []);
  assert.equal((await detail(F)).front.card.used, today);
  await stage(X, stageNos.find((x) => x >= 1)!); // in no front
  l = await ok(piu.get('/api/fronts'));
  assert.deepEqual(l.uncarded.map((c: { code: string; front_id: number | null; later: boolean }) => [c.code, c.front_id, c.later]), [[X, null, false]]);
  assert.equal((await ok(viewer.get(`/api/stretches/${X}/front`))).uncarded.later, false);
  assert.equal((await ok(viewer.get(`/api/stretches/${A}/front`))).uncarded, null);
  assert.equal((await ok(viewer.get(`/api/stretches/${E}/front`))).uncarded, null);
  // dug on a day before the card was approved: the card came later
  await db.query(`UPDATE stage_moves SET on_date = $2 WHERE stretch_code = $1`, [A, addDays(today, -1)]);
  assert.equal((await ok(viewer.get(`/api/stretches/${A}/front`))).uncarded.later, true);
  await db.query(`UPDATE stage_moves SET on_date = $2 WHERE stretch_code = $1`, [A, today]);
});

await check('changing the front replaces the card; a dug stretch cannot leave; the survey must match again', async () => {
  const same = { name: 'Front one', planned_start: start, stretches: [A, B] };
  assert.equal((await ok(contractor.post(`/api/fronts/${F}`, { ...same, name: 'Front one, renamed' }))).card_replaced, false);
  assert.match((await ok(contractor.post(`/api/fronts/${F}`, { ...same, stretches: [B] }), 409)).error, /already being dug/);
  assert.equal((await ok(contractor.post(`/api/fronts/${F}`, { ...same, stretches: [A, B, E] }))).card_replaced, true);
  const d = await detail(F);
  assert.equal(d.front.card.now, false); assert.equal(d.front.baseline.gaps, true);
  assert.equal(d.records.find((r: { kind: string }) => r.kind === 'card').status, 'superseded');
  assert.deepEqual((await ok(piu.get('/api/fronts'))).uncarded.map((c: { code: string }) => c.code), [X]); // it was covered on the day it was dug
  const r = await ok(aee.post(`/api/fronts/${F}/records/card`, { data: card(), submit: true }));
  assert.match((await ok(decide(piu, r.id, 'accept'), 400)).error, /no longer matches/);
  await ok(aee.post(`/api/fronts/${F}/state`, { to: 'cancelled', reason: 'Trying to cancel' }), 409);
  await baselineOk(F, [A, B, E]);
  assert.deepEqual((await detail(F)).records.filter((x: { kind: string }) => x.kind === 'baseline').map((x: { version: number; status: string }) => [x.version, x.status]), [[2, 'accepted'], [1, 'superseded']]);
  await ok(decide(piu, r.id, 'accept'));
  // a change while the PIU has it takes it back to a draft
  const r2 = await ok(aee.post(`/api/fronts/${F}/records/card`, { data: card(), submit: true }));
  await ok(contractor.post(`/api/fronts/${F}`, { ...same, stretches: [A, B, E], planned_start: addDays(start, 1) }));
  assert.equal((await latest(F, 'card')).status, 'draft');
  await ok(decide(piu, r2.id, 'accept'), 409);
});

await check('an approved card not used within 30 days needs a new date, a fresh notice and a new card', async () => {
  const id = (await detail(F)) && (await ok(piu.get('/api/fronts'))).fronts.find((f: { name: string }) => f.name === 'Deep front').id;
  const old = addDays(today, -31);
  await db.query('UPDATE work_fronts SET planned_start = $2 WHERE id = $1', [id, old]);
  await db.query(`UPDATE front_records SET planned_start = $2, decided_at = $3, data = data || $4::jsonb WHERE front_id = $1 AND kind = 'card'`, [id, old, `${addDays(old, -1)}T06:00:00Z`, JSON.stringify({ notice_at: noticed })]);
  assert.equal((await detail(id)).front.card.expired, true);
  assert.ok((await tasks(contractor)).some((t) => t.tone === 'bad' && /Fresh notice/.test(t.title)));
  const data = card({ trees_status: 'permission', trees_ref: 'FD/22' });
  assert.match((await ok(aee.post(`/api/fronts/${id}/records/card`, { data, submit: true }), 400)).error, /30 days ago/);
  await ok(contractor.post(`/api/fronts/${id}`, { name: 'Deep front', planned_start: start, stretches: [D] }));
  assert.match((await ok(aee.post(`/api/fronts/${id}/records/card`, { data, submit: true }), 400)).error, /fresh notice/);
  const r = await ok(aee.post(`/api/fronts/${id}/records/card`, { data: { ...data, notice_at: `${addDays(today, -1)}T11:00` }, submit: true }));
  await ok(decide(piu, r.id, 'accept'));
  assert.equal((await detail(id)).front.card.expired, false);
});

await check('bad input is refused plainly', async () => {
  for (const data of [null, 'x', { start_time: '25:00' }, { notice_at: '2026-02-31T10:00:00' }, { site_ids: ['a'] }, { police_date: '2026-02-30' }]) await ok(aee.post(`/api/fronts/${F}/records/card`, { data }), 400);
  await ok(aee.post(`/api/fronts/${F}/records/other`, { data: {} }), 404); await ok(piu.post('/api/fronts/records/999999/decide', { decision: 'accept' }), 404);
});

await check('Contractor Safety Officer: listed, narrow, a row for every action, in a new ULB too', async () => {
  const admin = await user('system_admin'), state = await user('super_admin');
  const key = SAFETY_OFFICER.key, GRANTS = ['check.record', 'files.upload', 'incident.report', 'issue.fix', 'issue.report'];
  const role = (await ok(admin.get('/api/admin/roles'))).roles.find((r: { key: string }) => r.key === key);
  assert.equal(role.label, 'Contractor Safety Officer'); assert.equal(role.base_role, 'contractor'); assert.equal(role.builtin, false); assert.equal(role.active, true);
  assert.deepEqual([...role.grants].sort(), GRANTS);
  assert.ok((await ok(pmu.get('/api/timed'))).roles.some((r: { key: string }) => r.key === key));
  // a release that adds an action must add its row for this role: without one the role would get what a Contractor has
  const rows = async (ulb: number) => (await db.query<{ action: string }>('SELECT action FROM role_permissions WHERE ulb_id = $1 AND role_key = $2', [ulb, key])).map((r) => r.action).sort();
  assert.deepEqual(await rows(1), [...ACTION_KEYS].sort());
  const safety = await user('contractor', { key });
  await ok(safety.get('/api/fronts')); await ok(safety.get(`/api/daily/queue?view=mine`));
  await ok(safety.post('/api/fronts', { name: 'Not mine', planned_start: start, stretches: [B] }), 403);
  await ok(safety.post(`/api/stretches/${B}/work-stage`, { to: 1, note: 'x' }), 403);
  assert.equal((await tasks(safety)).length, 0);
  assert.equal((await db.query('SELECT 1 FROM users WHERE role_key = $1', [key])).length, 1); // only the one this test made
  assert.deepEqual([...(await ok(admin.post(`/api/admin/roles/${key}/reset`, {}))).grants].sort(), GRANTS);
  assert.deepEqual(await rows(1), [...ACTION_KEYS].sort());
  const k = await ok(state.post('/api/admin/ulbs', { code: 'KMC', name: 'Khammam Municipal Corporation', admin: { name: 'KMC Admin', email: 'admin@kmc.test', password: 'kmc-admin-pass1' } }));
  assert.deepEqual(await rows(k.id), [...ACTION_KEYS].sort());
  const kAdmin = await user('system_admin', { ulb: k.id });
  assert.deepEqual([...(await ok(kAdmin.get('/api/admin/roles'))).roles.find((r: { key: string }) => r.key === key).grants].sort(), GRANTS);
  // another ULB sees nothing of these fronts
  assert.deepEqual((await ok(kAdmin.get('/api/fronts'))).fronts, []); await ok(kAdmin.get(`/api/fronts/${F}`), 404);
});

console.log(`\n${passed} checks passed`);
await app.close();
await db.close();
process.exit(0);
