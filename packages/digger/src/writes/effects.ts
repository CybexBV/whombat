/**
 * What a recorded tool call could have changed, so a retry after a crash refuses only when something outside the
 * sandbox may have happened:
 *
 * - `none`: a `Bash` command that only reads (every command in it is on a short read-only list, with no output
 *   redirection, no command substitution and nothing unknown). It is not a write at all.
 * - `local_file`: `Write` or `Edit` on the person's workspace. The resumed turn can look at the file and decide.
 * - `outside`: everything else (Whombat's write tools, browser actions, Vault, `execute_code`, any other command).
 *
 * The shell check is deliberately conservative: anything it does not fully understand counts as a write.
 */

export type WriteEffect = 'none' | 'local_file' | 'outside';

/** Built-in tools that edit one file in the person's workspace. */
const LOCAL_FILE_TOOLS: ReadonlySet<string> = new Set(['Write', 'Edit']);

/** Commands that only read, whatever their arguments (those with a writing option are checked below). */
const READ_ONLY_COMMANDS: ReadonlySet<string> = new Set([
  'basename',
  'cat',
  'cd',
  'cut',
  'date',
  'df',
  'dirname',
  'du',
  'echo',
  'find',
  'git',
  'grep',
  'head',
  'ls',
  'ps',
  'pwd',
  'realpath',
  'rg',
  'sort',
  'stat',
  'tail',
  'tr',
  'true',
  'uname',
  'wc',
  'which',
  'whoami',
]);

/** `git` subcommands that only read. */
const GIT_READ_ONLY: ReadonlySet<string> = new Set(['status', 'log', 'diff', 'show']);

/** `find` actions that run commands or write files. */
const FIND_WRITING: ReadonlySet<string> = new Set([
  '-exec',
  '-execdir',
  '-ok',
  '-okdir',
  '-delete',
  '-fprint',
  '-fprint0',
  '-fprintf',
  '-fls',
]);

type ShellToken = { kind: 'word'; text: string } | { kind: 'op'; text: string };

/** Output redirections that change nothing: to `/dev/null` or onto another output stream. */
function harmlessRedirect(op: string, target: string): boolean {
  if (op === '>&') return target === '1' || target === '2';
  return target === '/dev/null';
}

/**
 * Splits a command line into words and the operators between commands. Returns null for anything this small reader
 * does not understand or that could run or write something: command substitution, subshells, braces, background jobs,
 * here-documents, input redirection, comments and any output redirection other than to `/dev/null`.
 */
function tokenizeShell(command: string): ShellToken[] | null {
  const tokens: ShellToken[] = [];
  let word = '';
  let inWord = false;
  const endWord = () => {
    if (inWord) tokens.push({ kind: 'word', text: word });
    word = '';
    inWord = false;
  };

  let i = 0;
  while (i < command.length) {
    const c = command[i] as string;
    const next = command[i + 1];
    if (c === "'") {
      const close = command.indexOf("'", i + 1);
      if (close === -1) return null;
      word += command.slice(i + 1, close);
      inWord = true;
      i = close + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let text = '';
      while (j < command.length && command[j] !== '"') {
        const d = command[j] as string;
        if (d === '`' || (d === '$' && command[j + 1] === '(')) return null;
        if (d === '\\' && j + 1 < command.length) {
          text += command[j + 1];
          j += 2;
          continue;
        }
        text += d;
        j += 1;
      }
      if (j >= command.length) return null;
      word += text;
      inWord = true;
      i = j + 1;
      continue;
    }
    if (c === '\\') {
      if (next === undefined) return null;
      if (next !== '\n') {
        word += next;
        inWord = true;
      }
      i += 2;
      continue;
    }
    if (c === '`' || c === '(' || c === ')' || c === '{' || c === '}' || c === '<') return null;
    if (c === '$' && next === '(') return null;
    if (c === '#' && !inWord) return null;
    if (c === ' ' || c === '\t') {
      endWord();
      i += 1;
      continue;
    }
    if (c === '\n' || c === ';') {
      endWord();
      tokens.push({ kind: 'op', text: ';' });
      i += 1;
      continue;
    }
    if (c === '|') {
      endWord();
      if (next === '&') return null;
      tokens.push({ kind: 'op', text: next === '|' ? '||' : '|' });
      i += next === '|' ? 2 : 1;
      continue;
    }
    if (c === '&' && next === '&') {
      endWord();
      tokens.push({ kind: 'op', text: '&&' });
      i += 2;
      continue;
    }
    if (c === '>' || (c === '&' && next === '>')) {
      // A file-descriptor number right before `>` belongs to the redirection, not to the command.
      if (inWord && /^\d+$/.test(word)) {
        word = '';
        inWord = false;
      } else {
        endWord();
      }
      let j = c === '&' ? i + 2 : i + 1;
      let op = '>';
      if (command[j] === '>') {
        op = '>>';
        j += 1;
      } else if (c === '>' && command[j] === '&') {
        op = '>&';
        j += 1;
      }
      while (command[j] === ' ' || command[j] === '\t') j += 1;
      let target = '';
      while (j < command.length && !/[\s;|&<>()]/.test(command[j] as string)) {
        target += command[j];
        j += 1;
      }
      if (!harmlessRedirect(op, target)) return null;
      i = j;
      continue;
    }
    if (c === '&') return null;
    word += c;
    inWord = true;
    i += 1;
  }
  endWord();
  return tokens;
}

/**
 * The name of a long option (`--name` or `--name=value`), or undefined for anything else, `--` included. GNU tools and
 * git accept any unambiguous start of a long option name, so a writing option has to be caught by its abbreviations
 * too: `sort --out=x` is `sort --output=x`.
 */
function longOptionName(arg: string): string | undefined {
  if (!arg.startsWith('--') || arg.length === 2) return undefined;
  return arg.slice(2).split('=', 1)[0];
}

/** Whether a long option name is `full` or an abbreviation of it at least `minLength` letters long. */
function abbreviates(name: string | undefined, full: string, minLength: number): boolean {
  return name !== undefined && name.length >= minLength && full.startsWith(name);
}

/** A cluster of short options such as `-n` or `-mo` (one dash, not a lone `-`). */
function isShortCluster(arg: string): boolean {
  return arg.length > 1 && arg.startsWith('-') && !arg.startsWith('--');
}

function gitOnlyReads(args: readonly string[]): boolean {
  let i = 0;
  while (i < args.length) {
    const arg = args[i] as string;
    if (arg === '--no-pager') {
      i += 1;
      continue;
    }
    if (arg === '-C') {
      i += 2;
      continue;
    }
    break;
  }
  const sub = args[i];
  if (!sub || !GIT_READ_ONLY.has(sub)) return false;
  // `--output` writes the diff to a file; an external diff tool, a text converter or a `-c` setting can run a program.
  return !args.slice(i + 1).some((arg) => {
    if (arg === '-c') return true;
    const name = longOptionName(arg);
    return (
      name !== undefined &&
      (name.startsWith('output') ||
        abbreviates(name, 'output', 1) ||
        abbreviates(name, 'ext-diff', 3) ||
        abbreviates(name, 'textconv', 3))
    );
  });
}

/** `sort` writes with `-o FILE` (also inside a cluster such as `-mo`) and runs a program with `--compress-program`. */
function sortOnlyReads(args: readonly string[]): boolean {
  return !args.some((arg) => {
    if (isShortCluster(arg)) return arg.includes('o');
    const name = longOptionName(arg);
    return abbreviates(name, 'output', 1) || abbreviates(name, 'compress-program', 1);
  });
}

/** Long options of `date` that only read, and whether each takes a value. */
const DATE_LONG_OPTIONS: ReadonlyMap<string, 'flag' | 'value' | 'optional'> = new Map([
  ['utc', 'flag'],
  ['universal', 'flag'],
  ['debug', 'flag'],
  ['rfc-email', 'flag'],
  ['rfc-3339', 'optional'],
  ['iso-8601', 'optional'],
  ['date', 'value'],
  ['reference', 'value'],
  ['file', 'value'],
]);

/**
 * `date` sets the clock with `-s`, `--set` or a bare `MMDDhhmm…` operand, so only a known list of reading forms passes:
 * a `+FORMAT`, `-u`, `-R`, `-I…`, `-d`/`-r`/`-f` with their value and the matching long options, spelled in full.
 */
function dateOnlyReads(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (arg.startsWith('+')) continue;
    if (arg.startsWith('--')) {
      const [name, ...rest] = arg.slice(2).split('=');
      const kind = DATE_LONG_OPTIONS.get(name ?? '');
      if (!kind) return false;
      const hasValue = rest.length > 0;
      if (kind === 'flag' && hasValue) return false;
      if (kind === 'value' && !hasValue) i += 1;
      continue;
    }
    if (!isShortCluster(arg)) return false;
    for (let j = 1; j < arg.length; j += 1) {
      const flag = arg[j];
      if (flag === 'u' || flag === 'R') continue;
      // `-I` takes an optional precision attached to it, which is the rest of the cluster.
      if (flag === 'I') break;
      if (flag === 'd' || flag === 'r' || flag === 'f') {
        // The rest of the cluster is the value; a bare flag takes the next argument.
        if (j === arg.length - 1) i += 1;
        break;
      }
      return false;
    }
  }
  return true;
}

/** `rg --pre COMMAND` runs a program on every file it searches. */
function rgOnlyReads(args: readonly string[]): boolean {
  return !args.some((arg) => {
    const name = longOptionName(arg);
    return name !== undefined && (abbreviates(name, 'pre', 1) || name.startsWith('pre-'));
  });
}

/** Whether one simple command (its name and arguments) only reads. */
function commandOnlyReads(words: readonly string[]): boolean {
  const [name, ...args] = words;
  if (!name || !READ_ONLY_COMMANDS.has(name)) return false;
  switch (name) {
    case 'git':
      return gitOnlyReads(args);
    case 'find':
      return !args.some((arg) => FIND_WRITING.has(arg));
    case 'date':
      return dateOnlyReads(args);
    case 'sort':
      return sortOnlyReads(args);
    case 'rg':
      return rgOnlyReads(args);
    default:
      return true;
  }
}

/** True only when every command in a shell line is known to read without changing anything. */
export function isReadOnlyShellCommand(command: string): boolean {
  if (typeof command !== 'string' || !command.trim()) return false;
  const tokens = tokenizeShell(command);
  if (!tokens) return false;
  let words: string[] = [];
  let sawCommand = false;
  const flush = (): boolean => {
    if (words.length === 0) return true;
    sawCommand = true;
    const ok = commandOnlyReads(words);
    words = [];
    return ok;
  };
  for (const token of tokens) {
    if (token.kind === 'word') {
      words.push(token.text);
      continue;
    }
    if (!flush()) return false;
  }
  if (!flush()) return false;
  return sawCommand;
}

/** What a tool call could have changed; see the module comment. */
export function writeEffectOf(tool: string, input: unknown): WriteEffect {
  if (tool === 'Bash') {
    const command =
      typeof input === 'object' && input !== null && !Array.isArray(input)
        ? (input as Record<string, unknown>).command
        : undefined;
    return typeof command === 'string' && isReadOnlyShellCommand(command) ? 'none' : 'outside';
  }
  if (LOCAL_FILE_TOOLS.has(tool)) return 'local_file';
  return 'outside';
}

/** The file a `Write` or `Edit` call names, when it names one. */
export function editedFileOf(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
  const obj = input as Record<string, unknown>;
  const path =
    typeof obj.file_path === 'string' ? obj.file_path : typeof obj.path === 'string' ? obj.path : '';
  return path.trim() || undefined;
}
