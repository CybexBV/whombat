/** Passkey sign-in can supply a name. Older lists and unnamed Whombats need a check. */
import type { HomeAgentCandidate, HomeAgentPin } from '@whombat/client/home-box-app';
import type { HomeAgentLinkProps } from '@whombat/client/home-box-app/react';
import { fingerprintOf, PasskeyCancelled } from '@whombat/client/managed';
import { useContext, useEffect, useRef, useState } from 'react';
import { PhoneAssistantConnect } from './agentLinks';

/** Discovery falls back to the full fingerprint for a missing directory name. Never present it as a name. */
export function whombatName(peer: string | null, name: string): string | null {
  const value = name.trim();
  if (!peer || !value) return null;
  try {
    return value === fingerprintOf(peer) ? null : value;
  } catch {
    return value === peer.slice(-8) ? null : value;
  }
}

export function listedName(candidate: HomeAgentCandidate): string | null {
  return whombatName(candidate.appliance, candidate.name);
}

type Review = { pin: HomeAgentPin; finish: (use: boolean) => void };

/** Keep the original tap pending until the person sees what answered. The Whombat session is already closed.
 * Names learned here last only for this page. On acceptance the verified name also travels with the saved choice. */
export function useAssistantNames() {
  const connect = useContext(PhoneAssistantConnect);
  const [names, setNames] = useState(new Map<string, string>());
  const [review, setReview] = useState<Review | null>(null);
  const connectForPick: HomeAgentLinkProps['connectForPick'] = connect
    ? async (scope, candidate, signal) => {
        const checked = await connect(scope, candidate, signal);
        if (checked.kind !== 'ready' || signal.aborted || listedName(candidate)) return checked;
        const { pin } = checked;
        if (pin.appliance !== candidate.appliance || !whombatName(pin.appliance, pin.name))
          return { kind: 'unexpected' };
        setNames((previous) => new Map(previous).set(pin.appliance, pin.name));
        const accepted = await new Promise<boolean>((resolve) => {
          const cancel = () => finish(false);
          const finish = (use: boolean) => {
            signal.removeEventListener('abort', cancel);
            setReview(null);
            resolve(use);
          };
          signal.addEventListener('abort', cancel);
          setReview({ pin, finish });
        });
        if (!accepted) throw new PasskeyCancelled();
        return checked;
      }
    : undefined;
  return { names, review, connectForPick };
}

/** A refresh belongs to this page and person. An old prompt cannot replace the next person’s list. */
export function useRefreshNames(refresh?: (signal: AbortSignal) => Promise<void>) {
  const run = useRef<AbortController | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'failed' | 'done'>('idle');
  useEffect(() => () => run.current?.abort(), []);
  const start = async () => {
    if (!refresh || run.current) return;
    const controller = new AbortController();
    run.current = controller;
    setState('busy');
    try {
      await refresh(controller.signal);
      if (!controller.signal.aborted) setState('done');
    } catch (error) {
      if (!controller.signal.aborted) setState(error instanceof PasskeyCancelled ? 'idle' : 'failed');
    } finally {
      run.current = null;
    }
  };
  return { start, state };
}
