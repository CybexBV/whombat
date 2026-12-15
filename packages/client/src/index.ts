/**
 * `@whombat/client` — typed HTTP client over the `@whombat/core` REST contract and the reconnecting
 * realtime client. Shared by web and React Native (no DOM-only APIs here).
 *
 * Subpaths: `@whombat/client/query` (TanStack Query keys, options, cache reducers),
 * `@whombat/client/react` (provider and hooks), `@whombat/client/web` (browser helpers).
 */

export * from './agentFace';
export * from './agentKeys';
export * from './agentLook';
export * from './agentManage';
export * from './agentName';
export * from './agentPermissions';
export * from './approvalTonight';
export * from './assessment';
export * from './automationAsker';
export * from './automationView';
export * from './avatarPhoto';
export * from './backup';
export * from './cardDisplay';
export * from './cardFrame';
export * from './chat';
export * from './codeProjects';
export * from './codeTokens';
export * from './composer';
export * from './conversations';
export * from './council';
export * from './councilSetups';
export * from './delegation';
export * from './delegationAi';
export * from './digger';
export * from './featureRequest';
export * from './files';
export * from './financeCard';
export * from './gateway';
export * from './guides';
export * from './handoff';
export * from './home';
export * from './host';
export * from './http/client';
export * from './http/errors';
export * from './http/problem';
export type * from './http/types';
export * from './i18n';
export * from './imap';
export * from './job';
export * from './jobResult';
export * from './keptSites';
export * from './localModel';
export * from './looksAhead';
export * from './members';
export * from './memory';
export * from './mermaid';
export * from './modelEffort';
export * from './movedCard';
export * from './notifications';
export * from './onePassword';
export * from './paths';
export * from './places';
export * from './projectPlan';
export * from './projectWork';
export * from './prompts';
export * from './pullRequests';
export * from './realtime/realtime';
export * from './runs';
export * from './schedules';
export * from './sendEnd';
export {
  OutcomeRedactedError,
  OutcomeUnknownError,
  phaseForError,
  wentThrough,
} from './session';
export * from './settingsGroups';
export * from './settingsPages';
export * from './shares';
export * from './svg';
export * from './teamReports';
export * from './threads';
export {
  itemsNeedNewerApp,
  leftOut,
  PART_NEEDS_NEWER_APP,
  SCREEN_NEEDS_NEWER_APP,
  UNSUPPORTED_CARD,
} from './tolerant';
export * from './trackerItem';
export * from './uploads';
export * from './usageView';
export * from './vaultAsk';
export * from './vaultForm';
export * from './vaultRow';
export * from './vaultSaved';
export * from './weatherNews';
export * from './working';
export * from './workLine';
export * from './zoom';
