/**
 * Landing page shown before sign-in: the Compliance Monitoring System and its projects.
 * The Warangal UGD Tracker opens the sign-in; the other projects are listed (edit PROJECTS below as each comes on line).
 */
import type { ReactNode } from 'react';

interface Project { key: string; name: string; place: string; text: string; live: boolean; icon: ReactNode }

const I = (d: string) => <svg viewBox="0 0 24 24" aria-hidden><path d={d} /></svg>;
const PROJECTS: Project[] = [
  {
    key: 'ugd', name: 'Warangal UGD Tracker', place: 'Warangal', live: true,
    text: 'The underground drainage scheme, road by road: work stretches on the map, daily logs, materials, issues and grievances, and reform indicators checked at every stage.',
    icon: I('M3 17h18M5 17V9l7-4 7 4v8M9 17v-4h6v4M2 21h20'),
  },
  {
    key: 'karimnagar', name: 'Re-Imagining Karimnagar', place: 'Karimnagar', live: false,
    text: 'City redevelopment works in Karimnagar, followed from plan to completion with the same evidence and approval trail.',
    icon: I('M4 21V10l5-3v14M9 21V4l6 3v14M15 21v-9l5 2v7M2 21h20'),
  },
  {
    key: 'iccc', name: 'AI-ICCC Khammam–Warangal–Karimnagar Corridor', place: 'Khammam · Warangal · Karimnagar', live: false,
    text: 'The AI-enabled Integrated Command and Control Centre for the three-city corridor.',
    icon: I('M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18'),
  },
  {
    key: 'iwms', name: 'Integrated Works Management System', place: 'Works', live: false,
    text: 'Civil works in one register, so their progress and compliance can be followed in one place.',
    icon: I('M4 4h16v16H4zM4 9h16M9 9v11M13 13h4M13 16h4'),
  },
  {
    key: 'utility', name: 'Geo-Spatial Digitalization of Utility Mapping', place: 'Utilities', live: false,
    text: 'Digital, map-based records of the city’s utilities — water, power, telecom and drainage lines.',
    icon: I('M12 21s-7-6.2-7-11a7 7 0 1 1 14 0c0 4.8-7 11-7 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z'),
  },
  {
    key: 'csr', name: 'CSR-Setu', place: 'Partnerships', live: false,
    text: 'A bridge between CSR partners and civic projects, with the commitments and their delivery followed openly.',
    icon: I('M3 17c3-6 15-6 18 0M3 17v3M21 17v3M7.5 13.5V20M16.5 13.5V20M12 12v8'),
  },
];

const PILLARS = [
  { t: 'Evidence from the field', d: 'Geo-tagged photos and documents recorded where the work is done.', i: I('M4 7h3l2-3h6l2 3h3v13H4zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z') },
  { t: 'Four-step verification', d: 'Every report passes PIU, PMU, the Commissioner and the PDMC — no one takes two steps.', i: I('M9 12l2 2 4-4M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z') },
  { t: 'Reforms and indicators', d: 'Reform indicators with clear pass rules, checked for the project and on every work site.', i: I('M4 19h16M7 16V9M12 16V5M17 16v-4') },
  { t: 'One view for decisions', d: 'Maps, dashboards and task lists that show what is due, late or waiting, and with whom.', i: I('M3 12h4l3-8 4 16 3-8h4') },
];

export function Landing({ onSignIn }: { onSignIn: () => void }) {
  const go = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
  return (
    <div className="ld">
      <div className="ld-bg" aria-hidden>
        <div className="ld-img" />
        <div className="ld-glow g1" /><div className="ld-glow g2" /><div className="ld-glow g3" />
        <div className="ld-grid" />
        <svg className="ld-flow" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">
          <path d="M-50 700 C 300 640 560 760 860 650 S 1320 540 1650 600" />
          <path d="M-50 420 C 260 470 540 360 820 430 S 1280 500 1650 400" />
          <path d="M260 -50 C 330 260 240 520 400 760 S 520 940 470 1050" />
          <path d="M1180 -50 C 1120 280 1260 480 1170 720 S 1090 920 1200 1050" />
          <path d="M860 650 C 920 560 790 500 820 430" className="thin" />
        </svg>
      </div>

      <header className="ld-nav">
        <div className="ld-brand"><img src="/icon.svg" alt="" width={34} height={34} /><span><b>Compliance Monitoring System</b><small>Urban projects · Telangana</small></span></div>
        <nav>
          <button onClick={() => go('ld-projects')}>Projects</button>
          <button onClick={() => go('ld-how')}>How it works</button>
          <a href="/g/status">Citizen complaint status</a>
          <button className="ld-signin" onClick={onSignIn}>Sign in</button>
        </nav>
      </header>

      <main>
        <section className="ld-hero">
          <span className="ld-pill"><i />One system · six projects</span>
          <h1>Every project, every site,<br /><span>monitored for compliance.</span></h1>
          <p>The Compliance Monitoring System brings the city’s flagship projects onto one platform — work recorded with evidence in the field, checked and approved by the right people, and measured against the reforms each project has committed to.</p>
          <div className="ld-cta">
            <button className="ld-btn primary" onClick={onSignIn}>Open Warangal UGD Tracker <span aria-hidden>→</span></button>
            <button className="ld-btn ghost" onClick={() => go('ld-projects')}>Explore the projects</button>
          </div>
          <dl className="ld-stats">
            <div><dt>6</dt><dd>Projects</dd></div>
            <div><dt>3</dt><dd>Cities in the corridor</dd></div>
            <div><dt>4</dt><dd>Steps of verification</dd></div>
            <div><dt>12</dt><dd>Reforms tracked in UGD</dd></div>
          </dl>
        </section>

        <section className="ld-sec" id="ld-projects">
          <div className="ld-sec-h"><span className="ld-kicker">Projects</span><h2>Programmes in the system</h2><p>Each project has its own workspace, users and rules, on one common platform.</p></div>
          <div className="ld-projects">
            {PROJECTS.map((p) => (
              <article key={p.key} className={`ld-proj ${p.live ? 'live' : ''}`}>
                <div className="ld-proj-top"><span className="ld-proj-ico">{p.icon}</span><span className={`ld-tag ${p.live ? 'live' : ''}`}>{p.live ? <><i />Live</> : 'Coming soon'}</span></div>
                <h3>{p.name}</h3>
                <span className="ld-place">{p.place}</span>
                <p>{p.text}</p>
                {p.live
                  ? <button className="ld-proj-btn" onClick={onSignIn}>Sign in <span aria-hidden>→</span></button>
                  : <span className="ld-proj-soon">Opening on this platform</span>}
              </article>
            ))}
          </div>
        </section>

        <section className="ld-sec" id="ld-how">
          <div className="ld-sec-h"><span className="ld-kicker">How it works</span><h2>From the site to a verified record</h2></div>
          <div className="ld-pillars">
            {PILLARS.map((x) => <div key={x.t} className="ld-pillar"><span className="ld-pillar-ico">{x.i}</span><h3>{x.t}</h3><p>{x.d}</p></div>)}
          </div>
          <ol className="ld-chain">
            {[['PIU Officer', 'Reports, with evidence'], ['PMU Officer', 'Super check'], ['Commissioner', 'Approves'], ['PDMC', 'Reviews']].map(([a, b], n) => (
              <li key={a}><span>{n + 1}</span><b>{a}</b><small>{b}</small></li>
            ))}
          </ol>
        </section>
      </main>

      <footer className="ld-foot">
        <span>Compliance Monitoring System</span>
        <a href="/g/status">Citizen complaint status</a>
        <span className="ld-credit">Background: Sentinel-2 cloudless 2016 by EOX (Copernicus data)</span>
      </footer>
    </div>
  );
}
