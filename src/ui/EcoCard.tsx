import { describeEcoSettings, ECO_SLEEP_OPTIONS, type EcoLights, type EcoLive } from '../protocol/eco';
import { useBatteryState } from './batteryStore';
import { ecoStore, useEco } from './ecoStore';
import { useGameModeStatus } from './gameModeStore';
import type { DeviceApi } from './useDevice';

const BACKLIGHT_CHOICES: { id: string; label: string; value: EcoLights }[] = [
  { id: 'keep', label: 'Keep current', value: { kind: 'keep' } },
  { id: 'dim-2', label: 'Dim to level 2', value: { kind: 'dim', level: 2 } },
  { id: 'dim-1', label: 'Dim to level 1', value: { kind: 'dim', level: 1 } },
  { id: 'dim-0', label: 'Dim to level 0', value: { kind: 'dim', level: 0 } },
  { id: 'off', label: 'Turn off', value: { kind: 'off' } },
];

const SIDE_CHOICES: { id: string; label: string; value: EcoLights }[] = [
  { id: 'keep', label: 'Keep current', value: { kind: 'keep' } },
  { id: 'dim-2', label: 'Dim to 3 of 5', value: { kind: 'dim', level: 2 } },
  { id: 'dim-1', label: 'Dim to 2 of 5', value: { kind: 'dim', level: 1 } },
  { id: 'dim-0', label: 'Dim to 1 of 5', value: { kind: 'dim', level: 0 } },
  { id: 'off', label: 'Turn off', value: { kind: 'off' } },
];

function lightsId(l: EcoLights): string {
  return l.kind === 'dim' ? `dim-${l.level}` : l.kind;
}

export function EcoCard({ api }: { api: DeviceApi }) {
  const eco = useEco();
  const battery = useBatteryState().current;
  const gmActive = useGameModeStatus(api).status !== 'off';
  const { settings, active } = eco;
  const busy = !!api.busy;
  const blocked = ecoStore.recoveryBlocked(api.dev);

  const restoreUnverified = () => {
    if (
      confirm(
        'Restore the saved Eco mode settings on this keyboard?\n\nThis browser cannot verify this is the same MK75. Only settings that still match what Eco mode changed will be put back.',
      )
    ) {
      void ecoStore.turnOff(api, { allowUnverified: true });
    }
  };
  const forgetRecord = () => {
    if (confirm('Forget the saved Eco mode undo record? The keyboard will not be changed.')) ecoStore.clearRecord();
  };

  const sinceTime = active ? new Date(active.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : null;
  const statusText = blocked
    ? 'Undo record saved'
    : active
      ? active.deferred
        ? `On since ${sinceTime} (${active.level}%) · waiting for Game mode to turn off`
        : `On since ${sinceTime} (triggered at ${active.level}%)`
      : eco.snoozedUntilCharge
        ? 'Snoozed until the next charge'
        : settings.enabled
          ? 'Standing by (wireless)'
          : 'Off';

  const restoreChoices: number[] = [];
  for (let v = settings.threshold + 5; v <= 95; v += 5) restoreChoices.push(v);
  if (!restoreChoices.includes(settings.restoreAbove)) restoreChoices.push(settings.restoreAbove);
  restoreChoices.sort((a, b) => a - b);

  return (
    <section className="card">
      <header className="card-h">
        <h2>Eco mode</h2>
        <span className="muted small">{statusText}</span>
      </header>
      <label className="row">
        <input type="checkbox" checked={settings.enabled} onChange={(e) => ecoStore.updateSettings({ enabled: e.target.checked })} />
        Automatically save power when battery is low
      </label>
      <dl className="shortcuts" style={{ marginTop: 8 }}>
        <div>
          <dt>Turn on at</dt>
          <dd>
            <select
              aria-label="Turn eco mode on at"
              value={settings.threshold}
              onChange={(e) => ecoStore.updateSettings({ threshold: Number(e.target.value) })}
            >
              {[10, 15, 20, 25, 30, 35, 40, 45, 50].map((v) => (
                <option key={v} value={v}>
                  {v}% or below
                </option>
              ))}
            </select>
          </dd>
        </div>
        <div>
          <dt>Restore at</dt>
          <dd>
            <select
              aria-label="Restore normal settings at"
              value={settings.restoreAbove}
              onChange={(e) => ecoStore.updateSettings({ restoreAbove: Number(e.target.value) })}
            >
              {restoreChoices.map((v) => (
                <option key={v} value={v}>
                  Charging or {v}%
                </option>
              ))}
            </select>
          </dd>
        </div>
        <div>
          <dt>Backlight</dt>
          <dd>
            <select
              aria-label="Eco backlight action"
              value={lightsId(settings.backlight)}
              onChange={(e) => {
                const found = BACKLIGHT_CHOICES.find((c) => c.id === e.target.value);
                if (found) ecoStore.updateSettings({ backlight: found.value });
              }}
            >
              {BACKLIGHT_CHOICES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </dd>
        </div>
        <div>
          <dt>Side lights</dt>
          <dd>
            <select
              aria-label="Eco side-light action"
              value={lightsId(settings.sideLights)}
              onChange={(e) => {
                const found = SIDE_CHOICES.find((c) => c.id === e.target.value);
                if (found) ecoStore.updateSettings({ sideLights: found.value });
              }}
            >
              {SIDE_CHOICES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </dd>
        </div>
        <div>
          <dt>Sleep timer</dt>
          <dd>
            <select
              aria-label="Eco sleep timer"
              value={settings.sleepCode === null ? 'keep' : String(settings.sleepCode)}
              onChange={(e) => ecoStore.updateSettings({ sleepCode: e.target.value === 'keep' ? null : Number(e.target.value) })}
            >
              <option value="keep">Keep current</option>
              {ECO_SLEEP_OPTIONS.map((o) => (
                <option key={o.code} value={o.code}>
                  {o.label}
                </option>
              ))}
            </select>
          </dd>
        </div>
        <div>
          <dt>Live effects</dt>
          <dd>
            <select
              aria-label="Eco live effects action"
              value={settings.live}
              onChange={(e) => ecoStore.updateSettings({ live: e.target.value as EcoLive })}
            >
              <option value="keep">Keep running</option>
              <option value="throttle">Slow down (~10 fps)</option>
              <option value="pause">Pause streaming</option>
            </select>
          </dd>
        </div>
      </dl>
      <p className="hint" style={{ marginTop: 8 }}>
        {describeEcoSettings(settings)}
      </p>
      <div className="actions" style={{ marginTop: 10 }}>
        {blocked ? (
          <>
            <button className="primary" disabled={busy || !api.snap} onClick={restoreUnverified}>
              Restore anyway…
            </button>
            <button disabled={busy} onClick={forgetRecord}>
              Forget saved Eco record
            </button>
          </>
        ) : active ? (
          <button disabled={busy || !api.snap} onClick={() => void ecoStore.turnOff(api)}>
            Turn off now
          </button>
        ) : (
          <button
            disabled={busy || !api.snap}
            onClick={() => void ecoStore.turnOn(api, battery?.level ?? settings.threshold, { manual: true, gameModeOn: gmActive })}
          >
            Try it now
          </button>
        )}
      </div>
      {blocked && (
        <p className="banner busy" style={{ marginTop: 10 }}>
          This connection can’t verify which keyboard the saved Eco mode record belongs to. Restore anyway to put back
          settings that still match what Eco mode changed, or forget the record without changing the keyboard.
        </p>
      )}
      {eco.lastNotes && eco.lastNotes.length > 0 && (
        <ul className="muted small" style={{ margin: '8px 0 0', paddingLeft: 18 }}>
          {eco.lastNotes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
