/**
 * The 12 reforms of the Warangal UGD project and their indicators (Pass Rules, Draft 9), with the reporting chain:
 * PIU Officer reports (Level 1) → PMU Officer super-checks → Commissioner approves → PDMC reviews.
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

/** One indicator, as given in the GWMC indicator list (Book1.xlsx): code, indicator, pass rule, how it is measured.
 *  How often it is reported is read from the pass rule's wording ("each quarter", "before the bid documents", "every month"). */
export interface Indicator { code: string; reform: ReformCode; freq: IndicatorFreq; name: string; rule: string; measure: string }

export const INDICATORS: Indicator[] = [
  { code: "R02-S1", reform: 'R02', freq: 'quarterly', name: "PIU staffed, trained and in the field",
    rule: "All approved PIU posts filled, including E&S/OHS and GEDSI; each specialist at least 8 days a month in the field, counted from their geo-tagged entries; capacity gaps assessed once, and at least 80% of the quarter's planned capacity-building activities held, with participants recorded.",
    measure: "All posts filled; specialists meeting 8 field days ÷ specialists; activities held ÷ activities planned in the quarter." },
  { code: "R03-S1", reform: 'R03', freq: 'once', name: "Women and vulnerable groups heard before the design is final",
    rule: "Before the bid documents for a package are issued, in every ward it affects: consultation with women, older persons, persons with disabilities, street vendors and slum households; GEDSI checklist done; every recommendation logged in the recommendations register with a decision and where it is reflected (design, bid documents, work method or O&M plan).",
    measure: "Wards consulted ÷ wards affected; recommendations with a decision and a reference ÷ recommendations logged." },
  { code: "R03-S2", reform: 'R03', freq: 'quarterly', name: "GEDSI action plan delivered",
    rule: "Each quarter, at least 80% of the budgeted actions done (for example step-free crossings at work zones, priority or subsidised house connections for poor and women-headed households, women's facilities at sites); the connection rate in slum and BPL households at least the overall rate; results reported by sex, age 60+, disability and slum or BPL.",
    measure: "Actions done ÷ actions due; slum and BPL connection rate compared with the overall rate." },
  { code: "R05-S1", reform: 'R05', freq: 'once', name: "Sewerage charge notified",
    rule: "A Council resolution (and a Government order where the rate needs sanction) notifying a sewerage charge, with a concession for slum and BPL households, in force before house connections start in the first zone commissioned.",
    measure: "Yes when the notification is in force by the due date." },
  { code: "R05-S2", reform: 'R05', freq: 'quarterly', name: "Charges billed, collected and escrowed",
    rule: "From commissioning, each quarter: at least 90% of connected properties billed; collection on the path agreed with CDMA, reaching 90%; revenue placed in escrow within the period the escrow agreement sets; O&M cost recovery reported.",
    measure: "Properties billed ÷ connected properties; collected ÷ demand; escrow transfers on time." },
  { code: "R08-S2", reform: 'R08', freq: 'monthly', name: "Pumping stations and STP monitored remotely",
    rule: "From commissioning: SCADA installed and sending data to the ICCC, with at least 95% data availability.",
    measure: "Stations with SCADA live and data availability of 95% or more ÷ stations." },
  { code: "R09-S2", reform: 'R09', freq: 'monthly', name: "Complaints resolved on time",
    rule: "At least 90% of complaints resolved within 7 days, and urgent ones (sewage overflow, open manhole, access blocked) within 24 h, with the complainant confirming; harassment complaints handled confidentially.",
    measure: "Complaints due in the month resolved in time ÷ complaints due." },
  { code: "R10-S1", reform: 'R10', freq: 'quarterly', name: "Permissions and environmental monitoring in order",
    rule: "Every consent the works need is valid before the activity it covers (tree permission with transplanting or compensatory planting, approval of the designated C&D sites, STP consent); sensitive sites screened for each package (lakes, tanks, nalas, protected monuments within 300 m, schools, hospitals); air, noise and water monitoring done each quarter; after commissioning, treated effluent within consent limits and sludge disposed at an approved site.",
    measure: "Consents valid before use ÷ consents needed; monitoring done ÷ monitoring due; results within limits." },
  { code: "R11-S1", reform: 'R11', freq: 'once', name: "O&M concept adopted, and ready to run at handover",
    rule: "(a) Before the bid documents are issued: an O&M concept covering technical arrangements (tasks, schedules, performance standards), institutional arrangements (responsible entity, roles, staffing, training) and financial arrangements (cost estimate, budget source, cost recovery) is part of the design and bid documents, and formally adopted by GWMC. (b) At handover: O&M plan with budget and staff; jetting and suction machines; gas detectors, breathing apparatus and a rescue tripod; trained and insured sanitation workers; an emergency response sanitation unit; an asset register with warranties and as-built drawings.",
    measure: "Every checklist item Yes, with evidence, by the due date." },
  { code: "R11-S2", reform: 'R11', freq: 'monthly', name: "Sewers kept running, safely",
    rule: "After commissioning: at least 80% of sewer complaints fixed within 24 h, by machine; desilting done to schedule; a missing or broken manhole cover barricaded within 4 h and replaced within 24 h; no one enters a sewer without the Commissioner's written permission and full precautions; sanitation workers registered under NAMASTE, with PPE and health insurance. Twelve months after commissioning, a review confirms each element of the O&M concept is in practice.",
    measure: "Complaints fixed within 24 h by machine ÷ complaints; covers dealt with in time; review result yes or no." },
  { code: "R11-S3", reform: 'R11', freq: 'monthly', name: "STP built to capacity, operating to standard, and metered (new)",
    rule: "At commissioning: a performance test shows the STP treating its design capacity to the required standard, and the result is certified. Every month after that: treated water meets its standard (the discharge consent, and the reuse standard where it is supplied for use) on at least 95% of days; inflow and outflow are metered and recorded daily; every supply of treated water to a user is metered; the register of treated-water users is up to date.",
    measure: "At commissioning: capacity proven, yes or no. Each month: days meeting the standard ÷ days of operation (threshold 95%); supply points metered ÷ supply points (all); days with volumes recorded ÷ days." },
  { code: "R12-S1", reform: 'R12', freq: 'once', name: "Design checked for growth, climate and land",
    rule: "Before the bid documents are issued: a climate risk assessment documented, using relevant climate scenarios; resilience measures shown in the drawings or BoQ (for example pumping stations and STP above the highest flood level plus freeboard, standby power, sealed covers on flood-prone stretches); design periods as per the CPHEEO manual (30 years for sewers and civil works, 15 years for pumps and STP modules); land for pumping stations and STP in GWMC's possession; every climate, GEDSI and E&S recommendation reflected or excluded with a reason. Gaps become design changes before tender.",
    measure: "Every checklist item Yes; every measure placed in the design; every recommendation decided." },
];

/** The reporting chain. Each step is done by a different person. */
export const REFORM_STEPS = [
  { key: 'submitted', label: 'PIU Officer', role: 'Reports (Level 1)', action: 'reform.report' },
  { key: 'checked', label: 'PMU Officer', role: 'Super check', action: 'reform.check' },
  { key: 'approved', label: 'Commissioner', role: 'Approves', action: 'reform.approve' },
  { key: 'reviewed', label: 'PDMC', role: 'Reviews', action: 'reform.review' },
] as const;
export type ReportStatus = 'submitted' | 'checked' | 'approved' | 'reviewed' | 'returned';
export type PeriodStatus = ReportStatus | 'not_reported';
export const REPORT_STATUS: Record<PeriodStatus, { label: string; tone: 'ok' | 'bad' | 'wait' | 'due' | 'none' }> = {
  not_reported: { label: 'Not reported', tone: 'due' },
  submitted: { label: 'With PMU for super check', tone: 'wait' },
  checked: { label: 'With the Commissioner for approval', tone: 'wait' },
  approved: { label: 'Approved · with PDMC for review', tone: 'wait' },
  reviewed: { label: 'Reviewed by PDMC', tone: 'ok' },
  returned: { label: 'Returned to the PIU', tone: 'bad' },
};
export type ReformResult = 'pass' | 'fail' | 'na';
export const REFORM_RESULT: Record<ReformResult, string> = { pass: 'Pass', fail: 'Fail', na: 'Not applicable yet' };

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
