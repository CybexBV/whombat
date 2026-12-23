/**
 * What every connector's page says, for web and phone alike: one line on what it does for the person, what they get,
 * the steps, what to do at the device first, where to find its address, how to make its key or login, what to know
 * before they start, Home's own answers to the usual questions, and what to do once it is connected.
 *
 *   const story = connectorStory('c-unifi-protect', 'nl');
 *   story.line                                   // “Weet wie er voor de deur staat …”
 *   story.steps                                  // [{ step: 'find', label: 'Vind hem' }, …]
 *   story.questions.find                         // answers that need no AI, also offline
 *   storyLink(story.login.steps[0].link, address)  // “https://192.168.20.10/protect/integrations/”, or null without one
 *
 * The words are in `i18n/messages/homeConnectorStories*.ts`; here is what goes with them. A connector without a story
 * (a new download, one built for this home) gives null and gets a page from its facts: `connectorFacts.ts`.
 *
 * An icon is a name that `lucide-react` and `lucide-react-native` both have. A `door` is a place in Home, which the app
 * turns into its own page. A `field` step is where the login is typed, so the screen puts its own field there.
 */
import type { HomeConnectorStep } from '@whombat/core';
import { clientTree } from '../i18n/catalog';
import { HOME_CONNECTOR_PAGE_WORDS } from '../i18n/messages/homeConnectorPage';
import { HOME_CONNECTOR_STORIES_ENERGY } from '../i18n/messages/homeConnectorStoriesEnergy';
import { HOME_CONNECTOR_STORIES_HOME } from '../i18n/messages/homeConnectorStoriesHome';
import { HOME_CONNECTOR_STORIES_MEDIA } from '../i18n/messages/homeConnectorStoriesMedia';

const TREES = {
  ...HOME_CONNECTOR_STORIES_HOME.tree,
  ...HOME_CONNECTOR_STORIES_ENERGY.tree,
  ...HOME_CONNECTOR_STORIES_MEDIA.tree,
};
type Trees = typeof TREES;
export type StoryFamily = keyof Trees;

/** Every icon a story or a logo's stand-in uses, so an app can map them once. */
export const CONNECTOR_ICONS = [
  'BatteryCharging',
  'Bell',
  'Blinds',
  'Cable',
  'Cctv',
  'CircleDot',
  'Clapperboard',
  'Cpu',
  'Droplets',
  'Eye',
  'Fan',
  'Funnel',
  'Gauge',
  'House',
  'Lightbulb',
  'ListChecks',
  'Lock',
  'Moon',
  'Music',
  'Plug',
  'Power',
  'Projector',
  'Share2',
  'ShieldCheck',
  'SlidersHorizontal',
  'Speaker',
  'Sun',
  'Thermometer',
  'Tv',
  'Users',
  'Volume2',
  'WifiOff',
  'Workflow',
  'Zap',
] as const;
export type ConnectorIcon = (typeof CONNECTOR_ICONS)[number];

/**
 * Where a suggestion after connecting leads. `routine`: a new routine. `scene`: a new scene. `pictures`: who may see
 * camera pictures. `energy`: the Energy page. `control`: the owner's check of the equipment, on the Energy page.
 * `devices`: choosing the devices of a broker or an ESPHome device. `dashboard`: the dashboards. `warnings`: who hears a
 * smoke or water sensor.
 */
export type StoryDoor =
  | 'routine'
  | 'scene'
  | 'pictures'
  | 'energy'
  | 'control'
  | 'devices'
  | 'dashboard'
  | 'warnings';

export interface StoryLink {
  label: string;
  /** With `{address}` in it: `storyLink` fills it in, and gives null while Home doesn't know the address. */
  href: string;
}
export interface StoryGet {
  icon: ConnectorIcon;
  title: string;
  text: string | null;
  /** An example routine: when this, then `does`. */
  example: { when: string; does: string } | null;
}
export interface StoryStep {
  /** The story's own name for it, the same in every language. */
  key: string;
  /** Where the person is, as the assistant hears it. */
  step: HomeConnectorStep;
  label: string;
}
export interface StoryLoginStep {
  text: string;
  hint: string | null;
  link: StoryLink | null;
  /** To copy, exactly as it is. */
  copy: string | null;
  /** The login is typed here. */
  field: boolean;
}
export interface StoryQuestion {
  key: string;
  ask: string;
  answer: string;
  link: StoryLink | null;
  copy: string | null;
  /** A button that puts the cursor in the address field. */
  toAddress: boolean;
}
export interface StoryAfter {
  key: string;
  icon: ConnectorIcon;
  title: string;
  text: string;
  door: StoryDoor;
}
export interface ConnectorStory {
  family: StoryFamily;
  name: string;
  /** Under the name on its page. */
  line: string;
  /** Under the name on a tile. */
  short: string;
  gets: StoryGet[];
  steps: StoryStep[];
  before: string | null;
  where: string | null;
  login: { title: string; steps: StoryLoginStep[] } | null;
  know: string[];
  questions: Record<HomeConnectorStep, StoryQuestion[]>;
  after: StoryAfter[];
  /** “No recorder on this network”. */
  missing: string;
  /** “2 recorders”. */
  count(count: number): string;
  /** What to ask when Home only knows the maker. */
  ask: { title: string; text: string } | null;
  /** What to say when Home hears a camera of the maker, and not the recorder it belongs to. */
  camera: { title: string; text: string } | null;
}

type Word<F extends StoryFamily, Part extends string> = Part extends keyof Trees[F]
  ? Extract<keyof Trees[F][Part], string>
  : never;
type Common = keyof (typeof HOME_CONNECTOR_PAGE_WORDS.tree)['common'];
/** One of the connector's own questions, or one that is the same for all: `~keeps`. */
type Question<F extends StoryFamily> = Word<F, 'questions'> | `~${Common}`;
interface Shape<F extends StoryFamily> {
  gets: Record<Word<F, 'gets'>, ConnectorIcon>;
  steps: Record<Word<F, 'steps'>, HomeConnectorStep>;
  login?: Partial<Record<Word<F, 'login'>, { href?: string; copy?: string; field?: true }>>;
  questions: Partial<Record<HomeConnectorStep, readonly Question<F>[]>>;
  /** What comes with an answer. */
  answers?: Partial<Record<Word<F, 'questions'>, { href?: string; copy?: string; toAddress?: true }>>;
  after: Record<Word<F, 'after'>, readonly [ConnectorIcon, StoryDoor]>;
}

const PROTECT_KEYS = 'https://{address}/protect/integrations/';
const HOME = 'Whombat Home';
/** Frigate and most brokers take no space or dash in a name. */
const HOME_USER = 'whombat_home';
const ESPHOME_KEY = 'api:\n  encryption:\n    key: ""';

/** The same for each connection the owner makes in the app. */
const CONNECTED = {
  check: ['~undo', '~asks'],
  done: ['~shown', '~nameLater'],
  repair: ['~loginGone', '~otherAnswers', '~quiet'],
} as const;
const CAMERAS = { ...CONNECTED, check: ['~undo'] } as const;
const OPEN_PLAYERS = { ...CONNECTED, repair: ['~quiet', '~otherAnswers', '~oneApp'] } as const;
/** For devices added by their address. */
const BY_ADDRESS = { done: ['~shown', '~asks', '~nameLater'] } as const;
const LOCAL = { done: ['~shown', '~nameLater'] } as const;

const SHAPES: { readonly [F in StoryFamily]: Shape<F> } = {
  'c-knx': {
    gets: { names: 'ListChecks', start: 'CircleDot', together: 'House' },
    steps: { find: 'find', devices: 'choose', check: 'check' },
    questions: {
      page: ['noProject', 'tunnel', 'gate'],
      find: ['noProject', 'tunnel', 'full', '~unseen'],
      choose: ['locked', 'private', 'feedback', 'gate'],
      check: ['feedback', 'gate'],
      done: ['~shown', '~nameLater'],
      repair: ['quiet', 'full'],
    },
    after: { button: ['CircleDot', 'routine'], scene: ['House', 'scene'] },
  },
  'c-philips-hue': {
    gets: { lamps: 'Lightbulb', start: 'Workflow', offline: 'WifiOff' },
    steps: { pick: 'find', press: 'sign_in', name: 'choose' },
    questions: {
      page: ['app', 'old', 'many'],
      find: ['which', 'app', 'old', '~unseen'],
      sign_in: ['press', 'which'],
      choose: ['rooms', 'new', '~nameLater'],
      check: ['rooms'],
      done: ['new', '~shown'],
      repair: ['again', '~quiet'],
    },
    after: { night: ['Moon', 'routine'], scene: ['Lightbulb', 'scene'] },
  },
  'c-shelly': {
    gets: { control: 'Power', start: 'Workflow', offline: 'WifiOff' },
    steps: { find: 'find', add: 'choose', name: 'done' },
    questions: {
      page: ['app', 'battery', 'many'],
      find: ['battery', 'app', '~where', '~unseen'],
      sign_in: ['password'],
      choose: ['many', 'name', 'password'],
      ...LOCAL,
      repair: ['~quiet', 'password', 'battery'],
    },
    after: { done: ['Bell', 'routine'], energy: ['Zap', 'energy'] },
  },
  'c-zigbee': {
    gets: { brands: 'Lightbulb', start: 'Workflow', safe: 'ShieldCheck' },
    steps: { stick: 'find', open: 'choose', name: 'done' },
    questions: {
      page: ['stick', 'z2m', 'pair'],
      find: ['stick', 'z2m', '~off'],
      choose: ['pair', 'nothing', 'far'],
      ...LOCAL,
      repair: ['again', 'far'],
    },
    after: { window: ['Thermometer', 'routine'], warn: ['ShieldCheck', 'warnings'] },
  },
  'c-matter': {
    gets: { brands: 'Lightbulb', start: 'Workflow', share: 'Share2' },
    steps: { code: 'sign_in', join: 'check', name: 'done' },
    questions: {
      page: ['code', 'share', 'thread'],
      find: ['code', 'share', 'thread'],
      sign_in: ['code', 'share', 'refused'],
      check: ['notFound', 'refused', 'thread'],
      ...LOCAL,
      repair: ['notFound', '~quiet'],
    },
    after: { dark: ['Lightbulb', 'routine'], scene: ['House', 'scene'] },
  },
  mqtt: {
    gets: { keep: 'House', start: 'Workflow', topics: 'ListChecks' },
    steps: { find: 'find', login: 'sign_in', devices: 'done' },
    login: { make: { copy: HOME_USER }, paste: { field: true } },
    questions: {
      page: ['broker', 'z2m'],
      find: ['z2m', 'port', 'broker', '~unseen'],
      sign_in: ['none', 'acl', '~keeps', '~tries'],
      choose: ['missing', '~asks'],
      ...CONNECTED,
      done: ['missing', 'acl', '~asks'],
      repair: ['~loginGone', 'acl', '~otherAnswers'],
    },
    after: { devices: ['ListChecks', 'devices'], cold: ['Thermometer', 'routine'] },
  },
  esphome: {
    gets: { own: 'Cpu', start: 'Workflow', safe: 'Lock' },
    steps: { find: 'find', key: 'sign_in', devices: 'done' },
    login: { open: {}, look: {}, paste: { field: true } },
    questions: {
      page: ['eachKey', 'many', 'missing'],
      find: ['eachKey', '~where', '~unseen'],
      sign_in: ['noKey', 'wrong', 'eachKey', '~keeps'],
      choose: ['missing', 'many', '~asks'],
      ...CONNECTED,
      done: ['missing', '~asks'],
      repair: ['wrong', '~quiet', '~otherAnswers'],
    },
    answers: { noKey: { copy: ESPHOME_KEY } },
    after: { devices: ['ListChecks', 'devices'], dry: ['Bell', 'routine'] },
  },
  'c-motion-blinds': {
    gets: { move: 'Blinds', start: 'Sun', battery: 'BatteryCharging' },
    steps: { find: 'find', key: 'sign_in', name: 'done' },
    login: { open: {}, tap: {}, paste: { field: true } },
    questions: {
      page: ['which', 'noGateway', 'garage'],
      find: ['noGateway', '~where', '~unseen'],
      sign_in: ['key', '~keeps'],
      check: ['~compare', 'garage'],
      ...BY_ADDRESS,
      repair: ['~quiet', 'battery'],
    },
    after: { sunset: ['Sun', 'routine'], scene: ['Blinds', 'scene'] },
  },
  'c-wled': {
    gets: { lamp: 'Lightbulb', start: 'Workflow', offline: 'WifiOff' },
    steps: { find: 'find', confirm: 'sign_in', name: 'done' },
    questions: {
      page: ['app', 'effects'],
      find: ['app', '~unseen', '~off'],
      sign_in: ['confirm'],
      done: ['~shown', '~asks'],
      repair: ['~quiet', 'confirm'],
    },
    after: { sunset: ['Sun', 'routine'], scene: ['Lightbulb', 'scene'] },
  },
  'c-homewizard': {
    gets: { live: 'Zap', start: 'Workflow', plugs: 'Plug' },
    steps: { on: 'find', find: 'choose', name: 'done' },
    questions: {
      page: ['api', 'app', 'many'],
      find: ['api', 'off', '~where', '~unseen'],
      choose: ['many', 'off'],
      ...LOCAL,
      repair: ['off', '~quiet'],
    },
    after: { energy: ['Zap', 'energy'], done: ['Bell', 'routine'] },
  },
  'c-p1': {
    gets: { live: 'Gauge', start: 'Workflow', offline: 'WifiOff' },
    steps: { plug: 'find', find: 'choose', name: 'done' },
    questions: {
      page: ['cable', 'meters', 'far'],
      find: ['cable', 'nothing', 'meters', 'far'],
      choose: ['nothing', 'meters'],
      ...LOCAL,
      repair: ['nothing'],
    },
    after: { energy: ['Zap', 'energy'], own: ['Sun', 'routine'] },
  },
  'c-solaredge': {
    gets: { live: 'Sun', start: 'Workflow', limit: 'SlidersHorizontal' },
    steps: { on: 'find', check: 'check', name: 'done' },
    questions: {
      page: ['modbus', 'setapp', 'busy'],
      find: ['modbus', 'setapp', '~where', '~unseen', 'port'],
      check: ['~compare', 'busy'],
      done: ['~shown', 'limit', '~nameLater'],
      repair: ['busy', '~quiet', 'limit'],
    },
    after: { energy: ['Zap', 'energy'], own: ['Sun', 'routine'] },
  },
  'c-victron': {
    gets: { live: 'BatteryCharging', start: 'Workflow', control: 'SlidersHorizontal' },
    steps: { on: 'find', find: 'choose', check: 'done' },
    questions: {
      page: ['modbus', 'which', 'vrm'],
      find: ['modbus', 'which', '~where', '~unseen'],
      choose: ['modbus', 'vrm'],
      check: ['~compare'],
      done: ['control', '~shown'],
      repair: ['~quiet', 'modbus', 'control'],
    },
    after: {
      energy: ['Zap', 'energy'],
      control: ['SlidersHorizontal', 'control'],
      full: ['BatteryCharging', 'routine'],
    },
  },
  'c-victron-charger': {
    gets: { live: 'Zap', start: 'Workflow', control: 'SlidersHorizontal' },
    steps: { on: 'find', find: 'choose', check: 'done' },
    questions: {
      page: ['modbus', 'gx'],
      find: ['modbus', '~where', '~unseen'],
      choose: ['modbus', 'gx'],
      check: ['~compare'],
      done: ['control', 'manual', '~shown'],
      repair: ['~quiet', 'modbus', 'manual'],
    },
    after: {
      energy: ['Zap', 'energy'],
      done: ['Bell', 'routine'],
      control: ['SlidersHorizontal', 'control'],
    },
  },
  'c-nibe-s-series': {
    gets: { water: 'Droplets', start: 'Workflow', temps: 'Thermometer' },
    steps: { on: 'page', find: 'find', check: 'check' },
    questions: {
      page: ['which', 'menu', 'uplink'],
      find: ['menu', '~where', '~unseen'],
      check: ['same', 'change'],
      ...BY_ADDRESS,
      repair: ['~quiet', 'menu', 'change'],
    },
    after: { fault: ['Bell', 'routine'], chart: ['Gauge', 'dashboard'] },
  },
  'c-nibe-modbus-40': {
    gets: { water: 'Droplets', start: 'Workflow', temps: 'Thermometer' },
    steps: { module: 'page', find: 'find', check: 'check' },
    questions: {
      page: ['which', 'gateway', 'nibegw'],
      find: ['gateway', 'silent', '~where'],
      check: ['same', '~asks'],
      ...BY_ADDRESS,
      repair: ['silent', '~quiet'],
    },
    after: { fault: ['Bell', 'routine'], chart: ['Gauge', 'dashboard'] },
  },
  'c-orcon': {
    gets: { level: 'Fan', start: 'Funnel', air: 'Thermometer' },
    steps: { gateway: 'page', find: 'find', check: 'check' },
    questions: {
      page: ['gateway', 'inside', 'remote'],
      find: ['number', 'silent', '~where', '~unseen'],
      check: ['~compare', 'remote'],
      ...BY_ADDRESS,
      repair: ['silent', '~quiet'],
    },
    after: { filter: ['Funnel', 'routine'], chart: ['Gauge', 'dashboard'] },
  },
  'c-menerga': {
    gets: { air: 'Thermometer', start: 'Workflow', filters: 'Funnel' },
    steps: { on: 'page', find: 'find', check: 'done' },
    questions: {
      page: ['which', 'installer'],
      find: ['installer', '~where', '~unseen'],
      check: ['~compare'],
      done: ['control', '~shown'],
      repair: ['~quiet', 'installer'],
    },
    after: { fault: ['Bell', 'routine'], chart: ['Gauge', 'dashboard'] },
  },
  'c-unifi-protect': {
    gets: { ring: 'Bell', start: 'Workflow', private: 'Lock' },
    steps: { find: 'find', key: 'sign_in', cameras: 'choose' },
    login: { open: { href: PROTECT_KEYS }, make: { copy: HOME }, paste: { field: true } },
    questions: {
      page: ['where', 'unseen', 'safe'],
      find: ['where', 'unseen', 'port', '~mine'],
      sign_in: ['noPage', 'safe', '~tries'],
      choose: ['which', 'stream', 'who'],
      ...CAMERAS,
      done: ['who', '~shown'],
    },
    answers: { where: { toAddress: true }, unseen: { toAddress: true }, noPage: { href: PROTECT_KEYS } },
    after: { ring: ['Bell', 'routine'], light: ['Lightbulb', 'routine'], pictures: ['Users', 'pictures'] },
  },
  'c-frigate': {
    gets: { live: 'Eye', start: 'Workflow', private: 'Lock' },
    steps: { find: 'find', login: 'sign_in', cameras: 'choose' },
    login: {
      open: { href: 'https://{address}:8971/' },
      make: { copy: HOME_USER },
      paste: { field: true },
    },
    questions: {
      page: ['where', 'port', 'which'],
      find: ['where', 'port', '~unseen', '~mine'],
      sign_in: ['safe', '~keeps', '~tries'],
      choose: ['which', 'noEvents', 'who'],
      ...CAMERAS,
      done: ['who', 'noEvents'],
      repair: ['~loginGone', '~otherAnswers', 'noEvents'],
    },
    answers: { where: { toAddress: true } },
    after: { pictures: ['Users', 'pictures'], light: ['Lightbulb', 'routine'] },
  },
  'c-heos': {
    gets: { together: 'Speaker', start: 'Workflow', loud: 'Volume2' },
    steps: { find: 'find', players: 'choose', check: 'check' },
    questions: {
      page: ['works', 'all', 'app'],
      find: ['all', 'works', '~where', '~unseen'],
      choose: ['all', 'loud', 'private'],
      ...OPEN_PLAYERS,
      repair: ['~quiet', '~otherAnswers'],
    },
    after: { leave: ['Workflow', 'routine'], scene: ['Music', 'scene'] },
  },
  'c-av-receiver': {
    gets: { loud: 'Volume2', start: 'Clapperboard', private: 'Users' },
    steps: { find: 'find', inputs: 'choose', check: 'check' },
    questions: {
      page: ['works', 'standby', 'remote'],
      find: ['works', '~where', '~unseen', '~oneApp'],
      choose: ['inputs', 'zone'],
      ...OPEN_PLAYERS,
      repair: ['standby', '~quiet', '~oneApp'],
    },
    after: { scene: ['Clapperboard', 'scene'], leave: ['Power', 'routine'] },
  },
  'c-pjlink': {
    gets: { on: 'Projector', start: 'Clapperboard', cool: 'Thermometer' },
    steps: { find: 'find', login: 'sign_in', inputs: 'choose' },
    login: { paste: { field: true } },
    questions: {
      page: ['works', 'standby', 'slow'],
      find: ['works', '~where', '~unseen'],
      sign_in: ['none', '~keeps', '~tries'],
      choose: ['slow', '~asks'],
      ...OPEN_PLAYERS,
      repair: ['standby', '~loginGone', '~quiet', '~oneApp'],
    },
    after: { scene: ['Clapperboard', 'scene'], leave: ['Power', 'routine'] },
  },
  'c-home-screen': {
    gets: { part: 'Projector', start: 'Clapperboard', name: 'Tv' },
    steps: { pick: 'find', what: 'choose', check: 'check' },
    questions: {
      page: ['why', 'tv'],
      find: ['empty', 'why', 'tv'],
      choose: ['tv', '~asks'],
      check: ['~undo', '~asks'],
      done: ['~shown', '~nameLater'],
      repair: ['empty'],
    },
    after: { scene: ['Clapperboard', 'scene'] },
  },
};

const STEPS: readonly HomeConnectorStep[] = ['page', 'find', 'sign_in', 'choose', 'check', 'done', 'repair'];
export const STORY_FAMILIES = Object.keys(SHAPES) as StoryFamily[];
export const hasStory = (family: string): family is StoryFamily => Object.hasOwn(SHAPES, family);

/** The words as every story has them. A test holds each tree and shape to this. */
interface Words {
  name: string;
  line: string;
  short: string;
  missing: string;
  count: (count: number) => string;
  ask?: { title: string; text: string };
  camera?: { title: string; text: string };
  gets: Record<string, { title: string; text?: string; when?: string; does?: string }>;
  steps: Record<string, string>;
  before?: string;
  where?: string;
  login?: { title: string } & Record<string, string | { text: string; hint?: string; button?: string }>;
  know: Record<string, string>;
  questions: Record<string, { ask: string; answer: string }>;
  after: Record<string, { title: string; text: string }>;
}
type Extras = { href?: string; copy?: string; field?: true; toAddress?: true } | undefined;

function wordsOf(family: StoryFamily, locale?: string | null): Words {
  const trees: Record<string, unknown> = {
    ...clientTree(locale, HOME_CONNECTOR_STORIES_HOME),
    ...clientTree(locale, HOME_CONNECTOR_STORIES_ENERGY),
    ...clientTree(locale, HOME_CONNECTOR_STORIES_MEDIA),
  };
  return trees[family] as Words;
}

export function connectorStory(family: string, locale?: string | null): ConnectorStory | null {
  if (!hasStory(family)) return null;
  const w = wordsOf(family, locale);
  const page = clientTree(locale, HOME_CONNECTOR_PAGE_WORDS);
  const shape = SHAPES[family] as {
    gets: Record<string, ConnectorIcon>;
    steps: Record<string, HomeConnectorStep>;
    login?: Record<string, Extras>;
    questions: Partial<Record<HomeConnectorStep, readonly string[]>>;
    answers?: Record<string, Extras>;
    after: Record<string, readonly [ConnectorIcon, StoryDoor]>;
  };
  const keyPage = w.login?.open;
  const button = (typeof keyPage === 'object' && keyPage.button) || '';
  const link = (extras: Extras): StoryLink | null =>
    extras?.href ? { href: extras.href, label: button } : null;

  function question(key: string): StoryQuestion {
    const common = key.startsWith('~');
    const own = common ? undefined : shape.answers?.[key];
    const words = common ? page.common[key.slice(1) as Common] : w.questions[key];
    const { ask, answer } = words as { ask: string; answer: string };
    return {
      key,
      ask,
      answer,
      link: link(own),
      copy: own?.copy ?? null,
      toAddress: !!own?.toAddress || key === '~where' || key === '~unseen',
    };
  }
  return {
    family,
    name: w.name,
    line: w.line,
    short: w.short,
    gets: Object.entries(shape.gets).map(([key, icon]) => {
      const { title, text, when, does } = w.gets[key] as Words['gets'][string];
      return { icon, title, text: text ?? null, example: when && does ? { when, does } : null };
    }),
    steps: Object.entries(shape.steps).map(([key, step]) => ({ key, step, label: w.steps[key] as string })),
    before: w.before ?? null,
    where: w.where ?? null,
    login:
      w.login && shape.login
        ? {
            title: w.login.title,
            steps: Object.entries(shape.login).map(([key, extras]) => {
              const step = w.login?.[key] as { text: string; hint?: string };
              return {
                text: step.text,
                hint: step.hint ?? null,
                link: link(extras),
                copy: extras?.copy ?? null,
                field: !!extras?.field,
              };
            }),
          }
        : null,
    know: Object.values(w.know),
    questions: Object.fromEntries(
      STEPS.map((step) => [step, (shape.questions[step] ?? []).map(question)]),
    ) as ConnectorStory['questions'],
    after: Object.entries(shape.after).map(([key, [icon, door]]) => ({
      key,
      icon,
      door,
      ...(w.after[key] as { title: string; text: string }),
    })),
    missing: w.missing,
    count: w.count,
    ask: w.ask ?? null,
    camera: w.camera ?? null,
  };
}

/** A story's link for this device, or null while its address isn't known. Only an address Home itself uses goes in. */
export function storyLink(link: StoryLink | null, address: string | null | undefined): string | null {
  if (!link) return null;
  if (!link.href.includes('{address}')) return link.href;
  return address && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(address)
    ? link.href.replace('{address}', address)
    : null;
}

/**
 * Which of the story's steps the person is at: the last one that starts at or before `step`. A screen that knows which it
 * is names it in `keys`, and the first one the story has counts: “Give it a name” is its last step, though what the person
 * is asked there is the same as at the one before.
 */
export function storyStepAt(
  story: ConnectorStory,
  step: HomeConnectorStep,
  keys: readonly string[] = [],
): number {
  for (const key of keys) {
    const named = story.steps.findIndex((s) => s.key === key);
    if (named >= 0) return named;
  }
  const at = STEPS.indexOf(step);
  if (step === 'done') return story.steps.length;
  let current = 0;
  for (const [i, s] of story.steps.entries()) if (STEPS.indexOf(s.step) <= at) current = i;
  return current;
}

/** The step a guide is at, as stories and the assistant's help call it. */
export const STORY_STEP_OF = {
  /** `connectionsGuide.ts` */
  connection: {
    where: 'find',
    identity: 'find',
    signIn: 'sign_in',
    choose: 'choose',
    check: 'check',
    done: 'done',
  },
  /** `connectorAddress.ts` */
  address: { before: 'page', where: 'find', confirm: 'check', done: 'done', stopped: 'find' },
} as const satisfies Record<string, Record<string, HomeConnectorStep>>;

/** What the page says at a step, line by line: the facts an assistant's answer there may rest on. No address in it. */
export function connectorStoryGuide(story: ConnectorStory, step: HomeConnectorStep): string[] {
  const login = step === 'sign_in' && story.login ? story.login.steps : [];
  return [
    story.line,
    ...story.steps.map((s, i) => `${i + 1}. ${s.label}`),
    ...(step === 'page' || step === 'find' ? [story.before, story.where] : []),
    ...login.flatMap((s) => [s.text, s.hint]),
    ...story.know,
    ...story.questions[step].map((q) => `${q.ask} ${q.answer}`),
  ]
    .filter((line): line is string => !!line)
    .map((line) => line.replace(/\s+/g, ' ').slice(0, 300))
    .slice(0, 24);
}
