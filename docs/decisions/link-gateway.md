# Link Gateway over USB

## LGW-01 One phone attached to one Whombat

The owner allows control on the phone and connects it through Whombat's Connections. Pairing is separate
from the phone's connection to its call server. The box and phone authenticate each other on the private
USB network. The assistant gets specific operations through the same permission checks and signed history
as other connections. It gets no debugging access, shell, call history or message contents. A USB device
name helps find the phone but proves no identity.

## LGW-02 Mobile internet for the box alone

The box checks its normal internet path every 15 seconds. After a minute of continuous failure it may use
the paired phone if the owner enabled backup, the data budget permits it and the phone confirms a mobile
upstream. A tether sharing the home's Wi-Fi cannot provide an independent backup. The box keeps the local
network available, shares no route with the rest of the house and returns after three minutes of stable
primary service. Switching runs locally without a model call or a reply from the call server.

## LGW-03 Keep the phone usable

An active call takes priority over maintenance. While the box depends on the phone for internet, operations
that could cut the connection wait or return busy. The phone enforces these limits itself. A phone reporting
stale or missing information cannot establish readiness. The app can show a missing permission or feature
without claiming that a requested change succeeded.

## LGW-04 Pairing and permission to use mobile data

The Pixel shares a random 128-bit credential over USB or the owner types its code in a sealed field.
On the box, only the server keeps the credential on disk. It renews a ten-minute lease in the local
network service every two minutes.
The phone and box authenticate each exchange with fresh challenges and separate keys for each direction
([wire format](../link-gateway-protocol.md)). The phone can revoke access independently.

Backup starts off. To switch, the box must also secure the phone's promise to defer disruptive maintenance.
It takes the route down if that promise or the lease expires. The service runs through a short server
restart and reconnects when the server comes back. An expired lease cannot authorize continuing to spend
the owner's mobile data.

## LGW-05 Owner-controlled USB debugging

A person with the owner’s session can enable fixed recovery checks for one pairing. The box generates
its own Android debugging key. The owner checks its fingerprint and approves it on the Pixel. A check
reads the installed Gateway version, its recovery service and whether every modem is idle. Android
also supplies a fixed set of readings about startup, permissions, updates, hardware and the network.
Only the owner can inspect those readings. Whombat keeps numerical samples for trends. It never keeps
Android logs, identifiers, phone numbers, network names or app inventories with them. A start
opens Gateway through its normal launcher only after two complete idle checks. It never forces a stop,
unlocks the phone, changes a permission or sends a message.

A full Android debugging session is a separate choice each time. The owner opens a one-minute window
for one computer through Look and fix. Android authenticates that computer with its own key. The box
never lends it the dashboard key. There is no network debugging port on the box. An unprivileged worker
claims only the debugging interface on a unique matching Pixel, leaving the network interface alone.
The transport ends at disconnect, cancellation, lease expiry or ten minutes, whichever comes first.
Mobile backup takes priority. The assistant, members and automations have no operation for either path.

## LGW-06 Pair over USB

The owner plugs the Pixel directly into a trusted Whombat and taps **Pair over USB** on the
unlocked Pixel. This gives the attached computer one chance to receive the credential in the
next two minutes. Turning the feature on by itself does not give that permission. The server
makes a new RSA key for each attempt, receives the encrypted credential over the cable and
requires a valid authenticated report before saving it. The cable and the owner’s choice of
computer are the trust boundary during this first exchange. Manual code entry stays available.

The owner can finish in Connections or ask support on Look and fix to finish the same setup.
Both paths use the same signed command. Neither gives the assistant a pairing tool, starts
debugging or allows backup data.

## LGW-07 Manage the Pixel from the owner's browser

Fixed checks, automatic recovery and interactive access are separate choices. The owner can allow the
box to try starting a stopped Gateway within the existing idle and backup safeguards. A phone that
has rebooted may still need a first unlock for texts, even if its call service is ready. Missing readings
remain unknown. Recovery never enters an unlock code or starts a full debugging session.

The owner can ask support on Look and fix to turn on automatic recovery for the one managed Pixel.
The root socket uses the same signed actions as the owner. USB checks must already be on and Android
must accept the key. Support receives the recovery state without the Android diagnostics.

Switching to Look only closes remote access and turns off automatic recovery. The server repeats
that check when renewing a read-only lease so a daemon restart cannot restore permission.

Interactive management requires Manage and the owner's enrolled session. The owner requests it
each time. A browser proves possession of a fresh one-use secret on that same encrypted connection.
Android authorizes the browser's own debugging key independently. The appliance relays bytes between
a private local socket and that session. There is no public debug port. A user who approves this session
gives the browser Android shell privileges. Keep this power out of the assistant and ordinary page
actions. Record the request in signed history without tokens, package names, screen contents or files.

The browser checks the bundled screen server before sending it. Android's secure windows and screen
lock stay in force. Updates to existing apps require review and a matching signature. The owner supervises
Android updates because they can interrupt service or remove root access. A portable settings file can
propose changes to battery care, phone switches and the data limit. It cannot grant access, enable backup
or copy credentials. The connection must still match when each reviewed change is made.
