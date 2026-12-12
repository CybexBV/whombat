import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { domainBoundaryViolations } from '../../../../scripts/domain-boundaries';

describe('domain table ownership boundaries', () => {
  it('enforces software work, monitoring, and host integration table boundaries across server production code', () => {
    const root = join(import.meta.dirname, '..');
    const violations = readdirSync(root, { recursive: true, encoding: 'utf8' }).flatMap((entry) => {
      const path = entry.replaceAll('\\', '/');
      if (!/\.tsx?$/.test(path) || /\.test\.tsx?$|^(?:db|test)\/|(?:^|\/)testing(?:[./-])/.test(path)) {
        return [];
      }
      return domainBoundaryViolations(path, readFileSync(join(root, entry), 'utf8'));
    });
    expect(violations).toEqual([]);
  });

  it('catches foreign Drizzle imports and raw SQL references while allowing owning modules and type-only imports', () => {
    // Foreign Drizzle imports (named, aliased, namespace)
    expect(
      domainBoundaryViolations('chats/work.ts', "import { projects } from '../db/schema/index';"),
    ).toHaveLength(1);
    expect(
      domainBoundaryViolations(
        'home/overview.ts',
        "import { t3Watches as watches } from '../db/schema/t3code';",
      ),
    ).toHaveLength(1);
    expect(
      domainBoundaryViolations(
        'files/service.ts',
        "import * as schema from '../db/schema/index';\nconst q = schema.councilShots;",
      ),
    ).toHaveLength(1);
    expect(
      domainBoundaryViolations('care/facts.ts', "import { restoreTestServers } from '../db/schema/index';"),
    ).toHaveLength(1);
    expect(
      domainBoundaryViolations(
        'backups/restore/servers.ts',
        "import { serverAsks } from '../db/schema/index';",
      ),
    ).toHaveLength(1);
    expect(
      domainBoundaryViolations('hosts/repoint.ts', "import { vaultEntries } from '../db/schema/index';"),
    ).toHaveLength(1);
    expect(
      domainBoundaryViolations(
        'hosts/provision.ts',
        "import { catalogConnections } from '../db/schema/index';",
      ),
    ).toHaveLength(1);

    // Foreign raw SQL queries
    for (const sql of [
      'select * from projects',
      'select * from "public"."t3_watches"',
      'select * from messages join public.council_shots on true',
      'update\n  server_asks set asks_first = $1',
      'insert into restore_test_servers values (1)',
      'delete from ONLY public.look_researches',
      'select * from burrows b, "public"."incident_triggers" t',
      'select * from burrows, thing_causes',
    ]) {
      expect(domainBoundaryViolations('home/overview.ts', `const q = \`${sql}\`;`)).toHaveLength(1);
    }

    // Allowed: owning module, type-only imports, comments, non-table SQL column lists
    expect(
      domainBoundaryViolations(
        'projects/reads.ts',
        "import { projects } from '../db/schema/index';\n`select * from projects`",
      ),
    ).toEqual([]);
    expect(
      domainBoundaryViolations('hosts/asks-store.ts', "import { serverAsks } from '../db/schema/index';"),
    ).toEqual([]);
    expect(
      domainBoundaryViolations(
        'care/facts.ts',
        "import { ok } from './other';\nimport type { LookPlanStepRow, projects } from '../db/schema/index';",
      ),
    ).toEqual([]);
    expect(
      domainBoundaryViolations('home/overview.ts', "import { type projects } from '../db/schema/index';"),
    ).toEqual([]);
    expect(
      domainBoundaryViolations('home/overview.ts', '// notes: reads from projects via projects/reads.ts'),
    ).toEqual([]);
    expect(
      domainBoundaryViolations(
        'home/overview.ts',
        'const q = `select id, projects, incidents from burrows`;',
      ),
    ).toEqual([]);
  });
});
