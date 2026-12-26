import {
  type ConnectorDirectoryAction,
  type ConnectorDirectoryFamily,
  connectorManageWords,
  type HomeConnectorDraft,
  type HueGuideDevice,
  type HueGuidePending,
  type HueGuideReview,
  type HueGuideSelection,
  type HueGuideWords,
  hueGuidePendingForDraft,
  hueGuideWords,
} from '@whombat/client/home-box-app';
import { type HueGuide, useHueButtonSeconds, useHueGuide } from '@whombat/client/home-box-app/react';
import type { HomeConnectorStep } from '@whombat/core';
import { ArrowLeft, CircleAlert, Info, RefreshCw } from 'lucide-react';
import { type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Input } from '../../components/Input';
import { useWebI18n } from '../../i18n/provider';
import { Button, Notice } from '../homeBox/householdParts';
import { logoOfFamily } from './connect/bring';
import { ConnectedCard } from './connect/Connected';
import { DeviceGuide } from './connect/DeviceGuide';
import { StepCard } from './connect/frame';
import { LogoTile } from './connect/LogoTile';
import type { HomeBoxHere } from './context';
import s from './HomeHueGuide.module.css';

interface Props {
  here: HomeBoxHere;
  action: Extract<ConnectorDirectoryAction, { kind: 'hue' | 'resume' }>;
  family: ConnectorDirectoryFamily;
  draft?: HomeConnectorDraft | null | undefined;
  /** An address the person typed on the page before. */
  address?: string | undefined;
  /** The press on the page before chose this very bridge or setup, so it goes on at once. Home still asks before it pairs. */
  go?: boolean;
  close: () => void;
}

interface GuideProps {
  g: HueGuide;
  w: HueGuideWords;
}

/** Hiding the tab stops pairing until an explicit Resume. Only the connected review can stay
 * open while someone checks lamp names in another app. Leaving the page always clears it. */
export function useHuePageExit(close: (() => void) | null, reviewing = false) {
  useLayoutEffect(() => {
    if (!close) return;
    const visibility = () => {
      if (document.hidden && !reviewing) close();
    };
    window.addEventListener('pagehide', close);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('pagehide', close);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [close, reviewing]);
}

const STEP_OF: Partial<Record<HueGuide['phase'], HomeConnectorStep>> = {
  confirm: 'sign_in',
  press_button: 'sign_in',
  wait: 'sign_in',
  connected: 'choose',
  done: 'done',
};

/** The directory keeps the selected family until we leave. Starting setup can remove a discovery. */
export function HomeHueGuide(props: Props) {
  const { here, action, family, draft, address, go = false, close } = props;
  const { tag } = useWebI18n();
  const w = useMemo(() => hueGuideWords(tag), [tag]);
  const place = action.kind === 'resume' && draft?.intent === 'place' ? draft : null;
  const g = useHueGuide(here, place);
  useHuePageExit(close, g.phase === 'connected');

  const gone = useRef(false);
  const ready = go && g.access === 'ready' && g.phase === 'idle' && !g.busy && !g.notice;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for the press on the page before
  useEffect(() => {
    if (!ready || gone.current) return;
    const timer = setTimeout(() => {
      const chosen = selected(props);
      // With suggestions from Chat there are two ways on, and the person picks one.
      if (!chosen || (chosen.resume && place && hueGuidePendingForDraft(here, [chosen.resume], place)))
        return;
      gone.current = true;
      void (chosen.resume ? g.resume(chosen.resume) : g.begin(chosen.begin));
    });
    return () => clearTimeout(timer);
  }, [ready]);

  if (g.phase === 'done')
    return (
      <ConnectedCard name={g.target?.name ?? family.title} close={close} data={{ 'data-home-hue': 'done' }}>
        {g.added.map((d) => (
          <DeviceGuide
            key={d.id}
            here={here}
            device={d.id}
            name={d.name}
            locale={tag}
            auto={g.added.length === 1}
          />
        ))}
      </ConnectedCard>
    );
  const { step } = connectorManageWords(tag);
  const title =
    g.phase === 'confirm' || g.phase === 'connected' || g.phase === 'cancelled'
      ? w[g.phase]
      : g.phase === 'press_button'
        ? step.press_button
        : g.phase === 'wait'
          ? step.wait
          : w.title;
  const fieldError =
    (g.phase === 'idle' && g.notice === 'invalid_address') ||
    (g.phase === 'connected' && g.notice === 'invalid_placement');
  const checking = g.phase === 'press_button' || g.phase === 'wait';
  // Read a new step, or a review that has to be read again, from its top.
  const again = g.notice === 'review_again' || g.notice === 'stale_draft' ? `:${g.notice}` : '';
  return (
    <StepCard
      id={`${g.phase}${again}`}
      title={title}
      step={STEP_OF[g.phase] ?? 'find'}
      problem={g.notice}
      busy={!!g.busy}
      className={s.guide}
      data={{ 'data-home-hue': g.phase }}
    >
      {g.target && <Bridge bridge={g.target} />}
      {g.phase === 'confirm' && <p>{g.instruction ?? w.saves}</p>}
      {checking && <p>{g.instruction ?? (g.phase === 'press_button' ? w.press : w.wait)}</p>}
      {g.phase === 'press_button' && g.until && g.busy !== 'cancel' && (
        <ButtonProgress until={g.until} w={w} />
      )}
      {g.phase === 'connected' && <p>{w.saved}</p>}
      <div role="status" aria-atomic="true" className={s.status}>
        {g.access !== 'ready' && (
          <Notice
            icon={Info}
            action={
              g.access === 'failed' && (
                <Button icon={RefreshCw} disabled={!!g.busy} onClick={() => void g.refresh()}>
                  {w.refresh}
                </Button>
              )
            }
          >
            {w.access[g.access]}
          </Notice>
        )}
        {g.notice && !fieldError && (
          <Notice icon={CircleAlert} tone="warn">
            {w.notice[g.notice]}
          </Notice>
        )}
        {g.busy && (!checking || g.busy === 'cancel') && <span className={s.hint}>{w.busy[g.busy]}</span>}
      </div>
      {g.access === 'ready' && g.phase === 'idle' && !(go && g.busy) && (
        <Selection
          here={here}
          action={action}
          family={family}
          draft={place}
          address={address}
          close={close}
          g={g}
          w={w}
        />
      )}
      {g.access === 'ready' && g.phase !== 'idle' && g.phase !== 'connected' && (
        <StepActions g={g} w={w} close={close} />
      )}
      {g.phase === 'connected' && <Review g={g} w={w} />}
    </StepCard>
  );
}

/** What the person's press on the page before was about, if it is still there. */
function selected({
  action,
  family,
  address,
}: Props): { resume: HueGuidePending; begin?: never } | { resume?: never; begin: HueGuideSelection } | null {
  if (action.kind === 'resume') {
    const row = family.pending.find((p) => p.setup === action.setup);
    return row ? { resume: row } : null;
  }
  const { target } = action;
  if (!target) return address ? { begin: { address } } : null;
  if ('connection' in target) {
    const row = family.connections.find((c) => c.id === target.connection);
    return row?.address && row.bridgeId ? { begin: { connection: row } } : null;
  }
  const found = family.found.find(({ item }) => item.id === target.discovery);
  return found ? { begin: { discovery: found.item } } : null;
}

/** Keep routine checks and timer ticks outside the live status. */
function ButtonProgress({ until, w }: { until: string; w: HueGuideWords }) {
  const seconds = useHueButtonSeconds(until);
  return (
    <div className={cx(s.checking, s.hint)}>
      <span className={s.ring} aria-hidden="true" />
      <span>{w.busy.check}</span>
      {seconds > 0 && (
        <span role="timer" aria-live="off">
          {w.remaining(seconds)}
        </span>
      )}
    </div>
  );
}

function Bridge({
  bridge,
  children,
}: {
  bridge: { name: string; address: string | null };
  children?: ReactNode;
}) {
  return (
    <div className={s.bridge}>
      <div className={s.identity}>
        <LogoTile logo={logoOfFamily('c-philips-hue')} size={40} />
        <div>
          <strong>{bridge.name}</strong>
          <div className={s.address}>{bridge.address}</div>
        </div>
      </div>
      {children}
    </div>
  );
}

function Back({ w, close }: Pick<GuideProps, 'w'> & Pick<Props, 'close'>) {
  return (
    <Button icon={ArrowLeft} onClick={() => close()}>
      {w.back}
    </Button>
  );
}

function Selection({ here, action, family, draft, address, close, g, w }: Props & GuideProps) {
  const changed = (
    <Notice icon={CircleAlert} tone="warn" role="status" action={<Back w={w} close={close} />}>
      {w.notice.changed}
    </Notice>
  );
  if (action.kind === 'resume') {
    const row = family.pending.find((p) => p.setup === action.setup);
    if (!row) return changed;
    const match = draft && hueGuidePendingForDraft(here, [row], draft);
    return (
      <Bridge bridge={row}>
        <div className={s.actions}>
          <Button primary={!match} disabled={!!g.busy} onClick={() => void g.resume(row)}>
            {w.resume}
          </Button>
          {match && (
            <Button primary disabled={!!g.busy} onClick={() => void g.prefill(match)}>
              {w.suggestions}
            </Button>
          )}
        </div>
      </Bridge>
    );
  }
  const { target } = action;
  if (target && 'connection' in target) {
    const row = family.connections.find((c) => c.id === target.connection);
    if (!row?.address || !row.bridgeId) return changed;
    return (
      <Bridge bridge={row}>
        <Button primary disabled={!!g.busy} onClick={() => void g.begin({ connection: row })}>
          {w.reconnect}
        </Button>
      </Bridge>
    );
  }
  const choices = family.found.filter(
    ({ item, action }) =>
      action?.kind === 'hue' &&
      item.maker === 'hue' &&
      (item.state === 'new' || item.state === 'needs_step') &&
      (!target || item.id === target.discovery),
  );
  if (target && !choices.length) return changed;
  return (
    <>
      <h3 className={s.label}>{family.connections.length ? w.another : w.add}</h3>
      {choices.map(({ item }) => (
        <Bridge bridge={item} key={item.id}>
          <Button
            primary={!!target}
            label={`${w.start} · ${item.name} · ${item.address}`}
            disabled={!!g.busy}
            onClick={() => void g.begin({ discovery: item })}
          >
            {w.start}
          </Button>
        </Bridge>
      ))}
      {!target && <Manual g={g} w={w} initial={address} alongside={!!choices.length} />}
    </>
  );
}

function Manual({
  g,
  w,
  alongside,
  initial = '',
}: GuideProps & { alongside: boolean; initial?: string | undefined }) {
  const [address, setAddress] = useState(initial);
  const id = useId();
  const hint = useId();
  const invalid = g.notice === 'invalid_address';
  return (
    <div className={s.manual}>
      {alongside && <h3 className={s.label}>{w.manual}</h3>}
      <div className={s.entry}>
        <label className={s.field} htmlFor={id}>
          {w.address}
          <Input
            id={id}
            value={address}
            autoComplete="off"
            spellCheck={false}
            aria-describedby={hint}
            invalid={invalid}
            disabled={!!g.busy}
            onChange={(event) => setAddress(event.currentTarget.value)}
          />
        </label>
        <Button
          primary={!alongside}
          disabled={!!g.busy || !address.trim()}
          onClick={() => void g.begin({ address })}
        >
          {w.start}
        </Button>
      </div>
      <p className={invalid ? s.error : s.hint} role="status" id={hint}>
        {invalid ? w.notice.invalid_address : w.addressHint}
      </p>
    </div>
  );
}

function StepActions({ g, w, close }: GuideProps & Pick<Props, 'close'>) {
  return (
    <div className={s.actions}>
      {g.phase === 'confirm' && (
        <Button primary disabled={!!g.busy} onClick={() => void g.approve()}>
          {w.approve}
        </Button>
      )}
      {g.recovery === 'retry' && (
        <Button primary disabled={!!g.busy} onClick={() => void g.retry()}>
          {w.retry}
        </Button>
      )}
      {g.recovery === 'resume' && (
        <Button primary disabled={!!g.busy} onClick={() => void g.recover()}>
          {w.resume}
        </Button>
      )}
      {(g.canCancel || g.busy === 'cancel' || g.busy === 'approve' || g.busy === 'retry') && (
        <Button disabled={!g.canCancel} onClick={() => void g.cancel()}>
          {w.cancel}
        </Button>
      )}
      {(g.recovery === 'start' || g.phase === 'cancelled') && (
        <Back
          w={w}
          close={() => {
            if (g.recovery === 'start') g.reset();
            close();
          }}
        />
      )}
    </div>
  );
}

function Review({ g, w }: GuideProps) {
  const { review } = g;
  // The review stays mounted while hidden. Ignore clicks delivered after the tab switch.
  const whenVisible = (action: () => void) => () => {
    if (!document.hidden) action();
  };
  return (
    <div className={s.review}>
      <h3 className={s.label}>{w.review}</h3>
      {review?.suggested && (
        <Notice
          icon={Info}
          action={
            <Button disabled={!!g.busy} onClick={whenVisible(g.discard)}>
              {w.discard}
            </Button>
          }
        >
          {w.suggested}
        </Notice>
      )}
      {review && !review.devices.length && <p>{w.empty}</p>}
      {review && !!review.devices.length && !review.rooms.length && <p>{w.noRooms}</p>}
      {review?.devices.map((row) => (
        <DeviceFields key={row.id} g={g} w={w} row={row} rooms={review.rooms} />
      ))}
      <div className={cx(s.actions, s.footer)}>
        {!!review?.devices.length && (
          <Button primary disabled={!g.canFinish} onClick={whenVisible(g.finish)}>
            {w.finish}
          </Button>
        )}
        <Button disabled={!g.canSkip} onClick={whenVisible(g.skip)}>
          {w.skip}
        </Button>
        {g.showReviewRefresh && (
          <Button icon={RefreshCw} disabled={!!g.busy} onClick={whenVisible(g.recover)}>
            {w.refresh}
          </Button>
        )}
      </div>
    </div>
  );
}

function DeviceFields({
  g,
  w,
  row,
  rooms,
}: GuideProps & { row: HueGuideDevice; rooms: HueGuideReview['rooms'] }) {
  const nameId = useId();
  const roomId = useId();
  const errorId = useId();
  const invalid = !row.name.trim() || row.name.length > 80;
  const original = rooms.find((room) => room.id === row.original.room);
  return (
    <fieldset className={s.device} disabled={!!g.busy}>
      <legend>
        {row.original.name}
        {original && (
          <span className={s.hint}>
            {' '}
            · {original.name} · {original.floor}
          </span>
        )}
      </legend>
      <div className={s.field}>
        <label htmlFor={nameId}>{w.name}</label>
        <Input
          id={nameId}
          value={row.name}
          required
          maxLength={80}
          autoComplete="off"
          invalid={invalid}
          aria-describedby={invalid ? errorId : undefined}
          onChange={(event) => g.edit(row.id, { name: event.currentTarget.value })}
        />
        {invalid && (
          <span role="status" className={s.error} id={errorId}>
            {w.notice.invalid_placement}
          </span>
        )}
      </div>
      {!!rooms.length && (
        <label className={s.field} htmlFor={roomId}>
          {w.room}
          <select
            id={roomId}
            value={row.room ?? ''}
            onChange={(event) => g.edit(row.id, { room: event.currentTarget.value || null })}
          >
            <option value="">{w.noRoom}</option>
            {rooms.map((room) => (
              <option key={room.id} value={room.id}>
                {room.name} · {room.floor}
              </option>
            ))}
          </select>
        </label>
      )}
    </fieldset>
  );
}
