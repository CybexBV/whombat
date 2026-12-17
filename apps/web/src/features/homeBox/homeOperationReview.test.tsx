/**
 * What an automation or scene sends, on the web (Home API 2.28), against fixture mode's made-up Home box answering
 * `rules.operations` with invented reviews: a switch on shows what it sends first and names it, with every automation
 * that switches on with it; a review Home wouldn't accept keeps Switch on and Save shut; a refusal stays in the sheet
 * and reads again; an automation's page offers Approve again; Bring in's gaps page on; a member is never asked. Words
 * come from the shared tree, so rewording doesn't mean editing these.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeRuleEditorWords } from '@whombat/client/home-box';
import { homeBoxPath, homeOperationWords, type ImportOperationGaps } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import {
  answerOperationReviews,
  type OperationReviewsOptions,
  refusal,
  reviewDigest,
} from '../../test/homeOperationReviews';
import { fixtureServices, renderApp } from '../../test/renderApp';

const OW = homeOperationWords('en');
const BASE = homeBoxPath(FAKE_HOME_BOX.key);

type Hub = ReturnType<typeof fixtureHomeBoxHub>;

const waitForEl = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`no ${selector} yet`);
    return found as HTMLElement;
  });

function open(as: 'owner' | 'member', path: string, reviews: OperationReviewsOptions = {}) {
  const services = fixtureServices({ homeBoxes: as });
  services.burrowMemory.set(burrow.slug);
  const hub = services.homeBoxes as Hub;
  const { asked } = answerOperationReviews(hub, reviews);
  const app = renderApp(path, services);
  const rule = (name: string) => {
    const found = hub.app.rules.rows().find((r) => r.name === name);
    if (!found) throw new Error(`no automation ${name}`);
    return found.rule;
  };
  const sent = (call: string) => asked.filter((a) => a.call === call).map((a) => a.input);
  return { ...app, hub, rule, sent };
}

/** Each step in a review's list, as drawn. */
const rowsIn = (el: HTMLElement) => Array.from(el.querySelectorAll('[data-home-operation-rows] > li'));

describe('What an automation sends, before it switches on', () => {
  it('reads every page of the review and names it on Switch on', async () => {
    const user = userEvent.setup();
    const ids = { night: '' };
    const page = open('owner', `${BASE}/automations`, { limit: 2 });
    ids.night = page.rule('Good night');
    await user.click(await waitForEl(`[data-home-rule-switch="${ids.night}"]`));
    const sheet = await waitForEl(`[data-home-operation-sheet="${ids.night}"]`);
    const go = await waitForEl('[data-home-operation-switch]:enabled');
    // Five steps a page of two at a time: three pages, each going on from the last.
    const reads = page.sent('rules.operations');
    expect(reads.map((r) => (r.page as { from: number } | undefined)?.from ?? 0)).toEqual([0, 2, 4]);
    expect(rowsIn(sheet)).toHaveLength(5);
    expect(sheet.querySelector('[data-home-operation="quiet"]')).toBeTruthy();
    expect(sheet.querySelector('[data-home-operation-depth="1"]')).toBeTruthy();
    expect(sheet.querySelector('[data-home-operation-summary="ok"]')).toBeTruthy();
    expect(page.sent('rules.switch')).toHaveLength(0);

    await user.click(go);
    await waitFor(() => expect(page.hub.app.rules.rows().find((r) => r.rule === ids.night)?.on).toBe(true));
    const [sw] = page.sent('rules.switch');
    expect(sw).toMatchObject({
      rule: ids.night,
      on: true,
      reviewed: reviewDigest({ of: 'rule', rule: ids.night }),
    });
    expect(sw?.together).toBeUndefined();
  });

  it('reviews every automation that switches on with it, and names each', async () => {
    const user = userEvent.setup();
    const services = open('owner', `${BASE}/automations`);
    const night = services.rule('Good night');
    const blinds = services.rule('Blinds closed at night');
    services.unmount();
    const page = open('owner', `${BASE}/automations`, { together: { [night]: [blinds], [blinds]: [night] } });
    await user.click(await waitForEl(`[data-home-rule-switch="${night}"]`));
    const sheet = await waitForEl(`[data-home-operation-sheet="${night}"]`);
    const peer = await waitForEl(`[data-home-operation-peer="${blinds}"]`);
    expect(sheet.contains(peer)).toBe(true);
    const go = await waitForEl('[data-home-operation-switch]:enabled');
    expect(go.textContent).toBe(OW.sheet.switchOnAll(2));
    await user.click(go);
    await waitFor(() => expect(page.sent('rules.switch')).toHaveLength(1));
    expect(page.sent('rules.switch')[0]).toMatchObject({
      rule: night,
      reviewed: reviewDigest({ of: 'rule', rule: night }),
      together: [{ rule: blinds, reviewed: reviewDigest({ of: 'rule', rule: blinds }) }],
    });
  });

  it('keeps Switch on shut when Home wouldn’t accept it, or one switching with it, and says why', async () => {
    const user = userEvent.setup();
    const first = open('owner', `${BASE}/automations`);
    const night = first.rule('Good night');
    const blinds = first.rule('Blinds closed at night');
    first.unmount();

    const own = open('owner', `${BASE}/automations`, { blocked: [night] });
    await user.click(await waitForEl(`[data-home-rule-switch="${night}"]`));
    const sheet = await waitForEl('[data-home-operation-summary="bad"]');
    expect(sheet.closest('[data-home-operation-sheet]')).toBeTruthy();
    expect(document.querySelector('[data-home-operation-issue="blocks"]')).toBeTruthy();
    expect((document.querySelector('[data-home-operation-switch]') as HTMLButtonElement).disabled).toBe(true);
    await user.click(document.querySelector('[data-home-operation-cancel]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-home-operation-sheet]')).toBeNull());
    expect(own.sent('rules.switch')).toHaveLength(0);
    own.unmount();

    const group = open('owner', `${BASE}/automations`, {
      together: { [night]: [blinds] },
      blocked: [blinds],
    });
    await user.click(await waitForEl(`[data-home-rule-switch="${night}"]`));
    const peer = await waitForEl(
      `[data-home-operation-peer="${blinds}"] [data-home-operation-summary="bad"]`,
    );
    expect((peer.closest('details') as HTMLDetailsElement).open).toBe(true);
    expect((document.querySelector('[data-home-operation-switch]') as HTMLButtonElement).disabled).toBe(true);
    expect(group.sent('rules.switch')).toHaveLength(0);
  });

  it('keeps a refusal in the sheet with why, reads again, and switches on the second time', async () => {
    const user = userEvent.setup();
    const first = open('owner', `${BASE}/automations`);
    const night = first.rule('Good night');
    first.unmount();
    const page = open('owner', `${BASE}/automations`, {
      refuseOnce: {
        call: 'rules.switch',
        error: {
          code: 'expired',
          operation: refusal('review_changed', reviewDigest({ of: 'rule', rule: night })),
        },
      },
    });
    await user.click(await waitForEl(`[data-home-rule-switch="${night}"]`));
    await user.click(await waitForEl('[data-home-operation-switch]:enabled'));
    const said = await waitForEl('[data-home-operation-refused]');
    expect(said.getAttribute('role')).toBe('alert');
    expect(document.querySelector(`[data-home-operation-sheet="${night}"]`)).toBeTruthy();
    expect(page.hub.app.rules.rows().find((r) => r.rule === night)?.on).toBe(false);
    // It looks again at what the automation sends now.
    await waitFor(() => expect(page.sent('rules.operations').length).toBeGreaterThanOrEqual(2));

    await user.click(await waitForEl('[data-home-operation-switch]:enabled'));
    await waitFor(() => expect(page.hub.app.rules.rows().find((r) => r.rule === night)?.on).toBe(true));
    await waitFor(() => expect(document.querySelector('[data-home-operation-sheet]')).toBeNull());
  });

  it('shows an automation’s approval on its page, all it sends once opened, and approves it again', async () => {
    const user = userEvent.setup();
    const first = open('owner', BASE);
    const sun = first.rule('Afternoon sun');
    first.unmount();
    const page = open('owner', `${BASE}/automations/${sun}`);
    const card = await waitForEl('[data-home-rule-operations]');
    await waitFor(() => expect(card.querySelector('[data-home-operation-summary]')).toBeTruthy());
    expect(rowsIn(card)).toHaveLength(0);
    // The glance is a first page of one.
    expect(page.sent('rules.operations')[0]).toMatchObject({
      view: 'review',
      of: { of: 'rule', rule: sun },
      limit: 1,
    });

    await user.click(card.querySelector('[data-home-rule-operations-open]') as HTMLElement);
    await waitFor(() => expect(rowsIn(card)).toHaveLength(5));

    // On, with no approval yet: Approve again opens the same review, and names it.
    await user.click(await waitForEl('[data-home-rule-approve]'));
    const go = await waitForEl('[data-home-operation-switch]:enabled');
    expect(go.textContent).toBe(OW.sheet.approve);
    await user.click(go);
    await waitFor(() => expect(page.sent('rules.switch')).toHaveLength(1));
    expect(page.sent('rules.switch')[0]).toMatchObject({
      rule: sun,
      on: true,
      reviewed: reviewDigest({ of: 'rule', rule: sun }),
    });
  });

  it('asks nothing for a member, who sees no review', async () => {
    const first = open('owner', BASE);
    const sun = first.rule('Afternoon sun');
    first.unmount();
    const page = open('member', `${BASE}/automations/${sun}`);
    await screen.findAllByText('Afternoon sun');
    // Its page drew what a member sees, and asked the Home box nothing of what it sends.
    await waitFor(() => expect(document.querySelector('[data-home-rule-check], section')).toBeTruthy());
    expect(document.querySelector('[data-home-rule-operations]')).toBeNull();
    expect(page.sent('rules.operations')).toHaveLength(0);
  });
});

describe('What a draft sends, before Save', () => {
  async function requestDraft(user: ReturnType<typeof userEvent.setup>) {
    const { request } = homeRuleEditorWords('en');
    const field = await screen.findByLabelText(request.label);
    await user.click(field);
    await user.paste(request.example.replace('hall', 'kitchen'));
    await user.click(screen.getByRole('button', { name: request.preview }));
    await user.click(await screen.findByRole('button', { name: request.use }));
  }

  it('keeps Save shut while Home wouldn’t accept the draft, and says why beside the step', async () => {
    const user = userEvent.setup();
    const page = open('owner', `${BASE}/automations/new`, { blockDrafts: true });
    await requestDraft(user);
    const card = await waitForEl('[data-home-draft-operations="ready"]');
    expect(card.querySelector('[data-home-operation-summary="bad"]')).toBeTruthy();
    expect(card.querySelector('[data-home-operation-issue="blocks"]')).toBeTruthy();
    const save = document.querySelector('[data-home-rule-save]') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(page.sent('rules.save')).toHaveLength(0);
  });

  it('says why a save was refused, and reads the draft again', async () => {
    const user = userEvent.setup();
    const page = open('owner', `${BASE}/automations/new`, {
      refuseOnce: {
        call: 'rules.save',
        error: { code: 'expired', operation: refusal('review_changed', '0'.repeat(32)) },
      },
    });
    await requestDraft(user);
    await user.click(await waitForEl('[data-home-rule-save]:enabled'));
    await waitFor(() => expect(page.sent('rules.save')).toHaveLength(1));
    // The draft's review is read again, and the person hears why in Home's words, not a generic failure.
    await waitFor(() =>
      expect(
        page.sent('rules.operations').filter((a) => (a.of as { of: string }).of === 'draft').length,
      ).toBeGreaterThanOrEqual(2),
    );
    expect(await screen.findByText(OW.refusal.review_changed, { exact: false })).toBeTruthy();
    await waitForEl('[data-home-draft-operations="ready"]');
  });
});

describe('What Bring in left with Home Assistant', () => {
  const at = '2026-12-17T08:00:00+01:00';
  const gap = (n: number) =>
    ({
      source: 'automation',
      original: null,
      part: null,
      at: `actions[${n}]`,
      family: 'device',
      domain: 'light',
      service: 'turn_on',
      code: 'not_exact_option',
      option: 'transition',
    }) as ImportOperationGaps['gaps'][number];
  const tally = {
    codes: [{ code: 'not_exact_option', count: 3 }],
    families: [{ family: 'device', count: 3 }],
  };
  const pages: ImportOperationGaps[] = [
    {
      catalogue: 1,
      at,
      total: 3,
      skipped: 0,
      ...tally,
      from: 0,
      gaps: [gap(0), gap(1)],
      next: { at, from: 2 },
    },
    { catalogue: 1, at, total: 3, skipped: 0, ...tally, from: 2, gaps: [gap(2)], next: null },
  ] as ImportOperationGaps[];

  it('pages through the calls Bring in left with Home Assistant on Automations', async () => {
    const user = userEvent.setup();
    const page = open('owner', `${BASE}/automations`, { gaps: pages });
    const show = await waitForEl('[data-home-import-review]');
    expect(page.sent('rules.operations')).toHaveLength(0);
    await user.click(show);
    const card = await waitForEl('[data-home-import-gaps="ready"]');
    await waitFor(() => expect(card.querySelectorAll('[data-home-import-gap-rows] > li')).toHaveLength(2));
    await user.click(within(card).getByRole('button', { name: OW.gaps.more }));
    await waitFor(() => expect(card.querySelectorAll('[data-home-import-gap-rows] > li')).toHaveLength(3));
    expect(card.querySelector('[data-home-import-gaps-more]')).toBeNull();
    const gaps = page.sent('rules.operations').filter((a) => a.view === 'gaps');
    expect(gaps.map((g) => (g.page as { from: number } | undefined)?.from ?? 0)).toEqual([0, 2]);
  });

  it('says when no Bring in kept a list', async () => {
    open('owner', `${BASE}/automations`, { gaps: null });
    await userEvent.click(await waitForEl('[data-home-import-review]'));
    await waitForEl('[data-home-import-gaps="none"]');
  });
});
