/**
 * The native integrations' setup words: step, field, option and hint keys exactly as the integrations send them
 * (`hue.press_link`, `knx.interface.mode.routing`), English beside Dutch, moved from each integration's `TEXT.md` in
 * `apps/house`. Flat on purpose: a key such as `knx.interface` is a step and also the start of its fields' keys.
 * `house.repair_confirm` is the house service's own step for setting a hub up again.
 */
import type { MessageCatalog } from '@whombat/core/i18n';

const WORDS: Readonly<Record<string, readonly [en: string, nl: string]>> = {
  'house.repair_confirm': [
    '{title} is already set up. Set it up again with what you just entered? Its devices, rooms and automations stay as they are.',
    '{title} is al ingesteld. Wil je het opnieuw instellen met wat je net invulde? De apparaten, kamers en automatiseringen blijven zoals ze zijn.',
  ],
  'hue.enter_host': ['Enter your Hue Bridge address', 'Vul het adres van je Hue Bridge in'],
  'hue.host': ['Bridge address', 'Adres van de bridge'],
  'hue.host_hint': [
    'Its IP address on your home network, such as 192.0.2.10. Round first-generation bridges are not supported.',
    'Het IP-adres in je thuisnetwerk, bijvoorbeeld 192.0.2.10. Ronde bridges van de eerste generatie worden niet ondersteund.',
  ],
  'hue.press_link': [
    'Press the round link button on your Hue Bridge, then continue.',
    'Druk op de ronde knop bovenop je Hue Bridge en ga verder.',
  ],
  'hue.update_bridge': [
    'Update your Hue Bridge software in the Philips Hue app, then try again.',
    'Werk de software van je Hue Bridge bij in de Philips Hue-app en probeer het opnieuw.',
  ],
  'shelly.auth': ['Enter this Shelly’s password', 'Vul het wachtwoord van deze Shelly in'],
  'shelly.connect': ['Connect a Shelly device', 'Koppel een Shelly-apparaat'],
  'shelly.host': ['Address', 'Adres'],
  'shelly.host_hint': [
    'IP address or local hostname on your home network, such as 192.0.2.20',
    'IP-adres of lokale naam op je thuisnetwerk, zoals 192.0.2.20',
  ],
  'shelly.outbound_ws_takeover': [
    'Another system (shown below) currently receives this sensor’s reports. Moving it to Whombat takes those reports away from that system. Choose it below to move it.',
    'Een ander systeem (hieronder getoond) ontvangt nu de meldingen van deze sensor. Als je hem naar Whombat verplaatst, krijgt dat systeem ze niet meer. Kies hem hieronder om hem te verplaatsen.',
  ],
  'shelly.outbound_ws_wake': [
    'This sensor went back to sleep before Whombat could update it. Press its button to wake it up, then choose it below to try again.',
    'Deze sensor ging weer slapen voordat Whombat hem kon bijwerken. Druk op de knop om hem wakker te maken en kies hem hieronder opnieuw.',
  ],
  'shelly.password': ['Password', 'Wachtwoord'],
  'shelly.password_hint': [
    'The local password you set in the Shelly app or web page',
    'Het lokale wachtwoord dat je in de Shelly-app of webpagina hebt ingesteld',
  ],
  'shelly.username': ['Username', 'Gebruikersnaam'],
  'homewizard.enable_local_api': [
    'Turn on “Local API” for this device in the HomeWizard Energy app (Settings → Meters), then try again.',
    'Zet “Lokale API” voor dit apparaat aan in de HomeWizard Energy-app (Instellingen → Meters) en probeer het opnieuw.',
  ],
  'homewizard.enter_host': [
    'Enter the address of your HomeWizard device on your home network.',
    'Vul het adres van je HomeWizard-apparaat in je thuisnetwerk in.',
  ],
  'homewizard.host_hint': [
    'An IP address such as 192.0.2.10 or a local name.',
    'Een IP-adres zoals 192.0.2.10 of een lokale naam.',
  ],
  'homewizard.host_label': ['Device address', 'Adres van het apparaat'],
  'homewizard.press_button': [
    'Press the button on your HomeWizard device once, then continue within 30 seconds.',
    'Druk eenmaal op de knop van je HomeWizard-apparaat en ga binnen 30 seconden verder.',
  ],
  'homewizard.press_button_kwh': [
    'Hold the Wi-Fi button on your HomeWizard kWh Meter for 1 to 3 seconds, then continue within 30 seconds.',
    'Houd de Wi-Fi-knop op je HomeWizard kWh-meter 1 tot 3 seconden ingedrukt en ga binnen 30 seconden verder.',
  ],
  'esphome.connect': ['Connect an ESPHome device', 'Verbind een ESPHome-apparaat'],
  'esphome.connect.encryption_key': ['Encryption key', 'Versleutelingssleutel'],
  'esphome.connect.encryption_key_hint': [
    'Leave empty if this device has no encryption key or to check automatically',
    'Laat leeg als dit apparaat geen sleutel heeft of om dit automatisch te controleren',
  ],
  'esphome.connect.host': ['Address', 'Adres'],
  'esphome.connect.host_hint': [
    'IP address or local hostname (for example 192.0.2.50 or hallway.local)',
    'IP-adres of lokale hostnaam (bijvoorbeeld 192.0.2.50 of hal.local)',
  ],
  'esphome.encryption_key': [
    'Enter the device’s encryption key',
    'Vul de versleutelingssleutel van het apparaat in',
  ],
  'esphome.encryption_key.key': ['Encryption key', 'Versleutelingssleutel'],
  'esphome.encryption_key.key_hint': [
    'The 32-byte base64 key from the device’s api: encryption: key: setting',
    'De base64-sleutel van 32 bytes uit de instelling api: encryption: key: van het apparaat',
  ],
  'esphome.needs_own_key': [
    'This device has no key of its own yet. Give it one in ESPHome or Home Assistant, then enter it here.',
    'Dit apparaat heeft nog geen eigen sleutel. Geef het er een in ESPHome of Home Assistant en vul die daarna hier in.',
  ],
  'esphome.password': ['Enter the device’s API password', 'Vul het API-wachtwoord van het apparaat in'],
  'esphome.password.password': ['API password', 'API-wachtwoord'],
  'esphome.password.password_hint': [
    'Used only by older ESPHome firmware with api: password:',
    'Alleen voor oudere ESPHome-firmware met api: password:',
  ],
  'knx.choose_at_least_one_hint': [
    'Choose at least one KNX device to continue.',
    'Kies minstens één KNX-apparaat om door te gaan.',
  ],
  'knx.choose_devices': [
    'Choose the KNX devices to add to your house',
    'Kies welke KNX-apparaten je aan je huis wilt toevoegen',
  ],
  'knx.import_file': [
    'Import your ETS group addresses (XML or CSV) or an unencrypted .knxproj file',
    'Importeer je ETS-groepsadressen (XML of CSV) of een onversleuteld .knxproj-bestand',
  ],
  'knx.import_file_invalid_hint': [
    'Whombat couldn’t read any supported KNX group addresses from this file. Check that it’s an ETS group address export (XML or CSV) or an unencrypted .knxproj file.',
    'Whombat kon geen ondersteunde KNX-groepsadressen uit dit bestand lezen. Controleer of het een ETS-groepsadressexport (XML of CSV) of een onversleuteld .knxproj-bestand is.',
  ],
  'knx.interface': ['Connect to your KNX/IP interface', 'Verbind met je KNX/IP-interface'],
  'knx.interface.client_address': ['Whombat bus address', 'Busadres van Whombat'],
  'knx.interface.client_address_hint': [
    'Only for multicast routing. Pick an unused KNX address (for example 15.15.250), not the router’s own.',
    'Alleen voor multicast routing. Kies een vrij KNX-adres (bijvoorbeeld 15.15.250), niet dat van de router zelf.',
  ],
  'knx.interface.host': ['Interface address', 'Adres van de interface'],
  'knx.interface.host_hint': [
    'IP address on your home network. Leave empty for multicast routing.',
    'IP-adres op je thuisnetwerk. Laat leeg voor multicast routing.',
  ],
  'knx.interface.mode': ['Connection type', 'Type verbinding'],
  'knx.interface.mode.routing': ['Multicast routing', 'Multicast routing'],
  'knx.interface.mode.tunnel_tcp': ['Tunnelling (TCP)', 'Tunnelling (TCP)'],
  'knx.interface.mode.tunnel_udp': ['Tunnelling (UDP)', 'Tunnelling (UDP)'],
  'knx.invalid_client_address_hint': [
    'Enter a valid KNX address like 15.15.250 that is different from your router’s own address.',
    'Vul een geldig KNX-adres in zoals 15.15.250, anders dan het eigen adres van je router.',
  ],
  'knx.no_tunnel_slots_hint': [
    'All tunnel connections on this KNX/IP interface are in use. Free a slot on another device or switch to multicast routing if your router supports it.',
    'Alle tunnelverbindingen op deze KNX/IP-interface zijn bezet. Maak een plek vrij op een ander apparaat of kies multicast routing als je router dat ondersteunt.',
  ],
  'knx.protected_project_hint': [
    'This .knxproj file is password-protected. Export your group addresses as XML or CSV from ETS instead, then upload that file here.',
    'Dit .knxproj-bestand is beveiligd met een wachtwoord. Exporteer je groepsadressen in ETS als XML of CSV en upload dat bestand hier.',
  ],
  'knx.secure_only_hint': [
    'This interface requires KNX IP Secure, which Whombat doesn’t support yet. Enable plain tunnelling or routing on the interface, or use another interface.',
    'Deze interface vereist KNX IP Secure en dat ondersteunt Whombat nog niet. Zet gewone tunnelling of routing aan op de interface, of gebruik een andere interface.',
  ],
  'knx.unsupported_port_hint': [
    'Whombat only connects on standard KNX port 3671 and multicast address 224.0.23.12.',
    'Whombat verbindt alleen via standaard KNX-poort 3671 en multicast-adres 224.0.23.12.',
  ],
  'nibe.choose_registers': [
    'Choose which readings and owner settings to bring in.',
    'Kies welke metingen en instellingen je wilt toevoegen.',
  ],
  'nibe.connection': ['Connect your Nibe heat pump', 'Verbind je Nibe-warmtepomp'],
  'nibe.connection.host': ['Address', 'Adres'],
  'nibe.connection.host_hint': [
    'Local IP address or hostname of the heat pump or NibeGW gateway.',
    'Lokaal IP-adres of hostnaam van de warmtepomp of NibeGW-gateway.',
  ],
  'nibe.connection.name': ['Name (optional)', 'Naam (optioneel)'],
  'nibe.connection.transport': ['Connection type', 'Type verbinding'],
  'nibe.connection.transport.modbus_tcp': [
    'Modbus TCP (S-series / SMO S40)',
    'Modbus TCP (S-serie / SMO S40)',
  ],
  'nibe.connection.transport.nibegw': ['NibeGW (F-series over UDP)', 'NibeGW (F-serie via UDP)'],
  'nibe.connection.transport_hint': [
    'Choose NibeGW for F-series pumps (UDP 9999/10000) or Modbus TCP for S-series pumps and SMO S40 (port 502).',
    'Kies NibeGW voor F-serie warmtepompen (UDP 9999/10000) of Modbus TCP voor S-serie en SMO S40 (poort 502).',
  ],
  'nibe.connection.unit_id': ['Modbus unit ID (optional)', 'Modbus unit-ID (optioneel)'],
  'nibe.connection.unit_id_hint': [
    'Only for Modbus TCP: defaults to 1.',
    'Alleen voor Modbus TCP: standaard 1.',
  ],
  'nibe.point_gateway': [
    'Point your NibeGW gateway at this Whombat box and allow reads from it, then continue',
    'Richt je NibeGW-gateway op deze Whombat, sta leesverzoeken ervan toe en ga verder',
  ],
  'nibe.point_gateway.box_address': ['Whombat’s address', 'Adres van Whombat'],
  'nibe.point_gateway.box_address_hint': [
    'Set this IP address as both the UDP target and an allowed source (udp.source in ESPHome NibeGW) on your gateway.',
    'Stel dit IP-adres in als zowel het UDP-doel als een toegestane bron (udp.source in ESPHome NibeGW) op je gateway.',
  ],
  'nibe.point_gateway.listen_port': ['UDP target port', 'UDP-doelpoort'],
  'nibe.point_gateway.listen_port_hint': [
    'Set target port 9999, read port 9999 and write port 10000 in NibeGW.',
    'Stel doelpoort 9999, leespoort 9999 en schrijfpoort 10000 in op NibeGW.',
  ],
  'nibe.point_gateway.relay_host': [
    'Also forward readings to Home Assistant (optional)',
    'Metingen ook doorsturen naar Home Assistant (optioneel)',
  ],
  'nibe.point_gateway.relay_host_hint': [
    'Home Assistant’s IPv4 address to run side by side. Change the Nibe integration’s gateway address in Home Assistant to this Whombat box’s address, and leave only Whombat in NibeGW’s allowed sources. Forwarded traffic is read-only for Home Assistant; Whombat alone writes.',
    'IPv4-adres van Home Assistant om samen te draaien. Zet het gateway-adres van de Nibe-integratie in Home Assistant op het adres van deze Whombat, en laat alleen Whombat bij de toegestane bronnen van NibeGW staan. Doorgestuurd verkeer is alleen-lezen voor Home Assistant; alleen Whombat schrijft.',
  ],
  'nibe.point_gateway.relay_port': [
    'Home Assistant UDP port (optional)',
    'UDP-poort van Home Assistant (optioneel)',
  ],
  'nibe.point_gateway.relay_port_hint': [
    'Defaults to 9999. Used only when a Home Assistant address is set above.',
    'Standaard 9999. Alleen gebruikt als hierboven een adres van Home Assistant is ingevuld.',
  ],
  'nibe.point_gateway_unanswered': [
    'Whombat heard frames from NibeGW, but read requests were not answered. Set Whombat’s address as both the gateway’s UDP target and an allowed source (udp.source in ESPHome NibeGW), then try again.',
    'Whombat ontving berichten van NibeGW, maar leesverzoeken kregen geen antwoord. Stel het adres van Whombat in als zowel het UDP-doel als een toegestane bron (udp.source in ESPHome NibeGW) en probeer opnieuw.',
  ],
  'nibe.register_export': [
    'Import your heat pump’s register export (from Nibe ModbusManager for F-series or menu 7.5.9 on an S-series pump).',
    'Importeer het registerbestand van je warmtepomp (uit Nibe ModbusManager voor F-serie of menu 7.5.9 op een S-serie pomp).',
  ],
  'sonos.confirm_speakers': ['Confirm your Sonos speakers', 'Bevestig je Sonos-speakers'],
  'sonos.connect': ['Connect to Sonos', 'Verbind met Sonos'],
  'sonos.field.host': ['Speaker address', 'Adres van een speaker'],
  'sonos.field.host_hint': [
    'Enter the local IP address of any Sonos speaker in your home. Whombat will find the rest of the household.',
    'Vul het lokale IP-adres in van een Sonos-speaker in huis. Whombat vindt de rest vanzelf.',
  ],
  'motionblinds.connect': ['Connect a Motion Blinds bridge', 'Koppel een Motion Blinds-bridge'],
  'motionblinds.enter_key': ['Enter your Motion Blinds key', 'Vul je Motion Blinds-sleutel in'],
  'motionblinds.field.host': ['Bridge address', 'Adres van de bridge'],
  'motionblinds.field.host_hint': [
    'The bridge’s IP address on your home network, such as 192.0.2.50. Give the bridge a fixed address (a DHCP reservation in your router) so it stays connected.',
    'Het IP-adres van de bridge op je thuisnetwerk, zoals 192.0.2.50. Geef de bridge een vast adres (een DHCP-reservering in je router) zodat hij verbonden blijft.',
  ],
  'motionblinds.field.key': ['16-character key', 'Sleutel van 16 tekens'],
  'motionblinds.field.key_hint': [
    'Open the Motion app, go to Settings → About, and tap the About screen 5 times. Include the dashes.',
    'Open de Motion-app, ga naar Instellingen → Over en tik 5 keer op het Over-scherm. Neem de streepjes mee.',
  ],
  'motionblinds.field.key_hint_discovered': [
    'Open the Motion app, go to Settings → About, and tap the About screen 5 times. Include the dashes. Give the bridge a fixed address (a DHCP reservation in your router) so it stays connected.',
    'Open de Motion-app, ga naar Instellingen → Over en tik 5 keer op het Over-scherm. Neem de streepjes mee. Geef de bridge een vast adres (een DHCP-reservering in je router) zodat hij verbonden blijft.',
  ],
  'doorbird.credentials': [
    'Connect your DoorBird door station. Create a dedicated user in the DoorBird app with API-Operator, Watch always, Motion, and the door relays it should open.',
    'Koppel je DoorBird-deurstation. Maak in de DoorBird-app een eigen gebruiker aan met API-Operator, Altijd kijken, Beweging en de deurrelais die geopend mogen worden.',
  ],
  'doorbird.host': ['Address', 'Adres'],
  'doorbird.host_hint': [
    'Local HTTP IP address or hostname of the DoorBird station.',
    'Lokaal HTTP IP-adres of hostnaam van het DoorBird-station.',
  ],
  'doorbird.password': ['Password', 'Wachtwoord'],
  'doorbird.password_hint': [
    'The password for that DoorBird user.',
    'Het wachtwoord van die DoorBird-gebruiker.',
  ],
  'doorbird.username': ['DoorBird user', 'DoorBird-gebruiker'],
  'doorbird.username_hint': [
    'The user name from the DoorBird app (for example abcdef0001).',
    'De gebruikersnaam uit de DoorBird-app (bijvoorbeeld abcdef0001).',
  ],
  'matter.pairing_code': ['Enter the pairing code', 'Voer de koppelcode in'],
  'matter.pairing_code.hint': [
    'Share the device from Apple Home or Google Home, or open its pairing window on your Wi-Fi network, then enter the 11-digit code or MT: QR code.',
    'Deel het apparaat vanuit Apple Woning of Google Home, of open het koppelvenster op je wifi-netwerk, en vul de 11-cijferige code of MT:-QR-code in.',
  ],
  'matter.pairing_code.label': ['Pairing code', 'Koppelcode'],
  'zigbee.backup_file': [
    'First stop Home Assistant ZHA or Zigbee2MQTT so it releases the stick, then upload your coordinator back-up JSON.',
    'Stop eerst Home Assistant ZHA of Zigbee2MQTT zodat de stick vrijkomt, en upload daarna je coördinator-back-up (JSON).',
  ],
  'zigbee.choose_adapter': [
    'Which chip does your Zigbee coordinator use?',
    'Welke chip gebruikt je Zigbee-coördinator?',
  ],
  'zigbee.choose_adapter.adapter': ['Coordinator chip', 'Coördinatorchip'],
  'zigbee.choose_adapter.adapter.deconz': [
    'dresden elektronik deCONZ (ConBee II / III)',
    'dresden elektronik deCONZ (ConBee II / III)',
  ],
  'zigbee.choose_adapter.adapter.ember': [
    'Silicon Labs EmberZNet (ZBDongle-E, SkyConnect, Connect ZBT-1/ZBT-2, SLZB-06M)',
    'Silicon Labs EmberZNet (ZBDongle-E, SkyConnect, Connect ZBT-1/ZBT-2, SLZB-06M)',
  ],
  'zigbee.choose_adapter.adapter.zstack': [
    'Texas Instruments Z-Stack (ZBDongle-P, SLZB-06/P7/P10, TubesZB, ZigStar)',
    'Texas Instruments Z-Stack (ZBDongle-P, SLZB-06/P7/P10, TubesZB, ZigStar)',
  ],
  'zigbee.choose_setup_mode': [
    'Move an existing Zigbee network or start a new one?',
    'Een bestaand Zigbee-netwerk overzetten of nieuw beginnen?',
  ],
  'zigbee.choose_setup_mode.include_database': [
    'Also import Zigbee2MQTT database.db',
    'Ook Zigbee2MQTT database.db importeren',
  ],
  'zigbee.choose_setup_mode.include_database_hint': [
    'Turn this on when moving from Zigbee2MQTT so sleeping sensors work right away without waiting to wake up.',
    'Zet dit aan als je overstapt van Zigbee2MQTT, zodat slaapsensoren meteen werken zonder te wachten tot ze wakker worden.',
  ],
  'zigbee.choose_setup_mode.mode': ['Setup mode', 'Instelwijze'],
  'zigbee.choose_setup_mode.mode.backup': [
    'Move an existing network (Home Assistant ZHA or Zigbee2MQTT back-up)',
    'Bestaand netwerk overzetten (back-up uit Home Assistant ZHA of Zigbee2MQTT)',
  ],
  'zigbee.choose_setup_mode.mode.new': ['Start a new Zigbee network', 'Nieuw Zigbee-netwerk starten'],
  'zigbee.confirm_erase_network': [
    'This stick already holds a Zigbee network',
    'Op deze stick staat al een Zigbee-netwerk',
  ],
  'zigbee.confirm_erase_network.action': ['What would you like to do?', 'Wat wil je doen?'],
  'zigbee.confirm_erase_network.action.erase_and_start_new': [
    'Erase the network on this stick and start a new one',
    'Het netwerk op deze stick wissen en een nieuw netwerk starten',
  ],
  'zigbee.confirm_erase_network.action.move_existing': [
    'Move the existing network instead (import back-up)',
    'In plaats daarvan het bestaande netwerk overzetten (back-up importeren)',
  ],
  'zigbee.confirm_erase_network.action_hint': [
    'Starting a new network will erase the network on this stick and unpair its devices.',
    'Een nieuw netwerk starten wist het netwerk op deze stick en ontkoppelt de apparaten.',
  ],
  'zigbee.confirm_erase_unchecked': [
    'Whombat couldn’t check whether this stick holds a Zigbee network',
    'Whombat kon niet nagaan of er al een Zigbee-netwerk op deze stick staat',
  ],
  'zigbee.confirm_replace_network': [
    'This stick holds a different Zigbee network than your back-up, or Whombat couldn’t check it',
    'Op deze stick staat een ander Zigbee-netwerk dan in je back-up, of Whombat kon het niet nagaan',
  ],
  'zigbee.confirm_replace_network.action': ['What would you like to do?', 'Wat wil je doen?'],
  'zigbee.confirm_replace_network.action.replace_with_backup': [
    'Erase the network on this stick and restore my back-up',
    'Het netwerk op deze stick wissen en mijn back-up terugzetten',
  ],
  'zigbee.confirm_replace_network.action.stop': [
    'Stop and leave the stick as it is',
    'Stoppen en de stick laten zoals hij is',
  ],
  'zigbee.confirm_replace_network.action_hint': [
    'Restoring your back-up erases the network on this stick and unpairs its devices.',
    'Je back-up terugzetten wist het netwerk op deze stick en ontkoppelt de apparaten.',
  ],
  'zigbee.coordinator_address': ['Connect your Zigbee coordinator', 'Verbind je Zigbee-coördinator'],
  'zigbee.coordinator_address.host': ['Address', 'Adres'],
  'zigbee.coordinator_address.host_hint': [
    'IP address or hostname of your network Zigbee coordinator (for example 192.0.2.40).',
    'IP-adres of hostnaam van je Zigbee-netwerkcoördinator (bijvoorbeeld 192.0.2.40).',
  ],
  'zigbee.coordinator_address.port': ['Port', 'Poort'],
  'zigbee.coordinator_address.port_hint': [
    'TCP port of the coordinator’s serial bridge (6638, 20108, or 8888).',
    'TCP-poort van de seriële brug van je coördinator (6638, 20108 of 8888).',
  ],
  'zigbee.database_file': [
    'Upload your Zigbee2MQTT database.db file so Whombat knows your paired devices right away.',
    'Upload je Zigbee2MQTT database.db-bestand zodat Whombat je gekoppelde apparaten meteen kent.',
  ],
  'zigbee.pairing_window': [
    'Put your Zigbee device in pairing mode while Whombat listens for up to 3 minutes.',
    'Zet je Zigbee-apparaat in koppelstand terwijl Whombat maximaal 3 minuten luistert.',
  ],
  'zigbee.update_firmware': [
    'This stick’s firmware is too old for Whombat. Update it to EmberZNet 7.4 or newer, then try again.',
    'De firmware van deze stick is te oud voor Whombat. Werk hem bij naar EmberZNet 7.4 of nieuwer en probeer het daarna opnieuw.',
  ],
  'zwave.field.confirm_new_network': ['What do you want to do?', 'Wat wil je doen?'],
  'zwave.field.confirm_new_network.move': [
    'Move the network from Home Assistant',
    'Het netwerk overzetten van Home Assistant',
  ],
  'zwave.field.confirm_new_network.new_network': [
    'Start a new network anyway',
    'Toch een nieuw netwerk starten',
  ],
  'zwave.field.device_action': ['What do you want to do?', 'Wat wil je doen?'],
  'zwave.field.device_action.exclude': ['Remove a Z-Wave device', 'Een Z-Wave-apparaat verwijderen'],
  'zwave.field.device_action.include': ['Add a Z-Wave device', 'Een Z-Wave-apparaat toevoegen'],
  'zwave.field.key_hint': [
    '32 hex characters from your Home Assistant Z-Wave JS or Z-Wave JS UI settings.',
    '32 hex-tekens uit je Z-Wave JS- of Z-Wave JS UI-instellingen in Home Assistant.',
  ],
  'zwave.field.lr_s2_access_control_key': [
    'S2 Access Control Long Range Key',
    'S2 Access Control Long Range-sleutel',
  ],
  'zwave.field.lr_s2_authenticated_key': [
    'S2 Authenticated Long Range Key',
    'S2 Authenticated Long Range-sleutel',
  ],
  'zwave.field.mode': ['How do you want to set this stick up?', 'Hoe wil je deze stick instellen?'],
  'zwave.field.mode.migrate_ha': [
    'Move from Home Assistant without pairing devices again',
    'Overstappen van Home Assistant zonder apparaten opnieuw te koppelen',
  ],
  'zwave.field.mode.new_network': ['Start a new Z-Wave network', 'Een nieuw Z-Wave-netwerk starten'],
  'zwave.field.s0_legacy_key': ['S0 Legacy Key', 'S0 Legacy-sleutel'],
  'zwave.field.s2_access_control_key': ['S2 Access Control Key', 'S2 Access Control-sleutel'],
  'zwave.field.s2_authenticated_key': ['S2 Authenticated Key', 'S2 Authenticated-sleutel'],
  'zwave.field.s2_unauthenticated_key': ['S2 Unauthenticated Key', 'S2 Unauthenticated-sleutel'],
  'zwave.field.target': ['Z-Wave stick address', 'Adres van de Z-Wave-stick'],
  'zwave.field.target_hint': [
    'Enter host:port for a network Z-Wave bridge, for example 192.0.2.50:3333.',
    'Vul host:poort in voor een Z-Wave-netwerkbridge, bijvoorbeeld 192.0.2.50:3333.',
  ],
  'zwave.step.confirm_new_network': [
    'This stick already has devices. With new keys they stay in the list, but the secure ones, such as locks, stop answering. Move the network instead?',
    'Op deze stick staan al apparaten. Met nieuwe sleutels blijven ze in de lijst staan, maar de beveiligde, zoals sloten, reageren niet meer. Wil je het netwerk liever overzetten?',
  ],
  'zwave.step.connect': ['Connect your Z-Wave stick', 'Verbind je Z-Wave-stick'],
  'zwave.step.device_action': [
    'Add or remove a Z-Wave device',
    'Een Z-Wave-apparaat toevoegen of verwijderen',
  ],
  'zwave.step.device_reset': [
    'The device was reset and can be added now.',
    'Het apparaat is gereset. Je kunt het nu toevoegen.',
  ],
  'zwave.step.exclude_window': [
    'Put the Z-Wave device into removal mode',
    'Zet het Z-Wave-apparaat in verwijderstand',
  ],
  'zwave.step.include_window': [
    'Put your Z-Wave device into pairing mode',
    'Zet je Z-Wave-apparaat in koppelstand',
  ],
  'zwave.step.joined_without_security': [
    'The device joined without security. Remove it, then add it again.',
    'Het apparaat is zonder beveiliging gekoppeld. Verwijder het en voeg het daarna opnieuw toe.',
  ],
  'zwave.step.keys': ['Enter your existing Z-Wave keys', 'Vul je bestaande Z-Wave-sleutels in'],
  'zwave.step.mode': ['Set up Z-Wave', 'Z-Wave instellen'],
  'zwave.step.s2_classes': [
    'Choose S2 security classes. If you choose none, the device joins without security.',
    'Kies de S2-beveiligingsklassen. Kies je er geen, dan wordt het apparaat zonder beveiliging gekoppeld.',
  ],
  'zwave.step.s2_pin': [
    'Enter the 5-digit PIN from the device',
    'Vul de 5-cijferige pincode van het apparaat in',
  ],
};

/** Prefix of these words in the client catalog (`houseSetup.hue.press_link`). */
export const HOUSE_SETUP_PREFIX = 'houseSetup';

function catalog(index: 0 | 1): MessageCatalog {
  const out: Record<string, string> = {};
  for (const [key, words] of Object.entries(WORDS)) out[`${HOUSE_SETUP_PREFIX}.${key}`] = words[index];
  return out;
}

export const HOUSE_SETUP_WORDS = { prefix: HOUSE_SETUP_PREFIX, en: catalog(0), nl: catalog(1) } as const;
