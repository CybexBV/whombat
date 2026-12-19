/**
 * Asking a Whombat about a home from the website (docs/decisions/product-apps.md): Whombat Home on a phone holds no
 * Whombat session, so it opens a page of the home here, in one tab, and the person asks there. These journeys open that
 * page the way the phone does, as a fresh load of `/homebox/<key>/…` in a browser where a Whombat is already joined,
 * share a reviewed question with private Chat, read the answer and come back. A reload stands in for killing either
 * side halfway: whatever was reviewed lived only in that tab, so after it nothing is sent, nothing can be confirmed and
 * nothing changes by itself.
 *
 * The world is the fake one: the Home box runs in the page and Mara's Whombat answers in private Chat with a made-up
 * assistant (`src/managed/fake/homeAsk.ts`).
 */
import { expect, type Locator, type Page, type TestInfo, test } from '@playwright/test';
import { claimFresh, claimHomeByLink, fake, fresh, homeBox, signIn } from './support';

interface Asked {
  device: string;
  topic: string;
  root: string;
  text: string;
  answer: string | null;
  proposal: { kind: string; value?: unknown } | null;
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

/** Mara with her Whombat claimed in this browser and a home she owns; her Whombat answers questions from Home. */
async function ownerWithWhombatAndHome(page: Page): Promise<string> {
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await signIn(page);
  await claimFresh(page);
  await homeBox(page, 'scenario', 'fresh');
  await page.reload();
  await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 30_000 });
  const key = await claimHomeByLink(page);
  await homeAsk(page, 'on');
  return key;
}

/** A page of a home opened as Whombat Home opens it: a fresh load of its address, nothing else in it. */
async function openFromPhone(page: Page, key: string, path: string): Promise<Locator> {
  await page.goto(`/homebox/${key}${path}`);
  await expect(page).toHaveURL(new RegExp(`/homebox/${key}${path.split('?')[0]}`), { timeout: 30_000 });
  await expect(page.locator('[data-homebox-me]')).toHaveAttribute('data-role', 'owner', { timeout: 30_000 });
  const ask = page.locator('[data-home-ask]');
  await expect(ask).toBeVisible({ timeout: 30_000 });
  return ask;
}

/** The question dialog, open and ready: its preview shows exactly what will be shared. */
async function openQuestion(page: Page, ask: Locator): Promise<Locator> {
  await ask.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('[data-home-question]')).toBeVisible();
  await expect(dialog.getByText('What you’ll share')).toBeVisible({ timeout: 30_000 });
  return dialog;
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

async function shots(page: Page, info: TestInfo, name: string): Promise<void> {
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.waitForTimeout(150);
    await page.screenshot({ path: info.outputPath(`home-review-${name}-${theme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test('a reviewed energy question from a home opened on its own: shared once, read in private Chat, and back; a reload on either side sends nothing', async ({
  page,
}, info) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const key = await ownerWithWhombatAndHome(page);
  const day = new Date().toISOString().slice(0, 10);

  await test.step('the optional assistant step after the claim is skipped: Ask stays as it was', async () => {
    await expect(page).toHaveURL(new RegExp(`/homebox/${key}/assistant\\?setup`), { timeout: 30_000 });
    await page.locator('[data-home-assistant-skip]').click();
    await expect(page).toHaveURL(new RegExp(`/homebox/${key}/?$`), { timeout: 30_000 });
  });

  await test.step('Home’s front door opens the home used last, with this browser’s Whombat beside it', async () => {
    await page.goto('/homebox');
    await expect(page).toHaveURL(new RegExp(`/homebox/${key}`), { timeout: 30_000 });
    await expect(page.locator('[data-homebox-me]')).toHaveAttribute('data-role', 'owner', {
      timeout: 30_000,
    });
  });

  await test.step('killed while reviewing in Home: the reload shows the home again and nothing was shared', async () => {
    const ask = await openFromPhone(page, key, `/energy?day=${day}`);
    const dialog = await openQuestion(page, ask);
    await expect(dialog.getByLabel('Private Chat')).not.toHaveValue('');
    await expect(dialog.getByRole('button', { name: 'Share and ask' })).toBeEnabled({ timeout: 30_000 });
    await page.reload();
    await expect(page.locator('[data-home-ask]')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await asked(page)).toEqual([]);
  });

  const sent =
    await test.step('reviewed and shared: exactly the previewed words go to private Chat, once', async () => {
      const ask = await openFromPhone(page, key, `/energy?day=${day}`);
      const dialog = await openQuestion(page, ask);
      const share = dialog.getByRole('button', { name: 'Share and ask' });
      await expect(share).toBeEnabled({ timeout: 30_000 });
      await shots(page, info, 'energy-review');
      const reviewed = squash(await dialog.innerText());
      await share.click();
      await expect(page).toHaveURL(/[?&]thread=msg_/, { timeout: 30_000 });
      const all = await asked(page);
      expect(all).toHaveLength(1);
      const [one] = all as [Asked];
      expect(one.topic).toBe('energy');
      expect(one.proposal).toBeNull();
      expect(reviewed).toContain(squash(one.text));
      expect(new URL(page.url()).searchParams.get('thread')).toBe(one.root);
      return one;
    });

  await test.step('private Chat shows the question’s thread and the answer; no change is offered for energy', async () => {
    await expect(page.getByText(sent.answer ?? '').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: 'Review in Home' })).toHaveCount(0);
    await shots(page, info, 'energy-chat');
  });

  await test.step('killed in private Chat: the reload finds the thread again and sends nothing new', async () => {
    await page.reload();
    await expect(page).toHaveURL(new RegExp(`[?&]thread=${sent.root}`), { timeout: 30_000 });
    await expect(page.getByText(sent.answer ?? '').first()).toBeVisible({ timeout: 30_000 });
    expect(await asked(page)).toHaveLength(1);
  });

  await test.step('back to the home: Home reads the box again and can be asked again', async () => {
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/homebox/${key}/energy`), { timeout: 30_000 });
    await expect(page.locator('[data-home-ask]')).toBeVisible({ timeout: 30_000 });
    expect(await asked(page)).toHaveLength(1);
  });
});

test('a suggested change is reviewed only in the tab that asked: confirmed there once, and gone after a reload', async ({
  page,
}, info) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const key = await ownerWithWhombatAndHome(page);
  await homeAsk(page, 'propose', { kind: 'control', value: false });

  /** Asks the Whombat to suggest a change to the island light's power, from its page opened as the phone opens it. */
  const suggest = async (n: number) => {
    const ask = await openFromPhone(page, key, '/devices/kitchen-island');
    const dialog = await openQuestion(page, ask);
    await dialog.getByLabel('Help with').selectOption('control');
    await dialog.getByLabel('Your question').fill('Should it be off tonight?');
    const share = dialog.getByRole('button', { name: 'Share and ask' });
    await expect(share).toBeEnabled({ timeout: 30_000 });
    const reviewed = squash(await dialog.innerText());
    await share.click();
    await expect(page).toHaveURL(/[?&]thread=msg_/, { timeout: 30_000 });
    const all = await asked(page);
    expect(all).toHaveLength(n);
    const last = all.at(-1) as Asked;
    expect(last.topic).toBe('control');
    expect(last.proposal).toEqual({ kind: 'control', value: false });
    expect(reviewed).toContain(squash(last.text));
    await expect(page.getByText(last.answer ?? '').first()).toBeVisible({ timeout: 30_000 });
    return last;
  };
  const review = page.getByRole('button', { name: 'Review in Home' });

  await test.step('the answer offers a review in the tab that asked, and nothing changed by itself', async () => {
    await suggest(1);
    await expect(review).toBeVisible({ timeout: 30_000 });
    await shots(page, info, 'control-offer');
  });

  await test.step('killed with the suggestion waiting: after the reload it can’t be reviewed or confirmed', async () => {
    await page.reload();
    await expect(page.getByText(/where you asked/)).toBeVisible({ timeout: 30_000 });
    await expect(review).toHaveCount(0);
    expect(await asked(page)).toHaveLength(1);
    await shots(page, info, 'control-after-restart');
  });

  await test.step('killed while reviewing: the open review is gone after the reload', async () => {
    await suggest(2);
    await review.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: /^Set to / })).toBeVisible({ timeout: 30_000 });
    await shots(page, info, 'control-review');
    await page.reload();
    await expect(page.getByText(/where you asked/)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(review).toHaveCount(0);
  });

  await test.step('reviewed and confirmed in the same tab: Home makes the change once, then offers nothing more', async () => {
    await suggest(3);
    await review.click();
    const dialog = page.getByRole('dialog');
    const confirm = dialog.getByRole('button', { name: /^Set to / });
    await expect(confirm).toBeVisible({ timeout: 30_000 });
    await confirm.click();
    await expect(dialog.getByRole('status')).toHaveText(/device (confirmed|is making) the change/, {
      timeout: 30_000,
    });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(review).toHaveCount(0);
    expect(await asked(page)).toHaveLength(3);
  });
});
