/**
 * Whombat's words in a turn (docs/decisions/hermes-engine.md HE-34): `SOUL.md`, `whombat.md` and the per-turn preface
 * (`prompt.ts`), the helpers they are made of, and what a turn may do (`access.ts`).
 */
export {
  isCommandsTurn,
  isWorkFolderTurn,
  networkFor,
  sandboxFor,
} from './access';
export { attachmentNote } from './attachments';
export {
  promptText,
  showsMessageFiles,
} from './feedback';
export { financeAccountantReadLines } from './finance-accountant-read';
export { financeReadTextLines } from './finance-read';
export {
  AUTOMATION_REPLY_LINE,
  NO_REPLY,
  reviewsChange,
  soulMd,
  turnPrompt,
  whombatMd,
} from './prompt';
