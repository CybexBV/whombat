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

/**
 * Commands that only read, whatever their arguments: none of their options runs a program or writes a file.
 *
 * `git` is not here on purpose: a repository's own config can make `git diff`, `git log -p`, `git status` and the
 * other reading commands run a program (a text converter, an external diff, a file monitor), and no check of the
 * command line can see that.
 */
const READ_ONLY_COMMANDS: ReadonlySet<string> = new Set([
  'basename',
  'cat',
  'cd',
  'cut',
  'df',
  'dirname',
  'du',
  'echo',
  'free',
  'grep',
  'head',
  'id',
  'ls',
  'ps',
  'pwd',
  'realpath',
  'sleep',
  'stat',
  'tail',
  'tr',
  'true',
  'uname',
  'uptime',
  'wc',
  'which',
  'whoami',
]);

/**
 * A word of the command line as the shell will see it once quotes are removed. `expands` is set when the shell may
 * still change it: a `$` outside single quotes, or `*`, `?` or `[` outside any quotes.
 */
interface ShellWord {
  kind: 'word';
  text: string;
  expands: boolean;
}

type ShellToken = ShellWord | { kind: 'op'; text: string };

/** Characters a backslash escapes inside double quotes; before any other character the backslash stays. */
const DOUBLE_QUOTE_ESCAPES = new Set(['$', '`', '"', '\\']);

/**
 * A `${…}` holding only a variable name or a positional number, which bash fills in without evaluating anything. Any
 * other form may run code as it expands: `${X@P}` runs a `$(…)` held in `X`, and substring offsets, array subscripts
 * and indirection read a variable as arithmetic, whose array subscripts can hold a `$(…)` too.
 */
const PLAIN_BRACED_PARAMETER = /\$\{(?:[A-Za-z_][A-Za-z0-9_]*|\d+)\}/y;

/** The plain `${NAME}` starting at `index`, or null when the braces hold anything else (or never close). */
function plainBracedParameterAt(command: string, index: number): string | null {
  PLAIN_BRACED_PARAMETER.lastIndex = index;
  return PLAIN_BRACED_PARAMETER.exec(command)?.[0] ?? null;
}

/** Output redirections that change nothing: to `/dev/null` or onto another output stream. */
function harmlessRedirect(op: string, target: string): boolean {
  if (op === '>&') return target === '1' || target === '2';
  return target === '/dev/null';
}

/**
 * Splits a command line into words and the operators between commands. Returns null for anything this small reader
 * does not understand or that could run or write something: command substitution, arithmetic, subshells, braces and
 * any `${…}` but a plain variable, background jobs, here-documents, input redirection, comments and any output
 * redirection other than to `/dev/null`.
 */
function tokenizeShell(command: string): ShellToken[] | null {
  // Bash drops a backslash-newline before it reads anything else, even inside double quotes, so `"$\<newline>(cmd)"`
  // runs `cmd`. Rather than follow every place that can splice, a command continued over lines is not read as reading.
  if (command.includes('\\\n')) return null;
  const tokens: ShellToken[] = [];
  let word = '';
  let inWord = false;
  let expands = false;
  const endWord = () => {
    if (inWord) tokens.push({ kind: 'word', text: word, expands });
    word = '';
    inWord = false;
    expands = false;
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
        // `$[…]` is old-style arithmetic, which can run a `$(…)` held in a variable it names.
        if (d === '$' && command[j + 1] === '[') return null;
        if (d === '$' && command[j + 1] === '{') {
          const parameter = plainBracedParameterAt(command, j);
          if (!parameter) return null;
          text += parameter;
          expands = true;
          j += parameter.length;
          continue;
        }
        if (d === '$') expands = true;
        if (d === '\\' && j + 1 < command.length) {
          const escaped = command[j + 1] as string;
          if (escaped === '\n') {
            j += 2;
            continue;
          }
          if (DOUBLE_QUOTE_ESCAPES.has(escaped)) {
            text += escaped;
            j += 2;
            continue;
          }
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
    if (c === '$' && next === '{') {
      const parameter = plainBracedParameterAt(command, i);
      if (!parameter) return null;
      word += parameter;
      inWord = true;
      expands = true;
      i += parameter.length;
      continue;
    }
    if (c === '`' || c === '(' || c === ')' || c === '{' || c === '}' || c === '<') return null;
    if (c === '$' && next === '(') return null;
    // `$[…]` is old-style arithmetic, which can run a `$(…)` held in a variable it names.
    if (c === '$' && next === '[') return null;
    // In `$'…'` a backslash escapes the quote (`$'it\'s'`), so the string ends later than a plain single-quoted one:
    // reading it as plain quotes would hide whatever follows the escaped quote from this check.
    if (c === '$' && next === "'") return null;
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
    if (c === '$' || c === '*' || c === '?' || c === '[') expands = true;
    word += c;
    inWord = true;
    i += 1;
  }
  endWord();
  return tokens;
}

/**
 * The name of a long option (`--name` or `--name=value`), or undefined for anything else, `--` included. GNU tools
 * accept any unambiguous start of a long option name, so a writing option has to be caught by its abbreviations too:
 * `sort --out=x` is `sort --output=x`.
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

/**
 * `find` runs a program with `-exec`, `-execdir`, `-ok` and `-okdir`, deletes with `-delete` and writes a file with
 * `-fprint`, `-fprint0`, `-fprintf` and `-fls`; anything starting like one of them counts.
 */
function findOnlyReads(args: readonly string[]): boolean {
  return !args.some((arg) => /^--?(exec|ok|delete|fprint|fls)/.test(arg));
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

/** `rg --pre COMMAND` runs a program on every file it searches, and `rg --hostname-bin COMMAND` runs one too. */
function rgOnlyReads(args: readonly string[]): boolean {
  return !args.some((arg) => {
    const name = longOptionName(arg);
    return (
      name !== undefined &&
      (abbreviates(name, 'pre', 1) || name.startsWith('pre-') || abbreviates(name, 'hostname-bin', 1))
    );
  });
}

/** `systemctl` subcommands that only read. */
const SYSTEMCTL_READING: ReadonlySet<string> = new Set([
  'status',
  'show',
  'is-active',
  'is-enabled',
  'is-failed',
  'list-units',
  'list-timers',
  'list-unit-files',
  'cat',
]);

/** `systemctl` options known to take no value, spelled in full. */
const SYSTEMCTL_FLAGS: ReadonlySet<string> = new Set([
  '--all',
  '--full',
  '--quiet',
  '--recursive',
  '--no-pager',
  '--no-legend',
  '--plain',
  '--user',
  '--system',
  '--failed',
  '--reverse',
  '--value',
  '--show-types',
]);

/**
 * `systemctl` reads only with a reading subcommand, or with none at all (it then lists units). An option before the
 * subcommand could take the next word as its value (`systemctl -H status stop x` stops `x` on the host `status`), so
 * only options known to take no value, or with their value attached by `=`, may stand before it.
 */
function systemctlOnlyReads(args: readonly string[]): boolean {
  for (const arg of args) {
    if (!arg.startsWith('-')) return SYSTEMCTL_READING.has(arg);
    if (arg.startsWith('--') && arg.includes('=')) continue;
    if (SYSTEMCTL_FLAGS.has(arg) || /^-[alqr]+$/.test(arg)) continue;
    return false;
  }
  return true;
}

/**
 * Long options of `journalctl` that change the journal or write a file (none of them has a short form). Any start of
 * one of these names counts, since `journalctl` accepts abbreviations.
 */
const JOURNALCTL_WRITING: readonly string[] = [
  'vacuum-size',
  'vacuum-time',
  'vacuum-files',
  'rotate',
  'flush',
  'sync',
  'relinquish-var',
  'smart-relinquish-var',
  'setup-keys',
  'update-catalog',
  'cursor-file',
];

/** Reading options whose whole name is also the start of a writing one: spelled exactly, they mean themselves. */
const JOURNALCTL_EXACT_READING: ReadonlySet<string> = new Set(['cursor']);

function journalctlOnlyReads(args: readonly string[]): boolean {
  return !args.some((arg) => {
    const name = longOptionName(arg);
    if (name === undefined || JOURNALCTL_EXACT_READING.has(name)) return false;
    return JOURNALCTL_WRITING.some((full) => full.startsWith(name));
  });
}

/** `docker` subcommands that only read. */
const DOCKER_READING: ReadonlySet<string> = new Set(['ps', 'logs', 'inspect', 'images', 'version', 'info']);
/** Options before a `docker` subcommand that take no value. */
const DOCKER_GLOBAL_FLAGS: ReadonlySet<string> = new Set(['-D', '--debug', '--tls', '--tlsverify']);
/** Options before a `docker` subcommand that take a value. Another host or context still only reads. */
const DOCKER_GLOBAL_WITH_VALUE: ReadonlySet<string> = new Set([
  '-H',
  '--host',
  '-c',
  '--context',
  '-l',
  '--log-level',
  '--tlscacert',
  '--tlscert',
  '--tlskey',
]);

/**
 * `docker` reads only with a reading subcommand, found past the options before it that are known. `--config` names
 * another settings folder, whose plugin hooks can run a program, so it counts as a write wherever it stands.
 */
function dockerOnlyReads(args: readonly string[]): boolean {
  if (args.some((arg) => arg === '--config' || arg.startsWith('--config='))) return false;
  let i = 0;
  while (i < args.length) {
    const arg = args[i] as string;
    if (!arg.startsWith('-')) return DOCKER_READING.has(arg);
    const name = arg.split('=', 1)[0] as string;
    if (
      DOCKER_GLOBAL_FLAGS.has(arg) ||
      (arg.startsWith('--') && arg.includes('=') && DOCKER_GLOBAL_FLAGS.has(name))
    ) {
      i += 1;
    } else if (DOCKER_GLOBAL_WITH_VALUE.has(arg)) {
      i += 2;
    } else if (
      (arg.startsWith('--') && arg.includes('=') && DOCKER_GLOBAL_WITH_VALUE.has(name)) ||
      /^-[Hcl]./.test(arg)
    ) {
      // The value is attached (`--host=…`, `-Hunix://…`), so the next word is not it.
      i += 1;
    } else {
      return false;
    }
  }
  return false;
}

/** Commands that read in some forms only: each check passes just the forms it fully understands. */
const CHECKED_COMMANDS: ReadonlyMap<string, (args: readonly string[]) => boolean> = new Map([
  ['date', dateOnlyReads],
  ['docker', dockerOnlyReads],
  ['find', findOnlyReads],
  ['journalctl', journalctlOnlyReads],
  ['rg', rgOnlyReads],
  ['sort', sortOnlyReads],
  ['systemctl', systemctlOnlyReads],
]);

/** Whether one simple command (its name and arguments) only reads. */
function commandOnlyReads(words: readonly ShellWord[]): boolean {
  const [name, ...args] = words;
  if (!name || name.expands) return false;
  if (READ_ONLY_COMMANDS.has(name.text)) return true;
  const check = CHECKED_COMMANDS.get(name.text);
  if (!check) return false;
  // The shell fills in `$…` and file-name patterns after this check, so such a word could become a writing option
  // the check never saw: `$_` holding `-delete`, or a file named `--pre=./x` matching `*`.
  if (args.some((word) => word.expands)) return false;
  return check(args.map((word) => word.text));
}

/** True only when every command in a shell line is known to read without changing anything. */
export function isReadOnlyShellCommand(command: string): boolean {
  if (typeof command !== 'string' || !command.trim()) return false;
  const tokens = tokenizeShell(command);
  if (!tokens) return false;
  let words: ShellWord[] = [];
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
      words.push(token);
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
