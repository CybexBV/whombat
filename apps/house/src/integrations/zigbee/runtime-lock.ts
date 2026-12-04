// Process-wide guard for the single Zigbee instance (zigbee-herdsman holds static device caches).
let activeZigbeeInstance = false;

export function isZigbeeInstanceActive(): boolean {
  return activeZigbeeInstance;
}

export function acquireZigbeeInstanceLock(): boolean {
  if (activeZigbeeInstance) return false;
  activeZigbeeInstance = true;
  return true;
}

export function releaseZigbeeInstanceLock(): void {
  activeZigbeeInstance = false;
}
