/**
 * The outdoor widgets on the phone: the forecast card draws the Home box's own hours with their rain and source, a Home
 * box without a forecast says so, and watering and the alarm outside a Home box say they can't show. What they show
 * and offer is tested in `@whombat/client` (`dashOutdoor.test.ts`).
 */
import { type DashboardView, dashOutdoorWords, homeDashboardWords } from '@whombat/client/home-box-app';
import { FAKE_TWO_CHANNEL_DASHBOARD } from '@whombat/client/home-box-app/fake';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../../test/render';
import { OutdoorWidgets } from './OutdoorWidgets';
import type { DashCtx } from './sections';

vi.mock('../../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: () => {}, goBack: () => {}, canGoBack: () => true }),
}));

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
    open: () => {},
    still: false,
  };
}

describe('the outdoor widgets on the phone', () => {
  it('draws the forecast’s hours, its rain and its source, under the person’s own title', async () => {
    const forecast = {
      source: 'KNMI',
      updated: new Date().toISOString(),
      hours: [0, 1, 2].map((h) => ({
        at: at(h),
        temperature: 8 - h,
        rain: h === 2 ? 70 : 10,
        sky: 'cloudy' as const,
      })),
    };
    const screen = await renderOnPhone(
      <OutdoorWidgets widget={{ kind: 'weather', title: 'Outside' }} ctx={ctx(forecast)} />,
    );
    expect(screen.texts()).toEqual(expect.arrayContaining(['Outside', 'KNMI', '8 °C', '70%']));
  });

  it('says when the Home box has no forecast, and that watering and the alarm need a Home box', async () => {
    const screen = await renderOnPhone(
      <>
        <OutdoorWidgets widget={{ kind: 'weather' }} ctx={ctx(null)} />
        <OutdoorWidgets widget={{ kind: 'garden' }} ctx={ctx(null)} />
        <OutdoorWidgets widget={{ kind: 'alarm' }} ctx={ctx(null)} />
      </>,
    );
    expect(screen.texts()).toEqual(
      expect.arrayContaining([W.weather.title, W.weather.none, W.garden.older, W.alarm.older]),
    );
  });
});
