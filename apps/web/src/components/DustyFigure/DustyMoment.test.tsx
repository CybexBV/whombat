import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DustyMoment } from './DustyMoment';

describe('DustyMoment', () => {
  it('stands Dusty in the pose asked for, decorative, at the height asked for, 150 px unless the place says otherwise', () => {
    const { container } = render(<DustyMoment pose="crate" size={140} />);
    const figure = container.querySelector('[data-dusty-figure]') as HTMLElement;
    expect(figure.dataset.dustyFigure).toBe('crate');
    expect(figure.getAttribute('aria-hidden')).toBe('true');
    const moment = figure.parentElement as HTMLElement;
    expect(moment.style.getPropertyValue('--moment-height')).toBe('140px');

    const plain = render(<DustyMoment pose="resting" />).container.firstElementChild as HTMLElement;
    expect(plain.style.getPropertyValue('--moment-height')).toBe('150px');
  });
});
