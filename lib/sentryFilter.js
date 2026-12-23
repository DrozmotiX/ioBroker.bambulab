'use strict';

/** Reports per adapter start; the reports of a printer arrive every second, so one bug could flood Sentry */
const MAX_EVENTS_PER_RUN = 50;

const MISSING_ATTRIBUTE = /^(State attribute definition missing for '[^']*') with value '[\s\S]*' (\(type: \w+\))$/;

/** @type {[RegExp, string][]} */
const PERSONAL_DATA = [
    [/\beyJ[\w-]+(?:\.[\w-]+)+/g, '<token>'],
    [/\bBearer\s+[^\s"',]+/gi, 'Bearer <token>'],
    [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>'],
    [/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '<ip>'],
    // serial numbers of Bambu printers: 15 upper-case letters and digits
    [/(?<![A-Za-z0-9])(?=[A-Z0-9]*\d)[A-Z0-9]{15}(?![A-Za-z0-9])/g, '<serial>'],
    [/((?:\/home|\/Users|[A-Za-z]:\\Users)[\\/])[^\\/\s:'"]+/g, '$1<user>'],
];

/**
 * Remove personal data from a text. The value of an unknown printer field is dropped completely,
 * it can be anything, for example the name of a print or of the WLAN.
 *
 * @param {string} text - message or path
 * @returns {string} text without personal data
 */
function cleanText(text) {
    let result = text.replace(MISSING_ATTRIBUTE, '$1 $2');
    for (const [pattern, replacement] of PERSONAL_DATA) {
        result = result.replace(pattern, replacement);
    }
    return result;
}

/**
 * Clean all strings of a value, nested objects and arrays included
 *
 * @param {any} value - part of a Sentry event
 * @returns {any} cleaned copy
 */
function cleanDeep(value) {
    if (typeof value === 'string') {
        return cleanText(value);
    }
    if (Array.isArray(value)) {
        return value.map(cleanDeep);
    }
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cleanDeep(item)]));
    }
    return value;
}

/**
 * Create the event processor: removes personal data and sends every error only once per adapter start
 *
 * @returns {(event: Record<string, any>) => Record<string, any> | null} Sentry event processor
 */
function createEventProcessor() {
    const sent = new Set();

    return event => {
        // host name, request data and the log/HTTP history before the error (contains IP addresses)
        delete event.server_name;
        delete event.request;
        delete event.breadcrumbs;

        for (const key of ['message', 'logentry', 'exception', 'extra']) {
            if (event[key] !== undefined) {
                event[key] = cleanDeep(event[key]);
            }
        }

        const exception = event.exception?.values?.[0];
        const frame = exception?.stacktrace?.frames?.at(-1);
        const id = exception
            ? [exception.type, exception.value, frame?.filename, frame?.lineno].join('|')
            : String(event.message);
        if (sent.has(id) || sent.size >= MAX_EVENTS_PER_RUN) {
            return null;
        }
        sent.add(id);
        return event;
    };
}

/**
 * Add the filter to the Sentry plugin of js-controller. Does nothing when Sentry is not configured
 * or switched off by the user.
 *
 * @param {any} adapter - adapter instance
 * @returns {boolean} true if the filter is active
 */
function installSentryFilter(adapter) {
    const sentry = adapter.getPluginInstance?.('sentry')?.getSentryObject?.();
    const client = sentry?.getClient?.();
    if (!client) {
        return false;
    }
    client.addEventProcessor(createEventProcessor());
    return true;
}

module.exports = { MAX_EVENTS_PER_RUN, cleanText, createEventProcessor, installSentryFilter };
