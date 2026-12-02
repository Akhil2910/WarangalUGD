/**
 * Backgrounds for the landing page.
 * - corridor: deep blue, map-style contour lines and the Karimnagar – Warangal – Khammam corridor as a glowing network.
 * - satellite: the Warangal satellite image, colour-graded, with flowing lines.
 * Pure SVG/CSS, nothing downloaded. Motion stops for reduced-motion users (styles.css).
 */

/** A small deterministic random, so the contours are the same on every visit. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

/** Wobbly closed rings around a centre, like the contour lines of a hill. */
function contours(cx: number, cy: number, rings: number, step: number, seed: number) {
  const r = rng(seed);
  const k = [r() * 6, r() * 6, r() * 6];
  const out: string[] = [];
  for (let i = 1; i <= rings; i++) {
    const base = i * step;
    const pts: string[] = [];
    for (let a = 0; a <= 64; a++) {
      const t = (a / 64) * Math.PI * 2;
      const wob = 1 + 0.16 * Math.sin(3 * t + k[0]) + 0.09 * Math.sin(5 * t + k[1] + i * 0.3) + 0.05 * Math.sin(9 * t + k[2]);
      pts.push(`${(cx + Math.cos(t) * base * wob * 1.25).toFixed(1)},${(cy + Math.sin(t) * base * wob).toFixed(1)}`);
    }
    out.push(`M${pts.join('L')}Z`);
  }
  return out;
}
const CONTOURS = [...contours(1180, 380, 14, 34, 7), ...contours(360, 860, 10, 38, 19), ...contours(1500, 960, 8, 40, 31)];

// city positions on the 1600×1000 canvas, placed by their latitude / longitude (Karimnagar NW, Warangal centre, Khammam SE)
const CITIES = [
  { name: 'Karimnagar', x: 1010, y: 250 },
  { name: 'Warangal', x: 1185, y: 430 },
  { name: 'Khammam', x: 1400, y: 715 },
];
// project sites around the cities (decorative points linked to their city)
const SITES = [
  [935, 190], [1080, 205], [1050, 330], [1120, 520], [1270, 380], [1250, 505], [1135, 360], [1330, 650], [1470, 640], [1430, 800], [960, 300],
].map(([x, y], i) => ({ x, y, c: i < 3 || i === 10 ? 0 : i < 7 ? 1 : 2 }));

export function LandingBg({ variant }: { variant: 'corridor' | 'satellite' }) {
  if (variant === 'satellite') {
    return (
      <div className="ld-bg sat" aria-hidden>
        <div className="ld-img" />
        <div className="ld-glow g1" /><div className="ld-glow g2" />
        <svg className="ld-flow" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">
          <path d="M-50 700 C 300 640 560 760 860 650 S 1320 540 1650 600" />
          <path d="M-50 420 C 260 470 540 360 820 430 S 1280 500 1650 400" />
          <path d="M260 -50 C 330 260 240 520 400 760 S 520 940 470 1050" />
          <path d="M1180 -50 C 1120 280 1260 480 1170 720 S 1090 920 1200 1050" />
        </svg>
      </div>
    );
  }
  const [k, w, m] = CITIES;
  return (
    <div className="ld-bg cor" aria-hidden>
      <div className="ld-aurora a1" /><div className="ld-aurora a2" /><div className="ld-aurora a3" />
      <svg className="ld-map" viewBox="0 0 1600 1000" preserveAspectRatio="xMaxYMid slice">
        <defs>
          <radialGradient id="ldNode" cx="50%" cy="50%" r="50%"><stop offset="0%" stopColor="#e0f2fe" /><stop offset="45%" stopColor="#38bdf8" /><stop offset="100%" stopColor="#38bdf8" stopOpacity="0" /></radialGradient>
          <linearGradient id="ldLink" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stopColor="#38bdf8" /><stop offset="100%" stopColor="#a78bfa" /></linearGradient>
          <pattern id="ldDots" width="26" height="26" patternUnits="userSpaceOnUse"><circle cx="1.5" cy="1.5" r="1.1" fill="rgba(148,163,184,0.16)" /></pattern>
          <radialGradient id="ldFade" cx="72%" cy="45%" r="65%"><stop offset="0%" stopColor="#fff" /><stop offset="100%" stopColor="#fff" stopOpacity="0" /></radialGradient>
          <mask id="ldMask"><rect width="1600" height="1000" fill="url(#ldFade)" /></mask>
        </defs>
        <rect width="1600" height="1000" fill="url(#ldDots)" mask="url(#ldMask)" />
        <g className="ld-contours">{CONTOURS.map((d, i) => <path key={i} d={d} />)}</g>
        {/* the corridor: a highway-like band through the three cities */}
        <path className="ld-band" d={`M${k.x - 120} ${k.y - 110} Q ${w.x - 90} ${w.y - 160} ${w.x} ${w.y} T ${m.x + 140} ${m.y + 170}`} />
        <path className="ld-link main" d={`M${k.x} ${k.y} Q ${w.x - 60} ${w.y - 120} ${w.x} ${w.y}`} />
        <path className="ld-link main d2" d={`M${w.x} ${w.y} Q ${w.x + 160} ${w.y + 90} ${m.x} ${m.y}`} />
        <path className="ld-link main d3" d={`M${k.x} ${k.y} Q ${k.x + 420} ${k.y + 120} ${m.x} ${m.y}`} />
        {SITES.map((s, i) => { const c = CITIES[s.c]; return <line key={`l${i}`} className="ld-link site" x1={c.x} y1={c.y} x2={s.x} y2={s.y} />; })}
        {SITES.map((s, i) => <circle key={`s${i}`} className="ld-site" cx={s.x} cy={s.y} r="4.5" style={{ animationDelay: `${(i * 0.37) % 3}s` }} />)}
        {CITIES.map((c, i) => (
          <g key={c.name} className="ld-city">
            <circle cx={c.x} cy={c.y} r="46" fill="url(#ldNode)" opacity="0.5" className="ld-halo" style={{ animationDelay: `${i * 0.8}s` }} />
            <circle cx={c.x} cy={c.y} r="18" className="ld-ring" style={{ animationDelay: `${i * 0.8}s` }} />
            <circle cx={c.x} cy={c.y} r="8" className="ld-core" />
            <text x={c.x + 16} y={c.y - 14}>{c.name}</text>
          </g>
        ))}
      </svg>
      <div className="ld-vignette" />
    </div>
  );
}
