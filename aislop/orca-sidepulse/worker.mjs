import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const pollMs = 8_000
const doneMs = 20 * 60_000
const refreshMs = 60_000
const storageKey = 'publishedScopes'
const scopePattern = /^orca-[a-f0-9]{32}$/

async function findSidePulse() {
  const candidates = [
    join(homedir(), '.local/bin/sidepulse'),
    join(homedir(), '.local/share/sidepulse/venv/bin/sidepulse'),
    '/opt/homebrew/bin/sidepulse',
    '/usr/local/bin/sidepulse',
    ...(process.env.PATH ?? '').split(delimiter).filter(path => path.startsWith('/'))
      .map(path => join(path, 'sidepulse')),
  ]
  for (const candidate of candidates) {
    if (await access(candidate, constants.X_OK).then(() => true, () => false)) return candidate
  }
  throw new Error('SidePulse CLI is missing')
}

async function orcaJson(args) {
  // Point the packaged shim at the local client even when Orca inherits a terminal's environment.
  const env = { ...process.env }
  delete env.ORCA_CLI_COMMAND
  delete env.ORCA_ENVIRONMENT
  delete env.ORCA_PAIRING_CODE
  const { stdout } = await exec('/Applications/Orca.app/Contents/Resources/bin/orca',
    [...args, '--json'], { env, timeout: 6_000, maxBuffer: 8 * 1024 * 1024 })
  const reply = JSON.parse(stdout)
  if (!reply.ok) throw new Error(reply.error?.code ?? 'Orca query failed')
  return reply.result
}

export function sessionReport(environmentId, agent, now) {
  if (!agent.orcaSessionId) return null
  const scope = 'orca-' + createHash('sha256')
    .update(JSON.stringify([environmentId, agent.hostId, agent.orcaSessionId]))
    .digest('hex').slice(0, 32)
  let state
  switch (agent.state) {
    case 'working': state = 'working'; break
    case 'blocked':
    case 'waiting': state = 'blocked'; break
    case 'error':
    case 'failed': state = 'error'; break
    case 'done':
      if (!Number.isFinite(agent.updatedAt) || now - agent.updatedAt >= doneMs) return null
      if (agent.outcome === 'failure') state = 'error'
      else if (!agent.outcome || agent.outcome === 'success') state = 'done'
      else return null
      break
    default: return null
  }
  return { scope, state, version: state === 'done' ? agent.updatedAt : null }
}

async function report(executable, scope, state, title) {
  const { stdout } = await exec(executable,
    ['report', '--scope', scope, '--state', state, '--app', 'orca', '--title', title],
    { timeout: 4_000 })
  if (!JSON.parse(stdout).ok) throw new Error('SidePulse rejected a report')
}

let stopWorker

export default async function activate(orca) {
  const stored = (await orca.host.call('storage.get', { key: storageKey })).value
  const published = new Map(Array.isArray(stored)
    ? stored.filter(scope => typeof scope === 'string' && scopePattern.test(scope))
      .map(scope => [scope, null])
    : [])
  let stopped = false
  let inFlight
  let timer
  let lastStatus

  async function status(message, tone = 'neutral') {
    if (message === lastStatus) return
    await orca.host.call('statusBar.update', { id: 'bridge', tooltip: message, tone })
    orca.log(message)
    lastStatus = message
  }

  async function sync() {
    const desired = new Map()
    const now = Date.now()
    let hostCount = 1 // this Mac
    let unavailable = 0
    let environments = []
    try {
      const listed = await orcaJson(['environment', 'list'])
      environments = listed.environments
      hostCount += environments.length
    } catch {
      unavailable++
    }
    if (stopped) return

    const snapshots = await Promise.all([
      orcaJson(['agent', 'list']).then(result => ({ id: 'local', ...result }), () => null),
      ...environments.map(environment =>
        orcaJson(['agent', 'list', '--environment', environment.id])
          .then(result => ({ id: environment.id, ...result }), () => null)),
    ])
    for (const snapshot of snapshots) {
      if (!snapshot) {
        unavailable++
        continue
      }
      const { id, agents, truncated, hostScope } = snapshot
      // The local listing always omits paired-runtime hosts, which this loop
      // queries directly below, so only remote snapshots can add real omissions.
      if (truncated) unavailable++
      else if (id !== 'local' && hostScope?.omittedHostIds?.length) unavailable++
      for (const agent of agents ?? []) {
        const entry = sessionReport(id, agent, now)
        if (entry) desired.set(entry.scope, entry)
      }
    }
    if (stopped) return

    const executable = await findSidePulse()
    const save = () => orca.host.call('storage.set', { key: storageKey, value: [...published.keys()] })
    const retired = [...published.keys()].filter(scope => !desired.has(scope))
    for (const scope of retired) {
      await report(executable, scope, 'clear', 'Orca session')
      published.delete(scope)
    }
    if (retired.length) await save()

    const added = [...desired.keys()].filter(scope => !published.has(scope))
    for (const scope of added) published.set(scope, null)
    if (added.length) {
      try {
        await save()
      } catch (error) {
        for (const scope of added) published.delete(scope)
        throw error
      }
    }
    for (const { scope, state, version } of desired.values()) {
      if (stopped) return
      const last = published.get(scope)
      if (last?.state === state && last.version === version &&
          (state === 'done' || now - last.sentAt < refreshMs)) continue
      await report(executable, scope, state, 'Orca session')
      published.set(scope, { state, version, sentAt: now })
    }

    const summary = `SidePulse: ${hostCount} host(s), ${desired.size} reported session(s)`
    await status(unavailable ? `${summary}, ${unavailable} unavailable or incomplete` : summary,
      unavailable ? 'warning' : 'neutral')
  }

  function schedule() {
    if (stopped || inFlight) return
    clearTimeout(timer)
    inFlight = sync().catch(error => {
      const reason = error.message === 'SidePulse CLI is missing'
        ? 'SidePulse CLI is missing'
        : 'SidePulse status could not be delivered; check the local SidePulse service'
      return status(reason, 'warning').catch(() => {})
    }).finally(() => {
      inFlight = undefined
      if (!stopped) timer = setTimeout(schedule, pollMs)
    })
  }

  const subscription = orca.events.on('agent.status.changed', schedule)
  stopWorker = async () => {
    stopped = true
    clearTimeout(timer)
    subscription.dispose()
    await inFlight
    if (!published.size) return
    const executable = await findSidePulse()
    await Promise.allSettled([...published.keys()].map(scope => report(executable, scope, 'clear')))
  }
  schedule()
}

export async function deactivate() {
  await stopWorker?.()
}
