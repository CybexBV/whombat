Pod::Spec.new do |s|
  s.name           = 'WhombatLan'
  s.version        = '0.1.0'
  s.summary        = 'Finds Whombat boxes on the home network'
  s.description    = 'Browses the Wi-Fi for a DNS-SD service type (Bonjour) and resolves each box it finds to an IPv4 address.'
  s.license        = 'AGPL-3.0-only'
  s.author         = 'Whombat'
  s.homepage       = 'https://whombat.com'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/CybexBV/whombat.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'Network'

  s.source_files = '*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
