/**
 * The person's Home boxes in the web app (docs/decisions/home.md): those their Whombats link and those this browser
 * joined, each once, and this browser's own sealed session with each. The browser reaches a Home box straight at its own
 * address once its own Link has one (it never tries the home network), and through one of the person's Whombats only
 * as the last way in, and only the person's own Whombats: nobody else's are ever asked. One object per app, so the name's menu,
 * the Home box's pages and Add a box read the same list.
 */

import {
  type HomeBoxEntry,
  homeBoxEntries,
  homeV2Lang,
  type WhombatHomeApi,
  type WhombatLinks,
  whombatHomeApi,
  whombatSpeaksHaHandOver,
  whombatSpeaksHomeV2,
} from '@whombat/client/home-box/v2';
import {
  type BoxHandle,
  createHomeConnection,
  findHomeBoxes,
  type HomeConnection,
  type HomeIdentityStore,
  type HomeInvite,
  homeRouteOpener,
  type InviteThroughOutcome,
  inviteDirectly,
  inviteThroughWhombat,
  type JoinThroughOutcome,
  joinCodeOf,
  joinThroughWhombat,
  type LinkedBox,
  memoryOwnHomeBoxStore,
  type OwnHomeBox,
  type OwnHomeBoxStore,
  type OwnLinkRead,
  ownHomeBoxWithLink,
  ownLinkHostOf,
  type PairLetters,
  type PeerIdString,
} from '@whombat/client/home-box-app';
import type { ApplianceSession } from '@whombat/client/session';
import type { WebSocketLike } from '@whombat/secure-channel';

/** One Whombat of the person's, as Add a box and the Home box's pages need it. */
export interface HomeBoxWhombat {
  device: string;
  name: string;
  online: boolean;
  /** The person owns it: it may link a Home box for them and answers its own Home calls. */
  owner: boolean;
  /** It speaks Home API 2 (its session's protocol says so). */
  speaksHome: boolean;
  /** Its key, as this browser's session with it shows it: what the person's join names as their link. */
  key: string | null;
}

/** A Home box showing letters on a Whombat's home network now. */
export interface FoundHomeBox {
  box: BoxHandle;
  address: string;
  since: string;
  /** It has an owner already: joining waits for their yes. */
  claimed: boolean;
}

export interface HomeJoinInput {
  device: string;
  handle: BoxHandle;
  letters: PairLetters;
  name: string;
  onWaiting?: (waiting: { until: string; code: string; home: string }) => void;
  signal?: AbortSignal;
}

export interface HomeInviteInput {
  device: string;
  handle: BoxHandle;
  invite: HomeInvite;
}

/** An invite used straight at the Home box's own address (`invite.host`), from anywhere. */
export interface HomeInviteDirectInput {
  invite: HomeInvite;
  /** The Whombat of the person's to name as their new link (only one they own is named); null for this browser alone. */
  device: string | null;
}

export interface HomeBoxHub {
  subscribe(listener: () => void): () => void;
  /** The person's Home boxes, each once (stable between changes). */
  entries(): readonly HomeBoxEntry[];
  /** The person's Whombats in the app, in its order. */
  whombats(): readonly HomeBoxWhombat[];
  whombatName(device: string): string | null;
  /** The browser's own session with a Home box, made the first time it is asked for. */
  connection(box: string): HomeConnection | null;
  /** A Whombat's own Home calls (its links, unlinking, the backups it keeps), for its owner. */
  whombatApi(device: string): WhombatHomeApi | null;
  /**
   * A Whombat's own calls for the move from Home Assistant (`ha.candidates`, `ha.handOver`), for its owner, only while
   * its session is open at session minor 125 or later; null otherwise, so an older Whombat is never asked them.
   */
  haApi(device: string): WhombatHomeApi | null;
  /** Home boxes showing letters on a Whombat's home network. */
  find(device: string): Promise<FoundHomeBox[]>;
  /** Join a Home box by its letters, through a Whombat. */
  join(input: HomeJoinInput): Promise<JoinThroughOutcome>;
  /** Use an owner's invite, through a Whombat that sees the Home box. */
  invite(input: HomeInviteInput): Promise<InviteThroughOutcome>;
  /** Use an owner's invite straight at the Home box's own address, naming a Whombat elsewhere as the new link. */
  inviteDirect(input: HomeInviteDirectInput): Promise<InviteThroughOutcome>;
  /** The owner read or switched the Home box's own Link: this browser keeps whether it's on and its address. */
  heardOwnLink(box: string, link: Pick<OwnLinkRead, 'on' | 'host'>): void;
  /** What the person reads out to the owner while their join waits. */
  joinCode(): Promise<string>;
  /** This browser joined a Home box (or stops listing it). */
  remember(box: OwnHomeBox): void;
  forget(box: string): void;
  /** Read the Whombats' links again (after adding or unlinking one). */
  refresh(): void;
  /** Open a Home box's pages, or a Whombat (a page in it). */
  open(box: string, path?: string): void;
  openWhombat(device: string, path?: string): void;
  /** The Whombat open now lends its session (it is the app's, not the pool's); returns the way to take it back. */
  lend(device: string, session: ApplianceSession): () => void;
}

export interface HomeBoxHubOptions {
  /** The person's Whombats now, with what each links for them (null while not known). */
  whombats: () => readonly (HomeBoxWhombat & { boxes: readonly LinkedBox[] | null })[];
  /** Told when `whombats()` changes. */
  subscribeWhombats: (listener: () => void) => () => void;
  /** The session the app holds to a Whombat now (besides one lent), or null. */
  session: (device: string) => ApplianceSession | null;
  identity: HomeIdentityStore;
  own?: OwnHomeBoxStore;
  open: (box: string, path?: string) => void;
  openWhombat: (device: string, path?: string) => void;
  /** Ask the Whombats for their links again. */
  refresh?: () => void;
  lang?: () => string | null | undefined;
  appVersion: string;
  /** What the browser calls itself to the others (“Firefox on a Mac”). */
  deviceName: () => string;
  /** Opens a WebSocket to a Home box's own address (`wss://<host>/<channel>`); the browser's own unless a test's. */
  ownAddressSocket?: (url: string) => WebSocketLike;
  now?: () => Date;
}

/** The hub over the app's Whombats: the pool's sessions, the one open now, and this browser's own list. */
/**
 * The Whombat a join through it names as the person's link: only one they own, whose key the app knows. Anyone else's
 * carries the join and is never named.
 */
export function joinLinkOf(whombat: HomeBoxWhombat): { key: PeerIdString; name: string } | null {
  return whombat.owner && whombat.key ? { key: whombat.key as PeerIdString, name: whombat.name } : null;
}

export function createHomeBoxHub(options: HomeBoxHubOptions): HomeBoxHub {
  const own = options.own ?? memoryOwnHomeBoxStore();
  const listeners = new Set<() => void>();
  const lent = new Map<string, ApplianceSession>();
  // Boxes a lent session answered, for the Whombat the pool doesn't ask (the one open now).
  const lentBoxes = new Map<string, readonly LinkedBox[] | null>();
  const lentSpeaks = new Set<string>();
  const connections = new Map<string, HomeConnection>();
  let cache: { whombats: readonly HomeBoxWhombat[]; entries: readonly HomeBoxEntry[] } | null = null;

  const changed = () => {
    cache = null;
    for (const l of [...listeners]) l();
  };
  const sessionOf = (device: string) => lent.get(device) ?? options.session(device);
  const lang = () => homeV2Lang(options.lang?.() ?? null);

  const read = () => {
    if (cache) return cache;
    const list = options.whombats();
    const links: WhombatLinks[] = list.map((w) => ({
      device: w.device,
      name: w.name,
      online: w.online,
      boxes: w.owner ? (lentBoxes.get(w.device) ?? w.boxes) : null,
    }));
    cache = {
      whombats: list.map(({ boxes: _, ...w }) => ({
        ...w,
        speaksHome: w.speaksHome || lentSpeaks.has(w.device),
      })),
      entries: homeBoxEntries({ whombats: links, own: own.list(), app: 'web' }),
    };
    return cache;
  };

  const asking = new Set<string>();
  const askLent = (device: string) => {
    const session = lent.get(device);
    const whombat = options.whombats().find((w) => w.device === device);
    if (!session || !whombat?.owner || asking.has(device)) return;
    const state = session.state();
    if (state.status !== 'open' || !whombatSpeaksHomeV2(state.info.protocol)) return;
    if (!lentSpeaks.has(device)) {
      lentSpeaks.add(device);
      changed();
    }
    asking.add(device);
    whombatHomeApi(session, options.lang)
      .call('boxes', {})
      .then(
        (out) => {
          if (lent.get(device) !== session) return;
          lentBoxes.set(device, out.boxes);
          changed();
        },
        () => {},
      )
      .finally(() => asking.delete(device));
  };

  options.subscribeWhombats(() => {
    changed();
    // Whether the person owns a Whombat may be learnt after it lent its session: ask it for its links then.
    for (const device of lent.keys()) if (!lentBoxes.has(device)) askLent(device);
  });
  own.subscribe(changed);

  const hub: HomeBoxHub = {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    entries: () => read().entries,
    whombats: () => read().whombats,
    whombatName: (device) => read().whombats.find((w) => w.device === device)?.name ?? null,
    connection(box) {
      const found = connections.get(box);
      if (found) return found;
      if (!read().entries.some((e) => e.box === box)) return null;
      const made = createHomeConnection({
        box: box as PeerIdString,
        reach: () => read().entries.find((e) => e.box === box)?.reach ?? [],
        // A Link Whombat's page opens it at its own address only, and so does a Home box's: no relay ticket here.
        openRoute: homeRouteOpener({
          whombat: sessionOf,
          lang: options.lang,
          ...(options.ownAddressSocket && { ownLink: { ownAddressSocket: options.ownAddressSocket } }),
        }),
        identity: () => options.identity.get(),
        appKind: 'browser',
        appVersion: options.appVersion,
        lang,
        ...(options.now && { now: options.now }),
      });
      connections.set(box, made);
      return made;
    },
    whombatApi(device) {
      const session = sessionOf(device);
      const whombat = read().whombats.find((w) => w.device === device);
      return session && whombat?.owner && whombat.speaksHome ? whombatHomeApi(session, options.lang) : null;
    },
    haApi(device) {
      const session = sessionOf(device);
      const whombat = read().whombats.find((w) => w.device === device);
      const state = session?.state();
      if (!session || !whombat?.owner || state?.status !== 'open') return null;
      return whombatSpeaksHaHandOver(state.info.protocol) ? whombatHomeApi(session, options.lang) : null;
    },
    async find(device) {
      const session = sessionOf(device);
      if (!session) return [];
      return findHomeBoxes(session, options.lang);
    },
    async join(input) {
      const session = sessionOf(input.device);
      const whombat = read().whombats.find((w) => w.device === input.device);
      if (!session || !whombat)
        return { ok: false, error: { code: 'unreachable', since: new Date().toISOString() } };
      return joinThroughWhombat({
        whombat: { session, link: joinLinkOf(whombat) },
        handle: input.handle,
        letters: input.letters,
        name: input.name,
        identity: await options.identity.get(),
        joiner: { kind: 'browser', device: options.deviceName() },
        ...(input.onWaiting && { onWaiting: input.onWaiting }),
        ...(input.signal && { signal: input.signal }),
        ...(options.lang && { lang: options.lang }),
      });
    },
    async invite(input) {
      const session = sessionOf(input.device);
      const whombat = read().whombats.find((w) => w.device === input.device);
      if (!session || !whombat)
        return { ok: false, error: { code: 'unreachable', since: new Date().toISOString() } };
      return inviteThroughWhombat({
        whombat: { session, link: joinLinkOf(whombat) },
        handle: input.handle,
        invite: input.invite,
        identity: await options.identity.get(),
        joiner: { kind: 'browser', device: options.deviceName() },
        ...(options.lang && { lang: options.lang }),
      });
    },
    async inviteDirect(input) {
      const host = ownLinkHostOf(input.invite.host);
      if (!host) return { ok: false, error: { code: 'unreachable', since: new Date().toISOString() } };
      const whombat = input.device ? read().whombats.find((w) => w.device === input.device) : undefined;
      const session = input.device ? sessionOf(input.device) : null;
      return inviteDirectly({
        transport: {
          ownLink: { host },
          ...(options.ownAddressSocket && { ownAddressSocket: options.ownAddressSocket }),
        },
        // A Whombat elsewhere (the office) becomes the person's link over the Home box's own Link, when they own it.
        whombat: whombat && session ? { session, link: joinLinkOf(whombat) } : null,
        invite: input.invite,
        identity: await options.identity.get(),
        joiner: { kind: 'browser', device: options.deviceName() },
        ...(options.lang && { lang: options.lang }),
      });
    },
    heardOwnLink(box, link) {
      const entry = read().entries.find((e) => e.box === box);
      if (!entry) return;
      const next = ownHomeBoxWithLink(
        own.list().find((b) => b.box === box),
        entry,
        link,
        options.now?.() ?? new Date(),
      );
      if (next) own.put(next);
    },
    async joinCode() {
      return joinCodeOf(await options.identity.get());
    },
    remember: (box) => own.put(box),
    forget(box) {
      own.remove(box);
      connections.get(box)?.close();
      connections.delete(box);
      changed();
    },
    refresh() {
      for (const device of lent.keys()) askLent(device);
      options.refresh?.();
    },
    open: (box, path) => options.open(box, path),
    openWhombat: (device, path) => options.openWhombat(device, path),
    lend(device, session) {
      lent.set(device, session);
      lentBoxes.delete(device);
      lentSpeaks.delete(device);
      changed();
      let wasOpen = session.state().status === 'open';
      if (wasOpen) askLent(device);
      // Re-read links when the session opens or reconnects so stale lent box lists never linger.
      const stop = session.onState?.(() => {
        const open = session.state().status === 'open';
        if (open && (!wasOpen || !lentBoxes.has(device))) {
          lentBoxes.delete(device);
          changed();
          askLent(device);
        }
        wasOpen = open;
      });
      return () => {
        if (lent.get(device) !== session) return;
        lent.delete(device);
        lentBoxes.delete(device);
        lentSpeaks.delete(device);
        stop?.();
        changed();
      };
    },
  };
  return hub;
}
