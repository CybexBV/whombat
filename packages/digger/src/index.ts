/**
 * Digger, Whombat's own engine (docs/digger/plan.md): a long-lived Node process in the person's pod that runs the
 * owner's private Chat turns while the developer setting is on, beside Hermes.
 */
export * from './claude/index.js';
export { attachLineReader, type LineReaderHandlers, writeDiggerMessage } from './framing.js';
export * from './model/index.js';
export {
  createTurnStores,
  OutsiderProfileError,
  type ResolvedTurnProfile,
  resolveTurnProfile,
  type TurnProfileOptions,
  type TurnProfileStores,
} from './profile.js';
export {
  type DiggerAskReply,
  type DiggerAskRequest,
  type TurnContext,
  type TurnResult,
  type TurnRunner,
  type WarmSession,
  WarmSessionStore,
} from './runner.js';
export { createScriptedDevTransport, type ScriptedDevTransportOptions } from './scripted.js';
export {
  DEFAULT_MAX_CONCURRENT_TURNS,
  DIGGER_VERSION,
  DiggerServer,
  type DiggerServerOptions,
  MAX_CONCURRENT_TURNS,
} from './server.js';
// The stand-in engine's reply, for protocol tests elsewhere; the stand-in runner itself is only for this package's tests.
export { DIGGER_SKELETON_REPLY } from './skeleton.js';
export {
  type AdaptBrowserToolOptions,
  type AdaptRegistryOptions,
  type AdaptSimpleToolOptions,
  adaptBrowserTool,
  adaptRegistryToLoopTools,
  adaptSimpleTool,
  createWriteRecorderBridge,
  type SimpleToolShape,
  writeLabelForTool,
} from './tool-adapter.js';
export {
  chooseModelTransport,
  DEFAULT_DIGGER_MODEL,
  routeSupportsNativeVision,
  type TransportChooser,
  type TransportChooserContext,
} from './transport.js';
export {
  createCompactionBeforeModelCall,
  injectActiveTodosIntoCompactedMessages,
  scheduleSessionBackgroundCompression,
  summaryUsageToTurnUsage,
  type TurnCompressionOptions,
} from './turn-compression.js';
export {
  DiggerTurnRunner,
  type DiggerTurnRunnerOptions,
  type ExtraToolsBundle,
  type ExtraToolsContext,
  type ExtraToolsProvider,
} from './turn-runner.js';
export { type BuildTurnToolsParams, type BuiltTurnTools, buildTurnTools } from './turn-tools.js';
