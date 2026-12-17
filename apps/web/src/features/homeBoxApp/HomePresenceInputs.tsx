/**
 * The person's own presence inputs in a Home box's Settings on the web (Home API 2.30): the router, keypad or tracker
 * the operator bound to them, each counting only after they allow it and only while they share whether they're home.
 * A new input asks yes or no, an allowed one can be stopped at once, and a refused one allowed again. Each change names
 * the list the person saw, so a change made elsewhere since is refused and the list read again. Only the person sees
 * their own; nothing here names a topic, a path or anyone else. Nothing shows when no input is bound to them.
 */
import {
  fillWords,
  type HomePresenceInputAction,
  homeAlertsWords,
  homeAppErrorText,
  homeBoxName,
  homeIncidentAlertsSpoken,
  homePresenceInputsRefusalText,
  homePresenceInputsSavedText,
  homePresenceInputsSetInput,
  homePresenceInputsView,
} from '@whombat/client/home-box-app';
import { useHomePresenceInputs, useHomePresenceInputsSet } from '@whombat/client/home-box-app/react';
import { CircleAlert, Radar, ShieldCheck, WifiOff } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  Announcer,
  Button,
  Card,
  Notice,
  Row,
  useAnnouncer,
  useHouseholdOptions,
} from '../homeBox/householdParts';
import type { HomeBoxHere } from './context';
import p from './HomePresenceInputs.module.css';

/** Whether Settings shows presence inputs: a Home box from 2.30. */
export function homePresenceInputsShown(here: Pick<HomeBoxHere, 'version'>): boolean {
  return homeIncidentAlertsSpoken(here.version);
}

export function HomePresenceInputsCard({ here }: { here: HomeBoxHere }) {
  const o = useHouseholdOptions();
  const w = useMemo(() => homeAlertsWords(o.locale).inputs, [o.locale]);
  const home = homeBoxName(here.entry);
  const connected = here.state.phase === 'open';
  const shown = homePresenceInputsShown(here);
  const read = useHomePresenceInputs(here.app, shown && connected);
  const set = useHomePresenceInputsSet(here.app);
  const { said, say } = useAnnouncer();
  const [problem, setProblem] = useState<string | null>(null);
  const view = useMemo(() => (read.data ? homePresenceInputsView(read.data, o) : null), [read.data, o]);
  if (!shown || !view || view.rows.length === 0) return null;

  const press = (ref: string, name: string, action: HomePresenceInputAction) => {
    setProblem(null);
    const input = homePresenceInputsSetInput(view.revision, ref, action);
    set.mutate(input, {
      onSuccess: (out) => {
        if (out.status === 'refused') {
          const text = homePresenceInputsRefusalText(out.why, o);
          setProblem(text);
          say(text);
        } else say(homePresenceInputsSavedText(name, input.consent, o));
      },
      onError: (error) => {
        const text = homeAppErrorText(error, o);
        setProblem(text);
        say(text);
      },
    });
  };

  return (
    <Card title={fillWords(w.title, { home })} data="presence-inputs" className={p.inputs}>
      <Notice icon={ShieldCheck} data="presence-inputs-lead">
        {w.lead}
      </Notice>
      {view.notSharing ? (
        <Notice icon={CircleAlert} data="presence-inputs-not-sharing">
          {view.notSharing}
        </Notice>
      ) : null}
      {!connected ? (
        <Notice icon={WifiOff} data="presence-inputs-offline" role="status">
          {fillWords(w.offline, { home })}
        </Notice>
      ) : null}
      {problem ? (
        <Notice icon={CircleAlert} data="presence-inputs-problem">
          {problem}
        </Notice>
      ) : null}
      {view.rows.map((row) => (
        <Row
          key={row.ref}
          icon={Radar}
          title={row.name}
          detail={`${row.about} · ${row.line}`}
          data={`presence-input-${row.consent}`}
          end={
            <span className={p.actions}>
              {row.actions.map((a) => (
                <Button
                  key={a.action}
                  primary={a.action === 'allow'}
                  label={a.ariaLabel}
                  disabled={a.disabled || !connected || set.isPending}
                  onClick={() => press(row.ref, row.name, a.action)}
                >
                  {a.label}
                </Button>
              ))}
            </span>
          }
        />
      ))}
      <Announcer said={said} />
    </Card>
  );
}
