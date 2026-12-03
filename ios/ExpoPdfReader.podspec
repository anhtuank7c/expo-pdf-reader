require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

# A pod takes files from its own folder only, and the libraries live next to
# the Android ones in third-party/ (npm run fetch-pdfium).
source = File.join(__dir__, '..', 'third-party', 'pdfium', 'ios', 'pdfium.xcframework')
raise 'PDFium missing: run `npm run fetch-pdfium` in the package root' unless File.exist?(source)
FileUtils.mkdir_p(File.join(__dir__, 'Frameworks'))
FileUtils.rm_rf(File.join(__dir__, 'Frameworks', 'pdfium.xcframework'))
FileUtils.cp_r(source, File.join(__dir__, 'Frameworks', 'pdfium.xcframework'))

Pod::Spec.new do |s|
  s.name           = 'ExpoPdfReader'
  s.version        = package['version']
  s.summary        = package['description']
  s.license        = package['license']
  s.author         = 'expo-pdf-reader'
  s.homepage       = 'https://github.com/expo/expo'
  s.platforms      = { :ios => '17.0' }
  s.swift_version  = '5.9'
  s.source         = { :path => '.' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.source_files = '*.{h,m,mm,swift}'
  s.public_header_files = 'PdfiumBridge.h'
  s.vendored_frameworks = 'Frameworks/pdfium.xcframework'
  # The APIs it uses and why (Apple's required reasons); an app's own manifest lists its data.
  s.resource_bundles = { 'ExpoPdfReader_privacy' => ['PrivacyInfo.xcprivacy'] }
  s.frameworks = 'Security', 'CryptoKit', 'DeviceCheck', 'Vision', 'CoreImage', 'EventKitUI'
  s.libraries = 'sqlite3', 'z'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule',
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++17'
  }
end
