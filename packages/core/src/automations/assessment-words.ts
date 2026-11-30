/**
 * The words the server adds to an agent's assessment for an automation's cards and pull requests: the change's title,
 * what a yes changes, the card's question and how its title starts. Pure, so web and mobile read them the same way.
 */
import type { AutomationAssessment } from '../domain/automation.js';

/** How long a pull request title made from an assessment is at most. */
export const ASSESSMENT_PR_TITLE_MAX = 72;

/**
 * A tracker fix's pull request title after “Fix Acme Desk dev #12: ” (TA-51): the agent's `title`, else its `summary`
 * cut at a word, without an ending period. The server adds it to a step's `assessment` output as `prTitle`.
 */
export function assessmentPrTitle(a: Pick<AutomationAssessment, 'title' | 'summary'>): string {
  const own = a.title.trim().replace(/[.\s]+$/, '');
  if (own)
    return own.length <= ASSESSMENT_PR_TITLE_MAX ? own : `${own.slice(0, ASSESSMENT_PR_TITLE_MAX - 1)}…`;
  const first = (a.summary.split(/(?<=[.!?])\s/)[0] ?? a.summary).trim().replace(/[.\s]+$/, '');
  if (first.length <= ASSESSMENT_PR_TITLE_MAX) return first;
  const cut = first.slice(0, ASSESSMENT_PR_TITLE_MAX - 1);
  const word = cut.lastIndexOf(' ');
  return `${(word > 30 ? cut.slice(0, word) : cut).replace(/[,;:\s]+$/, '')}…`;
}

/**
 * What a yes on a fix's approval card makes happen, in the agent's words: its `fixPlan`, else (a bug it recommends
 * nothing for, a plan it left empty) the change's title, so the card never says “The change:” with nothing after it.
 * The server adds it to a step's `assessment` output as `change`.
 */
export function assessmentChange(a: Pick<AutomationAssessment, 'fixPlan' | 'title' | 'summary'>): string {
  return a.fixPlan.trim() || assessmentPrTitle(a);
}

/**
 * What the approval card of a recipe that fixes asks (0.71, CT-327, AR-52): “Fix this bug?” for a bug, “Make this
 * change?” for anything else its agent recommends. The server adds it to a step's `assessment` output as `question`.
 */
export function assessmentQuestion(a: Pick<AutomationAssessment, 'kind'>): string {
  return a.kind === 'bug' ? 'Fix this bug?' : 'Make this change?';
}

/**
 * How the approval card's title starts (0.71, CT-327, AR-52): “Fix” for a bug (“Fix #12: Totals round twice”),
 * “Suggested change for” otherwise (“Suggested change for #12: …”). The server adds it to a step's `assessment` output
 * as `offer`.
 */
export function assessmentOffer(a: Pick<AutomationAssessment, 'kind'>): string {
  return a.kind === 'bug' ? 'Fix' : 'Suggested change for';
}
