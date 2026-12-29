/** Incidents and their investigation (Draft 11: F-09). Used by the form and by the server. */
import type { Role } from './index.ts';

export const INCIDENT_TYPES = {
  injury: 'Injury', near_miss: 'Near miss', dangerous: 'Dangerous occurrence', utility: 'Utility line struck', power_cable: 'Live power cable struck', traffic: 'Traffic accident at a work zone',
  death: 'Death', harassment: 'Harassment or abuse', labour: 'Child or forced labour', pollution: 'Major pollution', spill: 'Sewage spill from a live sewer', vehicle: 'Accident with a project vehicle away from the work zone',
} as const;
export type IncidentType = keyof typeof INCIDENT_TYPES;
export const PERSON_TYPES = { worker: 'A worker', public: 'A member of the public', none: 'Nobody' } as const;
export type PersonType = keyof typeof PERSON_TYPES;
export const INCIDENT_SEVERITY = { none: 'Nobody hurt', minor: 'Minor', serious: 'Serious', disability: 'Permanent disability', death: 'Death' } as const;
export type IncidentSeverity = keyof typeof INCIDENT_SEVERITY;
export const INCIDENT_STATUS = {
  reported: 'Waiting for the Site Engineer', returned: 'Returned to the reporter', confirmed: 'Being investigated', investigated: 'Waiting for the PIU’s sign-off', signed: 'Waiting for TUFIDC’s sign-off', closed: 'Closed',
} as const;
export type IncidentStatus = keyof typeof INCIDENT_STATUS;

/** SS-19. */
export const REPORT_WITHIN_H = 24;
export const INVESTIGATE_DAYS = 7;

/** Death, disablement, an injury to a member of the public, harassment, child or forced labour, major pollution. */
export const isSerious = (x: { type: string; person_type: string; severity: string }) =>
  ['death', 'harassment', 'labour', 'pollution'].includes(x.type) || x.severity === 'death' || x.severity === 'disability' || (x.person_type === 'public' && x.severity !== 'none');
/** Harassment or abuse: closed to everybody but those below, from the first save. */
export const isRestricted = (type: string) => type === 'harassment';
/** Who opens restricted cases. This is fixed, and not in the permission grid, so that nobody can give it to themselves. Every opening is logged. */
export const RESTRICTED_ROLES: readonly Role[] = ['piu_officer', 'pgdmc_officer'];
export const opensRestricted = (role: string) => (RESTRICTED_ROLES as readonly string[]).includes(role);

export const reportedLate = (occurred: string, reported: string) => Date.parse(reported) - Date.parse(occurred) > REPORT_WITHIN_H * 3600000;
