/**
 * Digger, Whombat's own engine (docs/digger/plan.md): a long-lived Node process in the person's pod that runs the
 * owner's private Chat turns while the developer setting is on, beside Hermes.
 */
export { attachLineReader, type LineReaderHandlers, writeDiggerMessage } from './framing';
export {
  type DiggerAskReply,
  type DiggerAskRequest,
  type TurnContext,
  type TurnResult,
  type TurnRunner,
  type WarmSession,
  WarmSessionStore,
} from './runner';
export { DIGGER_VERSION, DiggerServer, type DiggerServerOptions } from './server';
export { DIGGER_SKELETON_REPLY, SkeletonTurnRunner, type SkeletonTurnRunnerOptions } from './skeleton';
