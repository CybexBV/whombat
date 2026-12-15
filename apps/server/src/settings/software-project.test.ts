import { ProjectSoftwareOverrides, SoftwareSetup } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { type CodeProjectSettingsNow, codeProjectSettingsChange } from './software';

const model = (name: string) => ({ provider: 'codex', model: name, effort: 'high' });
const setup = SoftwareSetup.parse({
  kinds: {
    frontend: { builder: model('front'), reviewers: [model('review')], fallback: model('reserve') },
    backend: { builder: model('back') },
  },
  council: { seats: [model('one'), model('two')], rounds: 2 },
});
const HASH = 'a'.repeat(64);
function project(
  overrides: unknown = { kinds: {}, council: null, finishLine: null },
): CodeProjectSettingsNow {
  return {
    name: 'Garden',
    ownThreads: false,
    overrides: ProjectSoftwareOverrides.parse(overrides),
    setup,
    hash: HASH,
  };
}
const ask = (body: unknown) => ({ params: { codeProjectId: 'cpj_garden' }, body });
function proposal(now: CodeProjectSettingsNow, body: unknown, locale?: string) {
  const change = codeProjectSettingsChange(now, ask(body), { assistant: 'Dusty', locale });
  if ('refused' in change) throw new Error(change.refused);
  return change as { input: { params: unknown; body: Record<string, unknown> }; lines: string[] };
}

describe('the assistant changing a project’s settings', () => {
  it('starts one kind from Settings’ and changes just its builder, bound to the settings as read', () => {
    const { input, lines } = proposal(project(), {
      overrides: { kinds: { frontend: { builder: model('new') } } },
    });
    expect(input.params).toEqual({ codeProjectId: 'cpj_garden' });
    expect(input.body.expectedHash).toBe(HASH);
    expect(input.body).not.toHaveProperty('ownThreads');
    const saved = input.body.overrides as ProjectSoftwareOverrides;
    expect(saved.kinds).toEqual({ frontend: { ...setup.kinds.frontend, builder: model('new') } });
    expect(saved.council).toBeNull();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/Frontend · Same as Settings → Own for Garden/);
    expect(lines[1]).toMatch(/Frontend · Builder.*front.*→.*new/);
    expect(lines.join('\n')).not.toMatch(/overrides|kinds\.|provider/);
  });

  it('keeps the project’s other choices and puts a kind back on Settings with null', () => {
    const now = project({
      kinds: { backend: { builder: model('own-back') }, frontend: { builder: model('own-front') } },
      finishLine: 'beta',
    });
    const { input, lines } = proposal(now, { overrides: { kinds: { backend: null } } });
    const saved = input.body.overrides as ProjectSoftwareOverrides;
    expect(Object.keys(saved.kinds)).toEqual(['frontend']);
    expect(saved.finishLine).toBe('beta');
    expect(lines[0]).toMatch(/Backend · Own for Garden → Same as Settings/);
    expect(lines[1]).toMatch(/Backend · Builder.*own-back.*→.*back/);
  });

  it('says the council, the finish line and the own-threads switch in words', () => {
    const { input, lines } = proposal(project(), {
      ownThreads: true,
      overrides: { council: { rounds: 3 }, finishLine: 'landed' },
    });
    expect(input.body.ownThreads).toBe(true);
    const saved = input.body.overrides as ProjectSoftwareOverrides;
    expect(saved.council).toMatchObject({ seats: setup.council.seats, rounds: 3 });
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(/Dusty looks after my own threads.*No → Yes/);
    expect(lines.slice(1)).toEqual([
      expect.stringMatching(/Council · Same as Settings → Own for Garden/),
      expect.stringMatching(/Council rounds · 2 → 3/),
      expect.stringMatching(/finish line · Same as Settings → Landed/),
    ]);
  });

  it('puts everything back on Settings with overrides null', () => {
    const now = project({ kinds: { frontend: setup.kinds.frontend }, council: setup.council });
    const { input, lines } = proposal(now, { overrides: null });
    expect(input.body.overrides).toEqual({ kinds: {}, council: null, finishLine: null });
    // Same models as Settings', so only where they come from changes.
    expect(lines).toHaveLength(2);
    expect(lines.every((line) => line.includes('→ Same as Settings'))).toBe(true);
  });

  it('writes the card in the person’s language', () => {
    const { lines } = proposal(project(), { overrides: { finishLine: 'pr' } }, 'nl');
    expect(lines).toEqual([expect.stringMatching(/Hetzelfde als Instellingen → Pull request/)]);
    const own = proposal(project(), { overrides: { kinds: { backend: {} } } }, 'nl');
    expect(own.lines).toEqual([expect.stringMatching(/Eigen voor Garden/)]);
  });

  it('refuses what isn’t a project setting, what can’t be saved and what changes nothing', () => {
    const refused = (body: unknown) =>
      codeProjectSettingsChange(project(), ask(body), { assistant: 'Dusty' }) as { refused?: string };
    expect(refused({ overrides: { kinds: { gardening: {} } } }).refused).toContain('gardening');
    expect(refused({ overrides: { rules: {} } }).refused).toContain('rules');
    expect(refused({ colour: 'green' }).refused).toContain('colour');
    expect(refused({ ownThreads: 'yes' }).refused).toBeTruthy();
    expect(refused({ overrides: { finishLine: 'tomorrow' } }).refused).toBeTruthy();
    expect(refused({ overrides: { council: { seats: [model('one'), model('one')] } } }).refused).toBeTruthy();
    expect(refused({ ownThreads: false }).refused).toBeTruthy();
    expect(refused({ overrides: { finishLine: null } }).refused).toBeTruthy();
  });
});
