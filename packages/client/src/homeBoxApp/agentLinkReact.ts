/**
 * The assistant a person uses for a home, for the web's and the phone's screens alike: what was found, what the person
 * chose, and the actions (pick, connect, skip, switch off, pick each time, rights). Headless: no screen, no words of
 * its own beyond the catalog.
 *
 * It reads the person's Whombats over the sessions the app holds while it is mounted, and opens none: `look` asks the
 * app to open its sessions with the person's own Whombats (only on the person's tap), and `connect` lets this device in
 * at the one Whombat the person tapped, with a passkey touch the app makes (web only: the Home phone app never holds a
 * session with a Whombat, so it shows Connect as a hand-off to the website).
 */
import type { PersonalPasskeyList } from '@whombat/protocol/session';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { HaWhombatSource } from '../homeBox/v2/whombat';
import { clientTree } from '../i18n/catalog';
import { HOME_AGENT_LINK_WORDS } from '../i18n/messages/homeAgentLink';
import type { ApplianceSummary } from '../managed/control';
import { PasskeyCancelled } from '../managed/passkeys';
import type { PersonalSignInScope } from '../managed/personal-passkey-scope';
import type { PersonalSignIn } from '../managed/personal-passkeys';
import type { ApplianceSession } from '../session/types';
import {
  checkHomeAgent,
  type HomeAgentCandidate,
  type HomeAgentCheckFor,
  type HomeAgentConnectOutcome,
  type HomeAgentDiscovery,
  type HomeAgentResolved,
  homeAgentConnectOutcome,
  homeAgentConnectScope,
  homeAgentDiscovery,
  resolveHomeAgent,
} from './agentDiscovery';
import {
  HOME_AGENT_FIRST_RIGHTS,
  type HomeAgentLink,
  type HomeAgentLinkKey,
  type HomeAgentLinkStore,
  type HomeAgentRight,
  type HomeAgentRights,
  withHomeAgentRight,
} from './agentLink';

export const homeAgentLinkWords = (locale?: string | null) => clientTree(locale, HOME_AGENT_LINK_WORDS);

/** Why the last action didn't go through: the screen shows `w.problem[problem]`. */
export type HomeAgentProblem =
  | 'changed'
  | 'offline'
  | 'refused'
  | 'failed'
  | 'not_listed'
  | 'unexpected'
  | 'not_owner'
  | 'unsupported';

export interface HomeAgentLinkProps {
  /** The home and the person in it; null until Home's session says who (nothing is read or written then). */
  who: HomeAgentLinkKey | null;
  store: HomeAgentLinkStore;
  /** The person's Whombats with the app's session to each, read again on every `subscribe` change. */
  sources: () => readonly HaWhombatSource[];
  subscribe: (listener: () => void) => () => void;
  /** Whether the app knows the person's Whombats yet. */
  known?: () => boolean;
  /** The account's directory, read once while mounted, where the app has it. */
  directory?: () => Promise<readonly ApplianceSummary[]>;
  /** The signed passkey list this device keeps. */
  passkey?: () => PersonalPasskeyList | null;
  /** The Home boxes this device keeps: never offered as an assistant. */
  homes?: () => readonly string[];
  /** Opens the app's sessions with the person's own Whombats for a while. Called only by `look`. */
  hold?: () => void;
  /**
   * Lets this device in at the one Whombat of `scope.only` with the person's passkey (the web's sign-in with that scope).
   * Left out where the app can't (the Home phone app): Connect is then the website's.
   */
  connect?: (scope: PersonalSignInScope, candidate: HomeAgentCandidate) => Promise<PersonalSignIn>;
  /** This device was let in at the picked Whombat: the app opens its session with it (on the web, the page again). */
  onConnected?: (outcome: Extract<HomeAgentConnectOutcome, { kind: 'connected' }>) => void;
  locale?: string | null;
}

export interface HomeAgentLinkView {
  w: ReturnType<typeof homeAgentLinkWords>;
  /** The person's choice for this home; null until `who` is known. */
  link: HomeAgentLink | null;
  discovery: HomeAgentDiscovery;
  /** The choice against what was found; null until `who` is known. */
  resolved: HomeAgentResolved | null;
  busy: boolean;
  problem: HomeAgentProblem | null;
  /** Ask the app to open its sessions with the person's own Whombats (the person's tap on Look again or setup). */
  look(): void;
  /** Pick a `ready` Whombat, read once more first. True when it was kept. */
  choose(id: string): Promise<boolean>;
  /** Whether `connect` can let this device in at this candidate here. */
  canConnect(candidate: HomeAgentCandidate): boolean;
  /** Let this device in at a `closed` Whombat the person tapped, then pick it once it reads `ready`. */
  connect(id: string): Promise<void>;
  /** Skip for now: Ask lets the person pick each time, and setup isn't offered again. */
  skip(): void;
  /** No assistant for this home: no Ask until the person chooses again. */
  off(): void;
  /** Forget the choice: Ask lets the person pick each time. */
  manual(): void;
  setRight(right: HomeAgentRight, on: boolean): void;
}

const sessionIds = new WeakMap<ApplianceSession, number>();
let nextSession = 0;
function sessionId(session: ApplianceSession | null): number | null {
  if (!session) return null;
  let id = sessionIds.get(session);
  if (id === undefined) {
    id = ++nextSession;
    sessionIds.set(session, id);
  }
  return id;
}

const now = () => new Date().toISOString();

export function useHomeAgentLink(props: HomeAgentLinkProps): HomeAgentLinkView {
  const { who, store, locale } = props;
  const w = homeAgentLinkWords(locale);
  const current = useRef(props);
  current.current = props;
  const whoKey = who ? JSON.stringify([who.home, who.person]) : null;

  // The sources, by what tells them apart, so a new array of the same Whombats reads as no change.
  const stamp = () =>
    JSON.stringify([
      current.current.known?.() ?? true,
      current.current
        .sources()
        .map((s) => [
          s.device,
          s.name,
          s.owner,
          !!s.connecting,
          sessionId(s.session),
          s.session?.state().status ?? null,
        ]),
    ]);
  const sourcesStamp = useSyncExternalStore(props.subscribe, stamp, stamp);
  const linkStamp = useSyncExternalStore(
    store.subscribe,
    () => (who ? JSON.stringify(store.get(who)) : 'null'),
    () => (who ? JSON.stringify(store.get(who)) : 'null'),
  );
  const link = useMemo(() => JSON.parse(linkStamp) as HomeAgentLink | null, [linkStamp]);

  const [directory, setDirectory] = useState<readonly ApplianceSummary[] | null>(null);
  useEffect(() => {
    const read = current.current.directory;
    if (!read) return;
    let live = true;
    read().then(
      (list) => {
        if (live) setDirectory(list);
      },
      () => {
        if (live) setDirectory(null);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const [checks, setChecks] = useState<ReadonlyMap<string, HomeAgentCheckFor>>(new Map());
  const asking = useRef(new Map<string, ApplianceSession>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Each Whombat the person owns whose session is open is read once per session, while this is mounted.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the stamp stands for the sources
  useEffect(() => {
    const sources = current.current.sources();
    // A read counts only while its session stays open: one that closed is read again when it opens.
    const stale = [...checks].filter(([device, c]) => {
      const s = sources.find((x) => x.device === device);
      return s?.session !== c.session || c.session.state().status !== 'open';
    });
    if (stale.length > 0) {
      setChecks((had) => {
        const next = new Map(had);
        for (const [device, c] of stale) if (next.get(device) === c) next.delete(device);
        return next;
      });
      return;
    }
    for (const source of sources) {
      const session = source.session;
      if (!session || !source.owner || source.connecting || session.state().status !== 'open') continue;
      if (checks.get(source.device)?.session === session || asking.current.get(source.device) === session)
        continue;
      asking.current.set(source.device, session);
      void checkHomeAgent(source).then((check) => {
        if (asking.current.get(source.device) === session) asking.current.delete(source.device);
        if (!mounted.current) return;
        setChecks((had) => new Map(had).set(source.device, { session, check }));
      });
    }
  }, [sourcesStamp, checks]);

  const passkey = props.passkey?.() ?? null;
  const homes = props.homes?.();
  const homesStamp = JSON.stringify(homes ?? []);
  const passkeyStamp = passkey ? `${passkey.record.credentialId}:${passkey.record.revision}` : '';
  // biome-ignore lint/correctness/useExhaustiveDependencies: the stamps stand for the sources, list and homes
  const discovery = useMemo(
    () =>
      homeAgentDiscovery({
        sources: current.current.sources(),
        known: current.current.known?.() ?? true,
        directory,
        passkey: current.current.passkey?.() ?? null,
        homes: current.current.homes?.() ?? [],
        checks,
      }),
    [sourcesStamp, directory, passkeyStamp, homesStamp, checks],
  );
  const resolved = useMemo(() => (link ? resolveHomeAgent(link, discovery) : null), [link, discovery]);

  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<HomeAgentProblem | null>(null);
  const lock = useRef(false);
  const whoRef = useRef(whoKey);
  whoRef.current = whoKey;

  const put = useCallback(
    (next: Parameters<HomeAgentLinkStore['put']>[1]) => {
      if (!who) return;
      store.put(who, next);
    },
    [who, store],
  );

  const choose = useCallback(
    async (id: string): Promise<boolean> => {
      if (!who || lock.current) return false;
      const candidate = discovery.candidates.find((c) => c.id === id);
      const source = current.current.sources().find((s) => s.device === candidate?.device);
      if (candidate?.availability !== 'ready' || !candidate.pin || !source) {
        setProblem('changed');
        return false;
      }
      lock.current = true;
      setBusy(true);
      setProblem(null);
      const asked = whoRef.current;
      try {
        // Read once more right before keeping it: what the person tapped must still be the same Whombat and assistant.
        const fresh = await checkHomeAgent(source);
        if (!mounted.current || whoRef.current !== asked) return false;
        if (fresh.kind !== 'ready') {
          setProblem(fresh.kind === 'unreachable' ? 'offline' : fresh.kind);
          return false;
        }
        const p = fresh.pin;
        const was = candidate.pin;
        if (
          p.device !== was.device ||
          p.appliance !== was.appliance ||
          p.account !== was.account ||
          p.assistant !== was.assistant
        ) {
          setProblem('changed');
          return false;
        }
        const before = store.get(who);
        // The rights stay with the same Whombat; another one doesn't inherit setting things.
        const rights: HomeAgentRights =
          before.kind === 'chosen'
            ? before.pin.appliance === p.appliance && before.pin.account === p.account
              ? before.rights
              : withHomeAgentRight(before.rights, 'control', false)
            : HOME_AGENT_FIRST_RIGHTS;
        store.put(who, { kind: 'chosen', pin: p, rights, at: now() });
        setChecks((had) =>
          new Map(had).set(source.device, { session: fresh.destination.session, check: fresh }),
        );
        return true;
      } finally {
        lock.current = false;
        if (mounted.current) setBusy(false);
      }
    },
    [who, store, discovery],
  );

  const canConnect = useCallback(
    (candidate: HomeAgentCandidate) =>
      !!current.current.connect &&
      !!homeAgentConnectScope(candidate, current.current.passkey?.(), current.current.homes?.()),
    [],
  );

  // The Whombat connected on the person's tap, picked as soon as it reads `ready`.
  const [pending, setPending] = useState<string | null>(null);
  const connect = useCallback(
    async (id: string) => {
      if (!who || lock.current) return;
      const candidate = discovery.candidates.find((c) => c.id === id);
      const port = current.current.connect;
      const scope = candidate
        ? homeAgentConnectScope(candidate, current.current.passkey?.(), current.current.homes?.())
        : null;
      if (!candidate?.appliance || !scope || !port) {
        setProblem('not_listed');
        return;
      }
      lock.current = true;
      setBusy(true);
      setProblem(null);
      try {
        let result: PersonalSignIn;
        try {
          result = await port(scope, candidate);
        } catch (error) {
          if (mounted.current && !(error instanceof PasskeyCancelled)) setProblem('failed');
          return;
        }
        const outcome = homeAgentConnectOutcome(result, candidate.appliance);
        if (!mounted.current) return;
        if (outcome.kind !== 'connected') {
          setProblem(outcome.kind);
          return;
        }
        setPending(candidate.appliance);
        current.current.onConnected?.(outcome);
      } finally {
        lock.current = false;
        if (mounted.current) setBusy(false);
      }
    },
    [who, discovery],
  );
  useEffect(() => {
    if (!pending) return;
    const c = discovery.candidates.find((x) => x.appliance === pending);
    if (!c) return;
    if (c.availability === 'ready') {
      setPending(null);
      void choose(c.id);
    } else if (c.availability === 'not_owner' || c.availability === 'unsupported') {
      setPending(null);
      setProblem(c.availability);
    }
  }, [pending, discovery, choose]);
  // Another home or person: nothing pending carries over.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a change of who clears it
  useEffect(() => {
    setPending(null);
    setProblem(null);
  }, [whoKey]);

  return {
    w,
    link,
    discovery,
    resolved,
    busy,
    problem,
    look: () => current.current.hold?.(),
    choose,
    canConnect,
    connect,
    skip: () => put({ kind: 'skipped', at: now() }),
    off: () => {
      setPending(null);
      put({ kind: 'off', at: now() });
    },
    manual: () => {
      setPending(null);
      if (who) store.forget(who);
    },
    setRight(right, on) {
      if (!who) return;
      const was = store.get(who);
      if (was.kind !== 'chosen') return;
      store.put(who, { ...was, rights: withHomeAgentRight(was.rights, right, on), at: now() });
    },
  };
}
