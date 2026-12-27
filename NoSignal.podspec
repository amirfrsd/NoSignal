Pod::Spec.new do |s|
  s.name = 'NoSignal'
  s.version = '0.1.0'
  s.license = { type: 'MIT', file: 'LICENSE' }
  s.summary = 'Push notifications from your own NoSignal server.'
  s.homepage = 'https://github.com/amirfrsd/NoSignal'
  s.author = 'Amir Farsad'
  s.source = { git: 'https://github.com/amirfrsd/NoSignal.git', tag: s.version.to_s }
  s.ios.deployment_target = '15.0'
  s.swift_versions = ['5.9']
  s.source_files = 'sdk/ios/Sources/NoSignal/*.swift'
  s.resource_bundles = { 'NoSignalPrivacy' => ['sdk/ios/Sources/NoSignal/PrivacyInfo.xcprivacy'] }
  s.frameworks = 'UIKit', 'UserNotifications'
end
