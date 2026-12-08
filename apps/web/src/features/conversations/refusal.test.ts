import { ApiError, OutcomeUnknownError } from '@whombat/client';
import { describe, expect, it } from 'vitest';
import { liveT } from '../../i18n/live';
import { refusalText } from './refusal';

const err = (status: number, message = '') => new ApiError(status, 'unknown', message, {}, 'x.y');

describe('refusalText', () => {
  it('uses the general words without a screen’s own', () => {
    expect(refusalText(err(404), 'fb')).toBe(liveT('actionText.notOnThisWhombat'));
    expect(refusalText(err(403, 'Server says no.'), 'fb')).toBe('Server says no.');
    expect(refusalText(err(500), 'fb')).toBe('fb');
    expect(refusalText(new Error('x'), 'fb')).toBe('fb');
    expect(refusalText(new OutcomeUnknownError('x.y', 'req_1'), 'fb')).toBe('fb');
  });

  it('takes a screen’s own words for the refusals it names', () => {
    const words = { outcomeUnknown: 'maybe', notFound: 'gone', forbidden: 'not you' };
    expect(refusalText(new OutcomeUnknownError('x.y', 'req_1'), 'fb', words)).toBe('maybe');
    expect(refusalText(err(501), 'fb', words)).toBe('gone');
    expect(refusalText(err(403, 'Server says no.'), 'fb', words)).toBe('not you');
    expect(refusalText(err(409, 'Busy.'), 'fb', words)).toBe('Busy.');
  });

  it('lets the server’s words through for a missing thing when asked', () => {
    expect(refusalText(err(404, 'No such canvas.'), 'fb', { notFound: false })).toBe('No such canvas.');
  });
});
