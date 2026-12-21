/**
 * People on a personal dashboard. One visible card owns its answers, its timer and its unfinished calls.
 * Check-ins never enter the query or mutation cache. Home sends no event about a check-in, so ask again
 * while visible and forget it at its deadline, even when the next answer hasn't arrived.
 */
import { useQueryClient } from '@tanstack/react-query';
import {
  type AppSensorShared,
  HOME_PRESENCE_LOCATION_MINOR,
  type PresenceLocationInput,
  type PresenceOutput,
} from '@whombat/home-api/v2';
import { useMemo, useRef, useSyncExternalStore } from 'react';
import { elapsedNow } from '../homeBox/elapsed';
import type { HomeViewOptions } from '../homeBox/when';
import { type HomeAppApi, homeAppError } from './api';
import { homeAppSensorsSpoken } from './appSensors';
import type { DashOutdoorPlace } from './dashOutdoor';
import {
  type DashPeopleDraft,
  type DashPeopleRead,
  type DashPeopleRow,
  dashPeopleAudience,
  dashPeopleCurrent,
  dashPeopleExpiry,
  dashPeopleNow,
  dashPeopleRead,
  dashPeopleRows,
  dashPeopleSetInput,
} from './dashPeople';
import { homePresenceSpoken } from './modes';
import { homeAppQueryKey } from './reactBase';

export type DashPeoplePlace = DashOutdoorPlace;

export interface DashPeople {
  status: 'loading' | 'ready' | 'empty' | 'error' | 'offline' | 'older';
  rows: DashPeopleRow[];
  person: string | null;
  sharing: boolean;
  locationSupported: boolean;
  locationError: boolean;
  sensorError: boolean;
  pending: boolean;
  failure: 'not_allowed' | 'invalid_input' | 'failed' | null;
  refresh(): void;
  setSharing(sharing: boolean): Promise<boolean>;
  setLocation(draft: DashPeopleDraft): Promise<boolean>;
  clearLocation(): Promise<boolean>;
}

interface Snapshot
  extends Pick<
    DashPeople,
    'status' | 'locationSupported' | 'locationError' | 'sensorError' | 'pending' | 'failure'
  > {
  presence: PresenceOutput | null;
  /** While consent is being checked, keep the ordinary rows for display only. */
  displayOnly: PresenceOutput | null;
  phones: readonly AppSensorShared[];
  read: DashPeopleRead | null;
}

const POLL_MS = 30_000;
const empty = {
  presence: null,
  displayOnly: null,
  phones: [],
  read: null,
  sensorError: false,
  locationError: false,
  locationSupported: false,
} as const;

interface Binding {
  app: HomeAppApi;
  box?: string;
  session?: string | null;
  current: () => boolean;
}

/** One connection can open a fresh sealed session for the very same person and route. */
function useBinding(app: HomeAppApi | null, box?: string, session?: string | null): Binding | null {
  const bound = useRef<Binding | null>(null);
  if (
    !app ||
    app !== bound.current?.app ||
    box !== bound.current.box ||
    session !== bound.current.session ||
    !bound.current.current()
  ) {
    const current = app?.reviewSession ? app.reviewSession() : () => true;
    bound.current = app && current ? { app, box, session, current } : null;
  }
  return bound.current;
}

function clock(read: DashPeopleRead | null): number {
  return dashPeopleNow(read, elapsedNow(), Date.now());
}

type Change = { action: 'sharing'; sharing: boolean } | Exclude<PresenceLocationInput, { action: 'read' }>;

function peopleCard(
  binding: Binding | null,
  person: string | null,
  older: boolean,
  sensors: boolean,
  locations: boolean,
  sharingChanged: () => void,
) {
  const initial: Snapshot = {
    ...empty,
    status: !binding ? 'offline' : older ? 'older' : 'loading',
    pending: false,
    failure: null,
  };
  let state = initial;
  let notify: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let nextPoll = 0;
  let revision = 0;
  function current() {
    if (!notify) return false;
    if (binding?.current()) return true;
    clearTimeout(timer);
    state = { ...initial, status: 'offline' };
    notify();
    return false;
  }
  const fresh = (at: number) => at === revision && current();

  function show(next: Partial<Snapshot>) {
    state = { ...state, ...next };
    const now = clock(state.read);
    state.read = dashPeopleCurrent(state.read, state.presence, person, now);
    const expiry = dashPeopleExpiry(state.read, state.phones, now);
    const wait = Math.min(nextPoll - elapsedNow(), expiry === null ? POLL_MS : expiry - now);
    clearTimeout(timer);
    if (state.status !== 'older') timer = setTimeout(refresh, Math.max(1, Math.ceil(wait)));
    notify?.();
  }

  async function readSensors(app: HomeAppApi, at: number) {
    try {
      const out = await app.call('app.sensors', { action: 'household' });
      if (!fresh(at)) return;
      if (out.status === 'household') show({ phones: out.phones, sensorError: false });
      else show({ phones: [], sensorError: true });
    } catch (error) {
      if (!fresh(at)) return;
      if (homeAppError(error)?.code === 'unknown_call') sensors = false;
      show({ phones: [], sensorError: sensors });
    }
  }

  async function readLocations(app: HomeAppApi, at: number) {
    try {
      const startedAt = elapsedNow();
      const out = await app.call('presence.location', { action: 'read' });
      if (fresh(at)) show({ read: dashPeopleRead(out, startedAt, state.read), locationError: false });
    } catch (error) {
      if (!fresh(at)) return;
      if (homeAppError(error)?.code === 'unknown_call') locations = false;
      show({ read: null, locationError: locations, locationSupported: locations });
    }
  }

  async function refresh() {
    if (!binding || !current() || state.status === 'older') return;
    nextPoll = elapsedNow() + POLL_MS;
    // Drop expired data before the first await. A slow read cannot extend a sharing.
    show({});
    if (state.pending) return;
    const at = ++revision;
    const { app } = binding;
    let presence: PresenceOutput;
    try {
      presence = await app.call('presence', {});
    } catch (error) {
      if (fresh(at))
        show({ ...empty, status: homeAppError(error)?.code === 'unknown_call' ? 'older' : 'error' });
      return;
    }
    if (!fresh(at)) return;
    // Some boxes at the same minor predate check-ins. Ask only when this box explicitly offers them.
    const locationSupported = locations && presence.location === true;
    const allowed = locationSupported && presence.sharing && presence.people.some((p) => p.person === person);
    const emptyList = presence.people.length === 0;
    show({
      presence,
      displayOnly: null,
      locationSupported,
      status: emptyList ? 'empty' : 'ready',
      ...(!allowed && { read: null, locationError: false }),
      ...(emptyList && { phones: [], sensorError: false }),
    });
    if (sensors && !emptyList) void readSensors(app, at);
    if (allowed) void readLocations(app, at);
  }

  async function change(input: Change | null): Promise<boolean> {
    if (!binding || !current() || !person || !state.presence || state.pending) return false;
    if (!input) {
      show({ failure: 'invalid_input' });
      return false;
    }
    if (
      input.action !== 'sharing' &&
      (!state.locationSupported ||
        !state.presence.sharing ||
        !dashPeopleAudience(input.action === 'set' ? input.recipients : [], state.presence.people, person))
    ) {
      show({ failure: 'not_allowed' });
      return false;
    }

    // A previous read cannot overwrite this answer. Clearing and opting out hide the old check-in at once.
    const at = ++revision;
    show({ pending: true, failure: null, ...(input.action !== 'set' && { read: null }) });
    function acceptReply() {
      if (!current()) return false;
      if (at === revision) return true;
      // A live change overtook this write. Check consent again without accepting the reply or closing the draft.
      show({ pending: false });
      void refresh();
      return false;
    }
    try {
      if (input.action === 'sharing') {
        await binding.app.call('presence.share.set', { sharing: input.sharing });
        if (!current()) return false;
        sharingChanged();
        show({ ...empty, status: 'loading', pending: false });
        void refresh();
        return true;
      }
      const startedAt = elapsedNow();
      const out = await binding.app.call('presence.location', input);
      if (!acceptReply()) return false;
      show({ read: dashPeopleRead(out, startedAt, state.read), pending: false, locationError: false });
      return true;
    } catch (error) {
      if (!acceptReply()) return false;
      const code = homeAppError(error)?.code;
      if (input.action !== 'sharing' && code === 'unknown_call') locations = false;
      show({
        read: null,
        locationSupported: state.locationSupported && locations,
        pending: false,
        failure: code === 'not_allowed' || code === 'invalid_input' ? code : 'failed',
      });
      // Read back what actually happened. Never send the change again.
      void refresh();
      return false;
    }
  }

  function subscribe(listener: () => void) {
    if (!binding || older) return () => {};
    notify = listener;
    const off = binding.app.onLive?.((event) => {
      if (!current()) return;
      const what = event.type === 'message' && event.message.kind === 'changed' ? event.message.what : [];
      const reset = event.type === 'read_again' || what.includes('people') || what.includes('you');
      if (!reset && !what.includes('presence')) return;
      // An arrival and an opt-out send the same message. The old rows must never authorize another call.
      ++revision;
      const displayOnly = state.presence ?? state.displayOnly;
      if (reset || !displayOnly) show({ ...empty, status: 'loading' });
      else show({ displayOnly, presence: null, read: null, phones: [] });
      void refresh();
    });
    void refresh();
    return () => {
      ++revision;
      notify = null;
      clearTimeout(timer);
      off?.();
      state = initial;
    };
  }

  return {
    subscribe,
    snapshot: () => state,
    actions: {
      refresh: () => void refresh(),
      setSharing: (sharing: boolean) => change({ action: 'sharing', sharing }),
      setLocation: (draft: DashPeopleDraft) => change(dashPeopleSetInput(draft)),
      clearLocation: () => change({ action: 'clear' }),
    },
  };
}

/**
 * Pass false for a hidden, preview or shared surface. The app alone (no place) can read ordinary
 * presence for a dashboard without an open Home context. It has no personal reads or actions.
 */
export function useDashPeople(
  place: DashPeoplePlace | null,
  o: HomeViewOptions,
  foreground: boolean,
  fallbackApp?: HomeAppApi | null,
): DashPeople {
  const qc = useQueryClient();
  const app = place ? (place.connected && place.session ? place.app : null) : (fallbackApp ?? null);
  const binding = useBinding(foreground ? app : null, place?.box, place?.session);
  const person = binding ? (place?.person ?? null) : null;
  const version = place?.version;
  const older = !!place && !homePresenceSpoken(version);
  const sensors = !!person && homeAppSensorsSpoken(version);
  const locations = !!person && version?.major === 2 && version.minor >= HOME_PRESENCE_LOCATION_MINOR;
  const card = useMemo(
    () =>
      peopleCard(binding, person, older, sensors, locations, () => {
        void qc.invalidateQueries({ queryKey: homeAppQueryKey('presence') });
      }),
    [binding, person, older, sensors, locations, qc],
  );
  const {
    presence: confirmed,
    displayOnly,
    phones,
    read,
    ...state
  } = useSyncExternalStore(card.subscribe, card.snapshot, card.snapshot);
  const presence = confirmed ?? displayOnly;
  return {
    ...state,
    ...card.actions,
    person,
    pending: state.pending || displayOnly !== null,
    sharing: presence?.sharing ?? false,
    rows: presence ? dashPeopleRows(presence, person, phones, read, clock(read), o) : [],
  };
}
