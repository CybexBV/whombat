# Settings as one list of pages (STP)

John, 2026-11-28: “The Settings page(s) is too complicated and lot's of is unclear to where we can find things.” The
research found settings sorted by who owns them (You, the assistant, This Whombat) and then hidden behind tabs, an
Overview and an About that held unrelated things (Wi‑Fi under Overview, updates and the address under About), the same
setting in two or three places (Tailscale, Notifications, Screens, Usage, the phone sign-in, the AI split over three
pages), an Advanced drawer of ordinary things (skills, the audit log, diagnostics), up to five levels (home → group →
tab → section → fold) and two “quiet hours” that meant different things. John accepted the proposal drawn for him (a
clickable mockup of the list and its pages) and asked for it to be built. The shared model is
`packages/client/src/settingsPages.ts`.

| # | Decision | Why |
|---|---|---|
| STP-01 | **Settings is one list of eighteen pages under four headings**, the same on the web and the phone: **You** — Profile · Notifications · Look and language · Sign-in and security; **the assistant by its name** — {Name} · AI and model · What {Name} may do · Skills and prompts; **Connected** — Connections · Shared links; **This Whombat** — How it’s doing · Network and access · Backups · Updates · Screens · Voice and devices · News and weather · Help and about. Each row has an icon, its name and one line on what it holds. Shared links shows on a box, News and weather where the Whombat answers it, Screens where it has a screen. | Pages named by what people come looking for, not by who owns the setting. |
| STP-02 | **Every setting has one home.** Tailscale, your address and Whombat Link are Network and access's; voice typing, Bluetooth and the hardware Voice and devices'; updates, when it may restart and the agents' updates Updates'; remote help, Report a problem, Diagnostics, the version and What’s new Help and about's; the theme, moving faces and the language Look and language's; your phones and computers, passkeys, the Phone app and the audit log with the signing keys Sign-in and security's; the AI sign-in, the model and effort and the AI programs AI and model's; Skills and Prompts together; Running How it’s doing's. Usage stays a place of its own, linked from AI and model. | Two doors to one setting made people wonder which one counts. |
| STP-03 | **Two levels: the list, then a page you scroll.** No tabs inside a page and no Advanced page. A large editor that was a page of its own stays one, opened from a row with a chevron on its page, with Back to that page (`&part=`): Sign-in and security's Phone app and Audit log and signing keys, {Name}'s Memory, Looks ahead and Council, AI and model's AI on this Whombat, How it’s doing's Running. Expert options sit at the bottom of their topic's page under **More options**, folded. | Tabs and drawers hid where things were; a chevron says plainly that there is more behind a row. |
| STP-04 | **Search at the top of the list** (“Search settings”) filters the rows as you type, matching each page's name, its line and its own search terms, which hold the older names (overview, about, advanced) so the old way of looking still finds things. No match says “No setting matches “…”.” | People search for the word they remember, often the old one. |
| STP-05 | **What needs you shows above the list**, one row per thing (the worst first, as This Whombat's Overview listed them), opening the page that fixes it. | The Overview's NEEDS YOU had to be found first. |
| STP-06 | **Addresses**: a page is `/settings?tab=<page>`, a detail page `&part=<detail>`. Every older Settings address redirects to its page (`olderSettingsPlace`, with its `#place` kept, This Whombat's old hashes picking the page that holds that part now); `?tab=advanced&part=spend` stays Usage's address. The server's links, the assistant's settings map and the phone's deep links keep their older addresses so apps from before still open them; only the words that say where a setting is (“Settings → Network and access”) change. | Nothing anyone saved or was sent stops working, and older apps keep their links. |
| STP-07 | **The two quiet times are named apart**: Notifications keeps **Quiet hours** (no alerts at night); the window for updates and restarts is **When it may restart**, on Updates. | Same words, different things, on pages far apart. |
| STP-08 | **On the web the list and the page sit side by side** on a wide screen (`/settings` alone opens Profile beside the list); at a phone's width `/settings` is the list and a page has Back to Settings. On the phone the Settings tab is the list; each row opens its page. | The whole map stays in view while you browse. |

## Supersedes

- `settings-groups.md` STG-01, STG-02 and STG-13 (the groups and Advanced), STG-11 (Spend in Advanced).
- `final-settings-vault-files-usage.md` FSV-01 (the home with Often used and the groups) and FSV-02.
- `settings-phone-link.md` SPL-01 (Often used), SPL-15, SPL-16 (the home's group lines), SPL-22 (Connections as a group),
  SPL-23 in part (Phone app is Sign-in and security's detail page), SPL-24 (Advanced's rows).
