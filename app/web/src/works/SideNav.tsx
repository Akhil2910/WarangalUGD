/**
 * The side menu: every page by name, in groups, with the number of things waiting on each.
 * On wide screens it can be folded to the narrow icon bar (MapView draws that one, and the bottom bar on phones).
 */
import { useEffect, useState } from 'react';
import { Icon } from '../ui.tsx';

export interface NavLeaf<T extends string> { key: T; label: string; icon: string; n: number; bad: boolean }
export interface NavGroup<T extends string> { key: string; label: string; leaves: NavLeaf<T>[]; /** starts closed; opens on a click or when one of its pages is open */ closes?: boolean }

/** True while the screen is wide enough for the named menu. */
export function useWide(): boolean {
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 1000px)').matches);
  useEffect(() => {
    const m = window.matchMedia('(min-width: 1000px)');
    const f = () => setWide(m.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, []);
  return wide;
}

/** Yes / no choices kept on this device. */
export function useKept(key: string, start: boolean) {
  const [on, setOn] = useState(() => { try { const v = localStorage.getItem(key); return v === null ? start : v === '1'; } catch { return start; } });
  const set = (v: boolean) => { setOn(v); try { localStorage.setItem(key, v ? '1' : '0'); } catch { /* private window */ } };
  return [on, set] as const;
}

const Count = ({ n, bad }: { n: number; bad: boolean }) => (n > 0 ? <b className={`sn-n ${bad ? 'bad' : ''}`}>{n > 99 ? '99+' : n}</b> : null);

function Group<T extends string>({ g, tab, onOpen }: { g: NavGroup<T>; tab: T; onOpen: (t: T) => void }) {
  const [kept, setKept] = useKept(`wgl.menu.${g.key}`, false);
  const here = g.leaves.some((l) => l.key === tab);
  const open = !g.closes || kept || here;
  const n = g.leaves.reduce((a, l) => a + l.n, 0);
  return (
    <div className="sn-g">
      {g.closes
        ? <button className="sn-h" aria-expanded={open} disabled={here} onClick={() => setKept(!kept)}><span>{g.label}</span>{!open && <Count n={n} bad={g.leaves.some((l) => l.bad)} />}<i className={open ? 'open' : ''}><Icon name="chevron" size={14} /></i></button>
        : <span className="sn-h">{g.label}</span>}
      {open && g.leaves.map((l) => (
        <button key={l.key} className={`sn-l ${tab === l.key ? 'on' : ''}`} aria-current={tab === l.key ? 'page' : undefined} onClick={() => onOpen(l.key)}>
          <Icon name={l.icon} /><span>{l.label}</span><Count n={l.n} bad={l.bad} />
        </button>
      ))}
    </div>
  );
}

export function SideNav<T extends string>({ groups, tab, onOpen, onFold }: { groups: NavGroup<T>[]; tab: T; onOpen: (t: T) => void; onFold: () => void }) {
  return (
    <nav className="sidenav" aria-label="Main">
      <div className="sn-scroll">{groups.map((g) => <Group key={g.key} g={g} tab={tab} onOpen={onOpen} />)}</div>
      <button className="sn-fold" onClick={onFold}><Icon name="fold" /><span>Fold the menu</span></button>
    </nav>
  );
}
