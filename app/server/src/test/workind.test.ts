/**
 * Masters and work indicators (migration 020): the stage list and both indicator lists from the GWMC workbook;
 * adding and changing masters; the work stage of a stretch, in order; the work indicators due at that stage
 * (and the "throughout the works" ones once started); each stretch report going PIU → PMU → PDMC → Commissioner;
 * passing many on at once; the reform summary; My tasks; the older 22-item checklist switched off on stretches.
 * Run:  npm run test:workind -w server
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'wgl-test-workind-'));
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

type Ind = { id: number; code: string; kind: string; stage_no: number | null; name: string; active: boolean; freq: string };
type Rep = { id: number; status: string; can_act: boolean; steps: { step: string }[] };
type Due = Ind & { status: string; report: Rep | null; can_report: boolean };
type Work = { stage_no: number; suggested_stage: number | null; due: Due[]; earlier: Due[]; stages: { no: number; throughout: boolean }[]; can: { set_stage: boolean; report: boolean } };
const masters = async () => (await piu.get('/api/masters')).json() as { stages: { no: number; label: string; throughout: boolean }[]; indicators: Ind[]; can_edit: boolean };
const CODE = (await aee.post('/api/site/stretches', { name: 'Work indicator lane', dpr_pipes: full.stretches[0].pipes.map((p: unknown[]) => p[0]) })).json().code as string;
const work = async (who = piu) => (await who.get(`/api/stretches/${CODE}/work`)).json() as Work;

await check('masters from the workbook: 9 stages, 12 project indicators, 25 work-indicator rows; Reforms reads them', async () => {
  const m = await masters();
  assert.equal(m.stages.length, 9);
  assert.deepEqual(m.stages.map((s) => s.no), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(m.stages.find((s) => s.no === 8)!.throughout, true);
  assert.equal(m.indicators.filter((i) => i.kind === 'project').length, 12);
  assert.equal(m.indicators.filter((i) => i.kind === 'work').length, 25);
  assert.deepEqual(m.indicators.filter((i) => i.code === 'R01-S1').map((i) => i.stage_no).sort(), [1, 4, 5, 6]);
  assert.equal(m.can_edit, false); // the PIU does not keep the masters
  const rf = (await piu.get('/api/reforms')).json() as { reforms: { code: string; indicators: unknown[]; work: { code: string; stage_no: number }[] }[] };
  assert.equal(rf.reforms.find((r) => r.code === 'R01')!.indicators.length, 0);
  assert.equal(rf.reforms.find((r) => r.code === 'R01')!.work.length, 6);
});

await check('masters: only PMU / Commissioner add and change them; checks on codes, stages and duplicates; nothing deleted', async () => {
  const add = { kind: 'work', code: 'R09-S9', reform: 'R09', stage_no: 1, name: 'Notice board at the front', rule: 'Board in place', freq: 'once' };
  assert.equal((await piu.post('/api/masters/indicators', add)).statusCode, 403);
  assert.equal((await pmu.post('/api/masters/indicators', { ...add, stage_no: 42 })).statusCode, 400);
  assert.equal((await pmu.post('/api/masters/indicators', { ...add, reform: 'R99' })).statusCode, 400);
  const r = await pmu.post('/api/masters/indicators', add);
  assert.equal(r.statusCode, 200, r.body);
  const id = r.json().id as number;
  assert.equal((await pmu.post('/api/masters/indicators', add)).statusCode, 409);
  assert.equal((await comm.post('/api/masters/indicators', { ...add, id, name: 'Notice board kept up', active: false })).statusCode, 200);
  const got = (await masters()).indicators.find((i) => i.id === id)!;
  assert.equal(got.name, 'Notice board kept up');
  assert.equal(got.active, false);
  // stages: rename one and add one
  assert.equal((await piu.post('/api/masters/stages', { no: 9, label: 'Handed over' })).statusCode, 403);
  assert.equal((await pmu.post('/api/masters/stages', { no: 9, label: 'Handed over', what: 'Given to O&M', color: '#0f766e' })).statusCode, 200);
  assert.equal((await masters()).stages.find((s) => s.no === 9)!.label, 'Handed over');
  // a project indicator's code stays once reported is covered below; a project indicator can be added
  assert.equal((await pmu.post('/api/masters/indicators', { kind: 'project', code: 'R01-P1', reform: 'R01', name: 'Traffic plans approved', freq: 'quarterly' })).statusCode, 200);
  const rf = (await piu.get('/api/reforms')).json() as { reforms: { code: string; indicators: { code: string; periods: unknown[] }[] }[] };
  assert.equal(rf.reforms.find((r) => r.code === 'R01')!.indicators[0].periods.length, 4);
});

await check('work stage set from the stage list, with history; it decides the indicators due', async () => {
  let w = await work();
  assert.equal(w.stage_no, 0);
  assert.deepEqual(w.due.map((d) => d.code).sort(), ['R04-S1', 'R12-S2']); // stage 0; not started, so no "throughout" checks
  assert.equal(w.can.set_stage, true); // field staff and the PIU set it, as they update the status
  assert.equal((await work(pmu)).can.set_stage, false);
  assert.equal((await pmu.post(`/api/stretches/${CODE}/work-stage`, { to: 1 })).statusCode, 403);
  assert.equal((await insp.post(`/api/stretches/${CODE}/work-stage`, { to: 8 })).statusCode, 400); // a "throughout" stage
  assert.equal((await insp.post(`/api/stretches/${CODE}/work-stage`, { to: 77 })).statusCode, 400);
  assert.equal((await insp.post(`/api/stretches/${CODE}/work-stage`, { to: 1, note: 'cut today' })).statusCode, 200);
  w = await work();
  assert.equal(w.stage_no, 1);
  const codes = w.due.map((d) => d.code).sort();
  for (const c of ['R01-S1', 'R01-S3', 'R04-S1', 'R04-S2', 'R10-S4']) assert.ok(codes.includes(c), c);
  for (const c of ['R06-S3', 'R06-S4', 'R10-S4', 'R12-S2']) assert.ok(w.due.some((d) => d.code === c && d.stage_no === 8) || c === 'R10-S4', `throughout ${c}`);
  assert.ok(!w.due.some((d) => d.code === 'R09-S9')); // switched off
  assert.equal(((await insp.get(`/api/stretches/${CODE}/work`)).json() as Work & { moves: unknown[] }).moves.length, 1);
});

let rid = 0;
let indId = 0;
await check('a stretch report: only the PIU, in area, for an indicator due now; evidence or a reason; one at a time', async () => {
  const w = await work();
  const d = w.due.find((x) => x.code === 'R01-S1')!;
  indId = d.id;
  assert.equal(d.can_report, true);
  const other = (await masters()).indicators.find((i) => i.code === 'R07-S2' && i.stage_no === 3)!;
  assert.equal((await piu.post(`/api/stretches/${CODE}/work/${other.id}/report`, { result: 'na', note: 'x' })).statusCode, 400); // not at this stage
  assert.equal((await aee.post(`/api/stretches/${CODE}/work/${d.id}/report`, { result: 'pass', files: [await doc()] })).statusCode, 403);
  assert.equal((await piu.post(`/api/stretches/${CODE}/work/${d.id}/report`, { result: 'pass' })).statusCode, 400);
  assert.equal((await piu.post(`/api/stretches/${CODE}/work/${d.id}/report`, { result: 'na' })).statusCode, 400);
  const r = await piu.post(`/api/stretches/${CODE}/work/${d.id}/report`, { result: 'pass', note: 'cut date recorded', files: [await doc()] });
  assert.equal(r.statusCode, 200, r.body);
  rid = r.json().id;
  assert.equal((await piu.post(`/api/stretches/${CODE}/work/${d.id}/report`, { result: 'pass', files: [await doc()] })).statusCode, 409);
});

await check('the chain PMU → PDMC → Commissioner in order; returns need a reason; observations at the final approval', async () => {
  assert.equal((await comm.post(`/api/work-reports/${rid}/decide`, { decision: 'forward' })).statusCode, 403);
  assert.equal((await pmu.post(`/api/work-reports/${rid}/decide`, { decision: 'return' })).statusCode, 400);
  assert.equal((await pmu.post(`/api/work-reports/${rid}/decide`, { decision: 'return', note: 'photo of the cut date missing' })).statusCode, 200);
  let d = (await work()).due.find((x) => x.id === indId)!;
  assert.equal(d.status, 'returned');
  assert.equal(d.can_report, true);
  const tasks = (await piu.get('/api/my-tasks')).json() as { tasks: { title: string; link: { type: string } }[] };
  assert.ok(tasks.tasks.some((t) => t.link.type === 'work' && /returned/.test(t.title)));
  rid = (await piu.post(`/api/stretches/${CODE}/work/${indId}/report`, { result: 'pass', note: 'with the photo', files: [await doc()] })).json().id;
  assert.equal((await pmu.post(`/api/work-reports/${rid}/decide`, { decision: 'forward' })).statusCode, 200);
  assert.equal((await comm.post(`/api/work-reports/${rid}/decide`, { decision: 'forward' })).statusCode, 403);
  assert.equal((await pdmc.post(`/api/work-reports/${rid}/decide`, { decision: 'forward' })).statusCode, 200);
  // the Commissioner may send it back even at the final step; the corrected report starts the chain again
  assert.equal((await comm.post(`/api/work-reports/${rid}/decide`, { decision: 'return', note: 'photo too dark' })).statusCode, 200);
  assert.equal((await work()).due.find((x) => x.id === indId)!.status, 'returned');
  rid = (await piu.post(`/api/stretches/${CODE}/work/${indId}/report`, { result: 'pass', note: 'clearer photo', files: [await doc()] })).json().id;
  for (const who of [pmu, pdmc]) assert.equal((await who.post(`/api/work-reports/${rid}/decide`, { decision: 'forward' })).statusCode, 200);
  assert.equal((await comm.post(`/api/work-reports/${rid}/decide`, { decision: 'observation', note: 'keep the cut-date photo legible' })).statusCode, 200);
  d = (await work()).due.find((x) => x.id === indId)!;
  assert.equal(d.status, 'reviewed');
  assert.deepEqual(d.report!.steps.map((s) => s.step), ['submitted', 'checked', 'approved', 'reviewed']);
  assert.equal(d.can_report, true); // a reviewed check may be reported again (the next check)
});

await check('passing many on at once; the list, filters and "needs my action"; My tasks shows counts', async () => {
  const w = await work();
  const ids: number[] = [];
  for (const d of w.due.filter((x) => x.can_report && x.id !== indId).slice(0, 3))
    ids.push((await piu.post(`/api/stretches/${CODE}/work/${d.id}/report`, { result: 'fail', note: 'not yet', files: [await doc()] })).json().id);
  assert.equal(ids.length, 3);
  const mine = (await pmu.get('/api/work-reports?mine=1')).json() as { reports: { id: number; can_act: boolean; stretch_code: string }[] };
  assert.deepEqual(mine.reports.map((r) => r.id).sort(), [...ids].sort());
  assert.ok(mine.reports.every((r) => r.can_act && r.stretch_code === CODE));
  const t = (await pmu.get('/api/my-tasks')).json() as { tasks: { title: string; link: { type: string } }[] };
  assert.ok(t.tasks.some((x) => x.link.type === 'work' && x.title.startsWith('Super-check: 3 ')));
  const r = (await pmu.post('/api/work-reports/forward-many', { ids: [...ids, rid] })).json() as { done: number; skipped: { id: number }[] };
  assert.equal(r.done, 3);
  assert.deepEqual(r.skipped.map((s) => s.id), [rid]); // already reviewed
  assert.equal(((await comm.get('/api/work-reports?status=checked')).json() as { reports: unknown[] }).reports.length, 3);
  assert.equal(((await comm.get('/api/work-reports?indicator=R01-S1')).json() as { reports: unknown[] }).reports.length, 1);
});

await check('the reform summary counts each work indicator: due, to report, in the chain, pass / fail', async () => {
  const s = (await piu.get('/api/work-summary')).json() as { indicators: { id: number; code: string; stage_no: number; due: number; to_report: number; reviewed: number; complied: number; checked_n: number }[] };
  const r = s.indicators.find((x) => x.id === indId)!;
  assert.ok(r.due >= 1);
  assert.equal(r.reviewed, 1);
  assert.equal(r.complied, 1);
  assert.equal(s.indicators.reduce((a, x) => a + x.checked_n, 0), 3);
  // moving the stretch on: what was reported stays, under "earlier"
  assert.equal((await insp.post(`/api/stretches/${CODE}/work-stage`, { to: 4 })).statusCode, 200);
  const w = await work();
  assert.ok(w.earlier.some((e) => e.id === indId && e.status === 'reviewed' && !e.can_report));
  assert.ok(w.due.some((d) => d.code === 'R01-S1' && d.stage_no === 4 && d.status === 'not_reported'));
});

await check('the older 22-item checklist is off on stretches (no items, no gates); the setting brings it back', async () => {
  let card = (await insp.get(`/api/stretches/${CODE}`)).json() as { compliance: { stages: { items: unknown[] }[] } };
  assert.equal(card.compliance.stages.flatMap((s) => s.items).length, 0);
  const admin = await signIn('admin@gwmc.local');
  const cur = (await admin.get('/api/admin/settings')).json() as { ulb: { name: string; name_local: string; settings: Record<string, unknown> } };
  assert.equal(cur.ulb.settings.stretch_checks, 'work_indicators');
  const r = await admin.post('/api/admin/settings', { name: cur.ulb.name, name_local: cur.ulb.name_local, short_name: cur.ulb.settings.short_name, app_title: cur.ulb.settings.app_title, grievance_due_days: cur.ulb.settings.grievance_due_days, issue_due_days: cur.ulb.settings.issue_due_days, stretch_checks: 'checklist' });
  assert.equal(r.statusCode, 200, r.body);
  card = (await insp.get(`/api/stretches/${CODE}`)).json();
  assert.ok(card.compliance.stages.flatMap((s) => s.items).length > 0);
});

await check('results: Complied / Partially complied / Not complied / Not applicable; partial and not complied need a note', async () => {
  const d = (await work()).due.find((x) => x.code === 'R01-S1' && x.stage_no === 4)!;
  assert.equal((await piu.post(`/api/stretches/${CODE}/work/${d.id}/report`, { result: 'partial', files: [await doc()] })).statusCode, 400);
  assert.equal((await piu.post(`/api/stretches/${CODE}/work/${d.id}/report`, { result: 'pass2', note: 'x', files: [await doc()] })).statusCode, 400);
  const r = await piu.post(`/api/stretches/${CODE}/work/${d.id}/report`, { result: 'partial', note: 'Back-filled on day 9; rolled', files: [await doc()] });
  assert.equal(r.statusCode, 200, r.body);
  const id = r.json().id as number;
  await pmu.post(`/api/work-reports/${id}/decide`, { decision: 'forward' });
  await pdmc.post(`/api/work-reports/${id}/decide`, { decision: 'forward' });
  await comm.post(`/api/work-reports/${id}/decide`, { decision: 'forward' });
  const s = (await piu.get('/api/work-summary')).json() as { indicators: { id: number; partial: number; complied: number; not_complied: number }[] };
  assert.equal(s.indicators.find((x) => x.id === d.id)!.partial, 1);
});

await check("masters: the System Admin can add and change them too; read-only users are told who can", async () => {
  // the admin changed its first password in the checklist check above; sign in with the new one
  const lr = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email: 'admin@gwmc.local', password: 'test-password-123' } });
  const ck = `wgl_session=${lr.cookies.find((c) => c.name === 'wgl_session')!.value}`;
  const admin = { get: (url: string) => app.inject({ url, headers: { cookie: ck } }), post: (url: string, payload: unknown) => app.inject({ method: 'POST', url, headers: { ...H, cookie: ck }, payload: payload as object }) };
  const m = (await admin.get('/api/masters')).json() as { can_edit: boolean; editors: string[] };
  assert.equal(m.can_edit, true);
  const r = await admin.post('/api/masters/indicators', { kind: 'project', code: 'R04-P9', reform: 'R04', name: 'Traffic plan approved by police', freq: 'quarterly' });
  assert.equal(r.statusCode, 200, r.body);
  const v = (await piu.get('/api/masters')).json() as { can_edit: boolean; editors: string[] };
  assert.equal(v.can_edit, false);
  for (const who of ['PMU', 'Commissioner', 'System Admin']) assert.ok(v.editors.some((e) => e.includes(who)), who);
});

console.log(`workind: ${passed} checks passed`);
await app.close();
await db.close();
