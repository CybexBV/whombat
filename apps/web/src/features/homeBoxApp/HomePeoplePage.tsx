/**
 * A shared Home box's People page (docs/decisions/home.md): who may come into the home, and how. Everyone sees
 * themselves (their name, which they can change, and their ways in, each with Remove but the one this browser came in
 * by), may leave unless they are the owner, and sees everyone else by name and role. The owner also sees each person's
 * ways in by kind and date, sets what each linked Whombat may do, gives admin or member, removes a way in or a person
 * (never the owner), says yes or no to people waiting to join after checking their code, and makes and cancels invites,
 * whose link shows once. The Home box checks every change itself; what changes comes back in the session by itself.
 */

import { useNavigate } from '@tanstack/react-router';
import { initialsFor, toneFor } from '@whombat/avatars';
import { HumanAvatar } from '@whombat/avatars/react';
import { WhombatLogo } from '@whombat/brand/logo';
import { homeSince } from '@whombat/client/home-box';
import {
  fillWords,
  homeAppErrorText,
  homeBoxAppWords,
  homeBoxName,
  homeBoxOwnHost,
  homeDashboardWords,
  homeInviteLink,
  homePowers,
  inviteChoices,
  invitesView,
  inviteWithHost,
  joinsView,
  type LinkJob,
  type PersonView,
  peopleView,
  type WayInKind,
  type WayRowView,
  youView,
} from '@whombat/client/home-box-app';
import {
  useEventsSetup,
  useHomeInviteChanges,
  useHomeInvites,
  useHomeJoins,
  useHomeMe,
  useHomeMeChanges,
  useHomePeople,
  useHomePeopleChanges,
  useHomePortrait,
} from '@whombat/client/home-box-app/react';
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Globe,
  KeyRound,
  Link2,
  type LucideIcon,
  Plus,
  Smartphone,
} from 'lucide-react';
import { type FormEvent, type ReactNode, useId, useMemo, useState } from 'react';
import { Button } from '../../components/Button';
import { copyText } from '../../components/CopyButton';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { InlineRename } from '../../components/InlineRename';
import { ErrorNote, SkeletonRows } from '../../components/ListState';
import { Modal, ModalClose, ModalDescription, ModalTitle } from '../../components/Modal';
import { SegmentedControl } from '../../components/SegmentedControl';
import { useToast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { useWebI18n } from '../../i18n/provider';
import { AccessOfPerson } from '../homeAccess/AccessRights';
import { useHomeAlarmPlace } from '../homeBox/HomeAlarm';
import { PeoplePhoto } from '../homeDashboards/PeoplePhoto';
import { type HomeBoxHere, useHomeBoxHere } from './context';
import { HomePresenceSetup } from './HomeEventsSetup';
import s from './HomePeoplePage.module.css';

type Words = ReturnType<typeof homeBoxAppWords>;

const KIND_ICONS: Record<Exclude<WayInKind, 'whombat'>, LucideIcon> = {
  phone: Smartphone,
  browser: Globe,
  passkey: KeyRound,
};

/** The jobs that stay on after switching one. */
function jobsAfter(way: WayRowView, job: LinkJob, on: boolean): LinkJob[] {
  const now = (way.jobs ?? []).filter((j) => j.on && j.job !== job).map((j) => j.job);
  return on ? [...now, job] : now;
}

/** A way in to take away: one of the person's own, or (the owner's) one of someone else's. */
interface RemovingWay {
  way: WayRowView;
  /** Null: one of the person's own. */
  person: PersonView | null;
  name: string;
  last: boolean;
}

export function HomePeoplePage() {
  const here = useHomeBoxHere();
  if (!here) return null;
  return <People here={here} />;
}

function People({ here }: { here: HomeBoxHere }) {
  const { tag } = useWebI18n();
  const words = useMemo(() => homeBoxAppWords(tag), [tag]);
  const w = words.people;
  const o = useMemo(() => ({ locale: tag }), [tag]);
  const toast = useToast();
  const navigate = useNavigate();
  const home = homeBoxName(here.entry);
  const open = here.state.phase === 'open';

  const me = useHomeMe(here.app, open);
  const place = useHomeAlarmPlace();
  const portrait = useHomePortrait(place && place.person === me.data?.person ? place : null);
  const role = me.data?.role ?? here.role;
  const powers = role ? homePowers(role) : { setUp: false, decide: false };
  const people = useHomePeople(here.app, open);
  const joins = useHomeJoins(here.app, open && powers.decide);
  const invites = useHomeInvites(here.app, open && powers.decide);
  const mine = useHomeMeChanges(here.app);
  const theirs = useHomePeopleChanges(here.app);
  const asked = useHomeInviteChanges(here.app);

  // Which device may say someone is home (2.60). Only the owner's own reads, and nothing on an older box.
  const events = useEventsSetup(role === 'owner' ? here : null);

  const [renaming, setRenaming] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [removingWay, setRemovingWay] = useState<RemovingWay | null>(null);
  const [removingPerson, setRemovingPerson] = useState<PersonView | null>(null);
  const [making, setMaking] = useState(false);
  const ids = useId();

  const failed = (error: unknown) => toast.show(homeAppErrorText(error, o));

  if (!me.data || !people.data) {
    if (me.isError || people.isError)
      return (
        <Page title={w.title} lead={fillWords(w.lead, { home })}>
          <ErrorNote
            message={w.loadError}
            retryLabel={w.retry}
            onRetry={() => {
              void me.refetch();
              void people.refetch();
            }}
          />
        </Page>
      );
    return (
      <Page title={w.title} lead={fillWords(w.lead, { home })}>
        <SkeletonRows count={4} lines={2} />
      </Page>
    );
  }

  const you = youView(me.data, o);
  const everyone = peopleView(people.data, you.role, o);
  const waiting = joins.data ? joinsView(joins.data.joins, o) : [];
  const openInvites = invites.data ? invitesView(invites.data.invites, o) : [];
  const setJobs = (way: WayRowView, job: LinkJob, on: boolean) =>
    theirs.jobs.mutate(
      { way: way.way, jobs: jobsAfter(way, job, on) },
      { onSuccess: () => toast.show(w.jobsSaved), onError: failed },
    );

  return (
    <Page title={w.title} lead={fillWords(w.lead, { home })}>
      {powers.decide && waiting.length > 0 ? (
        <section className={s.section} aria-labelledby={`${ids}-joins`} data-home-joins="">
          <SectionHead id={`${ids}-joins`}>{w.waiting}</SectionHead>
          <p className={s.hint}>{w.checkCode}</p>
          <div className={s.card}>
            {waiting.map((j) => (
              <JoinRow
                key={j.join}
                join={j}
                w={words}
                busy={asked.approve.isPending || asked.refuse.isPending}
                onApprove={(as) => asked.approve.mutate({ join: j.join, role: as }, { onError: failed })}
                onRefuse={() => asked.refuse.mutate({ join: j.join }, { onError: failed })}
              />
            ))}
          </div>
        </section>
      ) : null}

      <section className={s.section} aria-labelledby={`${ids}-you`} data-home-you="">
        <SectionHead id={`${ids}-you`}>{w.you}</SectionHead>
        <div className={s.card}>
          <div className={s.row}>
            {portrait?.photo ? (
              <img src={portrait.photo} className={s.portrait} alt="" width={36} height={36} />
            ) : (
              <Face person={you.person} name={you.name} />
            )}
            <span className={s.rowMain}>
              {renaming ? (
                <InlineRename
                  value={you.name}
                  maxLength={80}
                  label={fillWords(w.renameTitle, { home })}
                  className={s.rowTitle}
                  onClose={() => setRenaming(false)}
                  onSave={async (typed) => {
                    const name = typed.trim();
                    if (!name || name === you.name) return null;
                    try {
                      await mine.rename.mutateAsync({ name });
                      return null;
                    } catch (error) {
                      return homeAppErrorText(error, o);
                    }
                  }}
                />
              ) : (
                <span className={s.rowTitle} data-home-you-name="">
                  {you.name}
                </span>
              )}
              <span className={s.rowMeta}>
                {you.roleLabel} · {you.roleLine}
              </span>
            </span>
            {renaming ? null : (
              <span className={s.rowButtons}>
                {portrait ? (
                  <PeoplePhoto read={portrait} photo={portrait.photo} w={homeDashboardWords(tag).people} />
                ) : null}
                <Button size="sm" onClick={() => setRenaming(true)} data-home-rename="">
                  {w.rename}
                </Button>
              </span>
            )}
          </div>
          <div className={s.cardSub}>
            <h3 className={s.label} id={`${ids}-ways`}>
              {w.yourWays}
            </h3>
          </div>
          <ul className={s.ways} aria-labelledby={`${ids}-ways`}>
            {you.ways.map((way) => (
              <WayRow
                key={way.way}
                way={way}
                w={words}
                onRemove={(gone) =>
                  setRemovingWay({
                    way: gone,
                    person: null,
                    name: you.name,
                    last: gone === way && you.ways.length === 1,
                  })
                }
                onJobs={powers.decide ? (job, on) => setJobs(way, job, on) : null}
              />
            ))}
          </ul>
        </div>
      </section>

      <section className={s.section} aria-labelledby={`${ids}-everyone`} data-home-everyone="">
        <SectionHead id={`${ids}-everyone`}>{fillWords(w.everyone, { home })}</SectionHead>
        {powers.decide ? null : <p className={s.hint}>{w.othersHidden}</p>}
        <div className={s.card}>
          {everyone.map((p) => (
            <PersonRow
              key={p.person}
              person={p}
              w={words}
              busy={theirs.role.isPending}
              onRole={(next) => theirs.role.mutate({ person: p.person, role: next }, { onError: failed })}
              onRemove={() => setRemovingPerson(p)}
              onRemoveWay={(way, top) =>
                setRemovingWay({ way, person: p, name: p.name, last: top && (p.ways ?? []).length === 1 })
              }
              onJobs={(way, job, on) => setJobs(way, job, on)}
              presence={
                events.ready ? (
                  <HomePresenceSetup here={here} setup={events} person={p.person} name={p.name} />
                ) : null
              }
            />
          ))}
        </div>
      </section>

      {powers.decide ? (
        <section className={s.section} aria-labelledby={`${ids}-invites`} data-home-invites="">
          <SectionHead
            id={`${ids}-invites`}
            action={
              <Button
                size="sm"
                className={s.iconButton}
                iconStart={<Icon icon={Plus} size={14} />}
                onClick={() => setMaking(true)}
                data-home-invite-make=""
              >
                {w.make}
              </Button>
            }
          >
            {w.invites}
          </SectionHead>
          <p className={s.hint}>{fillWords(w.invitesLead, { home })}</p>
          <div className={s.card}>
            {openInvites.length > 0 ? (
              openInvites.map((i) => (
                <div key={i.invite} className={s.row} data-home-invite={i.invite}>
                  <span className={s.tile} aria-hidden="true">
                    <Icon icon={Link2} size={16} />
                  </span>
                  <span className={s.rowMain}>
                    <span className={s.rowTitle}>{i.title}</span>
                    <span className={s.rowMeta}>{i.meta}</span>
                  </span>
                  <span className={s.rowButtons}>
                    <Button
                      size="sm"
                      aria-label={`${w.cancelInvite}: ${i.line}`}
                      disabled={asked.cancel.isPending}
                      onClick={() => asked.cancel.mutate({ invite: i.invite }, { onError: failed })}
                    >
                      {w.cancelInvite}
                    </Button>
                  </span>
                </div>
              ))
            ) : (
              <p className={s.empty}>{w.noInvites}</p>
            )}
          </div>
        </section>
      ) : null}

      {you.canLeave ? (
        <div>
          <Button size="sm" className={s.danger} onClick={() => setLeaving(true)} data-home-leave="">
            {w.leave}
          </Button>
        </div>
      ) : null}

      <Confirm
        open={leaving}
        title={fillWords(w.leaveTitle, { home })}
        line={w.leaveLine}
        confirm={w.leaveConfirm}
        cancel={w.cancel}
        busy={mine.leave.isPending}
        error={mine.leave.isError ? homeAppErrorText(mine.leave.error, o) : null}
        onClose={() => {
          setLeaving(false);
          mine.leave.reset();
        }}
        onConfirm={() =>
          mine.leave.mutate(
            {},
            {
              onSuccess: () => {
                here.hub.forget(here.box);
                here.hub.refresh();
                void navigate({ to: '/' });
              },
            },
          )
        }
      />
      <Confirm
        open={removingWay !== null}
        title={w.removeWayTitle}
        line={
          removingWay?.last
            ? fillWords(w.removeWayLast, { name: removingWay.name, home })
            : fillWords(w.removeWayLine, { name: removingWay?.name ?? '' })
        }
        confirm={w.remove}
        cancel={w.cancel}
        busy={mine.removeWay.isPending || theirs.removeWay.isPending}
        error={null}
        onClose={() => setRemovingWay(null)}
        onConfirm={() => {
          if (!removingWay) return;
          const done = { onSuccess: () => setRemovingWay(null), onError: failed };
          if (removingWay.person)
            theirs.removeWay.mutate({ person: removingWay.person.person, way: removingWay.way.way }, done);
          else mine.removeWay.mutate({ way: removingWay.way.way }, done);
        }}
      />
      <Confirm
        open={removingPerson !== null}
        title={fillWords(w.removePersonTitle, { name: removingPerson?.name ?? '' })}
        line={fillWords(w.removePersonLine, { name: removingPerson?.name ?? '', home })}
        confirm={fillWords(w.removePerson, { name: removingPerson?.name ?? '' })}
        cancel={w.cancel}
        busy={theirs.remove.isPending}
        error={null}
        onClose={() => setRemovingPerson(null)}
        onConfirm={() =>
          removingPerson &&
          theirs.remove.mutate(
            { person: removingPerson.person },
            { onSuccess: () => setRemovingPerson(null), onError: failed },
          )
        }
      />
      {making ? (
        <MakeInvite
          here={here}
          w={words}
          people={people.data.people}
          you={you.person}
          onClose={() => setMaking(false)}
        />
      ) : null}
    </Page>
  );
}

function Page({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <div className={s.scroll}>
      <div className={s.page} data-home-people="">
        <header>
          <h1 className={s.title}>{title}</h1>
          <p className={s.lead}>{lead}</p>
        </header>
        {children}
      </div>
    </div>
  );
}

/** A section's small mono heading, with a button at its right where it has one. */
function SectionHead({ id, action, children }: { id: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className={s.sectionHead}>
      <h2 className={s.label} id={id}>
        {children}
      </h2>
      {action}
    </div>
  );
}

/** A person's face: their initials on a tone that stays theirs (from their id, so a new name keeps it). */
function Face({ person, name }: { person: string; name: string }) {
  return <HumanAvatar initials={initialsFor(name)} tone={toneFor(person)} size={36} />;
}

/** A way in's tile: the Whombat logo for a Whombat, else its kind's icon. */
function WayTile({ kind }: { kind: WayInKind }) {
  return (
    <span className={s.tile} aria-hidden="true">
      {kind === 'whombat' ? <WhombatLogo height={16} /> : <Icon icon={KIND_ICONS[kind]} size={16} />}
    </span>
  );
}

/**
 * A way in: its kind, its name where the person may see it, its dates, what a Whombat does, and Remove. The owner
 * unfolds a Whombat's jobs under it, each a switch that saves at once. A passkey lists the phones and browsers it
 * signed in under it, each with its own Remove.
 */
function WayRow({
  way,
  w,
  onRemove,
  onJobs,
  under = false,
}: {
  way: WayRowView;
  w: Words;
  /** Removes this way, or one of the devices under it. */
  onRemove: (way: WayRowView) => void;
  /** Switches its jobs (the owner's); null shows them only as a line. */
  onJobs: ((job: LinkJob, on: boolean) => void) | null;
  /** A phone or browser listed under its passkey. */
  under?: boolean;
}) {
  const ids = useId();
  const [open, setOpen] = useState(false);
  const jobs = onJobs ? way.jobs : null;
  return (
    <>
      <li
        className={cx(s.way, under && s.wayUnder)}
        data-home-way={way.way}
        data-home-way-kind={way.kind}
        data-home-way-under={under ? '' : undefined}
      >
        <WayTile kind={way.kind} />
        <span className={s.rowMain}>
          <span className={s.rowTitle} id={`${ids}-name`}>
            {way.title}
            {way.thisOne ? (
              <span className={s.chip} data-home-this-one="">
                {w.people.thisOne}
              </span>
            ) : null}
          </span>
          <span className={s.rowMeta}>{way.devicesLine ? `${way.meta} · ${way.devicesLine}` : way.meta}</span>
          {way.jobsLine ? <span className={s.rowDoes}>{way.jobsLine}</span> : null}
        </span>
        <span className={s.rowButtons}>
          {jobs ? (
            <Button
              size="sm"
              className={s.iconButton}
              aria-expanded={open}
              aria-controls={open ? `${ids}-jobs` : undefined}
              aria-describedby={`${ids}-name`}
              iconEnd={<Icon icon={open ? ChevronUp : ChevronDown} size={14} />}
              onClick={() => setOpen((v) => !v)}
              data-home-jobs-toggle=""
            >
              {w.people.jobs}
            </Button>
          ) : null}
          {way.removable ? (
            <Button
              size="sm"
              aria-describedby={`${ids}-name`}
              onClick={() => onRemove(way)}
              data-home-way-remove=""
            >
              {w.people.remove}
            </Button>
          ) : null}
        </span>
      </li>
      {jobs && onJobs && open ? (
        <li className={s.jobs} id={`${ids}-jobs`} data-home-jobs="">
          <fieldset className={s.jobsSet} aria-labelledby={`${ids}-jobs-label`}>
            <span className={s.label} id={`${ids}-jobs-label`}>
              {w.people.jobs}
            </span>
            {jobs.map((job) => (
              <div key={job.job} className={s.job}>
                <span className={s.jobText}>
                  <b id={`${ids}-${job.job}`}>{job.label}</b>
                  <small id={`${ids}-${job.job}-line`}>{job.line}</small>
                </span>
                <Toggle
                  checked={job.on}
                  onCheckedChange={(on) => onJobs(job.job, on)}
                  aria-labelledby={`${ids}-${job.job}`}
                  aria-describedby={`${ids}-${job.job}-line`}
                  data-home-job={job.job}
                />
              </div>
            ))}
          </fieldset>
        </li>
      ) : null}
      {way.devices.length > 0 ? (
        <li className={s.devices} data-home-way-devices={way.way}>
          <ul className={s.devicesList} aria-label={`${w.passkey.devices}, ${way.title}`}>
            {way.devices.map((device) => (
              <WayRow key={device.way} way={device} w={w} onRemove={onRemove} onJobs={null} under />
            ))}
          </ul>
        </li>
      ) : null}
    </>
  );
}

/** Someone on the Home box: face, name and role; for the owner their ways in, their role to change, and Remove. */
function PersonRow({
  person: p,
  w,
  busy,
  onRole,
  onRemove,
  onRemoveWay,
  onJobs,
  presence,
}: {
  person: PersonView;
  w: Words;
  busy: boolean;
  onRole: (role: 'admin' | 'member') => void;
  onRemove: () => void;
  /** `top`: one of the person's own ways, not a phone or browser listed under their passkey. */
  onRemoveWay: (way: WayRowView, top: boolean) => void;
  onJobs: (way: WayRowView, job: LinkJob, on: boolean) => void;
  presence: ReactNode;
}) {
  const nameId = useId();
  // The person's own ways show under You.
  const ways = p.isYou ? null : p.ways;
  return (
    <div className={s.person} data-home-person={p.person} data-home-role={p.role}>
      <div className={s.row}>
        <Face person={p.person} name={p.name} />
        <span className={s.rowMain}>
          <span className={s.rowTitle} id={nameId}>
            {p.name}
          </span>
          <span className={s.rowMeta}>{p.line}</span>
        </span>
        {p.canChangeRole || p.canRemove ? (
          <span className={s.rowButtons}>
            {p.canChangeRole ? (
              <Select
                label={`${w.people.role}, ${p.name}`}
                value={p.role}
                disabled={busy}
                onChange={(role) => role !== p.role && onRole(role as 'admin' | 'member')}
                options={[
                  { value: 'admin', label: w.roles.admin },
                  { value: 'member', label: w.roles.member },
                ]}
                small
                data-home-role-select=""
              />
            ) : null}
            {p.canRemove ? (
              <Button
                size="sm"
                aria-label={fillWords(w.people.removePerson, { name: p.name })}
                onClick={onRemove}
                data-home-person-remove=""
              >
                {w.people.remove}
              </Button>
            ) : null}
          </span>
        ) : null}
      </div>
      {ways && ways.length > 0 ? (
        <ul className={cx(s.ways, s.waysUnder)} aria-labelledby={nameId}>
          {ways.map((way) => (
            <WayRow
              key={way.way}
              way={way}
              w={w}
              onRemove={(gone) => onRemoveWay(gone, gone === way)}
              onJobs={(job, on) => onJobs(way, job, on)}
            />
          ))}
        </ul>
      ) : null}
      {presence ? <div className={s.presence}>{presence}</div> : null}
      <AccessOfPerson person={p.person} />
    </div>
  );
}

/** A native select drawn as the mock's: the value and a chevron, the browser's own list. */
function Select({
  label,
  value,
  options,
  onChange,
  disabled,
  small = false,
  id,
  className,
  ...data
}: {
  label?: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  disabled?: boolean;
  small?: boolean;
  id?: string;
  className?: string;
  [data: `data-${string}`]: string;
}) {
  return (
    <span className={cx(s.select, small && s.selectSmall, className)}>
      <select
        id={id}
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        {...data}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <Icon icon={ChevronDown} size={small ? 14 : 16} />
    </span>
  );
}

/** Someone waiting to join: their name, what they joined with, the code to check, and no or yes (as admin or member). */
function JoinRow({
  join: j,
  w,
  busy,
  onApprove,
  onRefuse,
}: {
  join: ReturnType<typeof joinsView>[number];
  w: Words;
  busy: boolean;
  onApprove: (as: 'member' | 'admin') => void;
  onRefuse: () => void;
}) {
  const nameId = useId();
  return (
    <div className={s.row} data-home-join={j.join}>
      <Face person={j.join} name={j.name} />
      <span className={s.rowMain}>
        <span className={s.rowTitle} id={nameId}>
          {j.name}
        </span>
        <span className={s.rowMeta}>{j.line}</span>
        <span>
          <span className={s.code} data-home-join-code="">
            <span>{j.codeLabel}</span>
            {j.fingerprint}
          </span>
        </span>
      </span>
      <span className={s.rowButtons}>
        <Button
          size="sm"
          disabled={busy}
          aria-describedby={nameId}
          onClick={onRefuse}
          data-home-join-refuse=""
        >
          {w.people.refuse}
        </Button>
        <Button
          size="sm"
          disabled={busy}
          aria-describedby={nameId}
          onClick={() => onApprove('admin')}
          data-home-join-approve="admin"
        >
          {w.people.approveAdmin}
        </Button>
        <Button
          size="sm"
          variant="primary"
          className={s.filled}
          disabled={busy}
          aria-describedby={nameId}
          onClick={() => onApprove('member')}
          data-home-join-approve="member"
        >
          {w.people.approveMember}
        </Button>
      </span>
    </div>
  );
}

/** Make an invite: for whom, a phone or browser or a Whombat, how long; then its link, shown once, with Copy. */
function MakeInvite({
  here,
  w,
  people,
  you,
  onClose,
}: {
  here: HomeBoxHere;
  w: Words;
  people: Parameters<typeof inviteChoices>[0];
  you: string;
  onClose: () => void;
}) {
  const { tag, t } = useWebI18n();
  const o = { locale: tag };
  const toast = useToast();
  const { make } = useHomeInviteChanges(here.app);
  const choices = inviteChoices(people, { ...o, you });
  const ids = useId();
  const [person, setPerson] = useState(choices.defaultPerson ?? '');
  const [kind, setKind] = useState<'whombat' | 'app'>('app');
  const [days, setDays] = useState(String(choices.defaultDays));
  const [made, setMade] = useState<{ link: string; name: string; until: string } | null>(null);
  const p = w.people;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!person || make.isPending) return;
    make.mutate(
      { person, kind, days: Number(days) },
      {
        onSuccess: (out) =>
          setMade({
            // With the Home box's own address, the invite works from anywhere (its Home box may add it itself).
            link: homeInviteLink(inviteWithHost(out.link, homeBoxOwnHost(here.entry))),
            name: out.invite.personName,
            until: out.invite.until,
          }),
      },
    );
  };

  return (
    <Modal
      open
      onOpenChange={(next) => !next && !make.isPending && onClose()}
      padded={false}
      className={s.dialog}
    >
      {made ? (
        <div data-home-invite-made="">
          <ModalTitle className={s.dialogTitle}>{fillWords(p.madeTitle, { name: made.name })}</ModalTitle>
          <ModalDescription className={s.dialogLine}>
            {fillWords(p.madeLine, { name: made.name, date: homeSince(made.until, o) })}
          </ModalDescription>
          <code className={s.link} data-home-invite-link="">
            {made.link}
          </code>
          <div className={s.dialogActions}>
            <ModalClose asChild>
              <Button size="lg" className={s.dialogButton}>
                {p.done}
              </Button>
            </ModalClose>
            <Button
              variant="primary"
              size="lg"
              className={s.dialogButton}
              iconStart={<Icon icon={Copy} size={15} />}
              onClick={() =>
                void copyText(made.link).then((ok) => toast.show(ok ? p.copied : t('common.copyDenied')))
              }
              data-home-invite-copy=""
            >
              {p.copy}
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} noValidate data-home-invite-form="">
          <ModalTitle className={s.dialogTitle}>{p.makeTitle}</ModalTitle>
          <ModalDescription className={s.dialogLine}>
            {fillWords(p.makeLead, { home: homeBoxName(here.entry) })}
          </ModalDescription>
          <div className={s.field}>
            <label className={s.fieldLabel} htmlFor={`${ids}-for`}>
              {p.makeFor}
            </label>
            <Select
              id={`${ids}-for`}
              value={person}
              onChange={setPerson}
              options={choices.people.map((c) => ({ value: c.person, label: c.name }))}
              data-home-invite-for=""
            />
          </div>
          {choices.kinds.length > 1 ? (
            <div className={s.field}>
              <span className={s.fieldLabel} id={`${ids}-kind`}>
                {p.makeKind}
              </span>
              <SegmentedControl
                label={p.makeKind}
                role="radiogroup"
                className={s.seg}
                value={kind}
                onChange={setKind}
                options={choices.kinds.map((k) => ({ value: k.kind, label: k.label }))}
              />
            </div>
          ) : null}
          <div className={s.field}>
            <label className={s.fieldLabel} htmlFor={`${ids}-days`}>
              {p.makeDays}
            </label>
            <Select
              id={`${ids}-days`}
              value={days}
              onChange={setDays}
              options={choices.days.map((d) => ({ value: String(d.days), label: d.label }))}
              className={s.selectDays}
              data-home-invite-days=""
            />
          </div>
          {make.isError ? (
            <p className={s.error} role="alert">
              {homeAppErrorText(make.error, o)}
            </p>
          ) : null}
          <div className={s.dialogActions}>
            <ModalClose asChild>
              <Button size="lg" className={s.dialogButton} disabled={make.isPending}>
                {p.cancel}
              </Button>
            </ModalClose>
            <Button
              type="submit"
              variant="primary"
              size="lg"
              className={s.dialogButton}
              disabled={!person || make.isPending}
            >
              {p.makeSubmit}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

/** Asking before a change that can't be taken back here: what goes, then Cancel or the change. */
function Confirm({
  open,
  title,
  line,
  confirm,
  cancel,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  line: string;
  confirm: string;
  cancel: string;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={(next) => !next && !busy && onClose()}
      padded={false}
      className={s.dialog}
    >
      {open ? (
        <div data-home-confirm="">
          <ModalTitle className={s.dialogTitle}>{title}</ModalTitle>
          <ModalDescription className={s.dialogLine}>{line}</ModalDescription>
          {error ? (
            <p className={s.error} role="alert">
              {error}
            </p>
          ) : null}
          <div className={s.dialogActions}>
            <ModalClose asChild>
              <Button size="lg" className={s.dialogButton} disabled={busy}>
                {cancel}
              </Button>
            </ModalClose>
            <Button
              variant="primary"
              size="lg"
              className={cx(s.dialogButton, s.dangerFill)}
              disabled={busy}
              onClick={onConfirm}
              data-home-confirm-go=""
            >
              {confirm}
            </Button>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
