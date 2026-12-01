/**
 * Hermes Agent's tool and toolset names as its skills use them, and what stands for each in Digger.
 *
 * Most built-in skills were written for Hermes and say `terminal`, `read_file` or `patch`, while Digger's tools carry
 * the names Whombat's policy and activity view already know (`Bash`, `Read`, `Edit`, …). The skills index and
 * `skill_view` translate, a call by a Hermes name gets a pointer to the right tool instead of a refusal, and a skill's
 * show/hide conditions (which name Hermes's toolsets) are checked against what this turn really has. There are no
 * aliases on purpose: one name per tool keeps the policy, the activity view and the model's tool list unambiguous.
 */

const IN_BACKGROUND =
  'Bash with the command in the background (`… > log 2>&1 &`), reading its log in later calls';

/** Hermes's tool name → what to use here instead, in a few words the model reads. */
export const HERMES_TOOL_NAMES: Readonly<Record<string, string>> = {
  terminal: 'Bash',
  process: IN_BACKGROUND,
  process_manage: IN_BACKGROUND,
  read_file: 'Read',
  write_file: 'Write',
  patch: 'Edit',
  search_files: 'Grep (contents) or Glob (file names)',
  web_extract: 'the browser tools, or curl through Bash',
};

/** What to use instead of a Hermes tool name, or null when `name` isn't one. */
export function hermesToolReplacement(name: string): string | null {
  return Object.hasOwn(HERMES_TOOL_NAMES, name) ? (HERMES_TOOL_NAMES[name] ?? null) : null;
}

/**
 * The error a call by a Hermes tool name gets: a plain pointer to the tool to use. Not a policy refusal: nothing was
 * denied, the model only used another engine's name.
 */
export function hermesToolCallError(name: string): string | null {
  const use = hermesToolReplacement(name);
  if (!use) return null;
  return `There is no tool called ${name} here: that is Hermes Agent's name. Use ${use} instead.`;
}

// `terminal`, `patch` and `process` are everyday words too ("in the terminal", "a patch"), so they count only where a
// skill writes them as a tool: in backticks, as a call, or followed by "tool". The other names are unmistakable.
const EVERYDAY_WORDS = new Set(['terminal', 'patch', 'process']);

const NAME_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = Object.keys(HERMES_TOOL_NAMES).map((name) => [
  name,
  EVERYDAY_WORDS.has(name)
    ? new RegExp(`\`${name}[\`(]|\\b${name}\\(|\\b${name} tool\\b`)
    : new RegExp(`\\b${name}\\b`),
]);

/** The Hermes tool names `text` uses (in the map's order). */
export function hermesToolNamesIn(text: string): string[] {
  return NAME_PATTERNS.filter(([, re]) => re.test(text)).map(([name]) => name);
}

/**
 * One line mapping Hermes's tool names to the tools to use, names with the same replacement together. `names` limits it
 * (default: all); a name that is a real tool this turn (`availableTools`) needs no translation and is left out. Empty
 * when nothing is left.
 */
export function hermesToolNameNote(
  names: readonly string[] = Object.keys(HERMES_TOOL_NAMES),
  availableTools?: ReadonlySet<string> | null,
): string {
  const byUse = new Map<string, string[]>();
  for (const name of names) {
    const use = hermesToolReplacement(name);
    if (!use || availableTools?.has(name)) continue;
    byUse.set(use, [...(byUse.get(use) ?? []), name]);
  }
  if (byUse.size === 0) return '';
  const pairs = [...byUse].map(([use, hermesNames]) => `${hermesNames.join(', ')} → ${use}`);
  return `Skills written for Hermes Agent name its tools; use these instead: ${pairs.join('; ')}.`;
}

// Which of Hermes's toolsets (and tool names) each of Digger's tools stands for, so a skill's `requires_*` and
// `fallback_for_*` conditions read what this turn has. Hermes's toolsets Digger has nothing for (kanban, cronjob,
// image_gen, tts, computer_use, clarify, …) are never available.
const STANDS_FOR: Readonly<Record<string, { toolsets: readonly string[]; tools?: readonly string[] }>> = {
  Bash: { toolsets: ['terminal'], tools: ['terminal', 'process', 'process_manage'] },
  Read: { toolsets: ['file'], tools: ['read_file'] },
  Write: { toolsets: ['file'], tools: ['write_file'] },
  Edit: { toolsets: ['file'], tools: ['patch'] },
  Grep: { toolsets: ['file'], tools: ['search_files'] },
  Glob: { toolsets: ['file'], tools: ['search_files'] },
  web_search: { toolsets: ['web', 'search'] },
  vision_analyze: { toolsets: ['vision'] },
  skills_list: { toolsets: ['skills'] },
  skill_view: { toolsets: ['skills'] },
  skill_manage: { toolsets: ['skills'] },
  todo_list: { toolsets: ['todo'] },
  memory: { toolsets: ['memory'] },
  session_search: { toolsets: ['session_search'] },
  execute_code: { toolsets: ['code_execution'] },
  delegate_task: { toolsets: ['delegation'] },
};

/**
 * The tool and toolset names, in Hermes's terms, that a turn with Digger's `tools` has: each Digger tool under its own
 * name and the Hermes names it stands for, and every Hermes toolset one of them provides (`browser` for any
 * `browser_*` tool).
 */
export function hermesTermsFor(tools: Iterable<string>): { tools: Set<string>; toolsets: Set<string> } {
  const outTools = new Set<string>();
  const outToolsets = new Set<string>();
  for (const tool of tools) {
    outTools.add(tool);
    const stands = Object.hasOwn(STANDS_FOR, tool) ? STANDS_FOR[tool] : undefined;
    for (const ts of stands?.toolsets ?? []) outToolsets.add(ts);
    for (const t of stands?.tools ?? []) outTools.add(t);
    if (tool.startsWith('browser_')) outToolsets.add('browser');
  }
  return { tools: outTools, toolsets: outToolsets };
}
