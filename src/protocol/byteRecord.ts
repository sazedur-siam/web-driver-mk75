/**
 * Byte-level undo records shared by Game mode and Eco mode: record what changed (before/after), then put back
 * each group of bytes only if every byte in the group still holds the value we wrote.
 */
import { PER_MODE_SLOTS } from './lighting';

export interface ByteChange {
  at: number;
  before: number;
  after: number;
}

/** Profile sleep byte: 0xFF = never, else seconds / 30 (lighting.ts header). */
export const P_SLEEP = 0x11;

/** Profile bytes that a lighting/sleep mode switch (Game mode or Eco mode) may ever touch. */
export const ALLOWED_PROFILE_BYTES = new Set<number>([P_SLEEP, 0x04, 0x05, 0x06, 0x14, 0x15]);
for (let i = 0; i < PER_MODE_SLOTS * 2; i++) ALLOWED_PROFILE_BYTES.add(0x16 + i);

export const isByte = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 0xff;

export function diffBytes(before: Uint8Array, after: Uint8Array): ByteChange[] {
  const out: ByteChange[] = [];
  for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) out.push({ at: i, before: before[i], after: after[i] });
  return out;
}

/**
 * Restore named groups of byte changes (e.g. sleep timer vs lighting) into a copy of `current`.
 * A group is restored only when every byte in it still holds `after`; otherwise the whole group is left alone so we
 * never leave a half-restored effect.
 */
export function restoreByteGroups(
  current: Uint8Array,
  groups: [name: string, bytes: ByteChange[]][],
  owner: string,
): { bytes: Uint8Array; restored: number; leftAsIs: string[] } {
  const out = new Uint8Array(current);
  let restored = 0;
  const leftAsIs: string[] = [];
  for (const [name, bytes] of groups) {
    if (!bytes.length) continue;
    if (bytes.some((b) => out[b.at] !== b.after)) {
      leftAsIs.push(`The ${name} was changed after ${owner} started, so it was left as it is`);
      continue;
    }
    for (const b of bytes) out[b.at] = b.before;
    restored++;
  }
  return { bytes: out, restored, leftAsIs };
}

/** Split profile byte changes into the two independent undo groups: sleep timer and lighting. */
export function profileUndoGroups(changes: ByteChange[]): [string, ByteChange[]][] {
  return [
    ['sleep timer', changes.filter((b) => b.at === P_SLEEP)],
    ['lighting', changes.filter((b) => b.at !== P_SLEEP)],
  ];
}
