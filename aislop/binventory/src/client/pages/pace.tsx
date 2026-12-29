import { useEffect, useState } from 'preact/hooks';
import type { Pace, PaceReport, PaceSession } from '../../shared/pace.js';
import { api } from '../api.js';
import { useLive } from '../hooks.js';
import { Problem, useTitle } from '../ui.js';
import './pace.css';

const stamp = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const when = (session: PaceSession) => stamp.format(new Date(session.start));
const takt = (pace: Pace) => pace.medianSeconds === null ? '—' : `${pace.medianSeconds}s`;
const duration = (seconds: number) => {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ''}`;
};

function Run({ report }: { report: PaceReport }) {
  const [start, select] = useState<string>();
  const { active, latest, recent } = report;
  const run = recent.find((s) => s.start === start) ?? latest;
  if (!run) return <p class="empty">No sessions yet.</p>;
  const high = Math.max(1, ...recent.map((s) => s.perHour ?? 0));
  const current = run.start === latest?.start;
  return (
    <section class="pace-run">
      <div class="pace-line">
        <h2>{current ? active ? 'In progress' : 'Last session' : 'Past session'}</h2>
        <time dateTime={run.start}>{when(run)}</time>
      </div>
      <div class="pace-rate"><b>{run.perHour ?? '—'}</b> things / hour</div>
      <div class="pace-bars" role="group" aria-label="Recent sessions, things per hour">
        {recent.map((s) => (
          <button type="button" key={s.start} aria-pressed={run.start === s.start}
            aria-label={`${when(s)}, ${s.perHour === null ? 'no rate yet' : `${s.perHour} per hour`}`}
            onClick={() => select(s.start === latest?.start ? undefined : s.start)}>
            <span style={{ height: `${100 * (s.perHour ?? 0) / high}%` }} />
          </button>
        ))}
      </div>
      <div class="pace-line pace-stats" aria-live="polite">
        <span><b>{run.things}</b>Things</span>
        <span><b>{duration(run.seconds)}</b>Time</span>
        <span><b>{takt(run)}</b>Median takt</span>
        <span><b>{run.labelsPrinted ?? '—'}</b>Printed</span>
      </div>
    </section>
  );
}

function Summary({ title, value }: { title: string; value: Pace }) {
  return (
    <div class="pace-line pace-total">
      <div>
        <h2>{title}</h2>
        <small>{value.things} {value.things === 1 ? 'thing' : 'things'} · {duration(value.seconds)}
          {value.labelsPrinted !== null && ` · ${value.labelsPrinted} printed`}</small>
      </div>
      <div>
        <b>{value.perHour ?? '—'} / hr</b>
        <small>{takt(value)} median</small>
      </div>
    </div>
  );
}

export function PacePage() {
  useTitle('Pace');
  const { data, error, reload } = useLive(api.pace, []);
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) void reload();
    }, 60_000);
    return () => clearInterval(timer);
  }, [reload]);
  return (
    <main class="pace">
      <header class="section-head"><h1>Pace</h1><a href="/history">History</a></header>
      <Problem text={error} />
      {data && <>
        <Run report={data} />
        <div class="pace-totals">
          <Summary title="Today" value={data.daily} />
          <Summary title="All days" value={data.all} />
          {data.best && <div class="pace-best">
            <div class="pace-line"><strong>★ Best takt · 20+ min</strong><time dateTime={data.best.start}>{when(data.best)}</time></div>
            <div class="pace-line"><b>{takt(data.best)} median</b><small>{data.best.things} things · {duration(data.best.seconds)} · {data.best.perHour} / hr</small></div>
          </div>}
        </div>
      </>}
    </main>
  );
}
