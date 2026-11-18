/**
 * Material tracking: the starting material list, what each norm is based on, and the shapes shared by server and screens.
 */

/** What verified work a material's norm is counted against. */
export const MATERIAL_BASIS = [
  { key: 'pipe_m', label: 'per metre of pipe laid (same diameter)' },
  { key: 'manholes', label: 'per manhole built' },
  { key: 'ics', label: 'per house connection (IC)' },
  { key: 'road_m', label: 'per metre of road restored' },
  { key: 'none', label: 'no norm (track stock only)' },
] as const;
export type MaterialBasis = (typeof MATERIAL_BASIS)[number]['key'];

export const MATERIAL_GROUPS = [
  { key: 'pipe', label: 'Pipes' },
  { key: 'manhole', label: 'Manholes' },
  { key: 'ic', label: 'House connections' },
  { key: 'civil', label: 'Civil' },
] as const;

export interface Material {
  id: number; key: string; name: string; unit: string; grp: string; dia_mm: number | null; basis: MaterialBasis;
  rate: number | null; wastage_pct: number | null; needs_cert: boolean; active: boolean; sort: number;
}

/** The list a ULB starts with. Wastage allowances are left empty: they come from the contract. */
export const DEFAULT_MATERIALS: Omit<Material, 'id' | 'active'>[] = [
  ...[200, 250, 300, 350, 400, 450, 500, 600].map((d, i) => ({ key: `pipe_${d}`, name: `Sewer pipe ${d} mm`, unit: 'm', grp: 'pipe', dia_mm: d, basis: 'pipe_m' as const, rate: 1, wastage_pct: null, needs_cert: true, sort: 10 + i })),
  { key: 'mh_cover', name: 'Manhole cover and frame', unit: 'no.', grp: 'manhole', dia_mm: null, basis: 'manholes', rate: 1, wastage_pct: null, needs_cert: true, sort: 30 },
  { key: 'mh_sections', name: 'Precast manhole rings / sections', unit: 'no.', grp: 'manhole', dia_mm: null, basis: 'none', rate: null, wastage_pct: null, needs_cert: true, sort: 31 },
  { key: 'ic_chamber', name: 'House connection (IC) chamber', unit: 'no.', grp: 'ic', dia_mm: null, basis: 'ics', rate: 1, wastage_pct: null, needs_cert: true, sort: 40 },
  { key: 'cement', name: 'Cement', unit: 'bags', grp: 'civil', dia_mm: null, basis: 'none', rate: null, wastage_pct: null, needs_cert: true, sort: 50 },
  { key: 'steel', name: 'Reinforcement steel', unit: 'kg', grp: 'civil', dia_mm: null, basis: 'none', rate: null, wastage_pct: null, needs_cert: true, sort: 51 },
  { key: 'sand', name: 'Sand', unit: 'cu m', grp: 'civil', dia_mm: null, basis: 'none', rate: null, wastage_pct: null, needs_cert: false, sort: 52 },
  { key: 'aggregate', name: 'Bedding aggregate', unit: 'cu m', grp: 'civil', dia_mm: null, basis: 'none', rate: null, wastage_pct: null, needs_cert: false, sort: 53 },
];

/** Daily quantities → what a material's norm says should have been used. */
export function normUse(m: Pick<Material, 'basis' | 'rate' | 'dia_mm'>, q: { pipe?: Record<string, number>; manholes?: number; ics?: number; road_m?: number }): number {
  if (m.rate == null || m.basis === 'none') return 0;
  const r = Number(m.rate);
  if (m.basis === 'pipe_m') return (Number(q.pipe?.[String(m.dia_mm)]) || 0) * r;
  if (m.basis === 'manholes') return (Number(q.manholes) || 0) * r;
  if (m.basis === 'ics') return (Number(q.ics) || 0) * r;
  if (m.basis === 'road_m') return (Number(q.road_m) || 0) * r;
  return 0;
}

/** A stock check is due after this many days. */
export const STOCK_CHECK_DAYS = 30;
