const { version } = require('./package.json')

module.exports = ({ config }) => {
  const build = Number(process.env.BUILD_NUMBER || 1)
  if (!Number.isSafeInteger(build) || build < 1 || build > 2100000000) {
    throw new Error('BUILD_NUMBER must be an integer between 1 and 2100000000.')
  }
  return {
    ...config,
    version,
    ios: { ...config.ios, buildNumber: String(build) },
    android: { ...config.android, versionCode: build }
  }
}
