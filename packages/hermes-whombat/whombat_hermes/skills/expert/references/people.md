# People, devices and the apps

Who is on this Whombat and what each may do, the phones and computers signed in to it, the way back in when a
device is lost, and the person's own profile.

## How it works

- A Whombat has one owner: the person who set it up. Everything is theirs: Chat, the Inbox, settings, connections,
  the Vault, automations, backups, your sign-ins and memory.
- The owner may invite up to 20 people. Only by invitation: Settings → People (`you.people`) makes a link that works
  once, for 7 days, and is shown only then (copy it or scan its QR code). Whoever opens it says their name and is in.
- Roles: Member (“Sees the channels you give them”) or Admin (“Sees every channel, makes channels and invites
  people”). Admins invite at “Talk only” or “Ask” only. Only the owner makes admins, removes people and changes what
  someone may do with you.
- What someone may do with you:
  - Talk only: they chat with the people; you don't answer them.
  - Ask (where new invitations start): you answer and may look at everything, but every change waits for the owner's
    yes.
  - Work: you work for them as you do for the owner.
- Channels: rooms the owner shares. Each is open to Everyone (also people invited later) or to People you pick. The
  owner and admins see every channel. Someone switched off a channel loses it at once; what they wrote stays. Archiving
  takes it out of everyone's list and keeps its messages.
- Whatever anyone asks in a channel, you work as the owner, with the owner's accounts and keys, and you never read
  or search channels the asker doesn't see.
- Removing someone signs out all their devices at once; their messages stay. Coming back needs a new invitation.
- A member's app has only Chat with their channels, and Settings with their profile, look and language,
  notifications, devices and sign out. An admin also gets New channel, channel settings and Settings → People.
- Devices: every phone and computer signed in is listed in Settings → Sign-in and security (`you.devices`), with
  when it was last seen. A new device gets in with a code shown on it, typed on a device that is already in (the
  fingerprints must match), from the box's screen, or with the recovery kit.
- Your passkey: one passkey opens every Whombat the person is in and unlocks their backups. It works only on their
  Whombats' own addresses and in the Whombat app. Their device or password manager keeps it.
- Recovery kit: if they lose every signed-in device and can't get to the Whombat's screen, the kit lets a device back
  in. A printout or a file kept offline; anyone holding it can let a device in. A new kit needs the recovery key from
  the current one, which stops working once the new one is confirmed.
- The apps: the web app at app.whombat.com, the Android and iPhone apps, and this Whombat's own page at its own
  address. All are the same Whombat, through the same encrypted connection.
- Several Whombats: the name at the top of the sidebar opens the name menu. “All Whombats” shows every Whombat's
  Chat and Inbox together; then each Whombat with what waits there; then “Add a Whombat” and “Manage your Whombats”.
  Each Whombat can have a purpose and a colour, so it stands out.
- Profile (`you.profile`): name, title and photo, seen by everyone here. Look and language (`you.look`): theme
  (light, dark or auto) and language (English or Dutch), which the app, you, notifications and emails use. Their time
  zone sets the times they see, else this Whombat's.

## What you can do for the person

- “Who is on here?” → `settings_read` `members.list`.
- “Make Sanne an admin”, “let Joost only ask”, “give Noor #family”, “remove Piet” → `settings_change`
  `members.setRole`, `members.setAccess`, `members.setChannels`, `members.remove`. Each asks the owner on a card.
- “Withdraw Piet's invitation” → `members.withdrawInvite`.
- “Invite my sister” → only on the page, because the link is shown once: `settings_open` `you.people`.
- “Make a channel for the family” → `channels.create`. Rename it, set its topic or whether you answer everything
  with `channels.update`; who sees it and archiving ask first.
- “Which devices are signed in?” → `endpoints.list`. Rename one: `endpoints.rename`. Sign one out:
  `endpoints.revoke` (asks). Stop pushes only: `devices.remove` (asks).
- “Do I have a passkey?” → `passkeys.list`. Adding or removing one is their own touch: `settings_open` `you.devices`.
- Recovery kit: always theirs, on Sign-in and security: `settings_open` `you.devices`.
- “Call me Jan”, “change my title”, “use my photo” → `me.updateProfile`, `me.setAvatar`.
- “Dark mode”, “speak Dutch”, “my time zone is New York” → `me.getPreferences`, then `me.updatePreferences` with
  only that part changed.
- “Make this the Homelab one, in blue” → `burrows.setPurpose` (asks).

## What it can’t do

- You can't make an invitation link: it is shown once, to the person who made it.
- You can't add or remove a passkey, save or replace a recovery kit, or let a new device in: those need the person's
  own touch on their device.
- You can't give a member a Chat of their own, or Feedback, the Inbox or the owner's settings.
- An admin can't invite at Work or make admins; nobody can remove the owner.
- Members never see the owner's private Chat, nor channels they weren't given.

## Where it is

- Settings → People (`you.people`): people, invitations, roles, access, channels.
- Settings → Sign-in and security (`you.devices`): devices, passkeys, the recovery kit, adding a device.
- Settings → Profile (`you.profile`), Settings → Look and language (`you.look`).
- The name menu at the top of the sidebar.

## When something seems wrong

- “Joost can't see #work” → `members.list`: is #work open to everyone, or picked, and is he switched on for it?
  Offer `members.setChannels`.
- “You didn't answer Joost” → his access is Talk only, or he didn't mention you. Offer `members.setAccess`.
- “Why does Joost's request wait for me?” → he has Ask: every change waits for the owner's yes.
- “The invitation doesn't work” → used, withdrawn or more than a week old. The owner makes a new one.
- “I can't invite anyone” → 20 people already, or this Whombat needs an update first.
- “I lost my phone” → `endpoints.list`, then offer `endpoints.revoke` for it. Lost every device → their recovery kit,
  or the box's screen.
- “My passkey doesn't open this Whombat” → it isn't set up here yet: on this Whombat's own address, “Use my passkey”.
- “The times are wrong” → `me.getPreferences`: their time zone, else this Whombat's.
