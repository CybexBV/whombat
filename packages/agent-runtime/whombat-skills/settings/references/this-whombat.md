# This Whombat (the box), its news and weather, and Whombat Home

## Settings → How it’s doing (`appliance.overview`)

How the box is doing, what needs you there, and what the assistant keeps running.

- Read how this Whombat is doing — `appliance.status` · read
- Read this Whombat’s name and time zone — `burrows.get` · read
- Rename this Whombat, set its time zone or link previews — `burrows.update` · change
- Read whether services can run on the box — `host.info` · read
- Read how busy the box is — `host.metrics` · read

## Settings → Network and access (`appliance.network`)

The cable and Wi-Fi, Whombat Link, this Whombat’s own address, Tailscale and the mail server.

- Link this Whombat to your account — `account.link` · theirs: send them there
- Look up whose account a link code is — `account.link.lookup` · theirs: send them there
- Use Wi-Fi only or the cable again — `host.cable.set` · change, always asks
- Read the mail server Whombat sends through — `host.mail` · read
- Stop using your mail server — `host.mail.remove` · theirs: send them there
- Set your mail server (it needs a password) — `host.mail.set` · theirs: send them there
- Test your mail server (it needs a password) — `host.mail.test` · theirs: send them there
- Read how the box connects to the network — `host.network` · read
- Read whether Tailscale is on — `host.tailscale` · read
- Turn Tailscale off — `host.tailscale.off` · change, always asks
- Turn Tailscale on — `host.tailscale.on` · change, always asks
- Sign the box in to Tailscale — `host.tailscale.signIn` · change, always asks
- Forget a Wi-Fi network — `host.wifi.forget` · change, always asks
- Join a Wi-Fi network (it needs a password) — `host.wifi.join` · change, they type `passphrase` on the card
- Look for Wi-Fi networks nearby — `host.wifi.scan` · read
- Turn Whombat Link off — `link.off` · change, always asks
- Turn Whombat Link on — `link.on` · change, always asks
- Read which other Whombats share this Whombat Link account — `link.whombats` · read
- Check whether a name is free for this Whombat’s address — `ownAddress.check` · read
- Turn reaching this Whombat’s page from anywhere on or off — `ownAddress.reach.set` · change, always asks
- Change this Whombat’s address — `ownAddress.rename` · change, always asks
- Read this Whombat’s own address and its certificate — `ownAddress.status` · theirs: send them there
- Read how this Whombat is reached: Whombat Link, its address and Tailscale — `reach.get` · read

## Settings → Voice and devices (`appliance.hardware`)

Voice typing and its models, Bluetooth devices, the battery’s charge limit and the machine’s parts.

- Choose the level the battery stops charging at — `host.battery.set` · change
- Read the box’s Bluetooth and its devices — `host.bluetooth` · read
- Cancel pairing a Bluetooth device — `host.bluetooth.cancel` · change
- Confirm the code when pairing Bluetooth — `host.bluetooth.confirm` · theirs: send them there
- Connect a Bluetooth device — `host.bluetooth.connect` · change
- Disconnect a Bluetooth device — `host.bluetooth.disconnect` · change, always asks
- Forget a Bluetooth device — `host.bluetooth.forget` · change, always asks
- Start pairing a Bluetooth device — `host.bluetooth.pair` · change
- Look for Bluetooth devices nearby — `host.bluetooth.scan` · read
- Read the box’s hardware — `host.hardware` · read
- Download the voice typing model — `voice.fetchModel` · change
- Read the voice typing settings — `voice.get` · read
- Delete the voice typing model — `voice.removeModel` · change, always asks
- Turn the Dutch voice on or off (you must agree to its licence yourself) — `voice.setDutchVoice` · theirs: send them there
- Change the voice typing settings — `voice.update` · change

## Settings → Help and about (`appliance.help`)

Remote help, reporting a problem to the Whombat Team, diagnostics, the version and the licence.

- Set what this Whombat is for and pick its accent colour — `burrows.setPurpose` · change (`body.purpose`, `body.applyDefaults` always ask)
- Check the licence again — `licence.refresh` · theirs: send them there
- Read the licence — `licence.status` · theirs: send them there
- Confirm that support may connect — `remoteHelp.confirmBegin` · theirs: send them there
- Read whether remote help is on — `remoteHelp.get` · theirs: send them there
- Turn remote help on — `remoteHelp.start` · theirs: send them there
- Turn remote help off — `remoteHelp.stop` · theirs: send them there
- Download what support did — `remoteHelp.transcript` · theirs: send them there
- Read the support visits — `remoteHelp.visits` · theirs: send them there

## Settings → Backups (`appliance.backups`)

Where the box backs up, when, and backup files.

- Join an earlier Whombat’s backups to bring it back — `backup.adopt` · theirs: send them there
- Check that a backup restores — `backup.check` · change
- Read the list of backups — `backup.checkpoints` · read
- Set where the box backs up (it needs a password) — `backup.configureDestination` · change, they type `restPassword`, `adoptPassword`, `s3AccessKeyId`, `s3SecretAccessKey`, `sftpHostKey` on the card
- Copy the backups somewhere else now — `backup.copyOffsite` · change
- Look for an earlier Whombat’s locked backup details on the network — `backup.findKits` · theirs: send them there
- Finish bringing a Whombat back — `backup.finishRestore` · theirs: send them there
- Forget a place that keeps the backups — `backup.forgetPlace` · change, always asks
- Say yes to backups at the claim — `backup.letAssistantSetUp` · theirs: send them there
- Read which copies at Whombat Link a Whombat can be brought back from — `backup.linkCopies` · read
- Open a backup to look inside it — `backup.look` · read
- Bring things back from a backup — `backup.lookBring` · change, always asks
- Close a backup that was opened to look inside it — `backup.lookClose` · change
- Read what is in a backup that is open — `backup.lookContents` · read
- Move the backups left on this Whombat to the backup place — `backup.moveLocal` · change, always asks
- Read how the copy of the backups somewhere else is doing — `backup.offsite` · read
- Read the backups, the places and the options — `backup.overview` · read
- Note that the paper copy of the backup details was saved — `backup.paperCopy.confirm` · theirs: send them there
- Stop a passkey from opening the backups — `backup.passkeyKey.remove` · theirs: send them there
- Use a passkey to open the backups — `backup.passkeyKey.set` · theirs: send them there
- Verify a passkey opens the backups — `backup.passkeyKey.verifyBegin` · theirs: send them there
- Confirm a passkey opens the backups — `backup.passkeyKey.verifyConfirm` · theirs: send them there
- Set up a backup place by hand — `backup.placeByHand` · theirs: send them there
- Check that a backup place works — `backup.placeCheck` · change
- Read the places that can keep the backups — `backup.places` · read
- Read how often backups run and how long they are kept — `backup.policy` · read
- Show the recovery details for the backups — `backup.recoveryMaterial` · theirs: send them there
- Remove the backups left on this Whombat — `backup.removeLocal` · change, always asks
- Stop keeping a copy of the backups somewhere else — `backup.removeOffsite` · change, always asks
- Bring a Whombat back from a backup — `backup.restore` · theirs: send them there
- Read how bringing a Whombat back is going — `backup.restoreState` · read
- Back up now — `backup.runNow` · change
- Keep a copy of the backups somewhere else (it needs a key) — `backup.setOffsite` · change, they type `accessKeyId`, `secretAccessKey` on the card
- Change how often backups run and how long they are kept — `backup.setPolicy` · change, always asks
- Read the key a backup place needs to trust — `backup.sshPublicKey` · read
- Read how the backups are doing — `backup.status` · read
- Back up to a different place — `backup.usePlace` · change, always asks
- Make a backup file — `backups.create` · theirs: send them there
- Read what a new backup file includes — `backups.defaults` · read
- Read how big a backup file would be — `backups.estimate` · read
- Read one backup file — `backups.get` · read
- Read how a restore is going — `backups.getRestore` · read
- Look inside a backup file — `backups.inspect` · theirs: send them there
- Read the backup files — `backups.list` · read
- Delete a backup file — `backups.remove` · change, always asks
- Restore a backup file — `backups.restore` · theirs: send them there
- Choose what a new backup file includes — `backups.setDefaults` · change
- Read what’s protected and where its copies are — `protected.get` · read
- Test a machine’s backup now — `restoreTests.run` · change, always asks
- Turn weekly restore tests of a server’s machines on or off — `restoreTests.set` · change, always asks

## Settings → Screens (`appliance.screen`)

The box’s screen and other screens: what they show, the lock, night and Talk.

- Answer a request to unlock the screen — `desk.answerUnlock` · theirs: send them there
- Read how the box’s screen is set up — `desk.get` · read
- Pair a screen (it needs a code) — `desk.pair` · change, they type `code`, `pin` on the card
- Preview what the screen will show — `desk.preview` · read
- Add a screen (it needs a code) — `desk.screen.add` · theirs: send them there
- Make a new page of widgets on a screen — `desk.screen.addPage` · change
- Read one screen and what it shows — `desk.screen.get` · read
- Remove a screen — `desk.screen.remove` · change, always asks
- Try a layout on a screen — `desk.screen.try` · change
- Change what a screen shows — `desk.screen.update` · change
- Read the views a screen can show — `desk.screen.views` · read
- Read the screens and what they show — `desk.screens` · read
- Show the screens in the app, or stop — `desk.screens.update` · change
- Rename the box’s screen — `desk.setName` · change
- Set the screen’s PIN — `desk.setPin` · change, they type `pin` on the card
- Switch the box’s screen on or off — `desk.setScreen` · change, always asks
- Try a layout on the box’s screen — `desk.tryOnScreen` · change
- Disconnect the box’s screen — `desk.unpair` · change, always asks
- Change what the box’s screen shows and when it rests — `desk.update` · change
- Read the widgets a screen can show — `desk.widgets` · read

## Settings → Updates (`appliance.about`)

The version and updates, When to update, When it may restart, Ask before updating and the agents’ updates.

- Turn “Ask before updating” on or off — `appliance.update.ask` · theirs: send them there
- Check for updates now — `appliance.update.check` · change
- Install an update that waits for the owner — `appliance.update.install` · theirs: send them there
- Choose when this Whombat installs its own updates — `appliance.update.window` · change, always asks
- Read the quiet hours for updates and restarts — `changeWindow.get` · read
- Change the quiet hours for updates and restarts — `changeWindow.set` · change, always asks
- Read which updates this Whombat takes — `updates.channel.get` · read
- Choose Production or Beta updates — `updates.channel.set` · change, always asks

## Settings → News and weather (`news`)

Where this Whombat is (for the weather and local news), and the news sources it reads: on and off, their order, suggestions by country and topic, adding your own, importing a list.

- Add a news site — `news.addSite` · change, always asks
- Browse the news sites suggested in a country — `news.browse` · read
- Add news sources from another reader’s list — `news.importSites` · change, always asks
- Turn news sites on or off — `news.setSources` · change
- Read the news sites that are on and the ones suggested — `news.sources` · read
- Look up a place on OpenStreetMap — `place.find` · read
- Set where this Whombat is, for the weather and local news — `place.set` · change
