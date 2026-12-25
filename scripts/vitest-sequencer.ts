import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/**
 * The environment a test file runs in: the one its own comment asks for, read as Vitest reads it, else its project's.
 * Vitest starts a new worker when the next file needs another one, and the modules the worker had loaded are gone.
 */
function environmentOf(spec: TestSpecification): string {
  let own: string | undefined;
  try {
    own = /@(?:vitest|jest)-environment\s+([\w-]+)\b/.exec(readFileSync(spec.moduleId, 'utf8'))?.[1];
  } catch {
    // A file that can't be read fails when it runs, not here.
  }
  return own ?? spec.project.config.environment ?? 'node';
}

/**
 * Keeps each shared-worker (`isolate: false`) project contiguous so Vitest reuses its workers across files, ordering
 * projects heaviest-first (so `@whombat/web` and `@whombat/server` start at t=0 instead of dead last alphabetically),
 * the files of one environment together, and those failed-first, then longest-first. Shared projects run before
 * isolated (`isolate: true`) files so long-running shared files overlap with the isolated tail; isolated files never
 * reuse workers and sort globally longest-first. Without the times of an earlier run (public CI) a file's size stands
 * for its time.
 */
export class LongestFirst extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { cache, config } = this.ctx;
    const key = (spec: TestSpecification) => `${spec.project.name}:${relative(config.root, spec.moduleId)}`;
    const last = new Map(files.map((spec) => [spec, cache.getFileTestResults(key(spec))]));
    const size = (spec: TestSpecification) => cache.getFileStats(key(spec))?.size ?? 0;

    // Weight each shared project by its total known duration (falling back to file size on a cold cache) so the
    // heaviest suites lead the run while keeping every project's shared files grouped together for worker reuse.
    const projectWeight = new Map<string, number>();
    // The same for the files of one environment within a shared project: the bigger group first.
    const environment = new Map<TestSpecification, string>();
    const environmentWeight = new Map<string, number>();
    for (const spec of files) {
      if (spec.project.config.isolate) continue;
      const name = spec.project.name;
      const duration = last.get(spec)?.duration ?? Math.max(100, size(spec) / 20);
      projectWeight.set(name, (projectWeight.get(name) ?? 0) + duration);
      const group = `${name}\0${environmentOf(spec)}`;
      environment.set(spec, group);
      environmentWeight.set(group, (environmentWeight.get(group) ?? 0) + duration);
    }

    const compareFile = (a: TestSpecification, b: TestSpecification): number => {
      const ra = last.get(a);
      const rb = last.get(b);
      if (!ra || !rb) return ra ? 1 : rb ? -1 : size(b) - size(a);
      if (ra.failed !== rb.failed) return ra.failed ? -1 : 1;
      return rb.duration - ra.duration;
    };

    return [...files].sort((a, b) => {
      const group = a.project.config.sequence.groupOrder - b.project.config.sequence.groupOrder;
      if (group !== 0) return group;
      const isoA = a.project.config.isolate ? 1 : 0;
      const isoB = b.project.config.isolate ? 1 : 0;
      if (isoA !== isoB) return isoA - isoB;
      if (isoA === 0 && a.project.name !== b.project.name) {
        const weightDiff =
          (projectWeight.get(b.project.name) ?? 0) - (projectWeight.get(a.project.name) ?? 0);
        if (weightDiff !== 0) return weightDiff;
        return a.project.name < b.project.name ? -1 : 1;
      }
      const environmentA = environment.get(a) ?? '';
      const environmentB = environment.get(b) ?? '';
      if (environmentA !== environmentB) {
        const weightDiff =
          (environmentWeight.get(environmentB) ?? 0) - (environmentWeight.get(environmentA) ?? 0);
        return weightDiff !== 0 ? weightDiff : environmentA < environmentB ? -1 : 1;
      }
      return compareFile(a, b);
    });
  }
}
