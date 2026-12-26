# What's new in Whombat

New things and fixes you can notice, newest first. Every Whombat on Beta gets them within the hour; Production gets
them once they have been tried on Beta.

## 26 December 2026

- [Home] Ask why a light came on at a particular time. See what triggered it, try a change on the past week and save a check for future routine edits.
- [Home] Compare electricity offers with your own meter readings. Try different ways to charge a car or battery and see which costs are still missing.
- [Home] Set up new Matter devices over Bluetooth with your phone. Home helps you spot duplicate connections, choose a room and test a light routine.
- [Home] Replace a compatible light, switch or blind while keeping its name, room, dashboards and routines.
- [Home] Ask Home “I want the living room at 21 °C by 7 AM” to find out when heating would need to start.
  Home uses the readings it has and leaves your thermostat alone.
- [Home] Under Updates & backups, you can see which Beta version Home tested, how many routines would change
  and how many heating commands the new version would skip.
- Infrastructure opens with a short summary, groups missing readings and shows what a change could interrupt
  when you choose a machine.
- Before a restart, Whombat tells you when it’s worth waiting for a backup or other work to finish.
- [Home] Turn on private routine suggestions to see repeated choices, spot clashing routines and check what a new schedule would have done last week.
- [Home] In Updates & backups, see when Home last restored a test copy of your backup and which copy passed.
- [Home] Ask Home understands more Dutch and English phrases, including corrections and follow-up questions about your devices.
- On larger UniFi networks, Infrastructure follows more links through switches and access points.
- Infrastructure explains missing readings and what to check, and restart warnings focus on what could be affected.
- Open Risks in Infrastructure to see which services rely on the same machines, storage or network equipment.
- When a problem keeps coming back, Whombat checks what else failed around the same time and shows what they share.
- On your phone, a security alert about something Whombat can’t update by itself opens again, so you can read it and ask
  what to do.
- [Home] The Groceries and Tasks lists on a dashboard now show on your phone too.
- Open Infrastructure under Servers to see what depends on each machine and which streams, recordings or backups a
  restart could interrupt.
- When a problem keeps coming back, your assistant looks for a lasting fix and checks for a week afterwards to see
  whether it worked.
- [Home] Home Doctor shows owners what keeps going wrong, what to check and when equipment responds again.
- [Home] Compare estimated costs in the energy plan and choose whether Home should schedule devices for you.
- [Home] When moving from Home Assistant you can see which checks would clear the most routines and which essential tasks still need proof.
- [Home] Ask Home in English or Dutch by typing or speaking on your home network, then review any changes before you confirm.
- [Home] On a paired browser you can connect directly to your Home box and listen for “Hey Home” or “Hé computer” for one minute at a time.

## 25 December 2026

- Ten new prompts in `/code`, for upkeep: sort the open issues and pull requests, find redundant code, see which tests
  can go, make CI faster and cheaper, lower operating costs, find a 10× speedup, speed up your coding agents’ tools, run
  more agents at once, test them on past mistakes and keep your coding history.
- Four of them only report first: you get a numbered list, and nothing changes until you answer with the numbers you want.
- Removing a prompt no longer says “Couldn’t save it” when you keep many long prompts.
- [Whombat and Home] The smaller Android updates, which take seconds and skip Android’s installer, now come on Production
  too. You need this version of the app first; after that, a new one is small whenever it can be.
- Open to the internet now asks your router and other services again each time you open it, so a port you just closed is
  gone from the list right away. Your assistant sees the same. When a service is slow to answer, the page says how old
  its list is.
- When Open to the internet can’t read one of your services, it no longer says that nothing is open.
- [Whombat and Home] When a new version of the Android app doesn’t start and the app goes back, it now tells you, and
  Settings no longer says “Up to date” then.
- [Whombat and Home] On Beta, most updates of the Android app are now much smaller and take seconds: tap Update, and the
  app starts again by itself, without Android’s installer. If a new version doesn’t start, the app goes back to the one
  before.

## 24 December 2026

- In Find My, tap someone and the map goes to them, and goes along when they move. “Show exactly” is gone: it was a
  picture of your Mac’s screen, and something was often in the way.
- A Find My timeline no longer lists “Address unavailable” as a place someone went to, nor shows them on their way when
  Find My only left out the street. Days you already have are right again too.
- Find My now shows how long ago it saw someone, and keeps counting: a “Now” from this morning no longer says “Now”
  tonight. The list also shows the street.
- Find My waits a few seconds for locations that come in late, so you see where someone is and not where they were.
- Whombat makes sure your Mac is locked again after reading Find My, and tells you when it couldn’t.
- After a read, Whombat’s server log and database kept some of who was where. They no longer do, and what was there is
  removed. Backups from before still hold it until they expire.
- A copied link to a message in Chat opens that conversation, on the web and in the phone app, instead of your list of
  Whombats or a new chat.
- Security now looks inside the Docker containers on all your Linux servers. On most of them it couldn’t read any before,
  so you may see new findings there.
- Security names the connections it doesn’t compare: cloud services their makers keep up to date, and software Whombat
  can’t check.
- Your own GitLab, Forgejo or Gitea is checked for known security problems too.
- A security card says when the old part is built into an app that is already up to date, so “4 versions behind” no longer
  looks like an update you are missing.
- A security problem in Chat is now a live card: how urgent it is, the version you have next to the one with the fix,
  and a coloured bar of the known problems. It follows the update and turns green once the fix is in.
- Press Update now on that card, or on the Security page, and your assistant does the update without asking again.
  This also works for containers on Unraid.
- When the maker has no version with the fix yet, the card says so, and your assistant tells you once there is one.
- No more “Show more” in Chat: every message and card shows whole. Long lists load further by themselves as you scroll.
- Security and Chat keep the tilde in Debian package versions so you can check the exact update Dusty recommends.
- Security shows how many Docker containers were stopped and how many running containers it couldn’t check.
- Dusty also recognises supported UniFi devices when their controller gives the full model name.
- Dusty checks older security reports, Ubuntu, Alpine, Red Hat Enterprise Linux, packages inside Docker containers
  and supported UniFi firmware. Security shows what couldn’t be checked, and Dusty checks which kernel is running
  before treating an installed update as a fix.
- Whombat checks again when attackers start using a known flaw and explains in Chat how urgent an update is,
  what could happen if you wait and where to read the official advisory.

## 23 December 2026

- Your Whombat’s own system is up to date again: the browser behind its screen and your assistant’s web pages, and the
  core of the system, have the newest security fixes. It restarts once for this, at the hours you chose for updates.
- Installing Whombat no longer stops at the very end because the new disk was still busy.
- When you ask your assistant something, you see the whole answer right away, without pressing Show more.
- Whombat checks every hour whether anything you run has a known security problem: your servers, their containers and
  your connected services. Your assistant looks at the serious ones, and tells you when one affects you and can't wait,
  with one Go ahead for the updates.
- A new Security page under Servers shows what to update now, what can wait, what doesn't affect you and where Whombat
  can't look. You can also paste a link to a security problem in Chat and ask whether it affects you.
- Once you have a passkey for app.whombat.com, your Whombat asks for it before another one is added. Lost it? Remove it, and
  add a new one a day later.
- [Whombat and Home] KNX, SolarEdge, Denon, Marantz, HEOS and Motion Blinds show their own logos in Home, not a plain icon.
- [Home] When Home hears your UniFi cameras but not their recorder, the UniFi Protect page says so and asks for the
  recorder’s address. Access points and switches are no longer offered as one.
- [Whombat and Home] Every connector in Home has a new page with the maker’s logo: what it does for you, and the steps
  to connect it, one at a time. Home tells you what it found, or where to find the address and the key.
- [Whombat and Home] Connect your Whombat to Home and what it already knows comes along: UniFi Protect, Frigate, ESPHome,
  Victron. You say yes once, with your passkey.
- [Whombat and Home] Stuck while connecting a device? Ask on the page itself. The answer appears beside the step, and you
  stay where you are.
- [Home] Home finds UniFi Protect recorders, receivers and projectors in your network, and shows what it found when you
  choose Add a device.
- Your assistant learns from your chats again: it saves what it found out about you and how to do a job, so it does it
  right the next time. It can improve the built-in skills too, and Settings → Skills puts the original back.
- When your assistant only has to keep an eye on something, such as a phone that should come back or a disk that fills
  up, Whombat looks by itself without using your AI, and wakes your assistant only when there is something to do.
- Several web searches at once no longer fail.
- The Software page on a screen keeps last night’s failed check quiet once it’s fixed, instead of calling for help again
  a few hours later, and says so when the check failed on something new.
- [Whombat and Home] When you ask your Whombat something from Home, its answer arrives again.
- [Home] Switch on Area forecast in Settings → Weather and Home knows the weather for the next three days, hour by hour in
  the Netherlands, Germany and around. Your Home box needs its latest update for it.
- A choice a job leaves for you has its buttons again when the answers are longer than a few words.
- When a job in T3 Code changes how something looks, its result shows pictures from before and after, side by side.
- When a job in T3 Code is done, you see the result right away: a graph of what got faster or smaller, what changed in a
  few short lines, and any choice left for you. There is no Show report to press any more.
- A job’s result says Live once its work is online, instead of a separate message.
- A job that is still waiting for something no longer posts that as its result.

## 22 December 2026

- [Home] On a phone, long device names under Needs a look no longer run into their warning.
- [Home] The Whombat Home app has a bar at the bottom with Home, Rooms, Routines, Energy and Activity, also on your
  dashboard.
- [Home] Room pages and the wall screen keep showing whether a KNX, Hue or Matter light is on, however long ago it last
  changed.
- [Home] Your dashboard says in one line when something needs you: control is paused, someone wants to join, or devices
  don’t respond.
- [Home] A light you switch off on the Lights page stays there until you leave, so you can switch it back on. You also
  see each light’s room and can dim it there.
- [Home] In a room with one lamp, the bulb on the room’s card switches that lamp straight away.
- [Home] Routines is one page now, with every routine by room. In a big home, rooms and routines start folded, so you
  scroll far less.
- [Home] The Who’s home card takes much less space, so your rooms come sooner.
- [Home] The outside temperature on Rooms comes from a sensor that is really outside.
- [Home] Text and buttons in Home are easier to read and tap, and long lists of readings no longer overlap.
- [Home] Any button in the house can start a routine: push it and Home finds it. One step switches a whole room off.
- [Home] Energy tells you when to charge the car, heat water or save your battery, and why. Set up your equipment and
  main fuse once. For now Home only gives advice; what it already steered, it goes on steering.
- [Home] Set up any KNX device in the app: lights, plugs, blinds, thermostats, floor valves, sensors and wall buttons.
  Pick addresses by name from your ETS project, or use the device and Home shows its address.
- [Home] Connect cameras, speakers, receivers, projectors, an MQTT broker and ESPHome devices yourself, set up the weather
  and your solar panels, and let a calendar or another device start a routine.
- [Home] Add your gate, garage door or lock. See whether it's closed, choose who may open it, and get a message when it
  stays open. Home says so where it doesn't move one yet.
- [Home] Home sends you a message when a smoke, carbon monoxide, gas or water detector goes off, day and night. It says
  which room and what to do. It does so from the start for the owners and admins; choose who else is
  warned. Keep your certified detectors: Home doesn't replace them.
- [Home] The alarm still only rehearses. You can now take the steps towards a real one, set a personal code and see what
  happened. A routine that starts from the alarm waits until the alarm is real, and its history says so.
- [Home] Send a test message to your own phone or browser, to hear whether it rings.
- [Home] Climate shows each room, how warm it is and what Home would do, also for a floor that heats and cools. Choose
  rooms and valves from what Home found, and check them by hand. It still only rehearses.
- [Home] Water shows each place in the garden and the next watering, with a season, rain and a main valve. It still only
  rehearses, and stopping all watering is always one press.
- [Home] Add a heat pump, inverter, ventilation unit or blinds by its address, and change that address later without losing
  its name, room or history.
- The Software page says “Problem caught” only when a finished change was stopped on its way in. A check that fails while
  a thread is still working, or because the test machine had a problem, now says so quietly in its line.
- When last night’s full check fails, the Software page on your screen says what failed and for how many nights. Press
  the button to let your assistant fix it; the card turns calm once a thread is on it.
- The Software page says what each command is for and how long a thread has been waiting, always shows the thread that
  is fixing a problem, and names what joined today.
- The Software page tells you what keeps a server busy, and marks a model when one of its subscriptions is nearly used up.
- [Home] Fixed the Android app crashing after an update when it shares who’s home or your live location.
- [Home] See your Whombats by name when choosing an assistant after signing in with your passkey. Already signed in? One passkey touch can load all available names.
- [Home] The map in a person’s details follows their live location and shows when it was updated and how accurate it is.
- [Home] See a Whombat’s name before you choose it as your home’s assistant, even when you signed in with only a passkey.
- The Software page on your screens has a new design: follow each piece of work from left to right, from the AI model
  that writes it to the release it goes out in. The top says in one line how things are and what needs you.
- Tap a thread on the Software page to see what it did in the last half hour, or a model to see its last hour.
- [Home] Choose your Whombat with your passkey in the Home app. A link to your home in a new browser now offers to open it with your passkey.
- [Home] Your assistant lists the Whombats on your Link account, and Connect in the browser opens the page directly on Android.

## 21 December 2026

- [Home] See your car charging on your dashboard: how fast, what it costs and how much comes from the sun. Choose Off,
  Sun, Cheapest or Now, plan how much to add by when, and look back at each month’s charges.
- [Home] The People card first says who’s home, with a portrait for everyone at home and a row with the place for
  everyone else. A low phone battery shows on the card.
- [Home] Turn on When I’m almost home and your household sees which saved place you left and, from halfway, about when
  you’ll be home. Your phone works it out, so there is nothing to send, and your route stays on it. This replaces the
  one-time check-in.
- [Home] One settings button on the People card shows what your household sees of you and lets you choose your place,
  only home or away, or nothing.
- [Home] Choose a Dutch electricity supplier such as Zonneplan in Settings → Energy. Home fills in energy tax,
  VAT and known purchase fees. Most plans still need your own export rates.
- Settings on the web and phone has a shorter menu. Search still finds the less common settings, and forms open when you choose to edit.
- [Home] The place sharing switches are easier to tap on your phone.
- [Home] Take a profile photo or choose one from your gallery, then drag and zoom to frame it before saving.
- [Home] Add, change or remove your photo under People & access, even when location sharing is off.
- [Home] See who’s home, at work or away on photo cards. Tap a person for their shared details, choose which places
  your phone reports, and start an automation when someone arrives or leaves.
- [Home] See live locations together on a map in People & locations. Choose Show map on your phone or the web,
  then tap a name to follow that person.
- [Home] Open Energy straight from Settings to see electricity prices and manage your contract.
- [Home] Turn on live location in People & locations on your phone to see its latest pin on your dashboard.
  Only you can see it until you choose who to share it with.
- [Home] With a Dutch dynamic electricity contract, see what you pay and earn each quarter of an hour and find
  the cheapest times today and tomorrow once prices are available.
- [Home] See who’s home and their shared phone battery on the People & locations dashboard card. Share a place
  or a pin with people you choose for 15 minutes or an hour. Unknown status has its own label.
- [Home] Open a room from your dashboard to see the readings Home already has while the rest load.
- On your phone, the channel menu opens and closes with the same slide as a thread.
- On your phone, the Chat menu slides open more smoothly and New channel under each Whombat you manage explains how to use a channel.
- [Home] On your phone, Back stops at the dashboard and you can switch homes in Settings → Switch home.
- [Home] Settings → Connectors now groups devices by brand. Open a device to check its battery, see its Wi-Fi
  signal when available, try its controls or expand Technical details.

## 20 December 2026

- In All Whombats, open Private to chat with one Whombat’s assistant or All private chats to see
  all your conversations together.
- On your phone, open channels from the Chat header to leave more room for conversations.
- Fixed a crash when folding your phone while the keyboard was moving.
- [Whombat and Home] Open Settings → Connectors in Whombat Home to see which devices work with Home,
  find equipment on your network and add it. You can also ask your assistant to help you get started.
- When a coding job finishes, your assistant sums up what improved and where you can try it, with the full report available if you want it.
- [Home] Brightness sliders on your dashboard stay where you let go while the lights respond.
- [Whombat and Home] Tap a notification to open the Whombat or home that sent it, even when you’re looking at another one.
- In All Whombats you can give each Whombat its own icon and colour, fold its channels away and keep your favourites together.
- You can open a channel in All Whombats, return to where you left off and narrow a search to one Whombat or home.
- You can sign in and reconnect to your Whombat through Whombat Link even when its old address is closed.
- [Home] Search Settings on Android and iPhone. Open This phone for notification permissions and battery sharing, or Phones & browsers to hide alert previews on individual devices.
- If your device or service isn’t listed, choose Ask in Add a connection and your assistant will guide you through setup in Chat.
- [Home] Search Settings on the web, find your Home box controls together and manage browser, Android and iOS alerts separately.
  On a supported Home box you can hide message previews on individual devices.
- [Home] Reloading a Home page in the browser, or opening the app on one, no longer flashes another page, an error or
  “offline” while Home connects: your start dashboard and the saved view stay put until the live one is ready.
- [Whombat and Home] Whombat uses about half as much memory and starts faster.
- When you reload the web app, unconfirmed messages stay in their threads so you can check delivery.
- Automations you turn on only act on new events, even when another automation is already listening.
- Scheduled automations respect the wait between runs and keep the current run going when a limit blocks its replacement.
- If the web app loses the answer after you send a message, you can check delivery in the thread and send it again if it never arrived.
- When you bring Whombat back from a backup, it checks that the restart worked. If it still needs help, Try again keeps the restored data and your answers.
- If backups keep failing, the Inbox warning stays visible through a restart.

## 19 December 2026

- [Whombat and Home] Choose which Whombat helps with your home, review what you share and check its suggestions
  before making a change.
- [Home] On a compatible Home machine you can set up a Whombat assistant without reinstalling Home.
- See your homes in the web sidebar and Inbox. Open rooms, energy, devices, a new automation or a question from the
  Inbox on the web or phone.
- `/code` has a new option, “Helpers use the same AI”: the job and every helper it starts run on the AI you chose.
- Your Whombat now closes its old `.whombat.app` address by itself once nobody needs it to sign in, and links and
  sign-ins open at app.whombat.com instead.
- [Whombat and Home] Changing a light, blind or switch that someone else chose shows the exact change and when their choice ends.
  You confirm before replacing it, including on dashboards you open separately.
- [Whombat and Home] If Home Assistant may still run an automation, Home keeps its copy off and warns the owner before takeover.
- [Whombat and Home] When Home’s clock needs checking, rooms and the dashboard show how long a choice has left.
  You can still resume routines from the latest app.
  Changing the phone’s clock leaves an open review’s time limit unchanged. An expired review closes on its own.
- [Whombat and Home] Ask me shows the exact connector setting before you confirm it, including a lamp’s colour temperature.
  If someone else’s choice blocks that setting, Home explains it before you confirm.
  If the device hasn’t confirmed a change, Whombat warns you on the control, dashboard or favourite.
  Check the device before acting again. The change may already have taken effect.
- [Whombat and Home] When you reconnect, a room closes its open questions and clears the previous session’s notices and Good night results.
- [Whombat and Home] The Temporary changes card keeps each button beside its device and marks which actions are rehearsals.
- [Whombat and Home] When a light can still be controlled but hasn’t reported its state, you can choose Turn on or Turn off.
- Settings → Network and access has an Old address switch: turn it off and your Whombat's old web address stops
  opening it and sends people to app.whombat.com, while your apps keep working.
- “Continue at app.whombat.com” on a Whombat’s old address opens that Whombat, also in a browser that already has it.
- Settings → Network and access has an Open from anywhere switch, so you choose whether your apps and the people you
  invited can open your Whombat away from home.
- Lists of your Whombats no longer show their web address.
- A member whose passkey only works on the Whombat's old address can make one for app.whombat.com themselves.
- [Home] The apps open your Home box, accept its invitations and set up a new Home box through Whombat's quicker
  relay.

## 18 December 2026

- Your Whombat opens at app.whombat.com. You no longer pick or change a name for its own web address, and Settings
  doesn't show that address any more.
- [Whombat and Home] Opening your Whombat away from home is quicker: the apps reach it through Whombat's own
  relay. Device links and invitations now open on app.whombat.com.
- A Whombat no longer keeps retrying, every few minutes, to save its backup key for a passkey that was removed.
- [Home] The house in the Whombat Home logo has a rectangular door that’s easier to recognise at a glance.
- [Whombat and Home] On sharper phone screens, the house logo shows its four window panes and door, and the wombat shows its smile.
- [Home] The Whombat Home icon keeps its house and now has the same dark background as Whombat.
- [Whombat and Home] Whombat Home has its own app for your household, with the same passkey and Whombat Link plan.
- [Home] Open Whombat Home to add a home, see your rooms and routines, and choose which alerts you receive.
- You can check for issues at home from your Whombat Inbox and open Whombat Home to take care of them.
- After the update, the Whombat app may still get your home’s alerts. Once one arrives in Whombat Home, remove the
  Whombat app’s entry for this phone in the home’s Phone messages.
- If your phone told your home when you arrive or leave, turn on Use this phone’s location again in Whombat Home,
  under Who’s home.
- The Android home widget is part of Whombat Home now: add it again from there.
- [Home] You can get your home back on a new phone with the six letters on the Home box and your recovery code.
- [Home] Set up Home Assistant with its address and token, or ask a Whombat to find it for you.
- [Home] Ask Whombat about your home and review its suggestion in one browser tab before you decide what to do.
- [Whombat and Home] Signing out in one browser tab signs you out of both products in your other tabs too.
- [Home] You can delete your Whombat account in Whombat Home even before you add a home.
- [Home] Whombat Home lists the homes on your Link account. On Android you can enter the eight letters from a new Home box in the app.
- [Home] Phone messages shows which app gets your alerts, so you can stop a second copy without removing access to your home.
- [Home] You can include a zip of Home Assistant’s configuration folder from your phone or computer and review it before bringing it in.
- Remote help tells you when you’ll need your shared passkey to confirm.
- If your browser can’t ask for a passkey, sign-in explains how to continue.
- If your browser can’t forget its sign-in, Whombat tells you and lets you try again.
- After adding a Whombat, you can open your account even while it checks your passkey.
- [Home] Device readings and energy use keep updating after you open a room.
- [Home] Your list of homes shows when the open home is connected. You can add another home straight from the list.
- [Whombat and Home] With previews off, browser alerts hide your Whombat’s name and picture and use your language.
- Signing out of the Whombat phone app clears the list of homes from its Inbox before someone else signs in.
- [Whombat and Home] On a small screen you can switch between both apps and still reach your account menu.
- [Home] If Android can’t open the browser for a question or a Home Assistant move, you can try again.
- [Home] You can download Whombat Home for Android from the website. Test versions are marked Beta.
- [Home] You can close the passkey prompt and try again without getting a connection warning.
- [Home] On Android, opening billing takes you to your Whombat Home account page.
- The wombat on the app icon now tilts its head and smiles.
- Whombat has a new wombat face and Whombat Home has a matching house, with larger symbols on the app icons.
- The timer options, rules and power filter on a Home dashboard are easier to tap on your phone.

## 17 December 2026

- Home scenes can control players and screens, and you can review each step before you give permission.
- At home, you can watch live pictures from a supported camera when the owner has given you access.
- If your Home box offers Home Connect sign-in, you can use a short code to link a read-only account from home.
- When you answer a Home alert, you can see which answer you sent in your language.
- Home setup and copying an automation to another room are easier to use with a keyboard or screen reader.
- In the watering rehearsal, you can choose whether a switch tells you the valve is open or water is flowing.
- In the scene editor, you can read the full device name at large text sizes and reach every button on a short screen.
- Create an Everyday dashboard with quick controls, smart alerts, a household calendar, lists, timers and power
  charts. Group widgets under headings, change their widths and choose when they appear.
- The Android app now updates on the same channel as your Whombat: a Whombat on Production gets a new app only when
  a new Production release comes out, and a Whombat on Beta gets every new build.
- Create a Home dashboard from a four-page layout, or add widgets for open windows, favourites, music, weather, energy use and more. Choose when each widget appears.
- On Android, the switch for your Home's phone messages stays on instead of saying over and over that it is turning
  on.
- In Whombat Home on the web and phone, search for widgets, see them with your own readings, drag them into order and preview the page before you save.
- When moving from Home Assistant, you can review each automation, see what still needs work and choose the tasks
  your home must keep doing.
- Home owners can review which device controls each output, see which routines need approval, and set up
  MQTT and ESPHome devices from the web or phone.
- On the Automations tab, owners can make groups, review membership changes and see which automations need approval.
- When moving from Home Assistant, you can see how many of its entities already work on Home alone, what's left
  first, and what Home can't support yet.
- Your phone can share its battery level with your home, for as long as you choose. Nothing is shared until you
  start it, and you can stop it at any time.
- Home owners can preview a command for a group, run it once, see each member’s result and turn it into
  automation steps.
- On the Automations tab, you can count up or down, set numbers without a unit and review helpers brought
  in from Home Assistant.
- Before saving or switching on an automation or scene, you can review each action, including what happens
  in a branch or a linked scene. Bring in shows which actions still need attention.
- Automations can send alerts with answers and wait for quiet hours to end. In Settings, choose quiet hours
  and decide which presence inputs can report when you’re home.
- On Home, see doorbell events and take a snapshot with permission. Owners can grant or revoke access
  to each camera in Settings.
- Owners and admins can compare lighting routines, review a replacement for a faulty light or sensor
  and see which motion lights still run in Home Assistant.
- Set an automation for whole days or selected months, choose a fade and a minimum level for a supported
  light, and decide how long a manual change lasts in a routine made from a template.
- First-time setup follows one lamp from placement to a working routine. When you copy a routine,
  Home checks the saved room and devices and lets you undo the copy.
- Owners can review what an online appliance account may read. Sign-in remains unavailable.
  When moving from Home Assistant, owners can also review what maintenance jobs do and confirm which ones Home covers.
- Owners can set up an alarm rehearsal, add locks and gates and review each person’s permissions.
  Sirens, locks and gates stay disconnected.
- Control players and screens from Home. Owners and admins can review which actions a routine may take
  and choose how long that permission lasts.
- Rehearse heating, watering and charging with simulated equipment. Owners can preview a setup, save it
  switched off and decide who may use each control. Members see idle watering zones by name and only the
  controls open to them. Anyone can stop all watering. Reviewing a charging request never sends money.
- Owners and admins can make flows and reusable scripts on Automations. Try a flow without sending
  commands, review its effects and save it switched off. You can undo a save for 30 minutes.
- In the flow editor, long choices wrap so you can read the full name with larger text.
  On the move page, “Refresh list” checks the automations already on your Home box.
- Home review screens follow your browser’s text size. After you stop watering, Hide dismisses the result.
- In Automations, see which routines would send too many commands together and how to fix them.
  You can still switch an affected routine off.
- Routines stays highlighted when you open or edit an automation in the web app.
- On your home network, open Energy to review missing settings for a Victron GX, car charger or ventilation
  unit. As owner, you choose which controls to allow and check their limits before confirming.
- Open a room in Whombat Home to set the temperature, adjust the blinds and dim the lights, and pin the
  controls you use most to the top.
- Home now shows which rooms have lights on, lets you turn them all off after checking, and helps you find rooms in a grid or list.
- Finance checks your dividend tax return against the dividend tax you paid from the bank, and treats your
  accountant's papers about your own income tax as your own, even when they show a VAT number: nothing read from them
  is kept, AI never reads them, and only a sole proprietorship can hold them.
- Moving your home from Home Assistant is three steps: connect, bring it in, and take over with one button. You can
  hand any room back.
- Whombat Home's dashboards look like the rest of Home, and bringing a home in no longer copies Home Assistant's
  dashboards: the lights and scenes on your Home Assistant start page become your favourites.
- Finance reads your accountant's documents: add returns, annual accounts and minutes one by one or as a ZIP from
  their portal, check what goes where before anything is kept, and see where they differ from your books.
- Manage your Link Gateway Pixel from Whombat. Check permissions, network and restart history, track
  battery wear and free storage, and let Whombat start Gateway if it stops. In a trusted browser you can control the screen,
  transfer files, repair or update signed apps and save or restore your settings.
- The filters on the move progress screen are easier to tap on your phone.
- Link Gateway’s USB check can read the Pixel’s status even when Android repeats a reply after the version check.
- Pair Link Gateway without typing a code. Tap Pair over USB on your Pixel, then connect it in Whombat
  within two minutes. This needs Link Gateway 0.21.0 or later.
- Want to start fresh with Home Assistant? The owner can now review and clear the whole import in the Home
  box’s Settings. Home keeps what you added separately and leaves Home Assistant untouched.
- Moving from Home Assistant no longer waits a week: Home is ready to take over as soon as you've brought everything
  in, and says why an automation still waits.
- If Link Gateway stops on your Pixel, you can check it and open it again from Whombat over USB.
  You can also give an authorized computer a short debugging session. Both options start off.
- You can restart the move from Home Assistant in your Home box’s Settings. Go through setup again without
  losing your dashboards or changing who controls your home.
- Bring your familiar Home Assistant dashboard into Home, ask for help with missing controls and see what still
  needs Home Assistant before you switch it off.
- Connect a Pixel running Link Gateway by USB to check the phone, manage charging and let Whombat use its
  mobile data during an internet outage.

## 16 December 2026

- Set up a first light from Home, see when it last answered and find repair steps even while offline.
- Turn a Home automation into a template, choose devices for another room and check what would happen before switching it on.
- Make timers and weekly schedules in Automations and choose which routines can use events.
- If a device Home learned stops working after an update, the owner can review a repair or bring back a version that worked.
- Work handed to T3 Code shows its pull request again, with its checks and whether it merged.
- Projects, the Software development settings, Whombat’s own council and task checklists are gone. /code, your saved
  prompts and handing work to T3 Code stay as they were. Work handed to T3 Code no longer uses the builder, reviewers
  and finish steps saved in Software development: it runs with T3 Code’s own settings.
- Copy a Home automation to another room on your phone or the web, choose its sensors and controls, and check what it will do before you switch it on.
- Chat no longer shows an “Ask about Home” button. You can still ask your Whombat from a Home box’s own pages.
- A recurring report keeps one chart at the top of its thread that updates itself, and the assistant writes there
  only when something stands out, after looking into numbers that look wrong.

## 15 December 2026

- Whombat Home now explains whose Away reports it needs before a last-person-leaves automation can run.
- In Whombat Home, describe a room lighting automation in English or Dutch. Check which lights it will switch,
  add a Guests exception and review the steps before saving. Your request stays on your phone or browser.
- While Home listens in Shadow, the move's page offers “Let Home sort it out”, so Home's AI can still copy the rest of
  your dashboards and rewrite your automations. Bring in a dashboard's “Let Home sort it out” now opens it too, on the
  web and the phone.
- Home's dashboard pages on the web scroll again: Manage dashboards, Bring in a dashboard and its result, a dashboard
  and its editor. A long Not copied list no longer hides “Let Home sort it out”, and a one-page dashboard says “1 page”.
- Bring in can read Home Assistant's folder through your own Whombat, over the SSH server in its Vault. It also brings
  in each person's own start dashboard and the gates and doors set up in YAML, and works before the Home box has a
  Home Assistant token. Whombat reads only what Bring in needs, never secrets.yaml or Home Assistant's logins.
- On the phone, a Whombat Home's dashboards open again from their menu: Manage dashboards, Bring one in, another
  dashboard and the editor. Rooms has Manage dashboards too, for anyone without a start dashboard, and Settings has
  Bring in from Home Assistant beside the Home Assistant the home moves from. On the web it's in the ⋯ menu.
- File searches are faster, while keeping the same folder and access checks.
- Use Wi-Fi only is safer: servers that reach your Whombat over Tailscale stay as they are, and the tip about its
  address now tells you how to keep the new one, without a restart.
- Opening Whombat Home in a browser now paints the Home screen right away from the encrypted start cache instead of
  waiting on “Checking with Home…”, skips loading full device and automation lists on start, and recovers quickly if a
  backgrounded browser tab loses its connection.
- Sending messages and saving live task logs are faster and keep browsing snappy, with the same crash safety,
  activity history, and backup handling.
- Whombat Home now opens dramatically faster on phones and mobile web: cellular skips unreachable home-network
  addresses, routes race in parallel, recent sessions and encrypted start-page snapshots stay warm across navigation,
  and Home API 2.18 delivers the start screen in the session welcome without extra round trips.
- Projects now wait briefly before restarting a builder or reviewer whose turn ended without a reply, and interrupt
  any older attempt that wakes back up so duplicate copies don't run side by side.
- Summary secret redaction no longer skips private keys that appear immediately after an API or Slack token prefix.
- Opening Projects and individual project pages is much faster.
- Star a project to keep it in view: a starred project always shows under Projects, even when nobody has worked on it
  for a while.
- Unread counts and message search run faster for both narrow and broad queries, keeping every count, access rule,
  result order, and upgrade check unchanged.
- Long chats with Dusty keep going after it tidies up older messages, instead of sometimes failing with an error.
- Projects shows the projects you worked on in the last two days; the others fold under one line, and Show opens them.
- Whombat checks which project steps can safely run together so independent work can finish sooner.
- Small encrypted transfers and live updates arrive with less delay and lower memory use, keeping all security,
  replay, erasure, access separation, and compatibility checks unchanged.
- Signing audit records and encoding, decoding, and decompressing session messages run faster with lower peak memory use, keeping every signature, key check, validation limit, and compatibility guarantee unchanged.
- A new Projects place, on the web and in the apps, shows each of your T3 Code projects with today's numbers, what
  needs you and the work at hand, with one chat with Dusty per project.
- Hand one of your own T3 Code threads to Dusty in Projects, and Dusty sees it through; Take back gives it back.
- Each project can have its own settings: which AI builds and reviews each kind of work, its council and how far a
  change goes; anything left out follows Settings.
- Dusty keeps T3 Code tidy: it lists your quiet threads that are merged and done, and Settle quiet threads settles
  them with a tap.
- The assistant’s network checks and sensitive-data filtering run faster during commands and browsing, keeping every safety rule and redaction unchanged.
- Your chat inbox, live run logs and Home overview load faster in both English and Dutch while keeping formatting, privacy and live updates unchanged.
- Long and streaming chat replies appear faster on the web and phone apps, keeping formatting, tables and emoji unchanged.

## 14 December 2026

- An automation's history in Home now says when Home left a gate, door, lock or valve out of a scene from Home
  Assistant, and why, instead of calling it read only.
- When a scene button on a Home dashboard couldn't set everything, it now says what Home didn't set and what didn't
  report back, instead of looking done.
- On a dashboard, each light's switch and brightness slider control that light only, also on a bridge with several
  lights, and “All off” for the whole home no longer asks with a count that is too low.
- A Home dashboard's “All off” button for a floor or a room now shows its place on a phone too, and the dashboard
  editor's Find also finds “Lights on” and “All off”.
- In Sort it out, a suggestion that became a safety item keeps saying why it waits for the owner.
- The Software page is back to its earlier layout: the AI models on the left, the threads and the council in the middle, “On its way” on the right and the two machines along the bottom.
- Home dashboards have an “All off” button for the whole home, a floor or a room: it asks first, then switches those
  lights off and tells you if any stayed on.
- A Home dashboard page can hold up to 96 lights and still scrolls smoothly, and Manage dashboards shows every dashboard
  you have, up to 24.
- After you accept a dashboard Home’s AI suggested, Open it takes you straight there; a suggestion that became a safety
  item since is shown as one and waits for the owner.
- The arrow at the end of a software project’s strip folds it again, not only opens it.
- On a dashboard, a light that only dims switches on and off again, the phone shows everyone at home rather than the
  first four, and when editing, a section’s title stays with it after you move or remove one beside it.
- Sort it out offers Accept both for the latest suggestions again when an earlier run had suggested the same
  automation.
- The Software page puts the council under the coding threads, so the AI models’ lines run straight into it, moves
  the build machines under the models and shows what went out today along the track to your phone.
- A software project now shows each thing once: the strip on top of its thread says what is happening now and where
  the step is on its way (building, review, GitHub’s checks, landing, Beta), its card in the chat marks where it
  started and ended, and Open project shows the whole project with its goal, steps, results and what happened. The
  thread takes the project’s name, and Dusty says once that it started.
- Editing a dashboard offers each light and blind of a two-channel device on its own, by its own name, and a blind
  that only moves up and down; a light that is off no longer shows as on because it remembers its brightness.
- Sort it out says when it has more suggestions than it can show, and Rooms and devices stops pointing you back to it
  when only what stays in Home Assistant is left.
- On a dashboard, a device with two lights or two blinds shows each on its own, and each switch, dimmer and Stop works
  its own one; a battery never turns a light on, and a blind that only moves up and down moves with ▲ and ▼.
- Sort it out lists every suggestion of the latest run, however long the list, and a suggested message shows the words
  it would send.
- Sort it out shows every suggestion Home's AI made, and each card says in Home's own words what it would change: the
  device's room and kind, the automation's sentence and what it takes over, or the dashboard's pages.
- A safety suggestion is always accepted on its own, never with a group.
- After accepting a dashboard from Home's AI or bringing one in, Make it my start sets it as your start.
- Room tiles and All lights on a dashboard stay current as lights change, an edit in progress keeps your changes when
  someone else changes a dashboard, and on the phone Back from a room's page goes back and room tiles stay two to a
  row on small screens.
- A home dashboard can have up to 40 pages, so a whole home fits in one: each page opens on its own, and on a phone
  only the dashboard's own bar sits at the bottom of the screen.
- On the web, a light's brightness slider shows on a dashboard's pages again, and the bar marks only the page you are on.
- Whombat Home opens on your own dashboard, like the one you had in Home Assistant: pick your start, make dashboards
  for everyone or just you, change them right on the page, and bring yours in from Home Assistant.
- Moving from Home Assistant has a new step, Sort it out: Home's AI answers the move's questions and suggests
  dashboards and automations, each showing why, and nothing changes until you accept it.
- An automation from Home Assistant now takes over only once Home has seen it do what Home Assistant did; the owner
  can still take one over anyway.
- A project's card has a Pause button that stops its work at once, and Carry on (or Try again) to let it go on
  from where it stopped.
- A project's card says how long a step has waited for its checks or for Beta, shows both steps when two work side by
  side, and shrinks to one line after a day of pause.
- A project's change to Whombat itself reaches your Whombat sooner after it lands: the box looks for the update
  itself instead of waiting up to an hour.
- Dusty sends a project check-in only when something happened, not just because time passed.
- A project's reviewer checks the fixes in the same conversation as its last review, so it keeps what it learned and
  the next round goes faster.
- With software development on, a `/code` prompt set to merge runs as a one-step project: Settings’ builder and
  reviewers check it before it lands. With “Go on with its recommendations” it starts right away; otherwise tap Go
  ahead on its plan.
- Projects move on faster: the next step starts as soon as the one before is done, reviews stop only for real
  problems, and two projects can work in the same repository at once when they change different parts of it.
- With Software development on, every change you ask Dusty for runs as a project. For a small, clear change Dusty
  doesn’t ask questions first: it tells you what it will do and puts the plan up for your Go ahead.
- Projects no longer have a switch of their own or need Beta: they come with Software development.
- After a council, Dusty recommends what to do and what to leave out instead of giving you a list of tasks to tick.
- When a project stops because a step keeps failing, Dusty tells you why and what it recommends.
- Bug fixes in a project use the builder and reviewers you chose for bug fixes.
- A step that changes sensitive files no longer posts a separate message as it lands.
- A Tasks card a project took over closes by itself, so its chat no longer keeps spinning and can be put away.

## 13 December 2026

- In the demo world, Routines has Optional help: see what Home would use for one light before you agree, read why it
  last switched, and for owners review a suggested time, make your own routine, or save one that stays off until you
  turn it on.
- In the demo, a Home owner can practise handing control back to their old routines (Settings → Owner tools →
  Control handover), and the room says plainly when its light routines are paused. It is a simulation and changes
  nothing.
- On the box’s Software screen, Gemini and the other council members use the same portraits as in the app.
- The Software page has a new layout: the AI models, the coding threads and one track from checking a change to your
  phone, each in its own column, with the council at a desk and both build machines in a row below.
- After you sign in to a service from app.whombat.com, you come back to app.whombat.com instead of your Whombat's own
  address.
- Whombat Home opens on Home, Rooms, Routines, Energy and Activity in the web app, the phone app and on the wall
  display: what needs you and what happens next, why heating or charging came out the way it did, and what Home
  decided and heard back later, with your own privacy kept apart from the owner's setup.
- The Android Home widget shows a shared view of your lights with plain labels and when it was read, and opens the app
  when you tap it.
- Tap a thread on the Software screen to read its title and follow its connections without the page showing through.
- On the Software screen, follow each thread’s checks, fixes and release on one row, with today’s totals at the top.
- Dusty no longer asks you to press Go ahead again when it adjusts a project’s steps or their order. It tells you
  what changed in a line and carries on. Only a change to the project’s goal or repository still asks.
- A project planned before steps could run side by side gets one look: Dusty checks whether any of its steps
  can run at the same time and, if so, asks for your Go ahead.
- A project’s steps that don’t depend on each other now run at the same time, two at most, so projects finish sooner.
- A project’s council looks again at the builder’s fixes right away, instead of waiting until the next day.
- The council's elders all sit at the same size, close up like Claude's.
- On the web, What’s new opens in a window over the page you’re on, so you stay where you were when you close it.
- On the web, All steps on a project opens its plan beside the thread, as the phone app does.
- You can ask support to set a reviewer for future coding work where you haven’t picked one yet.
- You can ask support to choose a reviewer for the remaining work in one project without changing who builds it.
- When a project needs another review, the reviewer starts with what changed and reuses tests for earlier fixes.
- Long chats on slower reasoning models no longer pause for minutes to summarize earlier messages: Whombat summarizes
  them with a fast small model and uses each model’s full context window.
- Open plan in a Chat thread shows the plan beside the thread instead of closing it.
- Threads in Chat get a short title that says what they're about, written by your assistant's quickest model.
  Right-click a thread (or long-press it on your phone) to rename it, ask for a new title, settle it and more.
- Whombat automatically updates Claude Code when a new release passes its tests.
- You can follow tasks as they’re ticked off, and new decisions reach the AI builders while they work.
- Large projects can do more work each day, recover sooner when stuck and can run two independent
  steps together when you approve them.
- Your assistant can answer a quick question while it carries on with a longer task.
- Software projects take fewer review rounds: the reviewer lists every problem at once and the builder fixes them
  all together.
- A software project whose step keeps failing its review starts that step again by itself with a fresh builder,
  so it carries on overnight instead of waiting for you.
- When you ask the assistant something while it is busy, it answers that straight away instead of at the end of its
  work.

## 12 December 2026

- Digger now runs the assistant on its own. You can keep using your chats, skills and AI sign-ins.
- Required project reviews now send objections back to the builder and check the fixes again before a step can land.
- The project card explains retries and shows when GitHub billing needs your attention.
- Changing one coding model keeps your other choices and shows what will change before you approve.
- Whombat checks email recipients and tells you when your mail service accepts a message.
- Background jobs keep their instructions out of Chat, and follow-ups use your conversation’s language even after you settle it.
- Job reports sit with your assistant’s reply, and retrying an unanswered request for the same job avoids duplicate launch warnings.
- You can turn Finance, Software development and Projects on or off in Settings on your phone.
- On your phone, choose how often to get email about unread messages and whether Whombat Link sends emails and offline alerts.
- Finance shows what holds up your books and lets you review one VAT return on the web, on your phone or in Chat.
- Add an invoice during setup or from its payment, and leave individual invoices and their payments out of Book all.
- Teach Home explains when it stops because the Claude download doesn’t match the version approved for your Home box.
- Once the owner sets up Claude, they and home admins can teach Home a new device and check what it reads before adding it.
- A software project’s progress now sits at the top of its thread, so you can keep chatting with Dusty below it. It
  lists the tasks being done right now, the helpers at work and GitHub’s checks one by one, and folds to one line on
  your phone.
- Jobs started with /code respect the Merge switch and check the repository, branch and latest changes before merging.
- Chat tells you when a pull request is a draft, still waiting for checks or has a failed check.
- When you ask for a fix after research, the same T3 Code thread takes the builder and reviewers for that kind of work.
- Tasks sharing a checklist thread keep all their required reviewers, and a lost reply at startup no longer starts a second job.
- Opening a job keeps your project list and finish settings available, and Whombat looks up saved models missing from T3 Code’s short list.
- Edit opens the full queued message with its line breaks, and Send now sends it to the running job.
- During a remote help visit, you can ask support to choose “Yes, now” or “No” on an approval card for you.
- When support drafts an automation plan for you, the card shows your assistant as the author.
- If you build your own installer from source, you can set up Whombat and Home on one wired machine. Each box has its own screen and can restart or update while the other keeps working.
- In Whombat Home’s Settings, turn on Updates without Link to get signed updates while keeping remote access off.
- Home Settings opens on phones that had trouble showing the list of devices shared with voice assistants.
- Older apps leave newer Home devices and their favourites alone.
- Save a Home recovery kit in Settings → Backups. Restore a backup with the file and your passkey, or keep using your written code. Home keeps control paused until you resume it.
- See your home’s nightly backup and any update that went back in Manage your boxes. A late backup opens Home Settings from All Whombats’ Inbox.
- Home notifications say they come from your home on iPhone, Android and the web. The web’s box menu and app icon also count the ones still waiting.
- Turning previews off hides the text of queued notifications too. Home owners can still get security notices after a Link subscription ends.
- Ask your Whombat about Home energy use or a device. You choose what to share in private Chat and confirm any suggested change in Home. New automations start switched off.
- On a Whombat running Digger alone, you can sign in to ChatGPT, see your plan usage and chat. Settings shows when Digger is ready.
- Chat and Settings now show new ChatGPT models as your AI gateway makes them available.

## 11 December 2026

- Your phone and browser keep your last saved conversations when the box is offline and remove a saved answer when the box refuses access.
- After a Whombat Home update, owners with phone alerts on hear about join requests, remote help and Link Backup problems.
- Restoring a Whombat Home backup pauses control until an owner turns it back on.
- Whombat Home checks your Victron car charger for faults before sending a command and changes the current only in Manual mode.
- Signing in with an external service on the web returns to the right place, and signing out clears your session on
  this device straight away even when the connection is slow or offline.
- Approving a GitHub action now covers only the exact commands shown on the card, and tapping Approve twice cannot send
  a duplicate request.
- Changing a project’s repository no longer interferes with a milestone already in progress, and allowing a T3 Code
  thread to carry on with its recommendations applies only to that run.
- Backups on your Whombat handle password checks, Link Backup setup and restores more reliably, keeping queued copies
  safe until a restore finishes.
- Bluetooth setup, turning off remote help, screen pages, voice downloads and camera presence switching recover more
  cleanly after an interruption or restart.
- On the phone app, Whombat Home notifications, home-screen switches, location modes, passkey conflicts and loading
  older chat messages work more reliably, and removing a Home box clears all of its saved data together.
- Older Whombat Home apps no longer fail on newly added device brands or lose colour settings when editing a scene.
- Report tracker feeds, team report notices and VAT credit-note rounding behave more accurately when updates fail or
  arrive out of order.
- With several boxes, the name menu lists your Whombats and your homes together, each with what waits there, and a
  home only shows green while it really answers.
- Manage your boxes lists your Whombats and your homes apart, shows each box's backups, a waiting update or devices
  that need a look, and lets owners and admins rename a home.
- Whombat Link's price now says “up to 3 boxes”, and Add a box takes a Whombat or a Whombat Home with the same code
  and tells you what one more box adds before you confirm.
- All Whombats’ Inbox also shows what needs you in your homes: devices that need a look, people waiting to join and
  control that’s paused.
- Your passkey has its own place on your account page (on the phone too when you only have homes), and inside a home
  you can change the theme and language, reach your account and sign out.
- Whombat opens where you were last: in All Whombats when you have several, or in your home if you used it last.
- On the phone, a home's pages have the name button too, All Whombats has Search, the app icon counts what waits on
  all your boxes, and Android notifications say which box they come from.
- Opening an invite link to a home works the first time.
- When a problem a report tracker found comes back while its Fix it card still waits, Whombat says so in that thread
  instead of starting a second look and a second card.
- A thread about a setup problem a report tracker found, like a key about to expire, settles by itself once the problem
  is gone.
- When an organization stops allowing its problems to be watched, Whombat forgets them also while the watching
  automation is paused.
- When you press Fix it on a problem a report tracker found by itself, the fix gets past its review and reaches a pull
  request instead of going round again.
- An automation that watches a report tracker for problems settles a thread by itself when it finds nothing to do.
  Real problems and fixes stay open.
- Reading or settling a chat clears its notification on your phone, and switching between Whombats no longer clears
  another Whombat's waiting notifications or leaves a stale count on the app icon after signing out.
- On iPhone, opening a screen or another sheet from a menu or closing sheet now opens reliably, long action menus scroll
  instead of cutting off the bottom choices, and signing out asks first and warns if you have unsent messages.
- On iPhone and Android, Search keeps showing what it found when one part couldn't load and stays clear of the keyboard,
  voice typing runs more smoothly, and buttons, text and status colours are easier to tap and read in light mode, Dutch
  and at larger text sizes.
- When the assistant needs your yes for many GitHub changes of the same kind, like deleting old build files, you get
  one card that lists them all instead of a card for each.
- When the assistant no longer needs something it asked you for, it takes the card back itself: the card says “Taken
  back”, so there is nothing left for you to decline.
- When you approve several of the assistant's cards at once, it gets to work once and sends one message, not one per
  card.
- When the assistant passes an unaccepted argument to a connected service such as T3 Code, Whombat catches it right
  away and says which arguments it accepts instead of reporting that the service didn’t answer or posting a false
  “may not have started” note later.
- An automation’s assistant no longer posts the same answer twice in a run’s thread.
- An automation that watches a report tracker for problems now reads them: before, it found none.
- Projects handle newly added benchmark checks cleanly, apply stage changes when redrafting a stopped step and carry
  on right after Go ahead, and let you confirm a step that is already merged into the main branch so the project moves
  on to the next step.
- An automation can watch a connected report tracker for problems, in the organizations that allow it and in the
  tracker itself, and tells you about each one in its channel, with a “Fix it” button when a change would fix it.
- The assistant can sign in to a router's or printer's own admin page at home with the login you saved for it.
- A project starts its first step even when its folder was linked to GitHub by hand, and when T3 Code won't start a
  step, the assistant tells you why and stops after the second try instead of retrying blindly.
- In a project, the assistant does the live part of a step itself once it lands, like setting up a server or a router.
- On Android, scrolling a chat with many pictures no longer jumps past the messages after them, so a card waiting
  for you there comes into view.
- A light’s colour and warmth controls stop saying “Waiting” once the light is close enough to what you picked.
- Month and year charts of a device’s history name the right day after the clocks go back.
- When adding a Matter device fails for another reason, the app says what really went wrong.
- In Whombat Home's Find devices, “Add selected” no longer picks a Philips Hue bridge or a Matter device: pair the
  bridge with its Pair button and add a Matter device with its code.

## 10 December 2026

- Whombat Home: a tap on the Android widget works when it starts the app, adding a Matter device or switching every
  light off isn't cut short, who's home keeps up on a locked iPhone and stops when you remove a home, and rules and
  scenes that set a colour save again.
- Whombat Home shows the home's mode (Home, Away, Night or Holiday) with a Guests switch, and who's home: share
  whether you're home yourself, set it by hand, or let your phone tell your home when you arrive or leave. Your
  home only ever hears Home or Away, never where you are.
- Add Zigbee, Philips Hue and Matter devices to Whombat Home from the app, change a light's colour and warmth, and
  share your home with Apple Home, Google Home or Alexa.
- Whombat Home shows your energy by day, week, month and year for any meter, with what it cost: pick your meters and
  fill in your tariff in Energy settings, and see a device's readings over a week, a month or a year.
- Whombat Home: keep your favourite lights, blinds and scenes at the top of Home and switch them with one tap, switch
  off all lights in the house, on a floor or in a room at once, and open Wall screen on a tablet on the wall.
- On Android, add the Whombat Home widget to your home screen: your favourites and All lights off, each one tap away.
  The app opens and does it right away.
- Your Whombat Home can send messages to your phone and browser: turn them on in its Settings, pick what you hear
  about, and a tapped message opens the automation, device or setting it is about.
- Whombat Home shows which devices stopped responding or have a low battery: a small mark on their rows, a line on
  their page, a Needs a look card on Rooms and a mark on their room.
- Make and change your Whombat Home's automations and scenes yourself, on the web and the phone: pick what starts it,
  when it may run and what it does, and see how your Whombat Home reads it before you save.
- Automations can also follow the home mode and who is home, switch the home mode and send a message to your phones,
  and an automation's page says whether each message got through.
- On a laptop or tablet, choose where the battery stops charging while plugged in (60 %, 80 % or full) in Settings →
  Voice and devices; Whombat keeps it at 80 % unless you pick another.
- The power line no longer says the battery is kept at 80 % while it is fuller than that.
- On iPhone and Android, Your Whombats now unlocks every Whombat and Whombat Home box in one touch with your single
  app.whombat.com passkey, includes an in-app Unlock sheet for locked boxes, and adds the guided four-step passkey
  setup and quiet in-box reminder to match app.whombat.com.
- The owner of a Whombat Home can turn on remote help in its Settings, on the web and the phone, so Whombat support
  can look into a problem with you for a limited time once its own Link is on.
- “Open all with your passkey” on app.whombat.com now pre-prepares a discoverable passkey request without filtering to a single credential ID, so browser password managers like 1Password open cleanly instead of falling back to the browser’s native dialog.
- Your Whombats now still shows the “Open all with your passkey” bar when a Whombat Home box is locked on this browser, even if your other Whombats are already unlocked.
- Migrate from Home Assistant lists the Home Assistants your own Whombats already reach, so you pick one instead of
  typing an address and a token. Typing them yourself still works.
- Guided passkey setup now retires older passkeys cleanly on Whombats without remote backups, keeps backup verification in sync with Control, and shows the real backup message instead of a generic error if backup verification still needs to wait or an update is required.
- Guided passkey setup now checks each Whombat Home box live, links remaining Home boxes using their account address even if the local address wasn’t saved yet, and shows a clear message if a box couldn’t be linked.
- Guided passkey setup no longer tries to reuse an older passkey that was already removed from your account, and now lets you create a new passkey right away if an older passkey isn’t in your current password manager.
- A Whombat's older own address and app.whombat.com now show a short line when older passkeys are being phased out,
  with one button to switch to one passkey or open the Whombat in app.whombat.com. It goes away by itself once you
  are done.
- Sign in once at app.whombat.com with your email and open every Whombat, Whombat Home box, and backup with one
  passkey — without leaving app.whombat.com — with a guided setup to move over and tidy up older passkeys.
- On iPhone a long thread opens at its newest message and stays there, instead of slipping up so the last message hides
  under the reply box.
- The counts in the Whombat menu are no longer red, so things waiting for you don't look like errors. Red now means
  something is broken.
- Whombat Home boxes are now added directly through Whombat Link on their own, without linking them to another Whombat:
  enter the code from the box’s screen on the add page, claim it in place and set up your passkey right away.
- Setting up a passkey on a new device now offers to create a new passkey first, with a clear option to use an existing
  one instead.
- Moving from Home Assistant on a Whombat Home box now connects straight to Home Assistant with its address and an
  administrator token, without needing another Whombat.
- Backups shows each place your backups are kept as its own card: at home and away from home side by side, with how
  often each one copies, how long it keeps them and its space. The top says in one line how safe you are, and a
  Whombat without a copy away from home gets one place to turn on Whombat Link or set up its own storage.
- The Backups card says that Whombat Link copies once a day and how much of your space there the copies use, so it
  isn’t mixed up with the backups at home.
- Turning on a copy somewhere else, such as Link Backup, no longer makes the Backups page say the backup service isn’t
  answering.
- Link Backup: turn it on in Settings → Backups or on your account page, and Whombat Link keeps a locked copy of your
  backups away from home, with nothing to set up.
- Bringing a Whombat back now lists its copies at Whombat Link too, and a Whombat brought back from there keeps
  backing up by itself.
- Whombat Link is now one subscription for your account: €4 a month covers up to 3 Whombats, and each one more is
  €1.50 a month. If you already pay, you never pay more.
- Whombat Home on the phone: move your home over from Home Assistant in the same guided steps as on the web, from
  Home's card or the Home box's Settings.

## 9 December 2026

- Whombat Home now spots compatible devices on your home network automatically on first setup, shows bundled offline vendor
  logos, and lets you add or edit your home’s name, time zone, location, floors, rooms and devices directly without Home Assistant.
- Your passkey opens your Whombat Home boxes too: link it once, then sign in on a new phone or browser with one touch,
  or at home without the internet. Each phone or browser it lets in is listed under it and doesn't use up a way in.
- Whombat Home: move your home over from Home Assistant in one guided flow. Bring it in, let Home listen for a week
  with a score every day, then take over one step at a time and hand any step back.
- Your Whombat's screen now remembers the last page you switched to across restarts and updates, and runs even cooler
  and quieter on AMD graphics.
- A phone or browser a Whombat Home doesn’t know yet now says so plainly, names itself correctly, and tells you how to
  get in, instead of showing empty tabs and a Try again that never helped.
- A Whombat Home works on its own: your phone claims it straight on your Wi-Fi, offers its own Link right away, and
  the apps open it on its own pages, going through a Whombat only when nothing else reaches it.
- Manage your Whombats can remove a Whombat Home from Your homes, also one that is off or gone: open its ⋯ and
  choose Remove.
- Archived channels are back in sight: find them under Settings → People, bring one back, or as the owner delete it
  for good. On the web, right-click a channel to change or archive it.
- A Whombat Home box works without a Whombat: claim it with the phone app on your home Wi-Fi, turn on its own Link
  and add it to your account with the code it shows, then open it from anywhere, on your phone or at app.whombat.com.
- Manage your Whombats lists your Whombat Home boxes too, under Your homes, and opens them from there.
- Whombat runs noticeably cooler and quieter on desk screens, especially on the Software page, while keeping its
  animations just as smooth.
- Manage your Whombats shows all your Whombats on one page, on the web and in the phone app: open one, rename it, change
  its purpose and colour, forget it on this device or remove it from Whombat Link, and add a new one.
- The phone app's top row is tidier: your Whombat shows its assistant's face, the count from your other Whombats sits
  next to the name instead of over it, and on the iPhone Duo the screens leave a little room at the top.
- If you own a Whombat Home box, you can choose in its Settings whether it takes Production or Beta updates; moving
  back to Production never installs an older version.
- The web app opens, switches between Whombats and pages, responds while typing in long chats, recovers after a tab wakes up, and opens the feedback widget noticeably faster.
- On the Software page, each coding thread now says what it is busy with (reading, editing, testing, fixing, building,
  shipping), which test or build and for how long, and a thin coloured line along its card shows its last half hour.
- Your assistant now runs on Digger by default for faster replies and lower memory use, and handles up to four chats or background tasks at once without waiting in line.
- A report Dusty sends you regularly, like what your home battery saved today, now gets its own thread in Chat and
  shows its numbers as a chart, instead of piling up in the conversation you asked it in. It also keeps going until
  you stop it.
- Whombat no longer starts background T3 Code threads to read your council skill; Council settings, Software development settings and new councils default to Claude Opus 5.5 and Gemini 4 Neon and follow the reviewers T3 Code’s council skill starts when a council runs.
- A new switch at the end of `/code`, Go on with its recommendations, lets a job carry on with what it recommends
  instead of stopping to ask you, and you’re told what it chose.

## 8 December 2026

- Whombat now syncs your council members straight from T3 Code’s council skill and refreshes them automatically, so changes in T3 Code appear in Council settings, Software development settings and new councils on their own.
- When you start a job with `/code`, you can now pick which parts of the project it’s about, and the job stays
  there.
- Your Victron charging station’s page shows when new firmware is ready, its Wi-Fi signal, when it last restarted,
  its charging power over time and every charging session with the energy per month. You can connect the station
  beside your GX for this.
- In the next phone app update, switching Whombats keeps your other Whombats’ notifications and live activities intact and warns you first if unsent offline messages are still waiting to go out.
- In the next phone app update, failures always show as alerts instead of disappearing toasts, background connections pause cleanly to save battery, temporary upload photos are deleted right away, and touch targets meet 44dp across every screen.
- The web app recovers cleanly after an update or unexpected error instead of showing a blank page, updates HTML previews when a message changes, and shows clear errors when exports, deploy pages or downloads fail.
- Adding, removing or renaming a Whombat no longer reconnects your other open Whombats, and Dutch pages now consistently call chat threads “Gesprekken” and show translated labels across Chat, Canvases, Audit log, Servers and Home.
- Finance imports, one-at-a-time To do reviews, receipt uploads and PDF previews handle concurrent edits, extra pages, non-euro balances and broken PDFs cleanly without losing downloads or work.
- Wall screens retry locking after a temporary error, keep edits made during a save, and trap keyboard focus in the PIN pad; Proxmox backups, fleet guest searches and Home device lists now let you load past the first page.
- IMAP setup no longer keeps the previous email address’s server settings after you change the address, and cancelling a Home box invite stops discovery right away.
- On the phone, typing a long message keeps the reply box and what you are typing visible above the keyboard, scrolling
  inside the box once it fills the available space and folding a waiting question’s quick-reply buttons while you write.
- Radarr and Sonarr connections now show their official logos derived directly from the projects’ own files.
- Live sessions, Home box connections, pinned messages and Finance updates stay responsive and recover faster after drops, switches and long stretches open on a wall screen.
- The website feedback widget keeps the exact message you sent even if you keep typing, and stops checking page styles more than once a frame.
- Own-address certificates now verify the box’s real hostname and start date, and Markdown inline code containing backticks keeps its formatting.
- Whombat Home: an Automations tab shows each automation as a plain sentence with its switch, when it last ran and
  why, and Edit with Dusty, and the switch-over page shows what Home Assistant still runs. Rooms and wall screens get
  scene buttons.
- Emergency recovery now verifies backup disks and older checkpoints from a previous Whombat, checks that export disks use a Linux filesystem while still verifying recovery kits on Windows or Mac USB sticks, and keeps temporary secrets off the export disk.
- System updates, automatic rollbacks and scheduled backups handle slow disks, full partitions and missed reboots reliably without leaking connections or stalling.
- AI turns running on Digger no longer lose newer session entries if a Beta Whombat rolls back, and interrupted or overlapping agent tasks clean up their network openings cleanly.
- Server monitoring no longer mixes metric history if a write fails, and reads server relationships without slowing down live reports.
- When you mark a VAT return as filed, you now tick which earlier small VAT corrections went into that return, and Whombat no longer counts a correction found after the filing date or a half-imported bank statement as covered.
- Finance’s Keep aside for tax now stays accurate when you mix monthly and quarterly VAT periods, or when a payroll PDF says a different currency or sign.
- Turning on remote help with an older hosted passkey now always asks for passkey verification, and removing a household member also cancels their unused invites right away.
- Server and service alerts no longer repeat across restarts or miss failing checks, and Microsoft mail, calendar and OneDrive connections keep working cleanly through pages and drafts.
- When a coding job or council stops with a plan for your go-ahead, the assistant briefly summarizes what it will change
  and each open choice so you can pick an option right away.
- When a coding job stops with a plan for your go-ahead, the assistant asks with concrete one-tap choices (like
  implementing everything with its suggestions) that stay pinned above the reply box instead of disappearing.
- An automation started by a new help desk ticket or an email now hands the ticket or the email to its agent, also when
  its instructions don’t mention it.
- An automation that checks something often can be quiet: its runs show in your Chat only when the assistant has
  something to tell you, and every run is still on the automation's page.
- A project's interview questions stay in the project's thread, so answering them always reaches the project.
- In a Chat thread, Dusty now sees what it changed in your other threads in the last 12 hours, and says when it can’t
  tell who changed something instead of blaming someone else.
- The owner of a Whombat Home can switch on its own Link in the Home box’s Settings: your phones, browsers and
  Whombats elsewhere then reach the house without a Whombat at home.
- An invite to a Whombat Home works from anywhere while its own Link is on, so you can link your Whombat at the office.
- Software projects show a live card at the bottom of their thread: which step is at work, what the builder or
  reviewer is doing right now and a link to its T3 Code job.
- Software projects no longer sit for hours on a GitHub check that never starts, re-run checks GitHub cancelled
  instead of sending the builder back, and keep a passed review when only a check needed another go.
- Software projects tell you how they're doing at least every two hours, notice a builder that hangs, and keep
  posting screenshots after a step's mockups.
- Starting a project is quicker: a council can start the interview you asked for, you get all the questions at
  once with “Take all suggestions”, and the roadmap shows up as soon as it's ready.
- Projects now carry on automatically once a missing required GitHub check reports, fail back to the builder after 30 minutes if no checks start at all, and take turns per repository so two projects never collide on the same codebase.
- Screens control your home: tap a light on the wall to switch it, slide to dim it or move a blind, and use plus and
  minus for the heating, in any room the screen shows. Doors and gates open only after you unlock the screen.
- Whombat Home: switch lights, dim them, move blinds and set the heating from Home on the web and the phone. Changes
  show once the device confirms them, and owners can pause all control in Settings → Whombat Home.

## 7 December 2026

- A Whombat Home shows once in your list of boxes and in All Whombats, and its own pages show your name and role
  there; People puts whoever waits to join first, lets the owner change a role from a menu, and invites last one to
  fourteen days.
- Pictures you open full screen in a chat zoom: pinch or double tap on your phone, scroll or double click on a
  computer, and drag to look around.
- Paused projects no longer show as working in Chat or on Home, and a project pull request with merge conflicts now
  sends the builder to resolve them straight away instead of waiting three hours for checks that cannot run.
- Share your Whombat Home with your household: everyone joins the Home box from their own phone, browser or Whombat,
  finds it once in the name menu with a house, and the owner looks after who's on it in People.
- Add a box is one place for both: a new Whombat, or a Whombat Home you join with the six letters on its screen.
- Renaming your Whombat after its address moved keeps the previous address working for 30 days, and if the phone app can’t reach a renamed Whombat it offers Check address to reconnect with your passkey.
- When Finance asks what a payment to a company was for, its cost comes first with Whombat’s guess of what it is, such
  as hosting and domains for a domain registrar.
- When Dusty asks you something about your books in Chat, it shows the question as a card with the invoices or
  payments it is about, each opening with one tap, and you answer with the same buttons as in Finance’s To do.
- When Dusty asks about your invoices in Chat, it says which ones: who they’re from, what for, their dates and amounts,
  and why it thinks so, one question at a time.
- Picnic product photos now render on a crisp white square background so transparent product cutouts stay bright and uncropped in dark mode across Chat cards and the Picnic page.
- Coding jobs handed to T3 Code now appear as one live card in Chat on web and mobile, showing what T3 Code and its
  helpers are doing, files edited so far, queued follow-ups you can send now, edit or cancel, live activity away from
  home, plan approval, model switching, file attachments and a quiet Stop button.
- When you go through Finance’s To do with Dusty, your answers are saved as soon as you give them: no card to approve
  afterwards, and one message with the next questions.
- Picnic in Chat now shows interactive product cards with real product photos, offer badges and one-tap Add selected to cart — and matching this week’s offers against your usuals and past orders runs in one quick step.
- Picnic’s page now shows product photos and +1/−1/Swap buttons on your cart, an “Offers on your usuals” shelf with one-tap Add, a Delivery slots tab to pick a window, and live delivery ETA when your driver is on the way.
- When your accountant does the payroll, Finance books salaries for your accountant by itself, and money between your
  business and its own savings or investment account books itself too.
- A subscription paid by card now pairs with its invoice by itself, also when the card's shop name fits two companies
  of the same brand.
- Connect your Picnic supermarket account (Beta, in the Netherlands, Germany and France): sign in with your email,
  password and SMS code so Whombat can search groceries, manage your cart, pick a delivery slot and track deliveries
  while you still confirm and pay in the Picnic app.
- Whombat books a payment by itself when it surely pays an invoice you already booked: the exact amount, from that
  supplier, and nothing else fits. The same goes for a receipt you said the business card paid. You find them under
  “What Whombat booked by itself”, each with Undo.
- To do asks once for a supplier’s invoices whose payments aren’t in your bank statements: one card per supplier, with
  Paid with my own money, cash or Not paid yet for all of them.
- An invoice’s page now says first, in one plain sentence, where it stands and the one thing left, such as how it was
  paid when the payment isn’t in your bank statements, with the answers right there. The phone’s question says the
  same.
- Payments to and from the tax office whose reference says what they are (VAT, corporate tax, payroll tax, dividend
  tax) now book themselves, also payroll tax you pay with the salaries before the month ends. Payroll tax and dividend
  tax go to your accountant; when you keep the books yourself they wait in To do with their answer ready for one press.
  You find what booked itself under “What Whombat booked by itself”, each with Undo.
- Finance speaks plainer: categories by name instead of account numbers, “suggestion” instead of draft and “To sort
  out with your accountant” (or “Decide later” when you keep the books yourself) instead of suspense. Turn on Show
  account numbers in Settings → Finance to see the numbers.
- Changing a booking asks only the category, how VAT is counted, the date and the amount, and a document that still
  needs its business, or the day it arrived, asks for that first.
- To do is calmer: what can't wait stays on top, setup and your next VAT return sit in one line, long groups fold to a
  heading, and each row has one main button with the other answers under ⋯.
- Start walks you through To do one question at a time, shows how far you are and ends with what's left for later. To
  do's tab and the Overview show the same number.
- Supplier cards suggest what a supplier's invoices are for, from your other business, suppliers Whombat knows or the
  words on their invoices, and you can check and use all suggestions at once. New categories: car and fuel, marketing,
  rent, food and drinks, training, freelancers, bank costs and Private, not for a business, which you pick yourself on
  its own card because Whombat then leaves that supplier's next invoices alone when they don't name one of your
  businesses.
- Receipts the bank shows no payment for can be answered together: business card, my own money or cash. Business card
  waits for each receipt’s own card payment and shows it when it comes in, and typing a receipt asks how it was paid.
- To do groups the payments to or from the same supplier or customer, so one answer handles them all; untick the ones
  that are different.
- Tick “Also for new payments from …” and Finance books that supplier's new payments by itself, up to twice the
  largest one you answered, and never while one may still get its invoice. You see them in To do, can undo each one
  while its month is open, and can stop the rule in Settings → Finance.
- A payment to a supplier that sends invoices waits two weeks for its invoice, then asks for it on its own, and money a
  customer paid or a refund from a supplier have answers of their own.
- Card payments show the shop, place and time instead of the bank's terminal codes.
- “Which business?” says why it thinks a business fits and outlines the likely one.
- Finance's Overview shows what is yours to spend, what to keep aside for tax (with a rough estimate until your tax
  bill arrives), what is coming in and how far each business is complete, with Why? explaining the sum. It names a
  business or account without bank statements that isn't counted yet, and shows the balance's date when it's old.
- Reports opens in four views, with a checklist of what's left before your return (Ready for your accountant, or
  Ready to file when you keep the books yourself) and a visible Download package button that covers the return's own
  days (January to December for a yearly return); it also says how many
  bookings' VAT is only a guess, for your accountant to check or, when you keep the books yourself, for you.
- A business whose books start partway through a VAT quarter can mark that quarter filed; Whombat no longer asks for
  bank statements from before its books began.
- Finance opens with a four-step setup guide: your business, where invoices arrive, your bank and your starting
  figures, with a ready email to your accountant or, when you keep the books yourself, what to import. Your books
  start the day after your accountant finished, and Whombat sets up the standard categories itself.
- Ask your assistant to help from the top of To do: it goes through your questions with you in Chat and puts your
  answers on a card you check before anything changes, with a next card when there are more than one card can show
  in full. It can also say where the money stands, and a receipt photo you send it goes into Finance.
- Finance is on the phone: see each business's money, snap a receipt, and answer To do's questions one at a time with
  big buttons, in the same order and with the same count as the web. Share a photo or PDF from another app and choose
  Add to Finance.
- Your assistant can now change almost any setting for you when you ask. For a password, a key or a code, it puts a
  card in the chat where you type it yourself, and it asks you first before it changes what it may do.
- Ask your assistant how Whombat works, what’s new, or why something didn’t happen, like a notification you didn’t
  get. It checks your Whombat before it answers.
- Set a Home box up from Whombat, with no screen or keyboard on the box: bring your home in from the Home Assistant
  Whombat already reaches (or from a GitHub repository or a zip), say where each device is, match its values to Home
  Assistant and follow the shadow week day by day.
- Whombat keeps your Home box's backups in your backup place and brings it its updates; the box shows a recovery code
  once, which opens its backups on another Home box.
- With Digger, the assistant can use Whombat's own skills again, such as starting a council, and saves what it
  learns from longer chats.
- On the Software page, each line between a thread and its change has one colour for how the change is doing, and
  the arrow badge on lines going back to be fixed is gone.
- On the Software page, a change being checked or fixed now draws its line to the thread actually working on it, also
  when a helper of that thread made the change.

## 6 December 2026

- Put your home on a screen: with a Home box paired, Add a widget has a Home row with a room, the lights, the blinds,
  energy now, the car charger, the ventilation and a door or gate, and they follow what happens at home within seconds.
- Once a Home box is paired, Home is in your places on the web and the phone: your rooms, devices and energy, live,
  and how Home compares with Home Assistant. It only watches for now and changes nothing in your home.
- On the iPhone, numbers with a decimal comma show in their own figures' font again, not in the plain one.
- On the Software page, the curved flow between a coding thread and the Council card is replaced by a matching warm glow
  (green once all elders agree) and live reviewer dots on the linked thread, keeping the right river clear for changes on
  their way.
- Settings has a Whombat Home page: pair a Home box by typing the six letters on its screen, see whether Whombat
  reaches it, and unpair it again from either box.
- Software projects react faster to GitHub checks: failing checks send the builder straight back without waiting on
  missing required checks, the assistant names which checks are still running after review passes, and a missing
  external required check pauses cleanly without losing the passed review.
- When a software project's step waits for a check on GitHub, the assistant says which check it is.
- Software projects show their progress as they go: the plan shows what each step is doing right now, and Whombat
  posts screenshots of the screens it builds and a mockup with the roadmap.
- Software projects keep going on their own: a builder's question or a stuck step no longer stops them, Whombat posts
  one message per step instead of several, and it ends with a summary of what was built and what is left for you.
- The Software page’s Council card now shows scores, verdicts and per-seat timers for T3 Code councils too, lets you
  switch when multiple councils run at once, shows when a council is wrapping up, and displays the last council’s
  result and today’s count while resting.
- Mail that Finance had already put in To do but that isn’t an invoice, such as a notary deed or meeting minutes, and
  that nobody touched yet, moves out of To do once. It stays in your archive, where Reopen brings it back.
- Projects (Beta): one roadmap can span more than one repository, with each step working in its own.
- The note about an update also counts what arrived later on the day of your previous update.
- Saving a prompt works on a Whombat that hasn’t taken the latest update yet.
- On the phone, signing in with a passkey under “Sign in with a Whombat account” works with your `app.whombat.com`
  passkey too.
- Prompts in `/code` show how they work: Swarm (many small, fast helpers), Subagents (a few strong ones) or Council
  (three AI reviewers), and their words now ask for exactly that.
- Projects (Beta): software projects keep going on their own through long days and tough reviews: higher daily limits with honest
  status if a limit is ever reached, automatic fresh-builder handover from the last commit after repeated review rounds,
  builder switching between stages, and smooth landings for app version bumps and lockfile updates.
- Coding prompts that split their reading, such as Hunt for bugs and Unleash the swarm, now start as many reading
  helpers as the work needs instead of three, on small fast models for simple parts and stronger ones where it matters.
- The apps and your Whombat transfer much less data while you browse, chat and watch your servers, so pages open faster and stay lighter on mobile networks.
- On the Software page, each change in *On its way* now runs along a slim three-stop rail with a scanning comet inside
  the active check part, hand-off streams blend from the coding AI's colour into green or amber, joined changes ride the
  Release bar as coloured beads, and passing a check, joining a release, landing in Beta or shipping a phone app triggers
  a brief ring, sweep or glow along with a pop on today's safety-net counts.
- Find what’s broken, Hunt for bugs, Review the security and Make the docs match the code split a big repository
  over helpers working side by side, and a council checks the bug and security fixes before they’re done.
- On the Software page, the Council card now links only to the thread running that council, rests once a council's
  reviewers have finished and the thread moves on, and no longer treats ordinary code-review subagents as a council.
- Projects (Beta): a software project no longer stops for your Go ahead when a step changes sensitive files: its reviewer checks
  those changes line by line, and you get a quiet note with a link as it lands.
- Starting a prompt in `/code` now goes in three steps: the prompt, then the project, then the AI, where you pick the
  provider first and then its model and effort.
- The Software page now animates the rest of a change's journey — flowing streams into checks and joins, amber fix
  loops flowing back to the thread fixing them, counsel arcs into the Council Chamber, and vertical drops into the next
  Whombat release and building phone apps — and tapping any card traces the whole chain end to end.
- Choosing a prompt in `/code` is easier: each prompt says what it does, they're grouped with your recent ones on
  top, and you can read a prompt's words before you start it.
- Eighteen new ambitious prompts, from making everything 100× faster to challenging your idea. The ones that need to
  know what to work on ask you first, and they never merge into main by themselves.
- “Let it reshape the code” is now “Let it improve nearby code”, which says what it does.
- The council's wombats wear their maker's colours: Claude in orange, ChatGPT in green and Gemini in blue.
- The Software page's flowing lines run smoothly: they no longer jump when the numbers update.
- Projects (Beta): Whombat settles the T3 Code threads a project starts once it is done with them, so your T3 Code list stays tidy.
- Projects (Beta): a software project runs on its own once you approve its roadmap: designs and contracts carry on after their
  review instead of waiting for your Go ahead, and a landing that hits a snag is fixed by the builder without
  starting the work over.
- When two news sites carry the same story, it can still appear in your news if one site has filled its share of
  headlines.
- Chat updates its previews when you edit or delete a reply, even while older threads are loading.
- Chat and Inbox catch up on changes that arrive as the app connects or as you open a thread.
- Sent replies, edits and pins stay visible when an older chat refresh finishes, and Settled keeps its order and count.
- Threads keep their latest Settle or Open again change when an earlier response or a refused Undo arrives late.
- On the phone, Settle and Open again work when you opened the thread from a reply link.
- On the phone, replies stay in order after a failed send, and answer buttons stay disabled while your reply waits.
- On the phone, a queued first message opens its chat if the composer is still open when your Whombat sends the message back.
- Signing out or switching Whombats clears saved drafts and unsent messages from the phone.

## 5 December 2026

- Your assistant can look like Dusty or one of his four friends, Penny, Clover, Bram and Romy: pick one when you set
  up a Whombat or in Settings under its name. With several Whombats, give each its own name and look, with name ideas
  that skip the ones you already use, and see whose is whose in All Whombats.
- When two of your Whombats' assistants have the same name, the app asks once whether you want to pick another.
- All automations across your Whombats sits in a card with its heading, like one Whombat's list.
- A supplier’s monthly bills of the same amount each find their own payment in To do, by the bill number the payment
  names.
- Finance asks about a year end in To do only once the year is over; you can still fill it in early under Reports →
  For your accountant.
- Finance asks for newer bank statements only when they can exist, and every question under “Missing from the books”
  has Later, which asks again in four weeks. Its “No” now says what it means, such as “No, it started then”.
- To do’s middle section is now called “Questions for you”, and the Bank tab lists “Payments not booked yet”.
- Finance fills in who an invoice is from when its text doesn’t say, from your bank’s payment of exactly that invoice
  or from the mail and its file name. When it isn’t sure, it suggests the name in one tap.
- An invoice mailed twice is caught as a copy, also before it has a business or a supplier.
- A paid invoice and its payment show as one row in To do, booked with one tap when Whombat is sure they belong
  together, and card payments show the shop’s name.
- Payments for a supplier’s invoices wait under that supplier’s card, and a “Which business?” group no longer repeats
  its invoices as rows.
- A bank payment whose own words make its answer clear, like a VAT payment or refund, payroll tax or a salary, shows
  that answer as its first button, and after you answer one payment To do offers to answer that party’s others the
  same way.
- A transfer between two accounts of the same business gets its booking ready by itself.
- Notary deeds and meeting minutes that arrive by mail are no longer taken for invoices.
- Projects (Beta): while a project runs, your assistant posts short updates as each step starts, moves between stages,
  fixes review feedback, or keeps working for more than half an hour, and moves the plan card to the end of the thread
  whenever a roadmap is redrafted or needs your Go ahead.
- Sign in on `app.whombat.com` with one passkey touch to open all your Whombats at once, and link newly added Whombats to your passkey from Settings in one click.
- Browser notifications on `app.whombat.com` now work across all your Whombats even when you sign in with a passkey or an invite link, without a billing login.
- Search across all your Whombats with ⌘K / Ctrl K, check all your automations and schedules in one place on the web and phone, and spot warnings or problems from the coloured dot on each Whombat in the sidebar.
- Finance asks once per supplier what its invoices are for, and drafts all of them again, ready to book. A Dutch
  invoice keeps its VAT while you choose, and a supplier charged under reverse charge remembers its rate.
- Finance answers “Which business?” for many invoices at once: invoices addressed to the same person, or from the
  same supplier, get one card with each business and Private, and you can leave some out.
- Private and Not an invoice work on invoices Whombat already drafted, and Private takes an invoice out of a business
  it was put in by mistake.
- While an invoice asks which business it is for, its page says which business's account paid it.
- Invoices Finance took from your mail before it kept each mail's date now get that date from your mailbox, so their
  VAT goes in the right return without asking you. While Finance looks it up, it says so instead of asking.
- You can mark a business as stopped from a date in Settings → Finance. Newer invoices stop going to it, and its
  books and last returns stay.
- AI reading works on documents from a mail folder that several businesses share, once each of them has it on with
  the same model, and turning it on offers to read the documents that already wait.
- To do starts with what your next VAT return needs: what is missing from the books, such as bank statements or an
  opening balance, and each business's next return with how much of To do comes before it. “Only what Q4 needs”
  shows just that.
- A payment that waits for its invoice now waits under that invoice in To do instead of on a row of its own.
- The overview says “No statements yet” for a business whose bank account has no statements, instead of an amount.
- A receipt in another currency offers its exchange rate in one tap: what your bank took when the payment is linked,
  else the ECB rate of that day.
- Invoices dated before a business's books start are grouped in To do, so you can set them all aside in one tap. They
  stay in your archive and Files.
- The reviewers you choose in Settings → Software development now check each coding job before it lands. When they
  must agree, the work only goes ahead once they all pass, and Whombat asks you after three rounds.
- Coding work follows Settings → Software development: each job is built by the AI you chose for its kind of work,
  says who builds it, and uses your fallback when that AI can’t run. Projects and councils follow it too.
- In the phone app, Chat's list of rooms no longer stays pushed a third off the screen after you go back from a
  room; the same fix keeps other sliding parts of the app from getting stuck halfway.
- New in Settings: Software development. Choose which AI builds and reviews each kind of coding work, how hard it
  thinks, and the rules every coding job follows. Projects moved here from AI and model.
- A chat no longer stays marked as waiting for you because of an open setup card: it clears once you reply in that
  chat, and connecting Google closes the Google setup cards it finished, also when you connect from Settings.
- With several Whombats, click the name at the top of the sidebar to switch between them. All Whombats looks just
  like one Whombat, with the Chat and Inbox of every Whombat in it and each row saying which Whombat it is from.
- Beside a Whombat's name, a red count shows what waits for you in your other Whombats.
- Projects (Beta): what landed is always read from your repository's main branch, and a step cancelled before T3 Code
  confirmed its start can't leave a second worker running.
- Projects (Beta): a step waits for the checks your repository requires, a new lead never starts while the cancelled
  one still works, a landing that dropped reviewed work is caught, and a roadmap with a speed target can be redrafted.
- Projects (Beta): a paused project no longer moves on behind your back, Go ahead after Cancel starts the stopped work
  again, and a landing is checked more carefully before it counts.
- Open all of your Whombat Link Whombats in one place at app.whombat.com, with an All Whombats Inbox and Chat across every Whombat and an editable purpose and colour for each one (Home, Homelab, Helpdesk, Software development, Finance, or General).
- If you already set up a passkey earlier on your Whombat’s own page, it keeps working to sign in — open Settings → Devices on app.whombat.com (or in the phone app) to add your passkey for app.whombat.com too.
- Projects (Beta) stop when work reaches the main branch before Whombat checked it, ask for your Go ahead again when the brief changes, finish by themselves, and pause or go on when you tell Dusty.
- Projects (Beta, off unless you switch them on) run each step in stages: a second reviewer checks every stage, you
  approve the design and the contract before they are built on, and an optimisation must reach its target.
- A project Whombat runs for you keeps its decisions, and sends you the choices only you can make together, at most
  once a day, each with its suggestion.
- On a Whombat that gets Beta updates, you can let Whombat run a large project for you through T3 Code: it asks what
  you want, drafts a roadmap, and starts only when you tap Go ahead (Settings → your assistant).
- A project Whombat runs for you goes step by step: it lands nothing that touches sensitive files without your yes,
  checks that what landed is what it checked, and stops and tells you when something goes wrong.
- The Software page's council card keeps every reviewer at the table until the round is over, also the one that
  answers first, and calls GPT Sol “Sol”.
- Finance's To do no longer suggests booking a payment with an invoice when it came from an account several suppliers
  share, from a company whose name only looks like the supplier's, or through Mollie or Stripe for a shop and the
  invoice is Mollie's or Stripe's own.
- Watch your Whombat's screens in the app: turn on Screens in the app in Settings → Screens, and Screens in the menu
  shows each screen live, with a full screen button.
- A council's card shows each reviewer and their score as they answer, and Dusty picks up the council's answer as soon
  as it is done, also when T3 Code's own council chooses the reviewers.
- Finance's To do holds back its one-tap payment suggestion when there is doubt: a receipt of the same amount from that
  supplier, a payment the bank returned, or a name two suppliers share.
- “Which business?” says money came into a business's account, rather than that it was paid from it, for a payment
  received.
- The Software page shows each change on its way to your Whombat, named after the thread working on it: being
  checked, joining, then in the next release. A problem a check catches shows in amber while it is fixed, red only
  when something needs you, and “How it works” explains the steps.
- Booking a payment with its invoice in one tap in Finance's To do also works when another supplier has a bill of the
  same amount open.
- Finance's To do offers to book a payment with an invoice in one tap only when it is sure: not when the payment names
  another bill or one paid already, was reversed by the bank, or stopped matching since you opened To do. A payment's
  row opens the invoice it pays.
- The Beta trial of Whombat House, a Home Assistant replacement, has ended; Home Assistant stays one of your
  connections.
- Finance's To do also pairs bills of the same amount that come every month, such as a subscription, with a payment
  that names its bill, so each can be booked in one tap.
- Suppliers in Finance now show the name their invoices give, so an invoice no longer shows its supplier's bank or
  another business's name after the first reading got it wrong.
- Work Whombat hands to T3 Code asks the council only when you ask for one, not by itself for bigger changes.
- From your next sign-in, Whombat stays signed in to T3 Code while it uses it, instead of asking for a new pairing
  code every 30 days, when Linked environments is on in T3 Code. You can still end its sign-in there at any time.
- Finance's To do pairs a bank payment with the one invoice it pays (same amount, same supplier or customer): one tap
  books both. “Which business?” also says whose bank account paid an invoice and suggests that business.
- After you book a payment, Finance remembers the supplier's account number, so their next payment is matched by it.
- On the Software page, tapping a server card opens its detail screen, token streams fade smoothly in and out, thinking
  council seats draw straight into the council card instead of Whombat, and screens that support it enable adaptive
  sync automatically.
- Whombat's operating system moves to NixOS 26.11, with a newer Linux kernel, newer graphics drivers and a newer browser
  for the screen. This update is a bigger download than usual.

## 4 December 2026

- Finance settles an invoice and its payment receipt from the same mail by itself and keeps the invoice, and puts
  back invoices it had wrongly held as copies of another one.
- The question whether an invoice is a copy now says only what really matches, and offers only answers that work.
- Booking one invoice from a supplier updates that supplier’s other waiting drafts to the same account and VAT.
- After you choose the business for one invoice, or call it private, Whombat offers to do the same for that
  supplier’s other invoices that still wait for it.
- To do says why a ready invoice has no booking yet, and AI reading also helps when an invoice’s number, currency or
  type is missing.
- The Software page on your Whombat’s screen has a new layout: live streams run from each AI model straight into your
  coding threads, Whombat and the council, with time left on running builds and wider server graphs along the bottom.
- Restarting Whombat no longer makes its screen stop using the graphics chip.
- When Whombat's graphics chip hangs or Chromium stops using it, the screen restarts by itself and, if it happens again, draws without the chip.
- Whombat's own screen draws with your computer's graphics chip, from AMD, Intel or NVIDIA, so it moves smoothly and
  uses less power; where the chip doesn't work, it draws without it as before.
- The Software page shows a council started in T3 Code even when its reviewers aren't named by round.
- On the Software page, each AI model's subscriptions show as one bar of what is left this week, added up: three
  untouched subscriptions read 300 %. Gemini's Antigravity accounts show there too.
- On the Software page, each line is now a faint thread with a short dash travelling from the model to the work it feeds.
- On the Software page, tokens now flow as dots along faint lines, closer together and faster as more tokens flow.
- Finance reads PDF invoices more accurately: a supplier's full name (never its bank's), the right total on invoices
  in two currencies or already paid, and more invoice numbers and dates.
- The Software page's lines are thin and gently curved, they move on your Whombat's own screen too, and the cards at
  the bottom of the page are no longer cut off.
- The Software page is redrawn: a line says what is going on and what just happened, each AI model has its own lane
  with its threads, the council sits at its table under them, and the machines the work runs on show how busy their
  processor and memory are.
- Finance files an invoice billed to one of your businesses by its full legal name even when it carries a VAT or KvK
  number Finance doesn't know yet.
- On your Whombat’s own screen the Software page’s token ribbons move too, and a thread waiting on a command or a
  helper gets no ribbon.
- The Software page shows Gemini's tokens too, and draws each model's tokens as flowing ribbons into the threads and
  the council using them right now, Gemini helpers included; quiet work gets no line.
- Finance asks which business an invoice is for when it names one of your businesses but carries another's VAT
  number, instead of guessing.
- The Software page draws no stream to a coding thread or council seat while no tokens go to it.
- Finance reads more from your invoices by itself: totals like “Factuurtotaal”, fees without VAT, the supplier's name
  and invoice number in more layouts, and a bill that pays out as a credit. Invoices already in Finance that you
  haven't touched are read again, including ones with a draft Finance made.
- A screen set to turn its pages when touched now stays on the page you chose, instead of going back to the first
  page by itself.
- The Software page shows where your AI tokens go: into each coding thread, the council, your Whombat and other
  programs, with wider streams for more tokens. What's at work lights up and what's quiet dims, and the council's
  elders stay on their bench, resting, when no council sits.
- Finance makes your Opgaaf ICP: each supply in the period it was supplied, with its filing dates, corrections of
  earlier filings apart, a check against your VAT return, and a CSV for your accountant’s period package.
- Finance follows the KOR, EU-KOR and €10,000 limits as the tax office counts them, never books a sale without VAT once
  you pass €20,000, and lets you end KOR from that sale in one step. In Settings → Accounts you can say what each
  revenue account holds, so it counts the right sales.
- Finance puts an invoice in your business when it names the business without “BV”, unless it was sent to another of
  your businesses’ addresses.
- Finance's VAT return can be marked filed once you or your accountant filed it: Whombat then drafts the settlement for
  you to approve and shows when it's paid.
- Finance's Overview shows what to keep aside for tax: the VAT you owe and your provisional assessments, less what you
  paid.
- A purchase invoice that reached you after its VAT quarter goes in the next return (one from December stays in its
  own year), and To do asks you the day it arrived when Finance can't tell.
- Finance can read receipt photos and scanned PDFs with AI when you turn it on per business in Settings → Finance:
  you pick the model and see where your documents go, only that one document is sent, and nothing it read counts until
  you confirm it. Add receipt on a bank line fills in the receipt for you while you type.
- A Software page for your screens: watch your AI models, coding threads in T3 Code, the council and your builds flow
  live, one page of its own.
- Finance reads better whom an invoice is addressed to, also when it names your business without “B.V.” above its
  address, and no longer shows words like “aan u geleverd” as whom it was billed to.
- An invoice that names one of your businesses in full goes there, also when it was sent to another of your businesses
  in the same building.
- Invoices Finance read before and that you haven't touched are read again with the better reading, and move to their
  business by themselves when it's now clear.
- Finance drafts a payment that names its invoice as soon as you book that invoice, and asks before a payment is booked
  as a cost when a receipt or invoice of the same shop has exactly its amount.
- Book a payment as a cost when you lost the receipt or never get one (like a parking meter), on the account you pick.
- Finance puts an invoice in the right business when it names that business's full legal name, also when it was sent
  to your home address.
- Invoices that waited for you to choose a business move in by themselves once you add that business, or change its
  details or which businesses a mail folder reads for.
- On Whombats in the bank link pilot, Finance can bring your bank lines in by itself: link your bank through Ponto in
  Settings → Finance, and each day's lines arrive a few days later, checked against your bank's balance. Whombat can
  only read them, never pay.
- An automation that runs Monday to Friday now reads “Every weekday”, also when its days were written one by one.
- On iPhone, sheets no longer run past the right edge, and forms in a sheet scroll clear of the keyboard, so the first
  tap on Continue works.
- An automation's plan is shown in your own language.
- Finance takes your till receipts: add a photo to a bank payment or from your phone, type what it says, and Whombat
  books it with the right VAT; when the bank shows no payment, it asks whether you paid with your own money or cash.
- Finance handles KOR and VAT-exempt businesses: give the dates in Settings and their purchases are booked at the
  full amount.
- Finance gets the ECB’s exchange rates also when the ECB answers slowly, so invoices in another currency are booked
  at its rate.
- Finance's Reports can download one package for your accountant per quarter or year, with the reports, your
  explanations and the original documents.
- Finance now reminds you in your Inbox and To do when a sales invoice goes past its payment term, and tracks each
  business’s tax, KVK and accountant handover dates (with standard Dutch VAT dates that warn before a weekend and space
  for dates from the tax office’s notice or your accountant) in Settings and on the Overview.
- Finance books an invoice or credit note in another currency at the ECB’s rate by itself (a credit note at its
  invoice’s rate), shows which rate and day it used, and lets you change the rate on the draft.
- A connection page you made yourself now warns you when a list it counts, such as open alerts, goes over your limit,
  and says how that count changed since last week.
- Finance asks the questions your accountant needs once a year, from October until you hand them over: hours, your car,
  a room at home, larger purchases and, for a BV, your salary, dividend and current account. Your answers sit on For
  your accountant and in its file, and Whombat says when the current account may need a look.

## 3 December 2026

- Finance knows the eenmanszaak: a new one gets its own chart of accounts, and a payment to or from you can be answered with *Money to you* or *Money from you*, which go on the list for your accountant.
- Finance’s first read of your mail no longer stops for a moment with “The mailbox couldn’t be reached” when it runs
  longer than Google’s sign-in lasts.
- Finance’s mail reading waits when Gmail asks it to slow down and carries on where it was, so reading a year of mail
  doesn’t end in “Reading it failed last time”.
- A business's settings in Finance ask its legal form once: choosing B.V. or Eenmanszaak in the list is enough.
- Finance can recognise a business by its address: turn on “Recognise invoices by address” for a business, add the
  other addresses its invoices go to, and invoices sent there go to that business, also when they don’t name it.
- Finance reads more invoices right by itself: totals that add up, your business on the invoice even when its columns
  run together, the supplier's name, and invoice numbers in two parts.
- Finance’s mailbox test run now waits up to two minutes when Gmail limits how fast it may read, so a 100-mail run
  no longer gives up on files as “couldn’t be fetched”.
- Finance’s mailbox test run waits a moment when Gmail or Outlook asks it to slow down, instead of showing files as
  “couldn’t be fetched”.
- Fusebox shows an Antigravity subscription with its own logo and its 5-hour and weekly use, and says when its numbers
  stopped coming in.
- Finance reads Google’s invoices properly: it finds which of your businesses one is for, by its VAT number even when
  you filled that in as the VAT tax number, and reads Google as the supplier, the invoice date and the VAT.
- Finance: pay an invoice with one tap from a bank line in To do or on the Bank tab. Whombat lists open invoices
  (credit notes and receipts included) with what stays open, warns when a name, account or amount looks off, and puts
  the draft straight into Ready to book.
- Finance: receipts and documents without a number can be paid from the bank too, and a photo and the mailed invoice
  of the same purchase are caught as one.
- Finance now records each business’s legal form and how it files VAT (including KOR, exempt, fiscal unity, mixed and
  cash scheme), adds accounts for transfers between your own accounts, VAT settlements and corporate tax, and offers
  Own transfer as a one-tap answer on bank lines while catching transfers already booked through their other leg.
  Invoices with VAT wait until you say how each business files VAT.
- Finance now offers quick answers on bank payments for VAT, corporate tax, payroll, the current account and your
  accountant, lists everything that needs your accountant in Reports, and reminds you when bank payments wait more than
  two weeks.
- A scheduled code fix goes to Beta by itself, but a change that is hard to take back stops at a pull request for you
  to look at first.
- Code work you hand to T3 Code goes as far as you ask, to Beta by default: Whombat checks for itself that it landed
  and that your Whombat runs it, and a big plan waits for your go-ahead.
- When an automation run fails, its message mentions you, so a channel set to Mentions still tells you.
- Opening your Whombat over Whombat Link and sending or downloading files are faster, and the phone app connects
  straight over your home Wi-Fi again instead of going out over the internet.
- Finance books bank payments more carefully: it no longer puts a payment on the wrong invoice because of a short
  number, an invoice that is already paid, a move between your own accounts, a payment that bundles several, or a
  shop payment that just says “kosten”. A payment made before its invoice waits for that invoice, and Book all skips
  drafts that need a look and goes on with the rest.
- When T3 Code finishes a job, your assistant tells you in a few words what came of it and carries on by itself,
  with T3 Code’s own report folded above it for when you want the details.
- When your assistant asks you something, the question waits as a small card just above the reply box in that
  chat, with its answers as buttons, even after it said more. It no longer shows up in your Inbox.
- Finance’s VAT return shows the right last day for a yearly return: 31 March, not 31 January.
- Connect your Victron Energy system: Whombat shows where your power goes, your batteries, solar, inverter and every
  device on your GX, and can change the inverter’s mode, ESS, limits, relays, the generator and car charging, asking
  you first. A Victron EV Charging Station without a GX connects on its own too.
- When your assistant asks before a change that can cut power or take something down, the warning now shows in your
  Inbox and on the approval itself, not only in the chat.
- Victron Energy, Freshdesk, Freshservice, SABnzbd and NZBHydra2 now show their own logos, not a plain icon.
- The council works exactly like your council in T3 Code: its council skill decides who sits, how many rounds it
  runs and when it stops. Settings → your assistant → Council shows who sits; change the skill in T3 Code to change it.

## 2 December 2026

- A thread that runs over more than one day shows the day above each day’s first message, as the channel
  does, so yesterday’s question and today’s replies no longer look like the same day.
- Your assistant sees the screenshots and photos you send again when it runs on your own Claude plan without a
  chosen model. Before, it said it couldn’t open them.
- Chat has smileys: the message box on the web has an emoji button, emoji in messages show in colour everywhere,
  and a message of just one to three emoji shows them large. On your phone, use your keyboard’s own emoji.
- Whombat’s own engine on Beta is called Digger again, in Settings and wherever your assistant mentions it. Your
  setting and your chats stay as they are.
- Finance is easier to work through. The overview shows each business’s bank balance, its result this year, its VAT
  this period and what is still owed. Everything waiting for you sits in one To do list, where you book, choose and
  answer right in place.
- In Finance, a document shows what gets booked and whether it was already paid, and from To do you step through
  documents and approve each with Enter. Reports open on profit and loss, and the VAT return gives its answer first.
- Files has a Finance folder for your businesses’ invoices and documents, sorted per business, year and kind, on the
  web and on your phone. Add contracts and letters to Other documents to keep them, or take a photo of a receipt with
  your phone.
- When Finance reads all your received mail or your inbox, it takes in only what looks like an invoice and leaves
  the rest alone: letters, terms and tickets never reach your books and stay with your assistant.
- An invoice in your mail that isn’t for any of your businesses can be marked Private where Finance asks which
  business it’s for. Finance then leaves that supplier’s private invoices alone, so it won’t ask again. Put aside
  lists them, and “It’s for a business” brings one back.
- Before you add a mailbox to Finance, Test run reads your 100 newest mails the way Finance would and shows what it
  would take in and for which business, what it would ask about and what it would leave alone, without saving
  anything. Ask your assistant to test your mailbox and it runs the same check.
- Finance reads all the mail in your invoices label back to the day you chose, however much there is: it no longer
  stops after 500 messages and leaves the oldest out. While it reads, Finance shows how far back it got.
- On your Whombat’s own address, Settings → Phone app offers the Android app again: Download for Android opens
  the download on app.whombat.com, where before the row showed only Try again.
- Android phones get notifications again: since 30 November none arrived, while iPhones still got theirs.
- The council now sits as four painted elders from Dusty’s world, in front of a painted burrow wall, each showing
  how its member is doing.
- Finance keeps your businesses’ books on your Whombat, in the web app: invoices sorted per business, bookings you
  approve, the bank matched and your accountant’s figures compared. It’s off until you turn it on in Settings →
  Finance.
- In Settings → Finance, a business’s Dutch address fills in by itself from its postcode and house number, and spaces
  typed in the form’s fields stay.
- Adding a business in Finance needs only its legal name: the short name is optional and comes from the legal name
  when you leave it empty.
- Finance can read your inbox, and on Gmail all mail you received, and you can pick several folders at once when you
  add a mailbox.
- Fusebox’s page lists an Antigravity subscription Fusebox only watches as “Watch only”, and no longer counts it as
  working.
- On Android, Chat no longer stops halfway down the screen with the new chat button floating in the middle after the
  keyboard closed on its own (a sheet closing, switching apps, sharing).
- Two emails in one conversation, like a company sending the same request twice, now make one item in your Inbox
  instead of two.
- An agent waiting for a new pull request’s checks no longer stops early to say it’s stuck, or asks you to step in,
  before GitHub has reported them.

## 1 December 2026

- Adding your phone with the letters on your Whombat’s screen works again on a Whombat you installed yourself: the
  right letters no longer come back as wrong.
- On your phone, Set up this device now takes the link behind Show QR code and the Phone app code from Sign-in and
  security, and its tips name the pages and buttons that are there now.
- Typing `/` in Chat now offers everyday commands (`/prompt`, `/automate`, `/remind`, `/remember`) for everyone, and
  adds `/code` and `/council` when T3 Code is connected; `/code` opens a window to choose a saved or custom prompt, a
  project, and the model and effort from T3 Code.
- A question from your assistant with answer buttons now has Ignore as well, for when you don't want to answer:
  the buttons go and nothing waits on you any more.
- Freshdesk and Freshservice connect in Settings → Connections, each with its own page, and automations can start
  when a ticket comes in or a customer answers.
- Digger, Whombat’s own engine on Beta, is now called Whombat Engine. Nothing else changes: your setting
  and your chats stay as they are.
- Voice typing in a chat now works on Android: pressing the mic no longer stops at once with “The recording
  stopped”.
- A new message or reply now reaches your phone or browser with its text when you aren't looking at that
  conversation, and stays quiet while you have it open.
- Channels tell you about every new message and reply. Choose All, Mentions or Nothing for each channel in its menu.
- On Beta, Digger answers on the Claude model your plan picks, the same one your assistant used before, so its
  replies read as well.
- On Beta, Digger keeps going through a short Claude outage, finishes long jobs and replies that stopped halfway, and
  a long chat no longer gets stuck.
- On Beta, Digger remembers more of a long chat and offers the same skills you see in Settings.
- On Beta, Digger no longer loses its answer after writing a large file or giving a very long reply, keeps a script
  runnable after editing it, opens pages with embedded maps or videos, waits out a short ChatGPT rate limit instead
  of stopping, and no longer freezes on an unusual file pattern.
- On Beta, Digger's browser checks every page a click or the page itself opens, and a slow model on a key, ChatGPT
  or a local model is no longer cut off after three minutes.
- On Beta, when your own Claude plan is signed out, Digger asks you to sign in again instead of saying it couldn't
  check extra usage.
- A short rate limit from ChatGPT or an API key no longer says your sign-in has hit its usage limit: the turn is
  tried again, and if it still fails it says the provider isn't available right now.
- While T3 Code works on a job, your phone buzzes again when it finishes or asks you something.
- Chat no longer reloads itself every few seconds while T3 Code works on a job.
- The Servers page follows your servers live again instead of waiting for a refresh, and picks up again by itself
  when the servers' live updates go quiet.
- An automation run you paused before it started waits its turn again when you resume it, and Go again and Continue
  give a run its full time again.
- A run that fails or runs out of time no longer leaves a step waiting, such as an Approve button nobody can use; a
  step that was under way is checked first, and when Whombat can't tell what happened it asks you.
- A scheduled run that a newer one replaces now says so in its thread.
- Stopping your assistant while its workspace is starting or stopping now stops it straight away.
- Whombat's own engine keeps working after a few failed model calls instead of getting stuck.
- Your assistant's network rules keep working on a Whombat with many production servers, and a connection to an
  address that turns out to be a production server is cut.
- A UniFi Protect connection whose check fails no longer stops Whombat, and its detections come back by themselves
  after the connection drops without a word.
- When the automatic look for services on your network fails, Whombat tries again within minutes, not the next day.
- A connection's machine card keeps its last figures while a reading is slow or fails, instead of disappearing.
- Home says a quiet window has ended even when the check before it failed.
- Messages that sent you to Settings → Devices, Agent, AI sign-in or Screen now name the pages as they are called:
  Sign-in and security, AI and model, Screens, and Skills and prompts.
- On Dutch pages, short words such as Copy, Loading, Someone, Pause and Resume, and what a screen reader says for a
  message, are in Dutch too, and so are the answers of Check for updates and Ask before updating.
- The licence link and the Looks ahead rules show a focus ring when you move to them with the keyboard.
- Your assistant no longer offers to arrange the Overview, which is gone, and calls that part of its settings
  Servers and Connections.
- A notification about several problems at once names the Inbox it opens, not the Overview.
- On the web, a message that may have gone through when the connection dropped no longer comes back into the box
  saying it couldn’t be sent, so you don’t send it twice.
- On the phone, a message waiting to send keeps trying by itself while you’re connected, instead of waiting until
  you go offline and back.
- Chat’s thread list shows straight away when your assistant asks you something and when you’ve answered it.
- In a channel, a thread stops waiting once anyone in it answers your assistant’s question.
- A quiet thread in a channel is only put away by itself once everyone in the channel has read it.
- An automation run that had to wait its turn no longer fails with “It ran out of time” before it even starts.
- People you invite no longer get a notification on their phone for a message they’re reading in the app.
- Chat no longer leaves out a thread now and then when you scroll back to older ones.
- With quiet hours that start just after midnight, the weekly backup of your virtual machines runs on Saturday
  evening, before Sunday’s updates instead of after them.
- When someone you invited asks your assistant in a channel, it starts fresh from that thread instead of carrying on
  your own conversation there, and it never repeats to them a command you said yes to.
- People you invite no longer see the commands, files, searches or web addresses your assistant works on in a
  channel: only what kind of work it does and how it went.
- When an answer from your assistant fails or you stop it, its next answer no longer misses what you wrote before it.
- Words you edit out of a message right after sending it no longer stay in your assistant’s conversation, also
  when you stopped its answer first.
- Editing or deleting a reply just as your assistant finishes no longer fails now and then.
- A moment when the AI gateway can’t be reached no longer makes your assistant lose the conversation it was having.
- When someone you invited asks for more detail on a message, your own view of it keeps its links to T3 Code.
- When someone you invited asks your assistant to pass a message to a T3 Code job that waits for your answer, it
  tells them you need to answer first, without repeating the question.
- Search no longer finds a message by words you edited out or deleted.
- Tasks, a council or a server job that someone you invited asked for stay theirs to the end: what your
  assistant does next with them still waits for your OK when their requests do.
- Your assistant no longer shows someone you invited what it does on a schedule in a channel they can’t see.
- A restored backup no longer shows what a request for your OK would have run: its message says such a request was
  there. Restoring a backup again also fixes messages an earlier restore brought back with those words.

## 30 November 2026

- People you invite see only what a request for your OK is about and whether it was answered, never the command or
  message it would send: not on the card, in the message above it, in their notifications or from your assistant.
- With your own update hours set, an update no longer starts installing just after they end, and Update now only
  shows when pressing it really installs the update sooner.
- Setting up your backups with your passkey no longer sits on “Saving…” for minutes after Whombat Link took it.
- On Beta, Digger answers about a third of a second sooner: it keeps Claude ready between your messages.
- On Beta, Use Digger works: it no longer says Claude isn’t installed when it is.
- On Beta you can try Digger, Whombat’s own quicker way to run your assistant: switch on Use Digger in Settings → AI
  and model → AI on this Whombat. Chats you already have stay as they are.
- In the phone app, a room slides in from the side when you open it from Chat, as a thread does, and you can swipe
  from the edge to go back.
- In the phone app, you make channels in Settings → People, where they are all listed with their settings. The
  button beside Chat’s title is gone.
- After an update, the “Whombat updated” notice is one slim line: tap it to see what’s new, or close it with the
  small cross.
- Updates shows an update while it installs, step by step: downloading, getting ready, installing and checking. It
  says when Whombat restarts and is back, and ends with “Update installed” and a link to what’s new.
- In the phone app, Chat opens on a list of your rooms when you have channels, each with its signs, instead of a row
  you had to scroll sideways. Press and hold a room to mark it all as read, copy its link or open its settings.
- Chat stays in the menu when you have channels: under it sit Private, your own chats with your assistant, and your
  channels, each with how many threads have something new, an @ when someone named you, and a dot while your
  assistant is working there.
- A channel can be for everyone or only for the people you pick. Choose the channels when you invite someone, or
  switch people on and off in the channel’s settings; someone you switch off no longer sees it. Right after your
  Whombat updates from an older release, channels for only some people wait for its next update.
- You can make someone an admin: they see every channel, make channels and invite people, and see the invitations
  they sent. Your own chat and settings stay yours.
- Your assistant doesn’t tell anyone what was said in a channel they can’t see, not even from its earlier
  conversations. When you take a channel away from someone, a question they asked there that wasn’t answered yet
  stays unanswered.
- When an automation asks your OK to fix something, its card now says what will change, and a customer's report is
  named by that change instead of the customer's own title. Automations you already have get the new card by
  themselves.
- On a Whombat you installed yourself, Use its screen now shows the code on its screen instead of saying it has
  none. It’s the way in at a new address before you have a passkey there.
- Add a connection no longer jumps while Whombat looks around your network: what it finds sits in one line at the
  top, and See all shows the full list.
- An automation can post in a channel: ask your assistant to put it there, and each run becomes a thread there that
  everyone who sees the channel can follow. Only you answer its approvals.
- Connecting Google or Microsoft from your Whombat’s own address now finishes signing in instead of landing on Not
  found.
- Connecting Google now uses Google’s Personal mode by default: three steps in about two minutes, with no
  unverified-app warning and no 7-day sign-out. If you only want personal Gmail, you can also connect with a Google
  app password under Email (IMAP), with full Gmail search, threads, labels and archiving.
- In the phone app, the Whombats your passkey opened show their own names in the switcher instead of a long code.
- If your passkey can’t be found on any Whombat, Use your passkey here too now offers to make a new one instead of
  asking you to try again. A passkey whose setup stopped halfway is taken off your device again.
- With Whombat Link, a new update reaches your Whombat within minutes of its release instead of within the hour.
- On your Claude plan, your assistant stops at the plan's limit and never runs up paid extra usage. It picks up
  again when the plan resets.
- Emails your Whombat sends are less likely to land in Junk.
- One passkey of your own now opens every Whombat you’re in, as the person or as a member, and unlocks your backups.
  Set it up once; on another Whombat’s page tap Sign in with your passkey, or Use your passkey here too after you
  join. Open on your account page asks for it straight away.
- In the phone apps, Sign in with your passkey opens every Whombat you’re in with one touch, and Settings → Sign-in
  and security sets it up or puts it on all your Whombats at once.
- Your assistant no longer asks for your OK just to check something again, like whether Claude and ChatGPT are
  ready: it checks straight away and tells you what it found.
- In the phone app, the name of your Whombat sits at the top of every tab. Tap it to switch to another Whombat. A red
  number on it says something waits on another Whombat, and tapping that Whombat’s notification opens it there.
  Feedback moved from beside Chat’s title into ☰.
- The Whombat’s name at the top of the phone app also shows on a phone that joined without an account, with Switch
  Whombat in Settings.
- Rename your Whombat under Settings → Help and about. The new name shows in the side bar, on its screen and in
  your Whombat Link account.
- A new Whombat gets its updates from Production, whichever installer you used. Before, many new Whombats were on
  Beta from the start. You can still choose Beta under Settings → This Whombat → About → Updates.
- Right-click Chat in the side bar to make a new channel. Feedback's items left that menu: Feedback still opens from
  the top of Chat.
- A chat where T3 Code works on a repository, like one you start with a prompt, shows that repository’s icon in your
  Chat list right away, instead of your assistant’s face until a pull request appears.
- Invite people to your Whombat: under Settings → People you make a link for a colleague or someone at home, and
  choose what they may do with your assistant: only chat, ask questions, or give it work. When someone who may only
  ask wants something changed, it waits for your yes. Together you talk in channels you make, each with its threads,
  and your own Chat stays yours, shown as Private.

## 29 November 2026

- Choose when your Whombat updates itself: under Settings → This Whombat → About → Updates, When to update is Any
  time, or hours you pick, like 03:00 to 06:00. An update then waits for those hours, and the Updates section says
  when it installs. Update now still installs it straight away. An update that started keeps going after the hours
  end, and going back after an update that didn’t work never waits.
- After your Whombat updates itself, your assistant writes you a short note in your Inbox: what changed that you can
  notice and why, like a newer assistant or the system’s security fixes. When no AI is set up, Whombat says it in its
  own words. See what’s new takes you to the whole list.
- Whombat in Dutch is complete: the Vault, usage, Whombat Link, plans, connections, the feedback form, the server
  pages and the set-up screens now follow your language too, and switching language while you set up changes the
  screen at once.
- With Whombat in Dutch, you now see when your assistant is thinking, like you do in English.
- Right after Whombat makes a container or virtual machine, you can back it up or act on it straight away, instead
  of seeing “There’s no guest” for a moment.
- Opening the app while your Whombat makes a backup no longer times out.
- Your assistant’s questions come with answer buttons that wait until you answer, also when it asks in its final words.
  It answers in the language you write in, and your Inbox shows the questions waiting for you, with their buttons.
- Settings → Way of talking shows four ways to talk, each with Dusty dressed for it and an example answer.
- Dusty now stands in the installer, on your Whombat’s set-up screens and beside its start menu. His cards go with
  things in your Inbox and chats, and an empty Inbox shows his day off.
- Keep Whombat Link is one press away in your free month and in the grace days after it, and checkout shows the year
  first: €25 a year, two months free. When your Whombat goes offline, your phones get a notification too, not only an
  email.
- When support visits your Whombat with remote help, you get a heads-up in your Inbox instead of a line in your Chat.
- When a T3 Code job asks you something, your answer goes to the job as its answer instead of as a new message.
- On a phone with two pages side by side, “Whombat updated” shows once.

## 28 November 2026

- Keep a copy of your backups somewhere else: under Settings → This Whombat → Backups you can add a bucket at
  Backblaze, Cloudflare, Hetzner, Amazon or any other S3 storage. Whombat checks it first, copies each new backup
  there and clears old ones by the same rule. If a fire or a theft takes your Whombat and its backups together, a new
  Whombat comes back from the copy. When the copy keeps failing, your Inbox says so.
- Does it really work? Nextcloud, Immich, Paperless-ngx, Jellyfin, Plex and Home Assistant pages can test whether
  the service really works, by opening a file, your newest photo or document, a library's newest item or a sensor's
  latest reading. Run now says where it got stuck, and whether the sign-in Whombat uses lost access or the service
  itself is broken. Watch it runs the test every 15 minutes and tells you when it fails twice in a row.
- Open to the internet, at the end of Servers: everything your proxy, Cloudflare tunnels and router let in from the
  internet, what each leads to and how it’s protected, with what’s worth a look first. It also says what Whombat
  couldn’t see, like ports your router opens by itself.
- When something new opens to the internet, Whombat tells you once and asks whether it’s meant. Press This is meant
  and it won’t point it out again.
- A new opening counts as new for two weeks, and a service test that gets a sign-in page instead of the service says
  so instead of passing.
- Whombat points out a new proxy host even when it can’t read the proxy’s streams, and no longer calls a name
  protected when its Cloudflare Access lets everyone in, on the whole name or one of its paths. A settings copy where
  only a password changed is kept.
- Ask your agent “what can the internet reach?” and it answers from the same list.
- Whombat can update your Docker Compose apps: an app with a newer version says “Update available” on its server’s
  page and its own page, with Update. Whombat asks first, installs exactly the version it asked about, restarts only
  that app, and puts the previous version back by itself when the new one doesn’t start, even if the server restarted
  halfway. A database, a new major version or a version Whombat can’t tell always asks, and says why. If the app
  changed after you said yes, Whombat leaves it alone and says so.
- An app update also moves the stopped services that share the app’s image, and leaves them stopped. It never starts
  what you stopped or changes how many copies of a service run.
- On a server whose Docker Compose is too old to start an app without downloading images itself, Whombat leaves the
  app as it is and says the server needs a newer Docker Compose.
- A server’s care plan can update its apps on Sunday night: the safe ones by themselves, the others as one question.
- Each server, service and device’s History now shows what changed beside what went wrong: a new version, a new
  container image, installed updates and restarts, new firmware, a proxy host or tunnel route edited. Each says
  whether Whombat did it or it was changed outside Whombat.
- When your assistant looks into a problem, it sees what changed just before and tells you, without guessing a cause.
  You can also ask it what changed on something.
- Whombat keeps a copy of the settings of OPNsense, Pi-hole and Nginx Proxy Manager every night. Download the newest
  from the service’s page; History tells you what changed in them.
- Automations can act without AI, right on your Whombat, even when the internet is down: ask your assistant to shut
  your servers down safely when the power goes out, restart a server or machine, or switch a light when Home Assistant
  sees something change or your doorbell rings. Trying one out asks you before it changes anything. Each step names
  the server, machine or light as Whombat itself knows it and stays with the one you chose, even after a rename, and a
  shutdown counts only once the server says it happened. The power cut message says what happened to each server.
- Add a Windows PC as a server: choose Windows PC in Add a server and paste the line into PowerShell opened as
  administrator. Whombat watches its processor, memory, drives and network, says whether its virus protection is on,
  shows BitLocker and waiting Windows updates, and can restart it. Installing updates stays yours, in Windows Update.
- In Dutch, Whombat now also says how an app update went, a new server’s care plan and what an automation that acts
  without AI did. On a phone, that automation’s line on its run page shows whole instead of being cut off.
- New page: What’s protected. It lists everything that holds data (your Whombat, servers, machines and services like
  Home Assistant) and says whether a copy is on another machine, only on the same machine, or not backed up as far
  as Whombat can see. Open it under Servers or Settings → This Whombat → Backups, and ask your assistant to set up
  backups for anything that isn’t safe yet.
- What’s protected shows your Whombat’s copy somewhere else, and says when copying there fails.
- What’s protected counts a backup as copied or kept only once one has worked, where it really is. A backup plan that
  never worked says so, and a copy somewhere else says “nothing to copy yet” until there is a backup.
- Whombat can test your Proxmox backups: once a week in the quiet hours it restores one machine’s backup as a copy
  that is cut off from your network and won’t start with the server from the moment it exists, checks that it starts,
  and deletes it again. Your real machine isn’t touched. Turn on “Test my backups” on the What’s protected page; the
  result shows on the machine’s page. A server needs Whombat’s newer helper for this, which it gets by itself.
- Restore tests check the room and memory a backup really needs before they restore it, and a restore that is only
  slow no longer counts as a backup that failed. Your own Whombat counts as copied only once a backup worked at the
  place you chose for it.
- Meet the painted Dusty: one painted assistant replaces the five faces. He stands in empty places and in a new chat, in
  a pose for the time of day, and server and connection pages get his cards.
- Settings is one list of pages, with each setting in one place.
- There is no Overview any more, and the phone’s Places no longer list Search and Usage.
- Chat’s list shows where each thread stands, waiting, working or done, and you can filter by it.
- Messages no longer show link cards under them, and scrollbars follow the light or dark look.
- On the phone, Stop on the thinking line is quieter, and report choices written without bullets get answer buttons too.

## 27 November 2026

- Whombat speaks Dutch too: choose Nederlands under Settings → You → Language to switch the app, your assistant,
  dashboards, notifications, emails and your Whombat’s screen.
- Your agent’s face shows what it’s doing: it thinks, works, waits for you, is glad when a run is done and says sorry
  when one fails. It blinks, has a little move of its own, and you can tap it. Turn it off under Settings → Moving
  faces.
- While your agent works on an answer, its face shows beside “is thinking” in the chat, on the web and the phone:
  you see it think, get to work and look at you when it needs you.
- On your Whombat’s screen the face listens, thinks and talks along with a spoken answer, and dozes while nobody’s
  there.
- This page is in the app now: open What’s new under Settings → This Whombat → About. After an update, the app
  tells you once, with a link here.
- An automation that fixes a report keeps going after you send its T3 Code thread more work from the report’s own
  Chat thread: it can still read that thread and its review.
- Restarting such a run never skips a review that asked for changes, and the fix is told to keep the commits its
  review read.
- A fix that doesn’t get through is worked on again by itself: when its review asks for changes, a step fails or
  the pull request’s checks fail, Whombat sends it back, up to ten tries, and asks for you only when that no longer
  helps.
- A report automation can ask for up to ten review rounds instead of three.
- A fix’s review now says which of its findings are blocking and which can wait. Only blocking ones hold a fix up;
  the rest are written down in the pull request, so a fix isn’t reviewed round after round over small things.
- In a repository that runs no checks, a reviewed fix merges after four minutes instead of ten.
- When GitHub fails for a moment while a pull request is opened, Whombat tries again by itself.
- Three report fixes can be worked on at the same time instead of two.
- Servers and Connections are places: a list beside the page, on the web and the phone.

## 22 November 2026

- Automations can now read your mail and act on it, and automations that change your connected services are switched
  on.
- Mail and messages from other people are handled walled off from your own files, Vault and memory.
- When you approve something, the approval only works for the connection it was asked for.
- You can change more settings of your connected services from Whombat.
- Checking disk usage never wakes up a sleeping disk.
- If an update turns out to be bad, Whombat can stop it from reaching any more boxes at once.
- Turning off the Dutch voice removes it from your Whombat completely.
- You can choose a separate AI model for background work.
- The Appliance Terms and the Subscription Terms have a new version: they name the seller, say Claude Code comes from
  Anthropic, list only the keys a self-installed Whombat has and carry the Dutch voice's use restrictions. An app that
  hasn't updated yet keeps working.
- The iPhone app has a public TestFlight link: tap Join on TestFlight under Get the app, no invite needed.

## 21 November 2026

- The Android app keeps your chats up to date, crashes less, explains its notifications setting honestly and is a
  smaller download.
- Claude Code is installed straight from Anthropic's own download site.
- The Dutch voice isn't built into Whombat any more: turn it on in Settings when you want it, and agree to its
  licence there.
- Commands the agent runs on your Linux servers keep their `$` and `${name}` variables.
- Payment pages show Cybex as the seller, and payment problems show their real reason in the app.
- A new account is free: Whombat Link is the only thing you pay for.
- Claiming a Whombat is safer: the box proves who it is before your name is sent, strangers can't spoil the link on
  its screen, New letters never lock out your own phone, and the screen names a second way in.
- Whombat is open source, built from one public repository.

---

**Keeping this page up to date.** A change people can notice adds one line here, in the same pull request, under
the date it lands on `main` (a new date heading when there is none yet). A maintainer's branch puts it in a file of
its own in `docs/changelog.d/` instead, which landing moves here under that day. Write it for the person who uses Whombat,
not for a developer: what they will see or can do now, in one plain sentence, with no version numbers, commit
hashes or file names. Changes nobody can notice (refactors, tests, internal tools) don't get a line. Everything
above the line is what the apps show as What’s new.
