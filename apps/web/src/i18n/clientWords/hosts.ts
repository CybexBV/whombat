/**
 * The words of the servers Whombat looks after, read in the page's language (`../clientWords.ts`).
 */
import {
  commandCopy,
  dashboardRangeWords,
  findMyFollowWords,
  findMyTimelineWords,
  findMyWords,
  guestStateWords,
  hostOptions,
  macWords,
  notificationWords,
  repointText,
  signInCopy,
  taskStatusWords,
  temporaryWords,
  updatesWords,
  windowsCopy,
} from '@whombat/client/hosts';
import { liveText } from './liveText';

export const COMMAND_COPY = /*#__PURE__*/ liveText(commandCopy);
export const FIND_MY_TIMELINE_WORDS = /*#__PURE__*/ liveText(findMyTimelineWords);
export const FIND_MY_WORDS = /*#__PURE__*/ liveText(findMyWords);
export const FIND_MY_FOLLOW_WORDS = /*#__PURE__*/ liveText(findMyFollowWords);
export const MAC_WORDS = /*#__PURE__*/ liveText(macWords);
export const REPOINT_TEXT = /*#__PURE__*/ liveText(repointText);
export const SIGN_IN_COPY = /*#__PURE__*/ liveText(signInCopy);
export const TEMPORARY_WORDS = /*#__PURE__*/ liveText(temporaryWords);
export const UPDATES_WORDS = /*#__PURE__*/ liveText(updatesWords);
export const WINDOWS_COPY = /*#__PURE__*/ liveText(windowsCopy);
export const DASHBOARD_RANGE_WORDS = /*#__PURE__*/ liveText(dashboardRangeWords);
export const GUEST_STATE_WORDS = /*#__PURE__*/ liveText(guestStateWords);
export const TASK_STATUS_WORDS = /*#__PURE__*/ liveText(taskStatusWords);
export const NOTIFICATION_WORDS = /*#__PURE__*/ liveText(notificationWords);
export const HOST_OPTIONS = /*#__PURE__*/ liveText(hostOptions);
