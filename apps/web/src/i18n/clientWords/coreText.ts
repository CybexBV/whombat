/**
 * The words of `@whombat/core`’s shared text, read in the page's language (`../clientWords.ts`).
 */
import { engineProblemCopy, hostRangeLabels } from '@whombat/core/text';
import { liveText } from './liveText';

export const ENGINE_PROBLEM_COPY = /*#__PURE__*/ liveText(engineProblemCopy);
export const HOST_RANGE_LABELS = /*#__PURE__*/ liveText(hostRangeLabels);
