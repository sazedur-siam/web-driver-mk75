/**
 * The Game mode section: the user's setups (pick, add from a template, copy, rename, delete) and the editor for the
 * selected one: key rules, lighting and sleep. The header toggle (GameModeToggle.tsx) turns the selected setup on.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { MK75_KEYS } from '../device/mk75Layout';
import {
  describeCode,
  describeSetup,
  GAME_EFFECTS,
  GAME_TEMPLATES,
  gameModeStatus,
  isGameCode,
  isGameKey,
  keyName,
  MAX_SETUPS,
  WASD_LIGHTING,
  zoneColours,
  type GameLighting,
  type GameSetup,
  type LightZone,
} from '../protocol/gameMode';
import { actionFromKeyboardEvent, CONSUMER_KEYS, encodeAction, HID_KEYS, HID_MODIFIERS, type KeyAction } from '../protocol/keycodes';
import { fromHex, hex, LED_MODES, LEVELS, parseRgbTable, type RGB } from '../protocol/lighting';
import { gameModeStore, turnGameModeOff, turnGameModeOn, useGameModeStatus } from './gameModeStore';
import { Keyboard } from './Keyboard';
import type { DeviceApi } from './useDevice';

const MAX_ZONES = 16;
const QUICK_KEYS = ['LWin', 'CapsLock', 'LAlt', 'Tab', 'Esc'].map((l) => MK75_KEYS.find((k) => k.label === l)!.index).filter(isGameKey);

export function GameModeTab({ api }: { api: DeviceApi }) {
  const { status, setups, setup, active, activeName, lastResult, pending, blocked } = useGameModeStatus(api);
  const on = status !== 'off';
  const locked = on || !!api.busy;
  const blockedMatch = blocked && active ? gameModeStatus(active, api.snap?.matrix, api.snap?.profile) : 'off';
  const update = (patch: Partial<GameSetup>) => gameModeStore.update({ ...setup, ...patch });
  const turnOffUnverified = () => {
    if (!active) return;
    const extra = active.perKeyWritten
      ? "\n\nThis setup also changed Self-define key colours, which can't be read back and may overwrite this keyboard's Self-define colours from this browser's Per-key RGB editor."
      : '';
    if (
      confirm(
        `Turn game mode off on this keyboard?\n\nThis browser cannot verify this is the same MK75. Only settings that still match what game mode changed will be put back.${extra}`,
      )
    ) {
      void turnGameModeOff(api, { allowUnverified: true });
    }
  };
  const forgetRecord = () => {
    if (confirm('Forget the saved game mode undo record? The keyboard will not be changed. Game mode can then be turned on again here.')) gameModeStore.clearRecord();
  };

  return (
    <div className="stack">
      <section className="card">
        <header className="card-h">
          <h2>Game mode</h2>
          <span className={`pill${on ? ' ok' : ''}`}>
            {blocked ? 'Undo record saved' : on
              ? `On${activeName ? `: ${activeName}` : ''} since ${new Date(active!.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
              : 'Off'}
          </span>
        </header>
        <p className="muted small">
          Make a setup for each kind of game: which keys to turn off or swap, what the lighting does and whether the
          keyboard may sleep. One click turns the selected setup on (here or with <b>Game mode</b> at the top), and a second
          click puts back exactly what it changed. Anything you change in between is left as you set it.
        </p>
        <div className="gm-setups" role="radiogroup" aria-label="Game mode setups">
          {setups.map((s) => (
            <button
              key={s.id}
              role="radio"
              aria-checked={s.id === setup.id}
              className={`gm-setup${s.id === setup.id ? ' on' : ''}`}
              disabled={locked}
              onClick={() => gameModeStore.select(s.id)}
            >
              <b>{s.name || 'Untitled'}</b>
              <span className="muted small">{describeSetup(s)}</span>
            </button>
          ))}
        </div>
        <div className="row">
          {blocked ? (
            <>
              <button className={blockedMatch !== 'off' ? 'primary' : ''} disabled={!!api.busy || !api.snap} onClick={turnOffUnverified}>
                Turn game mode off anyway…
              </button>
              <button className={blockedMatch === 'off' ? 'primary' : ''} disabled={!!api.busy} onClick={forgetRecord}>
                Forget saved undo record
              </button>
            </>
          ) : (
            <>
              <button className="primary" disabled={!!api.busy || !api.snap} onClick={() => void (on ? turnGameModeOff(api) : turnGameModeOn(api))}>
                {on ? 'Turn game mode off' : `Turn on "${setup.name || 'Untitled'}"`}
              </button>
              {pending && <button disabled={!!api.busy || !api.snap} onClick={() => void turnGameModeOn(api)}>Retry turning on</button>}
            </>
          )}
          <select
            value=""
            disabled={locked || setups.length >= MAX_SETUPS}
            onChange={(e) => {
              const v = e.target.value;
              if (v === 'copy') gameModeStore.add(setup);
              else if (v) gameModeStore.add(GAME_TEMPLATES[Number(v)]);
            }}
            aria-label="New setup"
            className="gm-new"
            title={setups.length >= MAX_SETUPS ? `At most ${MAX_SETUPS} setups` : undefined}
          >
            <option value="">+ New setup…</option>
            {GAME_TEMPLATES.map((t, i) => (
              <option key={t.name} value={i}>
                {t.name}: {t.hint}
              </option>
            ))}
            <option value="copy">Copy of "{setup.name || 'Untitled'}"</option>
          </select>
        </div>
        {blocked && (
          <p className="banner busy">
            {blockedMatch !== 'off'
              ? 'This browser can’t be sure this is the same keyboard, though the saved Game mode changes match what’s on it. Turn it off to restore the saved settings, or forget the record.'
              : 'This browser can’t verify this keyboard, and the saved Game mode changes don’t appear to be on it. Forget the record unless you know it belongs to this keyboard.'}
          </p>
        )}
        {pending && !blocked && <p className="banner busy">Game mode was interrupted. Retry turning it on or turn it off to restore the saved settings.</p>}
        {status === 'partial' && !pending && !blocked && <p className="banner busy">Some of game mode's changes were already undone on the keyboard. Turning it off restores the rest.</p>}
        {lastResult && lastResult.length > 0 && (
          <ul className="small">
            {lastResult.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        )}
      </section>

      {on && !pending && <p className="banner busy">Game mode is on. Turn it off to edit or switch setups.</p>}
      <fieldset className="gm-edit" disabled={locked}>
        <section className="card">
          <header className="card-h">
            <h2>Setup</h2>
            <button
              disabled={setups.length <= 1}
              title={setups.length <= 1 ? 'Keep at least one setup' : undefined}
              onClick={() => confirm(`Delete the setup "${setup.name || 'Untitled'}"?`) && gameModeStore.remove(setup.id)}
            >
              Delete setup
            </button>
          </header>
          <div className="row">
            <label className="field gm-name">
              <span className="field-l">Name</span>
              <input className="text-input" value={setup.name} maxLength={40} onChange={(e) => update({ name: e.target.value })} placeholder="e.g. Valorant" />
            </label>
            <label className="chk">
              <input type="checkbox" checked={setup.neverSleep} onChange={(e) => update({ neverSleep: e.target.checked })} /> Never sleep while gaming
            </label>
          </div>
          <p className="hint">Never sleep keeps a 2.4 GHz or Bluetooth keyboard awake through quiet moments; the old sleep timer comes back when game mode goes off.</p>
        </section>

        <KeysCard key={`k-${setup.id}`} setup={setup} update={update} locked={locked} />
        <LightingCard key={`l-${setup.id}`} api={api} setup={setup} update={update} locked={locked} />
      </fieldset>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------

interface CardProps {
  setup: GameSetup;
  update: (patch: Partial<GameSetup>) => void;
  locked: boolean;
}

function KeysCard({ setup, update, locked }: CardProps) {
  const [sel, setSel] = useState<number | null>(null);
  const [capture, setCapture] = useState(false);
  const rules = useMemo(() => new Map(setup.keys.map((k) => [k.index, k.code])), [setup.keys]);
  const setRule = (index: number, code: number | null) => {
    const rest = setup.keys.filter((k) => k.index !== index);
    update({ keys: code === null ? rest : [...rest, { index, code }] });
  };

  // "Press the new key" (same handling as the Key mapping tab): modifiers held with a main key form a combination;
  // a modifier pressed and released alone becomes the new key by itself.
  const captureRef = useRef<(a: KeyAction) => void>(() => {});
  captureRef.current = (a) => {
    const code = encodeAction(a);
    if (sel !== null && isGameCode(code)) setRule(sel, code);
  };
  useEffect(() => {
    if (!capture) return;
    let done = false;
    const isMod = (code: string) => HID_MODIFIERS.some((m) => m.code === code);
    const finish = (a: KeyAction | null) => {
      done = true;
      if (a) captureRef.current(a);
      setCapture(false);
    };
    const onDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (done || isMod(e.code)) return;
      finish(actionFromKeyboardEvent(e));
    };
    const onUp = (e: KeyboardEvent) => {
      if (done || !isMod(e.code)) return;
      e.preventDefault();
      finish(actionFromKeyboardEvent({ code: e.code, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false }));
    };
    window.addEventListener('keydown', onDown, true);
    window.addEventListener('keyup', onUp, true);
    return () => {
      window.removeEventListener('keydown', onDown, true);
      window.removeEventListener('keyup', onUp, true);
    };
  }, [capture]);

  const selCode = sel === null ? undefined : rules.get(sel);
  const ruleList = [...setup.keys].sort((a, b) => a.index - b.index);

  return (
    <section className="card">
      <header className="card-h">
        <h2>Keys while gaming</h2>
        <span className="muted small">
          {setup.keys.length} rule{setup.keys.length === 1 ? '' : 's'}
        </span>
      </header>
      <p className="muted small">
        Click a key, then turn it off or give it another job. Red keys are off, gold keys are swapped. Only the base layer
        changes; Fn combinations keep working.
      </p>
      <Keyboard
        selected={sel === null ? new Set() : new Set([sel])}
        onSelect={(s) => {
          if (locked) return;
          setSel([...s][0] ?? null);
          setCapture(false);
        }}
        fill={(k) => (rules.has(k.index) ? (rules.get(k.index) === 0 ? 'var(--gm-off)' : 'var(--gm-swap)') : undefined)}
        sublabel={(k) => (rules.has(k.index) ? describeCode(rules.get(k.index)!) : undefined)}
      />
      <div className="field">
        <span className="field-l">Quick toggles</span>
        <div className="chips">
          {QUICK_KEYS.map((i) => (
            <button key={i} className={`chip${rules.get(i) === 0 ? ' on' : ''}`} aria-pressed={rules.get(i) === 0} onClick={() => setRule(i, rules.get(i) === 0 ? null : 0)}>
              {keyName(i)} off
            </button>
          ))}
        </div>
      </div>

      {sel !== null && (
        <div className="gm-key">
          <h3>
            {keyName(sel)} <span className="muted">→ {selCode === undefined ? 'unchanged' : describeCode(selCode)}</span>
          </h3>
          {!isGameKey(sel) ? (
            <p className="hint">Fn is handled by the firmware, so game mode leaves it alone.</p>
          ) : (
            <>
              <div className="row">
                <button className={selCode === 0 ? 'primary' : ''} onClick={() => setRule(sel, 0)}>
                  Turn off while gaming
                </button>
                <button className={capture ? 'capture on' : 'capture'} onClick={() => setCapture(!capture)}>
                  {capture ? 'Listening… press the new key or combination' : 'Swap: press the new key'}
                </button>
                <button disabled={selCode === undefined} onClick={() => setRule(sel, null)}>
                  Leave unchanged
                </button>
              </div>
              <div className="row">
                <select
                  value=""
                  onChange={(e) => {
                    const v = e.target.value;
                    if (!v) return;
                    setRule(sel, v.startsWith('m') ? encodeAction({ kind: 'modifier', usage: Number(v.slice(1)) }) : encodeAction({ kind: 'key', usage: Number(v), mods: 0 }));
                  }}
                  aria-label="Swap to key"
                >
                  <option value="">Swap to key…</option>
                  {HID_KEYS.map((k) => (
                    <option key={k.code} value={k.usage}>
                      {k.label}
                    </option>
                  ))}
                  {HID_MODIFIERS.map((k) => (
                    <option key={k.code} value={`m${k.usage}`}>
                      {k.label}
                    </option>
                  ))}
                </select>
                <select
                  value=""
                  onChange={(e) => e.target.value && setRule(sel, encodeAction({ kind: 'consumer', usage: Number(e.target.value) }))}
                  aria-label="Swap to media key"
                >
                  <option value="">Swap to media key…</option>
                  {CONSUMER_KEYS.map((c) => (
                    <option key={c.usage} value={c.usage}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <p className="hint">Mouse buttons and macros stay on the Key mapping tab, which saves them permanently.</p>
            </>
          )}
        </div>
      )}

      {ruleList.length > 0 && (
        <ul className="gm-rules">
          {ruleList.map((r) => (
            <li key={r.index}>
              <button className="link" onClick={() => !locked && setSel(r.index)}>
                {keyName(r.index)}
              </button>
              <span className={r.code === 0 ? 'gm-tag off' : 'gm-tag swap'}>{r.code === 0 ? 'off' : `→ ${describeCode(r.code)}`}</span>
              <button className="x-btn" aria-label={`Remove the rule for ${keyName(r.index)}`} onClick={() => setRule(r.index, null)}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------

type Zones = Extract<GameLighting, { kind: 'zones' }>;
type Effect = Extract<GameLighting, { kind: 'effect' }>;
const FIRST_EFFECT: Effect = { kind: 'effect', mode: GAME_EFFECTS[0].index, brightness: 4, speed: 2, colorful: false, colorIndex: 0 };

function LightingCard({ api, setup, update, locked }: CardProps & { api: DeviceApi }) {
  const l = setup.lighting;
  // Switching between options keeps what each one held, so trying "Effect" doesn't lose the colour groups.
  const memo = useRef<Partial<Record<GameLighting['kind'], GameLighting>>>({ [l.kind]: l });
  memo.current[l.kind] = l;
  const pick = (kind: GameLighting['kind']) =>
    update({ lighting: memo.current[kind] ?? (kind === 'keep' ? { kind } : kind === 'zones' ? structuredClone(WASD_LIGHTING) : FIRST_EFFECT) });

  return (
    <section className="card">
      <header className="card-h">
        <h2>Lighting while gaming</h2>
      </header>
      <div className="levels gm-kinds" role="radiogroup" aria-label="Lighting">
        {(
          [
            ['keep', 'Keep current'],
            ['zones', 'Key colours'],
            ['effect', 'Built-in effect'],
          ] as const
        ).map(([kind, name]) => (
          <button key={kind} role="radio" aria-checked={l.kind === kind} className={l.kind === kind ? 'on' : ''} onClick={() => pick(kind)}>
            {name}
          </button>
        ))}
      </div>
      {l.kind === 'keep' && <p className="hint">The lighting stays as it is.</p>}
      {l.kind === 'zones' && <ZonesEditor l={l} set={(z) => update({ lighting: z })} locked={locked} />}
      {l.kind === 'effect' && <EffectEditor api={api} l={l} set={(e) => update({ lighting: e })} />}
    </section>
  );
}

function ZonesEditor({ l, set, locked }: { l: Zones; set: (l: Zones) => void; locked: boolean }) {
  const [zi, setZi] = useState(0);
  const z = l.zones[Math.min(zi, l.zones.length - 1)] as LightZone | undefined;
  const colours = useMemo(() => zoneColours(l), [l]);
  const setZone = (i: number, patch: Partial<LightZone>) => set({ ...l, zones: l.zones.map((o, j) => (j === i ? { ...o, ...patch } : o)) });

  // Click toggles a key in the selected group; dragging across keys adds them all. A key belongs to one group.
  const onSelect = (next: Set<number>) => {
    if (locked || !z) return;
    const i = l.zones.indexOf(z);
    const mine = new Set(z.keys);
    let keys: Set<number>;
    if (next.size === 1) {
      const [k] = next;
      keys = new Set(mine);
      if (keys.has(k)) keys.delete(k);
      else keys.add(k);
    } else if ([...next].every((k) => mine.has(k))) keys = next;
    else keys = new Set([...mine, ...next]);
    set({ ...l, zones: l.zones.map((o, j) => (j === i ? { ...o, keys: [...keys] } : { ...o, keys: o.keys.filter((k) => !keys.has(k)) })) });
  };

  return (
    <>
      <p className="hint">
        Pick a colour group, then click keys to add or remove them (drag to add several). This replaces the keyboard's
        Self-define colours while gaming; turning game mode off brings yours back from the Per-key RGB editor.
      </p>
      <div className="gm-zones">
        {l.zones.map((o, i) => (
          <div key={i} className={`gm-zone${z === o ? ' on' : ''}`}>
            <label className="gm-zone-pick">
              <input type="radio" name="gm-zone" checked={z === o} onChange={() => setZi(i)} />
              <span className="gm-dot" style={{ background: hex(o.color) }} />
              Group {i + 1} <span className="muted small">· {o.keys.length} key{o.keys.length === 1 ? '' : 's'}</span>
            </label>
            <input type="color" value={hex(o.color)} onChange={(e) => setZone(i, { color: fromHex(e.target.value) })} aria-label={`Colour of group ${i + 1}`} />
            <button className="x-btn" aria-label={`Remove group ${i + 1}`} onClick={() => set({ ...l, zones: l.zones.filter((_, j) => j !== i) })}>
              ×
            </button>
          </div>
        ))}
        <div className="gm-zone">
          <span className="gm-zone-pick">
            <span className="gm-dot" style={{ background: hex(l.rest) }} />
            Every other key
          </span>
          <input type="color" value={hex(l.rest)} onChange={(e) => set({ ...l, rest: fromHex(e.target.value) })} aria-label="Colour of every other key" />
        </div>
      </div>
      <div className="row">
        <button
          disabled={l.zones.length >= MAX_ZONES}
          onClick={() => {
            set({ ...l, zones: [...l.zones, { color: [0, 200, 255] as RGB, keys: [] }] });
            setZi(l.zones.length);
          }}
        >
          + Add colour group
        </button>
        <button onClick={() => set(structuredClone(WASD_LIGHTING) as Zones)}>Reset to WASD</button>
        <button onClick={() => set({ ...l, zones: l.zones.map((o) => ({ ...o, keys: [] })) })}>Clear all keys</button>
      </div>
      <Keyboard multi selected={new Set(z?.keys ?? [])} onSelect={onSelect} fill={(k) => hex(colours.get(k.index) ?? l.rest)} />
    </>
  );
}

function EffectEditor({ api, l, set }: { api: DeviceApi; l: Effect; set: (l: Effect) => void }) {
  const mode = LED_MODES[l.mode];
  const pal = useMemo(() => (api.snap ? parseRgbTable(api.snap.rgbTable) : null), [api.snap]);
  const paletteIndex = !!api.dev?.caps.paletteIndex;
  return (
    <>
      <div className="modes">
        {GAME_EFFECTS.map((m) => (
          <button key={m.index} className={`mode${m.index === l.mode ? ' on' : ''}`} aria-pressed={m.index === l.mode} onClick={() => set({ ...l, mode: m.index })}>
            {m.hw === 0 ? 'Off (lights out)' : m.name}
          </button>
        ))}
      </div>
      {mode.brightness && <Level label="Brightness" value={l.brightness} onChange={(v) => set({ ...l, brightness: v })} />}
      {mode.speed && <Level label="Speed" value={l.speed} onChange={(v) => set({ ...l, speed: v })} />}
      {(mode.color || mode.random) && (
        <div className="field">
          <span className="field-l">Colour</span>
          <div className="swatches">
            {mode.color &&
              pal?.[mode.index].slice(0, paletteIndex ? undefined : 1).map((c, k) => (
                <label key={k} className={`swatch${!l.colorful && l.colorIndex === k ? ' on' : ''}`} title={`Palette colour ${k + 1}`}>
                  <input
                    type="radio"
                    name="gm-pal"
                    checked={!l.colorful && l.colorIndex === k}
                    onChange={() => set({ ...l, colorful: false, colorIndex: k })}
                    aria-label={`Palette colour ${k + 1}`}
                  />
                  <span style={{ background: hex(c) }} />
                </label>
              ))}
            {mode.random && (
              <button className={`swatch rainbow${l.colorful ? ' on' : ''}`} aria-pressed={l.colorful} onClick={() => set({ ...l, colorful: true })}>
                Colourful
              </button>
            )}
          </div>
          <p className="hint">The colours are the keyboard's palette; change them on the Lighting tab.</p>
        </div>
      )}
    </>
  );
}

function Level({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <div className="field">
      <span className="field-l">
        {label} <b>{value}</b>
      </span>
      <div className="levels" role="radiogroup" aria-label={label}>
        {Array.from({ length: LEVELS }, (_, i) => (
          <button key={i} role="radio" aria-checked={value === i} className={value === i ? 'on' : ''} onClick={() => onChange(i)}>
            {i}
          </button>
        ))}
      </div>
    </div>
  );
}
