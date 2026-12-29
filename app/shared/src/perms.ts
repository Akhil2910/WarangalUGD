/**
 * Permissions: what each role may do. The System Admin can change this grid per ULB (Admin → Roles and permissions).
 * The defaults below reproduce the rules the app had before the grid, so nothing changes until someone edits it.
 * Area limits (a user's wards / zones) still apply on top of these.
 */
import type { Role } from './index.ts';

export const ACTIONS = [
  // work
  { key: 'stretch.create', group: 'Work', label: 'Create and draw work stretches; change pipes, name, start / end' },
  { key: 'status.update', group: 'Work', label: 'Update work status' },
  { key: 'restoration.approve', group: 'Work', label: 'Approve or reject road restoration' },
  { key: 'override', group: 'Work', label: 'Override a blocking compliance (with a reason)' },
  { key: 'front.record', group: 'Work', label: 'Before digging: create work fronts, record the baseline survey, draft the pre-start card' },
  { key: 'front.submit', group: 'Work', label: 'Before digging: accept baseline surveys, submit pre-start cards, record ward utility clearances, ask to pause or cancel a front' },
  { key: 'front.decide', group: 'Work', label: 'Before digging: approve or return pre-start cards, review ward clearances, confirm a pause or cancellation' },
  // compliance
  { key: 'compliance.record', group: 'Compliance', label: 'Record work-stretch compliance' },
  { key: 'compliance.verify', group: 'Compliance', label: 'Verify work-stretch compliance' },
  { key: 'compliance.verify_own', group: 'Compliance', label: 'Verify one’s own records (normally another person must)' },
  { key: 'compliance.list', group: 'Compliance', label: 'Change the work-stretch compliance list' },
  { key: 'project.submit', group: 'Compliance', label: 'Submit project compliance proof' },
  { key: 'project.verify', group: 'Compliance', label: 'Verify project compliance' },
  { key: 'project.settings', group: 'Compliance', label: 'Change project dates and the project compliance list' },
  // project definition and timeline
  { key: 'project.plan', group: 'Project', label: 'Define the project and its timeline (packages, Gantt, monthly targets, time extensions)' },
  { key: 'project.progress', group: 'Project', label: 'Record actual progress on the project timeline' },
  // daily field record
  { key: 'daily.submit', group: 'Daily log', label: 'Submit the daily log of a work stretch (quantities, labour, machines, time lost)' },
  { key: 'daily.verify', group: 'Daily log', label: 'Verify daily logs (accept, or return for correction)' },
  // materials
  { key: 'materials.receive', group: 'Materials', label: 'Record material received at the site store' },
  { key: 'materials.verify', group: 'Materials', label: 'Verify material receipts and do the stock check' },
  { key: 'materials.settings', group: 'Materials', label: 'Change the material list, norms, wastage allowances and start date' },
  // reforms (indicator reports: PIU → PMU → PDMC → Commissioner)
  { key: 'reform.report', group: 'Reforms', label: 'Report reform indicators (PIU, Level 1)' },
  { key: 'reform.check', group: 'Reforms', label: 'Super-check reform indicator reports (PMU)' },
  { key: 'reform.approve', group: 'Reforms', label: 'Give the final approval on reform indicator reports (Commissioner)' },
  { key: 'reform.review', group: 'Reforms', label: 'Approve super-checked reform indicator reports (PDMC)' },
  { key: 'reform.masters', group: 'Reforms', label: 'Add and change the masters: stages, project indicators, work indicators' },
  { key: 'office.record', group: 'Compliance', label: 'Keep the office records (consultations, environment, PIU staff and training, design check, O&M checklist, monthly worker and contractor returns) and register complaints' },
  { key: 'office.approve', group: 'Compliance', label: 'Approve office records (operations manual, design check, O&M checklist)' },
  { key: 'stage.set', group: 'Reforms', label: 'Set the work stage of a work stretch in order, skips are flagged (decides its work indicators)' },
  { key: 'action.manage', group: 'Reforms', label: 'Manage corrective actions: assign the owner, change the due date and severity, close or reopen' },
  // issues and grievances
  { key: 'issue.report', group: 'Issues and grievances', label: 'Report issues' },
  { key: 'issue.resolve', group: 'Issues and grievances', label: 'Resolve and re-open issues' },
  { key: 'issue.assign', group: 'Issues and grievances', label: 'Assign issues' },
  { key: 'issue.fix', group: 'Issues and grievances', label: 'Mark an issue as fixed, with a photo of the fix (the Site Engineer then confirms)' },
  { key: 'issue.extend', group: 'Issues and grievances', label: 'Give an issue more time, with a reason' },
  { key: 'issue.void', group: 'Issues and grievances', label: 'Void a duplicate or mistaken issue, with a reason (it stays listed)' },
  { key: 'issue.delete', group: 'Issues and grievances', label: 'Delete issues permanently' },
  { key: 'grievance.view', group: 'Issues and grievances', label: 'See citizen grievances (personal data)' },
  { key: 'grievance.mobile', group: 'Issues and grievances', label: 'See citizens’ full mobile numbers' },
  { key: 'grievance.act', group: 'Issues and grievances', label: 'Resolve, close or re-open grievances' },
  { key: 'grievance.assign', group: 'Issues and grievances', label: 'Reassign grievances' },
  // safety checks and incidents
  { key: 'check.record', group: 'Safety', label: 'Fill in the weekly work-zone check (a Contractor only while there is no Contractor Safety Officer)' },
  { key: 'check.confirm', group: 'Safety', label: 'Confirm or return the weekly work-zone check, and close the issues it raises' },
  { key: 'check.night', group: 'Safety', label: 'Record night checks' },
  { key: 'incident.report', group: 'Safety', label: 'Report incidents' },
  { key: 'incident.confirm', group: 'Safety', label: 'Confirm or return an incident report' },
  { key: 'incident.investigate', group: 'Safety', label: 'Investigate incidents and sign them off (PIU)' },
  { key: 'incident.signoff', group: 'Safety', label: 'Sign off serious incidents for TUFIDC and record the notice to KfW' },
  // utilities and files
  { key: 'utility.mark', group: 'Utilities and files', label: 'Mark and edit utilities on the map' },
  { key: 'utility.import', group: 'Utilities and files', label: 'Import utility files' },
  { key: 'files.upload', group: 'Utilities and files', label: 'Upload photos and documents' },
  // administration
  { key: 'admin.users', group: 'Administration', label: 'Manage users (add, disable, passwords, areas)' },
  { key: 'admin.roles', group: 'Administration', label: 'Manage roles and this permission grid' },
  { key: 'admin.settings', group: 'Administration', label: 'Change organisation settings and deadlines' },
  { key: 'admin.audit', group: 'Administration', label: 'See the audit log' },
] as const;
export type Action = (typeof ACTIONS)[number]['key'];
export const ACTION_KEYS = ACTIONS.map((a) => a.key) as Action[];

const FIELD: Role[] = ['contracting_assistant', 'field_inspector', 'aee', 'dee', 'commissioner', 'contractor', 'piu_officer'];
const OFFICERS: Role[] = ['aee', 'dee', 'commissioner', 'piu_officer'];
const SENIOR: Role[] = ['dee', 'commissioner', 'piu_officer'];

/** Who has each action by default (the rules before the grid existed). */
const DEFAULTS: Record<Action, Role[]> = {
  'stretch.create': OFFICERS,
  'status.update': FIELD,
  'restoration.approve': ['dee', 'commissioner', 'pmu_officer'],
  override: ['commissioner'],
  'front.record': FIELD,
  'front.submit': ['aee', 'dee'],
  'front.decide': ['piu_officer'],
  'compliance.record': FIELD,
  'compliance.verify': ['aee', 'dee', 'commissioner', 'pmu_officer'],
  'compliance.verify_own': ['commissioner'],
  'compliance.list': ['commissioner'],
  'project.submit': ['contractor', 'piu_officer', 'aee', 'dee', 'commissioner'],
  'project.verify': ['pmu_officer', 'commissioner'],
  'project.settings': ['commissioner'],
  'project.plan': ['pmu_officer', 'commissioner'],
  'project.progress': ['contractor', 'piu_officer', 'aee', 'dee', 'pmu_officer', 'commissioner'],
  'daily.submit': FIELD,
  'daily.verify': ['aee', 'dee', 'piu_officer', 'commissioner'],
  'materials.receive': ['contractor', 'contracting_assistant', 'aee', 'dee', 'commissioner', 'piu_officer'],
  'materials.verify': ['aee', 'dee', 'piu_officer', 'commissioner'],
  'materials.settings': ['pmu_officer', 'commissioner'],
  'reform.report': ['piu_officer'],
  'reform.check': ['pmu_officer'],
  'reform.approve': ['commissioner'],
  'reform.review': ['pgdmc_officer'],
  'reform.masters': ['pmu_officer', 'commissioner', 'system_admin', 'super_admin'],
  'office.record': ['piu_officer'],
  'office.approve': ['commissioner'],
  'stage.set': FIELD,
  'action.manage': ['pmu_officer', 'commissioner'],
  'issue.report': FIELD,
  'issue.resolve': OFFICERS,
  'issue.assign': SENIOR,
  'issue.fix': ['contractor', 'contracting_assistant', 'field_inspector'],
  'issue.extend': ['piu_officer'],
  'issue.void': ['piu_officer'],
  'issue.delete': ['commissioner'],
  'check.record': ['contractor'],
  'check.confirm': ['aee', 'dee'],
  'check.night': ['piu_officer'],
  'incident.report': FIELD,
  'incident.confirm': ['aee', 'dee'],
  'incident.investigate': ['piu_officer'],
  'incident.signoff': ['pgdmc_officer'],
  'grievance.view': ['contracting_assistant', 'field_inspector', 'aee', 'dee', 'commissioner', 'viewer', 'contractor', 'piu_officer', 'pmu_officer', 'pgdmc_officer'],
  'grievance.mobile': OFFICERS,
  'grievance.act': OFFICERS,
  'grievance.assign': SENIOR,
  'utility.mark': ['field_inspector', 'aee', 'dee', 'commissioner', 'piu_officer'],
  'utility.import': OFFICERS,
  'files.upload': FIELD,
  'admin.users': ['system_admin', 'super_admin'],
  'admin.roles': ['system_admin', 'super_admin'],
  'admin.settings': ['system_admin', 'super_admin'],
  'admin.audit': ['system_admin', 'super_admin', 'commissioner'],
};

export function defaultGrants(base: Role): Action[] {
  return ACTION_KEYS.filter((a) => DEFAULTS[a].includes(base));
}

/**
 * Contractor Safety Officer: a role every ULB starts with, based on the Contractor but much narrower. Every action has its own
 * row in the grid, because an action without a row follows the base role. So a release that adds an action also adds a row
 * for this role in its migration (the fronts test checks this).
 */
export const SAFETY_OFFICER = { key: 'r_contractor_safety_officer', label: 'Contractor Safety Officer', base: 'contractor' as Role, grants: ['issue.report', 'issue.fix', 'check.record', 'incident.report', 'files.upload'] as Action[] };
