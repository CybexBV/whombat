/**
 * Optional help's cards on Routines (docs/design-handoff/home-assistance/entry.js), where the app was handed made-up help
 * for the open Home box: the way into the help page and the light's saved routine, beside the ordinary controls. They
 * sit in Routines' own chunk; the help page itself loads only when it opens.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  assistanceAccessEnded,
  assistanceManager,
  assistancePlanSummary,
  assistanceScope,
  assistanceUntil,
  homeAssistanceWords,
  householdSpoken,
} from '@whombat/client/home-box-app';
import { useAssistanceJourney } from '@whombat/client/home-box-app/react';
import { Armchair, CalendarClock, CirclePause, LampFloor } from 'lucide-react';
import { useMemo, useRef } from 'react';
import { type HomeBoxHere, useHomeAssistance, useHomeBoxHere } from '../homeBoxApp/context';
import s from './Household.module.css';
import { Card, Notice, Row } from './householdParts';

/** The session as optional help reads it: writes only while open; nothing at all once Home ended the person's access. */
export function useAssistanceSession(here: HomeBoxHere | null) {
  return {
    online: here?.state.phase === 'open',
    ended: here ? assistanceAccessEnded(here.state) : false,
  };
}

/** The person's role, kept while the connection is away so a short drop doesn't start the page again. */
export function useAssistanceRole(here: HomeBoxHere | null): string | null {
  const kept = useRef<string | null>(null);
  if (here?.role) kept.current = here.role;
  return here?.role ?? kept.current;
}

/**
 * Routines' own cards for optional help, where the app was handed it: Your choices (Optional help with the person's
 * permission, and the light's saved routine for owners and admins) and Do it yourself (the room's controls, and a
 * routine made by hand). Reading them never offers a decision. Without help, Routines stays as it is.
 */
export function AssistanceEntry({ o }: { o: HomeViewOptions }) {
  const here = useHomeBoxHere();
  const source = useHomeAssistance();
  const household = householdSpoken(here?.version?.major === 2 ? here.version.minor : null);
  const role = useAssistanceRole(here);
  const session = useAssistanceSession(here);
  const w = useMemo(() => homeAssistanceWords(o.locale), [o.locale]);
  const { state } = useAssistanceJourney(household ? source : null, { role, start: 'entry' }, session);
  if (!here || !source || !household || !state || state.screen.kind !== 'entry') return null;
  const manager = assistanceManager(role);
  const routine = manager ? state.routine : null;
  const help = `${here.base}/routines/help`;
  return (
    <div className={s.columns} data-assistance-entry="">
      <Card title={w.entry.choices} data="choices">
        {state.blocked === 'restore' ? (
          <Notice icon={CirclePause} data="restore">
            {w.pause.restore}
          </Notice>
        ) : (
          <Row
            icon={LampFloor}
            tone="lilac"
            title={w.title}
            detail={
              state.grant
                ? `${assistanceScope(w, state.grant.light)} · ${assistanceUntil(w, state.grant.expires, o)}`
                : w.entry.off
            }
            href={help}
            data="help"
          />
        )}
        {routine ? (
          <Row
            icon={CalendarClock}
            title={assistanceScope(w, routine.light)}
            detail={`${assistancePlanSummary(w, routine.plan)} · ${routine.enabled ? w.entry.routineOn : w.entry.routineOff}`}
            href={`${help}/routine`}
            data="routine"
          />
        ) : null}
      </Card>
      <Card title={w.entry.manual} data="manual">
        <Row
          icon={Armchair}
          title={w.entry.controls}
          detail={w.entry.wallSwitch}
          href={`${here.base}/rooms`}
          data="rooms"
        />
        {manager && !routine && !state.blocked && state.light ? (
          <Row
            icon={CalendarClock}
            title={w.entry.make}
            detail={w.entry.makeDetail}
            href={`${help}/new`}
            data="make"
          />
        ) : null}
      </Card>
    </div>
  );
}
