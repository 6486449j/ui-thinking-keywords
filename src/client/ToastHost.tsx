import type { PropsStore, StoreHandle } from '@deepseek-ai/dsh-client-ui-slots'
import type { ToastActions, ToastState } from './state.ts'

type Props = PropsStore<StoreHandle<ToastState, ToastActions>>

/** Frame-wide toast layer: fixed top-right cards over every column. */
export function ToastHost({ useStore }: Props) {
  const items = useStore(state => state.items)
  if (items.length === 0) return null
  return (
    <div style={{ position: 'fixed', top: 16, right: 16, zIndex: 9999, display: 'flex', flexDirection: 'column', gap: 8, pointerEvents: 'none', maxWidth: 'min(380px, 90vw)' }}>
      {items.map(item => (
        <div key={item.id} style={{
          pointerEvents: 'auto', padding: '9px 12px', borderRadius: 8, fontSize: 13, lineHeight: '18px',
          background: 'var(--dsw-alias-bg-overlay)', border: '1px solid var(--dsw-alias-border-l1)',
          borderLeft: `3px solid ${item.color}`, boxShadow: '0 6px 24px rgba(0,0,0,0.2)',
          color: 'var(--dsw-alias-label-primary)',
        }}>
          {item.text}
        </div>
      ))}
    </div>
  )
}
