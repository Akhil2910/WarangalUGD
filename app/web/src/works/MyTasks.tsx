/** "My tasks": what the signed-in person has to do now — submit, renew, verify, resolve. */
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { Modal } from './Modal.tsx';
import { fmtDate } from './util.tsx';
import { Icon } from '../ui.tsx';

export interface Task { kind: string; tone: 'bad' | 'due' | 'wait'; title: string; detail: string; due: string | null; link: Record<string, string>; /** how many records the line stands for (one if left out) */ n?: number; /** when the oldest of them began to wait */ since?: string | null }

/** How many records wait in these lines. */
export const countOf = (ts: Task[]) => ts.reduce((a, t) => a + (t.n ?? 1), 0);

export function useMyTasks(refreshKey: number) {
  const [tasks, setTasks] = useState<Task[]>([]);
  useEffect(() => {
    const load = () => api<{ tasks: Task[] }>('/api/my-tasks').then((r) => setTasks(r.tasks)).catch(() => {});
    load();
    const t = setInterval(load, 5 * 60 * 1000);
    return () => clearInterval(t);
  }, [refreshKey]);
  return tasks;
}

export function MyTasksButton({ tasks, onOpen }: { tasks: Task[]; onOpen: () => void }) {
  const urgent = tasks.filter((t) => t.tone === 'bad').length;
  return (
    <button className={`btn tasks-btn ${urgent ? 'urgent' : ''}`} onClick={onOpen} title="What you need to do">
      <Icon name="bell" /><span className="tasks-label">My tasks</span>{tasks.length > 0 && <span className="tasks-count">{countOf(tasks)}</span>}
    </button>
  );
}

export const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const waited = (since?: string | null) => { const d = since ? Math.floor((Date.now() - Date.parse(since)) / 86400000) : 0; return d > 0 ? ` · oldest ${d} day${d === 1 ? '' : 's'}` : ''; };

/** Lines that each open the exact place to act. */
export function TaskRows({ list, tone, onGo }: { list: Task[]; tone: Task['tone']; onGo: (t: Task) => void }) {
  return <>{list.map((t, i) => (
    <button key={i} className="task-row" onClick={() => onGo(t)}>
      <span className={`dotk ${tone}`} />
      <span className="grow"><b>{t.title}</b><span className="muted small">{t.detail}{t.due && !t.detail.includes('due') ? ` · due ${fmtDate(t.due)}` : ''}{waited(t.since)}</span></span>
      <span className="muted">›</span>
    </button>
  ))}</>;
}

/** The home page: everything waiting for this person, grouped, each opening the exact place to act. */
export function TodayPage({ tasks, name, onGo }: { tasks: Task[]; name: string; onGo: (t: Task) => void }) {
  const groups: [Task['tone'], string, string][] = [['bad', 'Overdue, rejected or expiring', 'Act on these first'], ['wait', 'Waiting for you to verify', 'Others are waiting on you'], ['due', 'Coming up', 'Due soon']];
  return (
    <div className="page dash today-page">
      <div className="dash-hero">
        <div className="dash-hero-text">
          <span className="dash-kicker">Home</span>
          <h2>{greeting()}, {name.replace(/^trial\s+/i, '')}</h2>
          <span className="dash-asof">{tasks.length ? `${countOf(tasks)} thing${countOf(tasks) === 1 ? '' : 's'} need${countOf(tasks) === 1 ? 's' : ''} your attention.` : 'Nothing is waiting for you. Everything is up to date.'}</span>
        </div>
      </div>
      {!tasks.length && <section className="dsec"><div className="all-good">All clear. New tasks appear here as soon as they arrive.</div></section>}
      <div className="today-cols">
        {groups.map(([tone, label, sub]) => {
          const list = tasks.filter((t) => t.tone === tone);
          if (!list.length) return null;
          return (
            <section key={tone} className="dsec task-group">
              <div className={`task-head ${tone}`}>{label} · {countOf(list)}<span className="muted small"> — {sub}</span></div>
              <TaskRows list={list} tone={tone} onGo={onGo} />
            </section>
          );
        })}
      </div>
    </div>
  );
}

export function MyTasksModal({ tasks, onClose, onGo }: { tasks: Task[]; onClose: () => void; onGo: (t: Task) => void }) {
  const groups: [Task['tone'], string][] = [['bad', 'Overdue, rejected or expiring'], ['wait', 'Waiting for you to verify'], ['due', 'Coming up']];
  return (
    <Modal title={`My tasks (${tasks.length})`} onClose={onClose} size="medium">
      {!tasks.length && <div className="all-good">Nothing waiting for you. Everything is up to date.</div>}
      {groups.map(([tone, label]) => {
        const list = tasks.filter((t) => t.tone === tone);
        if (!list.length) return null;
        return (
          <section key={tone} className="task-group">
            <div className={`task-head ${tone}`}>{label} · {list.length}</div>
            <TaskRows list={list} tone={tone} onGo={onGo} />
          </section>
        );
      })}
    </Modal>
  );
}
