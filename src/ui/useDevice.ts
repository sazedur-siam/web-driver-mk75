import { useCallback, useRef, useState } from 'react';
import { MK75_KEYS } from '../device/mk75Layout';
import { MK75_FILTERS, openMk75, requestMk75 } from '../protocol/connect';
import { connectionLabel, type Mk75Device } from '../protocol/device';
import { Mk75 } from '../protocol/mk75';
import { WirelessLink } from '../protocol/wireless/link';
import { Mk75Wireless } from '../protocol/wireless/mk75Wireless';
import { batteryStore } from './batteryStore';
import { toHex } from './profileStore';

export interface LogLine {
  t: number;
  dir: 'out' | 'in' | 'info' | 'error';
  text: string;
  /** Packet bytes (hex) for the device-data contribution, with macro payloads removed. */
  hex?: string;
}

export interface DeviceSnapshot {
  profile: Uint8Array;
  matrix: Uint8Array;
  rgbTable: Uint8Array;
}

const fmt = (d: Uint8Array) => {
  const head = [...d.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join(' ');
  return `${head}${d.length > 16 ? ' …' : ''} (${d.length} B)`;
};

/**
 * Strip macro payloads before the shared log reaches either export (contribution file, issue diagnostics).
 * A macro can hold typed text, so only its header is kept: 7 bytes of a wired report-0x06 frame
 * (`[op, sub, 0, flag, 0,0,0]`; 8 with the report ID Chrome sometimes prepends), or the 4-byte header of a
 * wireless macro packet (`[cmd, total, index, (sub<<4)|len]`) — never the 14 payload bytes or the checksum.
 */
export function logBytes(d: Uint8Array, reportId?: number): Pick<LogLine, 'text' | 'hex'> {
  let header: number | undefined;
  if (reportId === undefined) {
    if (d[0] === 0x03 || d[0] === 0x43) header = 4;
  } else if (reportId === 0x06) {
    if ((d[0] & 0x7f) === 0x05) header = 7;
    else if (d[0] === 0x06 && (d[1] & 0x7f) === 0x05) header = 8;
  }
  if (header === undefined || d.length <= header) return { text: fmt(d), hex: toHex(d) };
  const shown = d.subarray(0, header);
  return { text: `${fmt(shown).replace(/ \(\d+ B\)$/, '')} … macro data hidden (${d.length} B)`, hex: toHex(shown) };
}

/** Prefix a wired frame's hex with its report ID unless Chrome already prepended 0x06 on a macro frame. */
export function wiredLogHex(id: number, data: Uint8Array, hex: string): string {
  if (id === 0x06 && data[0] === 0x06 && (data[1] & 0x7f) === 0x05) return hex;
  return `${id.toString(16).padStart(2, '0')}${hex}`;
}
/**
 * What this browser tab is connected to, kept in sessionStorage so a page refresh can reopen it
 * (WebHID handles don't survive a reload). Cleared only when the user clicks Disconnect.
 */
export type SessionKind = 'hid' | 'demo-wired' | 'demo-wireless';
const SESSION_KEY = 'mk75.session';
export function readSession(): SessionKind | null {
  try {
    const v = sessionStorage.getItem(SESSION_KEY);
    return v === 'hid' || v === 'demo-wired' || v === 'demo-wireless' ? v : null;
  } catch {
    return null;
  }
}
function writeSession(v: SessionKind | null) {
  try {
    if (v) sessionStorage.setItem(SESSION_KEY, v);
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* storage unavailable */
  }
}

export function useDevice() {
  const [dev, setDev] = useState<Mk75Device | null>(null);
  const [modelId, setModelId] = useState<Uint8Array | null>(null);
  const [snap, setSnap] = useState<DeviceSnapshot | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const logRef = useRef<LogLine[]>([]);

  const push = useCallback((l: Omit<LogLine, 't'>) => {
    logRef.current = [...logRef.current.slice(-400), { ...l, t: Date.now() }];
    setLog(logRef.current);
  }, []);

  const run = useCallback(
    async <T,>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
      setBusy(label);
      setError(null);
      try {
        return await fn();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        push({ dir: 'error', text: `${label}: ${msg}` });
        return undefined;
      } finally {
        setBusy(null);
      }
    },
    [push],
  );

  const wiredLog = useCallback(
    (dir: 'out' | 'in', id: number, data: Uint8Array) => {
      const b = logBytes(data, id);
      push({ dir, text: `#${id.toString(16).padStart(2, '0')} ${b.text}`, hex: wiredLogHex(id, data, b.hex ?? '') });
    },
    [push],
  );
  const wirelessLog = useCallback(
    (dir: 'out' | 'in', body: Uint8Array) => {
      const b = logBytes(body);
      push({ dir, text: `2.4G ${b.text}`, hex: b.hex });
    },
    [push],
  );

  const attach = useCallback(
    async (d: Mk75Device, session: SessionKind) => {
      push({ dir: 'info', text: `Connected: ${d.transport.name} (${connectionLabel(d.connection).long})` });
      const profile = await d.readProfile();
      const matrix = await d.readKeyMatrix();
      const rgbTable = await d.readRgbTable();
      const id = await d.checkModel();
      setModelId(id);
      if (id && !(id[0] === 0x03 && id[5] === 0xc6)) push({ dir: 'error', text: 'Model id differs from the MK75 (03 00 00 00 00 C6)' });
      setDev(d);
      setSnap({ profile, matrix, rgbTable });
      writeSession(session);
      // Dev-only test hook (stripped from production builds).
      if (import.meta.env.DEV) (window as unknown as { __mk75?: unknown }).__mk75 = { dev: d };
    },
    [push],
  );

  const connect = useCallback(
    () => run('Connecting', async () => attach(await requestMk75({ onFrame: wiredLog, onWireless: wirelessLog }), 'hid')),
    [run, attach, wiredLog, wirelessLog],
  );

  /** Previously granted MK75 devices (no permission prompt needed to reopen). */
  const grantedDevices = useCallback(async (): Promise<HIDDevice[]> => {
    if (typeof navigator === 'undefined' || !('hid' in navigator)) return [];
    const all = await navigator.hid.getDevices();
    return all.filter((d) =>
      MK75_FILTERS.some(
        (f) =>
          (f.vendorId === undefined || f.vendorId === d.vendorId) &&
          (f.productId === undefined || f.productId === d.productId) &&
          (f.usagePage === undefined || d.collections.some((c) => c.usagePage === f.usagePage && (f.usage === undefined || c.usage === f.usage))),
      ),
    );
  }, []);

  const reconnect = useCallback(
    () =>
      run('Reconnecting', async () => {
        const granted = await grantedDevices();
        if (!granted.length) throw new Error('No previously connected MK75 found. Use Connect keyboard.');
        return attach(await openMk75(granted, { onFrame: wiredLog, onWireless: wirelessLog }), 'hid');
      }),
    [run, attach, grantedDevices, wiredLog, wirelessLog],
  );

  const connectDemo = useCallback(
    (mode: 'wired' | 'wireless' = 'wired') =>
      run('Starting simulator', async () => {
        // The simulators are developer tools: loaded only in `npm run dev`, so production builds leave them out.
        if (import.meta.env.DEV) {
          if (mode === 'wired') {
            const { MockMk75 } = await import('../protocol/mock');
            return attach(new Mk75(new MockMk75(), { onFrame: wiredLog }), 'demo-wired');
          }
          const { MockWirelessIO } = await import('../protocol/wireless/mockWireless');
          const io = new MockWirelessIO();
          const w = new Mk75Wireless(new WirelessLink(io, 0x13, wirelessLog, { pace: 2, livePace: 1, ackMs: 800, readMs: 800 }), '3632');
          w.setLiveLeds(MK75_KEYS.map((k) => k.index));
          w.connection = 'receiver';
          await attach(w, 'demo-wireless');
          (window as unknown as { __mk75?: unknown }).__mk75 = {
            dev: w,
            setBattery: (level: number, flags = 0x01) => {
              io.battery = [level, flags];
              return batteryStore.refresh(w);
            },
          };
          return;
        }
        throw new Error('The simulators are only available in development builds.');
      }),
    [run, attach, wiredLog, wirelessLog],
  );

  /** `unplugged`: the keyboard went away by itself, so a refresh should still try to reopen it. */
  const disconnect = useCallback(async (unplugged = false) => {
    if (!unplugged) writeSession(null);
    await dev?.transport.close();
    setDev(null);
    setSnap(null);
    push({ dir: 'info', text: 'Disconnected' });
  }, [dev, push]);

  const refresh = useCallback(
    () =>
      run('Reading device', async () => {
        if (!dev) return;
        setSnap({ profile: await dev.readProfile(), matrix: await dev.readKeyMatrix(), rgbTable: await dev.readRgbTable() });
      }),
    [dev, run],
  );

  return { dev, modelId, snap, setSnap, busy, error, setError, log, push, run, connect, connectDemo, reconnect, grantedDevices, disconnect, refresh, isDemo: !!dev?.simulated };
}

export type DeviceApi = ReturnType<typeof useDevice>;
