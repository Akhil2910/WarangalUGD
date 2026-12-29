/**
 * The combined indicators: the indicators in use and Draft 11 as one list. From the day a ULB chooses (the first of a
 * month), each indicator shows its Draft 11 code and name, with the earlier code beside it, and a report answers the
 * indicator's parts against their pass marks. The app suggests the result from the answers; the person reporting chooses it.
 * Reports stay stored under the earlier code, so nothing made before is rewritten.
 */
import { periodRange, type IndicatorPart, type PartEffect, type ReformResult } from './reforms.ts';

/** How an indicator is shown: `show` its code in the combined list (or its own), `was` the earlier code(s). */
export interface Shown { show: string; was: string }

export type PartAnswer = 'yes' | 'no' | 'na';
export const PART_ANSWER: Record<PartAnswer, string> = { yes: 'Met', no: 'Not met', na: 'Not applicable' };
/** What the person reporting fills in for one part. */
export interface PartInput { no: number; answer: PartAnswer | null; achieved: number | null; out_of: number | null; remark: string }
/** A part as kept with the report: the wording and pass mark of that day, and the answer. */
export interface PartRecord extends PartInput { what: string; pass_mark: string; effect: PartEffect; counts: boolean; must?: boolean }

/** Parts with a pass mark in numbers: a share of what was due, or a number that must be zero. */
export const partNumbers = (passType: string): 'share' | 'count' | null => (['All', 'At least', 'At most'].includes(passType) ? 'share' : passType === 'None' ? 'count' : null);
/** Does this part decide the result? (Not one that only raises a flag, is reported only, or is still to be confirmed.) */
export const partCounts = (p: Pick<IndicatorPart, 'effect' | 'to_confirm'>) => p.effect === 'status' && !p.to_confirm;

/** The answer the numbers give, or null when they do not decide it. Nothing due (0 out of 0) is Not applicable. */
export function judgePart(p: Pick<IndicatorPart, 'pass_type' | 'threshold'>, achieved: number | null, outOf: number | null): PartAnswer | null {
  const kind = partNumbers(p.pass_type);
  if (kind === 'count') return achieved === null ? null : achieved === 0 ? 'yes' : 'no';
  if (kind !== 'share' || achieved === null || outOf === null) return null;
  if (outOf === 0) return 'na';
  const mark = /\d+(\.\d+)?/.exec(p.threshold)?.[0];
  if (!mark && p.pass_type !== 'All') return null;
  const share = (achieved / outOf) * 100, m = mark ? Number(mark) : 100;
  return (p.pass_type === 'At most' ? share <= m + 1e-9 : share >= m - 1e-9) ? 'yes' : 'no';
}

/** The result the answers point to: every counting part met, some met, none met (or one that must pass), or none applicable. Null until all are answered. */
export function suggestResult(parts: { counts: boolean; answer: PartAnswer | null; must?: boolean }[]): ReformResult | null {
  const c = parts.filter((p) => p.counts);
  if (!c.length || c.some((p) => !p.answer)) return null;
  const due = c.filter((p) => p.answer !== 'na');
  if (!due.length) return 'na';
  if (due.some((p) => p.must && p.answer === 'no')) return 'fail';
  const met = due.filter((p) => p.answer === 'yes').length;
  return met === due.length ? 'pass' : met ? 'partial' : 'fail';
}

/** Indicators passed at more than one gate: each gate is reported once, with its own parts (a part not named here is asked at every gate). */
export const GATES: Record<string, { key: string; label: string; parts: number[] }[]> = {
  'P-03': [{ key: 'handover', label: 'At handover', parts: [4] }, { key: '', label: 'Before tender', parts: [1, 2, 3] }],
};

/** The parts asked on a report: of a work indicator, those of the stage; of a gated indicator, those of the gate. */
export function partsAsked(code: string, parts: IndicatorPart[], at: { stage?: number | null; period?: string }): IndicatorPart[] {
  const live = parts.filter((p) => p.active && p.effect !== 'none');
  if (at.stage !== undefined && at.stage !== null) return live.filter((p) => !p.stages.length || p.stages.includes(at.stage!));
  const gates = GATES[code];
  if (!gates) return live;
  const named = gates.flatMap((g) => g.parts), mine = gates.find((g) => g.key === (at.period ?? ''))?.parts ?? [];
  return live.filter((p) => mine.includes(p.no) || !named.includes(p.no));
}

/** The project's dates that decide what is due; null = not yet. */
export interface ProjectDates { works_start: string | null; commissioned: string | null }
/** The parts found met in reports that were not returned, with their period. */
export interface MetPart { no: number; period: string }
const finYear = (day: string) => Number(day.slice(0, 4)) - (Number(day.slice(5, 7)) >= 4 ? 0 : 1);

/** Is a part asked for this period? By the project's phase, the months it belongs to, and whether it was already met. */
export function partDue(p: Pick<IndicatorPart, 'no' | 'phase' | 'every' | 'months'>, period: string, d: ProjectDates, met: MetPart[], today: string): boolean {
  const r = periodRange(period) ?? { from: today, to: today };
  const yearOn = d.commissioned && `${Number(d.commissioned.slice(0, 4)) + 1}${d.commissioned.slice(4)}`;
  const phase = {
    '': true, before_works: !d.works_start || d.works_start > r.from, works: !!d.works_start && d.works_start <= r.to,
    before_commissioning: !d.commissioned || d.commissioned > r.from, commissioned: !!d.commissioned && d.commissioned <= r.to, year_after: !!yearOn && yearOn <= r.to,
  }[p.phase];
  if (!phase) return false;
  if (p.months.length) {
    const first = Number(r.from.slice(0, 4)) * 12 + Number(r.from.slice(5, 7)), last = Number(r.to.slice(0, 4)) * 12 + Number(r.to.slice(5, 7));
    if (!Array.from({ length: Math.min(12, last - first + 1) }, (_, i) => ((first + i - 1) % 12) + 1).some((m) => p.months.includes(m))) return false;
  }
  const other = met.filter((m) => m.no === p.no && m.period !== period);
  if (p.every === 'once') return !other.length;
  if (p.every === 'yearly') return !other.some((m) => finYear(periodRange(m.period)?.from ?? today) === finYear(r.from));
  return true;
}

/** Is a project period reported by parts? Only one that starts on or after the change-over, so no period mixes the two ways. */
export function periodByParts(period: string, from: string | null, today: string): boolean {
  if (!from || today < from) return false;
  const r = periodRange(period);
  return !r || r.from >= from;
}
