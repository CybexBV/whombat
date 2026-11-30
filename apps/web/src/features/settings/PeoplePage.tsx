/**
 * Settings → People, the owner's (docs/app/decisions/members-channels.md; Whombat members-channels.md): invite
 * someone — their name and what they may do with the assistant (Talk only, Ask, Work; Ask unless the owner picks
 * another) — and the one-time link that makes, shown once with Copy and its QR code; the invitations nobody used yet
 * with when they end and Withdraw; and everyone on the Whombat: the owner first, then each member with their face,
 * name, what they may do (changed in place), their devices and when they were last seen, and Remove, which asks first
 * and says their devices are signed out at once. “N of 20” counts the open invitations too, as the limit does; at the
 * limit, inviting waits and says so.
 */
import { accessChoices, membersErrorText, membersWords } from '@whombat/client';
import { ago } from '@whombat/client/managed';
import {
  useBootstrap,
  useInviteMember,
  useMembers,
  useRemoveMember,
  useSetMemberAccess,
  useTheAgent,
  useWithdrawInvite,
} from '@whombat/client/react';
import type { Member, MemberAccess } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import type { MembersInviteOutput } from '@whombat/protocol/session';
import { type FormEvent, useId, useMemo, useState } from 'react';
import { Button } from '../../components/Button';
import { copyText } from '../../components/CopyButton';
import { Input } from '../../components/Input';
import { ErrorNote, SkeletonRows } from '../../components/ListState';
import { Modal, ModalClose, ModalDescription, ModalTitle } from '../../components/Modal';
import { SectionLabel } from '../../components/SectionLabel';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { PersonAvatar } from '../messaging/PersonAvatar';
import { LinkQr } from './LinkQr';
import p from './PeoplePage.module.css';
import styles from './SettingsScreen.module.css';
import { PartBody } from './WhombatPages';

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
  const [made, setMade] = useState<MembersInviteOutput | null>(null);
  const [removing, setRemoving] = useState<Member | null>(null);

  if (list.isLoading) return <SkeletonRows count={4} avatarSize={36} lines={2} />;
  if (list.error || !list.data)
    return <ErrorNote message={t('mc.people.unavailable')} onRetry={() => void list.refetch()} />;

  const { members, invites, max } = list.data;
  // An open invitation holds a place among the members a Whombat may have, so “N of 20” counts it too.
  const taken = members.length + invites.length;
  const full = taken >= max;
  const label = (access: MemberAccess) => choices.find((c) => c.access === access)?.label ?? access;
  const me = bootstrap?.me;

  return (
    <PartBody>
      {made ? (
        <InviteLink made={made} onDone={() => setMade(null)} />
      ) : (
        <InviteForm burrow={burrow} full={full} max={max} onMade={setMade} />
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
                meta={`${label(inv.access)} · ${interpolate(w.invited, { date: dayOf(inv.expiresAt, tag) })}`}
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
          {me ? (
            <div className={styles.row} data-person="owner">
              <PersonAvatar avatarUrl={me.avatarUrl} initials={me.initials} tone={me.tone} size={36} />
              <span className={styles.rowMain}>
                <span className={styles.rowTitle}>{me.name}</span>
                <span className={styles.rowMeta}>
                  {t('mc.people.you')} · {w.owner}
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
              onRemove={() => setRemoving(m)}
            />
          ))}
          {members.length === 0 ? <p className={styles.empty}>{t('mc.people.none')}</p> : null}
        </div>
      </section>

      <RemoveDialog member={removing} onClose={() => setRemoving(null)} />
    </PartBody>
  );
}

/** Invite someone: their name, what they may do (each with its one line), Make invitation link. */
function InviteForm({
  burrow,
  full,
  max,
  onMade,
}: {
  burrow: string;
  full: boolean;
  max: number;
  onMade: (made: MembersInviteOutput) => void;
}) {
  const { t, tag } = useWebI18n();
  const { words } = useTheAgent(burrow);
  const choices = useMemo(() => accessChoices(words.name, tag), [words.name, tag]);
  const invite = useInviteMember();
  const ids = useId();
  const [name, setName] = useState('');
  const [access, setAccess] = useState<MemberAccess>('ask');
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();
  const ready = trimmed.length > 0 && !full && !invite.isPending;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setError(null);
    try {
      const made = await invite.mutateAsync({ name: trimmed, access });
      setName('');
      setAccess('ask');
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
        <fieldset className={p.choices}>
          <legend className={p.fieldLabel}>{t('mc.people.access')}</legend>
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

function MemberRow({
  member,
  choices,
  devices,
  onRemove,
}: {
  member: Member;
  choices: ReturnType<typeof accessChoices>;
  devices: string;
  onRemove: () => void;
}) {
  const { t, tag } = useWebI18n();
  const toast = useToast();
  const setAccess = useSetMemberAccess();
  const ids = useId();
  const seen = member.lastSeenAt
    ? t('mc.people.lastSeen', { when: ago(member.lastSeenAt, tag) })
    : t('mc.people.notSeen');
  return (
    <div className={styles.row} data-member={member.principalId}>
      <PersonAvatar
        avatarUrl={member.avatarUrl ?? undefined}
        initials={member.initials}
        tone={member.tone}
        size={36}
      />
      <span className={styles.rowMain}>
        <span className={styles.rowTitle}>{member.name}</span>
        <span className={styles.rowMeta}>
          {devices} · {seen}
        </span>
      </span>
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
    </div>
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
