/**
 * A Victron system's page in fixture mode (made-up example values: a GX at 192.168.1.50, an inverter/charger, a
 * battery, solar, an EV charger and one relay). Its buttons change the page's own state, as the GX would.
 */
import type { ThingControl, ThingPage, ThingPageButton, ThingPageItem } from '@whombat/core/domain';
import type { FixtureServicePage } from './types.js';

const LOOK_ONLY =
  'Victron Energy is set to Look only, so Whombat changes nothing there. Set it to Manage in Settings first.';

const MODES: Record<string, string> = {
  on: 'On',
  off: 'Off',
  charger_only: 'Charger only',
  inverter_only: 'Inverter only',
};
const ESS: Record<string, [string, string]> = {
  optimized_batterylife: ['Optimized with BatteryLife', 'With BatteryLife'],
  optimized: ['Optimized', 'Optimized'],
  keep_charged: ['Keep batteries charged', 'Keep charged'],
};

export const VICTRON_PAGES: FixtureServicePage[] = [
  {
    thing: 'connection:con_victron',
    catalogId: 'victron',
    name: 'Victron Energy',
    fields: { url: 'http://192.168.1.50:502' },
    make: (ctx) => {
      const s = {
        mode: 'on',
        ess: 'optimized_batterylife',
        minSoc: 20,
        relay: false,
        ev: true,
        evCurrent: 16,
      };
      const btn = (b: Omit<ThingPageButton, 'allowed' | 'reason'>): ThingPageButton =>
        ctx.lookOnly ? { ...b, allowed: false, reason: LOOK_ONLY } : { ...b, allowed: true };
      const counts: ThingPageItem[] = [
        {
          id: 'battery',
          icon: 'battery',
          title: 'Battery',
          right: '87 %',
          figure: { key: 'battery', value: '87 %', note: 'Charging · 1.1 kW' },
        },
        {
          id: 'solar',
          icon: 'power',
          title: 'Solar',
          right: '2.3 kW',
          figure: { key: 'solar', value: '2.3 kW' },
        },
        {
          id: 'home',
          icon: 'plug',
          title: 'House',
          right: '1.7 kW',
          figure: { key: 'home', value: '1.7 kW' },
        },
        {
          id: 'grid',
          icon: 'network',
          title: 'Grid',
          right: '420 W',
          figure: { key: 'grid', value: '420 W', note: 'From the grid' },
        },
      ];
      const controls = (): ThingControl[] => [
        {
          id: 'mode@227/vebus',
          label: 'Mode',
          icon: 'power',
          state: MODES[s.mode],
          on: s.mode !== 'off',
          buttons: Object.keys(MODES)
            .filter((m) => m !== s.mode)
            .map((m) =>
              btn({
                action: 'set',
                target: 'mode@227/vebus',
                value: m,
                label: MODES[m] as string,
                ...(m === 'off' ? { tone: 'danger' as const, icon: 'power' as const } : {}),
                ...(m === 'off' || m === 'charger_only'
                  ? {
                      confirm: {
                        title:
                          m === 'off'
                            ? 'Turn the inverter/charger off?'
                            : 'Switch the inverter/charger to charger only?',
                        body:
                          m === 'off'
                            ? 'Everything the inverter powers loses power until you switch it back on.'
                            : 'Everything the inverter powers loses power while the grid or generator is away.',
                        button: MODES[m] as string,
                      },
                    }
                  : {}),
              }),
            ),
        },
        {
          id: 'input_limit@227/vebus',
          label: 'AC input limit',
          icon: 'plug',
          state: '25 A',
          stepper: {
            value: 25,
            min: 0,
            max: 100,
            step: 1,
            unit: 'A',
            button: btn({ action: 'set', target: 'input_limit@227/vebus', label: 'Set ac input limit' }),
          },
        },
      ];
      const ess = (): ThingControl[] => [
        {
          id: 'ess_mode@100/settings',
          label: 'ESS mode',
          icon: 'switch',
          state: ESS[s.ess]?.[0],
          buttons: Object.keys(ESS)
            .filter((m) => m !== s.ess)
            .map((m) =>
              btn({ action: 'set', target: 'ess_mode@100/settings', value: m, label: ESS[m]?.[1] as string }),
            ),
        },
        {
          id: 'minimum_soc@100/settings',
          label: 'Lowest battery charge',
          icon: 'sensor',
          state: `${s.minSoc} %`,
          stepper: {
            value: s.minSoc,
            min: 0,
            max: 100,
            step: 5,
            unit: '%',
            button: btn({
              action: 'set',
              target: 'minimum_soc@100/settings',
              label: 'Set lowest battery charge',
            }),
          },
        },
      ];
      const ev = (): ThingControl[] => [
        {
          id: 'ev_charging@40/evcharger',
          label: 'Charging',
          icon: 'plug',
          state: s.ev ? 'On' : 'Stopped',
          on: s.ev,
          toggle: btn({
            action: 'set',
            target: 'ev_charging@40/evcharger',
            value: !s.ev,
            label: s.ev ? 'Turn off' : 'Turn on',
          }),
        },
        {
          id: 'ev_current@40/evcharger',
          label: 'Charging current',
          icon: 'plug',
          state: `${s.evCurrent} A`,
          stepper: {
            value: s.evCurrent,
            min: 0,
            max: 32,
            step: 1,
            unit: 'A',
            button: btn({ action: 'set', target: 'ev_current@40/evcharger', label: 'Set charging current' }),
          },
        },
      ];
      const relays = (): ThingControl[] => [
        {
          id: 'relay@100/system#1',
          label: 'Relay 1',
          icon: 'switch',
          state: s.relay ? 'On' : 'Off',
          on: s.relay,
          toggle: btn({
            action: 'set',
            target: 'relay@100/system#1',
            value: !s.relay,
            label: s.relay ? 'Turn off' : 'Turn on',
            confirm: {
              title: `Switch relay 1 ${s.relay ? 'off' : 'on'}?`,
              body: 'Whatever is wired to that relay switches with it.',
              button: s.relay ? 'Turn off' : 'Turn on',
            },
          }),
        },
      ];
      const page = (): ThingPage => ({
        id: 'connection:con_victron',
        kind: 'connection',
        connectionId: 'con_victron' as ThingPage['connectionId'],
        catalogId: 'victron',
        name: 'Victron Energy',
        icon: 'victron',
        status: 'ok',
        badge: 'Float charging',
        facts: [
          [{ text: 'Battery ' }, { text: '87 %', strong: true }],
          [{ text: 'Float charging', strong: true }],
        ],
        verdict: 'Your Victron system is fine: the battery is at 87 % and solar gives 2.3 kW.',
        address: '192.168.1.50:502',
        open: { label: 'Open Remote Console', url: 'http://192.168.1.50/' },
        runsOn: null,
        settings: true,
        actions: [],
        readAt: ctx.ago(6_000),
        tabs: [
          {
            key: 'overview',
            label: 'Summary',
            panels: [
              {
                kind: 'controls',
                id: 'controls',
                title: 'Controls',
                place: 'chart',
                span: 2,
                groups: [
                  { id: 'vebus-227', title: 'Inverter/charger', items: controls() },
                  { id: 'ess', title: 'ESS', items: ess() },
                  { id: 'evcharger-40', title: 'EV charger', items: ev() },
                  { id: 'relays', title: 'Relays', items: relays() },
                ],
                empty: 'Nothing to change here.',
              },
              {
                kind: 'list',
                id: 'power-now',
                title: 'Power now',
                meta: 'Float charging · Grid',
                place: 'chart',
                look: 'counts',
                span: 1,
                items: counts,
              },
            ],
          },
          {
            key: 'devices',
            label: 'Devices',
            count: 4,
            panels: [
              {
                kind: 'table',
                id: 'devices',
                title: 'Devices',
                meta: '4 devices',
                columns: [
                  { key: 'name', label: 'Device' },
                  { key: 'unit', label: 'Unit', numeric: true },
                  { key: 'values', label: 'Now' },
                  { key: 'state', label: 'State' },
                ],
                rows: [
                  {
                    id: 'vebus-227',
                    cells: {
                      name: { text: 'Inverter/charger' },
                      unit: { text: '227', mono: true },
                      values: { text: `${MODES[s.mode]} · 25 A · 52.4 V` },
                      state: { text: 'Float charging', dot: 'ok' },
                    },
                  },
                  {
                    id: 'battery-225',
                    cells: {
                      name: { text: 'House battery', note: 'Battery' },
                      unit: { text: '225', mono: true },
                      values: { text: '87 % · 52.4 V · 20.4 A' },
                      state: { text: 'Answering', dot: 'ok' },
                    },
                  },
                  {
                    id: 'solarcharger-226',
                    cells: {
                      name: { text: 'Solar charger' },
                      unit: { text: '226', mono: true },
                      values: { text: '2300 W · 118.2 V · 52.4 V' },
                      state: { text: 'Absorption', dot: 'ok' },
                    },
                  },
                  {
                    id: 'evcharger-40',
                    cells: {
                      name: { text: 'EV charger' },
                      unit: { text: '40', mono: true },
                      values: { text: s.ev ? 'Charging · 3680 W' : 'Connected' },
                      state: { text: 'Answering', dot: 'ok' },
                    },
                  },
                ],
              },
            ],
          },
        ],
      });
      return {
        page,
        row: () => ({
          line: 'Float charging',
          facts: [
            { label: 'Battery', value: '87 %' },
            { label: 'Solar', value: '2.3 kW' },
            { label: 'Grid', value: '420 W' },
          ],
        }),
        action: ({ action, target, value }) => {
          if (action !== 'set') return null;
          if (target === 'mode@227/vebus' && typeof value === 'string' && MODES[value]) {
            s.mode = value;
            return { message: `Set the inverter/charger to ${MODES[value]?.toLowerCase()}.`, recorded: true };
          }
          if (target === 'ess_mode@100/settings' && typeof value === 'string' && ESS[value]) {
            s.ess = value;
            return { message: `Set ESS to ${ESS[value]?.[0]}.`, recorded: true };
          }
          if (target === 'minimum_soc@100/settings' && typeof value === 'number') {
            s.minSoc = value;
            return { message: `Set the battery’s minimum charge to ${value}%.`, recorded: true };
          }
          if (target === 'ev_charging@40/evcharger' && typeof value === 'boolean') {
            s.ev = value;
            return {
              message: value ? 'Started charging the car.' : 'Stopped charging the car.',
              recorded: true,
            };
          }
          if (target === 'ev_current@40/evcharger' && typeof value === 'number') {
            s.evCurrent = value;
            return { message: `Set the car’s charging current to ${value} A.`, recorded: true };
          }
          if (target === 'relay@100/system#1' && typeof value === 'boolean') {
            s.relay = value;
            return { message: `Switched relay 1 ${value ? 'on' : 'off'}.`, recorded: true };
          }
          return null;
        },
        checks: [
          {
            check: 'victron.alarm',
            name: 'Alarms on your Victron devices',
            nature: 'problem',
            perItem: true,
          },
          {
            check: 'victron.warning',
            name: 'Warnings on your Victron devices',
            nature: 'problem',
            perItem: true,
          },
          {
            check: 'victron.device_missing',
            name: 'Victron devices that stop answering',
            nature: 'problem',
            perItem: true,
          },
        ],
      };
    },
  },
];
