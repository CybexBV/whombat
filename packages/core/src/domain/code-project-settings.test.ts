import { describe, expect, it } from 'vitest';
import {
  defaultSoftwareSetup,
  ProjectSoftwareOverrides,
  projectOverridesProblem,
  resolveCouncil,
  resolveFinishLine,
  resolveKindSetup,
  SoftwareKindSetup,
  type SoftwareModel,
  SoftwareSetup,
  withProjectOverrides,
} from './index.js';

const sol: SoftwareModel = { provider: 'codex', model: 'gpt-6.2-sol', effort: 'max' };
const opus: SoftwareModel = { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'xhigh' };
const neon: SoftwareModel = { provider: 'gemini', model: 'gemini-4-neon', effort: null };
const kind = (k: Partial<SoftwareKindSetup>) => SoftwareKindSetup.parse(k);

const settings = SoftwareSetup.parse({
  kinds: { backend: { builder: sol }, frontend: { builder: opus } },
  council: { seats: [sol, opus], rounds: 3 },
  rules: { finishLines: [{ repo: 'example/app', finishLine: 'landed' }] },
});
const overrides = ProjectSoftwareOverrides.parse({
  kinds: { backend: { builder: neon, reviewers: [opus] } },
  council: { seats: [opus, neon], rounds: 5 },
  finishLine: 'pr',
});

describe('resolveKindSetup', () => {
  it('takes the record’s own, then the code project’s, then Settings’', () => {
    const own = kind({ builder: opus });
    expect(resolveKindSetup('backend', { own, overrides, setup: settings })).toBe(own);
    expect(resolveKindSetup('backend', { overrides, setup: settings })?.builder).toEqual(neon);
    // A kind the code project left out follows Settings.
    expect(resolveKindSetup('frontend', { overrides, setup: settings })?.builder).toEqual(opus);
    expect(resolveKindSetup('design', { overrides, setup: settings })).toEqual(kind({}));
  });

  it('is nothing while software development is off, unless the record has its own', () => {
    expect(resolveKindSetup('backend', { overrides, setup: null })).toBeNull();
    const own = kind({ builder: sol });
    expect(resolveKindSetup('backend', { own, overrides, setup: null })).toBe(own);
  });
});

describe('council and finish line', () => {
  it('takes the code project’s council, else Settings’', () => {
    expect(resolveCouncil(settings, overrides).rounds).toBe(5);
    expect(resolveCouncil(settings, null)).toBe(settings.council);
  });

  it('takes the code project’s finish line, else Settings’ line for its repository', () => {
    expect(resolveFinishLine(settings, overrides, 'example/app')).toBe('pr');
    expect(resolveFinishLine(settings, null, 'Example/App')).toBe('landed');
    expect(resolveFinishLine(settings, null, 'example/other')).toBeNull();
    expect(resolveFinishLine(settings, ProjectSoftwareOverrides.parse({}), null)).toBeNull();
  });
});

describe('withProjectOverrides', () => {
  it('lays the code project’s choices over Settings, kind by kind', () => {
    const merged = withProjectOverrides(settings, overrides, 'Example/App');
    expect(merged.kinds.backend?.builder).toEqual(neon);
    expect(merged.kinds.frontend?.builder).toEqual(opus);
    expect(merged.council.seats).toEqual([opus, neon]);
    expect(merged.rules.finishLines).toEqual([{ repo: 'Example/App', finishLine: 'pr' }]);
    expect(merged.rules.pullFirst).toBe(true);
  });

  it('leaves Settings as they are without choices of its own', () => {
    expect(withProjectOverrides(settings, null)).toBe(settings);
    expect(withProjectOverrides(settings, ProjectSoftwareOverrides.parse({}))).toBe(settings);
    // No repository: the finish line can't sit on one, the rest still applies.
    expect(withProjectOverrides(settings, overrides).rules.finishLines).toEqual(settings.rules.finishLines);
  });

  it('keeps the saved form’s extra fields', () => {
    const saved = { ...defaultSoftwareSetup(), updatedAt: '2026-12-15T10:00:00.000Z' };
    expect(withProjectOverrides(saved, overrides).updatedAt).toBe(saved.updatedAt);
  });
});

describe('projectOverridesProblem', () => {
  it('refuses a model twice in one place, as Settings does', () => {
    expect(projectOverridesProblem(overrides)).toBeNull();
    expect(
      projectOverridesProblem(
        ProjectSoftwareOverrides.parse({
          kinds: { backend: { reviewers: [opus, { ...opus, effort: 'low' }] } },
        }),
      ),
    ).not.toBeNull();
    expect(
      projectOverridesProblem(ProjectSoftwareOverrides.parse({ council: { seats: [sol, sol] } })),
    ).not.toBeNull();
  });

  it('keeps the council to two seats or more and five rounds at most', () => {
    expect(ProjectSoftwareOverrides.safeParse({ council: { seats: [sol] } }).success).toBe(false);
    expect(ProjectSoftwareOverrides.safeParse({ council: { rounds: 6 } }).success).toBe(false);
    expect(ProjectSoftwareOverrides.safeParse({ council: { rounds: 5 } }).success).toBe(true);
  });
});
