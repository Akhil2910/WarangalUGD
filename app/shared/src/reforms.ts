/**
 * The 12 reforms of the Warangal UGD project and their indicators (Pass Rules, Draft 9), with the reporting chain:
 * PIU Officer reports (Level 1) → PMU Officer super-checks → PDMC approves → Commissioner gives the final approval.
 * The indicators are the GWMC indicator list (Book1.xlsx, 1 December 2026), word for word.
 */

export const REFORMS = [
  { code: 'R01', title: 'Minimal Public Disruption', summary: 'Phased construction, traffic diversions, off-peak work, and ensured access to homes and emergency services.' },
  { code: 'R02', title: 'Institutional Strengthening', summary: 'Dedicated project teams, improved contract management, and systematic capacity building.' },
  { code: 'R03', title: 'Inclusive Delivery (GEDSI)', summary: 'Universal coverage, pro-poor access, and improved safety/health standards for all citizens.' },
  { code: 'R04', title: 'Traffic & Safety Management', summary: 'Coordinated plans with clear signage, barricading, and safe work zones for public protection.' },
  { code: 'R05', title: 'Financial Reforms', summary: 'User charges, sewerage cess, escrow-based revenue ring-fencing, and reuse-based revenue streams.' },
  { code: 'R06', title: 'Labour & Safety Standards', summary: 'Strict adherence to worker safety protocols, regulatory compliance, and welfare measures.' },
  { code: 'R07', title: 'Dig-Once Approach', summary: 'Integrated utility planning to avoid repeated road cutting through synchronized infrastructure development.' },
  { code: 'R08', title: 'Technology Integration', summary: 'SCADA systems, real-time monitoring, and ICCC integration for data-driven urban management.' },
  { code: 'R09', title: 'Citizen Engagement', summary: 'Regular communication, robust grievance redressal, and community awareness campaigns.' },
  { code: 'R10', title: 'Environmental Safeguards', summary: 'Dust and noise control, safe disposal of debris, and full road restoration post-construction.' },
  { code: 'R11', title: 'Sustainable O&M', summary: 'Performance-based maintenance and lifecycle asset management to ensure infrastructure longevity.' },
  { code: 'R12', title: 'Future-Ready Planning', summary: 'Alignment with city growth trajectories, urban redevelopment, and economic zone expansion.' },
] as const;
export type ReformCode = (typeof REFORMS)[number]['code'];

export type IndicatorFreq = 'monthly' | 'quarterly' | 'yearly' | 'once';
export const INDICATOR_FREQ: Record<IndicatorFreq, string> = { monthly: 'Every month', quarterly: 'Every quarter', yearly: 'Every year', once: 'Once' };

/**
 * The indicators are masters kept in the database (Reforms → Masters), seeded from the GWMC workbook:
 * project indicators are reported for the whole project each period; work indicators are checked on each
 * work stretch at a stage of the works.
 */
export type IndicatorKind = 'project' | 'work';
export interface Indicator { id: number; kind: IndicatorKind; code: string; reform: string; stage_no: number | null; name: string; checked: string; rule: string; measure: string; recorded_in: string; freq: IndicatorFreq; sort: number; active: boolean; weight: number | null; critical: boolean }
/** A stage of the works (the Stages master). "throughout" stages hold checks made all through the works. */
export interface WorkStage { no: number; label: string; what: string; records: string; color: string; throughout: boolean; active: boolean }

// ---------------- the Draft 11 lists (in use from the change-over day, see combined.ts) ----------------
/** What a part does to the result: counts toward the status, raises an issue, is shown only, or has no record yet. */
export type PartEffect = 'status' | 'flag' | 'report' | 'none';
export const PART_EFFECT: Record<PartEffect, string> = { status: 'Counts toward the status', flag: 'Raises an issue only', report: 'Shown with the result only', none: 'No record covers it yet' };
export interface IndicatorPart { indicator: string; no: number; what: string; measure: string; pass_mark: string; pass_type: string; threshold: string; effect: PartEffect; records: string; to_confirm: boolean; active: boolean; /** work stages at which it is asked; empty = every stage the indicator is checked at */ stages: number[];
  /** when it is asked (combined.ts, partDue) */ phase: PartPhase; every: PartEvery; months: number[]; /** not met = Not complied is suggested */ must: boolean }
/** A part's place in the project, and how often it is asked while that lasts. */
export type PartPhase = '' | 'before_works' | 'works' | 'before_commissioning' | 'commissioned' | 'year_after';
export const PART_PHASE: Record<PartPhase, string> = { '': 'Always', before_works: 'Before works start', works: 'From the start of works', before_commissioning: 'Before commissioning', commissioned: 'From commissioning', year_after: '12 months after commissioning' };
export type PartEvery = '' | 'once' | 'yearly';
export const PART_EVERY: Record<PartEvery, string> = { '': 'Every report', once: 'Until it is met, then no more', yearly: 'Once each financial year' };
/** How often a work indicator is reported: by stage, each month on every stretch with open work, or once a month for the project. */
export type WorkCycle = '' | 'monthly' | 'project';
export const WORK_CYCLE: Record<WorkCycle, string> = { '': 'At its work stage, on each stretch', monthly: 'Every month, on each stretch where work is open', project: 'Every month, one report for the whole project' };
export interface DraftIndicator {
  cycle: WorkCycle;
  code: string; grp: 'W' | 'P'; name: string; theme: string; reform: string; /** codes under which reports have been made so far */ earlier: string[]; kfw: string; checked_on: string; period: string; starts: string; work_stage: string;
  records: string; reviews: string; verifies: string; why: string; rule: string; records_used: string; measure: string; combine: string; nothing_due: string; evidence: string; in_use: boolean;
}
/** A service standard's value: still to be confirmed, proposed, or approved by the Commissioner from a date. */
export type StandardStatus = 'confirm' | 'proposed' | 'approved';
export const STANDARD_STATUS: Record<StandardStatus, string> = { confirm: 'To confirm', proposed: 'Proposed', approved: 'Approved' };
export interface StandardValue { id: number; value: string; status: StandardStatus; effective_from: string | null; note: string; set_by_name: string | null; set_at: string | null; approved_by_name: string | null; approved_at: string | null }
export interface ServiceStandard { code: string; area: string; standard: string; basis: string; used_by: string; values: StandardValue[]; in_force: StandardValue | null; latest: StandardValue | null }

/**
 * The stages a move goes past: the stages in use between the two, less those the stretch has already been at or that
 * were flagged before (so correcting a mistake does not flag the same stage twice). Moving back skips nothing.
 */
export function skippedStages(from: number, to: number, stages: Pick<WorkStage, 'no' | 'throughout' | 'active'>[], seen: number[] = []): number[] {
  return stages.filter((s) => s.active && !s.throughout && s.no > from && s.no < to && !seen.includes(s.no)).map((s) => s.no).sort((a, b) => a - b);
}

/**
 * The reporting chain. Each step is done by a different person. The keys are kept from the first release, when the
 * Commissioner took the third step and the PDMC the last: 'approved' = passed by the PDMC, 'reviewed' = finally approved.
 * Likewise 'reform.review' is the PDMC's permission and 'reform.approve' the Commissioner's, so no saved grid changes.
 */
export const REFORM_STEPS = [
  { key: 'submitted', label: 'PIU Officer', role: 'Reports (Level 1)', action: 'reform.report' },
  { key: 'checked', label: 'PMU Officer', role: 'Super check', action: 'reform.check' },
  { key: 'approved', label: 'PDMC', role: 'Approves', action: 'reform.review' },
  { key: 'reviewed', label: 'Commissioner', role: 'Reviews and gives the final approval', action: 'reform.approve' },
] as const;
export type ReportStatus = 'submitted' | 'checked' | 'approved' | 'reviewed' | 'returned';
export type PeriodStatus = ReportStatus | 'not_reported' | 'not_due';
export const REPORT_STATUS: Record<PeriodStatus, { label: string; tone: 'ok' | 'bad' | 'wait' | 'due' | 'none' }> = {
  not_reported: { label: 'Not reported', tone: 'due' },
  not_due: { label: 'Not due yet', tone: 'none' },
  submitted: { label: 'With PMU for super check', tone: 'wait' },
  checked: { label: 'With PDMC for approval', tone: 'wait' },
  approved: { label: 'Approved by PDMC · with the Commissioner for final approval', tone: 'wait' },
  reviewed: { label: 'Approved by the Commissioner', tone: 'ok' },
  returned: { label: 'Returned to the PIU', tone: 'bad' },
};
/** Results count, and corrective actions open, only from the Commissioner's final approval. */
export const isFinal = (status: string) => status === 'reviewed';
/**
 * The earlier steps on a report that do not stop this person from taking the next one. A Commissioner who approved a
 * report under the first order (as the third step) may still give its final approval; the PDMC now takes that step.
 */
export const stepsAside = (canApproveFinally: boolean, canApprove: boolean): string[] => (canApproveFinally && !canApprove ? ['returned', 'approved'] : ['returned']);
/**
 * The result of a report against the indicator's rule. Stored keys: 'pass' = Complied, 'partial' = Partially complied,
 * 'fail' = Not complied, 'na' = Not applicable (the first two keys are kept from the first release; no data is rewritten).
 */
export type ReformResult = 'pass' | 'partial' | 'fail' | 'na';
export const REFORM_RESULT: Record<ReformResult, string> = { pass: 'Complied', partial: 'Partially complied', fail: 'Not complied', na: 'Not applicable' };
export const RESULT_SHORT: Record<ReformResult, string> = { pass: 'Complied', partial: 'Partial', fail: 'Not complied', na: 'N/A' };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** The periods that can be reported for an indicator, newest first: 12 months, 4 quarters (April–March year), 3 years, or once. */
export function reformPeriods(freq: IndicatorFreq, today: string): { key: string; label: string }[] {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  if (freq === 'once') return [{ key: '', label: '' }];
  if (freq === 'yearly') return [0, 1, 2].map((i) => ({ key: String(y - i), label: String(y - i) }));
  if (freq === 'monthly') {
    return Array.from({ length: 12 }, (_, i) => {
      const t = y * 12 + (m - 1) - i;
      const yy = Math.floor(t / 12), mm = (t % 12) + 1;
      return { key: `${yy}-${String(mm).padStart(2, '0')}`, label: `${MON[mm - 1]} ${yy}` };
    });
  }
  // quarterly, financial year April–March: Q1 Apr–Jun … Q4 Jan–Mar
  const fy = m >= 4 ? y : y - 1;
  const q = m >= 4 ? Math.floor((m - 4) / 3) + 1 : 4;
  return Array.from({ length: 4 }, (_, i) => {
    let qq = q - i, f = fy;
    while (qq < 1) { qq += 4; f -= 1; }
    const span = ['Apr–Jun', 'Jul–Sep', 'Oct–Dec', 'Jan–Mar'][qq - 1];
    return { key: `${f}-Q${qq}`, label: `Q${qq} ${f}-${String((f + 1) % 100).padStart(2, '0')} (${span})` };
  });
}

// ---------------- corrective actions ----------------
export type ActionSeverity = 'low' | 'medium' | 'high';
export const ACTION_SEVERITY: Record<ActionSeverity, string> = { low: 'Low', medium: 'Medium', high: 'High' };
/** Days allowed to put a finding right, by severity (the due date can be changed by the PMU or the Commissioner). */
export const ACTION_DUE_DAYS: Record<ActionSeverity, number> = { high: 7, medium: 15, low: 30 };
export type ActionStatus = 'open' | 'done' | 'closed';
export const ACTION_STATUS: Record<ActionStatus, string> = { open: 'Open', done: 'Done · awaiting check', closed: 'Closed' };
/** A new action's severity: Not complied on a critical indicator high, Not complied medium, Partially complied low. */
export const actionSeverity = (result: 'partial' | 'fail', critical: boolean): ActionSeverity => (result === 'fail' ? (critical ? 'high' : 'medium') : 'low');

// ---------------- evidence checks ----------------
/** Rule-based checks on the evidence of a report (as in the UCF compliance design): photo location within
 *  EVIDENCE_GPS_M of the work stretch; photo taken in the reporting period (project indicators, up to
 *  EVIDENCE_LATE_DAYS after it ends) or within EVIDENCE_LATE_DAYS before the report (work indicators);
 *  and the same file not already used as evidence in another report. They warn the checkers; they do not block. */
export const EVIDENCE_GPS_M = 500;
export const EVIDENCE_LATE_DAYS = 30;
export interface EvidenceCheck { file_id: string; name: string; check: 'gps' | 'time' | 'duplicate'; ok: boolean; text: string }

/** First and last day of a reporting period key ('' = once: no range). */
export function periodRange(key: string): { from: string; to: string } | null {
  const pad = (n: number) => String(n).padStart(2, '0');
  const last = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  let mm = /^(\d{4})-(\d{2})$/.exec(key);
  if (mm) { const y = +mm[1], m = +mm[2]; return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(last(y, m))}` }; }
  mm = /^(\d{4})-Q([1-4])$/.exec(key);
  if (mm) {
    const f = +mm[1], q = +mm[2];
    const start = [4, 7, 10, 1][q - 1], y = q === 4 ? f + 1 : f, end = start + 2;
    return { from: `${y}-${pad(start)}-01`, to: `${y}-${pad(end)}-${pad(last(y, end))}` };
  }
  mm = /^(\d{4})$/.exec(key);
  if (mm) return { from: `${mm[1]}-01-01`, to: `${mm[1]}-12-31` };
  return null;
}
