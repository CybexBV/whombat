# Check a USB phone on a Whombat

Use a dedicated Pixel with a data plan that allows tethering. Keep its Wi-Fi connected to the call server
and plug a data cable into the Whombat that runs the assistant. The phone needs enough power to keep
charging under load. A USB charging symbol alone cannot prove that the cable carries data.

## Establish a baseline

1. Check that Link reports its selected SIM, calls, audio and texts ready. Record the charge level and
   temperature. Keep the line idle for setup and maintenance.
2. On the Pixel, turn on USB tethering. A phone that only exposes a debugging interface has no USB network.
   The box needs no Android debugging client or permission to run shell commands on the phone.
3. On the appliance, check `networkctl list` and `networkctl status <interface>` for the phone. Expect
   a USB NCM or RNDIS interface with the phone's network file, a DHCPv4 address and link group 45678.
   `ip -4 route show table 45678 default` should name the phone as the gateway and the USB interface as
   the device. `ip -4 route show table main default` should still show the usual connection.
4. Check Use root and Start by itself in Link Gateway. Open Recovery → Whombat over USB. Automatic
   tethering allows any USB computer to use the phone’s internet and can interrupt USB debugging.
   On Gateway 0.21.0 or later, plug directly into the intended box, tap **Pair over USB** and keep
   the Pixel unlocked. In Connections → Link Gateway choose **Pair over USB** and connect within
   two minutes. For an older Gateway, use Show code and the manual option. Keep the pairing secret
   out of logs, chat and screenshots.
   Check the reported upstream. A successful request through USB while the phone shares Wi-Fi proves the
   cable works. Only a cellular upstream can demonstrate independent internet access.
   During a controlled test, record the time from the first primary failure to Android reporting
   cellular, and separately to the box switching routes. Android may keep sharing Wi-Fi.
   Check that automatic release and AI client downloads, update activation and scheduled network
   backups wait while the marker exists. The marker does not pause arbitrary applications or
   user-requested transfers.
5. Check that the ordinary Ethernet list omits the phone, even when its interface name starts with
   `en`. A separate USB Ethernet adapter should still appear. Leave the owner's cable preference unchanged.

## Exercise recovery

Use a test network where the internet can be interrupted without cutting off other people. Keep local
access to the box and the phone throughout the test. A remote session may drop when the route changes.

- With the phone connected, remove internet access from the test network while leaving local Wi-Fi running.
  Check that Link still reports the phone present. A short interruption under a minute should leave the route
  alone. If Android keeps sharing Wi-Fi, record that outcome and check that Whombat declines to switch.
- With mobile data available and the phone reporting cellular service for tethering, check the normal
  route after a minute of failed probes. Verify a fresh HTTPS connection through the phone and access to a
  local service. A second device should have no route to the internet through the box. Confirm that the
  backup indicator, data use and time on mobile data reflect the transfer.
- Check a directly connected device and a device on a second home subnet. During backup, check
  `ip -4 route show table 45679` and `ip -6 route show table 45679`. Private ranges should follow
  the home router where available. Confirm that existing routes, including Tailscale routes, still
  win. Table 45679 should have an IPv4 default through the phone and an IPv6 unreachable default.
  Check rules 5280 and 5281 in both families. Test a static address as well as DHCP. During backup,
  `ip -4 route get 203.0.113.8` should name the USB interface even with a metric-zero primary.
  Repeat with `oif <primary>` to check the recovery path. A second IPv4 default through USB in
  the main table is optional. Tailscale's own marked transport packets can still follow the
  primary when its metric is 50 or lower. A conflicting default in table 45679 stops backup.
- Join working Wi-Fi during backup. Confirm that the box keeps it before the three-minute return
  timer ends. With a broken Wi-Fi connection and automatic cable backup enabled, check that a
  working cable restores access even while the phone keeps the box online.
- Check that automatic network backups and large downloads wait. A local backup should remain possible.
  Check an idle phone and a call in progress. Disruptive commands must be unavailable during a call or
  while the phone carries backup traffic. Verify voice in both directions and text delivery on the test line.
- Restore internet access. Check that a short return does not switch back. After three minutes of stable
  service check the primary route, ordinary DNS, the usage total and the next scheduled transfers.
- Repeat with a small data budget, a disconnected cable, a restarted service and a phone restart. Verify
  that access cannot continue on another phone without pairing. Check that the Pixel can recover after
  unlocking. Android requires the first unlock after restart for texts.
- Remove the connection. Confirm the box has no active mobile route or mobile DNS override, and that
  restoring the cable does not restart backup with the old authorization.

Record observations separately for USB connectivity, upstream selection, route changes, power and Link
readiness. Mark any untested case as unverified. Keep addresses, identifiers and communication details
out of the report.

## Finish a pairing for the owner

Only when asked by the owner, use Look and fix to check `GET /link-gateway/pair` on
`/run/whombat/root.sock`. With no pairing and the owner's one-time approval on the Pixel, send
`POST /link-gateway/pair` with the owner’s choice, `{"access":"read"}` for Look only or
`{"access":"manage"}` for Manage. This runs the normal connection command.
Check the GET again for phone readiness. If the reply is lost, check before trying again.
Never request or supply a code. The support request cannot authorize the phone or switch on backup or ADB.

## Recover Gateway over USB

Normal operation needs no Android debugging. The optional recovery paths require a Pixel 9 Pro XL
with USB debugging on and a paired Link Gateway connection. Check that the cable still carries data.
Leave wireless debugging off. The phone must expose its USB debugging interface alongside tethering.

For fixed checks, enable USB debugging in the connection while Gateway is answering. Select the check
on the dashboard and compare its fingerprint with the one Android asks you to allow. Approve only a
match. To keep access after disconnecting, choose Android’s option to remember this computer. If the
prompt expires, run the check again. The key stays in the root-only file
`/persist/link-gateway/adb.json`. Turning the checks off deletes the key. To revoke old Android
approvals on the phone as well, use Developer options. Android’s bulk revoke affects other computers.

With **Start by itself** enabled in Gateway, the dashboard can open a stopped Gateway even when its
phone service is down. Check its version and whether the service is running. A busy or unknown line
blocks a launch. Afterward verify that Link reports calls and texts ready and the trunk registered.
A running service by itself proves none of those. Do not retry an uncertain start without checking.

Automatic recovery is a separate choice. Run a successful check first. With recovery enabled,
the box gives the Gateway three minutes to return by itself. A busy line, mobile backup, a debugging
session or recent maintenance can delay recovery. If Android has forgotten the box's approval, run
a check yourself and compare the fingerprint again. If recovery needs attention, inspect the last
attempt and service status before trying a manual start. The box stops after three failed attempts.
A healthy half hour resets the count. Changing the connection to Look only closes remote access
and turns off automatic recovery. If the box cannot reach its USB service when you change access,
it tries again as it renews the lease. Verify that recovery is off when the service returns.

Battery, memory, storage and USB trends use regular Gateway readings. CPU use, CPU and port
temperatures and battery capacity loss depend on Android reporting them during a USB check.
Missing samples leave gaps. An interruption in USB readiness can have several causes, including
an Android restart, a tethering change or a cable fault.

### One computer session

Use only a trusted Linux computer with Android platform-tools, Python 3 and the Whombat support client
authorized for **Look and fix** on this box. Full ADB has Android shell privileges. It can access private
data, install software and interrupt calls. Confirm the line is idle and the box is off mobile backup.
Open the computer session on the Link Gateway dashboard, then within one minute run from the checkout

```sh
appliance/scripts/whombat-adb <target> -- shell
```

Replace `<target>` with the support target. The computer needs its own Android approval. If one is
already saved, the Pixel can stay locked. The command starts a private adb server on the computer
and accepts one local connection. The box exposes no TCP port. Use `exit` to finish or close the
session from the dashboard. One command consumes the opening. The connection ends within ten minutes
and can end earlier if the lease expires or the phone or network changes. Applications installed or
changes made during the session remain. Never paste an Android key or unlock code into a conversation.

## Owner management in a browser

Use a current Chromium browser in a secure context on the owner's device. The owner needs Manage.
Keep the Pixel nearby when setting up a new browser. Confirm Android's debugging prompt only when
the fingerprint matches the one on the owner's screen. The browser has its own key. Approval of the
box's key for checks does not approve the browser, and clearing browser data may require new approval.

1. Check that the normal line is idle and that mobile backup is inactive. If the Pixel is showing an
   Android approval prompt, check the fingerprint on the trusted browser before accepting.
2. Open one remote session from the Link Gateway connection. The box takes only one USB debugging
   connection at a time. Close the computer session first if it is in use. A ticket expires in 30 seconds.
   Each connection lasts at most ten minutes and can end sooner when the phone or lease changes.
3. For an unavailable screen, check browser video support, key approval and the lock screen. Android
   can hide secure windows. Never ask for a PIN in chat. After a reboot, user storage and text messages
   may still be waiting for the first unlock even when calls are working.
4. For app maintenance, review the package, version and effect on service. Select one signed release
   APK up to 200 MiB. Gateway repair accepts the same version or newer with the pinned release signer.
   Other updates need a newer build of an installed user app with the same signer. Split packages and
   signing key changes are unsupported. Each review lasts up to five minutes and works once.
   If Gateway is offline, first use Check to confirm it has stopped and the line is idle. Only Gateway
   repair is available in that session. A disconnect during an install leaves its result uncertain.
   Check the installed version, service, calls, messages and USB link before trying again.
5. For an Android update, arrange a maintenance window and ensure somebody can unlock the Pixel and
   recover root access if needed. A system update can disable the calls helper. Confirm the installed
   build and security patch after restart, then check USB, calls and messages again.
6. Close the session when done. Forgetting the browser key cancels an open session or a pending
   approval in that browser. The owner can revoke debugging approvals in Android. Never put a
   pairing code, a private key, the browser ticket or screen or file contents in a support log.

The file tools use only `Download/Whombat` on the Pixel. Choose a simple filename with letters,
digits, spaces or punctuation such as a dash. The folder holds up to 100 visible files for transfer,
each up to 25 MiB. Subfolders, links and overwrites are refused. If the screen locks or the line
becomes busy before an upload finishes, check the folder before trying again. A cable pull can leave
an incomplete hidden file. The file browser skips those files.

The Android update check needs external power, a working USB connection, at least 50% battery and
4 GiB free. Battery care may pause charging while the phone is plugged in. The calendar reminder
downloads to the owner’s browser. It never schedules an installation or a reboot. Android decides
which updates it offers.

Network tests contact fixed Google or Cloudflare addresses only when the owner asks. A failed
ping can mean a network filters those packets. Check the phone’s ordinary connectivity status
before concluding it is offline.

## Copying Pixel settings

The owner can save a small JSON file from a fresh phone reading without opening full ADB.
It holds battery care, supported sound and screen switches and the monthly mobile data limit.
It cannot transfer the pairing, grant access, or turn on backup internet or automatic recovery.

Close any browser or computer debugging session before restoring. Wait for the phone to be idle
and for backup internet to be off or on standby. If fixed checks are enabled, use Check first.
Review the changes, especially removal of a data limit. Home checks each choice against the paired
phone again before sending it. If a restore stops partway through, read the current settings and
review the remaining changes. Earlier changes may already be in effect.

The status page and signed history do not contain a screen recording. To investigate a connection
problem, check only the state and time remaining, whether the box is using mobile data, and whether
the local debugging worker has a client. Never connect another consumer to an in-use worker.
