/**
 * Who's home, on a dashboard: the answer first, the people at home as portraits, and everybody else with where they
 * are and, from halfway, about when they'll be home. The details read the current row on every render.
 */
import {
  type DashPeopleRow,
  fillWords,
  firstName,
  homeAlarmClock,
  type PeopleCardWords,
  peopleCard,
  peopleCardWords,
  peopleElsewhere,
  peopleLeft,
  peopleStatus,
} from '@whombat/client/home-box-app';
import { useDashPeople } from '@whombat/client/home-box-app/react';
import { Clock3, House, Settings2, Smartphone, Users } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { useWebI18n } from '../../i18n/provider';
import { useHomeAlarmPlace } from '../homeBox/HomeAlarm';
import { useDocumentVisible } from '../mobile/usePhoneSignIn';
import s from './DashboardPeople.module.css';
import { LivePin, PlaceMap } from './DashboardPeopleMap';
import type { DashCtx } from './dashboardSections';
import { CardHead } from './dashParts';
import d from './HomeDashboards.module.css';
import { PeopleSettings } from './PeopleSettings';
import {
  Battery,
  batteryLow,
  OutRow,
  type PeopleCtx,
  type PeopleProps,
  Portrait,
  SheetHead,
  StatusIcon,
  Way,
} from './peopleParts';

export function People({ ctx, title }: { ctx: DashCtx; title: string | null }) {
  const { t } = useWebI18n();
  const name = title ?? t('peopleWeb.title');
  // The widget gallery and both editor previews use these same sections. Never mount a live read there.
  if (!ctx.peopleActive)
    return (
      <section className={d.card} aria-label={name}>
        <CardHead icon={Users} title={name} sub={ctx.w.kinds.people.line} />
      </section>
    );
  return <LivePeople ctx={ctx} title={name} own={title !== null} />;
}

export function LivePeople({
  ctx,
  title,
  own = false,
  settings = false,
}: {
  ctx: PeopleCtx;
  title: string;
  /** The person gave the card this title: it stays, above the answer. */
  own?: boolean;
  settings?: boolean;
}) {
  const place = useHomeAlarmPlace();
  const foreground = useDocumentVisible();
  const read = useDashPeople(place, ctx.o, foreground, ctx.app);
  const [open, setOpen] = useState<string | null>(null);
  if (!foreground) return null;
  const w = ctx.w.people;
  const words = peopleCardWords(ctx.o.locale);
  const { status, rows } = read;
  const offline = status === 'offline' || status === 'error';
  const mine =
    !offline &&
    status !== 'older' &&
    !!place?.connected &&
    !!place.session &&
    !!place.person &&
    place.person === read.person;
  // A dialog belongs to this box, session and person. Any other starts closed.
  const scope = mine ? `${place.box}:${place.session}:${place.person}` : '';
  const ready = status === 'ready' || status === 'empty';
  const card = ready && !settings ? peopleCard(rows, ctx.o) : null;
  const person = open?.startsWith(`${scope}/`) ? open.slice(scope.length + 1) : null;
  const show = (id: string | null) => setOpen(id && scope ? `${scope}/${id}` : null);
  const ownDetails = person !== null && person === read.person;
  const chosen = person && !ownDetails ? rows.find((r) => r.person === person) : undefined;
  const retry = status === 'error' || (mine && ready && (read.sensorError || read.liveError));
  return (
    <section className={cx(d.card, s.card)} aria-label={title} aria-busy={status === 'loading'}>
      <div className={s.head}>
        <div>
          {own && card ? <small>{title}</small> : null}
          <h3>{card?.title ?? title}</h3>
          {card?.sub ? <p>{card.sub}</p> : null}
        </div>
        {mine && !settings ? (
          <button
            type="button"
            className={s.round}
            aria-haspopup="dialog"
            aria-label={words.settings.title}
            title={words.settings.title}
            data-dash-settings=""
            onClick={() => show('settings')}
          >
            <Icon icon={Settings2} size={18} />
          </button>
        ) : null}
      </div>
      {status === 'loading' && !(settings && read.places) ? <p className={s.note}>{w.loading}</p> : null}
      {offline ? <p className={s.note}>{w.unavailable}</p> : null}
      {status === 'older' ? <p className={s.note}>{w.older}</p> : null}
      {status === 'empty' && !settings ? <p className={s.note}>{w.empty}</p> : null}
      {mine && settings ? (
        <div className={cx(s.dialog, s.inline)} key={scope}>
          <PeopleSettings ctx={ctx} box={place.box} read={read} />
        </div>
      ) : null}
      {card ? (
        <Household
          card={card}
          read={read}
          ctx={ctx}
          words={words}
          show={mine ? (row) => show(row.person) : null}
          open={person}
        />
      ) : null}
      {mine && ready && read.changePlaces && !read.places && read.failure === 'not_allowed' ? (
        <p className={s.note}>{w.notAllowed}</p>
      ) : null}
      {mine && read.liveError ? (
        <p role="alert" className={s.note}>
          {w.liveError}
        </p>
      ) : null}
      {mine && read.sensorError ? <p className={s.note}>{w.sensorError}</p> : null}
      {retry ? (
        <Button className={s.retry} onClick={read.refresh}>
          {w.retry}
        </Button>
      ) : null}
      {mine && (person === 'settings' || ownDetails) ? (
        <Modal open onOpenChange={() => show(null)} className={s.dialog}>
          <SheetHead w={w} close={() => show(null)}>
            <ModalTitle className={s.title}>{words.settings.title}</ModalTitle>
          </SheetHead>
          <PeopleSettings
            ctx={ctx}
            box={place.box}
            read={read}
            ownDetails={ownDetails}
            close={() => show(null)}
          />
        </Modal>
      ) : null}
      {mine && chosen ? (
        <Modal open onOpenChange={() => show(null)} className={s.dialog}>
          <Details
            row={chosen}
            read={read}
            ctx={ctx}
            box={place.box}
            words={words}
            close={() => show(null)}
          />
        </Modal>
      ) : null}
    </section>
  );
}

function Household({
  card,
  read,
  ctx,
  words,
  show,
  open,
}: {
  card: NonNullable<ReturnType<typeof peopleCard>>;
  read: PeopleProps['read'];
  ctx: PeopleCtx;
  words: PeopleCardWords;
  /** Null where nobody is signed in on this card: it only reads. */
  show: ((row: DashPeopleRow) => void) | null;
  open: string | null;
}) {
  const { home, out } = card;
  const button = (row: DashPeopleRow) => ({
    type: 'button' as const,
    'data-dash-person': row.person,
    'aria-haspopup': 'dialog' as const,
    'aria-expanded': open === row.person,
    disabled: !show,
    onClick: () => show?.(row),
    'aria-label': [
      row.label,
      peopleStatus(row, ctx.o).line,
      !read.sensorError && batteryLow(row) && fillWords(ctx.w.people.battery, { n: String(row.battery) }),
    ]
      .filter(Boolean)
      .join(', '),
  });
  return (
    <div className={s.people} data-home={Math.min(3, home.length)} data-out={Math.min(2, out.length)}>
      {home.length ? (
        <div className={s.homes}>
          {home.map((row) => {
            const { when, line } = peopleStatus(row, ctx.o);
            return (
              <button
                key={row.person}
                className={s.tile}
                data-plain={!row.photo || undefined}
                {...button(row)}
              >
                <Portrait row={row} />
                <b>
                  <bdi>{firstName(row.name)}</bdi>
                  {row.you ? <small> · {words.you}</small> : null}
                </b>
                <span className={s.status}>
                  <Icon icon={House} size={15} />
                  <span className={s.long}>{line}</span>
                  <span className={s.short}>
                    {when ? fillWords(words.sinceOnly, { time: when.time }) : line}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
      {out.length ? (
        <div className={s.outs}>
          {out.map((row) => (
            <button
              key={row.person}
              className={s.cell}
              data-near={row.expected ? '' : undefined}
              data-lost={row.state === 'unknown' || undefined}
              {...button(row)}
            >
              <OutRow row={row} o={ctx.o} w={words} now={read.now} sensors={!read.sensorError} />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Details({
  row,
  read,
  ctx,
  box,
  words,
  close,
}: PeopleProps & { row: DashPeopleRow; words: PeopleCardWords; close: () => void }) {
  const w = ctx.w.people;
  const status = peopleStatus(row, ctx.o);
  const fix =
    read.liveSupported && !read.liveError && read.sharing
      ? read.live?.locations.find((item) => item.person === row.person)
      : undefined;
  const note =
    status.kind === 'left'
      ? fillWords(words.detail.waiting, { name: firstName(row.name) })
      : !fix && peopleElsewhere(row, read.places)
        ? words.detail.noPlace
        : null;
  const battery = !read.sensorError && (row.battery !== null || row.charging);
  return (
    <>
      <SheetHead w={w} close={close}>
        <Portrait row={row} className={s.face} />
        <div className={s.name}>
          <ModalTitle className={s.title}>{row.name}</ModalTitle>
          <p className={s.line}>
            {status.kind === 'arriving' || status.kind === 'unknown' ? null : (
              <StatusIcon row={row} o={ctx.o} size={17} />
            )}
            {status.line}
          </p>
        </div>
      </SheetHead>
      {row.expected ? (
        <div className={s.trip} role="img" aria-label={words.detail.way}>
          <Way row={row} now={read.now} />
          <div className={s.ends}>
            <span>{peopleLeft(row, ctx.o)}</span>
            <span>{fillWords(words.detail.about, { time: homeAlarmClock(row.expected, ctx.o) })}</span>
          </div>
        </div>
      ) : null}
      {note ? (
        <p className={s.line}>
          <Icon icon={Clock3} size={17} />
          {note}
        </p>
      ) : null}
      {fix ? (
        <LivePin person={fix.person} read={read} ctx={ctx} box={box} photo={row.photo} />
      ) : row.place && read.person ? (
        <PlaceMap box={box} person={read.person} center={row.place} radius={row.place.radiusM} w={w} />
      ) : null}
      {row.device || battery ? (
        <div className={s.phone}>
          <Icon icon={Smartphone} />
          {row.device}
          <span className={s.spacer} />
          {battery ? <Battery row={row} ctx={ctx} /> : null}
        </div>
      ) : null}
    </>
  );
}
