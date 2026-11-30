/**
 * Help and about → NAME (docs/decisions/settings-pages.md STP-09): the Whombat's own name, the one in the side bar, with
 * Rename. The box renames its burrow and gives the new name to its screen and its account by itself; the hosted app
 * also renames it in the organization's list.
 */
import { WHOMBAT_NAME_MAX, whombatNameError } from '@whombat/client/managed';
import { useBootstrap, useRenameBurrow } from '@whombat/client/react';
import { useId, useState } from 'react';
import { useAppServices } from '../../app/providers';
import { Button } from '../../components/Button';
import { Input } from '../../components/Input';
import { Modal, ModalClose, ModalTitle } from '../../components/Modal';
import { SectionLabel } from '../../components/SectionLabel';
import { useToast } from '../../components/Toast';
import { WHOMBAT_NAME_TEXT } from '../../i18n/clientWords';
import m from '../machine/Machine.module.css';
import styles from './SettingsScreen.module.css';
import tw from './ThisWhombat.module.css';

export function WhombatNameSection({ burrow }: { burrow: string }) {
  const T = WHOMBAT_NAME_TEXT;
  const ids = useId();
  const { data: bootstrap } = useBootstrap({ params: { burrow } });
  const [renaming, setRenaming] = useState(false);
  const name = bootstrap?.burrow.name;
  if (!name) return null;
  return (
    <section className={styles.section} aria-labelledby={`${ids}-label`} data-whombat-name="">
      <SectionLabel as="h2" id={`${ids}-label`}>
        {T.section}
      </SectionLabel>
      <div className={styles.card}>
        <div className={styles.row} data-row="name">
          <span className={styles.rowMain}>
            <span className={styles.rowTitle}>{name}</span>
            <span className={styles.rowMeta}>{T.meta}</span>
          </span>
          <Button
            variant="secondary"
            size="sm"
            aria-label={T.renameLabel(name)}
            onClick={() => setRenaming(true)}
          >
            {T.rename}
          </Button>
        </div>
      </div>
      {renaming ? <RenameDialog burrow={burrow} name={name} onClose={() => setRenaming(false)} /> : null}
    </section>
  );
}

function RenameDialog({ burrow, name, onClose }: { burrow: string; name: string; onClose: () => void }) {
  const T = WHOMBAT_NAME_TEXT;
  const { managed } = useAppServices();
  const toast = useToast();
  const id = useId();
  const rename = useRenameBurrow(burrow);
  const [typed, setTyped] = useState(name);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async () => {
    const next = typed.trim();
    const wrong = whombatNameError(next);
    if (wrong) return setProblem(wrong);
    if (next === name) return onClose();
    setBusy(true);
    setProblem(null);
    try {
      await rename.mutateAsync({ params: { burrow }, body: { name: next } });
      // The hosted app's list of the organization's Whombats takes it too; the box has it either way.
      if (managed?.control && managed.orgId && !managed.page)
        await managed.control
          .renameAppliance({ orgId: managed.orgId, device: managed.applianceId, name: next })
          .catch(() => {});
      toast.show(T.done(next));
      onClose();
    } catch {
      setProblem(T.failed);
      setBusy(false);
    }
  };
  return (
    <Modal open onOpenChange={(open) => (open ? null : onClose())} width="md">
      <form
        className={tw.dialog}
        noValidate
        data-whombat-rename=""
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className={tw.dialogHead}>
          <ModalTitle className={tw.dialogTitle}>{T.title}</ModalTitle>
        </div>
        <div className={m.fields}>
          <div className={m.field}>
            <label className={m.label} htmlFor={id}>
              {T.field}
            </label>
            <Input
              id={id}
              value={typed}
              placeholder={T.placeholder}
              maxLength={WHOMBAT_NAME_MAX}
              autoFocus
              invalid={problem !== null}
              onChange={(e) => {
                setTyped(e.target.value);
                setProblem(null);
              }}
            />
          </div>
        </div>
        {problem ? (
          <span className={tw.dialogNote} role="alert" data-problem="">
            {problem}
          </span>
        ) : null}
        <div className={tw.dialogActions}>
          <ModalClose asChild>
            <Button variant="secondary" size="lg">
              {T.cancel}
            </Button>
          </ModalClose>
          <Button variant="primary" size="lg" type="submit" disabled={busy}>
            {busy ? T.saving : T.save}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
