/**
 * The person's Home boxes on this phone (docs/decisions/home.md): each once, by its key, from the person's own sources
 * only. The open Whombat answers `boxes` over its own session (its owner's app asks; an older Whombat has none); with All
 * Whombats on, the pool says what each other Whombat of the person's links; and the phone adds the Home boxes it joined
 * itself. Nobody else's Whombats are ever asked. In the demo world the demo's Whombat links the made-up Home box. A Home
 * box's own pages opened over a Whombat, or over Your Whombats, are given the Whombats that place holds
 * (`HomeWhombatsContext`), so a Whombat stays the last way in there too.
 */
import { useQuery } from '@tanstack/react-query';
import {
  type HomeBoxEntry,
  homeBoxEntries,
  whombatHomeApi,
  whombatSpeaksHomeV2,
} from '@whombat/client/home-box/v2';
import { useSessionProtocol } from '@whombat/client/react';
import type { ApplianceSession } from '@whombat/client/session';
import { createContext, useCallback, useContext, useMemo, useRef, useSyncExternalStore } from 'react';
import { useAllSnapshots, useAllWhombats } from '../all/host';
import { useBurrowName } from '../data/BurrowProvider';
import { useIsOwner } from '../data/role';
import { useI18n } from '../i18n';
import { useManaged } from '../managed/context';
import { useHomeDevice } from './device';
import type { LinkedHomeBox } from './here';

/** One of the person's Whombats as Whombat Home sees it from this phone. */
export interface HomeWhombat {
  device: string;
  name: string;
  /** The phone's session to it now; null when it holds none (All Whombats off, or the demo). */
  session: ApplianceSession | null;
  /** The Whombat's key as this phone's session with it shows it: what a join names as the person's link. */
  peerId: string | null;
  /** The person owns it: only then does it say which Home boxes it links, and only then may it link one. */
  owner: boolean;
  /** It speaks Home API 2. */
  speaks: boolean;
  online: boolean;
  boxes: readonly LinkedHomeBox[] | null;
}

export interface HomeBoxes {
  entries: HomeBoxEntry[];
  whombats: HomeWhombat[];
  /** The Whombat the phone has open; null in a test without one. */
  current: string | null;
  sessionOf(device: string): ApplianceSession | null;
  nameOf(device: string): string | null;
  /** The Home box as the first of the person's Whombats that links it says it; null when none does. */
  linkedOf(box: string): LinkedHomeBox | null;
  /** Ask the open Whombat again (after a join or an unlink). */
  refresh(): void;
}

/**
 * The person's Whombats as the place that opened a Home box's own pages holds them (the open Whombat and All Whombats'
 * pool, or Your Whombats' connections): what each links, and its session while it has one.
 */
export type HomeWhombatsSource = Pick<HomeBoxes, 'whombats' | 'current' | 'sessionOf' | 'refresh'>;

/** Given around a Home box's own pages: their Whombats come from there instead of a Whombat's own reads. */
export const HomeWhombatsContext = createContext<HomeWhombatsSource | null>(null);

const EMPTY_OWN: readonly never[] = [];

/** The query key of the open Whombat's `boxes` answer, by its device. */
export function homeBoxesKey(device: string | null): readonly unknown[] {
  return ['homeBoxApp', 'boxes', device];
}

export function useHomeBoxes(): HomeBoxes {
  const given = useContext(HomeWhombatsContext);
  const homeDevice = useHomeDevice();
  const managed = useManaged();
  const all = useAllWhombats();
  const pool = useAllSnapshots();
  const protocol = useSessionProtocol();
  const owner = useIsOwner();
  const burrowName = useBurrowName();
  const { rawLocale } = useI18n();
  const locale = useRef(rawLocale);
  locale.current = rawLocale;

  const ownStore = homeDevice?.own ?? null;
  const own = useSyncExternalStore(
    useCallback((listener: () => void) => ownStore?.subscribe(listener) ?? (() => {}), [ownStore]),
    () => ownStore?.list() ?? EMPTY_OWN,
    () => ownStore?.list() ?? EMPTY_OWN,
  );

  const demo = !managed ? (homeDevice?.demo ?? null) : null;
  const session = managed?.session ?? null;
  const current = managed?.applianceId ?? demo?.whombat.device ?? null;
  const speaks = demo !== null || whombatSpeaksHomeV2(protocol);
  const boxes = useQuery({
    queryKey: homeBoxesKey(current),
    queryFn: async () => {
      if (demo) return [demo.app.linked()];
      if (!session) return null;
      return (await whombatHomeApi(session, () => locale.current).call('boxes', {})).boxes;
    },
    enabled: !given && owner && speaks && (demo !== null || session !== null),
    staleTime: 15_000,
    retry: false,
  });

  const here: HomeWhombat | null = current
    ? {
        device: current,
        name: managed?.applianceName?.trim() || burrowName || demo?.whombat.name || current,
        session,
        peerId: managed?.appliancePeerId ?? null,
        owner,
        speaks,
        online: true,
        boxes: owner && speaks ? (boxes.data ?? null) : null,
      }
    : null;

  const others: HomeWhombat[] = (given ? [] : pool)
    .filter((p) => p.device !== current)
    .map((p) => ({
      device: p.device,
      name: p.name,
      session: null,
      peerId: p.appliance?.peerId ?? null,
      owner: p.viewerRole === 'owner',
      // The pool asks only a Whombat at Home API 2, and only for its owner: an answer says both.
      speaks: p.homeBoxes != null,
      online: p.status === 'open',
      boxes: p.viewerRole === 'owner' ? (p.homeBoxes ?? null) : null,
    }));
  const whombats = given ? given.whombats : here ? [here, ...others] : others;
  const linksKey = whombats
    .map((w) => `${w.device}:${w.online}:${(w.boxes ?? []).map((b) => `${b.box}/${b.state}`).join('+')}`)
    .join(',');

  // `linksKey` stands for what the Whombats link now: the entries are made again only when that changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key covers `whombats`
  const entries = useMemo(
    () =>
      homeBoxEntries({
        whombats: whombats.map((w) => ({ device: w.device, name: w.name, online: w.online, boxes: w.boxes })),
        own,
        app: 'phone',
      }),
    [linksKey, own],
  );

  const refetch = boxes.refetch;
  if (given)
    return {
      entries,
      whombats,
      current: given.current,
      sessionOf: given.sessionOf,
      nameOf: (device) => whombats.find((w) => w.device === device)?.name ?? null,
      linkedOf: (box) => linkedIn(whombats, box),
      refresh: given.refresh,
    };
  return {
    entries,
    whombats,
    current,
    sessionOf: (device) => (device === current ? session : (all?.scopeOf(device)?.session ?? null)),
    nameOf: (device) => whombats.find((w) => w.device === device)?.name ?? null,
    linkedOf: (box) => linkedIn(whombats, box),
    refresh: () => void refetch(),
  };
}

/** The Home box as the first of these Whombats that links it says it; null when none does. */
function linkedIn(whombats: readonly HomeWhombat[], box: string): LinkedHomeBox | null {
  for (const w of whombats) {
    const linked = w.boxes?.find((b) => b.box === box);
    if (linked) return linked;
  }
  return null;
}
