# You

## Settings → Profile (`you.profile`)

Your name, photo, language and theme, and how Chat settles finished threads.

- Read your name, title and settings — `me.get` · read
- Read your theme, language and time zone — `me.getPreferences` · read
- Set or remove your photo — `me.setAvatar` · change
- Change your theme, language or time zone — `me.updatePreferences` · change
- Change your name and title — `me.updateProfile` · change

## Settings → Notifications (`you.notifications`)

What Whombat tells you about, by push and by email, and your quiet hours.

- Choose how a channel notifies you — `channels.setNotify` · change
- Choose how a conversation notifies you — `conversations.setNotify` · change
- Choose which emails Whombat Link sends you — `link.mail.set` · change, always asks

## Settings → Sign-in and security (`you.devices`)

The phones and computers signed in, your passkeys, and signing in a phone.

- Add a passkey for this Whombat’s own address — `boxPasskey.register` · theirs: send them there
- Stop sending pushes to a device — `devices.remove` · theirs: send them there
- See the devices signed in to this Whombat — `endpoints.list` · theirs: send them there
- Rename a signed-in device — `endpoints.rename` · theirs: send them there
- Sign a device out of this Whombat — `endpoints.revoke` · theirs: send them there
- Use a shared passkey — `passkey.link` · theirs: send them there
- Add a passkey — `passkey.register` · theirs: send them there
- Remove a passkey — `passkey.remove` · theirs: send them there
- See your passkeys — `passkeys.list` · theirs: send them there
- Change when a passkey is needed — `passkeys.policy` · theirs: send them there
- Use your passkey on this Whombat — `personalPasskey.link` · theirs: send them there
- Set up your passkey — `personalPasskey.register` · theirs: send them there
- Retire older passkeys — `personalPasskey.retireLegacy` · theirs: send them there
- Confirm the recovery kit is saved — `recovery.kit.confirm` · theirs: send them there
- Save a recovery kit — `recovery.kit.register` · theirs: send them there
- Make a new recovery kit — `recovery.kit.rotate` · theirs: send them there

## Settings → People (`you.people`)

Who is on this Whombat, what each may do with (your name), invitations, and the channels.

- Make a channel — `channels.create` · change, always asks
- Delete a channel for good — `channels.delete` · change, always asks
- Rename, set up or archive a channel — `channels.update` · change (`body.archived`, `body.visibility`, `body.memberIds` always ask)
- Invite someone to this Whombat — `members.invite` · theirs: send them there
- See who is on this Whombat — `members.list` · theirs: send them there
- Remove someone from this Whombat — `members.remove` · theirs: send them there
- Change what someone may do with the assistant — `members.setAccess` · theirs: send them there
- Change which channels someone sees — `members.setChannels` · theirs: send them there
- Make someone an admin or a member — `members.setRole` · theirs: send them there
- Withdraw an invitation — `members.withdrawInvite` · theirs: send them there

## Settings → Personalization → Skills and prompts (`you.prompts`)

The prompts you keep to use again, offered after / in Chat.

- Keep words as a prompt, under a title — `prompts.create` · change
- Read your prompts: their titles, words and where each ran — `prompts.list` · read
- Remove a prompt — `prompts.remove` · change, always asks
- Bring back the prompts Whombat shipped, as shipped — `prompts.restore` · change, always asks
- Change a prompt: its title, words, whether it is for a repository, its AI — `prompts.save` · change

## Settings → Sign-in and security → Shared links (`you.links`)

The pages and files shared by link, and stopping a link.

- Read the pages and files shared by link — `shares.list` · read
- Stop a shared link — `shares.stop` · change, always asks
- Stop every shared link — `shares.stopAll` · change, always asks
