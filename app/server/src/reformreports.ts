/**
 * Reform outputs:
 *  - pipeline ages: for each step of the chain, how many reports wait there and how long the oldest has waited
 *    (days since its last step), for project and work-indicator reports;
 *  - verified compliances: reports with the Commissioner’s final approval (fully verified), with who signed off and days to verify;
 *  - CSV downloads (open in Excel): reform scorecard, indicator-wise compliance, corrective actions, verified compliances.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { ACTION_SEVERITY, ACTION_STATUS, indiaDate, REFORM_RESULT, REFORMS, type ReformResult } from 'shared';
import type { Db } from './db.ts';
import { iso, type Q } from './works.ts';
import { scorecard } from './scorecard.ts';
import { combined } from './combined.ts';
import { has } from './perms.ts';
import { HttpError, audit } from './auth.ts';
import { cur } from './ulbctx.ts';
const U = () => Number(cur());

const daysSince = (at: unknown, today = indiaDate()) => {
  const d = iso(at)?.slice(0, 10);
  return d ? Math.max(0, Math.round((Date.parse(today) - Date.parse(d)) / 86400000)) : 0;
};

/** Reports waiting at each step (newest report per indicator and period, or per stretch and indicator). */
export async function pipelineAges(q: Q) {
  const latest = (table: string, steps: string, keyCols: string) => q<{ status: string; last_at: unknown }>(
    `SELECT x.status, (SELECT max(s.at) FROM ${steps} s WHERE s.report_id = x.id) AS last_at FROM (
       SELECT DISTINCT ON (${keyCols}) id, status FROM ${table} WHERE ulb_id = ${U()} ORDER BY ${keyCols}, id DESC) x`);
  const sum = (rows: { status: string; last_at: unknown }[]) => Object.fromEntries(['submitted', 'checked', 'approved', 'returned', 'reviewed'].map((s) => {
    const r = rows.filter((x) => x.status === s);
    return [s, { n: r.length, oldest_days: r.length ? Math.max(...r.map((x) => daysSince(x.last_at))) : null }];
  }));
  return {
    project: sum(await latest('reform_reports', 'reform_steps', 'indicator, period')),
    work: sum(await latest('work_reports', 'work_steps', 'stretch_code, indicator_id, period')),
  };
}

interface VRow { kind: 'project' | 'work'; id: string; code: string; name: string; reform: string; place: string; period: string; result: ReformResult; files: unknown[]; observation: boolean; submitted_at: unknown; reviewed_at: unknown; reviewed_by: string | null }
export async function verified(q: Q, f: { kind?: string; result?: string } = {}) {
  const rows = await q<VRow>(
    `SELECT 'project' AS kind, r.id, r.indicator AS code, coalesce(i.name, '') AS name, coalesce(i.reform, '') AS reform, r.period AS place, r.period, r.result, r.files, r.observation, r.submitted_at,
            s.at AS reviewed_at, us.name AS reviewed_by
       FROM reform_reports r JOIN reform_steps s ON s.report_id = r.id AND s.step = 'reviewed' LEFT JOIN users us ON us.id = s.by_user
       LEFT JOIN LATERAL (SELECT name, reform FROM indicator_master m WHERE m.ulb_id = r.ulb_id AND m.code = r.indicator ORDER BY m.kind, m.active DESC, m.id LIMIT 1) i ON true
      WHERE r.ulb_id = ${U()} AND r.status = 'reviewed'
     UNION ALL
     SELECT 'work', r.id, i.code, i.name, i.reform, r.stretch_code, r.period, r.result, r.files, r.observation, r.submitted_at, s.at, us.name
       FROM work_reports r JOIN work_steps s ON s.report_id = r.id AND s.step = 'reviewed' LEFT JOIN users us ON us.id = s.by_user
       JOIN indicator_master i ON i.id = r.indicator_id
      WHERE r.ulb_id = ${U()} AND r.status = 'reviewed'
     ORDER BY reviewed_at DESC LIMIT 2000`);
  const cb = await combined(q);
  const all = rows.map((r) => ({
    kind: r.kind, id: Number(r.id), code: r.code, ...cb.show(r.code, r.name), reform: r.reform, place: r.place, period: r.period, result: r.result, result_label: REFORM_RESULT[r.result],
    evidence: (r.files ?? []).length, observation: r.observation, submitted_at: iso(r.submitted_at), reviewed_at: iso(r.reviewed_at), reviewed_by: r.reviewed_by,
    days_to_verify: Math.max(0, Math.round((Date.parse(iso(r.reviewed_at) ?? '') - Date.parse(iso(r.submitted_at) ?? '')) / 86400000)),
  }));
  const shown = all.filter((r) => (!f.kind || r.kind === f.kind) && (!f.result || r.result === f.result));
  const n = (res: ReformResult) => all.filter((r) => r.result === res).length;
  return {
    totals: { verified: all.length, complied: n('pass'), partial: n('partial'), not_complied: n('fail'), na: n('na'),
      avg_days: all.length ? Math.round(all.reduce((a, r) => a + r.days_to_verify, 0) / all.length) : null },
    reports: shown,
  };
}

// ---------------- CSV ----------------
const cell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : typeof v === 'number' ? String(Math.round(v * 1000) / 1000) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (head: string[], rows: unknown[][]) => '﻿' + [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
const pct = (v: number | null) => (v === null ? '' : Math.round(v * 1000) / 10);
function send(reply: FastifyReply, name: string, body: string) {
  reply.header('Content-Type', 'text/csv; charset=utf-8');
  reply.header('Content-Disposition', `attachment; filename="${name}_${indiaDate()}.csv"`);
  return reply.send(body);
}

export function registerReformReports(app: FastifyInstance, db: Db) {
  const q: Q = db.query.bind(db);
  app.get('/api/reforms/pipeline', async () => pipelineAges(q));
  app.get<{ Querystring: { kind?: string; result?: string } }>('/api/reforms/verified', async (req) => verified(q, req.query));

  const guard = (u: { perms: readonly string[] }) => {
    if (!['reform.report', 'reform.check', 'reform.approve', 'reform.review', 'reform.masters', 'action.manage'].some((a) => has(u, a as never)))
      throw new HttpError(403, 'Reform reports are for the reform team.');
  };
  app.get('/api/reports/reform-scorecard.csv', async (req, reply) => {
    guard(req.user!);
    const s = await scorecard(q);
    const line = (t: (typeof s)['tally'], ev: number | null, a: { open: number; overdue: number }) => [t.complied, t.partial, t.not_complied, t.na, t.not_reported, pct(ev), a.open, a.overdue];
    const rows = s.reforms.map((r) => [r.code, r.title, ...line(r.tally, r.evidence, r.actions)]);
    rows.push(['', 'All reforms', ...line(s.tally, s.evidence, s.actions)]);
    await audit(db, req.user!.id, 'report_downloaded', { report: 'reform-scorecard' });
    return send(reply, 'Reform_scorecard', csv(['Reform code', 'Reform', 'Complied', 'Partially complied', 'Not complied', 'Not applicable', 'Not reported', 'Results with evidence %', 'Open actions', 'Overdue actions'], rows));
  });
  app.get('/api/reports/indicator-compliance.csv', async (req, reply) => {
    guard(req.user!);
    const s = await scorecard(q), on = s.reforms.some((r) => r.indicators.some((i) => i.was));
    const rows = s.reforms.flatMap((r) => r.indicators.map((i) => [r.code, r.title, i.show, i.name, i.kind === 'project' ? 'Project' : 'Work stretches',
      i.tally.complied, i.tally.partial, i.tally.not_complied, i.tally.na, i.tally.not_reported, i.tally.with_evidence, ...(on ? [i.was] : [])]));
    await audit(db, req.user!.id, 'report_downloaded', { report: 'indicator-compliance' });
    return send(reply, 'Indicator_compliance', csv(['Reform code', 'Reform', 'Indicator code', 'Indicator', 'Reported for',
      'Complied', 'Partially complied', 'Not complied', 'Not applicable', 'Not reported', 'Results with evidence', ...(on ? ['Earlier code'] : [])], rows));
  });
  app.get('/api/reports/corrective-actions.csv', async (req, reply) => {
    guard(req.user!);
    const rows = await q<{ id: string; reform: string; indicator: string; source: string; stretch_code: string | null; period: string; result: string; finding: string; severity: 'low' | 'medium' | 'high';
      owner: string | null; due_date: unknown; status: 'open' | 'done' | 'closed'; created_at: unknown; closed_at: unknown; closure_note: string }>(
      `SELECT a.*, o.name AS owner FROM corrective_actions a LEFT JOIN users o ON o.id = a.owner_id WHERE a.ulb_id = ${U()} ORDER BY a.id`);
    const today = indiaDate();
    const cb = await combined(q);
    const out = rows.map((a) => {
      const due = (a.due_date instanceof Date ? a.due_date.toISOString() : String(a.due_date)).slice(0, 10);
      const opened = iso(a.created_at)?.slice(0, 10) ?? '';
      const end = a.status === 'closed' ? iso(a.closed_at)?.slice(0, 10) ?? today : today;
      return [`CA-${String(a.id).padStart(4, '0')}`, a.reform, REFORMS.find((r) => r.code === a.reform)?.title ?? '', cb.show(a.indicator).show, a.source === 'work' ? a.stretch_code : `Project ${a.period}`.trim(),
        a.result === 'fail' ? 'Not complied' : 'Partially complied', a.finding, ACTION_SEVERITY[a.severity], a.owner ?? 'PIU (not assigned)', due, ACTION_STATUS[a.status],
        a.status !== 'closed' && due < today ? 'Yes' : 'No', Math.round((Date.parse(end) - Date.parse(opened)) / 86400000), a.closure_note];
    });
    await audit(db, req.user!.id, 'report_downloaded', { report: 'corrective-actions' });
    return send(reply, 'Corrective_actions', csv(['ID', 'Reform code', 'Reform', 'Indicator', 'Where', 'Result', 'Finding', 'Severity', 'Owner', 'Due', 'Status', 'Overdue', 'Ageing (days)', 'What was done'], out));
  });
  app.get('/api/reports/verified-compliances.csv', async (req, reply) => {
    guard(req.user!);
    const v = await verified(q);
    const rows = v.reports.map((r) => [r.kind === 'project' ? 'Project' : 'Work stretch', r.reform, r.show, r.name, r.kind === 'work' && r.period ? `${r.place}, ${r.period}` : r.place, r.result_label, r.evidence, r.observation ? 'Yes' : 'No',
      r.submitted_at?.slice(0, 10), r.reviewed_at?.slice(0, 10), r.reviewed_by ?? '', r.days_to_verify]);
    await audit(db, req.user!.id, 'report_downloaded', { report: 'verified-compliances' });
    return send(reply, 'Verified_compliances', csv(['Reported for', 'Reform code', 'Indicator code', 'Indicator', 'Period / stretch', 'Verified result', 'Evidence files', 'Commissioner’s observations',
      'Reported on', 'Reviewed on', 'Reviewed by', 'Days to verify'], rows));
  });
}
