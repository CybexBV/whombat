/**
 * The runner's side of a turn's words (docs/decisions/hermes-engine.md HE-34): `SOUL.md`, `whombat.md` and the per-turn
 * preface are rendered by `@whombat/agent-runtime`'s `persona/prompt.ts` from the dispatch context; the runner reads the
 * “More detail” hint and quick replies off a final text (`splitEndLines`, shared with the server's posting tools) and
 * prepares the sandbox and network the agent's keys allow.
 */
export {
  AUTOMATION_REPLY_LINE,
  NO_REPLY,
  networkFor,
  personaGrants,
  REPLY_STYLE_LINES,
  reviewsChange,
  sandboxFor,
  soulMd,
  turnPrompt,
  WRITING_LINES,
  whombatMd,
} from '@whombat/agent-runtime';
