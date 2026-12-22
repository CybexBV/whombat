/**
 * The assistant a person uses for a home, for the web's and the phone's screens alike: what was found, what the person
 * chose, and the actions (pick, connect, skip, switch off, pick each time, rights). Headless: no screen, no words of
 * its own beyond the catalog.
 *
 * It reads the person's Whombats over the sessions the app holds while it is mounted, and opens none: `look` asks the
 * app to open its sessions with the person's own Whombats (only on the person's tap) and reads the account's list
 * again, and `connect` lets this device in at the one Whombat the person tapped, with a passkey touch the app makes.
 *
 * Given the person's `connection` to the Home box, an owner's or admin's choice on a Home box at Home API 2.47 or newer
 * is the Home box's (`agentChoice.ts`): every action writes it there at the revision the person saw, and a choice
 * changed on another device shows here at once. While the Home box's word isn't known the choice reads as not known
 * (`link` null, `sync` `waiting`), never as this device's own.
 */
import type { PersonalSignInList } from '@whombat/control-contracts';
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
  type HomeAgentChoiceConnection,
  type HomeAgentChoiceRecord,
  type HomeAgentChoiceView,
  type HomeAgentChoiceWrite,
  type HomeAgentNeed,
  type HomeAgentTarget,
  type HomeAgentVerdict,
  homeAgentCheck,
  homeAgentChoicesFor,
  homeAgentChoiceToCarry,
  sameHomeAgent,
} from './agentChoice';
import {
  checkHomeAgent,
  type HomeAgentCandidate,
  type HomeAgentCheckFor,
  type HomeAgentConnectOutcome,
  type HomeAgentDiscovery,
  type HomeAgentResolved,
  homeAgentConnectOutcome,
  homeAgentConnectScopeFor,
  homeAgentDiscovery,
  resolveHomeAgent,
} from './agentDiscovery';
import {
  HOME_AGENT_FIRST_RIGHTS,
  type HomeAgentLink,
  type HomeAgentLinkKey,
  type HomeAgentLinkStore,
  type HomeAgentPin,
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

/**
 * Where the choice shown is kept: this device (`device`), the Home box (`home`), or not known yet (`waiting`: the Home
 * box keeps it and hasn't answered, or no session says yet; `link` is null and nothing is allowed).
 */
export type HomeAgentSync = 'device' | 'home' | 'waiting';

export interface HomeAgentLinkProps {
  /** The home and the person in it; null until Home's session says who (nothing is read or written then). */
  who: HomeAgentLinkKey | null;
  /** This device's own choices: all of them without `connection`, else where the Home box doesn't keep them. */
  store: HomeAgentLinkStore;
  /**
   * The app's connection to this home's Home box (`HomeConnection`). From Home API 2.47 it keeps an owner's or admin's
   * choice, so it follows them between their apps; a member's, or anyone's on an older Home box, stays `store`'s. Left
   * out, `store` keeps every choice, as before.
   */
  connection?: HomeAgentChoiceConnection | null;
  /**
   * The person's Whombats with the app's session to each, read again on every `subscribe` change: also those the app is
   * let in at that are away or a member's (`HaWhombatSource.enrolled`), so they never read as ones to connect.
   */
  sources: () => readonly HaWhombatSource[];
  subscribe: (listener: () => void) => () => void;
  /** Whether the app knows the person's Whombats yet. */
  known?: () => boolean;
  /**
   * The account's list of Whombats, where the app has one: read when mounted and again on `look`. A read that fails
   * shows as `discovery.directory` `failed`, never as an account without Whombats.
   */
  directory?: () => Promise<readonly ApplianceSummary[]>;
  /** The signed passkey list this device keeps. */
  passkey?: () => PersonalSignInList | null;
  /** The Home boxes this device keeps: never offered as an assistant. */
  homes?: () => readonly string[];
  /** Opens the app's sessions with the person's own Whombats for a while. Called only by `look`. */
  hold?: () => void;
  /**
   * Lets this device in at the one Whombat of `scope.only` with the person's passkey (the web's sign-in with that scope).
   * Offered for a Whombat the kept
   * signed passkey list names, or, where this device keeps none, one the account's list names
   * (`homeAgentConnectScopeFor`); called only on the person's tap.
   */
  connect?: (scope: PersonalSignInScope, candidate: HomeAgentCandidate) => Promise<PersonalSignIn>;
  /** A one-use connection. Verify ownership and the private Chat, then close it before returning the pin. */
  connectForPick?: (
    scope: PersonalSignInScope,
    candidate: HomeAgentCandidate,
    signal: AbortSignal,
  ) => Promise<{ kind: 'ready'; pin: HomeAgentPin } | { kind: HomeAgentProblem }>;
  /** This device was let in at the picked Whombat: the app opens its session with it (on the web, the page again). */
  onConnected?: (outcome: Extract<HomeAgentConnectOutcome, { kind: 'connected' }>) => void;
  /**
   * Whether a Whombat connected on the person's tap is picked here once it reads `ready` (default true), unless the
   * choice changed since the tap. False connects only: `onConnected` is told, and nothing is picked for the person.
   */
  pickAfterConnect?: boolean;
  locale?: string | null;
}

export interface HomeAgentLinkView {
  w: ReturnType<typeof homeAgentLinkWords>;
  /** The person's choice for this home; null until `who` is known, and while the Home box's word isn't. */
  link: HomeAgentLink | null;
  /** Where `link` is kept. */
  sync: HomeAgentSync;
  discovery: HomeAgentDiscovery;
  /** The choice against what was found; null until `who` is known, and while the Home box's word isn't. */
  resolved: HomeAgentResolved | null;
  busy: boolean;
  problem: HomeAgentProblem | null;
  /**
   * Ask the app to open its sessions with the person's own Whombats and read the account's list again (the person's tap
   * on Look again or setup).
   */
  look(): void;
  /** Pick a `ready` Whombat, read once more first. True when it was kept. */
  choose(id: string): Promise<boolean>;
  /** Whether `connect` can let this device in at this candidate here. */
  canConnect(candidate: HomeAgentCandidate): boolean;
  /**
   * Let this device in at a `closed` Whombat the person tapped, then pick it once it reads `ready` (unless
   * `pickAfterConnect` is false, or the choice changed since the tap).
   */
  connect(id: string): Promise<void>;
  /** Skip for now: Ask lets the person pick each time, and setup isn't offered again. */
  skip(): void;
  /** No assistant for this home: no Ask until the person chooses again. */
  off(): void;
  /** Forget the choice: Ask lets the person pick each time. */
  manual(): void;
  setRight(right: HomeAgentRight, on: boolean): void;
  /**
   * Reads the choice again where it is kept, right before Home shares with the assistant, shows its suggestion for
   * review, or applies one the person confirmed (`homeAgentCheck`). Pass the first check's `revision` as `since`.
   */
  check(target: HomeAgentTarget, need: HomeAgentNeed, since?: string | null): Promise<HomeAgentVerdict>;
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
const noSubscribe = () => () => {};
const UNKNOWN: HomeAgentChoiceView = { where: 'unknown' };

/**
 * The choice as the person saw it when they tapped: a pick writes only while it is still that, so a choice changed
 * meanwhile (here, in another tab or on another device) is never written over. On the Home box its revision; on the
 * device the choice it keeps, as kept.
 */
type Seen = { sync: 'home'; revision: string | null } | { sync: 'device'; link: string };

/** A Whombat connected on the person's tap, picked for the same person once it reads `ready`. */
interface Pending {
  who: string;
  appliance: string;
  seen: Seen;
}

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
          !!s.member,
          s.peer ?? null,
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
  const localLink = useMemo(() => JSON.parse(linkStamp) as HomeAgentLink | null, [linkStamp]);

  // The Home box's word, where it keeps the choice.
  const choices = useMemo(
    () => (props.connection ? homeAgentChoicesFor(props.connection) : null),
    [props.connection],
  );
  const viewStamp = () =>
    JSON.stringify(choices && who ? (choices.box === who.home ? choices.view(who.person) : UNKNOWN) : null);
  const choiceStamp = useSyncExternalStore(choices ? choices.subscribe : noSubscribe, viewStamp, viewStamp);
  const choiceView = useMemo(() => JSON.parse(choiceStamp) as HomeAgentChoiceView | null, [choiceStamp]);
  const sync: HomeAgentSync = !choices
    ? 'device'
    : choiceView?.where === 'device'
      ? 'device'
      : choiceView?.where === 'home' && choiceView.record
        ? 'home'
        : 'waiting';
  // Until Home saves the first choice, keep showing the device's limits, even if the write fails.
  // A deliberate switch to manual on Home has a revision, so it always supersedes the old limits.
  const record = useMemo<HomeAgentChoiceRecord | null>(() => {
    const held = choiceView?.where === 'home' ? choiceView.record : null;
    if (held?.revision !== null || !localLink) return held;
    const pending = homeAgentChoiceToCarry(localLink);
    return pending ? { link: pending, revision: null } : held;
  }, [choiceView, localLink]);
  const fresh = choiceView?.where === 'home' && choiceView.fresh;
  const link: HomeAgentLink | null = !who
    ? null
    : sync === 'device'
      ? localLink
      : sync === 'home'
        ? (record?.link ?? null)
        : null;
  const syncRef = useRef(sync);
  syncRef.current = sync;
  const recordRef = useRef(record);
  recordRef.current = record;

  // The account's list: `reading` until its first answer; a read again on `look` keeps what was there until it answers.
  const [directory, setDirectory] = useState<readonly ApplianceSummary[] | 'reading' | 'failed' | null>(() =>
    props.directory ? 'reading' : null,
  );
  const [directoryRun, setDirectoryRun] = useState(0);
  const directoryRef = useRef(directory);
  directoryRef.current = directory;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the person's Look again reads the list again
  useEffect(() => {
    const read = current.current.directory;
    if (!read) return;
    let live = true;
    read().then(
      (list) => {
        if (live) setDirectory(list);
      },
      () => {
        if (live) setDirectory('failed');
      },
    );
    return () => {
      live = false;
    };
  }, [directoryRun]);

  const [checks, setChecks] = useState<ReadonlyMap<string, HomeAgentCheckFor>>(new Map());
  const asking = useRef(new Map<string, ApplianceSession>());
  const mounted = useRef(true);
  const connecting = useRef<AbortController | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      connecting.current?.abort();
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
      if (
        !session ||
        !source.owner ||
        source.member ||
        source.connecting ||
        session.state().status !== 'open'
      )
        continue;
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
  // Names can change without a new revision of the signed record.
  const passkeyStamp = passkey
    ? JSON.stringify([
        passkey.record.credentialId,
        passkey.record.userHandle,
        passkey.record.revision,
        passkey.homeBoxes,
        passkey.names,
      ])
    : '';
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

  // The Home box's word read again for this person when they come into view, unless it is the open session's already.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new person or Home box reads again
  useEffect(() => {
    if (!choices || !who || choices.box !== who.home) return;
    const view = choices.view(who.person);
    if (view.where === 'home' && !view.fresh) choices.refresh(who.person);
  }, [choices, whoKey]);

  // The first time the Home box keeps the person's choice, a Whombat they chose or switching it off on this device
  // goes there, so it doesn't read as nothing chosen on their other devices. Written only over nothing written yet.
  const carried = useRef(new Set<string>());
  // biome-ignore lint/correctness/useExhaustiveDependencies: the record and its freshness stand for the Home box's word
  useEffect(() => {
    if (!choices || !who || sync !== 'home' || !fresh || record?.revision !== null) return;
    const key = `${choices.box}\n${who.person}`;
    if (carried.current.has(key)) return;
    const carry = homeAgentChoiceToCarry(store.get(who));
    if (!carry) return;
    carried.current.add(key);
    void choices.write(who.person, carry, null).then((r) => {
      if (r.kind !== 'saved' && r.kind !== 'stale') carried.current.delete(key);
    });
  }, [choices, whoKey, sync, fresh, record]);

  /** What a write to the Home box did, as the screen's problem; true when it holds the choice now. */
  const settle = useCallback((result: HomeAgentChoiceWrite): boolean => {
    switch (result.kind) {
      case 'saved':
        return true;
      case 'stale':
      case 'device':
        setProblem('changed');
        return false;
      case 'offline':
        setProblem('offline');
        return false;
      case 'refused':
        setProblem(result.error.code === 'not_allowed' ? 'refused' : 'failed');
        return false;
      case 'unfit':
        setProblem('unexpected');
        return false;
    }
  }, []);

  /**
   * One change of the choice from what the person sees now: on the device, as before; on the Home box, written at the
   * revision shown, one at a time. Nothing changes while the Home box's word isn't known.
   */
  const change = useCallback(
    (make: (was: HomeAgentLink) => HomeAgentLink | null) => {
      if (!who) return;
      const mode = syncRef.current;
      if (mode === 'device') {
        const next = make(store.get(who));
        if (!next) return;
        if (next.kind === 'unset') store.forget(who);
        else store.put(who, next);
        return;
      }
      const seen = recordRef.current;
      if (mode === 'waiting' || !seen || !choices) {
        setProblem('offline');
        return;
      }
      if (lock.current) return;
      const next = make(seen.link);
      if (!next) return;
      lock.current = true;
      setBusy(true);
      setProblem(null);
      const asked = whoRef.current;
      void choices
        .write(who.person, next, seen.revision)
        .then((result) => {
          if (mounted.current && whoRef.current === asked) settle(result);
        })
        .finally(() => {
          lock.current = false;
          if (mounted.current) setBusy(false);
        });
    },
    [who, store, choices, settle],
  );

  /** The choice as shown now, where it is kept; null while the Home box's word isn't known. */
  const seenNow = useCallback((): Seen | null => {
    if (!who) return null;
    const mode = syncRef.current;
    if (mode === 'device') return { sync: 'device', link: JSON.stringify(store.get(who)) };
    const shown = recordRef.current;
    return mode === 'home' && shown ? { sync: 'home', revision: shown.revision } : null;
  }, [who, store]);
  /** Whether the choice is still what the person saw. */
  const stillSeen = useCallback(
    (seen: Seen): boolean => {
      if (!who || syncRef.current !== seen.sync) return false;
      if (seen.sync === 'device') return JSON.stringify(store.get(who)) === seen.link;
      const shown = recordRef.current;
      return !!shown && shown.revision === seen.revision;
    },
    [who, store],
  );

  // Every picker writes against the choice and person from the tap, with the same rights rules.
  const savePick = useCallback(
    async (p: HomeAgentPin, saw: Seen, asked: string | null) => {
      if (!who || !mounted.current || whoRef.current !== asked) return false;
      // Neither where the choice is kept nor the choice itself may change under the person's tap (here, in another tab
      // or on another device) while the Whombat was read again.
      if (!stillSeen(saw)) {
        setProblem('changed');
        return false;
      }
      const shown = recordRef.current;
      const before = saw.sync === 'home' && shown ? shown.link : store.get(who);
      // The rights stay with the same Whombat, account and assistant; another one doesn't inherit setting things.
      const rights: HomeAgentRights =
        before.kind === 'chosen'
          ? sameHomeAgent(before.pin, p)
            ? before.rights
            : withHomeAgentRight(before.rights, 'control', false)
          : HOME_AGENT_FIRST_RIGHTS;
      const next: HomeAgentLink = { kind: 'chosen', pin: p, rights, at: now() };
      if (saw.sync === 'device') store.put(who, next);
      else {
        if (!choices || !shown) return false;
        const result = await choices.write(who.person, next, shown.revision);
        if (!mounted.current || whoRef.current !== asked || !settle(result)) return false;
      }
      return true;
    },
    [who, store, choices, settle, stillSeen],
  );

  /** Pick a `ready` Whombat over the choice the person saw (`seen`, else the one shown now), never over a newer one. */
  const pick = useCallback(
    async (id: string, seen?: Seen): Promise<boolean> => {
      if (!who || lock.current) return false;
      const mode = syncRef.current;
      if (mode === 'waiting') {
        setProblem('offline');
        return false;
      }
      const saw = seen ?? seenNow();
      if (!saw || !stillSeen(saw)) {
        setProblem('changed');
        return false;
      }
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
        if (p.device !== was.device || !sameHomeAgent(p, was)) {
          setProblem('changed');
          return false;
        }
        if (!(await savePick(p, saw, asked))) return false;
        setChecks((had) =>
          new Map(had).set(source.device, { session: fresh.destination.session, check: fresh }),
        );
        return true;
      } finally {
        lock.current = false;
        if (mounted.current) setBusy(false);
      }
    },
    [who, discovery, savePick, seenNow, stillSeen],
  );

  // The Whombat connected on the person's tap, picked for that same person as soon as it reads `ready`.
  const [pending, setPending] = useState<Pending | null>(null);
  // The person's own pick is newer than any connect still waiting to be picked.
  const choose = useCallback(
    (id: string) => {
      setPending(null);
      return pick(id);
    },
    [pick],
  );

  /** The touch's scope for `candidate`: the kept passkey list's word, else the account's list (opens nothing). */
  const scopeFor = useCallback(
    (candidate: HomeAgentCandidate) =>
      homeAgentConnectScopeFor(candidate, {
        passkey: current.current.passkey?.() ?? null,
        directory: directoryRef.current,
        homes: current.current.homes?.() ?? [],
      }),
    [],
  );
  const canConnect = useCallback(
    (candidate: HomeAgentCandidate) =>
      !!(current.current.connectForPick ?? current.current.connect) && !!scopeFor(candidate),
    [scopeFor],
  );

  const connect = useCallback(
    async (id: string) => {
      if (!who || lock.current) return;
      const candidate = discovery.candidates.find((c) => c.id === id);
      const port = current.current.connect;
      const once = current.current.connectForPick;
      const scope = candidate ? scopeFor(candidate) : null;
      if (!candidate?.appliance || !scope || (!once && !port)) {
        setProblem('not_listed');
        return;
      }
      const mode = syncRef.current;
      if (mode === 'waiting') {
        setProblem('offline');
        return;
      }
      const asked = whoRef.current;
      const seen = seenNow();
      if (!seen) {
        setProblem('offline');
        return;
      }
      lock.current = true;
      setBusy(true);
      setProblem(null);
      try {
        let result: PersonalSignIn;
        try {
          if (once) {
            const controller = new AbortController();
            connecting.current = controller;
            const checked = await once(scope, candidate, controller.signal);
            if (!mounted.current || whoRef.current !== asked || controller.signal.aborted) return;
            if (checked.kind !== 'ready') {
              setProblem(checked.kind);
              return;
            }
            if (
              checked.pin.appliance !== candidate.appliance ||
              checked.pin.device !== (candidate.device ?? candidate.appliance) ||
              current.current.homes?.().includes(checked.pin.appliance)
            ) {
              setProblem('unexpected');
              return;
            }
            await savePick(checked.pin, seen, asked);
            return;
          }
          if (!port) return;
          result = await port(scope, candidate);
        } catch (error) {
          if (mounted.current && whoRef.current === asked && !(error instanceof PasskeyCancelled))
            setProblem('failed');
          return;
        }
        // Only the touch's own signed list counts now, and never a home this device keeps.
        const outcome = homeAgentConnectOutcome(result, candidate.appliance, current.current.homes?.() ?? []);
        // Another home or person now: nothing of this tap is picked for them.
        if (!mounted.current || whoRef.current !== asked || !asked) return;
        if (outcome.kind !== 'connected') {
          setProblem(outcome.kind);
          return;
        }
        if (current.current.pickAfterConnect !== false)
          setPending({ who: asked, appliance: candidate.appliance, seen });
        current.current.onConnected?.(outcome);
      } finally {
        connecting.current = null;
        lock.current = false;
        if (mounted.current) setBusy(false);
      }
    },
    [who, discovery, scopeFor, seenNow, savePick],
  );
  useEffect(() => {
    if (!pending) return;
    if (pending.who !== whoRef.current) {
      setPending(null);
      return;
    }
    // While the Home box's word is away for a moment, it waits; where the choice is kept changing drops it.
    if (sync === 'waiting') return;
    // Where it is kept or the choice itself changed since the tap: nothing is written over it.
    if (!stillSeen(pending.seen)) {
      setPending(null);
      setProblem('changed');
      return;
    }
    const c = discovery.candidates.find((x) => x.appliance === pending.appliance);
    if (!c) return;
    if (c.availability === 'ready') {
      setPending(null);
      void pick(c.id, pending.seen);
    } else if (c.availability === 'not_owner' || c.availability === 'unsupported') {
      setPending(null);
      setProblem(c.availability);
    }
  }, [pending, discovery, pick, sync, stillSeen]);
  // Another home or person: nothing pending carries over.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a change of who clears it
  useEffect(() => {
    setPending(null);
    setProblem(null);
    return () => connecting.current?.abort();
  }, [whoKey]);

  const check = useCallback(
    (target: HomeAgentTarget, need: HomeAgentNeed, since?: string | null): Promise<HomeAgentVerdict> =>
      who
        ? homeAgentCheck({ key: who, local: store, choices, target, need, since })
        : Promise.resolve({ ok: false, why: 'unknown' }),
    [who, store, choices],
  );

  return {
    w,
    link,
    sync,
    discovery,
    resolved,
    busy,
    problem,
    look: () => {
      current.current.hold?.();
      if (current.current.directory) setDirectoryRun((n) => n + 1);
    },
    choose,
    canConnect,
    connect,
    skip: () => {
      setPending(null);
      change(() => ({ kind: 'skipped', at: now() }));
    },
    off: () => {
      setPending(null);
      change(() => ({ kind: 'off', at: now() }));
    },
    manual: () => {
      setPending(null);
      change(() => ({ kind: 'unset' }));
    },
    setRight(right, on) {
      change((was) =>
        was.kind === 'chosen'
          ? { ...was, rights: withHomeAgentRight(was.rights, right, on), at: now() }
          : null,
      );
    },
    check,
  };
}
