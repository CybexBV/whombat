import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SandboxFrame } from './HtmlPreview';

/** The frame page saying it's ready, from that frame's own window. */
function sayReady(frame: HTMLIFrameElement) {
  const win = frame.contentWindow;
  if (!win) throw new Error('The frame has no window');
  const post = vi.spyOn(win, 'postMessage').mockImplementation(() => {});
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'whombat.ready' }, source: win }));
  return post;
}

function frameOf(container: HTMLElement): HTMLIFrameElement {
  const frame = container.querySelector('iframe');
  if (!frame) throw new Error('No frame');
  return frame;
}

describe('a sandboxed preview frame', () => {
  it('gets a new frame for a changed page, and the new frame gets the new page', () => {
    const { container, rerender } = render(<SandboxFrame html="<p>first</p>" title="Preview" />);
    const first = frameOf(container);
    expect(sayReady(first)).toHaveBeenCalledWith({ type: 'whombat.html', html: '<p>first</p>' }, '*');

    rerender(<SandboxFrame html="<p>second</p>" title="Preview" />);
    const second = frameOf(container);
    expect(second).not.toBe(first);
    expect(first.isConnected).toBe(false);
    expect(sayReady(second)).toHaveBeenCalledWith({ type: 'whombat.html', html: '<p>second</p>' }, '*');
  });

  it('keeps its frame while the page stays the same', () => {
    const { container, rerender } = render(<SandboxFrame html="<p>same</p>" title="Preview" />);
    const first = frameOf(container);
    rerender(<SandboxFrame html="<p>same</p>" title="Preview, renamed" />);
    expect(frameOf(container)).toBe(first);
  });
});
