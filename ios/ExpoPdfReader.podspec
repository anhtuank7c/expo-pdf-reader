require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

# PDFium, prebuilt (bblanchon/pdfium-binaries) and assembled into an
# xcframework by scripts/fetch-pdfium.mjs on macOS. The npm package ships it in
# ios/Frameworks; a clone of the repository needs `npm run fetch-pdfium` once.
unless File.exist?(File.join(__dir__, 'Frameworks', 'pdfium.xcframework'))
  raise 'expo-pdf-reader: ios/Frameworks/pdfium.xcframework is missing. ' \
        'In a clone of the repository, run `npm run fetch-pdfium` on macOS; ' \
        'the npm package includes it.'
end

Pod::Spec.new do |s|
  s.name           = 'ExpoPdfReader'
  s.version        = package['version']
  s.summary        = package['description']
  s.license        = package['license']
  s.author         = package['author']
  s.homepage       = package['homepage']
  s.platforms      = { :ios => '17.0' }
  s.swift_version  = '5.9'
  s.source         = { :git => package['repository']['url'].sub(/^git\+/, ''), :tag => "v#{s.version}" }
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
