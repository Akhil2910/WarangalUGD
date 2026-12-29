import { useCallback, useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import type { Map as MlMap, MapGeoJSONFeature, MapMouseEvent } from 'maplibre-gl';
import { Protocol } from 'pmtiles';
import { COMPLIANCE_THEME, EXISTING_DRAINS, NO_CITIZEN_DATA, ROLE_LABEL, ROLE_RANK, STAGES, UTILITY_LAYERS, utilityLayer, type Role } from 'shared';
import { DashboardPage } from './works/DashboardPage.tsx';
import { GrievancesPage } from './works/GrievancesPage.tsx';
import { UtilitiesPage, UtilityForm } from './works/UtilitiesPage.tsx';
import { api, type User } from './api.ts';
import { applyLayerStyle, buildStyle, LAYER_GROUPS, PIPE_WIDTHS, STYLE_DEFS, stageColorExpr, type LayerStyle, type Meta, type StyleKey } from './mapStyle.ts';
import { ReportIssueModal } from './works/ReportIssue.tsx';
import { StyleModal } from './works/StyleModal.tsx';
import { StretchCard, type Card } from './works/StretchCard.tsx';
import { SafetyPage, type SafetyFocus } from './works/Safety.tsx';
import { IncidentsPage } from './works/Incidents.tsx';
import { FrontsPage, type FrontFocus } from './works/Fronts.tsx';
import { WorksPage, EMPTY_FILTERS, type Filters } from './works/WorksPage.tsx';
import { CompliancePage } from './works/CompliancePage.tsx';
import { IssueDetail, IssuesPage, type IssueRow } from './works/IssuesPage.tsx';
import { ProjectPage } from './works/ProjectPage.tsx';
import { DailyPage } from './works/Daily.tsx';
import { WorkPanel, newWork, type Preview, type WorkState } from './works/WorkPanel.tsx';
import { FontButtons, Icon } from './ui.tsx';
import { allowed, allowedAny } from './perm.ts';
import { AdminPage } from './works/AdminPage.tsx';
import { MapNav, type AreaType } from './MapNav.tsx';
import { countOf, MyTasksButton, MyTasksModal, TodayPage, useMyTasks, type Task } from './works/MyTasks.tsx';
import { SideNav, useKept, useWide } from './works/SideNav.tsx';
import { PmuHome } from './works/PmuHome.tsx';
import { canVerifySomething, ToVerifyPage, type VerifyFocus, type VKind } from './works/ToVerify.tsx';
import { QuickJump } from './works/QuickJump.tsx';
import { MaterialRecon, MaterialsPage } from './works/Materials.tsx';
import { ReformsPage } from './works/Reforms.tsx';
import { WorkReportsPage, type WorkFilter } from './works/WorkIndicators.tsx';
import { MastersPage } from './works/Masters.tsx';
import { OfficePage, type OfficeFocus } from './works/Office.tsx';
import { TimedPage } from './works/Timed.tsx';
import { ScorecardPage } from './works/Scorecard.tsx';
import { ActionsPage, type ActionFilter } from './works/Actions.tsx';
import { VerifiedPage } from './works/Verified.tsx';
import { addUtilityIcons, utilIconUrl } from './utilIcons.ts';
// MapLibre 6 runs its tile parsing in a separate worker file; let Vite bundle it and tell MapLibre where it is.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

maplibregl.setWorkerUrl(workerUrl);
let protocolAdded = false;

interface SearchResult { kind: string; label: string; detail: string; lon: number; lat: number }
type BBox = [number, number, number, number];
interface Boundary { type: 'wards' | 'admin' | 'sewerzones'; key: string | number; name: string; info: string; bbox: BBox; ward?: number; zone?: string; sewer?: string }
type GeoFC = { features: { properties: Record<string, unknown>; geometry: { type: string; coordinates: unknown } }[] };
interface SitePipe { id: number; code: string; length_m: number; dia_mm: number; stretch: string }

const bboxOf = (coords: unknown): BBox => {
  const pts: number[][] = [];
  const walk = (c: unknown) => (Array.isArray(c) && typeof c[0] === 'number' ? pts.push(c as number[]) : (c as unknown[]).forEach(walk));
  walk(coords);
  return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
};
type Tab = 'fronts' | 'safety' | 'incidents' | 'office' | 'verify' | 'timed' | 'reforms' | 'scorecard' | 'actions' | 'verified' | 'wreports' | 'masters' | 'today' | 'dashboard' | 'dreports' | 'pprogress' | 'materials' | 'mrecon' | 'project' | 'map' | 'daily' | 'works' | 'issues' | 'grievances' | 'compliance' | 'utilities' | 'admin';
const kept = (k: string) => { try { return !!sessionStorage.getItem(k); } catch { return false; } };
type Hub = 'work' | 'map' | 'site' | 'compliance' | 'reports' | 'setup';
/** The menu groups, each with its pages. The narrow bar and phones show the groups, with the pages as sub-tabs; the wide menu names them all. */
const HUBS: { key: Hub; label: string; icon: string; leaves: [Tab, string, string][] }[] = [
  { key: 'work', label: 'Home', icon: 'home', leaves: [['today', 'Home', 'home'], ['verify', 'To verify', 'check'], ['timed', 'Timed activities', 'clock']] },
  { key: 'map', label: 'Map', icon: 'map', leaves: [['map', 'Map', 'map']] },
  { key: 'site', label: 'Site', icon: 'works', leaves: [['works', 'Work stretches', 'works'], ['fronts', 'Before digging', 'check'], ['safety', 'Safety checks', 'legend'], ['daily', 'Daily log', 'daily'], ['materials', 'Materials', 'box'], ['project', 'Project timeline', 'project'], ['utilities', 'Utilities', 'utilities']] },
  { key: 'compliance', label: 'Compliance', icon: 'compliance', leaves: [['reforms', 'Reforms', 'reforms'], ['wreports', 'Work-indicator reports', 'legend'], ['office', 'Office records', 'daily'], ['compliance', 'Compliance items', 'compliance'], ['actions', 'Corrective actions', 'fix'], ['issues', 'Issues', 'issues'], ['incidents', 'Incidents', 'issues'], ['grievances', 'Grievances', 'grievances']] },
  { key: 'reports', label: 'Reports', icon: 'bars', leaves: [['dashboard', 'Dashboard', 'dashboard'], ['scorecard', 'Scorecard', 'bars'], ['verified', 'Verified results', 'compliance'], ['dreports', 'Daily reports', 'daily'], ['mrecon', 'Material reconciliation', 'box'], ['pprogress', 'Project progress', 'project']] },
  { key: 'setup', label: 'Set-up', icon: 'admin', leaves: [['masters', 'Masters', 'layers'], ['admin', 'Admin', 'admin']] },
];
/** The groups of the wide menu. */
const MENU: { key: string; label: string; hubs: Hub[]; closes?: boolean }[] = [
  { key: 'work', label: 'Your work', hubs: ['work'] }, { key: 'site', label: 'Site', hubs: ['map', 'site'] }, { key: 'compliance', label: 'Compliance', hubs: ['compliance'] },
  { key: 'reports', label: 'Reports', hubs: ['reports'], closes: true }, { key: 'setup', label: 'Set-up', hubs: ['setup'], closes: true },
];
const hubOf = (t: Tab): Hub => HUBS.find((h) => h.leaves.some(([l]) => l === t))!.key;
/** Which page a My-tasks item belongs to (for the counts on the rail and the sub-tabs). */
const VERIFY_KIND: Record<string, VKind> = { reform: 'reform', work: 'work', stretch_compliance: 'compliance', project: 'project', daily: 'daily', materials: 'materials', restoration: 'restoration', timed: 'timed', action: 'action' };
const TASK_PAGE: Record<string, Tab> = { front: 'fronts', safety: 'safety', incident: 'incidents', office: 'office', timed: 'timed', reform: 'reforms', work: 'wreports', stage_skip: 'wreports', action: 'actions', materials: 'materials', mrecon: 'mrecon', daily: 'daily', timeline: 'project', project: 'compliance', stretch_compliance: 'compliance', issue: 'issues', grievance: 'grievances' };

/** These are decided on their own page, not under "To verify". */
const OWN_PAGE = ['front', 'office', 'safety', 'incident', 'issue'];

/** Which style settings each layer switch has. */
const STYLE_OF: Record<string, StyleKey[]> = {
  dpr: ['dpr_pipes', 'dpr_manholes'], drawn: ['drawn_pipes', 'drawn_manholes'], work: ['work_band'], wards: ['wards'], admin: ['admin'], sewerzones: ['sewerzones'],
};
const COORDS = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*[,\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

export function MapView({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  useEffect(() => { if (user.ulb?.app_title) document.title = user.ulb.app_title; }, [user.ulb?.app_title]);
  const box = useRef<HTMLDivElement>(null);
  /** The map still has to be fitted to the city (opened hidden, with no place in the address). */
  const fitFirst = useRef(user.role === 'pmu_officer' && (!location.hash.includes('map=') || kept('wgl.map.unseen')));
  // the hidden map writes its place into the address; remember that nobody chose it, for when the page is refreshed
  useEffect(() => { if (fitFirst.current) try { sessionStorage.setItem('wgl.map.unseen', '1'); } catch { /* private window */ } }, []);
  const mapRef = useRef<MlMap | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [error, setError] = useState('');
  const [visible, setVisible] = useState<Record<string, boolean>>(() => Object.fromEntries(LAYER_GROUPS.map((g) => [g.key, g.default])));
  const [layersOpen, setLayersOpen] = useState(false);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [tab, setTab] = useState<Tab>(() => (user.role === 'pmu_officer' && !new URLSearchParams(location.search).get('open') ? 'today' : 'map'));
  const [mapObj, setMapObj] = useState<MlMap | null>(null);
  const [compLevel, setCompLevel] = useState<'project' | 'stretches'>('project');
  const [compFocus, setCompFocus] = useState<{ key: string; period?: string } | null>(null);
  const [tasksOpen, setTasksOpen] = useState(false);
  const [utilOn, setUtilOn] = useState<Set<string>>(() => new Set(UTILITY_LAYERS.map((u) => u.key)));
  const [drainsOn, setDrainsOn] = useState(false);
  const [utilCounts, setUtilCounts] = useState<Record<string, number>>({});
  const drainsLoaded = useRef(false);
  const [marking, setMarking] = useState<{ layer: string; pts: [number, number][]; form: boolean } | null>(null);
  const [openCode, setOpenCode] = useState<string | null>(null);
  /** Issue opened from its pin on the map (issues reported at a spot have no work stretch to open). */
  const [openIssue, setOpenIssue] = useState<string | null>(null);
  const [issueView, setIssueView] = useState<{ view?: string; n: number }>({ n: 0 });
  const [safetyFocus, setSafetyFocus] = useState<SafetyFocus | undefined>(undefined);
  const [incidentFocus, setIncidentFocus] = useState<{ code: string; n: number } | undefined>(undefined);
  /** Timeline line to open in the Project tab (from My tasks). */
  const [projFocus, setProjFocus] = useState<number | null>(null);
  /** Daily log view to open (from My tasks). */
  const [dailyView, setDailyView] = useState<string | undefined>(undefined);
  const [refreshKey, setRefreshKey] = useState(0);
  const tasks = useMyTasks(refreshKey);
  const [theme, setTheme] = useState<'stage' | 'compliance'>('stage');
  const [worksFilters, setWorksFilters] = useState<Filters>(EMPTY_FILTERS);
  const [work, setWork] = useState<WorkState | null>(null);
  const [boundary, setBoundary] = useState<Boundary | null>(null);
  const [zoom, setZoom] = useState(12);
  const [styles, setStyles] = useState<Partial<Record<StyleKey, LayerStyle>>>({});
  const [styleKeys, setStyleKeys] = useState<StyleKey[] | null>(null);
  const [reporting, setReporting] = useState<'pick' | { at: { lon: number; lat: number } | null } | null>(null);
  const canReport = allowed('issue.report');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(t);
  }, [notice]);
  const boundaries = useRef<Record<string, GeoFC>>({});
  const sitePipes = useRef<Map<number, SitePipe>>(new Map());
  const dprTaken = useRef<Record<string, string>>({});
  const canMake = allowed('stretch.create');
  const isAdmin = allowedAny('admin.users', 'admin.roles', 'admin.settings', 'admin.audit');
  const hubs = HUBS.map((h) => ({ ...h, leaves: h.leaves.filter(([l]) => (l !== 'grievances' || allowed('grievance.view')) && (l !== 'admin' || isAdmin) && (l !== 'incidents' || user.role !== 'finance') && (l !== 'verify' || canVerifySomething() || tasks.some((t) => t.tone === 'wait' && !OWN_PAGE.includes(t.link.type)))) })).filter((h) => h.leaves.length);
  // the page last opened in each hub (kept on this device)
  const [lastLeaf, setLastLeaf] = useState<Record<string, Tab>>(() => { try { return JSON.parse(localStorage.getItem('wgl.nav') || '{}'); } catch { return {}; } });
  useEffect(() => {
    setLastLeaf((x) => { const n = { ...x, [hubOf(tab)]: tab }; try { localStorage.setItem('wgl.nav', JSON.stringify(n)); } catch { /* private window */ } return n; });
  }, [tab]);
  const [jump, setJump] = useState(false);
  const [matView, setMatView] = useState('');
  const [reformFocus, setReformFocus] = useState<{ code: string; period?: string } | null>(null);
  /** Filter for the work-indicator reports page (from Reforms, the dashboard or My tasks). */
  const [workFocus, setWorkFocus] = useState<WorkFilter | null>(null);
  /** Open the stretch card on its Work indicators tab. */
  const [openWork, setOpenWork] = useState(false);
  /** Where the Timed activities and Masters pages open (from My tasks and the link between them). */
  const [timedView, setTimedView] = useState('');
  const [mastersStart, setMastersStart] = useState('');
  /** The work front or ward clearance to open on Before digging (from My tasks or a stretch). */
  const [frontFocus, setFrontFocus] = useState<(FrontFocus & { n: number }) | null>(null);
  const [verifyFocus, setVerifyFocus] = useState<VerifyFocus | null>(null);
  useEffect(() => { if (tab !== 'masters') setMastersStart(''); if (tab !== 'timed') setTimedView(''); if (tab !== 'verify') setVerifyFocus(null); if (tab !== 'office') setOfficeFocus(null); if (tab !== 'grievances') setGrievanceFocus(null); }, [tab]);

  const openStretchWork = (c: string) => { setOpenWork(true); setOpenCode(c); };
  const [grievanceFocus, setGrievanceFocus] = useState<{ number?: string; confirm?: boolean } | null>(null);
  const [officeFocus, setOfficeFocus] = useState<OfficeFocus | null>(null);
  const goWork = (f: WorkFilter) => { setWorkFocus({ ...f }); setTab('wreports'); };
  const [actionFocus, setActionFocus] = useState<ActionFilter | null>(null);
  const goActions = (f: ActionFilter) => { setActionFocus({ ...f }); setTab('actions'); };
  const [pickReform, setPickReform] = useState<{ code: string } | null>(null);
  const [more, setMore] = useState(false);
  const wide = useWide();
  const [folded, setFolded] = useKept('wgl.menu.folded', false);
  const named = wide && !folded;
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setJump(true); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  // narrow screens: keep the open page's name in sight in the row of pages
  useEffect(() => { document.querySelector('.subtabs .on')?.scrollIntoView({ block: 'nearest', inline: 'center' }); }, [tab, named]);
  const openHub = (h: (typeof hubs)[number]) => { const last = lastLeaf[h.key]; setTab(last && h.leaves.some(([l]) => l === last) ? last : h.leaves[0][0]); setMore(false); };
  const changed = useCallback(() => setRefreshKey((k) => k + 1), []);
  const clickRef = useRef<(e: MapMouseEvent) => void>(() => {});

  useEffect(() => {
    api<Meta>('/data/meta.json').then(setMeta).catch((e) => setError((e as Error).message));
    api<{ prefs: { map_styles?: Partial<Record<StyleKey, LayerStyle>> } }>('/api/me/prefs').then((r) => setStyles(r.prefs.map_styles ?? {})).catch(() => {});
    for (const [k, f] of [['wards', 'wards'], ['admin', 'admin_zones'], ['sewerzones', 'sewer_zones']] as const)
      api<GeoFC>(`/data/${f}.geojson`).then((g) => (boundaries.current[k] = g)).catch(() => {});
  }, []);

  useEffect(() => {
    if (!meta || !box.current) return;
    if (!protocolAdded) {
      maplibregl.addProtocol('pmtiles', new Protocol().tile);
      protocolAdded = true;
    }
    const map = new maplibregl.Map({
      container: box.current,
      style: buildStyle(meta, location.origin),
      bounds: meta.bounds as BBox,
      maxBounds: [meta.bounds[0] - 0.35, meta.bounds[1] - 0.2, meta.bounds[2] + 0.35, meta.bounds[3] + 0.2],
      hash: 'map',
      maxZoom: 21,
      attributionControl: { compact: true },
      // north always up: no turning or tilting by accident (two-finger twist, right-drag, keyboard)
      dragRotate: false, pitchWithRotate: false, touchPitch: false, maxPitch: 0, bearing: 0,
      keyboard: false, // our own shortcuts (MapNav) work without clicking the map first
    });
    map.touchZoomRotate.disableRotation();
    map.scrollZoom.setWheelZoomRate(1 / 350);
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
    mapRef.current = map;
    setMapObj(map);
    map.on('click', (e) => clickRef.current(e));
    map.on('load', () => void addUtilityIcons(map));
    map.on('styleimagemissing', () => void addUtilityIcons(map));
    map.on('zoomend', () => setZoom(map.getZoom()));
    setZoom(map.getZoom());
    for (const l of ['issue-pins', 'site-manholes', 'site-pipes', 'site-stretch-casing', 'pipes', 'manholes', 'stations'])
      map.on('mouseenter', l, () => (map.getCanvas().style.cursor = 'pointer')), map.on('mouseleave', l, () => (map.getCanvas().style.cursor = ''));
    const qs = new URLSearchParams(location.search);
    map.once('load', () => {
      if (qs.get('open')) goToStretch(qs.get('open')!, true);
    });
    return () => { setMapObj(null); map.remove(); };
  }, [meta]);

  // layer switches
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      for (const g of LAYER_GROUPS) for (const id of g.layers) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible[g.key] ? 'visible' : 'none');
    };
    if (map.isStyleLoaded()) apply();
    else map.once('load', apply);
  }, [visible, meta]);

  // this person's colours, widths and line types
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => STYLE_DEFS.forEach((d) => applyLayerStyle(map, d, styles[d.key]));
    if (map.isStyleLoaded()) apply();
    else map.once('load', apply);
  }, [styles, meta]);
  const changeStyle = (k: StyleKey, s: LayerStyle | null) => {
    const next = { ...styles };
    if (s) next[k] = s;
    else delete next[k];
    setStyles(next);
    const all = Object.fromEntries(STYLE_DEFS.map((d) => [d.key, next[d.key] ?? {}]));
    api('/api/me/prefs', { map_styles: all }).catch((e) => setError((e as Error).message));
  };

  const loadSite = useCallback(async () => {
    const map = mapRef.current;
    if (!map) return;
    const s = await api<{ manholes: GeoFC; pipes: GeoFC; stretches: GeoFC; dpr_taken: Record<string, string> }>('/api/site/map');
    if (!map.getSource('site_mh')) return;
    (map.getSource('site_mh') as maplibregl.GeoJSONSource).setData(s.manholes as never);
    (map.getSource('site_pipes') as maplibregl.GeoJSONSource).setData(s.pipes as never);
    (map.getSource('site_stretches') as maplibregl.GeoJSONSource).setData(s.stretches as never);
    sitePipes.current = new Map(s.pipes.features.map((f) => [Number(f.properties.id), {
      id: Number(f.properties.id), code: String(f.properties.code), length_m: Number(f.properties.length_m), dia_mm: Number(f.properties.dia_mm), stretch: String(f.properties.stretch ?? ''),
    }]));
    dprTaken.current = s.dpr_taken;
  }, []);

  // work stretches, badges, issues (refreshed after every change and every 2 minutes)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    let cancelled = false;
    const apply = async () => {
      await loadSite();
      if (cancelled) return;
      map.setPaintProperty('site-stretch-casing', 'line-color', theme === 'stage' ? stageColorExpr
        : ['match', ['get', 'theme'], ...COMPLIANCE_THEME.flatMap((s) => [s.key, s.color]), '#94a3b8'] as never);
      const r = await api<{ states: [string, string, string, string, number?, number?][] }>('/api/stretches/states');
      if (cancelled) return;
      (map.getSource('badges') as maplibregl.GeoJSONSource).setData({
        type: 'FeatureCollection',
        features: r.states.filter((x) => x[3] && x[4] !== undefined).map((x) => ({ type: 'Feature', properties: { b: x[3] }, geometry: { type: 'Point', coordinates: [x[4]!, x[5]!] } })),
      });
      const ut = await api<GeoFC>('/api/utilities/map');
      if (cancelled || !map.getSource('utilities')) return;
      (map.getSource('utilities') as maplibregl.GeoJSONSource).setData(ut as never);
      const counts: Record<string, number> = {};
      for (const f of ut.features) counts[String(f.properties.layer)] = (counts[String(f.properties.layer)] ?? 0) + 1;
      setUtilCounts(counts);
      const iss = await api<{ rows: IssueRow[] }>('/api/issues?status=active&limit=5000');
      if (cancelled || !map.getSource('issues')) return;
      (map.getSource('issues') as maplibregl.GeoJSONSource).setData({
        type: 'FeatureCollection',
        features: iss.rows.filter((i) => i.lon != null).map((i) => ({
          type: 'Feature', properties: { code: i.code, title: i.title, severity: i.severity, stretch: i.stretch_code }, geometry: { type: 'Point', coordinates: [i.lon, i.lat] },
        })),
      });
    };
    const run = () => apply().catch(() => {});
    if (map.isStyleLoaded()) run();
    else map.once('load', run);
    const timer = setInterval(run, 120000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [meta, refreshKey, theme]);

  useEffect(() => {
    if (tab !== 'map') return;
    const t = setTimeout(() => {
      const map = mapRef.current;
      if (!map || !meta) return;
      map.resize();
      // the app opened on another page: the map was made without a size, so show the whole city now
      if (fitFirst.current) { fitFirst.current = false; try { sessionStorage.removeItem('wgl.map.unseen'); } catch { /* private window */ } map.fitBounds(meta.bounds as BBox, { animate: false }); }
    }, 0);
    return () => clearTimeout(t);
  }, [tab, meta, named]);

  // utility layers: which show, the existing drains (loaded the first time they are switched on), the line being marked
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const keys = ['literal', [...utilOn]];
      for (const id of ['util-lines', 'util-line-icons']) map.setFilter(id, ['all', ['==', ['geometry-type'], 'LineString'], ['in', ['get', 'layer'], keys]] as never);
      for (const id of ['util-points', 'util-dots']) map.setFilter(id, ['all', ['==', ['geometry-type'], 'Point'], ['in', ['get', 'layer'], keys]] as never);
      map.setLayoutProperty('drains-line', 'visibility', drainsOn ? 'visible' : 'none');
      if (drainsOn && !drainsLoaded.current) {
        drainsLoaded.current = true;
        (map.getSource('drains') as maplibregl.GeoJSONSource).setData(`${location.origin}/data/utility_drains.geojson`);
      }
      const pts = marking?.pts ?? [];
      (map.getSource('util_draft') as maplibregl.GeoJSONSource).setData({
        type: 'FeatureCollection',
        features: [...pts.map((c) => ({ type: 'Feature' as const, properties: {}, geometry: { type: 'Point' as const, coordinates: c } })),
          ...(pts.length > 1 ? [{ type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: pts } }] : [])],
      });
    };
    if (map.isStyleLoaded()) apply();
    else map.once('load', apply);
  }, [utilOn, drainsOn, marking, meta]);
  const saveUtility = async (props: Record<string, unknown>) => {
    const m = marking!;
    const def = utilityLayer(m.layer)!;
    const geom = def.geom === 'point' ? { type: 'Point', coordinates: m.pts[0] } : { type: 'LineString', coordinates: m.pts };
    await api('/api/utilities', { layer: m.layer, geom, props });
    setMarking(null);
    setNotice(`${def.label} saved.`);
    changed();
  };

  // yellow: pipes chosen for the work stretch; ring: the manhole a new pipe starts from
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getLayer('dpr-pipes-sel')) return;
    map.setFilter('dpr-pipes-sel', ['in', ['get', 'pipe_id'], ['literal', work ? [...work.dpr.keys()] : []]] as never);
    map.setFilter('site-pipes-sel', ['in', ['get', 'id'], ['literal', work ? [...work.site.keys()] : []]] as never);
    map.setFilter('mh-active', ['==', ['get', 'id'], work?.start?.id ?? -1] as never);
  }, [work]);

  // live summary of the chosen pipes (pieces, manholes, already taken)
  const pickKey = work ? [...work.dpr.keys(), ...work.site.keys()].join(',') : '';
  useEffect(() => {
    if (!work) return;
    if (!pickKey) return setWork((w) => (w ? { ...w, preview: null } : w));
    const t = setTimeout(() => {
      api<Preview>('/api/site/stretches/preview', { dpr_pipes: [...work.dpr.keys()], pipes: [...work.site.keys()], stretch: work.edit?.code })
        .then((p) => setWork((w) => (w ? { ...w, preview: p } : w))).catch(() => {});
    }, 300);
    return () => clearTimeout(t);
  }, [pickKey]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getLayer('wards-sel')) return;
    for (const sfx of ['', '-fill']) {
      if (map.getLayer(`wards-sel${sfx}`)) map.setFilter(`wards-sel${sfx}`, ['==', ['get', 'ward'], boundary?.type === 'wards' ? boundary.key : -1] as never);
      if (map.getLayer(`admin-sel${sfx}`)) map.setFilter(`admin-sel${sfx}`, ['==', ['get', 'zone_id'], boundary?.type === 'admin' ? boundary.key : ''] as never);
      if (map.getLayer(`sewer-sel${sfx}`)) map.setFilter(`sewer-sel${sfx}`, ['==', ['get', 'name'], boundary?.type === 'sewerzones' ? boundary.key : ''] as never);
    }
  }, [boundary]);

  const fit = (b: BBox, maxZoom = 18) => {
    setTab('map');
    setTimeout(() => mapRef.current?.fitBounds(b, { padding: 80, maxZoom }), 60);
  };
  const locate = (c: Card) => fit(bboxOf(c.stretch.geom.coordinates));
  const goToStretch = async (code: string, open = false) => {
    try {
      locate(await api<Card>(`/api/stretches/${code}`));
      if (open) setOpenCode(code);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const goToPoint = (lon: number, lat: number, z = 18) => {
    setTab('map');
    setTimeout(() => mapRef.current?.flyTo({ center: [lon, lat], zoom: z }), 60);
  };

  // ---------------- making a work stretch ----------------
  const ws = (fn: (w: WorkState) => WorkState) => setWork((w) => (w ? fn(w) : w));
  const wmsg = (msg: string) => ws((w) => ({ ...w, msg, busy: false }));
  const hitBox = (e: MapMouseEvent, px: number, layers: string[]) => {
    const map = mapRef.current!;
    const p = e.point;
    return map.queryRenderedFeatures([[p.x - px, p.y - px], [p.x + px, p.y + px]], { layers: layers.filter((l) => map.getLayer(l) && map.getLayoutProperty(l, 'visibility') !== 'none') });
  };
  const workClick = async (e: MapMouseEvent, w: WorkState) => {
    if (w.mode === 'pick') {
      const f = hitBox(e, 8, ['site-pipes', 'pipes'])[0];
      if (!f) return wmsg(zoom < 15 ? 'Zoom in closer and tap a pipe.' : 'No pipe there. Tap on a pink (DPR) or white (drawn) pipe.');
      if (f.layer.id === 'site-pipes') {
        const p = sitePipes.current.get(Number(f.properties.id));
        if (!p) return;
        if (p.stretch && p.stretch !== w.edit?.code) return wmsg(`${p.code} is already in work stretch ${p.stretch}.`);
        ws((x) => {
          const site = new Map(x.site);
          if (site.has(p.id)) site.delete(p.id);
          else site.set(p.id, { code: p.code, length_m: p.length_m, dia_mm: p.dia_mm });
          return { ...x, site, msg: '' };
        });
      } else {
        const id = String(f.properties.pipe_id);
        const taken = dprTaken.current[id];
        if (taken && taken !== w.edit?.code) return wmsg(`DPR pipe ${id} is already in work stretch ${taken}.`);
        ws((x) => {
          const dpr = new Map(x.dpr);
          if (dpr.has(id)) dpr.delete(id);
          else dpr.set(id, { code: id, length_m: Number(f.properties.length_m), dia_mm: Number(f.properties.dia_mm) });
          return { ...x, dpr, msg: '' };
        });
      }
      return;
    }
    // draw a new pipe: snap to a drawn manhole, then a DPR manhole, else place a new manhole
    ws((x) => ({ ...x, busy: true, msg: '' }));
    try {
      const drawnMh = hitBox(e, 14, ['site-manholes'])[0];
      const dprMh = drawnMh ? null : hitBox(e, 14, ['manholes'])[0];
      let target: { id: number; code: string };
      const added: WorkState['drawn'] = [];
      if (drawnMh) target = { id: Number(drawnMh.properties.id), code: String(drawnMh.properties.code) };
      else {
        const r = await api<{ id: number; code: string; existing: boolean }>('/api/site/manholes',
          dprMh ? { dpr_mh: String(dprMh.properties.mh_code) } : { lon: e.lngLat.lng, lat: e.lngLat.lat });
        target = { id: r.id, code: r.code };
        if (!r.existing) added.push({ kind: 'mh', id: r.id, code: r.code });
      }
      if (!w.start) {
        await loadSite();
        return ws((x) => ({ ...x, busy: false, start: target, drawn: [...x.drawn, ...added], msg: added.length ? `Added manhole ${target.code}.` : '' }));
      }
      if (w.start.id === target.id) return ws((x) => ({ ...x, busy: false, msg: 'Tap a different manhole or point.' }));
      const p = await api<{ id: number; code: string; length_m: number }>('/api/site/pipes', { from_mh: w.start.id, to_mh: target.id, dia_mm: w.dia, material: w.material });
      added.push({ kind: 'pipe', id: p.id, code: p.code });
      await loadSite();
      ws((x) => {
        const site = new Map(x.site);
        site.set(p.id, { code: p.code, length_m: p.length_m, dia_mm: x.dia });
        return { ...x, busy: false, start: target, site, drawn: [...x.drawn, ...added], msg: `Laid ${p.code}: ${x.start!.code} → ${target.code}, ${p.length_m} m.` };
      });
    } catch (err) {
      await loadSite();
      wmsg((err as Error).message);
    }
  };
  const workUndo = async () => {
    const last = work?.drawn[work.drawn.length - 1];
    if (!last) return;
    try {
      await api(`/api/site/${last.kind === 'mh' ? 'manholes' : 'pipes'}/${last.id}/delete`, {});
      await loadSite();
      ws((x) => {
        const site = new Map(x.site);
        if (last.kind === 'pipe') site.delete(last.id);
        return { ...x, site, drawn: x.drawn.slice(0, -1), start: x.start?.id === last.id ? null : x.start, msg: `Removed ${last.code}.` };
      });
    } catch (err) {
      wmsg((err as Error).message);
    }
  };
  const workSave = async () => {
    const w = work;
    if (!w) return;
    ws((x) => ({ ...x, busy: true, msg: '' }));
    try {
      let code: string;
      if (w.edit) {
        const c = await api<Card>(`/api/stretches/${w.edit.code}`);
        const curCodes = c.stretch.pipes_detail.map((p) => p[0]);
        const curDpr = curCodes.filter((x) => /^P\d{6}$/.test(x));
        const curSite = [...sitePipes.current.values()].filter((p) => p.stretch === w.edit!.code).map((p) => p.id);
        await api(`/api/site/stretches/${w.edit.code}/pipes`, {
          add_dpr: [...w.dpr.keys()].filter((x) => !curDpr.includes(x)), remove_dpr: curDpr.filter((x) => !w.dpr.has(x)),
          add: [...w.site.keys()].filter((x) => !curSite.includes(x)), remove: curSite.filter((x) => !w.site.has(x)),
        });
        code = w.edit.code;
      } else {
        const ends = w.ends ? {
          start_point: { lat: Number(w.ends.slat), lon: Number(w.ends.slon), code: w.preview?.start_point?.code },
          end_point: { lat: Number(w.ends.elat), lon: Number(w.ends.elon), code: w.preview?.end_point?.code },
        } : {};
        code = (await api<{ code: string }>('/api/site/stretches', { name: w.name, dpr_pipes: [...w.dpr.keys()], pipes: [...w.site.keys()], ...ends })).code;
      }
      setWork(null);
      changed();
      setOpenCode(code);
    } catch (err) {
      wmsg((err as Error).message);
    }
  };
  const startWork = () => {
    setOpenCode(null);
    setBoundary(null);
    setLayersOpen(false);
    setTab('map');
    setWork(newWork());
  };
  const editPipes = async (c: Card) => {
    const pipes = (await api<Card>(`/api/stretches/${c.stretch.code}`)).stretch.pipes_detail;
    const dpr = new Map(pipes.filter((p) => /^P\d{6}$/.test(p[0])).map((p) => [p[0], { code: p[0], length_m: p[4], dia_mm: p[1] }] as [string, { code: string; length_m: number; dia_mm: number }]));
    const site = new Map([...sitePipes.current.values()].filter((p) => p.stretch === c.stretch.code).map((p) => [p.id, { code: p.code, length_m: p.length_m, dia_mm: p.dia_mm }] as [number, { code: string; length_m: number; dia_mm: number }]));
    setOpenCode(null);
    setWork({ ...newWork(), dpr, site, edit: { code: c.stretch.code } });
    locate(c);
  };

  // ---------------- clicks ----------------
  clickRef.current = (e: MapMouseEvent) => {
    const map = mapRef.current!;
    if (work) return void workClick(e, work);
    if (reporting === 'pick') return void setReporting({ at: { lon: e.lngLat.lng, lat: e.lngLat.lat } });
    if (marking && !marking.form) {
      const pt: [number, number] = [Math.round(e.lngLat.lng * 1e7) / 1e7, Math.round(e.lngLat.lat * 1e7) / 1e7];
      const def = utilityLayer(marking.layer)!;
      return void setMarking(def.geom === 'point' ? { ...marking, pts: [pt], form: true } : { ...marking, pts: [...marking.pts, pt] });
    }
    setLayersOpen(false);
    const ut = map.queryRenderedFeatures([[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]], { layers: ['util-points', 'util-dots', 'util-line-icons', 'util-lines', 'drains-line'].filter((l) => map.getLayoutProperty(l, 'visibility') !== 'none') })[0];
    if (ut) {
      const p = ut.properties;
      const title = ut.layer.id === 'drains-line' ? EXISTING_DRAINS.label : utilityLayer(String(p.layer))?.label ?? 'Utility';
      const LABEL: Record<string, string> = { name: 'Name', owner: 'Owner', size: 'Size', material: 'Material', depth_m: 'Depth (m)', condition: 'Condition', position: 'Position', obstruction: 'In the way of sewer work', alert: 'Alert', alert_status: 'Alert status', surface: 'Surface', condition_text: 'Road condition', condition_score: 'Condition score', road_class: 'Road type', length_m: 'Length (m)', contact: 'Contact', note: 'Note', ward: 'Ward' };
      const nice = (v: unknown) => (v === true || v === 'true' ? 'Yes' : v === false || v === 'false' ? 'No' : String(v).replace(/_/g, ' '));
      const rows = Object.entries(LABEL).filter(([k]) => p[k] !== undefined && p[k] !== '' && p[k] !== null).map(([k, l]) => `<tr><th>${esc(l)}</th><td>${esc(nice(p[k]))}</td></tr>`).join('');
      return void new maplibregl.Popup({ maxWidth: '340px' }).setLngLat(e.lngLat).setHTML(`<div class="pop-title">${esc(title)}</div><table class="pop">${rows}</table>`).addTo(map);
    }
    const layers = ['issue-pins', 'site-manholes', 'site-pipes', 'site-stretch-casing', 'stations', 'manholes', 'pipes', 'pipes-major']
      .filter((l) => map.getLayer(l) && map.getLayoutProperty(l, 'visibility') !== 'none');
    const feats = map.queryRenderedFeatures(e.point, { layers });
    const popup = (html: string) => new maplibregl.Popup({ maxWidth: '340px' }).setLngLat(e.lngLat).setHTML(html).addTo(map);
    const stretch = feats.find((f) => f.layer.id === 'site-stretch-casing') ?? feats.find((f) => f.layer.id === 'site-pipes' && f.properties.stretch);
    const top = feats[0];
    // an issue pin wins even when a manhole or pipe is drawn over it; a small box makes it easy to tap
    const pinLayers = ['issue-pins'].filter((l) => map.getLayer(l) && map.getLayoutProperty(l, 'visibility') !== 'none');
    const pin = pinLayers.length ? map.queryRenderedFeatures([[e.point.x - 8, e.point.y - 8], [e.point.x + 8, e.point.y + 8]], { layers: pinLayers })[0] : undefined;
    if (pin) return void setOpenIssue(String(pin.properties.code));
    if (stretch) return void setOpenCode(String(stretch.properties.code ?? stretch.properties.stretch));
    if (!top) return selectBoundary(e);
    if (top.layer.id === 'site-manholes') {
      const p = top.properties;
      return void popup(`<div class="pop-title">Manhole ${esc(p.code)}</div><table class="pop"><tr><th>Depth</th><td>${p.depth_m ?? '—'} m</td></tr><tr><th>Invert</th><td>${p.invert_m ?? '—'} m</td></tr><tr><th>Ward</th><td>${p.ward}</td></tr></table>`);
    }
    if (top.layer.id === 'site-pipes') {
      const p = top.properties;
      return void popup(`<div class="pop-title">Drawn pipe ${esc(p.code)}</div><table class="pop"><tr><th>From → to</th><td>${esc(p.from)} → ${esc(p.to)}</td></tr><tr><th>Diameter</th><td>${p.dia_mm} mm</td></tr><tr><th>Length</th><td>${p.length_m} m</td></tr><tr><th>Work stretch</th><td>none yet</td></tr></table>`);
    }
    popup(popupHtml(top));
  };

  /** Fly to a GWMC zone, ward or sewerage zone, outline it and show its progress (from the Go-to menu). */
  const showArea = (type: AreaType, key: string | number) => {
    const g = boundaries.current[type];
    const f = g?.features.find((x) => (type === 'wards' ? Number(x.properties.ward) === Number(key) : type === 'admin' ? x.properties.zone_id === key : x.properties.name === key));
    if (!f) return setError('That area is still loading. Try again in a moment.');
    const p = f.properties;
    const bbox = bboxOf(f.geometry.coordinates);
    if (type === 'wards') setBoundary({ type, key: Number(p.ward), name: `Ward ${p.ward}`, info: `GWMC zone ${p.admin_zone}`, bbox, ward: Number(p.ward) });
    else if (type === 'admin') setBoundary({ type, key: String(p.zone_id), name: String(p.name), info: `Zone ${p.zone_id}`, bbox, zone: String(p.zone_id) });
    else setBoundary({ type, key: String(p.name), name: String(p.name), info: 'Sewerage zone', bbox, sewer: String(p.name).replace(/^Sewer(age)? zone\s*/i, '') });
    // make the boundary layer visible so the outline shows
    const lay = type === 'wards' ? 'wards' : type === 'admin' ? 'admin' : 'sewerzones';
    setVisible((v) => (v[lay] ? v : { ...v, [lay]: true }));
    fit(bbox, 16);
  };

  const selectBoundary = (e: MapMouseEvent) => {
    const map = mapRef.current!;
    for (const [type, layer] of [['wards', 'wards-fill'], ['admin', 'admin-fill'], ['sewerzones', 'sewer-fill']] as const) {
      if (map.getLayoutProperty(layer, 'visibility') === 'none') continue;
      const f = map.queryRenderedFeatures(e.point, { layers: [layer] })[0];
      if (!f) continue;
      const p = f.properties;
      const key = type === 'wards' ? Number(p.ward) : type === 'admin' ? String(p.zone_id) : String(p.name);
      const full = boundaries.current[type]?.features.find((x) => (type === 'wards' ? Number(x.properties.ward) : type === 'admin' ? x.properties.zone_id : x.properties.name) === key);
      const bbox = bboxOf((full ?? f).geometry.coordinates);
      if (type === 'wards')
        setBoundary({ type, key, name: `Ward ${p.ward}`, info: `GWMC zone ${p.admin_zone}`, bbox, ward: Number(p.ward) });
      else if (type === 'admin') setBoundary({ type, key, name: String(p.name), info: `Zone ${p.zone_id}`, bbox, zone: String(p.zone_id) });
      else setBoundary({ type, key, name: String(p.name), info: 'Sewerage zone', bbox, sewer: String(p.name).replace(/^Sewer(age)? zone\s*/i, '') });
      return;
    }
    setBoundary(null);
  };

  // ---------------- search ----------------
  useEffect(() => {
    const s = q.trim();
    if (s.length < 2) return setResults([]);
    const m = COORDS.exec(s);
    const t = setTimeout(async () => {
      const out: SearchResult[] = [];
      if (m) {
        let [a, b] = [Number(m[1]), Number(m[2])];
        if (a > b) [a, b] = [b, a];
        out.push({ kind: 'Place', label: `${a.toFixed(6)}, ${b.toFixed(6)}`, detail: 'latitude, longitude', lon: b, lat: a });
      }
      const [x, y] = await Promise.all([
        api<{ results: SearchResult[] }>(`/api/search?q=${encodeURIComponent(s)}`).catch(() => ({ results: [] })),
        api<{ results: SearchResult[] }>(`/api/search/db?q=${encodeURIComponent(s)}`).catch(() => ({ results: [] })),
      ]);
      setResults([...out, ...y.results, ...x.results].slice(0, 20));
    }, 200);
    return () => clearTimeout(t);
  }, [q]);

  /** Open the place a My-tasks item points to. */
  const goTask = (t: Task) => {
    if (t.link.type === 'front') { setFrontFocus({ id: t.link.id ? Number(t.link.id) : undefined, clearance: t.link.clearance ? Number(t.link.clearance) : undefined, n: Date.now() }); return setTab('fronts'); }
    if (t.link.type === 'office') { setOfficeFocus({ tab: t.link.tab, id: t.link.id ? Number(t.link.id) : undefined }); return setTab('office'); }
    if (t.link.type === 'safety') { setSafetyFocus({ check: t.link.check ? Number(t.link.check) : undefined, front: t.link.front ? Number(t.link.front) : undefined, view: t.link.view, n: Date.now() }); return setTab('safety'); }
    if (t.link.type === 'incident') { setIncidentFocus({ code: t.link.code, n: Date.now() }); return setTab('incidents'); }
    if (t.link.type === 'issue') { if (t.link.code) setOpenIssue(t.link.code); setIssueView({ view: t.link.view, n: Date.now() }); return setTab('issues'); }
    if (t.tone === 'wait') { // everything to verify is decided on one page
      const kind: VKind = VERIFY_KIND[t.link.type] ?? 'reform';
      setVerifyFocus({ kind: t.link.type === 'materials' && t.link.view === 'moves' ? 'moves' : kind, id: kind === 'reform' ? `${t.link.code}|${t.link.period}` : kind === 'project' ? `${t.link.key}|${t.link.period}` : undefined });
      return setTab('verify');
    }
    if (t.link.type === 'project') { setCompLevel('project'); setCompFocus({ key: t.link.key, period: t.link.period }); setTab('compliance'); }
    else if (t.link.type === 'stretch_compliance') { setCompLevel('stretches'); setTab('compliance'); }
    else if (t.link.type === 'timeline') { setProjFocus(Number(t.link.id)); setTab('project'); }
    else if (t.link.type === 'daily') { setDailyView(t.link.view ?? 'verify'); setTab('daily'); }
    else if (t.link.type === 'grievance') { setGrievanceFocus({ number: t.link.number, confirm: t.link.confirm === '1' }); setTab('grievances'); }
    else if (t.link.type === 'materials') { setMatView(t.link.view ?? ''); setTab('materials'); }
    else if (t.link.type === 'mrecon') setTab('mrecon');
    else if (t.link.type === 'reform') { setReformFocus({ code: t.link.code, period: t.link.period }); setTab('reforms'); }
    else if (t.link.type === 'work') goWork(t.link.indicator ? { indicator: t.link.indicator } : { status: t.link.status, mine: true });
    else if (t.link.type === 'stage_skip') openStretchWork(t.link.code);
    else if (t.link.type === 'timed') { if (t.link.code) openStretchWork(t.link.code); else { setTimedView(t.link.view ?? 'mine'); setTab('timed'); } }
    else if (t.link.type === 'action') goActions(t.link.id ? { id: Number(t.link.id), status: '' } : { status: t.link.status });
  };
  const leafCount = (l: Tab) => l === 'verify' ? countOf(tasks.filter((t) => t.tone === 'wait' && !OWN_PAGE.includes(t.link.type))) : countOf(tasks.filter((t) => TASK_PAGE[t.link.type] === l));

  const pickResult = (r: SearchResult) => {
    setResults([]);
    setQ('');
    if (r.kind === 'Work stretch') return void goToStretch(r.label, true);
    if (r.kind === 'Ward') {
      const w = boundaries.current.wards?.features.find((f) => f.properties.name === r.label);
      if (w) return fit(bboxOf(w.geometry.coordinates), 16);
    }
    goToPoint(r.lon, r.lat, r.kind === 'Place' ? 19 : 18);
  };

  const toggle = (k: string, v: boolean) => setVisible((x) => ({ ...x, [k]: v }));

  return (
    <div className="app">
      <header className="bar">
        <div className="brand">
          <img src="/icon.svg" alt="" width={34} height={34} className="brand-logo" />
          <span className="brand-text"><b>{user.ulb?.app_title || 'UGD Tracker'}</b><small>{user.ulb?.short_name || 'GWMC'} · Underground Drainage</small></span>
        </div>
        <div className="search">
          <Icon name="search" />
          <input placeholder="Search work, manhole, ward, road…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
          {results.length > 0 && (
            <ul className="results">
              {results.map((r, i) => (
                <li key={i}><button onClick={() => pickResult(r)}><span className="kind">{r.kind}</span> {r.label} <span className="muted">{r.detail}</span></button></li>
              ))}
            </ul>
          )}
        </div>
        <div className="bar-right">
          <button className="btn jump-btn" onClick={() => setJump(true)} title="Quick jump to a page, work stretch, issue, manhole or ward"><Icon name="search" /><span>Go to</span><kbd>Ctrl K</kbd></button>
          <MyTasksButton tasks={tasks} onOpen={() => setTab('today')} />
          <FontButtons />
          <div className="user">
            <span className="avatar" aria-hidden>{user.name.split(/\s+/).filter((w) => !/^trial$/i.test(w)).map((w) => w[0]).join('').slice(0, 2).toUpperCase()}</span>
            <span className="who">{user.name}<small>{user.role_label || (ROLE_LABEL[user.role as Role] ?? user.role)}</small></span>
            <button className="icon-btn" onClick={onSignOut} title="Sign out" aria-label="Sign out"><Icon name="logout" /></button>
          </div>
        </div>
      </header>
      {error && <div className="banner" onClick={() => setError('')}>{error} <u>close</u></div>}
      {tasksOpen && <MyTasksModal tasks={tasks} onClose={() => setTasksOpen(false)} onGo={(t: Task) => { setTasksOpen(false); goTask(t); }} />}
      {jump && (
        <QuickJump pages={hubs.flatMap((h) => h.leaves.map(([l, label, icon]) => ({ key: l, label, hub: h.label, icon })))}
          onPage={(k) => setTab(k as Tab)} onIssue={(c) => setOpenIssue(c)} onGrievance={() => setTab('grievances')} onClose={() => setJump(false)}
          onFound={(r) => { if (r.kind === 'Work stretch') setOpenCode(r.label); else { setTab('map'); pickResult(r as SearchResult); } }} />
      )}
      <div className="frame">
        {named ? (
          <SideNav<Tab> tab={tab} onOpen={setTab} onFold={() => setFolded(true)}
            groups={MENU.map((m) => ({ key: m.key, label: m.label, closes: m.closes, leaves: hubs.filter((h) => m.hubs.includes(h.key)).flatMap((h) => h.leaves).map(([l, label, icon]) => ({ key: l, label, icon, n: l === 'today' ? 0 : leafCount(l), bad: tasks.some((t) => t.tone === 'bad' && (l === 'today' || TASK_PAGE[t.link.type] === l)) })) }))} />
        ) : (
        <nav className="rail" aria-label="Main">
          {hubs.map((h, i) => {
            const n = h.key === 'work' ? countOf(tasks) : h.leaves.reduce((a, [l]) => a + leafCount(l), 0);
            const bad = tasks.some((t) => t.tone === 'bad' && (h.key === 'work' || h.leaves.some(([l]) => TASK_PAGE[t.link.type] === l)));
            return (
              <button key={h.key} className={`${hubOf(tab) === h.key ? 'on' : ''} ${i >= 4 ? 'rail-extra' : ''}`} onClick={() => openHub(h)} title={h.label} aria-current={hubOf(tab) === h.key ? 'page' : undefined}>
                <Icon name={h.icon} /><span>{h.label}</span>{n > 0 && <b className={`badge ${bad ? '' : 'wait'}`}>{n > 99 ? '99+' : n}</b>}
              </button>
            );
          })}
          <span className="grow" />
          {wide && <button onClick={() => setFolded(false)} title="Show the menu with names"><Icon name="fold" /><span>Menu</span></button>}
          <button className={`rail-more ${more ? 'on' : ''}`} onClick={() => setMore(!more)}><Icon name="dots" /><span>More</span></button>
          {more && (
            <div className="rail-sheet">
              {hubs.filter((h, i) => i >= 4).map((h) => <button key={h.key} className={hubOf(tab) === h.key ? 'on' : ''} onClick={() => openHub(h)}><Icon name={h.icon} />{h.label}</button>)}
            </div>
          )}
        </nav>
        )}
        <div className="main-col">
          {(() => {
            const cur = named ? null : hubs.find((h) => h.key === hubOf(tab));
            return cur && cur.leaves.length > 1 ? (
              <nav className="subtabs" aria-label={cur.label}>
                {cur.leaves.map(([l, label]) => <button key={l} className={tab === l ? 'on' : ''} onClick={() => setTab(l)}>{label}{leafCount(l) > 0 && <b className="count">{leafCount(l)}</b>}</button>)}
              </nav>
            ) : null;
          })()}
      <div className="body">
        <div ref={box} className="map" style={{ display: tab === 'map' ? undefined : 'none' }} />
        {meta && <MapNav map={mapObj} active={tab === 'map' && !work && !marking} cityBounds={meta.bounds as BBox} zones={meta.admin_zones}
          boundaries={boundaries.current} onShowArea={showArea} canReport={canReport}
          onReportAt={(lon, lat) => { setBoundary(null); setReporting({ at: { lon, lat } }); }} />}
        {tab === 'map' && !work && !marking && (
          <>
            <button className="layers-btn" onClick={() => setLayersOpen((o) => !o)}><Icon name="layers" /> Layers</button>
            {layersOpen && meta && (
              <div className="layers">
                <div className="layers-head">
                  <span className="lh-title"><Icon name="layers" /> Map layers</span>
                  <button className="icon-btn" onClick={() => setLayersOpen(false)} aria-label="Close"><Icon name="close" /></button>
                </div>
                {([
                  ['Base map', 'satellite', ['imagery']],
                  ['Sewer network and works', 'network', ['work', 'dpr', 'drawn', 'issues']],
                  ['Boundaries', 'boundary', ['wards', 'admin', 'sewerzones']],
                ] as [string, string, string[]][]).map(([title, icon, keys]) => (
                  <section key={title} className="lg">
                    <div className="lg-title"><Icon name={icon} /> {title}</div>
                    {keys.map((k) => {
                      const g = LAYER_GROUPS.find((x) => x.key === k)!;
                      const sk = STYLE_OF[k] ?? [];
                      const def = STYLE_DEFS.find((d) => d.key === sk[0]);
                      const col = (sk[0] && styles[sk[0]]?.color) || def?.color || '';
                      const dash = (sk[0] && styles[sk[0]]?.dash) || def?.dash || 'solid';
                      return (
                        <div key={k} className={`lrow ${visible[k] ? '' : 'off'}`}>
                          <span className="lswatch">
                            {k === 'imagery' ? <span className="sw-img" /> : k === 'work' ? <span className="sw-band" /> : k === 'issues' ? <span className="sw-pin" />
                              : def?.kind === 'boundary' ? <span className="sw-bound" style={{ borderColor: col, borderStyle: dash === 'solid' ? 'solid' : dash === 'dashed' ? 'dashed' : 'dotted' }} />
                              : <span className="sw-pipe" style={{ background: col || '#a855f7', outline: col === '#ffffff' ? '1px solid #94a3b8' : undefined }} />}
                          </span>
                          <span className="lname">{g.label}</span>
                          {sk.length > 0 && <button className="icon-btn sm" title="Colour, width and line type" aria-label={`Style of ${g.label}`} onClick={() => setStyleKeys(sk)}><Icon name="palette" /></button>}
                          <label className="toggle" title={visible[k] ? 'Hide' : 'Show'}>
                            <input type="checkbox" checked={!!visible[k]} onChange={(e) => toggle(k, e.target.checked)} aria-label={g.label} />
                            <span />
                          </label>
                        </div>
                      );
                    })}
                  </section>
                ))}
                {([['above', 'Utilities · above ground'], ['under', 'Utilities · underground']] as const).map(([grp, title]) => {
                  const list = UTILITY_LAYERS.filter((u) => u.group === grp);
                  const total = list.reduce((a, u) => a + (utilCounts[u.key] ?? 0), 0);
                  const allOn = list.every((u) => utilOn.has(u.key));
                  return (
                    <section key={grp} className="lg">
                      <div className="lg-title"><Icon name="utilities" /> {title} <span className="lg-count">{total.toLocaleString('en-IN')}</span>
                        <button className="link lg-all" onClick={() => setUtilOn((s0) => { const n = new Set(s0); for (const u of list) { if (allOn) n.delete(u.key); else n.add(u.key); } return n; })}>{allOn ? 'Hide all' : 'Show all'}</button>
                      </div>
                      <div className="util-grid">
                        {list.map((u) => (
                          <button key={u.key} className={`ug ${utilOn.has(u.key) ? 'on' : ''}`} onClick={() => setUtilOn((s0) => { const n = new Set(s0); if (n.has(u.key)) n.delete(u.key); else n.add(u.key); return n; })} title={u.label}>
                            <img src={utilIconUrl(u.key, u.color, 40)} alt="" /><span className="ug-name">{u.label}</span><span className="ug-count">{(utilCounts[u.key] ?? 0).toLocaleString('en-IN')}</span>
                          </button>
                        ))}
                        {grp === 'under' && (
                          <button className={`ug ${drainsOn ? 'on' : ''}`} onClick={() => setDrainsOn((x) => !x)} title={EXISTING_DRAINS.label}>
                            <img src={utilIconUrl(EXISTING_DRAINS.key, EXISTING_DRAINS.color, 40)} alt="" /><span className="ug-name">{EXISTING_DRAINS.label}</span><span className="ug-count">34,175</span>
                          </button>
                        )}
                      </div>
                    </section>
                  );
                })}
                <section className="lg">
                  <div className="lg-title"><Icon name="legend" /> Legend</div>
                  <div className="seg">
                    <button className={theme === 'stage' ? 'on' : ''} onClick={() => setTheme('stage')}>By work stage</button>
                    <button className={theme === 'compliance' ? 'on' : ''} onClick={() => setTheme('compliance')}>By compliance</button>
                  </div>
                  <div className="legend-grid">
                    {(theme === 'stage' ? STAGES : COMPLIANCE_THEME).map((x) => <div key={x.key}><span className="sw" style={{ background: x.color }} />{x.label}</div>)}
                  </div>
                  <div className="lg-sub">Pipes — a thicker line means a bigger diameter</div>
                  <div className="pipe-legend">
                    {PIPE_WIDTHS.map(([d, w]) => <div key={d}><span style={{ background: styles.dpr_pipes?.color ?? STYLE_DEFS[0].color, height: Math.max(2, w * 1.4 * (styles.dpr_pipes?.width ?? 1)) }} /><small>{d}{d === 1400 ? '+' : ''}</small></div>)}
                    <div><span style={{ background: '#fff', height: 3, outline: '1px solid #64748b' }} /><small>drawn</small></div>
                  </div>
                </section>
              </div>
            )}
            <div className="fab-row">
              {canMake && !reporting && <button className="btn primary fab-btn" onClick={startWork}>+ New work stretch</button>}
              {canReport && !reporting && <button className="btn fab-btn warn-btn" onClick={() => { setBoundary(null); setReporting('pick'); }}>⚠ Report issue</button>}
            </div>
            {reporting === 'pick' && (
              <div className="pick-banner">
                <b>Tap the place of the issue on the map</b>
                <div className="row-btns">
                  <button className="btn" onClick={() => setReporting({ at: null })}>Use my location</button>
                  <button className="btn ghost" onClick={() => setReporting(null)}>Cancel</button>
                </div>
              </div>
            )}
            {/* a selected ward / zone is shown on the map only (outline and shade), with no pop-up card */}
          </>
        )}
        {tab === 'map' && marking && !marking.form && (
          <div className="pick-banner">
            <b>{utilityLayer(marking.layer)!.geom === 'point' ? `Tap the place of the ${utilityLayer(marking.layer)!.label.toLowerCase().replace(/s$/, '')}` : `Tap along the ${utilityLayer(marking.layer)!.label.toLowerCase()} (${marking.pts.length} point${marking.pts.length === 1 ? '' : 's'})`}</b>
            <div className="row-btns">
              {utilityLayer(marking.layer)!.geom === 'line' && <button className="btn primary" disabled={marking.pts.length < 2} onClick={() => setMarking({ ...marking, form: true })}>Finish line</button>}
              {marking.pts.length > 0 && utilityLayer(marking.layer)!.geom === 'line' && <button className="btn" onClick={() => setMarking({ ...marking, pts: marking.pts.slice(0, -1) })}>Undo point</button>}
              <button className="btn ghost" onClick={() => setMarking(null)}>Cancel</button>
            </div>
          </div>
        )}
        {marking?.form && <UtilityForm layer={marking.layer} onSave={saveUtility} onCancel={() => setMarking(null)} />}
        {tab === 'dashboard' && meta && <DashboardPage zones={meta.admin_zones} onOpenStretch={setOpenCode} onOpenStretchWork={openStretchWork} onOpenWork={goWork} />}
        {tab === 'grievances' && meta && <GrievancesPage focus={grievanceFocus} role={user.role} zones={meta.admin_zones} onOpenStretch={setOpenCode} onGoTo={(lon, lat) => goToPoint(lon, lat, 19)} refreshKey={refreshKey} onChanged={changed} />}
        {tab === 'admin' && isAdmin && <AdminPage me={user} />}
        {tab === 'utilities' && (
          <UtilitiesPage canImport={allowed('utility.import')} canMark={allowed('utility.mark')} refreshKey={refreshKey}
            onMark={(layer) => { setTab('map'); setUtilOn((s) => new Set([...s, layer])); setMarking({ layer, pts: [], form: false }); }} />
        )}
        {reporting && reporting !== 'pick' && (
          <ReportIssueModal at={reporting.at} onDone={(code) => { setReporting(null); if (code) { changed(); setError(''); setNotice(`Issue ${code} reported.`); } }} />
        )}
        {openIssue && <IssueDetail code={openIssue} onClose={() => setOpenIssue(null)} onChanged={changed} onOpenStretch={(c) => { setOpenIssue(null); setOpenCode(c); }} />}
        {styleKeys && <StyleModal keys={styleKeys} styles={styles} onChange={changeStyle} onClose={() => setStyleKeys(null)} />}
        {notice && <div className="toast" onClick={() => setNotice('')}>{notice}</div>}
        {tab === 'map' && work && <WorkPanel w={work} set={ws} onUndo={workUndo} onSave={workSave} onCancel={() => { setWork(null); changed(); }} zoom={zoom} />}
        {tab === 'works' && meta && (
          <WorksPage zones={meta.admin_zones} onOpen={setOpenCode} onGoTo={(c) => goToStretch(c)} refreshKey={refreshKey} filters={worksFilters} setFilters={setWorksFilters}
            onNew={canMake ? startWork : undefined} />
        )}
        {tab === 'issues' && meta && (
          <IssuesPage key={issueView.n} view={issueView.view} zones={meta.admin_zones} onOpenStretch={setOpenCode} onGoTo={(lon, lat) => goToPoint(lon, lat, 19)} refreshKey={refreshKey} onChanged={changed} isCommissioner={allowed('issue.delete')} />
        )}
        {tab === 'project' && <ProjectPage key={projFocus ?? 0} focusId={projFocus} />}
        {tab === 'daily' && <DailyPage key={dailyView ?? ''} initialView={dailyView} onOpenStretch={setOpenCode} mode="entries" />}
        {tab === 'dreports' && <DailyPage mode="reports" onOpenStretch={setOpenCode} />}
        {tab === 'pprogress' && <ProjectPage key="progress" initialView="progress" />}
        {tab === 'scorecard' && <ScorecardPage onActions={goActions} onReform={(c) => { setPickReform({ code: c }); setTab('reforms'); }} />}
        {tab === 'verified' && <VerifiedPage onOpenStretch={setOpenCode} />}
        {tab === 'actions' && <ActionsPage focus={actionFocus} onOpenStretch={setOpenCode} onChanged={changed} />}
        {tab === 'reforms' && <ReformsPage focus={reformFocus} pickReform={pickReform} onChanged={changed} onOpenWork={(f) => goWork({ ...f, mine: false })} onMasters={() => setTab('masters')} onOffice={(t) => { setOfficeFocus({ tab: t }); setTab('office'); }} />}
        {tab === 'wreports' && <WorkReportsPage focus={workFocus} onOpen={openStretchWork} onChanged={changed} zones={(meta?.admin_zones ?? []).map((z) => z.id)} />}
        {tab === 'masters' && <MastersPage key={mastersStart} start={mastersStart} onChanged={changed} />}
        {tab === 'verify' && <ToVerifyPage key={`${verifyFocus?.kind ?? ''}|${verifyFocus?.id ?? ''}`} focus={verifyFocus} onChanged={changed} onOpenStretch={setOpenCode} />}
        {tab === 'office' && <OfficePage focus={officeFocus} onChanged={changed} onItems={() => { setCompLevel('project'); setTab('compliance'); }} />}
        {tab === 'timed' && <TimedPage key={timedView} refresh={openCode ?? ''} view={timedView} onStretch={openStretchWork} onChanged={changed} onMasters={() => { setMastersStart('activities'); setTab('masters'); }} />}
        {tab === 'fronts' && <FrontsPage key={frontFocus?.n ?? 0} focus={frontFocus ?? undefined} onStretch={openStretchWork} onChanged={changed} />}
        {tab === 'safety' && <SafetyPage key={safetyFocus?.n ?? 0} focus={safetyFocus} onStretch={openStretchWork} onFronts={() => setTab('fronts')} onChanged={changed} />}
        {tab === 'incidents' && <IncidentsPage key={incidentFocus?.n ?? 0} focus={incidentFocus} onStretch={setOpenCode} onAction={(id) => goActions({ id, status: '' })} onChanged={changed} />}
        {tab === 'materials' && <MaterialsPage key={matView} initialView={matView || undefined} meId={user.id} />}
        {tab === 'mrecon' && <MaterialRecon />}
        {tab === 'today' && user.role === 'pmu_officer' && <PmuHome tasks={tasks} name={user.name} refresh={refreshKey} onGo={goTask} onPage={(p) => { if (p === 'timed') setTimedView('late'); if (p === 'actions') goActions({ status: 'active' }); else setTab(p); }} />}
        {tab === 'today' && user.role !== 'pmu_officer' && <TodayPage tasks={tasks} name={user.name} onGo={goTask} />}
        {tab === 'compliance' && meta && (
          <CompliancePage zones={meta.admin_zones} onOpen={setOpenCode} isCommissioner={allowed('compliance.list')} refreshKey={refreshKey} onChanged={changed}
            role={user.role} level={compLevel} setLevel={setCompLevel} focus={compFocus} />
        )}
        {openCode && (
          <StretchCard code={openCode} me={user} onFront={(id) => { setOpenCode(null); setOpenWork(false); setFrontFocus({ id, n: Date.now() }); setTab('fronts'); }} startTab={openWork ? 'work' : undefined} onClose={() => { setOpenCode(null); setOpenWork(false); }} onChanged={changed} onLocate={(c) => { setOpenCode(null); locate(c); }} onEditSitePipes={canMake ? editPipes : undefined} />
        )}
      </div>
        </div>
      </div>
    </div>
  );
}

const esc = (v: unknown) => escapeHtml(String(v ?? ''));
const LABELS: Record<string, string> = {
  pipe_id: 'Pipe', mh_code: 'Manhole', line_no: 'DPR line', from_mh: 'From', to_mh: 'To', dia_mm: 'Diameter (mm)', material: 'Material', length_m: 'Length (m)',
  slope_1_in: 'Slope 1 in', il_up: 'Invert up (m)', il_dn: 'Invert down (m)', depth_up: 'Depth up (m)', depth_dn: 'Depth down (m)', gl: 'Ground level (m)',
  il: 'Invert level (m)', depth: 'Depth (m)', catchment: 'Catchment', ward: 'Ward', admin_zone: 'Zone', label: 'Name', kind: 'Type',
};
const LAYER_TITLE: Record<string, string> = { pipes: 'DPR pipe', 'pipes-major': 'DPR pipe', manholes: 'DPR manhole', stations: 'Plant / station' };

function popupHtml(f: MapGeoJSONFeature): string {
  const p = f.properties ?? {};
  const rows = Object.entries(p).filter(([k, v]) => LABELS[k] && v !== null && v !== '').map(([k, v]) => `<tr><th>${LABELS[k]}</th><td>${esc(v)}</td></tr>`).join('');
  return `<div class="pop-title">${LAYER_TITLE[f.layer.id] ?? ''}</div><table class="pop">${rows}</table>`;
}
function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
