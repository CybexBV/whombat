/**
 * The skills index a warm session keeps in its system prompt, and the turn note naming what changed since.
 *
 * The index sits in the cached part of the system prompt, so rebuilding it every turn would make any skill change
 * re-send the whole conversation uncached. A session keeps the index it started with, as Hermes does
 * (`agent/skills_index_delta.py`), and each later turn compares it with the index it would build now. When that
 * difference is new, the turn's late `<turn-context>` block names what was added, changed or removed. Each note states
 * the whole difference against the kept index, so the kept index plus the newest note is everything the model was told.
 */

/** Opens every skills note, so a later rebuild can tell whether the history still carries one. */
export const SKILLS_CHANGED_TAG = 'skills-changed';

const ROW_INDENT = '    ';

/**
 * The rows of a rendered skills index (`<available_skills>`), by skill name: `- name: description` or `- name`. Read
 * from the rendered text, so the comparison sees exactly what the model was shown, whatever decided which skills show.
 */
export function skillIndexRows(index: string | null | undefined): Map<string, string> {
  const rows = new Map<string, string>();
  const match = index ? /<available_skills>\n?([\s\S]*?)<\/available_skills>/.exec(index) : null;
  if (!match?.[1]) return rows;
  for (const line of match[1].split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('- ')) continue;
    // Names may hold a colon (`whombat:settings`); the description follows `: `.
    const name = trimmed.slice(2).split(': ', 1)[0]?.trim();
    if (name && !rows.has(name)) rows.set(name, trimmed);
  }
  return rows;
}

export interface SkillsChange {
  /** Stable signature of the difference ('' when the kept index is accurate). */
  readonly key: string;
  readonly added: readonly string[];
  readonly changed: readonly string[];
  readonly removed: readonly string[];
}

/** What differs between the index a session keeps (`kept`) and the one it would build now (`current`). */
export function skillsChange(
  kept: ReadonlyMap<string, string>,
  current: ReadonlyMap<string, string>,
): SkillsChange {
  const added: string[] = [];
  const changed: string[] = [];
  const removed: string[] = [];
  for (const [name, row] of current) {
    const before = kept.get(name);
    if (before === undefined) added.push(name);
    else if (before !== row) changed.push(name);
  }
  for (const name of kept.keys()) if (!current.has(name)) removed.push(name);
  added.sort();
  changed.sort();
  removed.sort();
  const key =
    added.length + changed.length + removed.length === 0
      ? ''
      : JSON.stringify([added.map((n) => current.get(n)), changed.map((n) => current.get(n)), removed]);
  return { key, added, changed, removed };
}

/**
 * The note for a change (`current` gives the rows to show): the whole difference against the kept index, or, when the
 * difference is gone again, that the system prompt's list is accurate once more.
 */
export function skillsChangeNote(change: SkillsChange, current: ReadonlyMap<string, string>): string {
  const lines = ['The skills you can load changed after this conversation’s system prompt was built.'];
  if (!change.key) {
    lines.push(
      'The skills listed in the system prompt are accurate again; earlier notes about skills no longer apply.',
    );
  }
  if (change.added.length > 0) {
    lines.push('Now available (load with skill_view(name) when relevant, like the listed skills):');
    for (const name of change.added) lines.push(`${ROW_INDENT}${current.get(name) ?? `- ${name}`}`);
  }
  if (change.changed.length > 0) {
    lines.push('Changed (this is what they say now):');
    for (const name of change.changed) lines.push(`${ROW_INDENT}${current.get(name) ?? `- ${name}`}`);
  }
  if (change.removed.length > 0) {
    lines.push(`No longer available: ${change.removed.join(', ')}`);
  }
  return `<${SKILLS_CHANGED_TAG}>\n${lines.join('\n')}\n</${SKILLS_CHANGED_TAG}>`;
}
