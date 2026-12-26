/**
 * Setting a new Matter device up with this phone (`modules/whombat-matter`) and giving it to the Home box. It lives
 * outside the page: the system's own screens lie over the app for minutes, and a session that reconnects meanwhile
 * draws the connector pages again. The page that is there gives the code (so its steps and its result show as for a
 * typed code); with no page, the code still goes to the same Home box for the same person, and a toast says how it
 * ended. The pairing code is only ever passed on: it is in no state, no log and no toast.
 */
import {
  type HomeConnection,
  homeAppErrorText,
  homeDeviceSetupWords,
  homePhoneMatterWords,
  type MatterCommissionCall,
  type MatterCommissioned,
  matterProblemOf,
} from '@whombat/client/home-box-app';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  type PhoneMatterStatus,
  type PhoneStop,
  phoneMatterStatus,
  setUpWithPhone,
} from '../../modules/whombat-matter';
import { showToast } from '../data/toast';
import { holdInBackground } from '../managed/backgroundPause';
import type { HomeBoxHere } from './here';

type Give = (input: MatterCommissionCall) => Promise<MatterCommissioned>;
export type PhoneMatterStop = PhoneStop | 'not_shared' | 'offline' | 'unavailable';

interface Job {
  box: string;
  person: string;
  added?: Pick<MatterCommissioned, 'id' | 'name'>;
  busy: boolean;
  /** Why it stopped before the Home box could answer; what the Home box says about a code is the page's own. */
  stop: PhoneMatterStop | null;
  /** What the person called the device in the system's screens, once the Home box has saved it. */
  name: string | null;
}

/** How long the Home box may take to be reached again once the device is on the network. */
const REACH_WITHIN_MS = 30_000;

let job: Job | null = null;
/** The page that is open on this Home box's Matter steps. */
let page: { box: string; person: string | null; give: Give } | null = null;
const listeners = new Set<() => void>();
const set = (next: Job | null) => {
  job = next;
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Whether the session is open for the same person, waiting for it to come back. */
function reached(connection: HomeConnection, person: string | null, withinMs: number): Promise<boolean> {
  const open = () => {
    const state = connection.state();
    return state.phase === 'open' ? state.you.person === person : null;
  };
  const now = open();
  if (now !== null) return Promise.resolve(now);
  connection.retry();
  return new Promise((resolve) => {
    const settle = (ok: boolean) => {
      clearTimeout(timer);
      off();
      resolve(ok);
    };
    const timer = setTimeout(() => settle(false), withinMs);
    const off = connection.subscribe(() => {
      const ok = open();
      if (ok !== null) settle(ok);
    });
  });
}

/** Starts it, one at a time. `name` and `room` are what the person filled in on the page. */
export async function startPhoneMatter(
  here: Pick<HomeBoxHere, 'box' | 'name' | 'app' | 'connection'>,
  input: { name?: string; room?: string },
  locale: string | null | undefined,
  reachWithinMs = REACH_WITHIN_MS,
): Promise<void> {
  if (job?.busy) return;
  const { box, app, connection } = here;
  const state = connection.state();
  if (state.phase !== 'open' || !state.you.person) return;
  const person = state.you.person;
  const samePerson = () => {
    const current = connection.state();
    return current.phase === 'open' && current.you.person === person && current.you.role === state.you.role;
  };
  const onPage = () => page !== null && page.box === box && page.person === person;
  set({ box, person, busy: true, stop: null, name: null });
  const release = holdInBackground();
  let device: MatterCommissioned | null = null;
  let offline = false;
  let refusal: unknown = null;
  const add = async (code: string) => {
    offline = !(await reached(connection, person, reachWithinMs)) || !samePerson();
    if (offline) return false;
    const given: MatterCommissionCall = { code, ...input };
    try {
      device = await (page && onPage()
        ? page.give(given)
        : app.call('matter.commission', given).then((out) => out.device));
      return true;
    } catch (error) {
      refusal = error;
      return false;
    } finally {
      // React Query keeps the last variables, also after an error.
      given.code = '';
    }
  };
  let stop: PhoneMatterStop | null = null;
  let name: string | null = null;
  const pw = homePhoneMatterWords(locale);
  try {
    const out = await setUpWithPhone({ home: here.name, add });
    const added = device as MatterCommissioned | null;
    if (added) {
      const typed = out.end === 'added' ? (out.name?.slice(0, 80).trim() ?? '') : '';
      // A name filled in on the page wins: the Home box already has it.
      if (typed && !input.name && typed !== added.name && samePerson()) {
        name = await app.call('devices.update', { device: added.id, name: typed }).then(
          () => typed,
          () => null,
        );
        if (!name && samePerson()) showToast(pw.renameFailed.replace('{name}', added.name));
      }
    } else if (out.end === 'stopped') stop = out.why;
    else if (out.end === 'refused') stop = offline ? 'offline' : null;
    else if (out.end !== 'added') stop = out.end;
  } catch {
    stop = 'phone';
  } finally {
    release();
    const result = device as MatterCommissioned | null;
    // The setup page may have remounted behind the system sheet. Keep only the two
    // fields its success panel needs and only while this person's page is open.
    set(
      onPage() && samePerson()
        ? {
            box,
            person,
            busy: false,
            stop,
            name,
            ...(result ? { added: { id: result.id, name: result.name } } : {}),
          }
        : null,
    );
  }
  if (onPage() && samePerson()) return;
  if (!samePerson()) {
    showToast(pw.stops.offline);
    return;
  }
  const w = homeDeviceSetupWords(locale).matter;
  const added = device as MatterCommissioned | null;
  if (added) showToast(w.added.replace('{name}', name ?? added.name));
  else if (stop && stop !== 'cancelled') showToast(pw.stops[stop]);
  else if (refusal) {
    const problem = matterProblemOf(refusal);
    showToast(problem ? w.problems[problem] : homeAppErrorText(refusal, { locale }));
  }
}

/** For the Matter page: whether this phone can do it, how it stands, and that this page gives the code. */
export function usePhoneMatter(here: HomeBoxHere, give: Give) {
  const [status, setStatus] = useState<PhoneMatterStatus>('unavailable');
  const now = useSyncExternalStore(subscribe, () => job);
  const latest = useRef(give);
  latest.current = give;
  const { box } = here;
  const person = here.state.phase === 'open' ? here.state.you.person : null;
  useEffect(() => {
    let there = true;
    void phoneMatterStatus().then((s) => {
      if (there) setStatus(s);
    });
    return () => {
      there = false;
    };
  }, []);
  useEffect(() => {
    const mine = { box, person, give: (input: MatterCommissionCall) => latest.current(input) };
    page = mine;
    // A stop from before this page was opened says nothing about what the person does now.
    if (job && !job.busy) set(null);
    return () => {
      if (page === mine) {
        page = null;
        if (job && !job.busy) set(null);
      }
    };
  }, [box, person]);
  const own = now && now.box === box && now.person === person ? now : null;
  return {
    status,
    busy: own?.busy ?? false,
    stop: own?.stop ?? null,
    name: own?.name ?? null,
    added: own?.added,
    /** Nothing about the last device shows any more. */
    clear: () => {
      if (job && !job.busy) set(null);
    },
    start: (input: { name?: string; room?: string }, locale: string | null | undefined) =>
      startPhoneMatter(here, input, locale),
  };
}
export type PhoneMatter = ReturnType<typeof usePhoneMatter>;
