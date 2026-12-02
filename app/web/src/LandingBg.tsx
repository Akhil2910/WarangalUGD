/**
 * Landing-page background: light, abstract, in the NIUM colours (green, orange, indigo).
 * Soft colour blobs, a fine dot pattern and slowly turning rings; no map, so nothing points to particular cities.
 * Pure SVG/CSS, nothing downloaded. Motion stops for reduced-motion users (styles.css).
 */
const C = 380; // centre of the ring drawing

/** A point on a ring, at an angle in degrees. */
const at = (r: number, deg: number) => [C + r * Math.cos((deg * Math.PI) / 180), C + r * Math.sin((deg * Math.PI) / 180)] as const;
/** An arc of a ring, from one angle to another. */
function arc(r: number, from: number, to: number) {
  const [x1, y1] = at(r, from), [x2, y2] = at(r, to);
  return `M${x1.toFixed(1)} ${y1.toFixed(1)} A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}
const NODES: [number, number, 'g' | 'o' | 'i'][] = [[300, 205, 'o'], [300, 320, 'g'], [230, 30, 'i'], [230, 150, 'o'], [160, 260, 'g'], [345, 95, 'i']];

export function LandingBg() {
  return (
    <div className="ld-bg" aria-hidden>
      <div className="ld-blob b1" /><div className="ld-blob b2" /><div className="ld-blob b3" />
      <svg className="ld-pattern" width="100%" height="100%">
        <defs><pattern id="ldDots" width="22" height="22" patternUnits="userSpaceOnUse"><circle className="dots" cx="2" cy="2" r="1.2" /></pattern></defs>
        <rect width="100%" height="100%" fill="url(#ldDots)" />
      </svg>
      <svg className="ld-rings" viewBox="0 0 760 760">
        <circle className="r4" cx={C} cy={C} r="370" />
        <circle className="r1" cx={C} cy={C} r="345" />
        <circle className="r3" cx={C} cy={C} r="300" />
        <circle className="r2" cx={C} cy={C} r="230" />
        <circle className="r3" cx={C} cy={C} r="160" />
        <circle className="r4" cx={C} cy={C} r="95" />
        <path className="arc g" d={arc(300, 200, 285)} />
        <path className="arc o" d={arc(230, 20, 110)} />
        <path className="arc i" d={arc(160, 230, 330)} />
        {NODES.map(([r, deg, t], i) => { const [x, y] = at(r, deg); return <circle key={i} className={`node ${t}`} cx={x} cy={y} r="7" />; })}
      </svg>
      <div className="ld-fade" />
    </div>
  );
}
