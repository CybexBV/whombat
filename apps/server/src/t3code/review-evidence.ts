import { z } from 'zod';

const Evidence = z.object({
  revision: z.string().regex(/^[a-f0-9]{40}$/i),
  verdicts: z.record(z.string(), z.enum(['pass', 'fail', 'missing'])),
});
export type ReviewEvidence = z.infer<typeof Evidence>;

const LINE = /^[ \t]*Whombat reviews:[ \t]*(.*)$/gm;

export function reviewEvidence(answer: string | null): ReviewEvidence | null {
  const lines = answer ? [...answer.matchAll(LINE)] : [];
  const json = lines.length === 1 ? lines[0]?.[1] : null;
  if (!json) return null;
  try {
    return Evidence.safeParse(JSON.parse(json)).data ?? null;
  } catch {
    return null;
  }
}

export function withoutReviewEvidence(answer: string | null): string | null {
  return answer?.replace(LINE, '').trim() || null;
}

export function reviewsPassed(
  required: readonly string[],
  proof: ReviewEvidence | null | undefined,
  revision?: string,
): boolean {
  return (
    required.length === 0 ||
    (!!proof &&
      (!revision || proof.revision === revision) &&
      required.every((id) => proof.verdicts[id] === 'pass'))
  );
}

export function evidenceLine(required: string[]): string {
  const example = JSON.stringify({
    revision: '<full commit SHA>',
    verdicts: Object.fromEntries(required.map((id) => [id, 'pass'])),
  });
  return `Before the last line of your final answer include one plain line with the full reviewed commit and each required reviewer’s actual verdict (pass, fail or missing). Use exactly these keys. Begin the line as shown.\nWhombat reviews: ${example}`;
}
