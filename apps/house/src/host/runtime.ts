// What HouseHost keeps for each running instance and each open setup.
import type { HouseCapabilityState, HouseServiceNativeDevice, HouseSourceDownReason } from '@whombat/core';
import type { AnyIntegration, IntegrationInstance } from '../integrations/integration.js';
import type { StoredInstance } from '../store/store.js';
import type { StagingStore } from './helpers.js';

export interface InstanceRuntime {
  stored: StoredInstance;
  generation: number;
  controller: AbortController | null;
  instance: IntegrationInstance | null;
  devices: HouseServiceNativeDevice[];
  states: Map<string, Map<string, HouseCapabilityState>>;
  answering: boolean;
  downSince: number | null;
  downReason: HouseSourceDownReason | null;
  retryTimer: NodeJS.Timeout | null;
  retryBackoffMs: number | null;
  lastConfigSavedAt: number | null;
  pendingConfig: { def: AnyIntegration; config: unknown } | null;
  pendingConfigTimer: NodeJS.Timeout | null;
}

export interface ActiveSetup {
  setupId: string;
  integration: AnyIntegration;
  state: unknown;
  controller: AbortController;
  unlinkRuntimeAbort: (() => void) | null;
  expiryTimer: NodeJS.Timeout | null;
  stagingStore: StagingStore;
  stagingDataDir: string | null;
  /** Non-null when routing setup turns to an already-running `single` instance (does not create a new instance). */
  targetInstanceId: string | null;
  targetGeneration: number | null;
  /** Non-null when a definition-level setup matched an existing instance's `uniqueKey` and awaits owner repair confirmation. */
  pendingRepair: { instanceId: string; config: unknown; title: string } | null;
  expiresAt: number;
  busy: boolean;
}
