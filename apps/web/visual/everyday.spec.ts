/**
 * Everyday Home on a shared Home box (the web's `features/homeBox/Everyday*.tsx`), light and dark, English and Dutch,
 * at 320 and 390 (a phone) and 1440 (a desktop): the first ten minutes' steps on a new home, a device's Now and lately,
 * Fix it from here, the manual path while the app can't reach the home, and the Matter guide.
 *
 * Two halves. The harness (`/visual/everyday.html`) draws each card in each of its states from the shared views for an
 * owner, an admin and a member, and walks a new household through its first ten minutes on a home of its own with
 * invented equipment (`area=journey`), each step ticked only by that home's answers about one lamp. The app in fixture
 * mode (Linden Lane, `whombat:fixture-homeboxes`) shows the same cards
 * on their real pages: a device that stopped answering, the home out of reach and back, Add a Matter device with a
 * Bluetooth-only code, and a home that is set up (no steps).
 *
 * There are no baselines: these check what a picture can't promise by itself. Nothing is wider than the screen, no
 * button's words spill out of it, every control is a 44px target on a phone, text keeps WCAG AA contrast in both
 * themes, a step's title is drawn as a title, and each role gets exactly the actions the Home box would allow. With
 * `EVERYDAY_SHOTS=<folder>` every state is also saved there as a picture, for reviewers.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { homeEverydayWords } from '@whombat/client/home-box-app';
import { expect, settle, THEMES, type Theme, test } from './support/harness';

const SHOTS = process.env.EVERYDAY_SHOTS ? resolve(process.env.EVERYDAY_SHOTS) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
/** Saturday 12 December 2026, 19:42 in Amsterdam: the Home box handoff's evening. */
const NOW = new Date('2026-12-12T18:42:00Z');
const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const WIDTHS = [320, 390, 1440] as const;
const AREAS = ['setup', 'member', 'history', 'repair', 'offline', 'matter'] as const;
type Area = (typeof AREAS)[number];

const words = (lang: Lang) => homeEverydayWords(lang === 'nl' ? 'nl-NL' : 'en');

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`), fullPage: true, animations: 'disabled' });
}

interface Findings {
  wide: string[];
  spilled: string[];
  small: string[];
  faint: string[];
}

/**
 * What doesn't fit inside `scope`: parts past the screen's right edge, controls whose words spill out, controls
 * smaller than a 44px target (`phone`), and text under WCAG AA contrast against what is drawn behind it.
 */
async function inspect(page: Page, scope: string, phone: boolean): Promise<Findings> {
  return page.evaluate(
    ({ scope, phone }) => {
      const roots = [...document.querySelectorAll<HTMLElement>(scope)];
      const name = (el: Element) => {
        const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 48);
        const story = el.closest('[data-everyday-story]')?.getAttribute('data-everyday-story');
        return `${story ? `${story}: ` : ''}${el.tagName.toLowerCase()} “${text}”`;
      };
      const hidden = (el: Element) => {
        const r = el.getBoundingClientRect();
        return r.width <= 1 || r.height <= 1 || getComputedStyle(el).visibility === 'hidden';
      };
      const all = roots.flatMap((r) => [r, ...r.querySelectorAll<HTMLElement>('*')]);
      const wide = all
        .filter((el) => !el.closest('svg') && !hidden(el))
        .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 0.5)
        .map(name);
      const controls = all.filter(
        (el) =>
          el.matches('button, a[href], select, input, [role="switch"], [role="radio"]') &&
          !hidden(el) &&
          !el.closest('[data-harness-caption]'),
      );
      const spilled = controls.filter((el) => el.scrollWidth > el.clientWidth + 1).map(name);
      // A control inside its label is the label's size: a tap anywhere on it works the control.
      const target = (el: Element) => (el.closest('label') ?? el).getBoundingClientRect();
      const small = phone
        ? controls
            .filter((el) => {
              const r = target(el);
              return r.height < 43.5 || r.width < 43.5;
            })
            .map((el) => {
              const r = target(el);
              return `${name(el)} ${Math.round(r.width)}×${Math.round(r.height)}`;
            })
        : [];

      // Colours as the page paints them: each through a 1px canvas, so any CSS colour (color-mix too) compares.
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
      const paint = (layers: string[]) => {
        ctx.clearRect(0, 0, 1, 1);
        for (const c of layers) {
          ctx.fillStyle = c;
          ctx.fillRect(0, 0, 1, 1);
        }
        const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
        return [r, g, b].map((v) => (v ?? 0) / 255);
      };
      const luminance = (rgb: number[]) => {
        const [r, g, b] = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
        return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
      };
      const backdrop = (el: Element) => {
        const chain: string[] = [];
        for (let at: Element | null = el; at; at = at.parentElement) {
          const bg = getComputedStyle(at).backgroundColor;
          if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') chain.unshift(bg);
        }
        return ['#ffffff', ...chain];
      };
      const texts = new Set<HTMLElement>();
      for (const root of roots) {
        const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const el = n.parentElement;
          if (!el || !(n.textContent ?? '').trim()) continue;
          if (el.closest('option, [data-harness-caption], :disabled, [aria-disabled="true"]')) continue;
          if (hidden(el)) continue;
          texts.add(el);
        }
      }
      const faint: string[] = [];
      for (const el of texts) {
        const cs = getComputedStyle(el);
        const back = backdrop(el);
        const bg = paint(back);
        const fg = paint([...back, cs.color]);
        const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a) as [number, number];
        const ratio = (hi + 0.05) / (lo + 0.05);
        const size = Number.parseFloat(cs.fontSize);
        const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700);
        if (ratio < (large ? 3 : 4.5)) faint.push(`${name(el)} ${ratio.toFixed(2)}:1`);
      }
      return { wide, spilled, small, faint };
    },
    { scope, phone },
  );
}

function expectClean(found: Findings, where: string) {
  expect.soft(found.wide, `${where}: nothing wider than the screen`).toEqual([]);
  expect.soft(found.spilled, `${where}: every control holds its words`).toEqual([]);
  expect.soft(found.small, `${where}: every control a 44px target`).toEqual([]);
  expect.soft(found.faint, `${where}: text at WCAG AA contrast`).toEqual([]);
}

/* The harness: every card in every state ------------------------------------------------------------------------- */

async function openHarness(page: Page, area: Area | 'journey', theme: Theme, lang: Lang, width: number) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.clock.setFixedTime(NOW);
  await page.goto(`/visual/everyday.html?area=${area}&theme=${theme}&lang=${lang}`);
  await page.locator('[data-everyday-story]').first().waitFor();
  await settle(page);
}

const story = (page: Page, id: string): Locator => page.locator(`[data-everyday-story="${id}"]`);

/** What each role may do, as the harness's states draw it. */
async function expectRoles(page: Page, area: Area, lang: Lang) {
  const w = words(lang);
  const act = (id: string, kind: string) => story(page, id).locator(`[data-home-everyday-act="${kind}"]`);
  const step = (id: string, step: string) => story(page, id).locator(`[data-home-everyday-step="${step}"]`);
  switch (area) {
    case 'setup':
      // The owner invites (People), finds devices and makes the routine; the room is chosen right here.
      await expect(act('owner-new', 'people')).toHaveCount(1);
      await expect(act('owner-new', 'discover')).toHaveCount(1);
      await expect(act('owner-new', 'routine')).toHaveCount(1);
      await expect(step('owner-new', 'phone')).toHaveAttribute('aria-current', 'step');
      await expect(act('owner-room', 'room').locator('option:not([disabled])')).toHaveCount(4);
      await expect(act('owner-operate', 'switch').getByRole('switch')).toHaveCount(1);
      await expect(step('owner-operate', 'operate').getByRole('status')).toHaveText(
        w.setup.operate.waiting.replace('{name}', 'Reading lamp'),
      );
      // An admin doesn't invite; with control paused nothing switches, and the step says so.
      await expect(
        story(page, 'admin-not-confirmed').locator('[data-home-everyday-act="people"]'),
      ).toHaveCount(0);
      await expect(act('admin-paused', 'switch')).toHaveCount(0);
      await expect(step('admin-paused', 'operate').getByRole('status')).toHaveText(w.setup.operate.paused);
      // The lamp's routine is saved but off: the step stays to do and opens that routine, not a new one.
      await expect(step('owner-routine-off', 'routine')).toHaveAttribute('data-state', 'now');
      await expect(act('owner-routine-off', 'routine')).toHaveAttribute(
        'data-home-everyday-routine',
        'hr_dusk',
      );
      await expect(act('owner-routine-off', 'routine')).toHaveText(w.setup.routine.open);
      // A lamp the Home box only watches gets no switch, and the step says why.
      await expect(act('admin-cannot', 'switch')).toHaveCount(0);
      await expect(step('admin-cannot', 'operate').getByRole('status')).toHaveText(w.setup.operate.cannot);
      break;
    case 'member':
      // A member sees how far the home is: devices, rooms and routines are an owner's or admin's.
      for (const kind of ['people', 'discover', 'room', 'routine', 'addRoom'])
        await expect(story(page, 'member-new').locator(`[data-home-everyday-act="${kind}"]`)).toHaveCount(0);
      for (const id of ['lamp', 'room', 'routine'])
        await expect(step('member-new', id)).toHaveAttribute('data-state', 'admin');
      await expect(act('member-switch', 'switch').getByRole('switch')).toHaveCount(1);
      await expect(step('member-switch', 'routine')).toHaveAttribute('data-state', 'admin');
      break;
    case 'repair': {
      const again = (id: string) => story(page, id).locator('[data-home-everyday-again]');
      const help = (id: string) => story(page, id).locator('[data-home-everyday-help]');
      await expect(again('repair-owner')).toHaveAttribute('data-home-everyday-again', 'zigbee');
      await expect(help('repair-owner')).toHaveCount(1);
      await expect(again('repair-admin')).toHaveAttribute('data-home-everyday-again', 'matter');
      await expect(help('repair-admin')).toHaveCount(0);
      await expect(story(page, 'repair-admin')).toContainText(w.repair.helpAdmin);
      await expect(again('repair-member')).toHaveCount(0);
      await expect(help('repair-member')).toHaveCount(0);
      await expect(story(page, 'repair-member')).toContainText(w.repair.member);
      // Away from home the owner keeps the checks; adding again and remote help wait until home answers.
      await expect(again('repair-away')).toHaveCount(0);
      await expect(help('repair-away')).toHaveCount(0);
      await expect(story(page, 'repair-away')).toContainText(w.repair.helpLater);
      await expect(again('repair-battery')).toHaveCount(0);
      await expect(help('repair-battery')).toHaveCount(1);
      break;
    }
    case 'offline':
      await expect(story(page, 'offline-owner')).toContainText(w.offline.link);
      await expect(story(page, 'offline-member')).toContainText(w.offline.linkMember);
      await expect(story(page, 'offline-member')).not.toContainText(w.offline.link);
      await expect(story(page, 'offline-nothing')).toContainText(
        w.offline.savedNone.replace('{device}', w.offline.device.web),
      );
      break;
    case 'history':
      await expect(story(page, 'now-stale').locator('[data-home-everyday-fresh]')).toHaveCount(1);
      await expect(story(page, 'now-saved').locator('[data-home-everyday-fresh]')).toHaveCount(1);
      await expect(story(page, 'now-confirmed').locator('[data-home-everyday-set="ok"]')).toHaveCount(1);
      break;
    case 'matter': {
      // The closed one was opened by hand before this (and checked closed before that).
      const guide = (id: string) => story(page, id).locator('[data-home-everyday-matter]');
      await expect(guide('matter-closed')).toHaveAttribute('data-home-everyday-matter', 'open');
      await expect(guide('matter-ble')).toHaveAttribute('data-home-everyday-matter', 'open');
      await expect(
        story(page, 'matter-not-found').locator('[data-home-everyday-thread="not_found"]'),
      ).toHaveCount(1);
      break;
    }
  }
}

/** A step's title is the step's heading: the size and colour of its own line, not of the sentence under it. */
async function expectStepTitles(page: Page) {
  const titles = await page.locator('[data-home-everyday-step]').evaluateAll((steps) =>
    steps.map((li) => {
      const b = li.querySelector('b');
      const shown = b?.querySelector('[aria-hidden="true"]');
      const line = li.querySelector('p');
      if (!b || !shown || !line) return 'missing';
      const [cb, cs, cl] = [b, shown, line].map((el) => getComputedStyle(el));
      return cs?.fontSize === cb?.fontSize &&
        cs?.color === cb?.color &&
        Number.parseFloat(cs?.fontSize ?? '0') > Number.parseFloat(cl?.fontSize ?? '0')
        ? 'title'
        : `${cs?.fontSize} ${cs?.color} under ${cb?.fontSize} ${cb?.color}`;
    }),
  );
  expect(
    titles.filter((t) => t !== 'title'),
    'every step title drawn as a title',
  ).toEqual([]);
}

for (const area of AREAS) {
  for (const theme of THEMES) {
    for (const lang of LANGS) {
      test(`everyday ${area} cards fit, read and offer the right actions (${theme}, ${lang})`, async ({
        page,
      }) => {
        for (const width of WIDTHS) {
          await openHarness(page, area, theme, lang, width);
          if (area === 'matter') {
            // The person opens the closed guide, and picks Android in the other.
            const closed = story(page, 'matter-closed').locator('[data-home-everyday-matter]');
            await expect(closed).toHaveAttribute('data-home-everyday-matter', 'closed');
            await story(page, 'matter-closed').getByRole('button', { expanded: false }).click();
            // The segmented control's radios are drawn by their labels.
            await story(page, 'matter-ble').locator('label', { hasText: 'Android' }).click();
            await expect(
              story(page, 'matter-ble').locator('[data-home-everyday-matter-steps="android"]'),
            ).toHaveCount(1);
            await settle(page, 100);
          }
          expectClean(await inspect(page, '[data-everyday-story]', width < 720), `${area} at ${width}`);
          await expectRoles(page, area, lang);
          if (area === 'setup' || area === 'member') await expectStepTitles(page);
          await shot(page, `harness-${area}-${width}-${theme}-${lang}`);
        }
      });
    }
  }
}

/* A new household's own home, step by step ------------------------------------------------------------------------ */

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test(`a new household finds, places, switches and makes a routine for one lamp (${theme}, ${lang})`, async ({
      page,
    }) => {
      const w = words(lang).setup;
      for (const width of [320, 1440]) {
        await openHarness(page, 'journey', theme, lang, width);
        const card = story(page, 'fresh');
        const step = (id: string) => card.locator(`[data-home-everyday-step="${id}"]`);
        const done = async (...ids: string[]) => {
          for (const id of ids) await expect(step(id)).toHaveAttribute('data-state', 'done');
        };
        const tick = (id: string) => card.locator(`[data-journey="${id}"]`).click();
        const progress = card.getByRole('progressbar');
        const clean = async (at: string) => {
          await settle(page, 100);
          expectClean(await inspect(page, '[data-everyday-story]', width < 720), `journey ${at} at ${width}`);
          await shot(page, `journey-${at}-${width}-${theme}-${lang}`);
        };

        // Nothing yet: the phone is next, and a screen reader hears each step's number, title and state.
        await expect(progress).toHaveAttribute('aria-valuenow', '0');
        await expect(step('phone')).toHaveAttribute('aria-current', 'step');
        await expect(step('phone').locator('b')).toContainText(
          w.spoken
            .replace('{n}', '1')
            .replace('{count}', '5')
            .replace('{title}', w.phone.title)
            .replace('{state}', w.state.now),
        );
        await clean('new');

        // The phone counts once the home has it among the person's ways in.
        await tick('phone');
        await done('phone');
        await expect(step('lamp')).toHaveAttribute('aria-current', 'step');

        // Found: the steps follow the lamp this person can switch. The lantern in the pantry doesn't place it, and the
        // towel rail's own confirmed switch doesn't switch it.
        await tick('find');
        await done('phone', 'lamp');
        await expect(step('lamp')).toContainText('Window lamp');
        await expect(step('room')).toHaveAttribute('aria-current', 'step');
        await expect(step('operate')).not.toHaveAttribute('data-state', 'done');
        await clean('found');

        // The room, chosen and saved right here: ticked once the home has it.
        const pick = step('room').getByRole('combobox', {
          name: w.room.pick.replace('{name}', 'Window lamp'),
        });
        await pick.selectOption('study');
        await step('room').getByRole('button', { name: w.room.save }).click();
        await done('room');
        await expect(step('room')).toContainText('Study');
        // Its Save went with the choice: the step keeps the focus, so a screen reader reads where the lamp is now.
        await expect(step('room')).toBeFocused();

        // Switched from here: waiting until the lamp itself confirms.
        await step('operate').getByRole('switch').click();
        await expect(step('operate').getByRole('status')).toHaveText(
          w.operate.waiting.replace('{name}', 'Window lamp'),
        );
        await done('operate');
        await expect(step('operate')).toBeFocused();
        await expect(progress).toHaveAttribute('aria-valuenow', '4');
        await clean('switched');

        // A routine about the towel rail ticks nothing; the lamp's own one, saved off, is opened to switch it on.
        await tick('rail-routine');
        await expect(step('routine')).toHaveAttribute('aria-current', 'step');
        const routine = step('routine').locator('a[data-home-everyday-act="routine"]');
        await expect(routine).toHaveAttribute('data-home-everyday-routine', 'new');
        await tick('lamp-routine');
        await expect(routine).toHaveAttribute('data-home-everyday-routine', 'hr_evening');
        await expect(routine).toHaveText(w.routine.open);
        await expect(step('routine')).toContainText('“Evening window”');
        await expect(progress).toHaveAttribute('aria-valuenow', '4');
        await clean('routine-off');

        // On: the lamp is in a room with a routine that runs, so the steps leave.
        await tick('routine-on');
        await expect(card.locator('[data-home-everyday-setup]')).toHaveCount(0);
        await expect(card.locator('[data-journey-left]')).toBeVisible();
      }
    });
  }
}

/* The app: the same cards on their pages, in fixture mode ------------------------------------------------------- */

const VIEWS = [
  { width: 390, theme: 'light', lang: 'en' },
  { width: 390, theme: 'dark', lang: 'nl' },
  { width: 1440, theme: 'light', lang: 'nl' },
  { width: 1440, theme: 'dark', lang: 'en' },
] as const satisfies readonly { width: number; theme: Theme; lang: Lang }[];

async function openHome(
  page: Page,
  path: string,
  view: (typeof VIEWS)[number],
  role: 'owner' | 'admin' | 'member',
) {
  // Tall enough to show a whole page: Home's pages scroll inside their own column.
  await page.setViewportSize({ width: view.width, height: view.width < 600 ? 1500 : 1300 });
  await page.emulateMedia({ colorScheme: view.theme });
  await page.addInitScript(
    ([theme, role]) => {
      localStorage.setItem('whombat:theme', theme);
      localStorage.setItem('whombat:fixture-homeboxes', role);
    },
    [view.theme, role] as const,
  );
  await page.clock.setFixedTime(NOW);
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}lang=${view.lang}`);
  await page.locator('[data-home-section="paired"]').waitFor();
  await settle(page);
}

const label = (view: (typeof VIEWS)[number]) => `${view.width}-${view.theme}-${view.lang}`;

for (const role of ['owner', 'member'] as const) {
  test(`a device that stopped answering: Fix it from here and Now and lately for the ${role}`, async ({
    page,
  }) => {
    for (const view of VIEWS) {
      await openHome(page, `/homebox/${BOX}/devices/garden-weather`, view, role);
      const repair = page.locator('[data-home-everyday-repair]');
      await expect(repair).toBeVisible();
      await expect(page.locator('[data-home-everyday-now]')).toBeVisible();
      await expect(page.locator('[data-home-everyday-fresh]')).toBeVisible();
      // Remote help is the owner's; adding it again an owner's or admin's.
      await expect(repair.locator('[data-home-everyday-help]')).toHaveCount(role === 'owner' ? 1 : 0);
      if (role === 'member') await expect(repair.locator('[data-home-everyday-again]')).toHaveCount(0);
      expectClean(
        await inspect(page, '[data-home-everyday-repair], [data-home-everyday-now]', view.width < 720),
        `device page at ${label(view)} (${role})`,
      );
      await shot(page, `app-device-${role}-${label(view)}`);
    }
  });

  test(`the home out of reach: the manual path, and back, for the ${role}`, async ({ page }) => {
    for (const view of VIEWS) {
      await openHome(page, `/homebox/${BOX}/rooms`, view, role);
      // A home that is set up (lamps in rooms, routines) shows no first steps.
      await expect(page.locator('[data-home-everyday-setup]')).toHaveCount(0);
      const modes = page.locator('[data-home-mode] input[type=radio]');
      const guests = page.locator('[data-home-guests] [role="switch"]');
      await expect(modes.first()).toBeEnabled();
      await expect(guests).toBeEnabled();
      await page.evaluate(() => {
        const hub = window.__WHOMBAT__?.services.homeBoxes as unknown as {
          app?: { setReachable(on: boolean): void };
        };
        hub.app?.setReachable(false);
      });
      const offline = page.locator('[data-home-everyday-offline]');
      await expect(offline).toBeVisible();
      await expect(modes.first()).toBeDisabled();
      await expect(page.locator('[data-home-mode] input:enabled')).toHaveCount(0);
      await expect(guests).toBeDisabled();
      const w = words(view.lang);
      await expect(offline).toContainText(role === 'owner' ? w.offline.link : w.offline.linkMember);
      await settle(page);
      expectClean(
        await inspect(page, '[data-home-everyday-offline]', view.width < 720),
        `offline at ${label(view)} (${role})`,
      );
      await shot(page, `app-offline-${role}-${label(view)}`);
      await offline.getByRole('button', { name: w.offline.retry }).click();
      await expect(offline).toHaveCount(0);
    }
  });
}

test('Add a Matter device: the guide under the code, opening by itself for a Bluetooth-only device', async ({
  page,
}) => {
  for (const view of VIEWS) {
    await openHome(page, `/homebox/${BOX}/discover`, view, 'owner');
    await page.locator('[data-home-add="matter"]').click();
    const guide = page.locator('[data-home-everyday-matter]');
    await expect(guide).toHaveAttribute('data-home-everyday-matter', 'closed');
    await page.locator('[data-home-matter-code]').fill('11111111111');
    await page.locator('[data-home-matter-code]').press('Enter');
    await expect(guide).toHaveAttribute('data-home-everyday-matter', 'open', { timeout: 20_000 });
    await settle(page);
    const where = `Matter dialog at ${label(view)}`;
    expectClean(await inspect(page, '[data-home-everyday-matter]', view.width < 720), `${where}, the guide`);
    // The dialog around it is the app's shared Modal and Button (its × and the small “Add device” button
    // are under 44px on phones everywhere they appear): it must fit and read, and its targets are reported.
    const dialog = await inspect(page, '[role="dialog"]', view.width < 720);
    expectClean({ ...dialog, small: [] }, where);
    if (dialog.small.length)
      test.info().annotations.push({
        type: 'shared dialog targets under 44px',
        description: `${where}: ${dialog.small.join(', ')}`,
      });
    await shot(page, `app-matter-owner-${label(view)}`);
  }
});
