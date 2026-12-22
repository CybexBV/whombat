/**
 * What the cards of a gate, garage door or lock share (Home API 2.55): the Home box they are read from, their icon, the
 * buttons and the confirmation. An opening is confirmed in a sheet, or held where the owner chose that for at home; a
 * short click, a keyboard and a screen reader get the sheet instead of the hold. Nothing moves on the screen before Home says so.
 */
import type {
  AccessAction,
  AccessButtonView,
  AccessIcon,
  AccessMarkTone,
} from '@whombat/client/home-box-app';
import {
  ACCESS_HOLD_MS,
  homeAccessSpoken,
  homeAccessWords,
  homeRoomWords,
} from '@whombat/client/home-box-app';
import type { HomeAccessPlace, HomeDoor, HomeDoorConfirm } from '@whombat/client/home-box-app/react';
import { Fence, Lock, LockOpen, type LucideIcon, TriangleAlert, Warehouse } from 'lucide-react';
import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { Button, RoomSheet } from '../homeBox/HomeRoomPilotSheets';
import { type HomeBoxHere, useHomeBoxHere } from '../homeBoxApp/context';
import s from './HomeAccess.module.css';

export const ACCESS_ICONS: Record<AccessIcon, LucideIcon> = {
  gate: Fence,
  garage: Warehouse,
  lock: Lock,
  lockOpen: LockOpen,
};

/** Where the doors are read from, in the page's language; `spoken` false below 2.55 and without a Home box. */
export function accessPlace(here: HomeBoxHere | null, locale: string | null): HomeAccessPlace {
  return {
    app: here?.app ?? null,
    connected: here?.state.phase === 'open',
    spoken: homeAccessSpoken(here?.state.phase === 'open' ? here.state.api : here?.version),
    owner: here?.role === 'owner',
    o: { locale },
  };
}
export function useAccessPlace(): HomeAccessPlace {
  const here = useHomeBoxHere();
  const { tag } = useWebI18n();
  return useMemo(() => accessPlace(here, tag ?? null), [here, tag]);
}

export function AccessMark({
  view,
  large = false,
}: {
  view: { icon: AccessIcon; tone: AccessMarkTone };
  large?: boolean;
}) {
  return (
    <span className={cx(s.mark, large && s.markLarge)} data-tone={view.tone} aria-hidden="true">
      <Icon icon={ACCESS_ICONS[view.icon]} size={large ? 26 : 20} />
    </span>
  );
}

/**
 * Held for a moment, with a ring that fills. A short click, a keyboard or a screen reader asks first instead, so nobody
 * has to hold and nothing opens by a touch.
 */
function HoldButton({
  button,
  disabled,
  onHeld,
  onAsk,
}: {
  button: AccessButtonView;
  disabled: boolean;
  onHeld: () => void;
  onAsk: () => void;
}) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  const end = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
  };
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return (
    <button
      type="button"
      className={cx(s.button, s.primary, s.hold, holding && s.holding)}
      style={{ '--hold': `${ACCESS_HOLD_MS}ms` } as CSSProperties}
      aria-label={button.spoken}
      disabled={disabled}
      data-access-act={button.action}
      data-access-hold=""
      onPointerDown={(e) => {
        if (e.button !== 0 || disabled) return;
        end();
        held.current = false;
        setHolding(true);
        timer.current = setTimeout(() => {
          end();
          held.current = true;
          onHeld();
        }, ACCESS_HOLD_MS);
      }}
      onPointerUp={end}
      onPointerLeave={end}
      onPointerCancel={end}
      onContextMenu={(e) => e.preventDefault()}
      // The click that ends a hold isn't another press.
      onClick={() => {
        if (!held.current) onAsk();
        held.current = false;
      }}
    >
      <span className={s.ring} aria-hidden="true" />
      {button.label}
    </button>
  );
}

/** A door's buttons, with under them why some are grey, what it stands on and what came of the last press. */
export function AccessActions({
  door,
  onPress,
  wide = false,
}: {
  door: HomeDoor;
  onPress: (action: AccessAction, held?: boolean) => void;
  wide?: boolean;
}) {
  const { tag } = useWebI18n();
  const w = homeAccessWords(tag);
  const { view, asking } = door;
  if (!view.buttons.length) return null;
  return (
    <div className={cx(s.buttons, wide && s.wide)}>
      {view.buttons.map((b) => {
        const mine = asking === b.action;
        // Stop goes past a press that still waits for its answer.
        const disabled = b.why !== null || (asking !== null && b.action !== 'stop');
        if (b.hold)
          return (
            <HoldButton
              key={b.action}
              button={mine ? { ...b, label: w.line.sending } : b}
              disabled={disabled}
              onHeld={() => onPress(b.action, true)}
              onAsk={() => onPress(b.action)}
            />
          );
        return (
          <button
            key={b.action}
            type="button"
            className={cx(s.button, b.primary && s.primary)}
            aria-label={mine ? undefined : b.spoken}
            aria-busy={mine || undefined}
            disabled={disabled}
            data-access-act={b.action}
            onClick={() => onPress(b.action)}
          >
            {mine ? w.line.sending : b.label}
          </button>
        );
      })}
    </div>
  );
}

export function AccessNotes({ door }: { door: HomeDoor }) {
  const { view, result } = door;
  return (
    <>
      {view.whys.map((why) => (
        <p key={why} className={s.note} data-access-why="">
          {why}
        </p>
      ))}
      {view.standing ? (
        <p className={s.note} data-access-standing="">
          {view.standing}
        </p>
      ) : null}
      <p
        className={cx(s.note, s.result, result?.tone === 'warn' && s.warn, result?.tone === 'bad' && s.bad)}
        aria-live="polite"
        data-access-result=""
      >
        {result && result.tone !== 'plain' ? <Icon icon={TriangleAlert} size={15} /> : null}
        {result?.text}
      </p>
    </>
  );
}

const NO_FOCUS = { current: null };

/** What will happen, in Home's words; only its button sends anything. */
export function AccessConfirm({ confirm }: { confirm: HomeDoorConfirm | null }) {
  const { tag } = useWebI18n();
  if (!confirm) return null;
  const { view, busy, yes, cancel } = confirm;
  return (
    <RoomSheet
      open
      onClose={cancel}
      icon={view.action === 'unlock' ? LockOpen : ACCESS_ICONS[view.kind]}
      title={view.title}
      sub={view.rows.map(([label, value]) => `${label}: ${value}`).join(' · ')}
      words={homeRoomWords(tag)}
      after={NO_FOCUS}
      actions={
        <>
          <Button onClick={cancel} disabled={busy}>
            {view.cancel}
          </Button>
          <Button primary label={view.spoken} onClick={yes} disabled={busy}>
            {view.confirm}
          </Button>
        </>
      }
    >
      <ul className={s.warnings} data-access-confirm={view.action}>
        {view.warnings.map((text) => (
          <li key={text}>
            <Icon icon={TriangleAlert} size={17} />
            <span>{text}</span>
          </li>
        ))}
      </ul>
    </RoomSheet>
  );
}
