/**
 * Permission key ids and grant tier schemas (decoupled from i18n catalog copy so headless engine processes do not
 * retain translation tables just to validate key ids).
 */
import { z } from 'zod';

export const KEY_IDS = [
  'repos.read_all',
  'canvas.write',
  // Developer
  'branch.feature.readwrite',
  'branch.feature.write',
  'tests.run',
  'tests_ci.run',
  'pr.open',
  'branch.shared.push',
  'workspace.scratch',
  // Researcher
  'messages.search',
  'repos.read',
  'web.browse',
  'browser.use',
  'messages.external',
  // Reviewer
  'pr.comment',
  'pr.request_changes',
  'pr.approve',
  // Operator
  'ci.run',
  'jobs.scheduled.run',
  'pipelines.retry',
  'deploy.staging',
  'deploy.production',
  // Support
  'customers.read',
  'helpwidget.reply',
  'tickets.tag',
  'refunds.issue',
  // Tracker reports
  'report.update',
  'report.reply',
  // Retired pack tools
  'packs.tool.read',
  'packs.tool.write',
  // Umbrella and restricted keys
  'merge',
  'merge.main',
  'branch.main.push',
  'code.write',
  'code.change',
  'deploy',
  'commands.destructive',
  'billing.write',
  // People-only burrow administration
  'agents.manage',
  'approvals.decide',
  'burrow.manage',
  'settings.change',
  'share.link',
  // Personal accounts
  'mail.read',
  'mail.organize',
  'mail.draft',
  'mail.send',
  'mail.delete',
  'calendar.read',
  'calendar.write',
  'calendar.invite',
  'files.read',
  'files.write',
  'files.share',
  'files.delete',
  'contacts.read',
  // Connected services
  'connections.read',
  'connections.write',
] as const;

export const KeyId = z.enum(KEY_IDS);
export type KeyId = z.infer<typeof KeyId>;

/** Grant tiers: `can` acts, `ask` needs a person to approve each time, `cannot` is blocked. */
export const Tier = z.enum(['can', 'ask', 'cannot']);
export type Tier = z.infer<typeof Tier>;

/** The highest tier an agent may ever hold for a key. `never` = people only. */
export const MaxTier = z.enum(['can', 'ask', 'never']);
export type MaxTier = z.infer<typeof MaxTier>;
