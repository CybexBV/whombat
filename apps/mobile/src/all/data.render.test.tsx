import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@whombat/client/react', () => ({
  useChatRooms: () => ({ chat: null, feedback: null, known: false, error: new Error('offline') }),
  useHomeOverview: () => ({
    data: undefined,
    error: null,
    isPending: false,
    refetch: vi.fn(async () => ({})),
  }),
}));

vi.mock('../data/BurrowProvider', () => ({
  useBurrowBase: () => ({ slug: 'hq', timeZone: 'UTC' }),
  useNow: () => new Date('2026-12-11T10:00:00Z'),
}));

vi.mock('../data/secureBoxNative', () => ({ deviceBox: vi.fn() }));
vi.mock('../data/role', () => ({ useIsOwner: () => true }));
vi.mock('../data/useAgent', () => ({ useAgentWords: () => ({ name: 'Dusty' }) }));
vi.mock('../data/useThreadOpening', () => ({ usePrefetchThread: () => () => {} }));
vi.mock('../i18n', () => ({ useI18n: () => ({ rawLocale: 'en' }) }));
vi.mock('../managed/context', () => ({ useManaged: () => ({ applianceId: 'box-a' }) }));
vi.mock('../screens/ChatInbox', () => ({
  useInboxRows: () => ({
    rows: [],
    listed: [],
    threads: {
      hasMore: false,
      loadingMore: false,
      isLoading: false,
      error: null,
      read: { refetch: vi.fn() },
      loadMore: vi.fn(),
    },
  }),
  useInboxMarks: () => () => {},
}));
vi.mock('../screens/NeedsYouSheet', () => ({
  useNeedsYouPress: () => vi.fn(),
}));
vi.mock('./host', () => ({
  useAllOn: () => true,
  useAllSnapshots: () => [],
}));
vi.mock('./scope', () => ({
  ForeignScope: ({ children }: { children: unknown }) => children,
  useScopeValue: () => null,
}));

const { ChatCollect } = await import('./data');

import type { ChatList } from './dataContext';

describe('ChatCollect / ChatWaiting refetch', () => {
  it('refetches chats.list for the burrow when ChatWaiting.refetch is called after a failed room load', async () => {
    const qc = new QueryClient();
    const refetchSpy = vi.spyOn(qc, 'refetchQueries').mockResolvedValue();

    const reported: { current: ChatList | null } = { current: null };
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(
        <QueryClientProvider client={qc}>
          <ChatCollect
            device="box-a"
            scope={null}
            report={(_device, value) => {
              reported.current = value;
            }}
          />
        </QueryClientProvider>,
      );
    });

    expect(reported.current?.failed).toBe(true);
    await reported.current?.refetch();
    expect(refetchSpy).toHaveBeenCalledWith({ queryKey: ['whombat', 'chats.list', { burrow: 'hq' }] });

    await act(async () => renderer.unmount());
  });
});
