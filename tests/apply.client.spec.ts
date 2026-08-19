// @vitest-environment jsdom
/**
 * Registration: the settings page, the invisible dock feeder, and the
 * frame-wide toast all come from one apply; the engine boots against the
 * jsdom document, and every entry defers until its slot declaration lands.
 */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots'
import type { StoreHandle } from '@deepseek-ai/dsh-client-ui-slots'
import { SlotRegistry } from '@deepseek-ai/dsh-client-runtime/client'
import { apply, inject } from '@deepseek-ai/dsh-client-ui-thinking-keywords/client'
import type { ThinkKwActions, ThinkKwConfig } from '../src/client/state.ts'
import { SettingsPage } from '../src/client/SettingsPage.tsx'
import { ThinkFeeder } from '../src/client/feeder.tsx'
import { ToastHost } from '../src/client/ToastHost.tsx'

async function bench() {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('sessions', { scope: () => undefined } as never)
  const startSession = vi.fn()
  ctx.provide('workspaces', { startSession } as never)
  const timeout = vi.fn(() => () => {})
  ctx.provide('timer', {
    timeout,
    debounce: (fn: () => void) => Object.assign(() => {}, { dispose: () => {} }),
  } as never)

  const slots = ctx.get('slots') as SlotRegistry
  const undeclare = slots.register({
    name: 'root',
    children: {
      'settings.section': { kind: 'list', scope: 'root' },
      'shell.overlay': { kind: 'list', scope: 'root' },
      conversation: { kind: 'single', scope: 'session-maybe' },
    },
  }, () => null)
  const undeclareConversation = slots.register({
    name: 'conversation',
    children: { 'conversation.input.dock': { kind: 'list', scope: 'session' } },
  }, () => null)

  const fiber = ctx.plugin({ name: 'thinking-keywords-under-test', inject, apply })
  await fiber.await()

  return { ctx, slots, fiber, startSession, timeout, undeclare, undeclareConversation }
}

describe('thinking-keywords apply', () => {
  it('registers the settings page, the dock feeder, and the overlay toast', async () => {
    const { slots, fiber } = await bench()

    const section = slots.entries('settings.section')[0]!
    expect(section.options.id).toBe('thinking-keywords')
    expect(resolveSlotLabel(section.options.label)).toBe('思维链关键词')
    expect(section.component).toBe(SettingsPage)
    const configHandle = section.store as StoreHandle<ThinkKwConfig, ThinkKwActions>
    const instance = configHandle.create()
    expect(instance.getSnapshot().rules.map(rule => rule.keyword)).toEqual(['let me', 'i am'])
    expect(instance.getSnapshot().rules.every(rule => rule.restartHits === 3)).toBe(true)
    const sectionInject = section.inject as unknown as () => { rearm: (id: string) => void }
    expect(() => sectionInject().rearm('preset-let-me')).not.toThrow()

    const dock = slots.entries('conversation.input.dock')[0]!
    expect(dock.options.id).toBe('thinkkw-feeder')
    expect(dock.component).toBe(ThinkFeeder)
    const dockInject = dock.inject as unknown as () => { push: (payload: unknown) => void }
    expect(typeof dockInject().push).toBe('function')

    const overlay = slots.entries('shell.overlay')[0]!
    expect(overlay.options.id).toBe('thinkkw-toast')
    expect(overlay.component).toBe(ToastHost)

    await fiber.dispose()
    expect(slots.entries('settings.section')).toHaveLength(0)
    expect(slots.entries('conversation.input.dock')).toHaveLength(0)
    expect(slots.entries('shell.overlay')).toHaveLength(0)
  })

  it('keeps the annotation engine alive without the CSS Highlight API', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { fiber } = await bench()
    // jsdom lacks CSS.highlights: the engine must degrade to bars-only and
    // report the limitation once instead of throwing.
    expect(error).toHaveBeenCalledWith(
      '[thinking-keywords] CSS Custom Highlight API unavailable: keyword underlines disabled, block color bars still work.',
    )
    await fiber.dispose()
    error.mockRestore()
  })

  it('counts every new occurrence toward the restart threshold', async () => {
    const { slots, startSession, fiber } = await bench()

    const section = slots.entries('settings.section')[0]!
    const configHandle = section.store as StoreHandle<ThinkKwConfig, ThinkKwActions>
    const instance = configHandle.create()
    instance.actions.updateRule('preset-let-me', { behavior: 'restart', restartHits: 3 })
    instance.actions.toggleWorkspace('ws-1')

    const dock = slots.entries('conversation.input.dock')[0]!
    const push = (dock.inject as unknown as () => { push: (payload: unknown) => void })().push

    const base = {
      sessionId: 's1',
      workspaceItems: [{ workspaceId: 'ws-1', title: 'W', sessionIds: ['s1'] }],
      workspaceId: 'ws-1',
      running: true,
      blank: false,
      firstPrompt: 'hello',
    }

    // Baseline flush: one occurrence already present, never counted.
    push({ ...base, texts: ['let me think'] })
    // Same count again: no new occurrence, no hit.
    push({ ...base, texts: ['let me think more'] })
    expect(startSession).not.toHaveBeenCalled()
    // Occurrences grow 1 → 2 → 3: hits 1 → 2 → 3, restart on the third.
    push({ ...base, texts: ['let me one, let me two'] })
    push({ ...base, texts: ['let me one, let me two, let me three'] })
    expect(startSession).not.toHaveBeenCalled()
    push({ ...base, texts: ['let me one, let me two, let me three, let me four'] })
    expect(startSession).toHaveBeenCalledTimes(1)
    // The same session never restarts twice.
    push({ ...base, texts: ['let me one, let me two, let me three, let me four, let me five'] })
    expect(startSession).toHaveBeenCalledTimes(1)

    await fiber.dispose()
  })
})
