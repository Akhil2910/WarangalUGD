/** What the signed-in person may do (from their role's row in the permission grid). Set at sign-in. */
let PERMS = new Set<string>();
export const setPerms = (p: readonly string[] | undefined) => { PERMS = new Set(p ?? []); };
export const allowed = (action: string) => PERMS.has(action);
export const allowedAny = (...actions: string[]) => actions.some((a) => PERMS.has(a));
/** Hours this ULB gives each kind of issue. Set at sign-in with the permissions. */
let HOURS: Record<string, number | null> = {};
export const setDueHours = (h: Record<string, number | null> | undefined) => { HOURS = h ?? {}; };
export const dueHours = (kind: string): number | null => HOURS[kind] ?? null;
