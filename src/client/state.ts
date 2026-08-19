/**
 * Config store for the thinking-keyword surface: the persisted user
 * configuration (rules, behaviors, per-workspace action gate, restart
 * budget) plus the notify-fired latch that disables restart after a
 * notification. One shared instance, created in apply and handed to every
 * registration; the annotation engine subscribes to the same instance.
 */
import { defineStore } from '@deepseek-ai/dsh-client-runtime/client'
import type { StoreHandle } from '@deepseek-ai/dsh-client-ui-slots'

export type ThinkKwBehavior = 'none' | 'notify' | 'restart'

/** One keyword rule: match text, underline/strip color, and the action dropdown selection. */
export interface ThinkKwRule {
  id: string
  keyword: string
  color: string
  behavior: ThinkKwBehavior
  /** Detection threshold for the restart action: restart fires after this many hits (default 3). */
  restartHits: number
}

/** The persisted thinking-keyword configuration. */
export interface ThinkKwConfig {
  caseSensitive: boolean
  /** Consecutive auto-restart budget; reaching 0 skips further restarts until re-armed. */
  maxRestarts: number
  /** Workspaces where notify/restart actions run. Empty = actions off everywhere. */
  workspaceIds: string[]
  rules: ThinkKwRule[]
  /** Rule ids whose notify action already fired (their restart stays disabled until reset). */
  notifyFired: string[]
  /** Remaining auto-restart budget. */
  budget: number
}

/** Write set for the config store (draft mutators; the framework bakes the draft away). */
export type ThinkKwActions = {
  setCaseSensitive(d: ThinkKwConfig, value: boolean): void
  setMaxRestarts(d: ThinkKwConfig, value: number): void
  toggleWorkspace(d: ThinkKwConfig, id: string): void
  addRule(d: ThinkKwConfig, keyword: string, color: string): void
  removeRule(d: ThinkKwConfig, id: string): void
  updateRule(d: ThinkKwConfig, id: string, patch: { keyword?: string; color?: string; behavior?: ThinkKwBehavior; restartHits?: number }): void
  markNotifyFired(d: ThinkKwConfig, ruleId: string): void
  resetNotifyFired(d: ThinkKwConfig, ruleId: string): void
  resetBudget(d: ThinkKwConfig): void
  spendBudget(d: ThinkKwConfig): void
}

export const PRESETS: readonly ThinkKwRule[] = [
  { id: 'preset-let-me', keyword: 'let me', color: '#e5484d', behavior: 'none', restartHits: 3 },
  { id: 'preset-i-am', keyword: 'i am', color: '#30a46c', behavior: 'none', restartHits: 3 },
]

/** Sanitized restart-detection threshold (default 3; heals rules persisted before the field existed). */
export function restartHitsOf(rule: ThinkKwRule): number {
  const parsed = Math.floor(Number(rule.restartHits))
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 3
}

/** Legacy localStorage key written by the dynamic-plugin era (cordis think-1). */
const LEGACY_KEY = 'thinkkw.config.v1'

function isBehavior(value: unknown): value is ThinkKwBehavior {
  return value === 'notify' || value === 'restart'
}

/** Best-effort migration of the dynamic-plugin era configuration. */
function migrateLegacy(): ThinkKwConfig | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined
    const raw = localStorage.getItem(LEGACY_KEY)
    if (raw === null || raw === '') return undefined
    const saved = JSON.parse(raw) as { caseSensitive?: unknown; maxRestarts?: unknown; workspaceIds?: unknown; rules?: unknown }
    if (saved === null || typeof saved !== 'object' || !Array.isArray(saved.rules)) return undefined
    const rules: ThinkKwRule[] = []
    let seq = 0
    for (const entry of saved.rules) {
      if (entry === null || typeof entry !== 'object') continue
      const keyword = typeof entry.keyword === 'string' ? entry.keyword : ''
      if (keyword.trim() === '') continue
      const color = /^#[0-9a-f]{6}$/i.test(String(entry.color)) ? String(entry.color) : '#5b8def'
      rules.push({
        id: typeof entry.id === 'string' && entry.id !== '' ? entry.id : `rule-${++seq}`,
        keyword,
        color,
        behavior: isBehavior(entry.behavior) ? entry.behavior : 'none',
        restartHits: 3,
      })
    }
    const max = Math.floor(Number(saved.maxRestarts))
    return {
      caseSensitive: saved.caseSensitive === true,
      maxRestarts: Number.isFinite(max) && max >= 1 ? max : 1000,
      workspaceIds: Array.isArray(saved.workspaceIds) ? saved.workspaceIds.filter((x): x is string => typeof x === 'string') : [],
      rules,
      notifyFired: [],
      budget: Number.isFinite(max) && max >= 1 ? max : 1000,
    }
  } catch {
    return undefined
  }
}

/** Build the config store handle. One handle per apply; never export one at module level. */
export function createThinkKwConfigHandle(): StoreHandle<ThinkKwConfig, ThinkKwActions> {
  return defineStore<ThinkKwConfig, ThinkKwActions>({
    init: () => migrateLegacy() ?? {
      caseSensitive: false,
      maxRestarts: 1000,
      workspaceIds: [],
      rules: PRESETS.map(rule => ({ ...rule })),
      notifyFired: [],
      budget: 1000,
    },
    persist: 'thinkkw.config.v2',
    actions: {
      setCaseSensitive(d, value) { d.caseSensitive = value },
      setMaxRestarts(d, value) {
        const parsed = Math.floor(value)
        const max = Number.isFinite(parsed) && parsed >= 1 ? parsed : 1000
        d.maxRestarts = max
        d.budget = max
      },
      toggleWorkspace(d, id) {
        const i = d.workspaceIds.indexOf(id)
        if (i === -1) d.workspaceIds.push(id)
        else d.workspaceIds.splice(i, 1)
      },
      addRule(d, keyword, color) {
        const kw = keyword.trim()
        if (kw === '') return
        d.rules.push({ id: `rule-${Date.now().toString(36)}-${Math.floor(Math.random() * 46656).toString(36)}`, keyword: kw, color, behavior: 'none', restartHits: 3 })
      },
      removeRule(d, id) {
        const i = d.rules.findIndex(rule => rule.id === id)
        if (i !== -1) d.rules.splice(i, 1)
      },
      updateRule(d, id, patch) {
        const rule = d.rules.find(candidate => candidate.id === id)
        if (rule === undefined) return
        if (patch.keyword !== undefined) rule.keyword = patch.keyword
        if (patch.color !== undefined) rule.color = patch.color
        if (patch.behavior !== undefined) rule.behavior = patch.behavior
        if (patch.restartHits !== undefined) {
          const parsed = Math.floor(patch.restartHits)
          if (Number.isFinite(parsed) && parsed >= 1) rule.restartHits = parsed
        }
      },
      markNotifyFired(d, ruleId) {
        if (d.notifyFired.indexOf(ruleId) === -1) d.notifyFired.push(ruleId)
      },
      resetNotifyFired(d, ruleId) {
        const i = d.notifyFired.indexOf(ruleId)
        if (i !== -1) d.notifyFired.splice(i, 1)
      },
      resetBudget(d) { d.budget = d.maxRestarts },
      spendBudget(d) { if (d.budget > 0) d.budget -= 1 },
    },
  })
}

export interface ToastItem {
  id: string
  text: string
  color: string
}

export interface ToastState {
  items: ToastItem[]
}

export type ToastActions = {
  push(d: ToastState, item: ToastItem): void
  remove(d: ToastState, id: string): void
}

/** Transient toast store (no persistence): the frame-wide overlay reads it. */
export function createToastHandle(): StoreHandle<ToastState, ToastActions> {
  return defineStore<ToastState, ToastActions>({
    init: () => ({ items: [] }),
    actions: {
      push(d, item) { d.items.push(item) },
      remove(d, id) {
        const i = d.items.findIndex(t => t.id === id)
        if (i !== -1) d.items.splice(i, 1)
      },
    },
  })
}
