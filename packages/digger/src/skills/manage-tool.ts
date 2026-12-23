/**
 * The `skill_manage` tool matching Hermes's advertised `operations` array schema (while also accepting legacy
 * flat single-op arguments) against Digger's minimal local tool shape.
 */
import type { DiggerTool, DiggerToolResult } from '../memory/tool.ts';
import { SKILL_PROMPT_DESC_LIMIT } from './catalog.ts';
import type { SkillManageCallOptions, SkillManageInput, SkillManageResult, SkillManager } from './manager.ts';

export interface SkillManageToolOptions extends SkillManageCallOptions {
  /** Description character limit shown in the tool description (default Hermes's 60 chars). */
  descriptionLimit?: number;
  /** Hears why a change wasn't made (the engine's log): a skill that never saves is otherwise seen by nobody. */
  log?: (message: string) => void;
}

function buildSkillManageDescription(descLimit: number): string {
  return (
    'Create, update or delete skills: your procedural memory for recurring tasks. ' +
    'The operations apply atomically — any failure rolls every touched skill back. ' +
    "Ops: create (lands in the profile's skills directory; must precede that skill's other ops), " +
    'patch (targeted old_string/new_string fix — preferred), write_file/remove_file (supporting files), ' +
    'delete (sole op only). Existing skills are modified in place, built-in ones too (they can be improved, not ' +
    `deleted); Whombat's own (whombat:…) are read-only. Description: max ${descLimit} chars, 'Use when <trigger>. <behavior>.', ` +
    'never the category name (the index shows it). Write lessons, not logs: imperative rule + why, ' +
    'no PR numbers/dates/incident narration, one rule per lesson, references/ named by topic ' +
    '(extend before adding). skill_view() shows format conventions.'
  );
}

function opSchema(
  action: string,
  props: Record<string, unknown>,
  required: readonly string[],
): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      name: { type: 'string' },
      action: { type: 'string', enum: [action] },
      ...props,
    },
    required: ['name', 'action', ...required],
  };
}

const FILE_PATH_PROP = {
  type: 'string',
  description:
    "Path RELATIVE to the skill's own directory, e.g. 'references/api.md' — no leading slash, never absolute; " +
    'first segment references/, templates/, scripts/, or assets/.',
};

/** Builds Hermes's `skill_manage` JSON schema (operations array with per-action discriminated branches). */
export function buildSkillManageSchema(): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      operations: {
        type: 'array',
        description:
          'Ordered ops (a single edit is a list of one); each names its target skill ' +
          '(lowercase, hyphens/underscores, max 64 chars). Each action is its own shape; another ' +
          "action's text slot is invalid.",
        items: {
          anyOf: [
            opSchema(
              'create',
              {
                content: {
                  type: 'string',
                  description: 'Full SKILL.md text (YAML frontmatter + markdown body).',
                },
                category: {
                  type: 'string',
                  description: "Optional category subdir (e.g. 'devops').",
                },
              },
              ['content'],
            ),
            opSchema(
              'patch',
              {
                old_string: {
                  type: 'string',
                  description: 'Text to find (same matching semantics as the patch tool).',
                },
                new_string: {
                  type: 'string',
                  description: 'Replacement; empty string deletes the match.',
                },
                replace_all: {
                  type: 'boolean',
                  description: 'Replace all occurrences (default false).',
                },
                file_path: {
                  type: 'string',
                  description: "Optional supporting file (write_file's shape); default SKILL.md.",
                },
              },
              ['old_string', 'new_string'],
            ),
            opSchema(
              'patch',
              {
                content: {
                  type: 'string',
                  description:
                    'Full SKILL.md rewrite (REPLACES the whole file; last resort — read it via skill_view() first).',
                },
              },
              ['content'],
            ),
            opSchema(
              'write_file',
              {
                file_path: FILE_PATH_PROP,
                file_content: { type: 'string', description: 'Full text of the supporting file.' },
              },
              ['file_path', 'file_content'],
            ),
            opSchema(
              'remove_file',
              {
                file_path: {
                  type: 'string',
                  description: "Supporting file (write_file's shape).",
                },
              },
              ['file_path'],
            ),
            opSchema(
              'delete',
              {
                absorbed_into: {
                  type: 'string',
                  description: 'Optional umbrella skill that absorbed this one (must exist).',
                },
              },
              [],
            ),
          ],
        },
      },
    },
    required: ['operations'],
  };
}

/** Creates the `skill_manage` tool backed by `manager`. */
export function createSkillManageTool(
  manager: SkillManager | null,
  options: SkillManageToolOptions = {},
): DiggerTool<SkillManageInput> {
  const descLimit = options.descriptionLimit ?? SKILL_PROMPT_DESC_LIMIT;
  return {
    name: 'skill_manage',
    description: buildSkillManageDescription(descLimit),
    inputSchema: buildSkillManageSchema(),
    readOnly: false,
    async run(rawInput: SkillManageInput): Promise<DiggerToolResult> {
      if (!manager) {
        return {
          content: JSON.stringify({
            success: false,
            error: 'Skill management is not available in this turn.',
          }),
          isError: true,
        };
      }
      let result: SkillManageResult;
      try {
        result = await manager.execute(rawInput ?? {}, {
          ...(options.origin ? { origin: options.origin } : {}),
          ...(options.readTracker ? { readTracker: options.readTracker } : {}),
        });
      } catch (err) {
        // The folder itself (its lock, a read-only or full disk): not the model's to fix by trying again.
        const why = err instanceof Error ? err.message : String(err);
        result = { success: false, error: `The skill couldn't be saved here: ${why}` };
      }
      if (!result.success)
        options.log?.(
          `skill_manage refused: ${(result.error ?? 'unknown').replace(/\s+/g, ' ').slice(0, 240)}`,
        );
      return {
        content: JSON.stringify(result),
        ...(result.success ? {} : { isError: true }),
      };
    },
  };
}
