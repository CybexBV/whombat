/**
 * A shared Home box's automations and scenes on the web (Home API 2.1), against fixture mode's made-up Home box seen by
 * its owner or a member: the tab is there only at 2.1, members see no switch, the switch waits for the Home box and
 * then says how it went, deleting asks first, and a scene press says how it went. Words come from the shared tree, so
 * rewording doesn't mean editing these.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxWords, homeRuleEditorWords, homeRulesWords } from '@whombat/client/home-box';
import { homeBoxPath, homeFlowsWords, homeWorkshopWords } from '@whombat/client/home-box-app';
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
  options: { fromWhombat?: boolean; reviews?: OperationReviewsOptions } = {},
) {
  const services = fixtureServices({ homeBoxes: as });
  // As after the person opened their Whombat: it remembers which one is open, whose assistant they ask.
  services.burrowMemory.set(options.fromWhombat ? burrow.slug : null);
  const hub = services.homeBoxes as Hub;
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

  it('is a tab between Energy and Compare at Home API 2.1', async () => {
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
    expect(names[at + 1]).toContain(W.tabs.compare);
  });

  it('gives an owner switches and the switch-over’s buttons, and a member only words', async () => {
    const owner = open('owner', `${BASE}/automations`);
    await waitForEl('[data-home-rule-switch]');
    expect(document.querySelector('[data-home-rule-word]')).toBeNull();
    expect(document.querySelector('[data-home-switchover-card]')).toBeTruthy();
    owner.unmount();

    const member = open('member', `${BASE}/automations`);
    const word = await waitForEl('[data-home-rule-word]');
    expect(word.textContent).toMatch(new RegExp(`^(${R.tab.on}|${R.tab.off})$`));
    expect(document.querySelector('[data-home-rule-switch]')).toBeNull();
    expect(document.querySelector('[data-home-rules-assistant]')).toBeNull();
    member.unmount();

    open('member', `${BASE}/automations/switch-over`);
    await waitForEl('[data-home-switchover-section]');
    expect(document.querySelector('[data-home-switchover-act]')).toBeNull();
    expect(document.querySelector('[data-home-ha-answers]')).toBeNull();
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

  it('takes over only once checked: a ready one at once, one still checked on the owner’s word', async () => {
    const user = userEvent.setup();
    const { hub, rule } = open('owner', `${BASE}/automations/switch-over`);
    const since = '2026-12-07T00:00:00+01:00';
    const night = rule('Good night');
    const blinds = rule('Blinds closed at night');
    hub.app.rules.setCheck(night, { check: { state: 'waiting', matched: 1, differed: 0, since } });
    hub.app.rules.setCheck(blinds, { check: { state: 'matched', matched: 4, differed: 0, since } });

    const checking = await waitForEl('[data-home-takeover-section="checking"]');
    expect(checking.querySelector(`[data-home-takeover-rule="${night}"]`)).toBeTruthy();
    const ready = await waitForEl('[data-home-takeover-section="ready"]');
    await user.click(ready.querySelector('[data-home-takeover-act="take"]') as HTMLElement);
    await switchOnReviewed(user);
    await waitFor(() => expect(hub.app.rules.rows().find((r) => r.rule === blinds)?.on).toBe(true));
    await waitFor(() => expect(document.querySelector('[data-home-operation-sheet]')).toBeNull());

    await user.click(checking.querySelector('[data-home-takeover-act="anyway"]') as HTMLElement);
    const ask = await screen.findByRole('dialog');
    await user.click(within(ask).getByRole('button', { name: R.check.anyway }));
    await switchOnReviewed(user);
    await waitFor(() => expect(hub.app.rules.rows().find((r) => r.rule === night)?.on).toBe(true));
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
