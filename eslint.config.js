const expo = require('eslint-config-expo/flat')

module.exports = [
  ...expo,
  {
    ignores: [
      'ios/**',
      'android/**',
      'dist/**',
      'out/**',
      '.expo/**',
      'modules/*/android/build/**',
      'src/worker.bundle.js'
    ]
  },
  { files: ['workers/**/*.js'], languageOptions: { globals: { Bare: 'readonly', BareKit: 'readonly' } } }
]
