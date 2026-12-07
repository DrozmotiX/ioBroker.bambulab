# Setup

[← Documentation](README.md)

## Adding printers

One instance handles any number of printers. Add them in the instance settings, tab **Printers** (ioBroker device manager): **Add printer**, then enter

- **serial number** (all states of the printer are created below `bambulab.0.<serial number>`),
- **name** (optional),
- **printer model**,
- **connection mode** LAN or Cloud,
- for LAN the printer **IP address** and **access code**.

Each printer card shows whether it is connected (`<serial number>.info.online`). The gear icon changes the settings (leave the access code empty to keep it), the trash icon deletes the printer with all its states. `info.connection` of the instance is `true` while all printers are connected.

Select the printer model correctly: X1, H2C and H3C push their data after the initial request, while A1, P1, P2S, H2D and X2D only send changes and are polled at the interval set in the tab **Settings** (default every 5 seconds). Printers without a model or with an unknown model are polled too, and the log asks to select the model. If you configured a P2S, X2D or H3C as another model so far, edit the printer in the tab **Printers** and select its own model. Short model values of old installations (`X1`, `P1`) are migrated to `X1-Series` / `P1-Series` on start.

If the printer accepts the connection but sends no data within 30 seconds, the log shows a warning with what to check (serial number, IP address, LAN mode / developer mode) and the printer counts as not connected until data arrives. A rejected access code is logged as an error.

## Instance settings

- Tab **Printers**: the printers of this instance (see above).
- Tab **Settings**: polling interval and message buffer, which apply to all printers.
- Tab **Bambu Cloud**: the Bambu account, only needed for printers with connection mode Cloud.

## LAN (default)

Provide the printer **IP address**, **LAN access code**, **serial number** and **model**.
LAN is required for **full control** (fans, temperatures, G-code). On the **H2D**, enable **developer mode (3D print)** on the printer when using third-party control over LAN.

Credentials are stored locally and not shared with third parties. The access code is stored encrypted in the device object of the printer.

## Cloud (optional, Bambu account)

Uses the same cloud MQTT broker as the Bambu app and Home Assistant ([#186](https://github.com/DrozmotiX/ioBroker.bambulab/issues/186)):

- **Email code login** (works with Google/OAuth accounts); the token is stored in the adapter instance data directory.
- One Bambu account per instance, used by all printers with connection mode Cloud.
- Cloud is mainly **monitoring** with **limited control** (e.g. chamber light). On the **H2D**, the firmware often **rejects** remote `print.*` commands (fans, pause, G-code); see state `<serial number>.info.cloudPrintControlBlocked`.

Details, login steps and limits: [Bambu Cloud](CLOUD.md).

## Finding the access code and serial number

The printer shows the LAN **access code** (older versions of this documentation called it API token or access token). Where to find it depends on the printer model:

### A1 / A1 mini
1. On the printer display, open **Settings** → **Network**
2. Enable **"LAN Mode Only"**
3. IP address, access code and serial number are displayed

### P1P / P1S
1. On the printer display, open **Settings** → **Network**
2. The access code is shown directly in the network settings (no LAN mode required)
3. The serial number is in the same menu or in the device information

### X1 / X1C
1. On the printer display, open **Settings** → **Network**
2. The access code is shown directly in the network settings
3. The serial number is in the same menu or in the device information
