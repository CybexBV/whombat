/**
 * Backup categories Whombat no longer has. Whombat House is gone, and with it its category `house`: every box had it
 * among its default ticks, so older apps, saved defaults and stored files and restores may still name it. It still
 * parses (`isRetiredBackupCategory`), and the server never offers, writes or shows it.
 */
import {
  type BackupCategoryId,
  type BackupFileView,
  type BackupRestoreView,
  isRetiredBackupCategory,
} from '@whombat/core';

/** The categories without the retired ones. */
export function withoutRetired(ids: readonly BackupCategoryId[]): BackupCategoryId[] {
  return ids.filter((id) => !isRetiredBackupCategory(id));
}

/** Saved default ticks without the retired ones; none left means none saved (`null`), so the box's own apply. */
export function defaultsWithoutRetired(
  ids: readonly BackupCategoryId[] | null | undefined,
): BackupCategoryId[] | null {
  if (!ids) return null;
  const kept = withoutRetired(ids);
  return kept.length > 0 ? kept : null;
}

/** A stored progress, without its step when that step is a retired category's. */
function stepOf<P extends { step: BackupCategoryId | null }>(progress: P | null): P | null {
  return progress?.step && isRetiredBackupCategory(progress.step) ? { ...progress, step: null } : progress;
}

/**
 * A backup file's view as every app reads it: nothing of a retired category. A file that held only retired categories
 * isn't shown at all (null): a view names at least one.
 */
export function fileViewWithoutRetired(view: BackupFileView): BackupFileView | null {
  const categories = withoutRetired(view.categories);
  if (categories.length === 0) return null;
  return { ...view, categories, progress: stepOf(view.progress) };
}

/** A restore's view as every app reads it: nothing of a retired category, its summary included; none left, not shown. */
export function restoreViewWithoutRetired(view: BackupRestoreView): BackupRestoreView | null {
  const categories = withoutRetired(view.categories);
  if (categories.length === 0) return null;
  return {
    ...view,
    categories,
    progress: stepOf(view.progress),
    summary: view.summary
      ? {
          ...view.summary,
          categories: view.summary.categories.filter((c) => !isRetiredBackupCategory(c.id)),
          notes: view.summary.notes.filter(
            (n) => n.category === null || !isRetiredBackupCategory(n.category),
          ),
        }
      : null,
  };
}
