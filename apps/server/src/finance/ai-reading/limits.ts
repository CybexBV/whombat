/** Limits of Finance's AI reading that several of its parts keep to. */

/**
 * Longest a claimed or running quiet Finance AI reading turn may run, from when a runner claimed it, before housekeeping
 * ends it as timed out.
 */
export const FINANCE_AI_READ_MAX_MS = 10 * 60_000;

/**
 * Longest a queued quiet Finance AI reading turn may wait for a runner before housekeeping ends it as timed out.
 * Allows a tapped batch of waiting documents to work through the single reading profile without expiring in the queue.
 */
export const FINANCE_AI_READ_QUEUED_MAX_MS = 60 * 60_000;
