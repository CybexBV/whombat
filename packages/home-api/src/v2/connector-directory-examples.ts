/** A second bridge found downstairs. Start is a preview, with no contact with the pairing endpoint. */
const bridge = {
  bridgeId: '001788fffe123456',
  address: '192.168.20.50',
  name: 'Hue downstairs',
};
export const CONNECTOR_DIRECTORY_EXAMPLES = {
  'connectors.directory': {
    input: {},
    output: {
      families: [
        {
          id: 'c-philips-hue',
          maker: 'hue',
          title: 'Philips Hue',
          brand: 'philips-hue',
          origin: 'built_in',
          installed: true,
          local: true,
          protocols: ['CLIP v2'],
          aliases: ['Phillips Hue'],
          models: [{ model: 'BSB002', evidence: 'simulated' }],
          reads: [
            'on',
            'brightness',
            'color-temp',
            'color',
            'motion',
            'temperature',
            'light-level',
            'open',
            'button',
            'battery',
          ],
          controls: ['power_on', 'brightness', 'color_temp', 'colour'],
          setup: ['connectors.guide'],
          requires: ['hue_bridge', 'link_button'],
          limits: ['bridge_v2', 'eight_bridges', 'no_bluetooth'],
        },
      ],
      connections: [
        {
          id: 'hue:001788fffe654321',
          family: 'c-philips-hue',
          name: 'Hue upstairs',
          address: '192.168.20.51',
          bridgeId: '001788fffe654321',
          readiness: 'ready',
          state: 'degraded',
          problem: 'unreachable',
          lastAt: '2026-12-20T08:30:00+01:00',
          devices: 1,
          deviceIds: ['bedside-light'],
        },
      ],
      pending: [],
      next: null,
    },
  },
  'connectors.guide': {
    input: { action: 'start', family: 'c-philips-hue', target: { discovery: 'hue:001788fffe123456' } },
    output: {
      state: 'step',
      family: 'c-philips-hue',
      setup: 'cs_rM1sj8PwFPyhHDrr',
      revision: 1,
      target: bridge,
      expires: '2026-12-20T09:15:00+01:00',
      step: {
        kind: 'confirm',
        text: 'Pairing saves this bridge and its devices so Home can read them and control its lights.',
      },
      index: 1,
      of: 3,
      until: null,
    },
  },
} as const;
