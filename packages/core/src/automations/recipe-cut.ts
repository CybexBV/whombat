/** How a recipe's step prompts were cut to fit, so a kept automation compares equal to one made today. */
import type { AutomationDefinition } from '../domain/automation.js';

/**
 * `definition` with each step's prompt cut where `like`'s is, when the two differ only in how much of the person's
 * `instructions` they start with. A recipe cuts them so its rules fit a step's prompt; a conversion that renamed words
 * in the rules (the report trackers' move) left the cut where it was, and nobody chose it.
 */
export function cutLike(
  definition: AutomationDefinition,
  like: AutomationDefinition,
  instructions: string,
): AutomationDefinition {
  const steps = definition.steps.map((step, i) => {
    const other = like.steps[i];
    if (step.kind !== 'dispatch_agent' || other?.kind !== 'dispatch_agent' || step.prompt === other.prompt)
      return step;
    const mine = afterInstructions(step.prompt, instructions);
    const theirs = afterInstructions(other.prompt, instructions);
    return mine !== null && mine === theirs ? { ...step, prompt: other.prompt } : step;
  });
  return { ...definition, steps };
}

/**
 * What follows the head of `instructions` a prompt starts with (a cut of them, trimmed, then a blank line), the
 * longest such head first; null when it starts with none.
 */
function afterInstructions(prompt: string, instructions: string): string | null {
  for (
    let at = prompt.lastIndexOf('\n\n', instructions.length);
    at > 0;
    at = prompt.lastIndexOf('\n\n', at - 1)
  ) {
    const head = prompt.slice(0, at);
    if (head === head.trim() && instructions.startsWith(head)) return prompt.slice(at + 2);
  }
  return null;
}
