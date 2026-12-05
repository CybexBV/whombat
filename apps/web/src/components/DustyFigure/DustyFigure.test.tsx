import { render } from '@testing-library/react';
import { AgentLookProvider } from '@whombat/avatars/look-context';
import { describe, expect, it } from 'vitest';
import { DustyFigure } from './DustyFigure';

describe('DustyFigure', () => {
  it('draws the pose, decorative, with its 2× and 3× files, and a daily painting from its own files', () => {
    const { container } = render(<DustyFigure pose="evening" />);
    const figure = container.querySelector('[data-dusty-figure]') as HTMLElement;
    expect(figure.dataset.dustyFigure).toBe('evening');
    expect(figure.getAttribute('aria-hidden')).toBe('true');
    const img = container.querySelector('img') as HTMLImageElement;
    expect(img.getAttribute('alt')).toBe('');
    expect(img.getAttribute('src')).toMatch(/evening@2x\.webp$/);
    expect(img.getAttribute('srcset')).toMatch(/evening@2x\.webp 2x, .*evening@3x\.webp 3x$/);

    const daily = render(<DustyFigure pose="fishing" />).container.querySelector('img') as HTMLImageElement;
    expect(daily.getAttribute('src')).toMatch(/daily\/fishing@2x\.webp$/);
    expect(daily.getAttribute('srcset')).toMatch(/fishing@2x\.webp 2x, .*fishing@3x\.webp 3x$/);
  });

  it('stands as the agent around it looks (Dusty’s painting where that friend has none), its own look first, Dusty without either', () => {
    const { container } = render(
      <AgentLookProvider value="clover">
        <DustyFigure pose="evening" />
      </AgentLookProvider>,
    );
    const figure = container.querySelector('[data-dusty-figure]') as HTMLElement;
    expect(figure.dataset.look).toBe('clover');
    expect(container.querySelector('img')?.getAttribute('src')).toMatch(/evening@2x\.webp$/);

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
