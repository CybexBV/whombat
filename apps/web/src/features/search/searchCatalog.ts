/**
 * What Search finds without asking the Whombat (final-shell-web.md): the things (servers, connections, devices), the
 * settings' pages and the places, matched as the person types. Chats come from the Whombat's own search. Pure, so the
 * matching is unit-tested.
 */
import type { MarkLike } from '@whombat/brand';
import {
  APP_PLACES,
  type AppPlace,
  placeWords,
  type SettingsPageId,
  settingsDetailsHere,
  settingsDetailWords,
  settingsListWords,
  settingsPagesHere,
  settingsPageWords,
  type ThingGlyph,
  type ThingPlace,
  thingRows,
  thingStatusLabels,
  USAGE_HREF,
} from '@whombat/client';
import { parseThingId, type ThingSummary } from '@whombat/core';
import { PLACE_HREFS as THING_PLACE_HREFS } from '../../app/shell/assistantSidebarModel';
import { INBOX_PATH } from '../../app/shell/location';
import { NEWS_KIND_WORDS, NEWS_WORDS, PLACE_SETTING_WORDS } from '../../i18n/clientWords';
import { currentLocale, webTranslator } from '../../i18n/provider';
import { appPlaceWords, SEARCH_WORDS } from '../../i18n/shared';

export type CatalogGroup = 'things' | 'settings' | 'places';

/** The app's places and the sidebar's House, Servers and Connections, which Search lists right after Inbox. */
export type SearchPlace = AppPlace | ThingPlace | 'house';

export type CatalogIcon =
  | { kind: 'mark'; mark: MarkLike }
  | { kind: 'glyph'; glyph: ThingGlyph }
  | { kind: 'place'; place: SearchPlace }
  | { kind: 'setting'; page: SettingsPageId };

export interface CatalogEntry {
  /** Unique within the catalogue: where Back puts the focus again. */
  key: string;
  group: CatalogGroup;
  title: string;
  line: string;
  href: string;
  icon: CatalogIcon;
  /** More words it is found by (Settings, a page's own search terms). */
  terms: string;
}

export interface CatalogInput {
  /** Home's things (`home.overview`); undefined until it answers. */
  things: readonly ThingSummary[] | undefined;
  /** The assistant's name. */
  agent: string;
  /**
   * What this Whombat has: Shared links on a box, Looks ahead where it answers it, Running where the host runs
   * services, Screens unless it is known to have none.
   */
  here: {
    managed: boolean;
    looksAhead?: boolean;
    services?: boolean;
    screens?: boolean;
    finance?: boolean;
    house?: boolean;
    houseSettings?: boolean;
  };
  /** The Whombat answers where it is and the news it reads (`placeNewsShown`): News and weather is found too. */
  news?: boolean;
}

/** What News and weather is found by besides its name: its parts and the kinds of source it takes. */
const newsSearchTerms = () =>
  [
    PLACE_SETTING_WORDS.title,
    'location town city weather forecast headlines feeds RSS OPML',
    NEWS_WORDS.chosen,
    ...Object.values(NEWS_KIND_WORDS),
  ].join(' ');

const PLACE_HREFS: Record<AppPlace, string> = {
  search: '/search',
  chat: '/chat',
  inbox: INBOX_PATH,
  automations: '/automations',
  files: '/files',
  vault: '/vault',
  usage: USAGE_HREF,
  settings: '/settings',
};

export function searchCatalog({ things, agent, here, news = false }: CatalogInput): CatalogEntry[] {
  const THING_STATUS_LABELS = thingStatusLabels(currentLocale());
  const entries: CatalogEntry[] = [];
  const kinds = SEARCH_WORDS.kinds;
  for (const row of thingRows(things ?? [], undefined, currentLocale())) {
    const kind = parseThingId(row.id)?.kind ?? 'connection';
    const how = row.reason ?? THING_STATUS_LABELS[row.status];
    entries.push({
      key: `thing:${row.id}`,
      group: 'things',
      title: row.name,
      line: `${kinds[kind] ?? kinds.connection} · ${how}`,
      href: row.href,
      icon: row.mark ? { kind: 'mark', mark: row.mark } : { kind: 'glyph', glyph: row.glyph },
      terms: SEARCH_WORDS.groups.things,
    });
  }
  // Settings' pages and their detail pages, as the list has them here, each found by its own search terms too.
  const locale = currentLocale();
  const settings = settingsListWords(locale).title;
  const pageWords = settingsPageWords(agent, locale);
  const detailWords = settingsDetailWords(agent, locale);
  const pages = settingsPagesHere({
    managed: here.managed,
    news,
    screens: here.screens !== false,
    house: here.houseSettings === true,
    finance: here.finance === true,
  });
  for (const page of pages) {
    const w = pageWords[page];
    entries.push({
      key: `setting:${page}`,
      group: 'settings',
      title: w.title,
      line: `${settings} · ${w.line}`,
      href: `/settings?tab=${page}`,
      icon: { kind: 'setting', page },
      // News and weather is found by what is on it too (the place, the weather, the sources and their kinds).
      terms: `${settings} ${w.terms}${page === 'news' ? ` ${newsSearchTerms()}` : ''}`,
    });
    for (const detail of settingsDetailsHere(page, here))
      entries.push({
        key: `setting:${page}:${detail}`,
        group: 'settings',
        title: detailWords[detail].title,
        line: `${settings} · ${w.title}`,
        href: `/settings?tab=${page}&part=${detail}`,
        icon: { kind: 'setting', page },
        terms: `${settings} ${w.title} ${detailWords[detail].line}${detail === 'machine' ? ' whombat engine digger' : ''}`,
      });
  }
  const words = appPlaceWords(agent);
  // Search is where you are; Usage isn't offered anywhere on the web.
  for (const place of APP_PLACES)
    if (place !== 'search' && place !== 'usage')
      entries.push({
        key: `place:${place}`,
        group: 'places',
        title: words[place].label,
        line: words[place].line,
        href: PLACE_HREFS[place],
        icon: { kind: 'place', place },
        terms: SEARCH_WORDS.groups.places,
      });
  // Servers and Connections after the Inbox, as in the sidebar: Servers once it holds something, Connections always
  // (its list is where the first one is added).
  const inbox = entries.findIndex((e) => e.key === 'place:inbox');
  const listed = thingRows(things ?? []);
  const serverIds = new Set((things ?? []).filter((t) => t.kind === 'server').map((t) => t.id));
  const held: Record<ThingPlace, boolean> = {
    servers: listed.some((r) => serverIds.has(r.id)),
    connections: true,
  };
  entries.splice(
    inbox + 1,
    0,
    ...(here.house
      ? [
          {
            key: 'place:house',
            group: 'places' as const,
            title: webTranslator(currentLocale()).t('house.place'),
            line: webTranslator(currentLocale()).t('house.placeLine'),
            href: '/house',
            icon: { kind: 'place' as const, place: 'house' as const },
            terms: SEARCH_WORDS.groups.places,
          },
        ]
      : []),
    ...(['servers', 'connections'] as const)
      .filter((place) => held[place])
      .map(
        (place): CatalogEntry => ({
          key: `place:${place}`,
          group: 'places',
          title: placeWords(currentLocale())[place].title,
          line: webTranslator(currentLocale()).t(`place.${place}.line`),
          href: THING_PLACE_HREFS[place],
          icon: { kind: 'place', place },
          terms: SEARCH_WORDS.groups.places,
        }),
      ),
  );
  return entries;
}

/** The query's words, lower case; none for a blank query. */
export function queryWords(query: string): string[] {
  return query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
}

/** The entries that have every word of the query in their title, line or terms, in the catalogue's order. */
export function matchCatalog(entries: readonly CatalogEntry[], query: string): CatalogEntry[] {
  const words = queryWords(query);
  if (!words.length) return [];
  return entries.filter((e) => {
    const text = `${e.title} ${e.line} ${e.terms}`.toLocaleLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** Suggestions under an empty query, from what is here: the first thing's name, a setting, a place. */
export function searchSuggestions(entries: readonly CatalogEntry[], agent: string): string[] {
  const thing = entries.find((e) => e.group === 'things')?.title;
  const notifications = settingsPageWords(agent, currentLocale()).notifications.title;
  return [...(thing ? [thing] : []), notifications, appPlaceWords(agent).files.label];
}
