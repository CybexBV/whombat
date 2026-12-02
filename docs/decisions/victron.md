# Victron Energy

John, 2026-12-02: “I want full support for Victron Energy modbus products”, with controls from the first day. A
Victron system is run by a GX device (Cerbo GX, Ekrano GX, Venus GX, Color Control) that speaks Modbus TCP for every
device it manages; Victron's EV Charging Station also speaks it on its own.

| id | decision |
|---|---|
| VIC-01 | **Two catalog entries.** *Victron Energy* is the GX and every device behind it (inverter/chargers, batteries, solar chargers, PV inverters, meters, the generator, EV chargers, tanks, sensors). *Victron EV Charging Station* is a station without a GX; with one, the station is a device of the GX and the GX's entry covers it. Both are Home connections without a sign-in, on the person's network only (the device address rule). |
| VIC-02 | **Modbus TCP, not MQTT or VRM.** It is on every GX, local, documented by Victron with one register list, needs no account or internet, and answers reads and writes the same way. MQTT needs a keep-alive and differs per firmware; VRM is a cloud account and needs the internet. Port 502 unless the address names another. |
| VIC-03 | **Victron's own register list, pinned.** `scripts/victron/attributes.csv` is dbus_modbustcp's list at one commit (MIT); `registers.gen.ts` is written from it. A test fails when the table is stale. Taking a newer list is replacing the CSV and running the script. A path listed twice keeps its first register's unit (Victron's list has a slip there). |
| VIC-04 | **Devices are found by asking.** A scan asks unit 100 and units 1–247 for a few registers of each kind (exception 10: none there) and names a device by its own name on the GX, else by its kind, numbered when there are several. It takes about 7 seconds and is kept per connection; it runs again after a day, after a device went missing (at most every 30 minutes), or when asked (`victron_scan`). |
| VIC-05 | **A device that stops answering stays listed as missing** until someone asks to look for devices again: a later scan doesn't forget it, so the page keeps saying so. |
| VIC-06 | **Reads survive older firmware.** A block refused as unknown (exception 2) is read again in parts; a value the GX lacks is left out. An older GX without the system state shows the inverter/charger's own state. |
| VIC-07 | **Typed controls with their value now**, from what the system has: inverter/charger and charger modes, AC input limits, ESS mode, minimum battery charge, grid setpoint, charge current, inverter power and feed-in limits (or none), DC and AC feed-in, Dynamic ESS on or off, the GX's relays, the generator and its autostart, and EV charging (start, mode, current). A mode is offered only when its value now is one Whombat knows. |
| VIC-08 | **ESS modes the way Victron's screens set them**: the BatteryLife state on a GX (1, 10, 9), `/Settings/Ess/Mode` on a Multi RS. Whombat never turns on external control (Hub4 mode 3, ESS mode 3), and a system under it shows its ESS controls locked. |
| VIC-09 | **What Whombat never writes**: external control's setpoints and switches, resets and redetection, the state of charge, output voltage, PV inverter power limits, Dynamic ESS schedules, the GX's platform, and any text. `victron_write` covers every other writable register by path, in its own unit or words. |
| VIC-10 | **Relay 1 belongs to the generator** when the GX's generator start/stop exists (it exists only while relay 1 starts the generator): the relay control is locked and a raw write refused; the generator control starts and stops it. A relay's function isn't readable over Modbus, so relay 2 and a relay 1 without a generator stay switchable. |
| VIC-11 | **Every write is read back.** Whombat polls up to 3 seconds for the GX to show the value; a value not shown yet is reported as unconfirmed. A write whose answer is lost is read back once, else the outcome is unknown and it is never sent twice. A refused write says the GX's Modbus TCP server is read-only and where to change that. |
| VIC-12 | **Changes ask first and can be undone.** Each write tool is sensitive; its title names the device and the change (“Turned the solar charger off”), and Undo puts back the value read before, only while the change is still there (`expect`). Modes, input limits, relays, the generator and raw writes can cut the home's power: an automation never does them alone. |
| VIC-13 | **One session per GX at a time** (a lock per address and port), 20 seconds a call, 90 when it scans. |
| VIC-14 | **The grid setpoint goes to the exact register** up to ±32,767 W and to the coarse one (steps of 100 W) past it. A limit set to none is written as −1. |
| VIC-15 | **The charging station on its own** is unit 1, registers 5000–5049 in one read; firmware from 5007/5008 (a build number of 255 is the release), display from 1.21~1, minimum current from 1.22~2 (else 6 A). Its settings: charging, mode (manual, auto, scheduled), current within its minimum and maximum, autostart. |
| VIC-16 | **Found on your network** asks a Modbus device on port 502 for a station's product id at unit 1, then for a GX's serial at unit 100, and lists either as its own connection instead of a device to learn. Reads only. |
| VIC-17 | **The pages.** The GX's page shows controls as Live, where the power goes as Inventory, power and battery charge over time, every device with its values, and the ESS limits on a tab. The station's page shows its state, session and controls. Off, charger only, standby, relays and a generator start ask for a confirm. An open page reads every 15 seconds; the health pass every 5 minutes. |
| VIC-18 | **Checks start calm.** On: a device's alarm, a device the GX knew that stops answering, a station's fault (something is broken now). Off: a device's warning or pre-alarm. |
| VIC-19 | **Lucide stand-ins for the marks** (battery-charging, ev-charger): Victron publishes no openly licensed mark and Simple Icons has none. |

## Not built

- Mode 3 (external control) and anything that would make Whombat the system's controller: a GX runs its own ESS loop,
  and a box that stops would leave the system without one.
- VRM: a cloud account, and the box reads the GX at home anyway.
- Writing names (`/CustomName`) and other text: nobody asked, and a wrong name confuses the GX's own screens.
- Reading a relay's function: Modbus TCP doesn't expose it.
