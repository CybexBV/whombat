import {
  type DeskCatalogGroup,
  type DeskGrid,
  type DeskLayout,
  type DeskWidget,
  deskLayoutProblem,
} from '@whombat/core';
import { HOME_SCREENS_MINOR, SOFTWARE_PAGE_MINOR, WEATHER_NEWS_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { catalogFor, gridFor, layoutFor, screenDetailFor, viewsFor, withHiddenWidgets } from './older-apps';

const OLD = WEATHER_NEWS_MINOR - 1;
/** The first minor whose apps parse a `house:` ref. */
const HOUSE_REFS = 78;
const w = (id: string, type: DeskWidget['type'], x: number, y: number, wd = 2, h = 2): DeskWidget => ({
  id,
  type,
  opts: {},
  x,
  y,
  w: wd,
  h,
});

/** The layout as stored: a clock, the weather beside it, the news under it; on a second page the news alone. */
const stored: DeskLayout = {
  pages: [
    {
      id: 'p_first',
      name: 'Overview',
      layouts: {
        '8x5': [
          w('w_clock', 'clock', 0, 0),
          w('w_weather', 'weather', 2, 0),
          w('w_news', 'news', 0, 2, 4, 2),
        ],
        '4x6': [w('w_clock', 'clock', 0, 0), w('w_weather', 'weather', 2, 0)],
      },
      last: '8x5',
    },
    { id: 'p_news', name: 'News', layouts: { '8x5': [w('w_news2', 'news', 0, 0, 4, 3)] }, last: '8x5' },
  ],
  turn: 'touch',
  size: 'normal',
};

describe('an app from before the weather and the news', () => {
  it('reads layouts without those widgets, and a newer app reads them all', () => {
    const old = layoutFor(stored, OLD);
    expect(old.pages[0]?.layouts['8x5']?.map((x) => x.id)).toEqual(['w_clock']);
    expect(old.pages[0]?.layouts['4x6']?.map((x) => x.id)).toEqual(['w_clock']);
    expect(old.pages[1]?.layouts['8x5']).toEqual([]);
    expect(deskLayoutProblem(old)).toBeNull();
    expect(layoutFor(stored, WEATHER_NEWS_MINOR)).toEqual(stored);
    expect(layoutFor(stored, SOFTWARE_PAGE_MINOR)).toEqual(stored);
    expect(layoutFor(stored, HOUSE_REFS)).toEqual(stored);
    expect(layoutFor(stored, undefined)).toBe(stored);
    const detail = { layout: stored } as Parameters<typeof screenDetailFor>[0];
    expect(screenDetailFor(detail, OLD).layout).toEqual(old);
  });

  it('gets its saved layout back with the widgets it couldn’t see, where they were', () => {
    const saved = layoutFor(stored, OLD);
    // It moved the clock down and added nothing over the hidden ones.
    const moved: DeskLayout = {
      ...saved,
      pages: saved.pages.map((p) =>
        p.id === 'p_first' ? { ...p, layouts: { ...p.layouts, '8x5': [w('w_clock', 'clock', 6, 3)] } } : p,
      ),
    };
    const back = withHiddenWidgets(moved, stored, OLD);
    expect(back.pages[0]?.layouts['8x5']?.map((x) => [x.id, x.x, x.y])).toEqual([
      ['w_clock', 6, 3],
      ['w_weather', 2, 0],
      ['w_news', 0, 2],
    ]);
    expect(back.pages[0]?.layouts['4x6']?.map((x) => x.id)).toEqual(['w_clock', 'w_weather']);
    expect(back.pages[1]?.layouts['8x5']?.map((x) => x.id)).toEqual(['w_news2']);
    expect(deskLayoutProblem(back)).toBeNull();
    // Saved again unchanged, it is the stored layout.
    expect(withHiddenWidgets(saved, stored, OLD)).toEqual(stored);
  });

  it('leaves out one whose place it filled, whose page or shape it removed', () => {
    const saved: DeskLayout = {
      ...stored,
      pages: [
        {
          id: 'p_first',
          name: 'Overview',
          // A server over the weather's place; the 4x6 layout gone.
          layouts: { '8x5': [w('w_clock', 'clock', 0, 0), w('w_srv', 'strip', 2, 0, 2, 1)] },
          last: '8x5',
        },
      ],
    };
    const back = withHiddenWidgets(saved, stored, OLD);
    expect(back.pages.map((p) => p.id)).toEqual(['p_first']);
    expect(back.pages[0]?.layouts['8x5']?.map((x) => x.id)).toEqual(['w_clock', 'w_srv', 'w_news']);
    expect(Object.keys(back.pages[0]?.layouts ?? {})).toEqual(['8x5']);
    expect(deskLayoutProblem(back)).toBeNull();
  });

  it('keeps what a newer app saves as it is', () => {
    const saved = layoutFor(stored, OLD);
    expect(withHiddenWidgets(saved, stored, WEATHER_NEWS_MINOR)).toEqual(saved);
    expect(withHiddenWidgets(saved, stored, SOFTWARE_PAGE_MINOR)).toEqual(saved);
    expect(withHiddenWidgets(saved, stored, HOUSE_REFS)).toEqual(saved);
    expect(withHiddenWidgets(saved, stored, HOME_SCREENS_MINOR)).toBe(saved);
  });

  it('reads no weather view, no weather or news in Add a widget, and a grid without them', () => {
    const views = [
      { kind: 'weather' as const, id: 'w_weather' },
      { kind: 'list' as const, id: 'w_news' },
      { kind: 'text' as const, id: 'w_clock' },
    ];
    expect(viewsFor(views, OLD).map((v) => v.id)).toEqual(['w_news', 'w_clock']);
    expect(viewsFor(views, WEATHER_NEWS_MINOR)).toHaveLength(3);
    const groups: DeskCatalogGroup[] = [
      {
        key: 'own',
        label: 'Whombat',
        items: [
          { type: 'clock', opts: {}, name: 'Clock', line: 'The time' },
          { type: 'weather', opts: {}, name: 'Weather', line: 'Today', view: 'weather' },
          { type: 'news', opts: {}, name: 'News', line: 'Headlines', view: 'list' },
        ],
      },
    ];
    expect(catalogFor(groups, OLD)[0]?.items.map((i) => i.type)).toEqual(['clock']);
    expect(catalogFor(groups, WEATHER_NEWS_MINOR)[0]?.items).toHaveLength(3);
    // A moment's widget (the doorbell's camera) isn't on a page: its view stays.
    const grid = {
      layout: stored,
      views: [...views, { kind: 'camera' as const, id: 'w_doorbell' }],
    } as unknown as DeskGrid;
    const old = gridFor(grid, OLD);
    expect(old.layout).toEqual(layoutFor(stored, OLD));
    // The news's list view goes with its widget.
    expect(old.views.map((v) => v.id)).toEqual(['w_clock', 'w_doorbell']);
  });
});

describe('an app from before the Software page', () => {
  const OLDER = SOFTWARE_PAGE_MINOR - 1;
  /** The overview, and a second page that is the Software page alone. */
  const withSoftware: DeskLayout = {
    ...stored,
    pages: [
      ...stored.pages,
      {
        id: 'p_software',
        name: 'Software',
        layouts: { '8x5': [{ ...w('w_soft', 'software', 0, 0, 8, 5), opts: { builds: 'con_feed' } }] },
        last: '8x5',
      },
    ],
  };

  it('reads the page without the widget, puts it back when it saves, and a newer app reads it', () => {
    const old = layoutFor(withSoftware, OLDER);
    expect(old.pages[2]?.layouts['8x5']).toEqual([]);
    // Weather and news are known to it.
    expect(old.pages[0]?.layouts['8x5']?.map((x) => x.id)).toEqual(['w_clock', 'w_weather', 'w_news']);
    expect(withHiddenWidgets(old, withSoftware, OLDER)).toEqual(withSoftware);
    expect(layoutFor(withSoftware, SOFTWARE_PAGE_MINOR)).toEqual(withSoftware);
  });

  it('reads no flows view, no Software in Add a widget, and a grid without it', () => {
    const views = [
      { kind: 'flows' as const, id: 'w_soft' },
      { kind: 'weather' as const, id: 'w_weather' },
    ];
    expect(viewsFor(views, OLDER).map((v) => v.id)).toEqual(['w_weather']);
    expect(viewsFor(views, SOFTWARE_PAGE_MINOR)).toHaveLength(2);
    const groups: DeskCatalogGroup[] = [
      {
        key: 'own',
        label: 'Whombat',
        items: [
          { type: 'clock', opts: {}, name: 'Clock', line: 'The time' },
          { type: 'software', opts: {}, name: 'Software', line: 'Flows', view: 'flows', private: true },
        ],
      },
    ];
    expect(catalogFor(groups, OLDER)[0]?.items.map((i) => i.type)).toEqual(['clock']);
    expect(catalogFor(groups, SOFTWARE_PAGE_MINOR)[0]?.items).toHaveLength(2);
    const grid = { layout: withSoftware, views } as unknown as DeskGrid;
    expect(gridFor(grid, OLDER).views.map((v) => v.id)).toEqual(['w_weather']);
  });
});

describe('a layout that still holds a `house:` ref from Whombat House’s Beta', () => {
  const BEFORE = HOUSE_REFS - 1;
  const house = (id: string, panel: string, x: number): DeskWidget => ({
    ...w(id, 'panel', x, 0),
    ref: 'house:home',
    opts: { panel },
  });
  const withHouse: DeskLayout = {
    pages: [
      {
        id: 'p_home',
        name: 'Home',
        layouts: {
          '8x5': [w('w_clock', 'clock', 0, 0), house('w_rooms', 'rooms', 2), house('w_cams', 'cameras', 4)],
        },
        last: '8x5',
      },
    ],
    turn: 'touch',
    size: 'normal',
  };

  it('saves with it, and an app below minor 78 reads it without and gets it back where it was when it saves', () => {
    const old = layoutFor(withHouse, BEFORE);
    expect(old.pages[0]?.layouts['8x5']?.map((x) => x.id)).toEqual(['w_clock']);
    expect(layoutFor(withHouse, HOUSE_REFS)).toEqual(withHouse);
    expect(withHiddenWidgets(old, withHouse, BEFORE).pages[0]?.layouts['8x5']?.map((x) => x.id)).toEqual([
      'w_clock',
      'w_rooms',
      'w_cams',
    ]);

    const groups: DeskCatalogGroup[] = [
      { key: 'house:home', label: 'Thuis', thing: 'house:home', items: [] },
      { key: 'connection:con_plex', label: 'Plex', thing: 'connection:con_plex', items: [] },
    ];
    expect(catalogFor(groups, BEFORE).map((g) => g.key)).toEqual(['connection:con_plex']);
    expect(catalogFor(groups, HOUSE_REFS).map((g) => g.key)).toEqual(['house:home', 'connection:con_plex']);
  });
});

describe('a paired Home box’s widgets', () => {
  const BEFORE = HOME_SCREENS_MINOR - 1;
  const room: DeskWidget = { ...w('w_kitchen', 'panel', 2, 0, 3, 2), ref: 'homebox:room:kitchen' };
  const withHome: DeskLayout = {
    pages: [
      {
        id: 'p_kitchen',
        name: 'Kitchen',
        layouts: { '9x4': [w('w_clock', 'clock', 0, 0), room] },
        last: '9x4',
      },
    ],
    turn: 'touch',
    size: 'normal',
  };

  it('are left out for an app before them, which keeps them when it saves, and listed for one that reads them', () => {
    const old = layoutFor(withHome, BEFORE);
    expect(old.pages[0]?.layouts['9x4']?.map((x) => x.id)).toEqual(['w_clock']);
    expect(layoutFor(withHome, HOME_SCREENS_MINOR)).toBe(withHome);
    expect(withHiddenWidgets(old, withHome, BEFORE).pages[0]?.layouts['9x4']?.map((x) => x.id)).toEqual([
      'w_clock',
      'w_kitchen',
    ]);
    const views = [
      { kind: 'homebox', id: 'w_kitchen' },
      { kind: 'text', id: 'w_note' },
    ] as const;
    expect(viewsFor(views, BEFORE).map((v) => v.id)).toEqual(['w_note']);
    expect(viewsFor(views, HOME_SCREENS_MINOR).map((v) => v.id)).toEqual(['w_kitchen', 'w_note']);

    const groups: DeskCatalogGroup[] = [
      {
        key: 'homebox',
        label: 'Home',
        items: [
          {
            type: 'panel',
            ref: 'homebox:energy',
            opts: {},
            name: 'Energy now',
            line: 'Sun',
            view: 'homebox',
          },
        ],
      },
      { key: 'connection:con_plex', label: 'Plex', thing: 'connection:con_plex', items: [] },
    ];
    expect(catalogFor(groups, BEFORE).map((g) => g.key)).toEqual(['connection:con_plex']);
    expect(catalogFor(groups, HOME_SCREENS_MINOR).map((g) => g.key)).toEqual([
      'homebox',
      'connection:con_plex',
    ]);
  });
});
