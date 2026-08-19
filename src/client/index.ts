/**
 * Thinking-keyword surface plugin, browser half: registers the settings
 * page, the invisible dock feeder, and the frame-wide toast overlay; owns
 * the DOM annotation engine and the notify / stop-and-restart action driver.
 * All action plumbing goes through the scope-addressed `conversation`
 * service (same verbs the composer stop/send use) — no host half needed.
 */
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import type { StoreHandle } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: pulls the SlotMap merges for the settings shell, the
// conversation dock, and the shell overlay.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { createThinkKwConfigHandle, createToastHandle } from './state.ts'
import type { ThinkKwActions, ThinkKwConfig, ToastActions, ToastState } from './state.ts'
import { createThinkKwEngine } from './engine.ts'
import { SettingsPage } from './SettingsPage.tsx'
import type { SettingsPageInjected } from './SettingsPage.tsx'
import { ThinkFeeder } from './feeder.tsx'
import type { ThinkFeederInjected } from './feeder.tsx'
import { ToastHost } from './ToastHost.tsx'

export { SettingsPage } from './SettingsPage.tsx'
export type { SettingsPageInjected } from './SettingsPage.tsx'
export type { ThinkFeederInjected } from './feeder.tsx'
export type { ThinkKwBehavior, ThinkKwRule, ThinkKwConfig } from './state.ts'
// Export discipline: packages/client/AGENTS.md.

/** Required services: slots for registration, sessions/workspaces for the action flow, timer for debounce and toast dismissal. */
export const inject = ['slots', 'sessions', 'workspaces', 'timer']

/**
 * Register the settings page, the dock feeder, and the overlay toast, each
 * once its slot declaration is on the ledger.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  const configHandle = createThinkKwConfigHandle()
  const configInstance = configHandle.create()
  // Shared-instance declaration: every registration binds to the ONE live
  // instance the engine also drives (the framework calls create() per entry).
  const configDecl = { spec: configHandle.spec, create: () => configInstance } as StoreHandle<ThinkKwConfig, ThinkKwActions>

  const toastHandle = createToastHandle()
  const toastInstance = toastHandle.create()
  const toastDecl = { spec: toastHandle.spec, create: () => toastInstance } as StoreHandle<ToastState, ToastActions>

  const engine = createThinkKwEngine({ ctx, config: configInstance, toast: toastInstance })

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'thinking-keywords',
    order: 50,
    label: '思维链关键词',
    store: configDecl,
    inject: (): SettingsPageInjected => ({ rearm: ruleId => engine.rearmRule(ruleId) }),
  }, SettingsPage))

  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'thinkkw-feeder',
    order: 999,
    inject: (): ThinkFeederInjected => ({ push: payload => engine.pushSnapshot(payload) }),
  }, ThinkFeeder))

  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'thinkkw-toast',
    order: 100,
    label: '思维链关键词通知',
    store: toastDecl,
  }, ToastHost))
}
