/**
 * The session protocol's version and capability negotiation (MA-08; contracts 1.0, CT-1260, Whombat hermes-engine.md
 * HE-52): one rule — a client and a box speak the same major, or they don't talk.
 *
 * `hello.versions` names the majors a client speaks (one); the box answers `welcome` with its version when it speaks
 * that major, and otherwise `error{unsupported_version}` with `UnsupportedVersionDetails` and closes. `whoMustUpdate`
 * says which side is behind, and the client says so in plain words (`VERSION_REFUSAL_COPY`). Within a major, minors
 * differ freely: a newer minor only adds (CT-14), and an op a box doesn't have yet is `unknown_op`. There are no
 * feature lists, API levels or windows.
 */
import { coreTranslator } from '@whombat/core/i18n';
import { z } from 'zod';
import { SESSION_MAX_CAPABILITIES } from '../limits.js';

export const ProtocolVersion = z.object({
  major: z.number().int().min(1).max(65_535),
  minor: z.number().int().min(0).max(65_535),
});
export type ProtocolVersion = z.infer<typeof ProtocolVersion>;

/**
 * Session protocol minor (major 5) for moving Home Assistant's alarm panel onto Whombat's alarm: the alarm settings'
 * `trial` (arms, watches and tells, never sounds a siren) and `haPanels`, `alarmPanels` on `house.haAutomations.read`,
 * and `house.haAutomations.alarmPanel` (owner only). Below it the settings leave both out and a save keeps them.
 */
export const HOUSE_ALARM_MOVE_MINOR = 82;

/**
 * Session protocol minor (major 5) for Home or Away from a phone that may be locked: `house.presence.reporter.set`
 * registers a presence-only key for this device and house, and a session opened with that key (welcome channel
 * `presence`) may only send `house.presence.set`, which then answers with the house's circle too. Older boxes have
 * no such op: the phone reports with its own key while it is unlocked.
 */
export const HOUSE_PHONE_PRESENCE_MINOR = 83;

/**
 * Session protocol minor (major 5) of room screens that show the owner's doors, whole-house scenes and calendar and open
 * a picked door without a PIN, camera stills from any House engine, and House's own desk widgets (`house:` refs, which
 * a box leaves out of an older app's screens). Whombat house-wall-screens.md.
 */
export const HOUSE_WALL_SCREENS_MINOR = 78;

/**
 * Session protocol minor (major 5) with Whombat House without Home Assistant: `house.ha.needs`, `house.ha.pause` and
 * `house.ha.remove` (owner only), a House source's `paused` and `retired`, and a removed Home Assistant's kept source in
 * the settings' sources. Apps below it get `not_found` from these ops and never see a kept source.
 */
export const HOUSE_SWITCH_OFF_MINOR = 76;

/**
 * This package's session protocol version: major 5 since contracts 4.0 (Whombat report-trackers.md): one tracker's
 * operations, kinds and tools became every report tracker's (`tracker.item`, `tracker.update`, `tracker.decide`, the
 * `tracker` trigger and steps, `tracker_item` and `tracker_read`), and the feedback's connected-system source went
 * (`feedback.moveSource`, `feedback.setSourceToken`, `feedback.replyToReporter`, a report's `external`). A 3.x app or box
 * (major 4) and a 4.0 one refuse each other with `unsupported_version`. Major 4 was contracts 3.x (CT-1540; Whombat one-person.md OP-14): a
 * Whombat is one person's and the agent has no computer, so session operations went (`enroll.invite.*`,
 * `enroll.reenroll.*`, `admins.*`, `presence.*`, `members.*`, `computers.*`, `agent.setCredentialSource`,
 * `signins.org*`, the skills' share ops), others changed meaning (the screen sign-in without an email, the backup's
 * `settings` category, `HostInfo.services`) and `services.*` came. A 2.x app or box (major 3) and a 3.0 one refuse each
 * other with `unsupported_version`. Major 3 was contracts 2.x (CT-1432; Whombat hermes-skills.md HSK-14):
 * Settings → Skills runs on Hermes's own skills, hub and scanner, so session operations went (`skills.importPreview`,
 * `skills.importCommit`, `skills.stage` and its `skill-archive` upload, Whombat's own `skills.hubSearch`) and the
 * library's answer changed meaning. A 1.x app or box (major 2) and a 2.0 one refuse each other with
 * `unsupported_version` and say who must update, through the same check as any other mismatch. Major 2 was contracts
 * 1.x (CT-1260; its minor 1 since 1.1, CT-1310), major 1 contracts 0.x. The minor counts additions within the major:
 * minor 1 (contracts 3.1) brought voice typing (`voice.*`, the `dictation` upload); minor 2 (contracts 3.7) the screens'
 * `photo` and `board` views and widgets of the person's own accounts (`account:` refs), which a box sends only to a
 * session at minor 2 or later (Whombat desk-display.md DK-161); minor 3 (contracts 3.8) settling threads
 * (`chats.settle`, `chats.settleFinished`, the `chat.settled` frame) and the Hermes version in the appliance's status;
 * minor 4 (contracts 3.9) automations made by talking to the agent: the `automation_plan` card and
 * `automations.acceptPlan` / `declinePlan` (Whombat automation-chat.md); minor 5 (contracts 3.10) a thread that settled
 * when the problem the assistant looked into went away (`ThreadSettle.how` `resolved`, Whombat look-research.md); minor 6
 * (contracts 3.12) tracker feature requests put to the person: the `feature_request` card and `tracker.decide` (Whombat
 * report-trackers.md TA-44, TA-45); minor 7 backups v2: `backup.overview`, a paged `backup.checkpoints`,
 * `backup.letAssistantSetUp`, and a backup file's upload without the whole file's sha256 up front, which an app leaves
 * out only for a box at minor 7 or later (Whombat backup-options.md CT-1690…CT-1699); the passkey as the key to the
 * backups (`backup.passkeyKey.set` / `remove`, `backup.paperCopy.confirm`, `backup.findKits`, the summary's
 * `bringBack`; backup-passkey.md CT-1670…); what a backup left out and why a restore stopped (the summary's and a
 * backup's `incomplete`, the restore state's `reason`; CT-1700…); and getting one thing back from a backup
 * (`backup.look`, `backup.lookContents`, `backup.lookBring`, `backup.lookClose`; backup-look.md BKO-40…); minor 8
 * (contracts 3.16) the restore state's `newPassword` (who can change the backups' password after a lost or stolen
 * Whombat) and names of up to 80 characters on a kit found on the network (Whombat backup-passkey.md BPK-15…);
 * minor 10 (contracts 3.18) shared links: `shares.preview`, `shares.create`, `shares.list`, `shares.stop` and
 * `shares.stopAll` (Whombat share-links.md); minor 11 (contracts 3.20) Code, the place for software work: `chats.place`,
 * the `chat.placed` frame and a thread's `place`, `code` and `work` (Whombat one-chat.md). In major 5, minor 1 is the
 * local claim's proof round (`enroll.claim.local.prove`): an app names the person only to a box that proved it knows
 * the letters on its screen, and a box refuses an app below it (`claim_update_app`; Whombat whombat-link.md); minor 2 is
 * the claim link in a page's `hello` at the box's own address (`hello.claimLink`), for the places an unclaimed box keeps
 * for the visitor who has it (Whombat own-address.md); minor 3 is automations started by incoming mail: the `mail` trigger,
 * run trigger and list source, the `connection_actions` step and an agent step's `proposeActions`, which a box sends as
 * they are only to a session at minor 3 or later (Whombat automation-recipes.md), plus the agent's optional
 * `backgroundModel` (`agent.update` `runtime.backgroundModel`, Whombat model-effort.md), on-request server disk
 * usage (`hosts.diskUsage`), and the opt-in Dutch voice plus `removing` voice model state (Whombat desk-display-talk.md);
 * minor 4 is Find My as a connection of its own: the `findmy` trigger, run trigger and list source, which a box sends as
 * they are only to a session at minor 4 or later, the catalog's `needs_mac` reason, a select field's own `options` and
 * a page tab's `server` (docs/archive/implementation/macos/findmy-connection.md); minor 5 is a Find My timeline: the
 * `connections.findMyTimeline…` operations and a Find My connection's Timeline tab, which a box shows only to a session
 * at minor 5 or later (docs/archive/implementation/macos/findmy-timeline.md); minor 6 (contracts 4.16) is own names: an address
 * the person chose or changed (`ownAddress.check`, `ownAddress.rename`, the summary's `leaving`, `address_moved`), and
 * own-address hosts outside the three-word `box.`/`dev.` shape, which a box names only to a session at minor 6 or later
 * (Whombat own-address.md); minor 7 is a page for each account (Google, Microsoft 365, Email, GitHub, Website
 * feedback): `things.page` answers for them and their things open it, which a box says only to a session at minor 7 or
 * later (Whombat connection-dashboards.md); minor 8 is a 1Password vault kept in step with the Vault: the catalog's
 * `onepassword` entry (the use `vault`, the check kind `onepassword`), the `connections.onePassword…` operations,
 * `connections.disconnect`'s `vaultEntries`, a Vault entry's `source` and the Inbox's `onepassword_removals` button,
 * which a box offers only to a session at minor 8 or later (Whombat onepassword-sync.md); minor 9 is monitoring:
 * incidents, a thing's history and week, keeping things quiet and server alert limits (Whombat monitoring.md); minor 10
 * is Looks ahead: `looksAhead.get` and `looksAhead.update`, which an app asks only of a box at minor 10 or later (Whombat
 * looks-ahead.md); minor 11 is reports to the Whombat Team (`teamReports.*`, Whombat team-reports.md); minor 12 expands
 * Looks ahead with `looksAhead.checkNow`, incoming mail checks, standing rules and recent checks (Whombat looks-ahead.md);
 * minor 13 is the owner's “Check for updates” (`appliance.update.check`, Whombat check-for-updates.md); minor 14 is
 * Looks ahead's “Keeping an eye on”: the view's `matters`, `looksAhead.update`'s `removeMatter`, and a recent check's
 * `of`, `count` and `picked` (Whombat looks-ahead.md); minor 15 is pages by time of day and moments on screens: a
 * page's `show`, `desk.screen.addPage`, a screen's `doorbell` choice, a grid's `spotlight` and a screen elsewhere's
 * `timeZone` (Whombat desk-display.md); minor 16 is the weather and local news: the burrow's `place`, `place.find`,
 * `place.set`, `news.sources`, `news.setSources` and `news.addSite`, and the screens' `weather` and `news` widgets and
 * `weather` view, which a box sends only to a session at minor 16 or later (Whombat weather-news.md); minor 17 brings
 * unsolicited Looks ahead findings into the Inbox (`NeedsYouKind` `ahead`, `looksAhead.promote`, `looksAhead.feedback`,
 * and `LooksAheadCheckItem.inboxItemId`; Whombat looks-ahead.md); minor 18 adds `t3Review.maxRounds` (1–3 review
 * rounds) to `AutomationRecipe.t3Review` (Whombat report-trackers.md); minor 19 is more news: up to 30 sources,
 * `news.browse` and `news.importSites`, a source's `kind` and a suggestion's `topic` (Whombat weather-news.md); minor 20
 * allows up to 10 review rounds (`t3Review.maxRounds` 4–10, where minor 18 took 1–3; Whombat report-trackers.md); minor
 * 21 adds multi-language support (`Preferences.locale`, optional `locale` on claim requests; Whombat i18n.md); minor 22
 * is the look-after release: Open to the internet (`things.exposure`, Whombat internet-exposure.md); app updates: a
 * Docker container's `app` (what Whombat knows about updating it as a Compose app), an ended task's `apps`, the
 * `hosts.manage` op `app.update` and its answer's `approvalNumber` (Whombat app-updates.md); what changed on a thing in
 * its history (`ThingHistory.changes`) and settings copies (`ThingPage.settingsCopy`, `things.settingsCopy`; Whombat
 * outside-changes.md); automations that act without AI: the `run_action` step, the
 * `home_state` and `protect` triggers and run triggers, `limits.cooldownMinutes` and the `act` tag, which a box sends
 * as they are only to a session at minor 22 or later (Whombat direct-automations.md); Windows PCs as
 * servers: a server's `windows` platform and os family and its `windows` block, which a box sends only to a session at
 * minor 22 or later (an older one sees a standard server), and an enrollment's `installCommandWindows` (Whombat
 * windows-servers.md); the copy of
 * the backups somewhere else: `backup.offsite`, `backup.setOffsite`, `backup.removeOffsite`, `backup.copyOffsite`, the
 * backup summary's `offsite`, the recovery material's `offsite` (sent only to a session at minor 22 or later, which
 * reads it) and `backup.adopt`'s `from` (Whombat offsite-copy.md); What's protected and restore tests (`protected.get`,
 * `restoreTests.*`, a guest's `restoreTest`; Whombat backup-trust.md); minor 23 is the owner's “When to update”:
 * `appliance.update.window`, the update status's `window` and `waiting.until`, and `appliance.update.install` for an
 * update waiting for the window (Whombat update-window.md); minor 24 is members and channels: `channels.*`,
 * `members.*`, `enroll.invite.check` and `enroll.invite.accept`, the `invite` link (`/join`) and `enrolled_via`
 * `invite`, the conversation kind `channel`, the `channels.changed` and `channel.settled` events and a membership's
 * `role` and `access`, which a box sends only to a session at minor 24 or later (an older app gets no channel and no
 * member session; Whombat members-channels.md); minor 25 is your passkey: `personalPasskey.begin`, `.register`,
 * `.record` and `.link`, `boxPasskey.enroll.begin`'s `personalRpId`, and the passkey ops a member may use (Whombat
 * one-passkey.md); minor 26 is who sees which channel: a channel's `visibility`, `memberIds` and `working`, the bodies'
 * `visibility` and `memberIds`, admins (`admin` on a membership and a channel's person, a member's and an invitation's
 * `role` and `channelIds`, `members.setRole`, `members.setChannels`, `ADMIN_SESSION_OPS`) (Whombat members-channels.md);
 * minor 27 is pushes for what the person isn't looking at: `viewing.set`, a channel's own `notify` and
 * `channels.setNotify`, and the notification kind `message` (Whombat notifications.md); minor 28 is automations started
 * by a help desk: the `helpdesk` trigger and run trigger, which a box sends as they are only to a session at minor 28
 * or later (Whombat freshworks.md); minor 29 is ignoring an agent's question (`messages.ignore`), which an app offers
 * only on a box at minor 29 or later (Whombat dusty-replies.md); minor 30 is Whombat Finance: the owner's books
 * (`finance.*`), the `finance-document` upload target and download resource, and the `finance.changed` event, which a
 * box sends only to the owner's session (Whombat finance.md); minor 31 is looking up a business's Dutch address by its
 * postcode and house number (`finance.addressFind`), which an app asks only of a box at minor 31 or later (Whombat
 * finance.md); minor 32 is Finance's documents in Files: `finance.archiveTree`, `finance.archiveList` and the upload
 * purpose `keep`, which an app uses only on a box at minor 32 or later (Whombat finance.md); minor 33 is Finance's To do,
 * figures and VAT answer: `finance.todo`, `finance.overview`, `finance.entriesSetVat` and a dossier's `payment`, which
 * an app uses only on a box at minor 33 or later (Whombat finance.md); minor 34 is a private invoice: the dossier action
 * `private` and a dossier's `private`, which an app offers only on a box at minor 34 or later (Whombat finance.md); minor
 * 35 is a test run of a mailbox for Finance (`finance.mailSourcesTrial`, `finance.mailSourcesTrialGet`,
 * `finance.mailSourcesTrialStop`), which an app offers only on a box at minor 35 or later (Whombat finance.md); minor
 * 36 is Finance's bank-line guards (`origin`, `edited`, live `look` reasons, bank-line notes and the *Book all* flag);
 * minor 37 is *Pays an invoice* (`finance.bankPayItems`, `finance.bankPayItem`, `canPaysItem`, `readyNotes`, and the
 * tap's `look` reasons), which an app offers only on a box at minor 37 or later (Whombat finance.md); minor 38 is
 * numberless documents and accepted twin pairs; minor 39 is legal form, VAT filing, roles and own transfers; minor 40
 * is quick answers on bank lines, the list for your accountant and the 14-day waiting reminder; minor 41 is a business
 * recognised by its address (`matchByAddress`, the routing rule `buyer_address`); minor 42 is Whombat House for the owner
 * (`house.*` ops, `house.watch`, and the ephemeral `house` realtime topic; apps below minor 42 get no House); minor 43
 * is Finance for an eenmanszaak (the `nl_eenmanszaak` chart template, `private_withdrawals` and `private_deposits`
 * account roles, and *Money to you* / *Money from you* quick answers on bank lines); minor 44 is Finance's year-end
 * checklist (`finance.yearEnd`, `finance.yearEndSave` and To do's `yearEnd`); minor 45 is the ECB's reference rates
 * for invoices in another currency; minor 46 is Whombat House for members (`house.permissions.set`, `house.changed`,
 * member allowlist for House ops, and the `house` backup category; apps below minor 46 get no House for members and no
 * `house` category in backup lists); minor 47 is the owner's Home Assistant inventory (`house.inventory.*`, owner
 * only); minor 48 adds Whombat scenes (`house.scenes`, `house.scene.set`, `house.scene.remove`, `house.scene.run`,
 * per-room All off, and room scene lists); minor 49 adds Whombat House presence (`house.presence`,
 * `house.presence.set`, `spot`, `people`), house alerts (`alerts`, `coldWatch`, `house_alert` pushes and `HouseLink`),
 * and camera stills (`house.image` via export stream); minor 50 adds Whombat House room screens (`house.roomScreens.*`,
 * `screen.house.*`, `welcome.screenKind`, room-screen enrollment via `enroll.display.status`, and read-only room-scoped
 * `house` subscriptions); minor 51 adds House setup preview (`house.preview`), initial `deviceClasses` on
 * `house.setup`, and Beaufort wind force (`windBft`) on outside weather; minor 52 is overdue sales invoices and tax, KVK and
 * accountant-handover dates (`finance.deadlinesList`, `finance.deadlinesSet`, `finance.deadlineFilerSet`, To do
 * `overdue_invoice` and `deadline` items, `only=overdue|deadlines`, and Overview's `nextDeadline` and
 * `overdueSalesCount`);
 * minor 53 is Whombat House's native house service setup (`house.native.*` ops and the `house-setup-file` upload
 * target for large setup file imports; owner only); minor 54 is the streamed period package for the accountant
 * (`finance.exportsPackage`); minor 55 is Whombat House's alarm mode (`house.alarm.get`, `house.alarm.set`,
 * `arm_night`); minor 56 is moving Home Assistant automations, scripts, scenes and helpers into Whombat
 * (`house.haAutomations.*`, owner only); minor 57 is moving devices off Home Assistant (`house.move.*` ops, `moveOffer`
 * on device detail and inventory, and `kind: 'house'` automation triggers and steps; owner only); minor 58 is Whombat
 * House's Apple Home bridge (`house.appleHome*` ops; owner only); minor 59 is House history, energy figures, and
 * importing Home Assistant's long-term hourly statistics (`house.history`, `house.energy`, `house.history.import`,
 * `house.history.imports`); minor 60 wires house automations into Whombat's one Automations list
 * (`AutomationDefinition.house`, `Automation.house`, `house` source/trigger/step kinds, and `house.automations.*` ops for
 * helpers, sequences, presence and house automation watch checks; owner only); minor 61 is dated VAT schemes
 * (`standard`, `kor`, `exempt`), gross purchase drafting, no-input-VAT reverse charge and scheme-aware VAT reporting;
 * minor 62 is Finance's receipts with their payment and own money (`FINANCE_RECEIPTS_MINOR`); minor 63 lets members
 * list and run the scenes they may use (`house.scenes`, `house.scene.run`); minor 64 shows when a house automation
 * can turn an alarm off (`Automation.house.canDisarm`, the plan card's and page's line), and only apps from it may
 * turn one on; minor 65 is Finance's bank link (`finance.bankLinks`, `finance.bankLinkSave`, `finance.bankLinkRead`,
 * `finance.bankLinkRemove`, `finance.bankLinkAccountRemove` and To do's `bankLinks`); minor 66 is a business
 * recognised by its full legal name alone (the routing rule `buyer_legal_name`);
 * minor 67 is re-matching payments after their invoice is booked and the double check on costs
 * (`FINANCE_REMATCH_MINOR`: `finance.purchasePair`, the `same_purchase` reason, refusal and list items, and the cost
 * answers' names in a draft's origin); minor 68 is the cost answers *Receipt lost* and *No receipt for this kind*
 * (`FINANCE_COST_ANSWERS_MINOR`); minor 69 extends house automations with light white levels, trigger ids and
 * `trigger` conditions, calendar `months` on time checks, live reading `parts` on notify steps, and `source` on
 * `set_media`; minor 70 is the screens' Software page (the `software` widget and its `flows` view); minor
 * 71 is opt-in per-business AI reading for receipt photos and unreadable PDFs (`FINANCE_AI_READING_MINOR`); minor 72 is a VAT return
 * marked filed, its settlement and payment, and *Set aside* (`finance.vatFiling`, `finance.vatFile`,
 * `finance.vatFilingUndo`, `finance.taxAssessments`, `finance.taxAssessmentSet`, `finance.dossierArrival`,
 * `finance.dossierArrivalSet`); minor 73 is the Dutch ICP listing (`finance.reportsIcp`), VAT threshold counters
 * (`finance.reportsThresholds`, KOR €20,000, EU-KOR €100,000 + quarterly turnover report, €10,000 distance sales,
 * €50,000 ICP goods), crossing-sale `look` reason, Overview threshold notes, and the `icp` period-package section;
 * minor 74 is the same answer for a supplier's other invoices that wait for “Which business?”
 * (`FINANCE_SAME_SUPPLIER_MINOR`: `finance.dossiersSameSupplier` and `sameSupplier` on a dossier's answer); minor
 * 75 adds optional `noDraftReason` on Finance's To do items for a `ready` dossier without a draft
 * (`FINANCE_NO_DRAFT_REASON_MINOR`), omitted below it;
 * minor 76 (`HOUSE_SWITCH_OFF_MINOR`) is House without Home Assistant: what still needs it (`house.ha.needs`), pausing
 * it (`house.ha.pause`), removing it safely (`house.ha.remove`), a source's `paused` and `retired`, and the inventory's
 * device left partly in Home Assistant by a move;
 * minor 77 is Whombat House wiring (`HOUSE_WIRING_MINOR`: lock actions moved out of imported Home Assistant scenes into
 * automation steps, `scene_locks_to_steps` and `scene_locks_not_allowed`);
 * minor 78 (`HOUSE_WALL_SCREENS_MINOR`) is room screens with the owner's doors, whole-house scenes and calendar, a
 * door opened from the screen without a PIN (`screen.house.door`), camera stills from any House engine, and House's
 * own desk widgets (`house:` refs);
 * minor 79 (`HOUSE_ENERGY_PICKS_MINOR`) adds Whombat-owned energy meter picks (`house.energy.picks`,
 * `house.energy.candidates`, `house.energy.picks.set`; owner only);
 * minor 80 (`HOUSE_HEATING_MOVES_MINOR`) adds Move all matched (`scope: 'matched'`, `stayingDevices`), Nibe coil
 * matching with owner confirmation (`coil_address`, `owner_confirm`, `owner_confirmation_required`, `ownerConfirm`),
 * NibeGW guided gateway handover (`handover`, `gatewayPreviousTarget`), and `house.native.configure` (Nibe read-only
 * side-by-side relay and KNX setpoint-shift step calibration);
 * minor 81 is UniFi Protect inside House (`HOUSE_PROTECT_MINOR`: live Protect state and events, `smart_detection`
 * capability name key, and moving Home Assistant's `unifiprotect` devices onto the Protect engine with
 * `nativeIntegration: 'unifi_protect'`);
 * minor 82 moves Home Assistant's alarm panel onto Whombat's alarm (`HOUSE_ALARM_MOVE_MINOR`: the alarm's `trial` and
 * `haPanels`, `alarmPanels` on `house.haAutomations.read`, and `house.haAutomations.alarmPanel`);
 * minor 83 is Home or Away from a locked phone: `house.presence.reporter.set` registers a presence-only key, whose
 * sessions (the welcome's `presence` channel) may only report Home or Away (`HOUSE_PHONE_PRESENCE_MINOR`);
 * minor 84 (`HOUSE_IMPORT_LEFTOVERS_MINOR`) adds trigger-device alert parts (`trigger_device`), button event kinds
 * (`lastEventKind`, `eventTypes`), additional helper kinds (`select`, `text`, `datetime`, `schedule`, `number_reset`,
 * dynamic `input_datetime` time bounds), sequence plain-words `summaries` on `house.automations.sequences`, and `or`
 * group `checks` in `HouseHaSummaryCondition`;
 * minor 85 (`HOUSE_SETUP_FIRST_MINOR`) makes House setup native-first: `house.preview` lists running native
 * integrations (`nativeSources`) and their rooms first and marks catalog connections (Home Assistant, Victron,
 * Protect) as optional imports (`selected: false`), while older sessions keep the previous catalog-only preview;
 * minor 86 (`FINANCE_PAYMENT_PAIRS_MINOR`) is a payment and the one invoice it pays booked in one tap:
 * `finance.bookPair`, and To do's `pair` and `paidFrom`.
 */
export const HOUSE_WIRING_MINOR = 77;

export const HOUSE_ENERGY_PICKS_MINOR = 79;

/**
 * Session protocol minor (major 5) for heating and moving tools: Move all matched (`scope: 'matched'`,
 * `stayingDevices`), Nibe coil-address matching with owner confirmation (`ownerConfirm`, `coil_address`,
 * `owner_confirm`, `owner_confirmation_required`), NibeGW guided handover (`handover`, `gatewayPreviousTarget`), and
 * live native instance settings (`house.native.configure`, plus `protocol`, `gatewayHost` and `relay` on
 * `HouseNativeInstanceSummary`). Older sessions omit these fields and do not offer `scope: 'matched'` or Nibe relay.
 */
export const HOUSE_HEATING_MOVES_MINOR = 80;

/**
 * Session protocol minor (major 5) extending house automations and Home Assistant migration with trigger-device alert
 * parts, button event kinds, additional helper kinds (`select`, `text`, `datetime`, `schedule`, `number_reset`,
 * dynamic time-window helper bounds), plain-words sequence `summaries`, and expanded `or` group summary `checks`.
 */
export const HOUSE_IMPORT_LEFTOVERS_MINOR = 84;

/**
 * Session protocol minor (major 5) for native-first House setup: `house.preview` includes `nativeSources` and tags
 * native rooms and groups with `nativeInstanceId`, and marks catalog connections (Home Assistant, Victron, Protect) as
 * optional imports (`selected: false`). Older sessions omit `nativeSources` and keep catalog sources selected.
 */
export const HOUSE_SETUP_FIRST_MINOR = 85;

/**
 * Session protocol minor (major 5) for the unified `app.whombat.com` entry point and Whombat purpose/accent identity
 * (`burrows.setPurpose`, `Burrow.purpose`/`accent`, `app.whombat.com` door/passkey origins). Older boxes stay usable
 * without purpose metadata and keep working on their own pages.
 */
export const UNIFIED_APP_MINOR = 87;

// Written as plain numbers: the release build reads this line from the server bundle to know what the box speaks.
export const SESSION_PROTOCOL: ProtocolVersion = { major: 5, minor: 87 };

/**
 * Session protocol minor (major 5) whose box takes `messages.ignore`: the apps show “Ignore” after an agent's question's
 * quick replies only there.
 */
export const IGNORE_QUESTION_MINOR = 29;

/**
 * Session protocol minor (major 5) that reads automations started by a help desk (Freshdesk, Freshservice): the
 * `helpdesk` trigger and run trigger. An older app sees such an automation as one it can't read.
 */
export const HELPDESK_MINOR = 28;

/**
 * Whombat Finance (Whombat finance.md): an app offers the Finance place and its settings page only for a box at this
 * minor or later whose owner turned Finance on; an older box answers its ops with `unknown_op`.
 */
export const FINANCE_MINOR = 30;

/**
 * Session protocol minor (major 5) whose box looks a Dutch address up by its postcode and house number
 * (`finance.addressFind`): a business's form asks for those two there, and for the whole address on an older box.
 */
export const FINANCE_ADDRESS_MINOR = 31;

/**
 * Session protocol minor (major 5) whose box shows Finance's documents in Files (`finance.archiveTree`,
 * `finance.archiveList`) and keeps a document that isn't an invoice (upload purpose `keep`): the apps show the Finance
 * folder in Files only there.
 */
export const FINANCE_FILES_MINOR = 32;

/**
 * Session protocol minor (major 5) whose box gathers Finance's work in one list and says how each business is doing
 * (`finance.todo`, `finance.overview`), answers a line the VAT return waits on (`finance.entriesSetVat`) and names a
 * document's payment: the Finance place shows To do and the figures there, and its older tabs on an older box.
 */
export const FINANCE_TODO_MINOR = 33;

/**
 * Session protocol minor (major 5) whose box takes the dossier action `private`: an invoice for none of the owner's
 * businesses is put aside, and its supplier's next ones that name none of them are left alone. The apps offer
 * “Private” only there.
 */
export const FINANCE_PRIVATE_MINOR = 34;

/**
 * Session protocol minor (major 5) whose box runs a test of a mailbox for Finance: it reads the newest mail the way
 * Finance would and keeps nothing (`finance.mailSourcesTrial`, `finance.mailSourcesTrialGet`,
 * `finance.mailSourcesTrialStop`). The mailbox dialog offers “Test run” only there.
 */
export const FINANCE_MAIL_TRIAL_MINOR = 35;

/**
 * Session protocol minor (major 5) whose box guards Finance's bank-line drafts: a draft's `origin` and `edited`, To do's
 * and the Bank tab's `look` reasons and notes, the *Book all* flag and its `needs_look` refusal. Below it the new fields
 * are left out and the web sends no flag.
 */
export const FINANCE_GUARDS_MINOR = 36;

/**
 * Session protocol minor (major 5) whose box offers *Pays an invoice* (`finance.bankPayItems`, `finance.bankPayItem`,
 * `canPaysItem`, `readyNotes` and the tap's live `look` reasons): the web offers the tap only there, and older sessions
 * omit the minor-37 fields.
 */
export const FINANCE_PAYS_ITEM_MINOR = 37;

/**
 * Session protocol minor (major 5) where documents without a number (receipts and numberless invoices) open items under
 * `<counterpartyId>:~<dossierId>`, numberless and cross-kind twins are caught and accepted in pairs, and pending twin
 * drafts carry the `pending_twin` `look` reason. Below it new optional fields and `pending_twin` are left out.
 */
export const FINANCE_NUMBERLESS_MINOR = 38;

/**
 * Session protocol minor (major 5) for Finance legal form, VAT filing, roles and own transfers: `formKind`,
 * `vatFiling`, `vatCashScheme`, `skippedRoles`, the `transit`, `vat_settlement` and `vpb_payable` roles, optional
 * `vat.due` on Overview, the To do business setup strip, the owner-only `finance.bankAnswer` op (`own_transfer`), and
 * release B's `look` reasons and bank-line notes. Below it new fields, roles, reasons and notes are left out and
 * `kor`/`exempt`/`unity` businesses get `vat: null` on Overview.
 */
export const FINANCE_FORMS_MINOR = 39;

/**
 * Session protocol minor (major 5) whose box books an invoice in another currency than the books' euros at the ECB's
 * reference rate: a draft's `fxDate`, the `ecb_rate` ready note, `finance.dossiersGet`'s `ecbRate` and
 * `finance.proposalsUpdate`'s `fxRate`. Below it the new fields and note are left out and the web sends no `fxRate`.
 */
export const FINANCE_ECB_RATES_MINOR = 45;

/**
 * Session protocol minor (major 5) for Finance quick answers, the "For your accountant" list and the 14-day waiting
 * reminder: `finance.bankAnswers`, `finance.bankAnswer`'s new answer kinds (`vat`, `vpb`, `payroll`, `current_account`,
 * `for_accountant`, `decide_later`), `finance.reportsAccountant`, CSV `'accountant'`, `finance_report` `'accountant'`,
 * `waitingSince`, `canAnswer`, `paidByOtherAnswer`, To do's `only=bank` filter, Overview's waiting/BV/VAT notes, the
 * VAT report's incoming notes, and C1's live `look` reasons and ready notes. Below it new optional fields, reasons and
 * notes are left out and Inbox rewrites `<business>:waiting_lines` to the Bank tab (minors 30–39).
 */
export const FINANCE_ANSWERS_MINOR = 40;

/**
 * Session protocol minor (major 5) whose box recognises a business by its address: a business's `matchByAddress`, which
 * an app offers only on a box at minor 41 or later, and the routing rule `buyer_address`. Below it the field is left
 * out and the rule is sent as none.
 */
export const FINANCE_ADDRESS_MATCH_MINOR = 41;

/**
 * Session protocol minor (major 5) with Whombat House for the owner (`house.*` API ops, `house.watch`, and the
 * ephemeral `house` realtime topic). Older apps below this minor receive no House and keep the Home Assistant
 * connection page's Controls.
 */
export const HOUSE_MINOR = 42;

/**
 * Session protocol minor (major 5) for Finance eenmanszaak support: the `nl_eenmanszaak` chart template, the
 * `private_withdrawals` and `private_deposits` equity account roles (gated by the rollback release gate), and
 * *Money to you* / *Money from you* (`money_to_you`, `money_from_you`) quick answers on bank lines. Below it the
 * private roles are masked to none and the private quick-answer choices are omitted from `finance.bankAnswers`.
 */
export const FINANCE_EENMANSZAAK_MINOR = 43;

/**
 * Session protocol minor (major 5) for Finance's year-end checklist: `finance.yearEnd` (read), the owner-only
 * `finance.yearEndSave` and To do's `yearEnd` rows. Below it To do leaves `yearEnd` out and the web shows no checklist.
 */
export const FINANCE_YEAR_END_MINOR = 44;

/**
 * Session protocol minor (major 5) with Whombat House for members (`house.permissions.set`, `house.changed`,
 * member allowlist for House reads/actions/For you/watch, and the `house` backup category). Apps below this
 * minor receive no House for members and no `house` category in backup lists.
 */
export const HOUSE_MEMBERS_MINOR = 46;

/**
 * Session protocol minor (major 5) with the owner's Home Assistant inventory (`house.inventory.*`).
 * Older apps below this minor get `not_found` from inventory ops.
 */
export const HOUSE_INVENTORY_MINOR = 47;

/**
 * Session protocol minor (major 5) with Whombat scenes (`house.scenes`, `house.scene.set`, `house.scene.remove`,
 * `house.scene.run`, per-room built-in All off, and `HouseRoomDetail.scenes`). Apps below this minor omit room
 * scenes and receive `not_found` for the scene operations.
 */
export const HOUSE_SCENES_MINOR = 48;

/**
 * Session protocol minor (major 5) for Whombat House presence (`house.presence`, `house.presence.set`,
 * `spot`, `people`), house alerts (`alerts`, `coldWatch`, `HouseLink`), and camera stills (`house.image` over export
 * stream). Older sessions below this minor omit the new optional fields and receive `/house` external links on push tap.
 */
export const HOUSE_PRESENCE_ALERTS_MINOR = 49;

/**
 * Session protocol minor (major 5) with Whombat House room screens (`house.roomScreens.*`, `screen.house.*`,
 * `welcome.screenKind`, and read-only room-scoped `house` subscriptions).
 */
export const HOUSE_ROOM_SCREENS_MINOR = 50;

/**
 * Session protocol minor (major 5) adding House setup preview (`house.preview`), initial `deviceClasses` on
 * `house.setup`, and optional Beaufort wind force (`windBft`) on the House summary's outside weather.
 */
export const HOUSE_SETUP_PREVIEW_MINOR = 51;

/**
 * Session protocol minor (major 5) for Finance overdue sales invoices and tax, KVK and accountant-handover dates:
 * `finance.deadlinesList`, `finance.deadlinesSet`, `finance.deadlineFilerSet`, To do `overdue_invoice` and `deadline`
 * items with `only=overdue|deadlines`, Overview's `nextDeadline` and `overdueSalesCount`, and Inbox items
 * `<business>:overdue_sales` and `<business>:deadlines`. Below it new optional fields and new To do kinds are omitted
 * and Inbox rewrites those reminders to Reports → Open invoices or Finance Overview.
 */
export const FINANCE_DEADLINES_MINOR = 52;

/**
 * Session protocol minor (major 5) with Whombat House's native integration setup
 * (`house.native.found`, `house.native.setupBegin`, `house.native.setupContinue`, `house.native.setupCancel`,
 * `house.native.instances`, `house.native.instanceRemove`, `house.native.deviceRemove`, and the `house-setup-file`
 * upload target).
 */
export const HOUSE_NATIVE_MINOR = 53;

/**
 * Session protocol minor (major 5) for Finance's streamed period package for the accountant (`finance.exportsPackage`,
 * ZIP export stream per quarter or year). Below it the web hides the period package action and the op is absent.
 */
export const FINANCE_PERIOD_PACKAGE_MINOR = 54;

/**
 * Session protocol minor (major 5) for Whombat House alarm mode (`house.alarm.get`, `house.alarm.set`,
 * and `arm_night` on `house.door`). Older apps below this minor do not receive alarm settings ops.
 */
export const HOUSE_ALARM_MINOR = 55;

/**
 * Session protocol minor (major 5) with moving Home Assistant automations, scripts, scenes and helpers into Whombat
 * (`house.haAutomations.*`, owner only). Older apps below this minor get `not_found`.
 */
export const HOUSE_HA_AUTOMATIONS_MINOR = 56;

/**
 * Session protocol minor (major 5) with moving devices off Home Assistant (`house.move.*` ops, `moveOffer` on device
 * detail/inventory, and `kind: 'house'` automation triggers and steps). Older apps below this minor get `not_found`
 * from move ops and do not receive `kind: 'house'` automation definitions.
 */
export const HOUSE_MOVING_MINOR = 57;

/**
 * Session protocol minor (major 5) with Whombat House's Apple Home bridge (`house.appleHome`, `house.appleHome.set`,
 * `house.appleHome.devices`, `house.appleHome.fromHa`, `house.appleHome.unpair`, `house.appleHome.reset`; owner only).
 * Apps below it get `not_found` from these ops.
 */
export const HOUSE_APPLE_HOME_MINOR = 58;

/**
 * Session protocol minor (major 5) with Whombat House history, energy figures, and Home Assistant long-term statistics
 * import (`house.history`, `house.energy`, `house.history.import`, `house.history.imports`). Older apps below this
 * minor get `not_found` from those ops.
 */
export const HOUSE_HISTORY_MINOR = 59;

/**
 * Session protocol minor (major 5) with wired house automations (`AutomationDefinition.house`,
 * `Automation.house`, `house` source/trigger/step kinds, and `house.automations.*` ops for helpers, sequences,
 * presence and house automation watch checks). Older apps below this minor do not receive house definitions.
 */
export const HOUSE_AUTOMATIONS_MINOR = 60;

/**
 * Session protocol minor (major 5) for Finance dated VAT schemes (`standard`, `kor`, `exempt`), gross drafting for KOR
 * and exempt purchases, reverse-charged purchases booked without input VAT for incidental returns, dated-scheme VAT
 * notes on Overview and the VAT report, and dated-scheme live `look` reasons and ready notes. Below it new optional
 * fields and ready notes are left out, `vat` stays null on Overview for current `kor`/`exempt` businesses, and new
 * scheme `look` reasons map to `vat_no_returns` (minors 39–60).
 */
export const FINANCE_VAT_SCHEME_MINOR = 61;

/**
 * Session protocol minor (major 5) for Finance's receipts with their payment and own money (stage 1c): the upload purpose
 * `receipt`, `finance.receiptType`, `finance.itemAnswer`, `finance.bankPayItems`'s `receipts` filter, the `cash` role,
 * a dossier's `receipt` facts, To do's `item` kind with its `itemAsk`, `waitsFor` on `item_not_in_books`, the
 * `item_answer` draft origin and the accountant's `receipt_check` item. Below it each is left out and the apps send
 * none of them.
 */
export const FINANCE_RECEIPTS_MINOR = 62;

/**
 * Session protocol minor (major 5) at which members may list and run the scenes they may use (`house.scenes`,
 * `house.scene.run`). Members never change or delete a scene; an older member app gets `not_found` from both.
 */
export const HOUSE_MEMBER_SCENES_MINOR = 63;

/**
 * Session protocol minor (major 5) whose apps say when a house automation can turn an alarm off
 * (`Automation.house.canDisarm`, also through a sequence it runs). Apps below it can't turn one on: they wouldn't say so.
 */
export const HOUSE_ALARM_AUTOMATIONS_MINOR = 64;

/**
 * Session protocol minor (major 5) whose box links the owner's bank through their own read-only Ponto integration
 * (`finance.bankLinks`, `finance.bankLinkSave`, `finance.bankLinkRead`, `finance.bankLinkRemove`,
 * `finance.bankLinkAccountRemove`) and puts a link that needs the owner on To do (`bankLinks`). The web offers the bank
 * link only there; below it To do leaves `bankLinks` out and a bank-link Inbox item, which such an app has nowhere to
 * show, comes without *Open* and with the words for an older app.
 */
export const FINANCE_BANK_LINK_MINOR = 65;

/**
 * Session protocol minor (major 5) whose box recognises a business by its full legal name with its legal form, wherever
 * the invoice was sent: the routing rule `buyer_legal_name`. Below it the rule is sent as none.
 */
export const FINANCE_NAME_MATCH_MINOR = 66;

/**
 * Session protocol minor (major 5) for re-matching payments once their invoice is booked and Finance's double check on
 * costs: `finance.purchasePair`, the `same_purchase` `look` reason and refusal, the accountant's `possibly_same_purchase`
 * and `cost_answer` items, and the cost answers (`receipt_lost`, `no_receipt_kind`) in a draft's origin. Below it each is
 * left out (a held draft stays in `look`) and the apps send no pair answer.
 */
export const FINANCE_REMATCH_MINOR = 67;

/**
 * Session protocol minor (major 5) for the cost answers on a money-out bank line, *Receipt lost* and *No receipt for this
 * kind*: their choices in `finance.bankAnswers` (with the cost accounts to pick from) and their bodies in
 * `finance.bankAnswer`. Below it the choices are left out and the apps send neither.
 */
export const FINANCE_COST_ANSWERS_MINOR = 68;

/**
 * Session protocol minor (major 5) extending house automations with light `white` levels, trigger ids and `trigger`
 * conditions, `months` on time checks, live reading `parts` on notify steps, and `source` on `set_media`. Older apps
 * below this minor do not receive house definitions using these additions.
 */
export const HOUSE_AUTOMATIONS_EXTENDED_MINOR = 69;

/**
 * Session protocol minor (major 5) for Finance's opt-in per-business AI reading of receipt photos and unreadable PDFs:
 * `finance.aiReadingModels`, `finance.aiReadingSet`, `finance.dossiersReadWithAi`, `finance.receiptDropEarly`,
 * `FinanceAdministration.aiReading`, `FinanceDossier.aiRead`, `FieldEvidence.source` `'ai'`, and `confirmAi` on
 * `finance.dossiersUpdateFields`. Below it each new field is omitted (`'ai'` maps to `'assistant'`) and the apps send
 * none of the new ops or fields.
 */
export const FINANCE_AI_READING_MINOR = 71;

/**
 * Session protocol minor (major 5) for a VAT return marked *Filed* (`finance.vatFiling`, `finance.vatFile`,
 * `finance.vatFilingUndo`), *Set aside* on the Overview (`setAside`, `finance.taxAssessments`,
 * `finance.taxAssessmentSet`), the payment reference's reading on quick answers (`reference`), the VAT items of the
 * list for your accountant and the day a purchase document arrived (`finance.dossierArrival`,
 * `finance.dossierArrivalSet`). Below it the new fields and items are left out and the web hides *Filed*, *Set aside*
 * and the arrival question.
 */
export const FINANCE_VAT_FILED_MINOR = 72;

/**
 * Session protocol minor (major 5) for Finance's ICP listing and VAT threshold counters (`finance.reportsIcp`,
 * `finance.reportsThresholds`, CSV `'icp'` / `'eu_kor'`, `icp` period-package section, Overview `thresholds`,
 * administration ICP/EU-KOR/distance-sales settings, and `kor_threshold_crossed` live `look` reason). Below it new
 * optional fields are left out and `kor_threshold_crossed` downgrades cleanly.
 */
export const FINANCE_ICP_MINOR = 73;

/**
 * Session protocol minor (major 5) for UniFi Protect inside House: live Protect state and event capabilities
 * (including `smart_detection` `nameKey`) and moving Home Assistant's `unifiprotect` devices onto the server's
 * Protect engine (`nativeIntegration: 'unifi_protect'`). Older sessions below this minor omit Protect move offers,
 * matches, and records, and strip `smart_detection` `nameKey`.
 */
export const HOUSE_PROTECT_MINOR = 81;

/**
 * Session protocol minor (major 5) for the same answer for a supplier's other invoices: after the owner's answer to
 * “Which business?” for something bought, a dossier's answer carries the box's offer for the other invoices from that
 * supplier that still wait for it (`sameSupplier`: supplier, answer, the invoices counted), and
 * `finance.dossiersSameSupplier`, sent that offer back, answers those alike. Below it the field is left out and the web
 * offers nothing.
 */
export const FINANCE_SAME_SUPPLIER_MINOR = 74;

/**
 * Session protocol minor (major 5) for Finance To do's `noDraftReason` on a `ready` dossier without a draft: explains
 * why booking drafted nothing (exchange rate, missing account role, rejected draft, reversed booking, …) instead of
 * saying a check failed. Omitted below this minor so older apps keep their existing line.
 */
export const FINANCE_NO_DRAFT_REASON_MINOR = 75;

/**
 * Session protocol minor (major 5) for a payment and the one invoice it pays, booked in one tap: To do's `pair` (on a
 * ready invoice draft and on its payment, or on a payment of an invoice booked already), `paidFrom` on “Which
 * business?” for an invoice one business's account paid, and `finance.bookPair`. Below it both fields are left out and
 * the web offers nothing new.
 */
export const FINANCE_PAYMENT_PAIRS_MINOR = 86;

/**
 * Pushes for what the person isn't looking at (Whombat notifications.md): an app tells a box at this minor or later what
 * is on screen (`viewing.set`) and offers what someone hears about a channel (`channels.setNotify`, a channel's
 * `notify`).
 */
export const VIEWING_MINOR = 27;

/**
 * Session protocol minor (major 5) with members and channels (Whombat members-channels.md): a box sends a channel, a
 * member's role and its frames only to a session at this minor or later, and lets a member in only on one.
 */
export const MEMBERS_MINOR = 24;
/** Your passkey (Whombat one-passkey.md): `personalPasskey.*`, `personalRpId`, and the member's passkey ops. */
export const PERSONAL_PASSKEY_MINOR = 25;
/**
 * Who sees which channel and admins (Whombat members-channels.md): an app offers picking people, admins and the new
 * ops only for a box at this minor or later, which also sends a channel's `working`.
 */
export const CHANNEL_ACCESS_MINOR = 26;

/**
 * Session protocol minor (major 5) with the owner's “When to update” (`appliance.update.window`): an app offers the
 * choice only for a box at this minor or later whose manager reports the setting.
 */
export const UPDATE_WINDOW_MINOR = 23;

/**
 * Session protocol minor (major 5) that reads Open to the internet (`things.exposure`): an app shows its row and page
 * only for a box at this minor or later.
 */
export const EXPOSURE_MINOR = 22;

/**
 * Session protocol minor (major 5) with what changed on a thing (`ThingHistory.changes`) and settings copies
 * (`ThingPage.settingsCopy`, `things.settingsCopy`); an app asks for a copy only from a box at this minor or later.
 */
export const OUTSIDE_CHANGES_MINOR = 22;

/**
 * Session protocol minor (major 5) that reads automations acting without AI (`run_action`, the `home_state` and
 * `protect` triggers, `limits.cooldownMinutes`, the glance's `act` tag). The box hides such definitions from an older
 * session, says their runs' triggers as a message and drops the tag.
 */
export const AUTOMATIONS_WITHOUT_AI_MINOR = 22;

/**
 * Session protocol minor (major 5) with Windows PCs as servers. Older apps parse a server's platform and os family
 * strictly, so the box shows them a Windows PC as a standard server without its os family.
 */
export const WINDOWS_MINOR = 22;

/**
 * Session protocol minor (major 5) with the copy of the backups somewhere else. An app below it reads the recovery
 * material strictly, so a box leaves the material's `offsite` out for it; an app asks the `backup.*Offsite` ops only of a
 * box at this minor or later.
 */
export const OFFSITE_MINOR = 22;

/**
 * Session protocol minor (major 5) with What's protected and restore tests (`protected.get`, `restoreTests.*`, a guest's
 * `restoreTest`): an app asks those ops only of a box at this minor or later.
 */
export const PROTECTED_MINOR = 22;

/**
 * Session protocol minor (major 5) with multi-language support (`Preferences.locale` and optional `locale` on claim
 * requests). Clients omit `locale` from strict claim bodies when talking to an older box.
 */
export const LOCALE_MINOR = 21;

/**
 * Session protocol minor (major 5) where a box updates Docker Compose apps: `hosts.manage` takes `app.update` and
 * answers with the approval card's number. An app shows Update only to a box at this minor or later.
 */
export const APP_UPDATES_MINOR = 22;

/**
 * Session protocol minor (major 5) with more news: up to `NEWS_SOURCES_MAX` sources (an older app takes twelve),
 * browsing every country's suggestions by topic (`news.browse`) and importing another reader's list
 * (`news.importSites`). An app asks those ops only of a box at this minor or later; a box shows an older session the
 * first twelve sources and keeps the rest when it saves.
 */
export const NEWS_MORE_MINOR = 19;

/**
 * Session protocol minor (major 5) that accepts `t3Review.maxRounds` on an automation recipe. Older apps parse
 * `t3Review` strictly, so the server hides definitions and drafts that set `maxRounds` from sessions below this minor.
 */
export const T3_REVIEW_ROUNDS_MINOR = 18;

/**
 * Session protocol minor (major 5) that accepts `t3Review.maxRounds` up to 10. Apps at minor 18 or 19 parse it as 1–3,
 * so the server hides definitions and drafts with more rounds from sessions below this minor.
 */
export const T3_REVIEW_MORE_ROUNDS_MINOR = 20;

/**
 * Session protocol minor (major 5) that lands unsolicited Looks ahead findings in the Inbox (`kind: 'ahead'`,
 * `looksAhead.promote`, `looksAhead.feedback`). Older apps receive them as `backup` items without `ahead` metadata.
 */
export const LOOKS_AHEAD_INBOX_MINOR = 17;

/**
 * Session protocol minor (major 5) that keeps pages by time of day (`DeskPage.show`), makes a page for the assistant
 * (`desk.screen.addPage`) and has a screen's doorbell choice; a box keeps the page times a layout from an older app
 * leaves out, and an app offers the doorbell choice only where the box sends it.
 */
export const SCREEN_TIMES_MINOR = 15;

/**
 * Session protocol minor (major 5) that has the weather and local news: where the Whombat is (`place.*`), its news sites
 * (`news.*`), and the screens' `weather` and `news` widgets and `weather` view. An app asks those ops only of a box at
 * this minor or later, and a box leaves those widgets out of what an older session reads.
 */
export const WEATHER_NEWS_MINOR = 16;

/**
 * Session protocol minor (major 5) that has the screens' Software page: the `software` widget and its `flows` view
 * (Whombat software-page.md). A box leaves both out of what an older session reads and puts a Software widget back where
 * it was when such an app saves a layout.
 */
export const SOFTWARE_PAGE_MINOR = 70;

/** Session protocol minor (major 5) that checks for updates on demand (`appliance.update.check`); an app checks it first. */
export const UPDATE_CHECK_MINOR = 13;

/** Session protocol minor (major 5) that has Looks ahead's setting (`looksAhead.*`); an app checks it before it asks. */
export const LOOKS_AHEAD_MINOR = 10;

/** Session protocol minor (major 5) that adds `looksAhead.checkNow`, incoming mail, standing rules and recent checks. */
export const LOOKS_AHEAD_V2_MINOR = 12;

/**
 * Session protocol minor (major 5) that shows and removes what Looks ahead keeps an eye on (`matters`,
 * `removeMatter`); an app checks it before it offers Remove.
 */
export const LOOKS_AHEAD_MATTERS_MINOR = 14;

/** Session protocol minor (major 5) that sends reports to the Whombat Team (`teamReports.*`); an app checks it first. */
export const TEAM_REPORTS_MINOR = 11;

/**
 * Session protocol minor (major 5) that reads a thing's history (`things.history`) and its week in one line (a page's
 * `uptime`); an app checks it before it asks.
 */
export const THING_HISTORY_MINOR = 9;

/** Session protocol minor that reads incident automations and one-time thing watch cards. */
export const THING_AUTOMATIONS_MINOR = 9;

/**
 * Session protocol minor (major 5) that links a 1Password vault (the catalog's 1Password entry and its connection
 * page); an older session's catalog leaves 1Password out.
 */
export const ONEPASSWORD_SYNC_MINOR = 8;

/** Session protocol minor that reads check ownership and freshness and changes server alert limits. */
export const HOST_MONITORING_MINOR = 9;

/**
 * Session protocol minor (major 5) that opens an account's own page (`things.page` for Google, Microsoft 365, Email,
 * GitHub and Website feedback); an older session's account things open their page on the Connections tab.
 */
export const ACCOUNT_PAGES_MINOR = 7;

/**
 * Session protocol minor (major 5) that reads own-address names of the person's choosing and hosts under `whombat.app`;
 * a box leaves such an address out of its answers to an older session.
 */
export const OWN_ADDRESS_NAMES_MINOR = 6;

/** Session protocol minor (major 5) that reads automations started by Find My (the `findmy` trigger and source). */
export const FIND_MY_MINOR = 4;

/**
 * Session protocol minor (major 5) that keeps things quiet for a while (`things.keepQuiet`, `things.endQuiet`, a page's
 * `keptQuiet` and `causedBy`, a quiet line's `held`). An older app gets the same
 * words as a heads-up line and reads quiet lines as snoozed or ignored.
 */
export const KEEP_QUIET_MINOR = 9;

/** Session protocol minor (major 5) that draws a Find My connection's Timeline tab (`connections.findMyTimeline…`). */
export const FIND_MY_TIMELINE_MINOR = 5;

/** Session protocol minor (major 5) where `agent.update` stores `runtime.backgroundModel`. */
export const BACKGROUND_MODEL_MINOR = 3;

/** Session protocol minor (major 5) where `hosts.diskUsage` is supported. */
export const DISK_USAGE_MINOR = 3;

/** Session protocol minor (major 5) whose `VoiceModelState` accepts `removing`. */
export const VOICE_REMOVING_MINOR = 3;

/** Whether a negotiated session protocol is at least `{ major, minor }` (false before `welcome`). */
export function protocolAtLeast(
  protocol: ProtocolVersion | null | undefined,
  minor: number,
  major: number = SESSION_PROTOCOL.major,
): boolean {
  if (!protocol) return false;
  return protocol.major > major || (protocol.major === major && protocol.minor >= minor);
}

/** `stream.download`, `events`, … */
export const Capability = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9_.-]*$/);
export const Capabilities = z.array(Capability).max(SESSION_MAX_CAPABILITIES);

/** Capabilities of the session protocol. Unknown capabilities are ignored, never an error. */
export const CAPABILITIES = {
  events: 'events',
  download: 'stream.download',
  upload: 'stream.upload',
  export: 'stream.export',
  collab: 'stream.collab',
  /** Consoles through the session (0.80.1, CT-350): `open{spec: {kind: 'console'}}`. */
  console: 'stream.console',
  enroll: 'enroll',
  recovery: 'recovery',
} as const;
export const ALL_CAPABILITIES: readonly string[] = Object.values(CAPABILITIES);

/**
 * The version a session runs at: the box's major when the client offered it, at the lower of the two minors; null
 * when the client didn't (`unsupported_version`).
 */
export function negotiateVersion(
  offered: readonly ProtocolVersion[],
  ours: ProtocolVersion = SESSION_PROTOCOL,
): ProtocolVersion | null {
  const theirs = offered.find((v) => v.major === ours.major);
  return theirs ? { major: ours.major, minor: Math.min(ours.minor, theirs.minor) } : null;
}

/** Capabilities both sides announced (order of `ours`, duplicates removed). */
export function negotiateCapabilities(ours: readonly string[], theirs: readonly string[]): string[] {
  const set = new Set(theirs);
  return [...new Set(ours.filter((c) => set.has(c)))];
}

/**
 * What a person sees when the app and the box don't speak the same major (`whoMustUpdate`): `client`, the app is behind;
 * `appliance`, the box is.
 */
export const VERSION_REFUSAL_COPY = {
  client: 'Update the app to use this Whombat.',
  appliance: 'This Whombat needs an update to work with this app.',
} as const;

/** `VERSION_REFUSAL_COPY` in the person's language (English when the locale is absent or unknown). */
export function versionRefusalCopy(locale?: string | null): { client: string; appliance: string } {
  const tr = coreTranslator(locale);
  return { client: tr.t('version.refusal.client'), appliance: tr.t('version.refusal.appliance') };
}
