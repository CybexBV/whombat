/**
 * Settings → This Whombat → Backups, the copy away from home (Whombat docs/decisions/offsite-copy.md): a second copy of
 * the backups in a bucket the person owns, or, for the owner while Whombat Link offers Link Backup
 * (docs/decisions/link-per-account.md), at Whombat Link, turned on with the Subscription Terms ticked. The page's Away
 * from home card (`BackupWhere.tsx`) shows it; this is what it does: Copy now, Change (the bucket's form, checked before
 * it is kept), Whombat Link's dialog, and stopping it — “Stop keeping a copy” for a bucket, Turn off (Link Backup off for
 * the account) at Link, and “Stop using it here” for a copy at Link that only reads after Link Backup or Link ended.
 * The words and views are `@whombat/client`'s (`backupAwayCard`, `offsiteInput`, `offsiteView`), so the phone says the
 * same.
 */

import {
  OFFSITE_PRESETS,
  type OffsiteForm,
  offsiteErrorText,
  offsiteFormFrom,
  offsiteInput,
  offsiteLinkDialogText,
  offsiteLinkInput,
  offsiteText,
  offsiteView,
  SUBSCRIPTION_TERMS_URL,
  SUBSCRIPTION_TERMS_VERSION,
} from '@whombat/client/managed';
import {
  useBackupOffsiteActions,
  useBackupOffsiteLinkChoice,
  useBackupServiceStatus,
  useFollowOffsiteCopy,
} from '@whombat/client/react';
import type { BackupOffsite, BackupOffsiteLinkChoice } from '@whombat/protocol/session';
import { type FormEvent, type ReactNode, useId, useState } from 'react';
import { useAppServices } from '../../app/providers';
import { Button } from '../../components/Button';
import { Input } from '../../components/Input';
import { Modal, ModalClose, ModalDescription, ModalTitle } from '../../components/Modal';
import { liveText } from '../../i18n/clientWords';
import { currentLocale } from '../../i18n/provider';
import bd from './BackupDestination.module.css';
import os from './BackupOffsite.module.css';
import tw from './ThisWhombat.module.css';

const W = liveText(offsiteText);

/** What the copy away from home offers, for its card or the open slot where it goes. */
export interface BackupAwayFlow {
  /** The copy; null while there is none; undefined when the box doesn't say (a box from before): nothing is shown. */
  offsite: BackupOffsite | null | undefined;
  /** Whombat Link as the place, for the owner (`available` while Link offers Link Backup); null otherwise. */
  link: BackupOffsiteLinkChoice | null;
  /** What Copy now or a stop said, or why it didn't work. */
  note: { text: string; error: boolean } | null;
  copying: boolean;
  copyNow: () => void;
  /** Whombat Link's dialog, with the terms to tick. */
  turnOnLink: () => void;
  /** The bucket's form: a new copy, or changing the one there is. */
  openForm: (mode: 'new' | 'change') => void;
  /** Stopping it, after its confirm. */
  askRemove: () => void;
  dialogs: ReactNode;
}

export function useBackupAwayFlow(): BackupAwayFlow {
  const { session } = useAppServices();
  const status = useBackupServiceStatus(session);
  const actions = useBackupOffsiteActions(session);
  const [editing, setEditing] = useState<'new' | 'change' | null>(null);
  const [removing, setRemoving] = useState(false);
  const [linking, setLinking] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const offsite = status.data?.summary.offsite;
  const link = useBackupOffsiteLinkChoice(session) ?? null;
  useFollowOffsiteCopy(offsite?.state);
  const removeWords = offsite
    ? offsiteView(offsite, currentLocale(), { linkAvailable: link?.available === true }).remove
    : null;

  const copyNow = async () => {
    setNote(null);
    try {
      await actions.copyNow.mutateAsync();
      setNote({ text: W.queued, error: false });
    } catch (error) {
      setNote({ text: offsiteErrorText(error, currentLocale()), error: true });
    }
  };

  const remove = async () => {
    setRemoving(false);
    setNote(null);
    try {
      await actions.remove.mutateAsync();
    } catch (error) {
      setNote({ text: offsiteErrorText(error, currentLocale()), error: true });
    }
  };

  const dialogs = (
    <>
      {linking ? (
        <LinkDialog
          onClose={() => setLinking(false)}
          onSave={async (terms) => {
            await actions.set.mutateAsync(offsiteLinkInput(terms));
            setLinking(false);
            setNote(null);
          }}
        />
      ) : null}

      {editing ? (
        <OffsiteDialog
          offsite={editing === 'change' ? (offsite ?? null) : null}
          onClose={() => setEditing(null)}
          onSave={async (input) => {
            await actions.set.mutateAsync(input);
            setEditing(null);
            setNote(null);
          }}
        />
      ) : null}

      <Modal open={removing} onOpenChange={(open) => !open && setRemoving(false)} width="md">
        {removing && removeWords ? (
          <div className={tw.dialog}>
            <div className={tw.dialogHead}>
              <ModalTitle className={tw.dialogTitle}>{removeWords.title}</ModalTitle>
              <ModalDescription className={tw.dialogLead}>{removeWords.lead}</ModalDescription>
            </div>
            <div className={tw.dialogActions}>
              <ModalClose asChild>
                <Button variant="secondary" size="lg">
                  {W.form.cancel}
                </Button>
              </ModalClose>
              <Button variant="primary" size="lg" onClick={() => void remove()}>
                {removeWords.confirm}
              </Button>
            </div>
          </div>
        ) : null}
      </Modal>
    </>
  );

  return {
    offsite,
    link,
    note,
    copying: actions.copyNow.isPending,
    copyNow: () => void copyNow(),
    turnOnLink: () => setLinking(true),
    openForm: setEditing,
    askRemove: () => setRemoving(true),
    dialogs,
  };
}

/** Turn Link Backup on for this Whombat's copy: what it does in two sentences and the Subscription Terms to tick. */
function LinkDialog({ onClose, onSave }: { onClose: () => void; onSave: (terms: string) => Promise<void> }) {
  const D = offsiteLinkDialogText(currentLocale());
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!agreed) return;
    setBusy(true);
    setError(null);
    try {
      await onSave(SUBSCRIPTION_TERMS_VERSION);
    } catch (err) {
      setError(offsiteErrorText(err, currentLocale()));
      setBusy(false);
    }
  };
  return (
    <Modal open onOpenChange={(open) => !open && !busy && onClose()} width="md">
      <form className={tw.dialog} onSubmit={(e) => void save(e)} noValidate data-backup-offsite-link-form="">
        <div className={tw.dialogHead}>
          <ModalTitle className={tw.dialogTitle}>{D.title}</ModalTitle>
          <ModalDescription className={tw.dialogLead}>{D.lead}</ModalDescription>
        </div>
        <div className={os.check}>
          <input
            id={id}
            type="checkbox"
            className={os.checkBox}
            checked={agreed}
            disabled={busy}
            onChange={(e) => setAgreed(e.target.checked)}
          />
          <label htmlFor={id} className={os.checkLabel}>
            {D.termsAgree}{' '}
            <a href={SUBSCRIPTION_TERMS_URL} target="_blank" rel="noopener">
              {D.termsLink}
            </a>
          </label>
        </div>
        {error ? (
          <p className={bd.error} role="alert">
            {error}
          </p>
        ) : null}
        <div className={tw.dialogActions}>
          <Button variant="secondary" size="lg" type="button" disabled={busy} onClick={onClose}>
            {D.cancel}
          </Button>
          <Button variant="primary" size="lg" type="submit" disabled={busy || !agreed}>
            {busy ? D.turningOn : D.confirm}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Set up or change the copy: the storage, its address, the bucket and the key; checked before it is kept. */
function OffsiteDialog({
  offsite,
  onClose,
  onSave,
}: {
  offsite: BackupOffsite | null;
  onClose: () => void;
  onSave: (input: NonNullable<ReturnType<typeof offsiteInput>>) => Promise<void>;
}) {
  const [form, setForm] = useState<OffsiteForm>(() => offsiteFormFrom(offsite));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const preset = OFFSITE_PRESETS.find((p) => p.provider === form.provider) ?? OFFSITE_PRESETS[0];

  const set = (patch: Partial<OffsiteForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setError(null);
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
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
      setError(offsiteErrorText(err, currentLocale()));
    } finally {
      setBusy(false);
    }
  };

  const field = (
    name: Exclude<keyof OffsiteForm, 'provider'>,
    label: string,
    options: {
      type?: string;
      placeholder?: string;
      hint?: string;
      mono?: boolean;
      autoComplete?: string;
    } = {},
  ) => (
    <div className={bd.field}>
      <label className={bd.label} htmlFor={`${id}-${name}`}>
        {label}
      </label>
      <Input
        id={`${id}-${name}`}
        size="md"
        type={options.type ?? 'text'}
        autoComplete={options.autoComplete ?? 'off'}
        spellCheck={false}
        placeholder={options.placeholder}
        className={options.mono ? bd.mono : undefined}
        aria-describedby={options.hint ? `${id}-${name}-hint` : undefined}
        value={form[name]}
        onChange={(e) => set({ [name]: e.target.value })}
      />
      {options.hint ? (
        <span id={`${id}-${name}-hint`} className={bd.hint}>
          {options.hint}
        </span>
      ) : null}
    </div>
  );

  return (
    <Modal open onOpenChange={(open) => !open && !busy && onClose()} width="lg">
      <form className={tw.dialog} onSubmit={(e) => void save(e)} noValidate data-backup-offsite-form="">
        <div className={tw.dialogHead}>
          <ModalTitle className={tw.dialogTitle}>{offsite ? W.form.changeTitle : W.form.title}</ModalTitle>
          <ModalDescription className={tw.dialogLead}>{W.form.lead}</ModalDescription>
        </div>
        <div className={bd.form}>
          <fieldset className={bd.kinds} aria-labelledby={`${id}-provider`}>
            <legend id={`${id}-provider`} className={bd.label}>
              {W.form.provider}
            </legend>
            {OFFSITE_PRESETS.map((p) => (
              <label key={p.provider} className={bd.kind} data-selected={p.provider === form.provider}>
                <input
                  type="radio"
                  name={`${id}-provider`}
                  value={p.provider}
                  className={bd.kindRadio}
                  checked={p.provider === form.provider}
                  onChange={() => set({ provider: p.provider })}
                />
                <span className={bd.kindTitle}>{W.form.providers[p.provider]}</span>
              </label>
            ))}
          </fieldset>
          {field('endpoint', W.form.endpoint, {
            placeholder: preset?.endpoint,
            hint: W.form.endpointHint[form.provider],
            mono: true,
          })}
          <div className={bd.pair}>
            {field('bucket', W.form.bucket, { mono: true })}
            {field('folder', W.form.folder, { mono: true, hint: W.form.folderHint })}
          </div>
          <div className={bd.pair}>
            {field('accessKeyId', W.form.keyId, { mono: true })}
            {field('secretAccessKey', W.form.secret, { type: 'password', autoComplete: 'new-password' })}
          </div>
          <p className={bd.hint}>{W.form.secretHint}</p>
          {preset?.region !== null || form.region
            ? field('region', W.form.region, {
                placeholder: preset?.region ?? '',
                hint: W.form.regionHint,
                mono: true,
              })
            : null}
          {error ? (
            <p className={bd.error} role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <div className={tw.dialogActions}>
          <Button variant="secondary" size="lg" type="button" disabled={busy} onClick={onClose}>
            {W.form.cancel}
          </Button>
          <Button variant="primary" size="lg" type="submit" disabled={busy}>
            {busy ? W.form.saving : W.form.save}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
