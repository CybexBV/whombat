/**
 * Settings → People, the owner's and an admin's (docs/app/decisions/members-channels.md; Whombat members-channels.md):
 * invite someone — their name, their role (Member or Admin, the owner only), what they may do with the assistant (Talk
 * only, Ask, Work; Ask unless another is picked; an admin offers Talk only and Ask) and the channels they will see — and
 * the one-time link that makes, shown once with Copy and its QR code; the invitations nobody used yet with when they
 * end and Withdraw; and everyone on the Whombat: the owner first, then each member with their face, name, role, what
 * they may do, their devices and when they were last seen, their channels, and Remove, which asks first and says their
 * devices are signed out at once. Roles and channels show only on a Whombat that knows them; an older one keeps the
 * page as it was. An admin changes only a member's channels. “N of 20” counts the open invitations too, as the limit
 * does; at the limit, inviting waits and says so. Then the channels, each opening its settings, New channel, and the
 * archived ones to bring back or (the owner's) delete for good (`PeopleChannels`).
 */
import { accessChoices, membersErrorText, membersWords, sortChannels } from '@whombat/client';
import { ago } from '@whombat/client/managed';
import {
  useBootstrap,
  useChannelAccess,
  useChannelPeople,
  useChannels,
  useInviteMember,
  useMembers,
  useMyRole,
  useRemoveMember,
  useSetMemberAccess,
  useSetMemberChannels,
  useSetMemberRole,
  useTheAgent,
  useWithdrawInvite,
} from '@whombat/client/react';
import {
  ADMIN_INVITE_ACCESS,
  type Channel,
  MEMBER_ROLES,
  type Member,
  type MemberAccess,
  type MemberRole,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import type { MembersInviteOutput } from '@whombat/protocol/session';
import { type FormEvent, useEffect, useId, useMemo, useState } from 'react';
import { Button } from '../../components/Button';
import { copyText } from '../../components/CopyButton';
import { cx } from '../../components/cx';
import { Input } from '../../components/Input';
import { ErrorNote, SkeletonRows } from '../../components/ListState';
import { Modal, ModalClose, ModalDescription, ModalTitle } from '../../components/Modal';
import { SectionLabel } from '../../components/SectionLabel';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { ChannelChecklist, ChoiceCards } from '../channels/AccessParts';
import { ownerOf } from '../channels/ChannelRoomScreen';
import { PersonAvatar } from '../messaging/PersonAvatar';
import { LinkQr } from './LinkQr';
import { PartBody } from './PageParts';
import { PeopleChannels } from './PeopleChannels';
import p from './PeoplePage.module.css';
import styles from './SettingsScreen.module.css';

/** A date as the invitations' line says it: “4 December”. */
function dayOf(iso: string, locale: string | undefined): string {
  try {
    return new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'long' });
  } catch {
    return iso.slice(0, 10);
  }
}

export function PeoplePage({ burrow }: { burrow: string }) {
  const { t, tag } = useWebI18n();
  const w = useMemo(() => membersWords(tag), [tag]);
  const { words } = useTheAgent(burrow);
  const choices = useMemo(() => accessChoices(words.name, tag), [words.name, tag]);
  const list = useMembers();
  const { data: bootstrap } = useBootstrap({ params: { burrow } });
  const role = useMyRole(burrow);
  // An admin invites members and picks their channels; the rest of this page is the owner's.
  const admin = role.role === 'member' && role.admin;
  const knows = useChannelAccess();
  const channelList = useChannels(knows ? burrow : null);
  const channels = useMemo(
    () => sortChannels((channelList.data?.channels ?? []).filter((c) => !c.archived)),
    [channelList.data],
  );
  // An admin's own bootstrap is theirs: the owner's name and face come from the channels' people.
  const { data: channelPeople } = useChannelPeople(admin ? burrow : null);
  const [made, setMade] = useState<MembersInviteOutput | null>(null);
  const [removing, setRemoving] = useState<Member | null>(null);
  const [picking, setPicking] = useState<Member | null>(null);

  if (list.isLoading) return <SkeletonRows count={4} avatarSize={36} lines={2} />;
  if (list.error || !list.data)
    return <ErrorNote message={t('mc.people.unavailable')} onRetry={() => void list.refetch()} />;

  const { members, invites, max } = list.data;
  // An open invitation holds a place among the members a Whombat may have, so “N of 20” counts it too.
  const taken = members.length + invites.length;
  const full = taken >= max;
  const label = (access: MemberAccess) => choices.find((c) => c.access === access)?.label ?? access;
  const roleLabel = (r: MemberRole) => w.roles[r].label;
  const me = bootstrap?.me;
  const owner = admin ? ownerOf(channelPeople?.people ?? []) : me;

  return (
    <PartBody>
      {made ? (
        <InviteLink made={made} onDone={() => setMade(null)} />
      ) : (
        <InviteForm
          burrow={burrow}
          full={full}
          max={max}
          onMade={setMade}
          admin={admin}
          channels={knows ? channels : null}
        />
      )}

      {invites.length > 0 ? (
        <section className={styles.section} data-section="invites">
          <SectionLabel as="h2">{t('mc.people.open')}</SectionLabel>
          <div className={styles.card}>
            {invites.map((inv) => (
              <InviteRow
                key={inv.id}
                id={inv.id}
                name={inv.name}
                meta={[
                  knows ? roleLabel(inv.role) : null,
                  label(inv.access),
                  interpolate(w.invited, { date: dayOf(inv.expiresAt, tag) }),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              />
            ))}
          </div>
        </section>
      ) : null}

      <section className={styles.section} data-section="people">
        <SectionLabel as="h2">
          {t('mc.people.everyone')}{' '}
          <span className={p.count}>{t('mc.people.count', { count: taken, max })}</span>
        </SectionLabel>
        <div className={styles.card}>
          {owner ? (
            <div className={styles.row} data-person="owner">
              <PersonAvatar
                avatarUrl={owner.avatarUrl ?? undefined}
                initials={owner.initials}
                tone={owner.tone}
                size={36}
              />
              <span className={styles.rowMain}>
                <span className={styles.rowTitle}>{owner.name}</span>
                <span className={styles.rowMeta}>
                  {admin ? w.owner : `${t('mc.people.you')} · ${w.owner}`}
                </span>
              </span>
            </div>
          ) : null}
          {members.map((m) => (
            <MemberRow
              key={m.principalId}
              member={m}
              choices={choices}
              devices={w.devices(m.devices, { count: m.devices })}
              viewer={admin ? 'admin' : 'owner'}
              self={m.principalId === me?.id}
              knows={knows}
              onRemove={() => setRemoving(m)}
              onChannels={() => setPicking(m)}
            />
          ))}
          {members.length === 0 ? <p className={styles.empty}>{t('mc.people.none')}</p> : null}
        </div>
      </section>

      {/* Until the viewer's role is known, nothing of the channels' (an admin mustn't see the owner's Delete…). */}
      <PeopleChannels
        burrow={burrow}
        viewer={!role.known ? 'member' : admin ? 'admin' : role.role === 'owner' ? 'owner' : 'member'}
      />

      <RemoveDialog member={removing} onClose={() => setRemoving(null)} />
      <ChannelsDialog member={picking} channels={channels} onClose={() => setPicking(null)} />
    </PartBody>
  );
}

/**
 * Invite someone: their name, their role (the owner only), what they may do (each with its one line), the channels
 * they will see, Make invitation link. `channels` is null on a Whombat that doesn't know roles and channels: then
 * neither is asked nor sent.
 */
function InviteForm({
  burrow,
  full,
  max,
  onMade,
  admin,
  channels,
}: {
  burrow: string;
  full: boolean;
  max: number;
  onMade: (made: MembersInviteOutput) => void;
  /** The inviter is an admin: a member who may talk or ask, no role to pick. */
  admin: boolean;
  channels: readonly Channel[] | null;
}) {
  const { t, tag } = useWebI18n();
  const w = membersWords(tag);
  const { words } = useTheAgent(burrow);
  const choices = useMemo(
    () => accessChoices(words.name, tag).filter((c) => !admin || ADMIN_INVITE_ACCESS.includes(c.access)),
    [words.name, tag, admin],
  );
  const invite = useInviteMember();
  const ids = useId();
  const [name, setName] = useState('');
  const [role, setRole] = useState<MemberRole>('member');
  const [access, setAccess] = useState<MemberAccess>('ask');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();
  const ready = trimmed.length > 0 && !full && !invite.isPending;
  const knows = channels !== null;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setError(null);
    try {
      const made = await invite.mutateAsync({
        name: trimmed,
        access,
        // Only a Whombat that knows roles and channels gets them; an older one would refuse the invitation.
        ...(knows
          ? {
              ...(admin ? {} : { role }),
              channelIds: role === 'admin' ? [] : pickedOf(picked, channels),
            }
          : {}),
      });
      setName('');
      setRole('member');
      setAccess('ask');
      setPicked(new Set());
      onMade(made);
    } catch (err) {
      setError(membersErrorText(err, tag));
    }
  };
  return (
    <section className={styles.section} data-section="invite">
      <SectionLabel as="h2">{t('mc.people.invite')}</SectionLabel>
      <p className={styles.sectionHint}>{t('mc.people.intro', { assistant: words.name })}</p>
      <form className={p.form} onSubmit={submit} noValidate>
        <div className={p.field}>
          <label className={p.fieldLabel} htmlFor={`${ids}-name`}>
            {t('mc.people.name')}
          </label>
          <Input
            id={`${ids}-name`}
            size="lg"
            value={name}
            maxLength={80}
            autoComplete="off"
            onChange={(e) => setName(e.target.value)}
            disabled={full}
            data-invite-name=""
          />
        </div>
        {knows && !admin ? (
          <ChoiceCards
            label={t('mc.people.role')}
            name="role"
            value={role}
            onChange={setRole}
            disabled={full}
            options={MEMBER_ROLES.map((r) => ({ value: r, label: w.roles[r].label, hint: w.roles[r].hint }))}
          />
        ) : null}
        <fieldset className={p.choices}>
          <legend className={p.fieldLabel}>
            {knows ? t('mc.people.accessWith', { assistant: words.name }) : t('mc.people.access')}
          </legend>
          {choices.map((c) => (
            <label key={c.access} className={p.choice} data-access={c.access}>
              <input
                type="radio"
                name={`${ids}-access`}
                value={c.access}
                checked={access === c.access}
                onChange={() => setAccess(c.access)}
                disabled={full}
                className={p.radio}
              />
              <span className={p.choiceText}>
                <span className={p.choiceLabel}>{c.label}</span>
                <span className={p.choiceHint}>{c.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {knows ? (
          <div className={p.field} data-invite-channels="">
            <span className={p.fieldLabel}>{t('mc.people.channels')}</span>
            {channels.length ? (
              <ChannelChecklist
                channels={channels}
                checked={picked}
                admin={role === 'admin'}
                disabled={full}
                onToggle={(id, on) => setPicked(toggled(picked, id, on))}
              />
            ) : null}
            <p className={p.hint}>
              {!channels.length
                ? t('mc.people.noChannels')
                : role === 'admin'
                  ? t('mc.people.adminNote')
                  : t('mc.people.channelsNote')}
            </p>
          </div>
        ) : null}
        {full ? (
          <p className={p.note} role="status">
            {interpolate(membersWords(tag).full, { max })}
          </p>
        ) : null}
        {error ? (
          <p className={p.error} role="alert">
            {error}
          </p>
        ) : null}
        <div>
          <Button type="submit" variant="primary" size="lg" disabled={!ready} data-invite-make="">
            {invite.isPending ? t('mc.people.making') : t('mc.people.makeLink')}
          </Button>
        </div>
      </form>
    </section>
  );
}

/** The invitation just made: its link, shown once, with Copy link and its QR code, then Done. */
function InviteLink({ made, onDone }: { made: MembersInviteOutput; onDone: () => void }) {
  const { t } = useWebI18n();
  const toast = useToast();
  const name = made.invite.name;
  return (
    <section className={styles.section} data-section="invite-link">
      <SectionLabel as="h2">{t('mc.people.linkTitle', { name })}</SectionLabel>
      <div className={p.linkCard}>
        <p className={p.linkLine}>{t('mc.people.linkLine', { name })}</p>
        <code className={p.link} data-invite-link="">
          {made.link}
        </code>
        <div className={p.linkActions}>
          <Button
            variant="primary"
            size="md"
            onClick={() =>
              void copyText(made.link).then((ok) =>
                toast.show(ok ? t('mc.people.copied') : t('common.copyDenied')),
              )
            }
            data-invite-copy=""
          >
            {t('mc.people.copy')}
          </Button>
          <Button variant="secondary" size="md" onClick={onDone}>
            {t('common.done')}
          </Button>
        </div>
        <p className={p.qrLine}>{t('mc.people.qr')}</p>
        <LinkQr link={made.link} label={t('mc.people.qrLabel')} />
      </div>
    </section>
  );
}

function InviteRow({ id, name, meta }: { id: string; name: string; meta: string }) {
  const { t, tag } = useWebI18n();
  const toast = useToast();
  const withdraw = useWithdrawInvite();
  return (
    <div className={styles.row} data-invite={id}>
      <span className={styles.rowMain}>
        <span className={styles.rowTitle}>{name}</span>
        <span className={styles.rowMeta}>{meta}</span>
      </span>
      <Button
        variant="secondary"
        size="sm"
        disabled={withdraw.isPending}
        aria-label={t('mc.people.withdrawOf', { name })}
        onClick={() => withdraw.mutate(id, { onError: (err) => toast.show(membersErrorText(err, tag)) })}
        data-invite-withdraw=""
      >
        {t('mc.people.withdraw')}
      </Button>
    </div>
  );
}

/**
 * A member's row: their face, name, role, devices and when they were last seen; for the owner their role, what they may
 * do, their channels and Remove; for an admin only a member's channels.
 */
function MemberRow({
  member,
  choices,
  devices,
  viewer,
  self,
  knows,
  onRemove,
  onChannels,
}: {
  member: Member;
  choices: ReturnType<typeof accessChoices>;
  devices: string;
  viewer: 'owner' | 'admin';
  /** The admin's own row: nothing to change there. */
  self: boolean;
  /** The Whombat knows roles and channels. */
  knows: boolean;
  onRemove: () => void;
  onChannels: () => void;
}) {
  const { t, tag } = useWebI18n();
  const w = membersWords(tag);
  const toast = useToast();
  const setAccess = useSetMemberAccess();
  const setRole = useSetMemberRole();
  const ids = useId();
  const seen = member.lastSeenAt
    ? t('mc.people.lastSeen', { when: ago(member.lastSeenAt, tag) })
    : t('mc.people.notSeen');
  const owner = viewer === 'owner';
  const accessLabel = choices.find((c) => c.access === member.access)?.label ?? member.access;
  const meta = [
    self ? t('mc.people.you') : null,
    knows ? w.roles[member.role].label : null,
    // An admin reads what a member may do; the owner changes it in the select.
    owner ? null : accessLabel,
    devices,
    seen,
  ]
    .filter(Boolean)
    .join(' · ');
  // An admin sees every channel: there is nothing to pick for them.
  const picksChannels = knows && member.role === 'member' && !self;
  return (
    <div className={cx(styles.row, p.memberRow)} data-member={member.principalId}>
      <PersonAvatar
        avatarUrl={member.avatarUrl ?? undefined}
        initials={member.initials}
        tone={member.tone}
        size={36}
      />
      <span className={styles.rowMain}>
        <span className={styles.rowTitle}>{member.name}</span>
        <span className={styles.rowMeta}>{meta}</span>
      </span>
      {picksChannels ? (
        <Button
          variant="secondary"
          size="sm"
          aria-label={t('mc.people.channelsOf', { name: member.name })}
          onClick={onChannels}
          data-member-channels=""
        >
          {t('mc.people.channelsButton')}
        </Button>
      ) : null}
      {owner && knows ? (
        <>
          <label className={p.srOnly} htmlFor={`${ids}-role`}>
            {t('mc.people.roleOf', { name: member.name })}
          </label>
          <select
            id={`${ids}-role`}
            className={p.select}
            value={member.role}
            disabled={setRole.isPending}
            onChange={(e) =>
              setRole.mutate(
                { principalId: member.principalId, role: e.target.value as MemberRole },
                { onError: (err) => toast.show(membersErrorText(err, tag)) },
              )
            }
            data-member-role=""
          >
            {MEMBER_ROLES.map((r) => (
              <option key={r} value={r}>
                {w.roles[r].label}
              </option>
            ))}
          </select>
        </>
      ) : null}
      {/* What only the owner changes: what they may do with the assistant, and Remove. */}
      {owner ? (
        <>
          <label className={p.srOnly} htmlFor={`${ids}-access`}>
            {t('mc.people.accessOf', { name: member.name })}
          </label>
          <select
            id={`${ids}-access`}
            className={p.select}
            value={member.access}
            disabled={setAccess.isPending}
            onChange={(e) =>
              setAccess.mutate(
                { principalId: member.principalId, access: e.target.value as MemberAccess },
                { onError: (err) => toast.show(membersErrorText(err, tag)) },
              )
            }
            data-member-access=""
          >
            {choices.map((c) => (
              <option key={c.access} value={c.access}>
                {c.label}
              </option>
            ))}
          </select>
          <Button
            variant="secondary"
            size="sm"
            aria-label={t('mc.people.removeOf', { name: member.name })}
            onClick={onRemove}
            data-member-remove=""
          >
            {t('mc.people.remove')}
          </Button>
        </>
      ) : null}
    </div>
  );
}

/** The `picked` channels in a set, in the channels' order. */
function pickedOf(picked: ReadonlySet<string>, channels: readonly Channel[]): string[] {
  return channels.filter((c) => c.visibility === 'picked' && picked.has(c.id)).map((c) => c.id);
}

function toggled(set: ReadonlySet<string>, id: string, on: boolean): ReadonlySet<string> {
  const next = new Set(set);
  if (on) next.add(id);
  else next.delete(id);
  return next;
}

/** “Channels Sam sees”: the checklist of channels for one member, saved as the whole list. */
function ChannelsDialog({
  member,
  channels,
  onClose,
}: {
  member: Member | null;
  channels: readonly Channel[];
  onClose: () => void;
}) {
  const { t, tag } = useWebI18n();
  const save = useSetMemberChannels();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const id = member?.principalId ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: filled again only when another member's dialog opens
  useEffect(() => {
    setPicked(new Set(member?.channelIds ?? []));
    setError(null);
  }, [id]);
  const name = member?.name ?? '';
  return (
    <Modal open={member !== null} onOpenChange={(o) => !o && !save.isPending && onClose()} width="md">
      {member ? (
        <div className={p.dialog} data-member-channels-dialog="">
          <div className={p.dialogHead}>
            <ModalTitle className={p.dialogTitle}>{t('mc.people.channelsTitle', { name })}</ModalTitle>
            <ModalDescription className={p.dialogLine}>{t('mc.people.channelsLine')}</ModalDescription>
          </div>
          {channels.length ? (
            <ChannelChecklist
              channels={channels}
              checked={picked}
              disabled={save.isPending}
              onToggle={(cid, on) => setPicked(toggled(picked, cid, on))}
            />
          ) : (
            <p className={p.dialogLine}>{t('mc.people.noChannels')}</p>
          )}
          {error ? (
            <p className={p.error} role="alert">
              {error}
            </p>
          ) : null}
          <div className={p.dialogActions}>
            <ModalClose asChild>
              <Button variant="secondary" size="xl" disabled={save.isPending}>
                {t('common.cancel')}
              </Button>
            </ModalClose>
            <Button
              variant="primary"
              size="xl"
              padX={20}
              disabled={save.isPending}
              onClick={() => {
                setError(null);
                save.mutate(
                  { principalId: member.principalId, channelIds: pickedOf(picked, channels) },
                  { onSuccess: onClose, onError: (err) => setError(membersErrorText(err, tag)) },
                );
              }}
              data-member-channels-save=""
            >
              {t('common.save')}
            </Button>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

/** “Remove Sam?”: their devices are signed out at once, their messages stay, and coming back takes a new invitation. */
function RemoveDialog({ member, onClose }: { member: Member | null; onClose: () => void }) {
  const { t, tag } = useWebI18n();
  const remove = useRemoveMember();
  const [error, setError] = useState<string | null>(null);
  const name = member?.name ?? '';
  return (
    <Modal open={member !== null} onOpenChange={(o) => !o && !remove.isPending && onClose()} width="md">
      {member ? (
        <div className={p.dialog} data-remove-member="">
          <div className={p.dialogHead}>
            <ModalTitle className={p.dialogTitle}>{t('mc.people.removeTitle', { name })}</ModalTitle>
            <ModalDescription className={p.dialogLine}>{t('mc.people.removeLine')}</ModalDescription>
          </div>
          {error ? (
            <p className={p.error} role="alert">
              {error}
            </p>
          ) : null}
          <div className={p.dialogActions}>
            <ModalClose asChild>
              <Button variant="secondary" size="xl" disabled={remove.isPending}>
                {t('common.cancel')}
              </Button>
            </ModalClose>
            <Button
              variant="primary"
              size="xl"
              padX={20}
              disabled={remove.isPending}
              onClick={() => {
                setError(null);
                remove.mutate(member.principalId, {
                  onSuccess: onClose,
                  onError: (err) => setError(membersErrorText(err, tag)),
                });
              }}
              data-remove-confirm=""
            >
              {t('mc.people.removeOf', { name })}
            </Button>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
