/**
 * The `whombat:expert` skill is written by hand, so this keeps it true to the code: every tool, settings op and page it
 * names exists, every part of Settings has its place in it, and the main file lists every page it has.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MCP_TOOL_NAMES } from '@whombat/core/contracts';
import { ASSISTANT_SETTINGS, SETTINGS_PAGE_IDS } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';

const dir = resolve(import.meta.dirname, '../../../../packages/hermes-whombat/whombat_hermes/skills/expert');
const references = readdirSync(join(dir, 'references')).filter((f) => f.endsWith('.md'));
const files = Object.fromEntries(
  ['SKILL.md', ...references.map((f) => `references/${f}`)].map((f) => [
    f,
    readFileSync(join(dir, f), 'utf8'),
  ]),
);
const named = (text: string) => [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1] as string);

describe('the whombat:expert skill', () => {
  it('is the expert skill and lists every page it has', () => {
    const skill = files['SKILL.md'] ?? '';
    expect(skill).toMatch(/^---\nname: expert\ndescription: .+\n---\n/);
    expect(references.length).toBeGreaterThan(0);
    for (const f of references) expect(skill).toContain(`references/${f}`);
  });

  it('names only tools, settings the assistant can use, and pages that exist', () => {
    const tools = new Set<string>(MCP_TOOL_NAMES);
    const pages = new Set<string>(SETTINGS_PAGE_IDS);
    const ops = ASSISTANT_SETTINGS as Readonly<Record<string, { access: string }>>;
    const wrong: string[] = [];
    for (const [file, text] of Object.entries(files))
      for (const name of named(text)) {
        if (pages.has(name)) continue;
        if (/^[a-z]+(_[a-z0-9]+)+$/.test(name) && !tools.has(name)) wrong.push(`${file}: tool ${name}`);
        // A setting it names is one the assistant can read or change; the person's own ones it names by page.
        const access = ops[name]?.access ?? 'none';
        if (/^[a-z][A-Za-z]*(\.[a-z][A-Za-z]*)+$/.test(name) && (access === 'none' || access === 'never'))
          wrong.push(`${file}: setting ${name}`);
      }
    expect(wrong).toEqual([]);
  });

  it('gives every part of Settings its place', () => {
    const all = new Set(Object.values(files).flatMap(named));
    expect(SETTINGS_PAGE_IDS.filter((page) => !all.has(page))).toEqual([]);
  });

  it('cites no decision codes', () => {
    for (const [file, text] of Object.entries(files))
      expect(text.match(/\b[A-Z]{2,4}-S?\d{1,4}\b/g) ?? [], file).toEqual([]);
  });
});
