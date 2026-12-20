import { useBootstrap, useMyRole, useSessionProtocol, useSetBurrowPurpose } from '@whombat/client/react';
import { unifiedWords, whombatIdentityWords } from '@whombat/client/unified';
import { type Bootstrap, type BurrowAccent, type BurrowPurpose, burrowAccentOf } from '@whombat/core';
import { protocolAtLeast, UNIFIED_APP_MINOR } from '@whombat/protocol/session';
import { useEffect, useId, useState } from 'react';
import { useAppServices } from '../../app/providers';
import { Button } from '../../components/Button';
import { SectionLabel } from '../../components/SectionLabel';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { PurposePicker } from '../unified/PurposePicker';
import unifiedStyles from '../unified/unified.module.css';
import { WhombatIdentityEditor } from '../unified/WhombatIdentityEditor';
import { WhombatMark } from '../unified/WhombatMark';
import { WhombatPill } from '../unified/WhombatPill';
import styles from './SettingsScreen.module.css';

/** The icon on this device is personal. Only the owner can edit the Whombat's shared defaults. */
export function WhombatPurposeSection({ burrow }: { burrow: string }) {
  const { managed } = useAppServices();
  const { data } = useBootstrap({ params: { burrow } });
  const { tag } = useWebI18n();
  const words = whombatIdentityWords(tag);
  const id = useId();
  const [editing, setEditing] = useState(false);
  if (!data?.burrow) return null;
  const peerId = managed?.appliancePeerId;
  const name = data.burrow.name;
  const accent = burrowAccentOf(data.burrow);
  return (
    <>
      {peerId ? (
        <section className={styles.section} aria-labelledby={id}>
          <SectionLabel as="h2" id={id}>
            {words.title}
          </SectionLabel>
          <div className={styles.card}>
            <div className={styles.row}>
              <WhombatMark name={name} peerId={peerId} accent={accent} />
              <span className={styles.rowMain}>
                <span className={styles.rowTitle}>{name}</span>
                <span className={styles.rowMeta}>{words.here}</span>
              </span>
              <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
                {words.change}
              </Button>
            </div>
          </div>
          {editing ? (
            <WhombatIdentityEditor
              key={peerId}
              peerId={peerId}
              name={name}
              accent={accent}
              onClose={() => setEditing(false)}
            />
          ) : null}
        </section>
      ) : null}
      <PurposeDefaults burrow={burrow} box={data.burrow} />
    </>
  );
}

function PurposeDefaults({ burrow, box }: { burrow: string; box: Bootstrap['burrow'] }) {
  const ids = useId();
  const { locale } = useWebI18n();
  const w = unifiedWords(locale);
  const toast = useToast();
  const { managed } = useAppServices();
  const myRole = useMyRole(burrow);
  const protocol = useSessionProtocol();
  const setPurposeMut = useSetBurrowPurpose(burrow);

  const currentPurpose = box.purpose ?? null;
  const currentAccent = burrowAccentOf(box);

  const [editing, setEditing] = useState(false);
  const [purpose, setPurpose] = useState<BurrowPurpose | null>(currentPurpose);
  const [accent, setAccent] = useState<BurrowAccent>(currentAccent);
  const [applyDefaults, setApplyDefaults] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setPurpose(currentPurpose);
    setAccent(currentAccent);
  }, [currentPurpose, currentAccent]);

  const isOwner = !myRole.known || myRole.role === 'owner';
  const supported = !managed || protocolAtLeast(protocol, UNIFIED_APP_MINOR);
  if (!isOwner || !supported) return null;

  const save = async () => {
    setSaveError(null);
    const chosenPurpose = purpose ?? 'general';
    try {
      await setPurposeMut.mutateAsync({
        params: { burrow },
        body: { purpose: chosenPurpose, accent, applyDefaults },
      });
      managed?.onPurposeChanged?.({ purpose: chosenPurpose, accent });
      toast.show(w.purpose.saved);
      setEditing(false);
    } catch {
      setSaveError(w.purpose.saveFailed);
      toast.show(w.purpose.saveFailed);
    }
  };

  return (
    <section className={styles.section} aria-labelledby={`${ids}-label`} data-whombat-purpose="">
      <SectionLabel as="h2" id={`${ids}-label`}>
        {w.purpose.sectionTitle}
      </SectionLabel>
      <div className={styles.card}>
        <div className={styles.row} data-row="purpose">
          <span className={styles.rowMain}>
            <span className={styles.rowTitle}>
              <WhombatPill
                name={currentPurpose ? w.purposes[currentPurpose].label : box.name}
                purpose={currentPurpose}
                accent={currentAccent}
              />
            </span>
            <span className={styles.rowMeta}>{w.purpose.sectionSubtitle}</span>
          </span>
          <Button variant="secondary" size="sm" onClick={() => setEditing((open) => !open)}>
            {editing ? w.purpose.cancel : w.purpose.promptAction}
          </Button>
        </div>
        {editing && (
          <div
            style={{
              padding: 'var(--space-16)',
              borderTop: '1px solid var(--line)',
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--space-16)',
            }}
          >
            {saveError && (
              <p className={unifiedStyles.inlineError} role="alert">
                {saveError}
              </p>
            )}
            <PurposePicker
              value={purpose}
              accent={accent}
              onChange={(next) => {
                setPurpose(next.purpose);
                setAccent(next.accent);
              }}
              applyDefaults={applyDefaults}
              onApplyDefaultsChange={setApplyDefaults}
              showHeading={false}
              disabled={setPurposeMut.isPending}
            />
            <div style={{ display: 'flex', gap: 'var(--space-8)' }}>
              <Button
                variant="primary"
                size="sm"
                disabled={setPurposeMut.isPending}
                onClick={() => void save()}
              >
                {setPurposeMut.isPending ? w.purpose.saving : w.purpose.save}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
                {w.purpose.cancel}
              </Button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
