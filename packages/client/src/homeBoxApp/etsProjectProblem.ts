/** Only these reasons may leave the reader. A file name, XML fragment or decoder message may be private. */
export type EtsProjectProblem =
  | 'not_project'
  | 'protected'
  | 'unsupported'
  | 'too_big'
  | 'invalid'
  | 'unreadable'
  | 'no_candidates';

export class EtsProjectError extends Error {
  constructor(readonly problem: EtsProjectProblem) {
    super(problem);
  }
}

export function rejectEts(problem: EtsProjectProblem = 'invalid'): never {
  throw new EtsProjectError(problem);
}
