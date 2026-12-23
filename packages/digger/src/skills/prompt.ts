/**
 * Renders the `## Skills` index block for Digger's system prompt in Hermes's layout: the skills this turn can use (a
 * skill's `metadata.hermes` conditions read against the turn's tools), one row for each skill at the top of the skills
 * folder and a heading for each category, and one line translating Hermes's tool names, which most built-in skills use.
 * Write/manage guidance is left out when `skill_manage` isn't available.
 */
import {
  clipSkillDescription,
  SKILL_PROMPT_DESC_LIMIT,
  type SkillConditions,
  type SkillEntry,
} from './catalog.js';
import { hermesTermsFor, hermesToolNameNote } from './hermes-names.js';

export interface RenderSkillsIndexOptions {
  /**
   * Available tool names for this turn: decide which skills show (their `requires_*`/`fallback_for_*` conditions) and
   * whether `web_search` is mentioned. Absent: no conditions are checked, as in Hermes without tool information.
   */
  availableTools?: readonly string[] | ReadonlySet<string>;
  /** Max description chars for profile skills (default Hermes's 60). */
  profileDescLimit?: number;
  /** Optional max description chars for Whombat's own skills (absent: keep their full curated one-liner). */
  whombatDescLimit?: number;
  /** Whether `skill_manage` is available (false in the read-only pilot). */
  skillManageAvailable?: boolean;
  /**
   * The messaging platform the session runs on, for a skill's `session_platforms`. Absent (Whombat's chats have none):
   * that condition doesn't hide anything, as in Hermes.
   */
  sessionPlatform?: string | null;
}

/**
 * Whether Hermes's skills index would show a skill with these conditions in a turn with Digger's `availableTools`
 * (Hermes's `_skill_should_show`): hidden while a `fallback_for_*` toolset or tool is there, or a `requires_*` one
 * isn't, or the session runs on a platform the skill isn't for. Hermes's toolset names are read through what Digger's
 * tools stand for (`hermesTermsFor`).
 */
export function skillShouldShow(
  conditions: SkillConditions | undefined,
  availableTools: ReadonlySet<string> | readonly string[] | null | undefined,
  sessionPlatform?: string | null,
): boolean {
  if (!conditions) return true;
  const wanted = conditions.session_platforms.map((p) => p.trim().toLowerCase()).filter(Boolean);
  const platform = sessionPlatform?.trim().toLowerCase();
  if (wanted.length > 0 && platform && !wanted.includes(platform)) return false;
  if (!availableTools) return true;
  const { tools, toolsets } = hermesTermsFor(availableTools);
  return !(
    conditions.fallback_for_toolsets.some((ts) => toolsets.has(ts)) ||
    conditions.fallback_for_tools.some((t) => tools.has(t)) ||
    conditions.requires_toolsets.some((ts) => !toolsets.has(ts)) ||
    conditions.requires_tools.some((t) => !tools.has(t))
  );
}

/**
 * Pure renderer for `<available_skills>` inside `## Skills`. Returns `""` when no skill is left to show.
 */
export function renderSkillsIndex(
  skills: readonly SkillEntry[],
  options: RenderSkillsIndexOptions = {},
): string {
  const toolSet =
    options.availableTools instanceof Set
      ? options.availableTools
      : options.availableTools
        ? new Set(options.availableTools)
        : null;
  const shown = skills.filter((s) => skillShouldShow(s.conditions, toolSet, options.sessionPlatform));
  if (shown.length === 0) return '';

  const basicTools = toolSet && !toolSet.has('web_search') ? 'Bash' : 'web_search or Bash';
  const profileLimit = options.profileDescLimit ?? SKILL_PROMPT_DESC_LIMIT;

  const byCategory = new Map<string, Array<{ name: string; desc: string }>>();
  for (const skill of shown) {
    const desc =
      skill.source === 'whombat'
        ? options.whombatDescLimit !== undefined
          ? clipSkillDescription(skill.description, options.whombatDescLimit)
          : skill.description.trim()
        : clipSkillDescription(skill.description, profileLimit);
    const category = skill.indexCategory ?? skill.category;
    const list = byCategory.get(category) ?? [];
    list.push({ name: skill.name, desc });
    byCategory.set(category, list);
  }

  const indexLines: string[] = [];
  for (const category of [...byCategory.keys()].sort()) {
    const entries = byCategory.get(category) ?? [];
    const deduped = new Map<string, string>();
    for (const item of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
      if (!deduped.has(item.name)) deduped.set(item.name, item.desc);
    }
    // A one-skill category is a single top-level row: its heading would only repeat what the row says.
    const single = deduped.size === 1;
    const indent = single ? '  ' : '    ';
    if (!single) indexLines.push(`  ${category}:`);
    for (const [name, desc] of deduped) {
      indexLines.push(desc ? `${indent}- ${name}: ${desc}` : `${indent}- ${name}`);
    }
  }

  const manageLines = options.skillManageAvailable
    ? "If a skill has issues, fix it with skill_manage(action='patch'), a built-in one too; only Whombat's own " +
      '(whombat:…) are fixed.\n' +
      'After difficult/iterative tasks, offer to save as a skill. If a skill you loaded was missing steps, ' +
      'had wrong commands, or needed pitfalls you discovered, update it before finishing.\n'
    : '';

  // Whombat's own skills already use these tools' names; the profile's (Hermes's built-ins) mostly don't.
  const nameNote = shown.some((s) => s.source === 'profile') ? hermesToolNameNote(undefined, toolSet) : '';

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
    (nameNote ? `${nameNote}\n` : '') +
    '\n' +
    '<available_skills>\n' +
    `${indexLines.join('\n')}\n` +
    '</available_skills>\n\n' +
    'Only proceed without loading a skill if genuinely none are relevant to the task.'
  );
}
