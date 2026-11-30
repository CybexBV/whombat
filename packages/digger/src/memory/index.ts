export { type FileLockOptions, FileLockTimeoutError, memoryLockPath, withFileLock } from './lock.ts';
export {
  DEFAULT_MEMORY_LIMITS,
  ENTRY_DELIMITER,
  findUniqueMatch,
  MAX_CONSOLIDATION_FAILURES_PER_TURN,
  MEMORY_BLOCK_HEADERS,
  type MemoryBatchOperation,
  type MemoryResult,
  MemoryStore,
  type MemoryStoreOptions,
  type MemoryTarget,
  normalizeForMatch,
  PATCH_DROP_HINT,
  parseMemoryEntries,
  REPLACE_REMOVED_ERROR,
  renderMemoryBlock,
  unicodeLength,
} from './store.ts';
export {
  firstThreatMessage,
  INVISIBLE_CHARS,
  MAX_SCAN_CHARS,
  maskNegatedForget,
  scanForThreats,
  type ThreatScope,
} from './threat-scan.ts';
export {
  createMemoryTool,
  type DiggerTool,
  type DiggerToolContext,
  type DiggerToolResult,
  type MemoryToolInput,
} from './tool.ts';
