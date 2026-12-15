/**
 * Drizzle schema. Run `pnpm --filter @whombat/server db:generate` to create a migration after changing it, then give it
 * its `compat.json` entry. It matches the baseline (`migrations/0000_baseline.sql`, one-agent.md OA-S84) except what
 * only SQL says: `events_append_only()` and its triggers on `events` and `appliance_events`, the INCLUDE columns of
 * `events_listed_kind_idx` and `messages_top_level_idx`, and `authz_generation_seq`; from `0136_unread_search_indexes`,
 * the INCLUDE columns of `messages_thread_ord_idx`, `messages_thread_mentions_idx` and `messages_top_level2_idx`; and from `0062_finance`, the
 * journal's guards: `finance_append_only()` and its triggers on `finance_entries` and `finance_lines`, the deferred
 * constraint trigger `finance_entry_balanced` (debits equal credits, at least two lines) and `finance_closed_period`
 * (nothing dated in a closed month); and from `0089_finance_difference_explained_figures`, the trigger of the same name
 * that saves a difference's figures with each explanation written.
 */
export * from './activity';
export * from './attachments';
export * from './automation-waits';
export * from './automations';
export * from './backup-keys';
export * from './backup-places';
export * from './backups';
export * from './changes';
export * from './check-servers';
export * from './code';
export * from './code-projects';
export * from './collab';
export * from './commands';
export * from './connection-events';
export * from './connections-catalog';
export * from './connectors';
export * from './content';
export * from './conversations';
export * from './councils';
export * from './delegations';
export * from './deployments';
export * from './desk';
export * from './devices';
export * from './events';
export * from './exposure';
export * from './feedback';
export * from './finance';
export * from './finance-fx';
export * from './finance-rules';
export * from './finance-setup';
export * from './findmy';
export * from './followed-tasks';
export * from './gateway';
export * from './github';
export * from './guides';
export * from './helpdesk';
export * from './hermes';
export * from './home';
export * from './house';
export * from './house-automations';
export * from './house-ha-automations';
export * from './house-history';
export * from './incidents';
export * from './kept-sites';
export * from './looks-ahead';
export * from './mail-triggers';
export * from './managed';
export * from './merges';
export * from './onepassword';
export * from './principals';
export * from './projects';
export * from './prompts';
export * from './quiet';
export * from './quiet-windows';
export * from './restore-tests';
export * from './schedules';
export * from './server-asks';
export * from './server-cares';
export * from './server-names';
export * from './service-tests';
export * from './shares';
export * from './t3code';
export * from './team-reports';
export * from './tenancy';
export * from './thread-titles';
export * from './tracker';
export * from './update-notes';
export * from './usage';
export * from './vault';
export * from './victron';
export * from './voice';
export * from './work';
