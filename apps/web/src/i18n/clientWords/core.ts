/**
 * The words `@whombat/core` itself builds, read in the page's language (`../clientWords.ts`).
 */
import {
  aheadWords,
  automationPlanStateLabels,
  deploymentHowLabels,
  deskWords,
  deviceTierLabels,
  emojiGroupLabels,
  newsKindWords,
  newsWords,
  placeSettingWords,
  prFileShownText,
  prStatusLabels,
  reviewStateLabels,
  scheduleCopyWords,
  scheduleStatusLabels,
  trackerStatusLabels,
  turnFailureLabels,
} from '@whombat/core';
import { liveText } from './liveText';

export const DESK_WORDS = /*#__PURE__*/ liveText(deskWords);
export const LOOKS_AHEAD_WORDS = /*#__PURE__*/ liveText(aheadWords);
export const NEWS_WORDS = /*#__PURE__*/ liveText(newsWords);
export const PLACE_SETTING_WORDS = /*#__PURE__*/ liveText(placeSettingWords);
export const DEPLOYMENT_HOW_LABELS = /*#__PURE__*/ liveText(deploymentHowLabels);
export const DEVICE_TIER_LABELS = /*#__PURE__*/ liveText(deviceTierLabels);
export const EMOJI_GROUP_LABELS = /*#__PURE__*/ liveText(emojiGroupLabels);
export const PR_FILE_SHOWN_TEXT = /*#__PURE__*/ liveText(prFileShownText);
export const PR_STATUS_LABELS = /*#__PURE__*/ liveText(prStatusLabels);
export const REVIEW_STATE_LABELS = /*#__PURE__*/ liveText(reviewStateLabels);
export const SCHEDULE_COPY = /*#__PURE__*/ liveText(scheduleCopyWords);
export const SCHEDULE_STATUS_LABELS = /*#__PURE__*/ liveText(scheduleStatusLabels);
export const TRACKER_STATUS_LABELS = /*#__PURE__*/ liveText(trackerStatusLabels);
export const TURN_FAILURE_LABELS = /*#__PURE__*/ liveText(turnFailureLabels);
export const AUTOMATION_PLAN_STATE_LABELS = /*#__PURE__*/ liveText(automationPlanStateLabels);
export const NEWS_KIND_WORDS = /*#__PURE__*/ liveText(newsKindWords);
