import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { selectProjects } from '../ci/vitest-dependents.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

describe('vitest-dependents project scoping', () => {
  it('scopes packages/screen to its real dependents and non-workspace script projects, skipping runner/digger/house', () => {
    const projects = selectProjects(ROOT, ['packages/screen/src/FlowsView.tsx']);
    expect(projects).not.toBeNull();
    // Workspace dependents, including apps/mobile's Vitest project name (`whombat-pictures`).
    expect(projects).toContain('@whombat/screen');
    expect(projects).toContain('@whombat/web');
    expect(projects).toContain('whombat-pictures');
    expect(projects).toContain('@whombat/server');
    expect(projects).toContain('@whombat/client');
    // Non-workspace projects (relative-path importers and CSS checks) stay included.
    expect(projects).toContain('i18n');
    expect(projects).toContain('css-modules');
    expect(projects).toContain('notices');
    // Unrelated packages and apps are skipped.
    expect(projects).not.toContain('@whombat/runner');
    expect(projects).not.toContain('@whombat/house');
    expect(projects).not.toContain('@whombat/digger');
    expect(projects).not.toContain('@whombat/agent-runtime');
    expect(projects).not.toContain('@whombat/core');
  });

  it('scopes packages/avatars to UI dependents only, skipping server and runner', () => {
    const projects = selectProjects(ROOT, ['packages/avatars/src/urls.ts']);
    expect(projects).not.toBeNull();
    expect(projects).toContain('@whombat/avatars');
    expect(projects).toContain('@whombat/web');
    expect(projects).toContain('whombat-pictures');
    expect(projects).not.toContain('@whombat/server');
    expect(projects).not.toContain('@whombat/runner');
  });

  it('catches undeclared relative cross-workspace imports (packages/digger importing packages/agent-runtime)', () => {
    const projects = selectProjects(ROOT, ['packages/agent-runtime/src/failures.ts']);
    expect(projects).not.toBeNull();
    expect(projects).toContain('@whombat/agent-runtime');
    expect(projects).toContain('@whombat/digger');
    expect(projects).toContain('@whombat/runner');
    expect(projects).toContain('@whombat/server');
    expect(projects).toContain('notices');
  });

  it('includes additional touched apps alongside a shared package change', () => {
    const projects = selectProjects(ROOT, ['packages/avatars/src/urls.ts', 'apps/server/src/app.ts']);
    expect(projects).not.toBeNull();
    expect(projects).toContain('@whombat/avatars');
    expect(projects).toContain('@whombat/web');
    expect(projects).toContain('@whombat/server');
    expect(projects).toContain('@whombat/cli');
  });

  it('falls back to all projects when any file is outside workspace packages or list is empty', () => {
    expect(selectProjects(ROOT, [])).toBeNull();
    expect(selectProjects(ROOT, ['vitest.config.ts'])).toBeNull();
    expect(
      selectProjects(ROOT, ['packages/screen/src/FlowsView.tsx', 'scripts/vitest-project.ts']),
    ).toBeNull();
  });
});
