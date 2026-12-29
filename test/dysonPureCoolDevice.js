const t = require('tap');
const { EventEmitter } = require('events');
const hap = require('hap-nodejs');
const { Accessory, Characteristic, Service, uuid } = hap;

// Replaces the MQTT client with a fake client that records the published commands
const mqttClients = [];
const mqttPath = require.resolve('mqtt');
require.cache[mqttPath] = {
  id: mqttPath,
  filename: mqttPath,
  loaded: true,
  exports: {
    connect() {
      const client = new EventEmitter();
      client.connected = true;
      client.commands = [];
      client.publish = (topic, message) => {
        const content = JSON.parse(message);
        if (content.msg === 'STATE-SET') client.commands.push(content.data);
      };
      client.subscribe = (topic, callback) => callback && callback();
      client.end = () => client.emit('end');
      mqttClients.push(client);
      return client;
    },
  },
};
const DysonPureCoolDevice = require('../src/dyson-pure-cool-device');

const characteristicWarnings = [];
class PlatformAccessory extends Accessory {
  constructor(displayName, UUID) {
    super(displayName, UUID);
    this.context = {};
    this.on('characteristic-warning', (warning) => characteristicWarnings.push(warning));
  }
}

// Starts a device with the given cached accessories, like Homebridge does on startup
function startDevice(t, accessories, productType, config) {
  const logs = [];
  const platform = {
    accessories,
    log: { info: (m) => logs.push(m), debug() {}, warn: (m) => logs.push('WARN: ' + m), error: (m) => logs.push('ERROR: ' + m) },
    pluginName: 'homebridge-dyson-pure-cool',
    platformName: 'DysonPureCoolPlatform',
    config: { updateInterval: 60000 },
    UUIDGen: uuid,
    Accessory: PlatformAccessory,
    Characteristic,
    Service,
    api: {
      hap,
      registerPlatformAccessories: (pluginName, platformName, newAccessories) => accessories.push(...newAccessories),
      unregisterPlatformAccessories() {},
      updatePlatformAccessories() {},
    },
  };
  const device = new DysonPureCoolDevice(platform, 'Office', 'XXX-EU-XXXXXXXX', productType, '1.0', 'password', Object.assign({ ipAddress: '127.0.0.1' }, config));
  const mqttClient = mqttClients[mqttClients.length - 1];
  mqttClient.emit('connect');
  t.teardown(() => device.shutdown());
  return { device, logs, mqttClient };
}

// Serializes the accessories to the cache and restores them, like Homebridge does on restart
function restart(accessories) {
  return accessories.map((accessory) => {
    const restored = Accessory.deserialize(JSON.parse(JSON.stringify(Accessory.serialize(accessory))));
    restored.context = JSON.parse(JSON.stringify(accessory.context));
    return restored;
  });
}

function getSwitches(accessories) {
  const switches = {};
  for (const accessory of accessories) {
    for (const service of accessory.services) {
      if (service.UUID === Service.Switch.UUID) switches[service.subtype] = service;
    }
  }
  return switches;
}

function getConfiguredName(service) {
  return service.testCharacteristic(Characteristic.ConfiguredName) ? service.getCharacteristic(Characteristic.ConfiguredName).value : undefined;
}

t.test('New switches are named for the Home app', t => {
  const accessories = [];
  startDevice(t, accessories, '527', { isNightModeEnabled: true, isJetFocusEnabled: true });
  const switches = getSwitches(accessories);
  t.equal(getConfiguredName(switches.NightMode), 'Office Night Mode');
  t.equal(getConfiguredName(switches.JetFocus), 'Office Jet Focus');
  t.same(characteristicWarnings.filter((w) => w.characteristic.UUID === Characteristic.ConfiguredName.UUID), []);
  t.end();
});

t.test('Existing switches and names changed in the Home app are kept', async t => {
  const accessories = [];
  const first = startDevice(t, accessories, '527', { isNightModeEnabled: true, isJetFocusEnabled: true });
  const switches = getSwitches(accessories);

  // Simulates a switch created by an earlier version of the plugin, which did not set a name
  switches.NightMode.removeCharacteristic(switches.NightMode.getCharacteristic(Characteristic.ConfiguredName));
  await switches.JetFocus.getCharacteristic(Characteristic.ConfiguredName).handleSetRequest('Fan Direction');
  first.device.shutdown();

  const restored = restart(accessories);
  startDevice(t, restored, '527', { isNightModeEnabled: true, isJetFocusEnabled: true });
  const restoredSwitches = getSwitches(restored);
  t.equal(getConfiguredName(restoredSwitches.NightMode), undefined);
  t.equal(getConfiguredName(restoredSwitches.JetFocus), 'Fan Direction');
});

t.test('Switch names can be read while the device is offline', async t => {
  const accessories = [];
  const { device } = startDevice(t, accessories, '527', { isNightModeEnabled: true });
  const nightMode = getSwitches(accessories).NightMode;
  device.isReachable = false;
  await t.rejects(nightMode.getCharacteristic(Characteristic.On).handleGetRequest());
  t.equal(await nightMode.getCharacteristic(Characteristic.ConfiguredName).handleGetRequest(), 'Office Night Mode');
});

t.test('Disabled switches are removed from HomeKit', t => {
  const accessories = [];
  const first = startDevice(t, accessories, '527', { isNightModeEnabled: true, isJetFocusEnabled: true });
  first.device.shutdown();

  const restored = restart(accessories);
  const { logs } = startDevice(t, restored, '527', { isNightModeEnabled: true });
  t.same(Object.keys(getSwitches(restored)), ['NightMode']);
  t.ok(logs.includes('Removing unused switch JetFocus from accessory with serial number XXX-EU-XXXXXXXX.'));
  t.end();
});

t.test('Disabled switches are removed in single accessory mode', t => {
  const accessories = [];
  const first = startDevice(t, accessories, '527', { isSingleAccessoryModeEnabled: true, isNightModeEnabled: true });
  t.same(accessories.map((a) => a.context.kind), ['AirPurifierAccessory']);
  t.same(Object.keys(getSwitches(accessories)), ['NightMode']);
  first.device.shutdown();

  const restored = restart(accessories);
  startDevice(t, restored, '527', { isSingleAccessoryModeEnabled: true });
  t.same(Object.keys(getSwitches(restored)), []);
  t.end();
});

t.test('Leaving single accessory mode removes switches from the old host', t => {
  const accessories = [];
  const first = startDevice(t, accessories, '527', {
    isSingleAccessoryModeEnabled: true, isJetFocusEnabled: true, isNightModeEnabled: true,
  });
  t.same(Object.keys(getSwitches(accessories)), ['NightMode', 'JetFocus']);
  first.device.shutdown();

  const restored = restart(accessories);
  const purifier = restored.find(a => a.context.kind === 'AirPurifierAccessory');
  startDevice(t, restored, '527', { isJetFocusEnabled: true, isNightModeEnabled: true });
  t.same(Object.keys(getSwitches([purifier])), []);
  const settings = restored.find(a => a.context.kind === 'SwitchAccessory');
  t.same(Object.keys(getSwitches([settings])), ['NightMode', 'JetFocus']);
  t.end();
});

t.test('Leaving single accessory mode with all switches off removes the last switch', t => {
  const accessories = [];
  const first = startDevice(t, accessories, '527', { isSingleAccessoryModeEnabled: true, isJetFocusEnabled: true });
  first.device.shutdown();

  const restored = restart(accessories);
  startDevice(t, restored, '527', {});
  t.same(getSwitches(restored), {});
  t.notOk(restored.some(a => a.context.kind === 'SwitchAccessory'));
  t.end();
});
