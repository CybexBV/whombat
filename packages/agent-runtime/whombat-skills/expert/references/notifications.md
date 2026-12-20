# Notifications

How Whombat tells the person something happened when they aren't looking: pushes on their phone and in their browser,
and emails.

## How it works

- Every notification lands in the app first (the bell and the Inbox). A push to their devices and an email are
  extra, and may be held back.
- Pushes go to every device of the person that has notifications on: the Whombat app, and each browser where they
  turned on “Notifications in this browser”. A home's alerts come from the Whombat Home app instead, and the Whombat
  app's icon counts only what waits on Whombats. Removing a device from pushes stops them there only.
- Tap a notification to open the item on the Whombat that sent it. If that Whombat is offline, you can
  retry or choose “Back to your Whombats” in the browser to open another one.
  A home’s alert opens that home in Whombat Home. When the app can’t tell which
  box sent an alert, open the name menu and check the box you expect it came from.
- With several Whombats, a browser or Android can show the Whombat’s own icon on a notification
  preview. Pick it in Manage → ⋯ → Icon and colour on that device. An iPhone shows the app icon.
- What notifies, per chat and per channel, is the person's own choice. Channels offer All (“Every new message and
  reply”, the default), Mentions (“When someone mentions you, and replies in your threads”) and Nothing (“Nothing
  from this channel”). In the owner's Chat the choices read “Every new message”, “@you, @channel, @here and your
  threads” and “Only what needs you”.
- “Replies in your threads” (on by default): threads they started, replied to or were mentioned in notify them of
  new replies, also where they chose Mentions.
- A push is held, never sent later, when:
  - the person has that conversation or thread open on one of their devices right now (on the web, a tab counts only
    while it has focus and was touched in the last two minutes);
  - Do not disturb is on (30 minutes, 1 hour, until tomorrow or a time they pick; it ends by itself);
  - it is inside their quiet hours (in their own time zone; off until they switch them on);
  - they read it on the box's screen.
  The notification is still in the app. Something that needs them (an approval) is pushed even while they look at
  Whombat elsewhere, but not during Do not disturb or quiet hours.
- One notification per thread or approval: a busy thread updates one line on the phone instead of stacking.
- “Show message text in notifications” (on by default): who wrote and the start of the message. Off: only what kind
  of notification it is.
- Email about what's unread: Hourly (the default: at most one an hour, about what stayed unread 30 minutes), Daily
  (one at 08:00) or Off. Emails go out through Whombat Link or through the mail server set in Settings → Network and
  access.
- On phone and web, Settings → Notifications has the email schedule when the box can send email. The owner can
  change both Whombat Link email choices there too.
- Whombat Link (when this Whombat uses it): “Tell me when it goes offline” emails them and tells the phones when Link
  hasn't heard from this Whombat for 2 hours. “Send my emails through Whombat Link” sends their notification emails
  that way; those say how many things wait, never what they are.
- Settings → Notifications (`you.notifications`) is each person's own, for this Whombat only. A member's page holds
  only mentions and replies to them.

## What you can do for the person

- “Why didn't I get a notification?” → `notifications_status` first (see below).
- “Only tell me about mentions in #general”, “mute this chat” → `settings_change` `channels.setNotify` for a channel,
  `conversations.setNotify` for a chat. Say which level it is now.
- “Don't disturb me until 3”, “quiet hours from 23:00”, “daily email instead”, “hide the message text” →
  `settings_read` `me.getPreferences` first: `me.updatePreferences` replaces all their notification settings at once,
  so send everything back with only the asked part changed.
- “Stop pushes to my old tablet” → they turn notifications off in that device's app, or sign it out on Sign-in and
  security (`settings_open` `you.devices`).
- “Email me when Whombat goes offline”, “send my emails through Link” → `settings_change` `link.mail.set`; it always
  asks.
- Turning on pushes on a phone or in a browser needs the person's own tap on that device: say where, and offer
  `settings_open` `you.notifications`.

## What it can’t do

- A held push is not sent later: the notification waits in the app.
- You can't switch on notifications for a device; the person allows them on the device itself (and the phone's own
  settings must allow the Whombat app).
- A browser can only show pushes while the browser runs; some browsers can't show them at all. The Whombat app is the
  sure way.
- You can't choose another person's notifications.
- Emails never say what waits, only how many, when they go through Whombat Link.

## Where it is

- Settings → Notifications (`you.notifications`): this device, Do not disturb, quiet hours, email, replies in
  threads, previews, Whombat Link.
- A channel's menu → Notifications; a chat's bell.
- The phone's own settings for the Whombat app (sound, banners, focus modes).

## When something seems wrong

“Why didn't I get a notification?” → `notifications_status`. Go through it in this order and tell them the first
cause that fits, in one or two sentences:

1. A device says pushes don't go while Whombat Link is off → phones get pushes through Link: Link is off or has
   ended (`reach.get`), and turning it on again is theirs to choose.
2. No device gets pushes, or not the one they mean → that device needs notifications turned on in the app (and
   allowed in the phone's or browser's settings). A device last seen long ago may have lost its push sign-up: opening
   the app there renews it.
3. They are looking at Whombat elsewhere now (a thread open on another device) → pushes are held while it is on
   screen. This is what their screens show now, not when the message came: say it may have been the reason.
4. Do not disturb or quiet hours were on → held on purpose; say until when, and offer to change it.
5. That chat or channel is on Mentions or Nothing → offer All with `channels.setNotify` or
   `conversations.setNotify`.
6. It was a reply in a thread they aren't in, with “Replies in your threads” not covering it → only mentions and
   their own threads notify at Mentions.
7. Nothing was for them: their own messages never notify them, and at Mentions someone else's new thread doesn't
   either. Check what was posted with `read_conversation`.
8. Still unclear → the phone's own settings (focus mode, battery saver, notifications for the app). If it keeps
   happening, offer `report_to_whombat_team`.

- “Too many notifications” → lower the noisy channel to Mentions, switch on quiet hours, or turn off “Replies in
  your threads”.
- “The notification only says ‘Whombat’” → “Show message text in notifications” is off.
- “Emails stopped” → `me.getPreferences` for Email (Off?), then whether Link mail is on (`notifications_status`) or a
  mail server is set (`settings_read` `host.mail`).
