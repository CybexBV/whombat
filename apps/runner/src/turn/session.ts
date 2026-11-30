/**
 * Which session a turn runs in (hermes-engine.md HE-18): the Hermes session (`hermes:<id>`) it was handed, as it is —
 * Hermes keeps the prompt it froze when the session began, so no prompt hash decides — or a fresh one.
 */

import { type AgentProvider, isHermesSessionId } from '@whombat/agent-runtime';
import { DEFAULT_AGENT_ENGINE, type DispatchContext, isDiggerSessionId } from '@whombat/core';
import type { BuiltTurn } from './input';
import type { TurnScope } from './scope';

/** The session a turn reports. */
export class TurnSession {
  /** The dispatch's session until the provider names its own. */
  id: string | undefined;

  constructor(id: string | undefined) {
    this.id = id;
  }

  /** What a beat says of the session. */
  forBeat(): { providerSessionId?: string } {
    return this.id ? { providerSessionId: this.id } : {};
  }

  /** What the completion says of the session. */
  reported(): { providerSessionId?: string } {
    return this.id ? { providerSessionId: this.id } : {};
  }

  /** What the turn's outcome says of it. */
  outcome(): { providerSessionId?: string } {
    return this.id ? { providerSessionId: this.id } : {};
  }
}

interface SessionPlan {
  /** The context the turn was built from (`shapeOf`). */
  turnCtx: DispatchContext;
  provider: AgentProvider;
  built: BuiltTurn;
}

/** The session the built turn runs in, set on its input. */
export function planSession(turn: Pick<TurnScope, 'ctx' | 'session'>, plan: SessionPlan): void {
  const { built } = plan;
  const engine = turn.ctx.dispatch.engine ?? DEFAULT_AGENT_ENGINE;
  const resumeId = built.input.resumeSessionId;
  // Each engine only resumes its own session format (`hermes:<id>` for Hermes, `digger:<id>` for Digger).
  const matchesEngine = engine === 'digger' ? isDiggerSessionId(resumeId) : isHermesSessionId(resumeId);
  if (resumeId && !matchesEngine) {
    delete built.input.resumeSessionId;
    turn.session.id = undefined;
  }
  // A resumed session carries only what is new since its last turn: one the engine lost fails, and the server tries
  // the turn again on a fresh session with the whole window.
}
