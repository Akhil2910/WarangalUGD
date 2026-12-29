/**
 * Issues (brief §6.9). Three sources:
 *  - status:     raised from a stretch's status, one per kind with a count; the count follows the status and
 *                the issue closes when it reaches 0. Resolving clears the damage on the stretch; re-opening
 *                brings it back (so the next save does not close it again).
 *  - compliance: a non-compliance, or a mandatory item overdue; closes when the item is complied and verified.
 *  - manual:     reported at a stretch with a remark (photo optional).
 */
import type { WorkStatus } from './status.ts';

export const ISSUE_KINDS = [
  { key: 'drain_clogged', label: 'Drain clogged with gravel', severity: 'high', source: 'status' },
  { key: 'taps_broken', label: 'Tap connections broken', severity: 'high', source: 'status' },
  { key: 'water_leak', label: 'Water pipe leakage', severity: 'high', source: 'status' },
  { key: 'not_motorable', label: 'Road not motorable', severity: 'medium', source: 'status' },
  { key: 'stagnation', label: 'Water stagnation', severity: 'medium', source: 'status' },
  { key: 'potholes', label: 'Potholes in trench', severity: 'medium', source: 'status' },
  { key: 'uneven_backfill', label: 'Uneven back-fill', severity: 'low', source: 'status' },
  { key: 'drain_damaged', label: 'Drain damaged', severity: 'medium', source: 'manual' },
  { key: 'culvert_damaged', label: 'Culvert broken / damaged', severity: 'high', source: 'manual' },
  { key: 'access_blocked', label: 'Access to an essential facility blocked', severity: 'high', source: 'manual' },
  { key: 'building_damage', label: 'Building damage claimed', severity: 'medium', source: 'manual' },
  { key: 'dumped_waste', label: 'Dumped soil or C&D waste', severity: 'medium', source: 'manual' },
  { key: 'opening_unprotected', label: 'Opening left unprotected', severity: 'high', source: 'manual' },
  { key: 'no_pipe_test', label: 'Back-filled without a passed pipe test or bedding check', severity: 'high', source: 'manual' },
  { key: 'check_failed', label: 'Work-zone check item failed', severity: 'high', source: 'manual' },
  { key: 'no_card', label: 'Road cut without an approved pre-start card', severity: 'high', source: 'manual' },
  { key: 'compliance', label: 'Compliance not met', severity: 'medium', source: 'compliance' },
  { key: 'other', label: 'Other', severity: 'medium', source: 'manual' },
] as const;
export type IssueKind = (typeof ISSUE_KINDS)[number]['key'];
export type Severity = 'low' | 'medium' | 'high';
export const issueKind = (k: string) => ISSUE_KINDS.find((x) => x.key === k);
export const MANUAL_KINDS = ISSUE_KINDS.filter((k) => k.source === 'manual');
export const STATUS_KINDS = ISSUE_KINDS.filter((k) => k.source === 'status');

/** Kinds only the app raises; they are not in the "Report issue" list. */
export const SYSTEM_KINDS: readonly string[] = ['compliance', 'check_failed', 'no_card'];
export const REPORT_KINDS = ISSUE_KINDS.filter((k) => !SYSTEM_KINDS.includes(k.key));

/**
 * Time to put an issue right, by kind, in hours (Draft 11: SS-05, SS-42). 0 = at once: by the end of the day it is raised.
 * null = no limit is set yet (SS-63, building damage), so such an issue is never overdue. A ULB can change the values.
 * "Compliance not met" keeps its days by severity (DUE_DAYS).
 */
export type DueHours = Record<string, number | null>;
export const ISSUE_DUE_HOURS: DueHours = {
  taps_broken: 48, water_leak: 48, drain_clogged: 48, not_motorable: 72, stagnation: 72, potholes: 72, uneven_backfill: 72, drain_damaged: 72,
  culvert_damaged: 168, access_blocked: 4, dumped_waste: 24, opening_unprotected: 0, no_pipe_test: 0, check_failed: 0, no_card: 0, other: 0, building_damage: null,
};
export const hoursText = (h: number | null) => (h === null ? 'limit not set' : h === 0 ? 'at once' : h % 24 === 0 && h > 72 ? `${h / 24} days` : `${h} h`);
/** End of a day in India, as a moment. */
export const endOfDay = (d: string) => new Date(`${d}T23:59:59+05:30`);
export const dueMoment = (h: number | null, from: Date = new Date()): Date | null => (h === null ? null : h === 0 ? endOfDay(indiaDate(from)) : new Date(from.getTime() + h * 3600000));
/** What the comparison with the baseline survey showed, for building damage. */
export const FINDINGS = { before: 'The damage was there before', new: 'New damage from the works', unclear: 'Could not tell' } as const;
export type Finding = keyof typeof FINDINGS;
/** Overdue issues are shown to the PIU after 7 days and to the Commissioner after 15 (Draft 11). */
export const ESCALATE_PIU_DAYS = 7;
export const ESCALATE_COMM_DAYS = 15;

export const ISSUE_STATUS = [
  { key: 'open', label: 'Open', color: '#dc2626' },
  { key: 'assigned', label: 'Assigned', color: '#f59e0b' },
  { key: 'resolved', label: 'Resolved', color: '#16a34a' },
] as const;
/** What an issue shows: its status, or that a fix waits to be confirmed, or that it was voided. */
export const ISSUE_STATES = [ISSUE_STATUS[0], ISSUE_STATUS[1], { key: 'fixed', label: 'Fixed, to be confirmed', color: '#2563eb' }, ISSUE_STATUS[2], { key: 'voided', label: 'Voided', color: '#64748b' }] as const;
export type IssueStatus = (typeof ISSUE_STATUS)[number]['key'];
export const SEVERITY_COLOR: Record<Severity, string> = { high: '#dc2626', medium: '#f59e0b', low: '#94a3b8' };

/** Days to fix, by severity, for "Compliance not met" (and for issues raised before the limits by kind). */
export const DUE_DAYS: Record<Severity, number> = { high: 2, medium: 7, low: 14 };

/** Count of each status-raised kind on a stretch. */
export function statusIssueCounts(s: WorkStatus): Record<string, number> {
  return {
    drain_clogged: s.drain_clogged ? 1 : 0,
    taps_broken: Math.max(0, s.taps_broken - s.taps_restored),
    water_leak: Math.max(0, s.leaks - s.leaks_fixed),
    not_motorable: s.motorability === 'not_motorable' ? 1 : 0,
    stagnation: s.stagnation ? 1 : 0,
    potholes: s.potholes ? 1 : 0,
    uneven_backfill: s.uneven_backfill ? 1 : 0,
  };
}

/** The status with this kind of damage cleared (resolving the issue). */
export function clearStatusFor(kind: string, s: WorkStatus): WorkStatus {
  const o = { ...s };
  if (kind === 'drain_clogged') o.drain_clogged = false;
  if (kind === 'taps_broken') o.taps_restored = o.taps_broken;
  if (kind === 'water_leak') o.leaks_fixed = o.leaks;
  if (kind === 'not_motorable') o.motorability = 'difficulty';
  if (kind === 'stagnation') o.stagnation = false;
  if (kind === 'potholes') o.potholes = false;
  if (kind === 'uneven_backfill') o.uneven_backfill = false;
  return o;
}

/** The status with this kind of damage brought back (re-opening the issue with its last count). */
export function restoreStatusFor(kind: string, s: WorkStatus, count: number): WorkStatus {
  const o = { ...s };
  const n = Math.max(1, count);
  if (kind === 'drain_clogged') o.drain_clogged = true;
  if (kind === 'taps_broken') {
    o.taps_broken = Math.max(o.taps_broken, n);
    o.taps_restored = o.taps_broken - n;
  }
  if (kind === 'water_leak') {
    o.leaks = Math.max(o.leaks, n);
    o.leaks_fixed = o.leaks - n;
  }
  if (kind === 'not_motorable') o.motorability = 'not_motorable';
  if (kind === 'stagnation') o.stagnation = true;
  if (kind === 'potholes') o.potholes = true;
  if (kind === 'uneven_backfill') o.uneven_backfill = true;
  return o;
}

/** India date (YYYY-MM-DD) of a moment. */
export function indiaDate(d: Date = new Date()): string {
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

/** Overdue from the day after its due date, India time. */
export function issueOverdue(dueDate: string | null, status: string, now: Date = new Date()): boolean {
  return !!dueDate && status !== 'resolved' && indiaDate(now) > dueDate;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
