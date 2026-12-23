/**
 * What “Add a device” shows, worked out once for web and phone: what Home found, one card for each connector with how
 * many, the ones that work now first and a question where Home only knows the maker; what it can learn and what doesn't
 * work yet, folded, by brand; then every connector, by category, with its logo and one line.
 *
 *   const add = connectorAdd({ view: directory, locale });
 *   add.found        // cards: { family, name, text, count, logo, fit, action, addAll, button }
 *   add.learn        // { count, title, text, items } or null
 *   add.groups       // [{ category, title, tiles }]; `add.tiles` has them all in one list
 *
 * A card's button runs `action` when it has one. Without one it opens the connector's page. `addAll` holds devices that
 * can be added together with `discovery.add`.
 */
import type { DiscoveredDevice } from '@whombat/home-api/v2';
import { homeList } from '../homeBox/views';
import type { ConnectorDirectoryAction } from './connectorDirectoryActions';
import { type ConnectorDirectoryCategory, connectorDirectoryWords } from './connectorDirectorySearch';
import type {
  ConnectorDirectoryFamily,
  ConnectorDirectoryFound,
  ConnectorDirectoryView,
} from './connectorDirectoryView';
import { connectorFacts } from './connectorFacts';
import { type ConnectorLogo, calledWords, connectorLogo } from './connectorLogo';
import { connectorPageWords } from './connectorPage';
import { connectorStory } from './connectorStories';
import { discoveryBulkAddable, homeBrandLabel } from './discovery';
import { fillWords } from './words';

export interface AddCard {
  key: string;
  /** Null for a ready-made download whose connector this box hasn't named: only its own button leads on. */
  family: string | null;
  name: string;
  /** Which one it is, or how many. For a `maybe`, a question. */
  text: string;
  /** What it needs first, in words. */
  note: string | null;
  count: number;
  logo: ConnectorLogo;
  fit: 'is' | 'maybe';
  button: string;
  action: ConnectorDirectoryAction | null;
  addAll: DiscoveredDevice[];
  items: ConnectorDirectoryFound[];
}
export interface AddTile {
  family: string;
  name: string;
  line: string;
  logo: ConnectorLogo;
  categories: Exclude<ConnectorDirectoryCategory, 'all'>[];
  /** How many devices are connected through it. */
  devices: number;
  connected: boolean;
}
export interface AddFold {
  /** How many brands. */
  count: number;
  title: string;
  text: string;
  items: ConnectorDirectoryFound[];
}
export interface ConnectorAdd {
  title: string;
  lead: string;
  found: AddCard[];
  learn: AddFold | null;
  notYet: AddFold | null;
  tiles: AddTile[];
  groups: { category: Exclude<ConnectorDirectoryCategory, 'all'>; title: string; tiles: AddTile[] }[];
  /** The other ways in: device sources, learning, everything Home saw with the ignored ones. */
  tools: ConnectorDirectoryAction[];
  /** Said when a search finds nothing at all. */
  empty: string | null;
}

export interface ConnectorAddInput {
  view: Pick<ConnectorDirectoryView, 'families' | 'found' | 'maybe' | 'cameras' | 'browse' | 'shortcuts'>;
  locale?: string | null;
}

/** By the connector that reads them, in the order they came. */
function byFamily(all: readonly ConnectorDirectoryFound[]) {
  const groups = new Map<string, ConnectorDirectoryFound[]>();
  for (const one of all) {
    if (!one.family) continue;
    const group = groups.get(one.family);
    if (group) group.push(one);
    else groups.set(one.family, [one]);
  }
  return groups;
}

export function connectorAdd({ view, locale }: ConnectorAddInput): ConnectorAdd {
  const w = connectorPageWords(locale);
  const families = new Map(view.families.map((f) => [f.id, f]));
  const story = (family: ConnectorDirectoryFamily) =>
    family.origin === 'this_home' ? null : connectorStory(family.id, locale);

  function card(family: ConnectorDirectoryFamily, items: ConnectorDirectoryFound[]): AddCard {
    const count = items.length;
    const [first] = items as [ConnectorDirectoryFound];
    const { item } = first;
    const own = story(family);
    const maybe = first.fit === 'maybe';
    const camera = family.cameras.length ? own?.camera : null;
    const together = items
      .filter((f) => f.action?.kind === 'discovery' && f.action.item && discoveryBulkAddable(f.item))
      .map((f) => f.item);
    const all = count > 1 && together.length === count;
    return {
      key: family.id,
      family: family.id,
      name: family.title,
      text: maybe
        ? (camera?.title ?? own?.ask?.title ?? w.title.maybe)
        : count > 1
          ? (own?.count(count) ?? connectorDirectoryWords(locale).devices(count))
          : [item.name, item.model && item.model !== item.name ? item.model : null]
              .filter(Boolean)
              .join(' · '),
      note: count === 1 && !maybe ? first.note : null,
      count,
      logo: connectorLogo(family, calledWords(items.map((f) => f.item))),
      fit: maybe ? 'maybe' : 'is',
      button: maybe ? w.button.look : all ? w.button.addAll : w.button.connect,
      action: count === 1 && !maybe ? first.action : null,
      addAll: all ? together : [],
      items,
    };
  }

  const cards: AddCard[] = [];
  for (const [id, items] of byFamily(view.found)) {
    const family = families.get(id);
    if (family) cards.push(card(family, items));
  }
  // A ready-made download the box matched itself, without a name for its connector here.
  for (const f of view.found) {
    if (f.family || f.action?.kind !== 'install') continue;
    cards.push({
      key: f.item.id,
      family: null,
      name: f.item.name,
      text: f.item.model ?? homeBrandLabel(f.item.brand, null, locale),
      note: f.note,
      count: 1,
      logo: connectorLogo({ id: '', brand: f.item.brand }, calledWords([f.item])),
      fit: 'is',
      button: w.button.connect,
      action: f.action,
      addAll: [],
      items: [f],
    });
  }
  const direct = (c: AddCard) => c.items.some((f) => f.action && !f.item.needs);
  cards.sort(
    (a, b) => Number(direct(b)) - Number(direct(a)) || b.count - a.count || a.name.localeCompare(b.name),
  );
  const sure = new Set(cards.map((c) => c.family));
  for (const [id, items] of byFamily([...view.maybe, ...view.cameras])) {
    const family = families.get(id);
    // One that is found or connected answers the question.
    if (family && !sure.has(id) && !family.connections.length) cards.push(card(family, items));
  }

  const rest = view.found.filter((f) => !f.family && f.action?.kind !== 'install');
  const fold = (
    items: ConnectorDirectoryFound[],
    title: (n: number) => string,
    text: string,
  ): AddFold | null => {
    const brands = [...new Set(items.map((f) => homeBrandLabel(f.item.brand, null, locale)))];
    if (!brands.length) return null;
    const list = homeList(brands, locale);
    return {
      count: brands.length,
      title: title(brands.length),
      text: fillWords(text, { brands: list }),
      items,
    };
  };
  const tiles = view.browse.map((family): AddTile => {
    const devices = family.legacyDevices ?? family.connections.reduce((n, c) => n + c.devices, 0);
    return {
      family: family.id,
      name: family.title,
      line: (story(family) ?? connectorFacts(family.family, family.title, locale)).short,
      logo: connectorLogo(family),
      categories: family.categories,
      devices,
      connected: family.connections.length > 0 || devices > 0,
    };
  });
  const names = connectorDirectoryWords(locale).category;
  const groups = (Object.keys(names) as ConnectorDirectoryCategory[]).flatMap((category) => {
    if (category === 'all') return [];
    // Each once, where it belongs most.
    const own = tiles.filter((t) => t.categories[0] === category);
    return own.length ? [{ category, title: names[category], tiles: own }] : [];
  });
  return {
    title: w.add.title,
    lead: cards.some((c) => c.fit === 'is') ? w.add.lead : cards.length ? w.add.leadMaybe : w.add.leadNone,
    found: cards,
    learn: fold(
      rest.filter((f) => f.action?.kind === 'teach'),
      w.add.learn,
      w.add.learnText,
    ),
    notYet: fold(
      rest.filter((f) => f.action?.kind !== 'teach'),
      w.add.notYet,
      w.add.notYetText,
    ),
    tiles,
    groups,
    tools: view.shortcuts,
    empty: cards.length || rest.length || tiles.length ? null : w.add.empty,
  };
}
