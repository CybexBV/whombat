/**
 * This Whombat → Backups, the copy away from home (Whombat docs/decisions/offsite-copy.md): what its card and the open
 * slot do on the phone (`BackupPlaceCards`). The storage's form (a bucket: set up, or changed), Whombat Link with the
 * Subscription Terms to tick (for the owner, while Link offers Link Backup: Whombat docs/decisions/link-per-account.md),
 * *Copy now*, and stopping the copy after a confirm in its own words (Turn off, Stop keeping a copy, Stop using it
 * here). The open form shows in the card in place of what it says. The words and views are `@whombat/client`'s
 * (`backupAwayCard`, `offsiteInput`, `offsiteLinkInput`), so the web says the same. A box from before doesn't name a
 * copy in its summary (`offsite` undefined): nothing is shown.
 */

import {
  OFFSITE_PRESETS,
  type OffsiteForm,
  type OffsiteRemoveWords,
  offsiteErrorText,
  offsiteFormFrom,
  offsiteInput,
  offsiteLinkDialogText,
  offsiteLinkInput,
  offsiteText,
  SUBSCRIPTION_TERMS_URL,
  SUBSCRIPTION_TERMS_VERSION,
} from '@whombat/client/managed';
import {
  useBackupOffsiteActions,
  useBackupOffsiteLinkChoice,
  useFollowOffsiteCopy,
} from '@whombat/client/react';
import type { ApplianceSession } from '@whombat/client/session';
import type { BackupOffsite, BackupOffsiteLinkChoice } from '@whombat/protocol/session';
import { type ReactNode, useState } from 'react';
import { Alert, Linking, Pressable, View } from 'react-native';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { ErrorLine, Field, Note } from './ui';
import { useBackupServiceStatus } from './useBackups';

/** What the copy's card says after an action: a copy on its way, or what went wrong. */
export interface AwayNote {
  text: string;
  error: boolean;
}

export interface BackupAwayActions {
  /** `summary.offsite`: undefined while the box doesn't say (nothing shown), null without a copy. */
  offsite: BackupOffsite | null | undefined;
  /** Whombat Link as the place, for the owner (`backup.offsite`'s `link`). */
  linkOffer: BackupOffsiteLinkChoice | null;
  /** Link offers Link Backup now. */
  linkAvailable: boolean;
  /** The open form (the storage's, or Whombat Link's terms), shown in the card in place of what it says. */
  form: ReactNode;
  note: AwayNote | null;
  say: (note: AwayNote | null) => void;
  copying: boolean;
  copyNow: () => void;
  /** The storage's form: to set one up, or to change the copy's (at Link: to use one instead). */
  openForm: () => void;
  /** Whombat Link's terms to tick, then *Turn on*. */
  openLink: () => void;
  /** Stops the copy after the confirm in its own words. */
  remove: (words: OffsiteRemoveWords) => void;
}

export function useBackupAway(session: ApplianceSession): BackupAwayActions {
  const { rawLocale } = useI18n();
  const W = offsiteText(rawLocale);
  const status = useBackupServiceStatus(session);
  const actions = useBackupOffsiteActions(session);
  const linkOffer = useBackupOffsiteLinkChoice(session);
  const [open, setOpen] = useState<'storage' | 'link' | null>(null);
  const [note, setNote] = useState<AwayNote | null>(null);
  const offsite = status.data?.summary.offsite;
  useFollowOffsiteCopy(offsite?.state);

  const copyNow = async () => {
    setNote(null);
    try {
      await actions.copyNow.mutateAsync();
      setNote({ text: W.queued, error: false });
    } catch (error) {
      setNote({ text: offsiteErrorText(error, rawLocale), error: true });
    }
  };

  const remove = (words: OffsiteRemoveWords) =>
    Alert.alert(words.title, words.lead, [
      { text: W.form.cancel, style: 'cancel' },
      {
        text: words.confirm,
        style: 'destructive',
        onPress: () => {
          setNote(null);
          actions.remove.mutate(undefined, {
            onError: (e) => setNote({ text: offsiteErrorText(e, rawLocale), error: true }),
          });
        },
      },
    ]);

  const close = () => setOpen(null);
  const form =
    open === 'link' ? (
      <LinkFormView
        onCancel={close}
        onSave={async (terms) => {
          await actions.set.mutateAsync(offsiteLinkInput(terms));
          close();
          setNote(null);
        }}
      />
    ) : open === 'storage' ? (
      <OffsiteFormView
        offsite={offsite ?? null}
        onCancel={close}
        onSave={async (input) => {
          await actions.set.mutateAsync(input);
          close();
          setNote(null);
        }}
      />
    ) : null;

  return {
    offsite,
    linkOffer,
    linkAvailable: linkOffer?.available === true,
    form,
    note,
    say: setNote,
    copying: actions.copyNow.isPending,
    copyNow: () => void copyNow(),
    openForm: () => {
      setNote(null);
      setOpen('storage');
    },
    openLink: () => {
      setNote(null);
      setOpen('link');
    },
    remove,
  };
}

/** Whombat Link keeps the copy: what it does in two sentences, the Subscription Terms to tick, and *Turn on*. */
function LinkFormView({
  onCancel,
  onSave,
}: {
  onCancel: () => void;
  onSave: (terms: string) => Promise<void>;
}) {
  const { rawLocale } = useI18n();
  const D = offsiteLinkDialogText(rawLocale);
  const theme = useTheme();
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (!agreed) return;
    setBusy(true);
    setError(null);
    try {
      await onSave(SUBSCRIPTION_TERMS_VERSION);
    } catch (err) {
      setError(offsiteErrorText(err, rawLocale));
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 14 }}>
      <Text size={17} weight={600}>
        {D.title}
      </Text>
      <Note text={D.lead} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' }}>
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: agreed, disabled: busy }}
          accessibilityLabel={`${D.termsAgree} ${D.termsLink}`}
          disabled={busy}
          onPress={() => setAgreed(!agreed)}
          style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 }}
        >
          <View
            style={{
              width: 22,
              height: 22,
              borderRadius: 6,
              borderWidth: 1.5,
              borderColor: agreed ? theme.colors.btn : theme.colors.line2,
              backgroundColor: agreed ? theme.colors.btn : theme.colors.sf,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {agreed ? (
              <Text size={14} weight={700} color={theme.colors.btnfg}>
                ✓
              </Text>
            ) : null}
          </View>
          <Text size={14.5} color={theme.colors.ink2}>
            {D.termsAgree}{' '}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="link"
          onPress={() => void Linking.openURL(SUBSCRIPTION_TERMS_URL)}
          style={{ minHeight: 44, justifyContent: 'center' }}
        >
          <Text size={14.5} color={theme.colors.ink} style={{ textDecorationLine: 'underline' }}>
            {D.termsLink}
          </Text>
        </Pressable>
      </View>
      <ErrorLine text={error} />
      <Button
        label={busy ? D.turningOn : D.confirm}
        size="lg"
        busy={busy}
        disabled={!agreed}
        onPress={() => void save()}
      />
      <Button label={D.cancel} variant="secondary" disabled={busy} onPress={onCancel} />
    </View>
  );
}

/** The form: the storage, its address, the bucket and the key; checked by the box before it keeps anything. */
function OffsiteFormView({
  offsite,
  onCancel,
  onSave,
}: {
  offsite: BackupOffsite | null;
  onCancel: () => void;
  onSave: (input: NonNullable<ReturnType<typeof offsiteInput>>) => Promise<void>;
}) {
  const { rawLocale } = useI18n();
  const W = offsiteText(rawLocale);
  const [form, setForm] = useState<OffsiteForm>(() => offsiteFormFrom(offsite));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const preset = OFFSITE_PRESETS.find((p) => p.provider === form.provider) ?? OFFSITE_PRESETS[0];

  const set = (patch: Partial<OffsiteForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setError(null);
  };

  const save = async () => {
    const input = offsiteInput(form);
    if (!input) {
      setError(W.form.missing);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSave(input);
    } catch (err) {
      setError(offsiteErrorText(err, rawLocale));
    } finally {
      setBusy(false);
    }
  };

  const field = (
    name: Exclude<keyof OffsiteForm, 'provider'>,
    label: string,
    options: { secret?: boolean; placeholder?: string; hint?: string; mono?: boolean } = {},
  ) => (
    <Field
      label={label}
      value={form[name]}
      onChangeText={(v) => set({ [name]: v })}
      mono={options.mono}
      {...(options.placeholder ? { placeholder: options.placeholder } : {})}
      {...(options.hint ? { hint: options.hint } : {})}
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete="off"
      secureTextEntry={options.secret}
    />
  );

  return (
    <View style={{ gap: 14 }}>
      <Text size={17} weight={600}>
        {offsite ? W.form.changeTitle : W.form.title}
      </Text>
      <Note text={W.form.lead} />
      <ProviderPicker value={form.provider} onPick={(provider) => set({ provider })} />
      {field('endpoint', W.form.endpoint, {
        placeholder: preset?.endpoint,
        hint: W.form.endpointHint[form.provider],
        mono: true,
      })}
      {field('bucket', W.form.bucket, { mono: true })}
      {field('folder', W.form.folder, { mono: true, hint: W.form.folderHint })}
      {field('accessKeyId', W.form.keyId, { mono: true })}
      {field('secretAccessKey', W.form.secret, { secret: true, hint: W.form.secretHint })}
      {preset?.region !== null || form.region
        ? field('region', W.form.region, {
            placeholder: preset?.region ?? '',
            hint: W.form.regionHint,
            mono: true,
          })
        : null}
      <ErrorLine text={error} />
      <Button label={busy ? W.form.saving : W.form.save} size="lg" busy={busy} onPress={() => void save()} />
      <Button label={W.form.cancel} variant="secondary" disabled={busy} onPress={onCancel} />
    </View>
  );
}

function ProviderPicker({
  value,
  onPick,
}: {
  value: OffsiteForm['provider'];
  onPick: (provider: OffsiteForm['provider']) => void;
}) {
  const { rawLocale } = useI18n();
  const W = offsiteText(rawLocale);
  const theme = useTheme();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={W.form.provider} style={{ gap: 8 }}>
      {OFFSITE_PRESETS.map((p) => {
        const on = p.provider === value;
        return (
          <Touchable
            key={p.provider}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={W.form.providers[p.provider]}
            onPress={() => onPick(p.provider)}
            ringRadius={14}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              minHeight: 48,
              paddingVertical: 10,
              paddingHorizontal: 14,
              borderRadius: 14,
              borderWidth: 1.5,
              borderColor: on ? theme.colors.ink : theme.colors.line,
              backgroundColor: theme.colors.sf,
            }}
          >
            <View
              style={{
                width: 18,
                height: 18,
                borderRadius: 9,
                borderWidth: on ? 5 : 1.5,
                borderColor: on ? theme.colors.btn : theme.colors.line2,
              }}
            />
            <Text size={15} weight={600}>
              {W.form.providers[p.provider]}
            </Text>
          </Touchable>
        );
      })}
    </View>
  );
}
