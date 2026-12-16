/**
 * Draws a phone screen's parts in a test (`*.render.test.tsx`): the app's theme, and a client over the phone's fixture
 * world, as the demo app has it. React Native is a stand-in that draws plain elements (`src/test/native/`), so a test
 * reads the words a screen shows and presses its buttons by their labels.
 */
import { QueryClient } from '@tanstack/react-query';
import { I18nProvider } from '@whombat/client/i18n/react';
import { WhombatClientProvider } from '@whombat/client/react';
import type { ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { demoClient } from '../demo/session';
import { createFixtureServer } from '../fixtures/fixture-server';
import { memoryStore } from '../lib/kv';
import { ThemeProvider } from '../theme/theme';

// What React Native's own test preset sets: act() is expected, and the renderer draws as React Native does.
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, IS_REACT_NATIVE_TEST_ENVIRONMENT: true });

export interface DrawnButton {
  label: string;
  disabled: boolean;
  press: () => Promise<void>;
}

function hosts(root: ReactTestInstance, type: string): ReactTestInstance[] {
  return root.findAll((node) => node.type === type);
}

function ownText(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === 'string' ? child : ownText(child))).join('');
}

/**
 * The phone's fixture world and a renderer drawing on it. `reply` changes what the world answers, for a case it doesn't
 * hold.
 */
export async function renderOnPhone(
  element: ReactNode = null,
  options: {
    reply?: (url: string, answer: Response, init?: RequestInit) => Response | Promise<Response>;
    locale?: string;
    onRequest?: (url: string, init?: RequestInit) => void;
    /** Opens the session before the first render, for a page that waits for the box's protocol. */
    open?: boolean;
    /** What answers the burrow's own reads (`@whombat/fixtures/fetch`'s world, for a page inside a burrow); none. */
    inner?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
    /** What a ref to a drawn element holds (a ScrollView's `scrollTo`); refs are null without it. */
    nodeMock?: (element: { type: unknown; props: Record<string, unknown> }) => unknown;
  } = {},
) {
  const server = createFixtureServer({
    inner: options.inner ?? (async () => new Response(null, { status: 404 })),
    now: () => new Date(),
    replyDelayMs: 0,
  });
  const fetch = async (url: string, init?: RequestInit) => {
    options.onRequest?.(url, init);
    const answer = await server.fetch(url, init);
    return options.reply ? options.reply(url, answer, init) : answer;
  };
  const client = demoClient(fetch);
  if (options.open) client.session.connect();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (inner: ReactNode) => (
    <I18nProvider locale={options.locale ?? 'en'}>
      <ThemeProvider store={memoryStore()}>
        <WhombatClientProvider client={client} queryClient={queryClient}>
          {inner}
        </WhombatClientProvider>
      </ThemeProvider>
    </I18nProvider>
  );
  let renderer: ReactTestRenderer | null = null;
  await act(async () => {
    renderer = create(
      wrap(element),
      options.nodeMock ? { createNodeMock: options.nodeMock as never } : undefined,
    );
  });
  const drawn = () => {
    if (!renderer) throw new Error('nothing drawn');
    return (renderer as ReactTestRenderer).root;
  };
  return {
    /** Every line of text on screen, in order. */
    texts: () => hosts(drawn(), 'Text').map(ownText),
    /** Every button on screen, by its accessibility label. */
    buttons: (): DrawnButton[] =>
      hosts(drawn(), 'Pressable')
        .filter((node) => node.props.accessibilityRole === 'button')
        .map((node) => ({
          label: String(node.props.accessibilityLabel ?? ''),
          disabled: node.props.disabled === true,
          press: async () => {
            await act(async () => {
              node.props.onPress?.({});
            });
          },
        })),
    /** The elements of a type, as `Switch`, to say one isn't there. */
    all: (type: string) => hosts(drawn(), type),
    rerender: async (next: ReactNode) => {
      await act(async () => {
        (renderer as ReactTestRenderer | null)?.update(wrap(next));
      });
    },
    /** Lets the fixture world answer what the screen asked for. */
    settle: async () => {
      await act(async () => {
        for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
    unmount: async () => {
      await act(async () => {
        (renderer as ReactTestRenderer | null)?.unmount();
      });
    },
    fetch: server.fetch,
  };
}
