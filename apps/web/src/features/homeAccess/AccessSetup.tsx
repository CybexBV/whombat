/**
 * Doors and gates in a Home box's Settings on the web, for its owner (Home API 2.55): the gates, garage doors and locks
 * there are, what each still needs, what Home found, and adding one. Its form, its guided test, who may open it and
 * taking it away open as sheets, here and on the door's own page. While this version of Home doesn't move them yet, the
 * page says so before anything else.
 */
import {
  type AccessSuggestion,
  accessNotDriven,
  accessSetupList,
  fillWords,
  homeAccessWords,
} from '@whombat/client/home-box-app';
import {
  type AccessSetupState,
  type HomeAccessPlace,
  useAccessSetup,
} from '@whombat/client/home-box-app/react';
import { CircleAlert, Hourglass, Plus, ShieldCheck } from 'lucide-react';
import { useRef, useState } from 'react';
import hs from '../homeBox/Household.module.css';
import { Button, Card, MoreButton, Notice, Sheet } from '../homeBox/householdParts';
import { AccessRightsSheet } from './AccessRights';
import { AccessForm } from './AccessSetupForm';
import { AccessTestSheet } from './AccessTest';
import { ACCESS_ICONS, AccessMark, useAccessPlace } from './accessParts';
import s from './HomeAccess.module.css';

export type AccessPanel =
  | { kind: 'form'; device: string | null; suggestion?: AccessSuggestion }
  | { kind: 'test' | 'rights' | 'remove'; device: string };

/** The owner's sheets for one door: one open at a time, and the next follows by itself after a save or a test. */
export function AccessPanels({
  place,
  state,
  panel,
  onPanel,
  onGone,
}: {
  place: HomeAccessPlace;
  state: AccessSetupState;
  panel: AccessPanel | null;
  onPanel: (next: AccessPanel | null) => void;
  /** The door was taken away. */
  onGone?: () => void;
}) {
  if (!panel) return null;
  const close = () => onPanel(null);
  switch (panel.kind) {
    case 'form':
      return (
        <AccessForm
          key={panel.device ?? panel.suggestion?.id ?? 'new'}
          place={place}
          state={state}
          device={panel.device}
          suggestion={panel.suggestion ?? null}
          onClose={close}
          onSaved={(device, ready) => onPanel(ready ? null : { kind: 'test', device })}
        />
      );
    case 'test':
      return (
        <AccessTestSheet
          key={panel.device}
          place={place}
          state={state}
          device={panel.device}
          onClose={close}
          onRights={() => onPanel({ kind: 'rights', device: panel.device })}
        />
      );
    case 'rights':
      return (
        <AccessRightsSheet
          key={panel.device}
          place={place}
          device={panel.device}
          name={state.answer?.points.find((p) => p.device === panel.device)?.setup.name ?? ''}
          onClose={close}
        />
      );
    case 'remove':
      return (
        <RemoveSheet
          place={place}
          state={state}
          device={panel.device}
          onClose={close}
          onRemoved={() => {
            close();
            onGone?.();
          }}
        />
      );
  }
}

function RemoveSheet({
  place,
  state,
  device,
  onClose,
  onRemoved,
}: {
  place: HomeAccessPlace;
  state: AccessSetupState;
  device: string;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const w = homeAccessWords(place.o.locale).setup;
  const [problem, setProblem] = useState<string | null>(null);
  const name = state.answer?.points.find((p) => p.device === device)?.setup.name ?? '';
  return (
    <Sheet
      open
      onClose={onClose}
      title={`${w.remove} · ${name}`}
      data="access-remove"
      actions={
        <>
          <Button onClick={onClose}>{w.cancel}</Button>
          <Button
            primary
            disabled={state.busy}
            onClick={() =>
              void state.remove(device).then((why) => {
                if (why) setProblem(why);
                else onRemoved();
              })
            }
          >
            {w.remove}
          </Button>
        </>
      }
    >
      <p className={s.para}>{fillWords(w.removeAsk, { name })}</p>
      {problem ? (
        <p className={s.problem} role="alert">
          {problem}
        </p>
      ) : null}
    </Sheet>
  );
}

/** Settings → Security, for the owner of a Home box from 2.55. */
export function AccessSetupHere() {
  const place = useAccessPlace();
  return place.spoken && place.owner ? <AccessSetup place={place} /> : null;
}

export function AccessSetup({ place }: { place: HomeAccessPlace }) {
  const { o } = place;
  const w = homeAccessWords(o.locale);
  const ws = w.setup;
  const state = useAccessSetup(place);
  const [panel, setPanel] = useState<AccessPanel | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const { answer } = state;
  const rows = answer ? accessSetupList(answer, o) : [];
  const notDriven = answer ? accessNotDriven(answer.drives, o) : null;
  return (
    <div className={hs.root} data-home-access-setup="">
      <Card
        title={ws.title}
        data="access-setup"
        extra={
          answer ? (
            <MoreButton buttonRef={addRef} onClick={() => setPanel({ kind: 'form', device: null })}>
              {ws.add}
            </MoreButton>
          ) : undefined
        }
      >
        <p className={s.para}>{ws.line}</p>
        {notDriven ? (
          <Notice icon={Hourglass} data="access-not-driven">
            {notDriven}
          </Notice>
        ) : null}
        {state.wrongRoute ? (
          <Notice icon={ShieldCheck} data="access-route">
            {ws.wrongRoute}
          </Notice>
        ) : state.failed ? (
          <Notice icon={CircleAlert} role="alert" data="access-failed">
            {state.failed}{' '}
            <button type="button" className={s.link} onClick={state.retry}>
              {w.act.again}
            </button>
          </Notice>
        ) : !answer ? (
          <p className={s.empty}>{place.connected ? ws.loading : w.line.notSent.split('.')[0]}</p>
        ) : rows.length === 0 && answer.suggestions.length === 0 ? (
          <p className={s.empty}>{ws.none}</p>
        ) : null}
        <div className={s.rows}>
          {rows.map((r) => (
            <div key={r.device} className={s.row} data-access-setup-row={r.device}>
              <div className={s.main}>
                <AccessMark view={{ icon: r.kind, tone: r.tone === 'warn' ? 'open' : 'calm' } as never} />
                <div className={s.text}>
                  <b>{r.name}</b>
                  <small className={r.tone === 'warn' ? s.warn : undefined}>{r.needs ?? ws.ready}</small>
                </div>
              </div>
              <div className={s.rowActions}>
                {r.test ? (
                  <SmallButton
                    label={ws.test}
                    name={r.name}
                    primary={r.tone === 'warn'}
                    onClick={() => setPanel({ kind: 'test', device: r.device })}
                  />
                ) : null}
                <SmallButton
                  label={ws.edit}
                  name={r.name}
                  onClick={() => setPanel({ kind: 'form', device: r.device })}
                />
                <SmallButton
                  label={ws.rights}
                  name={r.name}
                  onClick={() => setPanel({ kind: 'rights', device: r.device })}
                />
                <SmallButton
                  label={ws.remove}
                  name={r.name}
                  onClick={() => setPanel({ kind: 'remove', device: r.device })}
                />
              </div>
            </div>
          ))}
        </div>
        {answer?.suggestions.length ? (
          <>
            <h3 className={s.sub}>{ws.found}</h3>
            <p className={s.para}>{ws.foundLine}</p>
            <div className={s.rows}>
              {answer.suggestions.map((g) => {
                const Mark = ACCESS_ICONS[g.kind];
                return (
                  <div key={g.id} className={s.row} data-access-suggestion={g.id}>
                    <div className={s.main}>
                      <span className={s.mark} data-tone="unknown" aria-hidden="true">
                        <Mark size={20} strokeWidth={1.75} />
                      </span>
                      <div className={s.text}>
                        <b>{g.name}</b>
                        <small>{w.kinds[g.kind]}</small>
                      </div>
                      <Button
                        icon={Plus}
                        label={`${ws.use} · ${g.name}`}
                        onClick={() => setPanel({ kind: 'form', device: null, suggestion: g })}
                      >
                        {ws.use}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : null}
      </Card>
      <AccessPanels place={place} state={state} panel={panel} onPanel={setPanel} />
    </div>
  );
}

export function SmallButton({
  label,
  name,
  primary = false,
  onClick,
}: {
  label: string;
  name: string;
  primary?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={primary ? `${s.small} ${s.smallPrimary}` : s.small}
      aria-label={`${label} · ${name}`}
      onClick={onClick}
    >
      {label}
    </button>
  );
}
