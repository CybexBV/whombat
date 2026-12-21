import type { Page } from '@playwright/test';
import { fake } from './support';

/**
 * The page stands in for `app.whombat.com`: a browser makes and uses a passkey only under its own host, so your
 * passkey's RP IDs become the page's host here. The app still asks for them, and the fakes don't read the RP ID hash.
 */
export async function hostedPasskeyBox(page: Page, device: string) {
  // Chat can still save the live world before reload, overwriting an address set only in storage.
  await fake(page, 'giveOwnAddress', device, 'burrow-hq.whombat.app');
  await page.addInitScript(() => {
    const zones = ['app.whombat.com', 'whombat.app'];
    const here = (id: string | undefined) => (id && zones.includes(id) ? location.hostname : id);
    const create = navigator.credentials.create.bind(navigator.credentials);
    const get = navigator.credentials.get.bind(navigator.credentials);
    navigator.credentials.create = (options) => {
      const key = options?.publicKey;
      return create(
        key ? { ...options, publicKey: { ...key, rp: { ...key.rp, id: here(key.rp.id) } } } : options,
      );
    };
    navigator.credentials.get = (options) => {
      const key = options?.publicKey;
      return get(key ? { ...options, publicKey: { ...key, rpId: here(key.rpId) } } : options);
    };
  });
  await page.reload();
}
