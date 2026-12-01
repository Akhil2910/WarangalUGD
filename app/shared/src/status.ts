/**
 * Work status of a road stretch (brief §6.2-6.8): 18 field items in 6 buckets, road types with their
 * restoration wording, the derived stage (map colour), validation, approval and the change list for history.
 */

/**
 * Stages of the civil works, in order (Pass Rules Draft 9, section 1), worked out from the status recorded on the
 * stretch. "Dug" and "Trench open" share one update; "Motorable" is the tick added the day the stretch is rolled;
 * "Road laid" runs from the start of restoration until it is decided; after approval the stretch is finished and
 * any later cut is a re-cut (with a reason) that starts it again from "Dug".
 */
export const STAGES = [
  { key: 'not_started', no: '0', label: 'Before digging', short: 'Before digging', color: '#94a3b8', what: 'The front is planned: utilities surveyed, roads recorded, front-opening card approved.' },
  { key: 'dug', no: '1', label: 'Dug (road cut)', short: 'Dug', color: '#c084fc', what: 'The road surface is cut. The date of the cut starts the back-fill clock.' },
  { key: 'trench_open', no: '2', label: 'Trench open', short: 'Trench open', color: '#6366f1', what: 'The trench is dug. Its depth and soil decide the extra rules for deep trenches.' },
  { key: 'pipe_laid', no: '3', label: 'Pipe laid', short: 'Pipe laid', color: '#0ea5e9', what: 'The pipe is laid on its bedding, the manholes are built and the stretch is tested.' },
  { key: 'backfilled', no: '4', label: 'Back-filled', short: 'Back-filled', color: '#f97316', what: 'The trench is back-filled in compacted layers.' },
  { key: 'motorable', no: '5', label: 'Motorable (rolled)', short: 'Motorable', color: '#eab308', what: 'The back-fill is rolled and the road left motorable.' },
  { key: 'road_laid', no: '6', label: 'Road laid, decision awaited', short: 'Road laid', color: '#a3e635', what: 'The road is built again (CC cured); then the restoration is decided.' },
  { key: 'completed', no: 'After', label: 'Finished (restoration approved)', short: 'Finished', color: '#16a34a', what: 'The stretch is finished; any later cut is a re-cut. Each connection is inspected after commissioning.' },
] as const;
export type StageKey = (typeof STAGES)[number]['key'];
export const stageLabel = (k: string) => STAGES.find((s) => s.key === k)?.label ?? k;

/** Road types; each has the same 3 restoration steps, worded for the type ("" = no middle step). */
export const ROAD_TYPES = [
  { key: 'cc', label: 'CC (cement concrete)', steps: ['CC restoration pending', 'CC laid, curing not done', 'CC laid, curing done'] },
  { key: 'bt', label: 'BT (bituminous)', steps: ['BT restoration pending', 'Base course laid, BT not done', 'BT surface laid'] },
  { key: 'gravel', label: 'Gravel / WBM', steps: ['Gravel restoration pending', 'Gravel laid, not compacted', 'Gravel laid and compacted'] },
  { key: 'earthen', label: 'Earthen', steps: ['Levelling pending', '', 'Levelled and compacted'] },
  { key: 'paver', label: 'Paver / tile', steps: ['Paver restoration pending', 'Pavers relaid, joints not filled', 'Pavers relaid and finished'] },
  { key: 'brick', label: 'Brick paving', steps: ['Brick paving restoration pending', 'Bricks relaid, joints not filled', 'Bricks relaid and finished'] },
] as const;
export type RoadType = (typeof ROAD_TYPES)[number]['key'];
export const roadType = (k: string | null | undefined) => ROAD_TYPES.find((r) => r.key === k);

export const PIPELINE = [
  { key: 'not_started', label: 'Not started' },
  { key: 'partly', label: 'Partly laid' },
  { key: 'laid', label: 'Laid' },
] as const;
export const CUTTING = [
  { key: 'none', label: 'Road not cut' },
  { key: 'road_cut', label: 'Road cut' },
  { key: 'trench_open', label: 'Trench open' },
  { key: 'backfilled', label: 'Back-filled' },
] as const;
/** Restoration step: not_due (before back-fill) → pending → middle → done. */
export const RESTORATION = ['not_due', 'pending', 'middle', 'done'] as const;
export const MOTORABILITY = [
  { key: 'motorable', label: 'Motorable', color: '#16a34a' },
  { key: 'difficulty', label: 'Motorable with difficulty', color: '#f59e0b' },
  { key: 'not_motorable', label: 'Not motorable', color: '#dc2626' },
] as const;
export const APPROVAL = [
  { key: 'none', label: 'Not asked' },
  { key: 'pending', label: 'Awaiting approval' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected', label: 'Rejected' },
] as const;

export type Pipeline = (typeof PIPELINE)[number]['key'];
export type Cutting = (typeof CUTTING)[number]['key'];
export type Restoration = (typeof RESTORATION)[number];
export type Motorability = (typeof MOTORABILITY)[number]['key'];
/** Soil met in the trench (fill, wet and black cotton soil need support at any depth). */
export const SOILS = [
  { key: 'normal', label: 'Normal / firm soil' },
  { key: 'murrum', label: 'Murrum / gravel' },
  { key: 'rock', label: 'Rock' },
  { key: 'fill', label: 'Filled-up ground' },
  { key: 'wet', label: 'Wet / water-logged' },
  { key: 'black_cotton', label: 'Black cotton soil' },
] as const;
export type Soil = (typeof SOILS)[number]['key'];
/** Deeper than this (m) a trench needs support, a ladder and a permit (ESIA; SS-16). */
export const DEEP_TRENCH_M = 1.2;
const WEAK_SOILS: string[] = ['fill', 'wet', 'black_cotton'];
export type Approval = (typeof APPROVAL)[number]['key'];

export interface WorkStatus {
  // A Sewer work (items 1-5)
  pipeline: Pipeline;
  pipe_laid_m: number | null;
  manholes_built: number;
  ics_built: number;
  // B Road cutting (6-8)
  cutting: Cutting;
  cut_length_m: number | null;
  // C Road restoration (9-11; approval, item 12, is kept on the stretch)
  road_type: RoadType | null;
  restoration: Restoration;
  // D Motorability (13)
  motorability: Motorability;
  // Stages (Draft 9): trench depth and soil (at trench open), rolled-and-motorable tick (after back-fill), re-cuts
  trench_depth_m: number | null;
  soil: Soil | null;
  rolled: boolean;
  recuts: number;
  // E Utilities (14-16)
  taps_broken: number;
  taps_restored: number;
  leaks: number;
  leaks_fixed: number;
  drain_clogged: boolean;
  // F Hazards (17-18)
  stagnation: boolean;
  potholes: boolean;
  uneven_backfill: boolean;
}

export const EMPTY_STATUS: WorkStatus = {
  pipeline: 'not_started', pipe_laid_m: null, manholes_built: 0, ics_built: 0,
  cutting: 'none', cut_length_m: null, road_type: null, restoration: 'not_due', motorability: 'motorable',
  trench_depth_m: null, soil: null, rolled: false, recuts: 0,
  taps_broken: 0, taps_restored: 0, leaks: 0, leaks_fixed: 0, drain_clogged: false,
  stagnation: false, potholes: false, uneven_backfill: false,
};

export const STATUS_LABELS: Record<keyof WorkStatus, string> = {
  pipeline: 'Pipeline', pipe_laid_m: 'Pipe laid (m)', manholes_built: 'Manholes built', ics_built: 'Inspection chambers built',
  cutting: 'Road cutting', cut_length_m: 'Cut length (m)', road_type: 'Road type', restoration: 'Restoration',
  motorability: 'Motorability', trench_depth_m: 'Trench depth (m)', soil: 'Soil', rolled: 'Rolled and left motorable', recuts: 'Re-cuts',
  taps_broken: 'Tap connections broken', taps_restored: 'Tap connections restored',
  leaks: 'Water pipe leakages', leaks_fixed: 'Leakages fixed', drain_clogged: 'Drain clogged with gravel',
  stagnation: 'Water stagnation', potholes: 'Potholes in trench', uneven_backfill: 'Uneven back-fill',
};

/** Restoration wording for the road type. */
export function restorationLabel(s: Pick<WorkStatus, 'road_type' | 'restoration'>): string {
  if (s.restoration === 'not_due') return 'Restoration not due yet';
  const rt = roadType(s.road_type);
  const i = RESTORATION.indexOf(s.restoration) - 1;
  if (!rt) return ['Restoration pending (road type not chosen)', 'Restoration under way', 'Restoration done'][i];
  return rt.steps[i] || rt.steps[2];
}

/** Value of one status item, in words (for history and tags). */
export function statusValueLabel(k: keyof WorkStatus, v: unknown, s?: WorkStatus): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (k === 'pipeline') return PIPELINE.find((x) => x.key === v)?.label ?? String(v);
  if (k === 'cutting') return CUTTING.find((x) => x.key === v)?.label ?? String(v);
  if (k === 'road_type') return roadType(v as string)?.label ?? String(v);
  if (k === 'motorability') return MOTORABILITY.find((x) => x.key === v)?.label ?? String(v);
  if (k === 'soil') return SOILS.find((x) => x.key === v)?.label ?? String(v);
  if (k === 'restoration') return restorationLabel({ road_type: s?.road_type ?? null, restoration: v as Restoration });
  return String(v);
}

/** A trench that needs support, a ladder and a permit: deeper than 1.2 m, or in fill, wet or black cotton soil. */
export const isDeepTrench = (s: Pick<WorkStatus, 'trench_depth_m' | 'soil'>) => (s.trench_depth_m ?? 0) > DEEP_TRENCH_M || WEAK_SOILS.includes(s.soil ?? '');

/** Cutting a road whose restoration was done (or approved) again: a re-cut, which needs a reason. */
export const isRecut = (prev: WorkStatus, next: WorkStatus) => prev.restoration === 'done' && (next.cutting === 'road_cut' || next.cutting === 'trench_open');

/** Back-filling makes restoration due: "not due" becomes "pending" automatically. */
export function normaliseStatus(raw: WorkStatus): WorkStatus {
  const out = { ...EMPTY_STATUS, ...raw };
  // the road is open again (a re-cut): restoration and the rolled tick start again
  if (out.cutting === 'road_cut' || out.cutting === 'trench_open') { if (out.restoration !== 'not_due') out.restoration = 'not_due'; }
  if (out.cutting !== 'backfilled') out.rolled = false;
  if (out.cutting === 'backfilled' && out.restoration === 'not_due') out.restoration = 'pending';
  if (out.pipeline !== 'partly') out.pipe_laid_m = null;
  if (out.cutting === 'none') out.cut_length_m = null;
  if (out.road_type === 'earthen' && out.restoration === 'middle') out.restoration = 'done'; // no middle step
  return out;
}

/** The stage of the works (Draft 9 order), from the status. The same rule is in migration 018 for existing stretches. */
export function deriveStage(s: WorkStatus, approval: Approval): StageKey {
  if (s.restoration === 'done' && approval === 'approved') return 'completed';
  if (s.restoration === 'middle' || s.restoration === 'done') return 'road_laid';
  if (s.cutting === 'backfilled' || s.restoration === 'pending') return s.rolled ? 'motorable' : 'backfilled';
  if (s.pipeline === 'laid') return 'pipe_laid';
  if (s.cutting === 'trench_open' || s.pipeline === 'partly' || s.manholes_built > 0 || s.ics_built > 0) return 'trench_open';
  if (s.cutting === 'road_cut') return 'dug';
  return 'not_started';
}
export const stageIndex = (k: string) => Math.max(0, STAGES.findIndex((s) => s.key === k));

/** "Pipe ✓ · MH 8/12 · IC 3" */
export function sewerCombination(s: WorkStatus, plannedManholes: number): string {
  const pipe = s.pipeline === 'laid' ? 'Pipe ✓' : s.pipeline === 'partly' ? `Pipe ${s.pipe_laid_m ?? '?'} m` : 'Pipe –';
  return `${pipe} · MH ${s.manholes_built}/${plannedManholes} · IC ${s.ics_built}`;
}

export interface StretchFacts {
  length_m: number;
  planned_manholes: number;
}

export interface Check {
  errors: string[];
  warnings: string[];
}

/** Validation (brief §6.7). `photos` = number of photos attached to this update. */
export function validateStatus(prev: WorkStatus, next: WorkStatus, st: StretchFacts, photos: number, approval: Approval): Check {
  const errors: string[] = [];
  const warnings: string[] = [];
  const counts: (keyof WorkStatus)[] = ['manholes_built', 'ics_built', 'taps_broken', 'taps_restored', 'leaks', 'leaks_fixed'];
  for (const k of counts) {
    const v = next[k] as number;
    if (!Number.isInteger(v) || v < 0) errors.push(`${STATUS_LABELS[k]} must be a whole number, 0 or more.`);
  }
  const maxLen = Math.round(1.5 * st.length_m + 10);
  if (next.pipeline === 'partly') {
    if (next.pipe_laid_m === null || !(next.pipe_laid_m > 0)) errors.push('Enter the metres of pipe laid (partly laid).');
    else if (next.pipe_laid_m > maxLen) errors.push(`Pipe laid cannot be more than ${maxLen} m on this ${Math.round(st.length_m)} m stretch.`);
  }
  if (next.taps_restored > next.taps_broken) errors.push('Tap connections restored cannot be more than broken.');
  if (next.trench_depth_m !== null && (next.trench_depth_m <= 0 || next.trench_depth_m > 15)) errors.push('Trench depth must be more than 0 and at most 15 m.');
  if (next.cutting === 'trench_open' && prev.cutting !== 'trench_open' && (next.trench_depth_m === null || !next.soil))
    warnings.push('Enter the trench depth and the soil: they decide the deep-trench rules (support, ladder, permit).');
  if (next.rolled && !prev.rolled && next.motorability === 'not_motorable') errors.push('A stretch marked rolled and motorable cannot also be marked not motorable.');
  if (next.leaks_fixed > next.leaks) errors.push('Leakages fixed cannot be more than leakages.');
  if ((next.restoration === 'middle' || next.restoration === 'done') && !next.road_type) errors.push('Choose the road type before recording a restoration step.');
  const restoredNow = (next.restoration === 'middle' || next.restoration === 'done') && next.restoration !== prev.restoration;
  const typeChangedAfter = prev.road_type !== next.road_type && (prev.restoration === 'middle' || prev.restoration === 'done');
  if ((restoredNow || typeChangedAfter) && photos < 1) errors.push('A photo is required when a road is marked restored or its road type changes after restoration.');
  if (next.cut_length_m !== null && next.cut_length_m > maxLen) warnings.push(`Road cut length ${next.cut_length_m} m is more than 1.5 × the stretch length + 10 m (${maxLen} m).`);
  if (next.manholes_built > st.planned_manholes) warnings.push(`More manholes built (${next.manholes_built}) than planned (${st.planned_manholes}).`);
  if (next.manholes_built > 0 && next.pipeline === 'not_started') warnings.push('Manholes built but pipeline not started.');
  if (next.cutting === 'backfilled' && next.pipeline === 'not_started') warnings.push('Back-filled but pipeline not started.');
  if ((next.restoration === 'middle' || next.restoration === 'done') && next.pipeline === 'not_started' && next.cutting !== 'backfilled')
    warnings.push('Road marked restored with no pipe laying or back-filling recorded.');
  if (approval === 'approved' && typeChangedAfter) warnings.push('Road type changed after approval: the restoration goes back for approval.');
  return { errors, warnings };
}

/** Approval after a status change (brief §6.8). */
export function nextApproval(prev: WorkStatus, next: WorkStatus, approval: Approval, photos: number): Approval {
  if (next.restoration !== 'done') return 'none';
  if (prev.restoration !== 'done') return 'pending'; // final step just recorded
  if (approval === 'approved' && prev.road_type !== next.road_type) return 'pending';
  if (approval === 'rejected' && photos > 0) return 'pending'; // corrected work with a new photo goes back
  return approval;
}

export function statusChanges(prev: WorkStatus, next: WorkStatus) {
  return (Object.keys(STATUS_LABELS) as (keyof WorkStatus)[])
    .filter((k) => prev[k] !== next[k])
    .map((k) => ({ field: k, label: STATUS_LABELS[k], from: statusValueLabel(k, prev[k], prev), to: statusValueLabel(k, next[k], next) }));
}

/** Tags in priority order (brief §6.6), without the compliance ones (the server adds those). */
export function statusTags(s: WorkStatus, plannedManholes: number): string[] {
  const t: string[] = [];
  if (s.motorability === 'not_motorable') t.push('Not motorable');
  if (s.drain_clogged) t.push('Drain clogged');
  if (s.taps_broken - s.taps_restored > 0) t.push(`${s.taps_broken - s.taps_restored} taps broken`);
  if (s.leaks - s.leaks_fixed > 0) t.push(`${s.leaks - s.leaks_fixed} water leaks`);
  if (s.stagnation) t.push('Water stagnation');
  if (s.potholes) t.push('Potholes');
  if (s.uneven_backfill) t.push('Uneven back-fill');
  if (s.motorability === 'difficulty') t.push('Motorable with difficulty');
  if (s.cutting !== 'none') t.push(CUTTING.find((c) => c.key === s.cutting)!.label);
  if (s.cutting === 'trench_open' && isDeepTrench(s)) t.push('Deep trench');
  if (s.recuts) t.push(`Re-cut ${s.recuts}×`);
  if (s.pipeline !== 'not_started' || s.manholes_built || s.ics_built) t.push(sewerCombination(s, plannedManholes));
  if (s.restoration !== 'not_due') t.push(restorationLabel(s));
  return t;
}

/** Map letter badges: T taps · L leak · D drain · W stagnation · P potholes (C non-compliance is added by the server). */
export function statusBadges(s: WorkStatus): string {
  return [
    s.taps_broken > s.taps_restored ? 'T' : '',
    s.leaks > s.leaks_fixed ? 'L' : '',
    s.drain_clogged ? 'D' : '',
    s.stagnation ? 'W' : '',
    s.potholes ? 'P' : '',
  ].join('');
}
