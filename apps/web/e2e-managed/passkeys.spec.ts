/**
 * Your passkey (one-passkey.md, unified-app.md, passkeys.md): one passkey under `app.whombat.com` that the Whombat
 * keeps and checks itself, Control keeping only its hint and the signed list.
 * Chrome's virtual authenticator (CDP `WebAuthn`, CTAP2, internal, resident keys, user verification, PRF) against the
 * fake control and Whombat, which check the client data, challenge and user handle as the real ones do (without the
 * signature or the RP ID hash).
 */
import { type CDPSession, expect, type Locator, type Page, test } from '@playwright/test';
import { BACKUP_PASSKEY_HREF, passkeyUserHandleBase64url } from '@whombat/protocol/session';
import { hostedPasskeyBox } from './hostedPasskeyBox';
import { claimAndSaveKit, fake, fresh, signIn } from './support';

async function authenticator(page: Page): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      hasPrf: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return cdp;
}

/**
 * Signed in with a claimed Whombat and its recovery kit. Whombat Link gives it its own address
 * (`<name>.whombat.app`), where it makes and checks your passkey and where a new device reaches it.
 */
async function setup(page: Page) {
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await signIn(page);
  const c = await claimAndSaveKit(page);
  await hostedPasskeyBox(page, c.device);
  return c;
}

/**
 * This browser forgets its key, its records and its sign-in, then opens the start again; the world (control,
 * Whombats) stays.
 */
async function forgetThisDevice(page: Page) {
  await page.evaluate(() => {
    for (const k of Object.keys(localStorage))
      if (k.startsWith('whombat:appliances:') || k === 'whombat:cloud-token') localStorage.removeItem(k);
    const raw = localStorage.getItem('whombat:fake-world');
    if (raw)
      localStorage.setItem('whombat:fake-world', JSON.stringify({ ...JSON.parse(raw), signedIn: false }));
    indexedDB.deleteDatabase('whombat-keys');
  });
  await page.goto('/');
}

/** This browser becomes a new device: no key, no records, signed out. */
async function newDevice(page: Page) {
  await forgetThisDevice(page);
  await expect(page.getByRole('heading', { name: 'Sign in to Whombat' })).toBeVisible();
}

/** The sign-in page's way in with your passkey, without an account session. */
const unlock = (page: Page) => page.getByRole('button', { name: /Unlock with your passkey$/ });

/** Sign-in and security: your phones and computers, and PASSKEYS. */
const devices = '/settings?tab=security';
/** How it’s doing: NEEDS YOU. */
const status = '/settings?tab=status';

interface World {
  appliances: Record<string, { endpoints: Record<string, unknown> }>;
  yourKey?: { credentialId: string } | null;
  personalLists?: Record<string, { record: { appliances: string[] } }>;
}

/** Control's hint of your passkey (never a way in by itself) and the signed list it keeps of it. */
async function controlKnows(page: Page) {
  const world = await fake<World>(page, 'state');
  const id = world.yourKey?.credentialId ?? null;
  return { id, list: id ? (world.personalLists?.[id]?.record.appliances ?? []) : [] };
}

interface BoxPasskey {
  id: string;
  rpId?: string;
  removed?: boolean;
  lastUsedAt: string | null;
}
const live = async (page: Page, device: string) =>
  (await fake<BoxPasskey[]>(page, 'passkeys', device)).filter((p) => !p.removed);

/**
 * A credential saved before the one passkey: a passkey for this Whombat alone (its own user handle, the page's RP ID)
 * and both services' records of it.
 */
async function olderPasskey(page: Page, device: string) {
  const peer = await page.evaluate((device) => {
    const key = Object.keys(localStorage).find((key) => key.startsWith('whombat:appliances:'));
    return key
      ? (JSON.parse(localStorage.getItem(key) ?? '{}').appliances.find(
          (a: { device: string }) => a.device === device,
        ).peerId as string)
      : '';
  }, device);
  await page.evaluate(
    async ({ device, handle }) => {
      const user = Uint8Array.from(atob(handle.replace(/-/g, '+').replace(/_/g, '/')), (c) =>
        c.charCodeAt(0),
      );
      const credential = (await navigator.credentials.create({
        publicKey: {
          rp: { id: location.hostname, name: 'Whombat' },
          user: { id: user, name: 'mara@example.com', displayName: 'Old passkey' },
          challenge: crypto.getRandomValues(new Uint8Array(32)),
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        },
      })) as PublicKeyCredential;
      const id = btoa(String.fromCharCode(...new Uint8Array(credential.rawId)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
      const state = JSON.parse(localStorage.getItem('whombat:fake-world') ?? '{}');
      const box = state.appliances[device];
      const endpoint = Object.values(box.endpoints)[0] as { accountId: string };
      const basic = { id, name: 'Old passkey', createdAt: new Date().toISOString(), lastUsedAt: null };
      box.passkeys = [
        ...(box.passkeys ?? []),
        { ...basic, accountId: endpoint.accountId, synced: false, removed: false },
      ];
      const key = Object.keys(localStorage).find((key) => key.startsWith('whombat:appliances:')) as string;
      const appliance = JSON.parse(localStorage.getItem(key) ?? '{}').appliances.find(
        (a: { device: string }) => a.device === device,
      ).peerId;
      state.controlPasskeys = [...(state.controlPasskeys ?? []), { ...basic, appliance }];
      localStorage.setItem('whombat:fake-world', JSON.stringify(state));
    },
    { device, handle: passkeyUserHandleBase64url(peer) },
  );
  await page.reload();
  return peer;
}

/** Opening / can restore Settings, where the passkey notices are hidden. */
async function openChatForNotices(page: Page) {
  await page.goto('/chat');
  await expect(page.locator('[data-screen="chat"]')).toBeVisible({ timeout: 20_000 });
}

/** A passkey notice is a line of its own under “You haven’t signed in to Claude…”, never drawn over it. */
async function expectBelowSignInNotice(page: Page, notice: Locator) {
  const claude = page.getByRole('status').filter({ hasText: 'You haven’t signed in to' });
  await expect(claude).toBeVisible();
  const above = await claude.boundingBox();
  const box = await notice.boundingBox();
  expect(above && box && box.y >= above.y + above.height - 1).toBe(true);
}

test('set up your passkey in Devices, then a new device opens the Whombat with one touch', async ({
  page,
}) => {
  const c = await setup(page);
  await authenticator(page);
  await page.goto(devices);
  const section = page.getByRole('region', { name: 'PASSKEYS' });
  await expect(section.getByText('Set up your passkey', { exact: true })).toBeVisible();
  // “Only passkeys that stay on one device” is yours to set.
  await section.getByRole('button', { name: 'Passkey details', exact: true }).click();
  await expect(section.getByRole('switch', { name: 'Only passkeys that stay on one device' })).toBeVisible();
  await section.getByRole('button', { name: 'Set up my passkey', exact: true }).click();
  await expect(section).toContainText('Your passkey is ready');
  await expect(section.getByText('Not used yet', { exact: false })).toBeVisible();
  await expect(section.getByText('On one device', { exact: true })).toBeVisible();
  // Having one says so, and setup offers to check it everywhere.
  await expect(section.getByText('Passkey ready', { exact: true })).toBeVisible();
  await expect(section.getByRole('button', { name: 'Set up my passkey', exact: true })).toHaveCount(0);
  await expect(section.getByRole('button', { name: 'Check my passkey', exact: true })).toBeVisible();
  // The Whombat keeps it under app.whombat.com; control keeps only its hint and the list naming the Whombat.
  const kept = await live(page, c.device);
  expect(kept.map((p) => p.rpId)).toEqual(['app.whombat.com']);
  const known = await controlKnows(page);
  expect(known.id).toBe(kept[0]?.id);
  expect(known.list).toHaveLength(1);
  expect(await fake<unknown[]>(page, 'controlPasskeys')).toHaveLength(0);

  // Backed up and the passkey doesn't hold the backups' key yet: “one touch more”, with the touch right there.
  await fake(page, 'backup', c.device, 'protected');
  await page.goto(devices);
  await expect(section.getByText('Finish setting up your passkey', { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await expect(section.getByRole('button', { name: 'Finish setup', exact: true })).toBeVisible();
  // How it’s doing says it, and the touch is the one thing that needs you.
  await page.goto(status);
  await expect(
    page
      .locator('[data-settings-pane="status"]')
      .getByText('Finish setting up your passkey', { exact: true }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    page.locator('[data-needs-you]').getByRole('button', { name: 'Finish setup', exact: true }),
  ).toHaveCount(1);

  await newDevice(page);
  const before = Object.keys((await fake<World>(page, 'state')).appliances[c.device]?.endpoints ?? {});
  await expect(page.getByLabel('Email')).toHaveAttribute('autocomplete', 'email');
  await unlock(page).click();
  // Straight into the Whombat: no list, no setup, no pairing, no account.
  await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 20_000 });
  const after = (await fake<World>(page, 'state')).appliances[c.device]?.endpoints ?? {};
  expect(Object.keys(after)).toHaveLength(before.length + 1);
  expect((await live(page, c.device))[0]?.lastUsedAt).not.toBeNull();
});

test('no passkey and backups waiting show one setup action; it sets up all three uses', async ({ page }) => {
  const c = await setup(page);
  await authenticator(page);
  await page.goto(devices);
  await expect(page.getByRole('region', { name: 'PASSKEYS' })).toBeVisible();
  await fake(page, 'backup', c.device, 'protected');
  await page.goto(status);
  const needs = page.locator('[data-needs-you]');
  await expect(needs.getByRole('button', { name: 'Set up my passkey', exact: true })).toHaveCount(1);
  await expect(needs).not.toContainText('Touch');
  await expect(needs).not.toContainText('No passkey yet');
  await needs.getByRole('button', { name: 'Set up my passkey', exact: true }).click();
  await expect(page.getByText('Passkey ready', { exact: true })).toBeVisible();
  const kept = await live(page, c.device);
  expect(kept).toHaveLength(1);
  expect((await controlKnows(page)).id).toBe(kept[0]?.id);
  // Through the Settings list, not a reload: the fake box keeps its backups' passkey key in memory only.
  await page
    .getByRole('navigation', { name: 'Settings pages' })
    .getByRole('link', { name: /^Sign-in and security/ })
    .click();
  await expect(
    page.getByRole('region', { name: 'PASSKEYS' }).getByText('Passkey ready', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Finish setup', exact: true })).toHaveCount(0);
});

/** The browser says no passkey came (dismissed, or not on this device); `count` is how often it was asked. */
const noTouch = (page: Page) =>
  page.evaluate(() => {
    Object.assign(window, { asked: 0 });
    navigator.credentials.get = async () => {
      (window as unknown as { asked: number }).asked++;
      throw new DOMException('Dismissed.', 'NotAllowedError');
    };
  });

test('a lost passkey is removed without it, and the next one waits a day', async ({ page }) => {
  const c = await setup(page);
  await authenticator(page);
  await page.goto(devices);
  const section = page.getByRole('region', { name: 'PASSKEYS' });
  await section.getByRole('button', { name: 'Set up my passkey', exact: true }).click();
  await expect(section.getByText('Passkey ready', { exact: true })).toBeVisible();
  await section.getByRole('button', { name: 'Passkey details', exact: true }).click();
  await noTouch(page);
  const remove = section.getByRole('button', { name: /^Remove / });
  const questions: string[] = [];
  const answers = [true, false, true, true];
  page.on('dialog', (dialog) => {
    questions.push(dialog.message());
    void (answers.shift() ? dialog.accept() : dialog.dismiss());
  });
  // No touch came, and the person thinks again: nothing changed.
  await remove.click();
  await expect.poll(() => questions.length).toBe(2);
  expect(questions[1]).toContain('Remove it without using it?');
  await expect(remove).toBeVisible();
  expect(await live(page, c.device)).toHaveLength(1);
  // Lost for real.
  await remove.click();
  await expect(section).toContainText('You can add a new one from');
  expect(questions).toHaveLength(4);
  expect(await live(page, c.device)).toHaveLength(0);
  expect(await page.evaluate(() => (window as unknown as { asked: number }).asked)).toBe(2);
  // Setting up again says so too, before the browser is asked for anything.
  await section.getByRole('button', { name: 'Set up my passkey', exact: true }).click();
  await expect(section.getByRole('button', { name: 'Set up my passkey', exact: true })).toBeEnabled();
  await expect(section).toContainText('You can add a new one from');
  expect(await page.evaluate(() => (window as unknown as { asked: number }).asked)).toBe(2);
  expect(await live(page, c.device)).toHaveLength(0);
});

test('removing local access links your passkey again without making another', async ({ page }) => {
  const c = await setup(page);
  await authenticator(page);
  await page.goto(devices);
  const section = page.getByRole('region', { name: 'PASSKEYS' });
  await section.getByRole('button', { name: 'Set up my passkey', exact: true }).click();
  await expect(section.getByText('Passkey ready', { exact: true })).toBeVisible();
  const yours = (await controlKnows(page)).id;
  expect(yours).toBeTruthy();
  await section.getByRole('button', { name: 'Passkey details', exact: true }).click();
  page.once('dialog', (dialog) => void dialog.accept());
  await section.getByRole('button', { name: /^Remove / }).click();
  await expect(section.getByText('Passkey ready', { exact: true })).toHaveCount(0);
  // The touch it asked for was given, so the next one needn't wait.
  expect(await live(page, c.device)).toHaveLength(0);
  await expect(section).not.toContainText('You can add a new one from');
  // Control's hint still names it: setup links that passkey here again.
  expect((await controlKnows(page)).id).toBe(yours);
  await page.evaluate(() => {
    navigator.credentials.create = async () => {
      throw new Error('Local removal must reuse your passkey');
    };
  });
  await section.getByRole('button', { name: 'Set up my passkey', exact: true }).click();
  await expect(section.getByText('Passkey ready', { exact: true })).toBeVisible();
  expect((await live(page, c.device)).map((p) => p.id)).toEqual([yours]);
  expect((await controlKnows(page)).id).toBe(yours);
});

test('an older passkey stays beside your passkey, which a repeated setup reuses', async ({ page }) => {
  const c = await setup(page);
  await authenticator(page);
  await olderPasskey(page, c.device);
  await page.goto(devices);
  const section = page.getByRole('region', { name: 'PASSKEYS' });
  await section.getByRole('button', { name: 'Finish setup', exact: true }).click();
  await expect(section).toContainText('Your passkey is ready');
  // The older one still opens the Whombat until the move to one passkey retires it (`/migrate`).
  const both = await live(page, c.device);
  expect(both.map((p) => p.rpId ?? null).sort()).toEqual(['app.whombat.com', null]);
  const yours = both.find((p) => p.rpId === 'app.whombat.com')?.id;
  expect((await controlKnows(page)).id).toBe(yours);
  // The older one was touched first: the Whombat takes no other passkey without it.
  expect(both.find((p) => p.id !== yours)?.lastUsedAt).not.toBeNull();
  const older = await fake<{ id: string }[]>(page, 'controlPasskeys');
  expect(older).toHaveLength(1);
  await page.evaluate(() => {
    const get = navigator.credentials.get.bind(navigator.credentials);
    let requests = 0;
    Object.defineProperty(window, 'passkeyRequests', { get: () => requests });
    navigator.credentials.get = async (options) => {
      requests++;
      if (requests > 1) throw new Error('Repeated setup must finish in one prompt');
      return get(options);
    };
    navigator.credentials.create = async () => {
      throw new Error('Setup must reuse your passkey');
    };
  });
  await section.getByRole('button', { name: 'Passkey details', exact: true }).click();
  await section.getByRole('button', { name: 'Check my passkey', exact: true }).click();
  await expect(section.getByRole('button', { name: 'Check my passkey', exact: true })).toBeEnabled();
  await expect(section).toContainText('Your passkey is ready');
  expect(
    await page.evaluate(() => (window as unknown as { passkeyRequests: number }).passkeyRequests),
  ).toBeLessThanOrEqual(1);
  expect(await fake(page, 'controlPasskeys')).toEqual(older);
  expect((await live(page, c.device)).map((p) => p.id).sort()).toEqual(both.map((p) => p.id).sort());
});

test('cancelling Finish keeps the key; Finish then saves and checks the backups with your passkey', async ({
  page,
}) => {
  const c = await setup(page);
  await authenticator(page);
  await page.goto(devices);
  const section = page.getByRole('region', { name: 'PASSKEYS' });
  await section.getByRole('button', { name: 'Set up my passkey', exact: true }).click();
  await expect(section).toContainText('Your passkey is ready');
  const yours = (await controlKnows(page)).id;
  await fake(page, 'backup', c.device, 'protected');
  await page.goto(devices);
  await page.evaluate(() => {
    const get = navigator.credentials.get.bind(navigator.credentials);
    const prompt = { requests: 0, cancelAt: 1, hold: false, release: () => {} };
    Object.assign(window, { passkeyPrompt: prompt });
    navigator.credentials.create = async () => {
      throw new Error('Must reuse your passkey');
    };
    navigator.credentials.get = async (options) => {
      prompt.requests++;
      if (prompt.hold)
        await new Promise<void>((resolve) => {
          prompt.release = resolve;
        });
      if (prompt.requests === prompt.cancelAt) throw new DOMException('Cancelled', 'NotAllowedError');
      return get(options);
    };
  });
  await section.getByRole('button', { name: 'Finish setup', exact: true }).click();
  await expect(section).toContainText('The check stopped');
  await expect(section).toContainText('existing access has been kept');
  expect((await live(page, c.device)).map((p) => p.id)).toEqual([yours]);
  expect(
    await page.evaluate(
      () => (window as unknown as { passkeyPrompt: { requests: number } }).passkeyPrompt.requests,
    ),
  ).toBe(1);
  await page.evaluate(() => {
    const prompt = (
      window as unknown as { passkeyPrompt: { requests: number; hold: boolean; cancelAt: number } }
    ).passkeyPrompt;
    prompt.requests = 0;
    prompt.cancelAt = 0;
    prompt.hold = true;
  });
  await section.getByRole('button', { name: 'Finish setup', exact: true }).click();
  // Each prompt is announced before the browser asks (which Whombat, what the touch is for), the button held.
  await expect(section).toContainText('Whombat 1 of 1');
  await expect(section).toContainText('Touch your passkey');
  await expect(section.getByRole('button', { name: 'Checking your passkey…', exact: true })).toBeDisabled();
  await page.evaluate(() => {
    const prompt = (window as unknown as { passkeyPrompt: { hold: boolean; release: () => void } })
      .passkeyPrompt;
    prompt.hold = false;
    prompt.release();
  });
  // Saving the key and checking it is a fresh touch each (unit-tested in backup-passkey.test.ts).
  await expect(section).toContainText('Your backups have been checked');
  expect((await live(page, c.device)).map((p) => p.id)).toEqual([yours]);
  expect((await controlKnows(page)).id).toBe(yours);
});

/** Where the only setup action shows, with its line there: How it’s doing's NEEDS YOU and the Inbox. */
const ENTRIES = {
  Status: { path: status, line: '[data-needs-you]' },
  Inbox: { path: '/inbox', line: '[data-needs-you-item="backup:passkey"]' },
} as const;

// Status (which also walks to Backups' line) and the Inbox (its own needs-you item); Sign-in and security's Finish
// setup and its cancellation are the cancelling test above.
for (const entry of ['Status', 'Inbox'] as const) {
  test(`the only setup action reuses the same flow and preserves cancellation in ${entry}`, async ({
    page,
  }) => {
    const c = await setup(page);
    await authenticator(page);
    await olderPasskey(page, c.device);
    await page.goto(devices);
    await expect(page.getByRole('region', { name: 'PASSKEYS' })).toBeVisible();
    await fake(page, 'backup', c.device, 'protected');
    await page.goto(ENTRIES[entry].path);
    if (entry === 'Inbox') {
      await expect(page.locator('[data-needs-you-item]').first()).toBeVisible();
      // The fake box serves the fixture Inbox, so give its query the real passkey ask, again after each refetch.
      const patched = await page.evaluate((href) => {
        const qc = window.__WHOMBAT__?.services.queryClient;
        if (!qc) throw new Error('The app has not opened');
        const item = {
          id: 'backup:passkey',
          ref: { kind: 'backup', id: 'passkey' },
          kind: 'backup',
          severity: 'info',
          nature: 'you',
          title: 'Set up your passkey',
          body: 'Check that your passkey unlocks your saved backup details.',
          at: new Date().toISOString(),
          actions: [{ id: 'passkey', label: 'Set up my passkey', style: 'primary', kind: 'open', href }],
          href,
        };
        const overview = () => qc.getQueryCache().findAll({ queryKey: ['whombat', 'home.overview'] });
        const patch = () => {
          for (const q of overview()) {
            const data = q.state.data as { needsYou?: { id: string }[] } | undefined;
            if (data && !data.needsYou?.some((i) => i.id === item.id))
              qc.setQueryData(q.queryKey, { ...data, needsYou: [item], needsYouList: [item] });
          }
        };
        patch();
        qc.getQueryCache().subscribe((event) => {
          if (event.type === 'updated' && event.action.type === 'success') patch();
        });
        return overview().length;
      }, BACKUP_PASSKEY_HREF);
      expect(patched).toBeGreaterThan(0);
    }
    const line = page.locator(ENTRIES[entry].line);
    await expect(line.getByRole('button', { name: 'Finish setup', exact: true })).toBeEnabled();
    // There is no initial sign-in-only touch or upgrade mode: this click starts the one setup ceremony.
    await page.evaluate(() => {
      const state = window as unknown as { upgradeCreates: number };
      state.upgradeCreates = 0;
      navigator.credentials.create = async () => {
        state.upgradeCreates++;
        throw new DOMException('Dismissed', 'NotAllowedError');
      };
    });
    await line.getByRole('button', { name: 'Finish setup', exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { upgradeCreates: number }).upgradeCreates))
      .toBe(1);
    await expect(line.getByRole('button', { name: 'Finish setup', exact: true })).toBeEnabled();
    await expect(line).toContainText('The check stopped');
    if (entry === 'Status') {
      // Backups from the Settings list, without a reload: its passkey line offers the same setup.
      await page.locator('[data-settings-row="backups"]').click();
      await expect(
        page.locator('[data-backup-passkey]').getByRole('button', { name: 'Finish setup', exact: true }),
      ).toBeVisible();
    }
    // Dismissed: nothing was made, and the older passkey is kept.
    expect(await live(page, c.device)).toHaveLength(1);
    expect(await fake<unknown[]>(page, 'controlPasskeys')).toHaveLength(1);
    expect((await controlKnows(page)).id).toBeNull();
  });
}

test('a browser without WebAuthn offers no passkey (AP-804)', async ({ page }) => {
  await page.addInitScript(() => {
    // biome-ignore lint/suspicious/noExplicitAny: removing the global, as an old browser has none
    delete (window as any).PublicKeyCredential;
  });
  await fresh(page);
  await expect(page.getByLabel('Email')).toHaveAttribute('autocomplete', 'email');
  await expect(unlock(page)).toHaveCount(0);
  await expect(page.getByText('Passkeys don’t work here', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Email me a link' })).toBeEnabled();
});

test('a browser without a passkey provider says nothing on load; the button says why', async ({ page }) => {
  await page.addInitScript(() => {
    const asked = { count: 0 };
    Object.assign(window, { passkeyAsked: asked });
    Object.defineProperty(navigator.credentials, 'get', {
      value: async () => {
        asked.count++;
        throw new DOMException('Resident credentials are not supported at this time.', 'NotSupportedError');
      },
    });
  });
  await setup(page);
  await newDevice(page);
  await expect(unlock(page)).toBeEnabled();
  // Nothing asks the browser before the person does.
  expect(
    await page.evaluate(() => (window as unknown as { passkeyAsked: { count: number } }).passkeyAsked.count),
  ).toBe(0);
  await expect(page.getByText('Passkeys don’t work here', { exact: false })).toHaveCount(0);
  await unlock(page).click();
  await expect(page.getByText('Passkeys don’t work here', { exact: false })).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as { passkeyAsked: { count: number } }).passkeyAsked.count),
  ).toBe(1);
  await expect(page.getByRole('heading', { name: 'Sign in to Whombat' })).toBeVisible();
});

test('a passkey sign-in the Whombat stopped halfway says so and opens it when tried again', async ({
  page,
}) => {
  const c = await setup(page);
  await authenticator(page);
  await page.goto(devices);
  await page
    .getByRole('region', { name: 'PASSKEYS' })
    .getByRole('button', { name: 'Set up my passkey', exact: true })
    .click();
  await expect(page.getByText(/Your passkey (is ready|is saved)/).first()).toBeVisible();
  await newDevice(page);
  // The Whombat answers what the app has no words for (John's Firefox): this device isn't let in there.
  await fake(page, 'passkeyEnrollDown', true);
  await unlock(page).click();
  await expect(page.getByText('burrow-hq.whombat.app', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Sign in another way' })).toBeVisible();
  const before = Object.keys((await fake<World>(page, 'state')).appliances[c.device]?.endpoints ?? {});
  await fake(page, 'passkeyEnrollDown', false);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 20_000 });
  const after = (await fake<World>(page, 'state')).appliances[c.device]?.endpoints ?? {};
  expect(Object.keys(after)).toHaveLength(before.length + 1);
});

test('a challenge not bound to this device is refused before the authenticator is asked (PK-03)', async ({
  page,
}) => {
  await setup(page);
  await authenticator(page);
  await page.goto(devices);
  await page
    .getByRole('region', { name: 'PASSKEYS' })
    .getByRole('button', { name: 'Set up my passkey', exact: true })
    .click();
  await expect(page.getByText(/Your passkey (is ready|is saved)/).first()).toBeVisible();
  await fake(page, 'passkeyChallenge', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
  await newDevice(page);
  await page.evaluate(() => {
    const get = navigator.credentials.get.bind(navigator.credentials);
    const asked = { count: 0 };
    Object.assign(window, { passkeyAsked: asked });
    navigator.credentials.get = (options) => {
      asked.count++;
      return get(options);
    };
  });
  await unlock(page).click();
  await expect(page.getByText('so nothing was signed', { exact: false })).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as { passkeyAsked: { count: number } }).passkeyAsked.count),
  ).toBe(0);
  await expect(page.getByRole('heading', { name: 'Sign in to Whombat' })).toBeVisible();
});

test('an owner without a passkey is offered one line for it, until it is set up or put off', async ({
  page,
}) => {
  await setup(page);
  await authenticator(page);
  await openChatForNotices(page);
  const line = page.getByTestId('passkey-migration-banner');
  await expect(line).toHaveAttribute('data-mode', 'setup', { timeout: 20_000 });
  await expectBelowSignInNotice(page, line);
  // One line speaks for passkeys: no second nudge beside it.
  await expect(page.getByTestId('passkey-nudge')).toHaveCount(0);
  await expect(page.getByTestId('personal-passkey-nudge')).toHaveCount(0);
  await line.getByTestId('passkey-migration-banner-later').click();
  await expect(line).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 20_000 });
  await expect(line).toHaveCount(0);
  // Set up in Settings: the line has nothing left to offer, even in a new browser session.
  await page.goto(devices);
  const section = page.getByRole('region', { name: 'PASSKEYS' });
  await section.getByRole('button', { name: 'Set up my passkey', exact: true }).click();
  await expect(section.getByText('Passkey ready', { exact: true })).toBeVisible();
  await page.evaluate(() => sessionStorage.clear());
  await openChatForNotices(page);
  await expect(line).toHaveCount(0);
});

test('a device a passkey let in is told on the person’s other devices, under the other notices (PK-09)', async ({
  page,
}) => {
  const c = await setup(page);
  await authenticator(page);
  await page.goto(devices);
  await page
    .getByRole('region', { name: 'PASSKEYS' })
    .getByRole('button', { name: 'Set up my passkey', exact: true })
    .click();
  await expect(page.getByText(/Your passkey (is ready|is saved)/).first()).toBeVisible();
  // Mara's phone signs in with the passkey: this browser is told.
  await fake(page, 'passkeySignInElsewhere', c.device);
  await openChatForNotices(page);
  const told = page.getByTestId('passkey-new-device');
  await expect(told).toContainText('Pixel 9 · Android app');
  await expectBelowSignInNotice(page, told);
  await told.getByRole('link', { name: 'Review' }).click();
  await expect(page.getByRole('region', { name: 'PASSKEYS' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove Pixel 9 · Android app', exact: true })).toBeVisible();
  await openChatForNotices(page);
  await expect(told).toHaveCount(0);
});
