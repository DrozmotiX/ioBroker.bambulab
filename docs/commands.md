# Commands

[← Documentation](README.md)

Commands are written to the states in `<serial number>.control`. Over a Cloud connection some printers (e.g. H2D) reject most control commands, see [Bambu Cloud](CLOUD.md).

| Command            | X1C                 | X1                  | P1P                      | P1S                      | A1                       |
|--------------------|---------------------|---------------------|--------------------------|--------------------------|--------------------------|
| Custom g-code      | :white_check_mark:  | :white_check_mark:  | :white_check_mark:       | :white_check_mark:       | :white_check_mark:       |
| Pause              | :white_check_mark:  | :white_check_mark:  | :white_check_mark:       | :white_check_mark:       | :white_check_mark:       |
| Resume             | :white_check_mark:  | :white_check_mark:  | :white_check_mark:       | :white_check_mark:       | :white_check_mark:       |
| Stop               | :white_check_mark:  | :white_check_mark:  | :white_check_mark:       | :white_check_mark:       | :white_check_mark:       |
| Fan-Aux            | :white_check_mark:  | :white_check_mark:  | :interrobang: if present | :white_check_mark:       | :x: No hardware support  |
| Fan-Chamber        | :white_check_mark:  | :white_check_mark:  | :interrobang: if present | :white_check_mark:       | :x: No hardware support  |
| Fan-ToolHead       | :white_check_mark:  | :white_check_mark:  | :interrobang: if present | :white_check_mark:       | :white_check_mark:       |
| Light-Chamber      | :white_check_mark:  | :white_check_mark:  | :interrobang: if present | :white_check_mark:       | :white_check_mark:       |
| Light-Logo         | :white_check_mark:  | :white_check_mark:  | :x: No hardware support  | :x: No hardware support  | :x: No hardware support  |
| Temperature-Bed    | :white_check_mark:  | :white_check_mark:  | :white_check_mark:       | :white_check_mark:       | :white_check_mark:       |
| Temperature-Nozzle | :white_check_mark:  | :white_check_mark:  | :white_check_mark:       | :white_check_mark:       | :white_check_mark:       |
| Speed Level        | :white_check_mark:  | :white_check_mark:  | :white_check_mark:       | :white_check_mark:       | :white_check_mark:       |

The table lists the models that have been tested. H2C, H2D, H3C, P2S and X2D use the same commands, but have not been checked command by command yet: please report what works in the [GitHub issues](https://github.com/DrozmotiX/ioBroker.bambulab/issues).

## How commands are handled

- Commands are only sent for writes with `ack=false` and are confirmed with `ack=true` afterwards.
- The buttons `pause`, `stop`, `resume` and `homing` only react to `true`, so resetting them to `false` does nothing.
- Without a connection the command is not sent and the log shows a warning.

## Fans

Fans are set in 10 % steps from 0 to 100. Other values are rounded (64 → 60, 250 → 100), values that are no number are rejected with a warning. The printer reports fans in 16 steps, which the adapter shows as percent in 10 % steps.

## Temperatures

Bed and nozzle temperatures are rounded to whole degrees, values that are no number or negative are rejected. The adapter does not limit temperatures per model, the printer firmware applies its own limits.

## Custom G-code safety lock

While a job runs (`gcode_state` RUNNING, PREPARE or PAUSE, or an active stage), movement and position commands in custom G-code are blocked, so a script cannot crash the print head into the print. Every line is checked: `G0`–`G3`, `G28`, `G90`, `G91` and `G92`. Temperature and fan commands (`M104`, `M140`, `M106`, …) stay allowed. Homing (`control.homing`) is blocked as well.

## States worth knowing

- `doorOpen`: X1 series (bit of `home_flag`) and H2 series and newer models that report `stat` (bit of `stat`). P1 and A1 have no door sensor, `doorOpen` is not written for them.
- `mc_remaining_time` is shown as `hh:mm`, hours are not limited (a 75 hour print shows `75:00`). `finishTime` is only cleared when the job has ended.
- `hms.hmsErrorCount` is the number of active HMS errors, `hms.hmsErrors` is true while there is at least one. Reports without the HMS list keep the last values. The wiki link uses the `x1` path of the Bambu Lab wiki, the default page of a code; for some codes the wiki has additional pages per model (e.g. `h2`), which the adapter cannot know without a full code list.
