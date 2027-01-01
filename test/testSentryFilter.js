const { expect } = require('chai');
const { MAX_EVENTS_PER_RUN, cleanText, createEventProcessor, installSentryFilter } = require('../lib/sentryFilter');

const exceptionEvent = (value, lineno = 1) => ({
    exception: { values: [{ type: 'Error', value, stacktrace: { frames: [{ filename: '/opt/a.js', lineno }] } }] },
});

describe('Sentry filter', () => {
    it('removes addresses, serial numbers, tokens, mail addresses and user names', () => {
        const text = cleanText(
            'connect 192.168.1.20:8883 bambulab.0.01S00A123456789.print me@example.com ' +
                'Bearer abc.def eyJhbGciOi.eyJzdWIi.c2ln /home/john/x.js C:\\Users\\Jane\\x.js',
        );
        expect(text).to.equal(
            'connect <ip>:8883 bambulab.0.<serial>.print <email> ' +
                'Bearer <token> <token> /home/<user>/x.js C:\\Users\\<user>\\x.js',
        );
    });

    it('keeps normal error texts', () => {
        const text = "Cannot read properties of undefined (reading 'ams_exist_bits') ERR_INVALID_ARG_TYPE";
        expect(cleanText(text)).to.equal(text);
    });

    it('drops the value of unknown printer fields', () => {
        expect(
            cleanText("State attribute definition missing for 'new_field' with value 'gift\nfor 'Eva'' (type: string)"),
        ).to.equal("State attribute definition missing for 'new_field' (type: string)");
    });

    it('removes host name, request and breadcrumbs and cleans exceptions and extras', () => {
        const event = createEventProcessor()({
            ...exceptionEvent('no answer from 10.0.0.5'),
            server_name: 'my-host',
            request: { url: 'http://10.0.0.5' },
            breadcrumbs: [{ message: 'http://10.0.0.5' }],
            extra: { list: ['10.0.0.5'], count: 3 },
            user: { id: 'installation-id' },
        });
        expect(event).to.not.have.any.keys('server_name', 'request', 'breadcrumbs');
        expect(event.exception.values[0].value).to.equal('no answer from <ip>');
        expect(event.extra).to.deep.equal({ list: ['<ip>'], count: 3 });
        expect(event.user).to.deep.equal({ id: 'installation-id' });
    });

    it('sends the same error only once, other errors still pass', () => {
        const processEvent = createEventProcessor();
        expect(processEvent(exceptionEvent('a'))).to.be.an('object');
        expect(processEvent(exceptionEvent('b'))).to.be.an('object');
        expect(processEvent(exceptionEvent('a'))).to.equal(null);
        expect(processEvent(exceptionEvent('a', 2))).to.be.an('object');
    });

    it('limits the number of reports per start', () => {
        const processEvent = createEventProcessor();
        let sent = 0;
        for (let i = 0; i < MAX_EVENTS_PER_RUN + 20; i++) {
            sent += processEvent({ message: `message ${i}` }) ? 1 : 0;
        }
        expect(sent).to.equal(MAX_EVENTS_PER_RUN);
    });

    it('is only installed when the Sentry plugin is active', () => {
        const processors = [];
        const client = { addEventProcessor: processor => processors.push(processor) };
        const adapterWith = sentry => ({ getPluginInstance: () => ({ getSentryObject: () => sentry }) });
        expect(installSentryFilter({})).to.equal(false);
        expect(installSentryFilter({ getPluginInstance: () => null })).to.equal(false);
        expect(installSentryFilter(adapterWith(undefined))).to.equal(false);
        expect(installSentryFilter(adapterWith({ getClient: () => client }))).to.equal(true);
        expect(processors).to.have.length(1);
    });
});
