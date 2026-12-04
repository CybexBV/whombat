# The house service's fixed ports, in one place (nix/modules/house.nix opens and reserves them).
#
# udp: the UDP ports its integrations listen on (their `network.udpListen`, and 5353 when one browses mDNS), opened to
# the home network. The package's build reads what every compiled integration declares and refuses a bundle whose
# integrations listen on a port missing here, or whose list names a port none of them listens on: an integration with
# a new port changes this file, and with it the image, in the same commit. A reply to a multicast or broadcast request
# comes back as a new packet to the port the request left from, so every such request leaves from a port here or from
# the listener block, never from an ephemeral one.
#
# listener: callbacks and event pushes from devices on the home network (TCP and UDP); SSDP searches leave from its
# first port, and the integrations get the others.
#
# bridge: the serial bridges, each serving a USB stick to the house service alone on 127.0.0.1; never opened to the
# network, and no other uid on the box reaches them.
{
  udp = [
    3671
    3672
    5353
    5541
    5683
    9999
    10000
    32101
  ];
  listener = {
    from = 21000;
    to = 21049;
  };
  bridge = {
    from = 21100;
    to = 21131;
  };
}
