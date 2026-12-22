/**
 * The home's buttons in React, for the web and the phone (Home API 2.54): every button for the automation editor and a
 * button's page, a search that listens while someone pushes one, a button's name, what goes off with a room, and the
 * button a new automation starts with. Only owners and admins ask for any of it, and only of a Home box that speaks it.
 */
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HomeCallInput } from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  HOME_BUTTON_FIND_START,
  type HomeButtonFind,
  type HomeButtonRow,
  type HomePressForm,
  homeButtonFindAnswered,
  homeButtonFindHeard,
  homeButtonOtherRules,
  homeButtonsSpoken,
  homeStartsShareAPush,
} from '../homeBox/buttons';
import type { HomeWhenForm } from '../homeBox/ruleForm';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import type { HomeConnection } from './connection';
import { homeAppQueryKey } from './reactBase';

type ButtonWhenForm = Extract<HomeWhenForm, { on: 'button' }>;

/** The most pages read: a home with more buttons than this has a list nobody picks from. */
const PAGES = 20;

const retryReadOnce = (failures: number, error: unknown) =>
  !(error instanceof HomeBoxV2Error) && failures < 1;
const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/**
 * Every button of the home, all pages read. Null while they are read, when they can't be, and for a person or a Home
 * box that has none of this.
 */
export function useHomeButtons(app: HomeAppApi | null, minor: number | null | undefined, may: boolean) {
  return useQuery({
    queryKey: homeAppQueryKey('buttons', { every: true }),
    queryFn: async (): Promise<HomeButtonRow[]> => {
      if (!app) throw unreachable();
      const rows: HomeButtonRow[] = [];
      let after: string | undefined;
      for (let page = 0; page < PAGES; page++) {
        const out = await app.call('buttons', after ? { after } : {});
        rows.push(...out.buttons);
        if (!out.next) break;
        after = out.next;
      }
      return rows;
    },
    enabled: app !== null && may && homeButtonsSpoken(minor),
    retry: retryReadOnce,
    staleTime: 60_000,
  });
}

/**
 * Listens while someone pushes a button: starts when `open`, hears each push live, reads again after the connection came
 * back, and stops when it closes. `again` starts a new search. The Home box stops by itself after a minute; so does this,
 * by the same moment, also when no word of it comes.
 */
export function useHomeButtonFind(
  app: HomeAppApi | null,
  connection: Pick<HomeConnection, 'onLive'> | null,
  open: boolean,
) {
  const [state, setState] = useState<HomeButtonFind>(HOME_BUTTON_FIND_START);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!app || !open) return;
    // A new round is a new search, never the last one's list.
    void round;
    let gone = false;
    let find: string | null = null;
    // Pushes can be told before the answer that names the search.
    let early: { find: string; heard: Parameters<typeof homeButtonFindHeard>[2] }[] = [];
    setState(HOME_BUTTON_FIND_START);
    const read = () => {
      if (!find) return;
      void app.call('buttons.find', { action: 'read', find }).then(
        (out) => !gone && setState((s) => homeButtonFindAnswered(s, out)),
        // The search is gone with its session: what was heard stays, and the person can listen again.
        (error) => {
          if (!gone && error instanceof HomeBoxV2Error && error.error.code !== 'unreachable')
            setState((s) => ({ ...s, phase: 'ended', until: null }));
        },
      );
    };
    const off = connection?.onLive((event) => {
      if (event.type === 'read_again') return read();
      const message = event.message;
      if (message.kind !== 'button_heard') return;
      if (find) setState((s) => homeButtonFindHeard(s, message.find, message.heard));
      else early.push({ find: message.find, heard: message.heard });
    });
    const stop = (id: string) => void app.call('buttons.find', { action: 'stop', find: id }).catch(() => {});
    app.call('buttons.find', { action: 'start' }).then(
      (out) => {
        if (gone) return stop(out.find);
        find = out.find;
        setState(() =>
          early.reduce(
            (s, e) => homeButtonFindHeard(s, e.find, e.heard),
            homeButtonFindAnswered(HOME_BUTTON_FIND_START, out),
          ),
        );
        early = [];
      },
      () => !gone && setState({ ...HOME_BUTTON_FIND_START, phase: 'failed' }),
    );
    return () => {
      gone = true;
      off?.();
      if (find) stop(find);
    };
  }, [app, connection, open, round]);
  const { phase, until } = state;
  useEffect(() => {
    if (phase !== 'listening' || !until) return;
    // The Home box's clock may run ahead of this one: never wait longer than a minute and a little.
    const left = Math.min(65_000, Math.max(0, Date.parse(until) - Date.now()));
    const timer = setTimeout(() => setState((s) => ({ ...s, phase: 'ended', until: null })), left);
    return () => clearTimeout(timer);
  }, [phase, until]);
  return { ...state, again: useCallback(() => setRound((n) => n + 1), []) };
}

/**
 * Whether one push of this start gives two runs, because `press` comes with a short or long push too: `both` when
 * another automation starts on the other, `twice` when this one does.
 */
export function useHomeButtonClash(
  app: HomeAppApi | null,
  at: {
    row: HomeButtonRow | null;
    when: Pick<ButtonWhenForm, 'button' | 'press'>;
    /** Every start of this automation, and the automation itself (null for a new one). */
    starts: readonly HomeWhenForm[];
    rule: string | null;
  },
): 'both' | 'twice' | null {
  const others = homeButtonOtherRules(at.row, at.when.press, at.rule);
  const reads = useQueries({
    queries: others.map((rule) => ({
      queryKey: homeAppQueryKey('rule', { rule }),
      queryFn: () => (app as HomeAppApi).call('rule', { rule }),
      enabled: app !== null,
      retry: retryReadOnce,
    })),
  });
  if (homeStartsShareAPush(at.when, at.starts)) return 'twice';
  return reads.some(
    ({ data }) => data?.body.kind === 'steps' && homeStartsShareAPush(at.when, data.body.when),
  )
    ? 'both'
    : null;
}

/** Names a button, or one scene number of a key; every list and automation that says it reads again. */
export function useHomeButtonName(app: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: HomeCallInput<'buttons.name'>) => {
      if (!app) throw unreachable();
      return app.call('buttons.name', input);
    },
    onSuccess: () => {
      for (const call of ['buttons', 'rules', 'rule'] as const)
        void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
    },
  });
}

/** What goes off with a room, and changing it for one light or device. A refusal leaves the old choice. */
export function useHomeRoomOff(app: HomeAppApi | null, room: string | null, enabled = true) {
  const qc = useQueryClient();
  const keyOf = (id: string | null) => homeAppQueryKey('rooms.off', { action: 'read', room: id });
  const read = useQuery({
    queryKey: keyOf(room),
    queryFn: () => (app as HomeAppApi).call('rooms.off', { action: 'read', room: room as string }),
    enabled: app !== null && room !== null && enabled,
    retry: retryReadOnce,
  });
  const set = useMutation({
    mutationFn: (to: { device: string; goes: boolean }) => {
      if (!app) throw unreachable();
      return app.call('rooms.off', { action: 'set', device: to.device, choice: to.goes ? 'goes' : 'stays' });
    },
    // A read that left before the choice would put the old one back for a moment.
    onMutate: () => qc.cancelQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'rooms.off' }] }),
    onSuccess: (out) => qc.setQueryData(keyOf(out.room), out),
    onError: () => void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'rooms.off' }] }),
  });
  return {
    read,
    off: read.data ?? null,
    set: (device: string, goes: boolean) => set.mutate({ device, goes }),
    /** The device whose choice is on its way. */
    setting: set.isPending ? set.variables.device : null,
    failed: set.isError,
  };
}

/* A new automation with a button --------------------------------------------------------------------------------- */

const START_KEY = [QUERY_ROOT, 'homeButtonStart'] as const;
/** A start left lying longer than this is forgotten: the person went on to something else. */
const START_KEPT_MS = 60_000;

interface ButtonHandoff {
  box: string;
  start: ButtonWhenForm;
  at: number;
}

/** Hands a button to the new automation this person opens next. */
export function useHomeButtonStartGive(box: string | null | undefined) {
  const qc = useQueryClient();
  return useCallback(
    (start: ButtonWhenForm) => {
      if (box) qc.setQueryData<ButtonHandoff>(START_KEY, { box, start, at: Date.now() });
    },
    [qc, box],
  );
}

/** The button a new automation starts with, taken once: opening a new automation again starts empty. */
export function useHomeButtonStartTaken(
  box: string | null | undefined,
  enabled: boolean,
): ButtonWhenForm | null {
  const qc = useQueryClient();
  const [taken] = useState<ButtonWhenForm | null>(() => {
    const h = enabled && box ? (qc.getQueryData<ButtonHandoff | null>(START_KEY) ?? null) : null;
    return h && h.box === box && Date.now() - h.at < START_KEPT_MS ? h.start : null;
  });
  const first = useRef(true);
  useEffect(() => {
    if (first.current && taken) qc.setQueryData(START_KEY, null);
    first.current = false;
  }, [qc, taken]);
  return taken;
}

/** The buttons of one device, for its page; null where the person or the Home box has none of this. */
export function useHomeDeviceButtons(
  app: HomeAppApi | null,
  minor: number | null | undefined,
  may: boolean,
  device: string,
) {
  const all = useHomeButtons(app, minor, may);
  return useMemo(() => all.data?.filter((r) => r.device === device) ?? null, [all.data, device]);
}

export type { HomePressForm };
