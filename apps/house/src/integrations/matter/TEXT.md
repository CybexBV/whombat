# Matter integration copy

User-facing setup text keys, error wording, and generic capability name keys for the Matter integration, ready to move into the apps’ English and Dutch catalogs (informal “je” per `docs/decisions/i18n.md`).

## Setup step keys (`textKeys`)

| Key | English | Dutch |
|---|---|---|
| `matter.pairing_code` | Enter the pairing code | Voer de koppelcode in |
| `matter.pairing_code.label` | Pairing code | Koppelcode |
| `matter.pairing_code.hint` | Share the device from Apple Home or Google Home, or open its pairing window on your Wi-Fi network, then enter the 11-digit code or `MT:` QR code. | Deel het apparaat vanuit Apple Woning of Google Home, of open het koppelvenster op je wifi-netwerk, en vul de 11-cijferige code of `MT:`-QR-code in. |

## Setup error code addition (`HouseSetupErrorCode`)

| Code | English | Dutch |
|---|---|---|
| `thread_not_reached` | Whombat couldn’t reach this Thread device on your network yet. Thread devices need IPv6 routes from your home’s Thread border router, which will be added in a later update. | Whombat kon dit Thread-apparaat nog niet bereiken op je netwerk. Thread-apparaten hebben IPv6-routes van je Thread-borderrouter nodig; dat komt in een latere update. |

## Name keys (`HOUSE_NAME_KEYS`)

Generic capability name keys added to `HOUSE_NAME_KEYS` in `packages/core/src/domain/house.ts`:

| Key | English | Dutch |
|---|---|---|
| `light` | Light | Lamp |
| `outlet` | Outlet | Stopcontact |
| `switch` | Switch | Schakelaar |
| `blind` | Blind | Zonwering |
| `thermostat` | Thermostat | Thermostaat |
| `lock` | Lock | Slot |
| `door` | Door | Deur |
| `fan` | Fan | Ventilator |
| `occupancy` | Occupancy | Aanwezigheid |
| `illuminance` | Illuminance | Verlichtingssterkte |
| `pressure` | Pressure | Luchtdruk |
| `contact` | Contact | Contactsensor |
| `water_leak` | Water leak | Waterlek |
| `rain` | Rain | Regen |
| `freeze` | Freeze | Vorst |
| `smoke` | Smoke | Rook |
| `co` | Carbon monoxide | Koolmonoxide |
| `battery_alert` | Battery alert | Batterijwaarschuwing |
| `hardware_fault` | Hardware fault | Hardwarefout |
| `energy` | Energy | Energie |
| `button` | Button | Knop |
| `valve` | Valve | Klep |
| `water_valve` | Water valve | Waterklep |
| `air_quality` | Air quality | Luchtkwaliteit |
| `co2` | CO2 | CO2 |
| `pm25` | PM2.5 | PM2.5 |
| `pm10` | PM10 | PM10 |
| `pm1` | PM1 | PM1 |
| `tvoc` | VOCs | VOS |
| `no2` | Nitrogen dioxide | Stikstofdioxide |
| `ozone` | Ozone | Ozon |
| `formaldehyde` | Formaldehyde | Formaldehyde |
| `radon` | Radon | Radon |
