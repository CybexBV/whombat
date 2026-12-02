# Emoji in the message box (2026-12-02): decisions (AP-10130…AP-10139)

People asked for smileys in chat. Reactions already had a picker on the web (`essentials-messages.md` AP-444) and a
sheet on the phone (`essentials-mobile.md`); the message box had neither, and an emoji in a message's text was drawn
by the body's own fonts.

| ID | Decision | Why |
|---|---|---|
| AP-10130 | **The web composer has an emoji button**, an icon alone (lucide `Smile`) after File in Chat, a thread's reply box and Automations, after `+ file` in other rooms; it opens the reaction picker (`EmojiPicker`) named “Add an emoji to your message”, and a pick goes in where the caret or the selection is (`insertAtSelection`), the focus back in the field after it. | One picker for reactions and messages: the same search, groups and keyboard rules, nothing new to learn. |
| AP-10131 | **Picked for a message, an emoji is never marked or toggled**: the picker's `mine` is absent (no `aria-pressed`), its quick row is “Common emoji” and its footer says “Pick an emoji”. Recent is the one list reactions use (`rememberEmoji`). | Only a reaction can be taken back; the emoji someone uses most are the same whichever way they use them. |
| AP-10132 | **A press on the emoji button while the picker is open closes it**; the picker closes on a press outside it first, so the button remembers it was open at the press. | Otherwise the press outside closed it and the click opened it again at once. |
| AP-10133 | **Each emoji in a message's text is drawn in `--font-emoji`** (`RichText` wraps them; code, mentions and links' own text stay as they are). What counts as an emoji is core's `splitEmoji`: a picture by default, or a text symbol made a picture by U+FE0F, with skin tones, joined sequences, flags, keycaps and tags whole; a bare `©`, `™` or `↔` stays text. | The body's fonts drew some emoji as flat black symbols on Linux and Windows, which `--font-emoji` (AP-451) fixed only for reactions. |
| AP-10134 | **`splitEmoji` is code-point ranges, not the `\p{Emoji…}` property escapes.** | The phone's JavaScript engine reads the same pattern; core stays one source for web and phone. |
| AP-10135 | **A message of only one to three emoji shows them large** (`emojiOnlyCount`, `LARGE_EMOJI_MAX`): on the web 34px on a 1.25 line, on any text `RichText` draws. Four or more, or any word, and they are text-sized. | What chat apps do for a smiley sent alone; more than three is a row of pictures, not a reaction. |
| AP-10136 | **The visual suite hides the emoji button with the app's other additions** (`hideAdditions`): the mocks have no such button, and the baselines stay as they are; the button, the picker and large emoji are checked in their own tests and by screenshots taken when built. | The mocks win on what they show; a new control they don't have is compared by its own checks. |
