import { render } from '@testing-library/react';
import { connectionCard, serverCard } from '@whombat/client';
import { describe, expect, it } from 'vitest';
import { DustyCard } from './DustyCard';

const picture = (c: HTMLElement) => c.querySelector('img') as HTMLImageElement;

describe('DustyCard', () => {
  it('draws a server’s card, decorative, at 360 × 170 with its 2× and 3× files', () => {
    const { container } = render(<DustyCard card={serverCard({ platform: 'unraid' })} />);
    const card = container.querySelector('[data-dusty-card]') as HTMLElement;
    expect(card.dataset.dustyCard).toBe('nas');
    expect(card.getAttribute('aria-hidden')).toBe('true');
    const img = picture(container);
    expect(img.getAttribute('alt')).toBe('');
    expect(img.getAttribute('width')).toBe('360');
    expect(img.getAttribute('height')).toBe('170');
    expect(img.getAttribute('loading')).toBe('lazy');
    expect(img.getAttribute('decoding')).toBe('async');
    expect(img.getAttribute('src')).toMatch(/nas@2x\.webp$/);
    expect(img.getAttribute('srcset')).toMatch(/nas@2x\.webp 2x, .*nas@3x\.webp 3x$/);
    expect(container.querySelector('[data-mark]')).toBeNull();
  });

  it('draws the service’s mark only on the screen card', () => {
    const { container } = render(<DustyCard card={connectionCard({ catalogId: 'homeassistant' })} />);
    expect(picture(container).getAttribute('src')).toMatch(/screen@2x\.webp$/);
    expect(container.querySelector('[data-mark]')?.getAttribute('data-mark')).toBe('homeassistant');

    const nas = render(<DustyCard card={connectionCard({ catalogId: 'synology' })} />);
    expect(picture(nas.container).getAttribute('src')).toMatch(/nas@2x\.webp$/);
    expect(nas.container.querySelector('[data-mark]')).toBeNull();
  });

  it('draws nothing for a connection without a mark', () => {
    const { container } = render(<DustyCard card={connectionCard({ catalogId: 'device' })} />);
    expect(container.innerHTML).toBe('');
  });
});
