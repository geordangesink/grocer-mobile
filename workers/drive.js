const Corestore = require('corestore')
const Hyperdrive = require('hyperdrive')
const Hyperswarm = require('hyperswarm')
const ids = require('hypercore-id-encoding')
const b4a = require('b4a')
const { MAX_CATALOG, label, parseCatalog, revision } = require('../lib/catalog')

const timeout = 25000
const maxPackage = 512 * 1024
const maxIcon = 512 * 1024

async function bytes(entry, blobs, limit) {
  const blob = entry?.value.blob
  if (!blob || blob.byteLength < 1 || blob.byteLength > limit) throw new Error('Empty or oversized drive file.')
  const length = await blobs.getByteLength(blob)
  if (!Number.isSafeInteger(length) || length < 1 || length > limit) throw new Error('Invalid drive file size.')
  const parts = []
  let size = 0
  for await (const chunk of blobs.createReadStream(blob, { timeout })) {
    size += chunk.length
    if (size > length) throw new Error('Drive file exceeds its advertised size.')
    parts.push(chunk)
  }
  if (size !== length) throw new Error('Drive file is incomplete.')
  return b4a.concat(parts)
}

async function json(entry, blobs, limit) {
  return JSON.parse(b4a.toString(await bytes(entry, blobs, limit)))
}

function iconPath(path) {
  if (typeof path !== 'string' || path.length > 512 || !path.toLowerCase().endsWith('.png')) return null
  const relative = path.replace(/^(?:\.\/|\/)/, '')
  if (relative.split('/').some(part => !part || part === '.' || part === '..' || /[\\:\x00-\x1f]/.test(part))) return null
  return '/' + relative
}

async function appIcon(snapshot, blobs, pkg, wait) {
  const paths = new Set([iconPath(pkg?.icon), iconPath(pkg?.pear?.gui?.icon), '/icon.png'])
  for (const path of paths) {
    if (!path) continue
    const entry = await snapshot.entry(path, { timeout, wait }).catch(() => null)
    if (!entry?.value.blob) continue
    const data = await bytes(entry, blobs, maxIcon).catch(() => null)
    if (!data || data.length < 33 || b4a.toString(data.subarray(0, 8), 'hex') !== '89504e470d0a1a0a' ||
        b4a.readUInt32BE(data, 8) !== 13 || b4a.toString(data.subarray(12, 16)) !== 'IHDR') continue
    const width = b4a.readUInt32BE(data, 16), height = b4a.readUInt32BE(data, 20)
    if (width > 0 && width <= 2048 && height > 0 && height <= 2048) return 'data:image/png;base64,' + b4a.toString(data, 'base64')
  }
  return null
}

async function readSnapshot(snapshot, blobs, URLType, includeIcon, wait = true) {
  const [manifest, packageEntry] = await Promise.all([
    snapshot.entry('/grocer-releases.json', { timeout, wait }), snapshot.entry('/package.json', { timeout, wait })
  ])
  if (!manifest && !packageEntry) return null
  const pkg = packageEntry ? await json(packageEntry, blobs, maxPackage).catch(() => null) : null
  const data = manifest ? await json(manifest, blobs, MAX_CATALOG) : null
  const signed = manifest ? parseCatalog(data, URLType) : null
  if (!signed && (!pkg || typeof pkg !== 'object' || Array.isArray(pkg))) {
    throw new Error('The drive has no readable app package.json.')
  }
  const title = [pkg?.productName, pkg?.name].find(label)?.trim() || 'pear://' + snapshot.id
  const catalog = {
    title, version: label(pkg?.version) ? pkg.version.trim() : null,
    length: snapshot.version, fork: snapshot.core.fork,
    releases: signed?.releases || [], iosGateway: signed?.iosGateway || ''
  }
  const icon = includeIcon ? await appIcon(snapshot, blobs, pkg, wait) : null
  const previous = data?.previous
  // A file's sequence number is the last checkout length before that file changed.
  const changedAt = (manifest || packageEntry).seq
  const published = previous?.fork === catalog.fork && Number.isSafeInteger(previous.length) &&
    previous.length > 1 && previous.length <= changedAt
  return { catalog, priorLength: published ? previous.length : changedAt, published, icon, signed: !!signed }
}

async function readHistory(drive, head, content, URLType, knownLengths, onVersion, cached) {
  const { length, fork } = head.catalog
  const checkpoints = new Map()
  function previousOf(row) {
    if (!checkpoints.has(row.priorLength)) {
      checkpoints.set(row.priorLength, { signed: row.signed, checkPackages: row.signed && !row.published })
    }
  }
  for (const known of knownLengths) {
    if (known?.fork === fork) checkpoints.set(known.length, { signed: null, checkPackages: false })
  }
  previousOf(head)
  const history = []
  const seen = new Set(head.catalog.releases.map(release => release.sha256))
  const blobs = content.session({ timeout, wait: !cached })
  try {
    for (const [previous, { signed, checkPackages }] of checkpoints) {
      if (!Number.isSafeInteger(previous) || previous <= 1 || previous >= length) continue
      const snapshot = drive.checkout(previous)
      try {
        await snapshot.ready()
        if (snapshot.core.fork !== fork) throw new Error('The drive fork changed. Refresh the app to see current versions.')
        const row = await readSnapshot(snapshot, blobs, URLType, false, !cached).catch(() => null)
        if (!row || (signed !== null && row.signed !== signed)) continue
        previousOf(row)
        if (checkPackages) {
          const installers = revision(row.catalog).releases
          const entries = await Promise.all(installers.map(release => snapshot.entry(release.path, { wait: !cached, timeout })))
            .catch(() => null)
          if (!entries || entries.some(entry => !entry?.value.blob)) continue
        }
        const summary = revision(row.catalog, seen)
        history.push(summary)
        onVersion?.(summary)
      } finally { await snapshot.close() }
    }
  } finally { await blobs.core.close() }
  return history.sort((a, b) => b.length - a.length)
}

async function withCatalog(directory, key, URLType, visit, network = undefined,
  { length = null, fork = null, history = false, knownLengths = [], onVersion = null } = {}) {
  const store = typeof directory === 'string' ? new Corestore(directory) : directory.session()
  const drive = new Hyperdrive(store, ids.decode(key))
  const swarm = new Hyperswarm(network)
  try {
    await drive.ready()
    swarm.on('connection', socket => {
      socket.on('error', () => {})
      store.replicate(socket)
    })
    const discovery = swarm.join(drive.discoveryKey, { server: false, client: true })
    const hasSnapshot = drive.core.length > 0
    if (hasSnapshot) {
      const done = drive.core.findingPeers()
      let timer
      try {
        const refresh = swarm.flush().then(() => {
          done()
          return drive.update({ wait: true })
        })
        await Promise.race([refresh, new Promise(resolve => { timer = setTimeout(resolve, 5000) })])
      } finally {
        clearTimeout(timer)
        done()
      }
    } else {
      const retry = setInterval(() => discovery.refresh().catch(() => {}), 3000)
      try {
        await drive.core.get(0, { wait: true, timeout })
      } catch (error) {
        if (error.code !== 'REQUEST_TIMEOUT') throw error
        throw new Error('No seeder responded. Start the project seeder and retry.')
      } finally { clearInterval(retry) }
    }
    if ((fork !== null && fork !== drive.core.fork) ||
        (length !== null && (!Number.isSafeInteger(length) || length <= 1 || length > drive.version))) {
      throw new Error('This drive version is unavailable. Refresh the app and choose a version again.')
    }
    const snapshot = drive.checkout(length ?? drive.version)
    let blobs
    try {
      await snapshot.ready()
      if (fork !== null && fork !== snapshot.core.fork) throw new Error('This drive version has been replaced.')
      const content = await snapshot.getBlobs()
      if (!content) throw new Error('No app metadata found on this drive.')
      const cached = hasSnapshot && swarm.connections.size === 0
      blobs = content.session({ timeout })
      const metadata = cached ? content.session({ wait: false }) : blobs
      let head
      try { head = await readSnapshot(snapshot, metadata, URLType, !history, !cached) }
      finally { if (metadata !== blobs) await metadata.core.close() }
      if (!head) throw new Error('No app package.json or signed-build catalog found. Check the Pear link.')
      const result = {
        ...head.catalog, ...(!history ? { icon: head.icon } : {}), cached,
        ...(history ? { history: await readHistory(drive, head, content, URLType, knownLengths, onVersion, cached) } : {})
      }
      return await visit(snapshot, result, blobs)
    } finally {
      if (blobs) await blobs.core.close()
      await snapshot.close()
    }
  } finally { await Promise.allSettled([swarm.destroy(), drive.close()]) }
}

module.exports = { withCatalog }
