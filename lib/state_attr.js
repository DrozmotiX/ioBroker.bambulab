const state_attrb = {
    flag: { name: 'Module flags', type: 'number', role: 'value' },
    hw_ver: { name: 'Hardware version', type: 'string', role: 'text' },
    loader_ver: { name: 'Loader version', type: 'string', role: 'text' },
    name: { name: 'Module name', type: 'string', role: 'text' },
    product_name: { name: 'Product name', type: 'string', role: 'text' },
    sw_ver: { name: 'Software version', type: 'string', role: 'text' },
    visible: { name: 'Module visible', type: 'boolean', role: 'indicator' },
    cooling_fan_speed: {
        name: 'Cooling fan Speed',
        modify: ['TOINTEGER'],
        type: 'number',
        unit: '%',
        role: 'level',
        write: true,
    },
    heatbreak_fan_speed: {
        name: 'Heatbreak fan Speed',
        modify: ['TOINTEGER'],
        type: 'number',
        unit: '%',
        role: 'level',
        write: true,
    },
    big_fan1_speed: {
        name: 'AUX Fan 1 Speed',
        modify: ['TOINTEGER'],
        type: 'number',
        unit: '%',
        role: 'level',
        write: true,
    },
    big_fan2_speed: {
        name: 'Chamber fan speed',
        modify: ['TOINTEGER'],
        type: 'number',
        unit: '%',
        role: 'level',
        write: true,
    },
    mc_remaining_time: {
        name: 'Print job time remaining (HH:MM)',
        type: 'string',
        role: 'value.time',
    },
    // H2D: MQTT-Feld heißt print_time, meint aber Gesamt-Nutzungsdauer (h), nicht den aktuellen Job
    print_time: {
        name: 'Total usage hours (device)',
        type: 'number',
        role: 'value',
        unit: 'h',
    },
    // Legacy/optional MQTT key — echte Fertigzeit wird als finishTime (ISO) in main.js gesetzt.
    lower_limit: {
        name: 'Lower limit (vendor)',
        type: 'string',
        role: 'value',
    },
    finishTime: {
        name: 'Expected Finish Time of current print',
        type: 'string',
        role: 'value.time',
    },
    finishTimeLocal: {
        name: 'Expected finish time of current print (local time HH:mm)',
        type: 'string',
        role: 'text',
    },
    stg_cur: {
        name: 'Stage Parser',
        type: 'string',
    },
    spd_lvl: {
        name: 'Speed Profile',
        type: 'number',
        role: 'level',
        write: true,
        modify: ['TOINTEGER'],
        states: {
            1: 'silent',
            2: 'standard',
            3: 'sport',
            4: 'ludicrous',
        },
    },
    bed_temp: {
        name: 'Bed Temperature',
        type: 'mixed',
        unit: '°C',
        role: 'value.temperature',
        modify: ['TOFLOAT'],
    },
    bed_temper: {
        name: 'Bed current Temperature',
        type: 'number',
        unit: '°C',
        role: 'value.temperature',
        modify: ['TOFLOAT'],
    },
    bed_target_temper: {
        name: 'Bed Target Temperature',
        type: 'number',
        unit: '°C',
        role: 'level.temperature',
        write: true,
        modify: ['TOFLOAT'],
    },
    left_nozzle_temper: {
        name: 'Left nozzle current temperature',
        type: 'number',
        unit: '°C',
        role: 'value.temperature',
    },
    left_nozzle_target_temper: {
        name: 'Left nozzle target temperature',
        type: 'number',
        unit: '°C',
        role: 'value.temperature',
    },
    right_nozzle_temper: {
        name: 'Right nozzle current temperature',
        type: 'number',
        unit: '°C',
        role: 'value.temperature',
    },
    right_nozzle_target_temper: {
        name: 'Right nozzle target temperature',
        type: 'number',
        unit: '°C',
        role: 'value.temperature',
    },
    chamber_temper: {
        name: 'Chamber Temperature',
        type: 'number',
        unit: '°C',
        role: 'value.temperature',
        modify: ['TOFLOAT'],
    },
    chamber_target_temper: {
        name: 'Chamber target temperature',
        type: 'number',
        unit: '°C',
        role: 'value.temperature',
    },
    nozzle_temper: {
        name: 'Nozzle current Temperature',
        type: 'number',
        unit: '°C',
        role: 'value.temperature',
        modify: ['TOFLOAT'],
    },
    nozzle_target_temper: {
        name: 'Nozzle target Temperature',
        type: 'number',
        unit: '°C',
        write: true,
        role: 'level.temperature',
        modify: ['TOFLOAT'],
    },
    mc_percent: {
        name: 'Printjob finish in percent',
        type: 'number',
        unit: '%',
        write: false,
        role: 'level',
        modify: ['TOFLOAT'],
    },
    mc_print_line_number: {
        name: 'Printjob line number',
        type: 'mixed',
        write: false,
        role: 'value',
        modify: ['TOINTEGER'],
    },
    lightChamber: {
        name: 'Chamber Light',
        type: 'boolean',
        role: 'switch.light',
        read: true,
        write: true,
        def: false,
        // H2D: Adapter schaltet chamber_light + chamber_light2 gemeinsam (main.js)
    },
    lightWorkHead: {
        name: 'Work light',
        type: 'boolean',
        role: 'switch.light',
        read: true,
        write: true,
        def: false,
        // H2D: Werklicht = heatbed_light per ledctrl (nicht work_light), siehe main.js
    },

    humidity: {
        name: 'Humidity (AMS unit)',
        type: 'string',
        role: 'value.humidity',
    },
    id: {
        name: 'ID',
        type: 'mixed',
        role: 'text',
    },
    temp: {
        name: 'Temperature (AMS unit internal)',
        type: 'mixed',
        role: 'value.temperature',
    },
    bed_temp_type: {
        name: 'Type of bed',
        type: 'string',
        role: 'text',
    },
    cali_idx: {
        name: 'cali_idx',
        type: 'number',
        role: 'value',
    },
    cols: {
        name: 'Color',
        type: 'string',
        role: 'text',
    },
    ctype: {
        name: 'ctype',
        type: 'number',
        role: 'value',
    },
    // RFID-/Profil-Vorgabe pro Spule (nicht die laufende AMS-Trocknung — die ist dry_time an der AMS-Unit).
    drying_temp: {
        name: 'Recommended drying temperature',
        type: 'string',
        role: 'value.temperature',
    },
    drying_time: {
        name: 'Recommended drying duration',
        type: 'string',
        role: 'value',
        unit: 'h',
    },
    nozzle_temp_max: {
        name: 'Maximum nozzle temperature',
        type: 'string',
        role: 'value.temperature',
    },
    nozzle_temp_min: {
        name: 'Minimum nozzle temperature',
        type: 'string',
        role: 'value.temperature',
    },
    // AMS-/vt_tray-Feld: geschätzter Filament-Rest in Prozent (0–100), nicht Druckzeit. -1 = unbekannt (kein RFID o.ä.).
    remain: {
        name: 'Filament remaining',
        type: 'number',
        role: 'value.level',
        unit: '%',
    },
    // Optional berechnet in main.js (handleAMSUnits), falls MQTT kein remain_g liefert: tray_weight × remain / 100.
    remain_g: {
        name: 'Filament remaining (weight)',
        type: 'number',
        role: 'value',
        unit: 'g',
    },
    tag_uid: {
        name: 'Tag UID',
        type: 'string',
        role: 'text',
    },
    tray_color: {
        name: 'Filament color',
        type: 'string',
        role: 'text',
    },
    tray_diameter: {
        name: 'Filament diameter',
        type: 'string',
        role: 'value',
    },
    tray_id_name: {
        name: 'Name of tray ID',
        type: 'string',
        role: 'text',
    },
    tray_info_idx: {
        name: 'Tray IDX information',
        type: 'string',
        role: 'value',
    },
    tray_sub_brands: {
        name: 'Filament Brand',
        type: 'string',
        role: 'text',
    },
    tray_type: {
        name: 'Filament type',
        type: 'string',
        role: 'text',
    },
    tray_uuid: {
        name: 'Filament UUID',
        type: 'string',
        role: 'text',
    },
    tray_weight: {
        name: 'Nominal spool weight (full, RFID)',
        type: 'string',
        role: 'value',
        unit: 'g',
    },
    xcam_info: {
        name: 'Xcam info',
        type: 'string',
        role: 'text',
    },
    ams_exist_bits: {
        name: 'AMS used',
        type: 'string',
        role: 'value',
    },
    insert_flag: {
        name: 'Insert Flag',
        type: 'boolean',
        role: 'indicator',
    },
    power_on_flag: {
        name: 'Power on Flag',
        type: 'boolean',
        role: 'indicator',
    },
    tray_exist_bits: {
        name: 'Filament present',
        type: 'string',
        role: 'value',
    },
    tray_is_bbl_bits: {
        name: 'Filament is bbl',
        type: 'string',
        role: 'value',
    },
    tray_now: {
        name: 'Current used Filament',
        type: 'string',
        role: 'text',
    },
    active_tray: {
        name: 'Active filament slot (AMS x slot y, external spool or empty)',
        type: 'string',
        role: 'text',
    },
    active_filament_type: {
        name: 'Active filament type (e.g. PLA, ABS)',
        type: 'string',
        role: 'text',
    },
    active_filament_color: {
        name: 'Active filament colour (#RRGGBB)',
        type: 'string',
        role: 'text',
    },
    tray_pre: {
        name: 'Previous used Filament',
        type: 'string',
        role: 'text',
    },
    tray_read_done_bits: {
        name: 'Filament initiated',
        type: 'string',
        role: 'value',
    },
    tray_reading_bits: {
        name: 'Filament initiated',
        type: 'string',
        role: 'value',
    },
    tray_tar: {
        name: 'Tray Tar',
        type: 'string',
        role: 'text',
    },
    version: {
        name: 'Version',
        type: 'number',
        role: 'value',
    },
    ams_rfid_statu: {
        name: 'AMS RFID stats',
        type: 'number',
        role: 'value',
    },
    ams_status: {
        name: 'AMS status',
        type: 'number',
        role: 'value',
    },
    attr: {
        name: 'Attribute',
        type: 'number',
        role: 'value',
    },
    aux_part_fan: {
        name: 'AUX part fan active',
        type: 'boolean',
        role: 'indicator',
    },
    cali_version: {
        name: 'Calibration version',
        type: 'number',
        role: 'value',
    },
    code: {
        name: 'Code',
        type: 'number',
        role: 'value',
    },
    command: {
        name: 'Last MQTT command sent to printer',
        type: 'string',
        role: 'text',
    },
    fail_reason: {
        name: 'Command fail reason',
        type: 'string',
        role: 'text',
    },
    fan_gear: {
        name: 'Fan Gear',
        type: 'number',
        role: 'value',
    },
    force_upgrade: {
        name: 'Force Upgrade',
        type: 'boolean',
        role: 'indicator',
    },

    gcode_file: {
        name: 'Current used gcode file',
        type: 'string',
        role: 'text',
    },
    gcode_file_prepare_percent: {
        name: 'gCode file preparation status',
        type: 'string',
        role: 'level',
        unit: '%',
    },
    gcode_start_time: {
        name: 'gCode start time',
        type: 'string',
        role: 'value.time',
    },
    gcode_state: {
        name: 'gCode status',
        type: 'string',
        role: 'text',
    },
    home_flag: {
        name: 'Home Flag',
        type: 'number',
        role: 'indicator',
    },
    hw_switch_state: {
        name: 'Hardware Switch state',
        type: 'number',
        role: 'value',
    },
    ipcam_dev: {
        name: 'IP-Cam present',
        type: 'string',
        role: 'text',
    },
    ipcam_record: {
        name: 'IP-Cam recording',
        type: 'string',
        role: 'text',
    },
    mode_bits: {
        name: 'Mode',
        type: 'number',
        role: 'value',
    },
    resolution: {
        name: 'Camera resolution',
        type: 'string',
        role: 'text',
    },
    rtsp_url: {
        name: 'Camera RTSP stream URL',
        type: 'string',
        role: 'text.url',
    },
    timelapse: {
        name: 'Timelaps activation status',
        type: 'string',
        role: 'text',
    },
    tutk_server: {
        name: 'tutk server active',
        type: 'string',
        role: 'text',
    },
    layer_num: {
        name: 'Current layer',
        type: 'number',
        role: 'value',
        modify: ['TOINTEGER'],
    },
    k: {
        name: 'Flow factor K (filament)',
        type: 'mixed',
        role: 'value',
        modify: ['TOFLOAT'],
    },
    lifecycle: {
        name: 'Lifecycle type',
        type: 'string',
        role: 'text',
    },
    mode: {
        name: 'Modus',
        type: 'mixed',
        role: 'value',
    },
    node: {
        name: 'Node',
        type: 'string',
        role: 'text',
    },
    n: {
        name: 'N',
        type: 'number',
        role: 'value',
    },
    maintain: {
        name: 'Maintain',
        type: 'number',
        role: 'value',
    },
    mc_print_error_code: {
        name: 'Print error code',
        type: 'string',
        role: 'value',
    },
    mc_print_stage: {
        name: 'Print stage',
        type: 'string',
        role: 'text',
    },
    mc_print_sub_stage: {
        name: 'Print sub-stage',
        type: 'number',
        role: 'value',
    },
    mess_production_state: {
        name: 'Production State',
        type: 'string',
        role: 'text',
    },
    msg: {
        name: 'Message',
        type: 'mixed',
        role: 'text',
    },
    nozzle_diameter: {
        name: 'Nozzle_Diameter',
        type: 'string',
        role: 'value',
    },
    nozzle_type: {
        name: 'Nozzle type',
        type: 'string',
        role: 'text',
    },
    ahb: {
        type: 'boolean',
        role: 'indicator',
    },
    ext: {
        type: 'boolean',
        role: 'indicator',
    },
    print_error: {
        name: 'Print error',
        type: 'number',
        role: 'value',
    },
    print_gcode_action: {
        name: 'Print gCode action',
        type: 'number',
        role: 'value',
    },
    print_real_action: {
        name: 'Print real action',
        type: 'number',
        role: 'value',
    },
    print_type: {
        name: 'Print type',
        type: 'string',
        role: 'text',
    },
    profile_id: {
        name: 'Profile ID',
        type: 'string',
        role: 'text',
    },
    project_id: {
        name: 'Project ID',
        type: 'string',
        role: 'text',
    },
    queue_est: {
        name: 'Queue estimate',
        type: 'number',
        role: 'value',
    },
    queue_number: {
        name: 'Queue number',
        type: 'number',
        role: 'value',
    },
    queue_sts: {
        name: 'Queue sts',
        type: 'number',
        role: 'value',
    },
    queue_total: {
        name: 'Queue total',
        type: 'number',
        role: 'value',
    },
    sdcard: {
        name: 'SD0Card present',
        type: 'boolean',
        role: 'indicator',
    },
    sequence_id: {
        name: 'Current sequence ID',
        type: 'mixed',
        role: 'text',
    },
    spd_mag: {
        type: 'mixed',
        role: 'level',
        unit: '%',
    },
    stg: {
        name: 'Stage',
        type: 'string',
        role: 'text',
    },
    subtask_id: {
        name: 'Subtask ID',
        type: 'string',
        role: 'text',
    },
    subtask_name: {
        name: 'Subtask name',
        type: 'string',
        role: 'text',
    },
    tray_time: {
        name: 'Recommended drying duration',
        type: 'string',
        role: 'value',
        unit: 'h',
    },
    tray_temp: {
        name: 'Recommended bed temperature (filament)',
        type: 'string',
        role: 'value.temperature',
    },
    task_id: {
        name: 'Task ID',
        type: 'string',
        role: 'text',
    },
    total_layer_num: {
        name: 'Total layers',
        type: 'number',
        role: 'value',
        modify: ['TOINTEGER'],
    },
    ahb_new_version_number: {
        name: 'Printer new version number',
        type: 'string',
        role: 'text',
    },
    ams_new_version_number: {
        name: 'AMS new version number',
        type: 'string',
        role: 'text',
    },
    consistency_request: {
        name: 'Consistent request',
        type: 'boolean',
        role: 'indicator',
    },
    dis_state: {
        type: 'number',
        role: 'value',
    },
    err_code: {
        name: 'Error Code',
        type: 'mixed',
        role: 'value',
    },
    ext_new_version_number: {
        name: 'Extended new version number',
        type: 'string',
        role: 'text',
    },
    idx: {
        name: 'IDx',
        type: 'number',
        role: 'value',
    },
    idx1: {
        name: 'IDx1',
        type: 'number',
        role: 'value',
    },
    mask: {
        name: 'mask',
        type: 'number',
        role: 'value',
    },
    ip: {
        name: 'ip',
        type: 'number',
        role: 'value',
    },
    conf: {
        name: 'conf',
        type: 'number',
        role: 'value',
    },
    fan: {
        name: 'fan',
        type: 'number',
        role: 'value',
    },
    ctt: {
        name: 'ctt',
        type: 'number',
        role: 'value',
    },
    info: {
        name: 'info',
        type: 'mixed',
        role: 'value',
    },
    job_id: {
        name: 'conf',
        type: 'string',
        role: 'text',
    },
    agora_service: {
        name: 'agora_service',
        type: 'string',
        role: 'text',
    },
    ams_exist_bits_raw: {
        name: 'ams_exist_bits_raw',
        type: 'string',
        role: 'value',
    },
    message: {
        name: 'Message',
        type: 'string',
        role: 'text',
    },
    module: {
        name: 'Upgrade module',
        type: 'string',
        role: 'text',
    },
    new_version_state: {
        name: 'New Version State',
        type: 'number',
        role: 'value',
    },
    ota_new_version_number: {
        name: 'New OTA Version number',
        type: 'string',
        role: 'text',
    },
    progress: {
        name: 'Current progress',
        type: 'mixed',
        role: 'level',
        unit: '%',
    },
    sn: {
        name: 'Serial number',
        type: 'string',
        role: 'text',
    },
    status: {
        name: 'Current status',
        type: 'string',
        role: 'text',
    },

    file_size: {
        name: 'Size of gCode file',
        type: 'number',
        role: 'value',
    },
    finish_size: {
        name: 'Finished size',
        type: 'number',
        role: 'value',
    },
    oss_url: {
        name: 'OSS URL',
        type: 'string',
        role: 'text.url',
    },
    speed: {
        name: 'Current speed setting',
        type: 'number',
        role: 'value.speed',
    },
    time_remaining: {
        name: 'Time remaining',
        type: 'number',
        role: 'value.time',
    },
    trouble_id: {
        name: 'Trouble ID',
        type: 'string',
        role: 'text',
    },
    wifi_signal: {
        name: 'Wifi signal strength',
        type: 'string',
        role: 'value',
    },
    allow_skip_parts: {
        name: 'Allow to skip parts',
        type: 'boolean',
        role: 'switch.mode',
    },
    buildplate_marker_detector: {
        name: 'Build plate marker detector enabled',
        type: 'boolean',
        role: 'switch.mode',
    },
    first_layer_inspector: {
        name: 'First layer inspection active',
        type: 'boolean',
        role: 'switch.mode',
    },
    halt_print_sensitivity: {
        name: 'Sensibility setting to stop on error',
        type: 'string',
        role: 'text',
    },
    print_halt: {
        name: 'Stop print if error occurs',
        type: 'boolean',
        role: 'switch.mode',
    },
    printing_monitor: {
        name: 'Print monitoring enabled',
        type: 'boolean',
        role: 'switch.mode',
    },
    spaghetti_detector: {
        name: 'Spaghetti detector enabled',
        type: 'boolean',
        role: 'switch.mode',
    },
    xcam_status: {
        name: 'xCam status',
        type: 'string',
        role: 'text',
    },
    z_bias: {
        name: 'Extruder Z offset',
        type: 'number',
        role: 'value',
    },
    gcode_start_timeFormatted: {
        name: 'G-code job start (formatted)',
        type: 'string',
        role: 'value.time',
    },
    hmsErrors: {
        name: 'HMS error occurred',
        type: 'boolean',
        role: 'indicator.alarm',
    },
    hmsErrorCount: {
        name: 'HMS error counts',
        type: 'number',
        role: 'value',
    },
    t_utc: {
        name: 'UTC time stamp',
        type: 'number',
        role: 'value.time',
    },
    ams_rfid_status: {
        name: 'AMS RFID status',
        type: 'number',
        role: 'value',
    },
    RFID: {
        name: 'RFID',
        type: 'boolean',
        role: 'indicator',
    },
    cur_state_code: {
        name: 'Current state code',
        type: 'number',
        role: 'value',
    },
    doorOpen: {
        name: 'Door indicator',
        type: 'boolean',
        role: 'indicator',
    },
    // Additional state attributes for missing fields
    // AMS-Einheit (z. B. AMS Pro/HT): Rest- oder aktive Trocknungszeit, nicht tray.drying_time (Profil in h).
    dry_time: {
        name: 'AMS drying time remaining',
        type: 'number',
        role: 'value.time',
        unit: 'min',
    },
    humidity_raw: {
        name: 'Humidity raw value',
        type: 'string',
        role: 'value.humidity',
    },
    state: {
        name: 'State',
        type: 'number',
        role: 'value',
    },
    // RFID-Katalog: oft ~330000, skaliert nicht zuverlässig mit Rollengröße — nicht als Rest-Länge interpretieren.
    total_len: {
        name: 'Nominal filament length (catalog)',
        type: 'number',
        role: 'value',
    },
    cali_id: {
        name: 'Calibration ID',
        type: 'number',
        role: 'value',
    },
    cali_stat: {
        name: 'Calibration status',
        type: 'number',
        role: 'value',
    },
    unbind_ams_stat: {
        name: 'Unbind AMS status',
        type: 'number',
        role: 'value',
    },
    ap_err: {
        name: 'Access point error',
        type: 'number',
        role: 'value',
    },
    aux: {
        name: 'Auxiliary information',
        type: 'string',
        role: 'text',
    },
    batch_id: {
        name: 'Batch ID',
        type: 'number',
        role: 'value',
    },
    canvas_id: {
        name: 'Canvas ID',
        type: 'number',
        role: 'value',
    },
    cfg: {
        name: 'Configuration',
        type: 'mixed',
        role: 'text',
    },
    design_id: {
        name: 'Design ID',
        type: 'string',
        role: 'text',
    },
    // Device-related attributes
    modeCur: {
        name: 'Current mode',
        type: 'number',
        role: 'value',
    },
    func: {
        name: 'Function',
        type: 'number',
        role: 'value',
    },
    range: {
        name: 'Range',
        type: 'number',
        role: 'value',
    },
    exist: {
        name: 'Exists',
        type: 'number',
        role: 'indicator',
    },
    diameter: {
        name: 'Diameter',
        type: 'mixed',
        role: 'value',
        unit: 'mm',
        modify: ['TOFLOAT'],
    },
    tm: {
        name: 'Time',
        type: 'number',
        role: 'value.time',
    },
    wear: {
        name: 'Wear',
        type: 'number',
        role: 'value',
    },
    base: {
        name: 'Base',
        type: 'number',
        role: 'value',
    },
    cali2d_id: {
        name: 'Calibration 2D ID',
        type: 'string',
        role: 'text',
    },
    cur_id: {
        name: 'Current ID',
        type: 'string',
        role: 'text',
    },
    mat: {
        name: 'Material',
        type: 'number',
        role: 'value',
    },
    tar_id: {
        name: 'Target ID',
        type: 'mixed',
        role: 'text',
    },
    tar_name: {
        name: 'Target name',
        type: 'string',
        role: 'text',
    },
    // 2D print related attributes
    clock_in: {
        name: 'Clock in',
        type: 'boolean',
        role: 'indicator',
    },
    est_time: {
        name: 'Estimated time',
        type: 'number',
        role: 'value.time',
        unit: 'min',
    },
    print_then: {
        name: 'Print then',
        type: 'boolean',
        role: 'indicator',
    },
    step_type: {
        name: 'Step type',
        type: 'number',
        role: 'value',
    },
    color: {
        name: 'Color',
        type: 'string',
        role: 'text',
    },
    total_time: {
        name: 'Total time (step/job context)',
        type: 'number',
        role: 'value.time',
        unit: 'min',
    },
    cond: {
        name: 'Condition',
        type: 'number',
        role: 'value',
    },
    clock_in_time: {
        name: 'Clock in time',
        type: 'number',
        role: 'value.time',
    },
    left_time: {
        name: 'Left time',
        type: 'number',
        role: 'value.time',
        unit: 'min',
    },
    process: {
        name: 'Process',
        type: 'number',
        role: 'level',
        unit: '%',
    },
    first_confirm: {
        name: 'First confirm',
        type: 'boolean',
        role: 'indicator',
    },
    makeable: {
        name: 'Makeable',
        type: 'boolean',
        role: 'indicator',
    },
    // Missing state definitions reported in issue #180
    idx2: {
        name: 'IDx2',
        type: 'number',
        role: 'value',
    },
    flag3: {
        name: 'Flag3',
        type: 'number',
        role: 'value',
    },
    rfid: {
        name: 'RFID status',
        type: 'boolean',
        role: 'indicator',
    },
    ams_id: {
        name: 'AMS ID',
        type: 'string',
        role: 'text',
    },
    check: {
        name: 'Check status',
        type: 'number',
        role: 'value',
    },
    chip_id: {
        name: 'Chip ID',
        type: 'string',
        role: 'text',
    },
    // H2d printer model specific attributes
    ctrl: {
        name: 'Control parameters',
        type: 'string',
        role: 'text',
    },
    modeId: {
        name: 'Mode ID',
        type: 'number',
        role: 'value',
    },
    off: {
        name: 'Off parameters',
        type: 'string',
        role: 'text',
    },
    subMode: {
        name: 'Sub mode',
        type: 'number',
        role: 'value',
    },
    calib: {
        name: 'Calibration',
        type: 'number',
        role: 'value',
    },
    low_prec: {
        name: 'Low precision mode',
        type: 'boolean',
        role: 'indicator',
    },
    mount: {
        name: 'Mount status',
        type: 'number',
        role: 'value',
    },
    mount_3d: {
        name: '3D mount status',
        type: 'number',
        role: 'value',
    },
    th_temp: {
        name: 'Thermal temperature',
        type: 'number',
        role: 'value.temperature',
        unit: '°C',
        modify: ['TOFLOAT'],
    },
    type: {
        name: 'Type',
        type: 'mixed',
        role: 'text',
    },
    hnow: {
        name: 'Height now',
        type: 'number',
        role: 'value',
        unit: 'mm',
    },
    hpre: {
        name: 'Height previous',
        type: 'number',
        role: 'value',
        unit: 'mm',
    },
    htar: {
        name: 'Height target',
        type: 'number',
        role: 'value',
        unit: 'mm',
    },
    snow: {
        name: 'Speed now',
        type: 'number',
        role: 'value.speed',
    },
    spre: {
        name: 'Speed previous',
        type: 'number',
        role: 'value.speed',
    },
    star: {
        name: 'Speed target',
        type: 'number',
        role: 'value.speed',
    },
    stat: {
        name: 'Status',
        type: 'mixed',
        role: 'value',
    },
    bot_err: {
        name: 'Bottom error',
        type: 'number',
        role: 'value',
    },
    cd: {
        name: 'Countdown',
        type: 'number',
        role: 'value.time',
        unit: 's',
    },
    cd_init: {
        name: 'Countdown initial',
        type: 'number',
        role: 'value.time',
        unit: 's',
    },
    connect_flag: {
        name: 'Connection flag',
        type: 'number',
        role: 'indicator',
    },
    drill_flag: {
        name: 'Drill flag',
        type: 'number',
        role: 'indicator',
    },
    remain_time: {
        name: 'Remaining time',
        type: 'number',
        role: 'value.time',
        unit: 's',
    },
    rm_init: {
        name: 'Remaining time initial',
        type: 'number',
        role: 'value.time',
        unit: 's',
    },
    power: {
        name: 'Power status',
        type: 'number',
        role: 'value',
    },
    err: {
        name: 'Error',
        type: 'string',
        role: 'text',
    },
    file: {
        name: 'Current file',
        type: 'string',
        role: 'text',
    },
    fun: {
        name: 'Function code',
        type: 'string',
        role: 'text',
    },
    brtc_service: {
        name: 'BRTC service status',
        type: 'string',
        role: 'text',
    },
    bs_state: {
        name: 'Base station state',
        type: 'number',
        role: 'value',
    },
    laser_preview_res: {
        name: 'Laser preview resolution',
        type: 'number',
        role: 'value',
    },
    tl_store_hpd_type: {
        name: 'Tool store HPD type',
        type: 'number',
        role: 'value',
    },
    tl_store_path_type: {
        name: 'Tool store path type',
        type: 'number',
        role: 'value',
    },
    job_attr: {
        name: 'Job attributes',
        type: 'number',
        role: 'value',
    },
    lan_task_id: {
        name: 'LAN task ID',
        type: 'string',
        role: 'text',
    },
    mc_action: {
        name: 'Machine control action',
        type: 'number',
        role: 'value',
    },
    mc_err: {
        name: 'Machine control error',
        type: 'number',
        role: 'value',
    },
    mc_stage: {
        name: 'Machine control stage',
        type: 'number',
        role: 'value',
    },
    model_id: {
        name: 'Model ID',
        type: 'string',
        role: 'text',
    },
    percent: {
        name: 'Percentage',
        type: 'number',
        role: 'level',
        unit: '%',
        modify: ['TOFLOAT'],
    },
    plate_cnt: {
        name: 'Plate count',
        type: 'number',
        role: 'value',
    },
    plate_id: {
        name: 'Plate ID',
        type: 'number',
        role: 'value',
    },
    plate_idx: {
        name: 'Plate index',
        type: 'number',
        role: 'value',
    },
    prepare_per: {
        name: 'Preparation percentage',
        type: 'number',
        role: 'level',
        unit: '%',
        modify: ['TOFLOAT'],
    },
    queue: {
        name: 'Queue position',
        type: 'number',
        role: 'value',
    },
    ver: {
        name: 'Version',
        type: 'string',
        role: 'text',
    },
    // Missing state definitions from issue #194
    // "heigh" (without t) is the key the printer really sends, see the log in #194 – do not rename (#308)
    heigh: {
        name: 'Height information',
        type: 'number',
        role: 'value',
        unit: 'mm',
    },
    platform: {
        name: 'Platform information',
        type: 'string',
        role: 'text',
    },
    tool: {
        name: 'Tool configuration',
        type: 'string',
        role: 'text',
    },
    mapping: {
        name: 'Mapping configuration',
        type: 'string',
        role: 'text',
    },
    // Reported by H3C/X2D/P2S firmware (#322); types differ between models, so 'mixed'
    step: {
        name: 'Step',
        type: 'mixed',
        role: 'state',
    },
    print_status: {
        name: 'Print status',
        type: 'mixed',
        role: 'state',
    },
    dry_info: {
        name: 'Drying information',
        type: 'mixed',
        role: 'state',
    },
    info2: {
        name: 'Additional information',
        type: 'mixed',
        role: 'state',
    },
    job: {
        name: 'Job',
        type: 'mixed',
        role: 'state',
    },
    pos: {
        name: 'Position',
        type: 'mixed',
        role: 'state',
    },
    total: {
        name: 'Total',
        type: 'mixed',
        role: 'state',
    },
    used: {
        name: 'Used',
        type: 'mixed',
        role: 'state',
    },
    if_sup: {
        name: 'Interface supported',
        type: 'mixed',
        role: 'state',
    },
    mac: {
        name: 'MAC address',
        type: 'mixed',
        role: 'state',
    },
    retrans: {
        name: 'Retransmissions',
        type: 'mixed',
        role: 'state',
    },
    rtt: {
        name: 'Round trip time',
        type: 'mixed',
        role: 'state',
    },
    manual: {
        name: 'Manual',
        type: 'mixed',
        role: 'state',
    },
    tool_pos: {
        name: 'Tool position',
        type: 'mixed',
        role: 'state',
    },
    zone_dry_info: {
        name: 'Zone drying information',
        type: 'mixed',
        role: 'state',
    },
    zone_id: {
        name: 'Zone ID',
        type: 'mixed',
        role: 'state',
    },
    zone_slots: {
        name: 'Zone slots',
        type: 'mixed',
        role: 'state',
    },
    addr_id: {
        name: 'Address ID',
        type: 'mixed',
        role: 'state',
    },
    base_type: {
        name: 'Base type',
        type: 'mixed',
        role: 'state',
    },
    c_t: {
        name: 'C_T value',
        type: 'mixed',
        role: 'state',
    },
};

module.exports = state_attrb;
