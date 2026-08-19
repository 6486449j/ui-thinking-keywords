import { useEffect } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ConversationSnapshot, SessionId } from '@deepseek-ai/dsh-client-runtime/client'
import type { WorkspaceItemLike } from './engine.ts'

/** One engine flush: everything the feeder observed about the current session. */
export interface FeederPushPayload {
  sessionId: SessionId
  texts: string[]
  workspaceItems: readonly WorkspaceItemLike[]
  workspaceId: string | null
  running: boolean
  blank: boolean
  firstPrompt: string | null
}

/** The dock entry's injected business face (engine verbs, no live state). */
export interface ThinkFeederInjected {
  push: (payload: FeederPushPayload) => void
}

type Props = PropsRuntime<'conversation.input.dock'> & ThinkFeederInjected

interface BlockLike { kind?: unknown; text?: unknown }

function reasoningTexts(session: ConversationSnapshot): string[] {
  const texts: string[] = []
  const order = session.chat.order
  const nodes = session.chat.nodes
  for (const key of order) {
    const node = nodes.get(key)
    if (node === undefined) continue
    const data = (node as { data?: unknown }).data
    if (data === null || typeof data !== 'object') continue
    const blocks = (data as { blocks?: unknown }).blocks
    if (!Array.isArray(blocks)) continue
    for (const block of blocks as BlockLike[]) {
      if (block !== null && typeof block === 'object' && block.kind === 'reasoning' && typeof block.text === 'string') {
        texts.push(block.text)
      }
    }
  }
  return texts
}

function contentText(content: unknown): string | null {
  if (!Array.isArray(content)) return null
  const text = (content as { type?: unknown; text?: unknown }[])
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text as string)
    .join('\n')
  return text === '' ? null : text
}

function firstUserPrompt(session: ConversationSnapshot): string | null {
  for (const node of session.nodes) {
    if (node === null || node.kind !== 'user') continue
    const text = contentText((node as { content?: unknown }).content)
    if (text !== null) return text
  }
  const order = session.chat.order
  for (const key of order) {
    const node = session.chat.nodes.get(key)
    if (node === undefined || node.kind !== 'user') continue
    const data = (node as { data?: unknown }).data
    if (data === null || typeof data !== 'object') continue
    const text = contentText((data as { content?: unknown }).content)
    if (text !== null) return text
  }
  return null
}

/**
 * Invisible dock entry: feeds one snapshot flush per commit into the engine,
 * which owns detection, actions, and the annotation rescan. Everything
 * arrives through the owner share and the standard hooks — no subscriptions
 * live here.
 */
export function ThinkFeeder({ session, sessionId, useWorkspaces, push }: Props): null {
  const wsItems = useWorkspaces(state => state.items)
  useEffect(() => {
    const workspace = (wsItems as unknown as { workspaceId?: unknown; sessionIds?: unknown }[] | undefined)?.find(
      item => item !== null && item !== undefined && Array.isArray(item.sessionIds) && item.sessionIds.includes(sessionId),
    )
    push({
      sessionId,
      texts: reasoningTexts(session),
      workspaceItems: wsItems as unknown as WorkspaceItemLike[],
      workspaceId: workspace !== undefined ? String(workspace.workspaceId) : null,
      running: session.running,
      blank: session.blank,
      firstPrompt: firstUserPrompt(session),
    })
  })
  return null
}
