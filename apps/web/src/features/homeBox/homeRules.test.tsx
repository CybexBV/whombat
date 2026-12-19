/**
 * A shared Home box's automations and scenes on the web (Home API 2.1), against fixture mode's made-up Home box seen by
 * its owner or a member: the tab is there only at 2.1, members see no switch, the move's line opens the move for owners,
 * the switch waits for the Home box and then says how it went, deleting asks first, and a scene press says how it went.
 * Words come from the shared tree, so rewording doesn't mean editing these.
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxWords, homeRuleEditorWords, homeRulesWords } from '@whombat/client/home-box';
import {
  homeBoxPath,
  homeFlowsWords,
  homeMoveWords,
  homeOperationWords,
  homeWorkshopWords,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it, vi } from 'vitest';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import {
  answerOperationReviews,
  type OperationReviewsOptions,
  reviewDigest,
} from '../../test/homeOperationReviews';
import { fixtureServices, renderApp } from '../../test/renderApp';

const W = homeBoxWords('en');
const R = homeRulesWords('en');
const BASE = homeBoxPath(FAKE_HOME_BOX.key);

type Hub = ReturnType<typeof fixtureHomeBoxHub>;

const waitForEl = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`no ${selector} yet`);
    return found as HTMLElement;
  });

function open(
  as: 'owner' | 'member',
  path: string,
  options: { fromWhombat?: boolean; reviews?: OperationReviewsOptions; before?: (hub: Hub) => void } = {},
) {
  const services = fixtureServices({ homeBoxes: as });
  // As after the person opened their Whombat: it remembers which one is open, whose assistant they ask.
  services.burrowMemory.set(options.fromWhombat ? burrow.slug : null);
  const hub = services.homeBoxes as Hub;
  options.before?.(hub);
  // At 2.28 a switch on and a save show what the automation sends first.
  const { asked } = answerOperationReviews(hub, options.reviews);
  const app = renderApp(path, services);
  const rule = (name: string) => {
    const found = hub.app.rules.rows().find((r) => r.name === name);
    if (!found) throw new Error(`no automation ${name}`);
    return found.rule;
  };
  const sent = (call: string) => asked.filter((a) => a.call === call).map((a) => a.input);
  return { ...app, hub, rule, sent };
}

type RowFields = Parameters<Hub['app']['rules']['setCheck']>[1];

/**
 * Good night as Home leaves it from 2.46 when Home Assistant didn't confirm it switched the counterpart off: off, with
 * that counterpart as its problem. The made-up Home box doesn't pause a Take over itself, so the row is set so.
 */
function pauseTakeOver(hub: Hub, why: 'refused' | 'unreachable') {
  const night = hub.app.rules.rows().find((r) => r.name === 'Good night');
  const entity = night?.takesOver[0]?.entity;
  if (!night || !entity) throw new Error('no Good night counterpart');
  const paused = { problem: { problem: 'counterpart', entity, why } };
  hub.app.rules.setCheck(night.rule, paused as unknown as RowFields);
}

/** Switch on in the review a switch on opens, once every step was read. */
async function switchOnReviewed(user: ReturnType<typeof userEvent.setup>) {
  await waitForEl('[data-home-operation-sheet]');
  await user.click(await waitForEl('[data-home-operation-switch]:enabled'));
}

describe('Automations on a shared Home box', () => {
  it('reviews a room request and saves it switched off on the web', async () => {
    const { hub, sent } = open('owner', BASE + '/automations/new');
    const { request } = homeRuleEditorWords('en');
    const user = userEvent.setup();
    const field = await screen.findByLabelText(request.label);
    await user.click(field);
    await user.paste(request.example.replace('hall', 'kitchen'));
    await user.click(screen.getByRole('button', { name: request.preview }));
    await user.click(await screen.findByRole('button', { name: request.use }));
    const save = await waitForEl('[data-home-rule-save]:enabled');
    await user.click(save);
    await waitFor(() =>
      expect(hub.app.rules.rows().find((r) => r.name === 'Kitchen lights off')?.on).toBe(false),
    );
    // The save names the review of the draft it saved.
    const [saved] = sent('rules.save');
    expect(saved?.reviewed).toBe(reviewDigest({ of: 'draft', draft: saved?.draft as string }));
  });

  it('is a tab after Energy at Home API 2.1, and from 2.23 no Compare follows it', async () => {
    open('owner', BASE);
    await waitForEl('[data-home-section="paired"]');
    // At 2.13 the start is Home; this Home box doesn't answer the house's read, so Rooms shows there once it says so.
    const tabs = await screen.findByRole('navigation', { name: W.tabs.label });
    await waitFor(() => expect(within(tabs).getByRole('link', { name: R.tab.label })).toBeTruthy());
    const names = within(tabs)
      .getAllByRole('link')
      .map((l) => l.textContent ?? '');
    const at = names.findIndex((n) => n.startsWith(R.tab.label));
    expect(names[at - 1]).toContain(W.tabs.energy);
    // From 2.23 the move from Home Assistant has no Compare: the made-up Home box speaks it.
    expect(names.some((n) => n.startsWith(W.tabs.compare))).toBe(false);
  });

  it('gives an owner switches and the move’s line with Open, and a member only words', async () => {
    const owner = open('owner', `${BASE}/automations`);
    await waitForEl('[data-home-rule-switch]');
    expect(document.querySelector('[data-home-rule-word]')).toBeNull();
    // While Home Assistant still runs some, the line is the move's, and Open goes to the move.
    const line = await waitForEl('[data-home-migrate-rules]');
    expect(line.textContent).toContain(homeMoveWords('en').kick);
    const go = line.querySelector('[data-home-migrate-rules-open]') as HTMLAnchorElement;
    expect(go.getAttribute('href')).toBe(`${BASE}/migrate`);
    owner.unmount();

    open('member', `${BASE}/automations`);
    const word = await waitForEl('[data-home-rule-word]');
    expect(word.textContent).toMatch(new RegExp(`^(${R.tab.on}|${R.tab.off})$`));
    expect(document.querySelector('[data-home-rule-switch]')).toBeNull();
    expect(document.querySelector('[data-home-rules-assistant]')).toBeNull();
    // A member reads where it stands; the move isn't theirs to open.
    await waitForEl('[data-home-migrate-rules]');
    expect(document.querySelector('[data-home-migrate-rules-open]')).toBeNull();
  });

  it('opens the move from the old switch-over page’s address and from an automation’s check line', async () => {
    const { location, hub, rule, history } = open('owner', `${BASE}/automations/switch-over`);
    await waitFor(() => expect(location()).toBe(`${BASE}/migrate`));
    const night = rule('Good night');
    hub.app.rules.setCheck(night, {
      check: { state: 'waiting', matched: 1, differed: 0, since: '2026-12-07T00:00:00+01:00' },
    });
    history.push(`${BASE}/automations/${night}`);
    const check = await waitForEl('[data-home-rule-check] a');
    expect(check.getAttribute('href')).toBe(`${BASE}/migrate`);
  });

  it('takes an owner from beside Templates and helpers straight to Flows and Scripts, and gives them the keyboard', async () => {
    const F = homeFlowsWords('en');
    const member = open('member', `${BASE}/automations`);
    await waitForEl('[data-home-rule-word]');
    expect(screen.queryByRole('link', { name: F.card.jump })).toBeNull();
    expect(document.querySelector('[data-home-flows]')).toBeNull();
    member.unmount();

    open('owner', `${BASE}/automations`);
    const jump = await screen.findByRole('link', { name: F.card.jump });
    // Beside the way to Templates and helpers, after it, as the cards come in the tab.
    const workshop = screen.getByRole('link', { name: homeWorkshopWords('en').templates.jump });
    expect(workshop.compareDocumentPosition(jump) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const place = screen.getByRole('region', { name: F.card.jump });
    expect(jump.getAttribute('href')).toBe(`#${place.id}`);
    expect(within(place).getByRole('region', { name: F.card.title })).toBeTruthy();
    expect(within(place).getByRole('region', { name: F.scripts.title })).toBeTruthy();
    const scrolled = vi.fn();
    place.scrollIntoView = scrolled;
    await userEvent.click(jump);
    expect(scrolled).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(place);
  });

  it('waits for the Home box when switched, then shows its answer', async () => {
    const user = userEvent.setup();
    // Hold the Home box's answer to the switch, so the waiting can be seen.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { hub, rule, sent } = open('owner', `${BASE}/automations`, {
      reviews: { hold: { call: 'rules.switch', until: held } },
    });
    const id = rule('Good night');
    const sw = await waitForEl(`[data-home-rule-switch="${id}"]`);
    expect(sw.getAttribute('aria-checked')).toBe('false');

    await user.click(sw);
    // Nothing is sent before the person saw what it does.
    await waitForEl(`[data-home-operation-sheet="${id}"]`);
    expect(sent('rules.switch')).toHaveLength(0);
    await switchOnReviewed(user);
    await waitFor(() => expect(sw.getAttribute('aria-busy')).toBe('true'));
    expect(sw.getAttribute('aria-checked')).toBe('true');
    const row = sw.closest('[data-home-rule]') as HTMLElement;
    expect(row.querySelector('[data-home-rule-line="switching"]')).toBeTruthy();

    release();
    await waitFor(() => expect(sw.getAttribute('aria-busy')).toBeNull());
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(hub.app.rules.rows().find((r) => r.rule === id)?.on).toBe(true);
    expect(sent('rules.switch')[0]).toMatchObject({
      rule: id,
      on: true,
      reviewed: reviewDigest({ of: 'rule', rule: id }),
    });
    await waitFor(() => expect(document.querySelector('[data-home-operation-sheet]')).toBeNull());
  });

  it('stays off with its note when Home Assistant doesn’t answer', async () => {
    const user = userEvent.setup();
    const { hub, rule } = open('owner', `${BASE}/automations`);
    const id = rule('Good night');
    const sw = await waitForEl(`[data-home-rule-switch="${id}"]`);
    hub.app.rules.setHaAnswers(false);
    await user.click(sw);
    await switchOnReviewed(user);
    const row = sw.closest('[data-home-rule]') as HTMLElement;
    await waitFor(() =>
      expect(row.querySelector('[data-home-rule-note]')?.textContent).toBe(R.note.notTaken),
    );
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(sw.getAttribute('aria-busy')).toBeNull();
  });

  it('asks the owner first when a switch is refused until the check is done', async () => {
    const user = userEvent.setup();
    const { hub, rule, sent } = open('owner', `${BASE}/automations`);
    const night = rule('Good night');
    hub.app.rules.setCheck(night, {
      check: { state: 'waiting', matched: 0, differed: 0, since: '2026-12-07T00:00:00+01:00' },
    });
    await user.click(await waitForEl(`[data-home-rule-switch="${night}"]`));
    await switchOnReviewed(user);
    const ask = await waitForEl('[data-home-takeover-ask]');
    await user.click(within(ask).getByRole('button', { name: R.check.dlgKeep }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(hub.app.rules.rows().find((r) => r.rule === night)?.on).toBe(false);

    // Taken over anyway right after its review: the switch names what was just reviewed, without asking twice.
    await user.click(await waitForEl(`[data-home-rule-switch="${night}"]`));
    await switchOnReviewed(user);
    const again = await waitForEl('[data-home-takeover-ask]');
    await user.click(within(again).getByRole('button', { name: R.check.anyway }));
    await waitFor(() => expect(hub.app.rules.rows().find((r) => r.rule === night)?.on).toBe(true));
    expect(document.querySelector('[data-home-operation-sheet]')).toBeNull();
    expect(sent('rules.switch').at(-1)).toMatchObject({
      anyway: true,
      reviewed: reviewDigest({ of: 'rule', rule: night }),
    });
  });

  it('says why a Take over Home Assistant didn’t confirm stays off, and the owner takes it over anyway only after asking and the review', async () => {
    const user = userEvent.setup();
    const pause = (hub: Hub) => pauseTakeOver(hub, 'refused');
    const { hub, rule, sent } = open('owner', `${BASE}/automations`, { before: pause });
    const night = rule('Good night');
    const sw = await waitForEl(`[data-home-rule-switch="${night}"]`);
    const row = sw.closest('[data-home-rule]') as HTMLElement;
    const note = await waitFor(() => {
      const found = row.querySelector('[data-home-rule-ownership="refused"]');
      if (!found) throw new Error('no ownership note yet');
      return found as HTMLElement;
    });
    expect(note.textContent).toContain(R.ownership.title);
    // Not Home trying again by itself: the owner checks Home Assistant, then tries again or takes it over anyway.
    expect(note.textContent).toContain(R.ownership.next);
    expect(row.querySelectorAll('[data-home-rule-note]')).toHaveLength(1);

    // Not now: nothing is sent.
    await user.click(within(note).getByRole('button', { name: R.ownership.anyway }));
    const ask = await waitForEl('[data-home-ownership-ask]');
    await user.click(within(ask).getByRole('button', { name: R.ownership.dlgKeep }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent('rules.switch')).toHaveLength(0);

    // Yes: the review still shows what it sends, and warns that Home Assistant may still run it, with no all-clear.
    await user.click(within(note).getByRole('button', { name: R.ownership.anyway }));
    const again = await waitForEl('[data-home-ownership-ask]');
    await user.click(within(again).getByRole('button', { name: R.ownership.anyway }));
    const warning = await waitForEl('[data-home-operation-ownership]');
    expect(warning.querySelector('svg.lucide-triangle-alert')).not.toBeNull();
    await waitForEl('[data-home-operation-switch]:enabled');
    const sheet = document.querySelector('[data-home-operation-sheet]') as HTMLElement;
    const summary = sheet.querySelector('[data-home-operation-summary]');
    expect(summary).not.toBeNull();
    expect(summary?.getAttribute('data-home-operation-summary')).not.toBe('ok');
    expect(sheet.textContent).not.toContain(homeOperationWords('en').summary.ok);
    expect(sent('rules.switch')).toHaveLength(0);
    await switchOnReviewed(user);
    await waitFor(() => expect(hub.app.rules.rows().find((r) => r.rule === night)?.on).toBe(true));
    expect(sent('rules.switch').at(-1)).toMatchObject({
      rule: night,
      on: true,
      confirmOwnership: true,
      reviewed: reviewDigest({ of: 'rule', rule: night }),
    });
  });

  it('switching on again after a paused Take over tries again without anyway, and a member hears no way out', async () => {
    const user = userEvent.setup();
    const pause = (hub: Hub) => pauseTakeOver(hub, 'unreachable');
    const { rule, sent } = open('owner', `${BASE}/automations`, { before: pause });
    const night = rule('Good night');
    await waitForEl('[data-home-rule-ownership="unreachable"]');
    await user.click(await waitForEl(`[data-home-rule-switch="${night}"]`));
    await switchOnReviewed(user);
    await waitFor(() => expect(sent('rules.switch')).toHaveLength(1));
    expect(sent('rules.switch')[0]).not.toHaveProperty('anyway');
    expect(document.querySelector('[data-home-ownership-ask]')).toBeNull();
    cleanup();

    const member = open('member', `${BASE}/automations`, { before: pause });
    const memberNote = await waitForEl('[data-home-rule-ownership="unreachable"]');
    expect(memberNote.textContent).not.toContain(R.ownership.next);
    expect(memberNote.textContent).not.toContain(R.ownership.nextAdmin);
    expect(within(memberNote).queryByRole('button')).toBeNull();
    expect(member.sent('rules.switch')).toHaveLength(0);
  });

  it('says a rule the app can’t show in full can’t be changed here, and offers no Edit', async () => {
    const { hub, rule, history } = open('owner', BASE);
    const id = rule('Afternoon sun');
    hub.app.rules.setCheck(id, { editable: false });
    history.push(`${BASE}/automations/${id}`);
    await waitForEl('[data-home-rule-lock]');
    expect(document.querySelector('[data-home-rule-locked]')?.textContent).toContain(R.lock.locked);
    expect(document.querySelector('[data-home-rule-edit]')).toBeNull();
  });

  it('asks before deleting an automation, and goes back to the tab after', async () => {
    const user = userEvent.setup();
    const { hub, rule, history } = open('owner', BASE);
    const id = rule('Afternoon sun');
    history.push(`${BASE}/automations/${id}`);
    await user.click(await waitForEl('[data-home-rule-delete]'));
    const ask = await screen.findByRole('dialog');
    await user.click(within(ask).getByRole('button', { name: R.page.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(hub.app.rules.rows().some((r) => r.rule === id)).toBe(true);

    await user.click(document.querySelector('[data-home-rule-delete]') as HTMLElement);
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: R.page.deleteYes }),
    );
    await waitFor(() => expect(history.location.pathname).toBe(`${BASE}/automations`));
    expect(hub.app.rules.rows().some((r) => r.rule === id)).toBe(false);
  });

  it('presses a room’s scene and says how it went, and shows the whole home’s on Rooms', async () => {
    const user = userEvent.setup();
    const { history } = open('owner', `${BASE}/rooms/kitchen`);
    const card = await waitForEl('[data-home-scenes="kitchen"]');
    const dinner = await within(card).findByRole('button', { name: /Dinner/ });
    await user.click(dinner);
    const line = card.querySelector('[data-home-scene-line]') as HTMLElement;
    expect(line.getAttribute('aria-live')).toBe('polite');
    await waitFor(() => expect(line.textContent).toContain('Dinner'));

    history.push(BASE);
    const home = await waitForEl('[data-home-scenes="home"]');
    expect(within(home).getByRole('button', { name: /Away/ })).toBeTruthy();
  });

  it('closes a room’s page with its automations', async () => {
    open('member', `${BASE}/rooms/kitchen`);
    const here = await waitForEl('[data-home-room-rules="kitchen"]');
    expect(here.querySelectorAll('[data-home-rule]').length).toBeGreaterThan(0);
    expect(within(here).getByRole('link', { name: R.room.all })).toBeTruthy();
  });
});

describe('Alerts in an automation (Home API 2.30)', () => {
  it('makes a message an alert with an answer, starts the undo on that answer, and keeps every part', async () => {
    const { hub } = open('owner', `${BASE}/automations/new`);
    const E = homeRuleEditorWords('en');
    const user = userEvent.setup();
    await waitForEl('[data-home-rule-editor]');
    await user.type(await waitForEl('[data-home-rule-name]'), 'Greenhouse frost');
    // The first step becomes a message, and the message an alert.
    await user.selectOptions(await waitForEl('[data-home-rule-part="set"] select'), 'notify');
    await user.type(screen.getByPlaceholderText(E.people.titlePlaceholder), 'Greenhouse near frost');
    await user.type(screen.getByPlaceholderText(E.people.saysPlaceholder), 'It reads below 2 °C.');
    await user.click(await waitForEl('[data-home-rule-alert]'));
    const part = await waitForEl('[data-home-rule-alert-part]');
    // Only an urgent alert may come through quiet hours.
    const quiet = within(part).getByRole('combobox', { name: E.alert.quiet }) as HTMLSelectElement;
    const breaks = () => [...quiet.options].find((x) => x.value === 'break_through');
    expect(breaks()?.disabled).toBe(true);
    await user.click(screen.getByRole('checkbox', { name: new RegExp(E.people.urgent) }));
    expect(breaks()?.disabled).toBe(false);
    await user.selectOptions(quiet, 'break_through');
    await user.click(await waitForEl('[data-home-rule-alert-add-answer]'));
    await user.type(within(part).getByRole('textbox', { name: E.alert.answerLabel }), 'Turn the heater on');
    // The start becomes an answer to it: the alert is the rule's own, and its answers are Acknowledge and the new one.
    await user.selectOptions(await waitForEl('[data-home-rule-part="time"] select'), 'alert_answer');
    const action = (await waitForEl('[data-home-rule-answer-action]')) as HTMLSelectElement;
    expect([...action.options].map((x) => x.textContent)).toEqual([
      E.alert.acknowledge,
      'Turn the heater on',
    ]);
    await user.selectOptions(action, [...action.options][1]?.value ?? '');
    await user.click(await waitForEl('[data-home-rule-save]:enabled'));
    await waitFor(() => expect(hub.app.rules.rows().some((r) => r.name === 'Greenhouse frost')).toBe(true));
    const made = hub.app.rules.rows().find((r) => r.name === 'Greenhouse frost');
    if (!made) throw new Error('not made');
    const body = hub.app.rules.workshop.get(made.rule)?.body;
    if (body?.kind !== 'steps') throw new Error('not kept as steps');
    const step = body.do[0];
    if (step?.do !== 'notify' || !step.incident) throw new Error('no alert kept');
    expect(step.urgent).toBe(true);
    expect(step.incident).toMatchObject({ change: 'open', quiet: 'break_through', minRole: 'member' });
    expect(step.incident.actions).toEqual([{ id: expect.any(String), label: 'Turn the heater on' }]);
    expect(body.when).toEqual([
      { on: 'alert_answer', incident: step.incident.key, action: step.incident.actions[0]?.id },
    ]);
    // Its page spells out the alert, whoever can change it.
    await waitForEl('[data-home-rule-alerts]');
    expect(document.querySelector('[data-home-rule-alerts]')?.textContent).toContain('Turn the heater on');
  });
});
