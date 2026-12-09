import { describe, expect, it } from 'vitest';
import { connectionLabel, decodeBattery } from './device';
import { wirelessConnection } from './connect';
import { Mk75 } from './mk75';
import { MockMk75 } from './mock';
import { MockWirelessIO } from './wireless/mockWireless';
import { WirelessLink } from './wireless/link';
import { Mk75Wireless } from './wireless/mk75Wireless';

const fast = { pace: 0, livePace: 0, ackMs: 300, readMs: 300 };

describe('decodeBattery', () => {
  it('reads the flags byte: 01 battery, 10 charging, 11 charged', () => {
    expect(decodeBattery(80, 0x01)).toEqual({ level: 80, charging: false, state: 'battery', flags: 0x01 });
    expect(decodeBattery(55, 0x10)).toEqual({ level: 55, charging: true, state: 'charging', flags: 0x10 });
    expect(decodeBattery(100, 0x11)).toEqual({ level: 100, charging: false, state: 'charged', flags: 0x11 });
  });

  it('keeps unknown flags instead of guessing', () => {
    expect(decodeBattery(40, 0x00)).toMatchObject({ state: 'unknown', charging: false, flags: 0 });
    expect(decodeBattery(40, 0x05)).toMatchObject({ state: 'unknown', charging: false });
  });

  it('rejects a reply whose percent is not a percentage', () => {
    expect(decodeBattery(101, 0x01)).toBeNull();
    expect(decodeBattery(255, 0x10)).toBeNull();
    expect(decodeBattery(-1, 0x01)).toBeNull();
  });
});

describe('connection type', () => {
  it('tells the 2.4 GHz receiver, Bluetooth and unknown ids apart', () => {
    expect(wirelessConnection(0x3554, 0xfa09)).toBe('receiver');
    expect(wirelessConnection(0x3554, 0xfa07)).toBe('bluetooth');
    expect(wirelessConnection(0x3554, 0x1234)).toBe('wireless');
    expect(wirelessConnection(0x258a, 0xfa09)).toBe('wireless');
  });

  it('has a label for each connection', () => {
    expect(connectionLabel('usb').long).toBe('USB cable');
    expect(connectionLabel('receiver').short).toBe('2.4G');
    expect(connectionLabel('bluetooth').long).toBe('Bluetooth');
    expect(connectionLabel('wireless').short).toBe('2.4G / BT');
  });

  it('devices report where they are connected', () => {
    expect(new Mk75(new MockMk75()).connection).toBe('usb');
    const w = new Mk75Wireless(new WirelessLink(new MockWirelessIO(), 0x13, undefined, fast), '3632');
    expect(w.connection).toBe('wireless'); // until the connect code looks at the product id
    w.connection = 'bluetooth';
    expect(w.connection).toBe('bluetooth');
  });
});

describe('simulator battery', () => {
  it('answers what the test sets, with the flags decoded', async () => {
    const io = new MockWirelessIO();
    const dev = new Mk75Wireless(new WirelessLink(io, 0x13, undefined, fast), '3632');
    expect(await dev.readBattery()).toMatchObject({ level: 80, state: 'battery' });
    io.battery = [100, 0x11];
    expect(await dev.readBattery()).toMatchObject({ level: 100, state: 'charged', charging: false });
    io.battery = [30, 0x10];
    expect(await dev.readBattery()).toMatchObject({ level: 30, state: 'charging', charging: true });
    io.battery = [200, 0x01];
    expect(await dev.readBattery()).toBeNull();
  });

  it('a combo receiver has no battery', async () => {
    const dev = new Mk75Wireless(new WirelessLink(new MockWirelessIO(), 0x15, undefined, fast), 'combo');
    expect(await dev.readBattery()).toBeNull();
  });
});
