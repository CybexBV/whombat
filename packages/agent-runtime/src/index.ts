/**
 * @whombat/agent-runtime — agent turns on Hermes Agent (hermes-engine.md HE-01): the provider, the CLIs it runs (their
 * sign-in, checks and model lists), the managed sandbox, workspaces and the agent's words.
 */
import type { AgentProvider as AgentProviderKind } from '@whombat/core';

/** What an agent runs on (`AgentModelRuntime.provider`): Claude Code, Codex, or a model on the person's network. */
export type ProviderKind = AgentProviderKind;

export {
  agentEnvExtras,
  type Confinement,
  credentialPaths,
  findBwrap,
  identityEnv,
  onPath,
  toolchainConfigPaths,
} from './access';
export * from './access/managed/index';
export * from './acp/index';
export {
  ATTACHMENT_LIMITS,
  attachmentSection,
  needsBytes,
  type PlannedAttachment,
  planAttachments,
} from './attachments';
export {
  type AgentProvider,
  type Availability,
  BASIC_CAPABILITIES,
  type PodDiggerConnection,
  type PodNeeds,
  type ProviderCapabilities,
  TIMING_PHASES,
  type ToolAsk,
  type ToolAskAnswer,
  type TurnAttachment,
  type TurnEvent,
  type TurnGateway,
  type TurnInput,
  type TurnSteer,
  type TurnSteering,
  type TurnUsage,
  unavailableKind,
} from './contract';
export * from './credentials';
export * from './digger/index';
export {
  classifyTurnFailure,
  claudePlanResetAt,
  gatewayRoomAt,
} from './failures';
export {
  FILES_IN_HOME,
  filesTurnLines,
  planTurnFiles,
  type TurnFilesPlan,
} from './files';
export * from './hermes/index';
export { defaultWhombatHome, defaultWorkspaceRoot } from './host';
export { connectWhombatMcp, type McpTarget, type WhombatMcp } from './mcp-client';
export * from './models/index';
export { isFinanceReadTurn, isOutsideTurn, runsApart } from './outside';
export * from './persona/index';
export { type CliKind, cliAvailability, listCliModels } from './providers/cli-check';
export * from './usage/index';
export {
  type CleanupResult,
  type CommitPaths,
  type HostLock,
  hostLock,
  hostLockWaiters,
  LockBusyError,
  WorkspaceBusyError,
  WorkspaceFencedError,
  WorkspaceManager,
  type WorkspaceTarget,
} from './workspace';
