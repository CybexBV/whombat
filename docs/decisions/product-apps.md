# Whombat and Whombat Home apps

18 December 2026. A person can install either product on its own. Both use the same Link account and
subscription. Each box decides who has access. A Link account can include both kinds of box.

| # | Decision | Why |
|---|---|---|
| PAPP-01 | Whombat opens the assistant and work. Whombat Home opens the household dashboard, rooms and routines. Each phone app remembers its own selection and owns its links, alerts, widgets and permissions. | Someone joining a household can use it without the assistant. Only the Home app needs background location for presence. |
| PAPP-02 | The apps share libraries and build tools. Each has its own package, signing configuration, version, downloads and release channel. Each Android app follows the channel of its own boxes. | A dashboard fix can reach Home without an update for Whombat. Existing Whombat installations keep their upgrade path. |
| PAPP-03 | Use the same hosted web origin, with Home at `/homebox`. Keep `/homebox/<key>`, invitations, wall links and the existing Whombat routes. Use one account page and protect both products with the existing passkey. | A second sign-in domain would strand browser keys and complicate recovery. |
| PAPP-04 | Start each app with its own local identity. Enrol in Home with an existing passkey or an invitation for the existing person. A first-time person joins with the letters. The cutover has no key transfer or migration period. | A shared passkey can authenticate a new app while keeping each installation’s private data separate. |
| PAPP-05 | Home owns delivery of household alerts. A person may check for Home issues in Whombat’s Inbox. A summary gives no control, cannot subscribe for alerts and opens Home for the next step. | A person with both products can see what needs attention without receiving two alerts. |
| PAPP-06 | Ask about Home from Home. The person reviews what goes to private Chat. Only Home may apply an explicitly confirmed suggestion. Assisted import from Home Assistant uses the person’s authorized sessions. | Either product works alone. A question, a reply or a link grants no standing access between boxes. |
| PAPP-07 | The Home icon puts the paper Whombat face under a roof on the wood background from the room palette. Use the same mark for phone and web installs and household alerts. | A person with both apps can tell them apart at a glance. |
| PAPP-08 | Verify and retain the whole signed passkey list. Prefer known device types to account hints, try unknown boxes only as the current product, and restrict an approved integration to the selected peer. | Enrolling one app must preserve access to the other product without opening an unrelated session. |
| PAPP-09 | Use an explicit Home selector for Home sign-in and downloads. An omitted selector means Whombat. Check the same product on redemption. | A link opened in the wrong app stays usable where it belongs. Existing Whombat links remain valid. |
| PAPP-10 | Mark release notes for Home with `[Home]` and shared changes with `[Whombat and Home]`. Untagged lines belong to Whombat. | An update explains what changed for the person reading it. |
