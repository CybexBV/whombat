/**
 * The household widgets on the web: outside a Home box each card says it can't show, under the person's own title
 * when they gave one, and another kind draws nothing. What they show and send is tested in `@whombat/client`
 * (`dashHousehold.test.ts`, `dashHouseholdReact.test.tsx`).
 */
import { render } from '@testing-library/react';
import { dashHouseholdWords, homeDashboardWords } from '@whombat/client/home-box-app';
import { FAKE_TWO_CHANNEL_DASHBOARD } from '@whombat/client/home-box-app/fake';
import { describe, expect, it } from 'vitest';
import type { DashCtx } from './dashboardSections';
import { HouseholdWidgets } from './HouseholdWidgets';

const W = dashHouseholdWords('en');

const ctx: DashCtx = {
  view: FAKE_TWO_CHANNEL_DASHBOARD,
  o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
  w: homeDashboardWords('en'),
  app: null as never,
  api: null as never,
  act: () => {},
  press: null,
  link: () => ({ to: '/', search: {} }),
  homeLights: null,
};

describe('the household widgets', () => {
  it('say outside a Home box that they can’t show, under the person’s own title', () => {
    const drawn = render(
      <>
        <HouseholdWidgets widget={{ kind: 'calendar', title: 'Family' }} ctx={ctx} />
        <HouseholdWidgets widget={{ kind: 'list' }} ctx={ctx} />
        <HouseholdWidgets widget={{ kind: 'timers' }} ctx={ctx} />
      </>,
    );
    expect(drawn.getByRole('region', { name: 'Family' })).toBeTruthy();
    expect(drawn.getByRole('region', { name: W.list.title })).toBeTruthy();
    expect(drawn.getByText(W.calendar.older)).toBeTruthy();
    expect(drawn.getByText(W.list.older)).toBeTruthy();
    expect(drawn.getByText(W.timers.older)).toBeTruthy();
  });

  it('draws nothing for another kind', () => {
    const drawn = render(<HouseholdWidgets widget={{ kind: 'media' } as never} ctx={ctx} />);
    expect(drawn.container.innerHTML).toBe('');
  });
});
