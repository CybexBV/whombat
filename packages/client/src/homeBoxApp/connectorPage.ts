/**
 * What a connector's page shows, worked out once for web and phone. Pure: it reads the directory's view and answers
 * plain data, so a screen only draws.
 *
 *   const page = connectorPage({ view: directory, family: 'c-unifi-protect', known, locale });
 *   page.logo, page.name, page.line, page.chips        // the top of the page
 *   page.next                                          // what the card is about now, see `ConnectorPageNext`
 *   page.title, page.text                              // the card's heading and sentence
 *   page.pending, .connected, .known, .found, .maybe   // its rows, each with its own button
 *   page.start                                         // its own way to start; `connectorStartAt` fills in an address
 *   page.gets, page.know, page.after, page.technical   // beside it, and folded
 *   connectorQuestions(page, 'find')                   // Home's own answers for the step the person is at
 *
 * `directory` is what `useConnectorDirectory` gives. `known` is what the person's own Whombat is connected to, for this
 * connector. An app shows the rows in the order above: what is connected or half set up comes first.
 */
import type { HomeConnectorHelp, HomeConnectorStep } from '@whombat/core';
import { BRING_DIRECTORY_IDS, HOME_BRING_MINOR, type HomeApiVersion } from '@whombat/home-api/v2';
import { homeList } from '../homeBox/views';
import { type HomeViewOptions, homeSince } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_CONNECTOR_PAGE_WORDS } from '../i18n/messages/homeConnectorPage';
import type { ConnectorDirectoryAction } from './connectorDirectoryActions';
import { connectorDirectoryWords } from './connectorDirectorySearch';
import type {
  ConnectorDirectoryConnection,
  ConnectorDirectoryFamily,
  ConnectorDirectoryFound,
  ConnectorDirectorySetup,
  ConnectorDirectoryView,
} from './connectorDirectoryView';
import { connectorFacts } from './connectorFacts';
import { type ConnectorLogo, connectorLogo } from './connectorLogo';
import { type ConnectorStart, connectorIsSilent } from './connectorStart';
import {
  type ConnectorStory,
  connectorStory,
  type StoryAfter,
  type StoryGet,
  type StoryQuestion,
} from './connectorStories';
import { homeBrandLabel } from './discovery';
import { fillWords } from './words';

export function connectorPageWords(locale?: string | null) {
  return clientTree(locale, HOME_CONNECTOR_PAGE_WORDS);
}
export type ConnectorPageWords = ReturnType<typeof connectorPageWords>;

/**
 * What the card is about. `half`: a setup to carry on with. `connected`: it is here. `known`: the person's Whombat uses
 * it already. `found`: Home found it. `maybe`: something of the same maker, which the page asks about. `missing`: Home
 * looked and it isn't on this network, or never looked. `start`: it never says what it is, so it starts here. `blocked`:
 * `text` says why it can't be done from here.
 */
export type ConnectorPageNext =
  | 'half'
  | 'connected'
  | 'known'
  | 'found'
  | 'maybe'
  | 'missing'
  | 'start'
  | 'blocked';

/** What a person's Whombat is connected to and Home could use too (`bringAlong.ts`). `id` is the caller's own. */
export interface ConnectorKnown {
  id: string;
  name: string;
  detail?: string | null;
}
export interface ConnectorRow<T> {
  key: string;
  name: string;
  /** Its model, or its address where there are more of the same name. */
  detail: string | null;
  /** What it needs first, in words. */
  note: string | null;
  action: ConnectorDirectoryAction | null;
  /** The words on its button. */
  button: string;
  source: T;
}
export interface ConnectorChip {
  key: 'home' | 'outside' | 'reads' | 'both' | 'download' | 'built' | 'untried';
  label: string;
  /** `new`: draw it as something to notice. */
  tone: 'plain' | 'new';
}
export interface ConnectorPage {
  family: string;
  name: string;
  line: string;
  logo: ConnectorLogo;
  chips: ConnectorChip[];
  /** Null for a new download or one built for this home: the rest of the page is still filled. */
  story: ConnectorStory | null;
  next: ConnectorPageNext;
  title: string;
  text: string | null;
  pending: ConnectorRow<ConnectorDirectorySetup>[];
  connected: ConnectorRow<ConnectorDirectoryConnection>[];
  known: ConnectorRow<ConnectorKnown>[];
  found: ConnectorRow<ConnectorDirectoryFound>[];
  maybe: ConnectorRow<ConnectorDirectoryFound>[];
  start: ConnectorStart;
  /** The label of the address field, where the start takes an address. */
  addressLabel: string;
  /** What to do at the device before anything else, while nothing is connected yet. */
  before: string | null;
  /** What Home did see around it, by maker, for a page that found nothing. */
  heard: { count: number; brands: string[] };
  networks: string[];
  gets: StoryGet[];
  know: string[];
  after: StoryAfter[];
  /** Folded away: label and value. */
  technical: [label: string, value: string][];
  /** For the assistant's help (`HomeConnectorHelp`). */
  helpFound: HomeConnectorHelp['found'];
}

/** Two things with one name are told apart by their address. */
function rows<T>(all: readonly T[], read: (one: T) => Omit<ConnectorRow<T>, 'source' | 'detail'> & Detail) {
  const read_ = all.map((source) => ({ ...read(source), source }));
  const twice = (name: string) => read_.filter((r) => r.name === name).length > 1;
  return read_.map(({ model, address, ...row }): ConnectorRow<T> => {
    const parts = new Set([model && model !== row.name ? model : null, twice(row.name) ? address : null]);
    return { ...row, detail: [...parts].filter(Boolean).join(' · ') || null };
  });
}
interface Detail {
  model: string | null;
  address: string | null;
}

function chips(family: ConnectorDirectoryFamily, w: ConnectorPageWords): ConnectorChip[] {
  const facts = family.family;
  if (!facts) return [];
  const plain = (key: Exclude<ConnectorChip['key'], 'untried'>) =>
    ({ key, label: w.chip[key], tone: 'plain' }) as const;
  return [
    plain(facts.local ? 'home' : 'outside'),
    ...(facts.controls ? [plain(facts.controls.length ? 'both' : 'reads')] : []),
    ...(family.origin === 'catalog' && !family.installed ? [plain('download')] : []),
    ...(family.origin === 'this_home' ? [plain('built')] : []),
    // Not where one is connected: this home just tried it.
    ...(facts.tried === 'simulated' && !family.connections.length
      ? [{ key: 'untried', label: w.chip.untried, tone: 'new' } as const]
      : []),
  ];
}

function technical(
  family: ConnectorDirectoryFamily,
  networks: readonly string[],
  w: ConnectorPageWords,
  locale?: string | null,
): ConnectorPage['technical'] {
  const facts = family.family;
  const t = w.technical;
  const out: ConnectorPage['technical'] = [];
  if (family.protocols.length) out.push([t.talks, family.protocols.join(', ')]);
  if (facts?.tried) out.push([t.tried, facts.tried === 'real' ? t.triedReal : t.triedSimulated]);
  const checked = (evidence: 'hardware' | 'simulated') =>
    homeList(
      family.models.filter((m) => m.evidence === evidence).map((m) => m.model),
      locale,
    );
  const [real, made] = [checked('hardware'), checked('simulated')];
  if (real || made)
    out.push([t.models, [real, made && fillWords(t.simulated, { model: made })].filter(Boolean).join('. ')]);
  out.push([t.source, family.originLabel]);
  if (networks.length) out.push([t.networks, networks.join(', ')]);
  return out;
}

function missingText(
  view: Pick<ConnectorDirectoryView, 'lastScanAt' | 'networks'>,
  heard: number,
  w: ConnectorPageWords,
  o: HomeViewOptions,
) {
  const m = w.missing;
  return [
    view.lastScanAt ? fillWords(m.looked, { when: homeSince(view.lastScanAt, o) }) : m.never,
    ...(view.lastScanAt ? [heard ? m.saw(heard) : m.sawNone] : []),
    view.networks.length ? fillWords(m.hears, { networks: view.networks.join(', ') }) : m.hearsOwn,
  ].join(' ');
}

export interface ConnectorPageInput extends HomeViewOptions {
  view: Pick<ConnectorDirectoryView, 'families' | 'lastScanAt' | 'networks' | 'heard'>;
  /** Its id in the directory. */
  family: string;
  known?: readonly ConnectorKnown[];
}

export function connectorPage({
  view,
  family: id,
  known = [],
  ...o
}: ConnectorPageInput): ConnectorPage | null {
  const family = view.families.find((f) => f.id === id);
  if (!family) return null;
  const w = connectorPageWords(o.locale);
  const story = family.origin === 'this_home' ? null : connectorStory(id, o.locale);
  const facts = story ?? connectorFacts(family.family, family.title, o.locale);
  const { start } = family;

  const found = rows(family.found, ({ item, note, action }) => ({
    key: item.id,
    name: item.name,
    model: item.model,
    address: item.address,
    note,
    action,
    button: w.button.connect,
  }));
  const connected = rows(family.connections, (c) => ({
    key: c.id,
    name: c.name,
    model: null,
    address: c.address,
    note: c.status,
    action: c.action,
    button: c.action?.label ?? w.button.look,
  }));
  // A camera is here, so there is a recorder too. Only one that says it could be that is worth trying: the page asks for
  // its address, and not about a router.
  const says = (f: (typeof family.maybe)[number]) =>
    !!f.item.model && !/^(?:unifi|ubiquiti)\b/i.test(f.item.model);
  const camera =
    family.cameras.length && !family.connections.length && !family.maybe.some(says)
      ? (story?.camera ?? null)
      : null;
  // Someone who connected theirs isn't asked again about every other thing of that maker.
  const maybe =
    family.connections.length || camera
      ? []
      : rows(family.maybe, ({ item, note, action }) => ({
          key: item.id,
          name: item.name,
          // Known by its network card only, whose maker says nothing about which one it is. Its address does.
          model: item.via === 'dhcp' ? item.address : item.model,
          address: item.address,
          note,
          action,
          button: w.button.tryThis,
        }));
  const pending = rows(family.pending, (p) => ({
    key: p.setup,
    name: p.name,
    model: null,
    address: p.address,
    note: null,
    action: p.action,
    button: p.action.label,
  }));
  const knownRows = known.map(
    (source): ConnectorRow<ConnectorKnown> => ({
      key: source.id,
      name: source.name,
      detail: source.detail ?? null,
      note: null,
      action: null,
      button: w.button.useKnown,
      source,
    }),
  );

  const looks = start.look && !connectorIsSilent(id);
  const next: ConnectorPageNext = pending.length
    ? 'half'
    : connected.length
      ? 'connected'
      : knownRows.length
        ? 'known'
        : found.length
          ? 'found'
          : maybe.length
            ? 'maybe'
            : start.why && start.how !== 'link'
              ? 'blocked'
              : looks || camera
                ? 'missing'
                : 'start';
  const heard = view.heard.filter((item) => !family.found.some((f) => f.item.id === item.id));
  const title = {
    half: w.title.half,
    connected: w.title.connected,
    known: w.title.known,
    found: w.title.found,
    maybe: story?.ask?.title ?? w.title.maybe,
    missing: camera?.title ?? story?.missing ?? fillWords(w.missing.title, { name: family.title }),
    start: w.title.start,
    blocked: w.title.blocked,
  }[next];
  const text = {
    half: null,
    connected: null,
    known: null,
    found: null,
    maybe: story?.ask?.text ?? null,
    missing: camera?.text ?? missingText(view, heard.length, w, o),
    start: start.why ?? (start.how === 'address' ? w.silent : (family.note ?? null)),
    blocked: start.why ?? family.note,
  }[next];
  const brands = [
    ...new Set(
      heard.filter((i) => i.brand !== 'network').map((i) => homeBrandLabel(i.brand, null, o.locale)),
    ),
  ];
  const helpFound: Record<ConnectorPageNext, ConnectorPage['helpFound']> = {
    half: 'some',
    connected: 'some',
    known: 'whombat',
    found: 'some',
    maybe: 'maker',
    missing: camera ? 'maker' : view.lastScanAt ? 'none' : null,
    start: null,
    blocked: null,
  };
  return {
    family: id,
    name: family.title,
    line: facts.line,
    logo: connectorLogo(family),
    chips: chips(family, w),
    story,
    next,
    title,
    text,
    pending,
    connected,
    known: knownRows,
    found,
    maybe,
    start,
    addressLabel: story?.login ? w.address.label : w.address.labelPlain,
    before: connected.length || knownRows.length ? null : (story?.before ?? null),
    heard: { count: heard.length, brands },
    networks: view.networks,
    gets: facts.gets,
    know: story?.know ?? family.limits,
    after: story?.after ?? [],
    technical: technical(family, view.networks, w, o.locale),
    helpFound: helpFound[next],
  };
}

/** Home's own answers for a step. Needs no AI and no connection. A connector without a story gets the general ones. */
export function connectorQuestions(
  page: Pick<ConnectorPage, 'story'>,
  step: HomeConnectorStep,
  locale?: string | null,
): StoryQuestion[] {
  if (page.story) return page.story.questions[step];
  const { common } = connectorPageWords(locale);
  const keys = {
    page: ['where', 'asks'],
    find: ['where', 'unseen', 'off'],
    sign_in: ['keeps'],
    choose: ['nameLater', 'asks'],
    check: ['compare', 'asks'],
    done: ['shown', 'nameLater'],
    repair: ['quiet'],
  } as const satisfies Record<HomeConnectorStep, readonly (keyof typeof common)[]>;
  return keys[step].map((key) => ({
    key: `~${key}`,
    ...common[key],
    link: null,
    copy: null,
    toAddress: step === 'find' && key !== 'off',
  }));
}

/** The words of a connector's status, for a screen that shows one beside its name. */
export const connectorStatusWords = (locale?: string | null) => connectorDirectoryWords(locale).status;

/** Whether this Home box can take connections that a person's own Whombat has already. */
export const homeTakesFromWhombat = (api: HomeApiVersion | null | undefined): boolean =>
  api?.major === 2 && api.minor >= HOME_BRING_MINOR;

const FROM_WHOMBAT: ReadonlySet<string> = new Set(Object.values(BRING_DIRECTORY_IDS));
/**
 * Whether this connector is one of those, for an app that can't do it itself and only says where it is done (the phone's
 * Home app holds no session with a Whombat). Whether the person's Whombat has it is not known there.
 */
export const connectorFromWhombat = (family: string, api: HomeApiVersion | null | undefined): boolean =>
  homeTakesFromWhombat(api) && FROM_WHOMBAT.has(family);
