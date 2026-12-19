/**
 * Vite build plugin that rewrites named value imports from workspace contract/protocol barrels
 * (`@whombat/core/*`, `@whombat/protocol/*`, `@whombat/control-contracts`) to their defining leaf modules.
 *
 * Without this, importing a single leaf schema (such as `ErrorCode` or `Topic`) through a large barrel causes
 * pre-tree-shaking boot discovery (`bootModules`) and strict execution order (`strictExecutionOrder`) to retain and
 * eagerly initialize unrelated contract/domain modules (including MCP tool catalogs) during initial page load.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import {
  type BarrelIndexes,
  buildWorkspaceBarrelIndexes,
  type ExportTarget,
  indexBarrelExports,
  mayImportBarrel,
  rewriteBarrelImports,
} from '../../scripts/lib/debarrel';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Virtual leaf module for three tiny one-line string schemas imported by `packages/protocol/src/session/messages.ts`
 * from large contract files (`realtime.ts`, `home.ts`, `finance-uploads.ts`). Resolving these three symbols to a
 * standalone leaf module keeps 70+ unrelated domain/finance/realtime modules out of initial session boot.
 * `apps/web/src/app/debarrel.test.ts` asserts exact schema parity against `@whombat/core/contracts`.
 */
export const LEAF_SCHEMAS_ID = '\0whombat-leaf-schemas';

export const LEAF_CONTRACT_SYMBOLS = new Set(['Topic', 'ThingParam', 'FinanceUploadId']);

export const LEAF_CONTROL_OPS_ID = '\0whombat-leaf-ticket-response';
const CONTROL_DEVICE_OPS_FILE = resolve(REPO_ROOT, 'packages/control-contracts/src/device/ops.ts');

export const LEAF_SCHEMAS_CODE = `
import { z } from 'zod';
import { idSchema } from ${JSON.stringify(resolve(REPO_ROOT, 'packages/core/src/ids.ts'))};
import { lazyZodSchema } from ${JSON.stringify(resolve(REPO_ROOT, 'packages/core/src/lazy-zod.ts'))};

export const Topic = /* @__PURE__ */ lazyZodSchema(() =>
  z.string().regex(/^(burrow|conv|run|me|canvas|hosts-metrics|hosts|homebox|house):[A-Za-z0-9_-]{1,80}$/),
);
export const ThingParam = /* @__PURE__ */ lazyZodSchema(() => z.string().min(3).max(220));
export const FinanceUploadId = /* @__PURE__ */ lazyZodSchema(() => idSchema('fup'));
`;

export const LEAF_CONTROL_OPS_CODE = `
import { z } from 'zod';
import { CompactJws } from ${JSON.stringify(resolve(REPO_ROOT, 'packages/protocol/src/relay.ts'))};
import { TicketChannel } from ${JSON.stringify(resolve(REPO_ROOT, 'packages/protocol/src/admission.ts'))};
import { EpochSeconds } from ${JSON.stringify(resolve(REPO_ROOT, 'packages/release/src/index.ts'))};
import { RelayWorkerId, ServiceUrl } from ${JSON.stringify(resolve(REPO_ROOT, 'packages/control-contracts/src/common.ts'))};
import { DeviceLinkStatus } from ${JSON.stringify(resolve(REPO_ROOT, 'packages/control-contracts/src/device/link.ts'))};
import { lazyZodSchema } from ${JSON.stringify(resolve(REPO_ROOT, 'packages/core/src/lazy-zod.ts'))};

export const RelayAssignment = /* @__PURE__ */ lazyZodSchema(() =>
  z.object({
    worker: RelayWorkerId,
    url: ServiceUrl,
    reassignAfter: EpochSeconds,
  }),
);

export const TicketResponse = /* @__PURE__ */ lazyZodSchema(() =>
  z.object({
    ticket: CompactJws,
    expiresAt: EpochSeconds,
    relay: RelayAssignment,
    channel: TicketChannel,
    link: DeviceLinkStatus.optional(),
  }),
);
`;

export { type BarrelIndexes, type ExportTarget, indexBarrelExports, rewriteBarrelImports };

function resolveWebLeafOverride(
  spec: string,
  imported: string,
  resolvedFile: string | null,
): ExportTarget | null {
  if (spec === '@whombat/core/contracts' && LEAF_CONTRACT_SYMBOLS.has(imported)) {
    return { file: LEAF_SCHEMAS_ID, importedName: imported };
  }
  if (
    (spec === '@whombat/control-contracts' || resolvedFile === CONTROL_DEVICE_OPS_FILE) &&
    (imported === 'TicketResponse' || imported === 'RelayAssignment')
  ) {
    return { file: LEAF_CONTROL_OPS_ID, importedName: imported };
  }
  return null;
}

const SOURCE_FILE_RE = /\.(?:ts|tsx|mts|js|mjs)$/;

export function debarrelWorkspaceContracts(): Plugin {
  let indexes: BarrelIndexes = { bySpec: new Map(), byFile: new Map() };
  return {
    name: 'whombat-debarrel-contracts',
    apply: 'build',
    resolveId(id) {
      if (id === LEAF_SCHEMAS_ID || id === LEAF_CONTROL_OPS_ID) return id;
      return null;
    },
    load(id) {
      if (id === LEAF_SCHEMAS_ID) return LEAF_SCHEMAS_CODE;
      if (id === LEAF_CONTROL_OPS_ID) return LEAF_CONTROL_OPS_CODE;
      return null;
    },
    buildStart() {
      indexes = buildWorkspaceBarrelIndexes(REPO_ROOT);
    },
    transform(code, id) {
      const clean = id.split('?')[0] ?? id;
      if (clean.includes('node_modules') || !SOURCE_FILE_RE.test(clean)) return null;
      if (!mayImportBarrel(code)) return null;
      const rewritten = rewriteBarrelImports(code, indexes, clean, {
        resolveOverride: resolveWebLeafOverride,
      });
      return rewritten ? { code: rewritten, map: null } : null;
    },
  };
}
