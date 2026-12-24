/**
 * A home's assistant from the website (docs/decisions/product-apps.md): once a person claims a home, their own Whombats
 * are the choices for who answers questions about it. These journeys pick one on the optional step right after the
 * claim, see that it may read and suggest but not set things, ask it after a preview, switch to the other Whombat,
 * lose that one for a while, then let Ask pick each time and turn it off. A second journey reviews a routine of
 * several devices the assistant suggested and saves it switched off, with the alarm left out because Home's alarm is a
 * rehearsal only, and then takes Suggest back: the next suggestion changes nothing and Ask stops offering automations.
 *
 * Pages are opened as Whombat Home on a phone opens them, a fresh load of their address, except where the fake world
 * holds something in the page's memory only (a saved automation, a Whombat out of reach): there the journey goes on in
 * the same tab, as the app's own links do.
 *
 * The world is the fake one: the Home box runs in the page and keeps each owner's choice (Home API 2.47), and Mara's
 * Whombats answer in private Chat with a made-up assistant (`src/managed/fake/homeAsk.ts`).
 */
import { expect, type Locator, type Page, type TestInfo, test } from '@playwright/test';
import {
  agreeToTerms,
  type Console,
  claimFresh,
  claimHomeByLink,
  consoles,
  fake,
  fresh,
  homeBox,
  offlineAtLoad,
  signIn,
  skipToApp,
} from './support';

interface Asked {
  device: string;
  topic: string;
  root: string;
  text: string;
  answer: string | null;
  proposal: { kind: string; value?: unknown } | null;
  routine: { name: string } | null;
}

/** Drives Mara's private Chat for Home questions (`window.__WHOMBAT_FAKE__.homeAsk`). */
async function homeAsk<T>(page: Page, method: string, ...args: unknown[]): Promise<T> {
  await page.waitForFunction(() => '__WHOMBAT_FAKE__' in window);
  return page.evaluate(
    ([name, rest]) => {
      const controls = (
        window as unknown as { __WHOMBAT_FAKE__: { homeAsk: Record<string, (...a: unknown[]) => unknown> } }
      ).__WHOMBAT_FAKE__.homeAsk;
      return controls[name as string]?.(...(rest as unknown[])) as never;
    },
    [method, args] as const,
  );
}
const asked = (page: Page) => homeAsk<Asked[]>(page, 'threads');

/** The spare box, found on this network by the claim; ends in its app. It has the first one's name too. */
async function claimSpare(page: Page): Promise<string> {
  await fake(page, 'nearby', ['spare']);
  await page.goto('/appliances/claim');
  await expect(page.getByRole('heading', { name: 'We found a Whombat on your network' })).toBeVisible();
  const screen = (await consoles(page)).spare as Console;
  await page.getByLabel('Enter the 4 letters from its screen').fill(screen.letters);
  await agreeToTerms(page);
  await page.getByRole('button', { name: 'Claim it' }).click();
  await skipToApp(page);
  await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 20_000 });
  return (await fake<Record<string, { device: string }>>(page, 'cards')).spare?.device as string;
}

interface Owner {
  key: string;
  hq: string;
  spare: string | null;
}

/**
 * Mara with her Whombat (and the spare, when asked) claimed in this browser, whose private Chats answer questions from
 * Home, and then a home she claims: it ends on the home's optional assistant step.
 */
async function ownerClaimsAHome(page: Page, { spare = false }: { spare?: boolean } = {}): Promise<Owner> {
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await homeAsk(page, 'on');
  await signIn(page);
  const hq = (await claimFresh(page)).device;
  const other = spare ? await claimSpare(page) : null;
  await homeBox(page, 'scenario', 'fresh');
  await page.reload();
  await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 30_000 });
  const key = await claimHomeByLink(page);
  await setupStep(page, key);
  return { key, hq, spare: other };
}

/** A newly claimed home opens at its assistant, the optional last step. */
async function setupStep(page: Page, key: string): Promise<void> {
  await expect(page).toHaveURL(new RegExp(`/homebox/${key}/assistant\\?setup`), { timeout: 30_000 });
  await expect(page.locator('[data-home-assistant-page]')).toBeVisible({ timeout: 30_000 });
}

const page$ = (page: Page) => page.locator('[data-home-assistant-page]');
const now = (page: Page) => page.locator('[data-home-assistant-now]');
const whombat = (page: Page, device: string) => page.locator(`[data-home-assistant-whombat="${device}"]`);
const right = (page: Page, name: 'Read' | 'Suggest' | 'Control') =>
  page.locator('[data-home-assistant-rights]').getByRole('switch', { name });
const way = (page: Page, which: 'manual' | 'off') =>
  page.locator(`[data-home-assistant-way="${which}"]`).getByRole('button');
const told = (page: Page) => page.locator('[data-home-assistant-told]');

/** The name a ready Whombat's row gives it, as its Use button names it (“Use Neo · <name>”). */
async function nameOf(row: Locator): Promise<string> {
  await expect(row).toHaveAttribute('data-availability', 'ready', { timeout: 30_000 });
  // The Whombat name can itself include “ · ” when two boxes share a name.
  const button = row.getByRole('button', { name: /^Use / });
  const prefix = `${await button.textContent()} · `;
  const label = (await button.getAttribute('aria-label')) ?? '';
  expect(label.startsWith(prefix)).toBe(true);
  const name = label.slice(prefix.length);
  expect(name).not.toBe('');
  await expect(row).toContainText(name);
  return name;
}

/** Picks the Whombat of `device`'s row: it answers for this home from now on. */
async function choose(page: Page, device: string): Promise<void> {
  const row = whombat(page, device);
  await expect(row).toHaveAttribute('data-availability', 'ready', { timeout: 30_000 });
  await row.getByRole('button', { name: /^Use / }).click();
  // What the Whombat is connected to may come along, so a page of its own asks for the yes first.
  const confirm = page.locator('[data-connect-bring-assistant]');
  await confirm.locator('[data-connect-bring-only]').click({ timeout: 30_000 });
  await expect(confirm).toHaveAttribute('data-connect-bring-assistant', 'ready', { timeout: 30_000 });
  await confirm.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(now(page)).toHaveAttribute('data-home-assistant-now', 'ready', { timeout: 30_000 });
  await expect(told(page)).toContainText('now helps with this home');
  await expect(row.getByRole('button', { name: /^Use / })).toHaveCount(0);
}

/**
 * Goes to `path` in this tab the way the app goes from a Whombat's Chat to a home's page: a new entry in the tab's
 * history and nothing loaded again, so what the tab holds in memory (a suggestion to review) stays.
 */
async function inTab(page: Page, path: string): Promise<void> {
  await page.evaluate((to) => {
    const state = { whombatSelection: { kind: 'home' } };
    window.history.pushState(state, '', to);
    window.dispatchEvent(new PopStateEvent('popstate', { state }));
  }, path);
}

/** The home's assistant page, in this tab, once it knows the choice. */
async function toAssistant(page: Page, key: string): Promise<void> {
  await inTab(page, `/homebox/${key}/assistant`);
  await expect(page$(page)).toBeVisible({ timeout: 30_000 });
  await expect(now(page)).not.toHaveAttribute('data-home-assistant-now', 'waiting', { timeout: 30_000 });
}

/** A page of the home with its Ask once it shows: in this tab, or (`load`) as the phone opens it, a fresh load. */
async function homePage(page: Page, key: string, path: string, load = false): Promise<Locator> {
  if (load) await page.goto(`/homebox/${key}${path}`);
  else await inTab(page, `/homebox/${key}${path}`);
  await expect(page).toHaveURL(new RegExp(`/homebox/${key}${path.split('?')[0]}`), { timeout: 30_000 });
  await expect(page.locator('[data-homebox-me]')).toHaveAttribute('data-role', 'owner', { timeout: 30_000 });
  const ask = page.locator('[data-home-ask]');
  await expect(ask).toBeVisible({ timeout: 30_000 });
  return ask;
}

/** The question dialog, open: once it has read Home, its preview shows exactly what will be shared. */
async function openQuestion(page: Page, ask: Locator): Promise<Locator> {
  await ask.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('[data-home-question]')).toBeVisible();
  return dialog;
}

/** The names of the private Chats the dialog may send to (the Choose… line aside). */
async function destinations(dialog: Locator): Promise<string[]> {
  const options = await dialog.getByLabel('Private Chat').locator('option').allTextContents();
  return options.filter((o) => o !== 'Choose…');
}

/** Waits until the dialog has read Mara's Whombats and offers exactly the private Chats of `names`. */
async function offers(dialog: Locator, names: string[]): Promise<void> {
  const fits = (got: string[]) =>
    got.length === names.length && names.every((n) => got.filter((g) => g.includes(n)).length === 1);
  await expect.poll(async () => fits(await destinations(dialog)), { timeout: 30_000 }).toBe(true);
}

/** The form stopped by the choice: it says why, nothing can be shared and no other Whombat is offered. */
async function blocked(dialog: Locator, why: string): Promise<void> {
  await expect(dialog.locator('[data-home-ask-blocked]')).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByRole('alert')).toContainText(why);
  await expect(dialog.getByRole('button', { name: 'Share and ask' })).toBeDisabled();
  expect(await destinations(dialog)).toEqual([]);
}

/** Shares what the dialog previews and waits for private Chat to open the thread; returns the one new question. */
async function share(page: Page, dialog: Locator, before: number): Promise<Asked> {
  const send = dialog.getByRole('button', { name: 'Share and ask' });
  await expect(dialog.getByText('What you’ll share')).toBeVisible({ timeout: 30_000 });
  await expect(send).toBeEnabled({ timeout: 30_000 });
  const reviewed = squash(await dialog.innerText());
  await send.click();
  await expect(page).toHaveURL(/[?&]thread=msg_/, { timeout: 30_000 });
  const all = await asked(page);
  expect(all).toHaveLength(before + 1);
  const last = all.at(-1) as Asked;
  expect(reviewed).toContain(squash(last.text));
  expect(new URL(page.url()).searchParams.get('thread')).toBe(last.root);
  await expect(page.getByText(last.answer ?? '').first()).toBeVisible({ timeout: 30_000 });
  return last;
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

async function shots(page: Page, info: TestInfo, name: string): Promise<void> {
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.waitForTimeout(150);
    await page.screenshot({ path: info.outputPath(`journey-${name}-${theme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test('the person’s own Whombats are the choices after claiming a home: the one picked answers with Control off, a switch moves every question, a lost one is never swapped, and Pick each time and Off follow', async ({
  page,
}, info) => {
  test.setTimeout(360_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { key, hq, spare: maybeSpare } = await ownerClaimsAHome(page, { spare: true });
  const spare = maybeSpare as string;
  const day = new Date().toISOString().slice(0, 10);

  const names =
    await test.step('right after the claim, the optional step lists both of Mara’s Whombats, and nothing is picked', async () => {
      await expect(page$(page)).toHaveAttribute('data-setup', '');
      await expect(now(page)).toHaveAttribute('data-home-assistant-now', 'manual', { timeout: 30_000 });
      // Both carry the burrow's name: the list tells them apart.
      const names = { hq: await nameOf(whombat(page, hq)), spare: await nameOf(whombat(page, spare)) };
      expect(names.hq).not.toBe(names.spare);
      await expect(page.locator('[data-home-assistant-rights]')).toHaveCount(0);
      await shots(page, info, 'setup-choices');
      return names;
    });

  await test.step('picking her first Whombat: it answers for this home, may read and suggest, and Control starts off', async () => {
    await choose(page, hq);
    await expect(now(page)).toContainText(names.hq);
    await expect(right(page, 'Read')).toHaveAttribute('aria-checked', 'true');
    await expect(right(page, 'Suggest')).toHaveAttribute('aria-checked', 'true');
    await expect(right(page, 'Control')).toHaveAttribute('aria-checked', 'false');
    await expect(whombat(page, spare).getByRole('button', { name: /^Use / })).toBeVisible();
    await shots(page, info, 'chosen');
    await page.locator('[data-home-assistant-next]').click();
    await expect(page).toHaveURL(new RegExp(`/homebox/${key}/?$`), { timeout: 30_000 });
  });

  await test.step('the Home box keeps the choice: Settings names it after a fresh load, and Change opens the page', async () => {
    await page.goto(`/homebox/${key}/settings?section=assistant`);
    const row = page.locator('[data-home-assistant-choice]');
    await expect(row).toHaveAttribute('data-home-assistant-choice', 'chosen', { timeout: 30_000 });
    await expect(row).toContainText(names.hq);
    await page.locator('[data-home-assistant-open]').click();
    await expect(page).toHaveURL(new RegExp(`/homebox/${key}/assistant$`), { timeout: 30_000 });
    await expect(now(page)).toHaveAttribute('data-home-assistant-now', 'ready', { timeout: 30_000 });
    await expect(now(page)).toContainText(names.hq);
  });

  await test.step('a device question goes to that Whombat alone, after a preview, and can’t ask for a change', async () => {
    const ask = await homePage(page, key, '/devices/kitchen-island', true);
    const dialog = await openQuestion(page, ask);
    await expect(dialog.getByText('What you’ll share')).toBeVisible({ timeout: 30_000 });
    // Control is off: checking the device is all Ask helps with, so there is nothing to choose between.
    await expect(dialog.getByLabel('Help with')).toHaveCount(0);
    await offers(dialog, [names.hq]);
    await expect(dialog.locator('[data-home-ask-assistant]')).toContainText(names.hq);
    await shots(page, info, 'device-question');
    const one = await share(page, dialog, 0);
    expect(one).toMatchObject({ device: hq, topic: 'device', proposal: null, routine: null });
    await expect(page.getByRole('button', { name: 'Review in Home' })).toHaveCount(0);
    await shots(page, info, 'device-chat');
  });

  await test.step('switching to the spare: Read and Suggest stay, Control set on the first doesn’t come along', async () => {
    await toAssistant(page, key);
    await right(page, 'Control').click();
    await expect(right(page, 'Control')).toHaveAttribute('aria-checked', 'true', { timeout: 30_000 });
    await choose(page, spare);
    await expect(now(page)).toContainText(names.spare);
    await expect(right(page, 'Read')).toHaveAttribute('aria-checked', 'true');
    await expect(right(page, 'Suggest')).toHaveAttribute('aria-checked', 'true');
    await expect(right(page, 'Control')).toHaveAttribute('aria-checked', 'false');
    await expect(whombat(page, hq).getByRole('button', { name: /^Use / })).toBeVisible();
    await shots(page, info, 'switched');
  });

  await test.step('the next question, about energy, goes to the spare and not to the first', async () => {
    const ask = await homePage(page, key, `/energy?day=${day}`, true);
    const dialog = await openQuestion(page, ask);
    await expect(dialog.getByText('What you’ll share')).toBeVisible({ timeout: 30_000 });
    await offers(dialog, [names.spare]);
    await expect(dialog.locator('[data-home-ask-assistant]')).toContainText(names.spare);
    const two = await share(page, dialog, 1);
    expect(two).toMatchObject({ device: spare, topic: 'energy', proposal: null });
  });

  await test.step('the spare can’t be reached: Ask says so and shares nothing, and the first is never put in its place', async () => {
    // Loaded first: the world keeps a Whombat out of reach in the page's memory only.
    const ask = await homePage(page, key, '/devices/kitchen-island', true);
    await fake(page, 'applianceOffline', spare, true);
    const dialog = await openQuestion(page, ask);
    await blocked(dialog, `${names.spare} can’t be reached right now`);
    await shots(page, info, 'unavailable-question');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await toAssistant(page, key);
    await expect(now(page)).toHaveAttribute('data-home-assistant-now', 'unreachable', { timeout: 30_000 });
    await expect(now(page)).toContainText(names.spare);
    await expect(whombat(page, hq).getByRole('button', { name: /^Use / })).toBeVisible();
    await shots(page, info, 'unavailable');
    expect(await asked(page)).toHaveLength(2);
  });

  await test.step('back in reach, Look again finds the spare ready as it was picked', async () => {
    await fake(page, 'applianceOffline', spare, false);
    await now(page).getByRole('button', { name: 'Look again' }).click();
    await expect(now(page)).toHaveAttribute('data-home-assistant-now', 'ready', { timeout: 30_000 });
    await expect(now(page)).toContainText(names.spare);
  });

  await test.step('Pick each time: no assistant is picked, and Ask offers both Whombats again', async () => {
    await way(page, 'manual').click();
    await expect(now(page)).toHaveAttribute('data-home-assistant-now', 'manual', { timeout: 30_000 });
    await expect(told(page)).toContainText('You pick a Whombat each time');
    await expect(page.locator('[data-home-assistant-rights]')).toHaveCount(0);
    const ask = await homePage(page, key, '/devices/kitchen-island');
    const dialog = await openQuestion(page, ask);
    await offers(dialog, [names.hq, names.spare]);
    await expect(dialog.locator('[data-home-ask-assistant]')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
  });

  await test.step('Off: Settings says so, and Ask is gone from the home until Mara chooses again', async () => {
    await toAssistant(page, key);
    await way(page, 'off').click();
    await expect(now(page)).toHaveAttribute('data-home-assistant-now', 'off', { timeout: 30_000 });
    await expect(told(page)).toContainText('off for this home');
    await shots(page, info, 'off');
    // Settings reads the choice the same way a page does before it offers Ask: once it says off, this tab knows.
    await inTab(page, `/homebox/${key}/settings?section=assistant`);
    await expect(page.locator('[data-home-assistant-choice]')).toHaveAttribute(
      'data-home-assistant-choice',
      'off',
      { timeout: 30_000 },
    );
    await inTab(page, `/homebox/${key}/devices/kitchen-island`);
    await expect(page.getByRole('heading', { name: 'Kitchen island' }).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.locator('[data-home-ask]')).toHaveCount(0);
    expect(await asked(page)).toHaveLength(2);
  });
});

test('the only chosen Whombat is offline before the browser opens and never needs another passkey connection', async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  const { key, hq } = await ownerClaimsAHome(page);
  await choose(page, hq);

  await offlineAtLoad(page, hq);
  await page.goto(`/homebox/${key}/assistant`);
  await expect(now(page)).toHaveAttribute('data-home-assistant-now', 'unreachable', { timeout: 30_000 });
  await expect(whombat(page, hq)).toHaveAttribute('data-availability', 'unreachable');
  await expect(page.locator('[data-home-assistant-whombat]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^Connect / })).toHaveCount(0);
  await expect(now(page).getByRole('button', { name: 'Look again' })).toBeVisible();
  await shots(page, info, 'offline-at-load');

  const dialog = await openQuestion(page, await homePage(page, key, '/devices/kitchen-island'));
  await blocked(dialog, 'can’t be reached right now');
  expect(await asked(page)).toHaveLength(0);
});

test('a scheduled valve may only close, and Chat explains a refused opening in the same tab', async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { key, hq } = await ownerClaimsAHome(page);
  await choose(page, hq);
  await homeAsk(page, 'propose', {
    kind: 'rule',
    name: 'Morning heat',
    when: { on: 'time', at: '06:00' },
    value: 60,
  });
  const dialog = await openQuestion(page, await homePage(page, key, '/routines'));
  await dialog.getByLabel('Help with').selectOption('rule');
  const device = dialog.getByRole('combobox', { name: 'Device', exact: true });
  await expect(device.getByRole('option', { name: /Floor heating/ })).toHaveCount(1);
  // A cover with no safety check from Home could be a garage door.
  await device.selectOption('kitchen-blind');
  await expect(dialog.getByText('No suitable controls here.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Share and ask' })).toBeDisabled();
  await device.selectOption('kitchen-floor-valve');
  await expect(dialog.getByRole('combobox', { name: 'Control', exact: true })).toHaveValue(
    'kitchen-floor-valve.position',
  );
  await dialog.getByLabel('Your question').fill('Open this valve to 60 % at 06:00.');
  await expect(dialog.getByText('Allowed · 0 % (closed only)', { exact: false })).toBeVisible();
  await shots(page, info, 'valve-preview');
  const sent = await share(page, dialog, 0);
  expect(sent.text).toContain('Allowed · 0 % (closed only)');
  expect(sent.text).not.toContain('0 – 100 %');
  expect(sent.proposal).toMatchObject({ kind: 'rule', value: 60 });
  await expect(
    page.getByText('Not included: Opening doors, gates, windows or valves. Home never does this by itself.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review in Home' })).toHaveCount(0);
  await expect(page.getByText(/where you asked/)).toHaveCount(0);
  await shots(page, info, 'valve-refused');
  // The fake keeps saved rules in memory. Check before reloading.
  const thread = page.url();
  await inTab(page, `/homebox/${key}/routines`);
  await expect(page.locator('[data-home-ask]')).toBeVisible();
  await expect(page.locator('[data-home-rule]').filter({ hasText: 'Morning heat' })).toHaveCount(0);
  // A reloaded tab has no binding to this valve. It cannot say that this reply is reviewable.
  await page.goto(thread);
  await expect(page.getByText(/Check where you asked to see if there’s anything to review/)).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole('button', { name: 'Review in Home' })).toHaveCount(0);
  expect(await asked(page)).toHaveLength(1);
  await shots(page, info, 'valve-reloaded');
});

/** A routine across the kitchen's four lights, thermostat and the home's mode, leaving out the alarm the person asked for. */
const ROUTINE = {
  name: 'Kitchen off when we leave',
  when: { on: 'presence', who: 'everyone', change: 'leaves' },
  unlessGuests: true,
  steps: [
    { do: 'set', control: 'c1', value: false },
    { do: 'set', control: 'c2', value: false },
    { do: 'set', control: 'c3', value: false },
    { do: 'set', control: 'c4', value: false },
    { do: 'set', control: 'c5', value: 17 },
    { do: 'mode', to: 'away' },
  ],
  missing: ['alarm'],
};

test('a routine of several devices from a reviewed question is saved switched off with the alarm left out; with Suggest taken back, the next one changes nothing', async ({
  page,
}, info) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { key, hq } = await ownerClaimsAHome(page);
  await test.step('Mara picks her Whombat on the step after the claim', async () => {
    await choose(page, hq);
    await expect(right(page, 'Suggest')).toHaveAttribute('aria-checked', 'true');
    await page.locator('[data-home-assistant-next]').click();
    await expect(page).toHaveURL(new RegExp(`/homebox/${key}/?$`), { timeout: 30_000 });
  });
  const review = page.getByRole('button', { name: 'Review in Home' });

  /** Asks for a routine in the kitchen with Automations' Ask; returns the question. */
  const askForRoutine = async (ask: Locator, n: number, words: string) => {
    const dialog = await openQuestion(page, ask);
    await expect(dialog.getByLabel('Help with')).toHaveValue('routine', { timeout: 30_000 });
    await dialog.getByLabel('Where').selectOption({ label: 'Kitchen' });
    await dialog.getByLabel('Your question').fill(words);
    return share(page, dialog, n);
  };

  await test.step('a routine question shares the kitchen’s controls only by kind, and the answer offers a review', async () => {
    await homeAsk(page, 'suggestRoutine', ROUTINE);
    // Automations opened as the phone opens it.
    const one = await askForRoutine(
      await homePage(page, key, '/routines', true),
      0,
      'When everyone leaves, turn off the kitchen lights, lower the heating to 17 °C, switch to Away and arm the alarm.',
    );
    expect(one).toMatchObject({ device: hq, topic: 'rule', proposal: null, routine: { name: ROUTINE.name } });
    expect(one.text).not.toContain('Kitchen island');
    expect(one.text).toContain('c5 · Climate 1');
    await expect(review).toBeVisible({ timeout: 30_000 });
  });

  await test.step('the review lists every step, says the alarm is a rehearsal and what presence needs, and saves it switched off', async () => {
    await review.click();
    const dialog = page.getByRole('dialog');
    const save = dialog.getByRole('button', { name: 'Save switched off' });
    await expect(save).toBeVisible({ timeout: 30_000 });
    const routine = dialog.locator('[data-home-routine-review]');
    await expect(routine).toContainText('When everyone has left');
    await expect(routine).toContainText('Each resident must share presence');
    // All four lights, the thermostat and the home's mode, one step each, and the guest exception.
    const steps = routine.getByRole('region', { name: 'What it does' });
    await expect(steps.getByRole('listitem')).toHaveCount(6);
    await expect(steps.getByRole('listitem').nth(4)).toContainText('Thermostat');
    await expect(steps.getByRole('listitem').nth(4)).toContainText('17 °C');
    await expect(steps.getByRole('listitem').last()).toContainText('Switch the home to');
    await expect(steps).toContainText('Not while guests are there.');
    // The alarm Mara asked for is left out in words: Home's alarm is a rehearsal only.
    await expect(routine.getByRole('region', { name: 'Not included:' }).getByRole('listitem')).toHaveText([
      'Home’s alarm is a rehearsal only. This routine cannot arm an alarm.',
    ]);
    await expect(routine).toContainText(ROUTINE.name);
    await expect(routine).toContainText('It saves switched off.');
    await shots(page, info, 'routine-review');
    await save.click();
    await expect(dialog.getByRole('status')).toContainText('Saved switched off', { timeout: 30_000 });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(review).toHaveCount(0);
  });

  // From here on the journey stays in this tab: the fake Home box keeps saved automations in the page's memory only.
  await test.step('Automations has the new one, switched off', async () => {
    await inTab(page, `/homebox/${key}/routines`);
    const rule = page.locator('[data-home-rule]').filter({ hasText: ROUTINE.name });
    await expect(rule).toHaveAttribute('data-home-rule-on', 'false', { timeout: 30_000 });
    await expect(page.locator('[data-home-ask]')).toBeVisible({ timeout: 30_000 });
    await shots(page, info, 'routine-saved');
  });

  const later = { ...ROUTINE, name: 'Kitchen off at bedtime', when: { on: 'mode', to: 'night' } };
  await test.step('Suggest taken back after asking: the waiting suggestion changes nothing', async () => {
    await homeAsk(page, 'suggestRoutine', later);
    await askForRoutine(
      page.locator('[data-home-ask]'),
      1,
      'At night, turn off the kitchen lights, lower the heating to 17 °C, switch to Away and arm the alarm.',
    );
    await expect(review).toBeVisible({ timeout: 30_000 });
    // To the home's assistant page in this tab, the way the app goes there: the suggestion stays in memory.
    await toAssistant(page, key);
    await expect(now(page)).toHaveAttribute('data-home-assistant-now', 'ready', { timeout: 30_000 });
    await right(page, 'Suggest').click();
    await expect(right(page, 'Suggest')).toHaveAttribute('aria-checked', 'false', { timeout: 30_000 });
    await expect(right(page, 'Read')).toHaveAttribute('aria-checked', 'true');
    await page.goBack();
    await expect(page).toHaveURL(/[?&]thread=msg_/, { timeout: 30_000 });
    await expect(review).toBeVisible({ timeout: 30_000 });
    await review.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('status')).toContainText('so Home changed nothing', { timeout: 30_000 });
    await expect(dialog.getByRole('button', { name: 'Save switched off' })).toHaveCount(0);
    await shots(page, info, 'revoked-review');
    await dialog.getByRole('button', { name: 'Close' }).click();
  });

  await test.step('Ask on Automations says the assistant may not help with this here, and only the first one was saved', async () => {
    const ask = await homePage(page, key, '/routines');
    await expect(page.locator('[data-home-rule]').filter({ hasText: ROUTINE.name })).toHaveCount(1);
    await expect(page.locator('[data-home-rule]').filter({ hasText: later.name })).toHaveCount(0);
    const dialog = await openQuestion(page, ask);
    await blocked(dialog, 'may not help with this here');
    await shots(page, info, 'revoked-ask');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(await asked(page)).toHaveLength(2);
  });
});
