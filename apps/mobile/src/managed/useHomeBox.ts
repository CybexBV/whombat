/**
 * Which Whombat Home the phone talks to (docs/decisions/home.md): on a Home box's own pages (`HomeBoxScope`) the
 * person's sealed session with that Home box; elsewhere this Whombat's `homeBox.call` through its session, in the
 * language the app speaks, or the demo world's made-up Home box (`fixtures/homeBox.ts`). Whether the Home place shows,
 * and the Home screens' live updates: a Home box's own pages hear theirs in its session (`homeBoxApp/held.ts`), and in
 * the demo world the made-up box's own messages go into the query cache as a session's would. Nothing here needs a
 * Whombat client, so the Home app's pages, which have none, draw. The rest is `@whombat/client/home-box` and
 * `home-box/react`, as on the web.
 */
import { useQueryClient } from '@tanstack/react-query';
import { type BoxStatus, type HomeBoxApi, type HomeLiveMessage, homeBoxApi } from '@whombat/client/home-box';
import { useHomeBoxStatus } from '@whombat/client/home-box/react';
import { applyHomeBoxMessage } from '@whombat/client/query';
import { useEffect, useMemo, useRef } from 'react';
import { useBurrowBase } from '../data/BurrowProvider';
import { useIsOwner } from '../data/role';
import { type HomeBoxHere, useHomeBoxScope } from '../homeBoxApp/here';
import { useI18n } from '../i18n';
import { useManaged } from './context';

type DemoHomeBoxFactory = (options: { owner: string; now?: () => Date }) => {
  api: HomeBoxApi;
  subscribeLive(listener: (message: HomeLiveMessage) => void): () => void;
};

let demoHomeBoxFactory: DemoHomeBoxFactory | null = null;

/** Registered by `fixtures/homeBox.ts` when loaded in tests or demo builds so release Home builds bundle no fixtures. */
export function registerDemoHomeBox(factory: DemoHomeBoxFactory): void {
  demoHomeBoxFactory = factory;
}

/** Whombat Home's calls here, or null where there is neither a session nor the demo. */
export function useHomeBoxApi(): HomeBoxApi | null {
  const scope = useHomeBoxScope();
  const managed = useManaged();
  const { mode, me, clock } = useBurrowBase();
  const { rawLocale } = useI18n();
  // The language is read at each call, so a change of language doesn't make a new api (and a new query).
  const locale = useRef(rawLocale);
  locale.current = rawLocale;
  const session = managed?.session ?? null;
  const demo = !session && mode === 'fixtures';
  const own = useMemo(
    () =>
      session
        ? homeBoxApi(session, () => locale.current)
        : demo && demoHomeBoxFactory
          ? demoHomeBoxFactory({ owner: me.name, now: clock }).api
          : null,
    [session, demo, me.name, clock],
  );
  return scope ? scope.api : own;
}

/**
 * Whether the person may set the home up here (what it reads, Compare, Bring in): on a Home box's own pages their role
 * there (an admin or the owner), elsewhere whether they own this Whombat.
 */
export function useHomeMaySetUp(): boolean {
  const scope = useHomeBoxScope();
  const owner = useIsOwner();
  return scope ? scope.powers.setUp : owner;
}

/** Whether the person may decide (pause/resume control) on the current home. */
export function useHomeOwner(): boolean {
  const scope = useHomeBoxScope();
  const owner = useIsOwner();
  return scope ? scope.powers.decide : owner;
}

/** Whether the phone talks to the demo world's made-up Home box rather than a session's. */
function useDemoHome(): boolean {
  const managed = useManaged();
  const { mode } = useBurrowBase();
  return !managed?.session && mode === 'fixtures';
}

export interface HomeHere {
  api: HomeBoxApi | null;
  status: ReturnType<typeof useHomeBoxStatus>;
  /** The paired Home box; null while unpaired, unread or on a Whombat that doesn't speak Whombat Home. */
  box: Extract<BoxStatus, { paired: true }> | null;
  /** Whether Home is a place here (everyone's, only while a Home box is paired). */
  shown: boolean;
}

/**
 * Whombat Home on this Whombat: its status (asked only of a Whombat that speaks Whombat Home, and in the demo), and
 * whether the Home place shows. Pairing and unpairing reach the status at once through the Whombat's own topic.
 */
export function useHomeHere(): HomeHere {
  const scope = useHomeBoxScope();
  const api = useHomeBoxApi();
  const demo = useDemoHome() && !scope;
  // Real Whombat boxes no longer pair directly with Home boxes: only a Home box's own scope (or demo) reads status.
  const speaks = scope !== null || demo;
  const status = useHomeBoxStatus(api, speaks);
  const data = speaks ? status.data : undefined;
  const shown = speaks && data?.paired === true;
  return { api, status, box: shown && data?.paired ? data : null, shown };
}

/** The demo's live messages: listened to once, while any Home screen is open. */
const demoLive: { users: number; stop: (() => void) | null } = { users: 0, stop: null };

/**
 * The Home screens' live values outside a Home box's own pages, which hear theirs in its session: in the demo world
 * the made-up box's messages while a Home screen is open and it is paired. A Whombat pairs with no Home box, so no
 * Whombat topic is asked for and no Whombat client is needed. Once the status says nothing is paired (another device
 * unpaired, or this one), every Home read still in memory goes, so nothing of Home stays on the phone.
 */
export function useHomeLive(here: HomeHere): void {
  const { me, clock } = useBurrowBase();
  const inBox = useHomeBoxScope() !== null;
  const demo = useDemoHome() && !inBox;
  const qc = useQueryClient();
  const paired = here.box !== null && !inBox;
  const unpaired = here.status.data?.paired === false && !inBox;
  useEffect(() => {
    if (!demo || !paired || !demoHomeBoxFactory) return;
    // Home and a room or device above it each ask; the made-up box's messages go into the cache once, as the session's.
    demoLive.users += 1;
    if (demoLive.users === 1)
      demoLive.stop = demoHomeBoxFactory({ owner: me.name, now: clock }).subscribeLive((message) =>
        applyHomeBoxMessage(qc, message),
      );
    return () => {
      demoLive.users -= 1;
      if (demoLive.users > 0) return;
      demoLive.stop?.();
      demoLive.stop = null;
    };
  }, [demo, paired, me.name, clock, qc]);
  useEffect(() => {
    if (unpaired) applyHomeBoxMessage(qc, { kind: 'pairing', paired: false });
  }, [unpaired, qc]);
}

/** The person's name on the current home, or the demo world's person in fixture tests; never makes a live Who am I call. */
export function useHomeMe(): string | null {
  const scope = useHomeBoxScope();
  const { mode, me } = useBurrowBase();
  if (scope) return homeBoxMe(scope);
  return mode === 'fixtures' ? (me?.name ?? null) : null;
}

/** The name a shared Home box writes for this person, so a change of their own reads “You set …”. */
export function homeBoxMe(scope: HomeBoxHere): string | null {
  return scope.state.phase === 'open' ? scope.state.you.name : null;
}
