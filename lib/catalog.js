const ids = require('hypercore-id-encoding')

const MAX_BYTES = 4 * 1024 ** 3
const MAX_CATALOG = 4 * 1024 ** 2

function projectKey(input) {
  const match = /^pear:\/\/([0-9a-f]{64}|[ybndrfg8ejkmcpqxot1uwisza345h769]{51}[yo])\/?$/i.exec(String(input).trim())
  if (!match) throw new Error('Enter the app’s unversioned pear:// drive link.')
  return ids.normalize(match[1].toLowerCase())
}

function gatewayBase(value, URLType) {
  if (!value) return ''
  let url
  try { url = new URLType(value) } catch {}
  if (!url || url.protocol !== 'https:' || !url.hostname || url.username || url.password ||
      /[?#\\]/.test(value)) throw new Error('Enter an HTTPS gateway URL without credentials, a query, or a fragment.')
  return url.href.replace(/\/+$/, '')
}

function label(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value)
}

function parseCatalog(value, URLType) {
  if (!value || value.schema !== 1 || !label(value.title) || !Array.isArray(value.releases)) {
    throw new Error('This drive does not contain a Grocer signed-build catalog.')
  }
  const seen = new Set()
  const releases = value.releases.map(release => {
    const { platform, version, build, title, appId, path, sha256, size, distribution } = release || {}
    const ext = platform === 'ios' ? 'ipa' : platform === 'android' ? 'apk' : null
    if (!ext || ![version, build, title, appId].every(label) || !/^[a-f0-9]{64}$/.test(sha256) ||
        path !== '/builds/' + sha256 + '/app.' + ext || seen.has(sha256) ||
        !Number.isSafeInteger(size) || size < 1 || size > MAX_BYTES ||
        (platform === 'ios' && !['enterprise', 'ad-hoc'].includes(distribution))) {
      throw new Error('This catalog contains invalid signed-build metadata.')
    }
    seen.add(sha256)
    return { platform, version, build, title, appId, path, sha256, size, distribution }
  })
  return { title: value.title, iosGateway: gatewayBase(value.iosGateway, URLType), releases }
}

function revision(catalog, seen = null) {
  const { fork, length, title, version, iosGateway, releases } = catalog
  const platforms = new Set()
  return {
    fork, length, title, version, iosGateway,
    releases: releases.filter(release => {
      const include = !platforms.has(release.platform) || (seen && !seen.has(release.sha256))
      platforms.add(release.platform)
      seen?.add(release.sha256)
      return include
    })
  }
}

const swarmManifestGateway = 'https://realpainpoints.com/grocer'

function manifestURL(base, key, digest) {
  if (!base || !/^[a-f0-9]{64}$/.test(digest) || key !== projectKey('pear://' + key)) {
    throw new Error('Choose a project gateway and a valid iOS release.')
  }
  return base + '/v1/' + key + '/manifest/' + digest + '.plist'
}

function installLink(base, key, digest) {
  return 'itms-services://?action=download-manifest&url=' + encodeURIComponent(manifestURL(base, key, digest))
}

module.exports = { MAX_CATALOG, projectKey, gatewayBase, parseCatalog, revision, label, manifestURL, installLink, swarmManifestGateway }
