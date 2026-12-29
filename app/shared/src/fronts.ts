/**
 * Before digging (Draft 11: FR-001 work fronts, F-01 baseline survey, F-05 pre-start card, F-06 ward utility clearance).
 * The choices on the forms, and the rules that say what is still missing. The server and the screens use the same rules.
 */
import { addDays, indiaDate } from './issues.ts';

export type Choice = Record<string, string>;
export const SURFACES: Choice = { cc: 'CC (cement concrete)', bt: 'BT (bituminous)', wbm: 'WBM', gravel: 'Gravel', paver: 'Paver blocks', earthen: 'Earthen' };
export const CONDITIONS: Choice = { good: 'Good', fair: 'Fair', poor: 'Poor' };
export const DRAINS: Choice = { none: 'No drain', open: 'Open drain', covered: 'Covered drain' };
export const UTILITIES_SEEN: Choice = { water: 'Water line', power: 'Power pole or cable', telecom: 'Telecom or OFC', gas: 'Gas', none: 'None' };
export const YES_NO_NA: Choice = { yes: 'Yes', no: 'No', na: 'Not applicable' };
export const YES_NO: Choice = { yes: 'Yes', no: 'No' };
export const OWNERS: Choice = { water: 'Water wing', power: 'TGNPDCL (power)', telecom: 'Telecom / OFC operators', gas: 'Gas' };
export const ROAD_CLASS: Choice = { main: 'Main road', collector: 'Collector road', local: 'Local street or lane' };
export const ROAD_OWNER: Choice = { ulb: 'The municipal corporation', other: 'Another department (R&B, NHAI …)' };
export const TMP_TYPE: Choice = { standard: 'Standard plan', specific: 'Plan made for this site' };
export const NOTICE_METHODS: Choice = { door: 'Door to door', printed: 'Printed notice', loudspeaker: 'Loudspeaker', sms: 'SMS or WhatsApp', newspaper: 'Newspaper' };
export const NOTICE_LANGUAGES: Choice = { te: 'Telugu', en: 'English', ur: 'Urdu' };
export const TREES: Choice = { none: 'No tree is affected', permission: 'Trees are affected, permission obtained' };
export const BUFFER: Choice = { na: 'Not in a heritage or lake buffer', permission: 'In a buffer, permission obtained' };

/** Deeper than this, the buildings along the road are surveyed before digging (metres). */
export const DEEP_M = 1.2;
/** Photos of the baseline are taken within this distance of the stretches (metres). */
export const PHOTO_NEAR_M = 200;
/** Notices are given at least this long before work starts (SS-11, SS-12; still "Proposed" in Draft 11). */
export const NOTICE_HOURS = 48;
/** An approved card not used this many days after its planned start needs a fresh notice and a new card. */
export const CARD_UNUSED_DAYS = 30;
/** The baseline should be accepted this many days before the planned start. */
export const BASELINE_LEAD_DAYS = 14;
/** Working days the PIU has to decide a card, and after which it is reminded. */
export const CARD_DECIDE_DAYS = 3;
export const CARD_REMIND_DAYS = 2;

export type FrontRecordKind = 'baseline' | 'card' | 'clearance';
export type FrontRecordStatus = 'draft' | 'submitted' | 'accepted' | 'returned' | 'superseded';
export const RECORD_LABEL: Record<FrontRecordKind, string> = { baseline: 'Baseline survey', card: 'Pre-start card', clearance: 'Ward utility clearance' };
export const recordStatusLabel = (kind: FrontRecordKind, s: FrontRecordStatus) =>
  s === 'accepted' ? (kind === 'card' ? 'Approved' : 'Accepted') : { draft: 'Draft', submitted: kind === 'baseline' ? 'To be accepted' : 'With the PIU', returned: 'Returned', superseded: 'Replaced' }[s];

export interface FrontFile { id: string; name: string; kind: 'photo' | 'document' }
export interface BaselineRoad { name?: string; stretches?: string[]; surface?: string; width_m?: number | null; condition?: string; photos?: FrontFile[] }
export interface BaselineData {
  surveyed_on?: string; roads?: BaselineRoad[]; drains?: string; culvert_count?: number | null; tree_count?: number | null; utilities_seen?: string[];
  video?: FrontFile[]; buildings_surveyed?: string; building_cracks?: string; building_photos?: FrontFile[]; note?: string;
}
export interface Noc { owner?: string; ref?: string; date?: string; conditions?: string; files?: FrontFile[] }
export interface ClearanceData { survey_on?: string; participants?: string[]; nocs?: Noc[]; map_files?: FrontFile[]; note?: string }
export interface CardData {
  start_time?: string; road_class?: string; road_owner?: string; flood_prone?: string;
  tmp_type?: string; tmp_files?: FrontFile[]; police_ref?: string; police_date?: string; police_files?: FrontFile[]; diversion_route?: string;
  owner_ref?: string; owner_date?: string; owner_files?: FrontFile[];
  crossings?: number | null; trial_pits_count?: number | null; trial_photos?: FrontFile[]; utility_notice_at?: string; utilities_marked?: string; trees_marked?: string; overhead_marked?: string;
  shifting_needed?: string; shifting_done?: string;
  notice_at?: string; notice_methods?: string[]; notice_languages?: string[]; notice_photos?: FrontFile[]; board_photos?: FrontFile[]; shops_count?: number | null; shops_arrangement?: string;
  trees_status?: string; trees_ref?: string; site_ids?: number[]; buffer_status?: string; buffer_ref?: string;
  facilities?: string; facilities_list?: string; access_plan?: string; note?: string;
  /** set by the PIU when it approves work in the monsoon at a place that floods */ monsoon_approved?: boolean;
}

/** One thing that is still missing: the section of the form it belongs to, and what to do. */
export interface Missing { section: string; text: string; /** who puts it right: the person filling the form, or someone else first */ own: boolean }
export const CARD_SECTIONS: Choice = {
  start: 'The work', traffic: '1. Traffic', utilities: '2. Utilities', notice: '3. Notice to residents', trees: '4. Trees, waste and buffers', baseline: '5. Baseline survey', access: '6. Hospitals, schools and access', monsoon: '7. Monsoon',
};
export const BASELINE_SECTIONS: Choice = { survey: 'The survey', roads: 'Roads', around: 'Along the road', buildings: 'Buildings' };

const blank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length);
const list = (o: Choice, keys: string[]) => keys.map((k) => o[k]).join(', ');

export interface FrontStretch { code: string; road_name: string; max_depth_m: number | null }
export const deepOnes = (st: FrontStretch[]) => st.filter((s) => (s.max_depth_m ?? 0) > DEEP_M);

/** What the server knows about a photo: where it was taken against the front's stretches (null = no location in it). */
export type PhotoPlaces = Record<string, number | null>;

export function baselineMissing(d: BaselineData, ctx: { stretches: FrontStretch[]; photos?: PhotoPlaces; today?: string }): Missing[] {
  const out: Missing[] = [];
  const need = (section: string, bad: unknown, text: string) => { if (bad) out.push({ section, text, own: true }); };
  const today = ctx.today ?? indiaDate();
  need('survey', blank(d.surveyed_on), 'Give the date of the survey.');
  need('survey', d.surveyed_on && d.surveyed_on > today, 'The survey date is in the future.');
  const roads = d.roads ?? [];
  need('roads', !roads.length, 'Add at least one road.');
  const codes = new Set(ctx.stretches.map((s) => s.code));
  const seen = new Map<string, number>();
  roads.forEach((r, i) => {
    const n = r.name?.trim() || `Road ${i + 1}`;
    need('roads', blank(r.name), `Road ${i + 1}: give its name.`);
    need('roads', !(r.stretches ?? []).some((c) => codes.has(c)), `${n}: choose the work stretches on it.`);
    need('roads', !SURFACES[r.surface ?? ''], `${n}: choose the surface.`);
    need('roads', !((r.width_m ?? 0) >= 1 && (r.width_m ?? 0) <= 60), `${n}: give the width, between 1 and 60 m.`);
    need('roads', !CONDITIONS[r.condition ?? ''], `${n}: choose the condition.`);
    need('roads', blank(r.photos), `${n}: add a photo.`);
    const far = (r.photos ?? []).filter((p) => (ctx.photos?.[p.id] ?? 0) > PHOTO_NEAR_M);
    need('roads', far.length, `${n}: ${far.length === 1 ? 'a photo was' : `${far.length} photos were`} taken more than ${PHOTO_NEAR_M} m from the work stretches. Replace ${far.length === 1 ? 'it' : 'them'}.`);
    for (const c of r.stretches ?? []) seen.set(c, (seen.get(c) ?? 0) + 1);
  });
  if (roads.length) for (const s of ctx.stretches) {
    need('roads', !seen.has(s.code), `Work stretch ${s.code} is not on any road of the survey.`);
    need('roads', (seen.get(s.code) ?? 0) > 1, `Work stretch ${s.code} is on more than one road.`);
  }
  need('around', !DRAINS[d.drains ?? ''], 'Say whether there are drains.');
  need('around', blank(d.culvert_count), 'Give the number of culverts (0 if none).');
  need('around', blank(d.tree_count), 'Give the number of trees (0 if none).');
  need('around', blank(d.utilities_seen), 'Tick the utilities seen, or “None”.');
  need('around', d.utilities_seen?.includes('none') && d.utilities_seen.length > 1, 'Utilities seen: “None” cannot be ticked together with others.');
  const deep = deepOnes(ctx.stretches);
  need('buildings', !YES_NO_NA[d.buildings_surveyed ?? ''], 'Say whether the buildings along the road were surveyed.');
  if (deep.length) {
    need('buildings', d.buildings_surveyed && d.buildings_surveyed !== 'yes', `The buildings must be surveyed: ${deep.map((s) => s.code).join(', ')} will be dug deeper than ${DEEP_M} m.`);
    need('buildings', blank(d.building_cracks), 'Describe the cracks seen in the buildings, or write “none seen”.');
    need('buildings', blank(d.building_photos), 'Add a photo of the buildings.');
  }
  return out;
}

export function clearanceMissing(d: ClearanceData, ctx: { today?: string } = {}): Missing[] {
  const out: Missing[] = [];
  const need = (section: string, bad: unknown, text: string) => { if (bad) out.push({ section, text, own: true }); };
  const today = ctx.today ?? indiaDate();
  need('survey', blank(d.survey_on), 'Give the date of the joint survey.');
  need('survey', d.survey_on && d.survey_on > today, 'The survey date is in the future.');
  need('survey', blank(d.participants), 'Tick the utility owners who took part.');
  const nocs = d.nocs ?? [];
  for (const p of d.participants ?? []) need('nocs', !nocs.some((n) => n.owner === p), `${OWNERS[p]}: add the no-objection letter (NOC).`);
  nocs.forEach((n, i) => {
    const name = OWNERS[n.owner ?? ''] ?? `NOC ${i + 1}`;
    need('nocs', !OWNERS[n.owner ?? ''], `NOC ${i + 1}: choose the owner.`);
    need('nocs', n.owner && nocs.findIndex((x) => x.owner === n.owner) !== i, `${name}: only one NOC for each owner.`);
    need('nocs', blank(n.ref), `${name}: give the reference number of the NOC.`);
    need('nocs', blank(n.date), `${name}: give the date of the NOC.`);
    need('nocs', n.date && n.date > today, `${name}: the date of the NOC is in the future.`);
    need('nocs', blank(n.files), `${name}: attach the NOC.`);
  });
  return out;
}

/** A date and time typed on a form (India time) as a moment. */
export const indiaMoment = (s: string) => Date.parse(`${s.length === 10 ? `${s}T00:00` : s}:00+05:30`);
/** 1 June to 30 September. */
export const inMonsoon = (date: string) => date.slice(5) >= '06-01' && date.slice(5) <= '09-30';
export const needsMonsoon = (d: CardData, start: string) => d.flood_prone === 'yes' && inMonsoon(start);
export const busyRoad = (d: CardData) => d.road_class === 'main' || d.road_class === 'collector';

export interface CardCtx {
  planned_start: string; /** the baseline in force, if one is accepted */ baseline: BaselineData | null; /** what is wrong with it now (a stretch added later) */ baseline_gaps?: Missing[];
  clearance: boolean; ward: number; package_name?: string; /** designated waste sites in use */ sites: number[];
  /** the notice of an earlier card that was approved but never used */ old_notice?: string; now?: number;
}

/** What is still missing on a pre-start card, section by section. */
export function cardMissing(d: CardData, c: CardCtx): Missing[] {
  const out: Missing[] = [];
  const need = (section: string, bad: unknown, text: string, own = true) => { if (bad) out.push({ section, text, own }); };
  const now = c.now ?? Date.now(), today = indiaDate(new Date(now));
  const start = indiaMoment(`${c.planned_start}T${/^\d\d:\d\d$/.test(d.start_time ?? '') ? d.start_time : '00:00'}`);
  const dated = (section: string, v: string | undefined, what: string) => { need(section, blank(v), `Give the date of ${what}.`); need(section, v && v > today, `The date of ${what} is in the future.`); };
  const early = (section: string, v: string | undefined, who: string) => {
    if (blank(v)) return need(section, true, `Say when ${who} were told.`);
    const at = indiaMoment(v!);
    if (at > now) return need(section, true, `The notice to ${who} is dated in the future. Record it once it is given.`);
    need(section, start - at < NOTICE_HOURS * 3600_000, `The notice to ${who} must be given at least ${NOTICE_HOURS} hours before work starts.`);
  };

  need('start', !/^\d\d:\d\d$/.test(d.start_time ?? ''), 'Give the time at which work starts on the first day.');
  need('start', !ROAD_CLASS[d.road_class ?? ''], 'Choose the kind of road.');
  need('start', !ROAD_OWNER[d.road_owner ?? ''], 'Say who owns the road.');
  need('start', !YES_NO[d.flood_prone ?? ''], 'Say whether the place floods in the monsoon.');
  need('start', today > addDays(c.planned_start, CARD_UNUSED_DAYS), `The planned start is more than ${CARD_UNUSED_DAYS} days ago. Set a new date on the front.`);

  need('traffic', !TMP_TYPE[d.tmp_type ?? ''], 'Choose the traffic management plan.');
  need('traffic', d.tmp_type === 'specific' && blank(d.tmp_files), 'Attach the traffic plan made for this site.');
  if (busyRoad(d)) {
    need('traffic', blank(d.police_ref), 'Give the reference of the traffic police permission (needed on main and collector roads).');
    dated('traffic', d.police_date, 'the police permission');
    need('traffic', blank(d.police_files), 'Attach the police permission.');
    need('traffic', blank(d.diversion_route), 'Describe the diversion route.');
  }
  if (d.road_owner === 'other') {
    need('traffic', blank(d.owner_ref), 'Give the reference of the road owner’s permission.');
    dated('traffic', d.owner_date, 'the road owner’s permission');
    need('traffic', blank(d.owner_files), 'Attach the road owner’s permission.');
  }

  need('utilities', !c.clearance, `The utility clearance of ward ${c.ward}${c.package_name ? ` (${c.package_name})` : ''} is not accepted by the PIU yet.`, false);
  need('utilities', blank(d.crossings), 'Give the number of utility crossings marked on the road (0 if none).');
  need('utilities', blank(d.trial_pits_count), 'Give the number of trial pits (0 if none).');
  need('utilities', (d.trial_photos?.length ?? 0) < (d.crossings ?? 0), `Add at least one trial-pit photo for each marked crossing (${d.trial_photos?.length ?? 0} of ${d.crossings ?? 0}).`);
  early('utilities', d.utility_notice_at, 'the utility owners');
  for (const [v, what] of [[d.utilities_marked, 'Utilities marked on the road'], [d.trees_marked, 'Trees to be protected are marked'], [d.overhead_marked, 'Zone under overhead lines is marked']] as const) {
    need('utilities', !YES_NO_NA[v ?? ''], `${what}: choose Yes, No or Not applicable.`);
    need('utilities', v === 'no', `${what}: this must be done before work starts.`);
  }
  need('utilities', !YES_NO[d.shifting_needed ?? ''], 'Say whether a utility has to be shifted.');
  need('utilities', d.shifting_needed === 'yes' && d.shifting_done !== 'yes', 'The utility must be shifted before work starts.');

  early('notice', d.notice_at, 'the residents');
  need('notice', d.notice_at && c.old_notice && d.notice_at <= c.old_notice, 'The earlier card was not used in time, so a fresh notice is needed. This is the old one.');
  need('notice', blank(d.notice_methods), 'Tick how the notice was given.');
  const lang = ['te', 'en'].filter((l) => !d.notice_languages?.includes(l));
  need('notice', lang.length, `The notice must be in Telugu and English (missing: ${list(NOTICE_LANGUAGES, lang)}).`);
  need('notice', blank(d.notice_photos), 'Add a photo of the notice.');
  need('notice', blank(d.board_photos), 'Add a photo of the information board at the site.');
  need('notice', blank(d.shops_count), 'Give the number of shops and vendors affected (0 if none).');
  need('notice', (d.shops_count ?? 0) > 0 && blank(d.shops_arrangement), 'Say what is arranged for the shops and vendors.');

  const trees = c.baseline?.tree_count ?? 0;
  need('trees', !TREES[d.trees_status ?? ''], 'Say whether trees are affected.');
  need('trees', trees > 0 && d.trees_status === 'none', `The baseline counted ${trees} tree${trees === 1 ? '' : 's'}: choose the permission and give its reference.`);
  need('trees', d.trees_status === 'permission' && blank(d.trees_ref), 'Give the reference of the tree permission.');
  need('trees', !(d.site_ids ?? []).some((s) => c.sites.includes(s)), 'Choose at least one designated waste site for the surplus soil and debris.');
  need('trees', !BUFFER[d.buffer_status ?? ''], 'Say whether the place is in a heritage or lake buffer.');
  need('trees', d.buffer_status === 'permission' && blank(d.buffer_ref), 'Give the reference of the buffer permission.');

  need('baseline', !c.baseline, 'The baseline survey of this front is not accepted yet.', false);
  if (c.baseline && c.baseline_gaps?.length) need('baseline', true, `The baseline no longer matches the front. ${c.baseline_gaps[0].text} Do a new survey.`, false);

  need('access', !YES_NO[d.facilities ?? ''], 'Say whether there is a hospital, school, fire station or the like on the road.');
  need('access', d.facilities === 'yes' && blank(d.facilities_list), 'Name the hospitals, schools and other places.');
  need('access', d.facilities === 'yes' && blank(d.access_plan), 'Say how people and ambulances will reach them.');
  return out;
}

/** The day `n` working days after a day (Sundays are not working days). */
export function addWorkingDays(date: string, n: number): string {
  let d = date;
  while (n > 0) { d = addDays(d, 1); if (new Date(`${d}T00:00:00Z`).getUTCDay() !== 0) n--; }
  return d;
}
