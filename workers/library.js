const fs = require('fs')
const { projectKey, gatewayBase, revision } = require('../lib/catalog')

class ProjectLibrary {
  constructor(file, URLType) {
    this.file = file
    this.URLType = URLType
    this.records = []
    this.members = new Map()
    this.writes = Promise.resolve()
  }

  async open() {
    try { this.records = JSON.parse(await fs.promises.readFile(this.file, 'utf8')) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    for (const { key } of this.records) this.members.set(key, Symbol(key))
  }

  list() {
    return this.records.map(({ key, gateway, summary }) => ({ key, gateway, summary }))
  }

  history(key) {
    return this.records.find(item => item.key === key)?.history || []
  }

  change(update) {
    const write = this.writes.then(async () => {
      const next = update(this.records)
      if (next === this.records) return
      const tmp = this.file + '.tmp'
      await fs.promises.writeFile(tmp, JSON.stringify(next), { mode: 0o600 })
      await fs.promises.rename(tmp, this.file)
      const keys = new Set(next.map(item => item.key))
      for (const key of this.members.keys()) {
        if (!keys.has(key)) this.members.delete(key)
      }
      for (const key of keys) {
        if (!this.members.has(key)) this.members.set(key, Symbol(key))
      }
      this.records = next
    })
    this.writes = write.catch(() => {})
    return write
  }

  async edit(method, input) {
    const key = projectKey(input.link)
    await this.change(records => {
      if (method === 'remove') return records.filter(item => item.key !== key)
      const existing = records.find(item => item.key === key)
      const gateway = input.gateway === undefined ? existing?.gateway || '' : gatewayBase(input.gateway.trim(), this.URLType)
      if (!existing) return [...records, { key, gateway }]
      if (existing.gateway === gateway) return records
      return records.map(item => item.key === key ? { ...item, gateway } : item)
    })
    return this.list()
  }

  remember(key, member, head, older = []) {
    return this.change(records => {
      if (!member || this.members.get(key) !== member) return records
      const item = records.find(record => record.key === key)
      const saved = item.summary
      if (saved && head.fork < saved.fork) return records
      const keepLatest = saved && head.fork === saved.fork && head.length < saved.length
      const icon = head.icon === undefined && saved?.fork === head.fork ? saved?.icon : head.icon
      const summary = keepLatest ? saved : { ...revision(head), icon: icon || null }
      const history = new Map()
      for (const row of item.history || []) {
        if (row.fork === summary.fork) history.set(row.length, row)
      }
      if (!history.has(head.length)) history.set(head.length, revision(head))
      for (const row of older) {
        if (row.fork === summary.fork) history.set(row.length, row)
      }
      const ordered = [...history.values()].sort((a, b) => b.length - a.length)
      if (JSON.stringify(summary) === JSON.stringify(saved) && JSON.stringify(ordered) === JSON.stringify(item.history)) return records
      return records.map(record => record.key === key ? { key, gateway: record.gateway, summary, history: ordered } : record)
    })
  }
}

module.exports = ProjectLibrary
