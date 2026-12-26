Pod::Spec.new do |s|
  s.name           = 'WhombatMatter'
  s.version        = '0.1.0'
  s.summary        = 'Sets a new Matter device up with the phone, for the Home box'
  s.description    = 'Opens iOS’s own Matter setup and passes the code it makes for the Home box to the app.'
  s.license        = 'AGPL-3.0-only'
  s.author         = 'Whombat'
  s.homepage       = 'https://whombat.com'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/CybexBV/whombat.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'MatterSupport', 'Security'

  # ios/extension is the app extension's own code: app.plugin.cjs builds it as a target of its own.
  s.source_files = '*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
