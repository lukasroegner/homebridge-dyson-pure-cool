// The device tests run the plugin against HAP-NodeJS and only cover part of the device file,
// so they do not track coverage. All other tests keep the requirement of complete coverage.
const path = require('path');

module.exports = (testFile) => path.basename(testFile) === 'dysonPureCoolDevice.js' ? null : [];
