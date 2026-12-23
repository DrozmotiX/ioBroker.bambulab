'use strict';

/**
 * Bambu Lab Cloud (Login + MQTT-Broker-Parameter).
 *
 * Warum diese Datei?
 * - LAN: Drucker-IP + LAN-Token am Gerät.
 * - Cloud: Bambu-Konto → Access-Token → MQTT (Drucker darf im normalen Cloud-Modus bleiben).
 *
 * Login-Wege (Cloud):
 * 1) Gespeichertes cloudAccessToken (JWT)
 * 2) E-Mail + Passwort (wenn du in der App ein Bambu-Passwort gesetzt hast)
 * 3) E-Mail + 6-stelliger Code (typisch bei Google/OAuth – ohne Bambu-Passwort)
 */

const { default: axios } = require('axios');
const { version } = require('../package.json');

/** API-Endpunkte (Global vs. China). */
const URLS = {
    global: {
        login: 'https://api.bambulab.com/v1/user-service/user/login',
        emailCode: 'https://api.bambulab.com/v1/user-service/user/sendemail/code',
        preference: 'https://api.bambulab.com/v1/design-user-service/my/preference',
        filaments: 'https://api.bambulab.com/v1/design-user-service/my/filament/v2',
        tasks: 'https://api.bambulab.com/v1/user-service/my/tasks',
        mqttHost: 'us.mqtt.bambulab.com',
    },
    china: {
        login: 'https://api.bambulab.cn/v1/user-service/user/login',
        emailCode: 'https://api.bambulab.cn/v1/user-service/user/sendemail/code',
        preference: 'https://api.bambulab.cn/v1/design-user-service/my/preference',
        filaments: 'https://api.bambulab.cn/v1/design-user-service/my/filament/v2',
        tasks: 'https://api.bambulab.cn/v1/user-service/my/tasks',
        mqttHost: 'cn.mqtt.bambulab.com',
    },
};

/** Mindestabstand zwischen E-Mail-Code-Anforderungen (Bambu + Postfach). Erneut senden: Button cloudRequestEmailCode. */
const EMAIL_CODE_COOLDOWN_MS = 3 * 60 * 1000;

/**
 * The adapter identifies itself. Since 2026-11 Bambu blocks the User-Agent of the slicer plugin
 * (bambu_network_agent/01.09.*, HTTP 403) that was sent before, and asked third-party projects
 * to use their own name (https://github.com/greghesp/ha-bambulab/issues/2244, #336).
 *
 * @returns {Record<string, string>} HTTP headers for the Bambu cloud API
 */
function apiHeaders() {
    return {
        'User-Agent': `ioBroker.bambulab/${version}`,
        accept: 'application/json',
        'Content-Type': 'application/json',
    };
}

function regionKey(region) {
    return region === 'china' ? 'china' : 'global';
}

/** Cloud-Login/MQTT-Fehler mit code für main.js (verifyCodeSent, preferenceFailed, …). */
class BambuCloudAuthError extends Error {
    /**
     * @param {string} message Log-Text
     * @param {string} code Kurz-Code für Handler
     * @param {object} [extra] Zusatzfelder (z. B. cloudAccessTokenFromLogin)
     */
    constructor(message, code, extra = {}) {
        super(message);
        this.name = 'BambuCloudAuthError';
        this.code = code;
        Object.assign(this, extra);
    }
}

/**
 * Bambu-MQTT-User ist immer u_<Ziffern> – auch aus reiner User-ID bauen.
 *
 * @param value
 */
function normalizeMqttUsername(value) {
    if (value === undefined || value === null) {
        return null;
    }
    const s = String(value).trim();
    if (/^u_\d+$/.test(s)) {
        return s;
    }
    if (/^\d+$/.test(s)) {
        return `u_${s}`;
    }
    return null;
}

/**
 * Manche Login-Antworten liefern uid/username direkt – spart den Preference-Aufruf.
 *
 * @param data
 */
function mqttUsernameHintFromLoginData(data) {
    if (!data || typeof data !== 'object') {
        return null;
    }
    const direct = [data.mqttUsername, data.mqtt_username, data.username, data.userName];
    for (const field of direct) {
        const normalized = normalizeMqttUsername(field);
        if (normalized) {
            return normalized;
        }
    }
    const uid = data.uid ?? data.user_id ?? data.userId ?? data.id;
    return normalizeMqttUsername(uid);
}

function loginResultFromApiData(data) {
    const accessToken = data && data.accessToken;
    if (!accessToken) {
        return null;
    }
    return {
        accessToken,
        mqttUsernameHint: mqttUsernameHintFromLoginData(data),
    };
}

async function postJson(url, body, validate400 = false) {
    const response = await axios.post(url, body, {
        headers: apiHeaders(),
        timeout: 30000,
        validateStatus: status => (validate400 ? status < 500 : status < 500),
    });
    return response;
}

/**
 * Bambu schickt einen 6-stelligen Code an die Konto-E-Mail (Login ohne Passwort).
 *
 * @param email
 * @param region
 * @param log
 */
async function requestEmailLoginCode(email, region = 'global', log) {
    const logFn = typeof log === 'function' ? log : () => {};
    const urls = URLS[regionKey(region)];
    const body = { email, type: 'codeLogin' };
    let response;
    try {
        response = await postJson(urls.emailCode, body);
    } catch (err) {
        throw new BambuCloudAuthError(`E-Mail-Code anfordern fehlgeschlagen: ${err.message}`, 'network');
    }
    const data = response.data || {};
    if (response.status >= 400 || data.success === false) {
        throw new BambuCloudAuthError(
            `Bambu sendemail/code abgelehnt (HTTP ${response.status}): ${JSON.stringify(data).substring(0, 200)}`,
            'emailCodeFailed',
        );
    }
    logFn(
        'info',
        `Bambu API: verification e-mail for ${email} requested (HTTP ${response.status}). Check inbox and spam (one mail per request).`,
    );
}

/**
 * Login mit E-Mail + 6-stelligem Code (nach requestEmailLoginCode).
 *
 * @param email
 * @param code
 * @param region
 */
async function loginWithEmailCode(email, code, region = 'global') {
    const urls = URLS[regionKey(region)];
    const body = { account: email, code: String(code).trim() };

    let response;
    try {
        response = await postJson(urls.login, body, true);
    } catch (err) {
        throw new BambuCloudAuthError(`Cloud-Login (Code) Netzwerkfehler: ${err.message}`, 'network');
    }

    const data = response.data || {};
    if (response.status === 200 && data.accessToken) {
        return loginResultFromApiData(data);
    }
    if (response.status === 400 && data.code === 2) {
        throw new BambuCloudAuthError('E-mail code is wrong – please check it and enter it again.', 'codeIncorrect');
    }
    if (response.status === 400 && data.code === 1) {
        await requestEmailLoginCode(email, region);
        throw new BambuCloudAuthError(
            'E-mail code expired – Bambu sent a new e-mail automatically. Check inbox/spam, enter the new code, save, restart the instance.',
            'verifyCodeSent',
        );
    }

    throw new BambuCloudAuthError(
        `Cloud-Login (Code) fehlgeschlagen (HTTP ${response.status}): ${JSON.stringify(data).substring(0, 200)}`,
        'login',
    );
}

/**
 * Login mit E-Mail + Passwort (nur wenn du in der Bambu-App ein Passwort gesetzt hast).
 *
 * @param email
 * @param password
 * @param region
 */
async function loginWithPassword(email, password, region = 'global') {
    const urls = URLS[regionKey(region)];
    const body = { account: email, password, apiError: '' };

    let response;
    try {
        response = await postJson(urls.login, body);
    } catch (err) {
        throw new BambuCloudAuthError(`Cloud login network error: ${err.message}`, 'network');
    }

    const data = response.data || {};

    const loginResult = loginResultFromApiData(data);
    if (loginResult) {
        return loginResult;
    }

    const loginType = data.loginType;
    if (loginType === 'verifyCode') {
        await requestEmailLoginCode(email, region);
        throw new BambuCloudAuthError(
            'Bambu asks for an e-mail code: the code was requested. Enter it in "Cloud E-Mail verification code", save, restart the adapter.',
            'verifyCodeSent',
        );
    }
    if (loginType === 'tfa') {
        throw new BambuCloudAuthError(
            'Bambu asks for 2FA for this account – not supported by the adapter yet. Workaround: use the e-mail code login, or switch off 2FA in the Bambu app and use the password login.',
            'tfa',
        );
    }

    throw new BambuCloudAuthError(
        `Cloud login failed (HTTP ${response.status}): ${JSON.stringify(data).substring(0, 200)}`,
        'login',
    );
}

function decodeJwtPayload(accessToken) {
    const parts = accessToken.split('.');
    if (parts.length !== 3) {
        return null;
    }
    try {
        let payload = parts[1];
        payload += '='.repeat((4 - (payload.length % 4)) % 4);
        return JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
    } catch {
        return null;
    }
}

/**
 * JWT abgelaufen? (kleine Toleranz gegen Uhr-Abweichung)
 *
 * @param accessToken
 */
function isAccessTokenExpired(accessToken) {
    const json = decodeJwtPayload(accessToken);
    if (!json || json.exp == null) {
        return false;
    }
    return Date.now() / 1000 > Number(json.exp) - 30;
}

/**
 * Tage bis JWT abläuft (null = kein exp im Token, 0 = abgelaufen).
 * Für Log-Hinweis vor Phase-3-Re-Login – kein automatischer Refresh (Bambu-API unklar).
 *
 * @param accessToken
 */
function accessTokenDaysUntilExpiry(accessToken) {
    const json = decodeJwtPayload(accessToken);
    if (!json || json.exp == null) {
        return null;
    }
    const secLeft = Number(json.exp) - Date.now() / 1000;
    if (secLeft <= 0) {
        return 0;
    }
    return Math.ceil(secLeft / 86400);
}

/**
 * MQTT-User u_<id> aus JWT (wie Home Assistant pybambu).
 * Viele Tokens haben nur username; neuere manchmal uid / user_id.
 * Preference-API ist Fallback (kann 401 liefern, obwohl MQTT noch ging).
 *
 * @param {string} accessToken Bambu JWT
 */
function mqttUsernameFromJwt(accessToken) {
    const json = decodeJwtPayload(accessToken);
    if (!json) {
        return null;
    }
    if (typeof json.username === 'string') {
        const fromName = normalizeMqttUsername(json.username);
        if (fromName) {
            return fromName;
        }
    }
    if (typeof json.sub === 'string') {
        const fromSub = normalizeMqttUsername(json.sub);
        if (fromSub) {
            return fromSub;
        }
    }
    const uid = json.uid ?? json.user_id ?? json.userId ?? json.id;
    return normalizeMqttUsername(uid);
}

/**
 * Gespeicherter MQTT-User aus letztem erfolgreichen Login (Preference-API liefert nach Neustart oft 401).
 *
 * @param config
 */
function storedMqttUsername(config) {
    const u = (config && config.cloudMqttUsername) || '';
    const trimmed = String(u).trim();
    return /^u_\d+$/.test(trimmed) ? trimmed : null;
}

function cloudUserIdFromMqttUsername(username) {
    if (typeof username === 'string' && /^u_\d+$/.test(username)) {
        return username.replace(/^u_/, '');
    }
    return null;
}

async function fetchMqttUsernameFromPreference(accessToken, region = 'global') {
    const urls = URLS[regionKey(region)];
    let response;
    try {
        response = await axios.get(urls.preference, {
            headers: {
                ...apiHeaders(),
                Authorization: `Bearer ${accessToken}`,
            },
            timeout: 30000,
            validateStatus: status => status < 500,
        });
    } catch (err) {
        throw new BambuCloudAuthError(`Preference-API Netzwerkfehler: ${err.message}`, 'network');
    }

    if (response.status === 401 || response.status === 403) {
        // Login kann ok sein – nur diese Zusatz-API blockiert (Docker/WAF). Nicht als „Token ungültig“ melden.
        throw new BambuCloudAuthError(
            `Bambu preference API rejected the request (HTTP ${response.status}). The login token can still be valid. ` +
                'Enter the MQTT user from MQTTX (field "Username", e.g. u_1234567890) in "Cloud MQTT username", save, restart the instance.',
            'preferenceFailed',
        );
    }
    if (response.status !== 200) {
        throw new BambuCloudAuthError(`Preference-API fehlgeschlagen (HTTP ${response.status})`, 'uid');
    }

    const uid = response.data && response.data.uid;
    if (uid === undefined || uid === null) {
        throw new BambuCloudAuthError('Cloud: user id (uid) not found in the preference API answer', 'uid');
    }
    return `u_${uid}`;
}

/** Rejected request to the cloud API, with the HTTP status. */
class BambuCloudRequestError extends Error {
    /**
     * @param {string} message - log text
     * @param {number} status - HTTP status
     */
    constructor(message, status) {
        super(message);
        this.name = 'BambuCloudRequestError';
        this.status = status;
    }
}

/**
 * Tells a block in front of the API (HTML page) from an answer of the API itself (JSON).
 *
 * @param {unknown} data - body of the rejected request
 * @returns {string} addition for the log, empty if the body says nothing
 */
function describeRejection(data) {
    if (typeof data === 'string' && /<html|cloudflare/i.test(data)) {
        return ', blocked by the web firewall of Bambu';
    }
    if (data && typeof data === 'object') {
        const text = data.error || data.message;
        return typeof text === 'string' && text ? `, ${text.slice(0, 100)}` : '';
    }
    return '';
}

/**
 * Read a list of the Bambu account (Filament Manager or print history).
 *
 * @param {string} accessToken - Bambu JWT
 * @param {string} region - 'global' or 'china'
 * @param {'filaments' | 'tasks'} list - which list to read
 * @param {Record<string, number>} params - query parameters (offset, limit)
 * @returns {Promise<Record<string, any>[]>} entries of the list
 */
async function fetchCloudList(accessToken, region, list, params) {
    const response = await axios.get(URLS[regionKey(region)][list], {
        headers: { ...apiHeaders(), Authorization: `Bearer ${accessToken}` },
        params,
        timeout: 30000,
        validateStatus: () => true,
    });
    if (response.status !== 200) {
        throw new BambuCloudRequestError(
            `Bambu cloud rejected the request for "${list}" (HTTP ${response.status}${describeRejection(response.data)})`,
            response.status,
        );
    }
    if (!response.data || !Array.isArray(response.data.hits)) {
        throw new Error(`unexpected answer of the Bambu cloud for "${list}"`);
    }
    return response.data.hits;
}

/**
 * Ermittelt MQTT-Benutzer u_<id> aus JWT, Login, Config oder Preference-API.
 *
 * @param {string} accessToken Bambu JWT
 * @param {string} [region]
 * @param {object} [config] Adapter-native
 * @param {string|null} [loginMqttUsernameHint] aus Login-JSON
 */
async function resolveCloudMqttUsername(accessToken, region = 'global', config = {}, loginMqttUsernameHint = null) {
    const fromJwt = mqttUsernameFromJwt(accessToken);
    if (fromJwt) {
        return fromJwt;
    }
    const fromLogin = normalizeMqttUsername(loginMqttUsernameHint);
    if (fromLogin) {
        return fromLogin;
    }
    const fromStore = storedMqttUsername(config);
    if (fromStore) {
        return fromStore;
    }
    const storedUid = (config.cloudUserId || '').trim();
    if (/^\d+$/.test(storedUid)) {
        return `u_${storedUid}`;
    }
    return fetchMqttUsernameFromPreference(accessToken, region);
}

/**
 * Numerische Bambu-user_id für MQTT-Befehle (pushall).
 *
 * @param accessToken
 * @param region
 * @param config
 * @param mqttUsername
 */
async function resolveCloudUserId(accessToken, region = 'global', config = {}, mqttUsername = null) {
    const fromJwt = cloudUserIdFromMqttUsername(mqttUsernameFromJwt(accessToken));
    if (fromJwt) {
        return fromJwt;
    }
    const storedUid = (config.cloudUserId || '').trim();
    if (storedUid && /^\d+$/.test(storedUid)) {
        return storedUid;
    }
    const fromUser = cloudUserIdFromMqttUsername(mqttUsername || storedMqttUsername(config));
    if (fromUser) {
        return fromUser;
    }
    const username = mqttUsername || (await resolveCloudMqttUsername(accessToken, region, config));
    return cloudUserIdFromMqttUsername(username);
}

/**
 * Cloud-MQTT-Verbindung vorbereiten (Login + Broker-URL).
 *
 * @param config
 * @param log
 */
async function buildCloudMqttConnect(config, log) {
    const region = config.cloudRegion || 'global';
    const email = (config.cloudEmail || '').trim();
    const loginMethod = config.cloudLoginMethod || 'emailCode';
    let accessToken = (config.cloudAccessToken || '').trim();
    const verifyCode = (config.cloudVerifyCode || '').trim();
    let loginMqttUsernameHint = null;

    if (accessToken && isAccessTokenExpired(accessToken)) {
        log('warn', 'Stored cloud access token has expired (JWT exp).');
        throw new BambuCloudAuthError(
            'Cloud access token expired (JWT) – empty the field "Cloud access token", save, restart the instance (e-mail code).',
            'tokenInvalid',
        );
    }

    if (!accessToken) {
        if (!email) {
            throw new BambuCloudAuthError('Cloud: Bambu account e-mail (cloudEmail) missing', 'config');
        }

        if (verifyCode) {
            log('info', 'Cloud login with e-mail verification code…');
            const loginResult = await loginWithEmailCode(email, verifyCode, region);
            accessToken = loginResult.accessToken;
            loginMqttUsernameHint = loginResult.mqttUsernameHint;
            log('info', 'Cloud login (e-mail code) successful');
        } else if (loginMethod === 'password') {
            const password = config.cloudPassword || '';
            if (!password) {
                throw new BambuCloudAuthError(
                    'Cloud login method "password": Bambu password missing (set it in the Bambu app under account security, not the Google password).',
                    'config',
                );
            }
            log('info', 'Cloud login at Bambu (password is not logged)…');
            try {
                const loginResult = await loginWithPassword(email, password, region);
                accessToken = loginResult.accessToken;
                loginMqttUsernameHint = loginResult.mqttUsernameHint;
            } catch (err) {
                if (err instanceof BambuCloudAuthError && err.code === 'verifyCodeSent') {
                    log('warn', err.message);
                }
                throw err;
            }
            log('info', 'Cloud login (password) successful');
        } else {
            // emailCode: Standard für Google/OAuth – kein Passwort nötig
            const lastRequest = Number(config.cloudEmailCodeRequestedAt) || 0;
            if (
                !config.forceCloudEmailCodeRequest &&
                lastRequest &&
                Date.now() - lastRequest < EMAIL_CODE_COOLDOWN_MS
            ) {
                const waitMin = Math.ceil((EMAIL_CODE_COOLDOWN_MS - (Date.now() - lastRequest)) / 60000);
                throw new BambuCloudAuthError(
                    `A Bambu e-mail was requested a short time ago – check inbox/spam and enter the last code (save, restart). A new mail only after ${waitMin} min or with the button control.cloudRequestEmailCode of the instance.`,
                    'verifyCodePending',
                );
            }
            log('info', `Requesting Bambu e-mail login code for ${email}…`);
            await requestEmailLoginCode(email, region, log);
            throw new BambuCloudAuthError(
                'An e-mail with a 6-digit code was requested. Check inbox and spam. Enter the code in "Cloud E-Mail verification code", save, restart the instance. No second mail until the code expired or control.cloudRequestEmailCode was pressed.',
                'verifyCodeSent',
            );
        }
    }

    let username;
    try {
        username = await resolveCloudMqttUsername(accessToken, region, config, loginMqttUsernameHint);
    } catch (err) {
        // Frisch eingeloggtes Token mitgeben – main.js kann es speichern, ohne erneuten E-Mail-Code.
        if (err instanceof BambuCloudAuthError && err.code === 'preferenceFailed') {
            throw new BambuCloudAuthError(err.message, 'preferenceFailed', {
                cloudAccessTokenFromLogin: accessToken,
            });
        }
        throw err;
    }
    const host = URLS[regionKey(region)].mqttHost;

    const cloudUserId = await resolveCloudUserId(accessToken, region, config, username);

    return {
        url: `mqtts://${host}:8883`,
        options: {
            username,
            password: accessToken,
            reconnectPeriod: 30000, // ms (was 30 = 30 ms reconnect storm)
            rejectUnauthorized: true,
        },
        accessToken,
        cloudUserId,
        mqttUsername: username,
    };
}

/**
 * LAN-MQTT am Drucker (bblp + LAN-Token).
 *
 * @param {object} config Adapter-native
 */
function buildLanMqttConnect(config) {
    const host = (config.host || '').trim();
    if (!host) {
        throw new Error('LAN mode: printer IP address (host) missing');
    }
    return {
        url: `mqtts://${host}:8883`,
        options: {
            username: 'bblp',
            password: config.Password,
            reconnectPeriod: 30000, // ms (was 30 = 30 ms reconnect storm)
            rejectUnauthorized: false,
            // P2S firmware 01.02.00.00 never answers a TLS 1.3 ClientHello, the handshake hangs
            // until timeout. TLS 1.2 is answered by all models (same cap as ha-bambulab, #275).
            maxVersion: 'TLSv1.2',
        },
    };
}

/**
 * Wählt LAN- oder Cloud-MQTT-Verbindung.
 *
 * @param {object} config Adapter-native
 * @param {Function} log log(level, msg)
 */
async function buildMqttConnect(config, log) {
    const mode = config.connectionMode || 'lan';
    if (mode === 'cloud') {
        return buildCloudMqttConnect(config, log);
    }
    return buildLanMqttConnect(config);
}

module.exports = {
    BambuCloudAuthError,
    buildMqttConnect,
    buildCloudMqttConnect,
    buildLanMqttConnect,
    loginWithPassword,
    loginWithEmailCode,
    requestEmailLoginCode,
    BambuCloudRequestError,
    fetchCloudList,
    resolveCloudUserId,
    isAccessTokenExpired,
    accessTokenDaysUntilExpiry,
    normalizeMqttUsername,
    mqttUsernameFromJwt,
    mqttUsernameHintFromLoginData,
    resolveCloudMqttUsername,
};
