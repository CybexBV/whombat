/**
 * A shared Home box's People page (docs/decisions/home.md): who may come into the home, and how. Everyone sees
 * themselves (their name, which they can change, and their ways in, each with Remove but the one this browser came in
 * by), may leave unless they are the owner, and sees everyone else by name and role. The owner also sees each person's
 * ways in by kind and date, sets what each linked Whombat may do, gives admin or member, removes a way in or a person
 * (never the owner), says yes or no to people waiting to join after checking their code, and makes and cancels invites,
 * whose link shows once. The Home box checks every change itself; what changes comes back in the session by itself.
 */

import { useNavigate } from '@tanstack/react-router';
import { homeSince } from '@whombat/client/home-box';
import {
  fillWords,
  homeAppErrorText,
  homeBoxAppWords,
  homeBoxName,
  homeInviteLink,
  homePowers,
  inviteChoices,
  invitesView,
  joinsView,
  type LinkJob,
  type PersonView,
  peopleView,
  type WayInKind,
  type WayRowView,
  youView,
} from '@whombat/client/home-box-app';
import {
  useHomeInviteChanges,
  useHomeInvites,
  useHomeJoins,
  useHomeMe,
  useHomeMeChanges,
  useHomePeople,
  useHomePeopleChanges,
} from '@whombat/client/home-box-app/react';
import { Box, Globe, KeyRound, type LucideIcon, Smartphone } from 'lucide-react';
import { type FormEvent, type ReactNode, useId, useMemo, useState } from 'react';
import { Button } from '../../components/Button';
import { copyText } from '../../components/CopyButton';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { InlineRename } from '../../components/InlineRename';
import { ErrorNote, SkeletonRows } from '../../components/ListState';
import { Modal, ModalClose, ModalDescription, ModalTitle } from '../../components/Modal';
import { SectionLabel } from '../../components/SectionLabel';
import { SegmentedControl } from '../../components/SegmentedControl';
import { Tag } from '../../components/Tag';
import { useToast } from '../../components/Toast';
import { ToggleRow } from '../../components/Toggle';
import { useWebI18n } from '../../i18n/provider';
import { type HomeBoxHere, useHomeBoxHere } from './context';
import s from './HomePeoplePage.module.css';

type Words = ReturnType<typeof homeBoxAppWords>;

const KIND_ICONS: Record<WayInKind, LucideIcon> = {
  whombat: Box,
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
  const role = me.data?.role ?? here.role;
  const powers = role ? homePowers(role) : { setUp: false, decide: false };
  const people = useHomePeople(here.app, open);
  const joins = useHomeJoins(here.app, open && powers.decide);
  const invites = useHomeInvites(here.app, open && powers.decide);
  const mine = useHomeMeChanges(here.app);
  const theirs = useHomePeopleChanges(here.app);
  const asked = useHomeInviteChanges(here.app);

  const [renaming, setRenaming] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [removingWay, setRemovingWay] = useState<RemovingWay | null>(null);
  const [removingPerson, setRemovingPerson] = useState<PersonView | null>(null);
  const [making, setMaking] = useState(false);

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
      <section className={s.section} data-home-you="">
        <SectionLabel as="h2">{w.you}</SectionLabel>
        <div className={s.card}>
          <div className={s.row}>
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
              <Button size="sm" onClick={() => setRenaming(true)} data-home-rename="">
                {w.rename}
              </Button>
            )}
          </div>
          <SectionLabel as="h3" className={s.subhead}>
            {w.yourWays}
          </SectionLabel>
          <ul className={s.ways} aria-label={w.yourWays}>
            {you.ways.map((way) => (
              <WayRow
                key={way.way}
                way={way}
                w={words}
                onRemove={() =>
                  setRemovingWay({ way, person: null, name: you.name, last: you.ways.length === 1 })
                }
                onJobs={powers.decide ? (job, on) => setJobs(way, job, on) : null}
              />
            ))}
          </ul>
          {you.canLeave ? (
            <div className={s.actionBar}>
              <Button className={s.danger} onClick={() => setLeaving(true)} data-home-leave="">
                {w.leave}
              </Button>
            </div>
          ) : null}
        </div>
      </section>

      <section className={s.section} data-home-everyone="">
        <SectionLabel as="h2">{fillWords(w.everyone, { home })}</SectionLabel>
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
              onRemoveWay={(way) =>
                setRemovingWay({ way, person: p, name: p.name, last: (p.ways ?? []).length === 1 })
              }
              onJobs={(way, job, on) => setJobs(way, job, on)}
            />
          ))}
        </div>
      </section>

      {powers.decide && waiting.length > 0 ? (
        <section className={s.section} data-home-joins="">
          <SectionLabel as="h2">{w.waiting}</SectionLabel>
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

      {powers.decide ? (
        <section className={s.section} data-home-invites="">
          <div className={s.sectionHead}>
            <SectionLabel as="h2">{w.invites}</SectionLabel>
            <Button size="sm" onClick={() => setMaking(true)} data-home-invite-make="">
              {w.make}
            </Button>
          </div>
          <p className={s.hint}>{fillWords(w.invitesLead, { home })}</p>
          <div className={s.card}>
            {openInvites.length > 0 ? (
              openInvites.map((i) => (
                <div key={i.invite} className={s.row} data-home-invite={i.invite}>
                  <span className={s.rowMain}>
                    <span className={s.rowMeta}>{i.line}</span>
                  </span>
                  <Button
                    size="sm"
                    disabled={asked.cancel.isPending}
                    onClick={() => asked.cancel.mutate({ invite: i.invite }, { onError: failed })}
                  >
                    {w.cancelInvite}
                  </Button>
                </div>
              ))
            ) : (
              <p className={s.empty}>{w.noInvites}</p>
            )}
          </div>
        </section>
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
        <MakeInvite here={here} w={words} people={people.data.people} onClose={() => setMaking(false)} />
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

/** A way in: its kind, its name where the person may see it, its dates, a Whombat's jobs, and Remove. */
function WayRow({
  way,
  w,
  onRemove,
  onJobs,
}: {
  way: WayRowView;
  w: Words;
  onRemove: () => void;
  /** Switches its jobs (the owner's); null shows them as a line. */
  onJobs: ((job: LinkJob, on: boolean) => void) | null;
}) {
  const nameId = useId();
  const label = way.name ?? way.kindLabel;
  return (
    <li className={s.way} data-home-way={way.way} data-home-way-kind={way.kind}>
      <span className={s.wayTile} aria-hidden="true">
        <Icon icon={KIND_ICONS[way.kind]} size={16} />
      </span>
      <span className={s.rowMain}>
        <span className={s.wayName} id={nameId}>
          {label}
          {way.thisOne ? (
            <Tag tone="ok" data-home-this-one="">
              {w.people.thisOne}
            </Tag>
          ) : null}
        </span>
        <span className={s.rowMeta}>
          {[way.name ? way.kindLabel : null, way.line].filter(Boolean).join(' · ')}
        </span>
        {way.jobsLine && !onJobs ? <span className={s.rowMeta}>{way.jobsLine}</span> : null}
      </span>
      <span className={s.wayAction}>
        {way.removable ? (
          <Button size="sm" aria-describedby={nameId} onClick={onRemove} data-home-way-remove="">
            {w.people.remove}
          </Button>
        ) : null}
      </span>
      {onJobs && way.jobs ? (
        <fieldset className={s.jobs}>
          <legend className={s.jobsLabel}>
            <SectionLabel>{w.people.jobs}</SectionLabel>
          </legend>
          {way.jobs.map((job) => (
            <ToggleRow
              key={job.job}
              label={job.label}
              hint={job.line}
              checked={job.on}
              onCheckedChange={(on) => onJobs(job.job, on)}
            />
          ))}
        </fieldset>
      ) : null}
    </li>
  );
}

/** Someone on the Home box: name and role; for the owner their ways in, admin or member, and Remove. */
function PersonRow({
  person: p,
  w,
  busy,
  onRole,
  onRemove,
  onRemoveWay,
  onJobs,
}: {
  person: PersonView;
  w: Words;
  busy: boolean;
  onRole: (role: 'admin' | 'member') => void;
  onRemove: () => void;
  onRemoveWay: (way: WayRowView) => void;
  onJobs: (way: WayRowView, job: LinkJob, on: boolean) => void;
}) {
  const nameId = useId();
  // The person's own ways show under You.
  const ways = p.isYou ? null : p.ways;
  return (
    <div className={s.person} data-home-person={p.person} data-home-role={p.role}>
      <div className={s.row}>
        <span className={s.rowMain}>
          <span className={s.rowTitle} id={nameId}>
            {p.name}
          </span>
          <span className={s.rowMeta}>
            {[p.isYou ? w.people.you : null, p.roleLabel].filter(Boolean).join(' · ')}
          </span>
        </span>
        {p.canChangeRole || p.canRemove ? (
          <span className={s.rowButtons}>
            {p.canChangeRole && p.otherRole ? (
              <Button
                size="sm"
                disabled={busy}
                aria-describedby={nameId}
                onClick={() => p.otherRole && onRole(p.otherRole)}
                data-home-role-change={p.otherRole}
              >
                {p.otherRole === 'admin' ? w.people.makeAdmin : w.people.makeMember}
              </Button>
            ) : null}
            {p.canRemove ? (
              <Button size="sm" className={s.danger} onClick={onRemove} data-home-person-remove="">
                {fillWords(w.people.removePerson, { name: p.name })}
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
              onRemove={() => onRemoveWay(way)}
              onJobs={(job, on) => onJobs(way, job, on)}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Someone waiting to join: their name, what they joined with, the code to check, and yes (as member or admin) or no. */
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
      <span className={s.rowMain}>
        <span className={s.rowTitle} id={nameId}>
          {j.name}
        </span>
        <span className={s.rowMeta}>{[j.line, j.brings].filter(Boolean).join(' · ')}</span>
        <span className={s.code} data-home-join-code="">
          {j.code}
        </span>
      </span>
      <span className={s.rowButtons}>
        <Button
          size="sm"
          variant="primary"
          disabled={busy}
          aria-describedby={nameId}
          onClick={() => onApprove('member')}
          data-home-join-approve="member"
        >
          {w.people.approveMember}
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
          disabled={busy}
          aria-describedby={nameId}
          onClick={onRefuse}
          data-home-join-refuse=""
        >
          {w.people.refuse}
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
  onClose,
}: {
  here: HomeBoxHere;
  w: Words;
  people: Parameters<typeof inviteChoices>[0];
  onClose: () => void;
}) {
  const { tag, t } = useWebI18n();
  const o = { locale: tag };
  const toast = useToast();
  const { make } = useHomeInviteChanges(here.app);
  const choices = inviteChoices(people, o);
  const ids = useId();
  const [person, setPerson] = useState(choices.people[0]?.person ?? '');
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
          setMade({ link: homeInviteLink(out.link), name: out.invite.personName, until: out.invite.until }),
      },
    );
  };

  return (
    <Modal open onOpenChange={(next) => !next && !make.isPending && onClose()} width="md">
      {made ? (
        <div className={s.dialog} data-home-invite-made="">
          <div className={s.dialogHead}>
            <ModalTitle className={s.dialogTitle}>{fillWords(p.madeTitle, { name: made.name })}</ModalTitle>
            <ModalDescription className={s.dialogLine}>
              {fillWords(p.madeLine, { name: made.name, date: homeSince(made.until, o) })}
            </ModalDescription>
          </div>
          <code className={s.link} data-home-invite-link="">
            {made.link}
          </code>
          <div className={s.dialogActions}>
            <Button
              variant="primary"
              size="xl"
              onClick={() =>
                void copyText(made.link).then((ok) => toast.show(ok ? p.copied : t('common.copyDenied')))
              }
              data-home-invite-copy=""
            >
              {p.copy}
            </Button>
            <ModalClose asChild>
              <Button size="xl">{p.done}</Button>
            </ModalClose>
          </div>
        </div>
      ) : (
        <form className={s.dialog} onSubmit={submit} noValidate data-home-invite-form="">
          <div className={s.dialogHead}>
            <ModalTitle className={s.dialogTitle}>{p.makeTitle}</ModalTitle>
            <ModalDescription className={s.dialogLine}>
              {fillWords(p.invitesLead, { home: homeBoxName(here.entry) })}
            </ModalDescription>
          </div>
          <div className={s.field}>
            <label className={s.fieldLabel} htmlFor={`${ids}-for`}>
              {p.makeFor}
            </label>
            <select
              id={`${ids}-for`}
              className={s.select}
              value={person}
              onChange={(e) => setPerson(e.target.value)}
            >
              {choices.people.map((c) => (
                <option key={c.person} value={c.person}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div className={s.field}>
            <span className={s.fieldLabel}>{p.makeKind}</span>
            <SegmentedControl
              label={p.makeKind}
              role="radiogroup"
              value={kind}
              onChange={setKind}
              options={choices.kinds.map((k) => ({ value: k.kind, label: k.label }))}
            />
          </div>
          <div className={s.field}>
            <span className={s.fieldLabel}>{p.makeDays}</span>
            <SegmentedControl
              label={p.makeDays}
              role="radiogroup"
              value={days}
              onChange={setDays}
              options={choices.days.map((d) => ({ value: String(d.days), label: d.label }))}
            />
          </div>
          {make.isError ? (
            <p className={s.error} role="alert">
              {homeAppErrorText(make.error, o)}
            </p>
          ) : null}
          <div className={s.dialogActions}>
            <ModalClose asChild>
              <Button size="xl" disabled={make.isPending}>
                {p.cancel}
              </Button>
            </ModalClose>
            <Button type="submit" variant="primary" size="xl" disabled={!person || make.isPending}>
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
    <Modal open={open} onOpenChange={(next) => !next && !busy && onClose()} width="md">
      {open ? (
        <div className={s.dialog} data-home-confirm="">
          <div className={s.dialogHead}>
            <ModalTitle className={s.dialogTitle}>{title}</ModalTitle>
            <ModalDescription className={s.dialogLine}>{line}</ModalDescription>
          </div>
          {error ? (
            <p className={s.error} role="alert">
              {error}
            </p>
          ) : null}
          <div className={s.dialogActions}>
            <ModalClose asChild>
              <Button size="xl" disabled={busy}>
                {cancel}
              </Button>
            </ModalClose>
            <Button
              variant="primary"
              size="xl"
              padX={20}
              className={s.dangerFill}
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
