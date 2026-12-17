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
  type HomePushSender,
  homeBoxOfPushFrom,
  homeNotifySpoken,
  registerHomeNotify,
  removeHomeNotify,
} from '@whombat/client/home-box-app';
import { useCallback, useEffect, useState } from 'react';
import type { SecretStore } from '../managed/keys';
import type { NativePush, PushAsk } from '../managed/push';

/** What the phone keeps for one Home box. */
export interface SavedHomePhonePush {
  /** The person turned messages off on this phone. */
  off?: boolean;
  /** An unregister request has not yet been confirmed by the Home box and should be retried when next reachable. */
  pendingUnregister?: boolean;
  /** The id control knows the Home box by; absent while its own Link is off. */
  device?: string;
}

export interface HomePhonePushStore {
  get(box: string): Promise<SavedHomePhonePush | null>;
  set(box: string, value: SavedHomePhonePush | null): Promise<void>;
  /** The Home boxes that have sent, or may send, to this phone. */
  senders(): Promise<HomePushSender[]>;
}

/** What a real phone brings to a Home box's messages; absent in the demo and in tests. */
export interface HomePhonePush {
  native: NativePush;
  /** Where the phone stands without asking, as a Whombat's first open reads it. */
  start(): Promise<'register' | 'quietly' | 'sheet' | 'nothing'>;
  /** The phone's push token changed. */
  onToken(listener: () => void): () => void;
  openSettings(): void;
  store: HomePhonePushStore;
}

const KEY = 'whombat.home-push.v1';

/** The per-box record in the phone's secure store, as one small JSON object. */
export function secretHomePhonePushStore(store: SecretStore): HomePhonePushStore {
  const read = async (): Promise<Record<string, SavedHomePhonePush>> => {
    try {
      const raw = await store.get(KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, SavedHomePhonePush>)
        : {};
    } catch {
      return {};
    }
  };
  let writing: Promise<void> = Promise.resolve();
  return {
    async get(box) {
      return (await read())[box] ?? null;
    },
    set(box, value) {
      writing = writing.then(async () => {
        const all = await read();
        if (value) all[box] = value;
        else delete all[box];
        await store.set(KEY, JSON.stringify(all)).catch(() => {});
      });
      return writing;
    },
    async senders() {
      return Object.entries(await read()).flatMap(([box, v]) =>
        typeof v.device === 'string' ? [{ box, device: v.device }] : [],
      );
    },
  };
}

/** Gives the Home box this phone's token, asking the phone only as `ask` lets it. */
export async function registerHomePhonePush(input: {
  push: HomePhonePush;
  app: HomeAppApi;
  box: string;
  ask: PushAsk;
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
    await push.store.set(box, out.device ? { device: out.device } : {});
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
  session: { api: { major: number; minor: number } } | null;
  sessionKey: object | null;
}): HomePhoneNotify | null {
  const { push, app, box, session, sessionKey } = input;
  const [state, setShown] = useState<HomeNotifyHere>(
    () => (sessionKey && known.get(sessionKey)) || { status: 'off' },
  );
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
        const result = await registerHomePhonePush({ push, app, box, ask });
        if (gen !== (boxGenerations.get(box) ?? 0)) return;
        publishBoxState(box, sessionKey, result);
      });
    },
    [push, app, box, sessionKey],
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
        const result = await registerHomePhonePush({ push, app, box, ask: 'ask' });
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
export async function homeBoxOfPhoneTap(
  push: HomePhonePush | null | undefined,
  from: string | undefined,
  address: () => Promise<string | null>,
): Promise<string | null> {
  if (!push || !from) return null;
  const senders = await push.store.senders().catch(() => []);
  if (senders.length === 0) return null;
  return homeBoxOfPushFrom(await address().catch(() => null), from, senders);
}

/**
 * Tapped messages waiting per Home box, each with its kind and the push's ref (an incident alert opens by it, on that
 * Home box only), with live subscribers so an already-open Home navigator wakes immediately.
 */
const pendingTapsByBox = new Map<string, { kind: string; ref: string | null }[]>();
const tapSubscribersByBox = new Map<string, Set<() => void>>();

export function holdHomePhoneTap(tap: HomeAlertTap): void {
  const queue = pendingTapsByBox.get(tap.box) ?? [];
  queue.push({ kind: tap.kind, ref: tap.ref });
  pendingTapsByBox.set(tap.box, queue);
  for (const listener of [...(tapSubscribersByBox.get(tap.box) ?? [])]) listener();
}

/** Subscribes to newly arrived notification taps for a specific Home box. */
export function subscribeHomePhoneTap(box: string, listener: () => void): () => void {
  let subs = tapSubscribersByBox.get(box);
  if (!subs) {
    subs = new Set();
    tapSubscribersByBox.set(box, subs);
  }
  subs.add(listener);
  return () => {
    subs.delete(listener);
    if (subs.size === 0) tapSubscribersByBox.delete(box);
  };
}

/** The oldest tap waiting for this Home box, taken once: another Home box never takes it. */
export function takeHomePhoneTap(box: string): { kind: string; ref: string | null } | null {
  const queue = pendingTapsByBox.get(box);
  if (!queue || queue.length === 0) return null;
  const tap = queue.shift() ?? null;
  if (queue.length === 0) pendingTapsByBox.delete(box);
  return tap;
}

/** Where a tapped message opens among the phone's pages; null: the Home box's Home page, open already. */
export function homePushRoute(
  box: string,
  place: HomePushPlace,
):
  | { name: 'HomeAlert'; params: { box: string; ref: string } }
  | { name: 'HomeRule'; params: { rule: string; homeBox: string } }
  | { name: 'HomeDevice'; params: { device: string; homeBox: string } }
  | { name: 'HomeBox'; params: { box: string; tab: string } }
  | { name: 'HomeBoxSettings'; params: { box: string } }
  | null {
  switch (place.to) {
    case 'alert':
      return { name: 'HomeAlert', params: { box, ref: place.ref } };
    case 'rule':
      return { name: 'HomeRule', params: { rule: place.rule, homeBox: box } };
    case 'device':
      return { name: 'HomeDevice', params: { device: place.device, homeBox: box } };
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
