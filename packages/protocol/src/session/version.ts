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
 * recognised by its address (`matchByAddress`, the routing rule `buyer_address`); minor 43
 * is Finance for an eenmanszaak (the `nl_eenmanszaak` chart template, `private_withdrawals` and `private_deposits`
 * account roles, and *Money to you* / *Money from you* quick answers on bank lines); minor 44 is Finance's year-end
 * checklist (`finance.yearEnd`, `finance.yearEndSave` and To do's `yearEnd`); minor 45 is the ECB's reference rates
 * for invoices in another currency; minor 52 is overdue sales invoices and tax, KVK and
 * accountant-handover dates (`finance.deadlinesList`, `finance.deadlinesSet`, `finance.deadlineFilerSet`, To do
 * `overdue_invoice` and `deadline` items, `only=overdue|deadlines`, and Overview's `nextDeadline` and
 * `overdueSalesCount`);
 * minor 54 is the streamed period package for the accountant (`finance.exportsPackage`); minor 61 is dated VAT schemes
 * (`standard`, `kor`, `exempt`), gross purchase drafting, no-input-VAT reverse charge and scheme-aware VAT reporting;
 * minor 62 is Finance's receipts with their payment and own money (`FINANCE_RECEIPTS_MINOR`); minor 65 is Finance's bank link (`finance.bankLinks`, `finance.bankLinkSave`, `finance.bankLinkRead`,
 * `finance.bankLinkRemove`, `finance.bankLinkAccountRemove` and To do's `bankLinks`); minor 66 is a business
 * recognised by its full legal name alone (the routing rule `buyer_legal_name`);
 * minor 67 is re-matching payments after their invoice is booked and the double check on costs
 * (`FINANCE_REMATCH_MINOR`: `finance.purchasePair`, the `same_purchase` reason, refusal and list items, and the cost
 * answers' names in a draft's origin); minor 68 is the cost answers *Receipt lost* and *No receipt for this kind*
 * (`FINANCE_COST_ANSWERS_MINOR`); minor 70 is the screens' Software page (the `software` widget and its `flows` view); minor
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
 * minor 86 (`FINANCE_PAYMENT_PAIRS_MINOR`) is a payment and the one invoice it pays booked in one tap:
 * `finance.bookPair`, and To do's `pair` and `paidFrom`; minor 87 (`SCREENS_IN_APP_MINOR`) is *Screens in the app*:
 * `desk.screens.update` and `inApp` on `desk.screens`; minor 88 (`UNIFIED_APP_MINOR`) is the unified
 * `app.whombat.com` entry point and Whombat purpose/accent identity (`burrows.setPurpose`, `Burrow.purpose`/`accent`,
 * `app.whombat.com` door/passkey origins); minor 89 (`HOSTED_PASSKEY_ENROLL_MINOR`, `BOX_WEBPUSH_MINOR`) accepts
 * one-touch `app.whombat.com` personal-passkey `enroll.passkey` from the hosted app and box-proxied `webpush` tokens
 * in `push.token.set`.
 * Minor 90 (`FINANCE_SUPPLIER_CHOICE_MINOR`) is one plain choice per supplier: `finance.supplierChoice` and To do's
 * `supplierCards`, whose drafts To do then leaves out of its list.
 * Minor 91 (`FINANCE_BUSINESS_GROUPS_MINOR`) is “Which business?” in bulk: To do's `businessGroups`,
 * `finance.dossiersAnswerGroup` and `paidFrom` on a document's page.
 * Minor 92 (`FINANCE_BUSINESS_STOP_MINOR`) is stopping a Finance business from a day (`endedOn` on a business,
 * omitted below this minor).
 * Minor 93 (`FINANCE_TODO_SETUP_MINOR`) is To do starting with what the next VAT return needs: its `setup` list and
 * `finance.setupDismiss`, `vatLines`, the `period` filter, a payment waiting under its invoice (`paymentsHere`) and the
 * overview bank's `withoutStatements`.
 * Minor 94 (`FINANCE_RATES_BEFORE_START_MINOR`) is one-tap rate suggestions on foreign receipts (`suggestedRate` on
 * To do items and dossier answers) and grouped pre-start documents (`beforeStart` on To do, dossiers and Files, and
 * `finance.dossiersSetAsideBeforeStart`).
 * Minor 95 (`FINANCE_AI_SHARED_MAIL_MINOR`) is AI reading on shared mail folders and reading waiting documents on
 * tap: `finance.aiReadingReadWaiting`, `waiting` and `sharedBlocked` on `finance.aiReadingModels`, `waiting` on
 * `finance.aiReadingSet`, and `aiConsent` on `finance.dossiersGet`.
 * Minor 96 (`FINANCE_ARRIVAL_LOOKUP_MINOR`) is a purchase whose mail's own date Finance still looks up: `looking_up` on
 * `finance.dossierArrival`, To do's `waitsOn` `arrival_lookup`, and no stored day of a mail offered as the day it
 * arrived.
 * Minor 97 (`FINANCE_SETUP_LATER_MINOR`) is *Later* on To do's setup list: `later` on `finance.setupDismiss` and the
 * day it asks again (`until`) in its answer, and `periodEnded` on a `statements_stop` fact; such a box also asks for a
 * year-end checklist in To do only once its year is over.
 * Minor 98 (`FINANCE_SUPPLIER_HINT_MINOR`) is who a purchase is from when its text doesn't say: `payment` and `mail` on
 * `FieldEvidence.source`, To do's `whoFrom` and `supplierHint` on `finance.dossiersGet`.
 * Minor 99 (`FINANCE_ONE_PAYMENT_ROW_MINOR`) is one payment in one row of To do: the payment a booked invoice or receipt
 * points to waits under that item's row (`paymentsHere`, and `pair` there when one press books it), the payments of
 * invoices a supplier's card stands for wait under the card (`payments`), and a group of “Which business?” stands for its
 * rows, which leave the list and the counts.
 * Minor 100 (`FINANCE_SAME_WAY_MINOR`) is the obvious bank answer first and the same answer for the rest: To do's
 * `sureAnswer` on a bank line, `sameWay` on `finance.bankAnswer`'s reply and `finance.bankAnswerSame`.
 * Minor 107 (`FINANCE_PAYMENT_RULES_MINOR`) is payments grouped by party, answers remembered as the owner's rules and
 * money in answered: To do's `paymentGroups`, `invoiceWaits`, `ruleBooked` and a bank line's `paymentHint`, the Bank
 * tab's `hints`, `finance.bankAnswerGroup`, the rule endpoints (`finance.bankRules`, `finance.bankRuleAdd`,
 * `finance.bankRuleStop`, `finance.bankRuleBooked`, `finance.bankRuleUndo`), `finance.missingInvoices`, and the answers
 * `customer_paid` and `supplier_refund`.
 *
 * Minor 108 (`FINANCE_DOCUMENT_GUESSES_MINOR`) is documents with good first guesses: more supplier choices (car and
 * fuel, marketing, rent, food and drinks, training, freelancers, bank costs, *Private*) and where a card's suggestion
 * comes from, `finance.supplierChoices` (use many suggestions at once), the receipts asking how they were paid as one
 * group (`receiptGroup`, `finance.itemAnswers`, the *Business card* answer and a typed receipt's `paidWith`), the
 * reasons beside “Which business?”, the count of bookings whose VAT is a guess for the accountant, and the version of a
 * To do row's document, which its *Private* sends back, and of each invoice the same-supplier offer lists.
 *
 * Minor 109 (`FINANCE_MONEY_PICTURE_MINOR`) is Finance's money picture, complete-up-to and period readiness:
 * `payableDueSoon`, `completeUpTo`, `periodReadiness`, `hasEuB2bSales` and `bank.otherCurrencies` on Overview, the
 * rough tax `estimate` on *Keep aside*, `readiness` on `finance.vatFiling`, and `vatYear` on `finance.exportsPackage`
 * (a yearly VAT return's package, January to December).
 *
 * Minor 111 (`FINANCE_ASSISTANT_HELP_MINOR`) is the assistant's help with To do: its short reads of the money and of To
 * do, many of To do's answers on one card and a file from the owner's Chat into Finance; the web offers *Ask
 * {assistant} to help* on To do only from it.
 *
 * Minor 112 (`FINANCE_SURE_PAIRS_MINOR`) is a payment Whombat paired with its invoice by itself: what it booked that
 * way is in `finance.bankRuleBooked` (`paired`, with *Undo*) and counted in To do's `ruleBooked` (`paired`), and a
 * draft's `pays_item` origin says so (`pairedBy`). Below it those bookings are left out of the list and the count.
 *
 * Minor 113 (`FINANCE_INVOICE_GROUPS_MINOR`) is a supplier's invoices the bank's statements show no payment of as one
 * question: To do's `invoiceGroups`, and `finance.itemAnswers` for invoices with *Later*.
 *
 * Minor 114 (`FINANCE_DOCUMENT_STANDING_MINOR`) is an invoice's page saying where it stands in one plain sentence:
 * `item` on `finance.dossiersGet` (a booked document's open amount, how it was paid, its question and the payment one
 * press books) and `statementsThrough` on an item's question (the last day the business's bank statements cover).
 *
 * Minor 115 (`FINANCE_PAYROLL_TAX_SURE_MINOR`) is payroll tax for the accountant as a sure answer: To do's `sureAnswer`
 * `for_accountant` / `decide_later` with `tax: 'payroll_tax'` and its period, for payroll tax no payroll run covers.
 *
 * Minor 116 (`FINANCE_SURE_TAXES_MINOR`) is a tax payment Whombat booked by itself on the answer its own words make sure
 * of: what it booked that way is in `finance.bankRuleBooked` (`sure`, with *Undo*) and counted in To do's `ruleBooked`
 * (`sure`), and a draft's `answer` origin says so (`bookedBy`). Below it those bookings are left out of the list and the
 * count.
 *
 * Minor 118 (`FINANCE_SALARY_TRANSFER_SURE_MINOR`) is a net salary for the accountant and an own transfer with an account
 * outside Finance as sure answers: To do's `sureAnswer` `for_accountant` / `decide_later` with `tax: 'net_salary'` and
 * its month, and `own_transfer`; the same as `sure` on what Whombat booked by itself. Below it To do leaves them out and
 * a booking lists without `sure`.
 *
 * Minor 119 (`PICNIC_CARDS_MINOR`) adds interactive Picnic product cards in Chat (`GuideOption.image`/`right`,
 * `GuideChoicesBlock.defaultSelected`, `GuideCard.picnicCart`, up to 16 options) and signed Picnic product photos.
 *
 * Retired: minors 42, 46 to 51, 53, 55 to 60, 63, 64, 69 and 76 to 85 were Whombat House's, whose Beta trial ended. Its
 * ops, events and fields are gone and an app that asks for one gets `unknown_op`; the numbers stay used, so the major
 * stays 5 and no new feature takes them. Only Beta boxes and the apps talking to them ever spoke them.
 */
/**
 * Session protocol minor (major 5) for the unified `app.whombat.com` entry point and Whombat purpose/accent identity
 * (`burrows.setPurpose`, `Burrow.purpose`/`accent`, `app.whombat.com` door/passkey origins). Older boxes stay usable
 * without purpose metadata and keep working on their own pages.
 */
export const UNIFIED_APP_MINOR = 88;

/**
 * Session protocol minor (major 5) whose box accepts one-touch `app.whombat.com` personal-passkey `enroll.passkey`
 * over the door from the hosted web app (`https://app.whombat.com`). Older boxes fall back to per-box
 * `boxPasskey.enroll`.
 */
export const HOSTED_PASSKEY_ENROLL_MINOR = 89;

/**
 * Session protocol minor (major 5) whose box accepts `platform: 'webpush'` tokens in `push.token.set`, proxying
 * browser Web Push registration through Whombat Link without requiring a cloud account session.
 */
export const BOX_WEBPUSH_MINOR = 89;

// Minor 104 adds Whombat Home pairing and relay over `homeBox.call`, `homeBox.message`, and the `homebox:<burrowId>` topic.
// Minor 105 adds a Home box's widgets on screens: `homebox:` widget refs and the `homebox` widget view.
// Minor 106 adds the `home-import` upload: a zip of Home Assistant's configuration for Whombat Home's Bring in.
// Minor 107 adds Finance's payment groups, the owner's payment rules and the money-in answers.
// Minor 108 adds Finance's documents with good first guesses (`FINANCE_DOCUMENT_GUESSES_MINOR`).
// Minor 109 adds Finance's money picture, complete-up-to, period readiness, foreign bank balances and rough tax estimate.
// Minor 111 adds the assistant's help with To do (`FINANCE_ASSISTANT_HELP_MINOR`).
// Minor 112 adds the payments Finance pairs with their invoice by itself (`FINANCE_SURE_PAIRS_MINOR`).
// Minor 113 adds a supplier's unpaid-looking invoices as one question (`FINANCE_INVOICE_GROUPS_MINOR`).
// Minor 114 adds where a Finance document stands, in one plain sentence (`FINANCE_DOCUMENT_STANDING_MINOR`).
// Minor 115 adds payroll tax for the accountant as a sure answer (`FINANCE_PAYROLL_TAX_SURE_MINOR`).
// Minor 116 adds the tax payments Finance books by itself on their sure answer (`FINANCE_SURE_TAXES_MINOR`).
// Minor 117 adds Picnic (Beta) and account+2FA Sign in again on `connections.setSecret` (`PICNIC_MINOR`).
// Minor 118 adds net salaries for the accountant and own transfers as sure answers (`FINANCE_SALARY_TRANSFER_SURE_MINOR`).
// Minor 119 adds interactive Picnic product cards with product photos in Chat (`PICNIC_CARDS_MINOR`).
// Minor 120 adds Home API 2 on Whombat: its own Home calls, sealed tunnels and per-person links (`HOME_V2_MINOR`).
// Minor 121 adds Home control from screens (`screen.control`, per-screen ids/lock state and drawn Homebox controls; `HOME_SCREEN_CONTROL_MINOR`).
// Minor 122 adds quiet automation agent steps (`quiet` on `dispatch_agent` and on a recipe; `QUIET_AUTOMATIONS_MINOR`).
// Minor 123 adds a room's scenes on screens (`screen.scene`, the `scenes` part of a Room widget; `HOME_SCREEN_SCENES_MINOR`).
// Minor 124 adds Whombat Home rule and scene draft cards in Chat (`homebox_draft` card, `messages.decideHomeBoxDraft`; `HOME_DRAFT_CARD_MINOR`).
// Minor 125 adds the move from Home Assistant: `ha.candidates` and `ha.handOver` in `homeBox.call` (`HOME_HA_HANDOVER_MINOR`).
// Minor 126 adds deleting an archived channel for good (`channels.delete`; `CHANNEL_DELETE_MINOR`).
// Minor 127 adds Link Backup as the copy somewhere else: the `link` place of `backup.offsite`, `backup.setOffsite` and
// `backup.removeOffsite`, `backup.offsite`'s `link` choice, and bringing a Whombat back from the account's copies at
// Link (`backup.linkCopies`, `backup.adopt`'s `linkSpace`) (`LINK_BACKUP_MINOR`).
// Minor 128 adds `personalPasskey.retireLegacy` (guarded retirement of older passkeys after backup verification) and
// in-place adoption of existing shared passkeys into `app.whombat.com` personal passkeys (`UNIFIED_LOGIN_MINOR`).
// Minor 129 adds the move from Home Assistant through the person's own Whombats: `ha.candidates` and `ha.handOver` in
// `homeBox.call` for the Whombat's owner without any link to the Home box, `ha.handOver` naming the home
// (`HOME_HA_OWN_WHOMBATS_MINOR`).
// Minor 130 adds the battery's charge limit: `host.battery.set` and `HostPower.chargeControl` (`BATTERY_CARE_MINOR`).
// Minor 131 adds watching tracker findings: `TrackerItemKind` `'finding'`, `TrackerItemView.finding`,
// `RequestApprovalStep.yes`, `Approval.yes` and `NeedsYouItem.approvalYes` (`TRACKER_FINDINGS_MINOR`).
// Minor 132 adds `conversations.handoffQueueItem` and an edit revision to `conversations.handoffQueue`.
// Minor 133 lets Finance open the first unfinished item and review a single VAT period, also in Chat.
export const FINANCE_FOCUSED_REVIEW_MINOR = 133;
// Minor 134 adds threads' titles: `ChatThread.title`, `chats.renameThread`, `chats.retitleThread`, their `channels.*`
// and the `thread.titled` frame (`THREAD_TITLES_MINOR`).
export const THREAD_TITLES_MINOR = 134;
// Minor 135 adds the buttons on a project's card: `conversations.projectControl` and `ProjectWork`'s `control`,
// `pausedAt`, `phaseAt` and `beside` (`PROJECT_CONTROLS_MINOR`).
export const PROJECT_CONTROLS_MINOR = 135;
// Minor 136 adds the Projects place: `codeProjects.*` (`CODE_PROJECTS_MINOR`).
export const CODE_PROJECTS_MINOR = 136;
// Minor 137 adds starring a project: `codeProjects.favorite` and `CodeProjectRef.favorite` (`CODE_PROJECT_FAVORITES_MINOR`).
export const CODE_PROJECT_FAVORITES_MINOR = 137;
// Minor 138 adds Home Assistant's folder for Home's Bring in: `homeBox.haFiles`, an export of a zip the Whombat reads
// over its own SSH key, and `files` on `ha.candidates` (`HOME_HA_FOLDER_MINOR`).
export const HOME_HA_FOLDER_MINOR = 138;
// Minor 139 adds the project briefing, roadmap, memory, queue and shipping history.
export const PROJECT_MANAGEMENT_MINOR = 139;
// Minor 140 adds project goals, dependencies, health and the owner's daily briefing.
export const PROJECT_GOALS_MINOR = 140;
// Minor 141 adds the accountant's documents in Finance: `finance.accountant*`, the upload purposes `accountant` and
// `accountant_zip`, and To do's `accountant` items (`FINANCE_ACCOUNTANT_MINOR`). Below it To do leaves them out.
export const FINANCE_ACCOUNTANT_MINOR = 141;
// Minor 142 adds dividend tax compared with the bank in the accountant's documents: `dividend_tax_unpaid` and
// `dividend_tax_paid_differs` findings and optional `bankLineIds` on `FinanceAccountantFinding`
// (`FINANCE_ACCOUNTANT_DIVIDEND_MINOR`). Below it those findings and `bankLineIds` are left out everywhere.
export const FINANCE_ACCOUNTANT_DIVIDEND_MINOR = 142;
// Minor 143 adds the open route (Whombat open-route.md): `Welcome.openRelay`, the relay worker where the box takes
// streams a client opens by its PeerId without a ticket (`OPEN_RELAY_MINOR`). An older app strips it and keeps its ways.
export const OPEN_RELAY_MINOR = 143;
// Minor 144 adds the Old address switch (Whombat own-address.md): `ownAddress.closed.set` and `OwnAddressSummary`'s
// `closed` and `onlyHere` (`OLD_ADDRESS_SWITCH_MINOR`). An older box answers `unknown_op` and leaves both out.
export const OLD_ADDRESS_SWITCH_MINOR = 144;
// Minor 145 adds help on a connector's own page in Whombat Home: a device question whose connector asks `help`, answered in
// words in its thread (`HOME_CONNECTOR_HELP_MINOR`). An older box refuses the question, so the app keeps to Home's own answers.
export const HOME_CONNECTOR_HELP_MINOR = 145;
// Minor 146 asks for a passkey you already have before another is added (Whombat passkeys.md PK-15): `passkey.confirm.begin`
// and `passkey.confirm` (`PASSKEY_CONFIRM_MINOR`), and `addFrom` on `passkeys.list` and `passkey.remove`. An older box answers
// `unknown_op` and adds without asking; an older app's new passkey is refused (`passkey_required`, `passkey_wait`).
export const PASSKEY_CONFIRM_MINOR = 146;
// Minor 147 adds the Security page (Whombat security-watch.md): `things.security` and `things.ignoreSecurity`
// (`SECURITY_MINOR`). An app shows its row and page only for a box at this minor or later.
export const SECURITY_MINOR = 147;
// Minor 148 makes a security message a card that stays true (Whombat security-watch.md): the message card kind `security`,
// and `things.updateSecurity`, which updates what the findings name at one press (`SECURITY_CARD_MINOR`). An older app
// shows the message's words.
export const SECURITY_CARD_MINOR = 148;
// Minor 149 adds to `hosts.findMy` when each row was read, how old its location was as a time, how exact its spot is and
// whether someone else has the same name (Whombat findmy-follow.md). An older app shows Find My's words as before. For an
// evening it also had operations for following one person on pictures of the Mac's screen; nothing offers those any more.
export const FIND_MY_TIMES_MINOR = 149;
// Only offer the Infrastructure page on boxes that serve the map and recurring problems.
export const INFRASTRUCTURE_MINOR = 150;
// Written as plain numbers: the release build reads this line from the server bundle to know what the box speaks.
export const SESSION_PROTOCOL: ProtocolVersion = { major: 5, minor: 150 };

/**
 * Session protocol minor (major 5) for the unified `app.whombat.com` single-passkey login and migration:
 * `personalPasskey.retireLegacy` (guarded retirement of legacy passkeys after backup verification), in-place adoption
 * of existing shared `wo1:` passkeys in `personalPasskey.link`, and `GET /v1/direct` CORS for in-tab `/add` claims.
 */
export const UNIFIED_LOGIN_MINOR = 128;

/**
 * Session protocol minor (major 5) that accepts `quiet` on an automation's agent step and on its recipe (Whombat
 * quiet-runs.md). Older apps parse both strictly, so the server hides definitions and drafts that set it from sessions
 * below this minor.
 */
export const QUIET_AUTOMATIONS_MINOR = 122;

/**
 * Session protocol minor (major 5) for the payments Finance pairs with their invoice by itself: a waiting payment that
 * surely pays a booked invoice's open amount (or a receipt's the owner said the business card paid) is booked without a
 * press. `finance.bankRuleBooked` lists those bookings beside the rules' (`paired`, with *Undo*), To do's `ruleBooked`
 * counts them (`paired`), and a draft's `pays_item` origin says so (`pairedBy`). Below it they are left out of the list
 * and the count, and the origin reads as the owner's *Pays an invoice*.
 */
export const FINANCE_SURE_PAIRS_MINOR = 112;

/**
 * Session protocol minor (major 5) for a supplier's invoices asked together: To do's `invoiceGroups` (one card per
 * supplier and business for its booked invoices that ask how they were paid and that no payment in the statements may
 * pay) and `finance.itemAnswers` for those invoices, with *Later* (`later`). Below it every invoice keeps its own row.
 */
export const FINANCE_INVOICE_GROUPS_MINOR = 113;

/**
 * Session protocol minor (major 5) for the tax payments Finance books by itself: a waiting payment to or from the tax
 * office whose own words make its answer sure (VAT of a period paid or refunded, corporate tax of a year, payroll tax a
 * payroll run covers, and dividend tax or payroll tax for the accountant) is booked without a press.
 * `finance.bankRuleBooked` lists those bookings beside the rules' and the pairs (`sure`, the answer it was booked as,
 * with *Undo*), To do's `ruleBooked` counts them (`sure`), and a draft's `answer` origin says so (`bookedBy`). Below it
 * they are left out of the list and the count, and the origin reads as the owner's own answer.
 */
export const FINANCE_SURE_TAXES_MINOR = 116;

/**
 * Session protocol minor (major 5) that carries `account` and `challenge` on `connections.setSecret` so stored-only
 * password+2FA connections like Picnic can sign in again in place.
 */
export const PICNIC_MINOR = 117;

/**
 * Session protocol minor (major 5) for interactive Picnic product cards in Chat (`GuideOption.image`/`right`,
 * `GuideChoicesBlock.defaultSelected`, `GuideCard.picnicCart`, up to 16 choices) and signed Picnic product thumbnails.
 */
export const PICNIC_CARDS_MINOR = 119;

/**
 * Session protocol minor (major 5) whose apps read two more sure answers, which Whombat also books by itself: a net
 * salary where no payroll runs in Whombat, for the accountant (`sureAnswer` `for_accountant` / `decide_later` with
 * `tax: 'net_salary'` and its month), and money between the business and an account of its own outside Finance
 * (`own_transfer`). To do carries them, and `finance.bankRuleBooked` names them in `sure`. Below it To do leaves such a
 * line's sure answer out, and a booking of one lists without `sure` (its `answer` still names it).
 */
export const FINANCE_SALARY_TRANSFER_SURE_MINOR = 118;

/**
 * Session protocol minor (major 5) for Finance's money picture, trust signals and simpler Reports: Overview's
 * `payableDueSoon`, `completeUpTo`, `periodReadiness`, `hasEuB2bSales` and `bank.otherCurrencies`, *Keep aside*'s rough
 * tax `estimate` (included in `setAside.amount` here and omitted below), and `readiness` on `finance.vatFiling`. Below
 * it every new field is omitted. From it `finance.exportsPackage` takes `vatYear` (an older box reads the fiscal year,
 * so the web sends it only from here).
 */
export const FINANCE_MONEY_PICTURE_MINOR = 109;

/**
 * Session protocol minor (major 5) for Whombat Home (docs/decisions/home.md): the `homeBox.call` session request,
 * the `homeBox.message` realtime event, and the `homebox:<burrowId>` topic for live updates from a paired Home box.
 */
export const HOME_BOX_MINOR = 104;

/**
 * Session protocol minor (major 5) whose apps read a paired Home box's widgets on screens (docs/decisions/home.md
 * HOM-17): `homebox:<view>[:<id>]` widget refs and the `homebox` widget view. An older app never sees such a widget,
 * and its save keeps it.
 */
export const HOME_SCREENS_MINOR = 105;

/**
 * Session protocol minor (major 5) whose box takes a `home-import` upload: a zip of Home Assistant's configuration that
 * Whombat Home's Bring in reads (docs/decisions/home.md). An app offers the upload only to a box at this minor or later.
 */
export const HOME_IMPORT_UPLOAD_MINOR = 106;

/**
 * Session protocol minor (major 5) whose box speaks Home API 2 (docs/decisions/home.md): `homeBox.call` at `api.major`
 * 2 answers the Whombat's own calls (its person's links, the Home boxes waiting on its network, sealed tunnels, the
 * backups it keeps), a tunnel's sealed pieces go on `homebox:<tunnel>` to the session that opened it, and its links'
 * changes on its owner's `me:` topic. The apps reach a Home box through a Whombat only from this minor; an older box
 * speaks 1.x, which a Home box at 2 refuses, so the apps say that Whombat must update.
 */
export const HOME_V2_MINOR = 120;

/**
 * Session protocol minor (major 5) whose box lets screens control Home box devices (`screen.control`, with per-screen
 * ids, lock state and drawn device controls on `homebox` widget views; docs/decisions/home.md).
 */
export const HOME_SCREEN_CONTROL_MINOR = 121;

/**
 * Session protocol minor (major 5) whose box draws a Room widget as the room's scene buttons (`part: scenes` on its
 * `homebox` view) and lets a screen press them (`screen.scene`, Home API 2.1; docs/decisions/home.md).
 */
export const HOME_SCREEN_SCENES_MINOR = 123;

/**
 * Session protocol minor (major 5) whose box answers `ha.candidates` and `ha.handOver` in `homeBox.call` for its owner
 * with no link to the Home box: the person's app asks each Whombat of theirs it holds a session with for the Home
 * Assistants it reaches, and has one mint a token named after the home (`ha.handOver`'s `home`), which the app gives
 * the Home box itself (docs/decisions/home.md). Between 125 and this minor a box answers them only for a Home box it
 * links, which no box does any more, so an app asks only a box at this minor or later.
 */
export const HOME_HA_OWN_WHOMBATS_MINOR = 129;

/**
 * Session protocol minor (major 5) whose box takes `host.battery.set`, the level a plugged-in battery stops charging at
 * (docs/decisions/battery-care.md). The app offers the choice only where `host.metrics`'s `power.chargeControl` says
 * the box keeps one and the box speaks this minor.
 */
export const BATTERY_CARE_MINOR = 130;

/**
 * Session protocol minor (major 5) for watching tracker organizations' findings: `TrackerItemKind` `'finding'`,
 * `TrackerItemView.finding`, `RequestApprovalStep.yes`, `Approval.yes` (`'fix'` shows “Fix it” / “Not now”) and
 * `NeedsYouItem.approvalYes` (which an older app's non-strict item simply leaves out).
 * Older apps parse definitions and tracker item types strictly, so the server hides definitions using `'finding'` or
 * `yes: 'fix'`, strips `yes: 'approve'` from `request_approval` steps and `Approval.yes`, and omits finding details
 * below this minor.
 */
export const TRACKER_FINDINGS_MINOR = 131;

/**
 * Session protocol minor (major 5) for wire-efficiency additions: `home.shell`, `hosts-metrics:<burrowId>` ephemeral
 * metric deltas, `preferences.updated`, optional `summary` on `home.changed`, omitting duplicate `needsYou` when
 * `needsYouList` is present, and optional summary/pagination query params on `automations.list`, `automations.runs`,
 * `notifications.inbox` and `things.page`.
 */
export const WIRE_EFFICIENCY_MINOR = 103;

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
 * Session protocol minor (major 5) for Finance overdue sales invoices and tax, KVK and accountant-handover dates:
 * `finance.deadlinesList`, `finance.deadlinesSet`, `finance.deadlineFilerSet`, To do `overdue_invoice` and `deadline`
 * items with `only=overdue|deadlines`, Overview's `nextDeadline` and `overdueSalesCount`, and Inbox items
 * `<business>:overdue_sales` and `<business>:deadlines`. Below it new optional fields and new To do kinds are omitted
 * and Inbox rewrites those reminders to Reports → Open invoices or Finance Overview.
 */
export const FINANCE_DEADLINES_MINOR = 52;

/**
 * Session protocol minor (major 5) for Finance's streamed period package for the accountant (`finance.exportsPackage`,
 * ZIP export stream per quarter or year). Below it the web hides the period package action and the op is absent.
 */
export const FINANCE_PERIOD_PACKAGE_MINOR = 54;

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
 * Session protocol minor (major 5) for *Screens in the app*: `desk.screens` says whether the Whombat's apps show their
 * screens on a page of their own (`inApp`), and `desk.screens.update` turns that on or off. Below it `inApp` is left
 * out, so an older app offers neither the switch nor the page.
 */
export const SCREENS_IN_APP_MINOR = 87;

/**
 * Session protocol minor (major 5) for one plain choice per supplier: To do's `supplierCards` (a supplier whose waiting
 * invoices in a business follow one choice of what they are for) and `finance.supplierChoice`, the owner's answer to
 * one. From it To do leaves the drafts a card covers out of its list; below it `supplierCards` is left out and those
 * drafts stay in the list, so an older app still reaches them one by one.
 */
export const FINANCE_SUPPLIER_CHOICE_MINOR = 90;

/**
 * Session protocol minor (major 5) for “Which business?” in bulk: To do's `businessGroups` (the questions one answer
 * settles together, by the person they are addressed to or by supplier), `finance.dossiersAnswerGroup` that answers
 * one, and `paidFrom` on a document's page while it waits for that question. Below it the fields are left out and the
 * web offers neither the groups nor *Private* on an invoice in a business or with Whombat's own draft.
 */
export const FINANCE_BUSINESS_GROUPS_MINOR = 91;

/**
 * Session protocol minor (major 5) for stopping a Finance business from a day: `endedOn` on a business and its summary
 * (the last day the business trades in Whombat), and the `business_stopped` look reason on Whombat's draft for an
 * invoice dated after it. Below it the field is omitted and the web hides and never sends it, and the reason reads as
 * `draft_outdated`.
 */
export const FINANCE_BUSINESS_STOP_MINOR = 92;

/**
 * Session protocol minor (major 5) for To do that starts with what the next VAT return needs: on its first page the
 * setup list of each business (`setup`, left out for good with `finance.setupDismiss`) and the next return's line
 * (`vatLines`); the `period` filter; a payment that only waits for its invoice counted on the invoice's row
 * (`paymentsHere`) instead of a row of its own; and the overview bank's accounts without statements
 * (`withoutStatements`). Below it all are left out and every payment keeps its own row.
 */
export const FINANCE_TODO_SETUP_MINOR = 93;

/**
 * Session protocol minor (major 5) for foreign-receipt rate suggestions and documents dated before a business's books
 * start: `suggestedRate` on To do items and `finance.dossiersGet`, `beforeStart` on To do, dossiers and Files, and
 * `finance.dossiersSetAsideBeforeStart`. Below it every new field is omitted and the web sends no new op.
 */
export const FINANCE_RATES_BEFORE_START_MINOR = 94;

/**
 * Session protocol minor (major 5) for Finance AI reading on shared mail folders and reading waiting documents on tap:
 * `finance.aiReadingReadWaiting`, `waiting` and `sharedBlocked` on `finance.aiReadingModels`, `waiting` on
 * `finance.aiReadingSet`, and `aiConsent` on `finance.dossiersGet`. Below it the new fields are omitted and the web
 * offers none of them.
 */
export const FINANCE_AI_SHARED_MAIL_MINOR = 95;

/**
 * Session protocol minor (major 5) for a purchase whose mail's own date Finance still looks up in the mailbox (mail
 * stored before Finance kept that date): `finance.dossierArrival` answers `looking_up` and To do's `waitsOn`
 * `arrival_lookup`, and an owner asked when such a document arrived gets no day filled in (`suggested` null). Below it
 * the state is `unknown`, the draft waits in To do without `waitsOn`, and `suggested` is the day Whombat stored it. A
 * box at this minor sends a dossier's documents with the mail's own date (`mailedAt`, null while unknown) at every
 * minor, as an older app drops what it doesn't know; an app reading an older box gets none and shows the stored day.
 */
export const FINANCE_ARRIVAL_LOOKUP_MINOR = 96;

/**
 * Session protocol minor (major 5) for *Later* on To do's setup list: `later` on `finance.setupDismiss` puts a fact off
 * for four weeks and its answer names the day it asks again (`until`), and a `statements_stop` fact says whether the
 * return's period is over (`periodEnded`). Below it both fields are omitted and the web offers only the permanent
 * answer an older box knows. A box at this minor asks for a year-end checklist in To do only once its year is over,
 * which the web's checklist says while the year runs.
 */
export const FINANCE_SETUP_LATER_MINOR = 97;

/**
 * Session protocol minor (major 5) for who a purchase is from when its text doesn't say: a supplier's name Finance
 * filled in from the business's bank payment or the mail (`payment` and `mail` on `FieldEvidence.source`), To do's
 * `whoFrom` on a `check_fields` row and `supplierHint` on `finance.dossiersGet`. Below it that evidence is left out (the
 * name stays) and the new fields are omitted.
 */
export const FINANCE_SUPPLIER_HINT_MINOR = 98;

/**
 * Session protocol minor (major 5) for one payment in one row of To do: the payment a booked invoice or receipt points to
 * waits under that item's row (`paymentsHere` on kind `item`, and `pair` there when the payment and the invoice fit each
 * other only), the payments of invoices a supplier's card stands for wait under the card (`payments` on a supplier
 * card), and the “Which business?” questions a group's card shows leave the list and the counts while no filter to one
 * reason or a return's period narrows it. Below it every payment keeps its own row, no card counts payments and the
 * grouped questions stay rows.
 */
export const FINANCE_ONE_PAYMENT_ROW_MINOR = 99;

/**
 * Session protocol minor (major 5) for the obvious bank answer first and the same answer for the rest: To do's
 * `sureAnswer` on a bank line (an answer its own words make sure of, filled in for one press), `sameWay` on
 * `finance.bankAnswer`'s reply (the party's other waiting lines) and `finance.bankAnswerSame` (the owner's yes). Below it
 * the fields are left out and the web offers neither.
 */
export const FINANCE_SAME_WAY_MINOR = 100;

/**
 * Session protocol minor (major 5) whose assistant helps with To do (Whombat finance.md, “The assistant”): it reads where
 * the money stands and what waits in To do in short, proposes many of To do's answers on one card the owner approves,
 * and puts a file from the owner's Chat into Finance. The web offers *Ask {assistant} to help* at the top of To do only
 * from this minor: an older box's assistant can't answer To do's questions.
 */
export const FINANCE_ASSISTANT_HELP_MINOR = 111;

/**
 * Session protocol minor (major 5) whose box says where an invoice or receipt stands (Whombat finance.md, the document
 * page): `finance.dossiersGet` sends a booked document's `item` (what is open on it, how and when it was paid, the
 * question how it was paid and the payment one press books), and an item's question in To do carries
 * `statementsThrough`, the last day its business's bank statements cover. Below it both are left out and the page says
 * only what the document itself shows.
 */
export const FINANCE_DOCUMENT_STANDING_MINOR = 114;

/**
 * Session protocol minor (major 5) whose apps read payroll tax for the accountant as a sure answer: To do's `sureAnswer`
 * `for_accountant` / `decide_later` with `tax: 'payroll_tax'` and its period, for a payroll tax payment that no payroll
 * run in Whombat covers. Below it such a line gets no sure answer: an older app reads only dividend tax there.
 */
export const FINANCE_PAYROLL_TAX_SURE_MINOR = 115;

/**
 * Session protocol minor (major 5) for documents with good first guesses: the supplier choices from car and fuel to
 * *Private* (`SUPPLIER_CHOICE_KEYS_BEFORE_MORE` are the older ones) with `suggestedFrom` and `suggestedWord` on a card and
 * `finance.supplierChoices`; To do's `receiptGroup`, `finance.itemAnswers` and the `card` answer, and `paidWith` on a
 * typed receipt; `reasons` on a “Which business?” group and a document's page; `vatGuesses` on the VAT return and the
 * accountant's `vat_guess` items; the `version` of a To do row's document and the `versions` of a same-supplier offer. Below it a card's newer choice is sent as the account it books on, the new fields and
 * items are left out, and every receipt keeps its own row.
 */
export const FINANCE_DOCUMENT_GUESSES_MINOR = 108;

/**
 * Session protocol minor (major 5) for payments grouped by party and the owner's rules: To do groups a party's waiting
 * payments (`paymentGroups`, answered together with `finance.bankAnswerGroup`), keeps payments to a supplier that sends
 * invoices out of the questions for two weeks (`invoiceWaits`), says what the owner's rules booked (`ruleBooked`) and
 * what Whombat knows of each waiting payment (`paymentHint`, the Bank tab's `hints`); the rules themselves
 * (`finance.bankRules`, `finance.bankRuleAdd`, `finance.bankRuleStop`, `finance.bankRuleBooked`,
 * `finance.bankRuleUndo`), the missing invoices' list (`finance.missingInvoices`) and the money-in answers
 * (`customer_paid`, `supplier_refund`). Below it the fields are left out, every payment keeps its own row and an
 * answer named by a newer one reads as none.
 */
export const FINANCE_PAYMENT_RULES_MINOR = 107;

/**
 * Session protocol minor (major 5) whose agent has a look (Whombat agent-looks.md): `Agent.look` and the onboarding
 * state's `agentLook` say which character to draw, and `agent.update` and the onboarding step take a `look`. An app
 * offers the look picker only at this minor; an older box's agent reads as Dusty and keeps him.
 */
export const AGENT_LOOK_MINOR = 101;

/**
 * Session protocol minor (major 5) from which a box keeps a prompt's description and its question (`description` and
 * `ask` on `prompts.save`). They came one release before this minor, without one of their own, so an app offers the two
 * fields from here; an older box refuses a save that has them.
 */
export const PROMPT_DESCRIPTION_MINOR = 103;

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
/** Deleting an archived channel for good (`channels.delete`): an app offers Delete only for a box at this minor or later. */
export const CHANNEL_DELETE_MINOR = 126;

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
  /** Box-to-client per-frame raw DEFLATE (`0x06`) on non-secret allowlisted reads and JSON export streams. */
  wireDeflateRaw: 'wire.deflate_raw',
  /** Conditional read caching (`RequestMessage.etag` → `ResultMessage.notModified: true`). */
  rpcEtag: 'rpc.etag',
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
