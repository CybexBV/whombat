/** Permission experiments. The catalog is static, grants are snapshots. */
import type { Grant } from '../../../packages/core/src/domain/grant.ts';
import {
  agentMaxTier,
  canonicalKey,
  KEY_CATALOG,
  KEY_IDS,
  type KeyId,
  type KeyScope,
  keyChain,
  type MaxTier,
  type Tier,
} from '../../../packages/core/src/keys/catalog.ts';
import {
  type Actor,
  clampTier,
  type Decision,
  type RequestScope,
} from '../../../packages/core/src/keys/engine.ts';
import {
  isKeyTierRow,
  KEY_TIER_ROW_READS,
  type KeyOption,
  type KeyTiers,
  RISK_KEY_OPTIONS,
} from '../../../packages/core/src/keys/grants.ts';

// Synchronous on primitive strings only. Every cell read is overwritten first.
let rowA = new Uint8Array(256);
let rowB = new Uint8Array(256);
export function globMatchFast(pattern: string, value: string): boolean {
  const star = pattern.indexOf('*');
  if (!pattern.includes('?')) {
    if (star === -1) return pattern === value;
    if (pattern.indexOf('*', star + 1) === -1) {
      const end = value.length - (pattern.length - star - 1);
      if (end < star || !value.startsWith(pattern.slice(0, star)) || !value.endsWith(pattern.slice(star + 1)))
        return false;
      const slash = value.indexOf('/', star);
      return slash === -1 || slash >= end;
    }
  }
  const n = value.length;
  if (rowA.length <= n) {
    rowA = new Uint8Array(n + 1);
    rowB = new Uint8Array(n + 1);
  }
  let prev = rowA,
    next = rowB;
  prev.fill(0, 1, n + 1);
  prev[0] = 1;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern.charCodeAt(i);
    if (c === 42) {
      const double = pattern.charCodeAt(i + 1) === 42;
      if (double) i++;
      next[0] = prev[0] as number;
      for (let j = 1; j <= n; j++) {
        const unit = value.charCodeAt(j - 1);
        const allowed = double
          ? unit !== 10 && unit !== 13 && unit !== 0x2028 && unit !== 0x2029
          : unit !== 47;
        next[j] = prev[j] || (next[j - 1] && allowed) ? 1 : 0;
      }
    } else {
      next[0] = 0;
      for (let j = 0; j < n; j++) {
        const unit = value.charCodeAt(j);
        next[j + 1] = prev[j] && (c === 63 ? unit !== 47 : unit === c) ? 1 : 0;
      }
    }
    const swap = prev;
    prev = next;
    next = swap;
  }
  return prev[n] === 1;
}

function matches(scope: KeyScope | undefined, request: RequestScope | undefined): boolean {
  if (!scope) return true;
  if (scope.repos && (request?.repo === undefined || !scope.repos.includes(request.repo))) return false;
  if (
    scope.connections &&
    (request?.connection === undefined || !scope.connections.includes(request.connection))
  )
    return false;
  if (
    scope.environments &&
    (request?.environment === undefined || !scope.environments.includes(request.environment))
  )
    return false;
  if (!scope.branches) return true;
  if (request?.branch === undefined) return false;
  for (const pattern of scope.branches) if (globMatchFast(pattern, request.branch)) return true;
  return false;
}

type Target = { index: number; scope?: KeyScope; derived: number };
type Meta = { chain: number[]; cap: MaxTier; targets: Target[] };
const indexes = new Map<KeyId, number>(KEY_IDS.map((id, i) => [id, i]));
function indexOf(id: KeyId): number {
  const i = indexes.get(id);
  if (i === undefined) throw new Error('incomplete catalog');
  return i;
}
function target(id: KeyId, derived: number): Target {
  return { index: indexOf(canonicalKey(id)), scope: KEY_CATALOG[id].scope, derived };
}
const catalog = new Map<KeyId, Meta>();
for (const id of KEY_IDS) {
  const targets = [target(id, 0)];
  for (const implied of KEY_CATALOG[id].implies ?? []) targets.push(target(implied, 1));
  catalog.set(id, { chain: keyChain(id).map(indexOf), cap: agentMaxTier(id), targets });
}

// Bit 3 records presence even when no scope matched. Lower bits are tiers in
// order of increasing restriction. Direct and derived masks have separate slots.
const present = 8;
const tierBit: Record<Tier, number> = { can: 1, ask: 2, cannot: 4 };
function strict(mask: number): Tier {
  return mask & 4 ? 'cannot' : mask & 2 ? 'ask' : 'can';
}
function denied(keyId: KeyId, reason: Decision['reason']): Decision {
  return { outcome: 'deny', tier: 'cannot', keyId, reason, clamped: false };
}
function allowedOrBlocked(actor: Actor, keyId: KeyId, meta: Meta | undefined): Decision | undefined {
  if (!meta) return denied(keyId, 'unknown_key');
  if (actor.kind === 'person')
    return { keyId, outcome: 'allow', tier: 'can', reason: 'person', clamped: false };
  if (meta.cap === 'never') return denied(keyId, 'people_only');
}
function result(keyId: KeyId, cap: MaxTier, index: number, mask: number): Decision {
  const grantKeyId = KEY_IDS[index] as KeyId;
  if (mask & 4) return { ...denied(keyId, 'denied'), grantKeyId };
  if (mask & 2)
    return { keyId, grantKeyId, outcome: 'ask', tier: 'ask', reason: 'asks_first', clamped: false };
  if (cap === 'ask')
    return { keyId, grantKeyId, outcome: 'ask', tier: 'ask', reason: 'always_asks', clamped: true };
  return { keyId, grantKeyId, outcome: 'allow', tier: 'can', reason: 'granted', clamped: false };
}

export function decideColdFast(
  actor: Actor,
  grants: readonly Grant[],
  keyId: KeyId,
  scope?: RequestScope,
): Decision {
  const meta = catalog.get(keyId);
  const immediate = allowedOrBlocked(actor, keyId, meta);
  if (immediate || !meta) return immediate ?? denied(keyId, 'unknown_key');
  const masks = new Uint8Array(meta.chain.length * 2);
  for (const grant of grants) {
    if (grant.agentId !== actor.id) continue;
    const def = catalog.get(grant.keyId);
    if (!def) continue;
    for (const entry of def.targets) {
      const index = meta.chain.indexOf(entry.index);
      if (index < 0) continue;
      const slot = index * 2 + entry.derived;
      const active = matches(entry.scope, scope) && matches(grant.scope, scope);
      masks[slot] = (masks[slot] as number) | present | (active ? tierBit[grant.tier] : 0);
    }
  }
  let seen = false;
  for (let i = 0; i < meta.chain.length; i++) {
    const mask = masks[2 * i] || masks[2 * i + 1];
    if (!mask) continue;
    if (mask & 7) return result(keyId, meta.cap, meta.chain[i] as number, mask);
    seen = true;
  }
  return denied(keyId, seen ? 'out_of_scope' : 'no_key');
}

type Scoped = { inherent?: KeyScope; scope?: KeyScope; bit: number };
type Slot = { mask: number; scoped: Scoped[] };
type Index = (Slot | undefined)[];
export interface CompiledGrants {
  readonly decide: (actor: Actor, keyId: KeyId, scope?: RequestScope) => Decision;
}
function copyScope(scope: KeyScope): KeyScope {
  return {
    branches: scope.branches?.slice(),
    repos: scope.repos?.slice(),
    connections: scope.connections?.slice(),
    environments: scope.environments?.slice(),
  };
}

/** The returned frozen handle exposes neither the dense index nor its owned scope arrays. */
export function compileGrants(grants: readonly Grant[]): CompiledGrants {
  const actors = new Map<string, Index>();
  for (const grant of grants) {
    const def = catalog.get(grant.keyId);
    if (!def) continue;
    let index = actors.get(grant.agentId);
    if (!index) {
      index = new Array(KEY_IDS.length * 2).fill(undefined);
      actors.set(grant.agentId, index);
    }
    const own = grant.scope && copyScope(grant.scope);
    for (const entry of def.targets) {
      const i = 2 * entry.index + entry.derived;
      index[i] ??= { mask: 0, scoped: [] };
      const slot = index[i];
      const bit = tierBit[grant.tier];
      if (!entry.scope && !own) slot.mask |= bit;
      else slot.scoped.push({ inherent: entry.scope, scope: own, bit });
    }
  }
  return Object.freeze({
    decide(actor: Actor, keyId: KeyId, scope?: RequestScope): Decision {
      const meta = catalog.get(keyId);
      const immediate = allowedOrBlocked(actor, keyId, meta);
      if (immediate || !meta) return immediate ?? denied(keyId, 'unknown_key');
      const index = actors.get(actor.id);
      if (!index) return denied(keyId, 'no_key');
      let seen = false;
      for (const i of meta.chain) {
        const slot = index[2 * i] ?? index[2 * i + 1];
        if (!slot) continue;
        seen = true;
        let mask = slot.mask;
        for (const g of slot.scoped) {
          if (matches(g.inherent, scope) && matches(g.scope, scope)) mask |= g.bit;
        }
        if (mask) return result(keyId, meta.cap, i, mask);
      }
      return denied(keyId, seen ? 'out_of_scope' : 'no_key');
    },
  });
}

export function decideCompiledFast(
  actor: Actor,
  compiled: CompiledGrants,
  keyId: KeyId,
  scope?: RequestScope,
): Decision {
  return compiled.decide(actor, keyId, scope);
}

export function configureKeyTiersFast(
  grants: readonly Pick<Grant, 'keyId' | 'tier' | 'scope'>[],
  options: readonly KeyOption[] = RISK_KEY_OPTIONS,
): KeyTiers {
  const masks = new Uint8Array(KEY_IDS.length * 2);
  for (const grant of grants) {
    const def = catalog.get(grant.keyId);
    if (!def) continue;
    for (const entry of def.targets) {
      const slot = 2 * entry.index + entry.derived;
      masks[slot] = (masks[slot] as number) | tierBit[grant.tier];
    }
  }
  function held(id: KeyId): Tier {
    const def = catalog.get(id);
    if (def)
      for (const i of def.chain) {
        const mask = masks[2 * i] || masks[2 * i + 1];
        if (mask) return clampTier(id, strict(mask));
      }
    return 'cannot';
  }
  const tiers: KeyTiers = {};
  for (const { keyId, defaultTier } of options) {
    if (defaultTier === undefined || !catalog.has(keyId)) continue;
    if (!isKeyTierRow(keyId)) tiers[keyId] = held(keyId);
    else {
      let mask = 0;
      for (const id of KEY_TIER_ROW_READS[keyId]) mask |= tierBit[held(id)];
      tiers[keyId] = strict(mask);
    }
  }
  return tiers;
}
