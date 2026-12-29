/**
 * The Draft 11 lists (Compliance Indicators and Forms), kept beside the lists in use:
 *  - the 22 indicators and their 101 parts with pass marks, each linked to the code(s) reports are stored under. They
 *    are used from the change-over day (combined.ts); before it, the report form shows the coming pass marks for reference;
 *  - the service standards: each value is proposed by those who keep the masters and approved by the Commissioner
 *    from a date. Earlier values are kept, so a result can always be read against the value of its day.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { indiaDate, type DraftIndicator, type IndicatorPart, type ServiceStandard, type StandardValue } from 'shared';
import { audit, HttpError, type SessionUser } from './auth.ts';
import type { Db } from './db.ts';
import { iso, type Q } from './works.ts';
import { has } from './perms.ts';
import { cur } from './ulbctx.ts';
const U = () => Number(cur());

const IND_COLS = 'code, grp, name, theme, reform, earlier, kfw, checked_on, period, starts, work_stage, records, reviews, verifies, why, rule, records_used, measure, combine, nothing_due, evidence, in_use, cycle';
const PART_COLS = 'indicator, no, what, measure, pass_mark, pass_type, threshold, effect, records, to_confirm, active, stages, phase, every, months, must';

export async function draftIndicators(q: Q, earlierCode?: string): Promise<(DraftIndicator & { parts: IndicatorPart[] })[]> {
  const inds = await q<DraftIndicator>(
    `SELECT ${IND_COLS} FROM draft_indicators WHERE ulb_id = ${U()} ${earlierCode ? 'AND earlier @> $1::jsonb' : ''} ORDER BY sort, code`, earlierCode ? [JSON.stringify([earlierCode])] : []);
  if (!inds.length) return [];
  const parts = await q<IndicatorPart>(`SELECT ${PART_COLS} FROM indicator_parts WHERE ulb_id = ${U()} AND indicator = ANY($1::text[]) ORDER BY indicator, no`, [inds.map((i) => i.code)]);
  return inds.map((i) => ({ ...i, parts: parts.filter((p) => p.indicator === i.code) }));
}

/** Every standard with its values: the one in force today (approved, its date reached), and the newest one. */
export async function serviceStandards(q: Q): Promise<ServiceStandard[]> {
  const rows = await q<Omit<ServiceStandard, 'values' | 'in_force' | 'latest'>>(`SELECT code, area, standard, basis, used_by FROM service_standards WHERE ulb_id = ${U()} ORDER BY sort, code`);
  const vals = await q<{ id: string; code: string; value: string; status: StandardValue['status']; effective_from: string | null; note: string; set_by_name: string | null; set_at: unknown; approved_by_name: string | null; approved_at: unknown }>(
    `SELECT v.id, v.code, v.value, v.status, to_char(v.effective_from, 'YYYY-MM-DD') AS effective_from, v.note, a.name AS set_by_name, v.set_at, b.name AS approved_by_name, v.approved_at
     FROM service_standard_values v LEFT JOIN users a ON a.id = v.set_by LEFT JOIN users b ON b.id = v.approved_by WHERE v.ulb_id = ${U()} ORDER BY v.id DESC`);
  const today = indiaDate();
  return rows.map((r) => {
    const values: StandardValue[] = vals.filter((v) => v.code === r.code).map((v) => ({
      id: Number(v.id), value: v.value, status: v.status, effective_from: v.effective_from, note: v.note,
      set_by_name: v.set_by_name, set_at: iso(v.set_at), approved_by_name: v.approved_by_name, approved_at: iso(v.approved_at),
    }));
    const inForce = values.filter((v) => v.status === 'approved' && v.effective_from && v.effective_from <= today)
      .sort((a, b) => b.effective_from!.localeCompare(a.effective_from!) || b.id - a.id)[0] ?? null;
    return { ...r, values, in_force: inForce, latest: values[0] ?? null };
  });
}

const partBody = z.object({
  indicator: z.string().regex(/^[WP]-\d\d$/), no: z.number().int().min(1).max(50),
  what: z.string().trim().min(3).max(2000), measure: z.string().trim().max(3000).default(''), pass_mark: z.string().trim().max(1000).default(''),
  pass_type: z.string().trim().max(60).default('As written'), threshold: z.string().trim().max(200).default(''), effect: z.enum(['status', 'flag', 'report', 'none']).default('status'),
  records: z.string().trim().max(1000).default(''), to_confirm: z.boolean().default(false), active: z.boolean().default(true),
  stages: z.array(z.number().int().min(0).max(99)).max(30).optional(),
  phase: z.enum(['', 'before_works', 'works', 'before_commissioning', 'commissioned', 'year_after']).optional(), every: z.enum(['', 'once', 'yearly']).optional(),
  months: z.array(z.number().int().min(1).max(12)).max(12).optional(), must: z.boolean().optional(),
});
const nums = (v: number[]) => [...new Set(v)].sort((x, y) => x - y);
const standardBody = z.object({
  code: z.string().trim().regex(/^SS-\d{2,3}$/, 'Code: SS- and a number, e.g. SS-64.'), area: z.string().trim().max(200).default(''), standard: z.string().trim().min(3).max(1000),
  basis: z.string().trim().max(1000).default(''), used_by: z.string().trim().max(1000).default(''), value: z.string().trim().min(1).max(500),
});
const valueBody = z.object({ value: z.string().trim().min(1, 'Write the value.').max(500), note: z.string().trim().max(1000).default('') });
const approveBody = z.object({ value_id: z.number().int().positive(), effective_from: z.string().regex(/^\d{4}-\d\d-\d\d$/, 'Give the date it applies from.').refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d), 'Give a real date.') });

/** The Commissioner approves the standards. */
const mayApprove = (u: SessionUser) => u.role === 'commissioner';

export function registerDraft11(app: FastifyInstance, db: Db) {
  const q: Q = db.query.bind(db);
  const parse = <T>(s: z.ZodType<T>, v: unknown): T => {
    const r = s.safeParse(v);
    if (r.success) return r.data;
    const i = r.error.issues[0];
    throw new HttpError(400, i?.message && !/^(Invalid|Expected|Too|String|Required)/.test(i.message) ? i.message : `Check the field "${i?.path.join('.') || 'input'}".`);
  };
  const keeper = (u: SessionUser) => { if (!has(u, 'reform.masters')) throw new HttpError(403, 'Only those who keep the masters can change this.'); };

  app.get('/api/masters/draft11', async (req) => ({ indicators: await draftIndicators(q), can_edit: has(req.user!, 'reform.masters') }));
  /** The Draft 11 indicators that continue an indicator in use (for reference on its report form). */
  app.get<{ Params: { code: string } }>('/api/draft11/for/:code', async (req) => ({ indicators: await draftIndicators(q, req.params.code) }));

  app.post('/api/masters/draft11/parts', async (req) => {
    const u = req.user!;
    keeper(u);
    const b = parse(partBody, req.body);
    if (!(await q(`SELECT 1 FROM draft_indicators WHERE ulb_id = ${U()} AND code = $1`, [b.indicator])).length) throw new HttpError(404, 'That indicator is not in the Draft 11 list.');
    const [old] = await q<IndicatorPart>(`SELECT ${PART_COLS} FROM indicator_parts WHERE ulb_id = ${U()} AND indicator = $1 AND no = $2`, [b.indicator, b.no]);
    await q(
      `INSERT INTO indicator_parts (ulb_id, ${PART_COLS}, updated_by) VALUES (${U()},$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$13::jsonb,$14,$15,$16::jsonb,$17,$12)
       ON CONFLICT (ulb_id, indicator, no) DO UPDATE SET what = $3, measure = $4, pass_mark = $5, pass_type = $6, threshold = $7, effect = $8, records = $9, to_confirm = $10, active = $11, stages = $13::jsonb, phase = $14, every = $15, months = $16::jsonb, must = $17, updated_by = $12, updated_at = now()`,
      [b.indicator, b.no, b.what, b.measure, b.pass_mark, b.pass_type, b.threshold, b.effect, b.records, b.to_confirm, b.active, u.id, JSON.stringify(nums(b.stages ?? old?.stages ?? [])),
        b.phase ?? old?.phase ?? '', b.every ?? old?.every ?? '', JSON.stringify(nums(b.months ?? old?.months ?? [])), b.must ?? old?.must ?? false]);
    await audit(db, u.id, old ? 'indicator_part_changed' : 'indicator_part_added', { before: old ?? null, after: b });
    return { ok: true };
  });

  /** The name an indicator is shown by in the combined list. */
  app.post('/api/masters/draft11/name', async (req) => {
    const u = req.user!;
    keeper(u);
    const b = parse(z.object({ code: z.string().regex(/^[WP]-\d\d$/), name: z.string().trim().min(3, 'Write the name.').max(300) }), req.body);
    const [old] = await q<{ name: string }>(`SELECT name FROM draft_indicators WHERE ulb_id = ${U()} AND code = $1`, [b.code]);
    if (!old) throw new HttpError(404, 'That indicator is not in the combined list.');
    await q(`UPDATE draft_indicators SET name = $2, updated_by = $3, updated_at = now() WHERE ulb_id = ${U()} AND code = $1`, [b.code, b.name, u.id]);
    await audit(db, u.id, 'combined_indicator_renamed', { code: b.code, before: old.name, after: b.name });
    return { ok: true };
  });

  /** How often a work indicator is reported from the change-over day. */
  app.post('/api/masters/draft11/cycle', async (req) => {
    const u = req.user!;
    keeper(u);
    const b = parse(z.object({ code: z.string().regex(/^W-\d\d$/, 'Only work indicators have this choice.'), cycle: z.enum(['', 'monthly', 'project']) }), req.body);
    const [old] = await q<{ cycle: string }>(`SELECT cycle FROM draft_indicators WHERE ulb_id = ${U()} AND code = $1`, [b.code]);
    if (!old) throw new HttpError(404, 'That indicator is not in the combined list.');
    await q(`UPDATE draft_indicators SET cycle = $2, updated_by = $3, updated_at = now() WHERE ulb_id = ${U()} AND code = $1`, [b.code, b.cycle, u.id]);
    await audit(db, u.id, 'combined_indicator_cycle', { code: b.code, before: old.cycle, after: b.cycle });
    return { ok: true };
  });

  app.get('/api/masters/standards', async (req) => ({ standards: await serviceStandards(q), can_edit: has(req.user!, 'reform.masters'), can_approve: mayApprove(req.user!) }));

  app.post('/api/masters/standards', async (req) => {
    const u = req.user!;
    keeper(u);
    const b = parse(standardBody, req.body);
    await db.tx(async (t) => {
      const [r] = await t(
        `INSERT INTO service_standards (ulb_id, code, area, standard, basis, used_by, sort)
         SELECT ${U()}, $1, $2, $3, $4, $5, coalesce(max(sort), 0) + 10 FROM service_standards WHERE ulb_id = ${U()} ON CONFLICT DO NOTHING RETURNING code`, [b.code, b.area, b.standard, b.basis, b.used_by]);
      if (!r) throw new HttpError(409, `${b.code} is already in the list.`);
      await t(`INSERT INTO service_standard_values (ulb_id, code, value, status, set_by) VALUES (${U()}, $1, $2, 'proposed', $3)`, [b.code, b.value, u.id]);
    });
    await audit(db, u.id, 'service_standard_added', b);
    return { ok: true };
  });

  app.post<{ Params: { code: string } }>('/api/masters/standards/:code/value', async (req) => {
    const u = req.user!;
    keeper(u);
    const b = parse(valueBody, req.body);
    const code = req.params.code;
    if (!(await q(`SELECT 1 FROM service_standards WHERE ulb_id = ${U()} AND code = $1`, [code])).length) throw new HttpError(404, 'That standard is not in the list.');
    await q(`INSERT INTO service_standard_values (ulb_id, code, value, status, note, set_by) VALUES (${U()}, $1, $2, 'proposed', $3, $4)`, [code, b.value, b.note, u.id]);
    await audit(db, u.id, 'service_standard_proposed', { code, ...b });
    return { ok: true };
  });

  app.post<{ Params: { code: string } }>('/api/masters/standards/:code/approve', async (req) => {
    const u = req.user!;
    if (!mayApprove(u)) throw new HttpError(403, 'The Commissioner approves the service standards.');
    const b = parse(approveBody, req.body);
    const code = req.params.code;
    const value = await db.tx(async (t) => {
      // lock the standard, so a new value cannot slip in between
      await t(`SELECT 1 FROM service_standards WHERE ulb_id = ${U()} AND code = $1 FOR UPDATE`, [code]);
      const [v] = await t<{ id: string; value: string; status: string; set_by: string | null }>(`SELECT id, value, status, set_by FROM service_standard_values WHERE ulb_id = ${U()} AND code = $1 ORDER BY id DESC LIMIT 1`, [code]);
      if (!v) throw new HttpError(404, 'That standard is not in the list.');
      if (Number(v.id) !== b.value_id) throw new HttpError(409, 'A newer value has been proposed. Open the standard again.');
      if (v.status === 'approved') throw new HttpError(409, 'This value is already approved.');
      if (v.status === 'confirm') throw new HttpError(400, 'This value is still to be confirmed. Propose the agreed value first.');
      if (v.set_by === u.id) throw new HttpError(403, 'You proposed this value; another person must approve it.');
      await t(`UPDATE service_standard_values SET status = 'approved', effective_from = $2, approved_by = $3, approved_at = now() WHERE id = $1`, [v.id, b.effective_from, u.id]);
      return v.value;
    });
    await audit(db, u.id, 'service_standard_approved', { code, value, effective_from: b.effective_from });
    return { ok: true };
  });
}
