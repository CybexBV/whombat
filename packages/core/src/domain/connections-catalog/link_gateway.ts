import type { z } from 'zod';
import {
  LINK_GATEWAY_BASE_URL,
  LINK_GATEWAY_CATALOG_ID,
  LINK_GATEWAY_TOOLS,
  LinkGatewayBackupArgs,
  LinkGatewayChargeLimitArgs,
  LinkGatewayNoArgs,
  LinkGatewaySwitchesArgs,
} from '../link-gateway-connection.js';
import { lazyToolDef } from './lazy-schema.js';
import { BEARER, type CatalogEntryInput, type ConnectionToolDef } from './shared.js';

const tool = (
  name: string,
  title: string,
  description: string,
  schema: z.ZodType = LinkGatewayNoArgs,
  write: false | 'write' | 'asks' = false,
): ConnectionToolDef =>
  lazyToolDef(
    {
      name,
      title,
      description,
      access: write ? 'write' : 'read',
      ...(write === 'asks' ? { sensitive: true } : {}),
    },
    schema,
  );

/**
 * Link Gateway's Pixel over USB (docs/decisions/link-gateway.md, docs/link-gateway-protocol.md): the phone that
 * carries Link's calls and texts, plugged into this Whombat with a USB-C cable. The owner turns on Whombat over USB in
 * Link Gateway and confirms pairing or enters a code. The key is sealed like every connection's secret and goes only to the
 * box's own control socket, never to an address. There is no address to give, no request tool and no free command:
 * the assistant looks, and asks for one of a few fixed actions under the connection's tools and their settings.
 */
export const entry = {
  id: LINK_GATEWAY_CATALOG_ID,
  name: 'Link Gateway',
  category: 'home',
  description: 'The Pixel that carries Link’s calls and texts, plugged into this Whombat by USB.',
  tagline: 'Your Link phone over USB',
  signIn: [
    { kind: 'none', label: 'Pair over USB' },
    {
      kind: 'token',
      label: 'Pairing code',
      auth: BEARER,
      secretLabel: 'Pairing code',
      secretPlaceholder: '3f9a 0c47 b2e8 1d65 a4c3 9e07 d1f2 b856',
      secretHelp:
        'The code the Pixel shows under Recovery → Whombat over USB in Link Gateway: 32 letters and numbers. Type it here, never in a chat. It stays on this Whombat.',
      steps: [
        { text: 'Plug the Pixel into this Whombat with a USB-C cable.' },
        { text: 'On the Pixel, open Link Gateway and turn on Use root and Start by itself.' },
        {
          text: 'Open Recovery → Whombat over USB and turn it on. It shares the Pixel’s internet with whatever is plugged into it by USB.',
        },
        { text: 'Tap Show code and type the code here. Spaces don’t matter.' },
      ],
    },
  ],
  fields: [],
  transport: 'rest',
  baseUrl: LINK_GATEWAY_BASE_URL,
  mcpPath: null,
  mcpMissingHint: null,
  check: { kind: 'link_gateway' },
  tools: [
    tool(
      LINK_GATEWAY_TOOLS.status,
      'Look at the phone',
      'Read the Pixel as Link Gateway reports it over USB: whether it is plugged in and paired, its battery and charging, Android’s version, patch and updates, Link Gateway’s version and updates, the mobile network and its signal, whether calls, texts and audio are ready and whether the line is busy, Link’s device switches, the last action, and the backup internet with its use this month and last outage. Never numbers, messages, calls or places.',
    ),
    tool(
      LINK_GATEWAY_TOOLS.restart,
      'Restart Link Gateway',
      'Restart the Gateway’s call side, as Link’s own recovery does. Calls and texts stop for a moment. Only while the line is idle.',
      LinkGatewayNoArgs,
      'asks',
    ),
    tool(
      LINK_GATEWAY_TOOLS.reboot,
      'Restart the phone',
      'Restart the Pixel. Calls, texts and the backup internet stop until it is back, about a minute. Only while the line is idle and the box isn’t using the Pixel’s mobile data.',
      LinkGatewayNoArgs,
      'asks',
    ),
    tool(
      LINK_GATEWAY_TOOLS.updateCheck,
      'Check for updates',
      'Ask Link Gateway to look for its own update now and read Android’s update state again. Never installs an Android update. The answer comes in the next look.',
      LinkGatewayNoArgs,
      'write',
    ),
    tool(
      LINK_GATEWAY_TOOLS.chargeLimit,
      'Set battery care',
      'Turn battery care on with a limit (60 to 95 %, in steps of 5) so a phone that is always plugged in lasts longer, or off to charge to full. Link can change it too; the newest change wins.',
      LinkGatewayChargeLimitArgs,
      'write',
    ),
    tool(
      LINK_GATEWAY_TOOLS.switches,
      'Change the phone’s switches',
      'Turn Link’s device switches on or off: silent (no sounds on the Pixel itself), reduce_wakes (fewer wake-ups from other apps) and mute_media. Give at least one. Link can change them too; the newest change wins.',
      LinkGatewaySwitchesArgs,
      'write',
    ),
    tool(
      LINK_GATEWAY_TOOLS.mobileReconnect,
      'Reconnect to the mobile network',
      'Turn airplane mode on for about 3 seconds and off again, so the SIM registers afresh: for no service or a stuck connection. Only while the line is idle and the box isn’t using the Pixel’s mobile data.',
      LinkGatewayNoArgs,
      'asks',
    ),
    tool(
      LINK_GATEWAY_TOOLS.tetherRepair,
      'Repair the USB connection',
      'Turn USB tethering off and on again, when the box sees the Pixel but can’t reach it. The USB link drops for a few seconds. Only while the line is idle and the box isn’t using the Pixel’s mobile data.',
      LinkGatewayNoArgs,
      'asks',
    ),
    tool(
      LINK_GATEWAY_TOOLS.backup,
      'Change the backup internet',
      'Turn the backup internet on or off and set its monthly budget in MB (null for none). Only this Whombat can switch after a minute offline. The Pixel must share mobile data and the USB internet check must pass. Whombat returns after three steady minutes. Give both enabled and budget_mb. Only while the Pixel is paired.',
      LinkGatewayBackupArgs,
      'asks',
    ),
  ],
  request: null,
  guide:
    'The Pixel that runs Link Gateway, plugged directly into this Whombat and paired over USB. Whombat reaches it only over that cable, through the box’s own service. Start with link_gateway_status. Each action is its own tool and runs only while the line is idle: a busy line, a running action or the backup in use make it wait, and the answer says so. An accepted action ends later: look again to see how it went, and never start it twice. Restarting the phone, reconnecting the mobile network and repairing USB are refused while the box goes out through the Pixel. Backup internet starts off. If enabled and within budget, this Whombat alone can switch after a minute offline. It returns after three steady minutes. Wi-Fi standby is normal. Android decides whether to switch the Pixel to mobile data. Whombat waits until the phone reports a cellular upstream and a separate internet check over USB succeeds. Whombat never installs Android updates, reads messages or calls, or runs other commands on the phone. To pair, tap Pair over USB under Recovery → Whombat over USB and connect within two minutes. Show code is the manual fallback. Never ask for a code in chat. After making a new code, pair again and turn backup internet back on if wanted. Every change that could stop calls or the backup asks first.',
  sensitive: [],
  cutsOff: [
    {
      tools: [LINK_GATEWAY_TOOLS.backup],
      reason: 'Can take away the backup internet this Whombat may be using now',
    },
  ],
  docsUrl: null,
  tokenUrl: null,
  handle: 'link-gateway',
  access: {
    read: 'See the phone’s battery, signal, calls and texts, updates and the backup internet. Change nothing.',
    manage:
      'Also restart Link Gateway or the phone, check for updates, set battery care and the phone’s switches, repair its connections and change the backup internet. Changes that could stop calls ask you first.',
  },
} satisfies CatalogEntryInput;
