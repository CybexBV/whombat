import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MODAL_CLOSED } from './attention';
import {
  FIXTURE_ASSISTANT,
  FIXTURE_BOX_GRID,
  FIXTURE_BOX_GRID_WRONG,
  FIXTURE_CALM,
  FIXTURE_CALM_WRONG,
  FIXTURE_DOORBELL_GRID,
  FIXTURE_DOORBELL_GRID_LOCKED,
  FIXTURE_FLOWS_VIEW,
  FIXTURE_FLOWS_VIEW_DOWN,
  FIXTURE_FLOWS_VIEW_EMPTY,
  FIXTURE_FLOWS_VIEW_HALFWAY,
  FIXTURE_FLOWS_VIEW_LOCKED,
  FIXTURE_FLOWS_VIEW_NIGHT,
  FIXTURE_FLOWS_VIEW_OLDER,
  FIXTURE_FLOWS_VIEW_PIPELINE,
  FIXTURE_FLOWS_VIEW_STILL,
  FIXTURE_FLOWS_VIEW_WHOMBAT,
  FIXTURE_LIMITS_VIEWS,
  FIXTURE_NOW,
  FIXTURE_OUTAGE,
  FIXTURE_QUESTION,
  FIXTURE_SOFTWARE_GRID,
  FIXTURE_TABLET_GRID,
  FIXTURE_TIME_ZONE,
  FIXTURE_VIEWS,
  FIXTURE_WEATHER_NEWS_VIEWS,
} from './fixtures';
import { HomeControlStore } from './homeControl';
import { HomeSceneStore } from './homeScenes';
import { AttentionModal, EnvProvider, Screen, type ScreenProps, WidgetPreview, WidgetView } from './react';
import type { DeskFlowsView, DeskGrid, DeskHomeboxView, DeskWidget } from './types';
import { SCREEN_WORDS, screenWords } from './words';

const draw = (grid: DeskGrid, more: Partial<ScreenProps> = {}) =>
  renderToStaticMarkup(
    <Screen
      width={1280}
      height={800}
      grid={grid}
      calm={grid.attention.items.length ? FIXTURE_CALM_WRONG : FIXTURE_CALM}
      name="Home"
      assistant={FIXTURE_ASSISTANT}
      timeZone={FIXTURE_TIME_ZONE}
      now={FIXTURE_NOW}
      {...more}
    />,
  );

const widget = (id: string, type: DeskWidget['type'], w: number, h: number, locale?: string) =>
  renderToStaticMarkup(
    <EnvProvider value={{ assistant: FIXTURE_ASSISTANT, editing: false, locale }}>
      <WidgetView
        widget={{ id, type, opts: {} }}
        view={[...FIXTURE_VIEWS, ...FIXTURE_WEATHER_NEWS_VIEWS, ...FIXTURE_LIMITS_VIEWS].find(
          (v) => v.id === id,
        )}
        calm={FIXTURE_CALM}
        w={w}
        h={h}
        pw={w * 144 + (w - 1) * 12}
        ph={h * 135 + (h - 1) * 12}
        now={FIXTURE_NOW}
      />
    </EnvProvider>,
  );

describe('<Screen>', () => {
  it('draws the top bar, the pages and the first page’s widgets', () => {
    const html = draw(FIXTURE_BOX_GRID);
    expect(html).toContain('data-theme="dark"');
    for (const name of ['Home', 'Overview', 'Media', 'House', '14:34', 'Tuesday 27 October', 'All fine'])
      expect(html).toContain(name);
    for (const id of ['w_clock', 'w_status', 'w_climate', 'w_now', 'w_pve01', 'w_internet', 'w_strip'])
      expect(html).toContain(`data-widget="${id}"`);
    expect(html).not.toContain('data-widget="w_playing"');
    expect(html).not.toContain('role="dialog"');
  });

  it('shows Dutch dates, actions and accessible names across the screen', () => {
    const locale = 'nl-NL';
    const away = FIXTURE_BOX_GRID_WRONG.attention.items.map((i) => i.key);
    const html = draw(FIXTURE_BOX_GRID_WRONG, { locale, away });
    expect(html).toContain('lang="nl-NL"');
    expect(html).toContain('aria-label="Pagina’s"');
    expect(html).toContain('aria-label="Hoe het gaat"');
    expect(html).toContain('Actie nodig · 2 dingen');
    expect(html).toContain('dinsdag 27 oktober');
    expect(draw(FIXTURE_BOX_GRID, { locale, onlyTime: true })).toContain('dinsdag 27 oktober');
    expect(draw(FIXTURE_DOORBELL_GRID, { locale })).toContain('aria-label="Terug"');
  });

  it('draws the page the host chooses', () => {
    const html = draw(FIXTURE_BOX_GRID, { page: 1 });
    expect(html).toContain('data-widget="w_playing"');
    expect(html).toContain('Dune: Part Two');
  });

  it('opens the modal for an outage, with the edge and “1 of 2”, the pill waiting until it’s put away', () => {
    const html = draw(FIXTURE_BOX_GRID_WRONG, { onFix: () => {}, onOpen: () => {} });
    expect(html).toContain('role="dialog"');
    expect(html).toContain('pve-02 isn’t answering');
    expect(html).not.toContain('2 things need you');
    expect(html).toContain('1 of 2');
    expect(html).toContain('Ask Dusty to fix it');
    expect(html).toContain('Open pve-02');
    expect(html).toContain('Not now');
  });

  it('keeps what was put away closed, the pill still there', () => {
    const away = FIXTURE_BOX_GRID_WRONG.attention.items.map((i) => i.key);
    const html = draw(FIXTURE_BOX_GRID_WRONG, { away });
    expect(html).not.toContain('role="dialog"');
    expect(html).toContain('2 things need you');
  });

  it('draws a question with its own words and answers when the host knows them', () => {
    const grid = { ...FIXTURE_BOX_GRID_WRONG, attention: { items: [FIXTURE_QUESTION], more: 0 } };
    let pressed = '';
    const html = draw(grid, {
      onAnswer: () => {},
      askView: () => ({
        quote: 'Hi Marieke, the order form works again.',
        facts: ['mail · bakkerij@example.nl'],
        from: 'Banjo',
        buttons: [
          { key: 'approve', label: 'Send it', primary: true, onPress: () => (pressed = 'approve') },
          { key: 'agent', label: 'Always allow Banjo to send mail', lock: true, onPress: () => {} },
          { key: 'deny', label: 'Don’t send it', onPress: () => {} },
        ],
        note: { text: 'Your PIN first, then it sends.', icon: 'lock' },
      }),
    });
    for (const words of [
      'Hi Marieke, the order form works again.',
      'mail · bakkerij@example.nl',
      'Banjo asks',
    ])
      expect(html).toContain(words);
    for (const label of [
      'Send it',
      'Always allow Banjo to send mail',
      'Don’t send it',
      'Not now',
      'Your PIN first',
    ])
      expect(html).toContain(label);
    expect(html).not.toContain('>Answer<');
    expect(pressed).toBe('');
  });

  it('lets an answer on its way hold the buttons, and keeps a screen elsewhere from answering', () => {
    const grid = { ...FIXTURE_BOX_GRID_WRONG, attention: { items: [FIXTURE_QUESTION], more: 0 } };
    const view = () => ({
      buttons: [{ key: 'approve', label: 'Send it', primary: true, onPress: () => {} }],
      busy: true,
    });
    expect(draw(grid, { askView: view })).toContain('aria-disabled="true"');
    const elsewhere = draw(grid, { askView: view, answerElsewhere: true });
    expect(elsewhere).not.toContain('Send it');
    expect(elsewhere).toContain('on your phone');
    // Without the host's own buttons, a screen elsewhere offers no step either.
    const plain = draw(grid, { answerElsewhere: true, onAnswer: () => {} });
    expect(plain).toContain('on your phone');
    expect(plain).not.toContain('>Answer<');
  });

  it('draws pages as dots on a narrow screen', () => {
    const html = renderToStaticMarkup(
      <Screen
        width={820}
        height={1180}
        grid={FIXTURE_TABLET_GRID}
        name="Home"
        assistant="Dusty"
        now={FIXTURE_NOW}
      />,
    );
    expect(html).toContain('aria-label="Kitchen, page 1 of 2"');
  });

  it('draws the cells and no modal while editing', () => {
    const html = draw(FIXTURE_BOX_GRID_WRONG, { editing: true });
    expect(html).not.toContain('role="dialog"');
    expect(html.match(/data-widget=/g)?.length).toBe(7);
  });

  it('shows only the time when the lock says so', () => {
    const html = draw(FIXTURE_BOX_GRID, { onlyTime: true });
    expect(html).toContain('14:34');
    expect(html).not.toContain('data-widget=');
  });

  it('says the draft is being tried', () => {
    const until = new Date(FIXTURE_NOW + 42_000).toISOString();
    expect(draw({ ...FIXTURE_BOX_GRID, trying: { until } })).toContain('42 s');
  });

  it('names only the pages whose time it is, and starts on the one whose window is open', () => {
    // 14:34 on a Tuesday: the afternoon page is in, the morning page isn't.
    const [overview, media, house] = FIXTURE_BOX_GRID.layout.pages;
    if (!overview || !media || !house) throw new Error('pages');
    const layout = {
      ...FIXTURE_BOX_GRID.layout,
      pages: [
        overview,
        { ...media, show: { from: '07:00', to: '09:00' } },
        { ...house, show: { from: '14:00', to: '15:00', days: ['tue' as const] } },
      ],
    };
    for (const locale of ['en-GB', 'nl-NL']) {
      const html = draw({ ...FIXTURE_BOX_GRID, layout }, { locale });
      expect(html).toContain('>House</button>');
      expect(html).not.toContain('>Media</button>');
      expect(html).toContain('aria-current="page">House');
      expect(html).toContain('data-widget="w_door"');
    }
    // The editor shows every page, whatever the time.
    expect(draw({ ...FIXTURE_BOX_GRID, layout }, { editing: true, page: 0 })).toContain('>Media</button>');
  });

  it('opens the doorbell big over the dashboard, with what happened, the minute running down and Back', () => {
    const html = draw(FIXTURE_DOORBELL_GRID);
    expect(html).toContain('Someone’s at the door');
    expect(html).toContain('data-widget="w_spotlight"');
    expect(html).toContain('Rang at 14:34');
    expect(html).toContain('>Back</button>');
    // 40 of its 60 seconds left.
    expect(html).toMatch(/--left:66\.6\d*%/);
    // The pages wait while it shows.
    expect(html).not.toContain('aria-label="Pages"');
  });

  it('shows the doorbell’s locked form on a locked screen, and nothing once its minute is over', () => {
    const locked = draw(FIXTURE_DOORBELL_GRID_LOCKED);
    expect(locked).toContain('Someone’s at the door');
    expect(locked).toContain('Unlock to see it');
    expect(locked).not.toContain('<img');
    expect(draw(FIXTURE_DOORBELL_GRID, { now: FIXTURE_NOW + 41_000 })).not.toContain('Someone’s at the door');
    expect(draw(FIXTURE_DOORBELL_GRID, { onlyTime: true })).not.toContain('Someone’s at the door');
    expect(draw(FIXTURE_DOORBELL_GRID, { editing: true })).not.toContain('Someone’s at the door');
  });

  it('keeps an outage’s modal back while the doorbell shows', () => {
    const html = draw({ ...FIXTURE_DOORBELL_GRID, attention: FIXTURE_BOX_GRID_WRONG.attention });
    expect(html).not.toContain('role="dialog"');
    expect(html).toContain('Someone’s at the door');
  });
});

describe('<AttentionModal>', () => {
  it('draws Dutch navigation, actions and elapsed time', () => {
    const html = renderToStaticMarkup(
      <AttentionModal
        attention={{ items: [FIXTURE_OUTAGE, FIXTURE_QUESTION], more: 0 }}
        away={new Set()}
        state={MODAL_CLOSED}
        onState={() => {}}
        onAway={() => {}}
        onFix={() => {}}
        width={860}
        now={Date.parse(FIXTURE_OUTAGE.since) + 130 * 60_000}
        env={{ assistant: FIXTURE_ASSISTANT, timeZone: FIXTURE_TIME_ZONE, locale: 'nl-BE', editing: false }}
      />,
    );
    expect(html).toContain('aria-label="Sluiten"');
    expect(html).toContain('aria-label="Volgende"');
    expect(html).toContain('1 van 2');
    expect(html).toContain('Sinds 14:30 · 2 u 10 min');
    expect(html).toContain('Vraag Dusty');
    expect(html).toContain('Nu niet');
  });
});

describe('<WidgetView>', () => {
  const home = (view: DeskHomeboxView, w: number, h: number) =>
    renderToStaticMarkup(
      <EnvProvider value={{ assistant: FIXTURE_ASSISTANT, editing: false }}>
        <WidgetView
          widget={{ id: view.id, type: 'panel', ref: 'homebox:room:kitchen', opts: {} }}
          view={view}
          calm={FIXTURE_CALM}
          w={w}
          h={h}
          pw={w * 144 + (w - 1) * 12}
          ph={h * 135 + (h - 1) * 12}
          now={FIXTURE_NOW}
        />
      </EnvProvider>,
    );

  it('draws a Home room big with its lights lit, and one row high its figure and line', () => {
    const room: DeskHomeboxView = {
      kind: 'homebox',
      id: 'w_kitchen',
      show: 'room',
      title: 'Kitchen',
      side: 'Someone here',
      big: { value: '21.8', unit: '°C', rest: '49 %' },
      line: 'Set to 21.5 °C · heating 12 %',
      rows: [
        { title: 'Ceiling', value: 'On · 80 %', lit: true },
        { title: 'Dining table', value: 'Off', lit: false },
      ],
    };
    const big = home(room, 3, 3);
    // The figure keeps its unit beside it.
    expect(big).toContain('21.8\u00a0°C');
    expect(big).toContain('Someone here');
    expect(big).toContain('On · 80 %');
    expect(big).toMatch(/data-on="true"/);
    const small = home(room, 2, 1);
    expect(small).toContain('Set to 21.5 °C');
    expect(small).not.toContain('Dining table');
    // A Home box that doesn't answer: what it showed, with when it was read.
    expect(home({ ...room, asOf: 'As of 14:32' }, 3, 2)).toContain('As of 14:32');
  });

  it('draws Energy now’s figures and where the power comes from where there’s room', () => {
    const energy: DeskHomeboxView = {
      kind: 'homebox',
      id: 'w_energy',
      show: 'energy',
      title: 'Energy now',
      figures: [
        { sign: 'sun', label: 'Sun', value: '0.6 kW' },
        { sign: 'grid', label: 'Grid', value: '1.7 kW' },
      ],
      share: {
        label: 'Now from',
        parts: [
          { sign: 'sun', label: 'Sun 26 %', pct: 26 },
          { sign: 'grid', label: 'Grid 74 %', pct: 74 },
        ],
      },
    };
    expect(home(energy, 2, 2)).toContain('Grid 74 %');
    expect(home(energy, 2, 1)).not.toContain('Now from');
    expect(home(energy, 2, 1)).toContain('1.7 kW');
  });

  /** A Home widget on a screen whose host sends controls, or not, locked or not, in the editor or not. */
  const homeWith = (
    view: DeskHomeboxView,
    w: number,
    h: number,
    env: { controls?: boolean; locked?: boolean; editing?: boolean } = { controls: true },
  ) =>
    renderToStaticMarkup(
      <EnvProvider
        value={{
          assistant: FIXTURE_ASSISTANT,
          editing: env.editing ?? false,
          locked: env.locked,
          onUnlock: () => {},
          home: env.controls
            ? new HomeControlStore({ send: async () => ({ ok: true, outcome: 'confirmed' }) })
            : undefined,
        }}
      >
        <WidgetView
          widget={{ id: view.id, type: 'panel', ref: 'homebox:room:kitchen', opts: {} }}
          view={view}
          calm={FIXTURE_CALM}
          w={w}
          h={h}
          pw={w * 144 + (w - 1) * 12}
          ph={h * 135 + (h - 1) * 12}
          now={FIXTURE_NOW}
        />
      </EnvProvider>,
    );
  const kitchen: DeskHomeboxView = {
    kind: 'homebox',
    id: 'w_kitchen',
    show: 'room',
    title: 'Kitchen',
    big: { value: '21.8', unit: '°C', rest: '49 %' },
    line: 'Set to 21.5 °C · heating 12 %',
    rows: [
      {
        title: 'Ceiling',
        value: 'On · 80 %',
        lit: true,
        device: 'kitchen-ceiling',
        level: 80,
        controls: { on: 'on', level: 'brightness' },
      },
      { title: 'Dining table', value: 'Off', lit: false, device: 'kitchen-dining', controls: { on: 'on' } },
    ],
    setpoint: {
      device: 'kitchen-thermostat',
      control: 'set-to',
      value: 21.5,
      min: 5,
      max: 30,
      step: 0.5,
      unit: '°C',
    },
  };

  it('draws a room’s switches and its set point’s minus and plus where its host sends controls', () => {
    const html = home(kitchen, 3, 3);
    // A host that doesn't send controls (an older one, the box's own console) draws it as it read.
    expect(html).not.toContain('role="switch"');
    const live = homeWith(kitchen, 3, 3);
    expect(live).toContain('role="switch"');
    expect(live).toContain('aria-label="Ceiling"');
    expect(live).toMatch(/aria-checked="true"[^>]*aria-label="Ceiling"/);
    expect(live).toContain('aria-label="Raise set point"');
    expect(live).toContain('21.5 °C');
    expect(live).toContain('data-home-row="kitchen-ceiling"');
    // Three cells wide a dimmer has no room beside its switch; opened big (or wider) it does.
    expect(live).not.toContain('role="slider"');
    expect(homeWith(kitchen, 6, 4)).toContain('aria-label="Ceiling brightness"');
    // The editor shows how it will look, but nothing there reacts or takes the focus.
    const editing = homeWith(kitchen, 3, 3, { editing: true });
    expect(editing).toContain('role="switch"');
    expect(editing).toMatch(/role="switch"[^>]*tabindex="-1"/);
  });

  it('gives a blind its slider where the row has room', () => {
    const blinds: DeskHomeboxView = {
      kind: 'homebox',
      id: 'w_blinds',
      show: 'blinds',
      title: 'Blinds',
      side: 'Living room',
      rows: [
        {
          title: 'Left blind',
          value: '30 % closed',
          device: 'living-room-blind-left',
          closed: 30,
          controls: { closed: 'closed' },
        },
      ],
    };
    const html = homeWith(blinds, 3, 2);
    expect(html).toContain('aria-label="Left blind, how far closed"');
    expect(html).toContain('aria-valuenow="30"');
    expect(html).toContain('aria-valuetext="30 % closed"');
  });

  it('greys every control while control is paused, and says so', () => {
    const html = homeWith({ ...kitchen, paused: true }, 3, 3);
    expect(html).toContain('Control is paused');
    expect(html).toMatch(/role="switch"[^>]*aria-disabled="true"/);
    expect(html).toContain('disabled=""');
  });

  it('opens a gate only once the screen is unlocked', () => {
    const gate: DeskHomeboxView = {
      kind: 'homebox',
      id: 'w_gate',
      show: 'door',
      title: 'Gate',
      side: 'Garden',
      big: { value: 'Closed' },
      line: 'Since 09:14',
      door: { device: 'garden-gate', open: 'open', isOpen: false },
    };
    const locked = homeWith(gate, 2, 1, { controls: true, locked: true });
    expect(locked).toContain('Unlock to open');
    expect(locked).not.toContain('Open Gate');
    const unlocked = homeWith(gate, 2, 1, { controls: true, locked: false });
    expect(unlocked).toContain('aria-label="Open Gate"');
    expect(
      homeWith(
        { ...gate, door: { device: 'garden-gate', open: 'open', isOpen: true }, big: { value: 'Open' } },
        2,
        1,
        {
          controls: true,
          locked: false,
        },
      ),
    ).toContain('aria-label="Close Gate"');
    // In Dutch too.
    expect(
      renderToStaticMarkup(
        <EnvProvider
          value={{
            assistant: FIXTURE_ASSISTANT,
            editing: false,
            locale: 'nl',
            locked: true,
            home: new HomeControlStore({ send: async () => ({ ok: true, outcome: 'confirmed' }) }),
          }}
        >
          <WidgetView
            widget={{ id: gate.id, type: 'panel', ref: 'homebox:door:garden-gate', opts: {} }}
            view={gate}
            calm={FIXTURE_CALM}
            w={2}
            h={1}
            pw={300}
            ph={135}
          />
        </EnvProvider>,
      ),
    ).toContain('Ontgrendel om te openen');
  });

  describe('a room’s scenes', () => {
    const names = [
      'Dinner',
      'Cooking',
      'Breakfast',
      'Everything off',
      'Movie',
      'Reading',
      'Night',
      'Away',
      'Party',
    ];
    const scenes: DeskHomeboxView = {
      kind: 'homebox',
      id: 'w_scenes',
      show: 'room',
      part: 'scenes',
      title: 'Kitchen scenes',
      side: 'Kitchen',
      scenes: names.map((name, i) => ({ scene: `hs_kitchenscene${'abcdefghi'[i]}aaa`, name })),
    };
    const draw = (
      view: DeskHomeboxView,
      w: number,
      h: number,
      env: { pressable?: boolean; big?: boolean; locked?: boolean; editing?: boolean } = { pressable: true },
    ) =>
      renderToStaticMarkup(
        <EnvProvider
          value={{
            assistant: FIXTURE_ASSISTANT,
            editing: env.editing ?? false,
            locked: env.locked,
            scenes: env.pressable
              ? new HomeSceneStore({ send: async () => ({ ok: true, outcome: 'confirmed' }) })
              : undefined,
          }}
        >
          <WidgetView
            widget={{ id: view.id, type: 'panel', ref: 'homebox:room:kitchen', opts: { part: 'scenes' } }}
            view={view}
            calm={FIXTURE_CALM}
            w={w}
            h={h}
            pw={w * 144 + (w - 1) * 12}
            ph={h * 135 + (h - 1) * 12}
            now={FIXTURE_NOW}
            big={env.big}
          />
        </EnvProvider>,
      );
    const buttons = (html: string) => html.match(/data-scene="/g)?.length ?? 0;

    it('shows as many buttons as fit its size, and every scene opened big', () => {
      expect(buttons(draw(scenes, 2, 1))).toBe(2);
      expect(buttons(draw(scenes, 3, 2))).toBe(4);
      expect(buttons(draw(scenes, 6, 2))).toBe(8);
      expect(buttons(draw(scenes, 3, 4))).toBe(8);
      expect(buttons(draw(scenes, 3, 2, { pressable: true, big: true }))).toBe(names.length);
      const html = draw(scenes, 3, 2);
      expect(html).toContain('>Scenes<');
      expect(html).toContain('Kitchen');
      expect(html).not.toContain('aria-disabled');
    });

    it('works on a locked screen, and greys while control is paused', () => {
      expect(draw(scenes, 3, 2, { pressable: true, locked: true })).not.toContain('aria-disabled');
      const paused = draw({ ...scenes, paused: true }, 3, 2);
      expect(paused).toContain('>Paused<');
      expect(paused.match(/aria-disabled="true"/g)?.length).toBe(4);
      // A host that doesn't send scenes draws them as they read, greyed.
      expect(draw(scenes, 3, 2, { pressable: false })).toContain('aria-disabled="true"');
      // The editor draws them as they will look, out of the focus order.
      const editing = draw(scenes, 3, 2, { pressable: false, editing: true });
      expect(editing).not.toContain('aria-disabled');
      expect(editing).toMatch(/data-scene="[^"]+"[^>]*tabindex="-1"|tabindex="-1"[^>]*data-scene=/);
    });

    it('leaves a Room widget without scene buttons', () => {
      const { part: _part, ...room } = scenes;
      expect(buttons(draw({ ...room, title: 'Kitchen' }, 3, 2))).toBe(0);
    });
  });

  it('draws now playing as a count, a list, posters', () => {
    expect(widget('w_playing', 'panel', 2, 1)).toContain('2 watching');
    expect(widget('w_playing', 'panel', 2, 2)).toContain('Sanne · iPad');
    expect(widget('w_playing', 'panel', 4, 2)).toContain('1:42 of 2:46');
  });

  it('draws a server’s figure, meters and chart', () => {
    expect(widget('w_pve01', 'server', 2, 1)).toContain('processor');
    expect(widget('w_pve01', 'server', 2, 2)).toContain('Memory');
    expect(widget('w_pve01', 'server', 4, 2)).toContain('Processor · 24 h');
  });

  it('localizes weather headings, weekdays, measurements and meter labels in Dutch', () => {
    const weather = widget('w_weather', 'weather', 4, 3, 'nl');
    expect(weather).toContain('>Vandaag<');
    expect(weather).toContain('>wo<');
    expect(weather).toContain('2,3 mm');
    expect(weather).toMatch(/Zonsopkomst \d\d:\d\d · Zonsondergang \d\d:\d\d/);
    const meters = widget('w_pve01', 'server', 2, 2, 'nl');
    expect(meters).toContain('aria-label="Geheugen ');
  });

  it('draws a problem in its place, a locked view as locked', () => {
    const v = FIXTURE_VIEWS.find((x) => x.id === 'w_queue') ?? FIXTURE_VIEWS[0];
    if (!v) throw new Error('no queue');
    const bad = renderToStaticMarkup(
      <WidgetView
        widget={{ id: v.id, type: 'panel', opts: {} }}
        view={{ ...v, problem: { text: 'Stopped', detail: 'It runs on pve-02, which is down.' } }}
        w={4}
        h={2}
        pw={600}
        ph={280}
      />,
    );
    expect(bad).toContain('data-tone="bad"');
    expect(bad).toContain('Stopped');
    const locked = renderToStaticMarkup(
      <WidgetView
        widget={{ id: v.id, type: 'panel', opts: {} }}
        view={{ ...v, locked: true }}
        w={4}
        h={2}
        pw={600}
        ph={280}
      />,
    );
    expect(locked).toContain('Unlock to see it');
    expect(locked).not.toContain('Shōgun');
  });

  it('keeps Whombat’s own sign over a locked Done today', () => {
    const v = FIXTURE_VIEWS.find((x) => x.id === 'w_done');
    if (v?.kind !== 'list') throw new Error('no done');
    const html = renderToStaticMarkup(
      <WidgetView
        widget={{ id: v.id, type: 'done', opts: {} }}
        view={{ ...v, rows: [], locked: true }}
        w={2}
        h={2}
        pw={300}
        ph={280}
      />,
    );
    expect(html).toContain('Unlock to see it');
    expect(html).toContain('Done today');
    expect(html).not.toContain('Renewed');
  });

  it('draws the weather from the temperature alone up to the hours and the days, with MET’s credit where there’s room', () => {
    const tile = widget('w_weather', 'weather', 1, 1);
    expect(tile).toContain('11°');
    expect(tile).not.toContain('Partly cloudy');
    expect(tile).not.toContain('MET Norway');
    expect(widget('w_weather', 'weather', 2, 1)).toContain('Partly cloudy');
    const strip = widget('w_weather', 'weather', 4, 1);
    expect(strip).toContain('Now');
    expect(strip).not.toContain('MET Norway');
    const block = widget('w_weather', 'weather', 2, 2);
    expect(block).toContain('Amsterdam');
    expect(block).toContain('Data from MET Norway');
    expect(block).not.toContain('Today');
    const large = widget('w_weather', 'weather', 4, 3);
    expect(large).toContain('Today');
    expect(large).toContain('Wed');
    // The test draws without the Whombat's time zone, so only that the times are there.
    expect(large).toMatch(/Sunrise \d\d:\d\d · Sunset \d\d:\d\d/);
    expect(large).toContain('Data from MET Norway');
  });

  it('says the weather couldn’t be read as every problem, and how to choose the news', () => {
    const bad = widget('w_weather_wrong', 'weather', 2, 2);
    expect(bad).toContain('data-tone="bad"');
    expect(bad).toContain('Can’t read the weather');
    expect(widget('w_news_none', 'news', 3, 2)).toContain('Choose your news in Settings');
    const news = widget('w_news', 'news', 3, 2);
    expect(news).toContain('New cycle bridge');
    expect(news).toContain('AT5 · 13:40');
  });

  it('draws the calm glance’s servers with the rest counted', () => {
    const html = widget('w_strip', 'strip', 6, 1);
    expect(html).toContain('pve-01');
    expect(html).toContain('+3');
  });
});

describe('<WidgetPreview>', () => {
  it('draws one widget alone, scaled, with nothing to touch', () => {
    const view = FIXTURE_VIEWS.find((v) => v.id === 'w_pve01');
    const html = renderToStaticMarkup(
      <WidgetPreview
        widget={{ id: 'w_pve01', type: 'server', opts: {} }}
        view={view}
        w={2}
        h={2}
        width={300}
        assistant="Dusty"
      />,
    );
    expect(html).toContain('pve-01');
    expect(html).toContain('data-theme="dark"');
    expect(html).not.toContain('<button');
  });

  it('uses the preview’s language for its widget', () => {
    const html = renderToStaticMarkup(
      <WidgetPreview
        widget={{ id: 'w_clock', type: 'clock', opts: {} }}
        w={4}
        h={2}
        width={300}
        assistant={FIXTURE_ASSISTANT}
        timeZone={FIXTURE_TIME_ZONE}
        now={FIXTURE_NOW}
        locale="nl-BE"
      />,
    );
    expect(html).toContain('lang="nl-BE"');
    expect(html).toContain('dinsdag 27 oktober');
  });
});

describe('limits and bars as blocks', () => {
  const lit = (html: string) => (html.match(/data-on="true"/g) ?? []).length;

  it('draws every subscription wide: its mark, its limits as blocks with their resets, how it is', () => {
    const html = widget('w_fusebox_subs', 'panel', 8, 5);
    for (const words of [
      'work@example.com',
      'Meta · Muse Code Max',
      '5H',
      'WEEK',
      'resets 30 Nov',
      'used 2 min ago',
    ])
      expect(html, words).toContain(words);
    expect(html).toContain('4 of 6 working');
    expect(html).toContain('Used up until Fri 09:00');
    // Seven rows, Meta's and Antigravity's with two meters: nine lines of blocks.
    expect(html.match(/role="img" aria-label="(5H|WEEK) /g)).toHaveLength(9);
    // Antigravity's own logo, not its letter.
    expect(html).toContain('data-mark="antigravity"');
    // Wide, the reset stands beside the blocks only.
    expect(html).not.toContain('Claude · Max · Resets');
  });

  it('keeps all six on half the screen, when each one’s usage resets under its name; the week alone on a small one', () => {
    const half = widget('w_fusebox_subs', 'panel', 4, 3);
    expect(half).toContain('Claude · Max · Resets Fri 09:00');
    expect(half).toContain('Meta · Muse Code Max · Resets 30 Nov');
    // Its state is in its blocks, but for one that is off: nothing else says so.
    expect(half).not.toContain('Used up until Fri 09:00');
    expect(half).toContain('Claude · Off in Fusebox');
    // Not beside the blocks too.
    expect(half).not.toContain('>resets 2 Dec<');
    expect(half.match(/muse@example.com/g)).toHaveLength(1);
    const small = widget('w_fusebox_subs', 'panel', 2, 3);
    expect(small).toContain('muse@example.com');
    expect(small).toContain('1 % used');
    expect(small).not.toContain('5H');
  });

  it('draws a bar as the server card’s blocks', () => {
    const html = widget('w_queue', 'panel', 3, 2);
    expect(html).not.toContain('width:78%');
    // Twenty blocks until measured: 78 % lights sixteen of the first bar's.
    expect(lit(html)).toBeGreaterThanOrEqual(16);
  });
});

describe('the Software page', () => {
  const page = (view: DeskFlowsView, env: { locale?: string; pictures?: boolean } = {}) =>
    renderToStaticMarkup(
      <EnvProvider
        value={{
          assistant: FIXTURE_ASSISTANT,
          timeZone: FIXTURE_TIME_ZONE,
          locale: env.locale,
          editing: false,
          ...(env.pictures
            ? {
                elderPicture: (elder: string, pose: string) => `/art/${elder}-${pose}.webp`,
                councilRoom: '/art/room.webp',
              }
            : {}),
        }}
      >
        <WidgetView
          widget={{ id: 'w_software', type: 'software', opts: {} }}
          view={view}
          w={8}
          h={5}
          pw={1240}
          ph={724}
        />
      </EnvProvider>,
    );
  const words = SCREEN_WORDS.flows;
  const SHIP = FIXTURE_FLOWS_VIEW.ship as NonNullable<DeskFlowsView['ship']>;
  /** One lane's own HTML. */
  const lane = (html: string, key: string) =>
    html.slice(html.indexOf(`data-lane="${key}"`)).split('data-lane=')[1] ?? '';
  /** Where the lines drawn from a node go. */
  const from = (html: string, node: string) =>
    [...html.matchAll(new RegExp(`data-from="${node}" data-to="([^"]+)"`, 'g'))].map((m) => m[1]).sort();

  it('draws the journey: the models, the work, what is out, and the machines under it', () => {
    const html = page(FIXTURE_FLOWS_VIEW, { pictures: true });
    for (const text of [
      'Seven at work, one waits for you',
      '1,174',
      '179 % of 300 % left this week',
      'Finance books receipts from mail',
      '2 of 3 parts',
      'Sorting receipts from mail',
      'keep the old image',
      '46 today, 18 failed',
      'Next: 27 Oct · no. 4',
      'With “House wave 5: room list”',
      '3.235.0',
      '26 Oct · no. 2',
      'the-falcon',
      '8 threads at work, 11 helpers',
      // Branches as people say them, without their `t3/`.
      'Checking finance-receipts',
    ])
      expect(html, text).toContain(text);
    // A page of its own: 1:1 native on the box's 1240 × 724 widget.
    expect(html).toContain('data-view="flows"');
    expect(html).toContain('scale(1)');
    // Each check's ring has as many parts as it checks.
    expect(html).toContain('data-ring="check" data-parts="3"');
    expect(html).toContain('data-ring="join" data-parts="5"');
  });

  it('runs the tokens into the lanes, and nothing into work that doesn’t move', () => {
    const html = page(FIXTURE_FLOWS_VIEW);
    expect(from(html, 'maker:openai')).toEqual(['row:th_notes']);
    expect(from(html, 'maker:gemini')).toEqual(['row:th_council', 'row:th_house6']);
    expect(html).toContain('data-lane="row:th_installer"');
    expect(html).not.toContain('data-to="row:th_installer"');
    const still = page(FIXTURE_FLOWS_VIEW_STILL);
    expect(still).not.toContain('data-from="maker:');
    // Nothing at work: what was finished today.
    expect(still).toContain('Hosts guide in plain English');
    expect(from(page(FIXTURE_FLOWS_VIEW_WHOMBAT), 'maker:claude')).toEqual(['whombat']);
    expect(from(page(FIXTURE_FLOWS_VIEW_OLDER), 'maker:openai')).toEqual(['row:th_notes']);
  });

  it('says what each lane does: its work, its change, or that it waits', () => {
    const html = page(FIXTURE_FLOWS_VIEW);
    expect(lane(html, 'row:th_finance')).toContain(words.change.joining);
    expect(lane(html, 'row:th_notes')).toContain(words.change.chipFixing);
    expect(lane(html, 'row:th_notes')).toContain('data-tone="warn"');
    expect(html).toContain(words.lane.caught);
    expect(lane(html, 'row:th_installer')).toContain(words.thread.waiting);
    // A check that fails while its agent still works on it is no problem caught, nor is one the machine couldn't run.
    const halfway = page(FIXTURE_FLOWS_VIEW_HALFWAY);
    expect(halfway).not.toContain(words.lane.caught);
    expect(lane(halfway, 'row:th_notes')).toContain(words.lane.notYet);
    expect(lane(halfway, 'row:th_notes')).not.toContain('data-tone="warn"');
    expect(lane(halfway, 'change:c_portal0000')).toContain(words.change.machine);
    const writing = page({ ...FIXTURE_FLOWS_VIEW, ship: { ...SHIP, changes: [] } });
    expect(lane(writing, 'row:th_house6')).toContain(words.doing.editing);
    expect(lane(writing, 'row:th_notes')).toContain('Screen checks failed');
  });

  it('sits a council on its lead’s lane, its elders in their makers’ order, and shows none while none sits', () => {
    const html = page(FIXTURE_FLOWS_VIEW, { pictures: true });
    const lead = lane(html, 'row:th_council');
    expect(lead).toContain('round 2 of 4');
    const order = ['weaver-thinking', 'tinker-agrees', 'scholar-thinking'].map((p) =>
      lead.indexOf(`/art/${p}.webp`),
    );
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(page({ ...FIXTURE_FLOWS_VIEW, council: undefined }, { pictures: true })).not.toContain('/art/');
    // Without the paintings each elder is its maker's mark.
    expect(page(FIXTURE_FLOWS_VIEW)).not.toContain('<img');
  });

  it('keeps red for what needs people, and says it at the top', () => {
    const caught = page(FIXTURE_FLOWS_VIEW);
    expect(caught).not.toContain('data-alert="bad"');
    expect(caught).toContain('data-need="row:th_installer"');
    const calm = { ...FIXTURE_FLOWS_VIEW, threads: [] };
    const night = page({ ...calm, ship: { ...SHIP, night: { state: 'failed' } } });
    expect(night).toContain('data-alert="bad"');
    expect(night).toContain(words.night.failed);
    const stopped = page({
      ...calm,
      ship: { ...SHIP, release: { ...SHIP.release, candidate: { label: 'r', state: 'failed' } } },
    });
    expect(stopped).toContain(words.need.stopped);
    expect(stopped).toContain('data-release="bad"');
  });

  it('says what a command is about, that a thread waits for one, and what else keeps a machine busy', () => {
    const html = page(FIXTURE_FLOWS_VIEW_NIGHT);
    const own = lane(html, 'row:th_finance');
    expect(own).toContain('Compare the receipts');
    expect(own).not.toContain(words.doing.command);
    expect(lane(html, 'row:th_house6')).toContain(`Waiting: Follow the rest`);
    expect(lane(html, 'row:th_house6')).toContain('41 min');
    expect(html).toContain('Busy with gradle and ci-worker');
    expect(html).toContain('3 threads at work, 1 helper<');
    // One of two subscriptions nearly used up, which their sum hides.
    expect(html).toContain('Max 2 has 12 % left this week');
  });

  it('names what joined today while nothing is on its way there, and nothing of it while locked', () => {
    const list = (html: string) =>
      html.split(`aria-label="${words.zone.joined}"`)[1]?.split('</ul>')[0] ?? '';
    const html = list(page(FIXTURE_FLOWS_VIEW_NIGHT));
    expect(html).toContain('Garden app: watering');
    expect(html).not.toContain('Yesterday’s work');
    expect(list(page({ ...FIXTURE_FLOWS_VIEW_NIGHT, locked: true }))).toBe('');
    expect(list(page(FIXTURE_FLOWS_VIEW))).toBe('');
  });

  it('offers to let the assistant fix it only where it can be asked', () => {
    const grid = { ...FIXTURE_SOFTWARE_GRID, views: [FIXTURE_FLOWS_VIEW_NIGHT] };
    const size = { width: 1280, height: 800 };
    const fix = 'Let Dusty fix it';
    expect(draw(grid, { ...size, onAskAssistant: () => {} })).toContain(fix);
    expect(draw(grid, size)).not.toContain(fix);
    expect(draw(grid, { ...size, editing: true, onAskAssistant: () => {} })).not.toContain(fix);
  });

  it('draws what a locked screen leaves: the flows and the states, not what the work is about', () => {
    const html = page(FIXTURE_FLOWS_VIEW_LOCKED);
    const open = FIXTURE_FLOWS_VIEW;
    for (const t of open.threads) {
      expect(html).not.toContain(t.title);
      if (t.step) expect(html).not.toContain(t.step);
    }
    for (const c of open.ship?.changes ?? []) if (c.title) expect(html).not.toContain(c.title);
    for (const branch of open.ship?.land.queue ?? []) expect(html).not.toContain(branch);
    expect(html).not.toContain('Sorting receipts from mail');
    expect(html).toContain(SCREEN_WORDS.locked.hidden);
    const lines = (h: string) => h.match(/data-stream=/g)?.length;
    expect(lines(html)).toBe(lines(page(open)));
  });

  it('draws a feed that names no changes from its tests and its land', () => {
    const html = page(FIXTURE_FLOWS_VIEW_PIPELINE);
    expect(html).toContain('data-ring="join"');
    expect(html).toContain('finance-receipts');
  });

  it('says what isn’t connected, and what doesn’t answer just now', () => {
    const empty = page(FIXTURE_FLOWS_VIEW_EMPTY);
    for (const note of [words.missing.models, words.missing.code, words.missing.builds, words.machines.none])
      expect(empty).toContain(note);
    const down = page(FIXTURE_FLOWS_VIEW_DOWN);
    expect(down).toContain(words.down.models);
    expect(down).toContain(words.down.builds);
    expect(down).not.toContain(words.down.code);
    expect(down).toContain('27 Oct · no. 4');
  });

  it('speaks Dutch', () => {
    const html = page(FIXTURE_FLOWS_VIEW, { locale: 'nl-NL' });
    for (const text of ['Zeven aan het werk', '1.174', 'ronde 2', screenWords('nl-NL').flows.zone.joining])
      expect(html).toContain(text);
  });

  it('answers taps on its work and its machines where it fills the screen, and none while it is edited', () => {
    const size = { width: 1280, height: 800 };
    const plain = draw(FIXTURE_SOFTWARE_GRID, { ...size, onServer: () => {} });
    expect(plain).toMatch(/<button[^>]*data-lane="row:th_finance"/);
    expect(plain).toContain('aria-label="the-falcon"');
    // Nothing over the page opens it big: it already has the whole screen.
    expect(plain).not.toMatch(/<button[^>]*aria-label="Software"/);
    expect(draw(FIXTURE_SOFTWARE_GRID, size)).not.toContain('aria-label="the-falcon"');
    expect(draw(FIXTURE_SOFTWARE_GRID, { ...size, editing: true, onServer: () => {} })).not.toContain(
      '<button',
    );
  });
});
