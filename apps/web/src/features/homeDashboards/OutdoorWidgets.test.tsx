/**
 * The outdoor widgets on the web: the forecast card draws the Home box's own hours with their rain and source and
 * takes the person's own title, a Home box without a forecast says so, and watering and the alarm outside a Home box
 * say they can't show. What they show and offer is tested in `@whombat/client` (`dashOutdoor.test.ts`).
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, within } from '@testing-library/react';
import { type DashboardView, dashOutdoorWords, homeDashboardWords } from '@whombat/client/home-box-app';
import { FAKE_TWO_CHANNEL_DASHBOARD } from '@whombat/client/home-box-app/fake';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import type { DashCtx } from './dashboardSections';
import { OutdoorWidgets } from './OutdoorWidgets';

const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const W = dashOutdoorWords('en');
const HOUR = 3_600_000;
const start = Math.floor(Date.now() / HOUR) * HOUR;
const at = (h: number) => new Date(start + h * HOUR).toISOString();

function ctx(forecast: DashboardView['forecast']): DashCtx {
  return {
    view: { ...FAKE_TWO_CHANNEL_DASHBOARD, ...(forecast !== undefined && { forecast }) },
    o: O,
    w: homeDashboardWords('en'),
    app: null as never,
    api: null as never,
    act: () => {},
    press: null,
    link: () => ({ to: '/', search: {} }),
    homeLights: null,
  };
}

/** An owner without a forecast is offered to turn it on, which asks what the box can set up. */
function Asking({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

describe('the outdoor widgets', () => {
  it('draws the forecast’s hours, its rain and its source, under the person’s own title', () => {
    const forecast = {
      source: 'KNMI',
      updated: new Date().toISOString(),
      hours: [0, 1, 2, 3].map((h) => ({
        at: at(h),
        temperature: 8 - h,
        rain: h === 2 ? 70 : 10,
        sky: h === 2 ? ('rain' as const) : ('cloudy' as const),
      })),
    };
    const drawn = render(
      <OutdoorWidgets widget={{ kind: 'weather', title: 'Outside' }} ctx={ctx(forecast)} />,
    );
    const card = within(drawn.getByRole('region', { name: 'Outside' }));
    expect(card.getByText('KNMI')).toBeTruthy();
    expect(card.getByText('8 °C')).toBeTruthy();
    expect(card.getAllByRole('listitem')).toHaveLength(4);
    expect(card.getAllByRole('listitem')[2]?.getAttribute('aria-label')).toContain('70%');
  });

  it('says when the Home box has no forecast, or is too old to share one', () => {
    const none = render(<OutdoorWidgets widget={{ kind: 'weather' }} ctx={ctx(null)} />, { wrapper: Asking });
    expect(none.getByText(W.weather.none)).toBeTruthy();
    none.unmount();
    const older = render(<OutdoorWidgets widget={{ kind: 'weather' }} ctx={ctx(undefined)} />);
    expect(older.getByText(W.weather.older)).toBeTruthy();
  });

  it('shows watering and the alarm only inside a Home box', () => {
    const drawn = render(
      <>
        <OutdoorWidgets widget={{ kind: 'garden' }} ctx={ctx(null)} />
        <OutdoorWidgets widget={{ kind: 'alarm' }} ctx={ctx(null)} />
      </>,
    );
    expect(drawn.getByRole('region', { name: W.garden.title })).toBeTruthy();
    expect(drawn.getByText(W.garden.older)).toBeTruthy();
    expect(drawn.getByText(W.alarm.older)).toBeTruthy();
  });

  it('draws nothing for another kind', () => {
    const drawn = render(<OutdoorWidgets widget={{ kind: 'media' }} ctx={ctx(null)} />);
    expect(drawn.container.innerHTML).toBe('');
  });
});
