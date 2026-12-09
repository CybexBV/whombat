/**
 * The labels of `@whombat/core`’s domain, read in the page's language (`../clientWords.ts`).
 */
import {
  backupPlaceText,
  connectorProviderLabels,
  feedbackAssessmentStateLabels,
  feedbackOutcomeLabels,
  feedbackStatusLabels,
  providerLabels,
} from '@whombat/core/domain';
import { liveText } from './liveText';

export const CONNECTOR_PROVIDER_LABELS = /*#__PURE__*/ liveText(connectorProviderLabels);
export const FEEDBACK_OUTCOME_LABELS = /*#__PURE__*/ liveText(feedbackOutcomeLabels);
export const FEEDBACK_STATUS_LABELS = /*#__PURE__*/ liveText(feedbackStatusLabels);
export const PROVIDER_LABELS = /*#__PURE__*/ liveText(providerLabels);
export const BACKUP_PLACE_TEXT = /*#__PURE__*/ liveText(backupPlaceText);
export const FEEDBACK_ASSESSMENT_STATE_LABELS = /*#__PURE__*/ liveText(feedbackAssessmentStateLabels);
