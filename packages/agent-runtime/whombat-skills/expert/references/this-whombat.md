# This Whombat

The box itself: how it is doing, its name, how people reach it, its updates, its parts, and getting help from the
Whombat Team.

## How it works

- Name, time zone and purpose: the person names it and sets its zone (updates, backups and screens follow that
  zone). Its purpose (Home, Homelab, Helpdesk, Software development, Finance, General) and colour tell it apart in
  All Whombats.
- The phone and browser can open recent conversations and the inbox from an encrypted copy for this account
  and box. When the box is offline you may see the last saved answer. If the box refuses access, the app
  drops that answer. Signing out clears the copy.
- Network: a cable, Wi-Fi, or Wi-Fi only. When it moves to Wi-Fi only, the servers it watches follow it to the new
  address; servers that reach it over Tailscale stay as they are. If Wi-Fi drops, it tries the cable as a backup while
  the cable is still plugged in; someone unsure of their Wi-Fi can leave it in for a day before unplugging it. To keep the new address, have the router reserve
  it for the Wi-Fi card; giving the old address back makes the servers search for the box again.
- Reach: at home it works on the home network. Away from home it is reached through Whombat Link (the paid service:
  reaching it from anywhere at app.whombat.com, pushes on phones, a message when it goes offline, shared links, remote
  help, and Link Backup if the owner turns it on) or Tailscale. Link is one subscription per account: first month
  free, then €4 a month for up to 3 Whombats or Home boxes, €1.50 a month for each one more (€40 and €15 a year). The
  pages show control's price.
  An account that subscribed earlier keeps its earlier price while it has one Whombat, and the account page says so.
- Its address: Whombat gives every Whombat a web address of its own that the apps use underneath. Nobody chooses or
  changes it, and Settings shows it only on the Old address row: people open their Whombat at app.whombat.com.
- Open from anywhere: the owner’s switch under Whombat Link in Device and network, there while Link is on, and on
  unless the owner turned it off (`ownAddress.reach.set`). On, every device let in opens the Whombat away from home
  through Whombat’s relay, which finds the box by its id (end-to-end encrypted like every way in), and new device links
  and invitations open on app.whombat.com. Off, away from home only Tailscale opens it, for everyone, the owner’s own
  apps and app.whombat.com included; at home the phone apps still open it on the home network. Turning it off asks
  first, and a device that isn’t on Tailscale may disconnect right then.
- Old address: the owner’s switch under Open from anywhere, there while Link is on (`ownAddress.closed.set`). A
  Whombat closes its old address by itself once everyone has a passkey at app.whombat.com or another way in; while
  someone has only an old-address passkey, or no passkey and only a browser, it stays open, tells the owner in the
  Inbox how many people still need one, and closes by itself once they make a passkey at app.whombat.com. While closed, links and service sign-ins open at app.whombat.com, visits to the old address send
  people to app.whombat.com (keeping invite and add-device links working), and no app or sign-in starts at the old
  address; Open from anywhere, Tailscale and the home network are unchanged. Turning it off manually asks first and
  says how many people can sign in only there: once it’s closed they can’t sign in, so they make a passkey at
  app.whombat.com from the old address first, or are invited again afterwards. Turning it on again brings the address
  back as it was, passkeys made there included, and Whombat won’t close it by itself again.
  If a linked Whombat looks offline right after sign-in with the old address closed, reload app.whombat.com or
  update the phone app. It can find the relay again without reopening the address or replacing the passkey.
- Email: through Whombat Link, or through the person’s own mail server (Email under Device and network).
- Updates: it looks for a newer version every hour. Production gets tested versions; Beta gets new ones first.
  “Ask before updating” makes each update wait for the owner’s yes. “When to update” sets the hours it may install.
  An update also waits for work in progress, and one that changes the database for good waits for a backup.
  Installing restarts Whombat for about a minute. Afterwards the Inbox says “Whombat was updated” with a short note
  you write, and What’s new lists the changes for this app.
- “Quiet hours for changes” (When it may restart, 03:00–05:00 until the person moves it) is a different thing: when
  the care plans’ updates and restarts of the person’s servers run, and when an approval’s “Tonight” runs.
- Battery: on a laptop or tablet, the battery stops charging at 80 % while plugged in, so it lasts for years and still
  covers a power cut. The owner can pick 60 % or 100 % (no limit) under Voice and devices. The computer stops charging
  at the level; most don’t drain a fuller battery while plugged in, so a battery charged to full before may stay full
  until Whombat next runs on it. Some computers only have their own battery care (on or off, they pick the level), and
  some let Whombat set nothing.
- Voice typing turns speech into text on this Whombat; the recording never leaves it. The Dutch voice speaks Dutch
  answers in a Dutch voice instead of an English one; turning it on means agreeing to its licence, which only the
  person can do.
- Remote help lets the Whombat Team look inside for a while: Look (logs, status, hardware; no chats, files or Vault) or
  Look and fix (also restart parts and run commands), for 1 hour, 1 day or 1 week. The person turns it on
  with their passkey and reads support the help code. Every step lands in “What support did”. It needs Whombat Link.
- There is no licence on this Whombat: what is paid for is Whombat Link.

## What you can do for the person

- “How is my Whombat doing?” → `settings_read` `appliance.status`, `host.metrics`, `host.info`.
- “Rename it”, “set the time zone” → `settings_change` `burrows.update`. A new colour → `burrows.setPurpose`; a new
  purpose and its starting defaults ask on a card.
- “Join my Wi-Fi” → `host.wifi.scan`, then `settings_change` `host.wifi.join` with the network; a card asks the
  person for the password. “Wi-Fi only” → `host.cable.set` (asks); follow `host.network` until it reads Wi-Fi only.
- Tailscale: `host.tailscale` reads whether it is on; on, off and sign-in (`host.tailscale.on`,
  `host.tailscale.off`, `host.tailscale.signIn`) all ask. You never see the sign-in link: they open it on the page
  (`settings_open` `appliance.network`).
- Whombat Link, Open from anywhere and Old address → `reach.get`; `link.on`, `link.off`, `ownAddress.reach.set` and
  `ownAddress.closed.set` ask on a card. Close the old address only on the owner’s yes, and tell them first how many
  can sign in only there (`reach.get` says).
  Linking to an account is on the page, which shows whose account the code belongs to first: `settings_open`
  `appliance.network`.
- “Change my address”, “give it a nicer web address” → that can’t be done: Whombat names the address itself, and
  people open their Whombat at app.whombat.com. No setting changes it.
- Mail server → read it with `host.mail`. Setting, testing or removing it is on the page, where the person types its
  password: `settings_open` `appliance.network`.
- “Any updates?” → `settings_read` `appliance.status` and `updates.channel.get`; `appliance.update.check` looks now.
  Hours → `appliance.update.window` (asks); Beta or Production → `updates.channel.set` (asks). “Ask before updating”
  and installing an update that waits for them are theirs alone, on the page (`settings_open` `appliance.about`).
  Quiet hours for changes → `changeWindow.get`, `changeWindow.set` (asks).
- “What’s new?”, “since when does it…?” → `whombat_whats_new` (with a query for one thing).
- Bluetooth → `host.bluetooth.scan`, `host.bluetooth.pair`, `host.bluetooth.connect`; the pairing code is confirmed by
  the person on the device. Forget or disconnect ask.
- Voice typing → `voice.get`, `voice.update`, `voice.fetchModel` (Fast or Most accurate). The Dutch voice: the person,
  on the page.
- Hardware → `host.hardware`. What you keep running on the box → `services.list`.
- “Charge the battery to full”, “stop charging at 60 %” → read `host.metrics` (its power's chargeControl says what
  the battery takes and the level chosen), then `host.battery.set` with 50–100 (100: no limit).
- Remote help is the person’s, on their own device: turning it on or off and its visits are on the page
  (`settings_open` `appliance.help`).
- A diagnostic bundle for support → `diagnostics.create`, `diagnostics.preview` (versions, health, update and backup
  state, connection counts; no chats or files). The person downloads it on the page.
- “Tell the Whombat team this is broken” → `report_to_whombat_team`; they see it on a card and press Send.
  `whombat_team_reports` shows their reports and whether the team answered.

## What it can’t do

- You can’t turn remote help on, read the help code, approve support or download what support did.
- You never type a password or a code for the person: a Wi-Fi password goes on a card, a mail server's password
  and an account link code on the page.
- Tailscale signs the box out after a few months unless key expiry is turned off in Tailscale’s admin console.
- Going back from Beta to Production keeps the current version until Production has a newer one.
- The Whombat Android app follows the channel: a phone with a Whombat on Beta gets every new app build, otherwise only
  the app that comes with each Production release. The phone notices when its Whombat opens or switches channel. The
  Whombat Home app follows its own homes' channels, on its own.
- Many new versions of the Android app are small (about 11 MB), on Beta and on Production: after **Update** the app
  fetches it and starts again by itself in seconds, without Android's installer. A bigger one goes through Android's
  installer as before.
  Either way nothing changes until the person taps Update, and the app takes only what Whombat signed. A version that
  doesn't start goes back to the one before by itself.

## Where it is

- Settings → Help and about → How it’s doing (`appliance.overview`): status, what needs the person; Running (`advanced.running`).
- Settings → Device and network (`appliance.network`): cable, Wi-Fi, Whombat Link, Open from anywhere, Old address,
  Tailscale, Email.
- Settings → Updates (`appliance.about`): version, Updates from, Ask before updating, When to update, When it may
  restart.
- Settings → Device and network → Voice and devices (`appliance.hardware`): voice typing, Bluetooth, the battery, the machine’s parts.
- Settings → Help and about (`appliance.help`): name, Purpose and colour, remote help, Whombat Team, What’s new;
  Diagnostics (`advanced.diagnostics`).

## When something seems wrong

- “Why didn’t it update?” → `appliance.status`. Usual causes: it waits for their yes (Ask before updating), for their
  hours, for work to finish, for a backup (a lasting database change), or Whombat holds it back. “Didn’t work · still
  on the previous version” means it went back by itself; nothing is lost.
- “Why can’t I reach it away from home?” → `reach.get`. Link off or ended, Tailscale signed out, or Open from anywhere
  off (then only Tailscale gets in away from home).
- “My old link sends me to app.whombat.com” or “I can’t sign in at the old address” → Old address is closed
  (`reach.get`), either automatically once nobody needed it or by the owner. Open the Whombat at app.whombat.com;
  the owner can turn Old address on again in Settings → Device and network.
- “It’s slow” → `host.metrics`, then `services.list` for what runs.
- “Emails stopped” → `host.mail` and whether Link is on.
- “The battery says 99 % but the limit is 80 %” → normal: most computers stop charging but don’t drain it while
  plugged in. It comes down only while Whombat runs on battery, and then charges only up to the limit.
- “Voice typing doesn’t work” → `voice.get`: no model downloaded, not enough room, or a damaged download.
- “Did support do anything?” → Settings → Help lists each visit and what support did: `settings_open`
  `appliance.help`.
- Still stuck → offer a report with `report_to_whombat_team`.
