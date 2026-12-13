/**
 * The optional help journey in React (docs/design-handoff/home-assistance/): React DOM and React Native alike, so the
 * web and the phone behave the same. A new journey starts for each source, role and start, and reads Home first;
 * leaving the page drops it with any answer still on its way. The session's state reaches it as it changes: access
 * ending clears it at once, and a connection that opens again reads the status before anything is offered.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { HomeAssistanceSource } from './assistance';
import {
  type AssistanceCommand,
  type AssistanceJourney,
  type AssistanceJourneyState,
  type AssistanceStart,
  createAssistanceJourney,
} from './assistanceJourney';

export interface AssistanceSession {
  /** The session is open. */
  online: boolean;
  /** Home refused the person or the session ended their access (`assistanceAccessEnded`). */
  ended: boolean;
}

export interface AssistanceHandle {
  /** Null until the journey starts, and where the app has no source. */
  state: AssistanceJourneyState | null;
  run: (command: AssistanceCommand) => Promise<void>;
}

const NONE = () => () => {};

function lockedState(state: AssistanceJourneyState): AssistanceJourneyState {
  if (state.screen.kind === 'locked') return state;
  return {
    ...state,
    screen: { kind: 'locked' },
    light: null,
    grant: null,
    routine: null,
    blocked: null,
    busy: null,
    ask: null,
    said: null,
  };
}

export function useAssistanceJourney(
  source: HomeAssistanceSource | null,
  o: { role: string | null; start: AssistanceStart; now?: () => number },
  session: AssistanceSession,
): AssistanceHandle {
  const [journey, setJourney] = useState<AssistanceJourney | null>(null);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const nowRef = useRef(o.now);
  nowRef.current = o.now;
  const { role, start } = o;

  useEffect(() => {
    if (!source) {
      setJourney(null);
      return;
    }
    const now = nowRef.current;
    const j = createAssistanceJourney({
      source,
      role,
      start,
      online: sessionRef.current.online,
      ...(now ? { now } : {}),
    });
    setJourney(j);
    if (sessionRef.current.ended) j.session({ online: false, ended: true });
    else void j.run({ kind: 'open' });
    return () => j.dispose();
  }, [source, role, start]);

  const { online, ended } = session;
  useEffect(() => {
    journey?.session({ online, ended });
  }, [journey, online, ended]);

  const state = useSyncExternalStore(
    journey ? journey.subscribe : NONE,
    () => journey?.state() ?? null,
    () => journey?.state() ?? null,
  );
  const runRef = useRef(journey);
  runRef.current = journey;
  const [run] = useState(
    () => (command: AssistanceCommand) => runRef.current?.run(command) ?? Promise.resolve(),
  );
  // Access that ended clears the page in the same render, before the journey hears of it.
  return { state: ended && state ? lockedState(state) : state, run };
}
