import { describe, expect, it } from 'vitest';
import { type MatterService, type MatterWindow, openedDevice, pairingCode, phoneStopOf } from './pairing';

const window: MatterWindow = {
  passcode: 34567890,
  address: '10.100.20.31',
  port: 5540,
  vendorId: 4874,
  productId: 77,
};
const service = (over: Partial<MatterService> = {}, txt: Record<string, string> = {}): MatterService => ({
  addresses: ['10.100.20.31'],
  port: 5540,
  txt: { D: '2976', CM: '2', VP: '4874+77', ...txt },
  ...over,
});

describe('which device Play services opened', () => {
  it('is the one at its address, however each side writes it', () => {
    const other = service({ addresses: ['10.100.20.40'] }, { D: '12' });
    expect(openedDevice(window, [other, service()], false)?.discriminator).toBe(2976);
    const thread = { ...window, address: 'FD00:0:0:0:0:0:0:1%wlan0' };
    const heard = service({ addresses: ['fe80:0:0:0:0:0:0:9%12', 'fd00:0:0:0:0:0:0:1'] });
    expect(openedDevice(thread, [heard], false)?.discriminator).toBe(2976);
  });

  it('waits for the address, then takes the only one of its make and model', () => {
    const elsewhere = service({ addresses: ['10.100.20.99'] });
    expect(openedDevice(window, [elsewhere], false)).toBeNull();
    expect(openedDevice(window, [elsewhere], true)?.discriminator).toBe(2976);
    expect(openedDevice(window, [service({ addresses: [] }, { VP: '4874+78' })], true)).toBeNull();
  });

  it('never guesses between two', () => {
    const two = [
      service({ addresses: ['10.100.20.98'] }),
      service({ addresses: ['10.100.20.99'] }, { D: '7' }),
    ];
    expect(openedDevice(window, two, true)).toBeNull();
    // The same device heard twice is one device.
    expect(openedDevice(window, [service(), service()], false)?.discriminator).toBe(2976);
  });

  it('passes over a device that can’t be added now or says nothing usable', () => {
    const unusable: Record<string, string>[] = [{ CM: '0' }, { D: '4096' }, { D: '' }, { D: 'x' }];
    for (const txt of unusable) expect(openedDevice(window, [service({}, txt)], true)).toBeNull();
  });
});

describe('the code for the Home box', () => {
  const device = { discriminator: 2976, vendorId: 4874, productId: 77, addresses: [], port: 5540 };

  it('is the QR text the Home box’s own Matter library writes for the same device', () => {
    // From matter.js 0.18.1's QrPairingCodeCodec, found on the IP network.
    expect(pairingCode(window, device)).toBe('MT:U1ZA3EQM00CMVH7SR00');
  });

  it('names the maker and model the device itself announces, else what Play services said', () => {
    expect(pairingCode({ ...window, vendorId: 1, productId: 2 }, device)).toBe('MT:U1ZA3EQM00CMVH7SR00');
    expect(pairingCode(window, { ...device, vendorId: null, productId: null })).toBe(
      'MT:U1ZA3EQM00CMVH7SR00',
    );
  });

  it('is none for a passcode Matter forbids', () => {
    for (const passcode of [0, 11111111, 12345678, 87654321, 99999999, 1.5, Number.NaN])
      expect(pairingCode({ ...window, passcode }, device)).toBeNull();
  });
});

it('says why the phone stopped from Google’s number', () => {
  expect(phoneStopOf(49232)).toBe('cancelled');
  expect(phoneStopOf(16)).toBe('cancelled');
  expect(phoneStopOf(49224)).toBe('thread');
  expect(phoneStopOf(49225)).toBe('wifi');
  expect(phoneStopOf(8)).toBe('phone');
  expect(phoneStopOf(null)).toBe('phone');
});
