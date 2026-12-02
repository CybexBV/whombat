/**
 * Keeps every turn event within the limits the runner checks each line against. The runner refuses a line it can't
 * accept and ends the whole turn as a protocol error, so a large file write, a command's large details or a long
 * reply would cost the person their answer. The tools keep what the model sees; this only trims what the runner is
 * told. An event that already fits goes out unchanged.
 */
import {
  DIGGER_ID_MAX,
  DIGGER_MESSAGE_MAX,
  DIGGER_PATH_MAX,
  DIGGER_PATHS_MAX,
  DIGGER_PROMPT_MAX,
  DIGGER_REASON_MAX,
  DIGGER_STRUCTURED_MAX,
  DIGGER_TARGET_MAX,
  DIGGER_TEXT_DELTA_MAX,
  DIGGER_TOOL_INPUT_MAX,
  DIGGER_TOOL_NAME_MAX,
  DIGGER_TOOL_OUTPUT_MAX,
  DiggerTurnEvent,
} from '@whombat/core';

const STRUCTURED_KEYS_MAX = 128;
const STRUCTURED_KEY_MAX = 200;
const ERROR_CODE_MAX = 120;
const TIMING_PHASE_MAX = 64;
const CUT_MARK = '… [cut]';
const MAX_DEPTH = 32;

/** Ever smaller string and list lengths, tried in turn until a value fits. */
const SHRINK_STEPS: readonly (readonly [stringMax: number, listMax: number])[] = [
  [16_384, 1_000],
  [2_048, 200],
  [256, 50],
  [64, 10],
];

function jsonBytes(value: unknown): number {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? 0 : Buffer.byteLength(json, 'utf8');
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** Cuts a string to at most `max` UTF-16 units without splitting a surrogate pair. */
function cutString(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = Math.max(0, max);
  const last = text.charCodeAt(end - 1);
  if (end > 0 && last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

function cutWithMark(text: string, max: number): string {
  return text.length > max ? `${cutString(text, max)}${CUT_MARK}` : text;
}

/** A copy with long strings and long lists shortened. The top level keeps all its keys, so small fields survive. */
function shrink(value: unknown, stringMax: number, listMax: number, depth = 0): unknown {
  if (typeof value === 'string') return cutWithMark(value, stringMax);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return null;
  if (Array.isArray(value))
    return value.slice(0, listMax).map((v) => shrink(v, stringMax, listMax, depth + 1));
  const entries = Object.entries(value as Record<string, unknown>);
  const kept = depth === 0 ? entries : entries.slice(0, listMax);
  return Object.fromEntries(kept.map(([k, v]) => [k, shrink(v, stringMax, listMax, depth + 1)]));
}

/** Only the top level's numbers, booleans and short strings: the last resort when nothing larger fits. */
function scalarsOf(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'number' || typeof v === 'boolean' || v === null) out[k] = v;
    else if (typeof v === 'string') out[k] = cutWithMark(v, 64);
  }
  return out;
}

function fitJson(value: unknown, maxBytes: number): unknown {
  if (jsonBytes(value) <= maxBytes) return value;
  for (const [stringMax, listMax] of SHRINK_STEPS) {
    const shrunk = shrink(value, stringMax, listMax);
    if (jsonBytes(shrunk) <= maxBytes) return shrunk;
  }
  const scalars = scalarsOf(value);
  return jsonBytes(scalars) <= maxBytes ? scalars : {};
}

function fitStructured(structured: Record<string, unknown>): Record<string, unknown> {
  const entries = Object.entries(structured)
    .filter(([k]) => k.length >= 1 && k.length <= STRUCTURED_KEY_MAX)
    .slice(0, STRUCTURED_KEYS_MAX);
  return fitJson(Object.fromEntries(entries), DIGGER_STRUCTURED_MAX) as Record<string, unknown>;
}

function fitName(name: string): string {
  return cutString(name, DIGGER_TOOL_NAME_MAX) || 'unknown';
}

function fitIds<T extends { id?: string; parentId?: string }>(event: T): T {
  const out = { ...event };
  if (out.id !== undefined) out.id = cutString(out.id, DIGGER_ID_MAX) || undefined;
  if (out.parentId !== undefined) out.parentId = cutString(out.parentId, DIGGER_ID_MAX) || undefined;
  if (out.id === undefined) delete out.id;
  if (out.parentId === undefined) delete out.parentId;
  return out;
}

/** Splits a long piece of reply text into pieces the runner accepts, keeping every character. */
function splitText(text: string): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > DIGGER_TEXT_DELTA_MAX) {
    const piece = cutString(rest, DIGGER_TEXT_DELTA_MAX);
    parts.push(piece);
    rest = rest.slice(piece.length);
  }
  parts.push(rest);
  return parts;
}

function trim(event: DiggerTurnEvent): DiggerTurnEvent[] {
  switch (event.type) {
    case 'text_delta':
      return splitText(event.text).map((text) => ({ type: 'text_delta', text }));
    case 'tool_call': {
      const paths = event.paths
        ?.filter((p) => typeof p === 'string' && p.length >= 1 && p.length <= DIGGER_PATH_MAX)
        .slice(0, DIGGER_PATHS_MAX);
      const { paths: _drop, ...rest } = fitIds(event);
      return [
        {
          ...rest,
          name: fitName(event.name),
          input: fitJson(event.input, DIGGER_TOOL_INPUT_MAX),
          ...(paths?.length ? { paths } : {}),
        },
      ];
    }
    case 'tool_result': {
      const outcome = event.outcome;
      if (!outcome) return [{ ...fitIds(event), name: fitName(event.name) }];
      const { output, structured, exitCode, ...restOutcome } = outcome;
      const fittedExit =
        typeof exitCode === 'number' && Number.isInteger(exitCode) && exitCode >= -1000 && exitCode <= 1000
          ? exitCode
          : undefined;
      return [
        {
          ...fitIds(event),
          name: fitName(event.name),
          outcome: {
            ...restOutcome,
            ...(fittedExit !== undefined ? { exitCode: fittedExit } : {}),
            // The runner keeps the end of a tool's output, so the end is what stays.
            ...(output !== undefined
              ? {
                  output:
                    output.length > DIGGER_TOOL_OUTPUT_MAX ? output.slice(-DIGGER_TOOL_OUTPUT_MAX) : output,
                }
              : {}),
            ...(structured ? { structured: fitStructured(structured) } : {}),
          },
        },
      ];
    }
    case 'permission':
      return [
        {
          ...fitIds(event),
          tool: fitName(event.tool),
          ...(event.reason !== undefined ? { reason: cutString(event.reason, DIGGER_REASON_MAX) } : {}),
          ...(event.target !== undefined ? { target: cutString(event.target, DIGGER_TARGET_MAX) } : {}),
        },
      ];
    case 'final':
      return [{ ...event, text: cutString(event.text, DIGGER_PROMPT_MAX) }];
    case 'error': {
      const code = event.code !== undefined ? cutString(event.code, ERROR_CODE_MAX) : undefined;
      const { code: _drop, ...rest } = event;
      return [
        {
          ...rest,
          message: cutString(event.message, DIGGER_MESSAGE_MAX) || 'error',
          ...(code ? { code } : {}),
        },
      ];
    }
    case 'timing':
      return [{ ...event, phase: cutString(event.phase, TIMING_PHASE_MAX) || 'unknown' }];
    default:
      return [event];
  }
}

const accepted = (event: DiggerTurnEvent): boolean => DiggerTurnEvent.safeParse(event).success;

/**
 * What still says what matters when a trimmed event doesn't fit for another reason (a figure out of range, say): the
 * answer, the call or its outcome, the error. A reading or a timing is left out rather than end the turn.
 */
function essentials(event: DiggerTurnEvent): DiggerTurnEvent | null {
  switch (event.type) {
    case 'final':
      return { type: 'final', text: cutString(event.text, DIGGER_PROMPT_MAX) };
    case 'tool_call':
      return {
        ...fitIds({ id: event.id, parentId: event.parentId }),
        type: 'tool_call',
        name: fitName(event.name),
        input: {},
      };
    case 'tool_result':
      return {
        ...fitIds({ id: event.id, parentId: event.parentId }),
        type: 'tool_result',
        name: fitName(event.name),
        ok: event.ok,
        // Whatever else goes, the mark that the books are in view stays: the runner keeps the turn's activity bare by it.
        ...(event.outcome?.financeTurn === true ? { outcome: { financeTurn: true as const } } : {}),
      };
    case 'error':
      return {
        type: 'error',
        message: cutString(event.message, DIGGER_MESSAGE_MAX) || 'error',
        retryable: event.retryable === true,
      };
    default:
      return null;
  }
}

/**
 * The event as the runner will accept it: unchanged when it already fits, otherwise trimmed (or, for a long piece
 * of reply text, split), and checked again. `trimmed` says whether anything changed, for the engine's log.
 */
export function fitTurnEvent(event: DiggerTurnEvent): { events: DiggerTurnEvent[]; trimmed: boolean } {
  if (accepted(event)) return { events: [event], trimmed: false };
  const events: DiggerTurnEvent[] = [];
  for (const piece of trim(event)) {
    if (accepted(piece)) {
      events.push(piece);
      continue;
    }
    const kept = essentials(piece);
    if (kept && accepted(kept)) events.push(kept);
  }
  return { events, trimmed: true };
}
