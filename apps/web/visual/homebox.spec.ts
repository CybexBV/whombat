/**
 * A Home box of its own against its mock (docs/design-handoff/home-box/index.html), light and dark, 1440×900: the name
 * menu inside a Home box with the frame's foot and People's count, People for the owner (with a Whombat's jobs open)
 * and for a member, Make an invite, Add a box and Add a Whombat Home. The mock draws its own made-up home (Sanne
 * waiting, Burrow HQ and Riverside as Mara's ways in), not fixture mode's, so the pictures can't be diffed pixel by
 * pixel. Instead each screen's parts are found in both and measured: size, place, spacing, type and colour must match.
 * Left out on purpose: the people's face tones (the app gives each person a tone from their id), and where the
 * frame's foot and a mark's state ring sit, which are the Whombat's own frame's as the app draws them, so moving
 * between a Whombat and a Home box nothing shifts.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import { REPO_ROOT } from '@whombat/visual-tools';
import { expect, openApp, settle, THEMES, type Theme, test } from './support/harness';

const MOCK_FILE = resolve(REPO_ROOT, 'docs/design-handoff/home-box/index.html');
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';

type Prop =
  | 'width'
  | 'height'
  | 'left'
  | 'top'
  | 'text'
  | 'font-size'
  | 'font-weight'
  | 'font-family'
  | 'line-height'
  | 'letter-spacing'
  | 'color'
  | 'background-color'
  | 'border-top-color'
  | 'border-top-width'
  | 'border-top-left-radius'
  | 'padding-top'
  | 'padding-left'
  | 'padding-right'
  | 'padding-bottom'
  | 'box-shadow';

/** One part: where it is in the mock and in the app, and what of it must match. */
type Probe = readonly [label: string, mock: string, app: string, props: readonly Prop[]];

const BOX_SIZE: readonly Prop[] = ['width', 'height'];
const TYPE: readonly Prop[] = ['font-size', 'font-weight', 'color'];
const SURFACE: readonly Prop[] = ['background-color', 'border-top-color', 'border-top-left-radius'];

async function read(page: Page, selector: string, props: readonly Prop[]) {
  const found = page.locator(selector).first();
  await found.waitFor({ state: 'attached', timeout: 10_000 });
  return found.evaluate((el, props) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const out: Record<string, string | number> = {};
    for (const p of props) {
      if (p === 'width') out[p] = r.width;
      else if (p === 'height') out[p] = r.height;
      else if (p === 'left') out[p] = r.left;
      else if (p === 'top') out[p] = r.top;
      else if (p === 'text') out[p] = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      else out[p] = cs.getPropertyValue(p);
    }
    return out;
  }, props);
}

async function compare(mock: Page, app: Page, probes: readonly Probe[]) {
  for (const [label, inMock, inApp, props] of probes) {
    const want = await read(mock, inMock, props);
    const got = await read(app, inApp, props);
    for (const p of props) {
      const w = want[p];
      const g = got[p];
      if (typeof w === 'number' && typeof g === 'number')
        expect.soft(Math.abs(g - w), `${label}: ${p} is ${g}, the mock's ${w}`).toBeLessThanOrEqual(0.5);
      else expect.soft(g, `${label}: ${p}`).toBe(w);
    }
  }
}

async function openMock(page: Page, screen: string, theme: Theme) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`${pathToFileURL(MOCK_FILE).href}?screen=${screen}&theme=${theme}&shot=1`);
  await page.evaluate(() => document.fonts.ready);
}

async function openHomeApp(page: Page, path: string, theme: Theme, who: 'owner' | 'member' = 'owner') {
  await page.addInitScript((w) => localStorage.setItem('whombat:fixture-homeboxes', w), who);
  await openApp(page, { path, theme });
}

/** The app's open name menu: the list the switcher controls. */
async function menuOf(app: Page): Promise<string> {
  const id = await app
    .locator('[data-whombat-switcher][aria-expanded="true"]')
    .first()
    .getAttribute('aria-controls');
  return `[id="${id}"]`;
}

const DIALOG: readonly Probe[] = [
  ['dialog', '.dlg', '[role="dialog"]', [...BOX_SIZE.slice(0, 1), 'padding-top', 'padding-left', ...SURFACE]],
  ['dialog title', '.dlg h2', '[role="dialog"] h2', [...TYPE, 'letter-spacing']],
];

test.skip(!existsSync(MOCK_FILE), 'the design references are not in this checkout');

for (const theme of THEMES) {
  test(`the name menu in a Home box, its foot and People's count (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'home', theme);
    await openHomeApp(page, `/homebox/${BOX}`, theme);
    await page.locator('[data-homebox-me]').waitFor();
    await page.locator('[data-home-join-count]').waitFor();
    await page.locator('[data-whombat-switcher]').first().click();
    await settle(page);
    const menu = await menuOf(page);
    await compare(mock, page, [
      ['menu', '.menu', menu, ['width', 'padding-top', 'padding-left', ...SURFACE]],
      [
        'homes kicker',
        '.menu h2:has-text("Your homes")',
        `${menu} h2:has-text("Your homes")`,
        [...BOX_SIZE, ...TYPE, 'letter-spacing'],
      ],
      [
        'home row',
        '.menu .mrow.here',
        `${menu} [data-homebox]`,
        [...BOX_SIZE, 'left', 'background-color', 'border-top-left-radius'],
      ],
      [
        'home mark',
        '.menu .mrow.here .mark',
        `${menu} [data-homebox] > span:first-child`,
        [...BOX_SIZE, 'background-color', 'color'],
      ],
      [
        'home state dot',
        '.menu .mrow.here .mark .st',
        `${menu} [data-homebox] > span:first-child > span`,
        [...BOX_SIZE, 'background-color'],
      ],
      ['home name', '.menu .mrow.here b', `${menu} [data-homebox] b`, [...TYPE, 'text']],
      ['home line', '.menu .mrow.here small', `${menu} [data-homebox] small`, [...TYPE, 'text']],
      [
        'the Whombat carrying it',
        '.menu .mrow:has-text("Burrow HQ") small',
        `${menu} button:has-text("Burrow HQ") small`,
        [...TYPE, 'text'],
      ],
      [
        'People count',
        '.side .navRow .badge',
        '[data-home-join-count]',
        [...BOX_SIZE, ...TYPE, 'background-color'],
      ],
      ['foot face', '.side .me .av', '[data-homebox-me] > span:first-child', [...BOX_SIZE, 'left']],
      ['foot name', '.side .me b', '[data-homebox-me] b', TYPE],
      ['foot role', '.side .me small', '[data-homebox-me] small', [...TYPE, 'text']],
    ]);
  });

  test(`People, the owner, with a Whombat's jobs open (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'people-jobs', theme);
    await openHomeApp(page, `/homebox/${BOX}/people`, theme);
    await page.locator('[data-home-joins]').waitFor();
    await page.locator('[data-home-you] [data-home-jobs-toggle]').first().click();
    await page.locator('[data-home-jobs]').waitFor();
    await settle(page);
    const you = '[data-home-you] > div:nth-child(2)';
    const join = '[data-home-join]';
    await compare(mock, page, [
      ['title', '.ptitle', '[data-home-people] h1', [...BOX_SIZE, 'left', 'top', ...TYPE, 'letter-spacing']],
      ['lead', '.lead', '[data-home-people] header p', [...BOX_SIZE, 'left', 'top', ...TYPE]],
      [
        'section label',
        '.page h2.label',
        '[data-home-people] h2',
        [...BOX_SIZE, 'left', 'top', ...TYPE, 'letter-spacing'],
      ],
      ['hint', '.page .hint', '[data-home-joins] p', ['height', 'left', 'top', ...TYPE]],
      [
        'join card',
        'section[aria-label="Waiting to join"] .card',
        '[data-home-joins] > div:nth-child(3)',
        [...BOX_SIZE, 'left', 'top', ...SURFACE],
      ],
      [
        'join face',
        'section[aria-label="Waiting to join"] .av',
        `${join} > span:first-child`,
        [...BOX_SIZE, 'left', 'top', 'font-size', 'font-weight'],
      ],
      [
        'join name',
        'section[aria-label="Waiting to join"] .rtitle',
        `${join} > span:nth-child(2) > span:first-child`,
        [...TYPE, 'top'],
      ],
      [
        'join code',
        '.code',
        '[data-home-join-code]',
        [...BOX_SIZE, 'left', 'top', ...TYPE, 'letter-spacing', 'background-color'],
      ],
      ['join code label', '.code span', '[data-home-join-code] span', TYPE],
      [
        'yes, as member',
        '.rbtns .btn.p',
        '[data-home-join-approve="member"]',
        [...BOX_SIZE, 'top', ...TYPE, 'background-color'],
      ],
      [
        'yes, as admin',
        '.rbtns .btn:has-text("Yes, as admin")',
        '[data-home-join-approve="admin"]',
        [...BOX_SIZE, 'top', ...TYPE, 'border-top-color'],
      ],
      ['no', '.rbtns .btn:has-text("No")', '[data-home-join-refuse]', [...BOX_SIZE, 'top']],
      ['you card', 'section[aria-label="You"] .card', you, ['left', 'top', 'width', ...SURFACE]],
      ['you row', 'section[aria-label="You"] .card > .row', `${you} > div:first-child`, [...BOX_SIZE, 'top']],
      [
        'you face',
        'section[aria-label="You"] .card > .row .av',
        `${you} > div:first-child > span:first-child`,
        [...BOX_SIZE, 'left', 'top'],
      ],
      [
        'your name',
        'section[aria-label="You"] .card > .row .rtitle',
        '[data-home-you-name]',
        [...TYPE, 'left', 'top'],
      ],
      [
        'your role',
        'section[aria-label="You"] .card > .row .rmeta',
        '[data-home-you-name] + span',
        [...TYPE, 'text'],
      ],
      [
        'rename',
        '.rbtns .btn:has-text("Rename")',
        '[data-home-rename]',
        [...BOX_SIZE, 'left', 'top', ...TYPE, 'border-top-color', 'border-top-left-radius'],
      ],
      ['your ways label', '.cardsub .label', `${you} > div > h3`, ['height', 'left', 'top', ...TYPE]],
      [
        'first way',
        'section[aria-label="You"] .way',
        '[data-home-you] [data-home-way]',
        ['height', 'left', 'top'],
      ],
      [
        'way tile',
        'section[aria-label="You"] .way .tile',
        '[data-home-you] [data-home-way] > span:first-child',
        [...BOX_SIZE, 'left', 'top', 'background-color', 'border-top-left-radius'],
      ],
      [
        'way does',
        'section[aria-label="You"] .way .rdoes',
        '[data-home-you] [data-home-way] > span:nth-child(2) > span:nth-child(3)',
        [...TYPE, 'top'],
      ],
      [
        'what it may do',
        'section[aria-label="You"] .way .btn[aria-expanded="true"]',
        '[data-home-jobs-toggle][aria-expanded="true"]',
        [...BOX_SIZE, 'top', ...TYPE],
      ],
      [
        'way remove',
        'section[aria-label="You"] .way .btn:has-text("Remove")',
        '[data-home-you] [data-home-way-remove]',
        [...BOX_SIZE, 'left', 'top'],
      ],
      [
        'jobs panel',
        '.jobs',
        '[data-home-jobs]',
        [...BOX_SIZE, 'left', 'top', 'background-color', 'border-top-left-radius', 'padding-left'],
      ],
      [
        'jobs label',
        '.jobs .label',
        '[data-home-jobs] fieldset > span:first-child',
        ['height', 'left', 'top', ...TYPE],
      ],
      [
        'first job',
        '.jobs .job',
        '[data-home-jobs] fieldset > div:nth-child(2)',
        [...BOX_SIZE, 'left', 'top'],
      ],
      ['job name', '.jobs .job b', '[data-home-jobs] b', [...TYPE, 'text']],
      ['job line', '.jobs .job small', '[data-home-jobs] small', [...TYPE, 'text']],
      [
        'job switch',
        '.jobs .job .tg',
        '[data-home-jobs] [role="switch"]',
        [...BOX_SIZE, 'left', 'background-color'],
      ],
    ]);
    await compare(mock, page, [
      [
        'this one',
        '.chip',
        '[data-home-this-one]',
        [...BOX_SIZE, ...TYPE, 'letter-spacing', 'background-color'],
      ],
      [
        'a person',
        '.person:nth-child(2) > .row',
        '[data-home-person][data-home-role="admin"] > div:first-child',
        ['height', 'padding-left'],
      ],
      [
        'role select',
        '.person .sel',
        '[data-home-role-select]',
        [
          'height',
          'font-size',
          'font-weight',
          'background-color',
          'border-top-color',
          'border-top-left-radius',
        ],
      ],
      ['person remove', '.person:nth-child(2) .rbtns .btn', '[data-home-person-remove]', BOX_SIZE],
      [
        'their ways',
        '.person:nth-child(2) .ways.under',
        '[data-home-person][data-home-role="admin"] ul',
        ['left', 'width', 'padding-left'],
      ],
      [
        'invite tile',
        'section[aria-label="Invites"] .tile',
        '[data-home-invite] > span:first-child',
        [...BOX_SIZE, 'background-color'],
      ],
      [
        'invite title',
        'section[aria-label="Invites"] .rtitle',
        '[data-home-invite] > span:nth-child(2) > span:first-child',
        [...TYPE, 'text'],
      ],
      [
        'invite meta',
        'section[aria-label="Invites"] .rmeta',
        '[data-home-invite] > span:nth-child(2) > span:nth-child(2)',
        [...TYPE, 'text'],
      ],
      ['make an invite', '.shead .btn', '[data-home-invite-make]', [...BOX_SIZE, ...TYPE]],
    ]);
  });

  test(`People, a member (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'people-member', theme);
    await openHomeApp(page, `/homebox/${BOX}/people`, theme, 'member');
    await page.locator('[data-home-leave]').waitFor();
    await settle(page);
    await compare(mock, page, [
      ['others hidden', '.page .hint', '[data-home-everyone] p', [...TYPE, 'text']],
      [
        'their row',
        'section[aria-label^="Everyone"] .card > .row',
        '[data-home-everyone] [data-home-person] > div',
        ['height', 'padding-left'],
      ],
      ['leave', '.btn.bad', '[data-home-leave]', [...BOX_SIZE, ...TYPE, 'border-top-color', 'text']],
      ['foot role', '.side .me small', '[data-homebox-me] small', [...TYPE, 'text']],
    ]);
  });

  test(`Make an invite (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'invite', theme);
    await openHomeApp(page, `/homebox/${BOX}/people`, theme);
    await page.locator('[data-home-invite-make]').click();
    await page.locator('[data-home-invite-form]').waitFor();
    await settle(page);
    await compare(mock, page, [
      ...DIALOG,
      ['dialog line', '.dlg p', '[role="dialog"] h2 + p', [...TYPE, 'line-height', 'text']],
      ['field label', '.dlg .flabel', '[role="dialog"] label', [...TYPE, 'height']],
      ['for', '.dlg .fsel', '[data-home-invite-for]', [...BOX_SIZE, 'font-size', 'font-weight', ...SURFACE]],
      [
        'to add',
        '.dlg .seg',
        '[role="dialog"] fieldset',
        [...BOX_SIZE, 'background-color', 'border-top-color'],
      ],
      [
        'to add, picked',
        '.dlg .seg span.on',
        '[role="dialog"] fieldset label:has(:checked)',
        ['height', 'font-size', 'font-weight', 'color', 'background-color'],
      ],
      ['lasts', '.dlg .fsel[style*="160"]', '[data-home-invite-days]', [...BOX_SIZE, 'font-size']],
      [
        'make the invite',
        '.dlg .foot .btn.p',
        '[role="dialog"] button[type="submit"]',
        ['height', 'font-size', 'font-weight', 'background-color'],
      ],
      [
        'cancel',
        '.dlg .foot .btn:not(.p)',
        '[role="dialog"] button:has-text("Cancel")',
        ['height', 'font-size'],
      ],
    ]);
  });

  test(`Add a box, then Add a Whombat Home (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'add', theme);
    await openHomeApp(page, '/', theme);
    await page.locator('[data-whombat-switcher]').first().click();
    await page.getByRole('button', { name: 'Add a box' }).click();
    await page.locator('[data-add-box="choose"]').waitFor();
    await settle(page);
    await compare(mock, page, [
      ...DIALOG,
      [
        'a Whombat',
        '.choice',
        '[data-add-box-choice="whombat"]',
        [...BOX_SIZE, 'padding-top', 'padding-left', ...SURFACE],
      ],
      [
        'its mark',
        '.choice .ci',
        '[data-add-box-choice="whombat"] > span:first-child',
        [...BOX_SIZE, 'background-color'],
      ],
      ['a Whombat Home', '.choice:nth-child(2)', '[data-add-box-choice="home"]', BOX_SIZE],
      [
        'its house',
        '.choice .ci.home',
        '[data-add-box-choice="home"] > span:first-child',
        [...BOX_SIZE, 'background-color', 'color'],
      ],
      [
        'choice title',
        '.choice b',
        '[data-add-box-choice] > span:nth-child(2) > span:first-child',
        [...TYPE, 'text'],
      ],
      [
        'choice line',
        '.choice small',
        '[data-add-box-choice] > span:nth-child(2) > span:nth-child(2)',
        [...TYPE, 'line-height'],
      ],
      ['go on', '.choice .go svg', '[data-add-box-choice] > svg', [...BOX_SIZE, 'color', 'left']],
    ]);

    await openMock(mock, 'add-home', theme);
    await page.locator('[data-add-box-choice="home"]').click();
    await page.locator('[data-add-box-found]').waitFor();
    await settle(page);
    const letters = 'div:has(> [data-add-box-letters]) > span';
    await compare(mock, page, [
      ...DIALOG,
      ['found', '.dlg .found', '[data-add-box-found]', [...BOX_SIZE, 'padding-left', ...SURFACE]],
      [
        'found mark',
        '.dlg .found .mark',
        '[data-add-box-found] > span:first-child',
        [...BOX_SIZE, 'background-color', 'color'],
      ],
      ['found where', '.dlg .found b', '[data-add-box-found] b', [...TYPE, 'text']],
      ['found owner', '.dlg .found small', '[data-add-box-found] small', [...TYPE, 'text']],
      [
        'letters label',
        '.dlg .field:has(.letters) .flabel',
        'label[for]:has-text("six letters")',
        [...TYPE, 'text'],
      ],
      ['a letter', '.dlg .letter', letters, [...BOX_SIZE, 'font-size', ...SURFACE]],
      ['the fourth letter', '.dlg .letter.gap', `${letters} >> nth=3`, ['width']],
      [
        'note',
        '.dlg .note',
        '[role="dialog"] p:has-text("only carries them")',
        [
          'padding-top',
          'padding-left',
          'font-size',
          'line-height',
          'color',
          'background-color',
          'border-top-left-radius',
        ],
      ],
      ['invite link', '.dlg .txtbtn', '[data-add-box-invite]', [...TYPE, 'height']],
      [
        'join',
        '.dlg .foot .btn.p',
        '[role="dialog"] button[type="submit"]',
        ['height', 'font-size', 'font-weight'],
      ],
    ]);
    // The fourth letter sits a group's gap after the third, as the Home box shows them (KXQ MTR).
    const gap = async (p: Page, all: string) =>
      p.locator(all).evaluateAll((els) => {
        const [c, d] = [els[2]?.getBoundingClientRect(), els[3]?.getBoundingClientRect()];
        return c && d ? d.left - c.right : -1;
      });
    expect.soft(await gap(page, letters)).toBe(await gap(mock, '.dlg .letter'));
  });
}
