import { describe, expect, it } from 'vitest';
import { createRunQueue } from './useDevice';

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('createRunQueue', () => {
  it('sets busy synchronously and clears it when done', async () => {
    const busy: (string | null)[] = [];
    const run = createRunQueue((l) => busy.push(l));
    const gate = deferred<number>();
    const p = run('Saving', () => gate.promise);
    expect(busy[0]).toBe('Saving');
    gate.resolve(42);
    expect(await p).toBe(42);
    expect(busy.at(-1)).toBeNull();
  });

  it('serialises overlapping runs and keeps busy set until all finish', async () => {
    const events: string[] = [];
    const busy: (string | null)[] = [];
    const run = createRunQueue((l) => busy.push(l));

    const g1 = deferred<void>();
    const g2 = deferred<void>();

    const p1 = run('First', async () => {
      events.push('start 1');
      await g1.promise;
      events.push('end 1');
      return 1;
    });
    const p2 = run('Second', async () => {
      events.push('start 2');
      await g2.promise;
      events.push('end 2');
      return 2;
    });

    await Promise.resolve();
    expect(events).toEqual(['start 1']);
    expect(busy.at(-1)).toBe('First');

    g1.resolve();
    expect(await p1).toBe(1);
    await Promise.resolve();
    // Busy must NOT have been cleared between p1 and p2
    expect(busy).not.toContain(null);
    expect(events).toEqual(['start 1', 'end 1', 'start 2']);
    expect(busy.at(-1)).toBe('Second');

    g2.resolve();
    expect(await p2).toBe(2);
    expect(events).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
    expect(busy.at(-1)).toBeNull();
  });

  it('continues running queued actions after an earlier error and still clears busy', async () => {
    const busy: (string | null)[] = [];
    const run = createRunQueue((l) => busy.push(l));

    const p1 = run('Fails', async () => {
      throw new Error('boom');
    });
    const p2 = run('Recovers', async () => 'ok');

    await expect(p1).rejects.toThrow('boom');
    expect(await p2).toBe('ok');
    expect(busy.at(-1)).toBeNull();
  });
});
