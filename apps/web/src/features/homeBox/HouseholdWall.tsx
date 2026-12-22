/**
 * The wall screen on a Home box at Home API 2.13 (docs/design-handoff/home-everywhere/, `?view=wall`): only its own
 * shared, expiring view of the lights and blinds (`targets.shared`), dark, with the clock. Neutral labels (Light 1,
 * Blind 1), the value and one action each; no favourite, scene, name, reason, person or history. A tap reviews the
 * choice in a confirmation first; Home reviews it again and it is sent once, then the tile waits for its reading and
 * Check again only reads. Leave ends the view and drops what it read. An expired or missing view says it's unavailable.
 * What is on comes first; on a wall with many lights the ones that are off are one line that opens them. The screen stays
 * awake where the browser allows.
 */
import { useNavigate } from '@tanstack/react-router';
import { type SharedTileView, sharedScreenView, sharedWallView } from '@whombat/client/home-box-app';
import { useSharedChoice, useSharedLeave, useSharedTargets } from '@whombat/client/home-box-app/react';
import { formatLocaleOf } from '@whombat/core/i18n';
import { Blinds, ChevronDown, CircleCheck, Lightbulb, LockKeyhole, RefreshCw, WifiOff } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import type { HomeBoxHere } from '../homeBoxApp/context';
import { useWakeLock } from '../screens/wakeLock';
import s from './Household.module.css';
import wall from './HouseholdWall.module.css';
import {
  Announcer,
  Button,
  Mark,
  Notice,
  Sheet,
  useAnnouncer,
  useHouseholdHere,
  useHouseholdOptions,
  useHouseholdWords,
} from './householdParts';

/** The wall's one shared view: the home's lights and blinds. */
const WALL_REF = 'homebox:lights';

/** The time now, moved on every quarter minute. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function HouseholdWall({ here: box }: { here: HomeBoxHere }) {
  const { tag } = useWebI18n();
  const o = useHouseholdOptions();
  const w = useHouseholdWords(o);
  const here = useHouseholdHere();
  const navigate = useNavigate();
  const now = useNow();
  useWakeLock(true);
  const shared = useSharedTargets(here, WALL_REF);
  const choice = useSharedChoice(here, WALL_REF, tag);
  const drop = useSharedLeave();
  const { said, say } = useAnnouncer();
  const [notice, setNotice] = useState<string | null>(null);
  const [asking, setAsking] = useState<SharedTileView | null>(null);
  const [busy, setBusy] = useState(false);
  const [expiryTick, setExpiryTick] = useState(0);
  const [restOpen, setRestOpen] = useState(false);
  const restId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const open = box.state.phase === 'open';
  const expiresAt = shared.data ? Date.parse(shared.data.page.expires) : Number.NaN;
  // Flip the wall to unavailable right when the projection expires instead of waiting for the 15 s clock tick.
  useEffect(() => {
    void expiryTick;
    if (!Number.isFinite(expiresAt)) return;
    const left = expiresAt - Date.now();
    if (left <= 0) return;
    const id = setTimeout(() => setExpiryTick((n) => n + 1), Math.min(left + 20, 60_000));
    return () => clearTimeout(id);
  }, [expiresAt, expiryTick]);
  // Clear the shared projection immediately if Home refuses access or removes this device.
  useEffect(() => {
    if (box.state.phase === 'refused' || (box.state.phase === 'closed' && box.state.why === 'removed'))
      drop();
  }, [box.state, drop]);
  const view = sharedScreenView({
    kind: 'wall',
    page: shared.data?.page ?? null,
    receivedAt: shared.data?.receivedAt ?? null,
    localNow: Date.now(),
    o,
    pending: choice.pending,
  });
  // Close an open confirmation sheet synchronously as soon as the session drops, the projection expires or the target moves on.
  const activeAsking = (() => {
    if (!asking || !open || view.state !== 'ready') return null;
    const current = view.tiles.find((t) => t.target === asking.target);
    return current?.action && current.revision === asking.revision ? asking : null;
  })();
  useEffect(() => {
    if (asking && !activeAsking) setAsking(null);
  }, [asking, activeAsking]);
  // The home's own clock, read as Home's other times are: 24 hours, in the home's time zone when it says it.
  const time = new Intl.DateTimeFormat(formatLocaleOf(tag), {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  }).format(now);

  const leave = () => {
    drop();
    void navigate({ to: box.base as never });
  };
  const confirm = async () => {
    const tile = activeAsking;
    if (!tile?.action || busy) return;
    setBusy(true);
    try {
      const out = await choice.choose({
        target: tile.target,
        revision: tile.revision,
        intent: tile.action.intent,
      });
      setAsking(null);
      setNotice(out.ok ? null : out.notice);
      say(out.ok ? out.announce : out.notice);
    } finally {
      setBusy(false);
    }
  };
  const check = async () => {
    const text = await choice.check();
    setNotice(null);
    say(text);
  };

  const loading = !shared.data && !shared.isError;
  const failed = !shared.data && shared.isError;
  const ready = view.state === 'ready';
  const { tiles, rest } = sharedWallView(view.tiles, o.locale);
  const tileCard = (tile: SharedTileView) => (
    <section
      key={tile.target}
      className={cx(s.card, s.tile, tile.lit && s.glow)}
      data-household-tile={tile.label}
    >
      <Mark icon={tile.kind === 'blind' ? Blinds : Lightbulb} tone={tile.lit ? 'amber' : null} />
      <h2 className={s.tileLabel}>{tile.label}</h2>
      <strong className={s.tileValue}>{tile.value}</strong>
      {/* Without a reading the value says so already. */}
      {tile.hint === tile.value ? null : <p>{tile.hint}</p>}
      {open && tile.action ? (
        <Button label={tile.action.spoken} onClick={() => setAsking(tile)} disabled={busy}>
          {tile.action.label}
        </Button>
      ) : open && tile.pending ? (
        <Button icon={RefreshCw} onClick={() => void check()}>
          {w.act.check}
        </Button>
      ) : null}
    </section>
  );

  return (
    <div className={s.wall} data-theme="dark" data-home-wall="" data-household-wall={view.state}>
      <main className={cx(s.root, s.wallPage)}>
        <header className={s.wallHead}>
          <h1 ref={titleRef} tabIndex={-1} className={s.wallTitle}>
            {view.title}
          </h1>
          {ready ? (
            <time className={s.wallTime} dateTime={now.toISOString()}>
              {time}
            </time>
          ) : null}
        </header>
        {loading ? (
          <Notice icon={RefreshCw} role="status">
            {w.state.loading}
          </Notice>
        ) : failed ? (
          <Notice
            icon={WifiOff}
            role="alert"
            action={<Button onClick={() => void shared.refetch()}>{w.act.retry}</Button>}
          >
            {w.state.error}
          </Notice>
        ) : !ready ? (
          <Notice icon={LockKeyhole} data="unavailable">
            {view.note ?? w.shared.unavailable}
          </Notice>
        ) : (
          <>
            {notice ? (
              <Notice icon={CircleCheck} data="said">
                {notice}
              </Notice>
            ) : null}
            <div className={s.wallBar}>
              <div className={s.kicker}>{view.heading}</div>
              {view.stamp ? <span className={s.stamp}>{view.stamp}</span> : null}
            </div>
            {tiles.length || !rest ? <div className={s.tiles}>{tiles.map(tileCard)}</div> : null}
            {rest ? (
              <div className={cx(wall.rest, !tiles.length && wall.alone)} data-household-wall-rest="">
                <button
                  type="button"
                  className={wall.line}
                  aria-expanded={restOpen}
                  aria-controls={restOpen ? restId : undefined}
                  onClick={() => setRestOpen(!restOpen)}
                >
                  {rest.line}
                  <Icon icon={ChevronDown} size={26} className={cx(wall.chevron, restOpen && wall.up)} />
                </button>
                {restOpen ? (
                  <div id={restId} className={cx(s.tiles, wall.small)}>
                    {rest.tiles.map(tileCard)}
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        )}
        <div className={s.actions}>
          <Button icon={LockKeyhole} onClick={leave}>
            {w.act.leaveWall}
          </Button>
        </div>
        <Announcer said={said} />
      </main>
      {activeAsking?.action ? (
        <Sheet
          open
          wall
          onClose={() => setAsking(null)}
          title={activeAsking.label}
          data="wall-confirm"
          actions={
            <>
              <Button onClick={() => setAsking(null)}>{w.act.cancel}</Button>
              <Button primary onClick={() => void confirm()} disabled={busy}>
                {activeAsking.action.label}
              </Button>
            </>
          }
        >
          <p>{activeAsking.action.confirm}</p>
        </Sheet>
      ) : null}
    </div>
  );
}
