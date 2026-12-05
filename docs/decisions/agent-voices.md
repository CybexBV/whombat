# Agent voices: the face is the character, and it decides how the agent talks

John, 2026-10-24 (main checkout): changing the agent's face in Settings → Agent should change its style too, its
“SOUL” and the way it communicates: Banjo technical, Dusty always very plain, Neo mysterious like The Matrix, with
references. He asked whether Hermes Agent makes that possible, and if so, to let people choose their agent with a small
description during setup.

Research (Hermes v0.22.5 bf0203a7, Whombat 8c148537):

- Hermes's personality slot is `SOUL.md` in the profile's home: the first block of its system prompt (“identity slot
  #1”, `agent/prompt_builder.py` `load_soul_md`, `agent/system_prompt.py` `_identity_parts`), the file its own docs call
  “the agent's personality and tone”. Both of Whombat's model paths carry it: Claude's DirectSDK provider (CDS-01, Hermes
  owns the prompt) and Codex mode (`developerInstructions`, with Codex's own personality set to `none` so it can't
  compete).
- Whombat already writes `SOUL.md` for every turn from the turn's context (`soulMd`, HE-S30, HE-S31), and the context
  already carries the agent's face (`AgentPersona.face`, OA-S07). A voice per face needs no contract, migration or
  Hermes change.
- Hermes's `/personality` overlays (`display.personality`, `agent.personalities`; built-ins like pirate and noir) are
  per-session switches for Hermes's own CLI and TUI. Its ACP server never applies them, so they can't reach Whombat's
  turns.
- Hermes scans `SOUL.md` for prompt injection (`tools/threat_patterns.py`, context scope). All five texts pass its strict
  scan.
- Hermes freezes the system prompt per session (HE-S13, HE-S33): `SOUL.md` alone would reach only new threads.
- Trial on real Hermes + Codex (`pnpm hermes:e2e voices`, gpt-6-astra, 2026-10-24): with the voice in `SOUL.md` only, the
  five answers to the same question were near-identical; Codex ranks its own base instructions above Hermes's
  (developer) prompt and keeps a neutral house style. With one short cue in the turn's preface, each came through
  (Banjo's arithmetic and terms, Neo's red pill, Skipper's “Aye”), still short and useful. Claude couldn't be tried on
  this host (its sign-in has expired).

| # | Decision | Why |
|---|---|---|
| AV-01 | *Superseded in part by painted-dusty.md PD-01, PD-04: the stored face sets only how the agent talks; it always looks like Dusty.* **The face is the character: one pick sets how the agent looks and how it talks.** No separate style picker; the name stays the owner's to choose. | John's ask (“change the style directly too when we change the face”); one choice is easier than two that can disagree. |
| AV-02 | **Superseded in part by AV-09** (Hazel's voice) **and AV-11** (no captain). **Five voices, in `SOUL.md` after who the agent is** (`persona/voices.ts`, `AGENT_VOICES`): Dusty plain and friendly, everyday words, no jargon or jokes; Banjo a friendly engineer, the right technical term and exact numbers; Neo calm, cool and a little mysterious, with a light Matrix touch now and then (the white rabbit, red pill or blue pill, there is no spoon, déjà vu as a glitch, kung fu), answer first; Skipper an upbeat, decisive captain with a touch of sailing talk; Hazel warm, kind and organised, names a loose end once. | John set Dusty, Banjo and Neo; Skipper and Hazel follow their drawings and old roles (the Lead with the rosette and the wink, the Assistant with the clipboard). Short allusions, never quotes at length. |
| AV-03 | **A voice changes tone and words, not the reply rules**: `whombat.md`'s “How you talk” (concise-replies.md CNR-01…CNR-04, CNR-09, CNR-10) still decides how long a reply is and what stays out of chat (hashes, logs, paths), for every face. **Banjo may use technical terms** where CNR-09 asks for plain English; `SOUL.md` says so in as many words, so the two don't pull against each other. | John asked for a technical Banjo; picking Banjo is the owner's informed choice (the picker says “Technical”). The rest of CNR-09 holds. |
| AV-04 | **Outsiders and documents get a plain, neutral voice**: replies to people outside the Whombat (someone who reported feedback, a customer) and anything written for someone to send or keep (an email, a document, a pull request). | A customer shouldn't get Matrix lines from someone else's agent; a person's email is theirs, not the character's. |
| AV-05 | **No face, or one this runtime doesn't know, is Dusty's voice** (`DEFAULT_AGENT_FACE`), as it is Dusty's drawing (OA-S07). | One default for look and voice. |
| AV-06 | **Facts tests, plus a voices scenario to read**: `persona/prompt.test.ts` checks each face's `SOUL.md` carries its voice, all five differ, every one keeps the limits, and the preface's cue; `pnpm hermes:e2e voices` asks all five the same question on real Hermes with the real turn prompt and prints the answers (not part of `pnpm check`). | test-speed.md: facts, not sentences. |
| AV-07 | *Superseded in part by painted-dusty.md PD-04: the five are described only in Settings → Agent’s Way of talking; setup doesn’t ask.* **whombat-app describes the five where people pick one** (setup's “Meet your agent” and Settings → Agent → Character, web and phone; app `docs/decisions/agent-voices.md`): a one-line description per face in `packages/client/src/agentFace.ts`, changed together with `AGENT_VOICES`. UI copy only, so not in contracts. | John: “let the user choose their agent (with a small description)”. |
| AV-08 | **The turn's preface reminds the agent of its voice in a few words** (`AGENT_VOICE_CUES`, `voiceCueLines`: “Your way of talking: calm and a little mysterious, with one brief Matrix touch.”), except on a turn about a tracker customer's report (AV-04). About 20 tokens a turn. A new face therefore reaches threads already going on the agent's next reply, though their frozen `SOUL.md` keeps the old wording. | The Codex trial above; and a face change should show at once, as people expect when they pick one. |

## Hazel talks like John, and every voice stays short (2026-11-05)

John, 2026-11-05 (main checkout): rename Hazel to John and give the character his own way of talking: accurate, short
and concise, friendly but direct. Agreed instead: keep the name Hazel (the faces are every Whombat's, an agent called
John beside John reads ambiguously in his own Chat, and anyone can already name their agent John) and give Hazel's face
that voice. He also reported very long replies whatever the face.

What Home's replies showed (7 days to 2026-11-05, Claude Opus 5.5, Banjo's face): Chat replies had a median of 750
characters, 192 of 245 over 500, most with bold headings and lists, also where nobody asked for detail (a
heat-pump alarm, an automation change). Home's real system prompt (a Hermes request dump) carried the reply rules
whole, but about 130 lines in, after Hermes's skills index. Before them came `SOUL.md`'s voice, “in every reply”, with
Banjo's “give exact numbers… name the actual cause and the fix”, and every turn ended with a voice cue and nothing about
length, while the thread above showed the agent's own long replies to copy.

| # | Decision | Why |
|---|---|---|
| AV-09 | **Hazel's voice is John's way of talking**: accurate, short and to the point, friendly but direct; the answer first and plainly (yes, no, “that won’t work, because …”), no hedging, padding or pleasantries; sure only when checked; a mistake said at once, kindly. Cue “accurate, short and direct, friendly without padding”; picker line “Accurate and direct. Short, friendly and straight to the point.” The name and drawing stay Hazel's. | John's style as a character anyone can pick. The warm, organised voice goes: John chose replacing it over a sixth face (a new drawing and a contracts release). |
| AV-10 | **`SOUL.md` says a reply is short, whatever the voice** (`voiceLimits`: one to three short sentences, under 60 words, longer only when asked), before any voice text can outweigh the rules further down. **Banjo gives the number that matters, in as few words as an engineer would**, not every number. | The voice sits first in the prompt and said “in every reply”; the length rule must sit there too. Banjo's wording invited reports. |


## Four ways of talking, each with Dusty dressed for it (2026-11-29)

John, 2026-11-29, on Settings → Agent → Way of talking (“This is now a dull list … maybe icons or maybe Dusty’s face”):
a mockup showed each way of talking as a tile of Dusty in a small outfit for it, with how the picked one answers one
example question. He answered “Remove the captain, so we have 4 options and thus more room for the text. For the rest,
yes fully implement this”.

| # | Decision | Why |
|---|---|---|
| AV-11 | **Four ways of talking are offered: plain, technical, mysterious, direct** (`TALK_FACES` in `@whombat/core`). The captain (`skipper`) isn't offered any more, but stays in the contracts' `AGENT_FACES`: an agent may have it stored and an older app may still send it. It talks plain (`talkingFace`), in `SOUL.md` and the turn's cue, and the picker shows plain as picked; picking another saves that. No migration and no contracts release. Supersedes AV-02's captain. | John's choice: four leave room for the words. Keeping the value avoids a breaking change for stored agents, the box's vendored copy and phones not yet updated. |
| AV-12 | **Superseded in part by agent-looks.md ALK-11 (the tiles show the agent's own look dressed for each way).** **The picker shows each way as a tile of Dusty dressed for it, with a short name** (Plain, Technical, Mysterious, Direct; NL Gewoon, Technisch, Mysterieus, Direct): plain as he is (the `idle` bust), technical with a pencil behind his ear and a spanner, mysterious in black sunglasses and a long coat with his lamp off, direct with a clipboard and a paw on his glasses. Four tiles side by side, web and phone, the picked one in ink with a tick. The outfits appear only here: everywhere else he looks the same (painted-dusty.md PD-01). Masters in `docs/design-handoff/dusty/approved/voices/`, painted with `paint.sh` (`prompts/voices.md`); `export-art.sh` makes `art/voices/<face>.webp` (240 px). | One look at the tiles says what each voice is like, which a list of sentences didn't. |
| AV-13 | **Under the tiles, how the picked one sounds**: its line (the first sentence in bold) and one example, “Did last night’s backup work?” with the answer in that voice, as two chat bubbles with Dusty in that outfit, labelled “How it sounds”. The examples are UI copy in `packages/client` (`agentTalkSample`), written to match `AGENT_VOICES`: change them together. | Seeing an answer is clearer than imagining what “technical” or “mysterious” sounds like. |
