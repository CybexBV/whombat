# Zigbee setup copy (`zigbee`)

English and Dutch (informal “je”) copy for every key in `ZIGBEE_TEXT_KEYS` (`setup.ts`) and for every generic
capability name key added to `HOUSE_NAME_KEYS` (`packages/core/src/domain/house.ts`). A later step moves these
entries into the web and phone apps’ `src/i18n/` catalogs.

## Setup steps

| Key | English | Dutch |
|---|---|---|
| `zigbee.coordinator_address` | Connect your Zigbee coordinator | Verbind je Zigbee-coördinator |
| `zigbee.coordinator_address.host` | Address | Adres |
| `zigbee.coordinator_address.host_hint` | IP address or hostname of your network Zigbee coordinator (for example 192.0.2.40). | IP-adres of hostnaam van je Zigbee-netwerkcoördinator (bijvoorbeeld 192.0.2.40). |
| `zigbee.coordinator_address.port` | Port | Poort |
| `zigbee.coordinator_address.port_hint` | TCP port of the coordinator’s serial bridge (6638, 20108, or 8888). | TCP-poort van de seriële brug van je coördinator (6638, 20108 of 8888). |
| `zigbee.choose_adapter` | Which chip does your Zigbee coordinator use? | Welke chip gebruikt je Zigbee-coördinator? |
| `zigbee.choose_adapter.adapter` | Coordinator chip | Coördinatorchip |
| `zigbee.choose_adapter.adapter.ember` | Silicon Labs EmberZNet (ZBDongle-E, SkyConnect, Connect ZBT-1/ZBT-2, SLZB-06M) | Silicon Labs EmberZNet (ZBDongle-E, SkyConnect, Connect ZBT-1/ZBT-2, SLZB-06M) |
| `zigbee.choose_adapter.adapter.zstack` | Texas Instruments Z-Stack (ZBDongle-P, SLZB-06/P7/P10, TubesZB, ZigStar) | Texas Instruments Z-Stack (ZBDongle-P, SLZB-06/P7/P10, TubesZB, ZigStar) |
| `zigbee.choose_adapter.adapter.deconz` | dresden elektronik deCONZ (ConBee II / III) | dresden elektronik deCONZ (ConBee II / III) |
| `zigbee.choose_setup_mode` | Move an existing Zigbee network or start a new one? | Een bestaand Zigbee-netwerk overzetten of nieuw beginnen? |
| `zigbee.choose_setup_mode.mode` | Setup mode | Instelwijze |
| `zigbee.choose_setup_mode.mode.backup` | Move an existing network (Home Assistant ZHA or Zigbee2MQTT back-up) | Bestaand netwerk overzetten (back-up uit Home Assistant ZHA of Zigbee2MQTT) |
| `zigbee.choose_setup_mode.mode.new` | Start a new Zigbee network | Nieuw Zigbee-netwerk starten |
| `zigbee.choose_setup_mode.include_database` | Also import Zigbee2MQTT database.db | Ook Zigbee2MQTT database.db importeren |
| `zigbee.choose_setup_mode.include_database_hint` | Turn this on when moving from Zigbee2MQTT so sleeping sensors work right away without waiting to wake up. | Zet dit aan als je overstapt van Zigbee2MQTT, zodat slaapsensoren meteen werken zonder te wachten tot ze wakker worden. |
| `zigbee.confirm_erase_network` | This stick already holds a Zigbee network | Op deze stick staat al een Zigbee-netwerk |
| `zigbee.confirm_erase_network.action` | What would you like to do? | Wat wil je doen? |
| `zigbee.confirm_erase_network.action_hint` | Starting a new network will erase the network on this stick and unpair its devices. | Een nieuw netwerk starten wist het netwerk op deze stick en ontkoppelt de apparaten. |
| `zigbee.confirm_erase_network.action.move_existing` | Move the existing network instead (import back-up) | In plaats daarvan het bestaande netwerk overzetten (back-up importeren) |
| `zigbee.confirm_erase_network.action.erase_and_start_new` | Erase the network on this stick and start a new one | Het netwerk op deze stick wissen en een nieuw netwerk starten |
| `zigbee.confirm_erase_unchecked` | Whombat couldn’t check whether this stick holds a Zigbee network | Whombat kon niet nagaan of er al een Zigbee-netwerk op deze stick staat |
| `zigbee.confirm_replace_network` | This stick holds a different Zigbee network than your back-up, or Whombat couldn’t check it | Op deze stick staat een ander Zigbee-netwerk dan in je back-up, of Whombat kon het niet nagaan |
| `zigbee.confirm_replace_network.action` | What would you like to do? | Wat wil je doen? |
| `zigbee.confirm_replace_network.action_hint` | Restoring your back-up erases the network on this stick and unpairs its devices. | Je back-up terugzetten wist het netwerk op deze stick en ontkoppelt de apparaten. |
| `zigbee.confirm_replace_network.action.replace_with_backup` | Erase the network on this stick and restore my back-up | Het netwerk op deze stick wissen en mijn back-up terugzetten |
| `zigbee.confirm_replace_network.action.stop` | Stop and leave the stick as it is | Stoppen en de stick laten zoals hij is |
| `zigbee.backup_file` | First stop Home Assistant ZHA or Zigbee2MQTT so it releases the stick, then upload your coordinator back-up JSON. | Stop eerst Home Assistant ZHA of Zigbee2MQTT zodat de stick vrijkomt, en upload daarna je coördinator-back-up (JSON). |
| `zigbee.database_file` | Upload your Zigbee2MQTT database.db file so Whombat knows your paired devices right away. | Upload je Zigbee2MQTT database.db-bestand zodat Whombat je gekoppelde apparaten meteen kent. |
| `zigbee.pairing_window` | Put your Zigbee device in pairing mode while Whombat listens for up to 3 minutes. | Zet je Zigbee-apparaat in koppelstand terwijl Whombat maximaal 3 minuten luistert. |
| `zigbee.update_firmware` | This stick’s firmware is too old for Whombat. Update it to EmberZNet 7.4 or newer, then try again. | De firmware van deze stick is te oud voor Whombat. Werk hem bij naar EmberZNet 7.4 of nieuwer en probeer het daarna opnieuw. |

## Name keys

Generic capability name keys appended to `HOUSE_NAME_KEYS` (`packages/core/src/domain/house.ts`):

| Key | English | Dutch |
|---|---|---|
| `light` | Light | Lamp |
| `switch` | Switch | Schakelaar |
| `outlet` | Plug | Stekker |
| `cover` | Cover | Zonwering |
| `thermostat` | Thermostat | Thermostaat |
| `lock` | Lock | Slot |
| `fan` | Fan | Ventilator |
| `valve` | Valve | Klep |
| `siren` | Siren | Sirene |
| `button` | Button | Knop |
| `garage_door` | Garage door | Garagedeur |
| `gate` | Gate | Poort |
| `energy` | Energy | Energie |
| `illuminance` | Illuminance | Lichtsterkte |
| `pressure` | Pressure | Luchtdruk |
| `contact` | Contact | Contact |
| `motion` | Motion | Beweging |
| `occupancy` | Occupancy | Aanwezigheid |
| `presence` | Presence | Aanwezigheid |
| `vibration` | Vibration | Trilling |
| `water_leak` | Water leak | Waterlek |
| `smoke` | Smoke | Rook |
| `co` | Carbon monoxide | Koolmonoxide |
| `gas` | Gas | Gas |
| `co2` | CO₂ | CO₂ |
| `pm25` | PM2.5 | Fijnstof (PM2.5) |
| `pm10` | PM10 | Fijnstof (PM10) |
| `pm1` | PM1 | Fijnstof (PM1) |
| `air_quality` | Air quality | Luchtkwaliteit |
| `voc` | VOC | VOS |
| `noise` | Noise | Geluid |
| `soil_moisture` | Soil moisture | Bodemvochtigheid |
| `rain` | Rain | Regen |
| `tamper` | Tamper | Sabotage |
| `battery_low` | Low battery | Batterij bijna leeg |
| `window_open` | Window open | Raam open |
| `safety` | Safety | Veiligheid |
| `link_quality` | Link quality | Signaalsterkte |
| `pairing_open` | Pairing open | Koppelen open |
