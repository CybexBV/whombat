import { useBlocker } from '@tanstack/react-router';
import { useAgent, useBootstrap, useTheAgent } from '@whombat/client/react';
import type { AgentProfile } from '@whombat/core';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { LoadErrorNote } from '../../../app/runtime';
import { Button } from '../../../components/Button';
import { SkeletonRows } from '../../../components/ListState';
import { Modal, ModalTitle } from '../../../components/Modal';
import { useWebI18n } from '../../../i18n/provider';
import { YourAi } from '../../ai/YourAi';
import { CredentialSection } from '../CredentialSection';
import styles from './AgentTab.module.css';

/** What every part with the agent's profile gets. `onDirtyChange` tells the page there are unsaved changes. */
export interface SettingsTabProps {
  burrow: string;
  profile: AgentProfile;
  onDirtyChange: (dirty: boolean) => void;
}

/**
 * A part of a Settings page that works on the agent's profile: it waits for the profile, holds the part's body, and
 * asks before leaving it with unsaved changes (the save bar's “Leave without saving?”).
 */
export function AgentProfilePart({
  burrow,
  part,
  label,
  children,
}: {
  burrow: string;
  /** The part's key: another part resets the unsaved state. */
  part: string;
  label: string;
  children: (props: SettingsTabProps) => ReactNode;
}) {
  const { t } = useWebI18n();
  const { words } = useTheAgent(burrow);
  const { data: profile, error, refetch } = useAgent({ params: { burrow } }, { retry: false });
  const { data: bootstrap } = useBootstrap({ params: { burrow } });
  const [dirty, setDirty] = useState(false);

  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => {
      if (!dirtyRef.current) return false;
      const was = current.search as { tab?: string; part?: string };
      const goes = next.search as { tab?: string; part?: string };
      return current.pathname !== next.pathname || was.tab !== goes.tab || was.part !== goes.part;
    },
    enableBeforeUnload: () => dirtyRef.current,
    withResolver: true,
  });
  // A part that goes away (switched, left) has nothing unsaved any more.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when another part opens
  useEffect(() => setDirty(false), [part]);

  if (!profile || !bootstrap) {
    return error ? (
      <LoadErrorNote
        error={error}
        message={`Couldn’t load ${words.name}’s settings. Try again in a moment.`}
        onRetry={() => void refetch()}
      />
    ) : (
      <SkeletonRows count={4} lines={1} />
    );
  }

  return (
    <>
      <section className={styles.partBody} aria-label={label} data-agent-part={part}>
        {children({ burrow, profile, onDirtyChange: setDirty })}
      </section>
      <Modal
        open={blocker.status === 'blocked'}
        onOpenChange={(open) => {
          if (!open) blocker.reset?.();
        }}
      >
        <ModalTitle className={styles.confirmTitle}>{t('agent.leaveTitle')}</ModalTitle>
        <p className={styles.confirmText}>{t('agent.leaveBody', { part: label.toLowerCase() })}</p>
        <div className={styles.confirmActions}>
          <Button variant="secondary" size="xl" onClick={() => blocker.reset?.()}>
            {t('agent.stay')}
          </Button>
          <Button
            variant="primary"
            size="xl"
            onClick={() => {
              setDirty(false);
              dirtyRef.current = false;
              blocker.proceed?.();
            }}
          >
            {t('agent.discardChanges')}
          </Button>
        </div>
      </Modal>
    </>
  );
}

/**
 * AI sign-in: the sign-in the assistant runs on, then your Claude and ChatGPT sign-ins with how much is left; first on
 * AI and model, above which model and how hard it thinks.
 */
export function AiSignInPart({ burrow, profile }: SettingsTabProps) {
  const provider = profile.agent.runtime.provider;
  return (
    <>
      {/* A model on the network needs no one's sign-in (AP-5041). */}
      {provider !== 'local' ? <CredentialSection burrow={burrow} provider={provider} /> : null}
      <YourAi burrow={burrow} only="signins" />
    </>
  );
}
