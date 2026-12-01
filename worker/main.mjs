// The plugin's worker: it reads the `.progress` files the CLI writes in each workspace, adds the
// git signal Orca already has on disk, and answers the panel. Nothing here guesses a percentage:
// a milestone counts only after the agent ran its own check and recorded it.
import { existsSync, readdirSync } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, writeFile, rename } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** @type {import('orca/worker').Activate} */
export default async function activate(orca) {
  /** @type {Map<string, string>} task key -> absolute state file path, for markSeen */
  const files = new Map()
  /** @type {Map<string, string>} workspaceId -> Orca's agent state */
  const agentStates = new Map()

  const stateDirName = async () => {
    const value = await orca.settings.get('stateDir')
    return typeof value === 'string' && value.trim() ? value.trim() : '.progress'
  }

  async function scan() {
    const errors = []
    /** @type {any[]} */
    const tasks = []
    const { roots, workspaces } = await resolveRoots(orca)
    const dirName = await stateDirName()
    orca.log(`scan: ${roots.length} root(s), dir=${dirName}`)
    const seen = new Set()
    for (const workspace of roots) {
      if (!workspace?.path) {
        continue
      }
      const dir = join(workspace.path, dirName, 'tasks')
      let names = []
      try {
        names = (await readdir(dir)).filter((name) => name.endsWith('.json'))
      } catch (error) {
        orca.log(`miss: ${workspace.path} (${message(error)})`)
        continue
      }
      for (const name of names) {
        const file = join(dir, name)
        try {
          const raw = JSON.parse(await readFile(file, 'utf8'))
          const row = await buildRow(orca, workspace, raw, file, agentStates, name)
          if (!row) {
            continue
          }
          seen.add(row.key)
          files.set(row.key, file)
          tasks.push(row)
        } catch (error) {
          errors.push(`${basename(file)}: ${message(error)}`)
        }
      }
    }

    tasks.sort((a, b) => {
      const blocked = Number(Boolean(b.blocked)) - Number(Boolean(a.blocked))
      if (blocked !== 0) {
        return blocked
      }
      return String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''))
    })

    return { tasks, workspaces: workspaces.length, errors, scannedAt: Date.now() }
  }

  orca.panels.handle('progress.snapshot', async (input) => {
    const { limit } = input ?? {}
    const snapshot = await scan()
    const max = Number.isInteger(limit) && limit > 0 ? limit : Number(await orca.settings.get('rowLimit')) || 8
    return { ...snapshot, tasks: snapshot.tasks.slice(0, max) }
  })

  orca.panels.handle('progress.markSeen', async ({ key }) => {
    const file = files.get(key)
    if (!file) {
      return { ok: false }
    }
    const raw = JSON.parse(await readFile(file, 'utf8'))
    stampSeen(raw)
    await writeJson(file, raw)
    return { ok: true }
  })

  orca.panels.handle('progress.decide', async ({ key, text, approved }) => {
    const file = files.get(key)
    if (!file) {
      return { ok: false }
    }
    const raw = JSON.parse(await readFile(file, 'utf8'))
    const milestone = (raw.plan ?? []).find((item) => item?.decision?.text === text)
    if (!milestone) {
      return { ok: false }
    }
    milestone.decision.state = approved ? 'approved' : 'rejected'
    milestone.decision.decided_at = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
    await writeJson(file, raw)
    return { ok: true }
  })

  orca.panels.handle('progress.addRoot', async ({ path }) => {
    const current = String((await orca.settings.get('extraRoots')) ?? '')
    const lines = current.split('\n').map((line) => line.trim()).filter(Boolean)
    if (!lines.includes(String(path).trim())) {
      lines.push(String(path).trim())
      await orca.settings.set('extraRoots', lines.join('\n'))
    }
    return { ok: true }
  })

  orca.panels.handle('progress.markAllSeen', async () => {
    const snapshot = await scan()
    let count = 0
    for (const task of snapshot.tasks) {
      const file = files.get(task.key)
      if (!file) {
        continue
      }
      try {
        const raw = JSON.parse(await readFile(file, 'utf8'))
        stampSeen(raw)
        await writeJson(file, raw)
        count += 1
      } catch {
        // A file that went away between the scan and the write is already gone; nothing to mark.
      }
    }
    return { count }
  })

  orca.commands.register('progress.refresh', async () => {
    const snapshot = await scan()
    orca.panels.post('progress.agentsChanged', counts(snapshot))
    return `${snapshot.tasks.length} 个任务 · ${snapshot.workspaces} 个工作区已扫`
  })

  orca.commands.register('progress.markAllSeen', async () => {
    const snapshot = await scan()
    let count = 0
    for (const task of snapshot.tasks) {
      const file = files.get(task.key)
      if (!file) {
        continue
      }
      try {
        const raw = JSON.parse(await readFile(file, 'utf8'))
        stampSeen(raw)
        await writeJson(file, raw)
        count += 1
      } catch {
        // Same as above.
      }
    }
    return `已把 ${count} 个任务的基准推到当前时刻`
  })

  orca.events.on('agent.status.changed', (payload) => {
    if (payload?.workspaceListId || payload?.workspaceId) {
      agentStates.set(payload.workspaceListId ?? payload.workspaceId, payload.state)
    }
    orca.panels.post('progress.agentsChanged', {
      working: 0,
      blocked: payload?.state === 'blocked' ? 1 : 0
    })
  })

  orca.log('agent-progress worker ready')
}

function counts(snapshot) {
  const blocked = snapshot.tasks.filter((task) => task.blocked).length
  const working = snapshot.tasks.filter((task) => task.agentState === 'working').length
  return { working, blocked }
}

/** Where a task can live: Orca's workspaces on every host, plus any root the person added. */
async function resolveRoots(orca) {
  /** @type {{ id: string, name: string, path: string }[]} */
  const roots = []
  const seen = new Set()
  let workspaces = []

  const add = (id, name, path) => {
    const resolved = toReadablePath(path)
    if (!resolved || seen.has(resolved)) {
      return
    }
    seen.add(resolved)
    roots.push({ id: String(id ?? resolved), name: String(name ?? basename(resolved)), path: resolved })
  }

  try {
    const listed = await orca.host.call('workspace.list', { includeStatus: true })
    workspaces = Array.isArray(listed?.workspaces) ? listed.workspaces : []
    for (const workspace of workspaces) {
      add(workspace.id, workspace.name, workspace.path)
    }
  } catch (error) {
    orca.log(`workspace.list failed: ${message(error)}`)
  }

  if (roots.length === 0) {
    try {
      const projects = await orca.host.call('project.list', undefined)
      for (const project of projects?.projects ?? []) {
        add(project.id, project.name, project.path)
      }
    } catch (error) {
      orca.log(`project.list failed: ${message(error)}`)
    }
  }

  for (const line of String((await orca.settings.get('extraRoots')) ?? '').split('\n')) {
    const trimmed = line.trim()
    if (trimmed) {
      add(trimmed, basename(trimmed.replace(/[\\/]+$/, '')), trimmed)
    }
  }

  for (const root of roots) {
    root.remote = await gitRemote(root.path)
  }
  return { roots, workspaces }
}

async function gitRemote(path) {
  try {
    const { stdout } = await run('git', ['-C', path, 'remote', 'get-url', 'origin'], { timeout: 5000, windowsHide: true })
    let url = stdout.trim()
    if (!url) {
      return null
    }
    url = url.replace(/^git@([^:]+):/, 'https://$1/').replace(/\.git$/, '')
    return /^https?:\/\//.test(url) ? url : null
  } catch {
    return null
  }
}

/** Orca on Windows reports a WSL workspace as /home/you/project; read that through the WSL share. */
function toReadablePath(path) {
  if (typeof path !== 'string' || !path) {
    return null
  }
  if (process.platform !== 'win32' || !path.startsWith('/') || existsSync(path)) {
    return path
  }
  for (const distro of wslDistros()) {
    const candidate = `\\\\wsl.localhost\\${distro}${path.replace(/\//g, '\\')}`
    if (existsSync(candidate)) {
      return candidate
    }
  }
  return path
}

let distros = null
function wslDistros() {
  if (distros) {
    return distros
  }
  distros = []
  for (const share of ['\\\\wsl.localhost', '\\\\wsl$']) {
    try {
      distros.push(...readdirSync(share))
    } catch {
      // Not on Windows, or no WSL: nothing to map.
    }
  }
  return distros
}

async function buildRow(orca, workspace, raw, file, agentStates, fileName) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.plan)) {
    return null
  }
  const done = raw.plan.filter((milestone) => milestone?.done).length
  const total = raw.plan.length
  const tests = raw.tests ?? null
  const history = Array.isArray(raw.history) ? raw.history : []
  const commits = await commitCount(workspace.path, raw.git?.base)
  const replans = Array.isArray(raw.replans) ? raw.replans.length : 0
  const slug = String(raw.slug ?? basename(file, '.json'))
  const key = `${workspace.id ?? workspace.path}:${slug}`
  const state = agentStates.get(workspace.id) ?? null
  const { deliverables, decisions } = await collectEvidence(orca, workspace, raw, fileName)

  return {
    key,
    workspaceId: String(workspace.id ?? workspace.path),
    workspace: String(workspace.name ?? basename(workspace.path)),
    slug,
    title: String(raw.title ?? slug),
    done,
    total,
    percent: total > 0 ? Math.round((done / total) * 100) : 0,
    planVersion: Number(raw.plan_version ?? 1),
    replans,
    testsFail: typeof tests?.fail === 'number' ? tests.fail : null,
    testsTrend: history
      .map((entry) => entry?.fail)
      .filter((value) => typeof value === 'number')
      .slice(-12),
    commits,
    questions: Number(raw.questions ?? 0),
    blocked: typeof raw.blocked === 'string' && raw.blocked ? raw.blocked : null,
    deliverables,
    decisions,
    pending: raw.plan
      .filter((milestone) => !milestone?.done)
      .slice(0, 3)
      .map((milestone) => String(milestone?.text ?? '')),
    updatedAt: typeof raw.updated === 'string' ? raw.updated : null,
    delta: deltaLines(raw, history, seenIndex(raw), commits, done),
    agentState: state
  }
}

const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i
const OWN_ASSET_DIR = 'assets/deliverables'

/** Turn a task's milestones into things a person can open: a picture, a PR, a commit, a doc. */
async function collectEvidence(orca, workspace, raw, fileName) {
  const deliverables = []
  const decisions = []
  for (const milestone of raw.plan ?? []) {
    if (milestone?.decision && milestone.decision.state !== 'rejected') {
      decisions.push({
        text: String(milestone.decision.text ?? ''),
        state: milestone.decision.state === 'approved' ? 'approved' : 'pending',
        at: String(milestone.decision.at ?? ''),
        ...(milestone.decision.note ? { note: String(milestone.decision.note) } : {})
      })
    }
    for (const item of milestone?.deliverables ?? []) {
      const value = String(item.value ?? '')
      const label = String(item.label ?? '') || basename(value)
      const resolved = await resolveDeliverable(orca, workspace, milestone, value, fileName)
      deliverables.push({ kind: IMAGE_EXT.test(value) ? 'image' : 'link', label, value: resolved, raw: value })
    }
    for (const item of milestone?.links ?? []) {
      deliverables.push({ kind: 'link', label: String(item.label ?? '').trim() || nameFromUrl(item.value), value: item.value, raw: item.value })
    }
    if (milestone?.pr) {
      deliverables.push({ kind: 'pr', label: `PR ${prNumberOf(milestone.pr)}`, value: prUrl(milestone.pr, workspace), raw: String(milestone.pr) })
    }

    if (milestone?.commit) {
      deliverables.push({ kind: 'commit', label: shortSha(milestone.commit), value: commitUrl(milestone.commit, workspace), raw: String(milestone.commit) })
    }
  }
  const rank = { image: 0, pr: 1, commit: 2, link: 3 }
  const seen = new Set()
  const unique = deliverables.filter((item) => {
    const id = `${item.kind}:${item.raw ?? item.value}`
    if (seen.has(id)) {
      return false
    }
    seen.add(id)
    return true
  })
  let images = 0
  const capped = unique.filter((item) => item.kind !== 'image' || ++images <= 2)
  capped.sort((a, b) => rank[a.kind] - rank[b.kind])
  const pendingFirst = decisions.filter((d) => d.state === 'pending')
  const answered = decisions.filter((d) => d.state !== 'pending')
  return { deliverables: capped, decisions: [...pendingFirst, ...answered] }
}

/** Images must live in the plugin folder to draw, so copy them out of the workspace once. */
async function resolveDeliverable(orca, workspace, milestone, value, fileName) {
  if (/^https?:\/\//.test(value) || !IMAGE_EXT.test(value)) {
    return value
  }
  const source = isAbsolute(value) ? value : join(workspace.path, value)
  const ext = (value.match(IMAGE_EXT)?.[0] ?? '.png').toLowerCase()
  const name = `${safePart(basename(fileName, '.json'))}-${milestone.id}-${shortHash(source)}${ext}`
  const target = fileURLToPath(new URL(`../${OWN_ASSET_DIR}/${name}`, import.meta.url))
  try {
    await mkdir(dirname(target), { recursive: true })
    if (!existsSync(target)) {
      await copyFile(source, target)
    }
    return `${OWN_ASSET_DIR}/${name}`
  } catch (error) {
    orca.log(`deliverable copy failed: ${value} (${message(error)})`)
    return value
  }
}

function safePart(text) {
  return String(text).replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x'
}

function shortHash(text) {
  let h = 0
  for (let i = 0; i < text.length; i += 1) {
    h = (h * 31 + text.charCodeAt(i)) | 0
  }
  return Math.abs(h).toString(36).slice(0, 6)
}

/** A short, readable name for a URL: the PR number, the repo path, or the file name. */
function nameFromUrl(value) {
  const text = String(value)
  const pr = text.match(/\/pull\/(\d+)/)
  if (pr) {
    return `PR ${pr[1]}`
  }
  try {
    const url = new URL(text)
    const tail = url.pathname.split('/').filter(Boolean).slice(-2).join('/')
    return tail || url.hostname
  } catch {
    return text.replace(/^https?:\/\//, '').split('/').slice(0, 2).join('/')
  }
}

function shortSha(value) {
  return String(value).slice(0, 7)
}

function prNumberOf(value) {
  const match = String(value).match(/(\d+)/)
  return match ? match[1] : String(value)
}

/** A task keeps whatever remote its workspace has; without one, show the value as written. */
function remoteOf(workspace) {
  return workspace.remote ?? null
}

function prUrl(value, workspace) {
  if (/^https?:\/\//.test(String(value))) {
    return String(value)
  }
  const remote = remoteOf(workspace)
  return remote ? `${remote}/pull/${prNumberOf(value)}` : String(value)
}

function commitUrl(value, workspace) {
  const remote = remoteOf(workspace)
  return remote ? `${remote}/commit/${value}` : String(value)
}

function seenIndex(raw) {
  const seq = Number(raw.seen_seq)
  return Number.isInteger(seq) && seq > 0 ? seq : null
}

/** The panel's whole point: what changed since this person last looked. */
function deltaLines(raw, history, seq, commits, done) {
  if (history.length === 0) {
    return []
  }
  const base = seq ? history[Math.min(seq, history.length) - 1] : history[0]
  if (!base) {
    return []
  }
  const parts = []
  const doneDelta = done - Number(base.done ?? 0)
  if (doneDelta !== 0) {
    parts.push(`${signed(doneDelta)} 节点`)
  }
  const commitDelta = commits - Number(base.commits ?? 0)
  if (commitDelta !== 0) {
    parts.push(`${signed(commitDelta)} commit`)
  }
  const currentFail = typeof raw.tests?.fail === 'number' ? raw.tests.fail : null
  const baseFail = typeof base.fail === 'number' ? base.fail : null
  if (currentFail !== null && baseFail !== null && currentFail !== baseFail) {
    parts.push(`失败测试 ${baseFail}→${currentFail}${currentFail < baseFail ? '↓' : '↑'}`)
  }
  const questionDelta = Number(raw.questions ?? 0) - Number(base.q ?? 0)
  if (questionDelta !== 0) {
    parts.push(`${signed(questionDelta)} 未决问题`)
  }
  const replanDelta = (Array.isArray(raw.replans) ? raw.replans.length : 0) - (Number(raw.seen_replans) || 0)
  if (replanDelta > 0) {
    parts.push(`计划变更 ${replanDelta} 次`)
  }
  if (parts.length === 0) {
    return [seq ? '距你上次查看：无变化' : '自建立以来：还没有节点变化']
  }
  return [`${seq ? '距你上次查看' : '自建立以来'}：${parts.join(' · ')}`]
}

async function commitCount(path, base) {
  if (!base) {
    return 0
  }
  try {
    const { stdout } = await run('git', ['-C', path, 'rev-list', '--count', `${base}..HEAD`], {
      timeout: 5000,
      windowsHide: true
    })
    const count = Number(stdout.trim())
    return Number.isFinite(count) ? count : 0
  } catch {
    return 0
  }
}

function stampSeen(raw) {
  raw.last_seen = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  raw.seen_seq = Array.isArray(raw.history) ? raw.history.length : 0
  raw.seen_replans = Array.isArray(raw.replans) ? raw.replans.length : 0
}

async function writeJson(file, value) {
  const temp = `${file}.plugin.tmp`
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(temp, file)
}

function signed(value) {
  return `${value > 0 ? '+' : ''}${value}`
}

function message(error) {
  return error instanceof Error ? error.message : String(error)
}
