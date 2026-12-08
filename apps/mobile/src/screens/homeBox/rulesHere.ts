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
  type HomeRuleNames,
  type HomeViewOptions,
  homeRuleNames,
  homeRulesAssistantWay,
  homeRulesMayChange,
  homeRulesSpoken,
  homeSwitchOverView,
} from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import type { HomeAppApi, HomeRole, You } from '@whombat/client/home-box-app';
import {
  homeAppQueryKey,
  useHomeMe as useHomeBoxMe,
  useHomeRuleSwitch,
  useHomeRules,
} from '@whombat/client/home-box-app/react';
import { useStartChat } from '@whombat/client/react';
import type { AgentLook } from '@whombat/core';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useAllSnapshots, useAllWhombats } from '../../all/host';
import { newChatHop } from '../../all/model';
import { useBurrowAgent, useBurrowBase } from '../../data/BurrowProvider';
import { startedChatRoute } from '../../data/chatRoom';
import { useHomeDevice } from '../../homeBoxApp/device';
import { useHomeBoxes } from '../../homeBoxApp/entries';
import { type HomeBoxHere, useHomeBoxScope } from '../../homeBoxApp/here';
import { useManaged } from '../../managed/context';
import type { RootStackParamList } from '../../navigation/routes';
import { type HomeRuleRowOptions, homeAssistantWords } from './rules';
import type { HomeApiVersion } from './rulesTypes';

export interface HomeRulesHere {
  scope: HomeBoxHere;
  /** Home API 2's calls in the person's session. */
  app: HomeAppApi;
  role: HomeRole | null;
  /** Owners and admins switch, delete and switch over. */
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
  if (!scope || !homeRulesSpoken(last.current)) return null;
  return {
    scope,
    app: scope.app,
    role: scope.role,
    may: homeRulesMayChange(scope.role),
    home: scope.name,
  };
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
  const devices = useQuery({
    queryKey: homeAppQueryKey('devices', { names: true }),
    queryFn: async () => {
      const app = rules?.app;
      if (!app) return [];
      const rows: DeviceRow[] = [];
      let after: string | undefined;
      for (let page = 0; page < NAME_PAGES; page++) {
        const out = await app.call('devices', { limit: 200, ...(after ? { after } : {}) });
        rows.push(...(out.rows as DeviceRow[]));
        if (!out.next) break;
        after = out.next;
      }
      return rows;
    },
    enabled: rules !== null,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const floors = overview.data?.floors;
  return useMemo(() => {
    const rooms = (floors ?? []).flatMap((f) => f.rooms);
    return { names: homeRuleNames(devices.data ?? [], rooms), roomOrder: rooms.map((r) => r.id) };
  }, [devices.data, floors]);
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
 * Edit with Dusty's Whombat: the way into this home that has the Assistant job (the one carrying the session first),
 * matched to one of the person's Whombats on this phone by its key. Null for a member, for someone without such a
 * Whombat, and when the phone doesn't know the Whombat or its assistant's name: then there is no Edit with Dusty.
 */
export function useHomeRulesAssistant(
  rules: HomeRulesHere | null,
  me: You | null,
): HomeRulesAssistant | null {
  const boxes = useHomeBoxes();
  const managed = useManaged();
  const pool = useAllSnapshots();
  const agent = useBurrowAgent();
  const device = useHomeDevice();
  const scope = rules?.scope ?? null;
  return useMemo(() => {
    if (!scope || !me || !homeRulesMayChange(me.role)) return null;
    // The demo world keeps no keys of its Whombat: it is the person's Whombat on the made-up Home box.
    const demo = !managed ? (device?.demo ?? null) : null;
    const demoWay = demo ? me.ways.find((w) => w.kind === 'whombat') : undefined;
    const demoKey = demoWay && 'key' in demoWay ? demoWay.key : null;
    const keyOf = (w: (typeof boxes.whombats)[number]) =>
      w.peerId ?? (demo && w.device === demo.whombat.device ? demoKey : null);
    const reach = scope.state.phase === 'open' ? scope.state.reach : null;
    const carrying =
      reach?.route === 'whombat' ? boxes.whombats.find((w) => w.device === reach.device) : undefined;
    const way = homeRulesAssistantWay(me, carrying ? keyOf(carrying) : null);
    if (!way) return null;
    const whombat = boxes.whombats.find((w) => keyOf(w) === way.key);
    if (!whombat) return null;
    const open = whombat.device === boxes.current;
    const known = managed?.knownWhombats?.().find((k) => k.device === whombat.device);
    const pooled = pool.find((p) => p.device === whombat.device);
    const name = (open ? agent?.name : null) ?? pooled?.assistantName ?? known?.assistantName ?? null;
    if (!name) return null;
    // The open Whombat's face is the one the screens already draw (null: theirs).
    const look = open ? null : (pooled?.assistantLook ?? known?.assistantLook ?? null);
    return { device: whombat.device, name, look, open };
  }, [scope, me, boxes, managed, pool, agent, device]);
}

/** What the automations' pages need of the navigator: pushing a page over them. */
export type HomeRulesNavigation = Pick<NativeStackNavigationProp<RootStackParamList>, 'push'>;

/**
 * Starts the chat Edit with Dusty opens, on the assistant's Whombat, with what it is about as its first message. On
 * the Whombat the phone has open the chat goes over the Home box's pages, so Back comes back here (`back` names this
 * page); another Whombat opens with the new chat and the words waiting in it.
 */
export function useHomeRulesAsk(assistant: HomeRulesAssistant | null) {
  const { slug } = useBurrowBase();
  const start = useStartChat(slug);
  const all = useAllWhombats();
  const [failed, setFailed] = useState(false);
  const ask = useCallback(
    async (text: string, back: string, navigation: HomeRulesNavigation) => {
      if (!assistant) return;
      setFailed(false);
      if (!assistant.open) {
        if (all) all.hop(assistant.device, newChatHop(), text);
        else setFailed(true);
        return;
      }
      try {
        const result = await start.mutateAsync({ text });
        if (result.status !== 'ok') {
          setFailed(true);
          return;
        }
        const to = startedChatRoute(result.data, back);
        if (to.name === 'Thread') navigation.push('Thread', to.params);
        else navigation.push('Chat', to.params);
      } catch {
        setFailed(true);
      }
    },
    [assistant, all, start],
  );
  return { ask, busy: start.isPending, failed };
}

/**
 * What the Home pages for automations share: the names their lines use and Rooms' order, the person and their
 * assistant here, the switch, starting a chat with the assistant, and a row's options.
 */
export function useHomeRulesKit(rules: HomeRulesHere | null, o: HomeViewOptions) {
  const { names, roomOrder } = useHomeRuleNames(rules);
  const me = useHomeRulesMe(rules);
  const assistant = useHomeRulesAssistant(rules, me);
  const switching = useHomeRuleSwitch(rules?.app ?? null);
  const asking = useHomeRulesAsk(assistant);
  const words = assistant ? homeAssistantWords(assistant.name, o.locale) : null;
  const options: HomeRuleRowOptions = {
    names,
    o,
    may: rules?.may ?? false,
    switching,
    edit: words && assistant ? { label: words.edit, look: assistant.look } : null,
    agent: assistant?.name ?? null,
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
  return { stillInHa: all.data ? homeSwitchOverView(all.data.rules).counts.still > 0 : true };
}
