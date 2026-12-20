/**
 * Screen-mode copy kept separate from `model.ts` so boot sign-in screens never import `@whombat/client/desk`.
 */
import { liveText } from '../../../i18n/live';

export const SCREEN_MODE_TEXT = liveText({
  way: 'screenMode.way',
  use: 'screenMode.use',
  on: 'screenMode.on',
  title: 'screenMode.title',
  steps: 'screenMode.steps',
  works: 'screenMode.works',
  expired: 'screenMode.expired',
  again: 'screenMode.again',
  back: 'screenMode.back',
  failed: 'screenMode.failed',
  online: 'screenMode.online',
  offline: 'screenMode.offline',
  locked: 'screenMode.locked',
  unlocked: 'screenMode.unlocked',
  lock: 'screenMode.lock',
  unlock: 'screenMode.unlock',
  fullscreen: 'screenMode.fullscreen',
  exitFullscreen: 'screenMode.exitFullscreen',
  pin: 'screenMode.pin',
  pinWrong: 'screenMode.pinWrong',
  pinWait: 'screenMode.pinWait',
  noPin: 'screenMode.noPin',
  cancel: 'screenMode.cancel',
  delete: 'screenMode.delete',
  answerElsewhere: 'screenMode.answerElsewhere',
  lookElsewhere: 'screenMode.lookElsewhere',
  notNow: 'screenMode.notNow',
  of: 'screenMode.of',
  previous: 'screenMode.previous',
  next: 'screenMode.next',
  removed: 'screenMode.removed',
  page: 'screenMode.page',
});
