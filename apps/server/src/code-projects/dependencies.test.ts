import { ManageProjectBody } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { tServer } from '../i18n/catalog';
import { isLiveManagementProject, isOpenDependencyTarget, resolveDependency } from '../projects/dependencies';
import { assertValidDependencyEdit, hasDependencyCycle, sameDependsOn } from './dependencies';

describe('project dependency rules', () => {
  it('compares saved dependency lists cleanly', () => {
    expect(sameDependsOn(undefined, [])).toBe(true);
    expect(sameDependsOn([], [])).toBe(true);
    expect(sameDependsOn(['prj_a'], ['prj_a'])).toBe(true);
    expect(sameDependsOn(['prj_a'], [])).toBe(false);
    expect(sameDependsOn(['prj_a', 'prj_b'], ['prj_b', 'prj_a'])).toBe(false);
  });

  it('detects direct and transitive cycles while allowing diamonds and ignoring unrelated cycles', () => {
    const graph = new Map<string, readonly string[]>([
      ['prj_b', ['prj_c']],
      ['prj_c', ['prj_a']],
      ['prj_d', ['prj_e']],
      ['prj_f', ['prj_e']],
      ['prj_x', ['prj_y']],
      ['prj_y', ['prj_x']],
    ]);
    expect(hasDependencyCycle(graph, 'prj_a', ['prj_a'])).toBe(true);
    expect(hasDependencyCycle(graph, 'prj_a', ['prj_b'])).toBe(true);
    expect(hasDependencyCycle(graph, 'prj_a', ['prj_c'])).toBe(true);
    expect(hasDependencyCycle(graph, 'prj_top', ['prj_d', 'prj_f'])).toBe(false);
    expect(hasDependencyCycle(graph, 'prj_top', ['prj_x'])).toBe(false);
  });

  it('rejects duplicate, self and cyclic dependency edits', () => {
    const items = [
      { projectId: 'prj_a', dependsOn: ['prj_b'] },
      { projectId: 'prj_b', dependsOn: ['prj_c'] },
      { projectId: 'prj_c' },
    ];
    expect(() => assertValidDependencyEdit(items, 'prj_c', ['prj_b', 'prj_b'], 'nl')).toThrow(
      tServer('nl', 'codeProjects.dependencies.duplicate'),
    );
    expect(() => assertValidDependencyEdit(items, 'prj_c', ['prj_c'], 'nl')).toThrow(
      tServer('nl', 'codeProjects.dependencies.self'),
    );
    expect(() => assertValidDependencyEdit(items, 'prj_c', ['prj_a'], 'nl')).toThrow(
      tServer('nl', 'codeProjects.dependencies.cycle'),
    );
    expect(() => assertValidDependencyEdit(items, 'prj_c', [], 'nl')).not.toThrow();
    expect(() => assertValidDependencyEdit(items, 'prj_a', ['prj_c'], 'nl')).not.toThrow();
  });

  it('resolves dependency states and target eligibility accurately', () => {
    expect(resolveDependency('prj_missing', undefined)).toEqual({
      projectId: 'prj_missing',
      title: null,
      state: 'unavailable',
    });
    expect(
      resolveDependency('prj_done', { title: 'Done work', state: 'finished', endedAt: new Date() }),
    ).toEqual({
      projectId: 'prj_done',
      title: 'Done work',
      state: 'done',
    });
    expect(
      resolveDependency('prj_cancelled', {
        title: 'Cancelled work',
        state: 'withdrawn',
        endedAt: new Date(),
      }),
    ).toEqual({
      projectId: 'prj_cancelled',
      title: 'Cancelled work',
      state: 'unavailable',
    });
    for (const state of ['interview', 'roadmap', 'running', 'paused'] as const) {
      expect(resolveDependency('prj_open', { title: 'Open work', state, endedAt: null })).toEqual({
        projectId: 'prj_open',
        title: 'Open work',
        state: 'waiting',
      });
      expect(isOpenDependencyTarget({ state, endedAt: null })).toBe(true);
    }
    expect(isOpenDependencyTarget({ state: 'finished', endedAt: new Date() })).toBe(false);
    expect(isOpenDependencyTarget({ state: 'withdrawn', endedAt: new Date() })).toBe(false);
    expect(isLiveManagementProject({ state: 'interview', endedAt: null })).toBe(true);
    expect(isLiveManagementProject({ state: 'roadmap', endedAt: null })).toBe(true);
    expect(isLiveManagementProject({ state: 'paused', endedAt: null })).toBe(true);
    expect(isLiveManagementProject({ state: 'running', endedAt: null })).toBe(false);
    expect(isLiveManagementProject({ state: 'finished', endedAt: new Date() })).toBe(false);
    expect(isLiveManagementProject({ state: 'withdrawn', endedAt: new Date() })).toBe(false);
  });

  it('validates dependency management request bounds', () => {
    const validIds = Array.from({ length: 10 }, (_, i) => `prj_dep${i}`);
    expect(
      ManageProjectBody.safeParse({
        revision: 0,
        action: 'dependencies',
        projectId: 'prj_target',
        dependsOn: validIds,
      }).success,
    ).toBe(true);
    expect(
      ManageProjectBody.safeParse({
        revision: 0,
        action: 'dependencies',
        projectId: 'prj_target',
        dependsOn: [...validIds, 'prj_dep10'],
      }).success,
    ).toBe(false);
  });
});
