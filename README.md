<img src="admin/bambulab.png" alt="Logo" width="200"/>

# ioBroker.bambulab

[![NPM version](https://img.shields.io/npm/v/iobroker.bambulab.svg)](https://www.npmjs.com/package/iobroker.bambulab)
[![Downloads](https://img.shields.io/npm/dm/iobroker.bambulab.svg)](https://www.npmjs.com/package/iobroker.bambulab)
![Number of Installations](https://iobroker.live/badges/bambulab-installed.svg)
![Current version in stable repository](https://iobroker.live/badges/bambulab-stable.svg)

[![NPM](https://nodei.co/npm/iobroker.bambulab.png?downloads=true)](https://nodei.co/npm/iobroker.bambulab/)

**Tests:** ![Test and Release](https://github.com/DrozmotiX/ioBroker.bambulab/workflows/Test%20and%20Release/badge.svg)

## Bambu Lab 3D printers in ioBroker

Connects your Bambu Lab printers to ioBroker over MQTT, locally in your network or through the Bambu Cloud. Follow every print live, react to errors and control the printer from scripts, Blockly or your visualisation.

> 📖 **Documentation:** [English](docs/en/README.md) · [Deutsch](docs/de/README.md) – setup, Bambu Cloud, states, commands and troubleshooting. This page gives the overview.

## Features

- 🖨️ **Several printers in one instance**, added and managed in the ioBroker device manager
- 🏠 **Local LAN connection** by default: no cloud needed, full control, data stays in your network
- ☁️ **Optional Bambu Cloud** connection with email code login, when the printer is not reachable locally
- 📊 **Live print status**: progress, layer, remaining and finish time, stage, temperatures, fans, speed
- 🧵 **AMS support**: filament type, colour and remaining amount per slot, humidity and drying
- 📦 **Spools and print history** from your Bambu account (optional): remaining weight, also without RFID, and filament usage per print
- ⚠️ **HMS error messages** with descriptions in your language and a link to the Bambu wiki
- 🎛️ **Control**: pause, resume, stop, lights, fans, temperatures, speed level and custom G-code, with a safety lock for movement commands while printing
- ⚡ **Light on resources**: merged reports, shared translation cache, quiet logs

## Quick start

1. Install the adapter and open the instance settings.
2. Find the **IP address**, **access code** and **serial number** on the printer display under **Settings → Network** ([where exactly](docs/en/01.erste-schritte/02.drucker-vorbereiten.md#printer-s-access-code)).
3. Tab **Printers** → **Add printer**: enter serial number, model, connection mode LAN, IP address and access code.
4. Click **OK**. The printer card turns online and the states appear below `bambulab.0.<serial number>`.

Cloud instead of LAN: **[Bambu Cloud](docs/en/02.anleitungen/02.bambu-cloud.md)**. Coming from an older version: **[Update from 0.4.x or 0.5.x](docs/en/01.erste-schritte/01.voraussetzungen-installation-update.md#run-version-0-4-x)**.

## Supported models
| Printer-Model | Model in the device manager | Status                  |
|---------------|-----------------------------|-------------------------|
| AMS           | –                           | :white_check_mark:      |
| A1            | A1-Series                   | :white_check_mark:      |
| H2C           | H2C-Series                  | :white_check_mark:      |
| H2D           | H2D-Series                  | :white_check_mark:      |
| H3C           | H3C-Series                  | :white_check_mark: new, feedback welcome |
| P1p           | P1-Series                   | :white_check_mark:      |
| P1s           | P1-Series                   | :white_check_mark:      |
| P2S           | P2S-Series                  | :white_check_mark: new, feedback welcome |
| X1            | X1-Series                   | :white_check_mark:      |
| X2D           | X2D-Series                  | :white_check_mark: new, feedback welcome |

Polling and model selection: [Which model do I select?](docs/en/01.erste-schritte/03.erster-drucker.md#printers-supported-model-select)

Commands: [Control commands and fans](docs/en/03.referenz/04.steuerbefehle.md).

## Credits

With credits to [kmxak](https://forum.iobroker.net/user/kmxak), [djalexz](https://forum.iobroker.net/user/djalexz) and everyone involved in [this forum thread](https://forum.iobroker.net/topic/61585/bambu-lab-3d-drucker-mqtt-integration), which inspired this adapter. Questions and help: same forum thread · Bugs and feature requests: [GitHub issues](https://github.com/DrozmotiX/ioBroker.bambulab/issues)

## Support me
If you like my work, please consider a personal donation  
(this is a personal Donate link for DutchmanNL, no relation to the ioBroker Project !)  
[![Donate](https://raw.githubusercontent.com/DrozmotiX/ioBroker.sourceanalytix/master/admin/button.png)](http://paypal.me/DutchmanNL)

## Changelog
<!--
	Placeholder for the next version (at the beginning of the line):
	### __WORK IN PROGRESS__
-->
### 0.6.5 (2027-01-01)
* (DutchmanNL) Fixed: wrong slot, type and colour of the active filament on printers with several AMS units or two nozzles. The adapter now uses the filament source that the printer reports for the active nozzle
* (DutchmanNL) Fixed: with several AMS units the message buffer could mix the filament data of different units

### 0.6.4 (2026-12-29)
* (DutchmanNL) Fixed: the last missing folders above states of an earlier print, for example `job.stage`. The adapter repairs them at the start (#345)

### 0.6.3 (2026-12-29)
* (DutchmanNL) Fixed: folders above some states were missing, for example `ams.ams` and `ams.ams.0.tray`. The adapter creates them after the update (#345)
* (DutchmanNL) Documentation in German and English updated to 0.6.2: spools and print history, new reference page for the states of the Bambu account, screenshots, corrected VIS binding for the finish time
* (DutchmanNL) Settings: outdated help texts corrected in all languages
* (DutchmanNL) The remaining German log messages are in English now

### 0.6.2 (2026-12-23)
* (DutchmanNL) Spools of the Bambu account have the new state `name` with the exact filament, for example "PLA Matte" (#336)

### 0.6.1 (2026-12-23)
* (DutchmanNL) Fixed: spools and print history were rejected with HTTP 403. The adapter identified itself with the name of the slicer plugin, which Bambu blocks since November. It now sends its own name in all requests to the Bambu cloud (#336)
* (DutchmanNL) A rejected cloud request logs the reason and is repeated after one hour instead of ten minutes (#336)

Older changes: [CHANGELOG_OLD.md](CHANGELOG_OLD.md)

## License
MIT License

Copyright (c) 2025-2027 DutchmanNL <oss@drozmotix.eu>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
