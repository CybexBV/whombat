/**
 * Phone messages from a Home box on the phone (Home API 2.8; docs/decisions/home.md): the phone's own push token goes
 * to the Home box in the person's sealed session (`notify.register`), with Whombat's own token and permission code
 * (`managed/push.ts`, `push/autoOn.ts`). On a Home box that speaks 2.8 it comes on by itself where the phone lets it, as
 * a Whombat's notifications do; Turn on in its Settings asks the phone's question; Off, leaving or forgetting the Home
 * box takes the phone off (`notify.unregister`); a new token is given again. The phone keeps, per Home box, whether the
 * person turned it off here and the id control knows the box by, which tells a tapped message's Home box (`from`).
 */
import {
  type HomeAppApi,
  type HomeNotifyHere,
  type HomePushPlace,
  type HomePushSender,
  homeBoxOfPushFrom,
  homeNotifySpoken,
  registerHomeNotify,
  unregisterHomeNotify,
} from '@whombat/client/home-box-app';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SecretStore } from '../managed/keys';
import type { NativePush, PushAsk } from '../managed/push';

/** What the phone keeps for one Home box. */
export interface SavedHomePhonePush {
  /** The person turned messages off on this phone. */
  off?: boolean;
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
  const running = useRef(false);
  const spoken = !!push && homeNotifySpoken(session?.api);
  const setState = useCallback(
    (next: HomeNotifyHere) => {
      if (sessionKey) known.set(sessionKey, next);
      setShown(next);
    },
    [sessionKey],
  );

  const register = useCallback(
    async (ask: PushAsk) => {
      if (!push || running.current) return;
      running.current = true;
      setShown((s) => (s.status === 'on' ? s : { status: 'registering' }));
      try {
        setState(await registerHomePhonePush({ push, app, box, ask }));
      } finally {
        running.current = false;
      }
    },
    [push, app, box, setState],
  );

  useEffect(() => {
    if (!push || !spoken || !sessionKey) return;
    let alive = true;
    void (async () => {
      const saved = await push.store.get(box);
      if (!alive) return;
      if (saved?.off) {
        setState({ status: 'off' });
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
      else setState({ status: 'off' });
    })();
    return () => {
      alive = false;
    };
  }, [push, spoken, sessionKey, box, register, setState]);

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
      void push.store.set(box, {}).then(() => register('ask'));
    },
    async disable() {
      setState({ status: 'off' });
      await push.store.set(box, { off: true });
      await unregisterHomeNotify(app);
    },
    openSettings: () => push.openSettings(),
  };
}

/** Leaving or forgetting a Home box: this phone's messages from it stop, and the phone forgets its record. */
export async function forgetHomePhonePush(
  push: HomePhonePush | null | undefined,
  app: HomeAppApi,
  box: string,
): Promise<void> {
  if (!push) return;
  await unregisterHomeNotify(app);
  await push.store.set(box, null);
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

/** A tapped message waiting for its Home box's pages to open it. */
let pendingTap: { box: string; kind: string } | null = null;

export function holdHomePhoneTap(tap: { box: string; kind: string }): void {
  pendingTap = tap;
}

/** The tap waiting for this Home box, taken once. */
export function takeHomePhoneTap(box: string): string | null {
  if (pendingTap?.box !== box) return null;
  const { kind } = pendingTap;
  pendingTap = null;
  return kind;
}

/** Where a tapped message opens among the phone's pages; null: the Home box's Home page, open already. */
export function homePushRoute(
  box: string,
  place: HomePushPlace,
):
  | { name: 'HomeRule'; params: { rule: string; homeBox: string } }
  | { name: 'HomeDevice'; params: { device: string; homeBox: string } }
  | { name: 'HomeBox'; params: { box: string; tab: string } }
  | { name: 'HomeBoxSettings'; params: { box: string } }
  | null {
  switch (place.to) {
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
