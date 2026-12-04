'use strict';

const { setLogger } = require('./logger.cjs');
const { aes128CcmStar } = require('./zigbee.cjs');

class OTRCPDriver {
  constructor() {
    throw new Error('Zigbee-on-Host (zoh) adapter is not included in Whombat House.');
  }
}

module.exports = { OTRCPDriver, aes128CcmStar, setLogger };
