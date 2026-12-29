/**
 * Test data for Safety checks, issues with time limits and Incidents: up to three work fronts named "TEST safety – …" on TEST
 * stretches that are being dug (add those first), with a check sent, a check confirmed with an issue, and one still due; and three
 * incidents. No restricted case is made. Run with the server STOPPED.
 *
 *   npm run seed:test-safety -w server                add them (does nothing if they are already there)
 *   npm run seed:test-safety -w server -- --remove    take them away again
 */
import { CHECK_ITEMS, checkFaults, checkMissing, indiaDate, isSerious, weekOf, type CheckData } from 'shared';
import { mkdirSync } from 'node:fs';
import { openDb, migrate } from '../db.ts';
import { FILES_DIR, storeFile } from '../files.ts';
import { raiseOnce } from '../issues.ts';
import { nextNo } from '../site.ts';
import { loadStretch, midpoint } from '../works.ts';

const db = await openDb();
await migrate(db, () => {});
const q = db.query.bind(db);
const end = async (msg: string, code = 0): Promise<never> => { console.log(msg); await db.close(); process.exit(code); };
const NAME = 'TEST safety – ', LIKE = `${NAME}%`;

if (process.argv.includes('--remove')) {
  const n = await db.tx(async (t) => {
    const ids = (await t<{ id: number }>('SELECT id FROM work_fronts WHERE ulb_id = 1 AND name LIKE $1', [LIKE])).map((r) => r.id);
    const inc = (await t<{ id: string }>('SELECT id FROM incidents WHERE ulb_id = 1 AND NOT restricted AND place LIKE $1', [LIKE])).map((r) => r.id);
    const iss = (await t<{ id: string }>("SELECT id FROM issues WHERE front_id = ANY($1) AND origin = 'check'", [ids])).map((r) => r.id);
    await t('DELETE FROM issue_events WHERE issue_id = ANY($1)', [iss]); await t('DELETE FROM issues WHERE id = ANY($1)', [iss]);
    await t('DELETE FROM front_check_events WHERE check_id IN (SELECT id FROM front_checks WHERE front_id = ANY($1))', [ids]); await t('DELETE FROM front_checks WHERE front_id = ANY($1)', [ids]);
    await t('DELETE FROM front_events WHERE front_id = ANY($1)', [ids]); await t('DELETE FROM front_stretches WHERE front_id = ANY($1)', [ids]); await t('DELETE FROM work_fronts WHERE id = ANY($1)', [ids]);
    await t('DELETE FROM incident_actions WHERE incident_id = ANY($1)', [inc]); await t('DELETE FROM incident_events WHERE incident_id = ANY($1)', [inc]); await t('DELETE FROM incidents WHERE id = ANY($1)', [inc]);
    return `${ids.length} test fronts, ${iss.length} issues and ${inc.length} incidents`;
  });
  await end(`removed ${n}`);
}
if ((await q('SELECT 1 FROM work_fronts WHERE ulb_id = 1 AND name LIKE $1', [LIKE])).length) await end('The test safety checks are already there.');

const who = async (role: string) => (await q<{ id: string }>(`SELECT id FROM users WHERE ulb_id = 1 AND active AND role = $1 ORDER BY (role_key = $1) DESC, (email LIKE '%@gwmc.local') DESC, email LIMIT 1`, [role]))[0]?.id;
const field = await who('contractor'), engineer = (await who('aee')) ?? (await who('dee'));
if (!field || !engineer) await end('A Contractor and an AEE or DEE account are needed first.', 1);
const rows = await q<{ code: string; road_name: string; ward: number; admin_zone: string; geom: { type: string; coordinates: unknown } }>(
  `SELECT code, road_name, ward, admin_zone, geom FROM stretches s WHERE ulb_id = 1 AND road_name LIKE 'TEST –%' AND deleted_at IS NULL AND NOT hidden AND work_stage BETWEEN 1 AND 6 AND COALESCE(status->>'restoration', 'none') <> 'done'
   AND NOT EXISTS (SELECT 1 FROM front_stretches f WHERE f.stretch_code = s.code AND f.removed_at IS NULL) ORDER BY code LIMIT 3`);
if (!rows.length) await end('No free TEST stretch is being dug (run seed:test-stretches first).', 1);

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const today = indiaDate();
let shots = 0;
mkdirSync(FILES_DIR, { recursive: true });
for (const [n, st] of rows.entries()) {
  const [lon, lat] = midpoint(st.geom), gps = { lat, lon, accuracy_m: 8 };
  const photo = async () => { const r = await storeFile(db, { kind: 'photo', name: `test-${++shots}.png`, mime: 'image/png', data: Buffer.concat([PNG, Buffer.from(`safety-${st.code}-${shots}`)]).toString('base64'), gps, taken_at: new Date().toISOString() }, field!, false); return { id: String((r as unknown as { id?: string }).id ?? r), name: `test-${shots}.png`, kind: 'photo' as const }; };
  const [f] = await q<{ id: number }>('INSERT INTO work_fronts (ulb_id, name, ward, planned_start, note, created_by) VALUES (1,$1,$2,$3,$4,$5) RETURNING id', [`${NAME}${st.road_name.replace(/^TEST –\s*/, '')}`, st.ward, today, 'TEST – sample entry', field]);
  await q('INSERT INTO front_stretches (ulb_id, front_id, stretch_code) VALUES (1,$1,$2)', [f.id, st.code]);
  await q("INSERT INTO front_events (ulb_id, front_id, kind, by_user) VALUES (1,$1,'created',$2)", [f.id, field]);
  if (n === 2) { console.log(`${st.code}: check still due`); continue; }
  const wrong = n === 0;
  const data: CheckData = { answers: Object.fromEntries(CHECK_ITEMS.map((i) => [i.no, { a: wrong && i.no === 3 ? 'no' : [6, 17, 18].includes(i.no) ? 'na' : 'yes', ...(wrong && i.no === 3 ? { remark: 'Two blinkers do not work (sample)', stretch: st.code } : {}) }])),
    deep_open: 'no', confined: 'no', tie_in: 'no', open_trench_m: 40, workers_seen: 8, without_ppe: 0, photos: [await photo(), await photo()], note: 'TEST – sample entry' };
  const miss = checkMissing(data, false); if (miss.length) throw new Error(miss[0].text);
  await db.tx(async (t) => {
    const [c] = await t<{ id: string }>(`INSERT INTO front_checks (ulb_id, front_id, week, status, data, stretches, gps, distance_m, created_by, submitted_by, decided_by, decided_at) VALUES (1,$1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,0,$7,$7,$8,$9) RETURNING id`,
      [f.id, weekOf(today), wrong ? 'confirmed' : 'submitted', JSON.stringify(data), JSON.stringify([st.code]), JSON.stringify(gps), field, wrong ? engineer : null, wrong ? new Date().toISOString() : null]);
    await t("INSERT INTO front_check_events (ulb_id, check_id, by_user, kind) VALUES (1,$1,$2,'submitted')", [c.id, field]);
    if (wrong) await t("INSERT INTO front_check_events (ulb_id, check_id, by_user, kind) VALUES (1,$1,$2,'confirmed')", [c.id, engineer]);
    for (const x of checkFaults(data)) await raiseOnce(t, await loadStretch(t, st.code), { origin: 'check', ref: `${f.id}|${x.key}`, kind: 'check_failed', title: x.text, remark: x.remark, front_id: f.id, by: field!, note: 'Weekly check (sample): found wrong' });
  });
  console.log(`${st.code}: check ${wrong ? 'confirmed, one issue raised' : 'sent, to be confirmed'}`);
}
// incidents: just reported; a serious one, confirmed, investigation late; a near miss sent back
const SAMPLES = [['injury', 'worker', 'minor', 3, 3, 'reported', 'Sample: a worker cut a hand on a pipe edge.'], ['traffic', 'public', 'serious', 24 * 9, 24 * 8 + 2, 'confirmed', 'Sample: a two-wheeler hit the barricade at night.'], ['near_miss', 'none', 'none', 30, 28, 'returned', 'Sample: a pipe slipped from the sling; nobody was near.']] as const;
for (const [type, person_type, severity, happened, reported, status, text] of SAMPLES) {
  const ago = (h: number) => new Date(Date.now() - h * 3600000).toISOString(), at = status === 'reported' ? null : ago(reported - 1);
  await db.tx(async (t) => {
    const code = `INC-${String(await nextNo(t, 'incidents', '^INC-(\\d+)$')).padStart(4, '0')}`;
    const [r] = await t<{ id: string }>(`INSERT INTO incidents (ulb_id, code, type, person_type, severity, serious, occurred_at, place, ward, admin_zone, description, immediate_action, status, reported_at, reported_by, confirmed_at, confirmed_by, reason)
      VALUES (1,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'First aid and the place made safe (sample)',$11,$12,$13,$14,$15,$16) RETURNING id`,
      [code, type, person_type, severity, isSerious({ type, person_type, severity }), ago(happened), `${NAME}${rows[0].road_name.replace(/^TEST –\s*/, "")}`, rows[0].ward, rows[0].admin_zone, text, status, ago(reported), field, status === 'confirmed' ? at : null, status === 'confirmed' ? engineer : null, status === 'returned' ? 'Say which sling was used (sample)' : '']);
    await t("INSERT INTO incident_events (ulb_id, incident_id, by_user, kind, at) VALUES (1,$1,$2,'reported',$3)", [r.id, field, ago(reported)]);
    if (at) await t('INSERT INTO incident_events (ulb_id, incident_id, by_user, kind, at) VALUES (1,$1,$2,$3,$4)', [r.id, engineer, status, at]);
    console.log(`${code}: ${type}, ${status}`);
  });
}
await end('made the test safety checks and incidents');
