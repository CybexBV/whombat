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

The owner types the phone's random 128-bit code in a sealed connection field. Only the server keeps
the credential on disk. It renews a ten-minute lease in the local network service every two minutes.
The phone and box authenticate each exchange with fresh challenges and separate keys for each direction
([wire format](../link-gateway-protocol.md)). The phone can revoke access independently.

Backup starts off. To switch, the box must also secure the phone's promise to defer disruptive maintenance.
It takes the route down if that promise or the lease expires. The service runs through a short server
restart and reconnects when the server comes back. An expired lease cannot authorize continuing to spend
the owner's mobile data.

## LGW-05 Owner-controlled USB debugging

A person with the owner’s session can enable fixed recovery checks for one pairing. The box generates
its own Android debugging key. The owner checks its fingerprint and approves it on the Pixel. A check
reads the installed Gateway version, its recovery service and whether every modem is idle. A start
opens Gateway through its normal launcher only after two complete idle checks. It never forces a stop,
unlocks the phone, changes a permission or sends a message.

A full Android debugging session is a separate choice each time. The owner opens a one-minute window
for one computer through Look and fix. Android authenticates that computer with its own key. The box
never lends it the dashboard key. There is no network debugging port on the box. An unprivileged worker
claims only the debugging interface on a unique matching Pixel, leaving the network interface alone.
The transport ends at disconnect, cancellation, lease expiry or ten minutes, whichever comes first.
Mobile backup takes priority. The assistant, members and automations have no operation for either path.
