/** Shown on the Profiles tab while game mode is on (setups live on the Game mode page, GameModeTab.tsx). */
import { useGameModeStatus } from './gameModeStore';
import type { DeviceApi } from './useDevice';

export function GameModeProfilesNote({ api }: { api: DeviceApi }) {
  const { status, blocked } = useGameModeStatus(api);
  if (blocked) {
    return (
      <p className="banner busy">
        A saved Game Mode undo record can’t be verified for this connection. Check your keyboard settings before
        using <b>Update from keyboard</b>.
      </p>
    );
  }
  if (status === 'off') return null;
  return (
    <p className="banner busy">
      Game mode is on. <b>Update from keyboard</b> would save its changes into the profile; turn it off first to save your
      normal setup.
    </p>
  );
}
