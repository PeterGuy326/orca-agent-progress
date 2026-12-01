// The panel ↔ worker contract, declared once: src/panel.tsx and worker/main.mjs both read it.
export {}

/** Something the task produced that a person can open: a screenshot, a PR, a commit, a doc. */
export type Deliverable = {
  kind: 'image' | 'link' | 'commit' | 'pr'
  label: string
  /** The URL to open, or — for an image — the plugin-relative path to `Image src`. */
  value: string
  /** The original path or URL, shown when there is no preview. */
  raw?: string
}

/** A question the task is waiting on a person to answer. */
export type Decision = {
  text: string
  state: 'pending' | 'approved' | 'rejected'
  at: string
  note?: string
}

/** One task as the panel draws it. Everything here is evidence, never a guessed percentage. */
export type TaskRow = {
  /** Stable id: `<workspaceId>:<slug>`, what `progress.markSeen` takes. */
  key: string
  workspaceId: string
  workspace: string
  slug: string
  title: string
  /** Verified milestones. */
  done: number
  /** Milestones in the current plan; the plan is revisable, so this moves. */
  total: number
  /** `done / total`, 0 when the plan is empty. A display convenience, not a promise. */
  percent: number
  /** Current plan version and how many times it changed. */
  planVersion: number
  replans: number
  /** Failing tests, or null when nothing has reported them yet. */
  testsFail: number | null
  /** Recent failing-test counts, oldest first, for the trend. */
  testsTrend: number[]
  /** Commits since the task started. */
  commits: number
  /** Open questions the task is carrying. */
  questions: number
  /** Why it stopped, when it did. */
  blocked: string | null
  /** The next few unverified milestones. */
  pending: string[]
  /** What this task has produced, newest first: images first, then PRs, commits and links. */
  deliverables: Deliverable[]
  /** Questions waiting on a person; the panel shows them above everything else. */
  decisions: Decision[]
  /** ISO time of the last write. */
  updatedAt: string | null
  /** Human-readable "since you last looked" delta lines. */
  delta: string[]
  /** Orca's own agent state for the pane that runs this workspace, when known. */
  agentState: 'working' | 'blocked' | 'waiting' | 'done' | null
  /** Set when the state file exists but could not be read. */
  error?: string
}

export type Snapshot = {
  tasks: TaskRow[]
  /** How many workspaces were scanned, so an empty list is explainable. */
  workspaces: number
  /** Files that looked like tasks but did not parse. */
  errors: string[]
  scannedAt: number
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    /** Every task the plugin can find, sorted: blocked first, then most recently touched. */
    'progress.snapshot': { input: { limit?: number }; output: Snapshot }
    /** Move one task's "since you last looked" baseline to now. */
    'progress.markSeen': { input: { key: string }; output: { ok: boolean } }
    /** Answer a task's pending decision: `text` names the question being answered. */
    'progress.decide': { input: { key: string; text: string; approved: boolean }; output: { ok: boolean } }
    /** Add a root path to scan, for a host whose workspaces Orca does not list here. */
    'progress.addRoot': { input: { path: string }; output: { ok: boolean } }
    /** Move every task's baseline to now. */
    'progress.markAllSeen': { input: Record<string, never>; output: { count: number } }
  }
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginPanelEvents {
    /** Fired when Orca says an agent changed state, so the panel can re-ask for a snapshot. */
    'progress.agentsChanged': { working: number; blocked: number }
  }
}
