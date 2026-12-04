# Nibe heat pump setup wording

Every catalog key listed in `NIBE_TEXT_KEYS` (`setup.ts`) with its English and Dutch (informal “je”) copy, ready to
move into the apps’ `src/i18n/` catalogs.

| Key | English | Dutch |
|---|---|---|
| `nibe.connection` | Connect your Nibe heat pump | Verbind je Nibe-warmtepomp |
| `nibe.connection.transport` | Connection type | Type verbinding |
| `nibe.connection.transport_hint` | Choose NibeGW for F-series pumps (UDP 9999/10000) or Modbus TCP for S-series pumps and SMO S40 (port 502). | Kies NibeGW voor F-serie warmtepompen (UDP 9999/10000) of Modbus TCP voor S-serie en SMO S40 (poort 502). |
| `nibe.connection.transport.nibegw` | NibeGW (F-series over UDP) | NibeGW (F-serie via UDP) |
| `nibe.connection.transport.modbus_tcp` | Modbus TCP (S-series / SMO S40) | Modbus TCP (S-serie / SMO S40) |
| `nibe.connection.host` | Address | Adres |
| `nibe.connection.host_hint` | Local IP address or hostname of the heat pump or NibeGW gateway. | Lokaal IP-adres of hostnaam van de warmtepomp of NibeGW-gateway. |
| `nibe.connection.name` | Name (optional) | Naam (optioneel) |
| `nibe.connection.unit_id` | Modbus unit ID (optional) | Modbus unit-ID (optioneel) |
| `nibe.connection.unit_id_hint` | Only for Modbus TCP: defaults to 1. | Alleen voor Modbus TCP: standaard 1. |
| `nibe.point_gateway` | Point your NibeGW gateway at this Whombat box and allow reads from it, then continue | Richt je NibeGW-gateway op deze Whombat, sta leesverzoeken ervan toe en ga verder |
| `nibe.point_gateway_unanswered` | Whombat heard frames from NibeGW, but read requests were not answered. Set Whombat’s address as both the gateway’s UDP target and an allowed source (`udp.source` in ESPHome NibeGW), then try again. | Whombat ontving berichten van NibeGW, maar leesverzoeken kregen geen antwoord. Stel het adres van Whombat in als zowel het UDP-doel als een toegestane bron (`udp.source` in ESPHome NibeGW) en probeer opnieuw. |
| `nibe.point_gateway.box_address` | Whombat’s address | Adres van Whombat |
| `nibe.point_gateway.box_address_hint` | Set this IP address as both the UDP target and an allowed source (`udp.source` in ESPHome NibeGW) on your gateway. | Stel dit IP-adres in als zowel het UDP-doel als een toegestane bron (`udp.source` in ESPHome NibeGW) op je gateway. |
| `nibe.point_gateway.listen_port` | UDP target port | UDP-doelpoort |
| `nibe.point_gateway.listen_port_hint` | Set target port 9999, read port 9999 and write port 10000 in NibeGW. | Stel doelpoort 9999, leespoort 9999 en schrijfpoort 10000 in op NibeGW. |
| `nibe.point_gateway.relay_host` | Home Assistant address (optional) | Adres van Home Assistant (optioneel) |
| `nibe.point_gateway.relay_host_hint` | Home Assistant’s IPv4 address to run side by side. Change the Nibe integration’s gateway address in Home Assistant to this Whombat box’s address, and leave only Whombat in NibeGW’s allowed sources. Forwarded traffic is read-only for Home Assistant; Whombat alone writes. | IPv4-adres van Home Assistant om samen te draaien. Zet het gateway-adres van de Nibe-integratie in Home Assistant op het adres van deze Whombat, en laat alleen Whombat bij de toegestane bronnen van NibeGW staan. Doorgestuurd verkeer is alleen-lezen voor Home Assistant; alleen Whombat schrijft. |
| `nibe.point_gateway.relay_port` | Relay UDP port | Relay UDP-poort |
| `nibe.point_gateway.relay_port_hint` | Port Home Assistant listens on for NibeGW frames (default 9999). | Poort waarop Home Assistant luistert voor NibeGW-berichten (standaard 9999). |
| `nibe.register_export` | Import your heat pump’s register export (from Nibe ModbusManager for F-series or menu 7.5.9 on an S-series pump). | Importeer het registerbestand van je warmtepomp (uit Nibe ModbusManager voor F-serie of menu 7.5.9 op een S-serie pomp). |
| `nibe.choose_registers` | Choose which readings and owner settings to bring in. | Kies welke metingen en instellingen je wilt toevoegen. |
