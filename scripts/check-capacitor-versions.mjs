// The 8.x iOS scene lifecycle and prebuilt SPM package are intentional.
// Change this guard only with a coordinated native major migration.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const manifest = readJson('package.json');
const lock = readJson('package-lock.json');
const capPackages = ['core', 'ios', 'android', 'cli', 'app', 'browser', 'push-notifications'];
const versions = {};
for (const name of capPackages) {
  const pkg = '@capacitor/' + name;
  const scope = name === 'cli' ? 'devDependencies' : 'dependencies';
  const declared = manifest[scope][pkg];
  const locked = lock.packages['node_modules/' + pkg]?.version;
  assert.match(declared, /^8\.\d+\.\d+$/, pkg + ' must be pinned to an exact 8.x release');
  assert.equal(lock.packages[''][scope][pkg], declared, pkg + ' root lock mismatch');
  assert.equal(locked, declared, pkg + ' lock mismatch');
  assert.equal(readJson('node_modules/' + pkg + '/package.json').version, locked, pkg + ' installed version mismatch');
  versions[name] = locked;
}
assert.equal(versions.ios, versions.core, 'iOS/Core version mismatch');
assert.equal(versions.android, versions.core, 'Android/Core version mismatch');
assert(Number(versions.core.split('.')[1]) >= 7, 'GHSA-7h4g-wwcm-g79w: runtime needs at least 8.7.0 on this branch');
const [, cliMinor, cliPatch] = versions.cli.split('.').map(Number);
assert(cliMinor > 7 || (cliMinor === 7 && cliPatch >= 1), 'CLI needs at least 8.7.1 for the tar update');

if (process.argv.includes('--ios')) {
  const spm = readFileSync('ios/App/CapApp-SPM/Package.swift', 'utf8');
  const match = spm.match(/\.package\(url: "https:\/\/github\.com\/ionic-team\/capacitor-swift-pm\.git", exact: "([^"]+)"\)/);
  assert.equal(match?.[1], versions.ios, 'Generated Swift package version differs from npm iOS');
  for (const plugin of ['CapacitorApp', 'CapacitorBrowser', 'CapacitorPushNotifications']) {
    assert(spm.includes('.product(name: "' + plugin + '"'), 'Missing SPM product ' + plugin);
  }
}
console.log('Capacitor version and native package guard passed:', versions);
