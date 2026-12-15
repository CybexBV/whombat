/**
 * What a command line does to the code, part by part, for the proof that a thread is finished (`settle-proof.ts`). The
 * desk's reader (`software-doing.ts`) names what a thread is doing; this one has to be sure: a part counts as reading only
 * when nothing in it can write a file of the code, so a redirect into a file, a substitution that runs more than a read,
 * or a program it can't tell all count as a change.
 */
import { commandParts, gitCommandOf } from '../desk/widgets/software-doing';
import { SCRATCH } from '../t3code/progress';

/** What one program of a command line does to the code. */
export type ShellRole =
  /** Nothing, or it only reads. */
  | 'quiet'
  /** Runs the code (a test, a build) without changing it. */
  | 'runs'
  /** Pushes the branch. */
  | 'push'
  /** Lands the branch: `land` merges it into the default branch and pushes it. */
  | 'land'
  /** Merges its pull request. */
  | 'merge'
  /** Other shipping: opens a pull request, makes a release. */
  | 'ship'
  /** May change the code: an edit, a commit, a file written, a formatter, or a program it can't tell. */
  | 'other';

/** One program of a command line, as the shell runs it. */
interface ShellPart {
  /**
   * Its words without its redirects: quoted text as `Q` (as it is when it is a plain word or path, `"$TMPDIR/a.log"`),
   * substitutions as `S`.
   */
  words: string;
  /** The files its output is redirected into. */
  targets: string[];
  /** The command lines its substitutions run (`$(…)`, backticks, `<(…)`, `>(…)`). */
  inner: string[];
}

/** A command's lines without the bodies of its heredocs: what they hold is text given to a program, not commands. */
function withoutHeredocs(command: string): string {
  const kept: string[] = [];
  let until: string | null = null;
  for (const line of command.split('\n')) {
    if (until !== null) {
      if (line.trim() === until) until = null;
      continue;
    }
    kept.push(line);
    until = /(?<!<)<<(?!<)-?\s*(['"]?)([A-Za-z_]\w*)\1/.exec(line)?.[2] ?? null;
  }
  return kept.join('\n');
}

/** Quoted text that is one plain word or path, kept as it is: `"$TMPDIR/a.log"`, `"$f"`. */
const PLAIN = /^[\w$./{}:@%+,=-]+$/;

/** Where a quoted string that opens at `from` ends (after its closing quote). */
function quoteEnd(s: string, from: number): number {
  const q = s[from];
  for (let i = from + 1; i < s.length; i++) {
    if (q === '"' && s[i] === '\\') i++;
    else if (s[i] === q) return i + 1;
  }
  return s.length;
}

/** The command line a substitution runs, from `from` (after its opening parenthesis), and where it ends. */
function substitution(s: string, from: number): { inner: string; end: number } {
  let depth = 1;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (c === "'" || c === '"') i = quoteEnd(s, i) - 1;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return { inner: s.slice(from, i), end: i + 1 };
  }
  return { inner: s.slice(from), end: s.length };
}

/** The substitutions inside a double-quoted string that opens at `from`: they run as in the open. */
function quotedSubstitutions(s: string, from: number, end: number): string[] {
  const inner: string[] = [];
  for (let i = from + 1; i < end - 1; i++) {
    if (s[i] === '\\') i++;
    else if (s[i] === '$' && s[i + 1] === '(') {
      const sub = substitution(s, i + 2);
      inner.push(sub.inner);
      i = sub.end - 1;
    } else if (s[i] === '`') {
      const close = s.indexOf('`', i + 1);
      const stop = close < 0 || close > end ? end - 1 : close;
      inner.push(s.slice(i + 1, stop));
      i = stop;
    }
  }
  return inner;
}

/** The word that starts at `from` (a redirect's file), without its quotes, and where it ends. */
function wordAt(s: string, from: number): { word: string; end: number } {
  let word = '';
  let i = from;
  while (i < s.length && !/[\s;&|<>()]/.test(s[i] ?? '')) {
    const c = s[i];
    if (c === "'" || c === '"') {
      const end = quoteEnd(s, i);
      word += s.slice(i + 1, end - 1);
      i = end;
    } else if (c === '\\') {
      word += s[i + 1] ?? '';
      i += 2;
    } else {
      word += c;
      i++;
    }
  }
  return { word, end: i };
}

/**
 * A command line split where the shell runs one program after another (`&&`, `||`, `;`, `|`, `&`, a new line, a
 * subshell's parentheses), outside quotes and substitutions.
 */
function shellParts(command: string): ShellPart[] {
  const s = withoutHeredocs(command);
  const parts: ShellPart[] = [];
  let part: ShellPart = { words: '', targets: [], inner: [] };
  const end = () => {
    if (part.words.trim() || part.targets.length || part.inner.length)
      parts.push({ ...part, words: part.words.trim() });
    part = { words: '', targets: [], inner: [] };
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i] as string;
    const next = s[i + 1];
    if (c === '\\') {
      part.words += s.slice(i, i + 2);
      i += 2;
    } else if (c === "'" || c === '"') {
      const close = quoteEnd(s, i);
      if (c === '"') part.inner.push(...quotedSubstitutions(s, i, close));
      const text = s.slice(i + 1, close - 1);
      part.words += PLAIN.test(text) ? text : 'Q';
      i = close;
    } else if ((c === '$' || c === '<' || c === '>') && next === '(') {
      const sub = substitution(s, i + 2);
      part.inner.push(sub.inner);
      part.words += 'S';
      i = sub.end;
    } else if (c === '`') {
      const close = s.indexOf('`', i + 1);
      const stop = close < 0 ? s.length : close;
      part.inner.push(s.slice(i + 1, stop));
      part.words += 'S';
      i = stop + 1;
    } else if (c === '>' || (c === '&' && next === '>')) {
      // A redirect: into a file, unless it copies another stream (`2>&1`, `>&2`). The stream's number isn't a word.
      part.words = part.words.replace(/(^|\s)\d+$/, '$1');
      let j = i + (c === '&' ? 2 : 1);
      if (s[j] === '>') j++;
      if (s[j] === '|') j++;
      const copy = c === '>' ? /^&(?:\d+|-)(?![^\s;&|<>()])/.exec(s.slice(j)) : null;
      if (copy) {
        i = j + copy[0].length;
        continue;
      }
      if (c === '>' && s[j] === '&') j++;
      while (s[j] === ' ' || s[j] === '\t') j++;
      const target = wordAt(s, j);
      part.targets.push(target.word);
      part.words += ' ';
      i = target.end;
    } else if ((c === '&' && next === '&') || (c === '|' && next === '|')) {
      end();
      i += 2;
    } else if (c === ';' || c === '|' || c === '&' || c === '\n' || c === '(' || c === ')') {
      end();
      i++;
    } else {
      part.words += c;
      i++;
    }
  }
  end();
  return parts;
}

const RANK: Record<ShellRole, number> = { quiet: 0, runs: 1, ship: 2, merge: 3, push: 4, land: 5, other: 6 };

/** A formatter, or a linter told to fix what it finds, changes the code. */
const FIXES = /^(?:--write|--fix|--apply|--unsafe|format|fmt|format:.*)$/;

/** One program's role, as the desk's reader names it. */
function programRole(
  words: readonly string[],
  kind: ReturnType<typeof commandParts>[number]['kind'],
): ShellRole {
  if (!kind || kind.doing === 'reading') return 'quiet';
  if (kind.doing === 'shipping') {
    if (kind.what === 'join') return 'land';
    if (kind.what === 'push') return 'push';
    return kind.what === 'pullRequest' && /\bgh pr merge\b/.test(words.join(' ')) ? 'merge' : 'ship';
  }
  if (kind.doing === 'testing' || kind.doing === 'building')
    return words.some((w) => FIXES.test(w)) ? 'other' : 'runs';
  return 'other';
}

/** Words that only shape the shell's flow around a program, before it (`{`, `!`, `if`, `then`) or on their own (`fi`). */
const LEADING = new Set(['{', '!', 'if', 'then', 'else', 'elif', 'do', 'while', 'until']);
const ALONE = new Set(['}', 'fi', 'done', 'esac']);
/** `sed` or `perl` editing a file in place, wherever its flag is. */
const IN_PLACE = /(?:^|\s)(?:\S*\/)?(?:g?sed|perl)\s(?:\S+\s)*?(?:-[a-zA-Z]*i|--in-place)/;

/** What one part of a command line does to the code. */
function partRole(p: ShellPart): ShellRole | null {
  // Output written into a file other than a scratch one, or a substitution that does more than read, changes the code.
  if (p.targets.some((t) => !SCRATCH.test(t))) return 'other';
  if (p.inner.some((inner) => commandRoles(inner).some((r) => r !== 'quiet'))) return 'other';
  const words = p.words.split(/\s+/).filter((w) => w && !ALONE.has(w));
  while (words[0] !== undefined && LEADING.has(words[0])) words.shift();
  if (!words.length) return p.targets.length || p.inner.length ? 'quiet' : null;
  const line = words.join(' ');
  if (IN_PLACE.test(line)) return 'other';
  // A loop's or a case's head only lists or matches (what its substitutions run is read above).
  if (words[0] === 'for' || words[0] === 'case' || words[0] === 'select') return 'quiet';
  // A program named by a variable can't be told.
  if (words.find((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w))?.startsWith('$')) return 'other';
  // `tee` writes the files it names: only scratch ones keep it quiet.
  if (words[0] === 'tee')
    return words.slice(1).every((w) => w.startsWith('-') || SCRATCH.test(w)) ? 'quiet' : 'other';
  // Readers that can also change files: `find` deleting or running something, git pulling or cleaning.
  if (
    words.some((w) => /(?:^|\/)find$/.test(w)) &&
    words.some((w) => /^-(?:delete|exec|execdir|ok|okdir)$/.test(w))
  )
    return 'other';
  const git = words.findIndex((w) => /(?:^|\/)git$/.test(w));
  if (git >= 0 && /^(?:pull|clean)$/.test(gitCommandOf(words.slice(git + 1)))) return 'other';
  let role: ShellRole = 'quiet';
  for (const part of commandParts(line)) {
    const r = programRole(part.words, part.kind);
    if (RANK[r] > RANK[role]) role = r;
  }
  return role;
}

/** What each part of a command line does to the code, in the order they run. */
export function commandRoles(command: string): ShellRole[] {
  return shellParts(command)
    .map(partRole)
    .filter((r) => r !== null);
}
