import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createSkillViewTool,
  hermesTermsFor,
  hermesToolCallError,
  hermesToolNameNote,
  hermesToolNamesIn,
  parseSkillFrontmatter,
  renderSkillsIndex,
  SkillCatalog,
  skillShouldShow,
} from './index.ts';

const dirs: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function skill(root: string, rel: string, text: string): Promise<string> {
  const dir = join(root, rel);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'SKILL.md'), text);
  return dir;
}

const md = (name: string, header: string, body = 'Body.') =>
  `---\nname: ${name}\ndescription: ${name} skill\n${header}---\n\n# ${name}\n\n${body}\n`;

// A turn with Digger's usual tools.
const TURN_TOOLS = [
  'Read',
  'Write',
  'Edit',
  'Glob',
  'Grep',
  'Bash',
  'skills_list',
  'skill_view',
  'web_search',
];

const indexRows = (index: string): string[] => {
  const start = index.indexOf('<available_skills>\n') + '<available_skills>\n'.length;
  return index.slice(start, index.indexOf('\n</available_skills>')).split('\n');
};

describe('Hermes tool names in skills', () => {
  it('finds the Hermes tool names a skill uses, everyday words only where written as a tool', () => {
    const text = [
      'Run it with terminal(command="ls").',
      'Then use `patch` for a focused edit, and read_file to check.',
      'Open a page with web_extract.',
      'Keep the process simple; open a terminal; apply a patch.',
    ].join('\n');
    expect(hermesToolNamesIn(text)).toEqual(['terminal', 'read_file', 'patch', 'web_extract']);
    expect(hermesToolNamesIn('Use the terminal tool to run it.')).toEqual(['terminal']);
    expect(hermesToolNamesIn('process(action="poll", session_id="x")')).toEqual(['process']);
    expect(hermesToolNamesIn('Open a terminal and apply the patch to the process.')).toEqual([]);
  });

  it('maps each Hermes name to the tool to use and leaves out names that are real tools this turn', () => {
    const note = hermesToolNameNote();
    for (const pair of ['terminal → Bash', 'read_file → Read', 'write_file → Write', 'patch → Edit']) {
      expect(note).toContain(pair);
    }
    expect(note).toMatch(/search_files → Grep .*Glob/);
    expect(note).toMatch(/process, process_manage → Bash/);
    expect(note).toMatch(/web_extract → .*browser.*curl/);
    expect(hermesToolNameNote(['read_file'])).not.toContain('terminal');
    expect(hermesToolNameNote(['process'], new Set(['process']))).toBe('');
  });

  it('answers a call by a Hermes name with the tool to use, and nothing for Digger names', () => {
    expect(hermesToolCallError('terminal')).toContain('Bash');
    expect(hermesToolCallError('read_file')).toContain('Read');
    expect(hermesToolCallError('search_files')).toMatch(/Grep.*Glob/);
    expect(hermesToolCallError('Bash')).toBeNull();
    expect(hermesToolCallError('toString')).toBeNull();
  });

  it('says Bash, not terminal, in the index and shows the name map once when profile skills are listed', async () => {
    const root = await tempDir('digger-names-');
    await skill(root, 'notes', md('notes', ''));
    const entries = await new SkillCatalog({ profileSkillsDir: root }).list();

    const index = renderSkillsIndex(entries, { availableTools: TURN_TOOLS });
    expect(index).toContain('basic tools like web_search or Bash.');
    expect(index).not.toContain('like web_search or terminal');
    expect(index.split('terminal → Bash').length).toBe(2);
    expect(renderSkillsIndex(entries, { availableTools: ['Bash'] })).toContain('basic tools like Bash.');

    const whombatOnly = entries.filter((e) => e.source === 'whombat');
    expect(renderSkillsIndex(whombatOnly, { availableTools: TURN_TOOLS })).not.toContain('→');
  });

  it("adds the name map to skill_view's result only when the skill's text uses Hermes names", async () => {
    const root = await tempDir('digger-names-view-');
    await skill(root, 'runner', md('runner', '', 'Run `terminal(command="make")`, then read_file the log.'));
    await skill(root, 'plain', md('plain', '', 'Open a terminal and think.'));
    const catalog = new SkillCatalog({ profileSkillsDir: root });

    const runner = await catalog.view('runner');
    expect(runner.tool_names_note).toContain('terminal → Bash');
    expect(runner.tool_names_note).toContain('read_file → Read');
    expect(runner.tool_names_note).not.toContain('patch');
    expect((await catalog.view('plain')).tool_names_note).toBeUndefined();
    expect((await catalog.view('whombat:settings')).tool_names_note).toBeUndefined();
  });
});

describe('Skills Hermes hides', () => {
  it('reads nested metadata.hermes, block scalars and flow lists with YAML', () => {
    const { frontmatter } = parseSkillFrontmatter(
      [
        '---',
        'name: maps',
        'description: >',
        '  Geocode places',
        '  and routes.',
        'platforms: [linux, macos]',
        'environments:',
        '  - kanban',
        'metadata:',
        '  hermes:',
        '    tags: [maps, osm]',
        '    requires_toolsets: [terminal]',
        '    fallback_for_tools: [browser_exec]',
        '---',
        'Body',
      ].join('\n'),
    );
    expect(frontmatter.name).toBe('maps');
    expect(frontmatter.description).toBe('Geocode places and routes.');
    expect(frontmatter.platforms).toEqual(['linux', 'macos']);
    expect(frontmatter.environments).toEqual(['kanban']);
    expect(frontmatter.tags).toEqual(['maps', 'osm']);
    expect(frontmatter.conditions.requires_toolsets).toEqual(['terminal']);
    expect(frontmatter.conditions.fallback_for_tools).toEqual(['browser_exec']);
    expect(frontmatter.conditions.requires_tools).toEqual([]);
  });

  it('falls back to plain lines for a header YAML rejects', () => {
    const { frontmatter, body } = parseSkillFrontmatter(
      '---\nname: broken\ndescription: Uses a colon: like this\ntags: [a, b\n---\nBody\n',
    );
    expect(frontmatter.name).toBe('broken');
    expect(frontmatter.description).toBe('Uses a colon: like this');
    expect(frontmatter.conditions.requires_toolsets).toEqual([]);
    expect(body.trim()).toBe('Body');
  });

  it("applies Hermes's offer gates: environments, requires_apps and Hermes's own manual; a broken header hides nothing else", async () => {
    const root = await tempDir('digger-gates-');
    // Hermes's sdlc-review header: Kanban only.
    await skill(
      root,
      'devops/sdlc-review',
      md(
        'sdlc-review',
        'platforms: [linux, macos, windows]\nmetadata:\n  hermes:\n    requires_toolsets: [kanban]\nenvironments:\n  - kanban\n',
      ),
    );
    await skill(root, 'devops/s6-supervision', md('s6-supervision', 'environments: [s6]\n'));
    await skill(root, 'devops/odd-env', md('odd-env', 'environments: [somewhere-new]\n'));
    await skill(root, 'apps/needs-app', md('needs-app', 'requires_apps: [spotify]\n'));
    await skill(root, 'autonomous-ai-agents/hermes-agent', md('hermes-agent', ''));
    await skill(root, 'broken', '---\nname: broken\ndescription: a: b: [\n---\nBody\n');
    await skill(root, 'fine', md('fine', ''));

    const names = async (environments?: Record<string, boolean>) =>
      (await new SkillCatalog({ profileSkillsDir: root, ...(environments ? { environments } : {}) }).list())
        .filter((e) => e.source === 'profile')
        .map((e) => e.name)
        .sort();

    expect(await names({ s6: false })).toEqual(['broken', 'fine', 'odd-env']);
    expect(await names({ s6: true })).toContain('s6-supervision');
    // Explicit loads aren't offer-time: skill_view still opens a hidden one, as in Hermes.
    expect((await new SkillCatalog({ profileSkillsDir: root }).view('sdlc-review')).success).toBe(true);
  });

  it('checks requires_* and fallback_for_* against the Hermes toolsets Digger’s tools stand for', () => {
    const terms = hermesTermsFor(['Bash', 'Read', 'web_search', 'browser_navigate', 'todo_list']);
    for (const ts of ['terminal', 'file', 'web', 'search', 'browser', 'todo'])
      expect(terms.toolsets.has(ts)).toBe(true);
    for (const ts of ['kanban', 'cronjob', 'memory']) expect(terms.toolsets.has(ts)).toBe(false);
    for (const t of ['terminal', 'read_file', 'Bash', 'web_search']) expect(terms.tools.has(t)).toBe(true);

    const cond = (c: Partial<Record<string, string[]>>) => ({
      requires_toolsets: [],
      requires_tools: [],
      fallback_for_toolsets: [],
      fallback_for_tools: [],
      session_platforms: [],
      ...c,
    });
    expect(skillShouldShow(cond({ requires_toolsets: ['terminal'] }), ['Bash'])).toBe(true);
    expect(skillShouldShow(cond({ requires_toolsets: ['terminal'] }), ['Read'])).toBe(false);
    expect(skillShouldShow(cond({ requires_toolsets: ['kanban'] }), TURN_TOOLS)).toBe(false);
    expect(skillShouldShow(cond({ requires_tools: ['read_file'] }), ['Read'])).toBe(true);
    expect(skillShouldShow(cond({ fallback_for_toolsets: ['browser'] }), ['browser_click'])).toBe(false);
    expect(skillShouldShow(cond({ fallback_for_toolsets: ['browser'] }), ['Bash'])).toBe(true);
    expect(skillShouldShow(cond({ fallback_for_tools: ['web_search'] }), ['web_search'])).toBe(false);
    // Without tool information nothing is filtered, as in Hermes.
    expect(skillShouldShow(cond({ requires_toolsets: ['kanban'] }), null)).toBe(true);
    // A session platform hides only when the session has one and the skill isn't for it.
    expect(skillShouldShow(cond({ session_platforms: ['teams'] }), TURN_TOOLS)).toBe(true);
    expect(skillShouldShow(cond({ session_platforms: ['teams'] }), TURN_TOOLS, 'discord')).toBe(false);
    expect(skillShouldShow(cond({ session_platforms: ['teams'] }), TURN_TOOLS, 'Teams')).toBe(true);
  });

  it("leaves out of the index what the turn's tools can't serve", async () => {
    const root = await tempDir('digger-index-gates-');
    await skill(
      root,
      'productivity/maps',
      md('maps', 'metadata:\n  hermes:\n    requires_toolsets: [terminal]\n'),
    );
    await skill(root, 'productivity/notes', md('notes', ''));
    await skill(
      root,
      'web/page-fallback',
      md('page-fallback', 'metadata:\n  hermes:\n    fallback_for_toolsets: [browser]\n'),
    );
    const entries = await new SkillCatalog({ profileSkillsDir: root }).list();

    const withBash = renderSkillsIndex(entries, { availableTools: TURN_TOOLS });
    expect(withBash).toContain('- maps:');
    expect(withBash).toContain('- page-fallback:');

    const noBash = renderSkillsIndex(entries, { availableTools: TURN_TOOLS.filter((t) => t !== 'Bash') });
    expect(noBash).not.toContain('- maps:');
    expect(noBash).toContain('- notes:');

    const withBrowser = renderSkillsIndex(entries, { availableTools: [...TURN_TOOLS, 'browser_navigate'] });
    expect(withBrowser).not.toContain('page-fallback');
  });
});

describe('Skills index layout', () => {
  it('gives each top-level skill a row of its own and each category with several skills a heading', async () => {
    const root = await tempDir('digger-layout-');
    await skill(root, 'zeta', md('zeta', ''));
    await skill(root, 'alpha', md('alpha', ''));
    await skill(root, 'ops/backup', md('backup', ''));
    await skill(root, 'ops/dns', md('dns', ''));
    await skill(root, 'research/arxiv', md('arxiv', ''));
    const entries = await new SkillCatalog({
      profileSkillsDir: root,
      disabledSkills: ['whombat:council'],
    }).list();

    // skills_list keeps calling top-level skills `general`.
    expect(entries.find((e) => e.name === 'alpha')?.category).toBe('general');

    const rows = indexRows(renderSkillsIndex(entries, { availableTools: TURN_TOOLS }));
    expect(rows.some((r) => r.includes('general:'))).toBe(false);
    expect(rows.filter((r) => r.startsWith('  - ')).map((r) => r.split(':')[0])).toEqual([
      '  - alpha',
      '  - arxiv',
      '  - zeta',
    ]);
    const ops = rows.indexOf('  ops:');
    expect(ops).toBeGreaterThan(-1);
    expect(rows.slice(ops + 1, ops + 3).map((r) => r.split(':')[0])).toEqual(['    - backup', '    - dns']);
    expect(rows).toContain('  plugin:');
  });
});

// biome-ignore lint/suspicious/noTemplateCurlyInString: the skill's own token, not a template
const SKILL_DIR_TOKEN = '${HERMES_SKILL_DIR}';
// biome-ignore lint/suspicious/noTemplateCurlyInString: the skill's own token, not a template
const SESSION_TOKEN = '${HERMES_SESSION_ID}';

describe('Script paths in skill_view', () => {
  it("fills the skill-folder token with the skill's folder and the session token with the turn's session", async () => {
    const root = await tempDir('digger-template-');
    const dir = await skill(
      root,
      'here-now',
      md('here-now', '', `PUBLISH="${SKILL_DIR_TOKEN}/scripts/publish.sh"\nSession: ${SESSION_TOKEN}\n`),
    );
    const catalog = new SkillCatalog({ profileSkillsDir: root });

    let session: string | null = 'dsn_one';
    const tool = createSkillViewTool(catalog, { getSessionId: () => session });
    const first = JSON.parse((await tool.run({ name: 'here-now' })).content) as { content: string };
    expect(first.content).toContain(`PUBLISH="${dir}/scripts/publish.sh"`);
    expect(first.content).toContain('Session: dsn_one');

    session = 'dsn_two';
    const second = JSON.parse((await tool.run({ name: 'here-now' })).content) as { content: string };
    expect(second.content).toContain('Session: dsn_two');

    // Without a session the token stays as written.
    const bare = await catalog.view('here-now');
    expect(bare.content).toContain(`${dir}/scripts/publish.sh`);
    expect(bare.content).toContain(SESSION_TOKEN);
  });
});
