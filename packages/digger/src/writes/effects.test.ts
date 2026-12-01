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
