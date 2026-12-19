/** Game mode's header toggle (in the app shell; setups are edited on the Game mode page, GameModeTab.tsx). */
import { useEffect } from 'react';
import { describeSetup } from '../protocol/gameMode';
import { gameModeStore, turnGameModeOff, turnGameModeOn, useGameModeStatus } from './gameModeStore';
import type { DeviceApi } from './useDevice';

export function GameModeToggle({ api, onSetup }: { api: DeviceApi; onSetup: () => void }) {
  const { status, setup, active, activeName, blocked } = useGameModeStatus(api);
  const on = status !== 'off';
  // A verified record none of whose changes are on the keyboard any more (restored elsewhere, a backup, another
  // browser's edits) is stale: forget it once the keyboard has been read. An unverifiable record (foreign
  // reconnect, reload, legacy record without a binding) is never auto-cleared or written: it is preserved
  // until the user forgets it explicitly on the Game mode page or imports a backup.
  useEffect(() => {
    if (active && !blocked && api.snap && status === 'off' && !api.busy) gameModeStore.clearRecord();
  }, [active, blocked, api.snap, status, api.busy]);
  const name = on ? (activeName ?? setup.name) : setup.name;
  return (
    <span className="split">
      <button
        className={on ? 'primary' : ''}
        aria-pressed={on}
        disabled={!!api.busy || (!blocked && !api.snap)}
        onClick={() => (blocked ? onSetup() : void (on ? turnGameModeOff(api) : turnGameModeOn(api)))}
        title={blocked ? 'Saved game mode undo record needs review — click to open Game mode' : on ? `Game mode is on (${name}). Click to put everything back.` : `Turn on game mode "${name}": ${describeSetup(setup)}`}
      >
        {blocked ? 'Undo saved' : `Game mode${on ? ' on' : ''}`}
      </button>
      <button className={on ? 'primary' : ''} onClick={onSetup} title="Game mode setups" aria-label="Game mode setups">
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
        </svg>
      </button>
    </span>
  );
}
