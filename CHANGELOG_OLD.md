# Older changes
## 0.6.0 (2026-12-23)
* (DutchmanNL) Fixed: printers were gone after a restart (GitHub version only), because every report erased the connection settings in the device object. Affected printers have to be added once more in the tab "Printers" (#334)
* (DutchmanNL) New, optional: spools of the Filament Manager (remaining weight, also without RFID) and print history (filament usage per slot, print time, preview image) from the Bambu account, as states below `cloud` and `<serial>.lastPrint`. Switched on in the tab "Bambu Cloud" (#336, #291)
* (DutchmanNL) Repository checker findings: `@iobroker/adapter-core` 3.5.0, defaults for protected settings, `node:` imports, short format of the translation files, standard concurrency of the workflow (#288)
* (DutchmanNL) Fixed: the cloud lock `info.cloudPrintControlBlocked` was also set in LAN mode and by failed commands of other clients (Bambu Studio, app). It is now only set in cloud mode, released when the firmware flag is gone and checked again on every new cloud connection
* (DutchmanNL) Fixed: commands were published on the topic with the serial number as entered; a lower-case serial number broke all commands. Subscribe and publish both use the upper-case serial number now
* (DutchmanNL) Fixed: H2D nozzle temperatures sent as packed value were divided by a wrong factor, they are now decoded like the dual-nozzle states (current low word, target high word)
* (DutchmanNL) Fixed: a cloud access token entered in the instance settings is used instead of an older token stored in `cloud-credentials.json`
* (DutchmanNL) Fixed: the first cloud printer added in the device manager works without restarting the instance (button `control.cloudRequestEmailCode`, stored token)
* (DutchmanNL) Cloud settings: the e-mail verification code field is also shown for the password login, Bambu can ask for a code there as well
* (DutchmanNL) Settings: message buffer accepts 0 (process every report at once), help texts corrected; translations of the Bambu Cloud tab added for all languages, unused translations removed
* (DutchmanNL) Log messages and state names of the cloud connection are in English now
* (DutchmanNL) New: `finishTimeLocal`, expected finish time as local time `HH:mm` (#316)
* (DutchmanNL) New: active filament as states `ams.active_tray`, `ams.active_filament_type` and `ams.active_filament_color`, e.g. to switch on an air purifier for ABS/ASA (#224)
* (DutchmanNL) Fixed: reports without `stg_cur` (A1, P1, H2D send only changes) no longer reset the printer state and `finishTime`, so the G-code block stays active during the whole print (#301)
* (DutchmanNL) Fixed: `mc_remaining_time` above 60 hours, the value is minutes and hours are no longer cut off (#309)
* (DutchmanNL) Fixed: `doorOpen` reads the door bit (X1 `home_flag`, H2 `stat`) instead of two fixed values; P1 and A1 have no door sensor (#307)
* (DutchmanNL) Fixed: A1 and printers without or with an unknown model are polled in the set interval, old model values `X1`/`P1` are migrated, unknown values are logged (#299)
* (DutchmanNL) New: warning with checklist when the printer sends no data after connecting, own error for a rejected access code, the printer then counts as not connected (#298)
* (DutchmanNL) Fixed: a connection closed without error (printer off, WLAN lost) sets the printer offline with one warning (#297)
* (DutchmanNL) Fixed: `hms.hmsErrorCount` and `hms.hmsErrors` show the active errors, reports without HMS list no longer clear them (#303)
* (DutchmanNL) Commands: buttons only react to `true`, commands are confirmed with `ack=true`, warning when the printer is not connected (#305)
* (DutchmanNL) Fans: values limited to 0–100 % and rounded to 10 % steps, invalid values rejected; reported fan steps (0–15) converted correctly, 60 % is no longer shown as 70 % (#304)
* (DutchmanNL) Custom G-code: every line is checked, `G2`, `G3` and `G92` are blocked during a print as well; invalid temperature values are rejected (#311)
* (DutchmanNL) New user documentation in German and English (`docs/de`, `docs/en`), built from the questions in the forum and the issues. It replaces `docs/setup.md`, `docs/commands.md` and `docs/upgrade.md`
* (DutchmanNL) Fixed: a truncated or invalid MQTT message no longer causes an unhandled error, it is logged and skipped (#306)
* (DutchmanNL) README and admin texts consistently say "access code" like the printer display, stale "Access Token" translations removed (#312)
* (DutchmanNL) README rewritten as a short overview, details moved to the new documentation in `docs/` (setup, commands, upgrading)
* (DutchmanNL) README: outdated Sentry section removed, the adapter does not use Sentry (#314)
* (DutchmanNL) German adapter name starts with "Bambulab" for alphabetical sorting (#270)
* (DutchmanNL) Adapter logo is now a real PNG file (#286)
* (DutchmanNL) State name of `cur_state_code` corrected (#308)
* (DutchmanNL) Fixed: printers upgraded from 0.4.x received no data, because the serial number was still stored encrypted. It is now migrated to plain text on the first start (#320)
* (DutchmanNL) Compact mode disabled: several instances in one process shared the MQTT connection and timers (#321)
* (DutchmanNL) New models P2S, X2D and H3C in the device manager. The P2S connects again: the LAN connection is limited to TLS 1.2, because P2S firmware 01.02 never answers TLS 1.3 (#275, #258, #322)
* (DutchmanNL) Stage codes 22–82 of newer firmware translated (e.g. 39 = Calibrating nozzle offset), 255 is shown as Idle; state attribute definitions for H3C/X2D/P2S fields added (#322)
* (DutchmanNL) Fixed: G-code and homing were blocked on idle P1 printers, which report stage 255 when idle; the finish time was calculated while idle
* (DutchmanNL) New: several printers in one instance. Printers are added, changed and deleted in the new tab "Printers" (device manager), the access code is stored encrypted in the device object. The printer of the instance settings is moved there automatically, state IDs stay the same (#56)
* (DutchmanNL) New: state `<serial>.info.online` per printer, `info.connection` is true while all printers are connected. `info.cloudPrintControlBlocked` and `info.mqttPrintFun` moved below the printer (#56)
* (DutchmanNL) Instance settings split into the tabs Printers, Settings and Bambu Cloud, the unused field "Upload g-code file" was removed (#313). Requires admin 7.8.20 or newer
* (DutchmanNL) Internal: connection, timers and report processing moved into one object per printer (`lib/printer.js`), first step towards several printers in one instance (#56). No change in states or settings
* (ioBroker-Bot) Dependency @iobroker/testing updated to 6.3.4 (#324)
* (Mopemaster) Reconnect reliably after a lost connection: no crash when a command is sent without connection, connection watchdog, reconnectPeriod 30 s instead of 30 ms, correct timer cleanup on unload (#297, #310)
* (Mopemaster) Message buffer merges buffered reports instead of dropping them, so delta values (progress, layer, status) stay current; status changes are processed immediately (#300)
* (Mopemaster) HMS translations cached once per system instead of a 400 KB state per instance, English fallback for untranslated codes, phantom code HMS_1000_0010_0000 removed (#303)
* (Mopemaster) Less log spam and CPU: no LED/print warnings for commands of other clients, no debug strings built when debug logging is off
* (Mopemaster) H3C filament system (AMS id 32, 9 slots): loaded slots 0–3 were cleared and empty slots kept old filament data. tray_exist_bits is only applied to classic AMS units (id 0–7) and read without 32-bit truncation; slots sent as { id, state } count as empty

## 0.5.0 (2026-11-25)
* (crunchip77) Optional Bambu Cloud MQTT connection: email code login, credentials stored per adapter instance, LAN (printer IP + access code) stays the default. See `docs/CLOUD.md` for limits (#186, #294)
* (crunchip77) H2D: cloud vs. LAN behaviour tested and documented, new state `info.cloudPrintControlBlocked` when the firmware rejects remote print commands (#294)
* (FiraSenax) Add H2C printer support: local MQTT, firmware and module discovery, dual-nozzle current and target temperatures (#272)
* (mono1982-runner1) Add state attribute for extruder `z_bias` (X2D/H2D dual nozzle) (#317)
* (crunchip77) AMS empty slots: stale filament data (type, colour, weight, `remain_g`, H2D extras) is reset, also via `tray_exist_bits` when the firmware keeps old tray JSON (#204, #296)
* (crunchip77) AMS/filament state names: `remain` in % instead of print time, drying profile vs. `dry_time`, clearer `tray_weight`/`total_len`, `remain_g` estimate (#295)
* (crunchip77) Second AMS unit (`ams_exist_bits` 3) is processed again; MQTT type normalisation for `err2.err_code` and nozzle `tar_id` stops the log spam on H2D (#292, #295)
* (FiraSenax) Restore JavaScript type checking and refresh the runtime dependency lock (#273, #274)
* (DutchmanNL & Copilot) Update all dependencies to latest versions, consolidating 17 Dependabot PRs (#246)
* (DutchmanNL & Copilot) Synchronize admin translations with jsonConfig.json, add missing translations and remove orphaned keys (#202, #248)
* (DutchmanNL & Copilot) Fix ESLint errors and establish a lint-first validation workflow (#244)
* (DutchmanNL) Raise minimum Node.js to 22, modernise CI (Node 24, testing-action-check v2) and release tooling, resolve repository checker findings (#277, #278)
* (ioBroker-Bot) Adapter requires admin >= 7.8.23 now.
* (ioBroker-Bot) Template updates: tests on Node.js 22 to 26, Dependabot automerge and settings, `CHANGELOG_OLD.md` (#279, #280, #281, #282, #285, #293)

## 0.4.3 (2025-09-16)
* (DutchmanNL) Improve error messages if printer is offline or not reachable.
* (DutchmanNL) Added HD2 printer to the selection menu for easier access (#142)
* (DutchmanNL) Solve several type definition issues. #203, #202, #201, #200, #199, #198
* (DutchmanNL) Implemented a buffer system to reduce CPU usage and improve performance (#145)
* (DutchmanNL & Copilot) Fix type conversion errors by replacing deprecated `tonumber` with proper `TOINTEGER`/`TOFLOAT` modifiers. #197
* (DutchmanNL & Copilot) Add missing state attribute definitions for HD2 printer during printing (height, platform, tool, mapping). Fixes #194
* (DutchmanNL & Copilot) Fix repository checker issues: update devDependencies to latest versions and correct news entries

## 0.4.1 (2025-09-13)
* (DutchmanNL & Copilot) Fix HMS error code translations timeout error handling (#183)
* (DutchmanNL & Copilot) Block dangerous G-code commands during printing for safety (#185)
* (DutchmanNL & Copilot) Fix P1S fan speed display issues - double conversion and incorrect mapping (#184)
* (DutchmanNL & Copilot) Add comprehensive API token location documentation for all Bambulab printer models (#182)

## 0.4.0 (2025-09-13)
* (DutchmanNL) Add missing state definitions to resolve adapter warnings (#181)
* (DutchmanNL) Empty finishTime and avoid time calculation when not printing (#179)
* (DutchmanNL) Fix MQTT reconnection to prevent maximum call stack size exceeded error (#177)

## 0.3.5 (2025-09-13)
* (DutchmanNL & Copilot) Fix several type mismatches #143 #139 #130
* (DutchmanNL) Updated missing definitions for full MQTT API incl H2D
* (DutchmanNL & Copilot) Fix repository checker issues and improve admin UI compatibility

Older changes can be found at [CHANGELOG_OLD.md](CHANGELOG_OLD.md).

[Older changelogs can be found there](CHANGELOG_OLD.md)

## 0.3.4 (2024-10-28) - Door Indicator Fixes #115
* (DutchmanNL) Added doorOpen indicator, Fixes [#115](https://github.com/DrozmotiX/ioBroker.bambulab/issues/115)

## 0.3.3 (2024-10-27) - Bugfixes
* (DutchmanNL) update state definitions, (solves [#77](https://github.com/DrozmotiX/ioBroker.bambulab/issues/77) [#58](https://github.com/DrozmotiX/ioBroker.bambulab/issues/58))
* (DutchmanNL) update connection handling, show connection error only once (Solves #99 #78 #74)

## 0.3.2 (2023-11-20)
* (DutchmanNL) Show finish time as ISO string

## 0.3.1 (2023-11-20)
* (DutchmanNL) Bugfix control P & A Series
* (DutchmanNL) Show end time as a separate state, resolves [#53](https://github.com/DrozmotiX/ioBroker.bambulab/issues/53)
* (DutchmanNL) Bugfix resolves missing fan speed value, resolves [#36](https://github.com/DrozmotiX/ioBroker.bambulab/issues/36)

## 0.3.0 (2023-11-19) - Release candidate
* (DutchmanNL) Update dependencies for state handling, resolves #50
* (DutchmanNL) Adjust log level for Unknown Message from error to debug, resolves #39
* (DutchmanNL) Add missing definitions to ensure correct creation of states, resolves #39
* (DutchmanNL) Reduce selection dropdown in admin config to printer series instead of a specific printer type
* (DutchmanNL) Update adapter code to support new firmware versions released by bambulab, please ensure your printer is up-to-date! resolves #46, resolves #38, resolves #26,

## 0.2.0 (2023-10-18) - Small fixes for new firmware version
* (DutchmanNL) Button for homing added, fixes #28
* (DutchmanNL) Bugfix: Translation of HMS-Error codes
* (DutchmanNL) Several bugfixes for situations no AMS is used
* (DutchmanNL) Remove control for LED calibration head (could damage hardware)

## 0.1.5 (2023-07-29) - HMS error codes Human readable, new functionalities added
#### Several state locations have been changed, advise to completely remove adapter & reinstall to upgrade
* (DutchmanNL) State for human-readable start time added
* (DutchmanNL) Speed level control implemented solves #10
* (DutchmanNL) Capability to control all fans implemented
* (DutchmanNL) Control bed & Nozzle temperature implemented
* (DutchmanNL) HMS error status indicator states implemented
* (DutchmanNL) Translations of HMS error codes implemented solves #9
* (DutchmanNL) Correct definitions for all temperature-related states
* (DutchmanNL) Control LED for tooling head Logo and calibration unit

## 0.1.4 (2023-07-28) - Support P1-series
* (DutchmanNL) Configuration page in admin updated
* (DutchmanNL) Information messages regarding incorrect type of bed-temperatures solved
* (DutchmanNL) Implemented P1-X printer series, polling interval required for this model (only X1 handles data push)

## 0.1.3 (2023-07-27) - Add new control options
* (DutchmanNL) add control for chamber fan, tooling head light and allow custom g-code

## 0.1.1 - Minor improvements
* (DutchmanNL) Translations added
* (DutchmanNL) Debug logging improved
* (DutchmanNL) Minor code improvements
* (DutchmanNL) Control states implemented
* (DutchmanNL) Test & release workflows updated
* (DutchmanNL) Encryption of token and device serial improved

## 0.1.0 initial release
* (DutchmanNL) initial release
* During startup adapter throws warnings, these can be ignored and will be solved in =< 0.5.0
* Control start/stop/resume and light available in >= 0.1.1
