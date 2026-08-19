/**
 * Annotation engine + action driver for the thinking-keyword surface.
 * React-free: owns the MutationObserver, the CSS Custom Highlight
 * registrations, the block-bottom bars, the sidebar workspace dot toggles,
 * and the notify / stop-and-restart action flow. Long-lived state is the
 * config store instance plus the per-session presence table; every DOM
 * artifact is rebuilt idempotently from the live tree on each scan.
 */
import type { ClientContext, SessionId } from '@deepseek-ai/dsh-client-runtime/client'
import type { StoreInstance } from '@deepseek-ai/dsh-client-ui-slots'
import type { IConversation } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { restartHitsOf } from './state.ts'
import type { ThinkKwActions, ThinkKwConfig, ThinkKwRule, ToastActions, ToastState } from './state.ts'

/** Structural minimum of the workspace views the sidebar toggle matcher reads. */
export interface WorkspaceItemLike {
  workspaceId: string
  title?: string | null
  sessionIds?: readonly string[]
}

/** One feeder flush: everything the dock entry observed about the current session. */
export interface ThinkKwSnapshotPayload {
  sessionId: SessionId
  texts: string[]
  workspaceItems: readonly WorkspaceItemLike[]
  workspaceId: string | null
  running: boolean
  blank: boolean
  firstPrompt: string | null
}

/** Timer mixin subset the engine uses (optional service, read via ctx.get). */
interface TimerFace {
  timeout(callback: () => void, delay: number): () => void
  debounce<F extends (...args: never[]) => void>(callback: F, delay: number): F & { dispose(): void }
}

/** Highlight-registry subset (typed locally so an older lib.dom cannot break the bundle). */
interface HighlightRegistryFace {
  delete(name: string): void
  set(name: string, value: unknown): void
}

export interface ThinkKwEngine {
  /** Feed one session-snapshot flush; drives detection, actions, and the annotation rescan. */
  pushSnapshot(payload: ThinkKwSnapshotPayload): void
  /** Reset the presence baseline for one rule so its action can fire on the next appearance. */
  rearmRule(ruleId: string): void
  /** Tear the engine down (observer, highlights, injected DOM nodes, subscriptions). */
  dispose(): void
}

export function createThinkKwEngine(deps: {
  ctx: ClientContext
  config: StoreInstance<ThinkKwConfig, ThinkKwActions>
  toast: StoreInstance<ToastState, ToastActions>
}): ThinkKwEngine {
  const { ctx, config, toast } = deps
  const timer = ctx.get('timer') as TimerFace | undefined

  const textsCache: string[] = []
  const workspaceCatalog: WorkspaceItemLike[] = []
  const currentWorkspace: { id: string | null } = { id: null }
  const perSession = new Map<string, {
    present: Map<string, boolean>
    counts: Map<string, number>
    hits: Map<string, number>
    blockIdx: number
  }>()
  const disabledWarned = new Set<string>()
  const notifyCooldown = new Map<string, number>()
  const restarted = new Set<string>()
  let pendingResend: { prompt: string | null; fromSessionId: string } | null = null

  // ---- annotation state ----
  let styleDispose: (() => void) | null = null
  let styleSignature = ''
  let observer: MutationObserver | null = null
  let debouncedFull: (() => void) & { dispose?: () => void } | null = null
  const stripSignatures = new WeakMap<Element, string>()
  const activeNames = new Set<string>()
  const rootRanges = new WeakMap<Element, Map<string, Range[]>>()
  const rootList: Element[] = []

  const cssHighlights = typeof CSS !== 'undefined' ? (CSS as unknown as { highlights?: HighlightRegistryFace }).highlights : undefined
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...ranges: unknown[]) => unknown }).Highlight
  const supportsHighlights = typeof cssHighlights !== 'undefined' && typeof HighlightCtor === 'function'
  const SHOW_TEXT = typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_TEXT : 4
  const safeColor = (color: string): string => (/^#[0-9a-f]{6}$/i.test(color) ? color : '#888888')
  const escapeRegExp = (source: string): string => source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const hlName = (id: string): string => `thinkkw-${id}`
  const buildMatchers = (): { rule: ThinkKwRule; re: RegExp }[] => {
    const cfg = config.getSnapshot()
    return cfg.rules
      .filter(rule => rule.keyword.trim() !== '')
      .map(rule => ({ rule, re: new RegExp(escapeRegExp(rule.keyword), cfg.caseSensitive ? 'g' : 'gi') }))
  }

  const thinkRoots = (): Element[] => (
    typeof document === 'undefined' ? [] : Array.from(document.querySelectorAll('[data-variant="think"]'))
  )

  function targetTextNodes(root: Element): Text[] {
    const targets: Element[] = []
    const openRoot = root.querySelector('[data-open]')
    const row = root.querySelector('[data-disclosure-row]')
    if (openRoot !== null && openRoot.lastElementChild !== null && openRoot.lastElementChild !== row) {
      targets.push(openRoot.lastElementChild)
    } else if (row !== null && row.lastElementChild !== null) {
      targets.push(row.lastElementChild)
    }
    if (targets.length === 0) targets.push(root)
    const nodes: Text[] = []
    for (const target of targets) {
      const walker = document.createTreeWalker(target, SHOW_TEXT)
      let node: Node | null
      while ((node = walker.nextNode()) !== null) nodes.push(node as Text)
    }
    return nodes
  }

  function firstLine(text: string): string {
    const i = text.indexOf('\n')
    return i === -1 ? text : text.slice(0, i)
  }
  function latestLine(text: string): string {
    const visible = text.trimEnd()
    const i = visible.lastIndexOf('\n')
    return i === -1 ? visible : visible.slice(i + 1)
  }
  function summaryOf(root: Element): string | null {
    const row = root.querySelector('[data-disclosure-row]')
    const summaryEl = row !== null ? row.lastElementChild : null
    return summaryEl === null ? null : (summaryEl.textContent || '')
  }

  // Map each DOM think root to its full reasoning text. ChatView renders
  // chat.order nodes in order and ReasoningRow renders one block per
  // reasoning entry, so the flattened snapshot texts and the DOM think roots
  // share one sequence; the visible summary (first line settled, latest line
  // while running) verifies each greedy assignment.
  function buildFullTextMap(): Map<Element, string> {
    const map = new Map<Element, string>()
    const texts = textsCache
    if (texts.length === 0) return map
    const roots = thinkRoots()
    const used = new Array<boolean>(texts.length).fill(false)
    let cursor = 0
    for (const root of roots) {
      const openRoot = root.querySelector('[data-open]')
      if (openRoot !== null && openRoot.lastElementChild !== null) {
        map.set(root, openRoot.lastElementChild.textContent || '')
        continue
      }
      const summary = summaryOf(root)
      if (summary === null) continue
      const running = root.getAttribute('data-state') === 'running'
      let idx = -1
      for (let i = cursor; i < texts.length; i++) {
        if (used[i]) continue
        if (summary === (running ? latestLine(texts[i] ?? '') : firstLine(texts[i] ?? ''))) { idx = i; break }
      }
      if (idx === -1) {
        for (let i = 0; i < texts.length; i++) {
          if (used[i]) continue
          if (summary === (running ? latestLine(texts[i] ?? '') : firstLine(texts[i] ?? ''))) { idx = i; break }
        }
      }
      if (idx !== -1) {
        used[idx] = true
        map.set(root, texts[idx] ?? '')
        cursor = idx + 1
      }
    }
    return map
  }

  /** Cheap config signature: anything a highlight rule or strip color reads. */
  function configSignature(): string {
    const cfg = config.getSnapshot()
    return cfg.rules.map(rule => `${rule.id}|${rule.color}|${rule.keyword.trim() === ''}`).join(',')
  }

  function refreshStyles(): void {
    if (!supportsHighlights) return
    const sig = configSignature()
    if (sig === styleSignature) return
    styleSignature = sig
    if (styleDispose !== null) { styleDispose(); styleDispose = null }
    let css = ''
    for (const rule of config.getSnapshot().rules) {
      if (rule.keyword.trim() === '') continue
      css += `::highlight(${hlName(rule.id)}) { text-decoration-line: underline; text-decoration-color: ${safeColor(rule.color)}; text-decoration-thickness: 2px; text-underline-offset: 2px; }\n`
    }
    if (css !== '') styleDispose = stylesInsert(css)
  }

  // The engine is non-React code: reach the package-owned stylesheet seat
  // through the loader's document tag convention is unnecessary here — the
  // bundle injects CSS via CSS Modules, so dynamic ::highlight rules ride a
  // plain <style> element owned and removed by this engine.
  let highlightStyleEl: HTMLStyleElement | null = null
  function stylesInsert(css: string): () => void {
    if (typeof document === 'undefined') return () => {}
    const el = document.createElement('style')
    el.dataset.plugin = 'ui-thinking-keywords'
    el.textContent = css
    document.head.appendChild(el)
    highlightStyleEl = el
    return () => {
      if (el.isConnected) el.remove()
      if (highlightStyleEl === el) highlightStyleEl = null
    }
  }

  function collectRootMatches(root: Element, matchers: { rule: ThinkKwRule; re: RegExp }[], fullText: string | undefined): {
    rangesByRule: Map<string, Range[]>
    matchedIds: string[]
  } {
    const nodes = targetTextNodes(root)
    const rangesByRule = new Map<string, Range[]>()
    const matchedIds: string[] = []
    for (const { rule, re } of matchers) {
      const ranges: { node: Text; index: number; length: number }[] = []
      for (const node of nodes) {
        re.lastIndex = 0
        const text = node.nodeValue
        if (text === null || text === '') continue
        let match: RegExpExecArray | null
        while ((match = re.exec(text)) !== null) {
          if (match[0].length === 0) { re.lastIndex += 1; continue }
          ranges.push({ node, index: match.index, length: match[0].length })
        }
      }
      let hit = ranges.length > 0
      if (!hit && fullText !== undefined && fullText !== '') {
        re.lastIndex = 0
        hit = re.test(fullText)
      }
      if (hit) matchedIds.push(rule.id)
      if (supportsHighlights && ranges.length > 0) {
        rangesByRule.set(rule.id, ranges.map(({ node, index, length }) => {
          const range = document.createRange()
          range.setStart(node, index)
          range.setEnd(node, index + length)
          return range
        }))
      }
    }
    return { rangesByRule, matchedIds }
  }

  function rebuildHighlight(ruleId: string): void {
    if (!supportsHighlights || cssHighlights === undefined || HighlightCtor === undefined) return
    const name = hlName(ruleId)
    cssHighlights.delete(name)
    activeNames.delete(ruleId)
    const all: Range[] = []
    for (const root of rootList) {
      if (!root.isConnected) continue
      const byRule = rootRanges.get(root)
      if (byRule === undefined) continue
      const ranges = byRule.get(ruleId)
      if (ranges !== undefined) for (const range of ranges) all.push(range)
    }
    if (all.length > 0) {
      cssHighlights.set(name, new HighlightCtor(...all))
      activeNames.add(ruleId)
    }
  }

  function updateStrips(root: Element, matchedIds: string[]): void {
    const cfg = config.getSnapshot()
    const signature = matchedIds.join(',') + '#' + configSignature()
    const existing = root.querySelector('[data-thinkkw-strips]')
    if (existing !== null && stripSignatures.get(root) === signature) return
    stripSignatures.set(root, signature)
    if (existing !== null) existing.remove()
    if (matchedIds.length === 0) return
    const box = document.createElement('div')
    box.setAttribute('data-thinkkw-strips', '')
    box.setAttribute('aria-hidden', 'true')
    box.style.cssText = 'display:flex;flex-direction:column;gap:2px;margin-top:2px;'
    for (const id of matchedIds) {
      const rule = cfg.rules.find(candidate => candidate.id === id)
      if (rule === undefined) continue
      const strip = document.createElement('div')
      strip.style.cssText = `height:2px;border-radius:1px;background:${safeColor(rule.color)};`
      box.appendChild(strip)
    }
    root.appendChild(box)
  }

  function rebuildRoot(root: Element, fullMap: Map<Element, string>): void {
    if (!root.isConnected) return
    const matchers = buildMatchers()
    const fresh = collectRootMatches(root, matchers, fullMap.get(root))
    const previous = rootRanges.get(root)
    const touched = new Set<string>()
    if (previous !== undefined) for (const id of previous.keys()) touched.add(id)
    for (const id of fresh.rangesByRule.keys()) touched.add(id)
    rootRanges.set(root, fresh.rangesByRule)
    if (rootList.indexOf(root) === -1) rootList.push(root)
    if (supportsHighlights) for (const id of touched) rebuildHighlight(id)
    updateStrips(root, fresh.matchedIds)
  }

  function syncWorkspaceToggles(): void {
    if (typeof document === 'undefined' || document.body === null) return
    const items = workspaceCatalog
    const rows = items.length > 0
      ? Array.from(document.querySelectorAll('[role="treeitem"][aria-expanded]'))
      : []
    const assignments = new Map<Element, string>()
    const usedWids = new Set<string>()
    for (const item of items) {
      const wid = String(item.workspaceId)
      const title = String(item.title ?? '')
      if (title === '' || usedWids.has(wid)) continue
      for (const row of rows) {
        if (assignments.has(row)) continue
        if (String(row.textContent ?? '').trim() === title) {
          assignments.set(row, wid)
          usedWids.add(wid)
          break
        }
      }
    }
    const wanted = new Set<string>()
    const cfg = config.getSnapshot()
    for (const row of rows) {
      const wid = assignments.get(row)
      let button = row.querySelector('[data-thinkkw-wstoggle]') as HTMLButtonElement | null
      if (wid === undefined) {
        if (button !== null) button.remove()
        continue
      }
      wanted.add(wid)
      if (button !== null && button.getAttribute('data-wid') !== wid) {
        button.remove()
        button = null
      }
      const actions = row.lastElementChild
      if (actions === null) continue
      if (button === null) {
        button = document.createElement('button')
        button.type = 'button'
        button.setAttribute('data-thinkkw-wstoggle', '')
        button.setAttribute('data-wid', wid)
        button.setAttribute('aria-label', '思维链动作开关(通知/重启)')
        button.title = '思维链动作开关:开启后,该工作区会话在思维链中检测到关键词时执行通知/重启动作'
        button.addEventListener('click', (event) => {
          event.stopPropagation()
          event.preventDefault()
          config.actions.toggleWorkspace(wid)
        })
        actions.insertBefore(button, actions.firstChild)
      }
      const isOn = cfg.workspaceIds.indexOf(wid) !== -1
      button.setAttribute('data-on', isOn ? '1' : '0')
      button.style.cssText = 'width:14px;height:14px;border-radius:9999px;padding:0;flex:none;cursor:pointer;'
        + `border:1.5px solid ${isOn ? 'var(--dsw-alias-brand-primary, #6e56cf)' : 'var(--dsw-alias-border-l2, #c6c9cf)'};`
        + `background:${isOn ? 'var(--dsw-alias-brand-primary, #6e56cf)' : 'transparent'};`
        + `opacity:${isOn ? '1' : '0.55'};`
    }
    for (const el of Array.from(document.querySelectorAll('[data-thinkkw-wstoggle]'))) {
      const wid = el.getAttribute('data-wid')
      if (wid === null || !wanted.has(wid)) el.remove()
    }
  }

  function fullScan(): void {
    if (typeof document === 'undefined' || document.body === null) return
    refreshStyles()
    const matchers = buildMatchers()
    const fullMap = buildFullTextMap()
    const roots = thinkRoots()
    rootList.length = 0
    for (const root of roots) {
      rootList.push(root)
      const fresh = collectRootMatches(root, matchers, fullMap.get(root))
      rootRanges.set(root, fresh.rangesByRule)
      updateStrips(root, fresh.matchedIds)
    }
    if (supportsHighlights && cssHighlights !== undefined) {
      const ruleIds = new Set(config.getSnapshot().rules.map(rule => rule.id))
      for (const ruleId of activeNames) {
        if (!ruleIds.has(ruleId)) { cssHighlights.delete(hlName(ruleId)); activeNames.delete(ruleId) }
      }
      for (const rule of config.getSnapshot().rules) {
        if (rule.keyword.trim() === '') { cssHighlights.delete(hlName(rule.id)); activeNames.delete(rule.id); continue }
        rebuildHighlight(rule.id)
      }
    }
    syncWorkspaceToggles()
  }

  function handleMutations(mutations: MutationRecord[]): void {
    const affected = new Set<Element>()
    let coarse = false
    for (const mutation of mutations) {
      const target = mutation.target
      let el: Node | null = target
      if (target.nodeType === 3) el = target.parentElement
      if (el === null) { coarse = true; continue }
      if (el.nodeType === 1) {
        const attr = (el as Element).getAttribute('data-thinkkw-strips')
        if (attr !== null) continue
        if ((el as Element).getAttribute('data-thinkkw-wstoggle') !== null) continue
      }
      let cursor: Node | null = el
      let root: Element | null = null
      while (cursor !== null && cursor.nodeType === 1) {
        if ((cursor as Element).getAttribute('data-variant') === 'think') { root = cursor as Element; break }
        cursor = cursor.parentElement
      }
      if (root !== null) affected.add(root)
      else if (mutation.type === 'childList') coarse = true
    }
    if (affected.size > 0) {
      const fullMap = buildFullTextMap()
      for (const root of affected) rebuildRoot(root, fullMap)
    }
    if (coarse) {
      if (debouncedFull !== null) debouncedFull()
      else fullScan()
    }
  }

  // ---- toasts ----
  let toastSeq = 0
  const pushToast = (text: string, color: string): void => {
    const id = `thinkkw-toast-${++toastSeq}`
    toast.actions.push({ id, text, color: safeColor(color) })
    timer?.timeout(() => toast.actions.remove(id), 4500)
  }

  // ---- actions ----
  const conversationFor = (sessionId: SessionId): IConversation | undefined => {
    const actx = ctx.sessions.scope(sessionId)
    return actx?.get('conversation') as IConversation | undefined
  }

  const notify = (rule: ThinkKwRule): void => {
    const now = Date.now()
    const last = notifyCooldown.get(rule.id) ?? 0
    if (now - last < 10000) return
    notifyCooldown.set(rule.id, now)
    config.actions.markNotifyFired(rule.id)
    const text = `思维链检测到关键词「${rule.keyword}」`
    pushToast(text, rule.color)
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        const n = new Notification('思维链关键词命中', { body: text })
        n.onclick = () => { n.close() }
      } catch { /* ignore */ }
    }
  }

  const restart = (sessionId: SessionId, rule: ThinkKwRule, firstPrompt: string | null): void => {
    const cfg = config.getSnapshot()
    if (cfg.budget <= 0) {
      pushToast(`自动重启次数已达上限(${cfg.maxRestarts} 次),本次跳过;重新选择「停止并重启」或调整上限可重置`, '#e8a33d')
      return
    }
    restarted.add(sessionId)
    config.actions.spendBudget()
    void conversationFor(sessionId)?.cancel().catch((error: unknown) => {
      console.error('[thinking-keywords] cancel failed:', error)
    })
    pendingResend = { prompt: firstPrompt, fromSessionId: sessionId }
    ctx.workspaces.startSession()
    pushToast(`检测到关键词「${rule.keyword}」,已停止当前会话并新建会话${firstPrompt !== null && firstPrompt !== '' ? ',将重新发送首条提示词' : ''}`, rule.color)
  }

  const actionsAllowed = (): boolean => {
    const cfg = config.getSnapshot()
    return currentWorkspace.id !== null && cfg.workspaceIds.indexOf(currentWorkspace.id) !== -1
  }

  function runDetection(payload: ThinkKwSnapshotPayload): void {
    const { sessionId, texts, running, blank, firstPrompt } = payload
    // Pending resend: consume on the first flush of the NEW blank session.
    if (pendingResend !== null && sessionId !== pendingResend.fromSessionId) {
      const pending = pendingResend
      if (blank) {
        pendingResend = null
        if (pending.prompt !== null && pending.prompt !== '') {
          const conversation = conversationFor(sessionId)
          if (conversation === undefined) {
            pushToast('重发提示词失败:会话服务不可用', '#e5484d')
          } else {
            void conversation.send(pending.prompt).then(
              () => { pushToast('已在新会话重新发送首条提示词', '#30a46c') },
              (error: unknown) => { pushToast(`重发提示词失败:${String(error)}`, '#e5484d') },
            )
          }
        }
      } else {
        pendingResend = null
      }
    }
    const cfg = config.getSnapshot()
    const blockIdx = texts.length - 1
    const matchers = buildMatchers()
    const present = new Map<string, boolean>()
    const counts = new Map<string, number>()
    if (blockIdx >= 0) {
      const lastText = texts[blockIdx] ?? ''
      for (const { rule, re } of matchers) {
        re.lastIndex = 0
        let count = 0
        let match: RegExpExecArray | null
        while ((match = re.exec(lastText)) !== null) {
          if (match[0].length === 0) { re.lastIndex += 1; continue }
          count += 1
        }
        present.set(rule.id, count > 0)
        counts.set(rule.id, count)
      }
    }
    for (const rule of cfg.rules) {
      if (rule.keyword.trim() === '') continue
      if (!present.has(rule.id)) present.set(rule.id, false)
      if (!counts.has(rule.id)) counts.set(rule.id, 0)
    }
    const prev = perSession.get(sessionId)
    const allowed = actionsAllowed()
    if (prev === undefined) {
      perSession.set(sessionId, { present, counts, hits: new Map(), blockIdx })
      return
    }
    const blockChanged = prev.blockIdx !== blockIdx
    let restartFired = false
    for (const rule of cfg.rules) {
      if (rule.keyword.trim() === '') continue
      const was = prev.present.get(rule.id) === true
      const now = present.get(rule.id) === true
      const edge = now && !was
      if (edge && allowed) {
        if (rule.behavior === 'notify') {
          notify(rule)
        } else if (rule.behavior === 'restart' && cfg.notifyFired.indexOf(rule.id) !== -1 && !disabledWarned.has(rule.id)) {
          disabledWarned.add(rule.id)
          pushToast(`关键词「${rule.keyword}」的通知已触发过,重启行为已禁用(在设置中可重置)`, '#e8a33d')
        }
      }
      if (allowed && rule.behavior === 'restart' && cfg.notifyFired.indexOf(rule.id) === -1) {
        // Count every NEW occurrence (delta over the previous flush); a block
        // boundary rebases to zero so occurrences at the start of a fresh
        // thinking block count immediately.
        const base = blockChanged ? 0 : (prev.counts.get(rule.id) ?? 0)
        const nowCount = counts.get(rule.id) ?? 0
        const delta = Math.max(0, nowCount - base)
        if (delta > 0) {
          const hits = (prev.hits.get(rule.id) ?? 0) + delta
          prev.hits.set(rule.id, hits)
          if (!restartFired && running && !restarted.has(sessionId) && hits >= restartHitsOf(rule)) {
            restartFired = true
            restart(sessionId, rule, firstPrompt)
          }
        }
      }
    }
    prev.present = present
    prev.counts = counts
    prev.blockIdx = blockIdx
    perSession.set(sessionId, prev)
  }

  const pushSnapshot = (payload: ThinkKwSnapshotPayload): void => {
    textsCache.splice(0, textsCache.length, ...payload.texts)
    workspaceCatalog.splice(0, workspaceCatalog.length, ...payload.workspaceItems)
    currentWorkspace.id = payload.workspaceId
    runDetection(payload)
    if (debouncedFull !== null) debouncedFull()
    else fullScan()
  }

  const rearmRule = (ruleId: string): void => {
    for (const entry of perSession.values()) {
      entry.present.set(ruleId, false)
      entry.hits.set(ruleId, 0)
    }
    disabledWarned.delete(ruleId)
  }

  // ---- lifecycle ----
  const offConfig = config.subscribe(() => fullScan())
  if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined' && document.body !== null) {
    fullScan()
    observer = new MutationObserver(handleMutations)
    observer.observe(document.body, { subtree: true, childList: true, characterData: true })
    if (timer !== undefined) debouncedFull = timer.debounce(() => fullScan(), 120)
    if (!supportsHighlights) console.error('[thinking-keywords] CSS Custom Highlight API unavailable: keyword underlines disabled, block color bars still work.')
  }

  return {
    pushSnapshot,
    rearmRule,
    dispose(): void {
      observer?.disconnect()
      observer = null
      if (debouncedFull !== null && typeof debouncedFull.dispose === 'function') debouncedFull.dispose()
      debouncedFull = null
      if (typeof document !== 'undefined') {
        for (const box of Array.from(document.querySelectorAll('[data-thinkkw-strips]'))) box.remove()
        for (const el of Array.from(document.querySelectorAll('[data-thinkkw-wstoggle]'))) el.remove()
      }
      if (supportsHighlights && cssHighlights !== undefined) {
        for (const ruleId of activeNames) cssHighlights.delete(hlName(ruleId))
        activeNames.clear()
      }
      rootList.length = 0
      if (styleDispose !== null) { styleDispose(); styleDispose = null }
      offConfig()
    },
  }
}
