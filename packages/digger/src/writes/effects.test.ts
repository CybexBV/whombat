// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the commands under test use bash's own ${…}, not templates
import { describe, expect, it } from 'vitest';
import { editedFileOf, isReadOnlyShellCommand, writeEffectOf } from './effects.js';

describe('what a recorded tool call could have changed', () => {
  it('treats plain reading commands, pipes and chains of them as read-only', () => {
    for (const command of [
      'ls -la',
      'cat README.md | head -20',
      'rg -n "TODO" src || true',
      'find . -name "*.ts" -type f',
      "grep -rn 'needle' src 2>/dev/null",
      'cd apps/web; ls',
      'wc -l src/*.ts',
      'sort -n sizes.txt | uniq',
    ]) {
      // `uniq` is not on the list, so the last one must count as a write.
      expect(isReadOnlyShellCommand(command), command).toBe(!command.includes('uniq'));
    }
  });

  it('counts anything that writes, runs other programs or is not understood as a write', () => {
    for (const command of [
      'rm -rf build',
      'echo hi > notes.txt',
      'echo hi >> notes.txt',
      'cat a 2> errors.log',
      'ls &> listing.txt',
      'git commit -m "x"',
      'git push',
      'find . -name "*.tmp" -delete',
      'find . -exec rm {} ;',
      'sort -o out.txt in.txt',
      'sort --output=out.txt in.txt',
      'rg --pre ./script needle',
      'date -s "2026-01-01"',
      'echo $(rm -rf /)',
      'echo `whoami`',
      // In `$'…'` the backslash escapes the quote, so bash runs `touch` here while plain quoting would hide it.
      "cat $'a\\'b' ; touch made.txt ; echo \\'",
      "echo $'it\\'s'",
      // Bash splices a backslash-newline away first, inside double quotes too: these run `touch`.
      'echo "$\\\n(touch made.txt)"',
      'ls \\\n$(touch made.txt)',
      'ls \\\n-la',
      '(cd x && ls)',
      'cat <<EOF',
      'sleep 10 &',
      'npm install',
      'curl https://example.com',
      'ls # trailing comment',
      '"unterminated',
      '',
    ]) {
      expect(isReadOnlyShellCommand(command), command).toBe(false);
    }
  });

  // Each of these wrote a file, set the clock or ran a program while passing as read-only before.
  it.each([
    ['sort, -o attached to its file', 'sort -oreport.txt raw.txt'],
    ['sort, -o attached to a path', 'sort -o/scratch/out.txt in.txt'],
    ['sort, -o inside a cluster', 'sort -mo out.txt a b'],
    ['sort, -o in a cluster with a digit', 'sort -uo1 in.txt'],
    ['sort, --output abbreviated', 'sort --out=x in.txt'],
    ['sort, --output abbreviated further', 'sort --outp=x in.txt'],
    ['sort, --output as one letter', 'sort --o x in.txt'],
    ['sort, --compress-program abbreviated', 'sort --comp=evil in.txt'],
    ['sort, --compress-program in full', 'sort --compress-program evil in.txt'],
    ['date, -s attached', 'date -s2027-01-01'],
    ['date, -s inside a cluster', 'date -us 2027-01-01'],
    ['date, --set abbreviated', 'date --se=2027-01-01'],
    ['date, --set in full', 'date --set 2027-01-01'],
    ['date, a bare MMDDhhmm operand', 'date 010112002027'],
    ['date, an unknown flag', 'date -x'],
    ['date, an abbreviated long option', 'date --ut'],
    ['rg, --pre with a separate program', 'rg --pre ./script needle'],
    ['rg, --pre with an attached program', 'rg --pre=./script needle'],
    ['rg, --pre-glob', 'rg --pre-glob "*.pdf" needle'],
    ['rg, --pre abbreviated', 'rg --pr ./script needle'],
  ])('counts %s as a write', (_label, command) => {
    expect(isReadOnlyShellCommand(command)).toBe(false);
    expect(writeEffectOf('Bash', { command })).toBe('outside');
  });

  // A repository's config can make any git command run a program (a text converter, an external diff, a file
  // monitor), so git never passes as read-only, however it is spelled.
  it.each([
    'git status',
    'git status --short',
    'git diff',
    'git diff HEAD~1 --stat',
    'git diff --no-ext-diff --no-textconv',
    'git log --oneline -5',
    'git log -p',
    'git show HEAD:package.json',
    'git blame src/app.ts',
    'git --no-pager diff',
    'git -C apps/server status',
    'ls && git status',
  ])('counts the git command %s as a write', (command) => {
    expect(isReadOnlyShellCommand(command)).toBe(false);
    expect(writeEffectOf('Bash', { command })).toBe('outside');
  });

  // Options that run a program or write a file, in every spelling, and words the shell fills in after the check.
  it.each([
    ['rg, --hostname-bin with a separate program', 'rg --hostname-bin ./x needle'],
    ['rg, --hostname-bin with an attached program', 'rg --hostname-bin=./x needle'],
    ['rg, --hostname-bin abbreviated', 'rg --hostname=./x needle'],
    ['rg, --hostname-bin abbreviated further', 'rg --ho ./x needle'],
    ['find, -execdir', 'find . -execdir rm {} +'],
    ['find, -ok', 'find . -ok rm {} ;'],
    ['find, -okdir', 'find . -okdir rm {} ;'],
    ['find, -fprint', 'find . -fprint list.txt'],
    ['find, -fprint0', 'find . -fprint0 list.txt'],
    ['find, -fprintf', 'find . -fprintf list.txt %p'],
    ['find, -fls', 'find . -fls list.txt'],
    ['find, -delete with two dashes', 'find . --delete'],
    ['find, -delete spelled with quotes', "find . -de'let'e"],
    ['find, an option in a variable', 'find . $X'],
    ['find, the last argument of the command before', 'echo -delete; find . $_'],
    ['find, an option in a double-quoted variable', 'find . "$X"'],
    ['find, an option in ANSI-C quoting', "find . $'\\x2ddelete'"],
    ['find, a file name pattern', 'find *'],
    ['rg, a file name pattern that could match --pre=…', 'rg needle *'],
    ['rg, a bracket pattern', 'rg needle [-]*'],
    ['sort, a question-mark pattern', 'sort ?'],
    ['date, a variable', 'date $WHEN'],
    ['sed', 'sed -n 1p notes.txt'],
    ['awk', "awk '{print $1}' notes.txt"],
    ['xargs', 'ls | xargs rm'],
    ['less', 'less notes.txt'],
    ['tar', 'tar tf backup.tar'],
    ['env', 'env ls'],
    ['nice', 'nice ls'],
    ['timeout', 'timeout 5 ls'],
    ['hostname, which can set the name', 'hostname box-2'],
    ['ss, which can kill sockets', 'ss -K dst 203.0.113.7'],
    ['tee', 'ls | tee listing.txt'],
    ['a variable as the command', '$CMD status'],
    ['a pattern as the command', 'l? -la'],
    ['an assignment before the command', 'LC_ALL=C sort in.txt'],
    ['a path to a reading command', '/bin/ls'],
    ['systemctl, restart', 'systemctl restart nginx'],
    ['systemctl, stop', 'systemctl stop nginx'],
    ['systemctl, enable --now', 'systemctl enable --now nginx'],
    ['systemctl, daemon-reload', 'systemctl daemon-reload'],
    ['systemctl, kill', 'systemctl kill nginx'],
    ['systemctl, edit', 'systemctl edit nginx'],
    ['systemctl, a value option taking a reading word', 'systemctl -H status stop nginx'],
    ['systemctl, a long value option taking a reading word', 'systemctl --host status stop nginx'],
    ['systemctl, an abbreviated flag before the subcommand', 'systemctl --no-p stop nginx'],
    ['systemctl, a flag and then a writing subcommand', 'systemctl -q stop status'],
    ['systemctl, -- before the subcommand', 'systemctl -- status'],
    ['systemctl, a subcommand in a variable', 'systemctl $VERB nginx'],
    ['journalctl, --vacuum-size', 'journalctl --vacuum-size=100M'],
    ['journalctl, --vacuum-time', 'journalctl --vacuum-time=2d'],
    ['journalctl, --vacuum-files with a separate value', 'journalctl --vacuum-files 3'],
    ['journalctl, --vacuum abbreviated', 'journalctl --vac=1G'],
    ['journalctl, --rotate', 'journalctl --rotate'],
    ['journalctl, --rotate abbreviated', 'journalctl --rot'],
    ['journalctl, --flush', 'journalctl --flush'],
    ['journalctl, --sync', 'journalctl --sync'],
    ['journalctl, --relinquish-var', 'journalctl --relinquish-var'],
    ['journalctl, --smart-relinquish-var', 'journalctl --smart-relinquish-var'],
    ['journalctl, --setup-keys', 'journalctl --setup-keys'],
    ['journalctl, --update-catalog', 'journalctl --update-catalog'],
    ['journalctl, --update-catalog abbreviated', 'journalctl --upd'],
    ['journalctl, --cursor-file', 'journalctl --cursor-file=/scratch/cursor'],
    ['journalctl, --cursor-file abbreviated', 'journalctl --cursor-f=/scratch/cursor'],
    ['journalctl, an ambiguous start', 'journalctl --f'],
    ['docker, rm', 'docker rm app'],
    ['docker, run', 'docker run alpine'],
    ['docker, exec', 'docker exec app ls'],
    ['docker, stop', 'docker stop app'],
    ['docker, compose', 'docker compose up -d'],
    ['docker, a reading subcommand under another name', 'docker image ls'],
    ['docker, another settings folder', 'docker --config ./settings ps'],
    ['docker, another settings folder with =', 'docker --config=./settings ps'],
    ['docker, another settings folder after the subcommand', 'docker ps --config ./settings'],
    ['docker, a host named like a reading subcommand', 'docker -H ps rm app'],
    ['docker, an unknown cluster before the subcommand', 'docker -Dl debug rm app'],
    ['docker, no subcommand', 'docker'],
    ['docker, an unknown option', 'docker -v'],
  ])('counts %s as a write', (_label, command) => {
    expect(isReadOnlyShellCommand(command)).toBe(false);
    expect(writeEffectOf('Bash', { command })).toBe('outside');
  });

  it.each([
    'sort -n sizes.txt',
    'sort -k 2,2 -t , data.csv',
    'sort --numeric-sort --reverse sizes.txt',
    'date',
    'date +%Y-%m-%d',
    'date -u +%s',
    'date -uR',
    'date -Iseconds',
    'date --iso-8601=minutes',
    'date -d yesterday +%F',
    'date -d -s',
    'date --date=@0 --utc',
    'date -r package.json',
    'rg --pretty -n needle src',
    'rg --hidden -n needle src',
    "rg -n 'a*b' src",
    "find . -name '*.log' -mtime +7",
  ])('still treats the reading form %s as read-only', (command) => {
    expect(isReadOnlyShellCommand(command)).toBe(true);
  });

  it.each([
    'sleep 5',
    'sleep 0.5 && ls',
    'uptime',
    'uptime -p',
    'free -h',
    'id',
    'id -u',
    'whoami',
    'ls *.ts',
    'cat "$HOME/notes.txt"',
    'systemctl',
    'systemctl status nginx',
    'systemctl status nginx --no-pager -n 50',
    'systemctl --no-pager status nginx',
    'systemctl --user status app.service',
    'systemctl -al list-units',
    'systemctl --type=service list-units',
    'systemctl show -p ActiveState nginx',
    'systemctl is-active nginx',
    'systemctl is-enabled nginx',
    'systemctl is-failed nginx',
    'systemctl list-units --type=service --state=failed',
    'systemctl list-timers --all',
    'systemctl list-unit-files',
    'systemctl cat nginx',
    'systemctl --failed',
    'journalctl',
    'journalctl -u nginx -n 100 --no-pager',
    'journalctl --since "1 hour ago" -p err',
    'journalctl -b -1',
    'journalctl -f -u app',
    'journalctl --follow --unit=app',
    'journalctl --cursor=s=abc',
    'journalctl --disk-usage',
    'journalctl --list-boots',
    'journalctl --verify',
    'journalctl --reverse',
    'journalctl --file=/var/log/journal/system.journal',
    'docker ps -a',
    'docker logs --tail 50 app',
    'docker inspect app',
    'docker images',
    'docker version',
    'docker info',
    'docker -H ssh://admin@example.com ps',
    'docker --context prod logs app',
    'docker --host=unix:///run/docker.sock ps',
    'docker -Hunix:///run/docker.sock ps',
    'docker -D ps',
  ])('treats the reading form %s as read-only', (command) => {
    expect(isReadOnlyShellCommand(command)).toBe(true);
    expect(writeEffectOf('Bash', { command })).toBe('none');
  });

  // Bash evaluates these as it expands them: `@P` runs a `$(…)` held in the variable, and substring offsets, array
  // subscripts, indirection and `$[…]` read the variable as arithmetic, whose subscripts can run one too.
  it.each([
    ['prompt expansion, quoted', 'cat "${X@P}"'],
    ['prompt expansion, unquoted', 'cat ${X@P}'],
    ['a substring offset', 'echo "${X:Y}"'],
    ['a substring offset with a length', 'echo "${X:0:N}"'],
    ['an array subscript', 'echo "${a[i]}"'],
    ['indirection', 'echo "${!X}"'],
    ['a default value', 'cat "${X:-notes.txt}"'],
    ['a length', 'echo "${#X}"'],
    ['an unterminated brace', 'echo "${X"'],
    ['old-style arithmetic, quoted', 'echo "$[x]"'],
    ['old-style arithmetic, unquoted', 'echo $[x]'],
  ])('counts a command with %s as a write', (_label, command) => {
    expect(isReadOnlyShellCommand(command)).toBe(false);
    expect(writeEffectOf('Bash', { command })).toBe('outside');
  });

  it.each(['cat "${HOME}/notes.txt"', 'cat ${HOME}/notes.txt', 'ls $HOME', 'echo "${1}" "$_x1"'])(
    'treats a plain variable in %s as read-only',
    (command) => {
      expect(isReadOnlyShellCommand(command)).toBe(true);
      expect(writeEffectOf('Bash', { command })).toBe('none');
    },
  );

  it('sorts tool calls into no change, a local file change and an outside change', () => {
    expect(writeEffectOf('Bash', { command: 'ls -la' })).toBe('none');
    expect(writeEffectOf('Bash', { command: 'git push' })).toBe('outside');
    expect(writeEffectOf('Bash', {})).toBe('outside');
    expect(writeEffectOf('Write', { file_path: 'a.txt', content: 'x' })).toBe('local_file');
    expect(writeEffectOf('Edit', { file_path: 'a.txt' })).toBe('local_file');
    expect(writeEffectOf('apply_change', { value: 1 })).toBe('outside');
    expect(writeEffectOf('browser_click', undefined)).toBe('outside');
  });

  it('names the file an edit touches', () => {
    expect(editedFileOf({ file_path: 'src/app.ts' })).toBe('src/app.ts');
    expect(editedFileOf({ path: 'notes.md' })).toBe('notes.md');
    expect(editedFileOf({ file_path: '  ' })).toBeUndefined();
    expect(editedFileOf(undefined)).toBeUndefined();
  });
});
