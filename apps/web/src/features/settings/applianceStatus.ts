import {
  onSessionReopen,
  UPDATE_EXPECT_MS,
  UPDATE_EXPECT_POLL_MS,
  updatePollMs,
} from '@whombat/client/managed';
import { type ApplianceStatus, sessionOps } from '@whombat/client/session';
import { useCallback, useEffect, useState } from 'react';
import { useAppServices } from '../../app/providers';

/**
 * A managed Whombat's `appliance.status` for This Whombat's parts (one ask for all of them; nothing elsewhere), with
 * `reload` for after a change.
 */
export function useApplianceStatus(enabled = true) {
  const { session, managed: box } = useAppServices();
  // A member's session has no box status (members-channels.md): nothing is asked for them.
  const managed = enabled ? box : null;
  const [status, setStatus] = useState<ApplianceStatus | null>(null);
  const [error, setError] = useState(false);
  const load = useCallback(() => {
    if (!managed) return;
    setError(false);
    sessionOps.applianceStatus(session).then(setStatus, () => setError(true));
  }, [session, managed]);
  useEffect(load, [load]);
  // An update the owner just started (Check found one, Install) shows up a moment later: asked until then.
  const [expectUntil, setExpectUntil] = useState(0);
  const expect = useCallback(() => setExpectUntil(Date.now() + UPDATE_EXPECT_MS), []);
  // The box comes back after a drop (an update restarts it): ask again at once, and for a while, since a box that just
  // started says how its update went only once its manager tells it (within seconds).
  useEffect(
    () =>
      managed
        ? onSessionReopen(session, () => {
            load();
            expect();
          })
        : undefined,
    [session, managed, load, expect],
  );
  // A failed ask arms the next one too: the box is away while an update restarts it.
  const [misses, setMisses] = useState(0);
  // While an update moves or waits, the section follows it: asked again every few seconds, quietly (a failed ask keeps
  // what is shown).
  const pollMs = updatePollMs(status?.update) ?? (Date.now() < expectUntil ? UPDATE_EXPECT_POLL_MS : null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new status or failed ask arms the next ask
  useEffect(() => {
    if (!pollMs) return;
    let live = true;
    const timer = setTimeout(() => {
      sessionOps.applianceStatus(session).then(
        (s) => {
          if (!live) return;
          setStatus(s);
          setError(false);
        },
        () => live && setMisses((n) => n + 1),
      );
    }, pollMs);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [session, status, pollMs, misses]);
  return { status, error, reload: load, expect };
}
