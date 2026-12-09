import { describe, expect, it } from 'vitest';
import type { BatteryState, Connection } from '../protocol/device';
import type { Lights, Sample } from '../protocol/batteryStats';
import { buildChart } from './chartGeometry';

const g = { w: 600, h: 200, padL: 40, padR: 10, padT: 10, padB: 20 };
const T0 = 1_700_000_000;
const s = (t: number, level: number, state: BatteryState = 'battery', connection: Connection = 'receiver', lights: Lights = 'on'): Sample => ({ t, level, state, connection, lights });

describe('battery chart geometry', () => {
  it('maps time and level into the plot area', () => {
    const c = buildChart([], T0, T0 + 1000, g);
    expect(c.x(T0)).toBe(40);
    expect(c.x(T0 + 1000)).toBe(590);
    expect(c.y(100)).toBe(10);
    expect(c.y(0)).toBe(180);
    expect(c.x(T0 - 5000)).toBe(40); // clamped
    expect(c.y(150)).toBe(10);
    expect(c.lines).toEqual([]);
    expect(c.points).toEqual([]);
  });

  it('draws one line per connection, joined where it changes, and breaks it at gaps', () => {
    const c = buildChart([s(T0, 90), s(T0 + 600, 89), s(T0 + 1200, 88, 'battery', 'bluetooth'), s(T0 + 1800, 87, 'battery', 'bluetooth'), s(T0 + 9000, 80, 'battery', 'bluetooth')], T0, T0 + 10000, g);
    expect(c.lines.map((l) => l.connection)).toEqual(['receiver', 'bluetooth', 'bluetooth']);
    expect(c.lines[0].d.startsWith('M')).toBe(true);
    // the bluetooth line starts at the last receiver point, so there is no hole between them
    expect(c.lines[1].d.startsWith(`M${c.x(T0 + 600)} ${c.y(89)}`)).toBe(true);
    // the late sample is more than 45 minutes after the last: a new line, not joined
    expect(c.lines[2].d.startsWith(`M${c.x(T0 + 9000)}`)).toBe(true);
    expect(c.points).toHaveLength(5);
  });

  it('dots the line while the backlight is off', () => {
    const c = buildChart([s(T0, 90), s(T0 + 600, 89, 'battery', 'receiver', 'off'), s(T0 + 1200, 88, 'battery', 'receiver', 'off')], T0, T0 + 2000, g);
    expect(c.lines.map((l) => l.dashed)).toEqual([false, true]);
  });

  it('shades the time on the cable', () => {
    const c = buildChart([s(T0, 50), s(T0 + 600, 51, 'charging', 'usb'), s(T0 + 1200, 60, 'charging', 'usb'), s(T0 + 1800, 61, 'battery', 'receiver')], T0, T0 + 2000, g);
    expect(c.bands).toHaveLength(1);
    expect(c.bands[0].x1).toBe(c.x(T0 + 600));
    expect(c.bands[0].x2).toBe(c.x(T0 + 1200));
  });

  it('starts the line from just before the range and plots only samples inside it', () => {
    const c = buildChart([s(T0 - 7200, 99), s(T0 - 600, 95), s(T0 + 300, 94), s(T0 + 900, 93)], T0, T0 + 1000, g);
    expect(c.points.map((p) => p.sample.level)).toEqual([94, 93]);
    expect(c.lines).toHaveLength(1); // the sample 2 h before the range is left out; the one at -600 s starts the line
    expect(c.lines[0].d.startsWith(`M${c.x(T0)} ${c.y(95)}`)).toBe(true); // enters at the left edge (clamped)
  });

  it('draws a lone sample as a visible tick', () => {
    const c = buildChart([s(T0 + 100, 50)], T0, T0 + 1000, g);
    expect(c.lines[0].d).toMatch(/^M[\d.]+ [\d.]+h0\.01$/);
  });
});
