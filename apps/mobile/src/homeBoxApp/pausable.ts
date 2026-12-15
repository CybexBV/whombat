/**
 * A Home box connection that can rest while the app is in the background. A Home box connection can only be closed
 * for good, so resting closes it and coming back makes a new one; the pages keep holding this one, which hands them
 * the new connection's state, session and live messages as if nothing changed.
 */
import type { HomeConnection } from '@whombat/client/home-box-app';

export interface PausableHomeConnection extends HomeConnection {
  /** Closes the connection underneath until `resume`. */
  pause(): void;
  /** Opens a new connection underneath. */
  resume(): void;
}

export function pausableHomeConnection(make: () => HomeConnection): PausableHomeConnection {
  const listeners = new Set<() => void>();
  const live = new Set<Parameters<HomeConnection['onLive']>[0]>();
  let closed = false;
  let inner: HomeConnection | null = null;
  let offs: (() => void)[] = [];
  const changed = () => {
    for (const listener of [...listeners]) listener();
  };
  const attach = () => {
    const c = make();
    inner = c;
    offs = [
      c.subscribe(changed),
      c.onLive((event) => {
        for (const listener of [...live]) listener(event);
      }),
    ];
  };
  const detach = () => {
    for (const off of offs) off();
    offs = [];
    inner?.close();
    inner = null;
  };
  attach();
  const box = (inner as HomeConnection | null)?.box ?? '';
  return {
    box,
    // Resting reads as connecting: the pages keep what they read and say the box is being reached.
    state: () => inner?.state() ?? { phase: 'connecting' },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    session: () => inner?.session() ?? null,
    onLive(listener) {
      live.add(listener);
      return () => {
        live.delete(listener);
      };
    },
    retry() {
      inner?.retry();
    },
    probe(timeoutMs?: number) {
      return inner?.probe ? inner.probe(timeoutMs) : Promise.resolve(false);
    },
    onNetworkChange() {
      inner?.onNetworkChange?.();
    },
    // While resting there is nothing to sign in on: the person brings the app back first.
    signInWithPasskey: (makePasskey) =>
      inner ? inner.signInWithPasskey(makePasskey) : Promise.resolve('unreachable'),
    close() {
      if (closed) return;
      closed = true;
      detach();
    },
    pause() {
      if (closed || !inner) return;
      detach();
      changed();
    },
    resume() {
      if (closed || inner) return;
      attach();
      changed();
    },
  };
}
