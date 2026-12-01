#!/usr/bin/env node
// Runs ios/tests in the example app on a simulator:
//   npm run test:ios -- <simulator id> [derived data folder]
// after `npx expo prebuild -p ios` in example/. The test target is generated
// next to the app's project, which prebuild generates too.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ios = path.join(root, 'example', 'ios');
const [device, derived = path.join(ios, 'build', 'tests')] = process.argv.slice(2);
if (!device) {
  console.error('Usage: npm run test:ios -- <simulator id> (xcrun simctl list devices)');
  process.exit(2);
}
const workspace = fs.existsSync(ios) && fs.readdirSync(ios).find((f) => f.endsWith('.xcworkspace') && f !== 'PdfReaderTests.xcworkspace');
if (!workspace || !fs.existsSync(path.join(ios, 'Pods'))) {
  console.error('No iOS project: run `npx expo prebuild -p ios` in example/');
  process.exit(2);
}
const app = workspace.replace('.xcworkspace', '');

// The xcodeproj library comes with CocoaPods, not always with the system's Ruby.
const pod = fs.realpathSync(execFileSync('which', ['pod'], { encoding: 'utf8' }).trim());
const env = { ...process.env };
const libexec = path.resolve(path.dirname(pod), '..', 'libexec');
if (fs.existsSync(path.join(libexec, 'gems'))) env.GEM_PATH = libexec;
const homebrewRuby = '/opt/homebrew/opt/ruby/bin/ruby';
const ruby = fs.existsSync(homebrewRuby) ? homebrewRuby : 'ruby';

execFileSync(ruby, ['-e', `
require 'xcodeproj'
app, tests = ARGV
p = Xcodeproj::Project.new('PdfReaderTests.xcodeproj')
t = p.new_target(:unit_test_bundle, 'PdfReaderTests', :ios, '17.0', nil, :swift)
t.add_file_references(Dir[File.join(tests, '*.swift')].sort.map { |f| p.new_file(f) })
# The search paths of the app's pods; what they link is in the app already.
pods = p.new_file("Pods/Target Support Files/Pods-#{app}/Pods-#{app}.debug.xcconfig")
t.build_configurations.each do |c|
  c.base_configuration_reference = pods
  c.build_settings.merge!(
    'PRODUCT_BUNDLE_IDENTIFIER' => 'dev.example.pdfreader.tests', 'GENERATE_INFOPLIST_FILE' => 'YES',
    'SWIFT_VERSION' => '5.0', 'CODE_SIGN_IDENTITY' => '-', 'TARGETED_DEVICE_FAMILY' => '1,2', 'OTHER_LDFLAGS' => '',
    'TEST_HOST' => "$(BUILT_PRODUCTS_DIR)/#{app}.app/#{app}", 'BUNDLE_LOADER' => '$(TEST_HOST)'
  )
end
host = Xcodeproj::Project.open("#{app}.xcodeproj").targets.find { |x| x.name == app }
p.new_file("#{app}.xcodeproj")
t.add_dependency(host)
p.save
w = Xcodeproj::Workspace.new(nil)
[p.path.basename, "#{app}.xcodeproj", 'Pods/Pods.xcodeproj'].each { |f| w << f.to_s }
w.save_as('PdfReaderTests.xcworkspace')
s = Xcodeproj::XCScheme.new
s.add_build_target(t)
s.add_test_target(t)
s.save_as(p.path, 'PdfReaderTests')
`, app, path.join(root, 'ios', 'tests')], { cwd: ios, env, stdio: 'inherit' });

try {
  execFileSync('xcodebuild', [
    'test', '-workspace', 'PdfReaderTests.xcworkspace', '-scheme', 'PdfReaderTests', '-configuration', 'Debug', '-destination', `id=${device}`,
    '-derivedDataPath', derived, '-jobs', '2', '-parallel-testing-enabled', 'NO',
    // In one binary, so that the tests can link to what is in it.
    'ONLY_ACTIVE_ARCH=YES', 'ENABLE_TESTABILITY=YES', 'ENABLE_DEBUG_DYLIB=NO',
  ], { cwd: ios, stdio: 'inherit' });
} catch {
  process.exit(1);
}
