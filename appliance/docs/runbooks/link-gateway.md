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
   After the owner confirms, tap Show code and pair through Connections → Link Gateway in Whombat.
   Keep the pairing secret out of logs, chat and screenshots.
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
