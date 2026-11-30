/**
 * Digger, Whombat's own engine (docs/digger/plan.md): a long-lived Node process in the person's pod that runs the
 * owner's private Chat turns while the developer setting is on, beside Hermes.
 */
export const DIGGER_VERSION = '0.0.0';

export * from './claude/index.js';
export * from './gate/index.js';
export * from './model/index.js';
