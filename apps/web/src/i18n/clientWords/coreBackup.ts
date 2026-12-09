/**
 * The words of backups from `@whombat/core`, read in the page's language (`../clientWords.ts`).
 */
import { backupCopy, backupOnDifferentLabels } from '@whombat/core/backup';
import { liveText } from './liveText';

export const BACKUP_COPY = /*#__PURE__*/ liveText(backupCopy);
export const BACKUP_ON_DIFFERENT_LABELS = /*#__PURE__*/ liveText(backupOnDifferentLabels);
