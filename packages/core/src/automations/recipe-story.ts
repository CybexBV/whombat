/**
 * Plain-word summaries for recipe assessments and condition outcomes.
 * Re-exported through `recipes.ts` so callers keep one entry point.
 */
import type {
  AssessmentImportance,
  AutomationAssessment,
  AutomationRecipe,
  RecipeFix,
} from '../domain/automation.js';
import { isFindingRecipe } from './finding-recipe.js';

/** The least important bug that is fixed, and how the form and the sentence say it. */
export const RECIPE_FIX_IMPORTANCE: readonly { id: AssessmentImportance; label: string; bugs: string }[] = [
  { id: 'critical', label: 'Critical', bugs: 'critical bugs' },
  { id: 'high', label: 'High or more', bugs: 'bugs of high importance or more' },
  { id: 'medium', label: 'Medium or more', bugs: 'bugs of medium importance or more' },
  { id: 'low', label: 'Any bug', bugs: 'bugs' },
];

/**
 * The GitHub login of the repo's own GitHub Actions (`GITHUB_TOKEN`), who opens the issues a workflow opens. Only GitHub
 * Apps have a `[bot]` login, and the `github-actions` app is GitHub's, so no person can open an issue as it.
 */
export const GITHUB_ACTIONS_LOGIN = 'github-actions[bot]';

export const IMPORTANCE_ORDER: readonly AssessmentImportance[] = ['critical', 'high', 'medium', 'low'];

const ASSESSMENT_KIND_WORDS: Record<AutomationAssessment['kind'], string> = {
  bug: 'Bug',
  feature: 'Feature request',
  question: 'Question',
  not_a_bug: 'Not a bug',
  duplicate: 'Duplicate',
  unclear: 'Unclear',
};
const CONFIDENCE_WORDS: Record<AutomationAssessment['confidence'], string> = {
  high: 'sure',
  medium: 'fairly sure',
  low: 'unsure',
};

/** “Bug · high importance · sure · small fix”, “Duplicate of #12 · low importance · fairly sure”. */
export function assessmentLine(a: AutomationAssessment): string {
  if (a.kind === 'unclear' && a.confidence === 'low') return 'Not assessed';
  const kind =
    a.kind === 'duplicate' && a.duplicateOf
      ? `Duplicate of #${a.duplicateOf}`
      : ASSESSMENT_KIND_WORDS[a.kind];
  const parts = [kind, `${a.importance} importance`, CONFIDENCE_WORDS[a.confidence]];
  if (a.kind === 'bug') parts.push(`${a.size} fix`);
  return parts.join(' · ');
}

/** The assessment of a turn that reported none: nothing follows from it. */
export function unassessed(): AutomationAssessment {
  return {
    kind: 'unclear',
    importance: 'low',
    confidence: 'low',
    size: 'large',
    summary: 'No assessment was reported.',
    fixPlan: '',
    title: '',
    details: '',
    duplicateOf: null,
    recommends: 'nothing',
    reply: '',
    replyAsks: false,
    language: '',
    value: null,
    valueWhy: '',
    approvedReply: '',
    declineReason: '',
    declinedReply: '',
  };
}

/** What a recipe fixes: GitHub issues, tracker reports, or monitoring findings (`trigger.item`). */
export function fixedItem(recipe: AutomationRecipe): 'issue' | 'report' | 'finding' {
  if (isFindingRecipe(recipe)) return 'finding';
  return recipe.when.kind === 'tracker' ? 'report' : 'issue';
}

/** The importance a bug needs for the fix chain without a recommendation, and to be fixed without asking. */
export function importantEnough(
  fix: RecipeFix | undefined,
  importance: AssessmentImportance | undefined,
): boolean {
  const min = IMPORTANCE_ORDER.indexOf(fix?.minImportance ?? 'high');
  return importance !== undefined && IMPORTANCE_ORDER.indexOf(importance) <= min;
}

/**
 * The parts of a GitHub comment around the agent's answer: `heading` (“**Bug · high importance · sure · small fix**”
 * and a blank line; empty when nothing was assessed) and `detailsBlock` (the technical details folded in a `<details>`
 * block; empty without any). The server adds them to a step's `assessment` output.
 */
export function assessmentMarkdown(a: AutomationAssessment): { heading: string; detailsBlock: string } {
  const line = assessmentLine(a);
  return {
    heading: line === 'Not assessed' ? '' : `**${line}**\n\n`,
    detailsBlock: a.details.trim()
      ? `\n\n<details>\n<summary>Technical details</summary>\n\n${a.details.trim()}\n\n</details>`
      : '',
  };
}

const KIND_PHRASES: Record<AutomationAssessment['kind'], string> = {
  bug: 'a bug',
  feature: 'a feature request',
  question: 'a question',
  not_a_bug: 'not a bug',
  duplicate: 'a duplicate',
  unclear: 'unclear',
};

/** Names a condition's story uses: the agent's. */
export interface StoryNames {
  agent: string;
}

const get = (scope: Record<string, unknown>, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>(
      (cur, key) => (cur && typeof cur === 'object' ? (cur as Record<string, unknown>)[key] : undefined),
      scope,
    );

function listWords(parts: readonly string[], last: 'or' | 'and'): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} ${last} ${parts.at(-1)}`;
}

/**
 * What a recipe's check decided, in plain words (null for a step that isn't one of its checks): “No: Dusty says it’s
 * not a bug and recommends no change.”, “Yes: Dusty suggests a change.”, “Yes, a person decides: Dusty isn’t sure
 * enough and someone is assigned to it.” `holds` is the condition's outcome and `scope` what it read (with the gate's
 * fresh GitHub facts). An assessment without `recommends` recommends nothing.
 */
export function recipeConditionStory(
  recipe: AutomationRecipe,
  stepId: string,
  holds: boolean,
  scope: Record<string, unknown>,
  names: StoryNames,
): string | null {
  const fix = recipe.fix;
  const a = (get(scope, 'steps.ask.assessment') ?? {}) as Partial<AutomationAssessment>;
  const importantBug = a.kind === 'bug' && importantEnough(fix, a.importance);
  const bugs = RECIPE_FIX_IMPORTANCE.find((i) => i.id === (fix?.minImportance ?? 'high'))?.bugs ?? 'bugs';
  // A feature request the person said to build.
  const build = get(scope, 'steps.decide.build') === true;
  switch (stepId) {
    case 'needs_words':
      if (get(scope, 'steps.decide.decided') !== true) return 'No: there was no decision to tell.';
      return holds
        ? `Yes: ${names.agent} puts your words to the customer.`
        : `No: ${names.agent}’s draft goes as it is.`;
    case 'worth_fixing': {
      if (isFindingRecipe(recipe)) {
        if (holds) return `Yes: ${names.agent} found a software problem a change fixes.`;
        if (!a.kind || (a.kind === 'unclear' && a.confidence === 'low'))
          return `No: ${names.agent} didn’t say what it is.`;
        return `No: ${names.agent} doesn’t recommend a code change.`;
      }
      if (holds && build) return 'Yes: you approved building it.';
      if (holds) {
        if (importantBug)
          return a.importance === 'critical'
            ? `Yes: ${names.agent} says it’s a critical bug.`
            : `Yes: ${names.agent} says it’s a bug of ${a.importance ?? 'some'} importance.`;
        return a.kind === 'bug'
          ? `Yes: ${names.agent} suggests fixing this bug of ${a.importance ?? 'low'} importance.`
          : `Yes: ${names.agent} suggests a change.`;
      }
      if (get(scope, 'trigger.item') !== fixedItem(recipe))
        return 'No: only issues are fixed, and this is a pull request.';
      if (!a.kind || (a.kind === 'unclear' && a.confidence === 'low'))
        return `No: ${names.agent} didn’t say what it is.`;
      if (a.kind === 'unclear') return `No: ${names.agent} couldn’t tell what it is.`;
      if (a.kind === 'feature' && get(scope, 'steps.decide.decided') !== undefined)
        return 'No: it’s a feature request, and you didn’t say to build it.';
      if (a.kind !== 'bug') {
        const what =
          a.kind === 'duplicate' && a.duplicateOf ? `a duplicate of #${a.duplicateOf}` : KIND_PHRASES[a.kind];
        return `No: ${names.agent} says it’s ${what} and recommends no change.`;
      }
      return `No: it’s a bug of ${a.importance ?? 'low'} importance and ${names.agent} recommends no change.`;
    }
    case 'needs_yes': {
      if (!holds && build) return 'No: you approved building it.';
      if (!holds) return `No: everything checks out, so ${names.agent} fixes it on its own.`;
      if (!importantBug)
        return a.kind === 'bug'
          ? `Yes, a person decides: it’s a bug of ${a.importance ?? 'low'} importance, and only ${bugs} are fixed without asking.`
          : `Yes, a person decides: ${names.agent} suggests a change, and only ${bugs} are fixed without asking.`;
      const reasons: string[] = [];
      const report = recipe.when.kind === 'tracker';
      if (report && a.recommends !== 'change')
        reasons.push(`${names.agent} doesn’t recommend changing the code`);
      if (!report && a.confidence !== 'high') reasons.push(`${names.agent} isn’t sure enough`);
      if (!report && a.size !== 'small') reasons.push('the fix isn’t small');
      const byActions = get(scope, 'trigger.author') === GITHUB_ACTIONS_LOGIN;
      if (!report && get(scope, 'trigger.trusted') !== true && !(byActions && fix?.trustActions))
        reasons.push(
          byActions
            ? 'GitHub Actions opened the issue, and fixing those on its own is off'
            : 'someone without access to the repo opened the issue',
        );
      if (!report && get(scope, 'trigger.assigned') !== false) reasons.push('someone is assigned to it');
      if (!report && get(scope, 'trigger.linkedPr') !== false)
        reasons.push('a pull request is already linked');
      if (get(scope, 'run.test') === true) reasons.push('it’s a test run');
      const today = Number(get(scope, 'run.today.fix') ?? 0);
      if (fix && today >= fix.maxPerDay)
        reasons.push(`${today} ${today === 1 ? 'fix' : 'fixes'} already started today`);
      return reasons.length
        ? `Yes, a person decides: ${listWords(reasons, 'and')}.`
        : 'Yes, a person decides.';
    }
    case 'approved':
      return holds
        ? 'Yes: the review approved the fix.'
        : 'No: the review asked for changes, so it stopped here.';
    case 'pr_open':
      return holds
        ? 'Yes: the pull request is open.'
        : 'No: the pull request couldn’t be opened; what it would have been is in the thread.';
    default:
      return null;
  }
}
