Pod::Spec.new do |s|
  s.name           = 'WhombatBattery'
  s.version        = '0.1.0'
  s.summary        = 'The phone’s battery level and whether it charges, read when asked'
  s.description    = 'Reads the battery level and charging state once, for a person who chose to share them with their Home box.'
  s.license        = 'AGPL-3.0-only'
  s.author         = 'Whombat'
  s.homepage       = 'https://whombat.com'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/CybexBV/whombat.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
