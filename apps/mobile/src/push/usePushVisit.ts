import type { ApplianceRegistry } from '@whombat/client/managed';
import { useCallback, useEffect, useRef, useState } from 'react';
import { leaveChecked } from '../data/leaveUnsent';
import { deviceBox } from '../data/secureBoxNative';
import { COMMUNITY_ORG } from '../managed/community';
import { expoNativePush } from '../managed/nativePush';
import type { PushTap } from '../navigation/pushTapUrl';
import { notificationSender, type PushVisit, sameEnrolment } from './visit';

type Registry = Pick<ApplianceRegistry, 'list' | 'get' | 'lastUsed'>;

/**
 * Above both app roots, so a cold tap doesn't wait on the previously open box's network or directory.
 * The selected screen and registry stay put under a temporary visit. A new tap wins over a late answer.
 */
export function usePushVisit(input: {
  endpoint: string | null;
  account: string | null;
  starting: boolean;
  cloud: Registry | null;
  joined: Registry;
  inJoined: boolean;
  readAddress(): Promise<string | null>;
}) {
  const { endpoint, account, starting, cloud, joined, inJoined, readAddress } = input;
  const [pending, setPending] = useState<{ tap: PushTap; ticket: number } | null>(null);
  const [visit, setVisit] = useState<PushVisit | null>(null);
  const sequence = useRef(0);
  const scopeGeneration = useRef(0);
  const generationOf = useCallback(() => scopeGeneration.current, []);
  const cancel = useCallback(() => {
    scopeGeneration.current++;
    sequence.current++;
    setPending(null);
    setVisit(null);
  }, []);
  const receive = useCallback((tap: PushTap) => {
    setPending({ tap, ticket: ++sequence.current });
  }, []);
  useEffect(() => {
    const off = deviceBox().onWipe(cancel);
    return () => {
      scopeGeneration.current++;
      sequence.current++;
      off();
    };
  }, [cancel]);
  const scope = JSON.stringify([endpoint, account]);
  const currentRegistries = useRef({ cloud, joined, scope });
  currentRegistries.current = { cloud, joined, scope };
  const previous = useRef<string | null>(null);
  useEffect(() => {
    if (starting || !endpoint) return;
    if (previous.current !== null && previous.current !== scope) cancel();
    previous.current = scope;
  }, [scope, starting, endpoint, cancel]);

  const visiting = visit?.target;
  useEffect(() => {
    if (!pending || starting || !endpoint || pending.ticket !== sequence.current) return;
    let live = true;
    const { tap, ticket } = pending;
    const current = () => live && sequence.current === ticket;
    void notificationSender({
      tap,
      endpoint,
      cloud,
      joined,
      box: deviceBox(),
      address: readAddress,
      refresh: () => expoNativePush.token(),
    })
      .then((target) => {
        if (!current()) return;
        // Consume before asking about unsent messages. Choosing Stay must not show the question again.
        setPending(null);
        if (!target) return;
        const registry = target.orgId === COMMUNITY_ORG ? joined : cloud;
        // Back returns to the saved selection. A second tap leaves the Whombat actually on screen.
        const selected = registry === (inJoined ? joined : cloud) && registry?.lastUsed() === target.device;
        const alreadyOpen = visiting ? sameEnrolment(target, visiting) : selected;
        const open = () => {
          const now = currentRegistries.current;
          const source = target.orgId === COMMUNITY_ORG ? now.joined : now.cloud;
          if (
            sequence.current !== ticket ||
            now.scope !== scope ||
            !sameEnrolment(target, source?.get(target.device))
          )
            return;
          const change = (f: (v: PushVisit) => PushVisit | null) =>
            setVisit((v) => (v?.tap === tap ? f(v) : v));
          const close = () => change(() => null);
          setVisit({
            tap,
            target,
            switchBackKey: selected ? undefined : `push-visit-${ticket}`,
            phase: 'pending',
            attempt: 0,
            show: (phase) => change((v) => ({ ...v, phase })),
            retry: () => change((v) => ({ ...v, phase: 'pending', attempt: v.attempt + 1 })),
            close,
            back: () => (selected ? close() : leaveChecked(close)),
          });
        };
        if (alreadyOpen) open();
        else leaveChecked(open);
      })
      .catch(() => {
        if (current()) setPending(null);
      });
    return () => {
      live = false;
    };
  }, [pending, endpoint, starting, cloud, joined, inJoined, readAddress, scope, visiting]);

  const registry = visit?.target.orgId === COMMUNITY_ORG ? joined : cloud;
  const valid =
    visit && previous.current === scope && sameEnrolment(visit.target, registry?.get(visit.target.device));
  useEffect(() => {
    if (visit && !valid) setVisit(null);
  }, [visit, valid]);
  return { receive, cancel, generationOf, visit: valid ? visit : null };
}
