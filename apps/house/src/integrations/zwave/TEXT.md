# Z-Wave copy (`zwave.*` and name keys)

English and Dutch wording (informal “je”, plain everyday words) for every key in `ZWAVE_TEXT_KEYS` and every generic key added to `HOUSE_NAME_KEYS`.

## Setup steps (`ZWAVE_TEXT_KEYS`)

| Key | English | Dutch |
|---|---|---|
| `zwave.step.connect` | Connect your Z-Wave stick | Verbind je Z-Wave-stick |
| `zwave.step.mode` | Set up Z-Wave | Z-Wave instellen |
| `zwave.step.keys` | Enter your existing Z-Wave keys | Vul je bestaande Z-Wave-sleutels in |
| `zwave.field.target` | Z-Wave stick address | Adres van de Z-Wave-stick |
| `zwave.field.target_hint` | Enter host:port for a network Z-Wave bridge, for example 192.0.2.50:3333. | Vul host:poort in voor een Z-Wave-netwerkbridge, bijvoorbeeld 192.0.2.50:3333. |
| `zwave.field.mode` | How do you want to set this stick up? | Hoe wil je deze stick instellen? |
| `zwave.field.mode.migrate_ha` | Move from Home Assistant without pairing devices again | Overstappen van Home Assistant zonder apparaten opnieuw te koppelen |
| `zwave.field.mode.new_network` | Start a new Z-Wave network | Een nieuw Z-Wave-netwerk starten |
| `zwave.field.s0_legacy_key` | S0 Legacy Key | S0 Legacy-sleutel |
| `zwave.field.s2_unauthenticated_key` | S2 Unauthenticated Key | S2 Unauthenticated-sleutel |
| `zwave.field.s2_authenticated_key` | S2 Authenticated Key | S2 Authenticated-sleutel |
| `zwave.field.s2_access_control_key` | S2 Access Control Key | S2 Access Control-sleutel |
| `zwave.field.lr_s2_authenticated_key` | S2 Authenticated Long Range Key | S2 Authenticated Long Range-sleutel |
| `zwave.field.lr_s2_access_control_key` | S2 Access Control Long Range Key | S2 Access Control Long Range-sleutel |
| `zwave.field.key_hint` | 32 hex characters from your Home Assistant Z-Wave JS or Z-Wave JS UI settings. | 32 hex-tekens uit je Z-Wave JS- of Z-Wave JS UI-instellingen in Home Assistant. |
| `zwave.step.device_action` | Add or remove a Z-Wave device | Een Z-Wave-apparaat toevoegen of verwijderen |
| `zwave.field.device_action` | What do you want to do? | Wat wil je doen? |
| `zwave.field.device_action.include` | Add a Z-Wave device | Een Z-Wave-apparaat toevoegen |
| `zwave.field.device_action.exclude` | Remove a Z-Wave device | Een Z-Wave-apparaat verwijderen |
| `zwave.step.include_window` | Put your Z-Wave device into pairing mode | Zet je Z-Wave-apparaat in koppelstand |
| `zwave.step.exclude_window` | Put the Z-Wave device into removal mode | Zet het Z-Wave-apparaat in verwijderstand |
| `zwave.step.s2_classes` | Choose S2 security classes. If you choose none, the device joins without security. | Kies de S2-beveiligingsklassen. Kies je er geen, dan wordt het apparaat zonder beveiliging gekoppeld. |
| `zwave.step.s2_pin` | Enter the 5-digit PIN from the device | Vul de 5-cijferige pincode van het apparaat in |
| `zwave.step.device_reset` | The device was reset and can be added now. | Het apparaat is gereset. Je kunt het nu toevoegen. |
| `zwave.step.joined_without_security` | The device joined without security. Remove it, then add it again. | Het apparaat is zonder beveiliging gekoppeld. Verwijder het en voeg het daarna opnieuw toe. |
| `zwave.step.confirm_new_network` | This stick already has devices. With new keys they stay in the list, but the secure ones, such as locks, stop answering. Move the network instead? | Op deze stick staan al apparaten. Met nieuwe sleutels blijven ze in de lijst staan, maar de beveiligde, zoals sloten, reageren niet meer. Wil je het netwerk liever overzetten? |
| `zwave.field.confirm_new_network` | What do you want to do? | Wat wil je doen? |
| `zwave.field.confirm_new_network.move` | Move the network from Home Assistant | Het netwerk overzetten van Home Assistant |
| `zwave.field.confirm_new_network.new_network` | Start a new network anyway | Toch een nieuw netwerk starten |

## Name keys (`HOUSE_NAME_KEYS`)

| Key | English | Dutch |
|---|---|---|
| `illuminance` | Illuminance | Lichtsterkte |
| `energy` | Energy | Energie |
| `contact` | Contact | Contact |
| `motion` | Motion | Beweging |
| `relay` | Relay | Relais |
| `button` | Button | Knop |
| `light` | Light | Lamp |
| `outlet` | Plug | Stekker |
| `fan` | Fan | Ventilator |
| `valve` | Valve | Klep |
| `cover` | Cover | Zonwering |
| `thermostat` | Thermostat | Thermostaat |
| `lock` | Lock | Slot |
| `door` | Door | Deur |
| `garage_door` | Garage door | Garagedeur |
| `water_leak` | Water leak | Waterlek |
| `smoke` | Smoke | Rook |
| `co` | Carbon monoxide | Koolmonoxide |
| `co2` | CO₂ | CO₂ |
| `pm25` | PM2.5 | Fijnstof PM2,5 |
| `pressure` | Pressure | Luchtdruk |
| `gas` | Gas | Gas |
| `water` | Water | Water |
| `heat` | Heat | Hitte |
| `cold` | Freeze | Vorst |
| `tamper` | Tamper | Sabotage |
| `vibration` | Vibration | Trilling |
| `safety` | Safety | Veiligheid |
| `problem` | Problem | Probleem |
| `low_battery` | Low battery | Batterij bijna leeg |
| `pairing_open` | Pairing open | Koppelen open |
| `gate` | Gate | Poort |
