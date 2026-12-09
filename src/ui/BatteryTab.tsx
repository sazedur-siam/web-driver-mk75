import { useMemo, useState } from 'react';
import {
  calendarHoursLeft,
  chargeSecondsLeft,
  currentCycle,
  drainFor,
  drainTable,
  formatAgo,
  formatDuration,
  hoursLeft,
  MIN_DRAIN_DROP,
  MIN_DRAIN_HOURS,
  summary,
  toCsv,
  type Drain,
  type Lights,
} from '../protocol/batteryStats';
import { connectionLabel, type Connection } from '../protocol/device';
import { lightsOf } from '../protocol/lightsState';
import { BatteryChart } from './BatteryChart';
import { BatteryIcon } from './BatteryIcon';
import { batteryStore, useBatteryState } from './batteryStore';
import { EcoCard } from './EcoCard';
import type { DeviceApi } from './useDevice';
import { useNow } from './useNow';

const LIGHT_NAMES: Record<Lights, string> = { on: 'Lights on', off: 'Lights off', live: 'Live effect' };
const CONN_ORDER: Connection[] = ['receiver', 'bluetooth', 'wireless'];

function drainText(d: Drain | null) {
  if (!d) return <span className="muted">not enough data yet</span>;
  return (
    <span title={`${d.hours.toFixed(1)} h observed, ${d.drop.toFixed(0)} % used`}>
      {d.perHour.toFixed(1)} %/h · ≈ {Math.round(d.fullHours)} h
    </span>
  );
}

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function BatteryTab({ api }: { api: DeviceApi }) {
  const { dev, snap } = api;
  const st = useBatteryState();
  const nowMs = useNow();
  const [notify, setNotify] = useState(() => ('Notification' in window ? Notification.permission : 'denied'));
  const { log, current } = st;
  const samples = log.samples;
  const table = useMemo(() => drainTable(samples), [samples]);
  const sum = useMemo(() => summary(log), [log]);
  const cycle = useMemo(() => currentCycle(samples), [samples]);
  const chargeLeft = useMemo(() => (current?.state === 'charging' ? chargeSecondsLeft(samples) : null), [samples, current?.state]);
  if (!dev) return null;

  if (!dev.caps.battery) {
    return (
      <section className="card">
        <h2>Battery</h2>
        <p className="muted">
          {dev.kind === 'wireless'
            ? "This receiver type doesn't report the battery level. Press Fn + B on the keyboard to see it."
            : "This connection can't read the battery level."}
        </p>
      </section>
    );
  }

  const connection = dev.connection;
  const lights = lightsOf(snap?.profile, st.live);
  const rate = drainFor(table, connection, lights);
  const inUse = current?.state === 'battery' ? formatDuration(hoursLeft(current.level, rate)) : null;
  const calendar = current?.state === 'battery' ? formatDuration(calendarHoursLeft(cycle, current.level, nowMs / 1000)) : null;
  const ageSeconds = st.readAt ? Math.max(0, Math.round((nowMs - st.readAt) / 1000)) : null;
  const rows = CONN_ORDER.filter((c) => table.cells.some((x) => x.connection === c));

  return (
    <div className="panel-grid">
      <div className="stack">
        <section className="card">
          <header className="card-h">
            <h2>Battery</h2>
            <button className="small" disabled={st.reading || !!api.busy} onClick={() => void batteryStore.refresh(dev)} title="Read the battery now">
              {st.reading ? 'Reading…' : '↻ Refresh'}
            </button>
          </header>
          {current ? (
            <>
              <p>
                <BatteryIcon battery={current} size={2} />
              </p>
              <dl className="shortcuts">
                <div>
                  <dt>State</dt>
                  <dd>
                    {current.state === 'charged' ? 'Fully charged. You can unplug the cable.' : current.charging ? 'Charging (the keys stay dark until it is unplugged)' : current.state === 'battery' ? 'On battery' : 'Unknown state'}
                  </dd>
                </div>
                <div>
                  <dt>Connection</dt>
                  <dd>{connectionLabel(connection).long}</dd>
                </div>
                {current.state === 'battery' && (
                  <>
                    <div>
                      <dt>Time left in use</dt>
                      <dd>
                        {inUse ? `${inUse} (${connectionLabel(connection).short}, ${LIGHT_NAMES[lights].toLowerCase()})` : `still learning: needs about ${MIN_DRAIN_HOURS} h of use and ${MIN_DRAIN_DROP} % of battery`}
                      </dd>
                    </div>
                    <div>
                      <dt>At your pace</dt>
                      <dd>{calendar ?? 'needs about 12 h on battery first'}</dd>
                    </div>
                  </>
                )}
                {current.state === 'charging' && (
                  <div>
                    <dt>Time to full</dt>
                    <dd>{chargeLeft !== null ? formatDuration(chargeLeft / 3600) : 'estimating… (needs about 10 minutes of charging)'}</dd>
                  </div>
                )}
                <div>
                  <dt>Updated</dt>
                  <dd>{ageSeconds === null ? '' : formatAgo(ageSeconds)}</dd>
                </div>
              </dl>
            </>
          ) : (
            <p className="muted">{st.reading ? 'Reading the battery…' : 'No reading yet.'}</p>
          )}
          {st.error === 'asleep' && <p className="hint warn">The keyboard didn't answer. It may be asleep: press a key on it, then Refresh.</p>}
          {st.error === 'failed' && <p className="hint warn">The battery couldn't be read just now. The last value is shown.</p>}
          {dev.simulated && <p className="hint">Simulator: its readings are not saved to the history.</p>}
        </section>

        <section className="card">
          <h2>History</h2>
          <BatteryChart samples={samples} nowMs={nowMs} />
          <p className="hint">Only time with this page open and the keyboard connected is recorded. Two keyboards used in the same browser share one history.</p>
        </section>
      </div>

      <div className="stack">
        <section className="card">
          <h2>Drain by connection</h2>
          {rows.length === 0 ? (
            <p className="muted small">Not enough data yet. Use the keyboard on battery for a few hours with this page open; each connection and lighting setting gets its own rate.</p>
          ) : (
            <table className="probe-table">
              <thead>
                <tr>
                  <th />
                  {(['on', 'off', 'live'] as Lights[]).map((l) => (
                    <th key={l}>{LIGHT_NAMES[l]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c}>
                    <th>{connectionLabel(c).long}</th>
                    {(['on', 'off', 'live'] as Lights[]).map((l) => {
                      const cell = table.cells.find((x) => x.connection === c && x.lights === l);
                      return <td key={l}>{cell ? drainText(cell.drain) : <span className="muted">–</span>}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="hint">Percent per hour of use, and about how many hours a full battery lasts at that rate. Time on the cable and time nobody watched don't count.</p>
        </section>

        <section className="card">
          <h2>Charging and cycles</h2>
          <dl className="shortcuts">
            <div>
              <dt>Last full charge</dt>
              <dd>{sum.lastFull ? formatAgo(nowMs / 1000 - sum.lastFull) : 'not seen yet'}</dd>
            </div>
            <div>
              <dt>Last charge</dt>
              <dd>
                {sum.lastCharge
                  ? `${sum.lastCharge.startLevel}% → ${sum.lastCharge.endLevel}% in ${formatDuration((sum.lastCharge.end - sum.lastCharge.start) / 3600) ?? 'a moment'}`.replace('about ', '')
                  : 'none recorded'}
              </dd>
            </div>
            <div>
              <dt>Typical 80 → 100 %</dt>
              <dd>{sum.typicalTail ? (formatDuration(sum.typicalTail / 3600) ?? '') : 'not enough charges yet'}</dd>
            </div>
            <div>
              <dt>Use on the last charge</dt>
              <dd>{sum.lastCycleHours !== null ? `${sum.lastCycleHours.toFixed(1)} h observed between the last two full charges` : 'needs two full charges'}</dd>
            </div>
            <div>
              <dt>Charge put in</dt>
              <dd>
                {sum.equivalentCycles.toFixed(1)} full cycles · {log.lifetime.fullCharges} full {log.lifetime.fullCharges === 1 ? 'charge' : 'charges'}
              </dd>
            </div>
          </dl>
          <p className="hint">Hours of use only count time this page was open. For wear, compare the drain table over several weeks rather than any single number.</p>
        </section>

        <EcoCard api={api} />

        <section className="card">
          <h2>Notifications and data</h2>
          <div className="stack" style={{ gap: 8 }}>
            <label className="row">
              <input type="checkbox" checked={st.notify.low} onChange={(e) => batteryStore.setNotify({ low: e.target.checked })} /> Battery low (below 20 % and 10 %)
            </label>
            <label className="row">
              <input type="checkbox" checked={st.notify.full} onChange={(e) => batteryStore.setNotify({ full: e.target.checked })} /> Fully charged (you can unplug the cable)
            </label>
            {notify === 'default' && (
              <div className="row">
                <button className="small" onClick={() => void Notification.requestPermission().then(setNotify)}>
                  Allow notifications
                </button>
                <span className="hint">The browser asks once.</span>
              </div>
            )}
            {notify === 'denied' && <p className="hint warn">Notifications are blocked for this site in the browser settings.</p>}
          </div>
          <div className="actions" style={{ marginTop: 10 }}>
            <button disabled={!samples.length} onClick={() => download('mk75-battery-history.csv', toCsv(samples), 'text/csv')}>
              Export CSV
            </button>
            <button
              disabled={!samples.length}
              onClick={() => {
                if (window.confirm('Delete the battery history stored in this browser?')) batteryStore.clearHistory();
              }}
            >
              Clear history
            </button>
          </div>
          <p className="hint">{samples.length} readings stored in this browser, kept for up to 120 days. They are included in backups.</p>
        </section>
      </div>
    </div>
  );
}
