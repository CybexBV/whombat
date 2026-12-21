/** A check-in belongs only to the open page and session. The details read the current row on every render. */
import { initialsFor, toneFor } from '@whombat/avatars';
import { HumanAvatar } from '@whombat/avatars/react';
import { formatHomePercent } from '@whombat/client/home-box';
import {
  type DashPeopleDraft,
  type DashPeopleRow,
  dashPeopleCanShare,
  fillWords,
  homeAlarmClock,
} from '@whombat/client/home-box-app';
import { useDashPeople } from '@whombat/client/home-box-app/react';
import {
  BatteryCharging,
  BatteryFull,
  BatteryLow,
  BatteryMedium,
  ChevronRight,
  ExternalLink,
  LocateFixed,
  LockKeyhole,
  MapPin,
  MapPinOff,
  Navigation,
  Radio,
  Send,
  Smartphone,
  Users,
} from 'lucide-react';
import {
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { useAppServicesOrNull } from '../../app/appServicesContext';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Input } from '../../components/Input';
import { Modal, ModalTitle } from '../../components/Modal';
import { useHomeAlarmPlace } from '../homeBox/HomeAlarm';
import { useHomeBoxHere } from '../homeBoxApp/context';
import { useDocumentVisible } from '../mobile/usePhoneSignIn';
import s from './DashboardPeople.module.css';
import { PeopleMap } from './DashboardPeopleMap';
import type { DashCtx } from './dashboardSections';
import { CardHead } from './dashParts';
import d from './HomeDashboards.module.css';

type Read = ReturnType<typeof useDashPeople>;
type Words = DashCtx['w']['people'];
type Point = NonNullable<DashPeopleDraft['point']>;
type CheckIn = NonNullable<DashPeopleRow['location']>;

export function People({ ctx, title }: { ctx: DashCtx; title: string | null }) {
  const name = title ?? ctx.w.people.label;
  // The widget gallery and both editor previews use these same sections. Never mount a live read there.
  if (!ctx.peopleActive)
    return (
      <section className={d.card} aria-label={name}>
        <CardHead icon={Users} title={name} sub={ctx.w.kinds.people.line} />
      </section>
    );
  return <LivePeople ctx={ctx} title={name} />;
}

function LivePeople({ ctx, title }: { ctx: DashCtx; title: string }) {
  const place = useHomeAlarmPlace();
  const foreground = useDocumentVisible();
  const read = useDashPeople(place, ctx.o, foreground, ctx.app);
  if (!foreground) return null;
  const w = ctx.w.people;
  const { status, rows } = read;
  const offline = status === 'offline' || status === 'error';
  const ready =
    !offline &&
    status !== 'loading' &&
    place?.connected &&
    place.session &&
    place.person &&
    place.person === read.person;
  const older = status === 'older' || !read.locationSupported;
  const count =
    ready && rows.length
      ? fillWords(w.count, {
          n: String(rows.filter((r) => r.state === 'home').length),
          all: String(rows.length),
        })
      : null;
  const retry = status === 'error' || (ready && (read.locationError || read.sensorError || read.liveError));
  return (
    <section className={cx(d.card, s.card)} aria-label={title} aria-busy={status === 'loading'}>
      <CardHead icon={Users} title={title} sub={count} />
      {status === 'loading' ? <p className={s.note}>{w.loading}</p> : null}
      {offline ? <p className={s.note}>{w.unavailable}</p> : null}
      {ready && status === 'empty' ? <p className={s.note}>{w.empty}</p> : null}
      {ready && read.liveSupported && !read.liveError && read.live?.locations.length ? (
        <PeopleMap
          key={JSON.stringify(['map', place.box, place.session, read.person])}
          box={place.box}
          data={read}
          w={w}
        />
      ) : null}
      {ready && rows.length ? (
        <div className={s.rows}>
          {rows.map((row) => (
            <Person key={`${place.box}:${place.session}:${row.person}`} row={row} read={read} ctx={ctx} />
          ))}
        </div>
      ) : null}
      {ready && read.liveSupported ? (
        <MyLiveLocation key={JSON.stringify([place.box, place.session, read.person])} read={read} ctx={ctx} />
      ) : null}
      {older && !offline && status !== 'loading' ? <p className={s.note}>{w.older}</p> : null}
      {ready && read.locationError ? <p className={s.note}>{w.locationError}</p> : null}
      {ready && read.sensorError ? <p className={s.note}>{w.sensorError}</p> : null}
      {retry ? (
        <Button className={s.retry} onClick={read.refresh}>
          {w.retry}
        </Button>
      ) : null}
      {place?.connected &&
      place.session &&
      place.person &&
      place.person === read.person &&
      (status === 'loading' || (ready && !older)) ? (
        <Sharing key={`${place.box}:${place.session}:${read.person}`} ctx={ctx} read={read} />
      ) : null}
    </section>
  );
}

function Face({ row }: { row: DashPeopleRow }) {
  return (
    <span className={s.face} aria-hidden="true">
      <HumanAvatar initials={initialsFor(row.name)} tone={toneFor(row.person)} size={36} />
      <i className={s.status} data-state={row.state} />
    </span>
  );
}

function Battery({ row, ctx }: { row: DashPeopleRow; ctx: DashCtx }) {
  const n = row.battery;
  if (n === null && !row.charging) return null;
  const w = ctx.w.people;
  const label = [n !== null && fillWords(w.battery, { n: String(n) }), row.charging && w.charging]
    .filter(Boolean)
    .join(' · ');
  const icon =
    row.charging || n === null ? BatteryCharging : n < 25 ? BatteryLow : n < 75 ? BatteryMedium : BatteryFull;
  return (
    <span className={s.battery} role="img" aria-label={label} title={label}>
      <Icon icon={icon} size={19} />
      {n !== null ? formatHomePercent(n, ctx.o.locale) : w.charging}
    </span>
  );
}

function withNumber(text: string, n: number) {
  return fillWords(text, { n: String(n) });
}

function Person({ row, read, ctx }: { row: DashPeopleRow; read: Read; ctx: DashCtx }) {
  const [open, setOpen] = useState(false);
  const w = ctx.w.people;
  const [editing, setEditing] = useState(false);
  const first = row.name.trim().split(/\s+/)[0] || row.name;
  const location =
    read.sharing && read.locationSupported && read.status !== 'older' && !read.locationError
      ? row.location
      : null;
  const fix =
    read.liveSupported && !read.liveError && (row.you || read.sharing)
      ? read.live?.locations.find((item) => item.person === row.person)
      : undefined;
  const state = w[row.state];
  const line = row.state === 'unknown' ? w.unknown : row.line;
  const eta = location?.etaRemainingMinutes || null;
  return (
    <>
      <button
        type="button"
        className={cx(d.lr, s.row)}
        data-dash-person={row.person}
        aria-haspopup="dialog"
        onClick={() => {
          setEditing(false);
          setOpen(true);
        }}
      >
        <Face row={row} />
        <span className={d.tx}>
          <span className={d.sr}>{row.name}</span>
          <b>
            <span aria-hidden="true">{first}</span>
            {row.you ? <span className={s.you}> · {w.you}</span> : null}
          </b>
          <small>
            {location ? (
              <>
                <span className={s.place}>
                  <Icon icon={MapPin} size={13} />
                  <bdi>{location.place ?? w.point}</bdi>
                </span>
                {eta == null ? <> · {state}</> : <span className={d.sr}>{line}</span>}
              </>
            ) : (
              line
            )}
            {eta != null ? <span className={s.eta}> · {withNumber(w.eta, eta)}</span> : null}
          </small>
          {fix && !row.you ? (
            <small>
              <span className={s.place}>
                <Icon icon={Radio} size={13} />
                {w.liveLabel} · {age(fix, w)}
              </span>
            </small>
          ) : null}
        </span>
        {!read.sensorError ? <Battery row={row} ctx={ctx} /> : null}
        <Icon icon={ChevronRight} size={16} />
      </button>
      {open ? (
        <Modal open onOpenChange={setOpen} className={s.dialog}>
          {editing && row.you && read.locationSupported && read.sharing && read.rows.some((r) => !r.you) ? (
            <>
              <ModalTitle className={s.title}>{location ? w.change : w.share}</ModalTitle>
              <ShareControls ctx={ctx} read={read} mine={location} close={() => setOpen(false)} />
            </>
          ) : (
            <>
              <div className={s.header}>
                <Face row={row} />
                <div>
                  <ModalTitle className={s.title}>{row.label}</ModalTitle>
                  <p>{line}</p>
                </div>
                {!read.sensorError ? <Battery row={row} ctx={ctx} /> : null}
              </div>
              {fix ? <LivePin fix={fix} ctx={ctx} /> : null}
              {location ? (
                <Location location={location} ctx={ctx} read={read} />
              ) : fix ? null : (
                <p>
                  {!read.locationSupported ? w.older : read.locationError ? w.locationError : w.noLocation}
                </p>
              )}
              {location?.point ? <MapAction point={location.point} w={w} /> : null}
              <div className={s.actions}>
                <Button onClick={() => setOpen(false)}>{w.close}</Button>
                {row.you && read.locationSupported && read.sharing && read.rows.some((r) => !r.you) ? (
                  <Button variant="primary" onClick={() => setEditing(true)}>
                    {location ? w.change : w.share}
                  </Button>
                ) : null}
              </div>
            </>
          )}
        </Modal>
      ) : null}
    </>
  );
}

function Location({ location, ctx, read }: { location: CheckIn; ctx: DashCtx; read: Read }) {
  const w = ctx.w.people;
  const names = read.rows.filter((r) => location.recipients?.includes(r.person)).map((r) => r.name);
  return (
    <div className={s.summary}>
      <strong>
        <Icon icon={MapPin} />
        <bdi>{location.place ?? w.point}</bdi>
      </strong>
      <p>
        {fillWords(w.time, { time: homeAlarmClock(location.at, ctx.o) })}
        {' · '}
        {withNumber(w.left, location.remainingMinutes)}
      </p>
      {location.etaRemainingMinutes ? <p>{withNumber(w.eta, location.etaRemainingMinutes)}</p> : null}
      {location.point ? <p>{withNumber(w.accuracy, Math.ceil(location.point.accuracyM))}</p> : null}
      {names.length ? <p>{fillWords(w.sharedWith, { names: names.join(', ') })}</p> : null}
    </div>
  );
}

function MapAction({ point, w }: { point: Point; w: Words }) {
  const note = useId();
  const [error, setError] = useState(false);
  function open() {
    if (document.visibilityState !== 'visible') return;
    const { latitude, longitude } = point;
    // Keep coordinates out of the DOM and speculative link previews. The browser only gets this URL on click.
    try {
      window.open(
        `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=16/${latitude}/${longitude}`,
        '_blank',
        'noopener,noreferrer',
      );
    } catch {
      setError(true);
    }
  }
  return (
    <div className={s.map}>
      <p id={note}>{w.mapNote}</p>
      <Button aria-describedby={note} onClick={open} iconEnd={<Icon icon={ExternalLink} />}>
        {w.map}
      </Button>
      {error ? <p role="alert">{w.mapError}</p> : null}
    </div>
  );
}

function Sharing({ ctx, read }: { ctx: DashCtx; read: Read }) {
  const [open, setOpen] = useState(false);
  const w = ctx.w.people;
  const mine = read.sharing && !read.locationError ? read.rows.find((row) => row.you)?.location : null;
  const others = read.rows.some((row) => !row.you);
  const title = mine ? w.change : !others && !read.sharing ? w.sharePresence : w.share;
  if (read.status !== 'loading' && read.sharing && !others && !mine && !read.locationError) return null;
  return (
    <>
      {read.status !== 'loading' ? (
        <button
          type="button"
          className={s.share}
          aria-haspopup="dialog"
          data-dash-share=""
          onClick={() => setOpen(true)}
        >
          <Icon icon={Navigation} size={16} />
          {title}
          {mine ? <span>{withNumber(w.left, mine.remainingMinutes)}</span> : null}
        </button>
      ) : null}
      {open ? (
        <Modal open onOpenChange={setOpen} className={s.dialog}>
          <ModalTitle className={s.title}>{title}</ModalTitle>
          {read.status === 'loading' ? (
            <p role="status">{w.loading}</p>
          ) : (
            <ShareControls read={read} ctx={ctx} mine={mine} close={() => setOpen(false)} />
          )}
        </Modal>
      ) : null}
    </>
  );
}

function ShareControls({
  read,
  ctx,
  mine,
  close,
}: {
  read: Read;
  ctx: DashCtx;
  mine: CheckIn | null | undefined;
  close: () => void;
}) {
  const w = ctx.w.people;
  const [attempted, setAttempted] = useState(false);
  const [stopping, setStopping] = useState(false);
  const failure =
    read.failure === 'invalid_input' ? w.invalid : read.failure === 'not_allowed' ? w.notAllowed : w.failed;
  const error = attempted && read.failure && !read.pending ? <p role="alert">{failure}</p> : null;
  const cancel = <Button onClick={close}>{w.cancel}</Button>;
  const recipients = read.rows.filter((row) => !row.you);
  async function save(change: () => Promise<boolean>, closeAfter = true) {
    if (read.pending || document.visibilityState !== 'visible') return;
    setAttempted(true);
    if ((await change()) && closeAfter) close();
  }
  if (!read.sharing)
    return (
      <>
        <p>{w.presenceNote}</p>
        {error}
        <div className={s.actions}>
          {cancel}
          <Button
            variant="primary"
            disabled={read.pending}
            onClick={() => void save(() => read.setSharing(true), false)}
          >
            {w.sharePresence}
          </Button>
        </div>
      </>
    );
  return (
    <>
      {mine ? <Location location={mine} ctx={ctx} read={read} /> : null}
      {read.locationError ? <p role="alert">{w.locationError}</p> : null}
      {mine || read.locationError || stopping ? (
        <Button
          className={s.stop}
          disabled={read.pending}
          iconStart={<Icon icon={MapPinOff} />}
          data-dash-stop=""
          onClick={() => {
            setStopping(true);
            void save(read.clearLocation);
          }}
        >
          {w.stop}
        </Button>
      ) : null}
      {read.locationError || !recipients.length ? (
        <>
          {!read.locationError ? <p>{w.noRecipients}</p> : null}
          {error}
          <div className={s.actions}>
            {cancel}
            {read.locationError ? <Button onClick={read.refresh}>{w.retry}</Button> : null}
          </div>
        </>
      ) : (
        <Draft
          w={w}
          read={read}
          recipients={recipients}
          onSend={(draft) => void save(() => read.setLocation(draft))}
          cancel={cancel}
          error={error}
        />
      )}
    </>
  );
}

type Pin = Point | 'finding' | 'failed' | null;
function Draft({
  w,
  read,
  recipients,
  onSend,
  cancel,
  error,
}: {
  w: Words;
  read: Read;
  recipients: DashPeopleRow[];
  onSend: (draft: DashPeopleDraft) => void;
  cancel: ReactNode;
  error: ReactNode;
}) {
  const services = useAppServicesOrNull();
  // Standalone Home can receive the fixture hub directly, without the app services provider.
  // Only that hub offers a handover rehearsal.
  const here = useHomeBoxHere();
  const canLocate = !!here && !here.hub.handover && !services?.fixtures && !services?.demo;
  const [place, setPlace] = useState('');
  const [pin, setPin] = useState<Pin>(null);
  const [eta, setEta] = useState('');
  const [durationMinutes, setDuration] = useState<15 | 60>(15);
  const [selected, setSelected] = useState<string[]>([]);
  const durationGroup = useId();
  const placeId = useId();
  const etaId = useId();
  // Losing access clears the choice, even if the person later shares presence again.
  useEffect(() => {
    const eligible = selected.filter((id) => read.rows.some((r) => !r.you && r.person === id));
    if (eligible.length !== selected.length) setSelected(eligible);
  }, [selected, read.rows]);
  const addPin = useRef<HTMLButtonElement>(null);
  const point = canLocate && pin && typeof pin === 'object' ? pin : null;
  const finding = pin === 'finding';
  const draft: DashPeopleDraft = {
    recipients: selected,
    durationMinutes,
    ...(place.trim() ? { place: place.trim() } : {}),
    ...(point ? { point } : {}),
    ...(eta ? { etaMinutes: /^\d+$/.test(eta) ? Number(eta) : Number.NaN } : {}),
  };
  const valid = dashPeopleCanShare(draft, read.rows);
  function locate() {
    if (finding || !canLocate || document.visibilityState !== 'visible') return;
    setPin('finding');
    // A one-shot fix cannot be cancelled. Forget a late result if this dialog or session has gone away.
    const finish = (result: Pin) => {
      if (addPin.current?.isConnected && document.visibilityState === 'visible') setPin(result);
    };
    try {
      navigator.geolocation.getCurrentPosition(
        ({ coords: { latitude, longitude, accuracy } }) => {
          if (
            !Number.isFinite(accuracy) ||
            accuracy < 0 ||
            accuracy > 100_000 ||
            !Number.isFinite(latitude) ||
            Math.abs(latitude) > 90 ||
            !Number.isFinite(longitude) ||
            Math.abs(longitude) > 180
          )
            return finish('failed');
          finish({ latitude, longitude, accuracyM: accuracy });
        },
        () => finish('failed'),
        { maximumAge: 0, timeout: 12_000, enableHighAccuracy: true },
      );
    } catch {
      finish('failed');
    }
  }
  return (
    <>
      <p>{w.privacy}</p>
      <Recipients
        pending={read.pending}
        legend={w.with}
        recipients={recipients}
        selected={selected}
        setSelected={setSelected}
      />
      <div className={s.fields}>
        <label htmlFor={placeId}>
          {w.place}
          <Input
            id={placeId}
            autoComplete="off"
            spellCheck={false}
            autoCorrect="off"
            data-dash-place=""
            placeholder={w.example}
            maxLength={80}
            value={place}
            disabled={read.pending}
            onChange={(event) => setPlace(event.currentTarget.value)}
          />
        </label>
        {canLocate ? (
          <div className={s.pin}>
            {point ? (
              <>
                <span role="status">
                  <Icon icon={MapPin} />
                  {withNumber(w.accuracy, Math.ceil(point.accuracyM))}
                </span>
                <Button disabled={read.pending} onClick={() => setPin(null)}>
                  {w.removePin}
                </Button>
              </>
            ) : (
              <Button
                ref={addPin}
                iconStart={<Icon icon={LocateFixed} />}
                disabled={finding || read.pending}
                onClick={locate}
              >
                {finding ? w.locating : w.pin}
              </Button>
            )}
            {pin === 'failed' ? <p role="alert">{w.failedPin}</p> : null}
          </div>
        ) : null}
      </div>
      <label className={s.time} htmlFor={etaId}>
        {w.etaLabel}
        <Input
          id={etaId}
          inputMode="numeric"
          autoComplete="off"
          data-dash-eta=""
          value={eta}
          disabled={read.pending}
          onChange={(event) => setEta(event.currentTarget.value)}
        />
      </label>
      <fieldset className={s.duration} disabled={read.pending}>
        <legend>{w.duration}</legend>
        {([15, 60] as const).map((value) => (
          <label key={value}>
            <input
              type="radio"
              name={durationGroup}
              checked={durationMinutes === value}
              onChange={() => setDuration(value)}
            />
            {value === 15 ? w.short : w.long}
          </label>
        ))}
      </fieldset>
      {error ||
        (!valid && selected.length && (place.trim() || point) ? <p role="alert">{w.invalid}</p> : null)}
      <div className={s.actions}>
        {cancel}
        <Button
          variant="primary"
          data-dash-send=""
          iconStart={<Icon icon={Send} />}
          disabled={read.pending || finding || !valid}
          onClick={() => onSend(draft)}
        >
          {w.send}
        </Button>
      </div>
    </>
  );
}

function Recipients({
  pending,
  legend,
  recipients,
  selected,
  setSelected,
}: {
  pending: boolean;
  legend: string;
  recipients: DashPeopleRow[];
  selected: string[];
  setSelected: Dispatch<SetStateAction<string[]>>;
}) {
  return (
    <fieldset className={s.recipients} disabled={pending}>
      <legend>{legend}</legend>
      {recipients.map((r) => (
        <label key={r.person}>
          <input
            type="checkbox"
            data-dash-recipient={r.person}
            checked={selected.includes(r.person)}
            onChange={(event) => {
              const checked = event.currentTarget.checked;
              setSelected((ids) => (checked ? [...ids, r.person] : ids.filter((id) => id !== r.person)));
            }}
          />
          <HumanAvatar initials={initialsFor(r.name)} tone={toneFor(r.person)} size={26} />
          <bdi>{r.name}</bdi>
        </label>
      ))}
    </fieldset>
  );
}

type LiveFix = NonNullable<Read['live']>['locations'][number];
function age(fix: LiveFix, w: Words) {
  return fix.ageMinutes ? withNumber(w.liveAge, fix.ageMinutes) : w.liveNow;
}

function LivePin({ fix, ctx }: { fix: LiveFix; ctx: DashCtx }) {
  const w = ctx.w.people;
  return (
    <>
      <div className={s.summary}>
        <strong>
          <Icon icon={Radio} />
          {w.liveLabel}
        </strong>
        <p>
          {age(fix, w)} · {homeAlarmClock(fix.at, ctx.o)}
        </p>
        <p>{withNumber(w.accuracy, Math.ceil(fix.point.accuracyM))}</p>
      </div>
      <MapAction point={fix.point} w={w} />
    </>
  );
}

function MyLiveLocation({ read, ctx }: { read: Read; ctx: DashCtx }) {
  const w = ctx.w.people;
  const [open, setOpen] = useState(false);
  const fix = read.live?.locations.find((row) => row.person === read.person);
  const recipients = read.live?.recipients ?? [];
  const names = read.rows.filter((r) => recipients.includes(r.person)).map((r) => r.name);
  const privacy = names.length ? fillWords(w.sharedWith, { names: names.join(', ') }) : w.livePrivate;
  if (read.liveError)
    return (
      <p className={s.note} role="alert">
        {w.liveError}
      </p>
    );
  if (!read.live) return null;
  if (!fix)
    return (
      <div className={cx(d.lr, s.live)}>
        <span className={s.beacon}>
          <Icon icon={Smartphone} size={19} />
        </span>
        <span className={d.tx}>
          <b>{w.liveTitle}</b>
          <small>{w.liveWeb}</small>
        </span>
      </div>
    );
  return (
    <>
      <button
        type="button"
        className={cx(d.lr, s.live)}
        aria-haspopup="dialog"
        data-dash-live=""
        onClick={() => setOpen(true)}
      >
        <span className={s.beacon}>
          <Icon icon={Radio} size={20} />
        </span>
        <span className={d.tx}>
          <b>{w.liveTitle}</b>
          <small>
            {age(fix, w)} · {withNumber(w.accuracy, Math.ceil(fix.point.accuracyM))}
          </small>
        </span>
        <span className={s.privacy}>
          <Icon icon={names.length ? Users : LockKeyhole} size={14} />
          {privacy}
        </span>
        <Icon icon={ChevronRight} size={16} />
      </button>
      {open ? (
        <Modal open onOpenChange={setOpen} className={s.dialog}>
          <ModalTitle className={s.title}>{w.liveTitle}</ModalTitle>
          <LivePin fix={fix} ctx={ctx} />
          <LiveAudience
            key={JSON.stringify([recipients, read.rows.map((r) => r.person)])}
            read={read}
            privacy={privacy}
            w={w}
            close={() => setOpen(false)}
          />
        </Modal>
      ) : null}
    </>
  );
}

function LiveAudience({
  read,
  privacy,
  w,
  close,
}: {
  read: Read;
  privacy: string;
  w: Words;
  close: () => void;
}) {
  const recipients = read.rows.filter((r) => !r.you);
  const initial = read.live?.recipients ?? [];
  const [selected, setSelected] = useState(initial);
  const [failed, setFailed] = useState(false);
  const eligible = read.sharing && recipients.length > 0;
  const changed = selected.length !== initial.length || selected.some((id) => !initial.includes(id));
  async function save(ids: string[]) {
    if (document.visibilityState !== 'visible' || read.pending) return;
    setFailed(false);
    if (await read.setLiveRecipients?.(ids)) close();
    else setFailed(true);
  }
  return (
    <>
      <strong>{privacy}</strong>
      {eligible ? (
        <>
          <Recipients
            pending={read.pending}
            legend={w.liveAudience}
            recipients={recipients}
            selected={selected}
            setSelected={setSelected}
          />
          <p>{w.liveSharedInfo}</p>
        </>
      ) : (
        <p>{w.liveInvite}</p>
      )}
      {failed ? <p role="alert">{w.failed}</p> : null}
      <div className={s.actions}>
        <Button onClick={close}>{w.close}</Button>
        {initial.length ? (
          <Button disabled={read.pending} onClick={() => void save([])}>
            {w.liveClear}
          </Button>
        ) : null}
        {eligible && (selected.length || !initial.length) ? (
          <Button
            variant="primary"
            disabled={!changed || !selected.length || read.pending}
            onClick={() => void save(selected)}
          >
            {w.liveSave}
          </Button>
        ) : null}
      </div>
    </>
  );
}
