import { expect, it } from 'vitest';
import { reviewEvidence, reviewsPassed, withoutReviewEvidence } from './review-evidence';

it('keeps verdicts tied to a single revision and hides them from chat', () => {
  const sha = '1'.repeat(40);
  const answer = `Done.\nWhombat reviews: ${JSON.stringify({ revision: sha, verdicts: { a: 'pass', b: 'fail' } })}`;
  const proof = reviewEvidence(answer);
  expect(reviewsPassed(['a'], proof, sha)).toBe(true);
  expect(reviewsPassed(['a', 'b'], proof, sha)).toBe(false);
  expect(reviewsPassed(['other'], proof, sha)).toBe(false);
  expect(reviewsPassed(['a'], proof, '2'.repeat(40))).toBe(false);
  expect(reviewsPassed(['a'], reviewEvidence(`${answer}\n${answer}`), sha)).toBe(false);
  expect(withoutReviewEvidence(answer)).toBe('Done.');
});
