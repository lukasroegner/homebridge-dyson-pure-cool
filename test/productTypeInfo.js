const productTypeInfo = require('../src/productTypeInfo');
const t = require('tap');

t.test('Default product', t => {
  t.same(productTypeInfo('999'), {
    model: 'Pure Cool',
    hardwareRevision: '',
    fanControlProtocol: 'fmod',
    deferTargetStateWhenInactive: false,
    hasAdvancedAirQualitySensors: false,
    hasParticulateAirQualitySensors: false,
    hasTemperatureAndHumiditySensors: false,
    hasHeating: false,
    hasHumidifier: false,
    hasJetFocus: false,
    hasAirflowDirection: false,
    hasOscillation: false,
  });
  t.end();
  });

t.test('Dyson Pure Humidify+Cool - Few defaults', t => {
  t.same(productTypeInfo('358'), {
    model: 'Dyson Pure Humidify+Cool',
    hardwareRevision: 'PH01',
    fanControlProtocol: 'fmod',
    deferTargetStateWhenInactive: false,
    hasAdvancedAirQualitySensors: true,
    hasParticulateAirQualitySensors: false,
    hasTemperatureAndHumiditySensors: true,
    hasHeating: false,
    hasHumidifier: true,
    hasJetFocus: true,
    hasAirflowDirection: true,
    hasOscillation: true,
  });
  t.end();
});

t.test('Dyson Pure Cool Link Desk - Mostly defaults', t => {
  t.same(productTypeInfo('469'), {
    model: 'Dyson Pure Cool Link Desk',
    hardwareRevision: 'DP01',
    fanControlProtocol: 'fmod',
    deferTargetStateWhenInactive: false,
    hasAdvancedAirQualitySensors: false,
    hasParticulateAirQualitySensors: false,
    hasTemperatureAndHumiditySensors: true,
    hasHeating: false,
    hasHumidifier: false,
    hasJetFocus: false,
    hasAirflowDirection: false,
    hasOscillation: true,
  });
  t.end();
});

t.test('Dyson Hot+Cool HF1 - No purifier', t => {
  const info = productTypeInfo('635');
  t.equal(info.hardwareRevision, 'HF1');
  t.equal(info.hasHeating, true);
  t.equal(info.hasOscillation, true);
  t.equal(info.isFanOnly, true);
  t.equal(productTypeInfo('527').isFanOnly, undefined);
  t.end();
});

t.test('Dyson HushJet Purifier Compact', t => {
  const info = productTypeInfo('897');
  t.equal(info.hardwareRevision, 'HJ10');
  t.equal(info.fanControlProtocol, 'auto-fnsp');
  t.equal(info.deferTargetStateWhenInactive, true);
  t.equal(info.hasParticulateAirQualitySensors, true);
  t.equal(info.hasTemperatureAndHumiditySensors, false);
  t.equal(info.hasHumidifier, false);
  t.equal(info.isFanOnly, undefined);
  t.end();
});

t.test('Airflow direction is separate from jet focus', t => {
  const hp02 = productTypeInfo('455');
  t.equal(hp02.hasJetFocus, true);
  t.equal(hp02.hasAirflowDirection, false);
  const hp04 = productTypeInfo('527');
  t.equal(hp04.hasJetFocus, true);
  t.equal(hp04.hasAirflowDirection, true);
  t.end();
});
