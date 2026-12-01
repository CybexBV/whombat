import { describe, expect, it } from 'vitest';
import { editedFileOf, isReadOnlyShellCommand, writeEffectOf } from './effects.js';

describe('what a recorded tool call could have changed', () => {
  it('treats plain reading commands, pipes and chains of them as read-only', () => {
    for (const command of [
      'ls -la',
      'cat README.md | head -20',
      'git status && git log --oneline -5',
      'git --no-pager diff HEAD~1',
      'git -C apps/server show HEAD:package.json',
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
      'git diff --output=patch.diff',
      'find . -name "*.tmp" -delete',
      'find . -exec rm {} ;',
      'sort -o out.txt in.txt',
      'sort --output=out.txt in.txt',
      'rg --pre ./script needle',
      'date -s "2026-01-01"',
      'echo $(rm -rf /)',
      'echo `whoami`',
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
    ['git diff, --output abbreviated', 'git diff --out=/scratch/x'],
    ['git diff, --output in full', 'git diff --output /scratch/x'],
    ['git log, --output as one letter', 'git log --o=x'],
    ['git diff, an external diff tool', 'git diff --ext-diff'],
    ['git diff, --ext-diff abbreviated', 'git diff --ext'],
    ['git show, a text converter', 'git show --textconv HEAD:a.bin'],
    ['git, a -c setting before the subcommand', 'git -c core.pager=evil log'],
    ['git, a -c after the subcommand', 'git log -c'],
    ['git, a -c setting after -C', 'git -C repo -c diff.external=evil diff'],
    ['rg, --pre with a separate program', 'rg --pre ./script needle'],
    ['rg, --pre with an attached program', 'rg --pre=./script needle'],
    ['rg, --pre-glob', 'rg --pre-glob "*.pdf" needle'],
    ['rg, --pre abbreviated', 'rg --pr ./script needle'],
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
    'git diff --no-ext-diff --stat',
    'git log --oneline --no-textconv',
    'rg --pretty -n needle src',
  ])('still treats the reading form %s as read-only', (command) => {
    expect(isReadOnlyShellCommand(command)).toBe(true);
  });

  it('sorts tool calls into no change, a local file change and an outside change', () => {
    expect(writeEffectOf('Bash', { command: 'git status' })).toBe('none');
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
