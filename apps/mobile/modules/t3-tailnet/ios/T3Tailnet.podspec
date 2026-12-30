unless File.directory?(File.join(__dir__, 'CTailscale.xcframework'))
  raise 'Missing CTailscale.xcframework. Run apps/mobile/modules/t3-tailnet/scripts/build-ctailscale-ios.sh from the repository root before pod install.'
end

Pod::Spec.new do |s|
  s.name = 'T3Tailnet'
  s.version = '1.0.0'
  s.summary = 'Shared Tailscale node with per-environment forwarding for T3 Code on iOS.'
  s.author = 'T3 Tools'
  s.homepage = 'https://t3tools.com'
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
  s.vendored_frameworks = 'CTailscale.xcframework'
  s.resources = 'libtailscale-LICENSE.txt'
  s.frameworks = 'Security', 'CoreFoundation', 'SystemConfiguration', 'Network', 'UIKit'
  s.libraries = 'resolv'
  s.pod_target_xcconfig = { 'EXCLUDED_ARCHS[sdk=iphonesimulator*]' => 'x86_64' }
  s.user_target_xcconfig = { 'EXCLUDED_ARCHS[sdk=iphonesimulator*]' => 'x86_64' }
end
