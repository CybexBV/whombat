import {
  DEFAULT_WHOMBAT_IDENTITY,
  unifiedWords,
  WHOMBAT_ICONS,
  whombatIdentity,
  whombatIdentityWords,
} from '@whombat/client/unified';
import { BURROW_ACCENTS, type BurrowAccent } from '@whombat/core/domain';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Modal, ModalTitle } from '../../components/Modal';
import { useWebI18n } from '../../i18n/provider';
import styles from './WhombatIdentityEditor.module.css';
import { WhombatMark } from './WhombatMark';
import { accentClassName } from './WhombatPill';
import { whombatIdentities } from './whombatIdentity';

/** A personal choice, available even when the Whombat is offline or belongs to someone else. */
export function WhombatIdentityEditor({
  peerId,
  name,
  displayName = name,
  accent,
  onClose,
}: {
  peerId: string;
  name: string;
  displayName?: string;
  accent: BurrowAccent;
  onClose: () => void;
}) {
  const { tag } = useWebI18n();
  const words = whombatIdentityWords(tag);
  const colours = unifiedWords(tag).accents;
  const [draft, setDraft] = useState(() => whombatIdentities.get(peerId));
  const [failed, setFailed] = useState(false);
  const selected = whombatIdentity(name, accent, draft);

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className={styles.dialog}
    >
      <ModalTitle className={styles.title}>{words.title}</ModalTitle>
      <div className={styles.preview}>
        <WhombatMark large name={name} accent={accent} choice={draft} />
        <div className={styles.details}>
          <b className={styles.name}>{displayName}</b>
          <span>{words.here}</span>
        </div>
      </div>
      <fieldset className={styles.field}>
        <legend>
          {words.icon} <span>· {words.icons[selected.icon]}</span>
        </legend>
        <div className={styles.choices}>
          {WHOMBAT_ICONS.map((icon) => (
            <button
              key={icon}
              type="button"
              className={styles.option}
              aria-pressed={selected.icon === icon}
              aria-label={words.icons[icon]}
              title={words.icons[icon]}
              onClick={() => setDraft({ ...draft, icon })}
            >
              <WhombatMark name={name} accent={accent} choice={{ ...draft, icon }} />
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset className={styles.field}>
        <legend>
          {words.colour} <span>· {colours[selected.accent]}</span>
        </legend>
        <div className={styles.choices}>
          {BURROW_ACCENTS.map((colour) => (
            <button
              key={colour}
              type="button"
              className={cx(styles.option, accentClassName(colour))}
              aria-pressed={selected.accent === colour}
              aria-label={colours[colour]}
              title={colours[colour]}
              onClick={() => setDraft({ ...draft, accent: colour })}
            >
              <span className={styles.swatch} />
            </button>
          ))}
        </div>
      </fieldset>
      {failed ? (
        <p className={styles.error} role="alert">
          {words.failed}
        </p>
      ) : null}
      <div className={styles.actions}>
        <Button
          className={styles.reset}
          variant="link"
          onClick={() => setDraft(DEFAULT_WHOMBAT_IDENTITY)}
          disabled={draft.icon === 'letter' && draft.accent === null}
        >
          {words.reset}
        </Button>
        <div className={styles.end}>
          <Button variant="ghost" onClick={onClose}>
            {words.cancel}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              if (whombatIdentities.set(peerId, draft)) onClose();
              else setFailed(true);
            }}
          >
            {words.save}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
