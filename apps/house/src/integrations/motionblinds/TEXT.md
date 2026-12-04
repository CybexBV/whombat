# Motion Blinds copy

## Setup steps

Catalog keys used by `apps/house/src/integrations/motionblinds/setup.ts` (`textKeys`), with English and informal-“je”
Dutch wording (`docs/decisions/i18n.md`).

| Key | English | Dutch |
|---|---|---|
| `motionblinds.enter_key` | Enter your Motion Blinds key | Vul je Motion Blinds-sleutel in |
| `motionblinds.connect` | Connect a Motion Blinds bridge | Koppel een Motion Blinds-bridge |
| `motionblinds.field.host` | Bridge address | Adres van de bridge |
| `motionblinds.field.host_hint` | The bridge’s IP address on your home network, such as 192.0.2.50. Give the bridge a fixed address (a DHCP reservation in your router) so it stays connected. | Het IP-adres van de bridge op je thuisnetwerk, zoals 192.0.2.50. Geef de bridge een vast adres (een DHCP-reservering in je router) zodat hij verbonden blijft. |
| `motionblinds.field.key` | 16-character key | Sleutel van 16 tekens |
| `motionblinds.field.key_hint` | Open the Motion app, go to Settings → About, and tap the About screen 5 times. Include the dashes. | Open de Motion-app, ga naar Instellingen → Over en tik 5 keer op het Over-scherm. Neem de streepjes mee. |
| `motionblinds.field.key_hint_discovered` | Open the Motion app, go to Settings → About, and tap the About screen 5 times. Include the dashes. Give the bridge a fixed address (a DHCP reservation in your router) so it stays connected. | Open de Motion-app, ga naar Instellingen → Over en tik 5 keer op het Over-scherm. Neem de streepjes mee. Geef de bridge een vast adres (een DHCP-reservering in je router) zodat hij verbonden blijft. |

## Name keys

Generic `HOUSE_NAME_KEYS` entries added to `packages/core/src/domain/house.ts` for Whombat-named cover and sensor
capabilities (plus existing `battery`):

| Key | English | Dutch |
|---|---|---|
| `cover` | Cover | Raambekleding |
| `blind` | Blind | Jaloezie |
| `shade` | Shade | Rolgordijn |
| `curtain` | Curtain | Gordijn |
| `shutter` | Shutter | Rolluik |
| `awning` | Awning | Zonnescherm |
| `gate` | Gate | Poort |
| `garage_door` | Garage door | Garagedeur |
| `top` | Top | Boven |
| `bottom` | Bottom | Onder |
| `top_battery` | Top battery | Bovenste batterij |
| `bottom_battery` | Bottom battery | Onderste batterij |
| `signal_strength` | Signal | Signaal |
