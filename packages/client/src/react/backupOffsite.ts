/**
 * The copy somewhere else in React (Whombat offsite-copy.md): what the box says of its second place rides in the backup
 * summary (`summary.offsite`, read with the Backups page's overview), so this only changes it — set up, removed, copied
 * now — and reads the page again after. A box from before has no `summary.offsite`: the page doesn't offer it.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type BackupOffsiteLinkChoice,
  type BackupOffsiteState,
  type BackupSetOffsiteInput,
  LINK_BACKUP_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { useCallback, useEffect } from 'react';
import type { z } from 'zod';
import { QUERY_ROOT } from '../query/keys';
import { OperationError, sessionOps } from '../session/managed-ops';
import type { ApplianceSession } from '../session/types';
import { useReloadBackupOptions } from './backupOptions';
import { useSessionProtocol } from './context';

export const BACKUP_OFFSITE_LINK_QUERY_KEY = [QUERY_ROOT, 'backup', 'offsite', 'link'] as const;

/**
 * Whether Whombat Link can keep the copy (`backup.offsite`'s `link`, session minor 127): what the owner's choice in the
 * section shows. Null from an older box, for someone who isn't the owner, and while it isn't known.
 */
export function useBackupOffsiteLinkChoice(
  session: ApplianceSession | null | undefined,
): BackupOffsiteLinkChoice | null {
  const knows = protocolAtLeast(useSessionProtocol(), LINK_BACKUP_MINOR);
  const q = useQuery({
    queryKey: BACKUP_OFFSITE_LINK_QUERY_KEY,
    queryFn: async () => {
      try {
        return (await sessionOps.backupOffsite(session as ApplianceSession)).link ?? null;
      } catch (error) {
        // A box whose backup service can't say, or a member it refuses: no choice to show.
        if (error instanceof OperationError) return null;
        throw error;
      }
    },
    enabled: !!session && knows,
    retry: false,
    staleTime: 60_000,
  });
  return q.data ?? null;
}

/** Reads Backups and the Whombat Link choice again after a change. */
function useReloadOffsite(): () => Promise<void> {
  const reload = useReloadBackupOptions();
  const qc = useQueryClient();
  return useCallback(async () => {
    await Promise.all([reload(), qc.invalidateQueries({ queryKey: BACKUP_OFFSITE_LINK_QUERY_KEY })]);
  }, [reload, qc]);
}

export function useBackupOffsiteActions(session: ApplianceSession | null | undefined) {
  const reload = useReloadOffsite();
  const set = useMutation({
    mutationFn: (input: z.input<typeof BackupSetOffsiteInput>) =>
      sessionOps.backupSetOffsite(session as ApplianceSession, input),
    onSuccess: () => reload(),
  });
  const remove = useMutation({
    mutationFn: () => sessionOps.backupRemoveOffsite(session as ApplianceSession),
    onSettled: () => reload(),
  });
  const copyNow = useMutation({
    mutationFn: () => sessionOps.backupCopyOffsite(session as ApplianceSession),
    onSettled: () => reload(),
  });
  return { set, remove, copyNow };
}

/** How often the page reads Backups again while a copy runs: the box re-reads the copy's state once a minute too. */
export const OFFSITE_FOLLOW_MS = 60_000;

/** While a copy runs (or the first one is on its way) the page reads Backups again now and then, to say when it's done. */
export function useFollowOffsiteCopy(state: BackupOffsiteState | null | undefined): void {
  const reload = useReloadBackupOptions();
  useEffect(() => {
    if (state !== 'first' && state !== 'copying') return;
    const timer = setInterval(() => void reload(), OFFSITE_FOLLOW_MS);
    return () => clearInterval(timer);
  }, [reload, state]);
}
