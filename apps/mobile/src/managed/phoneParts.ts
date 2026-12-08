/** What the phone itself keeps of its Whombats, as `leaving.ts` drops it: the real device's parts. */
import { WhombatLive } from '../../modules/whombat-live';
import { deviceBox } from '../data/secureBoxNative';
import { wipeShares } from '../data/shareInbox';
import { sweepUploadCopies } from '../data/uploadCopies';
import { knownPushRefs } from '../push/knownRefs';
import { phoneNotifications } from '../push/phoneNotifications';
import { type PhoneParts, wipePhone } from './leaving';

export const phoneParts: PhoneParts = {
  box: { remove: (scope, name) => deviceBox().remove(scope, name), wipe: () => deviceBox().wipe() },
  notifications: phoneNotifications,
  activities: { active: () => WhombatLive.active(), end: (key, burrow) => WhombatLive.end(key, burrow) },
  wipeShares,
  pushRefs: knownPushRefs,
  sweepUploads: sweepUploadCopies,
};

/** Another account signed in on this phone: nothing of the one before stays. */
export function wipeForAnotherAccount(): Promise<void> {
  return wipePhone(phoneParts);
}
