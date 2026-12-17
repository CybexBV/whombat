/**
 * The household widgets on the phone: outside a Home box each card says it can't show, under the person's own title
 * when they gave one. What they show and send is tested in `@whombat/client` (`dashHousehold.test.ts`,
 * `dashHouseholdReact.test.tsx`).
 */
import { dashHouseholdWords, homeDashboardWords } from '@whombat/client/home-box-app';
import { FAKE_TWO_CHANNEL_DASHBOARD } from '@whombat/client/home-box-app/fake';
import { describe, expect, it } from 'vitest';
import { renderOnPhone } from '../../../test/render';
import { HouseholdWidgets } from './HouseholdWidgets';
import type { DashCtx } from './sections';

const W = dashHouseholdWords('en');

const ctx: DashCtx = {
  view: FAKE_TWO_CHANNEL_DASHBOARD,
  o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
  w: homeDashboardWords('en'),
  app: null as never,
  api: null as never,
  act: () => {},
  press: null,
  open: () => {},
  still: false,
};

describe('the household widgets on the phone', () => {
  it('say outside a Home box that they can’t show, under the person’s own title', async () => {
    const screen = await renderOnPhone(
      <>
        <HouseholdWidgets widget={{ kind: 'calendar', title: 'Family' }} ctx={ctx} />
        <HouseholdWidgets widget={{ kind: 'list' }} ctx={ctx} />
        <HouseholdWidgets widget={{ kind: 'timers' }} ctx={ctx} />
      </>,
    );
    expect(screen.texts()).toEqual(
      expect.arrayContaining([
        'Family',
        W.list.title,
        W.timers.title,
        W.calendar.older,
        W.list.older,
        W.timers.older,
      ]),
    );
  });
});
