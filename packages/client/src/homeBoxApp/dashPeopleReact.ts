/**
 * People on a personal dashboard. One visible card owns its answers, its timer and its unfinished calls.
 * Check-ins never enter the query or mutation cache. Home sends no event about a check-in, so ask again
 * while visible and forget it at its deadline, even when the next answer hasn't arrived.
 */
import { useQueryClient } from '@tanstack/react-query';
import {
  type AppSensorShared,
  HOME_PLACES_MINOR,
  HOME_PRESENCE_LIVE_MINOR,
  HOME_PRESENCE_LOCATION_MINOR,
  PRESENCE_LIVE_TTL_MS,
  type PresenceLiveLocation,
  type PresenceLiveOutput,
  type PresenceLocationInput,
  type PresenceOutput,
  type PresencePlacesInput,
  type PresencePlacesOutput,
} from '@whombat/home-api/v2';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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

interface LiveRead extends PresenceLiveOutput {
  startedAt: number;
  boxMs: number;
}

function liveNow(read: LiveRead) {
  return read.boxMs + Math.max(0, elapsedNow() - read.startedAt);
}

function liveRead(out: PresenceLiveOutput, startedAt: number, previous: LiveRead | null): LiveRead {
  const boxMs = Math.max(Date.parse(out.now), previous ? previous.boxMs + startedAt - previous.startedAt : 0);
  return { ...out, startedAt, boxMs };
}

export interface DashPeople {
  places?: PresencePlacesOutput | null;
  changePlaces?(input: PresencePlacesInput): Promise<boolean>;
  setPhoto?(jpeg: string | null): Promise<boolean>;
  liveSupported?: boolean;
  liveError?: boolean;
  live?: { locations: (PresenceLiveLocation & { ageMinutes: number })[]; recipients: string[] } | null;
  setLiveRecipients?(recipients: string[]): Promise<boolean>;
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
  places: PresencePlacesOutput | null;
  portraits: ReadonlyMap<string, string>;
  liveRead: LiveRead | null;
  liveSupported: boolean;
  liveError: boolean;
  presence: PresenceOutput | null;
  /** While consent is being checked, keep the ordinary rows for display only. */
  displayOnly: PresenceOutput | null;
  phones: readonly AppSensorShared[];
  read: DashPeopleRead | null;
}

const POLL_MS = 30_000;
const empty = {
  places: null,
  portraits: new Map<string, string>(),
  liveRead: null,
  liveSupported: false,
  liveError: false,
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

/** Your portrait belongs to your profile even when you aren't in the sharing roster.
 * Read it directly, without loading anyone's location or keeping photos in the query cache. */
export function useHomePortrait(place: DashPeoplePlace | null) {
  const person = place?.person;
  const supported =
    place?.connected &&
    place.session &&
    person &&
    place.version?.major === 2 &&
    place.version.minor >= HOME_PLACES_MINOR;
  const binding = useBinding(supported ? place.app : null, place?.box, place?.session);
  const [state, set] = useState<{
    binding: Binding;
    photo: string | undefined;
    pending: boolean;
    failure: boolean;
  } | null>(null);
  const writing = useRef<Binding | null>(null);
  useEffect(() => {
    if (!binding || !person) return;
    let active = true;
    void binding.app.call('presence.photo', { action: 'read', person }).then(
      ({ jpeg }) => {
        if (active && binding.current())
          set({
            binding,
            photo: jpeg ? 'data:image/jpeg;base64,' + jpeg : undefined,
            pending: false,
            failure: false,
          });
      },
      (error) => {
        if (active && binding.current() && homeAppError(error)?.code !== 'unknown_call')
          set({ binding, photo: undefined, pending: false, failure: true });
      },
    );
    return () => {
      active = false;
    };
  }, [binding, person]);
  if (!binding || state?.binding !== binding || !binding.current()) return null;
  return {
    photo: state.photo,
    pending: state.pending,
    failure: state.failure,
    async setPhoto(jpeg: string | null) {
      if (!binding.current() || writing.current === binding) return false;
      writing.current = binding;
      set({ ...state, pending: true, failure: false });
      try {
        const saved = await binding.app.call('presence.photo', { action: 'set', jpeg });
        if (!binding.current()) return false;
        set({
          ...state,
          photo: saved.jpeg ? 'data:image/jpeg;base64,' + saved.jpeg : undefined,
          pending: false,
          failure: false,
        });
        return true;
      } catch {
        if (binding.current()) set({ ...state, pending: false, failure: true });
        return false;
      } finally {
        if (writing.current === binding) writing.current = null;
      }
    },
  };
}

function clock(read: DashPeopleRead | null): number {
  return dashPeopleNow(read, elapsedNow(), Date.now());
}

type Change =
  | { action: 'share'; recipients: string[] }
  | { action: 'sharing'; sharing: boolean }
  | Exclude<PresenceLocationInput, { action: 'read' }>;

function peopleCard(
  binding: Binding | null,
  person: string | null,
  older: boolean,
  sensors: boolean,
  locations: boolean,
  liveAllowed: boolean,
  placesAllowed: boolean,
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
    let liveWait = POLL_MS;
    if (state.liveRead) {
      const { presence, liveRead: live } = state;
      if (!presence || !person || !state.liveSupported) state.liveRead = null;
      else {
        const ms = liveNow(live);
        const eligible = (id: string) =>
          presence.sharing && dashPeopleAudience([id], presence.people, person);
        const locations = live.locations.filter((row) => {
          const left = Date.parse(row.at) + PRESENCE_LIVE_TTL_MS - ms;
          if (left <= 0 || (row.person !== person && !eligible(row.person))) return false;
          liveWait = Math.min(liveWait, left);
          return true;
        });
        state.liveRead = {
          ...live,
          locations,
          recipients: locations.some((row) => row.person === person) ? live.recipients.filter(eligible) : [],
        };
      }
    }
    const wait = Math.min(liveWait, nextPoll - elapsedNow(), expiry === null ? POLL_MS : expiry - now);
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

  async function readLive(app: HomeAppApi, at: number) {
    try {
      const startedAt = elapsedNow();
      const out = await app.call('presence.live', { action: 'read' });
      if (fresh(at)) show({ liveRead: liveRead(out, startedAt, state.liveRead), liveError: false });
    } catch (error) {
      if (!fresh(at)) return;
      if (homeAppError(error)?.code === 'unknown_call') liveAllowed = false;
      show({ liveRead: null, liveError: liveAllowed, liveSupported: liveAllowed });
    }
  }

  async function readPlaces(app: HomeAppApi, at: number) {
    try {
      const places = await app.call('presence.places', { action: 'read' });
      if (!fresh(at)) return;
      const portraits = new Map<string, string>();
      for (const row of places.people) {
        const cached = row.photo && state.portraits.get(row.photo);
        if (cached && row.photo) portraits.set(row.photo, cached);
      }
      show({ places, portraits });
      for (const row of places.people) {
        if (!row.photo || portraits.has(row.photo)) continue;
        if (!fresh(at)) return;
        try {
          const { jpeg } = await app.call('presence.photo', { action: 'read', person: row.person });
          if (!fresh(at)) return;
          if (jpeg) {
            portraits.set(row.photo, 'data:image/jpeg;base64,' + jpeg);
            show({ portraits: new Map(portraits) });
          }
        } catch {
          /* A missing portrait falls back to initials. */
        }
      }
    } catch {
      if (fresh(at)) show({ places: null, portraits: new Map() });
    }
  }

  async function updatePlaces(input: PresencePlacesInput | { action: 'photo'; jpeg: string | null }) {
    if (!binding || !current() || !placesAllowed || !state.presence?.places || state.pending) return false;
    ++revision;
    show({ pending: true, failure: null });
    try {
      if (input.action === 'photo')
        await binding.app.call('presence.photo', { action: 'set', jpeg: input.jpeg });
      else {
        const places = await binding.app.call('presence.places', input);
        if (current() && state.presence?.places) show({ places });
      }
      if (!current()) return false;
      show({ pending: false });
      void refresh();
      return true;
    } catch (error) {
      if (current()) {
        const code = homeAppError(error)?.code;
        show({
          pending: false,
          failure: code === 'not_allowed' || code === 'invalid_input' ? code : 'failed',
          ...(code === 'not_allowed' && { places: null }),
        });
        void refresh();
      }
      return false;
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
    const liveSupported = liveAllowed && presence.liveLocation === true;
    const emptyList = presence.people.length === 0;
    show({
      presence,
      displayOnly: null,
      ...(!presence.places && { places: null, portraits: new Map() }),
      locationSupported,
      liveSupported,
      ...(!liveSupported && { liveRead: null, liveError: false }),
      status: emptyList ? 'empty' : 'ready',
      ...(!allowed && { read: null, locationError: false }),
      ...(emptyList && { phones: [], sensorError: false }),
    });
    if (placesAllowed && presence.places) void readPlaces(app, at);
    if (sensors && !emptyList) void readSensors(app, at);
    if (allowed) void readLocations(app, at);
    if (liveSupported) void readLive(app, at);
  }

  async function change(input: Change | null): Promise<boolean> {
    if (!binding || !current() || !person || !state.presence || state.pending) return false;
    if (!input) {
      show({ failure: 'invalid_input' });
      return false;
    }
    if (
      input.action === 'share'
        ? !state.liveSupported ||
          (input.recipients.length > 0 &&
            (!state.liveRead?.locations.some((row) => row.person === person) ||
              !state.presence.sharing ||
              !dashPeopleAudience(input.recipients, state.presence.people, person)))
        : input.action !== 'sharing' &&
          (!state.locationSupported ||
            !state.presence.sharing ||
            !dashPeopleAudience(
              input.action === 'set' ? input.recipients : [],
              state.presence.people,
              person,
            ))
    ) {
      show({ failure: 'not_allowed' });
      return false;
    }

    // A previous read cannot overwrite this answer. Clearing and opting out hide the old check-in at once.
    const at = ++revision;
    show({
      pending: true,
      failure: null,
      ...(input.action === 'sharing' && { liveRead: null }),
      ...((input.action === 'clear' || input.action === 'sharing') && { read: null }),
    });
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
      if (input.action === 'share') {
        const out = await binding.app.call('presence.live', input);
        if (!acceptReply()) return false;
        show({ liveRead: liveRead(out, startedAt, state.liveRead), pending: false, liveError: false });
        return true;
      }
      const out = await binding.app.call('presence.location', input);
      if (!acceptReply()) return false;
      show({ read: dashPeopleRead(out, startedAt, state.read), pending: false, locationError: false });
      return true;
    } catch (error) {
      if (!acceptReply()) return false;
      const code = homeAppError(error)?.code;
      if (code === 'unknown_call') {
        if (input.action === 'share') liveAllowed = false;
        else if (input.action !== 'sharing') locations = false;
      }
      show({
        read: null,
        liveRead: null,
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
      else
        show({
          displayOnly,
          presence: null,
          read: null,
          phones: [],
          places: state.places ? { ...state.places, people: [], visits: [] } : null,
        });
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
      changePlaces: (input: PresencePlacesInput) => updatePlaces(input),
      setPhoto: (jpeg: string | null) => updatePlaces({ action: 'photo', jpeg }),
      setLiveRecipients: (recipients: string[]) => change({ action: 'share', recipients }),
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
  allowLive = true,
): DashPeople {
  const qc = useQueryClient();
  const app = place ? (place.connected && place.session ? place.app : null) : (fallbackApp ?? null);
  const binding = useBinding(foreground ? app : null, place?.box, place?.session);
  const person = binding ? (place?.person ?? null) : null;
  const version = place?.version;
  const older = !!place && !homePresenceSpoken(version);
  const sensors = !!person && homeAppSensorsSpoken(version);
  const locations = !!person && version?.major === 2 && version.minor >= HOME_PRESENCE_LOCATION_MINOR;
  const liveAllowed =
    allowLive && !!person && version?.major === 2 && version.minor >= HOME_PRESENCE_LIVE_MINOR;
  const placesAllowed = !!person && version?.major === 2 && version.minor >= HOME_PLACES_MINOR;
  const card = useMemo(
    () =>
      peopleCard(binding, person, older, sensors, locations, liveAllowed, placesAllowed, () => {
        void qc.invalidateQueries({ queryKey: homeAppQueryKey('presence') });
      }),
    [binding, person, older, sensors, locations, liveAllowed, placesAllowed, qc],
  );
  const {
    presence: confirmed,
    displayOnly,
    phones,
    read,
    liveRead: live,
    portraits,
    ...state
  } = useSyncExternalStore(card.subscribe, card.snapshot, card.snapshot);
  const presence = confirmed ?? displayOnly;
  return {
    ...state,
    ...card.actions,
    live: live
      ? {
          recipients: live.recipients,
          locations: live.locations.map((row) => ({
            ...row,
            ageMinutes: Math.max(0, Math.floor((liveNow(live) - Date.parse(row.at)) / 60_000)),
          })),
        }
      : null,
    person,
    pending: state.pending || displayOnly !== null,
    sharing: presence?.sharing ?? false,
    rows: presence
      ? dashPeopleRows(presence, person, phones, read, clock(read), o).map((row) => {
          const info = state.places?.people.find((p) => p.person === row.person);
          if (!info) return row;
          const place = state.places?.places.find((p) => p.id === info.place);
          return {
            ...row,
            ...(info.photo && { photo: portraits.get(info.photo) }),
            ...(place && { place, placeSince: info.since }),
            device: info.device,
            placeUpdated: info.updated,
          };
        })
      : [],
  };
}
