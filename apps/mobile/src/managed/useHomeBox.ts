/**
 * Which Whombat Home the phone talks to (docs/decisions/home.md): this Whombat's `homeBox.call` through its session, in
 * the language the app speaks, or the demo world's made-up Home box (`fixtures/homeBox.ts`). Whether the Home place
 * shows, and the Home screens' live updates: the session's `homebox:` topic while a Home screen is open and a Home box
 * is paired, or in the demo the made-up box's own messages, put in the query cache as the session's are. The rest is
 * `@whombat/client/home-box` and `home-box/react`, as on the web.
 */
import { useQueryClient } from '@tanstack/react-query';
import {
  type BoxStatus,
  type HomeBoxApi,
  homeBoxApi,
  homeBoxSpoken,
  homePlaceShown,
} from '@whombat/client/home-box';
import { useHomeBoxLive, useHomeBoxStatus } from '@whombat/client/home-box/react';
import { applyHomeBoxMessage } from '@whombat/client/query';
import { useSessionProtocol } from '@whombat/client/react';
import { useEffect, useMemo, useRef } from 'react';
import { useBurrowBase } from '../data/BurrowProvider';
import { demoHomeBox } from '../fixtures/homeBox';
import { useI18n } from '../i18n';
import { useManaged } from './context';

/** Whombat Home's calls here, or null where there is neither a session nor the demo. */
export function useHomeBoxApi(): HomeBoxApi | null {
  const managed = useManaged();
  const { mode, me, clock } = useBurrowBase();
  const { rawLocale } = useI18n();
  // The language is read at each call, so a change of language doesn't make a new api (and a new query).
  const locale = useRef(rawLocale);
  locale.current = rawLocale;
  const session = managed?.session ?? null;
  const demo = !session && mode === 'fixtures';
  return useMemo(
    () =>
      session
        ? homeBoxApi(session, () => locale.current)
        : demo
          ? demoHomeBox({ owner: me.name, now: clock }).api
          : null,
    [session, demo, me.name, clock],
  );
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
  const api = useHomeBoxApi();
  const demo = useDemoHome();
  const protocol = useSessionProtocol();
  const speaks = demo || homeBoxSpoken(protocol);
  const status = useHomeBoxStatus(api, speaks);
  const data = speaks ? status.data : undefined;
  const shown = demo ? data?.paired === true : homePlaceShown({ protocol, status: data });
  return { api, status, box: shown && data?.paired ? data : null, shown };
}

/** The demo's live messages: listened to once, while any Home screen is open. */
const demoLive: { users: number; stop: (() => void) | null } = { users: 0, stop: null };

/**
 * The Home screens' live values: the `homebox:` topic while one is open and a Home box is paired (leaving or unpairing
 * stops it at once), and in the demo the made-up box's messages. Once the status says nothing is paired (another
 * device unpaired, or this one), every Home read still in memory goes, so nothing of Home stays on the phone.
 */
export function useHomeLive(here: HomeHere): void {
  const { me, clock, currentBootstrap } = useBurrowBase();
  const demo = useDemoHome();
  const qc = useQueryClient();
  const paired = here.box !== null;
  const unpaired = here.status.data?.paired === false;
  useHomeBoxLive(currentBootstrap().burrow.id, paired && !demo);
  useEffect(() => {
    if (!demo || !paired) return;
    // Home and a room or device above it each ask; the made-up box's messages go into the cache once, as the session's.
    demoLive.users += 1;
    if (demoLive.users === 1)
      demoLive.stop = demoHomeBox({ owner: me.name, now: clock }).subscribeLive((message) =>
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
