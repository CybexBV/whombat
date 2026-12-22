/**
 * Phone messages from a Home box on the phone (Home API 2.8; docs/decisions/home.md): the phone's own push token goes
 * to the Home box in the person's sealed session (`notify.register`), with Whombat's own token and permission code
 * (`managed/push.ts`, `push/autoOn.ts`). On a Home box that speaks 2.8 it comes on by itself where the phone lets it, as
 * a Whombat's notifications do; Turn on in its Settings asks the phone's question; Off, leaving or forgetting the Home
 * box takes the phone off (`notify.unregister`); a new token is given again. The phone keeps, per Home box, whether the
 * person turned it off here and the id control knows the box by, which tells a tapped message's Home box (`from`).
 */
import {
  type HomeAlertTap,
  type HomeAppApi,
  type HomeNotifyHere,
  type HomePushPlace,
  homeNotifySpoken,
  homePushArrived,
  registerHomeNotify,
  removeHomeNotify,
} from '@whombat/client/home-box-app';
import { pushFromCode } from '@whombat/client/managed';
import { useCallback, useEffect, useState } from 'react';
import type { NativePush, PushAsk } from '../managed/push';
import type { PushTap } from '../navigation/pushTapUrl';
import {
  type HomePhonePushStore,
  type SavedHomePhonePush,
  secretHomePhonePushStore,
} from '../push/homePushStore';
import { homeSendersForTap, tapAddress } from '../push/legacyTaps';
import type { HomeDevice } from './device';

export { type HomePhonePushStore, type SavedHomePhonePush, secretHomePhonePushStore };

/** What a real phone brings to a Home box's messages; absent in the demo and in tests. */
export interface HomePhonePush {
  native: NativePush;
  /** Where the phone stands without asking, as a Whombat's first open reads it. */
  start(): Promise<'register' | 'quietly' | 'sheet' | 'nothing'>;
  /** The phone's push token changed. */
  onToken(listener: () => void): () => void;
  /** A push reached the running app: its ref, which tells a test's own message. */
  onArrived?(listener: (ref: string | undefined) => void): () => void;
  openSettings(): void;
  store: HomePhonePushStore;
}

/** Gives the Home box this phone's token, asking the phone only as `ask` lets it. */
export async function registerHomePhonePush(input: {
  push: HomePhonePush;
  app: HomeAppApi;
  box: string;
  ask: PushAsk;
  person?: string;
}): Promise<HomeNotifyHere> {
  const { push, app, box, ask } = input;
  const permission = await push.native.permission(ask).catch(() => 'denied' as const);
  if (permission === 'undetermined') return { status: 'off' };
  if (permission === 'denied') return { status: 'denied' };
  let token: string;
  try {
    token = await push.native.token();
  } catch {
    return { status: 'unavailable' };
  }
  try {
    const out = await registerHomeNotify(app, {
      platform: push.native.platform,
      token,
      appId: push.native.appId,
    });
    await push.store.set(
      box,
      out.device
        ? {
            device: out.device,
            code: pushFromCode(token, out.device),
            ...(input.person && { person: input.person }),
          }
        : {},
    );
    return { status: 'on', registered: out.registered };
  } catch {
    return { status: 'failed' };
  }
}

/** Where this phone stands in each session: the pages of one Home box share one session, and register once in it. */
const known = new WeakMap<object, HomeNotifyHere>();
/** Per-box serial queue so enable, disable, auto-register and forget never race across mounted screens. */
const boxQueues = new Map<string, Promise<unknown>>();
/** Monotonic generation per box so an in-flight registration superseded by disable/forget cannot overwrite state. */
const boxGenerations = new Map<string, number>();
/** Mounted screens watching the same Home box share state transitions immediately. */
const boxListeners = new Map<string, Set<(next: HomeNotifyHere) => void>>();

function bumpBoxGen(box: string): number {
  const next = (boxGenerations.get(box) ?? 0) + 1;
  boxGenerations.set(box, next);
  return next;
}

function serialBoxOp<T>(box: string, work: () => Promise<T>): Promise<T> {
  const prev = boxQueues.get(box) ?? Promise.resolve();
  const run = prev.then(work, work);
  const settled = run.catch(() => {});
  boxQueues.set(box, settled);
  void settled.finally(() => {
    if (boxQueues.get(box) === settled) boxQueues.delete(box);
  });
  return run;
}

function publishBoxState(box: string, sessionKey: object | null, next: HomeNotifyHere): void {
  if (sessionKey) known.set(sessionKey, next);
  for (const listener of boxListeners.get(box) ?? []) listener(next);
}

export interface HomePhoneNotify {
  state: HomeNotifyHere;
  enable(): void;
  disable(): Promise<void>;
  openSettings(): void;
}

/**
 * This phone with one Home box's messages: on by itself in each session where the phone lets it (never after the person
 * turned it off here), given again when the token changes, Turn on with the phone's question, and Off.
 */
export function useHomePhoneNotify(input: {
  push: HomePhonePush | null | undefined;
  app: HomeAppApi;
  box: string;
  /** The open session (its identity says when a new one opened), with the Home API it speaks; null while closed. */
  session: { api: { major: number; minor: number }; you?: { person: string } } | null;
  sessionKey: object | null;
}): HomePhoneNotify | null {
  const { push, app, box, session, sessionKey } = input;
  const [state, setShown] = useState<HomeNotifyHere>(
    () => (sessionKey && known.get(sessionKey)) || { status: 'off' },
  );
  const person = session?.you?.person;
  const spoken = !!push && homeNotifySpoken(session?.api);

  useEffect(() => {
    let listeners = boxListeners.get(box);
    if (!listeners) {
      listeners = new Set();
      boxListeners.set(box, listeners);
    }
    listeners.add(setShown);
    return () => {
      listeners.delete(setShown);
      if (listeners.size === 0) boxListeners.delete(box);
    };
  }, [box]);

  const register = useCallback(
    (ask: PushAsk, explicitGen?: number) => {
      if (!push) return Promise.resolve();
      const gen = explicitGen ?? boxGenerations.get(box) ?? 0;
      return serialBoxOp(box, async () => {
        if (gen !== (boxGenerations.get(box) ?? 0)) return;
        const saved = await push.store.get(box);
        if (saved?.off) {
          publishBoxState(box, sessionKey, { status: 'off' });
          return;
        }
        publishBoxState(box, sessionKey, { status: 'registering' });
        const result = await registerHomePhonePush({ push, app, box, ask, ...(person && { person }) });
        if (gen !== (boxGenerations.get(box) ?? 0)) return;
        publishBoxState(box, sessionKey, result);
      });
    },
    [push, app, box, sessionKey, person],
  );

  useEffect(() => {
    if (!push || !spoken || !sessionKey) return;
    let alive = true;
    void (async () => {
      const saved = await push.store.get(box);
      if (!alive) return;
      if (saved?.off) {
        publishBoxState(box, sessionKey, { status: 'off' });
        if (saved.pendingUnregister) {
          void serialBoxOp(box, async () => {
            const cur = await push.store.get(box);
            if (!cur?.off || !cur.pendingUnregister) return;
            try {
              await removeHomeNotify(app);
              await push.store.set(box, { off: true });
            } catch {
              // Retry on the next open session.
            }
          });
        }
        return;
      }
      const was = known.get(sessionKey);
      if (was) {
        setShown(was);
        return;
      }
      known.set(sessionKey, { status: 'off' });
      const plan = await push.start().catch(() => 'register' as const);
      if (!alive) return;
      if (plan === 'register' || plan === 'quietly') await register(plan === 'quietly' ? 'quietly' : 'look');
      else publishBoxState(box, sessionKey, { status: 'off' });
    })();
    return () => {
      alive = false;
    };
  }, [push, spoken, sessionKey, box, app, register]);

  useEffect(() => {
    if (!push || !spoken) return;
    return push.onToken(() => {
      void push.store.get(box).then((saved) => {
        if (!saved?.off) void register('look');
      });
    });
  }, [push, spoken, box, register]);

  if (!push || !spoken) return null;
  return {
    state,
    enable: () => {
      const gen = bumpBoxGen(box);
      void serialBoxOp(box, async () => {
        if (gen !== (boxGenerations.get(box) ?? 0)) return;
        await push.store.set(box, {});
        publishBoxState(box, sessionKey, { status: 'registering' });
        const result = await registerHomePhonePush({ push, app, box, ask: 'ask', ...(person && { person }) });
        if (gen !== (boxGenerations.get(box) ?? 0)) return;
        publishBoxState(box, sessionKey, result);
      });
    },
    disable() {
      const gen = bumpBoxGen(box);
      return serialBoxOp(box, async () => {
        const existing = await push.store.get(box);
        // Record the person's Off choice and mark unregister pending until the Home box confirms it.
        await push.store.set(box, {
          ...(existing?.device ? { device: existing.device } : {}),
          off: true,
          pendingUnregister: true,
        });
        await removeHomeNotify(app);
        if (gen !== (boxGenerations.get(box) ?? 0)) return;
        await push.store.set(box, { off: true });
        publishBoxState(box, sessionKey, { status: 'off' });
      });
    },
    openSettings: () => push.openSettings(),
  };
}

/**
 * Leaving or forgetting a Home box: stops this phone's messages from it and clears sender routing. When the Home box
 * is unreachable (or no session is open), retains a pending unregister so a future session still removes it.
 */
export async function forgetHomePhonePush(
  push: HomePhonePush | null | undefined,
  app: HomeAppApi | null | undefined,
  box: string,
): Promise<void> {
  if (!push) return;
  bumpBoxGen(box);
  await serialBoxOp(box, async () => {
    if (app) {
      try {
        await removeHomeNotify(app);
        await push.store.set(box, null);
        return;
      } catch {
        // Fall through to mark pendingUnregister below.
      }
    }
    const existing = await push.store.get(box);
    if (existing && (!existing.off || existing.device || existing.pendingUnregister)) {
      await push.store.set(box, { off: true, pendingUnregister: true });
    } else {
      await push.store.set(box, null);
    }
  });
}

/**
 * The Home box a tapped message came from: control marks each push with `from`, this phone's code for the box that sent
 * it, made from the phone's push address and the id control knows the box by. Null for anything else (a Whombat's).
 */
export async function homeSenderOfPhoneTap(
  push: HomePhonePush | null | undefined,
  from: string | undefined,
  address: () => Promise<string | null>,
  cached: string | null = null,
) {
  if (!push || !from) return null;
  const senders = await push.store.senders().catch(() => []);
  let matches = cached ? homeSendersForTap(senders, from, cached) : [];
  if (!matches.length) {
    const token = await tapAddress(address);
    if (!token && cached) return null;
    matches = homeSendersForTap(senders, from, token);
  }
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

/** Bound to a local membership, even while the target's connection is opening. Never persisted as a route. */
export interface HomePhoneTap extends HomeAlertTap {
  joined: string;
  sender: string;
  person?: string;
}

export async function homePhoneTap(
  device: Pick<HomeDevice, 'push' | 'own'>,
  tap: PushTap,
  cached: string | null,
): Promise<HomePhoneTap | null> {
  const { push, own } = device;
  homePushArrived(tap.ref);
  if (!push || !tap.from) return null;
  // Capture an existing membership before even the permission read. A cold launch waits for the list.
  if (!own.list().length && 'ready' in own) await own.ready;
  const memberships = own.list();
  if (!memberships.length || (await push.native.permission('look')) !== 'granted') return null;
  const sender = await homeSenderOfPhoneTap(push, tap.from, () => push.native.token(), cached);
  if (!sender) return null;
  const { box } = sender;
  const saved = await push.store.get(box);
  const local = memberships.find((record) => record.box === box);
  if (
    !local ||
    !own.list().some((h) => h.box === box && h.joined === local.joined) ||
    !saved ||
    saved.device !== sender.device ||
    saved.person !== sender.person ||
    saved.off ||
    saved.pendingUnregister
  )
    return null;
  return {
    box,
    kind: tap.kind,
    ref: tap.ref,
    joined: local.joined,
    sender: sender.device,
    ...(saved.person && { person: saved.person }),
  };
}

export async function canOpenHomeTap(
  device: Pick<HomeDevice, 'push' | 'own'>,
  tap: HomePhoneTap,
  person: string,
): Promise<boolean> {
  if (!device.push || (await device.push.native.permission('look')) !== 'granted') return false;
  const record = await device.push.store.get(tap.box);
  return (
    !!record &&
    !record.off &&
    !record.pendingUnregister &&
    record.device === tap.sender &&
    (!tap.person || tap.person === person) &&
    (!record.person || record.person === person) &&
    device.own.list().some((local) => local.box === tap.box && local.joined === tap.joined)
  );
}

/** Where a tapped message opens among the phone's pages; null: the Home box's Home page, open already. */
export function homePushRoute(
  box: string,
  place: HomePushPlace,
):
  | { name: 'HomeAlert'; params: { box: string; ref: string } }
  | { name: 'HomeRule'; params: { rule: string; homeBox: string } }
  | { name: 'HomeDevice'; params: { device: string; homeBox: string } }
  | { name: 'HomeBox'; params: { box: string; tab: string; show?: 'alarm' | 'safety' } }
  | { name: 'HomeBoxSettings'; params: { box: string } }
  | null {
  switch (place.to) {
    case 'alert':
      return { name: 'HomeAlert', params: { box, ref: place.ref } };
    case 'rule':
      return { name: 'HomeRule', params: { rule: place.rule, homeBox: box } };
    case 'device':
      return { name: 'HomeDevice', params: { device: place.device, homeBox: box } };
    case 'alarm':
    case 'safety':
      return { name: 'HomeBox', params: { box, tab: 'home', show: place.to } };
    case 'automations':
      return { name: 'HomeBox', params: { box, tab: 'automations' } };
    case 'devices':
      return { name: 'HomeBox', params: { box, tab: 'devices' } };
    case 'settings':
      return { name: 'HomeBoxSettings', params: { box } };
    case 'home':
      return null;
  }
}
