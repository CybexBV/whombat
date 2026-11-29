# Long replies fold in chat (RPF-01…RPF-10)

On Home a quarter of Dusty's Chat messages were over 500 characters; some were release reports with a Markdown table
and “## What changed” with bullets. The prompts ask for short replies (`concise-replies.md`), but models drift past
them, so the apps keep the chat easy to scan without losing anything: a long reply shows its lead and “Show more”. John
asked for it to be built (2026-11-29). There is no mock; it follows the card's Show more (CTC-15) and the message styles.

| ID | Decision | Why |
|---|---|---|
| RPF-01 | **An agent's reply folds when it is long**: more than 600 characters, or it has a Markdown table or a heading, and its lead hides at least 150 characters and is at most three quarters of it (`foldLead`, `@whombat/core/text` `fold.ts`). A message that is only code never folds. | Length alone misses the short report with a table; a fold that hides one sentence only adds a click. |
| RPF-02 | **The lead is the text's own beginning**: any headings at the top, then the first paragraph (up to a blank line, heading, list, table or code), or the first items of a list it starts with (about 300 characters, at least one item). A first paragraph over 400 characters is cut at the last sentence end (or line break) up to about 360 characters, else the first one up to 500; never inside code, a link or image, bold, strike, emphasis or a bare link, never after an abbreviation or before a lower-case word. A text that starts with a table, code or a quote has no shorter lead and shows whole. `leadOf` cuts at the block edges `parseMessage` itself reads (`messageBlockSpans`), so the lead renders exactly as that part of the whole. | The first paragraph is where a reply that follows CNR-01 already says the answer; cutting at the parser's own edges and away from inline runs means nothing in the lead renders broken. |
| RPF-03 | **Never folded**: the person's own messages and any message by a person, the viewer's own, a deleted message, a job's result (laid out as T3 Code's report), an answer to “More detail”, a message with quick replies (`mayFoldMessage`) and words that end with a question (`replyFoldLead`). A card always shows whole; only the message's words above it may fold. | The person asked for the detail, or wrote it; a card is already laid out to be scanned; a question usually comes last, so folding would hide it from its buttons. |
| RPF-04 | **An answer to “More detail” is marked `Message.detail: true`.** The server sets it when it reads a message whose turn (`messages.dispatch_id`) was an `expand` dispatch (`loadMessages`); no column and no migration. Absent on every other message, so an app that doesn't know it shows the message as before. | Nothing marked such a reply; the turn that posted it was already recorded on the message, and one lookup by id answers it for every read and every realtime frame. |
| RPF-05 | **“Show more” opens the whole text in place; “Show less” folds it again.** A plain text button under the words (the card's: `ink2` 500 13px with a chevron on the web, `CardDisclosure` on the phone), `aria-expanded` / `expanded`, the brand focus ring, 32px high on desktop and 44px at phone width or with a touch screen, 44pt / 48dp on the phone. Words: “Show more” / “Show less”, “Meer tonen” / “Minder tonen” (`replyFoldWords`). | The same control the person already knows from cards. |
| RPF-06 | **Opened stays opened for the session, per message**, in the room and its thread alike, and never reaches the server (`setReplyOpen`, `isReplyOpen` in `@whombat/client` `chat/fold.ts`). | A reply the person opened shouldn't fold again when they scroll or open its thread. |
| RPF-07 | **Nothing is removed from the message.** Copy, search, notifications and the agent read `message.text` whole; folded, the app draws only the lead, and opened, the whole text with its links, code and figures. On the phone the words' screen-reader label is what shows, and the button is its own element after them. | The fold is how much shows first, not what the message says. |
| RPF-08 | **A reply that asks shows whole; “More detail” stays under a folded reply.** A message with quick replies, or whose words end with a question, never folds (RPF-03), so its question is always beside its buttons; “More detail” is under the message, not in its words, and stays under the lead. | Answering must not need an extra tap, nor hunting for the question under “Show more”. |
| RPF-09 | **A thread's first message with a subject chip folds like any reply**, its chip beside the words of the lead (or of the whole text, once opened) and “Show more” under both, on the web as on the phone. | Long Looks ahead findings and looks start threads with a chip; folding only the other rows left exactly those long. |
| RPF-10 | **A chart or a mockup never folds away.** A reply with a previewable `html`, `svg` or `mermaid` block (a page, a drawing, a diagram, which the prompt has Dusty send with a short caption) folds only when its words outside those blocks are over 600 characters on their own; then the lead runs at least to the end of the last such block, so every drawing shows. A reply that opens with one shows it as its lead. | The drawing is what such a reply is about; hiding it under “Show more” would hide the answer. |

## Verification

- Unit: core `fold.test.ts` (short text, one long paragraph, paragraphs, a table, headings, lists, a nested item, code
  blocks never cut, code-only, Dutch with an abbreviation, links, bold and code spans, Windows line endings, a
  diagram, page or drawing with its caption), `message.test.ts` (`mayFoldMessage`, a question), client
  `chat/fold.test.ts`, web
  `ReplyFold.test.tsx` (folded, opened in place with its link, a thread's first message with its subject chip, never
  folded cases).
- Server: `routes/more.int.test.ts` (what the More detail turn posts is `detail`, the short reply isn't).
- Visual: the disk thread of the web's fixture world (`chatChannelFixtures.ts`) folded and opened at 1440×900 in light
  and dark; the phone's demo login-redirect thread has a long report with headings.
