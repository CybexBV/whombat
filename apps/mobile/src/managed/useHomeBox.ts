/**
 * Which Whombat Home the phone talks to (docs/decisions/home.md): this Whombat's `homeBox.call` through its session, in
 * the language the app speaks, or the demo world's made-up Home box (`fixtures/homeBox.ts`). The rest is
 * `@whombat/client/home-box` and `home-box/react`, as on the web.
 */
import { type HomeBoxApi, homeBoxApi } from '@whombat/client/home-box';
import { useMemo, useRef } from 'react';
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
