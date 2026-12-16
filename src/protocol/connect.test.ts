import { describe, expect, it } from 'vitest';
import { isMk75HidDevice } from './connect';
import { G5_FRAME_LEN, G5_REPORT, Mk75G5Wired } from './g5Wired';
import type { FeatureTransport } from './transport';
import { WirelessLink } from './wireless/link';
import { Mk75Wireless } from './wireless/mk75Wireless';
import { WebHidReportIO } from './wireless/webhid';

function fakeHid(vendorId: number, productId: number, collections: Partial<HIDCollectionInfo>[] = []): HIDDevice {
  return {
    vendorId,
    productId,
    productName: 'Fake HID',
    opened: false,
    collections: collections as HIDCollectionInfo[],
    addEventListener() {},
    removeEventListener() {},
  } as unknown as HIDDevice;
}

describe('HID device matching & ownership', () => {
  it('isMk75HidDevice matches MK75 cable, receiver, and Bluetooth vendor interfaces only', () => {
    const wiredVendor = fakeHid(0x258a, 0x010c, [{ usagePage: 0xff00, usage: 0x01 }]);
    const wiredKeyboard = fakeHid(0x258a, 0x010c, [{ usagePage: 0x01, usage: 0x06 }]);
    const receiver = fakeHid(0x3554, 0xfa09, [{ usagePage: 0xff02, usage: 0x02 }]);
    const bluetooth = fakeHid(0x3554, 0xfa07, [{ usagePage: 0xff02, usage: 0x02 }]);
    const mouse = fakeHid(0x046d, 0xc52b, [{ usagePage: 0x01, usage: 0x02 }]);

    expect(isMk75HidDevice(wiredVendor)).toBe(true);
    expect(isMk75HidDevice(wiredKeyboard)).toBe(false);
    expect(isMk75HidDevice(receiver)).toBe(true);
    expect(isMk75HidDevice(bluetooth)).toBe(true);
    expect(isMk75HidDevice(mouse)).toBe(false);
  });

  it('WebHidReportIO and Mk75Wireless.transport.owns only claim their own HIDDevice', () => {
    const mine = fakeHid(0x3554, 0xfa09, [{ usagePage: 0xff02, usage: 0x02 }]);
    const other = fakeHid(0x046d, 0xc52b);
    const io = new WebHidReportIO(mine, 19);
    const dev = new Mk75Wireless(new WirelessLink(io, 0x13), '3632');
    expect(io.owns(mine)).toBe(true);
    expect(io.owns(other)).toBe(false);
    expect(dev.transport.owns?.(mine)).toBe(true);
    expect(dev.transport.owns?.(other)).toBe(false);
  });

  it('Mk75G5Wired forwards transport.owns from FeatureTransport', () => {
    const mine = fakeHid(0x258a, 0x010c, [{ usagePage: 0xff00 }]);
    const other = fakeHid(0x046d, 0xc52b);
    const t: FeatureTransport = {
      name: 'Fake G5',
      featureSize: (id) => (id === G5_REPORT ? G5_FRAME_LEN : undefined),
      async sendFeature() {},
      async receiveFeature() {
        return new Uint8Array(G5_FRAME_LEN);
      },
      owns: (d) => d === mine,
      async close() {},
    };
    const dev = new Mk75G5Wired(t);
    expect(dev.transport.owns?.(mine)).toBe(true);
    expect(dev.transport.owns?.(other)).toBe(false);
  });
});
