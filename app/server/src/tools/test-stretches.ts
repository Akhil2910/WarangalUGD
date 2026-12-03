/**
 * Test data: 12 work stretches named "TEST – …" in different wards and zones, of different lengths, at stages 0–6
 * (progress recorded as the PIU Officer would, and the work stage set to match). Runs inside the app with the
 * server STOPPED (the local database takes one program at a time); no password is needed.
 *
 *   npm run seed:test-stretches -w server            add them (skips if they are already there)
 *   npm run seed:test-stretches -w server -- --remove  take them away again (they are hidden and their pipes freed)
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { openDb, migrate } from '../db.ts';
import { DATA_DIR } from '../config.ts';
import { roleEntry } from '../perms.ts';
import { createSiteStretch } from '../site.ts';
import { saveStatus } from '../works.ts';
import { storeFile } from '../files.ts';
import type { SessionUser } from '../auth.ts';
import type { Role, WorkStatus } from 'shared';

// ward, target length (m), stage (0 before digging … 6 road laid), road name
const PLAN: [number, number, number, string][] = [
  [3, 70, 0, 'Kazipet Market Lane'], [8, 120, 1, 'Hanamkonda Chowrasta Road'], [12, 180, 2, 'Subedari Main Road'], [17, 250, 3, 'Balasamudram Cross Road'],
  [21, 320, 4, 'Naimnagar Road'], [26, 400, 5, 'Mulugu Road Service Lane'], [30, 90, 6, 'Fort Road'], [35, 150, 0, 'Kashibugga Street'],
  [41, 220, 1, 'Station Road Link'], [47, 500, 2, 'Hunter Road'], [53, 280, 3, 'Ursu Gutta Road'], [60, 600, 6, 'Bhadrakali Temple Road'],
];

function statusFor(stage: number, st: WorkStatus, len: number, mh: number): WorkStatus {
  const s = { ...st } as WorkStatus & Record<string, unknown>;
  if (stage >= 1) { s.cutting = 'road_cut'; s.cut_length_m = Math.round(len); }
  if (stage >= 2) { s.cutting = 'trench_open'; s.trench_depth_m = 2.4; s.soil = 'murrum'; }
  if (stage >= 3) { s.pipeline = 'laid'; s.pipe_laid_m = Math.round(len); s.manholes_built = mh; }
  if (stage >= 4) { s.cutting = 'backfilled'; }
  if (stage >= 5) { s.rolled = true; s.motorability = 'motorable'; }
  if (stage >= 6) { s.road_type = 'bt'; s.restoration = 'done'; }
  return s;
}

const db = await openDb();
await migrate(db, () => {});
const q = db.query.bind(db);

if (process.argv.includes('--remove')) {
  const rows = await q<{ code: string }>(`SELECT code FROM stretches WHERE ulb_id = 1 AND road_name LIKE 'TEST – %' AND deleted_at IS NULL`);
  for (const r of rows) {
    await q('DELETE FROM stretch_pipes WHERE stretch_code = $1', [r.code]);
    await q('UPDATE stretches SET deleted_at = now(), hidden = true WHERE code = $1 AND ulb_id = 1', [r.code]);
  }
  console.log(`removed ${rows.length} test stretches`);
  await db.close();
  process.exit(0);
}

const existing = await q<{ n: string }>(`SELECT count(*) AS n FROM stretches WHERE ulb_id = 1 AND road_name LIKE 'TEST – %' AND deleted_at IS NULL`);
if (Number(existing[0].n)) { console.log(`${existing[0].n} test stretches are already there; nothing added (use --remove first to make them again)`); await db.close(); process.exit(0); }

// act as the PIU Officer account (draws stretches, records progress, sets work stages)
const [row] = await q<SessionUser & { role_key: string }>(`SELECT id, email, name, designation, role, supervisor, areas, must_change_password, ulb_id, role_key FROM users WHERE email = 'piu@gwmc.local' AND ulb_id = 1`);
if (!row) { console.log('PIU Officer account not found'); process.exit(1); }
const entry = await roleEntry(q, 1, row.role_key ?? row.role, row.role as Role);
const u = { ...row, home_ulb_id: 1, ulb_prefix: '', ulb: { code: 'GWMC', short_name: 'GWMC', name: '', app_title: '' }, perms: entry.grants, role_label: entry.label } as unknown as SessionUser;

const [crow] = await q<SessionUser & { role_key: string }>(`SELECT id, email, name, designation, role, supervisor, areas, must_change_password, ulb_id, role_key FROM users WHERE role = 'commissioner' AND ulb_id = 1 AND active ORDER BY email LIMIT 1`);
const centry = crow ? await roleEntry(q, 1, crow.role_key ?? crow.role, 'commissioner') : null;
const comm = crow ? ({ ...crow, home_ulb_id: 1, ulb_prefix: '', ulb: u.ulb, perms: centry!.grants, role_label: centry!.label } as unknown as SessionUser) : null;
const OVERRIDE = 'Test data — project pre-work items not yet recorded';

const seed = JSON.parse(readFileSync(path.join(DATA_DIR, 'stretches_seed.json'), 'utf8')).stretches as { ward: number; admin_zone: string; length_m: number; planned_manholes: number; outside_ward: boolean; pipes: [string][] }[];
const jpeg = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`test-stretch-${n}`), Buffer.alloc(300, n)]).toString('base64');
let made = 0;
for (const [i, [ward, len, stage, road]] of PLAN.entries()) {
  // neighbouring DPR stretches of the ward (seed order follows the network), joined until the length is reached
  const inWard = seed.filter((s) => s.ward === ward && !s.outside_ward && s.pipes.length);
  const groups: (typeof inWard)[] = [];
  for (let k = 0; k < inWard.length && groups.length < 40; k += 3) {
    const g: typeof inWard = [];
    for (let m = k; m < inWard.length && g.reduce((a, s) => a + s.length_m, 0) < len * 0.9; m++) g.push(inWard[m]);
    groups.push(g);
  }
  groups.sort((a, b) => Math.abs(a.reduce((x, s) => x + s.length_m, 0) - len) - Math.abs(b.reduce((x, s) => x + s.length_m, 0) - len));
  let code = '';
  let used: { admin_zone: string; length_m: number; planned_manholes: number } | null = null;
  for (const g of groups.slice(0, 12)) {
    try {
      code = (await db.tx((t) => createSiteStretch(t, u, { name: `TEST – ${road} (Ward ${ward})`, pipes: [], dpr_pipes: g.flatMap((s) => s.pipes.map((p) => p[0])) }))).code;
      used = { admin_zone: g[0].admin_zone, length_m: g.reduce((a, s) => a + s.length_m, 0), planned_manholes: g.reduce((a, s) => a + s.planned_manholes, 0) };
      break;
    } catch { /* pipes already in a stretch: try the next group */ }
  }
  if (!code || !used) { console.log(`ward ${ward}: no free DPR pipes found`); continue; }
  let note = 'not started';
  if (stage > 0) {
    try {
      const photo = await storeFile(db, { kind: 'photo', name: `test-${code}.jpg`, mime: 'image/jpeg', data: jpeg(i + 1), gps: null, taken_at: new Date().toISOString() }, u.id, false);
      const [st] = await q<{ status: WorkStatus; version: number }>('SELECT status, version FROM stretches WHERE code = $1', [code]);
      const next = statusFor(stage, st.status, used!.length_m, used!.planned_manholes);
      try { await db.tx((t) => saveStatus(t, u, code, next, { version: st.version, note: 'Test data', photos: [photo] })); }
      catch (e) {
        if (!comm || !/First record these|block/i.test((e as Error).message)) throw e;
        await db.tx((t) => saveStatus(t, comm, code, next, { version: st.version, note: 'Test data', photos: [photo], override_reason: OVERRIDE }));
      }
      const [after] = await q<{ stage: string }>('SELECT stage FROM stretches WHERE code = $1', [code]);
      note = `progress: ${after.stage}`;
    } catch (e) { note = `progress not saved: ${(e as Error).message.slice(0, 120)}`; }
  }
  await q('UPDATE stretches SET work_stage = $2 WHERE code = $1 AND ulb_id = 1', [code, stage]);
  await q(`INSERT INTO stage_moves (ulb_id, stretch_code, from_no, to_no, note, by_user) VALUES (1, $1, 0, $2, 'Test data', $3)`, [code, stage, u.id]);
  made++;
  const [real] = await q<{ length_m: number }>('SELECT length_m FROM stretches WHERE code = $1', [code]);
  console.log(`${code}  ward ${ward}  zone ${used.admin_zone}  ${Math.round(Number(real.length_m))} m  work stage ${stage}  · ${note}`);
}
console.log(`made ${made} test stretches`);
await db.close();
