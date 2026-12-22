/**
 * Whombat Home's automations and scenes on the phone (Home API 2.1; docs/design-handoff/home-automations/NOTES.md):
 * whether the Home box these pages are about runs them, who reads them and what they may do, the names a rule's lines
 * use, and the person's Whombat whose assistant changes them (Edit with Dusty). A Whombat's own Home (1.x) has none of
 * it: everything here is null there. Words and views are `@whombat/client/home-box`'s.
 */
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useQuery } from '@tanstack/react-query';
import {
  type DeviceRow,
  type HomeEditorChoices,
  type HomeRuleNames,
  type HomeViewOptions,
  homeButtonChoices,
  homeButtonsSpoken,
  homeEditorChoices,
  homeMediaChoices,
  homeMediaSpoken,
  homeRuleNames,
  homeRulesMayChange,
  homeRulesPeopleSpoken,
  homeRulesSpoken,
  homeRulesStanding,
} from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import {
  type HomeAppApi,
  type HomeRole,
  homeOperationReviewsMay,
  homeOperationReviewsSpoken,
  type You,
} from '@whombat/client/home-box-app';
import {
  homeAppQueryKey,
  useHomeAlarmPartitions,
  useHomeMe as useHomeBoxMe,
  useHomeButtons,
  useHomeMedia,
  useHomePeople,
  useHomeRuleSwitch,
  useHomeRules,
  useHomeScenes,
  useRulePlaces,
} from '@whombat/client/home-box-app/react';
import type { AgentLook } from '@whombat/core';
import { useMemo, useRef } from 'react';
import { type HomeBoxHere, useHomeBoxScope } from '../../homeBoxApp/here';
import type { RootStackParamList } from '../../navigation/routes';
import { type HomeRuleRowOptions, homeAssistantWords } from './rules';
import type { HomeApiVersion } from './rulesTypes';

export interface HomeRulesHere {
  scope: HomeBoxHere;
  /** Home API 2's calls in the person's session. */
  app: HomeAppApi;
  role: HomeRole | null;
  /** The minor of Home API 2 it speaks: from 8 its rules also take its mode, presence and messages. */
  minor: number;
  /** Owners and admins switch and delete. */
  may: boolean;
  /** The home's name, as the closing lines say it. */
  home: string;
}

/**
 * The Home box these pages are about, while it runs automations (Home API 2.1); null on a Whombat's own Home and on a
 * Home box at 2.0. The version is remembered while the session is away, so the tab doesn't come and go with it.
 */
export function useHomeRulesHere(): HomeRulesHere | null {
  const scope = useHomeBoxScope();
  const last = useRef<HomeApiVersion | null>(null);
  if (scope?.state.phase === 'open') last.current = scope.state.api;
  // Before the first session opens (an app start): the saved copy's version, so the tab is there from the start.
  else if (last.current === null) last.current = scope?.version ?? null;
  if (!scope || !homeRulesSpoken(last.current)) return null;
  return {
    scope,
    app: scope.app,
    role: scope.role,
    minor: last.current?.minor ?? 1,
    may: homeRulesMayChange(scope.role),
    home: scope.name,
  };
}

/**
 * Whether switching an automation on, saving one and Bring in show what it sends first (Home API 2.28): to owners and
 * admins, who switch and save; a member's app never asks.
 */
export function homeOperationReviewsHere(rules: Pick<HomeRulesHere, 'minor' | 'role'> | null): boolean {
  return (
    !!rules &&
    homeOperationReviewsSpoken({ major: 2, minor: rules.minor }) &&
    homeOperationReviewsMay(rules.role)
  );
}

/** The most device pages the names read: 200 a page, the most a Home box keeps. */
const NAME_PAGES = 5;

/**
 * The names a rule's lines use (each device, value and room), from the Home box's devices and rooms, and Rooms' order
 * for the tab's groups. Until they are read the lines say their general words.
 */
export function useHomeRuleNames(rules: HomeRulesHere | null): { names: HomeRuleNames; roomOrder: string[] } {
  const scope = rules?.scope ?? null;
  const overview = useHomeOverview(scope?.api ?? null, scope !== null);
  const devices = useHomeDeviceRows(rules);
  const floors = overview.data?.floors;
  return useMemo(() => {
    const rooms = (floors ?? []).flatMap((f) => f.rooms);
    return { names: homeRuleNames(devices.data ?? [], rooms), roomOrder: rooms.map((r) => r.id) };
  }, [devices.data, floors]);
}

/**
 * What the automation and scene editors pick from: the Home box's devices with their values by room, in Rooms'
 * order, its scenes, from 2.35 the players and screens Home lists to this person with what each offers them now, and
 * from 2.54 its buttons and every room.
 * Null until the devices and rooms are read.
 */
export function useHomeEditorChoices(rules: HomeRulesHere | null): HomeEditorChoices | null {
  const scope = rules?.scope ?? null;
  const open = scope?.state.phase === 'open' ? scope.state : null;
  const overview = useHomeOverview(scope?.api ?? null, scope !== null);
  const devices = useHomeDeviceRows(rules);
  const scenes = useHomeScenes(rules?.app ?? null, undefined, rules !== null);
  const places = useRulePlaces(rules?.app ?? null, rules?.minor ?? 0);
  const people = useHomePeople(rules?.app ?? null, !!rules && homeRulesPeopleSpoken(rules.minor));
  const media = useHomeMedia(rules?.app ?? null, {
    version: rules ? { major: 2, minor: rules.minor } : null,
    role: rules?.role ?? null,
    route: open?.route ?? null,
    connected: open !== null,
    enabled: !!rules && homeMediaSpoken(rules.minor),
  });
  const buttons = useHomeButtons(rules?.app ?? null, rules?.minor, !!rules?.may);
  const alarm = useHomeAlarmPartitions(rules?.app ?? null, rules?.minor);
  const spoken = homeButtonsSpoken(rules?.minor);
  const floors = overview.data?.floors;
  return useMemo(() => {
    if (!devices.data || !floors) return null;
    const rooms = floors.flatMap((f) => f.rooms);
    const base = homeEditorChoices(devices.data, rooms, scenes.data ?? [], people.data?.people ?? []);
    if (places) base.places = places;
    if (alarm) base.alarm = alarm;
    if (spoken) {
      base.allRooms = rooms;
      if (!buttons.isError) base.buttons = buttons.data ? homeButtonChoices(buttons.data, rooms) : null;
    }
    if (!media.rows) return base;
    const roomName = (id: string) => rooms.find((r) => r.id === id)?.name ?? null;
    return { ...base, media: homeMediaChoices(media.rows, media.groups, roomName) };
  }, [
    devices.data,
    floors,
    scenes.data,
    people.data,
    places,
    alarm,
    media.rows,
    media.groups,
    spoken,
    buttons.data,
    buttons.isError,
  ]);
}

/** Every device of the Home box by its name (the replies of a routine's decision, a device to pick); empty until read. */
export function useHomeDeviceNames(rules: HomeRulesHere | null): {
  names: ReadonlyMap<string, string>;
  rows: readonly DeviceRow[];
} {
  const devices = useHomeDeviceRows(rules);
  return useMemo(() => {
    const rows = devices.data ?? [];
    return { names: new Map(rows.map((d) => [d.id, d.name] as const)), rows };
  }, [devices.data]);
}

/** The rows of the devices read below, as the names and the editors use them. */
const rowsOf = (list: { rows: DeviceRow[] }): DeviceRow[] => list.rows;

/**
 * Every device of the Home box, as the names and the editors read them. Kept as the `devices` answer's own `{ rows }`:
 * the home's live values are written into every read of `devices`, and a bare list there broke each of them.
 */
function useHomeDeviceRows(rules: HomeRulesHere | null) {
  return useQuery({
    queryKey: homeAppQueryKey('devices', { names: true }),
    queryFn: async (): Promise<{ rows: DeviceRow[] }> => {
      const app = rules?.app;
      if (!app) return { rows: [] };
      const rows: DeviceRow[] = [];
      let after: string | undefined;
      for (let page = 0; page < NAME_PAGES; page++) {
        const out = await app.call('devices', { limit: 200, ...(after ? { after } : {}) });
        rows.push(...(out.rows as DeviceRow[]));
        if (!out.next) break;
        after = out.next;
      }
      return { rows };
    },
    select: rowsOf,
    enabled: rules !== null,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** The person on the Home box with their own ways in (`me`), while the Home box runs automations. */
export function useHomeRulesMe(rules: HomeRulesHere | null): You | null {
  const me = useHomeBoxMe(rules?.app ?? null, rules !== null);
  return (me.data as You | undefined) ?? null;
}

/** The person's Whombat whose assistant changes this home's automations, as the phone knows it. */
export interface HomeRulesAssistant {
  device: string;
  /** Its assistant's own name (“Dusty”). */
  name: string;
  look: AgentLook | null;
  /** It is the Whombat the phone has open: the chat opens over the Home box's pages. */
  open: boolean;
}

/**
 * Whombat boxes no longer link directly to a Whombat Home box, so this returns null until a Connector bridges them.
 */
export function useHomeRulesAssistant(
  _rules: HomeRulesHere | null,
  _me: You | null,
): HomeRulesAssistant | null {
  return null;
}

/** What the automations' pages need of the navigator: pushing a page over them. */
export type HomeRulesNavigation = Pick<NativeStackNavigationProp<RootStackParamList>, 'push'>;

const IDLE_RULES_ASK = {
  ask: async (_text: string, _back: string, _navigation: HomeRulesNavigation) => {},
  busy: false,
  failed: false,
};

/**
 * Placeholder for starting an assistant chat from automations: Whombat Home holds no Whombat session and
 * `useHomeRulesAssistant` returns null, so this stays idle without pulling Whombat's All Whombats host or chat routes.
 */
export function useHomeRulesAsk(_assistant: HomeRulesAssistant | null) {
  return IDLE_RULES_ASK;
}

/**
 * What the Home pages for automations share: the names their lines use and Rooms' order, the person and their
 * assistant here, the switch, starting a chat with the assistant, and a row's options.
 */
export function useHomeRulesKit(rules: HomeRulesHere | null, o: HomeViewOptions) {
  const { names, roomOrder } = useHomeRuleNames(rules);
  const me = useHomeRulesMe(rules);
  const assistant = useHomeRulesAssistant(rules, me);
  // From 2.28 a switch on waits for its review: each screen with the switch keeps `HomeSwitchReviewSheet` for it.
  const switching = useHomeRuleSwitch(rules?.app ?? null, {
    reviews: homeOperationReviewsHere(rules),
    minor: rules?.minor ?? null,
  });
  const asking = useHomeRulesAsk(assistant);
  const words = assistant ? homeAssistantWords(assistant.name, o.locale) : null;
  const options: HomeRuleRowOptions = {
    names,
    o,
    may: rules?.may ?? false,
    switching,
    edit: words && assistant ? { label: words.edit, look: assistant.look } : null,
    agent: assistant?.name ?? null,
    minor: rules?.minor ?? null,
    role: rules?.role ?? null,
  };
  return { names, roomOrder, me, assistant, switching, asking, words, options };
}

/**
 * Whether Home Assistant still runs any automation Home brought in, for the line under Rooms and a room (it goes once it
 * runs none); true while the automations are read. Null on a Home box that runs none.
 */
export function useHomeStillInHa(rules: HomeRulesHere | null): { stillInHa: boolean } | null {
  const all = useHomeRules(rules?.app ?? null, { enabled: rules !== null });
  if (!rules) return null;
  return { stillInHa: all.data ? homeRulesStanding(all.data.rules).counts.still > 0 : true };
}
