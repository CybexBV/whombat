# The UDP ports the house service's integrations listen on (their `network.udpListen`, and 5353 for mDNS): the box opens
# exactly these to the home network (nix/modules/house.nix), besides the listener block. The package's build reads what
# every compiled integration declares and refuses a bundle that needs a port missing here, so an integration with a new
# port changes this file, and with it the image, in the same commit.
#
# A reply to a multicast or broadcast request comes back as a new packet to the port the request left from, so every
# such request leaves from a port here or from the listener block, never from an ephemeral one.
[
  3671 # KNX/IP: routing (multicast 224.0.23.12)
  3672 # KNX/IP: search replies (the search leaves from it)
  5353 # mDNS: the host's shared queries leave from it, so the answers come back to it
  5541 # Matter: the controller's sessions and the devices' subscription reports
  5683 # CoIoT (Shelly's first generation): status multicast to 224.0.1.187
  6524 # DoorBird: event broadcasts
  9999 # NibeGW: the gateway sends the pump's registers here
  32101 # Motion Blinds: the gateway's multicast reports (238.0.0.18)
  35344 # DoorBird: event broadcasts
]
