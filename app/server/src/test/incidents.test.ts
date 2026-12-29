/**
 * Incidents: report, confirm, investigate, corrective actions, sign-off; and restricted cases (harassment or abuse), which must not
 * be seen anywhere by anybody but the PIU Officer and the PDMC login.
 * Run:  npm run test:incidents -w server
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';

process.env.STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'wgl-test-incidents-'));
const { buildApp } = await import('../app.ts');
const { migrate, openDb } = await import('../db.ts');
const { seedAccounts } = await import('../auth.ts');
const { loadComplianceItems } = await import('../seed.ts');
const { DATA_DIR } = await import('../config.ts');
const { addDays, indiaDate, isSerious, SAFETY_OFFICER } = await import('shared');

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

const contractor = await user('contractor'), aee = await user('aee'), dee = await user('dee'), piu = await user('piu_officer'), pdmc = await user('pgdmc_officer'), pmu = await user('pmu_officer'), com = await user('commissioner'), viewer = await user('viewer'), finance = await user('finance');
const admin = await user('system_admin'), state = await user('super_admin'), officer = await user('contractor', { key: SAFETY_OFFICER.key });
const tasks = async (w: Who) => (await ok(w.get('/api/my-tasks'))).tasks.filter((t: { kind: string }) => t.kind === 'incident') as { tone: string; title: string; detail: string; link: Record<string, string> }[];
const s0 = full.stretches.find((s) => !s.outside_ward && s.pipes.length)!;
const A = (await ok(aee.post('/api/site/stretches', { name: 'Lane A', dpr_pipes: s0.pipes.map((p) => p[0]) }))).code as string;
let shots = 0;
const file = async (w: Who, kind: 'photo' | 'document' = 'photo') => ({ kind, name: `f${++shots}`, id: (await ok(w.post('/api/files', { kind, name: `f${shots}`, mime: 'image/jpeg', data: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`file ${shots}`)]).toString('base64') }))).id as string });
const ago = (h: number) => new Date(Date.now() - h * 3600000).toISOString();
const body = (o: object = {}) => ({ type: 'injury', person_type: 'worker', severity: 'minor', occurred_at: ago(2), stretch_code: A, description: 'A worker cut a hand on a pipe edge', immediate_action: 'First aid at the site', ...o });
const report = async (w: Who, o: object = {}) => ok(w.post('/api/incidents', body(o)));
const get = async (code: string, w: Who = piu) => ok(w.get(`/api/incidents/${code}`));

await check('rules: which incidents are serious', async () => {
  const s = (type: string, person_type: string, severity: string) => isSerious({ type, person_type, severity });
  assert.equal(s('injury', 'worker', 'serious'), false); assert.equal(s('injury', 'public', 'minor'), true); assert.equal(s('near_miss', 'public', 'none'), false); assert.equal(s('injury', 'worker', 'disability'), true);
  for (const t of ['death', 'harassment', 'labour', 'pollution']) assert.equal(s(t, 'none', 'none'), true, t);
});

let MINOR = '', SERIOUS = '';
await check('report: who may, what is needed, late after 24 hours', async () => {
  for (const w of [viewer, pmu, pdmc, finance]) await ok(w.post('/api/incidents', body()), 403);
  await ok(finance.get('/api/incidents'), 403);
  await ok(contractor.post('/api/incidents', body({ occurred_at: ago(-3) })), 400); await ok(contractor.post('/api/incidents', body({ stretch_code: '' })), 400); await ok(contractor.post('/api/incidents', body({ person_type: 'none' })), 400);
  MINOR = (await report(contractor, { photos: [await file(contractor)] })).code; assert.match(MINOR, /^INC-0001$/);
  const r = await report(officer, { type: 'traffic', person_type: 'public', severity: 'serious', occurred_at: ago(30), stretch_code: '', ward: s0.ward, place: 'Near the bus stop' }); SERIOUS = r.code; assert.equal(r.serious, true);
  const l = await ok(viewer.get('/api/incidents')); assert.equal(l.incidents.length, 2);
  assert.equal(l.incidents.find((i: { code: string }) => i.code === SERIOUS).late, true); assert.equal(l.incidents.find((i: { code: string }) => i.code === MINOR).late, false);
  for (const w of [aee, piu, com, pdmc]) assert.match((await tasks(w)).map((t) => t.title).join(' | '), new RegExp(SERIOUS)); // everybody who has to know, at once
  assert.ok(!(await tasks(com)).some((t) => t.title.includes(MINOR)));
});

await check('confirm or return: the Site Engineer, never the reporter', async () => {
  await ok(contractor.post(`/api/incidents/${MINOR}/decide`, { decision: 'confirm' }), 403); await ok(piu.post(`/api/incidents/${MINOR}/decide`, { decision: 'confirm' }), 403);
  await ok(aee.post(`/api/incidents/${MINOR}/decide`, { decision: 'return', note: 'Say where on the hand' }));
  assert.equal((await tasks(contractor)).find((t) => t.title.includes(MINOR))!.detail, 'Say where on the hand');
  await ok(officer.post('/api/incidents', body({ code: MINOR })), 409); await ok(contractor.post('/api/incidents', body({ code: MINOR, type: 'harassment' })), 400);
  await ok(contractor.post('/api/incidents', body({ code: MINOR, description: 'A worker cut the left palm on a pipe edge' })));
  await ok(piu.post(`/api/incidents/${MINOR}/investigate`, { root_cause: 'No gloves', files: [await file(piu, 'document')], complete: true }), 409); // not confirmed yet
  await ok(dee.post(`/api/incidents/${MINOR}/decide`, { decision: 'confirm' })); await ok(aee.post(`/api/incidents/${SERIOUS}/decide`, { decision: 'confirm' }));
  const own = (await report(aee)).code; await ok(aee.post(`/api/incidents/${own}/decide`, { decision: 'confirm' }), 403); await ok(dee.post(`/api/incidents/${own}/decide`, { decision: 'confirm' }));
});

await check('investigation, corrective action, sign-off by the PIU; a minor one is closed then', async () => {
  await ok(aee.post(`/api/incidents/${MINOR}/investigate`, { root_cause: 'x' }), 403); await ok(piu.post(`/api/incidents/${MINOR}/investigate`, { root_cause: 'No gloves were given out', complete: true }), 400); // the report is missing
  await ok(piu.post(`/api/incidents/${MINOR}/action`, { finding: 'Give every worker cut-proof gloves' })); await ok(piu.post(`/api/incidents/${MINOR}/action`, { finding: 'Train the crew leaders' }));
  const doc = await file(piu, 'document');
  await ok(piu.post(`/api/incidents/${MINOR}/investigate`, { root_cause: 'No gloves were given out', files: [doc], complete: true }));
  assert.match((await ok(piu.post(`/api/incidents/${MINOR}/sign`, { decision: 'sign' }), 409)).error, /2 corrective actions are not closed/);
  const acts = (await ok(pmu.get('/api/actions'))).actions.filter((a: { source: string }) => a.source === 'incident'); assert.equal(acts.length, 2); assert.match(acts[0].finding, new RegExp(MINOR));
  for (const a of acts) { await ok(piu.post(`/api/actions/${a.id}/done`, { note: 'Done', files: [doc] })); await ok(pmu.post(`/api/actions/${a.id}/verify`, { decision: 'close' })); }
  await ok(pdmc.post(`/api/incidents/${MINOR}/sign`, { decision: 'sign' }), 403); await ok(piu.post(`/api/incidents/${MINOR}/sign`, { decision: 'sign' }));
  assert.equal((await get(MINOR)).incident.status, 'closed');
  await ok(pmu.get('/api/reforms/scorecard')); assert.equal((await pmu.get('/api/reports/corrective-actions.csv')).statusCode, 200);
});

await check('a serious one: authorities, KfW, and TUFIDC signs it off last', async () => {
  const doc = await file(piu, 'document');
  await ok(piu.post(`/api/incidents/${SERIOUS}/investigate`, { police_at: ago(40) }), 400); // before it happened
  await ok(piu.post(`/api/incidents/${SERIOUS}/investigate`, { root_cause: 'No marshal at the diversion', files: [doc], police_at: ago(20), labour_dept_at: ago(10), complete: true }));
  await ok(piu.post(`/api/incidents/${SERIOUS}/kfw`, { at: ago(1) }), 403); await ok(pdmc.post(`/api/incidents/${SERIOUS}/kfw`, { at: ago(1) }));
  await ok(pdmc.post(`/api/incidents/${SERIOUS}/sign`, { decision: 'sign' }), 403); await ok(piu.post(`/api/incidents/${SERIOUS}/sign`, { decision: 'sign' })); await ok(piu.post(`/api/incidents/${SERIOUS}/sign`, { decision: 'sign' }), 403);
  assert.match((await tasks(pdmc)).find((t) => t.tone === 'wait')!.title, /to sign off/);
  await ok(pdmc.post(`/api/incidents/${SERIOUS}/sign`, { decision: 'return', note: 'Say who placed the board' })); assert.equal((await get(SERIOUS)).incident.status, 'confirmed');
  await ok(piu.post(`/api/incidents/${SERIOUS}/investigate`, { root_cause: 'No marshal; the board was placed by the crew leader', files: [doc], complete: true })); await ok(piu.post(`/api/incidents/${SERIOUS}/sign`, { decision: 'sign' })); await ok(pdmc.post(`/api/incidents/${SERIOUS}/sign`, { decision: 'sign' }));
  const i = (await get(SERIOUS)).incident; assert.equal(i.status, 'closed'); assert.ok(i.tufidc_signed_at && i.kfw_notified_at);
});

await check('sewer death: compensation is followed until paid; a spill has no time limit', async () => {
  const c = (await report(contractor, { type: 'death', severity: 'serious', sewer_death: true })).code, x = await get(c); assert.equal(x.incident.severity, 'death'); assert.equal(x.incident.sewer_death, true);
  await ok(piu.post(`/api/incidents/${c}/investigate`, { compensation_amount: 1000 })); assert.ok((await tasks(piu)).some((t) => /Compensation/.test(t.title)));
  await ok(piu.post(`/api/incidents/${c}/investigate`, { compensation_amount: 1000, compensation_paid_on: addDays(indiaDate(), 2) }), 400); await ok(piu.post(`/api/incidents/${c}/investigate`, { compensation_amount: 1000, compensation_paid_on: indiaDate() })); assert.ok(!(await tasks(piu)).some((t) => /Compensation/.test(t.title)));
  await report(contractor, { type: 'spill', person_type: 'none', severity: 'none', spill_cleaned_at: ago(1) });
  assert.match((await ok(viewer.get(`/api/stretches/${A}/safety`))).indicators['W-08'].join(' '), /Sewage spills: 1, cleaned up: 1 \(SS-60: limit not set\)/);
});

const SECRET = 'Zebracorn', others: [string, Who][] = [['contractor', contractor], ['aee', aee], ['dee', dee], ['commissioner', com], ['pmu', pmu], ['viewer', viewer], ['system admin', admin], ['state admin', state], ['safety officer', officer]];
await check('restricted case: closed from the first save, for everybody but the PIU and the PDMC login', async () => {
  const pic = await file(contractor), old = await file(aee);
  const before = (await ok(viewer.get(`/api/stretches/${A}/safety`))).indicators;
  await ok(contractor.post('/api/incidents', body({ type: 'harassment', severity: 'none', photos: [old] })), 400); // only one's own, new files
  const r = await report(contractor, { type: 'harassment', severity: 'none', description: `${SECRET} was harassed at the camp`, immediate_action: 'Moved to another camp', photos: [pic] });
  const RC = r.code as string; assert.equal(RC, 'RC-0001'); assert.equal(r.opens, false);
  for (const [name, w] of others) {
    await ok(w.get(`/api/incidents/${RC}`), 404); await ok(w.get(`/api/files/${pic.id}`), 404); // not by an exact link either
    for (const [path, b] of [['decide', { decision: 'confirm' }], ['investigate', {}], ['sign', { decision: 'sign' }], ['kfw', { at: ago(0) }], ['action', { finding: 'something' }]] as const) await ok(w.post(`/api/incidents/${RC}/${path}`, b), 404);
    const l = await ok(w.get('/api/incidents')); assert.ok(!l.incidents.some((i: { code: string }) => i.code === RC), name); assert.deepEqual(l.received.map((x: { code: string }) => x.code), name === 'contractor' ? [RC] : [], name);
    for (const url of <string[]>['/api/my-tasks', '/api/incidents', '/api/dashboard', '/api/issues?limit=500', '/api/actions', '/api/admin/audit', '/api/admin/audit?what=restricted', `/api/search/db?q=${SECRET}`, `/api/search/db?q=${RC}`, `/api/stretches/${A}`, `/api/stretches/${A}/history`, `/api/stretches/${A}/safety`, '/api/safety']) {
      const t: string = (await w.get(url)).body; assert.ok(!t.includes(SECRET) && !t.includes(pic.id) && !/restricted_case|harass/i.test(t), `${name} ${url}`); if (!(name === 'contractor' && url === '/api/incidents')) assert.ok(!t.includes(RC), `${name} ${url} names the case`);
    }
  }
  assert.deepEqual((await ok(viewer.get(`/api/stretches/${A}/safety`))).indicators, before); // not counted either
  // a role made by an admin from another role does not open it, whatever is ticked
  await db.query("INSERT INTO roles (ulb_id, key, label, base_role, builtin, active, sort) VALUES (1,'r_all','All',$1,false,true,200)", ['commissioner']);
  for (const a of ['incident.investigate', 'incident.signoff', 'incident.confirm']) await db.query("INSERT INTO role_permissions (ulb_id, role_key, action, allowed) VALUES (1,'r_all',$1,true)", [a]);
  await ok((await user('commissioner', { key: 'r_all' })).get(`/api/incidents/${RC}`), 404);
  const piuTask = (await tasks(piu)).find((t) => t.title.includes(RC))!; assert.equal(piuTask.detail, 'Restricted case');
  // the two who may: every opening is logged, files too
  const d = await get(RC); assert.match(d.incident.description, new RegExp(SECRET)); assert.equal(d.incident.status, 'confirmed');
  const f = await pdmc.get(`/api/files/${pic.id}`); assert.equal(f.statusCode, 200); assert.equal(f.headers['cache-control'], 'no-store');
  await get(RC, pdmc); const ev = (await get(RC)).events.filter((e: { kind: string }) => e.kind === 'opened'); assert.equal(ev.length, 4); assert.ok(ev.some((e: { note: string }) => e.note.startsWith('File')));
  // audit lines carry the number only
  const lines = await db.query<{ detail: object }>("SELECT detail FROM audit_log WHERE action LIKE 'restricted%'"); assert.equal(lines.length, 4); assert.ok(lines.every((l) => Object.keys(l.detail).join() === 'code'));
  // investigated inside the case, then both sign-offs
  await ok(piu.post(`/api/incidents/${RC}/action`, { finding: 'Something visible' }), 400);
  const doc = await file(piu, 'document'); await ok(piu.post(`/api/incidents/${RC}/investigate`, { root_cause: 'No separate camp', case_actions: 'Separate camp from Monday', files: [doc], complete: true })); await ok(com.get(`/api/files/${doc.id}`), 404);
  await ok(piu.post(`/api/incidents/${RC}/sign`, { decision: 'sign' })); await ok(pdmc.post(`/api/incidents/${RC}/sign`, { decision: 'sign' })); assert.equal((await get(RC)).incident.status, 'closed');
  assert.match((await report(contractor)).code, /^INC-0006$/); // its number leaves no gap in the others
});

await check('another ULB sees nothing', async () => {
  const k = await ok(state.post('/api/admin/ulbs', { code: 'KMC', name: 'Khammam Municipal Corporation', admin: { name: 'KMC Admin', email: 'admin@kmc.test', password: 'kmc-admin-pass1' } }));
  const p = await user('piu_officer', { ulb: k.id }); assert.deepEqual((await ok(p.get('/api/incidents'))).incidents, []); for (const c of ['RC-0001', 'INC-0001']) await ok(p.get(`/api/incidents/${c}`), 404);
  assert.deepEqual((await ok(p.get('/api/safety'))).fronts, []);
});

console.log(`\n${passed} checks passed`);
await app.close();
await db.close();
process.exit(0);
