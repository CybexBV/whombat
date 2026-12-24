/** The 13 selected critical paths: what each one runs and compares. Imports nothing, so plain Node can read it. */
export interface PathSpec {
  id: string;
  slug: string;
  title: string;
  kind: 'node' | 'go';
  entry?: string;
  requiresPg: boolean;
  baselineVariant: string;
  candidates: readonly string[];
  candidateArgs?: Readonly<Record<string, readonly string[]>>;
  baselineOnlyArgs?: readonly string[];
  goPackages?: readonly string[];
}

export const CRITICAL_PATHS: readonly PathSpec[] = [
  {
    id: '01',
    slug: 'e2e-commit-pipeline',
    title: 'E2E Commit Pipeline (Postgres 17 fsync=on)',
    kind: 'node',
    entry: '01-e2e-commit-pipeline.ts',
    requiresPg: true,
    baselineVariant: 'baseline',
    candidates: ['1a', '1b', '1c'],
  },
  {
    id: '02',
    slug: 'e2e-home-overview',
    title: 'E2E Home Overview & Phrase Localization',
    kind: 'node',
    entry: '02-e2e-home-overview.ts',
    requiresPg: true,
    baselineVariant: 'baseline',
    candidates: ['2a', '2b', '2c'],
    candidateArgs: {
      '2a': ['--only', 'localize'],
      '2b': ['--only', 'localize'],
      '2c': ['--only', 'wire'],
    },
    baselineOnlyArgs: ['--only', 'overview'],
  },
  {
    id: '03',
    slug: 'protocol-codec-wire',
    title: 'Protocol Codec & Bounded Wire Inflation',
    kind: 'node',
    entry: '03-protocol-codec-wire.ts',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['3a', '3b'],
  },
  {
    id: '04',
    slug: 'noise-transport-dataplane',
    title: 'Noise Transport Data Plane (OpenSSL & Pure-JS)',
    kind: 'node',
    entry: '04-noise-transport-dataplane.ts',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['4a', '4b'],
  },
  {
    id: '05',
    slug: 'realtime-event-log',
    title: 'Realtime Event Log & Read Memo Cache',
    kind: 'node',
    entry: '05-realtime-event-log.ts',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['5a', '5b'],
  },
  {
    id: '06',
    slug: 'audit-crypto-chain',
    title: 'Audit JCS + Strict Ed25519 Sign & Batch Verify',
    kind: 'node',
    entry: '06-audit-crypto-chain.ts',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['6a', '6b'],
  },
  {
    id: '07',
    slug: 'chat-markdown-pipeline',
    title: 'Chat Markdown, FoldLead & Emoji Pipeline',
    kind: 'node',
    entry: '07-chat-markdown-pipeline.ts',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['7a', '7b'],
  },
  {
    id: '08',
    slug: 'postgres-chats-search',
    title: 'Postgres Unread Counts & Full-Text Search',
    kind: 'node',
    entry: '08-postgres-chats-search.ts',
    requiresPg: true,
    baselineVariant: 'baseline',
    candidates: ['8a', '8b', '8s-a', '8s-c'],
  },
  {
    id: '09',
    slug: 'agent-net-firewall',
    title: 'agent-net IPv4 Firewall Policy Engine',
    kind: 'node',
    entry: '09-agent-net-firewall.ts',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['9a', '9b'],
  },
  {
    id: '10',
    slug: 'digger-redaction',
    title: 'Digger Browser & Summary Secret Redaction',
    kind: 'node',
    entry: '10-digger-redaction.ts',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['10a', '10b'],
  },
  {
    id: '11',
    slug: 'digger-walk-guard',
    title: 'Digger File Walk, Path Guard & Grep Pool',
    kind: 'node',
    entry: '11-digger-walk-guard.ts',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['11a', '11b'],
  },
  {
    id: '12',
    slug: 'client-inbox-cache',
    title: 'Client Inbox, Log Merge & Persisted Reads (V8/Web)',
    kind: 'node',
    entry: '12-client-inbox-cache.ts',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['12a', '12b'],
  },
  {
    id: '13',
    slug: 'hosts-hub-ingest',
    title: 'Go Hosts Hub & Rules Engine',
    kind: 'go',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['13a', '13b'],
    goPackages: ['./internal/rules', './internal/hub'],
  },
];
