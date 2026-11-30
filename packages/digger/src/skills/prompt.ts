/**
 * Renders the read-only `## Skills` index block for Digger's system prompt, following Hermes's layout while omitting
 * write/manage guidance when skill writing is unavailable.
 */
import { clipSkillDescription, SKILL_PROMPT_DESC_LIMIT, type SkillEntry } from './catalog.ts';

export interface RenderSkillsIndexOptions {
  /** Available tool names for this turn (controls whether `web_search` is mentioned). */
  availableTools?: readonly string[] | ReadonlySet<string>;
  /** Max description chars for profile skills (default Hermes's 60). */
  profileDescLimit?: number;
  /** Optional max description chars for Whombat's own skills (absent: keep their full curated one-liner). */
  whombatDescLimit?: number;
  /** Whether `skill_manage` is available (false in the read-only pilot). */
  skillManageAvailable?: boolean;
}

/**
 * Pure renderer for `<available_skills>` inside `## Skills`. Returns `""` when `skills` is empty.
 */
export function renderSkillsIndex(
  skills: readonly SkillEntry[],
  options: RenderSkillsIndexOptions = {},
): string {
  if (skills.length === 0) return '';

  const toolSet =
    options.availableTools instanceof Set
      ? options.availableTools
      : options.availableTools
        ? new Set(options.availableTools)
        : null;
  const basicTools = toolSet && !toolSet.has('web_search') ? 'terminal' : 'web_search or terminal';
  const profileLimit = options.profileDescLimit ?? SKILL_PROMPT_DESC_LIMIT;

  const byCategory = new Map<string, Array<{ name: string; desc: string }>>();
  for (const skill of skills) {
    const desc =
      skill.source === 'whombat'
        ? options.whombatDescLimit !== undefined
          ? clipSkillDescription(skill.description, options.whombatDescLimit)
          : skill.description.trim()
        : clipSkillDescription(skill.description, profileLimit);
    const list = byCategory.get(skill.category) ?? [];
    list.push({ name: skill.name, desc });
    byCategory.set(skill.category, list);
  }

  const indexLines: string[] = [];
  for (const category of [...byCategory.keys()].sort()) {
    const entries = byCategory.get(category) ?? [];
    const deduped = new Map<string, string>();
    for (const item of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
      if (!deduped.has(item.name)) deduped.set(item.name, item.desc);
    }
    const single = deduped.size === 1;
    const indent = single ? '  ' : '    ';
    if (!single) indexLines.push(`  ${category}:`);
    for (const [name, desc] of deduped) {
      indexLines.push(desc ? `${indent}- ${name}: ${desc}` : `${indent}- ${name}`);
    }
  }

  const manageLines = options.skillManageAvailable
    ? "If a skill has issues, fix it with skill_manage(action='patch').\n" +
      'After difficult/iterative tasks, offer to save as a skill. If a skill you loaded was missing steps, ' +
      'had wrong commands, or needed pitfalls you discovered, update it before finishing.\n'
    : '';

  return (
    '## Skills\n' +
    'Before replying, scan the skills below. If a skill matches or is even partially relevant to your ' +
    'task, you MUST load it with skill_view(name) and follow its instructions. Err on the side of ' +
    "loading — it is always better to have context you don't need than to miss critical steps, pitfalls, " +
    'or established workflows. Skills contain specialized knowledge — API endpoints, tool-specific ' +
    'commands, and proven workflows that outperform general-purpose approaches. Load the skill ' +
    `even if you think you could handle the task with basic tools like ${basicTools}. ` +
    "Skills also encode the user's preferred approach, conventions, and quality standards for tasks like " +
    'code review, planning, and testing — load them even for tasks you already know how to do, because ' +
    'the skill defines how it should be done here.\n' +
    manageLines +
    '\n' +
    '<available_skills>\n' +
    `${indexLines.join('\n')}\n` +
    '</available_skills>\n\n' +
    'Only proceed without loading a skill if genuinely none are relevant to the task.'
  );
}
