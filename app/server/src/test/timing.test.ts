/**
 * When each part of a combined indicator is asked: the project's phases, once and yearly parts, months; "Not due yet";
 * work indicators reported every month on open stretches (W-02, W-03) or once a month for the whole project (W-04, W-05, W-11);
 * parts that must pass.
 * Run:  npm run test:timing -w server
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'wgl-test-timing-workind-'));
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


const { addDays, suggestResult, partDue, indiaDate, reformPeriods, periodRange } = await import('shared');
type Part = { no: number; stages: number[]; effect: string; to_confirm: boolean };
type Per = { key: string; code: string; period: string; label: string; status: string; ask: Part[]; can_report: boolean; report: { id: number; result: string; suggested: string | null; parts: { no: number; answer: string | null; counts: boolean; pass_mark: string }[] } | null };
type PI = { code: string; show: string; was: string; name: string; status: string; head_key: string; periods: Per[] };
type WI = { id: number; code: string; show: string; was: string; stage_no: number; parts: Part[]; can_report: boolean; report: Per['report'] };
const today = indiaDate(), month = `${today.slice(0, 7)}-01`;
const proj = async (who = piu) => ((await who.get('/api/reforms')).json() as { reforms: { indicators: PI[] }[] }).reforms.flatMap((r) => r.indicators);
const pi = async (code: string, who = piu) => (await proj(who)).find((i) => i.code === code)!;
const report = async (code: string, body: Record<string, unknown>) => piu.post(`/api/reforms/indicators/${code}/report`, { files: [await doc()], ...body });
const yes = (parts: Part[], but: Record<number, unknown> = {}) => parts.map((p) => ({ no: p.no, answer: 'yes', ...(but[p.no] as object ?? {}) }));
const setDay = (d: string | null) => db.query(`UPDATE ulbs SET settings = CASE WHEN $1::text IS NULL THEN settings - 'combined_from' ELSE settings || jsonb_build_object('combined_from', $1::text) END WHERE id = 1`, [d]);
const M = reformPeriods('monthly', today)[0].key, QT = reformPeriods('quarterly', today);
const CODE = (await aee.post('/api/site/stretches', { name: 'Combined list lane', dpr_pipes: full.stretches[0].pipes.map((p: unknown[]) => p[0]) })).json().code as string;
const work = async (who = piu) => (await who.get(`/api/stretches/${CODE}/work`)).json() as { due: WI[] };


type Mo = { key: string; label: string; status: string; can_report: boolean; ask: Part[]; report: { id: number; status: string } | null };
type Row = WI & { status: string; months: Mo[] | null; history: { id: number }[] };
const due = async () => ((await (await piu.get(`/api/stretches/${CODE}/work`)).json()) as { due: Row[]; earlier: Row[] });
const row = async (show: string) => (await due()).due.find((d) => d.show === show);
const stageTo = async (to: number) => { const r = await piu.post(`/api/stretches/${CODE}/work-stage`, { to }); assert.equal(r.statusCode, 200, r.body); };
const dates = (works_start: string | null, commissioned: string | null) => pmu.post('/api/masters/project-dates', { works_start, commissioned });
const wrep = async (id: number, body: Record<string, unknown>) => piu.post(`/api/stretches/${CODE}/work/${id}/report`, { files: [await doc()], ...body });
const months = reformPeriods('monthly', today).map((p) => p.key), nos = (p: { ask: Part[] }) => p.ask.map((x) => x.no);
const first = periodRange(months[11])!.from; // the change-over in these tests: 11 months ago

await check('the rule: phases, once, yearly, months', async () => {
  const p = (phase: string, every = '', ms: number[] = []) => ({ no: 1, phase, every, months: ms }) as never;
  const d = { works_start: '2026-05-10', commissioned: '2027-08-20' }, none = { works_start: null, commissioned: null };
  const is = (x: never, period: string, dt: { works_start: string | null; commissioned: string | null } = d, met: { no: number; period: string }[] = []) => partDue(x, period, dt, met, '2028-12-31');
  assert.equal(is(p(''), '2026-04', none), true);
  assert.equal(is(p('before_works'), '2026-Q1'), true); // works began during the quarter: the gate is still answered in it
  assert.equal(is(p('before_works'), '2026-Q2'), false);
  assert.equal(is(p('works'), '2026-04'), false); assert.equal(is(p('works'), '2026-05'), true); assert.equal(is(p('works'), '2026-05', none), false);
  assert.equal(is(p('before_commissioning'), '2027-08'), true); assert.equal(is(p('before_commissioning'), '2027-09'), false);
  assert.equal(is(p('commissioned'), '2027-07'), false); assert.equal(is(p('commissioned'), '2027-08'), true); assert.equal(is(p('commissioned'), '2027-08', none), false);
  assert.equal(is(p('year_after'), '2028-07'), false); assert.equal(is(p('year_after'), '2028-08'), true);
  const met = [{ no: 1, period: '2026-Q1' }];
  assert.equal(is(p('', 'once'), '2026-Q2', d, met), false); assert.equal(is(p('', 'once'), '2026-Q1', d, met), true); // its own period stays
  assert.equal(is(p('', 'yearly'), '2026-Q4', d, met), false); // Jan-Mar is the same financial year
  assert.equal(is(p('', 'yearly'), '2027-Q1', d, met), true);
  assert.equal(is(p('', '', [6]), '2026-06'), true); assert.equal(is(p('', '', [6]), '2026-07'), false); assert.equal(is(p('', '', [6]), '2026-Q1'), true); assert.equal(is(p('', '', [1]), '2026-Q4'), true); assert.equal(is(p('', '', [12]), '2026-Q4'), false);
});

await check('a part that must pass makes the suggestion Not complied', async () => {
  const s = (...a: [string, boolean][]) => suggestResult(a.map(([answer, must]) => ({ counts: true, answer: answer as 'yes', must })));
  assert.equal(s(['yes', true], ['no', false]), 'partial'); assert.equal(s(['yes', false], ['no', true]), 'fail'); assert.equal(s(['yes', true], ['na', true]), 'pass');
  assert.equal(suggestResult([{ counts: false, answer: 'no', must: true }, { counts: true, answer: 'yes' }]), 'pass'); // not counted, so it cannot fail it
});

await check('before the change-over nothing is asked by time, month or phase', async () => {
  const all = await proj();
  assert.equal(all.length, 12);
  assert.ok(all.every((i) => i.periods.every((p) => p.status === 'not_reported')));
  assert.ok((await due()).due.every((d) => d.months === null));
});

await check('project dates: kept by those who keep the masters; real, in order, not in the future; works start is read from the stretches until entered', async () => {
  assert.equal((await piu.post('/api/masters/project-dates', { works_start: today, commissioned: null })).statusCode, 403);
  assert.equal((await dates(addDays(today, 1), null)).statusCode, 400);
  assert.equal((await dates('2026-02-31', null)).statusCode, 400);
  assert.equal((await dates(today, addDays(today, -1))).statusCode, 400);
  const get = async () => (await pmu.get('/api/masters/combined')).json();
  assert.deepEqual((await get()).dates, { works_start: null, commissioned: null });
  await stageTo(1);
  assert.deepEqual([(await get()).dates.works_start, (await get()).dates_set.works_start], [today, null]);
  assert.equal((await dates(first, null)).statusCode, 200);
  assert.equal((await get()).dates.works_start, first);
});

await setDay(first);
await check('before commissioning: P-09, P-10, P-11 are not due and cannot be reported; they are not "not reported" on the scorecard', async () => {
  for (const [code, show] of [['R11-S3', 'P-09'], ['R11-S2', 'P-10'], ['R08-S2', 'P-11']]) {
    const i = await pi(code);
    assert.deepEqual([i.show, i.status, i.periods.some((p) => p.can_report)], [show, 'not_due', false]);
  }
  const r = await report('R11-S3', { period: months[0], result: 'pass' });
  assert.equal(r.statusCode, 409); assert.match(r.body, /Nothing is due/);
  const sc = (await pmu.get('/api/reforms/scorecard')).json() as { reforms: { indicators: { show: string; tally: { not_reported: number } }[] }[] };
  const t = Object.fromEntries(sc.reforms.flatMap((x) => x.indicators).map((i) => [i.show, i.tally.not_reported]));
  assert.deepEqual([t['P-09'], t['P-10'], t['P-11'], t['P-06']], [0, 0, 0, 1]);
  const rf = (await piu.get('/api/reforms')).json().reforms.find((x: { code: string }) => x.code === 'R08');
  assert.deepEqual([rf.counts.not_due, rf.counts.not_reported], [1, 0]);
});

await check('P-04: the manual before works; its review once a year; the rest each quarter', async () => {
  const byParts = (await pi('R02-S1')).periods.filter((p) => p.ask.length);
  assert.ok(byParts.length >= 3);
  assert.deepEqual(nos(byParts[0]), [2, 3, 4, 5]);
  const r = await report('R02-S1', { period: byParts[0].key, result: 'pass', parts: yes(byParts[0].ask) });
  assert.equal(r.statusCode, 200, r.body);
  const fy = (k: string) => k.slice(0, 4), after = (await pi('R02-S1')).periods.filter((p) => p.ask.length);
  for (const p of after.slice(1)) assert.equal(nos(p).includes(2), fy(p.key) !== fy(byParts[0].key), p.key);
  assert.deepEqual(nos(after[0]), [2, 3, 4, 5]); // its own report keeps its parts
});

await check('P-08 before commissioning: only the notification, until it is met; then nothing until commissioning', async () => {
  let p = (await pi('R05-S2')).periods.filter((x) => x.code === 'R05-S2' && x.ask.length);
  assert.ok(p.every((x) => nos(x).join() === '1'));
  assert.equal((await report('R05-S2', { period: p[0].key, result: 'fail', note: 'Not notified yet', parts: [{ no: 1, answer: 'no' }] })).statusCode, 200);
  assert.deepEqual(nos((await pi('R05-S2')).periods[1]), [1]); // not met: still asked
  assert.equal((await report('R05-S2', { period: p[1].key, result: 'pass', parts: [{ no: 1, answer: 'yes' }] })).statusCode, 200);
  p = (await pi('R05-S2')).periods;
  assert.equal(p[2].status, 'not_due');
});

await check('after commissioning: P-09 asks the performance test until met, then the monthly parts; P-08 asks billing; P-10 its review a year later', async () => {
  const c = periodRange(months[2])!.from;
  assert.equal((await dates(first, c)).statusCode, 200);
  let p = (await pi('R11-S3')).periods;
  assert.deepEqual([nos(p[0]), nos(p[2]), p[3].status], [[1, 2, 3, 4, 5], [1, 2, 3, 4, 5], 'not_due']);
  assert.equal((await report('R11-S3', { period: months[2], result: 'pass', parts: yes(p[2].ask) })).statusCode, 200);
  p = (await pi('R11-S3')).periods;
  assert.deepEqual(nos(p[0]), [2, 3, 4, 5]);
  assert.deepEqual(nos((await pi('R11-S2')).periods[0]), [1, 2, 3, 4, 5]);
  assert.ok((await pi('R05-S2')).periods.some((x) => nos(x).includes(2)));
  assert.equal((await dates(first, null)).statusCode, 200);
});

await check('W-04, W-05 and W-11 are one monthly report for the whole project, from the change-over on; W-11 only June to September', async () => {
  const all = await proj();
  assert.deepEqual(all.filter((i) => i.show.startsWith('W')).map((i) => i.show).sort(), ['W-04', 'W-05', 'W-11']);
  const w5 = all.find((i) => i.show === 'W-05')!;
  assert.equal(w5.periods.length, 12);
  await setDay(periodRange(months[1])!.from);
  assert.equal((await pi(w5.code)).periods.length, 2); // months before were reported on the stretches
  await setDay(first);
  assert.ok(!(await due()).due.some((d) => ['W-04', 'W-05', 'W-11'].includes(d.show)));
  for (const p of all.find((i) => i.show === 'W-11')!.periods) assert.deepEqual(nos(p), { '06': [1, 2], '07': [2], '08': [2], '09': [2] }[p.key.slice(5)] ?? [], p.key);
  const ask = w5.periods[0].ask;
  assert.deepEqual(ask.map((p) => p.no), [1, 2, 3, 4]);
  // one death: not "partially complied"
  let r = await report(w5.code, { period: months[0], result: 'partial', note: '', parts: yes(ask, { 1: { achieved: 1 } }) });
  assert.equal(r.statusCode, 400);
  r = await report(w5.code, { period: months[0], result: 'fail', note: 'One death', parts: yes(ask, { 1: { achieved: 1 } }) });
  assert.equal(r.statusCode, 200, r.body);
  const rep = (await pi(w5.code, pmu)).periods[0].report!;
  assert.equal(rep.suggested, 'fail');
  for (const who of [pmu, pdmc, comm]) assert.equal((await who.post(`/api/reforms/reports/${rep.id}/decide`, { decision: 'forward' })).statusCode, 200);
  const a = (await pmu.get('/api/actions')).json().actions.find((x: { indicator: string }) => x.indicator === 'W-05');
  assert.equal(a.reform, 'R06');
  const v = (await pmu.get('/api/reforms/verified')).json().reports.find((x: { show: string }) => x.show === 'W-05');
  assert.deepEqual([v.kind, v.reform, v.place], ['project', 'R06', months[0]]);
  const m = (await pmu.get(`/api/work-monthly?month=${months[0]}`)).json().indicators.find((x: { show: string }) => x.show === 'W-05');
  assert.deepEqual([m.whole, m.reports, m.month_result], [true, 1, 'fail']);
});

await check('W-02 and W-03 every month while work is open, by the parts of the stage; none before digging or once finished', async () => {
  let w2 = (await row('W-02'))!;
  assert.deepEqual([w2.months![0].key, w2.months![0].status, nos(w2.months![0])], [months[0], 'not_reported', [1, 2, 3]]);
  assert.equal(w2.months!.length, 1); // the stretch opened today, so last month is not asked
  assert.equal(await row('W-03'), undefined); // the trench is not open yet
  await stageTo(2);
  const w3 = (await row('W-03'))!;
  assert.deepEqual(nos(w3.months![0]), [1, 2, 3, 4, 5, 6, 7]);
  let r = await wrep(w3.id, { result: 'pass', parts: yes(w3.months![0].ask, { 1: { answer: 'no' } }) });
  assert.equal(r.statusCode, 400); assert.match(r.body, /Not complied/);
  r = await wrep(w3.id, { result: 'fail', note: 'No shoring', parts: yes(w3.months![0].ask, { 1: { answer: 'no' } }) });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal((await wrep(w3.id, { result: 'na', note: 'again', parts: yes(w3.months![0].ask) })).statusCode, 409); // once a month
  // the stretch moves on in the same month: no second report, whichever stage row it falls under
  await stageTo(3); await stageTo(4);
  assert.equal((await row('W-03'))!.months![0].status, 'submitted');
  w2 = (await row('W-02'))!; // stage 4 is between its first and last stage
  assert.deepEqual(nos(w2.months![0]), [1, 2]);
  assert.equal((await wrep(w2.id, { period: months[3], result: 'pass', parts: yes(w2.months![0].ask) })).statusCode, 400); // an old month
  const s = (await pmu.get('/api/work-summary')).json().indicators as { show: string; monthly: boolean; due: number; to_report: number; submitted: number }[];
  assert.deepEqual(s.filter((x) => x.show === 'W-03').map((x) => [x.monthly, x.due, x.to_report, x.submitted]), [[true, 1, 0, 1]]);
  assert.deepEqual(s.filter((x) => x.show === 'W-02').map((x) => [x.due, x.to_report]), [[1, 1]]);
});

await check('last month can still be reported, and a returned month is put right even after the work is finished', async () => {
  await db.query(`UPDATE stage_moves SET on_date = $1::date WHERE stretch_code = $2`, [first, CODE]);
  type T = { title: string; detail: string };
  const mineOf = async () => ((await (await piu.get('/api/my-tasks')).json()) as { tasks: T[] }).tasks;
  const forW2 = (t: T) => /^Report W-02 .*: 1 work stretch$/.test(t.title) && t.detail.startsWith(CODE);
  let ts = await mineOf();
  assert.ok(ts.some(forW2)); // the PIU is reminded of the month that ended
  assert.ok(ts.some((t) => /^Report: W-05 /.test(t.title)));
  assert.ok(!ts.some((t) => /^Report: P-(09|10|11) /.test(t.title)));
  const w2 = (await row('W-02'))!;
  assert.deepEqual(w2.months!.map((m) => m.key), [months[0], months[1]]);
  const r = await wrep(w2.id, { period: months[1], result: 'pass', parts: yes(w2.months![1].ask) });
  assert.equal(r.statusCode, 200, r.body);
  const id = r.json().id as number;
  ts = await mineOf();
  assert.ok(!ts.some(forW2));
  const list = (await pmu.get('/api/work-reports?mine=1')).json().reports as { id: number; show: string; period: string }[];
  assert.equal(list.find((x) => x.id === id)!.period, months[1]);
  assert.equal((await pmu.post(`/api/work-reports/${id}/decide`, { decision: 'return', note: 'Photo unclear' })).statusCode, 200);
  await stageTo(7);
  assert.equal(await row('W-02'), undefined);
  const e = (await due()).earlier.find((x) => x.show === 'W-02')!;
  assert.deepEqual([e.status, e.can_report, nos(e.months![0])], ['returned', true, [1, 2]]);
  assert.equal((await wrep(e.id, { period: months[0], result: 'pass', parts: yes(e.months![0].ask) })).statusCode, 400);
  assert.equal((await wrep(e.id, { period: months[1], result: 'pass', parts: yes(e.months![0].ask) })).statusCode, 200);
  const tasks = (await piu.get('/api/my-tasks')).json().tasks as { title: string }[];
  assert.ok(!tasks.some((t) => /Report again: \d+ work-indicator/.test(t.title)));
});

await check('a stretch report made before the change-over and returned after it can still be put right', async () => {
  await setDay(null);
  await stageTo(6);
  const old = (await due()).due.filter((d) => ['R06-S3', 'R06-S1'].includes(d.code));
  assert.equal(old.length, 2);
  for (const d of old) {
    // W-03 has a monthly report in the chain on another stage row; this one is the earlier way
    const r = await wrep(d.id, { result: 'pass' });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal((await pmu.post(`/api/work-reports/${r.json().id}/decide`, { decision: 'return', note: 'Add the date' })).statusCode, 200);
  }
  await setDay(first);
  const x = await due(), w4 = x.earlier.find((d) => d.show === 'W-04')!, w3 = x.due.find((d) => d.show === 'W-03')!;
  assert.deepEqual([w4.status, w4.can_report], ['returned', true]);
  assert.equal((await wrep(w4.id, { result: 'pass' })).statusCode, 200);
  assert.equal((await wrep(w4.id, { result: 'pass' })).statusCode, 409); // now for the whole project
  const back = w3.months!.find((m) => m.status === 'returned')!;
  assert.match(back.label, /^Stage 6 check$/);
  assert.equal((await wrep(w3.id, { period: back.key, result: 'pass' })).statusCode, 200);
});

await check('masters: timing, months, must pass and how often are changed there', async () => {
  const get = async (c: string) => (await pmu.get('/api/masters/draft11')).json().indicators.find((i: { code: string }) => i.code === c);
  const p = (await get('P-06')).parts[0];
  assert.deepEqual([p.phase, p.every, p.months, p.must], ['', '', [], false]);
  assert.equal((await pmu.post('/api/masters/draft11/parts', { ...p, phase: 'commissioned', every: 'once', months: [7, 6, 6], must: true })).statusCode, 200);
  const { phase: _a, every: _b, months: _c, must: _d, ...rest } = p;
  assert.equal((await pmu.post('/api/masters/draft11/parts', rest)).statusCode, 200); // left alone when not sent
  const n = (await get('P-06')).parts[0];
  assert.deepEqual([n.phase, n.every, n.months, n.must], ['commissioned', 'once', [6, 7], true]);
  assert.equal((await pmu.post('/api/masters/draft11/parts', { ...p, phase: 'someday' })).statusCode, 400);
  assert.equal((await piu.post('/api/masters/draft11/cycle', { code: 'W-07', cycle: 'monthly' })).statusCode, 403);
  assert.equal((await pmu.post('/api/masters/draft11/cycle', { code: 'P-07', cycle: 'monthly' })).statusCode, 400);
  assert.equal((await pmu.post('/api/masters/draft11/cycle', { code: 'W-05', cycle: '' })).statusCode, 200);
  assert.ok((await due()).due.some((d) => d.show === 'W-05'));
  assert.equal((await get('W-03')).cycle, 'monthly');
});

console.log(`\n${passed} checks passed`);
await app.close();
await db.close();
process.exit(0);
