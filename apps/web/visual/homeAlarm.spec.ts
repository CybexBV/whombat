/**
 * The alarm on Home and the owner's alarm setup (Home API 2.34), drawn by the harness (`/visual/homeAlarm.html`: Brook
 * End, an invented home, over a stand-in Home box that never drives anything) in light and dark, English and Dutch, at
 * 390 (a phone) and 1440 (a desktop), and at twice the text size: a member's card beside Around the house with only
 * their own buttons, the arm sheet naming what is missing, the owner's card with an incident to acknowledge and what
 * stands before live equipment, the setup with its sheets and Home's review, a setup from scratch, through a Whombat,
 * the session away and a Home box at 2.33; and a gate added from scratch, a zone's own settings and a siren's partitions.
 *
 * There are no baselines: these check what a picture can't promise by itself. Nothing is wider than the screen, no
 * control's words spill out of it, every control is a 44px target on a phone, text keeps WCAG AA contrast in both
 * themes, the alarm card is drawn as Around the house is, it always says it is a rehearsal, and focus goes to a sheet's
 * title and back to the button that opened it. Every state is also saved to `tmp/visual/home-alarm/` to look at.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { fillWords, homeAlarmFeedbackText, homeAlarmWords } from '@whombat/client/home-box-app';
import { expect, OUT, settle, THEMES, type Theme, test } from './support/harness';

const SHOTS = resolve(OUT, 'home-alarm');
mkdirSync(SHOTS, { recursive: true });

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const WIDTHS = [390, 1440] as const;
type Area = 'home' | 'owner' | 'relay' | 'offline' | 'older' | 'settings' | 'start';
const CARD = '[data-household-card="alarm"]';
const AROUND = '[data-household-card="around"]';
const SETUP = '[data-household-card="alarm-setup"]';
const sheet = (name: string) => `[data-household-sheet="${name}"]`;

const wordsOf = (lang: Lang) => homeAlarmWords(lang === 'nl' ? 'nl-NL' : 'en');
type Words = ReturnType<typeof wordsOf>;
const of = (w: Words, action: string, name: string) => fillWords(w.act.of, { action, name });
const changeOf = (w: Words, name: string) => fillWords(w.setup.of, { action: w.setup.change, name });
const valueLabel = (w: Words, device: string, value: string) =>
  fillWords(w.setup.pick.value, { device, value });

async function openHarness(page: Page, area: Area, theme: Theme, lang: Lang, width: number, big = false) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`/visual/homeAlarm.html?area=${area}&theme=${theme}&lang=${lang}`);
  if (big) await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await page.locator(`[data-home-alarm-area="${area}"]`).waitFor();
  if (area === 'settings')
    await page.locator(`${SETUP} [data-household-row^="alarm-setup-zone:"]`).first().waitFor();
  else if (area === 'start') await page.locator('[data-household-notice="alarm-setup-none"]').waitFor();
  else if (area !== 'older' && area !== 'offline')
    await page.locator(`${CARD} [data-household-row^="alarm-partition:"]`).first().waitFor();
  await settle(page);
}

async function shot(page: Page, name: string) {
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
      const name = (el: Element) =>
        `${el.tagName.toLowerCase()} “${((el.textContent ?? '').trim() || (el.getAttribute('aria-label') ?? '')).replace(/\s+/g, ' ').slice(0, 48)}”`;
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
        (el) => el.matches('button, a[href], select, input, textarea, [role="radio"]') && !hidden(el),
      );
      const spilled = controls
        .filter((el) => !el.matches('input, textarea, select'))
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map(name);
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
          if (el.closest(':disabled, [aria-disabled="true"]')) continue;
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

type Prop =
  | 'font-size'
  | 'font-weight'
  | 'color'
  | 'background-color'
  | 'border-top-color'
  | 'border-top-left-radius';
const TYPE: readonly Prop[] = ['font-size', 'font-weight', 'color'];
const SURFACE: readonly Prop[] = ['background-color', 'border-top-color', 'border-top-left-radius'];

async function styleOf(found: Locator, props: readonly Prop[]) {
  return found.first().evaluate((el, props) => {
    const cs = getComputedStyle(el);
    const out: Record<string, string> = {};
    for (const p of props) out[p] = cs.getPropertyValue(p);
    return out;
  }, props);
}

/** The alarm card drawn as Around the house beside it: the same computed styles. */
async function expectDrawnAsAround(page: Page, where: string) {
  const pairs: [string, Locator, Locator, readonly Prop[]][] = [
    ['card', page.locator(CARD), page.locator(AROUND), SURFACE],
    ['title', page.locator(`${CARD} h2`), page.locator(`${AROUND} h2`), TYPE],
    [
      'row title',
      page.locator(`${CARD} [data-household-row] strong`),
      page.locator(`${AROUND} [data-household-row] strong`),
      TYPE,
    ],
  ];
  for (const [label, mine, theirs, props] of pairs) {
    const [got, want] = [await styleOf(mine, props), await styleOf(theirs, props)];
    expect.soft(got, `${where}: the alarm ${label} drawn as Around the house`).toEqual(want);
  }
}

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test(`a member's alarm card fits, reads and offers only their own buttons (${theme}, ${lang})`, async ({
      page,
    }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        const where = `home at ${width}, ${theme}, ${lang}`;
        await openHarness(page, 'home', theme, lang, width);
        await expect(page.locator('[data-household-notice="alarm-rehearsal"]')).toContainText(
          w.rehearsal.shadow,
        );
        await expect(page.locator(CARD)).toContainText(w.rehearsal.tag);
        await expect(
          page.getByRole('button', { name: of(w, w.act.arm, 'House'), exact: true }),
        ).toBeEnabled();
        await expect(
          page.getByRole('button', { name: of(w, w.act.disarm, 'House'), exact: true }),
        ).toHaveCount(0);
        await expect(
          page.getByRole('button', {
            name: of(w, w.act.disarm, 'Garage and the workshop behind it'),
            exact: true,
          }),
        ).toHaveCount(0);
        await expect(
          page.getByRole('button', { name: of(w, w.act.open, 'Garden gate'), exact: true }),
        ).toBeEnabled();
        await expect(page.locator('[data-alarm-gaps]')).toHaveCount(0);
        expectClean(await inspect(page, CARD, width < 720), where);
        await expectDrawnAsAround(page, where);
        await shot(page, `home-${width}-${theme}-${lang}`);

        // Arming: nothing chosen for the member, what is missing said, and focus back on Close.
        const arm = page.getByRole('button', { name: of(w, w.act.arm, 'House'), exact: true });
        await arm.click();
        const armSheet = page.locator(sheet('alarm-arm'));
        await expect(armSheet.locator('h2')).toBeFocused();
        await expect(armSheet.locator('input:checked')).toHaveCount(0);
        await armSheet.getByRole('button', { name: w.arm.send, exact: true }).click();
        await expect(armSheet).toContainText(w.arm.chooseMode);
        await armSheet.getByRole('radio', { name: w.modes.armed_away }).check();
        await expect(armSheet.locator('[data-alarm-arm-blockers]')).toContainText('Study window');
        await settle(page, 150);
        expectClean(await inspect(page, sheet('alarm-arm'), width < 720), `${where}, arming`);
        await shot(page, `arm-${width}-${theme}-${lang}`);
        await page.keyboard.press('Escape');
        await expect(armSheet).toHaveCount(0);
        await expect(arm).toBeFocused();
      }
    });

    test(`the owner's alarm card and setup fit and read (${theme}, ${lang})`, async ({ page }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        const where = `owner at ${width}, ${theme}, ${lang}`;
        await openHarness(page, 'owner', theme, lang, width);
        await expect(page.locator('[data-household-notice^="alarm-need:"]').first()).toBeVisible();
        await expect(page.locator('[data-alarm-latch]')).toHaveCount(1);
        await expect(page.locator('[data-alarm-gaps] li')).toHaveCount(6);
        expectClean(await inspect(page, CARD, width < 720), where);
        await shot(page, `owner-${width}-${theme}-${lang}`);

        await openHarness(page, 'settings', theme, lang, width);
        const setup = page.locator(SETUP);
        await expect(setup.locator('[data-household-notice="alarm-setup-rehearsal"]')).toContainText(
          w.rehearsal.shadow,
        );
        await expect(setup.getByRole('button', { name: w.setup.toOff, exact: true })).toBeEnabled();
        await expect(setup.getByRole('button', { name: w.setup.undo })).toBeEnabled();
        expectClean(await inspect(page, SETUP, width < 720), `setup at ${width}, ${theme}, ${lang}`);
        await shot(page, `setup-${width}-${theme}-${lang}`);

        // A partition's delays and remote disarm, in their sheet.
        const change = setup.getByRole('button', {
          name: fillWords(w.setup.of, { action: w.setup.change, name: 'House' }),
        });
        await change.click();
        await expect(page.locator(sheet('alarm-setup-partition')).locator('h2')).toBeFocused();
        await settle(page, 150);
        expectClean(
          await inspect(page, sheet('alarm-setup-partition'), width < 720),
          `${where}, a partition`,
        );
        await shot(page, `partition-${width}-${theme}-${lang}`);
        await page.keyboard.press('Escape');

        // A zone from the home's own values: nothing chosen, what is missing said.
        await setup.getByRole('button', { name: w.setup.add.zone }).click();
        const pick = page.locator(sheet('alarm-setup-pick-zone'));
        await pick.locator('input[type="radio"]').first().waitFor();
        await expect(pick.locator('input:checked')).toHaveCount(0);
        await pick.getByRole('button', { name: w.setup.add.add, exact: true }).click();
        await expect(pick).toContainText(w.setup.pick.choose);
        await settle(page, 150);
        expectClean(await inspect(page, sheet('alarm-setup-pick-zone'), width < 720), `${where}, a zone`);
        await shot(page, `zone-${width}-${theme}-${lang}`);
        await page.keyboard.press('Escape');

        // A change, Home's review, and a save that is always switched off.
        await setup
          .getByRole('button', {
            name: fillWords(w.setup.of, { action: w.setup.bypassable, name: 'Front door' }),
          })
          .click();
        await expect(setup.locator('[data-household-notice="alarm-setup-changed"]')).toBeVisible();
        await expect(setup.getByRole('button', { name: w.setup.toOff, exact: true })).toHaveCount(0);
        await setup.getByRole('button', { name: w.setup.review, exact: true }).click();
        const review = page.locator(sheet('alarm-setup-review'));
        await expect(review).toContainText(w.setup.preview.offLine);
        await settle(page, 150);
        expectClean(await inspect(page, sheet('alarm-setup-review'), width < 720), `${where}, the review`);
        await shot(page, `review-${width}-${theme}-${lang}`);
        await review.getByRole('button', { name: w.setup.preview.save, exact: true }).click();
        await expect(review).toHaveCount(0);
        await expect(setup).toContainText(w.setup.saved.save);
      }
    });
    test(`a gate from scratch, a zone's settings and a siren's partitions fit and read (${theme}, ${lang})`, async ({
      page,
    }) => {
      const w = wordsOf(lang);
      const o = { locale: lang === 'nl' ? 'nl-NL' : 'en' };
      for (const width of WIDTHS) {
        const where = `setup parts at ${width}, ${theme}, ${lang}`;
        await openHarness(page, 'settings', theme, lang, width);
        const setup = page.locator(SETUP);

        // A gate from scratch: nothing chosen for the owner, what is missing said, nobody given a right.
        await setup.getByRole('button', { name: w.setup.add.access, exact: true }).click();
        const door = page.locator(sheet('alarm-setup-access'));
        await expect(door.locator('h2')).toBeFocused();
        await expect(door.getByRole('radio', { name: w.setup.gateKind, exact: true })).not.toBeChecked();
        await expect(door.getByRole('radio', { name: w.setup.lockKind, exact: true })).not.toBeChecked();
        await door.getByRole('button', { name: w.setup.add.add, exact: true }).click();
        await expect(door).toContainText(w.setup.door.choose.kind);
        await door.getByLabel(w.setup.name, { exact: true }).fill('Garden gate');
        await door.getByRole('radio', { name: w.setup.gateKind, exact: true }).check();
        await door.getByRole('radio', { name: valueLabel(w, 'Garden gate motor', 'Position') }).check();
        // A valve or a sounder already in use is never offered; the gate's position is, as 0 open and 100 closed.
        await door.getByRole('radio', { name: w.setup.door.gate.position, exact: true }).check();
        const closed = homeAlarmFeedbackText({ sense: 'open', securedWhen: false }, 'gate', o);
        await door
          .getByRole('radio', {
            name: `${valueLabel(w, 'Garden gate motor', 'Closed')} · ${closed}`,
            exact: true,
          })
          .check();
        await door.getByRole('radio', { name: valueLabel(w, 'Gate safety beam', 'Beam') }).check();
        await expect(door.locator('[data-alarm-setup-no-rights]')).toContainText(w.setup.door.rights);
        await settle(page, 150);
        expectClean(await inspect(page, sheet('alarm-setup-access'), width < 720), `${where}, a gate`);
        await shot(page, `access-${width}-${theme}-${lang}`);
        await door.getByRole('button', { name: w.setup.add.add, exact: true }).click();
        await expect(door).toHaveCount(0);
        await expect(setup.getByRole('button', { name: changeOf(w, 'Garden gate') })).toBeVisible();
        await expect(setup.locator('[data-household-notice="alarm-setup-changed"]')).toBeVisible();
        await expect(setup.locator('[data-alarm-setup-problems]')).toHaveCount(0);
        await expect(setup.getByRole('button', { name: w.setup.review, exact: true })).toBeEnabled();
        expectClean(await inspect(page, SETUP, width < 720), `${where}, with the gate`);
        await shot(page, `setup-gate-${width}-${theme}-${lang}`);

        // A zone's own settings: its modes, its sensor's own tamper input, how long it may stay silent.
        await setup.getByRole('button', { name: changeOf(w, 'Front door') }).click();
        const zone = page.locator(sheet('alarm-setup-zone'));
        await expect(zone.locator('h2')).toBeFocused();
        await expect(
          zone.getByRole('radio', { name: valueLabel(w, 'Front door contact', 'Tamper') }),
        ).toBeVisible();
        await zone.getByRole('checkbox', { name: w.setup.zone.supervised, exact: true }).check();
        await expect(zone.getByLabel(w.setup.zone.supervisionS, { exact: true })).toHaveValue('3600');
        await settle(page, 150);
        expectClean(await inspect(page, sheet('alarm-setup-zone'), width < 720), `${where}, a zone`);
        await shot(page, `zone-settings-${width}-${theme}-${lang}`);
        await page.keyboard.press('Escape');
        await expect(zone).toHaveCount(0);

        // A siren's partitions, each its own choice.
        await setup.getByRole('button', { name: changeOf(w, 'Hall siren') }).click();
        const siren = page.locator(sheet('alarm-setup-siren'));
        await expect(siren.getByRole('checkbox')).toHaveCount(2);
        await settle(page, 150);
        expectClean(await inspect(page, sheet('alarm-setup-siren'), width < 720), `${where}, a siren`);
        await shot(page, `siren-${width}-${theme}-${lang}`);
        await page.keyboard.press('Escape');
      }
    });
  }
}

test('a setup from scratch names what is missing', async ({ page }) => {
  const w = wordsOf('en');
  for (const width of WIDTHS) {
    await openHarness(page, 'start', 'light', 'en', width);
    expectClean(await inspect(page, SETUP, width < 720), `start at ${width}`);
    await page.getByRole('button', { name: w.setup.start, exact: true }).click();
    const form = page.locator(sheet('alarm-setup-partition'));
    await expect(form.locator('input:checked')).toHaveCount(0);
    await form.getByRole('button', { name: w.setup.add.add, exact: true }).click();
    await expect(form).toContainText(w.setup.newPartition.chooseMode);
    await settle(page, 150);
    expectClean(
      await inspect(page, sheet('alarm-setup-partition'), width < 720),
      `start at ${width}, a partition`,
    );
    await shot(page, `start-${width}`);
  }
});

test('at twice the text size everything still fits on a phone', async ({ page }) => {
  for (const theme of THEMES) {
    for (const area of ['home', 'owner', 'settings'] as const) {
      await openHarness(page, area, theme, 'nl', 390, true);
      const scope = area === 'settings' ? SETUP : CARD;
      expectClean(await inspect(page, scope, true), `${area}, large text, ${theme}`);
      await shot(page, `${area}-large-${theme}`);
    }
  }
});

test('through a Whombat it still says it is a rehearsal, away nothing is offered, and 2.33 shows no alarm', async ({
  page,
}) => {
  const w = wordsOf('en');
  for (const width of WIDTHS) {
    await openHarness(page, 'relay', 'light', 'en', width);
    await expect(page.locator('[data-household-notice="alarm-rehearsal"]')).toContainText(w.rehearsal.shadow);
    expectClean(await inspect(page, CARD, width < 720), `relay at ${width}`);
    await shot(page, `relay-${width}`);

    await openHarness(page, 'offline', 'dark', 'en', width);
    await settle(page, 300);
    await expect(page.locator(`${CARD} button`)).toHaveCount(0);
    await shot(page, `offline-${width}`);

    await openHarness(page, 'older', 'dark', 'en', width);
    await settle(page, 300);
    await expect(page.locator(CARD)).toHaveCount(0);
    await expect(page.locator(AROUND)).toHaveCount(1);
    await shot(page, `older-${width}`);
  }
});
