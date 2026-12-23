/**
 * Helpers for the managed journeys (AP-15): the hosted UI in session mode against the in-browser fake world
 * (`src/managed/fake/world.ts`), driven through `window.__WHOMBAT_FAKE__`.
 */
import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page } from '@playwright/test';

export interface Card {
  device: string;
  secret: string;
  /** The older QR text (`WHOMBAT1:…`). */
  qr: string;
  /** What the card's QR code encodes: `/claim#v=1&d=…&p=…&s=…`. */
  link: string;
}

export type Box = 'fresh' | 'used' | 'contested' | 'mismatched' | 'spare';
export type Cards = Record<Box, Card>;

/** What a box's console shows (CC-08, CC-13): only its four letters; null once claimed. */
export interface Console {
  code: string;
  letters: string;
}

/**
 * Runs `fn` against the fake world's faults in the page. Right after a `goto` or a reload the page may not have made
 * its fake world yet (`load` fires before the app's modules ran), so this waits for it first.
 */
export async function fake<T>(page: Page, fn: string, ...args: unknown[]): Promise<T> {
  await page.waitForFunction(() => '__WHOMBAT_FAKE__' in window);
  return page.evaluate(
    ([name, rest]) => {
      const faults = (window as unknown as { __WHOMBAT_FAKE__: Record<string, (...a: unknown[]) => unknown> })
        .__WHOMBAT_FAKE__;
      return faults[name as string]?.(...(rest as unknown[])) as never;
    },
    [fn, args] as const,
  );
}

/** The fake keeps outages in memory. Apply one before the next page can open a session. */
export async function offlineAtLoad(page: Page, appliance: string) {
  await page.addInitScript((device) => {
    Object.defineProperty(window, '__WHOMBAT_FAKE__', {
      configurable: true,
      set(faults: { applianceOffline: (id: string, offline: boolean) => void }) {
        Object.defineProperty(window, '__WHOMBAT_FAKE__', {
          configurable: true,
          writable: true,
          value: faults,
        });
        faults.applianceOffline(device, true);
      },
    });
  }, appliance);
}

export async function fresh(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => 'IndexedDB' in window || true);
  await page.evaluate(() => {
    localStorage.clear();
    indexedDB.deleteDatabase('whombat-keys');
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in to Whombat' })).toBeVisible();
}

export async function requestProductLink(page: Page, app: 'home' | 'whombat') {
  await page.goto(app === 'home' ? '/homebox' : '/');
  if (app === 'home') {
    await expect(page.getByTestId('home-entry-welcome')).toBeVisible();
    await expect(page).toHaveURL('/homebox/welcome');
    const form = page.getByTestId('home-entry-signin');
    await form.locator('input[type=email]').fill('mara@example.com');
    await form.getByRole('button', { name: 'Email me a link' }).click();
  } else {
    await page.getByLabel('Email').fill('mara@example.com');
    await page.getByRole('button', { name: 'Email me a link' }).click();
  }
  await expect.poll(() => fake<string | null>(page, 'lastLink')).not.toBeNull();
  const link = new URL(await fake<string>(page, 'lastLink'), page.url());
  expect(link.origin).toBe(new URL(page.url()).origin);
  expect(link.pathname).toBe(app === 'home' ? '/home/auth/verify' : '/auth/verify');
  expect(link.search).toBe('');
  const fragment = new URLSearchParams(link.hash.slice(1));
  expect(fragment.get('token')).toMatch(/^[\w-]{22,}$/);
  expect(fragment.get('next')).toBe(app === 'home' ? '/homebox' : null);
  return link;
}

/** Opens a mailed sign-in link and taps Sign in: the link is used on a tap, never on opening. */
export async function openSignInLink(page: Page, link: string): Promise<void> {
  await page.goto(link);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

/**
 * Signs in as an account with an organization from before Whombat Link (the hosted list's Whombats; LNK-35 phase 1)
 * and waits on the home, Manage your Whombats, with the organization's Whombats loaded. `nearby` (the fresh box by
 * default) is on this network for a claim.
 */
export async function signIn(page: Page, { nearby = ['fresh'] }: { nearby?: Box[] } = {}): Promise<void> {
  await page.getByLabel('Email').fill('mara@burrowhq.example');
  await page.getByRole('button', { name: 'Email me a link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await fake(page, 'nearby', nearby);
  await fake(page, 'existingOrg');
  const link = await fake<string>(page, 'lastLink');
  expect(link).toMatch(/^\/auth\/verify#token=/);
  await openSignInLink(page, link);
  // The heading shows once both lists are loaded.
  await expect(page.getByRole('heading', { name: /^(Your Whombats?|Add your Whombat)$/ })).toBeVisible();
}

export async function cards(page: Page): Promise<Cards> {
  return fake<Cards>(page, 'cards');
}

/** What the boxes' consoles show now (the letters rotate after a wrong try). */
export async function consoles(page: Page): Promise<Record<Box, Console | null>> {
  return fake<Record<Box, Console | null>>(page, 'consoles');
}

/** Ticks “I agree to the Whombat Appliance Terms” (LC-18): the claim button stays disabled until then. */
export async function agreeToTerms(page: Page): Promise<void> {
  await page.getByRole('checkbox', { name: 'I agree to the Whombat Appliance Terms' }).check();
}

/** Right after a claim, “Is this a new Whombat?” (backup-options.md AP-6830): a new one, Continue. */
export async function startFresh(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Is this a new Whombat?' })).toBeVisible({
    timeout: 20_000,
  });
  await page.getByRole('radio', { name: /^Start fresh/ }).check();
  await page.getByRole('button', { name: 'Continue' }).click();
}

/**
 * After a claim: Start fresh, then “Connect your AI” (Whombat first-day.md), Later; the Whombat opens next (no backups
 * step: Needs you proposes a place; no kit, BX-01).
 */
export async function skipToApp(page: Page): Promise<void> {
  await startFresh(page);
  await skipConnectAi(page);
}

/** “Connect your AI” (CLAIM · STEP 2 OF 2), Skip for now: the Whombat opens with the line that the assistant can't work yet. */
export async function skipConnectAi(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Connect your AI' })).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Skip for now' }).click();
}

/** Goes to `to` inside the app, as its own links do: a page load would drop what the page holds (a test's stubs). */
export async function goInApp(page: Page, to: string): Promise<void> {
  await page.evaluate((path) => {
    window.history.pushState(null, '', path);
    window.dispatchEvent(new Event('whombat:navigate'));
  }, to);
}

/**
 * Claims the fresh appliance the way most people will (CC-09): it is found on this network, so its four letters
 * are enough; Connect your AI skipped; ends in the burrow app (the claim has no kit step any more, BX-01).
 */
export async function claimFresh(page: Page): Promise<Card> {
  const c = (await cards(page)).fresh;
  await goInApp(page, '/appliances/claim');
  await expect(page.getByRole('heading', { name: 'We found a Whombat on your network' })).toBeVisible();
  const screen = (await consoles(page)).fresh as Console;
  await page.getByLabel('Enter the 4 letters from its screen').fill(screen.letters);
  await agreeToTerms(page);
  await page.getByRole('button', { name: 'Claim it' }).click();
  await skipToApp(page);
  await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 20_000 });
  return c;
}

/**
 * Makes the recovery kit as you do from Settings → Backups (“Make a kit”, BX-01): downloaded and
 * confirmed; back in the burrow app.
 */
export async function makeKit(page: Page, device: string): Promise<{ recoveryKey: string; kitText: string }> {
  await page.goto(`/appliances/${device}/recovery-kit`);
  const text = await saveKitAsFile(page);
  const key = recoveryKeyOf(text);
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 20_000 });
  return { recoveryKey: key, kitText: text };
}

/** The recovery key a kit's text carries (the line after “Recovery key:”). */
export function recoveryKeyOf(kitText: string): string {
  const lines = kitText.split('\n');
  return lines[lines.indexOf('Recovery key:') + 1] as string;
}

/**
 * “Keep a way back in” (backup-options.md AP-6820) as a file only (no authenticator, no printer here): the kit's
 * text as downloaded; the box is told it is saved.
 */
export async function saveKitAsFile(page: Page): Promise<string> {
  await expect(page.getByRole('heading', { name: 'Keep a way back in' })).toBeVisible();
  const passkey = page.getByRole('checkbox', { name: /^Your passkey/ });
  if (await passkey.isVisible()) await passkey.uncheck();
  await page.getByRole('checkbox', { name: /^Print it too/ }).uncheck();
  await page.getByRole('checkbox', { name: /^Save as a file/ }).check();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  await expect(page.getByRole('button', { name: 'Done' })).toBeVisible();
  return readFileSync((await download.path()) as string, 'utf8');
}

/** The claim, then a kit made from Settings: for the journeys that need one (recovery, rotation). */
export async function claimAndSaveKit(page: Page): Promise<Card & { recoveryKey: string; kitText: string }> {
  const c = await claimFresh(page);
  return { ...c, ...(await makeKit(page, c.device)) };
}

/** What the box's screen shows while a device signs in there (BX-06), or null. */
export interface ScreenPanel {
  code: string;
  letters: string;
  name: string;
  device: string;
  expiresAt: string;
}

export async function screenPanel(page: Page, device: string): Promise<ScreenPanel | null> {
  return fake<ScreenPanel | null>(page, 'screenSignIn', device);
}

/**
 * Drives the fake world's Whombat Home box (`window.__WHOMBAT_FAKE__.homeBox`, `FakeWorldHomeControls` in
 * `@whombat/client/home-box-app/fake-world`): a scenario for the next load, its letters, someone else joining, the
 * owner's answer, whether it is in reach. Waits for the fake world first, as `fake` does.
 */
export async function homeBox<T>(page: Page, method: string, ...args: unknown[]): Promise<T> {
  await page.waitForFunction(() => '__WHOMBAT_FAKE__' in window);
  return page.evaluate(
    ([name, rest]) => {
      const controls = (
        window as unknown as { __WHOMBAT_FAKE__: { homeBox: Record<string, (...a: unknown[]) => unknown> } }
      ).__WHOMBAT_FAKE__.homeBox;
      return controls[name as string]?.(...(rest as unknown[])) as never;
    },
    [method, args] as const,
  );
}

/**
 * Adds the fake world's Home box (scenario `fresh`, its record in place) the way a person does in a browser: Link's code
 * from its screen at `/add`, then its six letters, sent straight to its own address. Passkey set-up waits for later.
 * Ends on its pages; returns its key.
 */
export async function claimHomeByLink(page: Page, name = 'Mara Okafor'): Promise<string> {
  const code = await fake<string>(page, 'linkCode', 'Linden Lane', 'homebox');
  await page.goto(`/add?code=${code}`);
  const terms = page.getByRole('checkbox', { name: 'I agree to the Whombat Subscription Terms' });
  const add = page.getByRole('button', { name: 'Add it', exact: true });
  await expect(add).toBeVisible({ timeout: 20_000 });
  if (await terms.isVisible()) await terms.check();
  await add.click();
  const letters = page.locator('[data-home-claim-letters]');
  await expect(letters).toBeVisible({ timeout: 30_000 });
  await letters.fill((await homeBox<string>(page, 'letters')) ?? '');
  await page.locator('[data-home-claim-name]').fill(name);
  await page.locator('[data-home-claim-submit]').click();
  const later = page.locator('[data-home-claim-passkey-later]');
  await expect(later.or(page.locator('[data-homebox-me]'))).toBeVisible({ timeout: 30_000 });
  if (await later.isVisible()) await later.click();
  await expect(page).toHaveURL(/\/homebox\/12D3KooW[^/?#]+/, { timeout: 20_000 });
  return decodeURIComponent(/\/homebox\/([^/?#]+)/.exec(page.url())?.[1] ?? '');
}

/** A connector's tile among those a home can add: behind Add a device once the home has some. */
export async function connectorFamily(page: Page, maker: string): Promise<Locator> {
  const family = page.locator(`[data-home-connector-family="${maker}"]`);
  const add = page.getByRole('button', { name: /^(Add a device|Apparaat toevoegen)$/ });
  await expect(family.or(add).first()).toBeVisible({ timeout: 30_000 });
  if (!(await family.isVisible())) await add.click();
  return family;
}
