/** What the household sees of you: your own row as they see it, three choices, and what belongs to them. */
import { initialsFor, toneFor } from '@whombat/avatars';
import { HumanAvatar } from '@whombat/avatars/react';
import { type DashPeopleRow, fillWords, peopleCardWords } from '@whombat/client/home-box-app';
import { type DashPeople, useHomePortrait } from '@whombat/client/home-box-app/react';
import { ChevronDown, ChevronRight, EyeOff, LockKeyhole } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { ToggleRow } from '../../components/Toggle';
import { useWebI18n } from '../../i18n/provider';
import { useHomeAlarmPlace } from '../homeBox/HomeAlarm';
import s from './DashboardPeople.module.css';
import { LivePin } from './DashboardPeopleMap';
import { PeoplePhoto } from './PeoplePhoto';
import { PeoplePlaces, Visits } from './PeoplePlaces';
import { OutRow, type PeopleProps, type PeopleWords, Portrait } from './peopleParts';

type Mode = 'place' | 'home' | 'nothing';

function privacy(read: DashPeople, w: PeopleWords) {
  const names = read.rows.filter((r) => read.live?.recipients.includes(r.person)).map((r) => r.name);
  return names.length ? fillWords(w.sharedWith, { names: names.join(', ') }) : w.livePrivate;
}

export function PeopleSettings({
  read,
  ctx,
  box,
  ownDetails = false,
  close,
}: PeopleProps & { ownDetails?: boolean; close?: () => void }) {
  const { t } = useWebI18n();
  const w = ctx.w.people;
  const words = peopleCardWords(ctx.o.locale);
  const fix = !read.liveError && read.live?.locations.find((r) => r.person === read.person);
  const self = read.rows.find((r) => r.you);
  const settings = read.places?.settings;
  const place = useHomeAlarmPlace();
  const personal = useHomePortrait(settings && !self && place?.person === read.person ? place : null);
  const [failed, setFailed] = useState(false);
  const [audience, setAudience] = useState(false);
  const [more, setMore] = useState(false);
  /** The choice just made, until the Home box has answered with what it is now. */
  const [wanted, setWanted] = useState<{ mode: Mode; saved: boolean } | null>(null);
  const group = useId();
  const actual: Mode = !read.sharing ? 'nothing' : settings?.sharing ? 'place' : 'home';
  const mode = wanted?.mode ?? actual;
  const settled = read.status === 'ready' || read.status === 'empty';
  const busy = read.pending || !settled || wanted !== null;
  useEffect(() => {
    if (wanted?.saved && settled && !read.pending) setWanted(null);
  }, [wanted, settled, read.pending]);
  async function save(change: Promise<boolean> | undefined) {
    setFailed(false);
    const ok = !!(await change);
    setFailed(!ok);
    return ok;
  }
  async function choose(next: Mode) {
    if (busy || next === actual || document.visibilityState !== 'visible') return;
    setWanted({ mode: next, saved: false });
    const ok = await save(
      next === 'nothing' || !read.sharing
        ? read.setSharing(next !== 'nothing', next === 'place')
        : read.changePlaces?.({
            action: 'settings',
            settings: { history: false, device: false, sharing: next === 'place' },
          }),
    );
    setWanted(ok ? { mode: next, saved: true } : null);
  }
  const options: { mode: Mode; label: string; hint: string }[] = [
    ...(settings
      ? [{ mode: 'place' as const, label: words.settings.place, hint: words.settings.placeHint }]
      : []),
    {
      mode: 'home',
      label: words.settings.home,
      hint: actual === 'place' ? words.settings.homeHint : w.presenceNote,
    },
    { mode: 'nothing', label: words.settings.nothing, hint: words.settings.nothingHint },
  ];
  const map = fix ? (
    <LivePin person={fix.person} read={read} box={box} ctx={ctx} photo={self?.photo} />
  ) : null;
  const visits = settings?.history && read.places?.visits.length ? read.places : null;
  return (
    <>
      {settled ? <Preview read={read} ctx={ctx} self={self} photo={self?.photo ?? personal?.photo} /> : null}
      {ownDetails ? map : null}
      <fieldset className={s.choices} aria-label={words.settings.title} aria-busy={busy}>
        {options.map((option) => (
          <label key={option.mode}>
            <input
              type="radio"
              name={group}
              checked={mode === option.mode}
              disabled={busy}
              onChange={() => void choose(option.mode)}
            />
            <span>
              <b>{option.label}</b>
              <small>{option.hint}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {mode === 'place' && !wanted && read.places?.source === 'none' ? (
        <p className={s.line}>{words.settings.phone}</p>
      ) : null}
      {failed ? <p role="alert">{w.failed}</p> : null}
      <div>
        {settings?.arrival !== undefined ? (
          <ToggleRow
            label={words.settings.almost}
            hint={words.settings.almostHint}
            checked={mode === 'place' && settings.arrival}
            locked={mode !== 'place' || busy}
            onCheckedChange={(arrival) =>
              void save(read.changePlaces?.({ action: 'settings', settings: { ...settings, arrival } }))
            }
          />
        ) : null}
        {read.places ? <PeoplePlaces box={box} read={read} w={w} label={words.settings.places} /> : null}
        {settings ? (
          <button
            type="button"
            className={s.setting}
            aria-expanded={more}
            data-dash-more=""
            onClick={() => setMore(!more)}
          >
            <b>{words.settings.more}</b>
            <span className={s.spacer} />
            <Icon icon={more ? ChevronDown : ChevronRight} />
          </button>
        ) : null}
        {settings && more ? (
          <div className={s.more}>
            {read.setPhoto ? (
              <div className={s.setting}>
                <b>{t('peopleWeb.photo')}</b>
                <PeoplePhoto read={personal ?? read} w={w} photo={self?.photo ?? personal?.photo} />
              </div>
            ) : null}
            {(['device', 'history'] as const).map((field) => (
              <ToggleRow
                key={field}
                label={t(`peopleWeb.${field}`)}
                hint={t(`peopleWeb.${field}Hint`)}
                checked={settings[field]}
                locked={mode !== 'place' || busy}
                onCheckedChange={(checked) =>
                  void save(
                    read.changePlaces?.({ action: 'settings', settings: { ...settings, [field]: checked } }),
                  )
                }
              />
            ))}
            {visits ? <Visits data={visits} o={ctx.o} w={w} /> : null}
          </div>
        ) : null}
        {read.liveSupported && !read.liveError ? (
          fix ? (
            <button
              type="button"
              className={s.setting}
              aria-expanded={audience}
              data-dash-live=""
              onClick={() => setAudience((v) => !v)}
            >
              <Icon icon={LockKeyhole} />
              <b>{w.liveTitle}</b>
              <span className={s.spacer} />
              <small>{privacy(read, w)}</small>
              <Icon icon={audience ? ChevronDown : ChevronRight} />
            </button>
          ) : (
            <p className={s.setting}>{w.liveWeb}</p>
          )
        ) : null}
      </div>
      {fix && audience ? (
        <>
          {ownDetails ? null : map}
          <LiveAudience
            key={JSON.stringify([read.live?.recipients, read.rows.map((r) => r.person)])}
            read={read}
            privacy={privacy(read, w)}
            w={w}
            close={() => {
              setAudience(false);
              close?.();
            }}
          />
        </>
      ) : null}
    </>
  );
}

/** Your row on somebody else's screen; it takes no clicks. */
function Preview({
  read,
  ctx,
  self,
  photo,
}: Pick<PeopleProps, 'read' | 'ctx'> & { self: DashPeopleRow | undefined; photo: string | undefined }) {
  const words = peopleCardWords(ctx.o.locale);
  if (self && read.sharing)
    return (
      <div className={s.cell} data-near={self.expected ? '' : undefined} data-preview="">
        <OutRow
          row={{ ...self, you: false }}
          o={ctx.o}
          w={words}
          now={read.now}
          sensors={!read.sensorError}
        />
      </div>
    );
  return (
    <div className={s.cell} data-lost="" data-preview="">
      {photo ? (
        <Portrait row={{ person: read.person ?? '', name: '', photo } as DashPeopleRow} />
      ) : (
        <span className={s.pic} aria-hidden="true">
          <Icon icon={EyeOff} />
        </span>
      )}
      <span className={s.who}>
        <b>{words.you}</b>
        <span className={s.status}>{words.settings.hidden}</span>
      </span>
    </div>
  );
}

function LiveAudience({
  read,
  privacy,
  w,
  close,
}: {
  read: DashPeople;
  privacy: string;
  w: PeopleWords;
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
          <fieldset className={s.recipients} disabled={read.pending}>
            <legend>{w.liveAudience}</legend>
            {recipients.map((r) => (
              <label key={r.person}>
                <input
                  type="checkbox"
                  data-dash-recipient={r.person}
                  checked={selected.includes(r.person)}
                  onChange={(event) => {
                    const { checked } = event.currentTarget;
                    setSelected((ids) =>
                      checked ? [...ids, r.person] : ids.filter((id) => id !== r.person),
                    );
                  }}
                />
                <HumanAvatar initials={initialsFor(r.name)} tone={toneFor(r.person)} size={26} />
                <bdi>{r.name}</bdi>
              </label>
            ))}
          </fieldset>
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
