/**
 * What a command line does to the code, part by part, for the settle proof: only what can't write a file of the code
 * reads as quiet. Pure.
 */
import { describe, expect, it } from 'vitest';
import { commandRoles } from './settle-shell';

describe('what a command line does to the code', () => {
  it.each([
    // Output into a file is a change, unless it goes nowhere, to another stream or to a scratch file.
    ["jq '.a=1' a.json > b.json", ['other']],
    ["sed 's/a/b/' src/a.ts > src/b.ts", ['other']],
    ['ls &> files.txt', ['other']],
    ['git log -5 >> notes.md', ['other']],
    ['git log -5 > /tmp/log.txt', ['quiet']],
    ['git diff > "$TMPDIR/change.patch"', ['quiet']],
    ['git status > /dev/null 2>&1', ['quiet']],
    ['echo done >&2', ['quiet']],
    ['pnpm test 2>&1 | tail -5', ['runs', 'quiet']],
    ['echo "a > b"', ['quiet']],
    // A substitution runs its command line: only one that reads keeps the part quiet.
    ['echo $(git commit -am wip)', ['other']],
    ['echo `git commit -am wip`', ['other']],
    ['echo "$(git rev-parse HEAD)"', ['quiet']],
    ['diff <(git show HEAD:a.ts) a.ts', ['quiet']],
    ['"$(git config whombat.ops)"/bin/land --what "fix" --why "it broke"', ['land']],
    // Each part in the order it runs: what comes after a push isn't carried by it.
    ['git add -A && git commit -m "fix" && git push origin HEAD', ['other', 'other', 'push']],
    ['git push origin HEAD && git commit -am wip', ['push', 'other']],
    ['gh pr create --fill && gh pr merge --squash', ['ship', 'merge']],
    // A heredoc's text is given to a program, not run.
    ["gh pr create --body-file - <<'EOF'\nIt fixes -> the login > now\nEOF", ['ship']],
    // Groups, conditions and loops are read for the programs in them.
    ['{ git commit -am wip; }', ['other']],
    ['(cd src && git commit -am wip)', ['quiet', 'other']],
    ['if git diff --quiet; then echo same; fi', ['quiet', 'quiet']],
    ['for f in $(ls src); do wc -l "$f"; done', ['quiet', 'quiet']],
    // Editing in place, and `tee` into a file of the code.
    ["sed -i 's/a/b/' src/a.ts", ['other']],
    ["perl -pi -e 's/a/b/' src/a.ts", ['other']],
    ["sed -n '1,5p' src/a.ts", ['quiet']],
    ['pnpm test 2>&1 | tee "$TMPDIR/test.log"', ['runs', 'quiet']],
    ['git log -5 | tee notes.md', ['quiet', 'other']],
    // Formatters and fixing linters change the code; tests and builds only run it.
    ['pnpm format', ['other']],
    ['pnpm lint --fix', ['other']],
    ['pnpm test', ['runs']],
    // Readers that can change files, and programs it can't tell.
    ['find . -name "*.orig" -delete', ['other']],
    ['git -C /srv/site clean -fd', ['other']],
    ['git pull --rebase', ['other']],
    ['$EDITOR src/a.ts', ['other']],
    ['python3 -c "print(1)"', ['other']],
  ])('%s', (command, roles) => {
    expect(commandRoles(command)).toEqual(roles);
  });
});
