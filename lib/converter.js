/**
 * Parse fan speed value
 *
 * @param {any} value - The fan speed value to parse
 */
function fanSpeed(value) {
    switch (value) {
        case '0':
            value = 0;
            break;

        case '1':
            value = 10;
            break;

        case '2':
            value = 20;
            break;

        case '3':
            value = 30;
            break;

        case '4':
            value = 30;
            break;

        case '5':
            value = 40;
            break;

        case '6':
            value = 40;
            break;

        case '7':
            value = 50;
            break;

        case '8':
            value = 60;
            break;

        case '9':
            value = 70;
            break;

        case '10':
            value = 80;
            break;

        case '11':
            value = 90;
            break;

        case '12':
            value = 100;
            break;
    }

    return value;
}

/**
 * Parse stage value
 *
 * @param {any} value - The stage value to parse
 */
function stageParser(value) {
    switch (value) {
        case -2:
            return 'Offline';
        case -1:
            return 'Idle';
        case 0:
            return 'Printing'; // idle or printing
        case 1:
            return 'Auto bed leveling';
        case 2:
            return 'Heatbed preheating';
        case 3:
            return 'Sweeping XY mech mode';
        case 4:
            return 'Changing filament';
        case 5:
            return 'M400 pause';
        case 6:
            return 'Paused due to filament runout';
        case 7:
            return 'Heating hotend';
        case 8:
            return 'Calibrating extrusion';
        case 9:
            return 'Scanning bed surface';
        case 10:
            return 'Inspecting first layer';
        case 11:
            return 'Identifying build plate type';
        case 12:
            return 'Calibrating Micro Lidar';
        case 13:
            return 'Homing toolhead';
        case 14:
            return 'Cleaning nozzle tip';
        case 15:
            return 'Checking extruder temperature';
        case 16:
            return 'Printing was paused by the user';
        case 17:
            return 'Pause of front cover falling';
        case 18:
            return 'Calibrating the micro lidar';
        case 19:
            return 'Calibrating extrusion flow';
        case 20:
            return 'Paused due to nozzle temperature malfunction';
        case 21:
            return 'Paused due to heat bed temperature malfunction';
        // 22-82: newer firmware and models (P2S, X2D, H2C, H3C), names as in ha-bambulab (#322)
        case 22:
            return 'Unloading filament';
        case 23:
            return 'Paused due to skipped step';
        case 24:
            return 'Loading filament';
        case 25:
            return 'Calibrating motor noise';
        case 26:
            return 'Paused due to AMS lost';
        case 27:
            return 'Paused due to low speed of the heatbreak fan';
        case 28:
            return 'Paused due to chamber temperature control error';
        case 29:
            return 'Cooling chamber';
        case 30:
            return 'Paused by the user G-code';
        case 31:
            return 'Motor noise showoff';
        case 32:
            return 'Paused due to filament covering the nozzle';
        case 33:
            return 'Paused due to cutter error';
        case 34:
            return 'Paused due to first layer error';
        case 35:
            return 'Paused due to nozzle clog';
        case 36:
            return 'Checking absolute accuracy before calibration';
        case 37:
            return 'Absolute accuracy calibration';
        case 38:
            return 'Checking absolute accuracy after calibration';
        case 39:
            return 'Calibrating nozzle offset';
        case 40:
            return 'Bed leveling at high temperature';
        case 41:
            return 'Checking quick release';
        case 42:
            return 'Checking door and cover';
        case 43:
            return 'Laser calibration';
        case 44:
            return 'Checking platform';
        case 45:
            return 'Checking BirdsEye camera position';
        case 46:
            return 'Calibrating BirdsEye camera';
        case 47:
            return 'Bed leveling phase 1';
        case 48:
            return 'Bed leveling phase 2';
        case 49:
            return 'Heating chamber';
        case 50:
            return 'Cooling heatbed';
        case 51:
            return 'Printing calibration lines';
        case 52:
            return 'Checking material';
        case 53:
            return 'Calibrating live view camera';
        case 54:
            return 'Waiting for heatbed temperature';
        case 55:
            return 'Checking material position';
        case 56:
            return 'Calibrating cutter model offset';
        case 57:
            return 'Measuring surface';
        case 58:
            return 'Thermal preconditioning';
        case 59:
            return 'Homing blade holder';
        case 60:
            return 'Calibrating camera offset';
        case 61:
            return 'Calibrating blade holder position';
        case 62:
            return 'Hotend pick and place test';
        case 63:
            return 'Waiting for chamber temperature to equalize';
        case 64:
            return 'Preparing hotend';
        case 65:
            return 'Calibrating nozzle clumping detection';
        case 66:
            return 'Purifying chamber air';
        case 67:
            return 'Measuring rotary attachment';
        case 68:
            return 'Moving toolhead above purge chute';
        case 69:
            return 'Cooling nozzle';
        case 70:
            return 'Moving toolhead to the center of the heatbed';
        case 71:
            return 'Active arc fitting';
        case 72:
            return 'Detecting hotend type';
        case 73:
            return 'Detecting build plate alignment';
        case 74:
            return 'Detecting foreign objects on the heatbed surface';
        case 75:
            return 'Detecting foreign objects under the heatbed';
        case 76:
            return 'Pre-extrusion before printing';
        case 77:
            return 'Preparing AMS';
        case 82:
            return 'Stabilizing heatbed';
        case 255:
            return 'Idle'; // P1/P2 series report 255 while idle
        default:
            return value.toString();
    }
}

/**
 * True while the printer works on a job (preparing, printing, paused, calibrating).
 * -2 = offline, -1 = idle (X1), 255 = idle (P1/P2 series).
 *
 * @param {any} stage - raw stg_cur value of the printer
 * @returns {boolean} true if the printer is active
 */
function isActiveStage(stage) {
    return stage != null && stage !== '' && Number(stage) >= 0 && Number(stage) !== 255;
}

/**
 * Parse speed profile value
 *
 * @param {any} value - The speed profile value to parse
 */
function speedProfile(value) {
    if (value === undefined) {
        return '';
    }
    switch (value) {
        case 1:
            return 'Silent';

        case 2:
            return 'Standard';

        case 3:
            return 'Sport';

        case 4:
            return 'Ludicrous';

        default:
            return 'Undefined';
    }
}

/**
 * Parse remaining time value
 *
 * @param {any} value - The remaining time value to parse
 */
function remainingTime(value) {
    const hour = String(Math.floor((value % 3600) / 60)).padStart(2, '0');
    const minute = String(Math.floor(value % 60)).padStart(2, '0');

    value = `${hour}:${minute}`;

    return value;
}

/**
 * Convert decimal to hex two's complement
 *
 * @param {any} decimal - The decimal value to convert
 */
function DecimalHexTwosComplement(decimal) {
    const size = 8;
    let hexadecimal;
    if (decimal >= 0) {
        hexadecimal = decimal.toString(16);

        while (hexadecimal.length % size !== 0) {
            hexadecimal = `${0}${hexadecimal}`;
        }

        return hexadecimal;
    }
    hexadecimal = Math.abs(decimal).toString(16);
    while (hexadecimal.length % size !== 0) {
        hexadecimal = `${0}${hexadecimal}`;
    }

    let output = '';
    for (let i = 0; i < hexadecimal.length; i++) {
        output += (0x0f - parseInt(hexadecimal[i], 16)).toString(16);
    }

    output = (0x01 + parseInt(output, 16)).toString(16);
    return output;
}

module.exports = {
    fanSpeed,
    stageParser,
    isActiveStage,
    speedProfile,
    remainingTime,
    DecimalHexTwosComplement,
};
