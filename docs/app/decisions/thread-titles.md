# Thread titles and the thread menu in the apps (2026-12-13)

The apps' side of Whombat `docs/decisions/thread-titles.md` (THT-01…THT-13): a thread's title in every list and at the
head of the open thread, and a menu on a thread to rename it, ask for a new title, settle it and more. There is no mock
for the menu: it follows the sidebar's right-click menu on the web and the existing long-press menu on the phone. The
words are `threadTitleWords` (`@whombat/client`), English and Dutch.

| # | Decision | Why |
|---|---|---|
| AP-10230 | **A row shows the thread's title when it has one**, else its first line as before (`InboxRow.title`, `threadRows`). The open thread's head shows the title once its first message scrolls away, as it showed the first line. | One name for a thread everywhere. |
| AP-10231 | **Rename and Refresh title are offered only by a Whombat that keeps titles** (`useThreadTitles`, session minor 134). | An older box has no title to change. |
| AP-10232 | **Web: a thread row's menu opens with a right-click, the context-menu key, Shift+F10 or the ⋯ (“More”) button in its hover toolbar**: Rename, Refresh title, then Settle or Open again and Mark as read or unread (the toolbar's rules), then Open in new tab and Copy link. Shift+right-click and a right-click in the name field keep the browser's own menu. Settled rows and All Whombats' rows have the same menu (Settled rows without ⋯). | Everything a thread can do in one place, found the way people expect on a computer. |
| AP-10233 | **Web: Rename edits the title in place** (`InlineRename`, at most 60 characters, the hint “Leave it empty and {assistant} names it.” under it, as every rename field shows it). Enter or leaving the field saves, Esc cancels and puts focus back on the row, F2 starts it; an unchanged name sends nothing. | Naming happens where the name is. |
| AP-10234 | **Phone: a thread's long-press menu starts with Rename and Refresh title**, in their own group, also in the Settled screen's menu and the screen reader's actions (SF Symbols `pencil` and `arrow.clockwise` on iPhone). Swipes stay as they are. | The phone's one menu on a thread. |
| AP-10235 | **Phone: Rename asks for the name in iOS's own prompt** (`Alert.prompt`, Cancel and Save, the title filled in) **and in a small sheet on Android** (“Thread name”, the hint under it, 60 characters, “done” saves, 48dp buttons). An emptied name a person gave sends `null`; an unchanged one sends nothing. | Each platform's own way to type a short name. |
| AP-10236 | **Refresh title shows the title dimmed while it is made** (web: `--mut`, `aria-busy`, “Making a new title…”; phone: the screen reader hears it) **and a toast only when something needs saying**: “The title still fits.” or “Couldn’t make a new title. Try again.”; a new title just appears. | Calm when it works, clear when nothing changed. |
| AP-10237 | **Titles change in place on every device** from `thread.titled` and the rename's answer, with the old title put back when the Whombat refuses a rename. | No reload, and no name that wasn't kept. |
| AP-10238 | **The demo worlds answer rename and refresh** (refresh: `same`) and keep a given name; no demo thread starts with a title, so the visual baselines stay as they are. | Fixture mode works the same without changing the reference screens. |
