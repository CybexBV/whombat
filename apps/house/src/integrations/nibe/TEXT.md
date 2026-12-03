# Nibe heat pump setup wording

Every catalog key listed in `NIBE_TEXT_KEYS` (`setup.ts`) with its English and Dutch (informal “je”) copy, ready to
move into the apps’ `src/i18n/` catalogs.

| Key | English | Dutch |
|---|---|---|
| `nibe.connection` | Connect your Nibe heat pump | Verbind je Nibe-warmtepomp |
| `nibe.connection.transport` | Connection type | Type verbinding |
| `nibe.connection.transport_hint` | Choose NibeGW for F-series pumps or Modbus TCP for S-series pumps and SMO S40. | Kies NibeGW voor F-serie warmtepompen of Modbus TCP voor S-serie en SMO S40. |
| `nibe.connection.transport.nibegw` | NibeGW (F-series over UDP) | NibeGW (F-serie via UDP) |
| `nibe.connection.transport.modbus_tcp` | Modbus TCP (S-series / SMO S40) | Modbus TCP (S-serie / SMO S40) |
| `nibe.connection.host` | Address | Adres |
| `nibe.connection.host_hint` | Local IP address or hostname of the heat pump or NibeGW gateway. | Lokaal IP-adres of hostnaam van de warmtepomp of NibeGW-gateway. |
| `nibe.connection.name` | Name (optional) | Naam (optioneel) |
| `nibe.connection.port` | Port (optional) | Poort (optioneel) |
| `nibe.connection.port_hint` | Leave blank for the default: 9999 for NibeGW listen port, or 502 for Modbus TCP. | Laat leeg voor standaard: 9999 als luisterpoort voor NibeGW, of 502 voor Modbus TCP. |
| `nibe.connection.read_port` | NibeGW read port (optional) | NibeGW-leespoort (optioneel) |
| `nibe.connection.read_port_hint` | Only for NibeGW: defaults to 9999 (ESPHome). Classic NibeGW uses 10000. | Alleen voor NibeGW: standaard 9999 (ESPHome). Klassieke NibeGW gebruikt 10000. |
| `nibe.connection.write_port` | NibeGW write port (optional) | NibeGW-schrijfpoort (optioneel) |
| `nibe.connection.write_port_hint` | Only for NibeGW: defaults to 10000 (ESPHome). Classic NibeGW uses 10001. | Alleen voor NibeGW: standaard 10000 (ESPHome). Klassieke NibeGW gebruikt 10001. |
| `nibe.connection.unit_id` | Modbus unit ID (optional) | Modbus unit-ID (optioneel) |
| `nibe.connection.unit_id_hint` | Only for Modbus TCP: defaults to 1. | Alleen voor Modbus TCP: standaard 1. |
| `nibe.register_export` | Import your heat pump’s register CSV (exported from Nibe ModbusManager for F-series or menu 7.5.9 on an S-series pump). | Importeer het CSV-registerbestand van je warmtepomp (uit Nibe ModbusManager voor F-serie of menu 7.5.9 op een S-serie pomp). |
| `nibe.choose_registers` | Choose which readings and owner settings to bring in. | Kies welke metingen en instellingen je wilt toevoegen. |
