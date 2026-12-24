import { AndroidDownload } from '@whombat/control-contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { requestFakeLink } from './signIn';
import { createFakeWorld } from './world';

afterEach(() => localStorage.clear());

const home = { app: 'home' } as const;
const whombat = { app: 'whombat' } as const;
const invalid = { code: 'invalid_link' };

describe('the fake Control keeps sign-in links and downloads with their app', () => {
  it('only exchanges issued email links, once in the right app, across page loads', async () => {
    const world = await createFakeWorld();
    const legacy = await requestFakeLink(world);
    const household = await requestFakeLink(world, home);
    const { control } = await createFakeWorld();

    await expect(control.verifySignIn('a'.repeat(32))).rejects.toMatchObject(invalid);
    await expect(control.verifySignIn(legacy, home)).rejects.toMatchObject(invalid);
    await expect(control.verifySignIn(household)).rejects.toMatchObject(invalid);
    expect(await control.session()).toBeNull();

    const account = await control.verifySignIn(household, home);
    // A tab opened before redemption still has its original copy of the fake world.
    await expect(world.control.verifySignIn(household, home)).rejects.toMatchObject(invalid);
    await control.signOut();
    const reloaded = await createFakeWorld();
    await expect(reloaded.control.verifySignIn(household, home)).rejects.toMatchObject(invalid);
    expect(await reloaded.control.session()).toBeNull();
    expect((await reloaded.control.verifySignIn(legacy, whombat)).account).toEqual(account.account);
    await expect(reloaded.control.verifySignIn(legacy)).rejects.toMatchObject(invalid);
  });

  it('keeps a sign-out when another tab saves its own copy of the world after it', async () => {
    const tab = await createFakeWorld();
    await tab.control.verifySignIn(await requestFakeLink(tab, whombat));
    const other = await createFakeWorld();
    expect(await other.control.session()).not.toBeNull();
    await tab.control.signOut();
    await requestFakeLink(other, whombat);
    expect(await (await createFakeWorld()).control.session()).toBeNull();
  });

  it('keeps a sign-in in a tab that still thought it was signed in', async () => {
    const tab = await createFakeWorld();
    const held = await requestFakeLink(tab, whombat);
    await tab.control.verifySignIn(await requestFakeLink(tab, home), home);
    const other = await createFakeWorld();
    await tab.control.signOut();
    await other.control.verifySignIn(held);
    expect(await other.control.session()).not.toBeNull();
    expect(await (await createFakeWorld()).control.session()).not.toBeNull();
  });

  it('leaves a QR code waiting after a wrong-app exchange and refuses a replay', async () => {
    const world = await createFakeWorld();
    const { control } = world;
    await control.verifySignIn(await requestFakeLink(world, whombat));
    for (const [requested, wrong, right] of [
      [home, undefined, home],
      [undefined, home, whombat],
      [whombat, home, undefined],
    ] as const) {
      const { token, handoffId } = await control.createPhoneHandoff(requested);
      await expect(control.redeemPhoneHandoff(token, wrong)).rejects.toMatchObject(invalid);
      expect((await control.phoneHandoff(handoffId)).state).toBe('waiting');
      await expect(control.redeemPhoneHandoff(token, right)).resolves.toMatchObject({ handoffId });
      expect((await control.phoneHandoff(handoffId)).state).toBe('scanned');
      await expect(control.redeemPhoneHandoff(token, right)).rejects.toMatchObject(invalid);
    }
  });

  it('serves distinct APKs and never substitutes the other app when one is unavailable', async () => {
    const { control, faults } = await createFakeWorld();
    const work = AndroidDownload.parse(await control.androidDownload());
    const household = AndroidDownload.parse(await control.androidDownload('beta', home));
    expect(work.app).toBe('whombat');
    expect(household.app).toBe('home');
    expect(work.url).not.toBe(household.url);
    expect(work.sha256).not.toBe(household.sha256);
    faults.androidDownload(null, 'home');
    expect(await control.androidDownload(undefined, home)).toBeNull();
    expect(await control.androidDownload('production', whombat)).toEqual(work);
    faults.androidDownload(work, 'home');
    expect(await control.androidDownload(undefined, home)).toBeNull();
  });
});
