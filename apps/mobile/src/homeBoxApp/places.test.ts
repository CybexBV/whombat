import { defaultCrypto } from '@libp2p/noise/crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { type BoxCrypto, createSecureBox, memoryBoxDeps } from '../data/secureBox';
import { homePlace } from './places';
import {
  clearHomeStartSnapshot,
  loadHomePlace,
  saveHomePlace,
  setHomeStartSecureBoxForTests,
} from './startCache';

afterEach(() => setHomeStartSecureBoxForTests(null));
describe('a saved Home page', () => {
  it('keeps only a safe page address, never an alert, invite, edit or setup step', () => {
    expect(
      homePlace('a', {
        name: 'HomeBoxDashboard',
        params: { box: 'a', dashboard: 'main', page: 'floor-2', token: 'secret' },
      }),
    ).toEqual({ name: 'HomeBoxDashboard', params: { box: 'a', dashboard: 'main', page: 'floor-2' } });
    const settings = { name: 'HomeBoxSettings', params: { box: 'a', section: 'phone' } };
    expect(homePlace('a', settings)).toEqual(settings);
    expect(homePlace('a', { name: settings.name, params: { box: 'a', section: 'handover' } })).toEqual({
      name: settings.name,
      params: { box: 'a' },
    });
    for (const name of [
      'HomeNotification',
      'HomeAlert',
      'HomeRuleEdit',
      'HomeBoxAdd',
      'HomeBoxAssistant',
      'HomeBoxMigrate',
    ]) {
      expect(
        homePlace('a', { name, params: { box: 'a', setup: true, ref: 'ref', invite: 'invite' } }),
      ).toBeNull();
    }
    expect(homePlace('a', { name: 'HomeDevice', params: { homeBox: 'b', device: 'light' } })).toBeNull();
    expect(
      homePlace('a', { name: 'HomeDevice', params: { homeBox: 'a', device: '../../invite' } }),
    ).toBeNull();
  });

  it('remembers each home separately, only for this phone and person, until removal', async () => {
    const box = createSecureBox(memoryBoxDeps(defaultCrypto as unknown as BoxCrypto));
    setHomeStartSecureBoxForTests(box);
    const device = { name: 'HomeDevice', params: { homeBox: 'a', device: 'light' } } as const;
    const tab = { name: 'HomeBox', params: { box: 'b', tab: 'devices' } } as const;
    await saveHomePlace('a', 'phone/first', device);
    await saveHomePlace('b', 'phone/first', tab);
    expect(await loadHomePlace('a', 'phone/first')).toEqual(device);
    expect(await loadHomePlace('a', 'phone/second')).toBeNull();
    expect(await loadHomePlace('a', 'other/first')).toBeNull();
    await clearHomeStartSnapshot('a');
    expect(await loadHomePlace('a', 'phone/first')).toBeNull();
    expect(await loadHomePlace('b', 'phone/first')).toEqual(tab);
    await box.wipe();
    expect(await loadHomePlace('b', 'phone/first')).toBeNull();
  });
});
