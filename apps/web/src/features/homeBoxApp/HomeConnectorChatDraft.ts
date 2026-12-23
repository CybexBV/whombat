/** A confirmed suggestion crosses from Chat to one visit to Connectors in this tab. The URL and history
 * carry only the usual page address. Home still checks the equipment and step before using any prefill. */
import { type RouterHistory, useRouter } from '@tanstack/react-router';
import {
  checkHomeQuestion,
  type HomeConnection,
  type HomeConnectorDraft,
  homeIdentity,
  homeWebPath,
  sameHome,
} from '@whombat/client/home-box-app';
import type { ApplianceSession } from '@whombat/client/session';
import { useLayoutEffect, useState } from 'react';
import type { HomeBoxHere } from './context';
import { onWebHomeCacheWipe } from './startCacheWipe';

export function connectorChatIdentity(session: ApplianceSession) {
  const state = session.state();
  if (state.status !== 'open') return null;
  const { channel, appliance, account, endpointId, authzGeneration } = state.info;
  return channel === 'app' && account && endpointId
    ? JSON.stringify([appliance.id, account.id, endpointId, authzGeneration])
    : null;
}

interface Transfer {
  draft: HomeConnectorDraft;
  valid: (here: HomeBoxHere, history: RouterHistory) => boolean;
  watch: (history: RouterHistory, clear: () => void, arriving?: boolean) => () => void;
}

let pending: (Transfer & { discard: () => void }) | null = null;

/** Called synchronously by review.confirm, after the last live checks. No failed navigation can leave a
 * suggestion waiting for a later visit. The hosted app switches routers, the box's own page keeps its router. */
export function openHomeConnectorChatDraft({
  draft,
  until,
  connection,
  session,
  history,
  hosted,
  open,
}: {
  draft: HomeConnectorDraft;
  until: number;
  connection: HomeConnection;
  session: ApplianceSession;
  history: RouterHistory;
  hosted: boolean;
  open: () => void;
}) {
  pending?.discard();
  const path = homeWebPath(draft.box, { kind: 'connector' });
  const home = connection.session();
  const chat = connectorChatIdentity(session);
  const made = Date.now();
  checkHomeQuestion(path && home && chat && made < until);
  const who = homeIdentity(home);
  checkHomeQuestion(who.box === draft.box && who.person === draft.person && connection.box === draft.box);

  open();
  // The hosted app pushes a plain URL. Home's router can assign its own key when it mounts.
  // Local pages keep the same router and can use its destination key from the start.
  const atPath = () => window.location.pathname + window.location.search + window.location.hash === path;
  const entry = hosted ? window.navigation?.currentEntry?.key : null;
  const length = window.history.length;
  let key: string | undefined = hosted ? window.history.state?.__TSR_key : history.location.state.__TSR_key;
  checkHomeQuestion(hosted ? atPath() : history.location.href === path && key);
  // Once the person opens the step it is about, the suggestion goes along to it, and nowhere else.
  let followed: string | null = null;
  const isItsStep = (href: string) => {
    const { pathname, searchParams } = new URL(href, 'https://home.invalid');
    return (
      pathname === path &&
      !!draft.familyId &&
      searchParams.get('connector') === draft.familyId &&
      searchParams.has('way')
    );
  };
  const sameEntry = () =>
    !hosted ||
    followed !== null ||
    (atPath() && (entry ? window.navigation?.currentEntry?.key === entry : window.history.length === length));

  const live = () => {
    try {
      const current = connection.state();
      return (
        current.phase === 'open' &&
        current.you.person === who.person &&
        current.you.role === who.role &&
        sameEntry() &&
        Date.now() >= made &&
        Date.now() < until &&
        connectorChatIdentity(session) === chat &&
        sameHome(connection, who) === home
      );
    } catch {
      return false;
    }
  };

  const transfer: Transfer = {
    draft,
    valid(here, router) {
      return (
        live() &&
        here.connection === connection &&
        here.box === who.box &&
        here.state.phase === 'open' &&
        here.state.you.person === who.person &&
        here.role === who.role &&
        here.state.you.role === who.role &&
        router.location.href === (followed ?? path) &&
        (!key || router.location.state.__TSR_key === key)
      );
    },
    watch(router, clear, arriving = false) {
      const check = () => {
        if (!live()) clear();
      };
      const offChat = session.onState(check);
      const offHome = connection.subscribe(check);
      const offWipe = onWebHomeCacheWipe(clear);
      const offRoute = router.subscribe(({ action, location }) => {
        if (
          arriving &&
          hosted &&
          !key &&
          action.type === 'REPLACE' &&
          location.href === path &&
          location.state.__TSR_key &&
          sameEntry()
        ) {
          key = location.state.__TSR_key;
        } else if (!arriving && action.type === 'PUSH' && isItsStep(location.href)) {
          followed = location.href;
          key = location.state.__TSR_key;
        } else clear();
      });
      window.addEventListener('pagehide', clear);
      window.addEventListener('popstate', clear);
      window.addEventListener('whombat:navigate', clear);
      const timer = setTimeout(clear, Math.max(0, until - Date.now()));
      return () => {
        offChat();
        offHome();
        offWipe();
        offRoute();
        window.removeEventListener('pagehide', clear);
        window.removeEventListener('popstate', clear);
        window.removeEventListener('whombat:navigate', clear);
        clearTimeout(timer);
      };
    },
  };
  if (!live()) return;
  const discard = () => {
    if (pending?.discard !== discard) return;
    pending = null;
    stop();
  };
  const stop = transfer.watch(history, discard, true);
  pending = { ...transfer, discard };
}

/** Mount once at the directory root. Claim in a layout effect, never during a render React can discard.
 * The draft appears before paint and returns to null on expiry or loss of either session. */
export function useHomeConnectorChatDraft(here: HomeBoxHere): HomeConnectorDraft | null {
  const { history } = useRouter();
  const [accepted, setAccepted] = useState<Transfer | null>(null);
  useLayoutEffect(() => {
    const next = pending;
    if (!next) return;
    next.discard();
    if (next.valid(here, history)) setAccepted(next);
  }, [here, history]);
  const valid = accepted?.valid(here, history);
  useLayoutEffect(() => {
    if (!accepted) return;
    if (!valid) {
      setAccepted(null);
      return;
    }
    return accepted.watch(history, () => setAccepted(null));
  }, [accepted, history, valid]);
  return accepted && valid ? accepted.draft : null;
}
