/** T3 Code's answer to a tool call as JSON, kept apart from the connection's code (`t3code.ts`) to keep that file small. */
import { ReadProblem } from '../read';

/** The answer's JSON: its structured part, else its text read as JSON; a `ReadProblem` when it is neither. */
export function t3AnswerBody(res: { structured?: unknown; text: string; truncated?: boolean }): unknown {
  if (res.structured) return res.structured;
  try {
    return JSON.parse(res.text);
  } catch {
    throw new ReadProblem(
      res.truncated
        ? 'T3 Code answered with more than Whombat reads.'
        : 'T3 Code answered with something Whombat can’t read.',
    );
  }
}
