import { useCallback, useEffect, useRef, useState } from 'react'
import { projectKey } from '../lib/catalog'
import { call } from './client'

const linkFor = key => 'pear://' + key

function later(a, b) {
  return !!a && (!b || a.fork > b.fork || (a.fork === b.fork && a.length > b.length))
}

export function useLibrary() {
  const [projects, setProjects] = useState([])
  const [ready, setReady] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [sync, setSync] = useState({})
  const members = useRef(new Set())
  const requests = useRef(new Map())

  const replace = useCallback(items => {
    members.current = new Set(items.map(item => item.key))
    setProjects(previous => items.map(item => {
      const current = previous.find(entry => entry.key === item.key)
      return { ...item, summary: later(item.summary, current?.summary) ? item.summary : current?.summary || item.summary }
    }))
  }, [])

  const refresh = useCallback(key => {
    if (requests.current.has(key)) return requests.current.get(key)
    const valid = () => members.current.has(key) && requests.current.get(key) === request
    setSync(current => ({ ...current, [key]: { loading: true } }))
    const request = call('catalog', { link: linkFor(key) }).then(summary => {
      if (valid()) {
        setProjects(items => items.map(item => item.key === key && !later(item.summary, summary) ? { ...item, summary } : item))
        setSync(current => ({ ...current, [key]: {} }))
      }
      return summary
    }, error => {
      if (valid()) setSync(current => ({ ...current, [key]: { error: error.message } }))
      throw error
    }).finally(() => {
      if (requests.current.get(key) === request) requests.current.delete(key)
    })
    requests.current.set(key, request)
    return request
  }, [])

  const load = useCallback(async () => {
    setLoadError('')
    try {
      const items = await call('projects')
      replace(items)
      const queue = [...items]
      const syncNext = async () => {
        while (queue.length) {
          const { key } = queue.shift()
          if (members.current.has(key)) await refresh(key).catch(() => {})
        }
      }
      for (let i = 0; i < Math.min(items.length, 3); i++) void syncNext()
    } catch (error) {
      setLoadError(error.message)
    } finally { setReady(true) }
  }, [refresh, replace])

  useEffect(() => { void load() }, [load])

  async function add(link) {
    const key = projectKey(link)
    replace(await call('save', { link: linkFor(key) }))
    void refresh(key).catch(() => {})
  }

  async function saveGateway(key, gateway) {
    replace(await call('save', { link: linkFor(key), gateway }))
  }

  async function remove(key) {
    const items = await call('remove', { link: linkFor(key) })
    requests.current.delete(key)
    replace(items)
    setSync(current => {
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  return { projects, ready, loadError, load, sync, refresh, add, saveGateway, remove }
}

export function useHistory(key, refreshNumber) {
  const [history, setHistory] = useState(null)
  useEffect(() => {
    if (!key) return
    let active = true
    const input = { link: linkFor(key) }
    const seen = new Map()
    const append = (rows, saved = false) => {
      if (!active) return
      for (const row of rows) {
        const revision = row.fork + '/' + row.length
        if (!saved || !seen.has(revision)) seen.set(revision, row)
      }
      setHistory(current => ({ ...current, key, rows: [...seen.values()] }))
    }
    setHistory({ key, rows: [], loading: true, error: '' })
    call('savedHistory', input).then(rows => append(rows, true)).catch(() => {})
    call('history', input, row => append([row])).then(append).catch(error => {
      if (active) setHistory(current => ({ ...current, error: error.message }))
    }).finally(() => {
      if (active) setHistory(current => ({ ...current, loading: false }))
    })
    return () => { active = false }
  }, [key, refreshNumber])
  return history?.key === key ? history : null
}

export function versionChoices(summary, history, platform) {
  const previous = (history || []).filter(row => !summary || row.fork === summary.fork)
  previous.sort((a, b) => b.fork - a.fork || b.length - a.length)
  const snapshots = summary ? [summary, ...previous] : previous
  const choices = new Map()
  const checkpoints = new Set()
  for (const snapshot of snapshots) {
    const releases = snapshot.releases.filter(release => release.platform === platform)
    if (!releases.length) {
      const id = 'drive:' + snapshot.fork + '/' + snapshot.length
      if (!choices.has(id)) choices.set(id, { id, snapshot, release: null })
    }
    for (const release of releases) {
      const id = release.sha256
      if (!choices.has(id)) choices.set(id, { id, release, snapshot })
      if (release === releases[0] && !checkpoints.has(id)) {
        choices.set(id, { id, release, snapshot })
        checkpoints.add(id)
      }
    }
  }
  return [...choices.values()]
}
