/**
 * The box's own settings (docs/decisions/assistant-settings.md): This Whombat's health, network, backups, screens,
 * voice typing, licence, remote help, diagnostics, the services, and the widgets pinned on a page.
 */
import type { OperationName } from '../operations.js';
import type { AssistantSetting } from './types.js';
import { ask, change, check, guarded, NONE, never, read, typed } from './types.js';

export const BOX_SETTINGS = {
  'appliance.status': read('appliance.overview', 'Read how this Whombat is doing'),
  // Whombat Home pairing and calls stay the person's directly (ephemeral + secret).
  'homeBox.call': NONE,
  // Home Assistant's folder, read over the owner's own SSH key for Home's Bring in: the owner's app asks, never the assistant.
  'homeBox.haFiles': NONE,
  // People open Whombat at app.whombat.com: the box's own address has no page, no name to choose and no rename, so the
  // assistant neither reads nor changes it. Open from anywhere (Network and access) changes only on the owner's yes:
  // off, away from home only Tailscale opens it, the owner's own apps too.
  'ownAddress.status': NONE,
  'ownAddress.reach.set': ask('appliance.network', 'Turn “Open from anywhere” on or off'),
  // Closing the old address can shut out people who sign in only there: only on the owner's yes.
  'ownAddress.closed.set': ask('appliance.network', 'Close or reopen the old address'),
  'ownAddress.check': NONE,
  'ownAddress.rename': NONE,
  // Linking the box to an account stays on the page, which shows whose account the code is on first.
  'account.link.lookup': never('appliance.network', 'Look up whose account a link code is'),
  // Linking shows whose account the code belongs to before it links: that confirmation is on the page.
  'account.link': never('appliance.network', 'Link this Whombat to your account'),
  // Reach and Updates (4.4): how the box is reached and where its updates come from change only on the owner's yes,
  // every time: turning Whombat Link off can cut their devices off.
  'reach.get': read(
    'appliance.network',
    'Read how this Whombat is reached: Whombat Link, Open from anywhere, the old address and Tailscale',
  ),
  'link.on': ask('appliance.network', 'Turn Whombat Link on'),
  'link.off': ask('appliance.network', 'Turn Whombat Link off'),
  'link.whombats': read('appliance.network', 'Read which other Whombats share this Whombat Link account'),
  // Which emails go out through Whombat Link is a privacy choice: the person says yes on a card each time.
  'link.mail.set': ask('you.notifications', 'Choose which emails Whombat Link sends you'),
  'updates.channel.get': read('appliance.about', 'Read which updates this Whombat takes'),
  'updates.channel.set': ask('appliance.about', 'Choose Production or Beta updates'),
  // Whether updates wait for the owner, and the owner's yes to one: theirs alone, so nobody acting for them turns it off.
  'appliance.update.ask': never('appliance.about', 'Turn “Ask before updating” on or off'),
  'appliance.update.install': never('appliance.about', 'Install an update that waits for the owner'),
  // Looking for a newer version now only does sooner what the box does each hour; what waits for the owner still waits.
  'appliance.update.check': change('appliance.about', 'Check for updates now'),
  // When updates install is a choice of hours, not of trust: an update still waits for the owner where they asked.
  'appliance.update.window': ask('appliance.about', 'Choose when this Whombat installs its own updates'),

  'audit.export': never('advanced.audit', 'Export the signed audit log'),
  'audit.get': read('advanced.audit', 'Read one entry of the audit log'),
  'audit.list': read('advanced.audit', 'Read the audit log'),
  'audit.verify': read('advanced.audit', 'Check that the audit log is intact'),

  'backup.adopt': never('appliance.backups', 'Join an earlier Whombat’s backups to bring it back'),
  // Where the box backs up: the assistant fills in the place, the person types its passwords and keys on the card.
  'backup.configureDestination': typed(
    'appliance.backups',
    'Set where the box backs up (it needs a password)',
    {
      restPassword: ['password', 'optional'],
      adoptPassword: ['backupPassword', 'optional'],
      s3AccessKeyId: ['accessKeyId', 'optional'],
      s3SecretAccessKey: ['secretAccessKey', 'optional'],
      sftpHostKey: ['hostKey', 'optional'],
    },
  ),
  'backup.forgetPlace': ask('appliance.backups', 'Forget a place that keeps the backups'),
  'backup.check': change('appliance.backups', 'Check that a backup restores'),
  'backup.checkpoints': read('appliance.backups', 'Read the list of backups'),
  'backup.linkCopies': read(
    'appliance.backups',
    'Read which copies at Whombat Link a Whombat can be brought back from',
  ),
  'backup.finishRestore': never('appliance.backups', 'Finish bringing a Whombat back'),
  // The person's own yes at the claim: the assistant acts on it, it never gives it.
  'backup.letAssistantSetUp': never('appliance.backups', 'Say yes to backups at the claim'),
  'backup.overview': read('appliance.backups', 'Read the backups, the places and the options'),
  // The copy somewhere else: the assistant fills in the bucket, the person types its key on the card.
  'backup.offsite': read('appliance.backups', 'Read how the copy of the backups somewhere else is doing'),
  'backup.setOffsite': typed(
    'appliance.backups',
    'Keep a copy of the backups somewhere else (it needs a key)',
    {
      accessKeyId: 'accessKeyId',
      secretAccessKey: 'secretAccessKey',
    },
  ),
  'backup.removeOffsite': ask('appliance.backups', 'Stop keeping a copy of the backups somewhere else'),
  'backup.copyOffsite': change('appliance.backups', 'Copy the backups somewhere else now'),
  // Only finds the earlier Whombat's locked backup details next to its backups; nothing opens them without a passkey.
  'backup.findKits': never(
    'appliance.backups',
    'Look for an earlier Whombat’s locked backup details on the network',
  ),
  // Getting one thing back (backup-look.md): looking is a read; bringing back only adds, and always asks first.
  'backup.look': read('appliance.backups', 'Open a backup to look inside it'),
  'backup.lookBring': ask('appliance.backups', 'Bring things back from a backup'),
  'backup.lookClose': change('appliance.backups', 'Close a backup that was opened to look inside it'),
  'backup.lookContents': read('appliance.backups', 'Read what is in a backup that is open'),
  'backup.moveLocal': ask('appliance.backups', 'Move the backups left on this Whombat to the backup place'),
  'backup.policy': read('appliance.backups', 'Read how often backups run and how long they are kept'),
  'backup.removeLocal': ask('appliance.backups', 'Remove the backups left on this Whombat'),
  'backup.restore': never('appliance.backups', 'Bring a Whombat back from a backup'),
  'backup.restoreState': read('appliance.backups', 'Read how bringing a Whombat back is going'),
  'backup.setPolicy': ask('appliance.backups', 'Change how often backups run and how long they are kept'),
  // Its answer holds the line the person pastes into their NAS, so it stays on the page.
  'backup.placeByHand': never('appliance.backups', 'Set up a backup place by hand'),
  'backup.placeCheck': change('appliance.backups', 'Check that a backup place works'),
  'backup.places': read('appliance.backups', 'Read the places that can keep the backups'),
  // The passkey that locks the backups and the paper copy are the person's own, on their device.
  'backup.paperCopy.confirm': never(
    'appliance.backups',
    'Note that the paper copy of the backup details was saved',
  ),
  'backup.passkeyKey.remove': never('appliance.backups', 'Stop a passkey from opening the backups'),
  'backup.passkeyKey.verifyBegin': never('appliance.backups', 'Verify a passkey opens the backups'),
  'backup.passkeyKey.verifyConfirm': never('appliance.backups', 'Confirm a passkey opens the backups'),
  'backup.passkeyKey.set': never('appliance.backups', 'Use a passkey to open the backups'),
  'backup.recoveryMaterial': never('appliance.backups', 'Show the recovery details for the backups'),
  'backup.runNow': change('appliance.backups', 'Back up now'),
  'backup.sshPublicKey': read('appliance.backups', 'Read the key a backup place needs to trust'),
  'backup.status': read('appliance.backups', 'Read how the backups are doing'),
  'backup.usePlace': ask('appliance.backups', 'Back up to a different place'),

  'backups.create': never('appliance.backups', 'Make a backup file'),
  'backups.defaults': read('appliance.backups', 'Read what a new backup file includes'),
  'backups.estimate': read('appliance.backups', 'Read how big a backup file would be'),
  'backups.get': read('appliance.backups', 'Read one backup file'),
  'backups.getRestore': read('appliance.backups', 'Read how a restore is going'),
  'backups.getUpload': NONE,
  'backups.inspect': never('appliance.backups', 'Look inside a backup file'),
  'backups.list': read('appliance.backups', 'Read the backup files'),
  'backups.remove': ask('appliance.backups', 'Delete a backup file'),
  'backups.removeUpload': NONE,
  'backups.restore': never('appliance.backups', 'Restore a backup file'),
  'backups.setDefaults': change('appliance.backups', 'Choose what a new backup file includes'),
  'backups.stage': NONE,

  'burrows.clearLocalModel': ask('advanced.ai', 'Remove the custom AI model'),
  'burrows.clearWebSearch': ask('advanced.ai', 'Turn off web search'),
  'burrows.create': NONE,
  'burrows.get': read('appliance.overview', 'Read this Whombat’s name and time zone'),
  'burrows.setAgentsReachLan': ask(
    'advanced.network',
    'Let the assistant’s commands reach your local network, or not',
  ),
  // The accent colour is a change; what the Whombat is for, and the defaults that come with it, ask.
  'burrows.setPurpose': guarded(
    change('appliance.help', 'Set what this Whombat is for and pick its accent colour'),
    { 'body.purpose': 'ask', 'body.applyDefaults': 'ask' },
  ),
  'burrows.setAiGateway': ask('advanced.ai', 'Send the AI through the AI gateway, or stop'),
  'burrows.setDiggerAllTurns': NONE,
  // Projects are gone; older apps' switch changes nothing.
  'burrows.setProjects': NONE,
  'burrows.setDiggerNewChats': NONE,
  // A model's or web search's key is typed by the person on the card; the assistant fills in the rest.
  'burrows.setLocalModel': typed(
    'advanced.ai',
    'Set a custom AI model (https service or network server; may need a key)',
    { 'body.apiKey': ['apiKey', 'optional'] },
  ),
  'burrows.setWebSearch': typed('advanced.ai', 'Turn on web search with a Brave Search key', {
    'body.apiKey': 'apiKey',
  }),
  'burrows.slugCheck': NONE,
  'burrows.testLocalModel': typed('advanced.ai', 'Try a custom AI model before saving it', {
    'body.draft.apiKey': ['apiKey', 'optional'],
  }),
  'burrows.testWebSearch': check('advanced.ai', 'Check the web search key again'),
  'burrows.update': change('appliance.overview', 'Rename this Whombat, set its time zone or link previews'),

  // Where this Whombat is, for the weather and the news it suggests: the person may say it in Chat (“we live in Breda”).
  'place.find': read('news', 'Look up a place on OpenStreetMap'),
  'place.set': change('news', 'Set where this Whombat is, for the weather and local news'),
  // Which news sites this Whombat reads: nothing is read from a site until it is on.
  'news.sources': read('news', 'Read the news sites that are on and the ones suggested'),
  'news.setSources': change('news', 'Turn news sites on or off'),
  // A site of the person's own is read every quarter of an hour, and what it says reaches the assistant: their yes.
  'news.addSite': ask('news', 'Add a news site'),
  'news.browse': read('news', 'Browse the news sites suggested in a country'),
  // A list from another reader names sites as adding one does: the person's yes each time.
  'news.importSites': ask('news', 'Add news sources from another reader’s list'),

  'changeWindow.get': read('appliance.about', 'Read the quiet hours for updates and restarts'),
  'changeWindow.set': ask('appliance.about', 'Change the quiet hours for updates and restarts'),

  // What's protected (backup-trust.md): a read; restore tests touch the person's servers, so each is their yes.
  'protected.get': read('appliance.backups', 'Read what’s protected and where its copies are'),
  'restoreTests.set': ask('appliance.backups', 'Turn weekly restore tests of a server’s machines on or off'),
  'restoreTests.run': ask('appliance.backups', 'Test a machine’s backup now'),

  // Someone at the screen asks to unlock it: only the person answers that.
  'desk.answerUnlock': never('appliance.screen', 'Answer a request to unlock the screen'),
  'desk.get': read('appliance.screen', 'Read how the box’s screen is set up'),
  'desk.pair': typed('appliance.screen', 'Pair a screen (it needs a code)', {
    code: 'screenCode',
    pin: 'pin',
  }),
  'desk.preview': read('appliance.screen', 'Preview what the screen will show'),
  'desk.screen.add': never('appliance.screen', 'Add a screen (it needs a code)'),
  'desk.screen.addPage': change('appliance.screen', 'Make a new page of widgets on a screen'),
  'desk.screen.get': read('appliance.screen', 'Read one screen and what it shows'),
  'desk.screen.remove': ask('appliance.screen', 'Remove a screen'),
  'desk.screen.try': change('appliance.screen', 'Try a layout on a screen'),
  'desk.screen.update': change('appliance.screen', 'Change what a screen shows'),
  'desk.screen.views': read('appliance.screen', 'Read the views a screen can show'),
  'desk.screens': read('appliance.screen', 'Read the screens and what they show'),
  'desk.screens.update': change('appliance.screen', 'Show the screens in the app, or stop'),
  'desk.setName': change('appliance.screen', 'Rename the box’s screen'),
  'desk.setPin': typed('appliance.screen', 'Set the screen’s PIN', { pin: 'pin' }),
  'desk.setScreen': ask('appliance.screen', 'Switch the box’s screen on or off'),
  'desk.startPairing': NONE,
  'desk.tryOnScreen': change('appliance.screen', 'Try a layout on the box’s screen'),
  'desk.unpair': ask('appliance.screen', 'Disconnect the box’s screen'),
  'desk.update': change('appliance.screen', 'Change what the box’s screen shows and when it rests'),
  // Only as an export stream (a sound file): nothing the assistant reads.
  'desk.voiceSample': NONE,
  'desk.widgets': read('appliance.screen', 'Read the widgets a screen can show'),

  'diagnostics.create': change('advanced.diagnostics', 'Make a diagnostic bundle for support'),
  'diagnostics.delete': ask('advanced.diagnostics', 'Delete a diagnostic bundle'),
  'diagnostics.download': never('advanced.diagnostics', 'Download a diagnostic bundle'),
  'diagnostics.list': read('advanced.diagnostics', 'Read the diagnostic bundles'),
  'diagnostics.preview': read('advanced.diagnostics', 'Read what a diagnostic bundle holds'),

  // The manager's, through the admin socket; never over a session.
  'health.get': NONE,

  // The page with Claude's and ChatGPT's state on this machine and its “Check again”.
  'host.agents': read('agent.ai', 'Read whether Claude and ChatGPT are ready to answer'),
  'host.bluetooth': read('appliance.hardware', 'Read the box’s Bluetooth and its devices'),
  'host.bluetooth.cancel': change('appliance.hardware', 'Cancel pairing a Bluetooth device'),
  // The person checks the code on the device, so only they confirm.
  'host.bluetooth.confirm': never('appliance.hardware', 'Confirm the code when pairing Bluetooth'),
  'host.bluetooth.connect': change('appliance.hardware', 'Connect a Bluetooth device'),
  'host.bluetooth.disconnect': ask('appliance.hardware', 'Disconnect a Bluetooth device'),
  'host.bluetooth.forget': ask('appliance.hardware', 'Forget a Bluetooth device'),
  'host.bluetooth.pair': change('appliance.hardware', 'Start pairing a Bluetooth device'),
  'host.bluetooth.scan': read('appliance.hardware', 'Look for Bluetooth devices nearby'),
  // The battery's charge limit: wear against a power cut's minutes, never a risk either way.
  'host.battery.set': change('appliance.hardware', 'Choose the level the battery stops charging at'),
  'host.cable.set': ask('appliance.network', 'Use Wi-Fi only or the cable again'),
  'host.hardware': read('appliance.hardware', 'Read the box’s hardware'),
  'host.info': read('appliance.overview', 'Read whether services can run on the box'),
  'host.mail': read('appliance.network', 'Read the mail server Whombat sends through'),
  // The box's own mail server stays on the page (its handlers need the person's device).
  'host.mail.remove': never('appliance.network', 'Stop using your mail server'),
  // A new server with the saved password left out would send that password there: the mail settings stay on the page.
  'host.mail.set': never('appliance.network', 'Set your mail server (it needs a password)'),
  'host.mail.test': never('appliance.network', 'Test your mail server (it needs a password)'),
  'host.metrics': read('appliance.overview', 'Read how busy the box is'),
  'host.network': read('appliance.network', 'Read how the box connects to the network'),
  'host.recheckAgents': check('agent.ai', 'Check again whether Claude and ChatGPT are ready'),
  'host.tailscale': read('appliance.network', 'Read whether Tailscale is on'),
  'host.tailscale.off': ask('appliance.network', 'Turn Tailscale off'),
  'host.tailscale.on': ask('appliance.network', 'Turn Tailscale on'),
  'host.tailscale.signIn': ask('appliance.network', 'Sign the box in to Tailscale'),
  'host.wifi.forget': ask('appliance.network', 'Forget a Wi-Fi network'),
  'host.wifi.join': typed('appliance.network', 'Join a Wi-Fi network (it needs a password)', {
    passphrase: ['wifiPassword', 'optional'],
  }),
  'host.wifi.scan': read('appliance.network', 'Look for Wi-Fi networks nearby'),

  'licence.refresh': never('appliance.help', 'Check the licence again'),
  'licence.status': never('appliance.help', 'Read the licence'),

  // Remote help is the person's: its ops need their device.
  'remoteHelp.confirmBegin': never('appliance.help', 'Confirm that support may connect'),
  'remoteHelp.get': never('appliance.help', 'Read whether remote help is on'),
  'remoteHelp.start': never('appliance.help', 'Turn remote help on'),
  'remoteHelp.stop': never('appliance.help', 'Turn remote help off'),
  'remoteHelp.transcript': never('appliance.help', 'Download what support did'),
  'remoteHelp.visits': never('appliance.help', 'Read the support visits'),

  // A screen elsewhere has its own session; the assistant never speaks for it.
  'screen.control': NONE,
  'screen.scene': NONE,
  'screen.image': NONE,
  'screen.lock': NONE,
  'screen.state': NONE,
  'screen.unlock': NONE,

  'services.list': read('overview', 'Read what the assistant runs on the box'),
  'services.stop': ask('overview', 'Stop a service the assistant runs'),

  'voice.fetchModel': change('appliance.hardware', 'Download the voice typing model'),
  'voice.get': read('appliance.hardware', 'Read the voice typing settings'),
  'voice.removeModel': ask('appliance.hardware', 'Delete the voice typing model'),
  // Agreeing to Supertonic 3's Open RAIL-M licence must be the person's own act.
  'voice.setDutchVoice': never(
    'appliance.hardware',
    'Turn the Dutch voice on or off (you must agree to its licence yourself)',
  ),
  'voice.update': change('appliance.hardware', 'Change the voice typing settings'),

  // The Overview these arranged is gone (its servers and connections have pages of their own); the endpoints stay for
  // apps from before it went, but they are nothing the assistant offers.
  'overview.arrange': NONE,
  'overview.figures': NONE,
  'overview.views': NONE,
  'widgets.list': read('overview', 'Read the widgets pinned on a page'),
  'widgets.move': change('overview', 'Move a widget pinned on a page'),
  'widgets.remove': ask('overview', 'Remove a widget pinned on a page'),
} as const satisfies Partial<Record<OperationName, AssistantSetting>>;
