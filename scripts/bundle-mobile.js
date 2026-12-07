const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { main } = require('../package.json')

const cli = require.resolve('expo/bin/cli')
const env = { ...process.env, NODE_ENV: 'production' }

for (const platform of ['ios', 'android']) {
  const output = path.join('out', platform, 'Grocer')
  fs.rmSync(output, { recursive: true, force: true })
  try {
    execFileSync(process.execPath, [
      cli, 'export:embed', '--platform', platform, '--entry-file', main, '--dev', 'false',
      '--bundle-output', path.join(output, 'app.bundle'), '--assets-dest', output
    ], { env, stdio: 'inherit' })
  } catch (error) {
    fs.rmSync(output, { recursive: true, force: true })
    throw error
  }
}
