import { useEffect, useState } from 'preact/hooks';
import type { Pace, PaceReport, PaceSession } from '../../shared/pace.js';
import { queries, useServer } from '../server.js';
import { Problem, useTitle } from '../ui.js';

const stamp = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const when = (session: PaceSession) => stamp.format(new Date(session.start));
const takt = (pace: Pace) => pace.medianSeconds === null ? '—' : `${pace.medianSeconds}s`;
const duration = (seconds: number) => {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ''}`;
};

const line = 'flex flex-wrap items-center justify-between gap-2';
const card = 'mt-3 rounded-md p-4';
const light = 'text-sm text-[#c4d1d5]';
const figure = 'block font-condensed text-[1.45rem] leading-[normal] font-bold text-white normal-nums';

function Run({ report }: { report: PaceReport }) {
  const [start, select] = useState<string>();
  const { active, latest, recent } = report;
  const run = recent.find((s) => s.start === start) ?? latest;
  if (!run) return <p class="empty">No sessions yet.</p>;
  const high = Math.max(1, ...recent.map((s) => s.perHour ?? 0));
  const current = run.start === latest?.start;
  return (
    <section class={`${card} bg-[#202a2e] text-[#f7fbfa]`}>
      <div class={line}>
        <h2>{current ? active ? 'In progress' : 'Last session' : 'Past session'}</h2>
        <time class={light} dateTime={run.start}>{when(run)}</time>
      </div>
      <div class="pace-rate my-3 normal-nums font-condensed text-xl leading-[normal] font-semibold"><b class="mr-1 text-[4.5rem] leading-[0.95] font-[800] tracking-[-0.025em] text-label">{run.perHour ?? '—'}</b> things / hour</div>
      <div class="pace-bars -mx-1 mb-3 flex" role="group" aria-label="Recent sessions, things per hour">
        {recent.map((s) => (
          <button type="button" key={s.start} class="group flex h-[3.5rem] min-w-0 flex-1 items-end bg-transparent! px-1 py-0" aria-pressed={run.start === s.start}
            aria-label={`${when(s)}, ${s.perHour === null ? 'no rate yet' : `${s.perHour} per hour`}`}
            onClick={() => select(s.start === latest?.start ? undefined : s.start)}>
            <span class="min-h-[3px] w-full rounded-t-sm bg-[#87aaa9] group-hover:brightness-115 group-aria-pressed:bg-label" style={{ height: `${100 * (s.perHour ?? 0) / high}%` }} />
          </button>
        ))}
      </div>
      <div class={`${line} ${light}`} aria-live="polite">
        <span><b class={figure}>{run.things}</b>Things</span>
        <span><b class={figure}>{duration(run.seconds)}</b>Time</span>
        <span><b class={figure}>{takt(run)}</b>Median takt</span>
        <span><b class={figure}>{run.labelsPrinted ?? '—'}</b>Printed</span>
      </div>
    </section>
  );
}

function Summary({ title, value }: { title: string; value: Pace }) {
  return (
    <div class={line}>
      <div>
        <h2>{title}</h2>
        <small>{value.things} {value.things === 1 ? 'thing' : 'things'} · {duration(value.seconds)}
          {value.labelsPrinted !== null && ` · ${value.labelsPrinted} printed`}</small>
      </div>
      <div class="text-right">
        <b class="block font-condensed text-xl leading-[normal] normal-nums">{value.perHour ?? '—'} / hr</b>
        <small>{takt(value)} median</small>
      </div>
    </div>
  );
}

export function PacePage() {
  useTitle('Pace');
  const { data, error, reload } = useServer(queries.pace);
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) void reload();
    }, 60_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <main class="tabular-nums">
      <header class="section-head"><h1>Pace</h1><a href="/history">History</a></header>
      <Problem text={error} />
      {data && <>
        <Run report={data} />
        <div class={`pace-totals ${card} divide-y divide-line bg-surface *:py-3 *:first:pt-0 *:last:pb-0`}>
          <Summary title="Today" value={data.daily} />
          <Summary title="All days" value={data.all} />
          {data.best && <div class="pace-best">
            <div class={`mb-1 text-good ${line}`}><strong class="text-sm">★ Best rate · 20+ min</strong><time class="text-sm" dateTime={data.best.start}>{when(data.best)}</time></div>
            <div class={line}><b>{data.best.perHour} / hr</b><small>{data.best.things} things · {duration(data.best.seconds)} · {takt(data.best)} median</small></div>
          </div>}
        </div>
      </>}
    </main>
  );
}
