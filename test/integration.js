const path = require('node:path');
const { tests } = require('@iobroker/testing');
const { expect } = require('chai');

// Run integration tests - See https://github.com/ioBroker/testing for a detailed explanation and further options
tests.integration(path.join(__dirname, '..'), {
    defineAdditionalTests({ suite }) {
        suite('Migration of the printer in the instance settings (0.5.x) to a device object', getHarness => {
            let harness;
            before(() => {
                harness = getHarness();
            });

            it('creates the device object and empties the instance settings', async function () {
                this.timeout(60000);
                const instanceId = 'system.adapter.bambulab.0';
                const obj = await harness.objects.getObjectAsync(instanceId);
                Object.assign(obj.native, {
                    serial: '01P00A000000001',
                    host: '127.0.0.1',
                    // encryptedNative: js-controller decrypts it for the adapter
                    Password: await harness.objects.encrypt?.('12345678'),
                    printerModel: 'P1-Series',
                    connectionMode: 'lan',
                });
                if (!obj.native.Password) {
                    delete obj.native.Password;
                }
                await harness.objects.setObjectAsync(instanceId, obj);

                await harness.startAdapterAndWait();
                await new Promise(resolve => setTimeout(resolve, 5000));

                const device = await harness.objects.getObjectAsync('bambulab.0.01P00A000000001');
                expect(device, 'device object').to.be.ok;
                expect(device.type).to.equal('device');
                expect(device.native.serial).to.equal('01P00A000000001');
                expect(device.native.host).to.equal('127.0.0.1');
                expect(device.native.printerModel).to.equal('P1-Series');
                expect(device.native.connectionMode).to.equal('lan');

                const after = await harness.objects.getObjectAsync(instanceId);
                expect(after.native.serial).to.equal('');
                expect(after.native.host).to.equal('');

            });
        });

        suite('Several printers as device objects', getHarness => {
            let harness;
            before(() => {
                harness = getHarness();
            });

            it('starts every printer of the device list', async function () {
                this.timeout(60000);
                for (const serial of ['01P00A000000001', '0948AB000000002']) {
                    await harness.objects.setObjectAsync(`bambulab.0.${serial}`, {
                        type: 'device',
                        common: { name: `Printer ${serial}` },
                        native: {
                            serial,
                            host: '127.0.0.1',
                            accessCode: '',
                            printerModel: 'P1-Series',
                            connectionMode: 'lan',
                        },
                    });
                }

                // left over from an earlier print, without the folders above (#345)
                await harness.objects.setObjectAsync('bambulab.0.01P00A000000001.job.stage.0.idx', {
                    type: 'state',
                    common: { name: 'idx', type: 'number', role: 'state', read: true, write: false },
                    native: {},
                });

                await harness.startAdapterAndWait();
                await new Promise(resolve => setTimeout(resolve, 5000));

                const stage = await harness.objects.getObjectAsync('bambulab.0.01P00A000000001.job.stage');
                expect(stage && stage.type, 'job.stage').to.equal('folder');

                for (const serial of ['01P00A000000001', '0948AB000000002']) {
                    const online = await harness.objects.getObjectAsync(`bambulab.0.${serial}.info.online`);
                    expect(online, `${serial}.info.online`).to.be.ok;
                    const state = await harness.states.getStateAsync(`bambulab.0.${serial}.info.online`);
                    expect(state && state.val).to.equal(false);
                    const control = await harness.objects.getObjectAsync(`bambulab.0.${serial}.control`);
                    expect(control, `${serial}.control`).to.equal(null);
                }
                const connection = await harness.states.getStateAsync('bambulab.0.info.connection');
                expect(connection && connection.val).to.equal(false);
            });
        });
    },
});
