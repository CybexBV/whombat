import { render } from '@testing-library/react';
import { AgentLookProvider } from '@whombat/avatars/look-context';
import { describe, expect, it } from 'vitest';
import { DustyFigure } from './DustyFigure';

describe('DustyFigure', () => {
  it('draws the pose, decorative, with its 2× and 3× files', () => {
    const { container } = render(<DustyFigure pose="evening" />);
    const figure = container.querySelector('[data-dusty-figure]') as HTMLElement;
    expect(figure.dataset.dustyFigure).toBe('evening');
    expect(figure.getAttribute('aria-hidden')).toBe('true');
    const img = container.querySelector('img') as HTMLImageElement;
    expect(img.getAttribute('alt')).toBe('');
    expect(img.getAttribute('width')).toBe('400');
    expect(img.getAttribute('height')).toBe('600');
    expect(img.getAttribute('src')).toMatch(/evening@2x\.webp$/);
    expect(img.getAttribute('srcset')).toMatch(/evening@2x\.webp 2x, .*evening@3x\.webp 3x$/);
  });

  it('draws a daily painting from its own files', () => {
    const { container } = render(<DustyFigure pose="fishing" />);
    const img = container.querySelector('img') as HTMLImageElement;
    expect(img.getAttribute('src')).toMatch(/daily\/fishing@2x\.webp$/);
    expect(img.getAttribute('srcset')).toMatch(/fishing@2x\.webp 2x, .*fishing@3x\.webp 3x$/);
  });

  it('stands as the agent around it looks, and as Dusty where that friend has no painting yet', () => {
    const { container } = render(
      <AgentLookProvider value="clover">
        <DustyFigure pose="evening" />
      </AgentLookProvider>,
    );
    const figure = container.querySelector('[data-dusty-figure]') as HTMLElement;
    expect(figure.dataset.look).toBe('clover');
    expect(container.querySelector('img')?.getAttribute('src')).toMatch(/evening@2x\.webp$/);
  });

  it('takes its own look over the one around it, and Dusty without either', () => {
    const own = render(
      <AgentLookProvider value="clover">
        <DustyFigure pose="morning" look="romy" />
      </AgentLookProvider>,
    );
    expect((own.container.querySelector('[data-dusty-figure]') as HTMLElement).dataset.look).toBe('romy');
    const none = render(<DustyFigure pose="morning" />);
    expect((none.container.querySelector('[data-dusty-figure]') as HTMLElement).dataset.look).toBe('dusty');
  });
});
