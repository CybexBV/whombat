# Phone chat draws every row and fetches pictures as they come near (AP-10212…AP-10214)

John, 2026-12-11, on Android: in a thread of about 50 replies, 48 of them screenshots, scrolling down over the
pictures never showed the form card after them (“Dusty needs the password for FRITZ!Box”): the list jumped past it.

The cause, seen on a Pixel 9 Pro Fold emulator (Android 16, API 36, debug build) with a demo-world copy of the
thread: the list drew only its last 8 rows and guessed the height of every row it hadn't drawn from the average of
those it had. Pictures are 10 to 30 times taller than a line of text, so each newly drawn row changed the guess for
all the others, and the content height swung between about 7,000 and 22,000 px. Android's maintained position moved
the list each time, the list's idea of where it was went stale, and following the end scrolled again: the list went
back and forth between the pictures and the end without settling, and one 700 px drag moved it about 6,000 px, past
the rows in between. Once every row had been drawn once, scrolling was steady.

| ID | Decision | Why |
|---|---|---|
| AP-10212 | **A conversation's list draws every row when it opens and keeps them all drawn** (`initialNumToRender` the number of rows, a window far beyond any loaded history), without `initialScrollIndex`; then it goes to its end, or to the message a link opens it at. Rows that come later (a new message, an older page) are drawn 4 at a time. Supersedes AP-6520's opening (chat-speed.md); AP-6530 stands. | Only a row that was drawn has its real height. With guessed heights the list jumped past rows on Android and never settled at its end. |
| AP-10213 | **The list stays hidden until it is where it opens**: it shows the frame after its first size (the scroll to the end and its follow-up have run by then), and after 1 s at the latest. A thread that first shows only its root gets a new list, hidden the same way. | Drawn from its first row, the list would show its top for a frame before going to the end. |
| AP-10214 | **A picture in a chat row, and a page set's cover, is fetched once its row comes near the screen** (on screen or within two rows, AP-909's in-view rows) and kept from then on (`useRowReached`). Its box has its size from the picture's width and height meanwhile. SVG pictures and HTML and diagram previews load as before: their size comes from their content, so they settle early. | With every row drawn, a thread of screenshots would fetch all of them the moment it opens. |

Checked on that emulator, open and folded: the thread opens at its end with its real height at once, and dragging
down after a fling moves in even steps (about 330 px open, 390 px folded) and shows the form card. All 50 rows are laid
out about 0.7 s after the list first renders in the debug build; the old 8-row start drew faster but never settled.
Picture loading is covered by `attachments.render.test.tsx`. The same thread on an iPhone simulator (iOS 27, Release
build) opens at its end without a frame of its top, steps down evenly (about 335 pt a drag) and shows the card.

Cost: a room keeps the rows of every older page it loaded drawn too, and the pictures it fetched. Text rows are
cheap; if a long room drops frames or holds too much memory, measure it as AP-6530 says before changing the list.
