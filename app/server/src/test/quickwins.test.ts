/**
 * Quick wins from the UCF compliance design: evidence checks on reports (photo within 500 m of the stretch, taken in
 * the period, not a duplicate), how long the oldest report has waited at each step, the verified-compliances list,
 * and the CSV downloads.
 * Run:  npm run test:quickwins -w server
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'wgl-test-quick-'));
const { buildApp } = await import('../app.ts');
const { migrate, openDb } = await import('../db.ts');
const { seedAccounts } = await import('../auth.ts');
const { DATA_DIR } = await import('../config.ts');
const { indiaDate, reformPeriods, periodRange } = await import('shared');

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
const viewer = await signIn('viewer@gwmc.local');
const JPEG = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, n)]).toString('base64');
const photo = async (n: number, gps: { lat: number; lon: number } | null, taken: string) =>
  ({ id: (await piu.post('/api/files', { kind: 'photo', name: `p${n}.jpg`, mime: 'image/jpeg', data: JPEG(n), gps, taken_at: `${taken}T10:00:00.000Z` })).json().id as string, name: `p${n}.jpg`, kind: 'photo' as const });
const today = indiaDate();
type Ck = { check: string; ok: boolean; text: string };

const CODE = (await aee.post('/api/site/stretches', { name: 'Evidence lane', dpr_pipes: full.stretches[0].pipes.map((p: unknown[]) => p[0]) })).json().code as string;
const geom = ((await insp.get(`/api/stretches/${CODE}`)).json() as { stretch: { geom: { coordinates: number[][][] | number[][] } } }).stretch.geom;
const pt = (Array.isArray(geom.coordinates[0][0]) ? (geom.coordinates as number[][][])[0][0] : (geom.coordinates as number[][])[0]) as number[];
const near = { lon: pt[0], lat: pt[1] };
const far = { lon: pt[0], lat: pt[1] + 0.02 }; // about 2.2 km north
await insp.post(`/api/stretches/${CODE}/work-stage`, { to: 1 });
const due = ((await piu.get(`/api/stretches/${CODE}/work`)).json() as { due: { id: number; code: string }[] }).due;

let wid = 0;
await check('work report: photo far from the stretch, without a location, or reused, is flagged; a good photo passes', async () => {
  const good = await photo(1, near, today);
  const away = await photo(2, far, today);
  const nogps = await photo(3, null, today);
  const r = await piu.post(`/api/stretches/${CODE}/work/${due[0].id}/report`, { result: 'pass', note: 'ok', files: [good, away, nogps] });
  assert.equal(r.statusCode, 200, r.body);
  wid = r.json().id;
  const w = (await piu.get(`/api/stretches/${CODE}/work`)).json() as { due: { id: number; report: { checks: Ck[]; flags: number } | null }[] };
  const ck = w.due.find((d) => d.id === due[0].id)!.report!.checks;
  assert.ok(ck.some((c) => c.check === 'gps' && c.ok));
  assert.ok(ck.some((c) => c.check === 'gps' && !c.ok && /km from the stretch/.test(c.text)));
  assert.ok(ck.some((c) => c.check === 'gps' && !c.ok && /No location/.test(c.text)));
  // the same photo again on another indicator: duplicate, on both reports
  const again = { id: (await piu.post('/api/files', { kind: 'photo', name: 'copy.jpg', mime: 'image/jpeg', data: JPEG(1), gps: near, taken_at: `${today}T10:00:00.000Z` })).json().id as string, name: 'copy.jpg', kind: 'photo' };
  const r2 = await piu.post(`/api/stretches/${CODE}/work/${due[1].id}/report`, { result: 'pass', note: 'ok', files: [again] });
  assert.equal(r2.statusCode, 200, r2.body);
  const list = (await pmu.get('/api/work-reports?mine=1')).json() as { reports: { id: number; checks: Ck[]; flags: number }[] };
  const second = list.reports.find((x) => x.id === r2.json().id)!;
  assert.ok(second.checks.some((c) => c.check === 'duplicate' && !c.ok));
  assert.equal(list.reports.find((x) => x.id === wid)!.flags, 3); // far, no location, duplicate
});

await check('project report: a photo taken outside the reporting period is flagged; one inside passes', async () => {
  const q = reformPeriods('quarterly', today)[1];
  const range = periodRange(q.key)!;
  const inside = await photo(10, null, range.from);
  const outside = await photo(11, null, '2020-01-15');
  const r = await piu.post('/api/reforms/indicators/R02-S1/report', { period: q.key, result: 'pass', note: 'posts filled', files: [inside, outside] });
  assert.equal(r.statusCode, 200, r.body);
  const s = (await piu.get('/api/reforms')).json() as { reforms: { indicators: { code: string; periods: { key: string; report: { checks: Ck[]; flags: number } | null }[] }[] }[] };
  const rep = s.reforms.flatMap((x) => x.indicators).find((i) => i.code === 'R02-S1')!.periods.find((p) => p.key === q.key)!.report!;
  assert.ok(rep.checks.some((c) => c.check === 'time' && c.ok));
  assert.ok(rep.checks.some((c) => c.check === 'time' && !c.ok && /outside the period/.test(c.text)));
  assert.equal(rep.flags, 1);
});

await check('pipeline: reports waiting at each step, with the oldest wait in days', async () => {
  const p = (await piu.get('/api/reforms/pipeline')).json() as { project: Record<string, { n: number; oldest_days: number | null }>; work: Record<string, { n: number; oldest_days: number | null }> };
  assert.equal(p.project.submitted.n, 1);
  assert.equal(p.project.submitted.oldest_days, 0);
  assert.equal(p.work.submitted.n, 2);
  await db.query(`UPDATE work_steps SET at = now() - interval '9 days' WHERE report_id = $1`, [wid]);
  const p2 = (await piu.get('/api/reforms/pipeline')).json() as typeof p;
  assert.equal(p2.work.submitted.oldest_days, 9);
  assert.equal(p2.project.checked.n, 0);
});

await check('verified compliances: only reports with the final approval, with who signed off and days to verify', async () => {
  await pmu.post(`/api/work-reports/${wid}/decide`, { decision: 'forward' });
  await pdmc.post(`/api/work-reports/${wid}/decide`, { decision: 'forward' });
  assert.equal(((await piu.get('/api/reforms/verified')).json() as { totals: { verified: number } }).totals.verified, 0);
  await comm.post(`/api/work-reports/${wid}/decide`, { decision: 'forward' });
  const v = (await piu.get('/api/reforms/verified')).json() as { totals: Record<string, number | null>; reports: { kind: string; code: string; place: string; result_label: string; reviewed_by: string; evidence: number }[] };
  assert.equal(v.totals.verified, 1);
  assert.equal(v.totals.complied, 1);
  assert.equal(v.reports[0].kind, 'work');
  assert.equal(v.reports[0].place, CODE);
  assert.equal(v.reports[0].result_label, 'Complied');
  assert.ok(v.reports[0].reviewed_by);
  assert.equal(v.reports[0].evidence, 3);
  assert.equal(((await piu.get('/api/reforms/verified?kind=project')).json() as { reports: unknown[] }).reports.length, 0);
});

await check('CSV downloads open in Excel: scorecard, indicators, actions, verified; not for users outside the reform team', async () => {
  for (const [url, head] of [['reform-scorecard', 'Reform code,Reform,Complied,Partially complied,Not complied,Not applicable,Not reported'], ['indicator-compliance', 'Reform code,Reform,Indicator code'], ['corrective-actions', 'ID,Reform code'], ['verified-compliances', 'Reported for,Reform code']]) {
    const r = await piu.get(`/api/reports/${url}.csv`);
    assert.equal(r.statusCode, 200, url);
    assert.match(String(r.headers['content-type']), /text\/csv/);
    assert.match(String(r.headers['content-disposition']), /attachment; filename=".+\.csv"/);
    assert.ok(r.body.replace(/^﻿/, '').startsWith(head), url);
  }
  const sc = (await piu.get('/api/reports/reform-scorecard.csv')).body.replace(/^﻿/, '').split('\r\n');
  assert.equal(sc.filter(Boolean).length, 14); // header + 12 reforms + the total row
  assert.equal((await viewer.get('/api/reports/reform-scorecard.csv')).statusCode, 403);
});

console.log(`quickwins: ${passed} checks passed`);
await app.close();
await db.close();
