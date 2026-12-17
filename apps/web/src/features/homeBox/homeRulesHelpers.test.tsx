/**
 * Counters, numbers without a unit and what Bring in did, on the web (Home API 2.29), drawn from the shared hook over a
 * stand-in Home box: a counter's buttons and what they send, a new counter's form, “No unit”, the Bring in card with its
 * outcomes, the filter and Change, an older Home box that shows none of it, a session that is away, and Dutch.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  type HomeAppApi,
  homeWorkshopHelpersWords,
  type ImportedHelperRow,
  type ImportedHelpersSummary,
  type RulesHelperRow,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { afterEach, describe, expect, it } from 'vitest';
import { HomeWorkshopHelpersPanel } from './HomeWorkshopHelpers';

afterEach(cleanup);

/* An invented home: guests staying tonight, a bathroom fan's level, and a night mode a Bring in kept. */
const RULE = 'hr_hallmotionaaaaaa';
const base = {
  text: null,
  endsAt: null,
  usedBy: [] as string[],
  usedByMore: 0,
  problem: null,
  imported: null,
};
const GUESTS: RulesHelperRow = {
  ...base,
  helper: 'guests-tonight',
  value: 'helper.guests-tonight',
  name: 'Guests tonight',
  spec: { kind: 'counter', min: 0, max: 12, step: 1, initial: 0, restore: true },
  reading: { kind: 'count', value: 3 },
  revision: 5,
};
const FAN: RulesHelperRow = {
  ...base,
  helper: 'bathroom-fan-level',
  value: 'helper.bathroom-fan-level',
  name: 'Bathroom fan level',
  spec: { kind: 'number', range: { min: 0, max: 5, step: 1, unit: null }, initial: 1 },
  reading: { kind: 'amount', value: 2 },
  usedBy: [RULE],
  revision: 2,
};
const NIGHT: RulesHelperRow = {
  ...base,
  helper: 'night-mode',
  value: 'helper.night-mode',
  name: 'Night mode',
  spec: { kind: 'toggle', initial: null },
  reading: { kind: 'on', on: false },
  revision: 3,
  imported: 'ih_nightmodeaaaaaaa',
};
const HELPERS = [GUESTS, FAN, NIGHT];

const AT = '2026-12-16T09:12:00+01:00';
const out = { rules: [] as string[], rulesMore: 0, behind: 0, takeover: null, refused: null, at: AT };
const IMPORTED: Record<'alarm' | 'night' | 'guest' | 'heating' | 'coffee' | 'doorbell', ImportedHelperRow> = {
  alarm: {
    ...out,
    ref: 'ih_alarmnoteaaaaaaa',
    name: 'Alarm note',
    kind: 'text',
    word: null,
    outcome: 'refused',
    usable: false,
    refused: 'text_private',
    behind: 1,
    revision: null,
  },
  guest: {
    ...out,
    ref: 'ih_guestmodeaaaaaaa',
    name: 'Guest mode',
    kind: 'toggle',
    word: 'guest-mode',
    outcome: 'word_taken',
    usable: false,
    behind: 1,
    revision: null,
  },
  heating: {
    ...out,
    ref: 'ih_heatingscheduleq',
    name: 'Heating schedule',
    kind: 'schedule',
    word: 'heating-schedule',
    outcome: 'refused',
    usable: false,
    refused: 'zone_differs',
    behind: 2,
    revision: null,
  },
  night: {
    ...out,
    ref: 'ih_nightmodeaaaaaaa',
    name: 'Night mode',
    kind: 'toggle',
    word: 'night-mode',
    outcome: 'kept_live',
    usable: false,
    behind: 1,
    takeover: 'needs_changed',
    rules: [RULE],
    revision: 3,
  },
  coffee: {
    ...out,
    ref: 'ih_coffeecupsaaaaaa',
    name: 'Coffee cups',
    kind: 'counter',
    word: 'coffee-cups',
    outcome: 'installed',
    usable: true,
    revision: 1,
  },
  doorbell: {
    ...out,
    ref: 'ih_doorbellringsaaa',
    name: 'Doorbell rings',
    kind: 'counter',
    word: null,
    outcome: 'with_rules',
    usable: true,
    revision: null,
  },
};
const SUMMARY: ImportedHelpersSummary = {
  at: AT,
  record: 'ok',
  outcomes: {
    installed: 1,
    updated: 0,
    unchanged: 0,
    with_rules: 1,
    kept_owner_edit: 0,
    kept_live: 1,
    word_taken: 1,
    refused: 2,
  },
  attention: 4,
};

function setup(options: { minor?: number; offline?: boolean; locale?: string } = {}) {
  const calls: { name: string; input: Record<string, unknown> }[] = [];
  const app: HomeAppApi = {
    call: (async (name: string, input: Record<string, unknown>) => {
      calls.push({ name, input });
      if (name === 'rules')
        return { rules: [{ rule: RULE, name: 'Hall light on movement' }], total: 1, next: null };
      if (input.action === 'sources') return { status: 'sources', sources: [], next: null };
      if (input.action === 'helpers')
        return {
          status: 'helpers',
          helpers:
            name === 'rules.helpers'
              ? HELPERS
              : [Object.fromEntries(Object.entries(NIGHT).filter(([k]) => k !== 'imported'))],
          next: null,
        };
      if (input.action === 'imported') {
        const rows = Object.values(IMPORTED).filter(
          (r) => !input.attention || !r.usable || r.takeover !== null,
        );
        return { status: 'imported', summary: SUMMARY, rows, next: null };
      }
      if (input.action === 'helper.set')
        return {
          status: 'helper',
          helper: { ...GUESTS, reading: { kind: 'count', value: 4 } },
          request: input.request,
          again: false,
        };
      return {
        status: 'saved',
        saved: { what: 'helper', helper: String(input.helper) },
        undo: 'un_web_rh_0001',
        undoUntil: '2099-01-01T12:30:00+01:00',
      };
    }) as HomeAppApi['call'],
  };
  const qc = makeHomeBoxQueryClient();
  render(
    <QueryClientProvider client={qc}>
      <HomeWorkshopHelpersPanel
        app={app}
        locale={options.locale ?? 'en'}
        role="owner"
        minor={options.minor ?? 29}
        offline={options.offline ?? false}
      />
    </QueryClientProvider>,
  );
  const writes = () =>
    calls.filter(
      (c) => !['helpers', 'sources', 'imported'].includes(String(c.input.action)) && c.name !== 'rules',
    );
  return { calls, writes, user: userEvent.setup() };
}

const row = (helper: string) => document.querySelector(`[data-home-helper="${helper}"]`) as HTMLElement;
const w = homeWorkshopHelpersWords('en');

describe('counters and numbers without a unit', () => {
  it('counts up, down and back by hand, and stops at the start', async () => {
    const { writes, user } = setup();
    await screen.findByText('Guests tonight');
    const guests = row('guests-tonight');
    expect(within(guests).getByText('3')).toBeTruthy();
    await user.click(within(guests).getByRole('button', { name: `${w.act.up} Guests tonight` }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({
      name: 'rules.helpers',
      input: {
        action: 'helper.set',
        helper: 'guests-tonight',
        to: { kind: 'counter', change: { do: 'increment' } },
      },
    });
    await waitFor(() => expect(within(row('guests-tonight')).getByText('4')).toBeTruthy());
    await user.type(within(row('guests-tonight')).getByLabelText('New count for Guests tonight'), '2,5');
    await user.click(within(row('guests-tonight')).getByRole('button', { name: w.act.set }));
    expect(within(row('guests-tonight')).getByRole('alert').textContent).toContain('12');
    expect(writes()).toHaveLength(1);
  });

  it('shows a number without a unit with no unit, and marks a helper Bring in made', async () => {
    setup();
    await screen.findByText('Bathroom fan level');
    const fan = row('bathroom-fan-level');
    expect(
      (within(fan).getByLabelText('New value for Bathroom fan level') as HTMLInputElement).placeholder,
    ).toBe('0–5');
    expect(row('night-mode').querySelector('[data-home-helper-from-bring-in]')).not.toBeNull();
    expect(row('guests-tonight').querySelector('[data-home-helper-from-bring-in]')).toBeNull();
  });

  it('makes a counter from its form, with problems beside its fields first', async () => {
    const { writes, user } = setup();
    await screen.findByText('Guests tonight');
    await user.click(screen.getByRole('button', { name: w.add }));
    await user.click(screen.getByRole('radio', { name: new RegExp(w.kinds.counter) }));
    await user.type(screen.getByLabelText(w.form.name), 'Doorbell rings');
    const step = document.querySelector('[data-home-helper-field="step"]') as HTMLInputElement;
    await user.clear(step);
    await user.type(step, '0,5');
    await user.click(screen.getByRole('button', { name: w.form.save }));
    expect(document.querySelector('[data-home-helper-problem="whole"]')).not.toBeNull();
    expect(writes()).toHaveLength(0);
    await user.clear(step);
    await user.type(step, '1');
    await user.click(screen.getByLabelText(w.form.restore));
    await user.click(screen.getByRole('button', { name: w.form.save }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      name: 'rules.helpers',
      input: {
        action: 'helper.save',
        helper: 'doorbell-rings',
        revision: null,
        name: 'Doorbell rings',
        spec: { kind: 'counter', min: 0, max: 100, step: 1, initial: 0, restore: false },
      },
    });
  });

  it('offers “No unit” for a number', async () => {
    const { user } = setup();
    await screen.findByText('Guests tonight');
    await user.click(screen.getByRole('button', { name: w.add }));
    await user.click(screen.getByRole('radio', { name: new RegExp(`^${w.kinds.number}`) }));
    const unit = document.querySelector('[data-home-helper-field="unit"]') as HTMLSelectElement;
    expect([...unit.options].map((o) => o.text)).toContain(w.form.noUnit);
  });
});

describe('what Bring in did', () => {
  it('lists each helper with what happened, why, and what keeps its automations back', async () => {
    const { calls, user } = setup();
    const card = (await screen.findByText(w.imported.title)).closest(
      '[data-home-imported-helpers]',
    ) as HTMLElement;
    await within(card).findByText('Alarm note');
    expect(within(card).getByText(w.imported.refusals.text_private)).toBeTruthy();
    const night = card.querySelector(`[data-home-imported-helper="${IMPORTED.night.ref}"]`);
    expect(night?.querySelector('[data-home-imported-blocked]')?.textContent).toContain(
      w.imported.blocks.needs_changed,
    );
    expect(within(night as HTMLElement).getByText('Hall light on movement')).toBeTruthy();
    expect(card.querySelector('[data-home-imported-attention]')?.textContent).toContain('4');
    const only = within(card).getByRole('button', { name: w.imported.onlyAttention });
    expect(only.getAttribute('aria-pressed')).toBe('false');
    await user.click(only);
    await waitFor(() =>
      expect(calls.filter((c) => c.input.action === 'imported').at(-1)?.input).toMatchObject({
        attention: true,
      }),
    );
    await waitFor(() => expect(card.querySelectorAll('[data-home-imported-helper]')).toHaveLength(4));
  });

  it('opens the helper’s form from Change', async () => {
    const { user } = setup();
    const card = (await screen.findByText(w.imported.title)).closest(
      '[data-home-imported-helpers]',
    ) as HTMLElement;
    await within(card).findByText('Night mode');
    await screen.findByText('Guests tonight');
    await user.click(within(card).getByRole('button', { name: `${w.imported.change} · Night mode` }));
    await waitFor(() =>
      expect(document.querySelector('[data-home-helper-form="night-mode"]')).not.toBeNull(),
    );
  });
});

describe('older Home boxes, a session away, and Dutch', () => {
  it('shows a Home box below 2.29 as the workshop did, without counters or Bring in', async () => {
    const { calls, user } = setup({ minor: 28 });
    await screen.findByText('Night mode');
    expect(document.querySelector('[data-home-imported-helpers]')).toBeNull();
    await user.click(screen.getByRole('button', { name: w.add }));
    expect(screen.queryByRole('radio', { name: new RegExp(w.kinds.counter) })).toBeNull();
    expect(calls.some((c) => c.name === 'rules.helpers')).toBe(false);
  });

  it('says the session is away and sends nothing', async () => {
    const { writes, user } = setup({ offline: true });
    await screen.findByText('Guests tonight');
    expect(document.querySelector('[data-home-helpers-offline]')).not.toBeNull();
    const up = within(row('guests-tonight')).getByRole('button', { name: `${w.act.up} Guests tonight` });
    expect((up as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: w.add }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(up);
    expect(writes()).toHaveLength(0);
  });

  it('speaks Dutch', async () => {
    const nl = homeWorkshopHelpersWords('nl');
    setup({ locale: 'nl' });
    await screen.findByText(nl.imported.title);
    await screen.findByText(nl.imported.refusals.text_private);
    expect(screen.getAllByText(nl.kinds.counter).length).toBeGreaterThan(0);
  });
});
