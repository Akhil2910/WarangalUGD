/**
 * Test data for Before digging: five work fronts named "TEST – …" on the TEST stretches (add those first), each at a
 * different step, with their ward clearances and one designated waste site. Run with the server STOPPED.
 *
 *   npm run seed:test-fronts -w server                add them (does nothing if they are already there)
 *   npm run seed:test-fronts -w server -- --remove    take them away again
 */
import { addDays, baselineMissing, cardMissing, clearanceMissing, indiaDate, type BaselineData, type CardData, type ClearanceData, type Missing } from 'shared';
import { mkdirSync } from 'node:fs';
import { openDb, migrate } from '../db.ts';
import { FILES_DIR, storeFile } from '../files.ts';
import { midpoint } from '../works.ts';

const db = await openDb();
await migrate(db, () => {});
const q = db.query.bind(db);
const end = async (msg: string, code = 0): Promise<never> => { console.log(msg); await db.close(); process.exit(code); };
const NOTE = 'TEST – sample entry';

if (process.argv.includes('--remove')) {
  const n = await db.tx(async (t) => {
    const ids = (await t<{ id: number }>(`SELECT id FROM work_fronts WHERE ulb_id = 1 AND name LIKE 'TEST – %'`)).map((r) => r.id);
    const recs = (await t<{ id: string }>(`SELECT id FROM front_records WHERE front_id = ANY($1) OR (ulb_id = 1 AND kind = 'clearance' AND data->>'note' = $2)`, [ids, NOTE])).map((r) => r.id);
    await t('DELETE FROM front_events WHERE front_id = ANY($1) OR record_id = ANY($2)', [ids, recs]);
    await t('DELETE FROM front_records WHERE id = ANY($1)', [recs]);
    await t('DELETE FROM front_stretches WHERE front_id = ANY($1)', [ids]);
    await t('DELETE FROM work_fronts WHERE id = ANY($1)', [ids]);
    await t(`DELETE FROM designated_sites WHERE ulb_id = 1 AND name LIKE 'TEST – %'`);
    return ids.length;
  });
  await end(`removed ${n} test fronts`);
}
if ((await q(`SELECT 1 FROM work_fronts WHERE ulb_id = 1 AND name LIKE 'TEST – %'`)).length) await end('The test fronts are already there.');

const who = async (role: string) => (await q<{ id: string }>(`SELECT id FROM users WHERE ulb_id = 1 AND active AND role = $1 ORDER BY (email LIKE '%@gwmc.local') DESC, email LIMIT 1`, [role]))[0]?.id;
const [field, engineer, piu] = [await who('contractor'), (await who('aee')) ?? (await who('dee')), await who('piu_officer')];
if (!field || !engineer || !piu) await end('A Contractor, an AEE or DEE and a PIU Officer account are needed first.', 1);

// road of the TEST stretch, days to the planned start, how far it has come
type Step = 'new' | 'survey sent' | 'card with the PIU' | 'card returned' | 'approved';
const PLAN: [string, number, Step][] = [['Kazipet Market Lane', 10, 'new'], ['Subedari Main Road', 12, 'survey sent'], ['Kashibugga Street', 6, 'card with the PIU'], ['Station Road Link', 8, 'card returned'], ['Hanamkonda Chowrasta Road', 5, 'approved']];
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const today = indiaDate(), told = `${addDays(today, -1)}T10:00`;
let shots = 0;
mkdirSync(FILES_DIR, { recursive: true });
const complete = (m: Missing[], what: string) => { if (m.length) throw new Error(`${what}: ${m[0].text}`); };

const [site] = await q<{ id: number }>(`INSERT INTO designated_sites (ulb_id, name, location, approval_ref, updated_by) VALUES (1, 'TEST – Rampur dumping yard', 'Rampur (sample)', 'TEST/WS/01', $1) RETURNING id`, [engineer]);
let made = 0;
for (const [roadName, days, step] of PLAN) {
  const [st] = await q<{ code: string; ward: number; max_depth_m: number | null; geom: { type: string; coordinates: unknown } }>(
    `SELECT code, ward, max_depth_m, geom FROM stretches s WHERE ulb_id = 1 AND road_name LIKE $1 AND deleted_at IS NULL AND NOT hidden AND NOT EXISTS (SELECT 1 FROM front_stretches f WHERE f.stretch_code = s.code AND f.removed_at IS NULL) LIMIT 1`, [`TEST – ${roadName}%`]);
  if (!st) { console.log(`${roadName}: no free TEST stretch (run seed:test-stretches first)`); continue; }
  const [lon, lat] = midpoint(st.geom), start = addDays(today, days), gps = { lat, lon, accuracy_m: 8 };
  const photo = async () => { const r = await storeFile(db, { kind: 'photo', name: `test-${++shots}.png`, mime: 'image/png', data: Buffer.concat([PNG, Buffer.from(`${st.code}-${shots}`)]).toString('base64'), gps, taken_at: new Date().toISOString() }, field!, false); return { id: String((r as unknown as { id?: string }).id ?? r), name: `test-${shots}.png`, kind: 'photo' as const }; };
  const stretches = [{ code: st.code, road_name: '', max_depth_m: st.max_depth_m === null ? null : Number(st.max_depth_m) }];
  const [f] = await q<{ id: number }>(`INSERT INTO work_fronts (ulb_id, name, ward, planned_start, note, created_by) VALUES (1,$1,$2,$3,$4,$5) RETURNING id`, [`TEST – ${roadName}, part 1`, st.ward, start, NOTE, field]);
  await q('INSERT INTO front_stretches (ulb_id, front_id, stretch_code) VALUES (1,$1,$2)', [f.id, st.code]);
  const event = (kind: string, by: string, rec: string | null = null, note = '') => q('INSERT INTO front_events (ulb_id, front_id, record_id, kind, note, by_user) VALUES (1,$1,$2,$3,$4,$5)', [f.id, rec, kind, note, by]);
  await event('created', field!);
  const record = async (kind: 'baseline' | 'card' | 'clearance', data: object, status: string, by: string, sender: string, decider: string, reason = '') => {
    const front = kind === 'clearance' ? null : f.id, decided = status === 'accepted' || status === 'returned';
    const [r] = await q<{ id: string }>(`INSERT INTO front_records (ulb_id, kind, front_id, ward, status, data, stretches, planned_start, gps, authors, created_by, submitted_by, submitted_at, decided_by, decided_at, reason)
      VALUES (1,$1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8::jsonb,$9::jsonb,$10,$11,now(),$12,$13,$14) RETURNING id`,
      [kind, front, st.ward, status, JSON.stringify(data), JSON.stringify(front ? [st.code] : []), front ? start : null, JSON.stringify(gps), JSON.stringify([...new Set([by, sender])]), by, sender, decided ? decider : null, decided ? new Date().toISOString() : null, reason]);
    if (front) { await event('submitted', sender, r.id); if (decided) await event(status, decider, r.id, reason); }
  };
  if (step !== 'new') {
    const baseline: BaselineData = { surveyed_on: today, roads: [{ name: roadName, stretches: [st.code], surface: 'cc', width_m: 5.5, condition: 'fair', photos: [await photo()] }], drains: 'open', culvert_count: 1, tree_count: 2, utilities_seen: ['water', 'power'],
      buildings_surveyed: 'yes', building_cracks: 'Hairline cracks on the compound wall of one house.', building_photos: [await photo()], note: NOTE };
    complete(baselineMissing(baseline, { stretches }), 'baseline');
    await record('baseline', baseline, step === 'survey sent' ? 'submitted' : 'accepted', field!, field!, engineer!);
    const nocFile = await photo();
    const clearance: ClearanceData = { survey_on: today, participants: ['water', 'power'], nocs: [{ owner: 'water', ref: 'TEST/WW/12', date: today, conditions: 'Hand digging near the 200 mm line.', files: [nocFile] }, { owner: 'power', ref: 'TEST/PW/7', date: today, files: [nocFile] }], note: NOTE };
    complete(clearanceMissing(clearance), 'clearance');
    if (!(await q(`SELECT 1 FROM front_records WHERE ulb_id = 1 AND kind = 'clearance' AND ward = $1 AND package_id = 0`, [st.ward])).length) await record('clearance', clearance, step === 'survey sent' ? 'submitted' : 'accepted', engineer!, engineer!, piu!);
    if (step !== 'survey sent') {
      const pic = await photo();
      const card: CardData = { start_time: '09:00', road_class: 'local', road_owner: 'ulb', flood_prone: 'no', tmp_type: 'standard', crossings: 1, trial_pits_count: 1, trial_photos: [pic], utility_notice_at: told, utilities_marked: 'yes', trees_marked: 'yes', overhead_marked: 'yes', shifting_needed: 'no',
        notice_at: told, notice_methods: ['door', 'printed'], notice_languages: ['te', 'en'], notice_photos: [pic], board_photos: [pic], shops_count: 3, shops_arrangement: 'Planks across the trench in front of each shop.', trees_status: 'permission', trees_ref: 'TEST/FD/3', site_ids: [Number(site.id)], buffer_status: 'na',
        facilities: 'yes', facilities_list: 'Primary school', access_plan: 'One lane stays open; steel plates at the school gate.', note: NOTE };
      complete(cardMissing(card, { planned_start: start, baseline, clearance: true, ward: st.ward, sites: [Number(site.id)] }), 'card');
      await record('card', card, step === 'approved' ? 'accepted' : step === 'card returned' ? 'returned' : 'submitted', field!, engineer!, piu!, step === 'card returned' ? 'The photo of the information board does not show the phone number.' : '');
    }
  }
  made++;
  console.log(`${st.code}  ward ${st.ward}  ${roadName}: ${step}`);
}
await end(`made ${made} test fronts`);
