# What's new, waiting to land

A branch puts its What's new lines here, in a file of its own named after the branch (`docs/changelog.d/<branch>.md`),
instead of in `docs/changelog.md`. When the branch lands on `main`, the maintainers' landing step moves the lines into
`docs/changelog.md` under that day's date and removes the file. So two branches never edit the same lines, and a line
always sits under the day it reached `main`, however long its branch took.

The file holds one or more lines, each starting with `- `, written as the note at the end of `docs/changelog.md`
says. A long line goes on below the first, indented two spaces:

```md
- Connect your Victron Energy system: Whombat shows where your power goes, your batteries, solar, inverter and every
  device on your GX.
```

A pull request may also add its line to `docs/changelog.md` directly, under the day it lands.
