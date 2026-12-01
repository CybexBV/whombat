import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clipSkillDescription,
  createSkillsListTool,
  createSkillViewTool,
  defaultWhombatSkillsDir,
  parseSkillFrontmatter,
  readDisabledSkills,
  renderSkillsIndex,
  SkillCatalog,
  skillMatchesPlatform,
  WHOMBAT_OWN_SKILL_NAMES,
} from './index.ts';

const dirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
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

describe('SkillCatalog with Whombat own skills', () => {
  it('discovers all four built-in Whombat skills from the repository directory', async () => {
    const catalog = new SkillCatalog({ whombatSkillsDir: defaultWhombatSkillsDir() });
    const entries = await catalog.list();
    const names = entries.map((e) => e.name);
    expect(names).toEqual(WHOMBAT_OWN_SKILL_NAMES.map((n) => `whombat:${n}`).sort());
    for (const entry of entries) {
      expect(entry.category).toBe('plugin');
      expect(entry.source).toBe('whombat');
      expect(entry.description.length).toBeGreaterThan(10);
    }
  });

  it('views whombat:settings, includes bundle context and linked reference files, and normalizes plugin:whombat: prefix', async () => {
    const catalog = new SkillCatalog();
    const res = await catalog.view('whombat:settings');
    expect(res.success).toBe(true);
    expect(res.name).toBe('whombat:settings');
    expect(res.content).toContain("part of the 'whombat' plugin");
    expect(res.content).toContain('council');
    expect(res.linked_files?.references).toContain('references/this-whombat.md');
    expect(res.linked_files?.references).toContain('references/you.md');

    const viaPluginPrefix = await catalog.view('plugin:whombat:settings');
    expect(viaPluginPrefix.success).toBe(true);
    expect(viaPluginPrefix.name).toBe('whombat:settings');

    const ref = await catalog.view('whombat:settings', 'references/this-whombat.md');
    expect(ref.success).toBe(true);
    expect(ref.file).toBe('references/this-whombat.md');
    expect(ref.file_type).toBe('.md');
    expect(ref.content?.length).toBeGreaterThan(20);
  });

  it('honours disabledSkills for both qualified and bare names', async () => {
    const catalog = new SkillCatalog({ disabledSkills: ['whombat:council', 'delegate'] });
    const names = (await catalog.list()).map((s) => s.name);
    expect(names).toEqual(['whombat:connection-pages', 'whombat:settings']);

    const disabledView = await catalog.view('whombat:council');
    expect(disabledView.success).toBe(false);
    expect(disabledView.error).toContain('disabled');

    const disabledBare = await catalog.view('whombat:delegate');
    expect(disabledBare.success).toBe(false);
    expect(disabledBare.error).toContain('disabled');
  });

  it('returns clear errors for unknown Whombat skills and invalid paths', async () => {
    const catalog = new SkillCatalog();
    const missing = await catalog.view('whombat:nonexistent');
    expect(missing.success).toBe(false);
    expect(missing.available_skills).toContain('whombat:settings');
    // A name every object has is still an unknown skill, not a missing file.
    const inherited = await catalog.view('whombat:constructor');
    expect(inherited.success).toBe(false);
    expect(inherited.available_skills).toContain('whombat:settings');

    const traversal = await catalog.view('../etc/passwd');
    expect(traversal.success).toBe(false);

    const fileTraversal = await catalog.view('whombat:settings', '../../council/SKILL.md');
    expect(fileTraversal.success).toBe(false);

    const absPath = await catalog.view('whombat:settings', '/etc/hosts');
    expect(absPath.success).toBe(false);
  });
});

describe('SkillCatalog with profile skills', () => {
  it('loads flat and categorized profile skills, reads linked files, and respects .whombat/skills.json', async () => {
    const root = await makeTempDir('digger-skills-');
    await mkdir(join(root, 'backup-audit', 'references'), { recursive: true });
    await writeFile(
      join(root, 'backup-audit', 'SKILL.md'),
      '---\nname: backup-audit\ndescription: Verify nightly snapshots and retention rules.\ntags: [ops, backups]\n---\n\n# Backup Audit\nRun check.\n',
    );
    await writeFile(
      join(root, 'backup-audit', 'references', 'checklist.md'),
      '# Checklist\nVerify hashes.\n',
    );

    await mkdir(join(root, 'ops', 'dns-check'), { recursive: true });
    await writeFile(
      join(root, 'ops', 'dns-check', 'SKILL.md'),
      '---\nname: dns-check\ndescription: Inspect zone records for example.com.\n---\n\n# DNS\n',
    );

    await mkdir(join(root, '.whombat'), { recursive: true });
    await writeFile(join(root, '.whombat', 'skills.json'), JSON.stringify({ v: 2, off: ['dns-check'] }));

    expect(await readDisabledSkills(root)).toEqual(['dns-check']);

    const catalog = new SkillCatalog({ profileSkillsDir: root });
    const list = await catalog.list();
    expect(list.map((s) => s.name)).toContain('backup-audit');
    expect(list.map((s) => s.name)).not.toContain('dns-check');

    const audit = await catalog.view('backup-audit');
    expect(audit.success).toBe(true);
    expect(audit.tags).toEqual(['ops', 'backups']);
    expect(audit.linked_files?.references).toEqual(['references/checklist.md']);

    const linked = await catalog.view('backup-audit', 'references/checklist.md');
    expect(linked.success).toBe(true);
    expect(linked.content).toContain('Verify hashes');

    const disabled = await catalog.view('dns-check');
    expect(disabled.success).toBe(false);
    expect(disabled.error).toContain('disabled');
  });

  it('refuses ambiguous bare names across categories and resolves by relative path', async () => {
    const root = await makeTempDir('digger-ambig-');
    await mkdir(join(root, 'net', 'deploy'), { recursive: true });
    await mkdir(join(root, 'db', 'deploy'), { recursive: true });
    await writeFile(
      join(root, 'net', 'deploy', 'SKILL.md'),
      '---\nname: deploy\ndescription: Network deploy\n---\nNet\n',
    );
    await writeFile(
      join(root, 'db', 'deploy', 'SKILL.md'),
      '---\nname: deploy\ndescription: DB deploy\n---\nDB\n',
    );

    const catalog = new SkillCatalog({ profileSkillsDir: root });
    const list = await catalog.list();
    const profileNames = list.filter((s) => s.source === 'profile').map((s) => s.name);
    expect(profileNames).toEqual(['db/deploy', 'net/deploy']);

    const ambig = await catalog.view('deploy');
    expect(ambig.success).toBe(false);
    expect(ambig.load_names).toEqual(['db/deploy', 'net/deploy']);

    const exact = await catalog.view('net/deploy');
    expect(exact.success).toBe(true);
    expect(exact.content).toContain('Net');
  });

  it('blocks symlink escapes in linked files and SKILL.md', async () => {
    const root = await makeTempDir('digger-sym-');
    const outside = await makeTempDir('digger-outside-');
    const secretFile = join(outside, 'secret.txt');
    await writeFile(secretFile, 'do-not-read');

    await mkdir(join(root, 'safe-skill', 'references'), { recursive: true });
    await writeFile(
      join(root, 'safe-skill', 'SKILL.md'),
      '---\nname: safe-skill\ndescription: Safe\n---\nBody\n',
    );
    await symlink(secretFile, join(root, 'safe-skill', 'references', 'leak.txt'));

    await mkdir(join(root, 'escape-skill'), { recursive: true });
    await symlink(secretFile, join(root, 'escape-skill', 'SKILL.md'));

    const catalog = new SkillCatalog({ profileSkillsDir: root });

    const listed = await catalog.view('safe-skill');
    expect(listed.success).toBe(true);
    expect(listed.linked_files).toBeNull();

    const leak = await catalog.view('safe-skill', 'references/leak.txt');
    expect(leak.success).toBe(false);
    expect(leak.error).toContain('outside');

    const escapedSkill = await catalog.view('escape-skill');
    expect(escapedSkill.success).toBe(false);
  });

  it('gates profile skills by platform', async () => {
    const root = await makeTempDir('digger-plat-');
    await mkdir(join(root, 'mac-only'), { recursive: true });
    await writeFile(
      join(root, 'mac-only', 'SKILL.md'),
      '---\nname: mac-only\ndescription: macOS helper\nplatforms: [macos]\n---\nmac\n',
    );

    const linuxCatalog = new SkillCatalog({ profileSkillsDir: root, platform: 'linux' });
    expect((await linuxCatalog.list()).map((s) => s.name)).not.toContain('mac-only');
    const viewLinux = await linuxCatalog.view('mac-only');
    expect(viewLinux.success).toBe(false);
    expect(viewLinux.readiness_status).toBe('unsupported');

    const macCatalog = new SkillCatalog({ profileSkillsDir: root, platform: 'darwin' });
    expect((await macCatalog.list()).map((s) => s.name)).toContain('mac-only');
    expect((await macCatalog.view('mac-only')).success).toBe(true);
  });
});

describe('renderSkillsIndex & read-only tools', () => {
  it('renders <available_skills> without skill_manage in read-only mode and clips profile descriptions', async () => {
    const root = await makeTempDir('digger-idx-');
    await mkdir(join(root, 'long-desc'), { recursive: true });
    await writeFile(
      join(root, 'long-desc', 'SKILL.md'),
      '---\nname: long-desc\ndescription: This is a deliberately very long profile skill description that exceeds sixty characters easily.\n---\nBody\n',
    );

    const catalog = new SkillCatalog({ profileSkillsDir: root, disabledSkills: ['whombat:delegate'] });
    const entries = await catalog.list();
    const index = renderSkillsIndex(entries, { availableTools: ['terminal', 'skill_view'] });

    expect(index).toContain('## Skills');
    expect(index).toContain('<available_skills>');
    expect(index).toContain('</available_skills>');
    expect(index).toContain('whombat:settings:');
    expect(index).not.toContain('whombat:delegate');
    expect(index).not.toContain('skill_manage');
    expect(index).toContain('basic tools like Bash.');
    // Profile skill description is clipped at 60 chars.
    const longLine = index.split('\n').find((l) => l.includes('long-desc:'));
    expect(longLine).toBeDefined();
    expect(longLine?.endsWith('...')).toBe(true);

    expect(renderSkillsIndex([])).toBe('');
  });

  it('exposes read-only skill_view and skills_list tools', async () => {
    const catalog = new SkillCatalog();
    const viewTool = createSkillViewTool(catalog);
    const listTool = createSkillsListTool(catalog);

    expect(viewTool.name).toBe('skill_view');
    expect(viewTool.readOnly).toBe(true);
    expect(listTool.name).toBe('skills_list');
    expect(listTool.readOnly).toBe(true);

    const listRes = await listTool.run({}, {});
    expect(listRes.isError).toBeUndefined();
    const listData = JSON.parse(listRes.content) as {
      success: boolean;
      count: number;
      skills: Array<{ name: string }>;
    };
    expect(listData.success).toBe(true);
    expect(listData.count).toBe(4);
    expect(listData.skills.map((s) => s.name)).toContain('whombat:council');

    const viewRes = await viewTool.run({ name: 'whombat:council' }, {});
    expect(viewRes.isError).toBeUndefined();
    const viewData = JSON.parse(viewRes.content) as { success: boolean; name: string; content: string };
    expect(viewData.success).toBe(true);
    expect(viewData.name).toBe('whombat:council');
    expect(viewData.content.length).toBeGreaterThan(50);

    const errRes = await viewTool.run({ name: 'whombat:nope' }, {});
    expect(errRes.isError).toBe(true);
  });

  it('parses frontmatter lists, clips descriptions cleanly, and checks platforms', () => {
    const { frontmatter, body } = parseSkillFrontmatter(
      '---\nname: demo\ndescription: "Quoted description"\ntags:\n  - alpha\n  - beta\n---\nHello\n',
    );
    expect(frontmatter.name).toBe('demo');
    expect(frontmatter.description).toBe('Quoted description');
    expect(frontmatter.tags).toEqual(['alpha', 'beta']);
    expect(body.trim()).toBe('Hello');

    expect(clipSkillDescription('short', 60)).toBe('short');
    expect(clipSkillDescription('word '.repeat(20), 30).length).toBeLessThanOrEqual(30);
    expect(skillMatchesPlatform(undefined, 'linux')).toBe(true);
    expect(skillMatchesPlatform(['linux'], 'linux')).toBe(true);
    expect(skillMatchesPlatform(['windows'], 'linux')).toBe(false);
  });
});
