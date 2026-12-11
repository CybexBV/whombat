/** The commands of tracker reports and monitoring findings, for the registry. */
import { mirrorTrackerFinding } from './findings';
import { mirrorTrackerItem } from './mirror';
import { reportUpdated } from './people';

export const TRACKER_COMMANDS = [mirrorTrackerItem, mirrorTrackerFinding, reportUpdated];
