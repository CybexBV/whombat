import { render } from '@testing-library/react';
import { AgentLookProvider } from '@whombat/avatars/look-context';
import { describe, expect, it, vi } from 'vitest';
import { DustyCard } from '../DustyCard';
import { DustyFigure } from './DustyFigure';

// A friend's own paintings, as the art's maps will name them once they are exported.
vi.mock('@whombat/avatars/look-art', async (original) => {
  const real = await original<typeof import('@whombat/avatars/look-art')>();
  const own = (name: string) => ({ x2: `/art/penny-${name}@2x.webp`, x3: `/art/penny-${name}@3x.webp` });
  return {
    ...real,
    figureFilesFor: (figure: string, look?: string | null) =>
      look === 'penny' ? own(figure) : real.figureFilesFor(figure as never, look as never),
    dailyFilesFor: (name: string, look?: string | null) =>
      look === 'penny' ? own(name) : real.dailyFilesFor(name as never, look as never),
    cardFilesFor: (card: string, look?: string | null) =>
      look === 'penny' ? own(card) : real.cardFilesFor(card as never, look as never),
    cardSrcSetFor: (card: string, look?: string | null) =>
      look === 'penny'
        ? `${own(card).x2} 2x, ${own(card).x3} 3x`
        : real.cardSrcSetFor(card as never, look as never),
  };
});

describe('the agent’s look in its pictures', () => {
  it('draws a friend’s own figure and daily painting where it has them', () => {
    const { container } = render(
      <AgentLookProvider value="penny">
        <DustyFigure pose="evening" />
        <DustyFigure pose="fishing" />
      </AgentLookProvider>,
    );
    const [figure, daily] = [...container.querySelectorAll('img')];
    expect(figure?.getAttribute('src')).toBe('/art/penny-evening@2x.webp');
    expect(figure?.getAttribute('srcset')).toBe(
      '/art/penny-evening@2x.webp 2x, /art/penny-evening@3x.webp 3x',
    );
    expect(daily?.getAttribute('src')).toBe('/art/penny-fishing@2x.webp');
  });

  it('draws a friend’s own card where it has one', () => {
    const { container } = render(
      <AgentLookProvider value="penny">
        <DustyCard card={{ card: 'nas' } as never} />
      </AgentLookProvider>,
    );
    const img = container.querySelector('img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('/art/penny-nas@2x.webp');
    expect((container.querySelector('[data-dusty-card]') as HTMLElement).dataset.look).toBe('penny');
  });
});
