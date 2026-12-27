Pod::Spec.new do |s|
  s.name = 'NoSignalExtension'
  s.version = '0.1.0'
  s.license = { type: 'MIT', file: 'LICENSE' }
  s.summary = 'Shows images and reports deliveries. For a notification service extension.'
  s.homepage = 'https://github.com/amirfrsd/NoSignal'
  s.author = 'Amir Farsad'
  s.source = { git: 'https://github.com/amirfrsd/NoSignal.git', tag: s.version.to_s }
  s.ios.deployment_target = '15.0'
  s.swift_versions = ['5.9']
  s.source_files = 'sdk/ios/Sources/NoSignalExtension/*.swift'
  s.frameworks = 'UserNotifications'
  s.pod_target_xcconfig = { 'APPLICATION_EXTENSION_API_ONLY' => 'YES' }
end
