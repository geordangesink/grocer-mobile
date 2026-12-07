Pod::Spec.new do |s|
  s.name = 'GrocerInstaller'
  s.version = '1.0.0'
  s.summary = 'Local iOS install handoff for Grocer'
  s.homepage = 'https://realpainpoints.com'
  s.license = 'Proprietary'
  s.author = 'Grocer'
  s.source = { :path => '.' }
  s.platform = :ios, '15.1'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'Network', 'Security', 'UIKit', 'UniformTypeIdentifiers'
  s.source_files = '*.swift'
end
