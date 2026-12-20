import { expect, it } from 'vitest';
import { CALL_EXAMPLES } from '../src/v2/examples.js';
import { answerForMinor, HOME_NOTIFY_PREVIEWS_MINOR, readCall } from '../src/v2/index.js';

it('negotiates per-device previews separately from notification app labels and personal preferences', () => {
  const at = HOME_NOTIFY_PREVIEWS_MINOR;
  const device = CALL_EXAMPLES['notify.devices'].output.devices[0];
  if (!device) throw new Error('missing example');
  const input = { devicePreview: { way: device.way, enabled: false } };
  const read = (minor: number, patch: unknown) =>
    readCall('home_box', 'notify.settings.set', patch, minor, at);
  expect(read(at, input).ok).toBe(true);
  expect(read(at - 1, input).ok).toBe(false);
  expect(read(at, { ...input, urgent: true }).ok).toBe(false);
  const list = { devices: [{ ...device, app: 'browser' as const, previews: false }], link: true };
  expect(answerForMinor('notify.devices', list, at)).toEqual(list);
  expect(answerForMinor('notify.devices', list, at - 1).devices[0]).toEqual({ ...device, app: 'browser' });
  expect(answerForMinor('notify.devices', list, 43).devices[0]).toEqual(device);
});
