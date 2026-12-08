/**
 * Keeps a crash of the app's top level (above the router, whose own error page covers the screens) or a failed start
 * from leaving a blank page: the error page with a reload button takes its place. Part of the page's first chunk, so
 * the error page itself (with its words and layout) loads only when it's needed.
 */
import { Component, type ComponentType, type ErrorInfo, type ReactNode } from 'react';
import { reloadOnce } from './reloadOnce';

type Failure = ComponentType<{ onReload?: () => void }>;

/**
 * The error page's code. When even that can't be fetched (the tab lost its files to a new release, or the network), the
 * page reloads once; it can't say anything without its words.
 */
async function loadBootFailure(): Promise<typeof import('./BootFailure') | null> {
  try {
    return await import('./BootFailure');
  } catch (error) {
    console.error('Whombat couldn’t load its error page', error);
    reloadOnce();
    return null;
  }
}

/** Shows the error page in `target` for an app that couldn't start at all; what it drew, to take it away. */
export async function showBootFailure(
  target: HTMLElement,
  error: unknown,
): Promise<{ unmount(): void } | null> {
  console.error('Whombat couldn’t start', error);
  const page = await loadBootFailure();
  return page ? page.renderBootFailure(target) : null;
}

interface AppBoundaryProps {
  children: ReactNode;
  /** For tests: what the reload button does instead of reloading the page. */
  onReload?: () => void;
}

interface AppBoundaryState {
  failed: boolean;
  Failure: Failure | null;
}

/** Shows the error page in place of an app that crashed while drawing. */
export class AppBoundary extends Component<AppBoundaryProps, AppBoundaryState> {
  override state: AppBoundaryState = { failed: false, Failure: null };

  static getDerivedStateFromError(): Partial<AppBoundaryState> {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('Whombat stopped drawing the page', error, info.componentStack);
    if (this.state.Failure) return;
    void loadBootFailure().then((page) => {
      if (page) this.setState({ Failure: page.BootFailure });
    });
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    const { Failure } = this.state;
    return Failure ? <Failure onReload={this.props.onReload} /> : null;
  }
}
