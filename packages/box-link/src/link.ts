/** Delivery decisions use the control contract. The state and backup rules also run at Home startup. */
import type { PushKind } from '@whombat/control-contracts/device';
import { type BoxLinkState, controlKnowsBox, linkRuns } from '@whombat/core/link';

export {
  type BoxLinkState,
  controlKnowsBox,
  type LinkBackupFacts,
  type LinkBackupUse,
  linkActive,
  linkBackupUse,
  linkRuns,
} from '@whombat/core/link';

/** Whether a push of `kind` may go through control now: a `security` one while control knows the box, others while Link runs. */
export function linkSendsPush(state: BoxLinkState, kind: PushKind): boolean {
  return kind === 'security' ? controlKnowsBox(state) : linkRuns(state);
}
