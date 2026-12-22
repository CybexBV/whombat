/**
 * What a Home box's own pages on the phone have of the person's Whombats (docs/decisions/product-apps.md): nothing.
 * Whombat Home keeps no Whombat session after the assistant picker closes its connection, and the host hides a Whombat's own context from the pages under it, so
 * no Home page reads a Whombat's client or session. What only a Whombat can do (asking private Chat, finding Home
 * Assistant through one) opens the website instead, in one browser tab, after the person read what happens there:
 * `useHomeWebHandoff`. Back in Home, the page reads the home again.
 */
import { useQueryClient } from '@tanstack/react-query';
import { type HomeWebHandoff, type HomeWebPage, homeWebHandoff } from '@whombat/client/home-box-app';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { UI_ORIGINS } from '../managed/config';
import { ManagedContext } from '../managed/context';
import { type HomeWebOpener, openHomeWeb } from './questionHostWeb';

interface HomeWebHost {
  /** The website the app opens: the build's hosted UI. */
  origin: string | null;
  /** The browser, where a test stands in for it. */
  opener?: HomeWebOpener;
}

const HostContext = createContext<HomeWebHost>({ origin: UI_ORIGINS[0] ?? null });

/** For a test: another website, or a stand-in browser. */
export const HomeWebHostProvider = HostContext.Provider;

/** Around a Home box's own pages: no Whombat's context reaches them. */
export function HomeChatHost({ children }: { children: ReactNode }) {
  return <ManagedContext.Provider value={null}>{children}</ManagedContext.Provider>;
}

/**
 * Where a hand-off is: nothing shown (`closed`), the person reading what happens (`asking`), the words going down
 * before the browser opens (`leaving`), on the website (`away`), or the browser didn't open (`failed`).
 */
export type HomeWebStage = 'closed' | 'asking' | 'leaving' | 'away' | 'failed';

export interface HomeWebHandoffState {
  /** What the person reads, and the address; null where there is no website or page to open. */
  handoff: HomeWebHandoff | null;
  stage: HomeWebStage;
  /** Shows what happens on the website. */
  start(): void;
  /** Closes it without going. */
  cancel(): void;
  /** The person said go: the words go down, then `open` opens the browser. */
  leave(): void;
  /** Opens the browser and waits until the person is back. */
  open(): Promise<void>;
}

/**
 * A hand-off from a page of a home to the website. Once the person is back, every read of the home is asked again, so
 * the page shows what the Home box says now (`onBack` takes the page where that leaves it). Nothing the website did
 * reaches the app any other way.
 */
export function useHomeWebHandoff(input: {
  box: string;
  home: string;
  page: HomeWebPage;
  /** The name of the button the person taps on the website. */
  ask?: string;
  onBack?: () => void;
}): HomeWebHandoffState {
  const { rawLocale } = useI18n();
  const host = useContext(HostContext);
  const qc = useQueryClient();
  const [stage, setStage] = useState<HomeWebStage>('closed');
  const handoff = homeWebHandoff({
    origin: host.origin,
    box: input.box,
    home: input.home,
    page: input.page,
    ...(input.ask !== undefined && { ask: input.ask }),
    locale: rawLocale,
  });
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  const latest = useRef({ url: handoff?.url ?? null, onBack: input.onBack, opener: host.opener });
  latest.current = { url: handoff?.url ?? null, onBack: input.onBack, opener: host.opener };
  const open = useCallback(async () => {
    const { url, opener } = latest.current;
    if (!url) return;
    setStage('away');
    try {
      await openHomeWeb(url, opener);
    } catch {
      if (live.current) setStage('failed');
      return;
    }
    // Back from the website: the Home box says what changed there.
    void qc.invalidateQueries();
    if (!live.current) return;
    setStage('closed');
    latest.current.onBack?.();
  }, [qc]);
  return {
    handoff,
    stage,
    start: useCallback(() => setStage('asking'), []),
    cancel: useCallback(() => setStage('closed'), []),
    leave: useCallback(() => setStage('leaving'), []),
    open,
  };
}
