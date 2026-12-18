# What's new, waiting to land

Use `[Home]` after the bullet for a Home change, `[Whombat and Home]` for a shared change and no tag for Whombat.

A maintainer's branch puts its What's new lines here, in a file of its own named after the branch with each `/` as
`-` (`t3/victron` writes `docs/changelog.d/t3-victron.md`), instead of in `docs/changelog.md`. When the branch lands on `main`, the maintainers' landing step moves the lines into
`docs/changelog.md` under that day's date and removes the file. So two branches never edit the same lines, and a line
always sits under the day it reached `main`, however long its branch took.

The file holds one or more lines, each starting with `- `, written as the note at the end of `docs/changelog.md`
says. A long line goes on below the first, indented two spaces:

```md
- Connect your Victron Energy system: Whombat shows where your power goes, your batteries, solar, inverter and every
  device on your GX.
```

A pull request adds its line to `docs/changelog.md` directly, under the day it lands: it is merged without the
landing step, and a file left here reaches nobody (a release refuses to go out while one waits on `main`).
