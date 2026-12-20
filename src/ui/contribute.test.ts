import { describe, expect, it } from 'vitest';
import { MockMk75 } from '../protocol/mock';
import { Mk75 } from '../protocol/mk75';
import { G5_FRAME_LEN } from '../protocol/g5Wired';
import { buildContribution, dataIssueUrl } from './contribute';
import { toHex } from './profileStore';
import { probeForFile, probeResultsFile, type ProbeRead } from './sideLightProbe';
import { logBytes, wiredLogHex, type LogLine } from './useDevice';

describe('contribute device data', () => {
  it('hides macro payloads in the log but keeps full bytes otherwise', () => {
    const macro = new Uint8Array(1031).fill(0x41);
    macro.set([0x05, 0xdc, 0, 0, 0, 0, 0]);
    const m = logBytes(macro, 6);
    expect(m.hex).toBe('05dc0000000000');
    expect(m.text).toContain('macro data hidden (1031 B)');
    expect(m.text).not.toContain('41');

    const prefixed = Uint8Array.of(6, 0x85, 0, 0, 0, 0, 0, 0, 0xab);
    expect(logBytes(prefixed, 6).hex).toBe('0685000000000000');
    for (const cmd of [0x03, 0x43]) {
      const body = new Uint8Array(19).fill(0xab);
      body.set([cmd, 1, 0, 14]);
      body[18] = 0xcd;
      const line = logBytes(body);
      expect(line.hex).toBe(cmd.toString(16).padStart(2, '0') + '01000e');
      expect(JSON.stringify(line)).not.toMatch(/ab|cd/);
    }

    const plain = logBytes(new Uint8Array(40).fill(0xab), 6);
    expect(plain.hex).toHaveLength(80);
  });

  it('redacts every wired macro variant and leaves short/empty frames alone', () => {
    // Classic wired write: op 0x05 on report 06, 7-byte header kept.
    const classic = new Uint8Array(1031).fill(0x42);
    classic.set([0x05, 0xdc, 0, 0x40, 0, 0, 0]);
    expect(logBytes(classic, 6).hex).toBe('05dc0040000000');
    expect(logBytes(classic, 6).text).toContain('macro data hidden (1031 B)');
    // G5 wired write, report ID prepended by Chrome: 8-byte header kept (id + frame header).
    const g5 = new Uint8Array(G5_FRAME_LEN + 1).fill(0x42);
    g5.set([0x06, 0x85, 0, 0, 2, 0, 0x00, 0x02]);
    expect(logBytes(g5, 6).hex).toBe('0685000002000002');
    g5[1] = 0x05;
    expect(logBytes(g5, 6).hex).toBe('0605000002000002');
    // G5 wired write without the ID: cmd 0x05 read back as 0x85 echo.
    const g5u = new Uint8Array(G5_FRAME_LEN).fill(0x42);
    g5u.set([0x85, 0, 0, 1, 0, 0x00, 0x02]);
    expect(logBytes(g5u, 6).hex).toBe('85000001000002');
    // Short and empty frames cannot carry a payload; they pass through untouched.
    expect(logBytes(new Uint8Array(0), 6)).toEqual({ text: ' (0 B)', hex: '' });
    expect(logBytes(Uint8Array.of(0x05), 6).hex).toBe('05');
    expect(logBytes(Uint8Array.of(0x03, 1), undefined).hex).toBe('0301');
    // Non-macro reports are never truncated.
    expect(logBytes(Uint8Array.of(6, 0x84, 0), 6).hex).toBe('068400');
    expect(logBytes(Uint8Array.of(3, 0, 1, 9), 6).hex).toBe('03000109');
  });

  it('wiredLogHex avoids doubling the 06 prefix on Chrome-prepended macro frames', () => {
    const prefixedWrite = new Uint8Array(G5_FRAME_LEN + 1).fill(0x42);
    prefixedWrite.set([0x06, 0x05, 0, 0, 2, 0, 0x00, 0x02]);
    const bw = logBytes(prefixedWrite, 6);
    expect(wiredLogHex(6, prefixedWrite, bw.hex!)).toBe('0605000002000002');

    const prefixedEcho = new Uint8Array(G5_FRAME_LEN + 1).fill(0x42);
    prefixedEcho.set([0x06, 0x85, 0, 0, 2, 0, 0x00, 0x02]);
    const be = logBytes(prefixedEcho, 6);
    expect(wiredLogHex(6, prefixedEcho, be.hex!)).toBe('0685000002000002');

    const unprefixed = new Uint8Array(G5_FRAME_LEN).fill(0x42);
    unprefixed.set([0x05, 0, 0, 1, 0, 0x00, 0x02]);
    const bu = logBytes(unprefixed, 6);
    expect(wiredLogHex(6, unprefixed, bu.hex!)).toBe('0605000001000002');

    const nonMacro = Uint8Array.of(0x84, 0, 0);
    const bn = logBytes(nonMacro, 6);
    expect(wiredLogHex(6, nonMacro, bn.hex!)).toBe('06840000');
  });

  it('keeps macro payloads out of the whole exported JSON, probe included', () => {
    // Synthetic secret bytes that must never appear in any exported field.
    const secret = 'S3CR3T-MACRO-PAYLOAD';
    const secretBytes = new TextEncoder().encode(secret);
    const line = (dir: LogLine['dir'], d: Uint8Array, reportId?: number): LogLine => {
      const b = logBytes(d, reportId);
      return { t: 0, dir, text: reportId === undefined ? `2.4G ${b.text}` : `#06 ${b.text}`, hex: reportId === undefined ? b.hex : reportId === 6 ? `06${b.hex}` : b.hex };
    };
    const classic = new Uint8Array(1031).fill(0x70);
    classic.set([0x05, 0xdc, 0, 0x40, 0, 0, 0]);
    classic.set(secretBytes, 7);
    const g5 = new Uint8Array(G5_FRAME_LEN).fill(0x70);
    g5.set([0x05, 0, 0, 1, 0, 0x00, 0x02]);
    g5.set(secretBytes, 7);
    const wireless = new Uint8Array(19).fill(0x70);
    wireless.set([0x03, 1, 0, 0x0e]);
    wireless.set(secretBytes.subarray(0, 14), 4);
    wireless[18] = 0xcd;
    const other = new Uint8Array(519).fill(0x11);
    other.set([0x84, 0, 0, 1, 0, 0x80, 0]);
    const log = [line('out', classic, 6), line('out', g5, 6), line('out', wireless), line('in', other, 6), { t: 0, dir: 'info' as const, text: 'Connected' }];
    const led = new Uint8Array(128);
    led[0x12] = 3;
    led[0x7e] = 0x5a;
    led[0x7f] = 0xa5;
    const probe: ProbeRead[] = [
      { t: 0, action: 'baseline', blocks: { led: new Uint8Array(led) } },
      { t: 1, action: 'mode', blocks: { led: new Uint8Array(led) }, signal: 'bytes' },
      { t: 2, action: 'colour', blocks: { led: new Uint8Array(led) }, signal: 'none' },
    ];
    const dev = new Mk75(new MockMk75());
    const c = buildContribution({
      version: '0.1.0',
      userAgent: 'UA',
      dev,
      modelId: null,
      snap: null,
      hid: [],
      log,
      note: '',
      probe,
    });
    const json = JSON.stringify({ c, probeFile: probeResultsFile(probe, null, '0.1.0'), probeRows: probeForFile(probe) });
    expect(json).not.toContain(secret);
    expect(json).not.toContain(toHex(secretBytes));
    expect(json).not.toContain(toHex(secretBytes.subarray(0, 14)));
    // The wireless checksum byte never leaves the page (assert on the log line, not the whole JSON:
    // 'cd' also occurs inside ISO dates).
    expect(c.log[2].hex).toBe('0301000e');
    expect(c.log[2].text).not.toContain('cd');
    expect(json).toContain('05dc0040000000'); // header kept…
    expect(c.log[0].text).toContain('macro data hidden');
    expect(c.probe).toHaveLength(3);
    expect(c.probe![1].signal).toBe('bytes');
    expect(c.probe![2].signal).toBe('none');
    expect('hid' in c.probe![1]).toBe(false);
    expect('keys' in c.probe![1]).toBe(false);
  });

  it('builds the file from the device, HID layout and log', () => {
    const dev = new Mk75(new MockMk75());
    const collections = [{ usagePage: 0xff00, usage: 1, featureReports: [{ reportId: 6, items: [{ reportSize: 8, reportCount: 1031 }] }] }];
    const hid = [{ vendorId: 0x258a, productId: 0x010c, productName: 'MK75', collections }] as unknown as HIDDevice[];
    const c = buildContribution({
      version: '0.1.0',
      userAgent: 'UA',
      dev,
      modelId: new Uint8Array([3, 0, 0, 0, 0, 0xc6]),
      snap: { profile: new Uint8Array([1, 2]), matrix: new Uint8Array([3]), rgbTable: new Uint8Array([4]) },
      hid,
      log: [{ t: 0, dir: 'out', text: '#06 …', hex: '06aa' }, { t: 0, dir: 'info', text: 'Connected' }],
      note: '  cable, Windows 11 ',
    });
    expect(c.connection).toMatchObject({ kind: 'wired', flavour: 'cdev916', simulated: true });
    expect(c.modelId).toBe('0300000000c6');
    expect(c.hid[0].collections).toEqual(collections);
    expect(c.snapshot).toEqual({ profile: '0102', keyMatrix: '03', rgbTable: '04' });
    expect(c.log[0].hex).toBe('06aa');
    expect('hex' in c.log[1]).toBe(false);
    expect(c.note).toBe('cable, Windows 11');
    expect(c.probe).toBeNull();
    expect(new URL(dataIssueUrl(c)).searchParams.get('template')).toBe('device_data.md');
  });
});
