/**
 * Home API 2.0: a Home box shared by several people. The rule is 1.x's (`../version.ts`): the same major or no talk, a
 * minor only adds, both sides speak the lower minor. Major 2 changes who the Home box listens to: it keeps its own list
 * of people, each with several ways in, and checks every person itself. A Whombat no longer speaks for a person; it
 * carries that person's sealed session and does the jobs the owner allows. A 1.x Whombat or app and a 2.x Home box
 * refuse each other with `unsupported_version`, on every channel, in the first frame either side reads.
 */
import type { HomeApiVersion } from '../version.js';

export {
  formatHomeApiVersion,
  type HomeApiAgreement,
  HomeApiVersion,
  homeApiAgreement,
  parseHomeApiVersion,
  WhoMustUpdate,
} from '../version.js';

/**
 * This definition's version. Major 2 is the shared Home box: people with roles and ways in, invites, joining by the
 * letters with the owner's yes, the sealed app session and the jobs a linked Whombat may do. It keeps all of 1.2:
 * the home's pages, setting it up, its backups and control with the owner's pause. 2.1 adds rules and scenes the Home
 * box runs by itself (`rules.ts`), with the Home box as a doer of its own (`system`). 2.2 lets the owner choose the
 * release channel the Home box takes its updates from, Production or Beta (`updates.channel.set`). 2.3 is the Home box
 * without a Whombat: the letters on its app port on the home network (`ws://<address>:4792/letters`, so the person's
 * phone claims it directly) and the code that adds its own Link to the owner's Whombat account (`OwnLink.pending`).
 * 2.4 is the move from Home Assistant (`migration.ts`): a Whombat's own `ha.candidates` and `ha.handOver` for its owner, and
 * on the Home box `migration`, `migration.set`, `import.review`, `import.review.check`, `devices.place`, the daily match
 * score and why control is paused. 2.5 is your passkey on the Home box (`passkeys.ts`): the person's one passkey of
 * Whombat's opens it too, checked by the Home box itself, and lets their other phones and browsers in. 2.6 adds
 * passive-first network discovery (`discovery`, `discovery.scan`, `discovery.add`, `discovery.addManual`,
 * `discovery.ignore`), vendor `brand` slugs, Shelly Gen 4 + hardware ids, configurable Victron VE.Bus unit, and
 * direct home management (`place`, `place.set`, `floors.*`, `rooms.*`, `devices.update`, `devices.delete`). 2.7 is
 * remote help on the Home box (`remote-help.ts`): the owner lets Whombat support in for a while through the box's own
 * Link, confirmed with their passkey (`remoteHelp`, `remoteHelp.confirmBegin`, `remoteHelp.start`, `remoteHelp.stop`,
 * `remoteHelp.visits`, `remoteHelp.transcript`), and hears `remote_help` in `changed`. 2.8 expands devices, energy,
 * people and automations: `K` and `m³` units and `colour` readings/controls, five new makers (`zigbee`, `hue`,
 * `matter`, `homewizard`, `p1`) with per-maker sources/settings and 16 Shelly channels, Hue/HomeWizard discovery needs,
 * scrubbed HA `modbus` and device MAC/IPv4 summaries, device health (`health`, overview counts,
 * `DeviceRow`/`DevicePage.health`), direct Zigbee/Hue/Matter onboarding (`zigbee`, `zigbee.permitJoin`, `hue.pair`,
 * `matter.commission`), the on-box Matter voice bridge (`voice`, `voice.set`, per-device `voice`), role-based energy
 * sources and multi-period energy/tariff (`energy.sources`, `energy.sources.set`, `energy.tariff`,
 * `energy.tariff.set`, `energy` periods), multi-range `history` (`week`/`month`/`year`), per-person push registration
 * and notification settings (`notify.ts`: `notify.devices`, `notify.register`, `notify.unregister`, `notify.settings`,
 * `notify.settings.set`), home modes and guests (`mode.ts`: `mode`, `mode.set`), opt-in home/away presence
 * (`presence.ts`: `presence`, `presence.report`, `presence.share.set`), per-person favourites (`favourites.ts`:
 * `favourites`, `favourites.set`), switching off all lights in a home, floor or room (`lights.ts`: `lights.off`), and
 * rules extended with mode, presence and phone messages (`rules.ts`), plus `health`, `voice`, `mode`, `presence`,
 * `favourites` and `notify` in `changed`. 2.9 is device connectors (`connectors.ts`, HOM-225…HOM-233): the `connector`
 * maker and source (`DeviceRow.connector`, `Source` `via: 'connector'` with each action's Off, Ask me or Allowed), what
 * Home can do with a found device (`DiscoveredDevice.support`), discovery by SSDP, DHCP and USB, discovery in pages
 * without Home Assistant itself outside the move, the calls to add, learn, enable, set permissions for, remove and share
 * connectors (`connectors`, `connectors.*`), the builder that learns them with the owner's own AI (`builder.ts`:
 * `builder.status`, `builder.learning.set`, `builder.signin.*`, `builder.signout`), the `connector` error, the
 * `connector_build` and `connector_setup` live messages, and `connectors` and `builder` in `changed`.
 * 2.10 lets an owner choose direct updates without Link, list backups and check a recovery code
 * before locking it with their passkey in the app. 2.11 tells each person whether they may stop a running build.
 * 2.12 explains when Home cannot verify the Claude client for sign-in or a build.
 * 2.13 adds logical targets, plans, decision evidence, diagnostics and per-light feedback.
 * 2.14 adds dashboards the household arranges as the home's start screen, shared or personal, and brought in from Home
 * Assistant (`dashboards.ts`: `dashboards`, `dashboard`, `dashboards.save`, `dashboards.delete`, `dashboards.start.set`,
 * `ha.dashboards`, `dashboards.bringIn`); the AI move from Home Assistant, whose suggestions a person accepts
 * (`move-ai.ts`: `move.ai`, `move.ai.start`, `move.ai.cancel`, `move.ai.proposals`, `move.ai.decide`, the `move_ai`
 * live message); and rule checks against what Home Assistant did before a rule takes over, rule groups that take over
 * together and rules that can't be changed here (`rule-checks.ts`: `rules.check`, `rules.switch`'s `anyway`, `RuleRow`'s
 * `editable`, `check` and `group`); with the `conflict`, `rule_not_editable`, `check_needed` and `move_ai` errors and
 * `dashboards` and `move_ai` in `changed`.
 * 2.15 answers a dashboard one page at a time (`dashboard-pages.ts`: `dashboard`'s `page`), so a whole house's fits:
 * up to 40 pages, with limits on each page and on the pages' size together.
 * 2.16 lists every dashboard a person may see, the shared ones and their own personal ones (`personal-dashboards.ts`);
 * lets a page hold 96 lights, each answered once with its level, and adds the “All off” chip with the floors it names
 * (`dashboard-lights.ts`: `lights_off`, `DashboardLight`'s `control` and `level`, `DashboardView.floors`); and has
 * `move.ai.decide` answer the dashboards it saved and the suggestions it left as safety items now
 * (`move-ai-outcomes.ts`).
 * 2.17 has `rules.runs` say a step was left out because a scene Bring in made from Home Assistant may not set it
 * (`run-not-for-scenes.ts`: `RunSent.refused`'s `not_for_scenes`).
 * 2.18 lets an app ask for the start screen's reads in `app_hello.start` and receive what fits in `app_welcome.start`
 * (`fast-start.ts`), saving the serial startup round trips after the handshake.
 * 2.19 has a Whombat say on `ha.candidates` whether it also reads that Home Assistant's folder over SSH for Bring in
 * (`ha-files.ts`: `HaCandidate.files`); the app carries the folder's zip from the Whombat to `import.preview`.
 * 2.20 lets a person review a copy of an automation in another room and save it switched off.
 * 2.21 adds the routine workshop for owners and admins (`rules-workshop.ts`: `rules.workshop`): templates with typed
 * parameters that make rules saved off, helpers (toggles, numbers, choices, texts, timers, schedules and derived
 * values) that rules read and set as `helper.*` values, the owner's choice of which rules hear each provisioned event
 * source and which of its bounded payload fields they read, a dry run, who a run's messages reached, why a rule was
 * skipped and undo; lets the owner name the Home Assistant component a build reads (`build-reference.ts`:
 * `connectors.build.start`'s `reference`); and lets the owner repair a connector built on the Home box and roll it
 * back to a known-good version signed again (`connector-repair.ts`: `connectors.build.start`'s `repair`,
 * `connectors.repair`).
 * 2.22 is the familiar move-in from Home Assistant (`move-in.ts`): `ha.dashboards` says which dashboards people open
 * first and `dashboards.bringIn` can make the copy their start (`startFor`); Bring in reads the zip of Home Assistant's
 * folder and the Home box's own connection in one preview (`combineLive`, the preview's `sources`); owners and admins
 * see where each thing of the house stands, what keeps working without Home Assistant and what still blocks switching
 * it off (`migration.status`); and the owner may switch lights Home can't reach itself through Home Assistant while the
 * home moves (`migration.compatibility`, `migration.control`).
 * 2.23 lets the owner preview and clear imported Home Assistant records (`migration.clearImport`).
 * 2.24 is the migration ledger (`migration-ledger.ts`: `migration.ledger`): owners and admins read one row per original
 * automation of the frozen inventory, the household's essential tasks and the groups that move together, with a
 * versioned score; the owner chooses which tasks are essential, adds essential tasks Bring in couldn't find and accepts
 * changed sources, naming the revision seen.
 * 2.25 is channel review and local push setup, the owner's alone on the home network or the box's own Link: what
 * stands behind each value Home may write, who writes it and the rules whose approval no longer holds, with the owner
 * confirming or revoking the writer of a tie between equal routes after a preview (`device-channels.ts`:
 * `devices.channels`); and local MQTT and encrypted ESPHome devices through connections and keys the operator
 * provisioned, with exactly what was found, the capacity after a change before it is saved, and keys set, rotated and
 * revoked (`push-setup.ts`: `push.setup`).
 * 2.26 is groups, the owner's alone on the home network or the box's own Link (`groups.ts`: `groups`): every Home
 * Assistant group, aggregate and area selection Bring in used, with members added, removed and moved and the writes no
 * owner reviewed yet, approved at the version seen after a preview, never broadening a switched-on rule; and local
 * groups of lights and other outputs the owner makes, changes and removes without Home Assistant.
 *
 * 2.27 is entity coverage and app sensors. Owners and admins read the inventory's own score apart from the ledger's:
 * every entry of the frozen Home Assistant inventory measured by its reads, events, writes and freshness, with the
 * parallel tracks, what is unsupported by kind and the queue of what is left; the owner alone reads an entry's details
 * and freezes or accepts the next baseline after a preview, on the home network or the box's own Link
 * (`entity-coverage.ts`: `migration.entities`). Each person binds their own phone to report its battery level and
 * whether it is charging, for themselves or the household, for a term they choose (`app-sensors.ts`: `app.sensors`).
 *
 * 2.28 is operation reviews (`operation-reviews.ts`: `rules.operations`). Owners and admins read the complete ordered
 * effects of a rule, a scene or a draft of either before they switch it on or save it: every write with its operation,
 * each scene expanded in place, waits, nested branches and scripts with their guards, and branches that do nothing as
 * quiet effects, with each problem and whether a save or switch refuses it. A save or switch names the review it saw
 * (`reviewed`) and answers the operation grant it stored (`accepted`); one whose effects changed since, or can't run as
 * written, answers its older error with `operation` saying why. Bring in's preview and commit count the calls Home has
 * no exact operation for and its partial scenes, and the call pages through those calls by the ledger's references.
 *
 * 2.29 is a group's actions and more kinds of helper. The owner, on the home network or the box's own Link, previews
 * one action of a group with its exact value, member by member (written, or left out and why), runs it once with the
 * preview's token and a request id, reads back how each member went, and turns the action into ordinary steps for a rule
 * that never reach a member that joins later (`group-actions.ts`: `groups.actions`). Owners and admins keep counters and
 * numbers without a unit as helpers, apart from 2.21's workshop, and read what Bring in did with each imported helper by
 * fixed codes (`rules-helpers.ts`: `rules.helpers`).
 *
 * 2.30 is incident alerts and consent to presence inputs. A rule's message may be an incident alert that opens, updates
 * and resolves one incident, with quiet hours, the roles it reaches, its answers and their expiry, and a rule may act on
 * an authorised answer to one of its own incidents (`incident-steps.ts`: `RuleDo` `incident`, `RuleWhen`
 * `alert_answer`); a run says why a copy waits or went to nobody (`held`, `quiet_hours`, `not_in_role`, `duplicate`).
 * Each recipient's own app opens an alert, which is its delivery on that device, and answers it once
 * (`incident-alerts.ts`: `notify.alert.open`, `notify.alert.reply`); each person sets their own quiet hours
 * (`notify.settings`' `quiet`). Each person says yes or no to the local presence inputs bound to them, by an opaque ref
 * at the revision they saw (`presence-inputs.ts`: `presence.inputs`, `presence.inputs.set`). Below 2.30 a rule with an
 * incident part or trigger reads as its plain message and can't be saved over.
 *
 * 2.31 is cameras and doorbells (`cameras.ts`). Everyone lists what each camera is doing, and a linked Whombat's screen
 * the same without media (`cameras`). A person sees a snapshot, in pieces of 32 KiB up to 2 MiB, or a stream session
 * on the home network, only with the owner's grant for them and that camera, which ends after 1 to 90 days and on any
 * change of their role (`cameras.snapshot`, `cameras.stream.open`, `cameras.stream.close`); never through a Whombat.
 * The owner grants and revokes at the revision seen (`cameras.access`, `.set`, `.revoke`). The workshop lists the
 * operator's camera rows as event sources (`EventSourceRow` `kind: 'camera'`, `workshop-cameras.ts`), whose listeners
 * the owner chooses; below 2.31 they aren't listed.
 *
 * 2.32 is authoring lighting routines (`light-steps.ts`, `lighting.ts`). A rule's `time` condition may hold in some
 * months only and over the whole day (`00:00` to `24:00`), so a season is written as the engine keeps it; a `set` step
 * to a light value may fade (`transitionMs`) and keep a floor (`minLevel`), sent exactly or refused, and a review names
 * an option a light doesn't take or that conflicts (`unsupported_option`, `conflicting_options`). A workshop template
 * may offer a manual override the person reviews and sets when they use it (`hold`). Owners and admins read what each
 * light takes, read a rule as a lighting routine checked against the home with the values that would fix it now,
 * compare two routines, repair one into a draft they review and save as any change, and read what Bring in did with
 * Home Assistant's occupancy lights (`rules.lighting`). Below 2.32 such a rule reads without them and can't be saved
 * over, and none of them may be sent (`lighting-for-minor.ts`).
 *
 * 2.33 is Home workflows (`workflows.ts`): climate, water and charging set up, rehearsed, reviewed, repaired and
 * controlled on the Home box without Home Assistant. Everyone reads how each family stands, its gaps with their repair,
 * the feeds granted to it and its stale inputs (`workflows`). The owner alone, on the home network or the box's own
 * Link, sets one up one typed item at a time, previews it as a dry run, saves it switched off with an undo and switches
 * it on by the digest reviewed (`workflows.setup`), grants a member one item's controls for a while
 * (`workflows.grants`) and settles or cancels a charger's payment requests outside Home (`workflows.payments`). Admins
 * override, hold, queue and clear as the workflows allow; anyone stops watering (`workflows.control`). Effects are
 * simulated: no call or field can release live effects or move money.
 *
 * 2.34 is the local alarm and its locks and gates, disconnected (`alarm.ts`, `alarm-setup.ts`, `alarm-model.ts`).
 * Everyone reads the alarm by role (`alarm`): each partition's phase, what keeps it from arming, latched incidents
 * without who acknowledged them, their own grants and what needs doing; the owner alone also what stands between it and
 * driving equipment. A person arms, disarms (with bypass), acknowledges and resets (an owner or admin), releases a lock
 * or gate and secures one, each only by their own explicit grant in the setup and at the revision seen
 * (`alarm.arm`, `alarm.disarm`, `alarm.acknowledge`, `alarm.reset`, `alarm.access.release`, `alarm.access.secure`).
 * The owner previews a typed setup or an undo against the box's equipment and people, saves it off with a five-minute
 * single-use token, and switches it between off and shadow (`alarm.setup`, `alarm.setup.preview`, `alarm.setup.save`,
 * `alarm.operation`), on the home network or the box's own Link. Outputs stay disconnected: no siren sounds and no lock
 * or gate moves. No screen, assistant, alert answer or the box's root socket operates or sets it up.
 *
 * 2.35 is local media and displays, online accounts and the maintenance review. Everyone lists the operator's players
 * and player groups with their state now and what they may ask of each, and acts on one player once with a request id,
 * checked like any routine's step; a linked Whombat's screen lists the players that aren't private (`media.ts`:
 * `media`, `media.act`). A rule's step may act on a player (`media-steps.ts`: `RuleDo` `media`) with the media grant an
 * owner or admin gives after reading its review, naming the review seen (`media.review`, `media.grant`,
 * `media.revoke`). The owner keeps online accounts read only, with explicit scopes, consent expiry, revocation,
 * failures and quota and the appliances each reports, and no sign-in yet (`online-services.ts`: `online`,
 * `online.set`). Owners and admins read Bring in's maintenance jobs by what a resident would notice, and the owner
 * confirms what the Home box covers (`maintenance-review.ts`: `migration.maintenance`,
 * `migration.maintenance.confirm`). Below 2.35 a rule's media steps are left out and the rule can't be saved over
 * (`media-for-minor.ts`).
 *
 * 2.36 is flows (`flows.ts`, `flows-call.ts`): routines owners and admins make on the Home box without Home Assistant
 * that choose between guarded branches, repeat at most 16 times, run branches in parallel, wait for a value with a
 * timeout, delay, keep typed number variables and call reusable scripts with typed parameters, each run `restart`,
 * `single`, `queued` or `parallel`. Every part is one the rule engine already runs, within its limits, with fixed
 * targets only and no expression, template or service name. They are drafted, dry run and saved switched off with an
 * undo (`rules.flows`), reviewed by `rules.operations` and switched on by `rules.switch`, both naming the review. A flow
 * reads as a rule that can't be edited elsewhere (`editable: false`), so an older app reads it and can't overwrite it.
 *
 * 2.37 lets the owner, on the home network only, store the pin a fixed Modbus device (the Victron GX, the car charger,
 * the ventilation) is missing: a built-in profile, the identity typed from the unit and the exact default writes that
 * stay allowed, previewed and then confirmed with the same request and a single-use token; a stored or preserved pin
 * stays the operator's (`equipment-review.ts`: `equipment.review`). A rule row says why one run can't be sent whole
 * within the routines' rate limits (`rule-burst.ts`: `RuleRow.burst`); below 2.37 it isn't sent.
 *
 * 2.38 adds dashboard widgets, conditional display, measured freshness and a household forecast.
 * 2.39 adds adjustable dashboard layouts, controls, charts and per-dashboard household organisers.
 *
 * 2.40 lets a scene act on players in order, within a reviewed grant and the permissions of whoever presses it.
 * A person confirms any step that needs it against the exact review. Older apps and shared screens apply the
 * scene's values only. An older app cannot edit away media steps or add such a scene to a rule.
 *
 * 2.41 lets a person with a stream grant open a live camera view on the home network (`cameras.live`).
 * Only the app session that opened it can read its JPEG frames in 32 KiB pages. Each view holds one frame
 * and ends on expiry, inactivity, lost access or a change of role. Older apps see no `CameraRow.liveView`.
 *
 * 2.42 lets an owner on the home network sign in to a configured provider for an existing read-only account
 * (`online.signIn`). The owner sees a short code and the provider’s configured page. Older apps still see
 * `not_offered`, and the account's credentials stay with the drivers.
 *
 * 2.43 lets a water zone's feedback be a flow switch (`workflows-water-flow.ts`: `measures: 'flow'`): on a pumped
 * supply the Home box proves the opening by the valve's own reading, starts the pump, then waits for water. Left out,
 * it is the valve's position. An older app never sends it, never reads such a zone and can't edit a water setup that
 * holds one (`unsupported_version`).
 *
 * 2.44 lets the owner's Whombat read what needs them at home for its Inbox, once, with a touch of their passkey
 * (`app-inbox.ts`): on the app session's sealed channel the app sends `app_inbox_start` instead of `app_hello`. The
 * box waits once for `app_inbox` with an assertion over its own challenge (`homeInboxChallenge`). It answers with
 * the home's name, the joins waiting,
 * a late backup, the devices that need a look and the pause (`app_inbox_summary`), or `app_refused`, and closes. No
 * session opens and no way in is added. An older Home box is never asked. On the person's own connection,
 * `notify.devices` can name the app receiving each alert so they can tell two installations apart.
 *
 * 2.45 adds open-route fields (`open-route.ts`): `app_welcome.openRelay` names the relay worker the Home box takes
 * open streams on so apps reach it directly instead of the default relay, and `join_start.claim` carries the unclaimed
 * Home box's six-letter claim secret inside the encrypted letters channel so claims run over the open route without
 * exposing the secret to the relay.
 *
 * 2.46 is native control (`native-control.ts`): every target Home controls is changed through `targets.review` and
 * `targets.choose`, in every room, with no policy to pick. A `control` on a target's value goes through the same engine
 * and, when Home would ask to confirm replacing someone's choice or can't take it now, sends nothing and answers `held`
 * so the app can show Home's review. Pages say whether Home's clock is trusted (`clock`), and a device that can't
 * report back ends `no_feedback`. Group actions and scenes leave a held target as it is. An older app still reads
 * `policy` (`pilot`), hears `held` as `unsupported_version` and sends nothing past a hold.
 *
 * 2.47 is the Whombat assistant on the Home box itself (`assistant-host.ts`: `assistant.host`). The owner reads how it
 * stands on this host (`unknown`, `unsupported` with the hardware's reasons, `available`, `installing`, `running`,
 * `stopped`, `failed`, `disabled`, or `attention` when recovery needs inspection), whether it uses the internet from the
 * box and whether the box may download updates through its own Link and directly. On the home network, in their own
 * app session, the owner approves one step (install, start, stop, disable or discard an unfinished first installation)
 * at the revision seen. An install requires the current disclosure. The answer is a short, single-use numeric code for
 * the box's own console.
 * The call itself changes no guest state. Below 2.47 the call is unknown.
 * 2.47 also keeps the assistant each owner and admin chose for the home on the Home box (`assistant-choice.ts`:
 * `assistant.choice`), so it follows them between their apps: their own choice only, read and written at the revision
 * seen, ids and names only, never through a screen, an assistant or the root socket. Below 2.47 each app keeps the choice
 * on its own device. Members cannot ask about a home or set a choice on the box.
 * On the device page, `assistantRule` tells the app when Home allows a device in an assistant automation draft.
 * A cover, light or relay can operate a door, gate or window. Manual controls keep their own rules.
 *
 * A device reporting `previews` in notify.devices accepts devicePreview in notify.settings.set.
 *
 * In `connectors`, `setup.directory` advertises `connectors.directory` and `setup.hue` advertises
 * `connectors.guide` for local, resumable Hue pairing. Check these flags even on 2.47.
 * A box reporting `setup.knx` in `connectors` offers KNX light mapping (`knx.mapping`). A new point listens first. Enabling commands takes
 * a second review after Home has seen independent feedback.
 * 2.47 boxes can report Wi-Fi diagnostics on a device for an owner or admin.
 * A 2.47 box reporting `location: true` in `presence` offers `presence.location`, a private 15 or 60 minute
 * check-in to named people who share presence. Only the sender sees the audience. Check the flag before use.
 * A separate liveLocation flag offers presence.live for a phone's latest private or explicitly shared fix.
 *
 * 2.48 adds Dutch day-ahead electricity prices (`energy.prices`). Admins enable the feed without a Link subscription,
 * choose separately whether to use it for control and keep contracts by effective day (`energy.contract`,
 * `energy.contract.set`). Below 2.48 the three calls are unknown. Existing energy and fixed tariff calls still work.
 *
 * 2.49 adds presence.places, presence.photo and optional named-place arrival and departure triggers.
 *
 * 2.50 adds a Dutch supplier catalogue and dated tax periods (`energy.providers`). Owners and admins can
 * confirm a plan, individual changes and whether to apply future taxes (`energy.provider.set`). Below 2.50
 * both calls are unknown. Days with conditional export keep known import prices. Earlier apps see market rates on these days.
 *
 * 2.51 adds “almost home” to `presence.places`: with `settings.arrival` on, the household sees which saved place a
 * person left and, from halfway home, about when they'll arrive (`left`, `expected`, the `arrival` action). Their phone
 * works it out and never sends the route. Earlier apps see Away.
 *
 * 2.52 adds a car charger as one picture (`charger`), the cheapest hours for a goal (`charger.plan`), what past
 * charges took (`charger.history`) and the household's choice of how Home charges the car (`charger.set`). Below 2.52
 * the four calls are unknown and `energy` still tells the charger's state, power and last charge.
 *
 * 2.53 lets owners and admins add, change and remove any ordinary KNX device in the app (`knx.devices`). `knx.mapping`
 * stays for older apps.
 *
 * 2.54 starts an automation with any button Home knows and switches a room off in one step (`buttons`, `buttons.find`,
 * `buttons.name`, `rooms.off`). Earlier apps can't edit an automation that has either.
 *
 * 2.55 adds gates, garage doors and locks as devices of their own (`access.ts`, `access-setup.ts`): their state, a
 * personal right to open each, closing and locking, history, the owner's setup and test, and an automation step that
 * closes or locks, or opens a gate at a time the owner allowed. Earlier apps read one as a contact and can't move it.
 *
 * 2.56 lets the energy manager work for any home. `energy.setup` says which equipment does what, the home's limits and
 * what Home may do, `energy.setup.save` keeps the owner's answers, `energy.setup.check` and `energy.setup.test` show
 * that a reading and a device are right, and `energy.now` says what Home does now and why. Below 2.56 the five calls are
 * unknown; the car charger's card and the energy manager's rule keep working as before.
 *
 * 2.57 readies climate for any home that heats and cools with water (`workflows-climate-ready.ts`): one floor for both with
 * a changeover, room thermostats and times, found equipment to choose from (`workflows.candidates`), checks a person makes
 * on their own equipment while Home only watches (`workflows.checks`), and the owner's own step to real use
 * (`workflows.live`), which a release must allow first.
 *
 * 2.58 does the same for watering (`workflows-water-ready.ts`): a limit kept by the valve itself, a main valve, a season
 * and rain by amount.
 *
 * 2.59 lets the local alarm run for real once its steps are done (`alarm-live.ts`: `alarm.checks`, `alarm.evidence`,
 * `alarm.live`), adds personal codes, passkey proof, panic and its log (`alarm.codes`, `alarm.proof`, `alarm.panic`,
 * `alarm.log`), sensor quality, also before a sensor is chosen (`alarm.sensors`), sounds and the home's own locks and
 * gates in its setup, an alarm trigger, condition and arming step for routines, safety sensors that warn at any time
 * (`safety.ts`), what an opened alert is about, and a test of one's own phone (`notify.test`). Below 2.59 a rehearsing alarm reads
 * as before; a live one, or a setup that uses any of this, is `unsupported_version` in every alarm call.
 *
 * 2.60 lets the owner set up in the app what an operator used to place on the box: cameras, players and screens, an MQTT
 * broker and ESPHome nodes (`connections.setup`), weather from the home's own sensors or an area forecast, with a solar
 * forecast worked out on the box (`weather.setup`), and calendars, webhooks, MQTT messages and presence inputs for
 * routines (`events.setup`). Secrets are only ever inputs, except a webhook's key, shown once when it is made. Older apps
 * see what was set up, and can't change it.
 *
 * 2.61 lets an owner or admin add a device of a ready-made connector by its address (`connectors.address`): Home looks
 * who answers there, shows it, and adds it on a yes. It also moves a saved one to another address, port or unit id. The
 * directory says which families can be added this way (`byAddress`), before they are on the box. Older apps don't see
 * those until one is added.
 *
 * 2.62 brings along what a person's own Whombat is already connected to (`bring-along.ts`): the Whombat names those
 * connections for its owner and seals each login to a lock the Home box made for one draft (`connections.setup` `lock`), so
 * the app that carries it can't read it. `assistant.choice` remembers the yes and what was handled (`bring`). A found device
 * says which connector reads it and how sure Home is (`family`, `fit`), a scan can look for one family, the list says which
 * networks Home hears, and the directory says whether a family was ever tried on the real thing (`tried`).
 *
 * 2.63 adds the owner's health report (`health.doctor`), the household's energy plan (`energy.plan`), owner opt-in
 * to scheduling (`energy.plan.use`) and local transcription in a single app session (`voice.listen`).
 * Older versions know none of these calls.
 *
 * 2.64 adds opt-in routine suggestions and backup verification for the owner.
 * 2.65 lets the owner read the latest local Beta rehearsal.
 * 2.66 estimates when to warm a room for a given local time. No schedule is saved.
 * 2.67 explains recorded choices, previews and checks fixes, compares electricity plans and guides device replacement.
 */
export const HOME_API: HomeApiVersion = { major: 2, minor: 67 };
