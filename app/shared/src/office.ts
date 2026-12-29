/**
 * Office records kept before works start (Draft 11 forms D-10, D-13, D-07, D-19, D-15): the fields of each record and one
 * check of what is still missing, used by the server (to refuse) and by the form (to show). Nothing here calculates an indicator.
 */
import { addDays } from './issues.ts';
import { periodRange } from './reforms.ts';

export interface OfficeFile { id: string; name: string; kind: 'photo' | 'document' }
export type OfficeData = Record<string, unknown>;
export type OfficeTab = 'recommendations' | 'environment' | 'piu' | 'design' | 'om';
export const OFFICE_TABS: { key: OfficeTab; label: string; hint: string; form: string }[] = [
  { key: 'recommendations', label: 'Consultations and recommendations', hint: 'Who was consulted, what they recommended, and what was decided on each recommendation.', form: 'D-10' },
  { key: 'environment', label: 'Environment', hint: 'Consents with their expiry dates, the sensitive places near each package, and the laboratory results.', form: 'D-13' },
  { key: 'piu', label: 'PIU: staff, training, manual', hint: 'Posts filled each quarter, training held, and the PIU operations manual.', form: 'D-07' },
  { key: 'design', label: 'Design check', hint: 'Checked once against the final DPR, before it goes to KfW.', form: 'D-19' },
  { key: 'om', label: 'O&M checklist', hint: 'The O&M concept now; readiness at handover and the 12-month review after commissioning.', form: 'D-15' },
];

export type OfficeKind = 'consultation' | 'nts' | 'recommendation' | 'consent' | 'screening' | 'sample' | 'staff' | 'gaps' | 'training' | 'manual' | 'manual_review' | 'design' | 'om_concept' | 'om_handover' | 'om_review';
export type OfficeStatus = 'saved' | 'draft' | 'submitted' | 'returned' | 'approved' | 'superseded' | 'closed' | 'removed';
export const OFFICE_STATUS: Record<OfficeStatus, { label: string; tone: 'ok' | 'bad' | 'wait' | 'due' | 'none' }> = {
  saved: { label: 'Recorded', tone: 'none' }, draft: { label: 'Draft', tone: 'due' }, submitted: { label: 'Waiting for approval', tone: 'wait' }, returned: { label: 'Returned', tone: 'bad' },
  approved: { label: 'Approved', tone: 'ok' }, superseded: { label: 'Earlier version', tone: 'none' }, closed: { label: 'Closed', tone: 'none' }, removed: { label: 'Removed', tone: 'none' },
};

type Opt = readonly [string, string];
export interface OfficeField {
  key: string; label: string;
  type: 'text' | 'area' | 'date' | 'number' | 'choice' | 'multi' | 'yesno' | 'file' | 'photos' | 'rows' | 'package' | 'quarter' | 'consultation' | 'consent';
  options?: readonly Opt[]; hint?: string; section?: string;
  need?: boolean | ((d: OfficeData) => boolean);
  /** asked only when true */
  show?: (d: OfficeData) => boolean;
  /** the date cannot be in the future */
  past?: boolean;
  /** whole number */
  whole?: boolean;
  /** can be below zero */
  signed?: boolean;
  /** must be answered Yes before the record can be sent for approval */
  yes?: boolean;
  /** people's names or faces: shown only to those who record, check or approve */
  personal?: boolean;
  cols?: OfficeField[]; min?: number;
}
export interface OfficeForm {
  tab: OfficeTab; label: string; one: string; help?: string; fields: OfficeField[];
  /** sent to the approver; an approved one is changed only by a new version */
  approval?: boolean;
  /** only one record (or one for each value of this field) */
  single?: true | string;
}

const s = (d: OfficeData, k: string) => (typeof d[k] === 'string' ? (d[k] as string).trim() : '');
const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const is = (k: string, ...v: string[]) => (d: OfficeData) => v.includes(s(d, k));

export const GROUPS_PRESENT: readonly Opt[] = [['women', 'Women'], ['older', 'Older persons'], ['disabled', 'Persons with disabilities'], ['vendors', 'Street vendors'], ['slum', 'Slum households'], ['other', 'Other']];
export const REC_PHASES: readonly Opt[] = [['planning', 'Planning'], ['design', 'Design'], ['implementation', 'Implementation'], ['om', 'O&M']];
export const DECISIONS: readonly Opt[] = [['adopted', 'Adopted'], ['partly', 'Partly adopted'], ['not', 'Not adopted']];
export const CONSENT_TYPES: readonly Opt[] = [['tree', 'Tree permission'], ['cd_site', 'Designated C&D site approval'], ['dewatering', 'Dewatering (groundwater) permission'], ['borrow', 'Borrow or sand'],
  ['stp', 'STP consent to establish or operate'], ['road', 'Road cutting'], ['heritage', 'Heritage'], ['other', 'Other']];
/** Consents the app already asks for under Compliance items (project items by key): used, not asked twice. */
export const CONSENT_ITEM: Record<string, string> = { tree: 'tree_permission', road: 'road_permissions' };
export const CONSENT_WARN_DAYS = 30;
/** What is sampled and how often (Service Standard SS-48, as proposed). */
export const PARAMETERS: readonly Opt[] = [['pm10', 'Air: PM10'], ['pm25', 'Air: PM2.5'], ['noise_day', 'Noise: day'], ['noise_night', 'Noise: night'], ['drinking', 'Workers’ drinking water'],
  ['soil', 'Soil'], ['receiving', 'Receiving water (lake, tank, nala)'], ['groundwater', 'Groundwater'], ['plantation', 'Plantation (survival)'], ['bod', 'Effluent: BOD'], ['cod', 'Effluent: COD'], ['tss', 'Effluent: TSS'], ['other', 'Other']];
export const ROUNDS: { label: string; every: string; days: number; of: string[] }[] = [
  { label: 'Air', every: 'every fortnight', days: 14, of: ['pm10', 'pm25'] }, { label: 'Noise', every: 'every fortnight', days: 14, of: ['noise_day', 'noise_night'] },
  { label: 'Workers’ drinking water', every: 'every month', days: 31, of: ['drinking'] }, { label: 'Soil', every: 'twice a year', days: 183, of: ['soil'] },
  { label: 'Receiving water', every: 'every quarter', days: 92, of: ['receiving'] }, { label: 'Groundwater', every: 'every quarter', days: 92, of: ['groundwater'] }, { label: 'Plantation', every: 'every quarter', days: 92, of: ['plantation'] },
];
/** The PIU posts named in Draft 11 (P-04 part 3); the first group also goes to the field. */
export const PIU_POSTS = ['Technical SME', 'Procurement & Contract Management Expert', 'M&E Expert', 'Environment Safeguard Expert', 'Climate Resilience Expert', 'GESI Expert', 'Accounts Officer'];
export const HANDOVER_ITEMS: readonly Opt[] = [['om_plan', 'O&M plan'], ['budget_released', 'Budget released'], ['staff_in_post', 'Staff in post'], ['jetting', 'Jetting machine'], ['suction', 'Suction machine'], ['gas_detectors', 'Gas detectors'],
  ['breathing_apparatus', 'Breathing apparatus'], ['rescue_tripod', 'Rescue tripod'], ['workers_trained', 'Workers trained'], ['workers_insured', 'Workers insured'], ['ersu', 'Emergency Response Sanitation Unit'],
  ['asset_register', 'Asset register'], ['warranties', 'Warranties'], ['as_built', 'As-built drawings']];
export const CONCEPT_ELEMENTS: readonly Opt[] = [['technical', 'Technical arrangements: tasks, schedules, performance standards'], ['institutional', 'Institutional arrangements: responsible entity, roles, staffing, training'],
  ['financial', 'Financial arrangements: cost estimate, budget source, cost recovery covering O&M and the debt service on GWMC’s loan from TUFIDC']];

const obtained = (d: OfficeData) => s(d, 'stage') === 'obtained';
const ownPaper = (d: OfficeData) => obtained(d) && d.use_item !== true;
const adopted = is('decision', 'adopted', 'partly');
const exceeds = (d: OfficeData) => withinLimit(d) === false;
const part = (key: string, label: string, section: string): OfficeField[] => [
  { key: `${key}_ok`, label, type: 'yesno', need: true, yes: true, section }, { key: `${key}_ref`, label: 'Where it is written (section, page or document)', type: 'text', need: true },
];

export const OFFICE_FORMS: Record<OfficeKind, OfficeForm> = {
  consultation: { tab: 'recommendations', label: 'Consultations', one: 'consultation', fields: [
    { key: 'held_on', label: 'Held on', type: 'date', need: true, past: true }, { key: 'venue', label: 'Venue', type: 'text', need: true },
    { key: 'ward', label: 'Ward number', type: 'number', need: true, whole: true }, { key: 'package', label: 'Package', type: 'package' },
    { key: 'groups', label: 'Groups present', type: 'multi', options: GROUPS_PRESENT, need: true },
    { key: 'women', label: 'Women', type: 'number', need: true, whole: true }, { key: 'men', label: 'Men', type: 'number', need: true, whole: true }, { key: 'other', label: 'Other', type: 'number', need: true, whole: true },
    { key: 'method', label: 'Method', type: 'choice', options: [['meeting', 'Meeting'], ['focus', 'Focus group'], ['door', 'Door to door']], need: true },
    { key: 'issues', label: 'Issues raised', type: 'area', need: true },
    { key: 'attendance', label: 'Attendance list', type: 'file', need: true, personal: true, hint: 'Seen only by those who record, check or approve.' }, { key: 'photos', label: 'Photos', type: 'photos', need: true, personal: true },
  ] },
  nts: { tab: 'recommendations', label: 'ESIA summary in Telugu', one: 'ESIA summary', single: true, help: 'The non-technical summary of the ESIA, made public in the project area.', fields: [
    { key: 'published_on', label: 'Published on', type: 'date', need: true, past: true }, { key: 'where', label: 'Where and how it was made public', type: 'area', need: true },
    { key: 'comment_until', label: 'Comments taken until', type: 'date', need: true }, { key: 'file', label: 'The summary', type: 'file' },
  ] },
  recommendation: { tab: 'recommendations', label: 'Recommendations', one: 'recommendation', help: 'Log it first; the decision can be filled in later.', fields: [
    { key: 'text', label: 'Recommendation', type: 'area', need: true },
    { key: 'source', label: 'Source', type: 'choice', options: [['consultation', 'ESIA consultation'], ['esia', 'ESIA study'], ['climate', 'Climate assessment'], ['other', 'Other']], need: true },
    { key: 'consultation', label: 'Which consultation', type: 'consultation', need: true, show: is('source', 'consultation') },
    { key: 'source_ref', label: 'Document and page', type: 'text', need: true, show: is('source', 'esia', 'climate', 'other') },
    { key: 'group', label: 'Made by or for', type: 'choice', options: [['women', 'Women'], ['older', 'Older persons'], ['disabled', 'Persons with disabilities'], ['vendors', 'Vendors'], ['slum', 'Slum or BPL households'], ['all', 'All']], need: true },
    { key: 'phase', label: 'Phase it belongs to', type: 'choice', options: REC_PHASES, need: true },
    { key: 'decision', label: 'Decision', type: 'choice', options: DECISIONS, section: 'Decision', hint: 'Leave empty until it is decided.' },
    { key: 'reason', label: 'Reason', type: 'area', need: true, show: is('decision', 'partly', 'not') },
    { key: 'responsible', label: 'Person responsible (name or post)', type: 'text', need: true, show: (d) => !!s(d, 'decision') },
    { key: 'reflected_in', label: 'Where it is taken up', type: 'choice', options: [['drawing', 'Drawing'], ['boq', 'BoQ item'], ['clause', 'Contract clause'], ['method', 'Work method'], ['om_plan', 'O&M plan']], need: true, show: adopted },
    { key: 'reference', label: 'Reference (number, page)', type: 'text', need: true, show: adopted },
    { key: 'done', label: 'Is it carried out?', type: 'yesno', show: adopted },
  ] },
  consent: { tab: 'environment', label: 'Consents', one: 'consent', fields: [
    { key: 'type', label: 'Consent', type: 'choice', options: CONSENT_TYPES, need: true }, { key: 'type_other', label: 'Which consent', type: 'text', need: true, show: is('type', 'other') },
    { key: 'covers', label: 'What it covers (stretches, wards or sites)', type: 'area', need: true },
    { key: 'stage', label: 'Where it stands', type: 'choice', options: [['needed', 'Needed, not applied for'], ['applied', 'Applied for'], ['obtained', 'Obtained']], need: true },
    { key: 'needed_by', label: 'Needed by', type: 'date', show: is('stage', 'needed', 'applied') },
    { key: 'use_item', label: 'Use the paper already recorded under Compliance items', type: 'yesno', show: (d) => obtained(d) && !!CONSENT_ITEM[s(d, 'type')], hint: 'Yes: the reference, dates and copy are read from there.' },
    { key: 'issuer', label: 'Issued by', type: 'text', need: true, show: ownPaper }, { key: 'ref', label: 'Reference number', type: 'text', need: true, show: ownPaper },
    { key: 'issued_on', label: 'Issued on', type: 'date', need: true, past: true, show: ownPaper },
    { key: 'expires', label: 'Does it expire?', type: 'yesno', need: true, show: ownPaper }, { key: 'valid_until', label: 'Valid until', type: 'date', need: true, show: (d) => ownPaper(d) && d.expires === true },
    { key: 'conditions', label: 'Conditions', type: 'area', need: ownPaper, show: obtained, hint: 'Write “None” if there are none.' }, { key: 'file', label: 'Copy of the consent', type: 'file', need: true, show: ownPaper },
    { key: 'renews', label: 'Renews an earlier consent', type: 'consent', show: obtained, hint: 'The earlier one is then closed.' },
    { key: 'trees_felled', label: 'Trees felled', type: 'number', need: true, whole: true, section: 'Planting (SS-49: 10 native saplings for every tree felled, or the Tree Authority’s number if higher)', show: (d) => obtained(d) && s(d, 'type') === 'tree' },
    { key: 'saplings_planted', label: 'Saplings planted', type: 'number', need: true, whole: true, show: (d) => obtained(d) && s(d, 'type') === 'tree' },
    { key: 'survival_checked_on', label: 'Survival last checked on', type: 'date', past: true, show: (d) => obtained(d) && s(d, 'type') === 'tree' },
  ] },
  screening: { tab: 'environment', label: 'Sensitive places near the works', one: 'screening', single: 'package', help: 'Once for each package, before works start: lakes, tanks, nalas, protected monuments within 300 m, schools and hospitals.', fields: [
    { key: 'package', label: 'Package', type: 'package', need: false, hint: 'Leave empty for the whole project.' }, { key: 'screened_on', label: 'Screened on', type: 'date', need: true, past: true },
    { key: 'found', label: 'Places found', type: 'area', need: true, hint: 'Write “None” if there are none.' }, { key: 'file', label: 'Screening list', type: 'file', need: true },
  ] },
  sample: { tab: 'environment', label: 'Monitoring results', one: 'result', fields: [
    { key: 'parameter', label: 'What was measured', type: 'choice', options: PARAMETERS, need: true }, { key: 'parameter_other', label: 'Which one', type: 'text', need: true, show: is('parameter', 'other') },
    { key: 'location', label: 'Place', type: 'text', need: true }, { key: 'sampled_on', label: 'Sampled on', type: 'date', need: true, past: true },
    { key: 'lab', label: 'Laboratory', type: 'text', need: true }, { key: 'accredited', label: 'Is the laboratory NABL-accredited?', type: 'yesno', need: true },
    { key: 'value', label: 'Result', type: 'number', need: true, signed: true }, { key: 'unit', label: 'Unit', type: 'text', need: true },
    { key: 'limit_type', label: 'The limit is', type: 'choice', options: [['max', 'At most'], ['min', 'At least'], ['range', 'Between two values']], need: true },
    { key: 'limit_low', label: 'Lowest allowed', type: 'number', need: true, signed: true, show: is('limit_type', 'min', 'range') }, { key: 'limit', label: 'Highest allowed', type: 'number', need: true, signed: true, show: is('limit_type', 'max', 'range') },
    { key: 'limit_source', label: 'Where the limit comes from', type: 'text', need: true, hint: 'For example the ESIA monitoring plan and its page. Draft 11 gives no limits.' },
    { key: 'report', label: 'Laboratory report', type: 'file', need: true },
    { key: 'action_taken', label: 'Action taken', type: 'area', need: true, section: 'The result is outside the limit', show: exceeds }, { key: 'corrected_on', label: 'Put right on', type: 'date', past: true, show: exceeds, hint: 'Leave empty until it is put right.' },
  ] },
  staff: { tab: 'piu', label: 'Staff, each quarter', one: 'staff return', single: 'quarter', fields: [
    { key: 'quarter', label: 'Quarter', type: 'quarter', need: true },
    { key: 'posts', label: 'Posts', type: 'rows', need: true, min: 1, cols: [
      { key: 'post', label: 'Post', type: 'text', need: true }, { key: 'approved', label: 'Approved', type: 'number', whole: true, need: true }, { key: 'filled', label: 'Filled', type: 'number', whole: true, need: true },
      { key: 'name', label: 'Name (optional)', type: 'text', personal: true }, { key: 'joined_on', label: 'Joined on', type: 'date' }, { key: 'field_days', label: 'Field days a month', type: 'number', hint: 'Fewest in any month of the quarter' },
    ] },
    { key: 'vacancy_plan', label: 'Plan to fill the vacant posts', type: 'area', need: true, show: (d) => vacant(d) > 0 },
  ] },
  gaps: { tab: 'piu', label: 'Capacity gaps', one: 'gap assessment', help: 'Assessed once, then updated every year.', fields: [
    { key: 'assessed_on', label: 'Assessed on', type: 'date', need: true, past: true }, { key: 'method', label: 'How it was assessed', type: 'text', need: true }, { key: 'gaps', label: 'Gaps found (one on each line)', type: 'area', need: true }, { key: 'file', label: 'Assessment', type: 'file', need: true },
  ] },
  training: { tab: 'piu', label: 'Training and workshops', one: 'activity', fields: [
    { key: 'title', label: 'Title', type: 'text', need: true }, { key: 'type', label: 'Kind', type: 'choice', options: [['training', 'Training'], ['workshop', 'Workshop'], ['assistance', 'Technical assistance'], ['procedure', 'Procedure or tool']], need: true },
    { key: 'target', label: 'For whom', type: 'text', need: true }, { key: 'quarter', label: 'Planned quarter', type: 'quarter', need: true },
    { key: 'provider', label: 'Given by', type: 'text', need: (d) => !!s(d, 'held_on') }, { key: 'held_on', label: 'Held on', type: 'date', past: true, hint: 'Leave empty until it is held.' },
    { key: 'attended', label: 'Staff who attended', type: 'number', whole: true, need: true, show: (d) => !!s(d, 'held_on') }, { key: 'attendance', label: 'Signed attendance list', type: 'file', need: true, personal: true, show: (d) => !!s(d, 'held_on') },
    { key: 'attendees', label: 'Names (KfW asks for name and institution)', type: 'rows', personal: true, show: (d) => !!s(d, 'held_on'), hint: 'Optional here when the signed list shows them.', cols: [
      { key: 'name', label: 'Name', type: 'text', need: true }, { key: 'institution', label: 'Institution', type: 'text', need: true }, { key: 'designation', label: 'Designation', type: 'text' }] },
  ] },
  manual: { tab: 'piu', label: 'Operations manual', one: 'operations manual', approval: true, single: true, help: 'Approved by the Commissioner before works start; reviewed every year.', fields: [
    { key: 'title', label: 'Title', type: 'text', need: true }, { key: 'edition', label: 'Version of the manual', type: 'text', need: true }, { key: 'file', label: 'The manual', type: 'file', need: true },
    ...part('roles', 'Organisation chart and role responsibilities', 'What the manual covers'), ...part('approvals', 'Delegation of powers and approval matrix (who decides what, within how long)', ''),
    ...part('workflows', 'Workflows and controls, with this system’s forms', ''), ...part('monitoring', 'Monitoring: data, reporting, quality checks', ''),
  ] },
  manual_review: { tab: 'piu', label: 'Yearly reviews of the manual', one: 'review', fields: [
    { key: 'reviewed_on', label: 'Reviewed on', type: 'date', need: true, past: true }, { key: 'changes', label: 'Changes made, or “No change”', type: 'area', need: true },
  ] },
  design: { tab: 'design', label: 'Design check', one: 'design check', approval: true, single: true, fields: [
    { key: 'dpr_version', label: 'DPR version', type: 'text', need: true, section: 'The final DPR' }, { key: 'dpr_approved_on', label: 'DPR approved on', type: 'date', need: true, past: true }, { key: 'dpr_file', label: 'DPR, or its approval', type: 'file', need: true, hint: 'PDF up to 10 MB; if the DPR is larger, attach the approval and the contents pages.' },
    { key: 'crr_ref', label: 'Climate Resilience Report (separate report in the DPR)', type: 'text', need: true, section: 'Climate' }, { key: 'assessment_ref', label: 'Its climate risk assessment', type: 'text', need: true }, { key: 'scenarios', label: 'Scenarios or projections used', type: 'text', need: true },
    { key: 'dig_once', label: 'Are sewerage and stormwater planned together (dig once)?', type: 'yesno', need: true, yes: true, section: 'Dig once' }, { key: 'dig_once_ref', label: 'Plan or minutes', type: 'text', need: true },
    { key: 'measures', label: 'Resilience measures', type: 'rows', need: true, min: 1, section: 'Measures in the drawings or BoQ', cols: [{ key: 'risk', label: 'Risk', type: 'text', need: true }, { key: 'measure', label: 'Measure', type: 'text', need: true }, { key: 'dpr_ref', label: 'Drawing or BoQ reference', type: 'text', need: true }] },
    { key: 'esia_file', label: 'ESIA', type: 'file', need: true, section: 'ESIA recommendations', hint: 'PDF up to 10 MB; the summary is enough if the ESIA is larger.' },
    { key: 'periods_ok', label: 'Do the design periods follow the CPHEEO manual?', type: 'yesno', need: true, yes: true, section: 'Design periods and land', hint: '30 years for sewers and civil works; 15 years for pumps and STP modules.' },
    { key: 'land', label: 'Land for the pumping stations and STP', type: 'rows', need: true, min: 1, cols: [{ key: 'site', label: 'Site', type: 'text', need: true }, { key: 'in_possession', label: 'In GWMC’s possession', type: 'yesno', need: true, yes: true }] },
  ] },
  om_concept: { tab: 'om', label: 'O&M concept', one: 'O&M concept', approval: true, single: true, help: 'Before the tender documents go to KfW.', fields: [
    ...CONCEPT_ELEMENTS.flatMap(([k, l], i) => part(k, l, i ? '' : 'Arrangements')),
    { key: 'om_contract', label: 'Who will run it', type: 'choice', options: [['gwmc', 'GWMC staff'], ['private', 'A private operator on a performance-based contract'], ['works', '5 to 10 years of O&M in the works contract'], ['communities', 'Communities']], need: true, section: 'Contract' },
    { key: 'om_contract_ref', label: 'Contract clause or reference', type: 'text', need: true }, { key: 'in_bid', label: 'Is it in the bid documents?', type: 'yesno', need: true, yes: true }, { key: 'bid_ref', label: 'Section of the bid documents', type: 'text', need: true },
    { key: 'adopted_by', label: 'Adopted by', type: 'choice', options: [['commissioner', 'Commissioner'], ['council', 'Council']], need: true, section: 'Adoption by GWMC' }, { key: 'adopted_on', label: 'Adopted on', type: 'date', need: true, past: true }, { key: 'adoption_file', label: 'Adoption order', type: 'file', need: true },
    { key: 'screened', label: 'Was it checked against the recommendations register?', type: 'yesno', need: true, yes: true, section: 'Recommendations' },
  ] },
  om_handover: { tab: 'om', label: 'Ready at handover', one: 'handover check', approval: true, single: 'part', help: 'Before each commissioned part is handed over. Every item with its evidence.', fields: [
    { key: 'part', label: 'Part handed over', type: 'text', need: true }, ...HANDOVER_ITEMS.map(([key, label]): OfficeField => ({ key, label, type: 'yesno', need: true, yes: true })), { key: 'evidence', label: 'Evidence', type: 'file', need: true },
  ] },
  om_review: { tab: 'om', label: '12-month review', one: '12-month review', approval: true, single: true, help: 'Twelve months after commissioning: is each part of the O&M concept in practice?', fields: [
    ...CONCEPT_ELEMENTS.flatMap(([k, l]): OfficeField[] => [{ key: `${k}_in`, label: l, type: 'choice', options: [['yes', 'In practice'], ['partly', 'Partly'], ['no', 'Not in practice']], need: true }, { key: `${k}_ev`, label: 'What shows it', type: 'text', need: true }]),
    { key: 'evidence', label: 'Review report', type: 'file', need: true },
  ] },
};
export const OFFICE_KINDS = Object.keys(OFFICE_FORMS) as OfficeKind[];

/** Posts still vacant in a staff return. */
export function vacant(d: OfficeData): number {
  return (Array.isArray(d.posts) ? (d.posts as OfficeData[]) : []).reduce((a, p) => a + Math.max(0, (n(p.approved) ?? 0) - (n(p.filled) ?? 0)), 0);
}
/** Is a result inside its limit? null: not known yet. */
export function withinLimit(d: OfficeData): boolean | null {
  const v = n(d.value), hi = n(d.limit), lo = n(d.limit_low), t = s(d, 'limit_type');
  if (v === null || (t !== 'min' && hi === null) || (t !== 'max' && lo === null) || !t) return null;
  return (t === 'min' || v <= hi!) && (t === 'max' || v >= lo!);
}
export const recDecided = (d: OfficeData) => !!s(d, 'decision');
export type RecCount = Record<string, { total: number; decided: number }>;
/** The phases whose recommendations must be decided before a record can be approved. */
export const RECS_NEEDED: Partial<Record<OfficeKind, string[]>> = { design: ['planning', 'design'], om_concept: ['om'] };
export function recState(kind: OfficeKind, c: RecCount): { total: number; decided: number; open: number } | null {
  const ph = RECS_NEEDED[kind];
  if (!ph) return null;
  const total = ph.reduce((a, p) => a + (c[p]?.total ?? 0), 0), decided = ph.reduce((a, p) => a + (c[p]?.decided ?? 0), 0);
  return { total, decided, open: total - decided };
}
export const shown = (f: OfficeField, d: OfficeData) => !f.show || f.show(d);

const empty = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length);
function checkFields(fields: OfficeField[], d: OfficeData, today: string, where = ''): string[] {
  const out: string[] = [];
  for (const f of fields) {
    if (!shown(f, d)) continue;
    const v = d[f.key], name = `${where}${f.label}`;
    if (empty(v)) { if (typeof f.need === 'function' ? f.need(d) : f.need) out.push(`${name}: not filled`); continue; }
    if (f.type === 'date' && f.past && String(v) > today) out.push(`${name}: the date cannot be in the future`);
    if (f.type === 'number' && !f.signed && (n(v) ?? 0) < 0) out.push(`${name}: cannot be below zero`);
    if (f.type === 'number' && f.whole && !Number.isInteger(v)) out.push(`${name}: give a whole number`);
    if (f.type === 'rows') (v as OfficeData[]).forEach((r, i) => out.push(...checkFields(f.cols!, r, today, `${f.label}, line ${i + 1}: `)));
  }
  return out;
}
const mustBeYes = (fields: OfficeField[], d: OfficeData): string[] => fields.filter((f) => shown(f, d)).flatMap((f) => (f.yes && d[f.key] === false ? [`${f.label}: the answer is No`]
  : f.type === 'rows' ? ((d[f.key] as OfficeData[] | undefined) ?? []).flatMap((r) => mustBeYes(f.cols!, r)) : []));

/** What still has to be filled or put right, in plain words. Empty: the record can be saved (or sent for approval). */
export function officeMissing(kind: OfficeKind, d: OfficeData, today: string, recs: RecCount = {}): string[] {
  const form = OFFICE_FORMS[kind], out = checkFields(form.fields, d, today);
  if (kind === 'consultation' && [d.women, d.men, d.other].every((x) => n(x) !== null) && Number(d.women) + Number(d.men) + Number(d.other) === 0) out.push('Participants: at least one person');
  if (kind === 'nts' && s(d, 'comment_until') && s(d, 'comment_until') < s(d, 'published_on')) out.push('Comments taken until: cannot be before the day it was published');
  if (kind === 'consent' && ownPaper(d) && d.expires === true && s(d, 'valid_until') && s(d, 'valid_until') < s(d, 'issued_on')) out.push('Valid until: cannot be before the day it was issued');
  if (kind === 'sample' && s(d, 'limit_type') === 'range' && n(d.limit) !== null && n(d.limit_low) !== null && Number(d.limit_low) > Number(d.limit)) out.push('The lowest allowed value is above the highest');
  if (kind === 'sample' && exceeds(d) && s(d, 'corrected_on') && s(d, 'corrected_on') < s(d, 'sampled_on')) out.push('Put right on: cannot be before the sample');
  if (kind === 'staff') {
    const posts = (Array.isArray(d.posts) ? d.posts : []) as OfficeData[];
    for (const p of posts) if ((n(p.filled) ?? 0) > (n(p.approved) ?? 0)) out.push(`${s(p, 'post') || 'A post'}: more filled than approved`);
  }
  if (form.approval) out.push(...mustBeYes(form.fields, d));
  const rs = recState(kind, recs);
  if (rs && !rs.total) out.push('Recommendations: none of this phase is in the register yet');
  if (rs?.open) out.push(`Recommendations: ${rs.open} of ${rs.total} not decided yet`);
  return out;
}

/** Only the known, shown fields; hidden answers are not kept. */
export function officeClean(kind: OfficeKind, d: OfficeData): OfficeData {
  const pick = (fields: OfficeField[], x: OfficeData): OfficeData => {
    const out: OfficeData = {};
    // a hidden field can hide another, so look again at what is left
    for (const f of fields) if (!empty(x[f.key])) out[f.key] = x[f.key];
    for (let i = 0; i < 4; i++) for (const f of fields) if (!shown(f, out)) delete out[f.key];
    for (const f of fields) if (f.type === 'rows' && Array.isArray(out[f.key])) out[f.key] = (out[f.key] as OfficeData[]).map((r) => pick(f.cols!, r)).filter((r) => Object.keys(r).length);
    return out;
  };
  return pick(OFFICE_FORMS[kind].fields, d);
}
/** The same data without people's names, faces and signed lists. */
export function officePublic(kind: OfficeKind, d: OfficeData): OfficeData {
  const strip = (fields: OfficeField[], x: OfficeData): OfficeData => Object.fromEntries(fields.filter((f) => !f.personal && f.key in x)
    .map((f) => [f.key, f.type === 'rows' ? (x[f.key] as OfficeData[]).map((r) => strip(f.cols!, r)) : x[f.key]]));
  return strip(OFFICE_FORMS[kind].fields, d);
}

export type ConsentState = 'needed' | 'applied' | 'waiting' | 'valid' | 'expiring' | 'expired' | 'closed';
export const CONSENT_STATE: Record<ConsentState, { label: string; tone: 'ok' | 'bad' | 'wait' | 'due' | 'none' }> = {
  needed: { label: 'Needed', tone: 'due' }, applied: { label: 'Applied for', tone: 'due' }, waiting: { label: 'Paper not verified yet', tone: 'wait' }, valid: { label: 'Valid', tone: 'ok' },
  expiring: { label: 'Expires soon', tone: 'due' }, expired: { label: 'Expired', tone: 'bad' }, closed: { label: 'Closed', tone: 'none' },
};
export interface LinkedItem { key: string; name: string; status: 'none' | 'submitted' | 'verified' | 'rejected'; reference: string; valid_to: string | null; files: OfficeFile[] }
export function consentState(d: OfficeData, status: OfficeStatus, today: string, item?: LinkedItem | null): { state: ConsentState; until: string | null } {
  if (status === 'closed') return { state: 'closed', until: s(d, 'valid_until') || null };
  if (!obtained(d)) return { state: s(d, 'stage') === 'applied' ? 'applied' : 'needed', until: null };
  if (d.use_item === true && item?.status !== 'verified') return { state: 'waiting', until: null };
  const until = d.use_item === true ? item!.valid_to : s(d, 'valid_until') || null;
  return { state: !until ? 'valid' : until < today ? 'expired' : until <= addDays(today, CONSENT_WARN_DAYS) ? 'expiring' : 'valid', until };
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function quarterLabel(key: string): string {
  const r = periodRange(key);
  return r ? `${MON[Number(r.from.slice(5, 7)) - 1]}–${MON[Number(r.to.slice(5, 7)) - 1]} ${r.to.slice(0, 4)}` : key;
}
/** Quarters around today (financial year), oldest first. */
export function quartersAround(today: string, back: number, ahead: number): string[] {
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7)), at = (m >= 4 ? y : y - 1) * 4 + (m >= 4 ? Math.floor((m - 4) / 3) : 3);
  return Array.from({ length: back + ahead + 1 }, (_, i) => at - back + i).map((t) => `${Math.floor(t / 4)}-Q${(t % 4) + 1}`);
}
/** Which Draft 11 indicators read each tab. */
export const OFFICE_FOR: Record<string, OfficeTab> = { 'P-01': 'design', 'P-02': 'recommendations', 'P-03': 'om', 'P-04': 'piu', 'P-05': 'environment' };
