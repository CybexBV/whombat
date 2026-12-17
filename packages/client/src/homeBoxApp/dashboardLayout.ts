import type { DashboardInput, DashboardPage, DashboardSection } from '@whombat/home-api/v2';
import { dashLayoutWords } from '../i18n/messages/dashLayout';
import { type DashPickValue, dashAirSlot, dashPickFits, dashSectionOf } from './dashboardEdit';

export { dashLayoutWords };

/** Make a personal copy. Only pick devices the person can see, and leave out cards that would have invented targets. */
export function dashboardWidgetLayout(
  values: readonly DashPickValue[],
  locale?: string | null,
): DashboardInput {
  const w = dashLayoutWords(locale);
  const contacts = values.filter((v) => dashPickFits('open_now', v));
  const temperatures = values.filter((v) => dashAirSlot(v) === 'temperature');
  const humidity = values.filter((v) => dashAirSlot(v) === 'humidity');
  const fan = values.filter((v) => dashAirSlot(v) === 'fan' && v.writable);
  const near = (t: DashPickValue, choices: DashPickValue[]) =>
    choices.find((v) => t.device === v.device) ?? choices.find((v) => t.room && t.room === v.room);
  const pairs = temperatures.flatMap((t) => {
    const h = near(t, humidity);
    return h ? [{ t, h, f: near(t, fan) }] : [];
  });
  const air = pairs.find((p) => p.f) ?? pairs[0];
  const colours = new Set(
    values
      .filter((v) => v.writable && /\.(?:colour|color|hue|kelvin|warmth)/.test(v.value))
      .map((v) => v.device),
  );
  const lamps = values.filter((v) => v.writable && dashPickFits('colour_light', v));
  const lamp =
    lamps.find((v) => colours.has(v.device)) ?? lamps.find((v) => v.range?.kind === 'number') ?? lamps[0];
  const pick = (
    kind: 'open_now' | 'compare' | 'air' | 'colour_light',
    selected: DashPickValue[],
  ): DashboardSection[] => {
    const made = dashSectionOf(kind, { values: selected });
    return made ? [made.section] : [];
  };
  const page = (
    key: 'overview' | 'living' | 'outside' | 'insights',
    icon: DashboardPage['icon'],
    sections: DashboardSection[],
  ): DashboardPage => ({
    key,
    title: w[key],
    icon,
    accent: 'neutral',
    room: null,
    bar: true,
    sections: [{ kind: 'chips', chips: [{ kind: 'lights_on' }, { kind: 'lights_off' }] }, ...sections],
  });
  return {
    name: w.name,
    shared: false,
    pages: [
      page('overview', 'home', [
        { kind: 'favourites' },
        ...pick('open_now', contacts),
        ...pick('compare', temperatures.slice(0, 2)),
        { kind: 'health' },
      ]),
      page('living', 'sofa', [
        { kind: 'media' },
        ...(air ? pick('air', [air.t, air.h, ...(air.f ? [air.f] : [])]) : []),
        ...(lamp ? pick('colour_light', [lamp]) : []),
        { kind: 'holds' },
      ]),
      page('outside', 'garden', [
        { kind: 'weather' },
        { kind: 'camera' },
        { kind: 'garden' },
        { kind: 'alarm' },
      ]),
      page('insights', 'bolt', [{ kind: 'activity' }, { kind: 'usage' }]),
    ],
  };
}
