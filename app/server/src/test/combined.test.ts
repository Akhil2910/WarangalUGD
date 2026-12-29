/**
 * The combined indicators: nothing changes before the change-over day; then codes and names of the combined list, reports
 * by parts with a suggested result, R05-S1 folded into P-08, the two gates of P-03, stage parts, the monthly summary.
 * Run:  npm run test:combined -w server
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'wgl-test-comb-workind-'));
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


const { judgePart, suggestResult, partsAsked, periodByParts, indiaDate, reformPeriods, periodRange } = await import('shared');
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

await check('the rules: numbers against pass marks, the suggested result, which periods go by parts', async () => {
  const p = (pass_type: string, threshold = '') => ({ pass_type, threshold });
  assert.equal(judgePart(p('At least', '90%'), 9, 10), 'yes');
  assert.equal(judgePart(p('At least', '90%'), 89, 100), 'no');
  assert.equal(judgePart(p('At most', '10%'), 1, 10), 'yes');
  assert.equal(judgePart(p('At most', '10%'), 2, 10), 'no');
  assert.equal(judgePart(p('All', '100%'), 9, 10), 'no');
  assert.equal(judgePart(p('All', '100%'), 0, 0), 'na');
  assert.equal(judgePart(p('None', '0'), 0, null), 'yes');
  assert.equal(judgePart(p('None', '0'), 1, null), 'no');
  assert.equal(judgePart(p('Yes'), 1, 1), null);
  assert.equal(judgePart(p('At least'), 1, 1), null); // no mark to compare with
  const s = (...a: ('yes' | 'no' | 'na' | null)[]) => suggestResult(a.map((answer) => ({ counts: true, answer })));
  assert.equal(s('yes', 'na'), 'pass'); assert.equal(s('yes', 'no'), 'partial'); assert.equal(s('no', 'na'), 'fail'); assert.equal(s('na', 'na'), 'na'); assert.equal(s('yes', null), null);
  assert.equal(suggestResult([{ counts: false, answer: 'no' }, { counts: true, answer: 'yes' }]), 'pass');
  assert.equal(periodByParts('2026-Q3', '2026-12-01', '2026-12-29'), false); // began in October
  assert.equal(periodByParts('2026-12', '2026-12-01', '2026-12-29'), true);
  assert.equal(periodByParts('2027-01', '2027-01-01', '2026-12-29'), false); // not reached
  assert.equal(periodByParts('', '2026-12-01', '2026-12-29'), true);
});

await check('before the day: codes, names and reports as they were', async () => {
  const all = await proj();
  assert.equal(all.length, 12);
  assert.ok(all.every((i) => i.show === i.code && i.was === '' && i.periods.every((p) => !p.ask.length)));
  assert.ok((await work()).due.every((d) => d.show === d.code && !d.parts.length));
  for (const code of ['R05-S1', 'R11-S1']) { const r = await report(code, { result: 'pass' }); assert.equal(r.statusCode, 200, r.body); }
  const id = (await pi('R05-S1')).periods[0].report!.id;
  assert.equal((await pmu.post(`/api/reforms/reports/${id}/decide`, { decision: 'return', note: 'Add the notification' })).statusCode, 200);
});

await check('the day: set by those who keep the masters, the first of this month or a later one', async () => {
  assert.equal((await piu.post('/api/masters/combined', { from: month })).statusCode, 403);
  assert.equal((await pmu.post('/api/masters/combined', { from: `${today.slice(0, 7)}-15` })).statusCode, 400);
  assert.equal((await pmu.post('/api/masters/combined', { from: '2020-01-01' })).statusCode, 400);
  const next = `${Number(today.slice(0, 4)) + 1}-01-01`;
  assert.equal((await pmu.post('/api/masters/combined', { from: next })).statusCode, 200);
  assert.equal((await pi('R02-S1')).show, 'R02-S1'); // set, but not reached
  assert.equal((await pmu.post('/api/masters/combined', { from: null })).statusCode, 200);
  assert.equal((await pmu.post('/api/masters/combined', { from: month })).statusCode, 200);
  const c = (await pmu.get('/api/masters/combined')).json();
  assert.deepEqual([c.from, c.on, c.started, c.can_edit], [month, true, false, true]);
});

await check('from the day: 11 project indicators and the 3 reported for the whole project, by the combined list; R05-S1 is part of P-08 and its returned report can still be put right', async () => {
  const all = await proj();
  assert.deepEqual(all.map((i) => i.show).sort(), [...Array.from({ length: 11 }, (_, i) => `P-${String(i + 1).padStart(2, '0')}`), 'W-04', 'W-05', 'W-11']);
  const p8 = all.find((i) => i.show === 'P-08')!;
  assert.deepEqual([p8.code, p8.was, p8.name], ['R05-S2', 'R05-S1, R05-S2', 'Sewerage charge in force and collected']);
  const old = p8.periods.find((p) => p.code === 'R05-S1')!;
  assert.deepEqual([old.status, old.can_report, old.ask.length], ['returned', true, 0]);
  assert.equal((await report('R05-S1', { period: old.period, result: 'pass', note: 'Notification added' })).statusCode, 200);
  assert.equal((await report('R05-S1', { period: '', result: 'pass' })).statusCode, 409);
  const id = (await pi('R05-S2', pmu)).periods.find((p) => p.code === 'R05-S1')!.report!.id;
  assert.equal((await pmu.post(`/api/reforms/reports/${id}/decide`, { decision: 'forward' })).statusCode, 200);
  for (const who of [pdmc, comm]) assert.equal((await who.post(`/api/reforms/reports/${id}/decide`, { decision: 'forward' })).statusCode, 200);
  // the scorecard counts P-08 once, by the earlier report until a new one is approved
  const sc = (await pmu.get('/api/reforms/scorecard')).json() as { reforms: { indicators: { show: string; was: string; tally: { complied: number; not_reported: number } }[] }[] };
  const it = sc.reforms.flatMap((r) => r.indicators).filter((i) => i.show === 'P-08');
  assert.equal(it.length, 1);
  assert.equal(it[0].tally.complied, 1);
  assert.match((await pmu.get('/api/reports/indicator-compliance.csv')).body, /P-08,Sewerage charge in force and collected.*"R05-S1, R05-S2"/);
});

await check('P-03 has two gates: the earlier report stays with "before tender"; "at handover" asks its own part', async () => {
  assert.deepEqual((await pi('R11-S1')).periods.map((p) => p.status), ['not_due', 'submitted']); // handover comes with commissioning
  await db.query(`UPDATE ulbs SET settings = settings || jsonb_build_object('commissioned', $1::text) WHERE id = 1`, [today]);
  const p3 = await pi('R11-S1');
  assert.deepEqual(p3.periods.map((p) => [p.key, p.status, p.ask.map((x) => x.no)]), [['handover', 'not_reported', [4]], ['', 'submitted', [1, 2, 3]]]);
  const r = await report('R11-S1', { period: 'handover', result: 'pass', parts: [{ no: 4, answer: 'yes' }] });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal((await pi('R11-S1')).periods[0].status, 'submitted');
  await db.query(`UPDATE ulbs SET settings = settings - 'commissioned' WHERE id = 1`);
});

await check('a period begun before the day is reported the earlier way; later ones by parts', async () => {
  const quarterStarts = periodRange(QT[0].key)!.from >= month;
  assert.equal((await pi('R02-S1')).periods[0].ask.length > 0, quarterStarts);
  assert.equal((await pi('R02-S1')).periods[1].ask.length, 0);
  assert.equal((await pi('R09-S2')).periods[0].ask.length, 4);
  assert.equal((await pi('R09-S2')).periods[1].ask.length, 0);
});

await check('a report by parts: every deciding part answered; numbers decide; a result against the answers needs a reason; kept with the marks of the day', async () => {
  const ask = (await pi('R09-S2')).periods[0].ask;
  let r = await report('R09-S2', { period: M, result: 'pass', parts: [{ no: 1, answer: 'yes' }] });
  assert.equal(r.statusCode, 400); assert.match(r.body, /Answer part 2/);
  r = await report('R09-S2', { period: M, result: 'pass', parts: yes(ask, { 1: { achieved: 5 } }) });
  assert.equal(r.statusCode, 400);
  r = await report('R09-S2', { period: M, result: 'pass', parts: [...yes(ask), { no: 9, answer: 'yes' }] });
  assert.equal(r.statusCode, 409);
  // 8 of 10 is below 90%: the numbers win over the "met" sent with them
  r = await report('R09-S2', { period: M, result: 'pass', parts: yes(ask, { 1: { achieved: 8, out_of: 10 } }) });
  assert.equal(r.statusCode, 400); assert.match(r.body, /Partially complied/);
  r = await report('R09-S2', { period: M, result: 'partial', note: 'Two were late', parts: yes(ask, { 1: { achieved: 8, out_of: 10 } }) });
  assert.equal(r.statusCode, 200, r.body);
  const rep = (await pi('R09-S2', pmu)).periods[0].report!;
  assert.equal(rep.suggested, 'partial');
  assert.equal(rep.parts[0].answer, 'no');
  assert.equal(rep.parts.find((p) => p.no === 4)!.counts, false);
  const mark = rep.parts[1].pass_mark;
  const old = (await pmu.get('/api/masters/draft11')).json().indicators.find((i: { code: string }) => i.code === 'P-06').parts[1];
  assert.equal((await pmu.post('/api/masters/draft11/parts', { ...old, pass_mark: 'At least 95%', threshold: '95%' })).statusCode, 200);
  assert.equal((await pi('R09-S2', pmu)).periods[0].report!.parts[1].pass_mark, mark);
  // approved: the corrective action names the part, under the combined code
  for (const who of [pmu, pdmc, comm]) assert.equal((await who.post(`/api/reforms/reports/${rep.id}/decide`, { decision: 'forward' })).statusCode, 200);
  const a = (await pmu.get('/api/actions')).json().actions[0];
  assert.deepEqual([a.indicator, a.indicator_was], ['P-06', 'R09-S2']);
  assert.match(a.finding, /Two were late\nPart 1 not met/);
});

await check('the day cannot be moved once reports are made by parts', async () => {
  assert.equal((await pmu.post('/api/masters/combined', { from: null })).statusCode, 409);
  assert.equal((await pmu.get('/api/masters/combined')).json().started, true);
});

let w1 = 0;
await check('on a work stretch each stage asks its own parts; every stage check has parts except the day of the cut', async () => {
  const due = (await work()).due;
  const d = due.find((x) => x.show === 'W-01')!;
  assert.deepEqual([d.code, d.was, d.parts.map((p) => p.no)], ['R04-S1', 'R04-S1', [1, 2, 3, 4]]);
  let r = await piu.post(`/api/stretches/${CODE}/work/${d.id}/report`, { result: 'pass', files: [await doc()] });
  assert.equal(r.statusCode, 400);
  r = await piu.post(`/api/stretches/${CODE}/work/${d.id}/report`, { result: 'partial', note: 'Notice late', files: [await doc()], parts: yes(d.parts, { 4: { answer: 'no', remark: 'Given 24 h ahead' } }) });
  assert.equal(r.statusCode, 200, r.body);
  w1 = r.json().id;
  const list = (await pmu.get('/api/work-reports?mine=1')).json().reports as (Per['report'] & { show: string; name: string })[];
  assert.deepEqual([list[0]!.show, list[0]!.suggested, list[0]!.parts.length], ['W-01', 'partial', 4]);
  const ds = (await pmu.get('/api/masters/draft11')).json().indicators as { code: string; earlier: string[]; parts: never[] }[];
  const rows = ((await pmu.get('/api/masters')).json().indicators as { kind: string; code: string; stage_no: number }[]).filter((i) => i.kind === 'work');
  const none = rows.filter((i) => { const x = ds.find((y) => y.earlier.includes(i.code)); return x && !partsAsked(x.code, x.parts, { stage: i.stage_no }).length; });
  assert.deepEqual(none.map((i) => [i.code, i.stage_no]), [['R01-S1', 1]]);
  // and every part that can be answered is asked at some stage
  for (const x of ds.filter((y) => y.code.startsWith('W'))) {
    const stages = rows.filter((i) => x.earlier.includes(i.code)).map((i) => i.stage_no);
    const asked = new Set(stages.flatMap((s) => partsAsked(x.code, x.parts, { stage: s }).map((p) => p.no)));
    for (const p of x.parts as Part[]) if (p.effect !== 'none') assert.ok(asked.has(p.no), `${x.code} part ${p.no}`);
  }
});

await check('monthly summary: approved reports by default, all with "pending"; parts over all stretches against their marks', async () => {
  type S = { indicators: { show: string; reports: number; in_approval: number; partial: number; month_result: string | null; parts: { no: number; yes: number; no_: number; answer: string | null }[] }[] };
  const sum = async (q: string) => ((await pmu.get(`/api/work-monthly?month=${M}${q}`)).json() as S).indicators.find((i) => i.show === 'W-01')!;
  let s = await sum('');
  assert.deepEqual([s.reports, s.in_approval, s.month_result], [0, 1, null]);
  s = await sum('&pending=1');
  assert.deepEqual([s.reports, s.partial, s.month_result], [1, 1, 'partial']);
  assert.equal(s.parts.find((p) => p.no === 4)!.answer, 'no');
  for (const who of [pmu, pdmc, comm]) assert.equal((await who.post(`/api/work-reports/${w1}/decide`, { decision: 'forward' })).statusCode, 200);
  assert.equal((await sum('')).reports, 1);
  assert.equal(((await pmu.get('/api/work-monthly?month=2020-01')).json() as S).indicators.every((i) => !i.reports), true);
});

await check('masters: the stages of a part and the name of an indicator can be changed', async () => {
  const get = async (c: string) => (await pmu.get('/api/masters/draft11')).json().indicators.find((i: { code: string }) => i.code === c);
  const p = (await get('W-06')).parts[0];
  assert.deepEqual(p.stages, [4]);
  assert.equal((await pmu.post('/api/masters/draft11/parts', { ...p, stages: [5, 4] })).statusCode, 200);
  assert.deepEqual((await get('W-06')).parts[0].stages, [4, 5]);
  const { stages: _s, ...rest } = p;
  assert.equal((await pmu.post('/api/masters/draft11/parts', rest)).statusCode, 200);
  assert.deepEqual((await get('W-06')).parts[0].stages, [4, 5]); // left alone when not sent
  assert.equal((await piu.post('/api/masters/draft11/name', { code: 'P-06', name: 'Complaints' })).statusCode, 403);
  assert.equal((await pmu.post('/api/masters/draft11/name', { code: 'P-06', name: 'Complaints resolved in time' })).statusCode, 200);
  assert.equal((await pi('R09-S2')).name, 'Complaints resolved in time');
});

await setDay(null);
console.log(`\n${passed} checks passed`);
await app.close();
await db.close();
process.exit(0);
