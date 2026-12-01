/**
 * Read-only skill tools (`skill_view` and `skills_list`) matching Digger's minimal local tool shape.
 */
import type { DiggerTool, DiggerToolResult } from '../memory/tool.ts';
import type { SkillCatalog } from './catalog.ts';

export interface SkillViewInput {
  name?: string;
  file_path?: string;
}

export interface SkillsListInput {
  category?: string;
}

export interface SkillViewToolOptions {
  /** The turn's session id, read at each call, for `${HERMES_SESSION_ID}` in a skill's text. */
  getSessionId?: () => string | null | undefined;
}

/** Creates the read-only `skill_view` tool backed by `catalog`. */
export function createSkillViewTool(
  catalog: SkillCatalog,
  options: SkillViewToolOptions = {},
): DiggerTool<SkillViewInput> {
  return {
    name: 'skill_view',
    description:
      "Load a skill's SKILL.md, or one of its linked references, templates or scripts. The first call returns SKILL.md plus a 'linked_files' dict; call again with file_path to read one.",
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description:
            "The skill name (use skills_list to see available skills). For plugin-provided skills, use the qualified form 'whombat:settings'.",
        },
        file_path: {
          type: 'string',
          description:
            "OPTIONAL: Path to a linked file within the skill (e.g., 'references/you.md'). Omit to get the main SKILL.md content.",
        },
      },
      required: ['name'],
    },
    readOnly: true,
    async run(input: SkillViewInput): Promise<DiggerToolResult> {
      const name = typeof input?.name === 'string' ? input.name : '';
      const filePath =
        typeof input?.file_path === 'string' && input.file_path.trim() ? input.file_path.trim() : undefined;
      const result = await catalog.view(name, filePath, { sessionId: options.getSessionId?.() ?? null });
      return {
        content: JSON.stringify(result),
        ...(result.success ? {} : { isError: true }),
      };
    },
  };
}

/** Creates the read-only `skills_list` tool backed by `catalog`. */
export function createSkillsListTool(catalog: SkillCatalog): DiggerTool<SkillsListInput> {
  return {
    name: 'skills_list',
    description: 'List available skills (name + description). Use skill_view(name) to load full content.',
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          description: 'Optional category filter to narrow results',
        },
      },
      required: [],
    },
    readOnly: true,
    async run(input: SkillsListInput): Promise<DiggerToolResult> {
      const category =
        typeof input?.category === 'string' && input.category.trim() ? input.category.trim() : undefined;
      const entries = await catalog.list({ category });
      const skills = entries.map((s) => ({
        name: s.name,
        description: s.description,
        category: s.category,
      }));
      const categories = [...new Set(skills.map((s) => s.category))].sort();
      return {
        content: JSON.stringify({
          success: true,
          skills,
          categories,
          count: skills.length,
          hint: 'Use skill_view(name) to see full content and linked files',
        }),
      };
    },
  };
}
