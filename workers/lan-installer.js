const fs = require('fs')
const https = require('https')
const { isIP } = require('net')
const b4a = require('b4a')
const sodium = require('sodium-native')
const { label } = require('../lib/catalog')

const idleTimeout = 180000
const maxRangeFragments = 1024

function authority(host) {
  const family = isIP(host)
  if (family === 4) {
    const first = Number(host.split('.')[0])
    if (first > 0 && first !== 127 && first < 224) return host
  }
  if (family === 6 && /^(?:[23]|f[cd])/i.test(host) && !host.includes('%')) return '[' + host + ']'
  throw new Error('Connect to Wi-Fi or Ethernet to install this build.')
}

function byteRange(header, size) {
  if (header === undefined) return [0, size - 1]
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header)
  if (!match || (!match[1] && !match[2])) return null
  const first = Number(match[1])
  const last = Number(match[2])
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return null
  if (!match[1]) return last ? [Math.max(0, size - last), size - 1] : null
  if (first >= size || (match[2] && first > last)) return null
  return [first, match[2] ? Math.min(last, size - 1) : size - 1]
}

// Keep disjoint ranges sorted and return the number of newly covered bytes.
function cover(ranges, start, end) {
  const index = ranges.findIndex(([, right]) => right + 1 >= start)
  if (index === -1) {
    ranges.push([start, end])
    return end - start + 1
  }
  if (ranges[index][0] <= start && end <= ranges[index][1]) return 0
  let next = index
  let previousBytes = 0
  while (next < ranges.length && ranges[next][0] <= end + 1) {
    const [left, right] = ranges[next++]
    previousBytes += right - left + 1
    start = Math.min(start, left)
    end = Math.max(end, right)
  }
  ranges.splice(index, next - index, [start, end])
  return end - start + 1 - previousBytes
}

function manifest(url, { appId, build, title }) {
  const escape = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return b4a.from(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>items</key><array><dict>
<key>assets</key><array><dict><key>kind</key><string>software-package</string><key>url</key><string>${escape(url)}</string></dict></array>
<key>metadata</key><dict><key>kind</key><string>software</string><key>bundle-identifier</key><string>${escape(appId)}</string>
<key>bundle-version</key><string>${escape(build)}</string><key>title</key><string>${escape(title)}</string></dict>
</dict></array></dict></plist>`)
}

async function waitForRequest(requested, ms) {
  let timeout
  try {
    return await Promise.race([requested, new Promise(resolve => {
      timeout = setTimeout(() => resolve(false), ms)
    })])
  } finally { clearTimeout(timeout) }
}

async function startInstaller({ host, cert, key, file, release, hosted = false, onStop = () => {} }) {
  const hostname = authority(host)
  if (![release.appId, release.build, release.title].every(label) ||
      !Number.isSafeInteger(release.size) || release.size < 1 || release.size > 4 * 1024 ** 3) {
    throw new Error('The iOS build metadata is invalid.')
  }
  const token = b4a.alloc(24)
  sodium.randombytes_buf(token)
  const prefix = '/' + b4a.toString(token, 'hex') + '/'
  const server = https.createServer({
    cert: globalThis.Buffer.from(cert), key: globalThis.Buffer.from(key), handshakeTimeout: 10000, headersTimeout: 10000
  }, serve)
  server.maxConnections = 8
  const cached = await fs.promises.lstat(file)
  if (!cached.isFile()) throw new Error('The downloaded IPA is unavailable.')
  const ipa = await fs.promises.open(file, 'r')
  let timer
  let stopping
  let manifestBody
  let reportManifest
  let reportPackage
  const manifestRequested = new Promise(resolve => { reportManifest = resolve })
  const packageRequested = new Promise(resolve => { reportPackage = resolve })
  let reportTransfer
  const transfer = new Promise(resolve => { reportTransfer = resolve })
  const listeners = new Set()
  const reads = new Set()
  const served = []
  const written = []
  let writtenBytes = 0
  let finishedBytes = 0
  let published = 0
  let progressTimer
  let activeTransfers = 0

  try {
    const stat = await ipa.stat()
    if (stat.ino !== cached.ino || stat.dev !== cached.dev || stat.size !== release.size) {
      throw new Error('The downloaded IPA has changed.')
    }
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, host, () => {
        server.off('error', reject)
        resolve(undefined)
      })
    })
    server.on('error', stop)
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('The installer has no local network address.')
    const base = 'https://' + hostname + ':' + address.port + prefix
    const packageURL = base + 'app.ipa'
    if (!hosted) manifestBody = manifest(packageURL, release)
    expire(idleTimeout)
    return {
      manifestURL: hosted ? undefined : base + 'manifest.plist',
      packageURL,
      waitForManifest: () => waitForRequest(manifestRequested, 20000),
      waitForPackage: () => waitForRequest(packageRequested, 120000),
      waitForTransfer,
      stop
    }
  } catch (error) {
    await stop()
    throw error
  }

  function expire(ms) {
    if (stopping) return
    clearTimeout(timer)
    timer = setTimeout(stop, ms)
  }

  function progressBytes() {
    return finishedBytes === release.size ? release.size : Math.min(writtenBytes, release.size - 1)
  }

  function publish() {
    const bytes = progressBytes()
    if (bytes === published) return
    published = bytes
    for (const listener of listeners) listener(bytes)
  }

  async function waitForTransfer(onProgress) {
    if (onProgress) {
      listeners.add(onProgress)
      onProgress(progressBytes())
    }
    try { return await transfer }
    finally { listeners.delete(onProgress) }
  }

  function stop() {
    if (!stopping) {
      clearTimeout(timer)
      clearTimeout(progressTimer)
      publish()
      reportManifest(false)
      reportPackage(false)
      reportTransfer(false)
      stopping = new Promise(resolve => {
        server.close(resolve)
        server.closeAllConnections()
      }).then(async () => {
        await Promise.allSettled(reads)
        await ipa.close()
      }).finally(onStop)
    }
    return stopping
  }

  function serve(req, res) {
    res.setHeader('Connection', 'close')
    res.setHeader('Cache-Control', 'no-store')
    const isIPA = req.url === prefix + 'app.ipa'
    const isManifest = !hosted && req.url === prefix + 'manifest.plist'
    if (stopping || (!isIPA && !isManifest)) return res.writeHead(404).end()
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405, { Allow: 'GET, HEAD' }).end()
    const size = isIPA ? release.size : manifestBody.length
    const range = byteRange(req.headers.range, size)
    if (!range) return res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end()
    // HTTP permits a full response when the requested ranges become too fragmented.
    const partial = req.headers.range !== undefined && (req.method === 'HEAD' || !isIPA ||
      Math.max(written.length, served.length) < maxRangeFragments)
    const [start, end] = partial ? range : [0, size - 1]
    res.setHeader('Accept-Ranges', 'bytes')
    res.setHeader('Content-Type', isIPA ? 'application/octet-stream' : 'text/xml; charset=utf-8')
    res.setHeader('Content-Length', end - start + 1)
    if (partial) {
      res.statusCode = 206
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
    }
    if (req.method === 'HEAD') return res.end()
    expire(idleTimeout)
    if (!isIPA) {
      res.once('finish', () => reportManifest(true))
      return res.end(manifestBody.subarray(start, end + 1))
    }

    activeTransfers++
    res.once('finish', () => {
      if (stopping) return
      finishedBytes += cover(served, start, end)
      if (finishedBytes === size) {
        publish()
        reportTransfer(true)
      }
    })
    res.once('close', () => {
      activeTransfers--
      if (!activeTransfers && finishedBytes === size) expire(hosted ? 30000 : 5000)
    })
    streamIPA(res, start, end).catch(() => res.destroy())
  }

  async function streamIPA(res, start, end) {
    let renewed = Date.now()
    for (let offset = start; offset <= end && !stopping && !res.destroyed;) {
      const chunk = b4a.allocUnsafe(Math.min(64 * 1024, end - offset + 1))
      const read = ipa.read(chunk, 0, chunk.length, offset)
      reads.add(read)
      const { bytesRead } = await read.finally(() => reads.delete(read))
      if (!bytesRead) throw new Error('The downloaded IPA is incomplete.')
      if (stopping || res.destroyed) return
      await new Promise((resolve, reject) => res.write(chunk.subarray(0, bytesRead), error => {
        if (error) reject(error)
        else resolve(undefined)
      }))
      if (offset === start) reportPackage(true)
      if (stopping) return
      writtenBytes += cover(written, offset, offset + bytesRead - 1)
      if (!progressTimer && listeners.size && progressBytes() !== published) {
        publish()
        progressTimer = setTimeout(() => { progressTimer = null; publish() }, 100)
      }
      offset += bytesRead
      if (Date.now() - renewed > 1000) {
        renewed = Date.now()
        expire(idleTimeout)
      }
    }
    if (!stopping && !res.destroyed) res.end()
  }
}

module.exports = { startInstaller }
