import { describe, expect, it } from 'vitest';
import { diffBytes, P_SLEEP, profileUndoGroups, restoreByteGroups } from './byteRecord';

describe('byteRecord', () => {
  it('diffs changed bytes and restores each group independently', () => {
    const a = Uint8Array.of(1, 2, 3, 4);
    const b = Uint8Array.of(1, 9, 3, 8);
    const diff = diffBytes(a, b);
    expect(diff).toEqual([
      { at: 1, before: 2, after: 9 },
      { at: 3, before: 4, after: 8 },
    ]);

    const res = restoreByteGroups(b, [['first', [diff[0]]], ['second', [diff[1]]]], 'eco mode');
    expect([...res.bytes]).toEqual([1, 2, 3, 4]);
    expect(res.restored).toBe(2);
    expect(res.leftAsIs).toEqual([]);
  });

  it('leaves a group alone if any byte in it changed since, while still restoring other groups', () => {
    const before = new Uint8Array(0x20);
    before[P_SLEEP] = 20;
    before[0x05] = 1;
    before[0x17] = 4;
    const after = new Uint8Array(before);
    after[P_SLEEP] = 4;
    after[0x05] = 0;
    after[0x17] = 1;
    const changes = diffBytes(before, after);

    const touched = new Uint8Array(after);
    touched[0x17] = 3; // user changed brightness afterwards
    const res = restoreByteGroups(touched, profileUndoGroups(changes), 'eco mode');
    expect(res.bytes[P_SLEEP]).toBe(20); // sleep restored
    expect(res.bytes[0x05]).toBe(0); // lighting group left untouched as a whole
    expect(res.bytes[0x17]).toBe(3);
    expect(res.restored).toBe(1);
    expect(res.leftAsIs).toEqual(['The lighting was changed after eco mode started, so it was left as it is']);
  });
});
