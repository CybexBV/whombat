// @vitest-environment jsdom
/**
 * The owner's equipment review on the web (Home API 2.37), against the made-up Home box answering `equipment.review`
 * for invented equipment: only the owner on the home network of a 2.37 Home box sees it, and nobody else is asked;
 * nothing is chosen for the owner, and a form with problems sends nothing and says what to fix; the preview shows the
 * serial masked and every write's bounds, and Confirm waits for each part to be ticked; a refusal, a change on the Home
 * box, a failed check and a lost answer each say so and send nothing again; a route change forgets what was typed; and
 * the card in Dutch. The words and the steps themselves are the client's (`equipmentReview*.test.ts*`).
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  fillWords,
  type HomeAppApi,
  type HomeRole,
  homeEquipmentReviewWords,
} from '@whombat/client/home-box-app';
import { createDemoEquipment } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomeBoxHere } from '../homeBoxApp/context';
import { EquipmentReview } from './HomeEquipmentReview';

afterEach(cleanup);

type Input = { action: string } & Record<string, unknown>;
type LiveEvent = Parameters<Parameters<HomeBoxHere['connection']['onLive']>[0]>[0];
type HomeRoute = Extract<HomeBoxHere['state'], { phase: 'open' }>['route'];

const BOX = '12D3KooWEquipmentReviewTestBoxAaaaaaaaaaaaaaaaaaaa';
const W = homeEquipmentReviewWords('en');
const NL = homeEquipmentReviewWords('nl');
/** What the owner reads off the made-up car charger, and the request that makes. */
const EQUIPMENT_REQUEST = {
  device: 'car-charger',
  revision: 41,
  profile: 'victron-evcs-32a-v2',
  identity: { model: '49187', serial: 'HQ2231XYZ7Q', firmware: '1.27' },
  writes: ['charging', 'current'],
} as const;
const SERIAL = EQUIPMENT_REQUEST.identity.serial;

interface Scene {
  role?: HomeRole | null;
  route?: HomeRoute;
  minor?: number;
  connected?: boolean;
  locale?: string;
}

/** A stand-in for the Home box open now, with the made-up equipment behind its calls. */
function show(first: Scene = {}, lose = () => false) {
  const box = createDemoEquipment({ now: () => Date.now() });
  const sent: Input[] = [];
  const listeners = new Set<(event: LiveEvent) => void>();
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call !== 'equipment.review') throw new Error(`unexpected call ${call}`);
      sent.push(input);
      if (input.action === 'confirm' && lose()) throw new Error('the answer was lost on the way');
      return box.answer(input, { person: 'hp_ownerexampleaaaa', role: 'owner', route: 'home_network' });
    }) as HomeAppApi['call'],
  };
  const connection = {
    onLive(listener: (event: LiveEvent) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  const qc = makeHomeBoxQueryClient();
  const ui = (scene: Scene) => {
    const { role = 'owner', route = 'home_network', minor = 37, connected = true, locale = 'en' } = scene;
    const version = { major: 2, minor };
    const here = {
      box: BOX,
      app,
      connection,
      role,
      version,
      state: connected
        ? { phase: 'open', route, api: version, you: null, reach: null }
        : { phase: 'connecting' },
    } as unknown as HomeBoxHere;
    return (
      <QueryClientProvider client={qc}>
        <EquipmentReview here={here} o={{ locale, timeZone: 'Europe/Amsterdam' }} />
      </QueryClientProvider>
    );
  };
  let scene = first;
  const view = render(ui(scene));
  const again = (next: Scene) => {
    scene = { ...scene, ...next };
    view.rerender(ui(scene));
  };
  const say = (event: LiveEvent) =>
    act(() => {
      for (const listener of listeners) listener(event);
    });
  const count = (action: string) => sent.filter((i) => i.action === action).length;
  return { box, sent, count, again, say, container: view.container, user: userEvent.setup() };
}

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const waitForEl = <T extends HTMLElement = HTMLElement>(selector: string) =>
  waitFor(() => {
    const found = $<T>(selector);
    if (!found) throw new Error(`no ${selector} yet`);
    return found;
  });
const field = (name: string) =>
  $<HTMLInputElement>(`[data-home-equipment-field="${name}"] input:not([type])`);
const mark = (word: string, to: 'allow' | 'off') =>
  $<HTMLInputElement>(`[data-home-equipment-write="${word}"] [data-home-equipment-mark="${to}"]`);
const confirmButton = () => $<HTMLButtonElement>('[data-home-equipment-confirm]');

/** Opens the charger's review and fills it in the way the example asks, the writes as given. */
async function fill(
  page: ReturnType<typeof show>,
  {
    model = EQUIPMENT_REQUEST.identity.model as string,
    firmware = EQUIPMENT_REQUEST.identity.firmware as string,
    writes = { charging: 'allow', current: 'allow' } as Record<string, 'allow' | 'off'>,
  } = {},
) {
  const { user } = page;
  await user.click(await waitForEl('[data-home-equipment-review="car-charger"]:enabled'));
  await user.click(
    $(`[data-home-equipment-profile="${EQUIPMENT_REQUEST.profile}"] input`) as HTMLInputElement,
  );
  await user.type(field('model') as HTMLInputElement, model);
  await user.type(field('serial') as HTMLInputElement, SERIAL);
  await user.type(field('firmware') as HTMLInputElement, firmware);
  for (const [word, to] of Object.entries(writes)) await user.click(mark(word, to) as HTMLInputElement);
}

describe('who sees the equipment review', () => {
  it('is not there, and asks nothing, for anyone but the owner at home on a 2.37 Home box', async () => {
    const scenes: Scene[] = [
      { minor: 36 },
      { role: 'admin' },
      { role: 'member' },
      { role: null },
      { route: 'own_link' },
      { route: 'whombat' },
    ];
    for (const scene of scenes) {
      const page = show(scene);
      await act(async () => {});
      expect(page.container.innerHTML).toBe('');
      expect(page.sent).toEqual([]);
      cleanup();
    }
  });

  it('goes, and forgets what was typed, when the route leaves the home network', async () => {
    const page = show();
    await fill(page);
    expect(field('model')?.value).toBe(EQUIPMENT_REQUEST.identity.model);
    page.again({ route: 'own_link' });
    await waitFor(() => expect(page.container.innerHTML).toBe(''));
    page.again({ route: 'home_network' });
    await waitForEl('[data-home-equipment-review="car-charger"]');
    expect($('[data-home-equipment-panel]')).toBeNull();
    expect(page.count('preview')).toBe(0);
  });
});

describe('reviewing a device that waits for a pin', () => {
  it('shows where each device stands, and offers a review only where a pin is missing', async () => {
    show();
    const charger = await waitForEl('[data-home-equipment-device="car-charger"]');
    expect(charger.dataset.homeEquipmentStatus).toBe('missing');
    expect(charger.textContent).toContain(W.status.missing);
    const gx = $('[data-home-equipment-device="victron-gx"]') as HTMLElement;
    expect(gx.textContent).toContain(W.status.pinned);
    expect(gx.querySelector('[data-home-equipment-review]')).toBeNull();
    expect($('[data-home-equipment-device="ventilation"] [data-home-equipment-review]')).toBeNull();
    expect(charger.querySelector('button')?.getAttribute('aria-label')).toBe(
      fillWords(W.act.reviewOf, { device: W.devices.carCharger }),
    );
  });

  it('chooses nothing for the owner, and sends nothing while the form has problems', async () => {
    const page = show();
    const { user } = page;
    await user.click(await waitForEl('[data-home-equipment-review="car-charger"]'));
    const panel = await waitForEl('[data-home-equipment-panel="form"]');
    expect(document.activeElement?.tagName).toBe('H4');
    expect(panel.querySelectorAll('input:checked')).toHaveLength(0);
    // No register, address or limit is ever asked: only the profile, the identity and each write's yes or no.
    await user.click($('[data-home-equipment-preview]') as HTMLElement);
    await waitForEl('[data-home-equipment-fix]');
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-invalid')).toBe('true'));
    expect(page.count('preview')).toBe(0);

    await user.click($(`[data-home-equipment-profile="${EQUIPMENT_REQUEST.profile}"] input`) as HTMLElement);
    expect(panel.querySelectorAll('[data-home-equipment-mark]:checked')).toHaveLength(0);
    expect(panel.querySelectorAll('input[type="number"]')).toHaveLength(0);
    // Not a model this profile takes, and one write left undecided.
    await user.type(field('model') as HTMLInputElement, '12345');
    await user.type(field('serial') as HTMLInputElement, SERIAL);
    await user.type(field('firmware') as HTMLInputElement, '1.27');
    await user.click(mark('charging', 'allow') as HTMLElement);
    await user.click($('[data-home-equipment-preview]') as HTMLElement);
    await waitFor(() => expect(field('model')?.getAttribute('aria-invalid')).toBe('true'));
    expect(mark('current', 'allow')?.getAttribute('aria-invalid')).toBe('true');
    expect(page.count('preview')).toBe(0);
  });

  it('previews exactly what was asked, masked, and confirms once only after every part is ticked', async () => {
    const page = show();
    const { user } = page;
    await fill(page);
    await user.click($('[data-home-equipment-preview]') as HTMLElement);
    const preview = await waitForEl('[data-home-equipment-panel="preview"]');
    expect(page.sent.find((i) => i.action === 'preview')).toEqual({
      action: 'preview',
      ...EQUIPMENT_REQUEST,
    });
    // The serial never shows in full once it is sent: only its tail and length.
    expect(document.body.textContent).not.toContain(SERIAL);
    expect(Array.from(document.querySelectorAll('input')).some((i) => i.value === SERIAL)).toBe(false);
    expect(preview.querySelector('[data-home-equipment-identity="serial"]')?.textContent).toContain(
      SERIAL.slice(-2),
    );
    expect(preview.querySelectorAll('[data-home-equipment-allowed]')).toHaveLength(2);
    expect(preview.querySelector('[data-home-equipment-allowed="current"]')?.textContent).toMatch(/32/);
    expect(document.activeElement?.tagName).toBe('H4');

    expect(confirmButton()?.disabled).toBe(true);
    await user.click($('[data-home-equipment-tick="write:charging"]') as HTMLElement);
    expect(confirmButton()?.disabled).toBe(true);
    await user.click($('[data-home-equipment-tick="write:current"]') as HTMLElement);
    expect(confirmButton()?.disabled).toBe(false);
    await user.click(confirmButton() as HTMLElement);

    await waitFor(() =>
      expect($('[data-home-equipment-device="car-charger"]')?.dataset.homeEquipmentStatus).toBe('pinned'),
    );
    const said = await waitForEl('[data-home-equipment-said="saved"]');
    expect(said.getAttribute('role')).toBe('status');
    await waitFor(() => expect(document.activeElement).toBe(said));
    const confirms = page.sent.filter((i) => i.action === 'confirm');
    expect(confirms).toHaveLength(1);
    expect(confirms[0]?.confirm).toMatch(/^[0-9a-f]{64}$/);
  });

  it('keeps every write off without asking the box for a pin', async () => {
    const page = show();
    await fill(page, { writes: { charging: 'off', current: 'off' } });
    await page.user.click($('[data-home-equipment-preview]') as HTMLElement);
    await waitForEl('[data-home-equipment-fix]');
    await waitFor(() => expect(document.activeElement).toBe(mark('charging', 'allow')));
    expect(document.body.textContent).toContain(W.form.issues.allowOne);
    expect(page.count('preview')).toBe(0);
  });

  it('keeps a write off when the owner says so, and asks that ticked too', async () => {
    const page = show();
    const { user } = page;
    await fill(page, { writes: { charging: 'allow', current: 'off' } });
    await user.click($('[data-home-equipment-preview]') as HTMLElement);
    await waitForEl('[data-home-equipment-panel="preview"]');
    expect(page.sent.find((i) => i.action === 'preview')?.writes).toEqual(['charging']);
    expect($('[data-home-equipment-kept-off]')?.textContent?.toLowerCase()).toContain(W.writeNames.current);
    await user.click($('[data-home-equipment-tick="write:charging"]') as HTMLElement);
    expect(confirmButton()?.disabled).toBe(true);
    await user.click($('[data-home-equipment-tick="kept-off"]') as HTMLElement);
    expect(confirmButton()?.disabled).toBe(false);
  });
});

describe('when it doesn’t go through', () => {
  it('says why a preview was refused, keeps the form, and reads the list again', async () => {
    const page = show();
    const { user } = page;
    await fill(page, { firmware: '1.10' });
    const reads = page.count('list');
    await user.click($('[data-home-equipment-preview]') as HTMLElement);
    const said = await waitForEl('[data-home-equipment-panel="form"] [data-home-equipment-said="refused"]');
    expect(said.textContent).toBe(W.refused.firmware_unsupported);
    expect(said.getAttribute('role')).toBe('alert');
    await waitFor(() => expect(page.count('list')).toBeGreaterThan(reads));
    expect(field('firmware')?.value).toBe('1.10');
    expect(page.count('confirm')).toBe(0);
  });

  it('sends nothing when the Home box changed while the preview waited', async () => {
    const page = show();
    const { user } = page;
    await fill(page);
    await user.click($('[data-home-equipment-preview]') as HTMLElement);
    await waitForEl('[data-home-equipment-panel="preview"]');
    await user.click($('[data-home-equipment-tick="write:charging"]') as HTMLElement);
    await user.click($('[data-home-equipment-tick="write:current"]') as HTMLElement);
    page.box.bump();
    await page.say({ type: 'read_again', why: 'reopened' });
    const said = await waitForEl('[data-home-equipment-said="changed"]');
    expect(said.textContent).toBe(W.preview.changed);
    expect(confirmButton()).toBeNull();
    expect(page.count('confirm')).toBe(0);
  });

  it('says a failed check stored nothing, and reads again', async () => {
    const page = show();
    const { user } = page;
    page.box.failNextVerify();
    await fill(page);
    await user.click($('[data-home-equipment-preview]') as HTMLElement);
    await waitForEl('[data-home-equipment-panel="preview"]');
    await user.click($('[data-home-equipment-tick="write:charging"]') as HTMLElement);
    await user.click($('[data-home-equipment-tick="write:current"]') as HTMLElement);
    const reads = page.count('list');
    await user.click(confirmButton() as HTMLElement);
    const said = await waitForEl('[data-home-equipment-said="refused"]');
    expect(said.textContent).toBe(W.refused.verify_failed);
    await waitFor(() => expect(page.count('list')).toBeGreaterThan(reads));
    expect($('[data-home-equipment-device="car-charger"]')?.dataset.homeEquipmentStatus).toBe('missing');
    expect(page.count('confirm')).toBe(1);
  });

  it('reads again after a lost answer and never sends the confirmation again', async () => {
    let lose = true;
    const page = show({}, () => lose);
    const { user } = page;
    await fill(page);
    await user.click($('[data-home-equipment-preview]') as HTMLElement);
    await waitForEl('[data-home-equipment-panel="preview"]');
    await user.click($('[data-home-equipment-tick="write:charging"]') as HTMLElement);
    await user.click($('[data-home-equipment-tick="write:current"]') as HTMLElement);
    const reads = page.count('list');
    await user.click(confirmButton() as HTMLElement);
    const said = await waitForEl('[data-home-equipment-said="lost"]');
    expect(said.textContent).toBe(W.done.lost);
    lose = false;
    await waitFor(() => expect(page.count('list')).toBeGreaterThan(reads));
    expect(page.count('confirm')).toBe(1);
    expect(confirmButton()).toBeNull();
  });

  it('only reads while the session is down', async () => {
    const page = show();
    await waitForEl('[data-home-equipment-review="car-charger"]:enabled');
    page.again({ connected: false });
    await waitForEl('[data-home-equipment-offline]');
    expect($<HTMLButtonElement>('[data-home-equipment-review="car-charger"]')?.disabled).toBe(true);
    expect($<HTMLButtonElement>('[data-home-equipment-read-again]')?.disabled).toBe(true);
  });
});

describe('in Dutch', () => {
  it('speaks Dutch throughout the card', async () => {
    show({ locale: 'nl' });
    const charger = await waitForEl('[data-home-equipment-device="car-charger"]');
    expect(document.querySelector('h3')?.textContent).toBe(NL.title);
    expect(charger.textContent).toContain(NL.devices.carCharger);
    expect(charger.querySelector('button')?.getAttribute('aria-label')).toBe(
      fillWords(NL.act.reviewOf, { device: NL.devices.carCharger }),
    );
  });
});
