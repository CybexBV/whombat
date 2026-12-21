import { useQueryClient } from '@tanstack/react-query';
import {
  avatarErrorText,
  membersErrorText,
  membersWords,
  quietChoiceOf,
  settleNote,
  settleQuietChoices,
} from '@whombat/client';
import { queryKeys } from '@whombat/client/query';
import {
  useApiMutation,
  useBootstrap,
  useChatPreferences,
  useMyRole,
  useSaveChatPreferences,
  useTheAgent,
} from '@whombat/client/react';
import type { ChatPreferences } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { PersonName } from '@whombat/core/domain';
import { MessageCircle, Pencil } from 'lucide-react';
import { type ChangeEvent, type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Input } from '../../components/Input';
import { SectionLabel } from '../../components/SectionLabel';
import { SegmentedControl } from '../../components/SegmentedControl';
import { useToast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { AVATAR_COPY } from '../../i18n/clientWords';
import { currentLocale, useWebI18n } from '../../i18n/provider';
import { INBOX_WORDS, SETTLE_WORDS } from '../../i18n/shared';
import { PersonAvatar } from '../messaging/PersonAvatar';
import { SettingChoice } from './PageParts';
import { photoFromFile } from './photo';
import styles from './SettingsScreen.module.css';
import { useDeveloperTools } from './useDeveloperTools';

export function ProfileTab({ burrow, children }: { burrow: string; children: ReactNode }) {
  // When Chat's threads settle is the owner's (their Chat); a member has their profile only (members-channels.md).
  const { role, admin } = useMyRole(burrow);
  const member = role === 'member';
  const people = membersWords(useWebI18n().tag);
  const roleName = member ? (admin ? people.roles.admin.label : people.member) : people.owner;
  return (
    <>
      <ProfileSection burrow={burrow} roleName={roleName} />
      {children}
      {member ? null : <ChatSection burrow={burrow} />}
    </>
  );
}

/**
 * CHAT (Whombat chat-settle.md CHS-06, chat-inbox.md CIB-09; app chat-inbox-web.md): when threads settle by themselves —
 * never, after a day, three days or a week — and, for a developer, when the pull request they asked for merges, then
 * the note that one the assistant works on or that waits for an answer never does. Saved at once
 * (`me.updatePreferences`), like the theme.
 */
function ChatSection({ burrow }: { burrow: string }) {
  const ids = useId();
  const toast = useToast();
  const { words } = useTheAgent(burrow);
  const prefs = useChatPreferences(burrow);
  const save = useSaveChatPreferences(burrow);
  // Pull requests are a developer's: the switch shows only where GitHub or website feedback is connected.
  const developer = useDeveloperTools(burrow);
  const { t } = useWebI18n();
  const change = (next: ChatPreferences) =>
    void save(next).then(
      (ok) => ok || toast.show(t('common.couldntSave')),
      () => toast.show(t('common.couldntSave')),
    );
  // A day count set elsewhere (the assistant may set 1–90) shows as the nearest choice until one is picked here.
  const quiet = quietChoiceOf(prefs.settleQuietDays, currentLocale());
  const choices = settleQuietChoices(currentLocale()).map((c) => ({
    value: String(c.days ?? 'never'),
    label: c.label,
  }));
  return (
    <section className={styles.section} aria-labelledby={`${ids}-chat`} data-section="chat">
      <SectionLabel as="h2" id={`${ids}-chat`}>
        {SETTLE_WORDS.chat.toUpperCase()}
      </SectionLabel>
      <div className={styles.card}>
        <SettingChoice
          title={t('settings.settle')}
          line={
            prefs.settleQuietDays === quiet.days
              ? quiet.label
              : t('settings.afterDays', { days: prefs.settleQuietDays ?? 0 })
          }
          icon={MessageCircle}
        >
          <div className={cx(styles.row, !developer && styles.lastRow)} data-quiet-choice="">
            <span className={styles.rowMain}>
              <span className={styles.rowTitle} id={`${ids}-quiet`}>
                {INBOX_WORDS.quietChoice}
              </span>
              <span className={styles.rowMeta} id={`${ids}-quiet-hint`}>
                {INBOX_WORDS.quietChoiceHint}
              </span>
            </span>
            <SegmentedControl
              label={INBOX_WORDS.quietChoice}
              role="radiogroup"
              size="sm"
              describedBy={`${ids}-quiet-hint`}
              options={choices}
              value={String(quiet.days ?? 'never')}
              onChange={(v) => change({ ...prefs, settleQuietDays: v === 'never' ? null : Number(v) })}
            />
          </div>
          {developer ? (
            <div className={cx(styles.row, styles.lastRow)}>
              <span className={styles.rowMain}>
                <label className={styles.rowTitle} htmlFor={`${ids}-merged`}>
                  {SETTLE_WORDS.mergedSwitch}
                </label>
                <span className={styles.rowMeta} id={`${ids}-merged-hint`}>
                  {SETTLE_WORDS.mergedHint}
                </span>
              </span>
              <Toggle
                id={`${ids}-merged`}
                checked={prefs.settleMerged}
                aria-describedby={`${ids}-merged-hint`}
                onCheckedChange={(on) => change({ ...prefs, settleMerged: on })}
              />
            </div>
          ) : null}
          <p className={styles.sectionNote}>{settleNote(words.name)}</p>
        </SettingChoice>
      </div>
    </section>
  );
}

// Send just the name. The account keeps any title already saved on another client.
function ProfileSection({ burrow, roleName }: { burrow: string; roleName: string }) {
  const toast = useToast();
  const qc = useQueryClient();
  const ids = useId();
  const { data: bootstrap } = useBootstrap({ params: { burrow } });
  const updateProfile = useApiMutation(api.me.updateProfile);
  const setAvatar = useApiMutation(api.me.setAvatar);
  const fileInput = useRef<HTMLInputElement>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const me = bootstrap?.me;
  const [name, setName] = useState('');
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { t } = useWebI18n();

  // Start from (and follow) the saved profile until the person edits a field.
  const savedName = me?.name ?? '';
  useEffect(() => {
    setName(savedName);
  }, [savedName]);

  const dirty = name.trim() !== savedName;

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    const parsedName = PersonName.safeParse(name);
    if (!parsedName.success) {
      setError(parsedName.error.issues[0]?.message ?? t('profile.nameMissing'));
      return;
    }
    setError(null);
    let result: Awaited<ReturnType<typeof updateProfile.mutateAsync>>;
    try {
      result = await updateProfile.mutateAsync({
        body: { name: parsedName.data },
      });
    } catch (err) {
      // A refused name (a member taking the owner's or the assistant's) is said under the field.
      setError(membersErrorText(err, currentLocale()));
      return;
    }
    if (result.status === 'ok') {
      refreshProfile();
      setEditing(false);
      toast.show(t('profile.saved'));
    }
  }

  /** What shows the person: this burrow's bootstrap and the account. */
  function refreshProfile() {
    void qc.invalidateQueries({ queryKey: queryKeys.conversations.bootstrap({ params: { burrow } }) });
    void qc.invalidateQueries({ queryKey: queryKeys.me.get() });
  }

  /** A new photo (base64, cropped and sized here) or none (`null`): account-wide, like the name. */
  async function savePhoto(image: () => Promise<string | null>) {
    setPhotoBusy(true);
    try {
      const photo = await image();
      const result = await setAvatar.mutateAsync({ body: { image: photo } });
      if (result.status === 'ok') {
        refreshProfile();
        toast.show(photo === null ? AVATAR_COPY.removed : AVATAR_COPY.saved);
      }
    } catch (err) {
      toast.show(avatarErrorText(err));
    } finally {
      setPhotoBusy(false);
    }
  }

  function handlePhotoPicked(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // The same file picked again must fire `change` again.
    event.target.value = '';
    if (file) void savePhoto(() => photoFromFile(file));
  }

  const canChangePhoto = !!me && !photoBusy;
  const pickPhoto = () => fileInput.current?.click();

  return (
    <section className={styles.section} aria-label={t('profile.section')}>
      <div className={styles.card}>
        <div className={styles.profileSummary}>
          {me ? (
            // The avatar is the way to a new photo too (PA-05): the same picker as Change photo.
            <button
              type="button"
              className={styles.avatarButton}
              onClick={pickPhoto}
              disabled={!canChangePhoto}
              aria-label={AVATAR_COPY.change}
              title={AVATAR_COPY.change}
              data-photo-button=""
            >
              <PersonAvatar
                avatarUrl={me.avatarUrl}
                initials={me.initials}
                tone={me.tone}
                size={56}
                label={me.name}
              />
            </button>
          ) : (
            <span className={styles.avatarSlot} aria-hidden="true" />
          )}
          <span className={styles.rowMain}>
            <strong>{savedName}</strong>
            <span className={styles.rowMeta}>{[roleName, me?.title].filter(Boolean).join(' · ')}</span>
          </span>
          <Button
            variant="secondary"
            size="lg"
            aria-expanded={editing}
            disabled={!me || updateProfile.isPending}
            onClick={() => {
              setName(savedName);
              setError(null);
              setEditing(!editing);
            }}
          >
            {!editing && <Icon icon={Pencil} size={16} />}
            {t(editing ? 'common.cancel' : 'settings.edit')}
          </Button>
        </div>
        {editing && (
          <>
            <form className={cx(styles.row, styles.profileRow)} onSubmit={handleSave} noValidate>
              <div className={styles.profileFields}>
                <label className={styles.profileField} htmlFor={`${ids}-name`}>
                  <span className={styles.fieldLabel}>{t('profile.nameLabel')}</span>
                  <Input
                    id={`${ids}-name`}
                    size="lg"
                    autoComplete="name"
                    maxLength={80}
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      if (error) setError(null);
                    }}
                    invalid={error !== null}
                    aria-describedby={error ? `${ids}-error` : undefined}
                  />
                </label>
                {error && (
                  <span id={`${ids}-error`} className={styles.fieldError} role="alert">
                    {error}
                  </span>
                )}
              </div>
              <Button
                type="submit"
                variant="secondary"
                size="lg"
                disabled={!me || !dirty || !name.trim() || updateProfile.isPending}
              >
                {t('common.save')}
              </Button>
            </form>
            <div className={styles.row} data-photo-row="">
              <span className={styles.rowMain}>
                <span className={styles.rowTitle}>{t('profile.photo')}</span>
                <span className={styles.rowMeta}>{t('profile.photoHint')}</span>
              </span>

              {me?.avatarUrl ? (
                <Button
                  variant="link"
                  size="sm"
                  disabled={!canChangePhoto}
                  onClick={() => void savePhoto(async () => null)}
                >
                  {AVATAR_COPY.remove}
                </Button>
              ) : null}
              <Button variant="secondary" size="lg" disabled={!canChangePhoto} onClick={pickPhoto}>
                {AVATAR_COPY.change}
              </Button>
            </div>
          </>
        )}
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          hidden
          tabIndex={-1}
          aria-hidden="true"
          onChange={handlePhotoPicked}
          data-photo-input=""
        />
      </div>
    </section>
  );
}

/**
 * Your signing key (Settings → Sign-in and security → Audit log and signing keys): everything you do on this Whombat is
 * signed with it; its fingerprint, for comparing with the audit log's.
 */
export function SigningKeyRow({ burrow }: { burrow: string }) {
  const { data: bootstrap } = useBootstrap({ params: { burrow } });
  const { t } = useWebI18n();
  return (
    <div className={styles.row}>
      <span className={styles.rowMain}>
        <span className={styles.rowTitle}>{t('profile.signingKey')}</span>
        <span className={styles.rowMeta}>
          {t('profile.signingKeyHint', { name: bootstrap?.burrow.name ?? t('profile.thisWhombat') })}
        </span>
      </span>
      <span className={styles.fingerprint} title={t('profile.fingerprint')}>
        {bootstrap?.me.fingerprint ?? ''}
      </span>
    </div>
  );
}
