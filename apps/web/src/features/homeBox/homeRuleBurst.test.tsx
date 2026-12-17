/**
 * A rule's burst on the web (Home API 2.37, `RuleRow.burst`), over fixture mode's made-up Home box seen by its owner or
 * a member. The Home box's answers get the burst a real one would add for the rules a test names: the row says what is
 * over and what to do with Edit to fix, its switch can't go on and sends nothing when pressed, a rule switched on before
 * the update says each run stops and still switches off, the page leads with the card, a member reads who can fix it,
 * a rule that can't be changed here says to make a new one, and a Home box that names no burst (below 2.37) shows
 * nothing and switches as before. Words come from the shared tree, so rewording doesn't mean editing these.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeRuleBurstWords } from '@whombat/client/home-box';
import { homeBoxPath } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { describe, expect, it } from 'vitest';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { answerOperationReviews } from '../../test/homeOperationReviews';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { homeRuleEditPath } from './homeParts';

const B = homeRuleBurstWords('en');
const BASE = homeBoxPath(FAKE_HOME_BOX.key);

type Hub = ReturnType<typeof fixtureHomeBoxHub>;
type Answer = NonNullable<ReturnType<Hub['app']['rules']['answer']>>;
/** A rule row's `burst`, as Home API 2.37 says it. */
interface RuleBurst {
  part: 'do' | 'until_do';
  commands: number;
  max: number;
  windowMs: number;
  perDevice: boolean;
}

const ALL: RuleBurst = { part: 'do', commands: 24, max: 20, windowMs: 1_000, perDevice: false };
const ONE: RuleBurst = { part: 'until_do', commands: 12, max: 10, windowMs: 5_000, perDevice: true };

const waitForEl = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`no ${selector} yet`);
    return found as HTMLElement;
  });

/**
 * The made-up Home box, answering with a burst on the rules `bursts` names (by name), as a Home box at 2.37 does. A Home
 * box below 2.37, or one answering an app below it, names none (`answerForMinor`, checked with the client's view).
 */
function open(
  as: 'owner' | 'member',
  path: (rule: (name: string) => string) => string,
  bursts: Record<string, RuleBurst>,
  options: { locked?: string[]; peer?: string } = {},
) {
  const services = fixtureServices({ homeBoxes: as });
  services.burrowMemory.set(null);
  const hub = services.homeBoxes as Hub;
  const rule = (name: string) => {
    const found = hub.app.rules.rows().find((r) => r.name === name);
    if (!found) throw new Error(`no automation ${name}`);
    return found.rule;
  };
  const { asked } = answerOperationReviews(
    hub,
    options.peer
      ? {
          together: { [rule('Good night')]: [rule(options.peer)] },
        }
      : {},
  );
  const byId = new Map(Object.entries(bursts).map(([name, burst]) => [rule(name), burst]));
  for (const name of options.locked ?? []) hub.app.rules.setCheck(rule(name), { editable: false });
  const withBurst = <R,>(row: R): R => {
    const id = (row as { rule?: string }).rule;
    const burst = id ? byId.get(id) : undefined;
    return burst ? { ...row, burst } : row;
  };
  const through = hub.app.rules.answer.bind(hub.app.rules);
  hub.app.rules.answer = (call, input, who) => {
    const answer = through(call, input, who);
    if (!answer) return answer;
    return answer.then((out) => {
      if (!out.ok) return out;
      let output = out.output as Record<string, unknown>;
      if (call === 'rules') output = { ...output, rules: (output.rules as unknown[]).map(withBurst) };
      else if (call === 'rule' || call === 'rules.switch' || call === 'rules.save')
        output = withBurst(output);
      return { ok: true, output };
    }) as Answer;
  };
  const app = renderApp(path(rule), services);
  const sent = (call: string) => asked.filter((a) => a.call === call).map((a) => a.input);
  return { ...app, hub, rule, sent };
}

/** The row of a rule, once its burst (or none) is drawn. */
async function rowOf(id: string) {
  const sw = await waitForEl(`[data-home-rule-switch="${id}"]`);
  return { sw, row: sw.closest('[data-home-rule]') as HTMLElement };
}

describe('A rule’s burst on the web', () => {
  it('holds a group switch when only the other automation exceeds the limit', async () => {
    const user = userEvent.setup();
    const peer = 'Blinds closed at night';
    const { rule, sent } = open('owner', () => `${BASE}/automations`, { [peer]: ALL }, { peer });
    await user.click(await waitForEl(`[data-home-rule-switch="${rule('Good night')}"]`));
    const details = await waitForEl(`[data-home-operation-peer="${rule(peer)}"]`);
    await waitFor(() => expect(details.querySelector('[data-home-operation-summary]')).toBeTruthy());
    expect((details as HTMLDetailsElement).open).toBe(true);
    expect(details.querySelector('[data-home-operation-summary="bad"]')?.textContent).toContain(
      '24 commands',
    );
    const go = await waitForEl('[data-home-operation-switch]');
    expect((go as HTMLButtonElement).disabled).toBe(true);
    await user.click(go);
    expect(sent('rules.switch')).toHaveLength(0);
  });

  it('says what is over on the row, keeps its switch from going on and offers Edit to fix', async () => {
    const user = userEvent.setup();
    const { rule, sent } = open('owner', () => `${BASE}/automations`, { 'Good night': ALL });
    const id = rule('Good night');
    const note = await waitForEl(`[data-home-rule="${id}"] [data-home-rule-burst="do"]`);
    expect(note.textContent).toContain(B.title);
    expect(note.textContent).toContain('24');
    expect(note.textContent).toContain('20');
    expect(note.textContent).toContain(B.effect.off);
    const { sw } = await rowOf(id);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(sw.getAttribute('aria-disabled')).toBe('true');
    // Its accessible description is why it won't go on.
    const why = document.getElementById(sw.getAttribute('aria-describedby') ?? '');
    expect(why?.textContent).toBe(B.blocked);
    // Pressed, it sends nothing and opens nothing: the Home box would refuse it.
    await user.click(sw);
    sw.focus();
    await user.keyboard(' ');
    expect(document.querySelector('[data-home-operation-sheet]')).toBeNull();
    expect(sent('rules.switch')).toHaveLength(0);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    const edit = note.querySelector('[data-home-rule-burst-edit]') as HTMLAnchorElement;
    expect(edit.getAttribute('href')).toBe(homeRuleEditPath(BASE, id));
    expect(edit.getAttribute('aria-label')).toContain('Good night');
    // Rules within every limit say nothing of it and switch as before.
    const other = rule('Dinner at half past six');
    const { row: plain, sw: free } = await rowOf(other);
    expect(plain.querySelector('[data-home-rule-burst]')).toBeNull();
    expect(free.getAttribute('aria-disabled')).toBeNull();
  });

  it('says a rule switched on before the update stays on and stops each run, and still switches it off', async () => {
    const user = userEvent.setup();
    const { rule, sent, hub } = open('owner', () => `${BASE}/automations`, {
      'Cupboard lights on movement': ALL,
    });
    const id = rule('Cupboard lights on movement');
    const note = await waitForEl(`[data-home-rule="${id}"] [data-home-rule-burst]`);
    expect(note.textContent).toContain(B.effect.onDo);
    expect(note.textContent).toContain(B.offStill);
    const { sw } = await rowOf(id);
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(sw.getAttribute('aria-disabled')).toBeNull();
    await user.click(sw);
    await waitFor(() => expect(sent('rules.switch')).toEqual([{ rule: id, on: false }]));
    await waitFor(() => expect(hub.app.rules.rows().find((r) => r.rule === id)?.on).toBe(false));
    // Off now, it can't go back on until it is repaired.
    await waitFor(() => expect(sw.getAttribute('aria-disabled')).toBe('true'));
    const after = await waitForEl(`[data-home-rule="${id}"] [data-home-rule-burst]`);
    await waitFor(() => expect(after.textContent).toContain(B.effect.off));
    expect(after.textContent).not.toContain(B.offStill);
  });

  it('keeps the operation list but does not offer reapproval for a blocked run', async () => {
    const name = 'Cupboard lights on movement';
    open('owner', (rule) => `${BASE}/automations/${rule(name)}`, { [name]: ALL });
    const verdict = await waitForEl('[data-home-operation-accepts]');
    expect(verdict.textContent).toContain(B.effect.onDo);
    expect(verdict.getAttribute('data-home-operation-accepts')).toBe('false');
    expect(document.querySelector('[data-home-rule-approve]')).toBeNull();
    await userEvent.setup().click(await waitForEl('[data-home-rule-operations-open]'));
    await waitForEl('[data-home-operation-rows]');
    expect(document.querySelector('[data-home-operation-accepts]')?.textContent).toContain(B.effect.onDo);
  });

  it('leads the page with the card: the undo part, one device’s limit, the steps and Edit to fix', async () => {
    const { rule, hub } = open('owner', (r) => `${BASE}/automations/${r('Good night')}`, {
      'Good night': ONE,
    });
    const id = rule('Good night');
    const card = await waitForEl('[data-home-rule-burst-card="until_do"]');
    expect(card.hasAttribute('data-home-rule-burst-device')).toBe(true);
    expect(screen.getByRole('region', { name: B.title })).toBe(card);
    expect(card.textContent).toContain('12');
    expect(card.textContent).toContain('5 seconds');
    expect(card.querySelectorAll('[data-home-rule-burst-steps] li')).toHaveLength(2);
    expect(card.textContent).toContain(B.repair.note);
    const edit = card.querySelector('[data-home-rule-burst-edit]') as HTMLAnchorElement;
    expect(edit.getAttribute('href')).toBe(homeRuleEditPath(BASE, id));
    // First under the page's state: before the automation's sentence and what it did lately.
    const sentence = screen.getByText(B.title).closest('section')?.nextElementSibling as HTMLElement;
    expect(sentence.textContent).toContain(hub.app.rules.rows().find((r) => r.rule === id)?.says);
    const runs = document.querySelector('[data-home-rule-runs]') as HTMLElement;
    expect(card.compareDocumentPosition(runs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const sw = await waitForEl(`[data-home-rule-switch="${id}"]`);
    expect(sw.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(sw.getAttribute('aria-describedby') ?? '')?.textContent).toBe(B.blocked);
  });

  it('tells a member who can fix it, with no switch and no Edit to fix', async () => {
    const { rule } = open('member', () => `${BASE}/automations`, { 'Cupboard lights on movement': ALL });
    const id = rule('Cupboard lights on movement');
    const note = await waitForEl(`[data-home-rule="${id}"] [data-home-rule-burst]`);
    expect(note.textContent).toContain(B.repair.ask);
    expect(note.textContent).not.toContain(B.offStill);
    expect(note.querySelector('[data-home-rule-burst-edit]')).toBeNull();
    expect(document.querySelector('[data-home-rule-switch]')).toBeNull();
  });

  it('tells an owner to make a new one when the rule can’t be changed here', async () => {
    const { rule } = open(
      'owner',
      (r) => `${BASE}/automations/${r('Good night')}`,
      { 'Good night': ALL },
      {
        locked: ['Good night'],
      },
    );
    const card = await waitForEl('[data-home-rule-burst-card="do"]');
    expect(card.querySelector('[data-home-rule-burst-repair="replace"]')?.textContent).toBe(
      B.repair.replaceOff,
    );
    expect(card.querySelector('[data-home-rule-burst-edit]')).toBeNull();
    expect(card.querySelector('[data-home-rule-burst-steps]')).toBeNull();
    const sw = await waitForEl(`[data-home-rule-switch="${rule('Good night')}"]`);
    expect(sw.getAttribute('aria-disabled')).toBe('true');
  });

  it('shows nothing and switches as before when the Home box names no burst, as below 2.37', async () => {
    const user = userEvent.setup();
    const { rule, sent } = open('owner', () => `${BASE}/automations`, {});
    const id = rule('Good night');
    const { row, sw } = await rowOf(id);
    expect(row.querySelector('[data-home-rule-burst]')).toBeNull();
    expect(sw.getAttribute('aria-disabled')).toBeNull();
    await user.click(sw);
    // Switching on opens its review, as before 2.37.
    await waitForEl(`[data-home-operation-sheet="${id}"]`);
    expect(sent('rules.switch')).toHaveLength(0);
  });
});
