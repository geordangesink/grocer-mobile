const fs = require('fs')
const sodium = require('sodium-native')
const b4a = require('b4a')

async function measure(stream, release, write, progress) {
  const state = b4a.alloc(sodium.crypto_hash_sha256_STATEBYTES)
  sodium.crypto_hash_sha256_init(state)
  let size = 0
  let last = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > release.size) throw new Error('The download exceeds its advertised size.')
    sodium.crypto_hash_sha256_update(state, chunk)
    if (write) await write(chunk)
    if (progress && Date.now() - last >= 300) {
      progress(size)
      last = Date.now()
    }
  }
  const digest = b4a.alloc(32)
  sodium.crypto_hash_sha256_final(state, digest)
  return size === release.size && b4a.toString(digest, 'hex') === release.sha256
}

async function downloadVerified(drive, blobs, release, file, progress) {
  try {
    const stat = await fs.promises.stat(file)
    if (stat.size === release.size && await measure(fs.createReadStream(file), release)) return
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const entry = await drive.entry(release.path, { timeout: 30000 })
  if (!entry?.value.blob || await blobs.getByteLength(entry.value.blob) !== release.size) {
    throw new Error('The package on the drive does not match the catalog.')
  }
  const temporary = file + '.partial'
  try {
    const dest = await fs.promises.open(temporary, 'w', 0o600)
    try {
      const stream = blobs.createReadStream(entry.value.blob, { timeout: 45000 })
      const valid = await measure(stream, release, async chunk => {
        let offset = 0
        while (offset < chunk.length) {
          const result = await dest.write(chunk, offset, chunk.length - offset)
          const written = typeof result === 'number' ? result : result.bytesWritten
          if (!written) throw new Error('Unable to write the download.')
          offset += written
        }
      }, progress)
      if (!valid) throw new Error('The downloaded package failed its size or SHA-256 check.')
    } finally { await dest.close() }
    await fs.promises.rename(temporary, file)
  } finally { await fs.promises.rm(temporary, { force: true }) }
}

module.exports = { downloadVerified }
