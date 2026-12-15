/**
 * What a link opens, fetched while the person is about to open it: the mouse or a pen resting on the link
 * `INTENT_REST_MS`, the keyboard's focus reaching it, or the press itself, so the click finds the screen's code, its
 * words and its first reads ready. A pointer sweeping past starts nothing, and a touch nothing either (a tap opens at
 * once, and a finger that starts a scroll must not read every row it crosses). Reads go through the query cache: what
 * is still fresh isn't asked again, so resting on a link twice costs nothing on the wire.
 */
import { type AnyRouter, useRouter } from '@tanstack/react-router';
import type { CodeProjectId } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import type { ProtocolVersion } from '@whombat/protocol/session';
import { type FocusEvent, type PointerEvent, useMemo } from 'react';
import { readAutomationPage, readAutomationsList } from '../../features/automations/hooks';
import { INBOX_SPLIT_MEDIA } from '../../features/chats/inboxNav';
import { validProjectId } from '../../features/codeProjects/search';
import { readPlace, readServerPage } from '../../features/things/prefetch';
import type { AppServices } from '../services';
import { PLACE_HREFS } from '../shell/assistantSidebarModel';

/** How long the pointer or the focus rests on a link before what it opens is fetched. */
export const INTENT_REST_MS = 50;

/** The one link being rested on: another one, or leaving it, stops the wait. */
let resting: { key: string; timer: ReturnType<typeof setTimeout> } | null = null;

function stopResting(key?: string): void {
  if (!resting || (key !== undefined && resting.key !== key)) return;
  clearTimeout(resting.timer);
  resting = null;
}

function restOn(key: string, run: () => void): void {
  stopResting();
  const timer = setTimeout(() => {
    resting = null;
    run();
  }, INTENT_REST_MS);
  resting = { key, timer };
}

/** Whether the focus came from the keyboard (`:focus-visible`), not from a click or a tap. */
function keyboardFocus(el: Element): boolean {
  try {
    return el.matches(':focus-visible');
  } catch {
    return true;
  }
}

export interface IntentProps {
  onPointerEnter: (e: PointerEvent<HTMLElement>) => void;
  onPointerLeave: (e: PointerEvent<HTMLElement>) => void;
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  onFocus: (e: FocusEvent<HTMLElement>) => void;
  onBlur: (e: FocusEvent<HTMLElement>) => void;
}

/**
 * An element's handlers that `run` once a mouse or a pen rests on it, the keyboard's focus reaches it, or it is pressed
 * with the main button. `run` may come twice (a rest, then the press): it must only fetch what isn't there yet.
 */
export function intentHandlers(key: string, run: () => void): IntentProps {
  return {
    onPointerEnter: (e) => {
      if (e.pointerType !== 'touch') restOn(key, run);
    },
    onPointerLeave: () => stopResting(key),
    onPointerDown: (e) => {
      if (e.pointerType === 'touch' || e.button !== 0) return;
      stopResting(key);
      run();
    },
    onFocus: (e) => {
      if (keyboardFocus(e.currentTarget)) restOn(key, run);
    },
    onBlur: () => stopResting(key),
  };
}

/** The burrow the open screen is in; null outside a burrow's screens. */
function openBurrow(router: AnyRouter): string | null {
  for (const match of router.state.matches) {
    const burrow = (match.context as { burrow?: unknown } | undefined)?.burrow;
    if (typeof burrow === 'string' && burrow) return burrow;
  }
  return null;
}

function sessionProtocol(services: AppServices): ProtocolVersion | null {
  const state = services.session.state();
  return state.status === 'open' ? state.info.protocol : null;
}

function wideWindow(): boolean {
  try {
    return window.matchMedia(INBOX_SPLIT_MEDIA).matches;
  } catch {
    return false;
  }
}

/**
 * The first reads of the place `url` opens, where they are known: Servers and Connections with the page a wide window
 * opens there, Automations and an automation's page, a server's page, Files. Elsewhere the screen asks its own as it
 * opens.
 */
export function readAddress(services: AppServices, burrow: string, url: URL): void {
  const { queryClient: qc, queries } = services;
  const path = url.pathname;
  if (path === PLACE_HREFS.servers || path === PLACE_HREFS.connections) {
    const place = path === PLACE_HREFS.servers ? 'servers' : 'connections';
    readPlace(qc, queries, burrow, place, { protocol: sessionProtocol(services), wide: wideWindow() });
    return;
  }
  if (path === '/projects') {
    void qc.prefetchQuery({
      ...queries.endpoint(api.codeProjects.list, { params: { burrow } }),
      retry: false,
      staleTime: 5_000,
    });
    return;
  }
  const project = /^\/projects\/([^/]+)(?:\/settings)?$/.exec(path)?.[1];
  if (project) {
    const codeProjectId = safeDecode(project);
    if (validProjectId(codeProjectId)) {
      void qc.prefetchQuery({
        ...queries.endpoint(api.codeProjects.get, {
          params: { burrow, codeProjectId: codeProjectId as CodeProjectId },
        }),
        retry: false,
        staleTime: 5_000,
      });
    }
    return;
  }
  if (path === '/automations') {
    readAutomationsList(qc, queries, burrow);
    return;
  }
  if (path === '/files') {
    void qc.prefetchQuery({ ...queries.endpoint(api.files.summary, { params: { burrow } }), retry: false });
    return;
  }
  const automation = /^\/automations\/([^/]+)$/.exec(path)?.[1];
  if (automation) {
    readAutomationPage(qc, queries, burrow, safeDecode(automation));
    return;
  }
  const thing = /^\/things\/([^/]+)$/.exec(path)?.[1];
  const id = thing ? /^server:([^/:]+)$/.exec(safeDecode(thing))?.[1] : undefined;
  if (id) {
    const tab = url.searchParams.get('tab');
    const summary = (!tab || tab === 'summary') && !url.searchParams.has('guest');
    readServerPage(qc, queries, burrow, id, { protocol: sessionProtocol(services), summary });
  }
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * Fetches what `href` opens: the route's code and words (as the router's own links do on intent) and its first reads.
 * Only an address inside the app; never one with `?burrow=`, whose route switches the remembered Whombat as it loads.
 */
export function preloadAddress(router: AnyRouter, href: string): void {
  if (!href.startsWith('/') || href.startsWith('//')) return;
  let url: URL;
  try {
    url = new URL(href, 'https://app.invalid');
  } catch {
    return;
  }
  if (url.searchParams.has('burrow')) return;
  void router.preloadRoute({ href } as never).catch(() => undefined);
  const services = (router.options.context as { services?: AppServices } | undefined)?.services;
  const burrow = openBurrow(router);
  if (services && burrow) readAddress(services, burrow, url);
}

/** A link's intent handlers for `href` (`<a href={href} {...useLinkIntent(href)}>`). */
export function useLinkIntent(href: string): IntentProps {
  const router = useRouter();
  return useMemo(() => intentHandlers(href, () => preloadAddress(router, href)), [router, href]);
}
