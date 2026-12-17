/**
 * A shared Home box's automations and scenes on the web (Home API 2.1), against fixture mode's made-up Home box seen by
 * its owner or a member: the tab is there only at 2.1, members see no switch, the switch waits for the Home box and
 * then says how it went, deleting asks first, and a scene press says how it went. Words come from the shared tree, so
 * rewording doesn't mean editing these.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxWords, homeRuleEditorWords, homeRulesWords } from '@whombat/client/home-box';
import { homeBoxPath } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it, vi } from 'vitest';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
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

function open(as: 'owner' | 'member', path: string, options: { fromWhombat?: boolean } = {}) {
  const services = fixtureServices({ homeBoxes: as });
  // As after the person opened their Whombat: it remembers which one is open, whose assistant they ask.
  services.burrowMemory.set(options.fromWhombat ? burrow.slug : null);
  const app = renderApp(path, services);
  const hub = services.homeBoxes as Hub;
  const rule = (name: string) => {
    const found = hub.app.rules.rows().find((r) => r.name === name);
    if (!found) throw new Error(`no automation ${name}`);
    return found.rule;
  };
  return { ...app, hub, rule };
}

describe('Automations on a shared Home box', () => {
  it('reviews a room request and saves it switched off on the web', async () => {
    const { hub } = open('owner', BASE + '/automations/new');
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

  it('waits for the Home box when switched, then shows its answer', async () => {
    const user = userEvent.setup();
    const { hub, rule } = open('owner', `${BASE}/automations`);
    const id = rule('Good night');
    const sw = await waitForEl(`[data-home-rule-switch="${id}"]`);
    expect(sw.getAttribute('aria-checked')).toBe('false');

    // Hold the Home box's answer to the switch, so the waiting can be seen.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const answer = hub.app.rules.answer.bind(hub.app.rules);
    const spy = vi.spyOn(hub.app.rules, 'answer').mockImplementation((call, input, who) => {
      if (call !== 'rules.switch') return answer(call, input, who);
      return held.then(() => answer(call, input, who) as Promise<never>);
    });

    await user.click(sw);
    await waitFor(() => expect(sw.getAttribute('aria-busy')).toBe('true'));
    expect(sw.getAttribute('aria-checked')).toBe('true');
    const row = sw.closest('[data-home-rule]') as HTMLElement;
    expect(row.querySelector('[data-home-rule-line="switching"]')).toBeTruthy();

    release();
    await waitFor(() => expect(sw.getAttribute('aria-busy')).toBeNull());
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(hub.app.rules.rows().find((r) => r.rule === id)?.on).toBe(true);
    spy.mockRestore();
  });

  it('stays off with its note when Home Assistant doesn’t answer', async () => {
    const user = userEvent.setup();
    const { hub, rule } = open('owner', `${BASE}/automations`);
    const id = rule('Good night');
    const sw = await waitForEl(`[data-home-rule-switch="${id}"]`);
    hub.app.rules.setHaAnswers(false);
    await user.click(sw);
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
    await waitFor(() => expect(hub.app.rules.rows().find((r) => r.rule === blinds)?.on).toBe(true));

    await user.click(checking.querySelector('[data-home-takeover-act="anyway"]') as HTMLElement);
    const ask = await screen.findByRole('dialog');
    await user.click(within(ask).getByRole('button', { name: R.check.anyway }));
    await waitFor(() => expect(hub.app.rules.rows().find((r) => r.rule === night)?.on).toBe(true));
  });

  it('asks the owner first when a switch is refused until the check is done', async () => {
    const user = userEvent.setup();
    const { hub, rule } = open('owner', `${BASE}/automations`);
    const night = rule('Good night');
    hub.app.rules.setCheck(night, {
      check: { state: 'waiting', matched: 0, differed: 0, since: '2026-12-07T00:00:00+01:00' },
    });
    await user.click(await waitForEl(`[data-home-rule-switch="${night}"]`));
    const ask = await screen.findByRole('dialog');
    await user.click(within(ask).getByRole('button', { name: R.check.dlgKeep }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(hub.app.rules.rows().find((r) => r.rule === night)?.on).toBe(false);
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
