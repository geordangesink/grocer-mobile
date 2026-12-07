const test = require('node:test')
const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const https = require('node:https')
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs/promises')
const { createHash, randomBytes } = require('node:crypto')
const { execFileSync, spawn, spawnSync } = require('node:child_process')
const { createInterface } = require('node:readline')
const { startInstaller } = require('../workers/lan-installer')

const addresses = Object.values(os.networkInterfaces()).flat().filter(a => a && !a.internal)
const host = (addresses.find(a => a.family === 'IPv4') ||
  addresses.find(a => a.family === 'IPv6' && /^(?:[23]|f[cd])/i.test(a.address)))?.address

async function fixture(t, size = 260000) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'grocer-install-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'build.ipa')
  const bytes = randomBytes(size)
  const release = { appId: 'com.grocer.test', build: '27', title: 'Grocer <QA> & Test',
    sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length }
  await fs.writeFile(file, bytes)
  await fs.writeFile(path.join(dir, 'cert.cnf'), [
    '[req]', 'distinguished_name=dn', 'prompt=no', 'x509_extensions=leaf',
    '[dn]', 'CN=Grocer Test', '[leaf]', 'basicConstraints=CA:false',
    'keyUsage=digitalSignature', 'extendedKeyUsage=serverAuth', 'subjectAltName=IP:' + host
  ].join('\n'))
  execFileSync('openssl', ['req', '-new', '-x509', '-nodes', '-days', '1', '-sha256',
    '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-keyout', 'key.pem',
    '-out', 'cert.pem', '-config', 'cert.cnf'], { cwd: dir, stdio: 'pipe' })
  const cert = await fs.readFile(path.join(dir, 'cert.pem'), 'utf8')
  const key = await fs.readFile(path.join(dir, 'key.pem'), 'utf8')
  assert.match(key, /^-----BEGIN PRIVATE KEY-----/)
  return { dir, bytes, options: { host, file, release, cert, key } }
}

function request(url, ca, options = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { ca, agent: false, ...options }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.once('error', reject)
      res.once('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
    })
    req.setTimeout(3000, () => req.destroy(new Error('Installer request timed out.')))
    req.on('error', reject).end()
  })
}

async function checkRoutes(manifestURL, { cert }, bytes) {
  const url = new URL(manifestURL)
  assert.equal(url.protocol, 'https:')
  assert.equal(url.hostname.replace(/^\[|\]$/g, ''), host)
  assert.match(url.pathname, /^\/[a-f0-9]{48}\/manifest\.plist$/)
  const ipa = new URL('app.ipa', url).href
  const head = await request(url, cert, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.body.length, 0)
  assert.equal((await request(new URL('/manifest.plist', url), cert)).status, 404)
  assert.equal((await request(new URL('%2e%2e%2fapp.ipa', url), cert)).status, 404)
  assert.equal((await request(ipa, cert, { method: 'POST' })).status, 405)
  const plist = await request(url, cert, { servername: '', headers: { Host: 'untrusted.invalid' } })
  assert.equal(plist.status, 200)
  assert.equal(+head.headers['content-length'], plist.body.length)
  assert.ok(plist.body.toString().includes('<string>' + ipa + '</string>'))
  assert.ok(plist.body.toString().includes('Grocer &lt;QA&gt; &amp; Test'))
  for (const range of ['bytes=9-3', 'bytes=1-3,5-9', 'bytes=-0', 'bytes=260000-']) {
    const result = await request(ipa, cert, { headers: { Range: range } })
    assert.equal(result.status, 416)
    assert.equal(result.headers['content-range'], 'bytes */' + bytes.length)
  }
  const last = await request(ipa, cert, { method: 'HEAD', headers: { Range: 'bytes=-10' } })
  assert.equal(last.status, 206)
  assert.equal(last.headers['content-length'], '10')
  assert.equal(last.body.length, 0)
  const halves = await Promise.all(['bytes=0-129999', 'bytes=130000-'].map(Range =>
    request(ipa, cert, { headers: { Range } })))
  assert.equal(halves[0].headers['content-range'], 'bytes 0-129999/260000')
  assert.deepEqual(Buffer.concat(halves.map(r => r.body)), bytes)
}

test('installer rejects loopback, wildcard and non-literal hosts', async () => {
  for (const host of ['127.0.0.1', '0.0.0.0', 'localhost', '::', '::1', '[::1]', '::ffff:127.0.0.1']) {
    await assert.rejects(startInstaller({ host, file: '', release: {}, cert: '', key: '' }), /Wi-Fi/)
  }
})

test('hosted manifests expose only a session-scoped IPA and report package bytes', { skip: !host }, async t => {
  const { bytes, options } = await fixture(t)
  const start = () => startInstaller({ ...options, hosted: true })
  const unused = await start()
  t.after(unused.stop)
  const waiting = unused.waitForPackage()
  const url = new URL(unused.packageURL)
  assert.equal(unused.manifestURL, undefined)
  assert.equal(url.protocol, 'https:')
  assert.equal(url.hostname.replace(/^\[|\]$/g, ''), host)
  assert.match(url.pathname, /^\/[a-f0-9]{48}\/app\.ipa$/)
  assert.equal((await request(new URL('manifest.plist', url), options.cert)).status, 404)
  assert.equal((await request(url, options.cert, { method: 'HEAD' })).status, 200)
  assert.equal((await request(url, options.cert, { method: 'POST' })).status, 405)
  assert.equal((await request(url, options.cert, { headers: { Range: 'bytes=9-3' } })).status, 416)
  await unused.stop()
  assert.equal(await waiting, false)

  for (const partial of [true, false]) {
    const session = await start()
    t.after(session.stop)
    const received = session.waitForPackage()
    const finished = session.waitForTransfer(() => {})
    const stale = new URL(url.pathname, session.packageURL)
    assert.equal((await request(stale, options.cert)).status, 404)
    const response = await request(session.packageURL, options.cert, partial ? { headers: { Range: 'bytes=-1' } } : {})
    assert.equal(response.status, partial ? 206 : 200)
    assert.deepEqual(response.body, partial ? bytes.subarray(-1) : bytes)
    assert.equal(await received, true)
    assert.equal(await session.waitForPackage(), true)
    await session.stop()
    assert.equal(await finished, !partial)
  }
})

test('install progress counts unique IPA bytes and finishes after the last missing range', {
  skip: !host, timeout: 10000
}, async t => {
  const { bytes, options } = await fixture(t)
  for (const hosted of [false, true]) {
    const session = await startInstaller({ ...options, hosted })
    t.after(session.stop)
    const samples = []
    let finished = false
    const transfer = session.waitForTransfer(count => samples.push(count)).then(result => { finished = result })
    if (!hosted) await request(session.manifestURL, options.cert)
    await request(session.packageURL, options.cert, { method: 'HEAD' })
    assert.equal(samples.at(-1), 0)
    const range = value => request(session.packageURL, options.cert, { headers: { Range: value } })
    await Promise.all([range('bytes=50000-99999'), range('bytes=75000-149999')])
    await range('bytes=50000-99999')

    const lateSamples = []
    const late = session.waitForTransfer(count => lateSamples.push(count))
    assert.equal(lateSamples[0], 100000)
    await range('bytes=150000-')
    assert.equal(finished, false)
    await range('bytes=0-49999')
    await transfer
    assert.equal(finished, true)
    assert.equal(await late, true)
    for (const log of [samples, lateSamples]) {
      assert.equal(log.at(-1), bytes.length)
      assert.deepEqual(log, [...log].sort((a, b) => a - b))
    }
    await session.stop()
  }
})

test('disconnecting during a full IPA request leaves the transfer incomplete', { skip: !host, timeout: 10000 }, async t => {
  const { options } = await fixture(t, 16 * 1024 * 1024)
  const session = await startInstaller({ ...options, hosted: true })
  t.after(session.stop)
  const samples = []
  const finished = session.waitForTransfer(bytes => samples.push(bytes))
  await new Promise((resolve, reject) => {
    const req = https.get(session.packageURL, { ca: options.cert, agent: false }, res => {
      res.once('data', () => {
        res.destroy()
        resolve(undefined)
      })
      res.once('error', reject)
    })
    req.once('error', reject)
  })
  await session.stop()
  assert.equal(await finished, false)
  assert.ok(samples.every(bytes => bytes < options.release.size))
})

test('verified IPA stays pinned and installer sessions can be closed and restarted', { skip: !host }, async t => {
  const { dir, bytes, options } = await fixture(t)
  let stopped = 0
  const session = await startInstaller({ ...options, onStop: () => { stopped++ } })
  t.after(session.stop)
  const requested = session.waitForManifest()
  await fs.rename(options.file, path.join(dir, 'old.ipa'))
  await fs.writeFile(options.file, Buffer.alloc(bytes.length))
  await checkRoutes(session.manifestURL, options, bytes)
  assert.equal(await requested, true)
  await Promise.all([session.stop(), session.stop()])
  assert.equal(stopped, 1)
  await assert.rejects(request(session.manifestURL, options.cert))
  const next = await startInstaller(options)
  assert.notEqual(new URL(next.manifestURL).pathname, new URL(session.manifestURL).pathname)
  await request(next.manifestURL, options.cert, { method: 'HEAD' })
  const missed = next.waitForManifest()
  await next.stop()
  assert.equal(await missed, false)
  const manifestOnly = await startInstaller(options)
  t.after(manifestOnly.stop)
  await request(manifestOnly.manifestURL, options.cert)
  await manifestOnly.stop()
  assert.equal(await manifestOnly.waitForPackage(), false)
  const linked = path.join(dir, 'linked.ipa')
  await fs.symlink(options.file, linked)
  await assert.rejects(startInstaller({ ...options, file: linked }), /unavailable/)
  await fs.truncate(options.file, 10)
  await assert.rejects(startInstaller(options), /changed/)
})

test('Bare serves a trusted P-256 LAN manifest and both IPA ranges, then stops', {
  timeout: 20000, skip: !host || Boolean(spawnSync('bare', ['--version']).error)
}, async t => {
  const { dir, bytes, options } = await fixture(t)
  const script = path.join(dir, 'serve.cjs')
  await fs.writeFile(script, `
    const { startInstaller } = require(${JSON.stringify(require.resolve('../workers/lan-installer'))})
    const options = ${JSON.stringify(options)}
    options.onStop = () => console.log('stopped')
    startInstaller(options).then(async session => {
      setTimeout(session.stop, 10000).unref()
      console.log(session.manifestURL)
      console.log(await session.waitForManifest())
      let transferred = 0
      const finished = await session.waitForTransfer(bytes => { transferred = bytes })
      console.log(JSON.stringify({ finished, transferred }))
    })
  `, { mode: 0o600 })
  const child = spawn('bare', [script], { stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(() => { child.kill() })
  const errors = []
  child.stderr.on('data', chunk => errors.push(chunk))
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const url = (await lines.next()).value
  assert.ok(url, Buffer.concat(errors).toString())
  await checkRoutes(url, options, bytes)
  assert.equal((await lines.next()).value, 'true', Buffer.concat(errors).toString())
  assert.deepEqual(JSON.parse((await lines.next()).value), { finished: true, transferred: bytes.length })
  assert.equal((await lines.next()).value, 'stopped', Buffer.concat(errors).toString())
  await assert.rejects(request(url, options.cert))
})
