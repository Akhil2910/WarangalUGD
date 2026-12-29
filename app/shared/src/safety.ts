/**
 * Weekly work-zone check and night check (Draft 11: F-12, section 7.1). Used by the form and by the server.
 * A work front needs one check in every week (Monday to Sunday) in which one of its stretches is open: from its first cut
 * until the road is built again and reopened. Each No raises one issue, to be put right at once.
 */
import type { WorkStatus } from './status.ts';
import { addDays } from './issues.ts';
import { DEEP_M, type FrontFile, type Missing } from './fronts.ts';

export type Answer = 'yes' | 'no' | 'na';
export interface CheckItem { no: number; text: string; ind: string; group: string; /** when "Not applicable" may be answered */ na?: string }
export const CHECK_ITEMS: CheckItem[] = [
  { no: 1, group: 'Public safety', ind: 'W-02', text: 'Barricading runs all along the open trench, with reflective tape' },
  { no: 2, group: 'Public safety', ind: 'W-02', text: 'Warning signs and diversion boards are in place, with trained traffic marshals at diversions and site entrances' },
  { no: 3, group: 'Public safety', ind: 'W-02', text: 'Night lights or blinkers are in place and working' },
  { no: 4, group: 'Public safety', ind: 'W-02', text: 'Every manhole and chamber is covered or barricaded' },
  { no: 5, group: 'Public safety', ind: 'W-02', text: 'There is a pedestrian path at least 1 m wide and free of steps, with handrails where it crosses the trench' },
  { no: 6, group: 'Worker safety', ind: 'W-03', text: 'Trenches deeper than 1.2 m (or shallower in fill, wet or black cotton soil) are supported, and have a ladder', na: 'no such trench is open' },
  { no: 7, group: 'Worker safety', ind: 'W-03', text: 'Soil heaps, machines and vehicles are kept back from the trench edge' },
  { no: 8, group: 'Worker safety', ind: 'W-03', text: 'Pumps and power tools have earth-leakage protection', na: 'none are used' },
  { no: 9, group: 'Environment', ind: 'W-08', text: 'No soil, gravel, debris or waste in any drain, nala, lake or tank' },
  { no: 10, group: 'Environment', ind: 'W-08', text: 'No surplus soil or waste left on site or at the roadside for more than 48 hours' },
  { no: 11, group: 'Environment', ind: 'W-08', text: 'Heaps are covered or sprinkled, and dust is kept down' },
  { no: 12, group: 'Environment', ind: 'W-08', text: 'Water standing in trenches is pumped out through a silt trap, not into a lake or tank', na: 'no water is standing' },
  { no: 13, group: 'Environment', ind: 'W-08', text: 'Fuel and oil stand on a base that holds spills, with a spill kit', na: 'none is kept on site' },
  { no: 14, group: 'Citizens', ind: 'W-01', text: 'The site board is up in Telugu and English, and any water or power shut-off since the last check was announced in time (48 hours; 72 hours for power)' },
  { no: 15, group: 'Citizens', ind: 'W-07', text: 'The way to any hospital, school or other essential facility nearby is open', na: 'there is none nearby' },
  { no: 16, group: 'Worker safety', ind: 'W-03', text: 'Every worker seen wears full protective gear: helmet, safety boots, reflective vest; gloves and gumboots for sewer work', na: 'no worker was there' },
  { no: 17, group: 'Worker safety', ind: 'W-03', text: 'At every deep trench: a valid permit for the day at the spot, its conditions met, and the trench inspected before entry and after rain', na: 'no deep trench is open' },
  { no: 18, group: 'Worker safety', ind: 'W-03', text: 'Wherever someone is in a manhole, chamber, wet well or sump: a valid permit at the opening, gas readings within limits, a monitor worn, ventilation running and a person standing by outside', na: 'nobody is in such a place' },
];
export const CHECK_GROUPS = ['Public safety', 'Worker safety', 'Environment', 'Citizens'];
/** Two more things a check can find wrong, each raising an issue like an item answered No. */
export const EXTRA_FAULTS = { length: 'More than 100 m of trench open without the Engineer’s written approval', bypass: 'Tie-in into a live sewer without bypass pumping' } as const;
export const faultText = (key: string) => (key in EXTRA_FAULTS ? EXTRA_FAULTS[key as keyof typeof EXTRA_FAULTS] : `Item ${key}: ${CHECK_ITEMS.find((i) => String(i.no) === key)?.text ?? ''}`);

export const OPEN_TRENCH_LIMIT_M = 100; // SS-62

export const NIGHT_CHECKS_PER_ZONE = 2;
export const CHECK_PHOTOS_MIN = 2;
export const PERMIT_TYPES = { deep: 'Deep trench', confined: 'Confined space' } as const;

export interface CheckPermit { type?: string; number?: string; location?: string; photos?: FrontFile[] }
export interface CheckData {
  answers?: Record<string, { a?: Answer; remark?: string; stretch?: string }>;
  deep_open?: 'yes' | 'no'; confined?: 'yes' | 'no'; tie_in?: 'yes' | 'no'; bypass_ok?: 'yes' | 'no';
  open_trench_m?: number | null; approval_ref?: string; workers_seen?: number | null; without_ppe?: number | null;
  permits?: CheckPermit[]; photos?: FrontFile[]; work_stopped?: 'yes' | 'no'; note?: string;
}

const said = (v?: string) => !!v?.trim();
export function checkMissing(d: CheckData, night: boolean): Missing[] {
  const out: Missing[] = [];
  const need = (ok: boolean, section: string, text: string) => { if (!ok) out.push({ section, text, own: true }); };
  const at = (n: number) => d.answers?.[n]?.a;
  if (night) need(d.work_stopped === 'yes', 'site', 'A night check is made after work has stopped for the day.');
  need(!!d.deep_open, 'site', 'Is a trench deeper than 1.2 m open (or a shallower one in fill, wet or black cotton soil)?');
  need(!!d.confined, 'site', 'Is anybody in a manhole, chamber, wet well or sump?');
  need(!!d.tie_in, 'site', 'Is a tie-in into a live sewer going on?');
  if (d.tie_in === 'yes') { need(!!d.bypass_ok, 'site', 'Is bypass pumping in place for the tie-in?'); need(d.confined === 'yes', 'site', 'A tie-in into a live sewer is work in a confined space: answer that somebody is in one.'); }
  need(typeof d.open_trench_m === 'number', 'site', 'Length of trench open now.');
  need(typeof d.workers_seen === 'number', 'site', 'Number of workers seen.');
  need(typeof d.without_ppe === 'number', 'site', 'Number of workers without full protective gear (0 if none).');
  if (typeof d.workers_seen === 'number' && typeof d.without_ppe === 'number') need(d.without_ppe <= d.workers_seen, 'site', 'Workers without protective gear cannot be more than the workers seen.');
  for (const i of CHECK_ITEMS) {
    const x = d.answers?.[i.no];
    if (!x?.a) { need(false, i.group, `Item ${i.no}: not answered.`); continue; }
    if (x.a === 'na') need(!!i.na, i.group, `Item ${i.no} has to be answered Yes or No.`);
    if (x.a === 'no') need(said(x.remark), i.group, `Item ${i.no}: say what is wrong.`);
  }
  // the items that hang on the questions above
  const tied = (n: number, applies: boolean | null, what: string) => { const a = at(n); if (a && applies !== null) need((a === 'na') !== applies, 'Worker safety', applies ? `Item ${n} applies: ${what}. Answer Yes or No.` : `Item ${n} is “Not applicable”: ${what}.`); };
  const deep = d.deep_open ? d.deep_open === 'yes' : null;
  tied(6, deep, deep ? 'a deep trench is open' : 'no deep trench is open');
  tied(17, deep, deep ? 'a deep trench is open' : 'no deep trench is open');
  tied(18, d.confined ? d.confined === 'yes' : null, d.confined === 'yes' ? 'somebody is in a confined space' : 'nobody is in a confined space');
  if (typeof d.workers_seen === 'number') tied(16, d.workers_seen > 0, d.workers_seen > 0 ? 'workers were seen' : 'no worker was seen');
  if (at(16) === 'yes') need(!d.without_ppe, 'Worker safety', 'Item 16 is No when a worker is without full protective gear.');
  if (at(16) === 'no') need((d.without_ppe ?? 0) > 0, 'site', 'Item 16 is No: count the workers without full protective gear.');
  for (const p of d.permits ?? []) need(said(p.type) && said(p.number) && said(p.location) && !!p.photos?.length, 'permits', 'Each permit needs its kind, number, place and a photo.');
  for (const [n, type] of [[17, 'deep'], [18, 'confined']] as const) if (at(n) === 'yes') need((d.permits ?? []).some((p) => p.type === type), 'permits', `Item ${n} is Yes: add the ${PERMIT_TYPES[type].toLowerCase()} permit you saw.`);
  need((d.photos?.length ?? 0) >= CHECK_PHOTOS_MIN, 'photos', `At least ${CHECK_PHOTOS_MIN} photos of the site.`);
  return out;
}

/** What the check found wrong: the item number, "length" or "bypass", with the remark. */
export function checkFaults(d: CheckData): { key: string; text: string; remark: string; stretch?: string }[] {
  const out = CHECK_ITEMS.filter((i) => d.answers?.[i.no]?.a === 'no').map((i) => ({ key: String(i.no), text: faultText(String(i.no)), remark: d.answers![i.no].remark ?? '', stretch: d.answers![i.no].stretch }));
  if ((d.open_trench_m ?? 0) > OPEN_TRENCH_LIMIT_M && !said(d.approval_ref)) out.push({ key: 'length', text: EXTRA_FAULTS.length, remark: `${d.open_trench_m} m open`, stretch: undefined });
  if (d.tie_in === 'yes' && d.bypass_ok === 'no') out.push({ key: 'bypass', text: EXTRA_FAULTS.bypass, remark: 'Found at the check', stretch: undefined });
  return out;
}

/** The Monday of the week of a day. */
export const weekOf = (d: string) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));

/** Is this stretch open: dug, and the road not yet built again and reopened? */
export function stretchLive(stage: number, s: Pick<WorkStatus, 'cutting' | 'restoration' | 'motorability'>): boolean {
  if (stage >= 7) return false;
  if (stage < 1 && s.cutting === 'none') return false;
  return !(s.restoration === 'done' && s.motorability !== 'not_motorable');
}
/** A trench deeper than 1.2 m open on this stretch, as far as the app knows: dug and not yet back-filled. */
export const deepOpen = (stage: number, s: Pick<WorkStatus, 'cutting'>, depth: number | null) => (depth ?? 0) > DEEP_M && (stage === 1 || stage === 2 || stage === 3 || (stage < 1 && (s.cutting === 'road_cut' || s.cutting === 'trench_open')));

/**
 * The weeks (their Mondays) that need a check, for a front open since a day. A front first dug on a Saturday or Sunday
 * needs its first check in the next week.
 */
export function weeksDue(since: string, today: string): string[] {
  const first = weekOf(since) === weekOf(addDays(since, 2)) ? weekOf(since) : addDays(weekOf(since), 7);
  const out: string[] = [];
  for (let w = first; w <= weekOf(today); w = addDays(w, 7)) out.push(w);
  return out;
}
