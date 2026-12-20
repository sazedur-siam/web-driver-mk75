import { useMemo, useState } from 'react';
import type { Sample } from '../protocol/batteryStats';
import { connectionLabel } from '../protocol/device';
import { buildChart, RANGES, type RangeId } from './chartGeometry';

const G = { w: 640, h: 220, padL: 38, padR: 12, padT: 12, padB: 26 };
const LIGHTS_TEXT = { off: 'lights off', on: 'lights on', live: 'live effect' } as const;
const STATE_TEXT = { battery: 'on battery', charging: 'charging', charged: 'charged', unknown: '' } as const;

const FMT_TIME_LONG = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
const FMT_TIME_SHORT = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const FMT_DAY = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

const fmtTime = (t: number, long: boolean) => (long ? FMT_TIME_LONG : FMT_TIME_SHORT).format(new Date(t * 1000));
const fmtDay = (t: number) => FMT_DAY.format(new Date(t * 1000));

/** Battery level over time: one line per connection, dotted while the backlight was off, shaded while on the cable. */
export function BatteryChart({ samples, nowMs }: { samples: Sample[]; nowMs: number }) {
  const [range, setRange] = useState<RangeId>('24h');
  const [hover, setHover] = useState<number | null>(null);
  const seconds = RANGES.find((r) => r.id === range)!.seconds;
  const to = Math.floor(nowMs / 1000);
  const from = to - seconds;
  const chart = useMemo(() => buildChart(samples, from, to, G), [samples, from, to]);
  const shown = hover !== null ? chart.points[hover] : chart.points[chart.points.length - 1];

  const staticSvg = useMemo(() => {
    // X axis labels: 4 evenly spaced.
    const ticks = [0, 1, 2, 3].map((i) => from + (seconds * i) / 3);
    return (
      <>
        {[0, 25, 50, 75, 100].map((l) => (
          <g key={l}>
            <line className="bc-grid" x1={G.padL} x2={G.w - G.padR} y1={chart.y(l)} y2={chart.y(l)} />
            <text className="bc-axis" x={G.padL - 6} y={chart.y(l) + 4} textAnchor="end">
              {l}%
            </text>
          </g>
        ))}
        {ticks.map((t, i) => (
          <text key={i} className="bc-axis" x={chart.x(t)} y={G.h - 8} textAnchor={i === 0 ? 'start' : i === 3 ? 'end' : 'middle'}>
            {seconds > 86400 ? fmtDay(t) : fmtTime(t, false)}
          </text>
        ))}
        {chart.bands.map((b, i) => (
          <rect key={i} className="bc-band" x={b.x1} y={G.padT} width={b.x2 - b.x1} height={G.h - G.padT - G.padB} />
        ))}
        {chart.lines.map((l, i) => (
          <path key={i} className={`bc-line ${l.connection}${l.dashed ? ' dashed' : ''}`} d={l.d} />
        ))}
      </>
    );
  }, [chart, from, seconds]);

  const tableRows = useMemo(
    () =>
      chart.points.slice(-100).map((p) => (
        <tr key={p.sample.t}>
          <td>{fmtTime(p.sample.t, true)}</td>
          <td>{p.sample.level}%</td>
          <td>{STATE_TEXT[p.sample.state]}</td>
          <td>{connectionLabel(p.sample.connection).long}</td>
        </tr>
      )),
    [chart],
  );

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!chart.points.length) return;
    const box = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * G.w;
    let best = 0;
    chart.points.forEach((p, i) => {
      if (Math.abs(p.x - x) < Math.abs(chart.points[best].x - x)) best = i;
    });
    setHover((prev) => (prev === best ? prev : best));
  };

  return (
    <div>
      <div className="row" role="radiogroup" aria-label="Chart range">
        {RANGES.map((r) => (
          <button key={r.id} role="radio" aria-checked={range === r.id} className={`chip${range === r.id ? ' sel' : ''}`} onClick={() => setRange(r.id)}>
            {r.label}
          </button>
        ))}
      </div>
      <svg className="batt-chart" viewBox={`0 0 ${G.w} ${G.h}`} role="img" aria-label="Battery level history" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {staticSvg}
        {shown && <circle className="bc-dot" cx={shown.x} cy={shown.y} r={4} />}
      </svg>
      {chart.points.length === 0 ? (
        <p className="hint">No readings in this range yet. Keep the app open while you use the keyboard and the history fills in.</p>
      ) : (
        <p className="hint" aria-live="polite">
          {fmtTime(shown!.sample.t, true)} · {shown!.sample.level}% · {[connectionLabel(shown!.sample.connection).long, STATE_TEXT[shown!.sample.state], LIGHTS_TEXT[shown!.sample.lights]].filter(Boolean).join(' · ')}
        </p>
      )}
      <p className="hint bc-legend">
        <span className="bc-key receiver" /> 2.4 GHz <span className="bc-key bluetooth" /> Bluetooth <span className="bc-key usb" /> cable <span className="bc-key dashed" /> lights off <span className="bc-key band" /> charging
      </p>
      <table className="sr-only">
        <caption>Latest battery readings</caption>
        <thead>
          <tr>
            <th>Time</th>
            <th>Level</th>
            <th>State</th>
            <th>Connection</th>
          </tr>
        </thead>
        <tbody>{tableRows}</tbody>
      </table>
    </div>
  );
}
