/**
 * Home modes and who's home on a Whombat Home's Rooms (Home API 2.8; docs/decisions/home.md): the mode, since when and
 * who or what set it, one tap to change it and the guests switch; beside it who's home among the people who share it,
 * the person's own sharing switch with what it shares, and home or away by hand. Only when the Home box speaks 2.8.
 * The phone's location is the phone's: here a line says where to turn it on.
 */
import { initialsFor, toneFor } from '@whombat/avatars';
import { HumanAvatar } from '@whombat/avatars/react';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  homeModesSpoken,
  homeModesWords,
  homeModeView,
  homePresenceSpoken,
  homePresenceView,
  type PlaceMode,
  type PresenceState,
} from '@whombat/client/home-box-app';
import {
  useHomeMode,
  useHomeModeSet,
  useHomePresence,
  useHomePresenceChanges,
} from '@whombat/client/home-box-app/react';
import { DoorOpen, House, type LucideIcon, Luggage, Moon } from 'lucide-react';
import { useId } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { SegmentedControl } from '../../components/SegmentedControl';
import { StatusDot } from '../../components/StatusDot';
import { useToast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import type { HomeBoxHere } from '../homeBoxApp/context';
import m from './HomeModes.module.css';
import styles from './HomeSection.module.css';

const MODE_ICONS: Record<PlaceMode, LucideIcon> = {
  home: House,
  away: DoorOpen,
  night: Moon,
  holiday: Luggage,
};
const STATE_TONE: Record<PresenceState, 'ok' | 'mut'> = { home: 'ok', away: 'mut', unknown: 'mut' };

/** The two cards, side by side on a wide screen; nothing on a Home box before 2.8. */
export function HomeModes({ here, o }: { here: HomeBoxHere; o: HomeViewOptions }) {
  const api = here.state.phase === 'open' ? here.state.api : here.version;
  const modes = homeModesSpoken(api);
  const presence = homePresenceSpoken(api);
  if (!modes && !presence) return null;
  const person = here.state.phase === 'open' ? here.state.you.person : null;
  return (
    <div className={styles.two} data-home-modes="">
      {modes ? <ModeCard here={here} o={o} person={person} /> : null}
      {presence ? <WhosHomeCard here={here} o={o} person={person} /> : null}
    </div>
  );
}

function ModeCard({ here, o, person }: { here: HomeBoxHere; o: HomeViewOptions; person: string | null }) {
  const w = homeModesWords(o.locale).mode;
  const toast = useToast();
  const mode = useHomeMode(here.app);
  const set = useHomeModeSet(here.app);
  if (!mode.data) return null;
  const view = homeModeView(mode.data, { ...o, person });
  const change = (input: { mode?: PlaceMode; guests?: boolean }) =>
    set.mutate(input, { onError: () => toast.show(w.failed) });
  return (
    <section className={styles.card} data-home-mode={view.mode} aria-label={w.label}>
      <div className={styles.ch}>
        <span className={cx(styles.ic, view.mode === 'home' && styles.lit)} aria-hidden="true">
          <Icon icon={MODE_ICONS[view.mode]} size={18} />
        </span>
        <div className={styles.chText}>
          <h3>{view.label}</h3>
          <small>{view.line}</small>
        </div>
      </div>
      <div className={styles.pad}>
        <SegmentedControl
          label={w.label}
          variant="soft"
          role="radiogroup"
          className={m.modes}
          value={view.mode}
          disabled={here.state.phase !== 'open' || set.isPending}
          options={view.options.map((x) => ({ value: x.mode, label: x.label }))}
          onChange={(next) => change({ mode: next })}
        />
      </div>
      <SwitchRow
        title={w.guests}
        line={w.guestsLine}
        checked={view.guests}
        disabled={here.state.phase !== 'open' || set.isPending}
        onChange={(guests) => change({ guests })}
        data="home-guests"
      />
    </section>
  );
}

function WhosHomeCard({ here, o, person }: { here: HomeBoxHere; o: HomeViewOptions; person: string | null }) {
  const words = homeModesWords(o.locale);
  const w = words.presence;
  const toast = useToast();
  const presence = useHomePresence(here.app);
  const change = useHomePresenceChanges(here.app);
  if (!presence.data) return null;
  const view = homePresenceView(presence.data, { ...o, person });
  const failed = { onError: () => toast.show(w.failed) };
  const busy = here.state.phase !== 'open' || change.share.isPending || change.report.isPending;
  return (
    <section className={styles.card} data-home-presence="" aria-label={w.title}>
      <div className={styles.ch}>
        <div className={styles.chText}>
          <h3>{w.title}</h3>
        </div>
      </div>
      {view.rows.length === 0 ? (
        <p className={cx(styles.pad, styles.txt, styles.muted)}>{w.empty}</p>
      ) : (
        <ul className={m.people}>
          {view.rows.map((row) => (
            <li key={row.person} className={cx(styles.lr, m.row)} data-presence-state={row.state}>
              <HumanAvatar initials={initialsFor(row.name)} tone={toneFor(row.person)} size={32} />
              <span className={styles.tx}>
                <b>{row.label}</b>
                <small>{row.line}</small>
              </span>
              <StatusDot tone={STATE_TONE[row.state]} size={8} label={words.presence.states[row.state]} />
            </li>
          ))}
        </ul>
      )}
      <div className={m.own}>
        <SwitchRow
          first
          title={w.share}
          line={view.sharing ? `${w.shareLine} ${w.shareOffLine}` : w.shareLine}
          checked={view.sharing}
          disabled={busy}
          onChange={(sharing) => change.share.mutate({ sharing }, failed)}
          data="presence-share"
        />
        {view.sharing ? (
          <div className={cx(styles.lr, m.row, m.lined)}>
            <span className={styles.tx}>
              <b>{w.setYourself}</b>
            </span>
            <SegmentedControl
              label={w.setYourself}
              size="sm"
              role="radiogroup"
              value={view.own ?? 'unknown'}
              disabled={busy}
              options={[
                { value: 'home', label: w.iAmHome },
                { value: 'away', label: w.iAmAway },
              ]}
              onChange={(at) => {
                if (at === 'home' || at === 'away') change.report.mutate({ at, via: 'manual' }, failed);
              }}
            />
          </div>
        ) : null}
        <p className={m.phone}>{words.location.webLine}</p>
      </div>
    </section>
  );
}

/** A row with its words and a switch, the whole row its label. */
function SwitchRow({
  title,
  line,
  checked,
  disabled,
  onChange,
  first = false,
  data,
}: {
  title: string;
  line: string;
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
  first?: boolean;
  /** The row's test hook (`data-<data>`). */
  data: string;
}) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className={cx(styles.lr, m.row, first ? styles.first : m.lined)}
      {...{ [`data-${data}`]: '' }}
    >
      <span className={styles.tx}>
        <b>{title}</b>
        <small>{line}</small>
      </span>
      <Toggle id={id} size="sm" checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </label>
  );
}
