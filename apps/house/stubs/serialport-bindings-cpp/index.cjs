'use strict';

// Whombat House reaches a serial stick only through the house service's serial bridge (a loopback TCP port), never
// through a native serial binding. zigbee-herdsman still imports this package at start, so this stand-in keeps the
// prebuilt native addon of the real one out of the install and out of the process; opening or listing serial ports
// through it fails plainly.
const NO_NATIVE_SERIAL =
  'Whombat House opens serial devices only through its serial bridge, not a native binding.';

const NoNativeSerialBinding = {
  async list() {
    throw new Error(NO_NATIVE_SERIAL);
  },
  async open() {
    throw new Error(NO_NATIVE_SERIAL);
  },
};

function autoDetect() {
  return NoNativeSerialBinding;
}

module.exports = { autoDetect };
