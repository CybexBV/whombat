import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DustyMoment } from './DustyMoment';

describe('DustyMoment', () => {
  it('stands Dusty in the pose asked for, decorative, at the height asked for', () => {
    const { container } = render(<DustyMoment pose="crate" size={140} />);
    const figure = container.querySelector('[data-dusty-figure]') as HTMLElement;
    expect(figure.dataset.dustyFigure).toBe('crate');
    expect(figure.getAttribute('aria-hidden')).toBe('true');
    const moment = figure.parentElement as HTMLElement;
    expect(moment.style.getPropertyValue('--moment-height')).toBe('140px');
  });

  it('is 150 px tall unless the place says otherwise', () => {
    const { container } = render(<DustyMoment pose="resting" />);
    const moment = container.firstElementChild as HTMLElement;
    expect(moment.style.getPropertyValue('--moment-height')).toBe('150px');
  });
});
