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

const hp04State = { fpwr: 'ON', fdir: 'ON', auto: 'OFF', oson: 'OFF', nmod: 'OFF', rhtm: 'ON', fnst: 'FAN', fnsp: '0003', hmod: 'OFF' };

function sendCurrentState(mqttClient, changes) {
  const productState = Object.assign({}, hp04State, changes);
  mqttClient.emit('message', 'status', Buffer.from(JSON.stringify({ msg: 'CURRENT-STATE', 'product-state': productState })));
}

function sendStateChange(mqttClient, changes) {
  const productState = {};
  for (const [key, value] of Object.entries(hp04State)) productState[key] = [value, value];
  Object.assign(productState, changes);
  mqttClient.emit('message', 'status', Buffer.from(JSON.stringify({ msg: 'STATE-CHANGE', 'product-state': productState })));
}

t.test('Reverse Airflow follows the airflow direction of the device', t => {
  const accessories = [];
  const { mqttClient } = startDevice(t, accessories, '527', { isReverseAirflowEnabled: true });
  const on = getSwitches(accessories).ReverseAirflow.getCharacteristic(Characteristic.On);
  sendCurrentState(mqttClient, { fdir: 'ON' });
  t.equal(on.value, false);
  sendStateChange(mqttClient, { fdir: ['ON', 'OFF'] });
  t.equal(on.value, true);
  sendCurrentState(mqttClient, { fdir: 'ON' });
  t.equal(on.value, false);
  t.end();
});

t.test('Partial direction updates leave other switches alone', t => {
  const accessories = [];
  const { mqttClient } = startDevice(t, accessories, '527', {
    isReverseAirflowEnabled: true, isOscillationEnabled: true, isNightModeEnabled: true, isContinuousMonitoringEnabled: true,
  });
  const switches = getSwitches(accessories);
  const on = subtype => switches[subtype].getCharacteristic(Characteristic.On).value;
  sendCurrentState(mqttClient, { fdir: 'OFF' });
  t.equal(on('ReverseAirflow'), true);
  mqttClient.emit('message', 'status', Buffer.from(JSON.stringify({
    msg: 'STATE-CHANGE', 'product-state': { fdir: ['OFF', 'ON'] },
  })));
  t.equal(on('ReverseAirflow'), false);
  t.equal(on('Oscillation'), false);
  t.equal(on('NightMode'), false);
  t.equal(on('ContinuousMonitoring'), true);
  sendStateChange(mqttClient, { fdir: ['ON', 'OFF'] });
  sendStateChange(mqttClient, { fdir: undefined, ffoc: ['OFF', 'ON'] });
  t.equal(on('ReverseAirflow'), true);
  t.same(mqttClient.commands, []);
  t.end();
});

t.test('Reverse Airflow sets only the airflow direction', async t => {
  const accessories = [];
  const { mqttClient } = startDevice(t, accessories, '527', { isReverseAirflowEnabled: true });
  const reverseAirflow = getSwitches(accessories).ReverseAirflow;
  t.equal(getConfiguredName(reverseAirflow), 'Office Reverse Airflow');
  await reverseAirflow.getCharacteristic(Characteristic.On).handleSetRequest(true);
  await reverseAirflow.getCharacteristic(Characteristic.On).handleSetRequest(false);
  t.same(mqttClient.commands, [{ fdir: 'OFF' }, { fdir: 'ON' }]);
});

t.test('Jet Focus takes precedence over Reverse Airflow', async t => {
  const accessories = [];
  const first = startDevice(t, accessories, '527', { isJetFocusEnabled: true });
  first.device.shutdown();

  const restored = restart(accessories);
  const existingJetFocus = getSwitches(restored).JetFocus;
  const { logs, mqttClient } = startDevice(t, restored, '527', { isJetFocusEnabled: true, isReverseAirflowEnabled: true });
  const switches = getSwitches(restored);
  t.same(Object.keys(switches), ['JetFocus']);
  t.equal(switches.JetFocus, existingJetFocus);
  t.match(logs.filter(log => log.startsWith('WARN:')), [/Disable isJetFocusEnabled to use the Reverse Airflow switch/]);
  await switches.JetFocus.getCharacteristic(Characteristic.On).handleSetRequest(false);
  t.same(mqttClient.commands, [{ fdir: 'OFF', ffoc: 'OFF' }]);
});

t.test('Leaving single accessory mode removes switches from the old host', t => {
  const accessories = [];
  const first = startDevice(t, accessories, '527', {
    isSingleAccessoryModeEnabled: true, isReverseAirflowEnabled: true, isNightModeEnabled: true,
  });
  t.same(Object.keys(getSwitches(accessories)), ['NightMode', 'ReverseAirflow']);
  first.device.shutdown();

  const restored = restart(accessories);
  const purifier = restored.find(a => a.context.kind === 'AirPurifierAccessory');
  startDevice(t, restored, '527', { isJetFocusEnabled: true, isReverseAirflowEnabled: true, isNightModeEnabled: true });
  t.same(Object.keys(getSwitches([purifier])), []);
  const settings = restored.find(a => a.context.kind === 'SwitchAccessory');
  t.same(Object.keys(getSwitches([settings])), ['NightMode', 'JetFocus']);
  t.end();
});

t.test('Leaving single accessory mode with both airflow options off removes the last switch', t => {
  const accessories = [];
  const first = startDevice(t, accessories, '527', { isSingleAccessoryModeEnabled: true, isReverseAirflowEnabled: true });
  first.device.shutdown();

  const restored = restart(accessories);
  startDevice(t, restored, '527', {});
  t.same(getSwitches(restored), {});
  t.notOk(restored.some(a => a.context.kind === 'SwitchAccessory'));
  t.end();
});

t.test('Switching from Jet Focus to Reverse Airflow replaces the switch', t => {
  const accessories = [];
  const first = startDevice(t, accessories, '527', { isJetFocusEnabled: true });
  first.device.shutdown();

  const restored = restart(accessories);
  startDevice(t, restored, '527', { isReverseAirflowEnabled: true });
  t.same(Object.keys(getSwitches(restored)), ['ReverseAirflow']);
  t.end();
});

t.test('Reverse Airflow is available only for product types with reported fdir state', t => {
  for (const type of ['358', '358E', '358K', '438', '438E', '520', '527', '527E']) {
    const accessories = [];
    startDevice(t, accessories, type, { isReverseAirflowEnabled: true });
    t.same(Object.keys(getSwitches(accessories)), ['ReverseAirflow'], type);
  }
  for (const type of ['455', '438K', '527K']) {
    const accessories = [];
    startDevice(t, accessories, type, { isReverseAirflowEnabled: true });
    t.notOk(accessories.some(a => a.context.kind === 'SwitchAccessory'), type);
    t.same(getSwitches(accessories), {}, type);
  }
  t.end();
});
