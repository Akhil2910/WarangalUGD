import { addDays } from './issues.ts';

/**
 * Timed activities: what has to be done by when. A 'stage' activity runs on a work stretch from one work stage to another;
 * a 'calendar' one comes round every month, quarter, half-year or year; 'later' ones wait for a form that is not built yet;
 * 'elsewhere' ones are already timed on another page.
 */
export type ActivityKind = 'stage' | 'calendar' | 'later' | 'elsewhere';
export type ActivityEvery = 'month' | 'quarter' | 'half' | 'year';
export const ACTIVITY_KIND: Record<ActivityKind, string> = { stage: 'On a work stretch', calendar: 'On the calendar', later: 'Waiting for a form', elsewhere: 'Timed on another page' };
export const ACTIVITY_EVERY: Record<ActivityEvery, string> = { month: 'Every month', quarter: 'Every quarter', half: 'Every half-year', year: 'Every year' };
export interface Activity {
  id: number; code: string; name: string; kind: ActivityKind; start_stage: number | null; end_stage: number | null; days: number | null; trunk_days: number | null;
  every: ActivityEvery | null; due_day: number | null; due_month: number | null; limit_text: string; standard: string; starts_text: string; draft_who: string; draft_check: string; waits: string;
  done_roles: string[]; check_roles: string[]; late1_roles: string[]; late1_days: number; late2_roles: string[]; late2_days: number; remind_days: number; from_date: string | null; active: boolean;
}
/** open: running; done: waiting for the check; returned: to be done again; closed: finished (checked, or no check asked). */
export type TimedState = 'open' | 'returned' | 'done' | 'closed';
export interface TimedItem {
  key: string; id: number | null; activity_id: number; code: string; name: string; kind: ActivityKind; stretch_code: string; road_name: string; ward: number | null; admin_zone: string; trunk: boolean;
  period: string; period_label: string; started_on: string | null; due_on: string; state: TimedState; done_on: string | null; done_by_name: string | null; note: string;
  history: { step: string; by: string; at: string; note: string }[];
  /** days past the due date: while open, against today; once done, against the day it was done (0 = in time) */
  late_days: number; soon: boolean; assigned: boolean; done_roles: string[]; mine: boolean; can_done: boolean; can_check: boolean;
}

/** Pipe above 300 mm, or deeper than 3 m (Draft 11, SS-01). */
export const isTrunk = (s: { max_dia_mm: number | null; max_depth_m: number | null }) => (s.max_dia_mm ?? 0) > 300 || (s.max_depth_m ?? 0) > 3;
export const daysAllowed = (a: Pick<Activity, 'days' | 'trunk_days'>, trunk: boolean) => (trunk && a.trunk_days !== null ? a.trunk_days : a.days ?? 0);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);

/** The day a stretch last went past a stage going forward (oldest move first), or null if it has not. */
export function reachedOn(moves: { from: number; to: number; on: string }[], stage: number): string | null {
  let on: string | null = null;
  for (const m of moves) if (m.from < stage && m.to >= stage) on = m.on;
  return on;
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export interface TimedPeriod { key: string; label: string; due: string }
/** The calendar periods due from a day up to and including the first one due on or after today, oldest first (the newest 36). */
export function timedPeriods(a: { every: ActivityEvery; due_day: number; due_month: number | null }, from: string, today: string): TimedPeriod[] {
  const out: TimedPeriod[] = [];
  const y0 = Number(from.slice(0, 4)) - 1;
  const span = a.every === 'month' ? 1 : a.every === 'quarter' ? 3 : a.every === 'half' ? 6 : 12;
  for (let i = 0; i < 2000; i++) {
    let p: TimedPeriod;
    if (a.every === 'year') {
      const y = y0 + i, m = a.due_month ?? 12;
      p = { key: String(y), label: String(y), due: `${y}-${pad(m)}-${pad(Math.min(a.due_day, lastDay(y, m)))}` };
    } else {
      const t = y0 * 12 + i * span + span - 1; // the last month of the period
      const y = Math.floor(t / 12), m = (t % 12) + 1;
      const n = Math.ceil(m / span);
      p = {
        key: a.every === 'month' ? `${y}-${pad(m)}` : `${y}-${a.every === 'quarter' ? 'Q' : 'H'}${n}`,
        label: a.every === 'month' ? `${MON[m - 1]} ${y}` : `${MON[m - span]}–${MON[m - 1]} ${y}`,
        due: addDays(`${y}-${pad(m)}-${pad(lastDay(y, m))}`, a.due_day),
      };
    }
    if (p.due < from) continue;
    out.push(p);
    if (p.due >= today) break;
  }
  return out.slice(-36);
}
