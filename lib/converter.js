/**
 * Fan speed reported by the printer (raw step 0–15) as percent in 10 % steps.
 *
 * The printer reports fans in 16 PWM steps, the slicer and the adapter set them in 10 % steps.
 * Rounding up keeps the value stable when the printer alternates between two neighbouring steps
 * (same rule as the Home Assistant integration). Values that are no step number stay unchanged.
 *
 * @param {any} value - raw fan step as reported by the printer (string or number)
 * @returns {any} percent 0–100, or the unchanged value
 */
function fanSpeed(value) {
    if (value === '' || value === null || value === undefined) {
        return value;
    }
    const step = Number(value);
    if (!Number.isInteger(step) || step < 0 || step > 15) {
        return value;
    }
    return Math.ceil((step / 15) * 10) * 10;
}

/**
 * Fan speed entered by the user as percent: whole number in 10 % steps, 0–100.
 *
 * @param {any} value - value written to a control state
 * @returns {number|null} percent 0–100 in 10 % steps, null if the value is no number
 */
function fanPercent(value) {
    if (value === '' || value === null || value === undefined || typeof value === 'boolean') {
        return null;
    }
    const p = Number(value);
    if (!Number.isFinite(p)) {
        return null;
    }
    return Math.max(0, Math.min(100, Math.round(p / 10) * 10));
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
        default:
            return value.toString();
    }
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
 * Remaining print time as "hh:mm". The printer reports mc_remaining_time in minutes,
 * hours are not limited to 24 or 60 (a 75 hour print gives "75:00").
 *
 * @param {any} value - remaining time in minutes
 * @returns {string} remaining time as hh:mm
 */
function remainingTime(value) {
    const total = Math.max(0, Math.floor(Number(value) || 0));
    const hour = String(Math.floor(total / 60)).padStart(2, '0');
    const minute = String(total % 60).padStart(2, '0');
    return `${hour}:${minute}`;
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
    fanPercent,
    stageParser,
    speedProfile,
    remainingTime,
    DecimalHexTwosComplement,
};
