# Upgrading

[← Documentation](README.md)

## From 0.5.x

Up to 0.5.x the printer was configured in the instance settings. On the first start after the update the adapter moves it to the device list (tab **Printers**) and restarts the instance once. All state IDs stay the same, scripts and visualisations keep working.

Two states moved from the instance to the printer: `info.cloudPrintControlBlocked` is now `<serial number>.info.cloudPrintControlBlocked`, `info.mqttPrintFun` is now `<serial number>.info.mqttPrintFun`.

If you ran one instance per printer, you can merge them: add the printers of the other instances in the tab **Printers** of one instance, then delete the other instances. The state IDs of those printers change from `bambulab.<old instance>.<serial number>` to `bambulab.<new instance>.<serial number>`, so update scripts, visualisations and history settings that use them.

## From 0.4.x

Version 0.5.0 stored the serial number differently, so printers upgraded from 0.4.x connected but received no data ([#320](https://github.com/DrozmotiX/ioBroker.bambulab/issues/320)). From 0.5.1 the adapter migrates the serial number automatically on the first start and restarts the instance once. If the log shows *"The serial number is stored encrypted and cannot be decrypted"*, add the printer again in the tab **Printers**.

Each instance runs in its own process (compact mode is disabled, [#321](https://github.com/DrozmotiX/ioBroker.bambulab/issues/321)). To save memory, run several printers in one instance instead of one instance per printer.
