import { useEffect, useState } from 'react'
import type { PropsRuntime, PropsStore, StoreHandle } from '@deepseek-ai/dsh-client-ui-slots'
import { restartHitsOf } from './state.ts'
import type { ThinkKwActions, ThinkKwBehavior, ThinkKwConfig, ThinkKwRule } from './state.ts'
import css from './SettingsPage.module.css'

/** The settings entry's injected face: engine verbs only. */
export interface SettingsPageInjected {
  /** Reset the engine presence baseline for one rule (its action may fire on the next appearance). */
  rearm: (ruleId: string) => void
}

type Props = PropsRuntime<'settings.section'>
  & PropsStore<StoreHandle<ThinkKwConfig, ThinkKwActions>>
  & SettingsPageInjected

const behaviorOf = (rule: ThinkKwRule): ThinkKwBehavior => (
  rule.behavior === 'notify' || rule.behavior === 'restart' ? rule.behavior : 'none'
)

/** Per-rule detection-threshold input, visible only for restart rules. */
function RestartHitsInput({ rule, onCommit }: { rule: ThinkKwRule; onCommit: (value: number) => void }) {
  const hits = restartHitsOf(rule)
  const [draft, setDraft] = useState(String(hits))
  useEffect(() => { setDraft(String(hits)) }, [hits])
  return (
    <label className={css.hitsLabel} title="每次出现计数 +1,会话内累计达到该值后触发重启(默认 3)">
      检测次数
      <input
        type="number"
        min={1}
        step={1}
        value={draft}
        className={css.hitsInput}
        onChange={(event) => {
          setDraft(event.target.value)
          const parsed = Math.floor(Number(event.target.value))
          if (Number.isFinite(parsed) && parsed >= 1) onCommit(parsed)
        }}
        onBlur={() => setDraft(String(hits))}
      />
    </label>
  )
}

/**
 * The settings page: keyword rules (color, text, action dropdown) plus the
 * matching and action sections. Reads and writes only the declared store
 * (useStore / actions) and the injected engine verb.
 */
export function SettingsPage({ useStore, actions, rearm }: Props) {
  const config = useStore(state => state)
  const [draftKeyword, setDraftKeyword] = useState('')
  const [draftColor, setDraftColor] = useState('#5b8def')
  const [maxDraft, setMaxDraft] = useState(String(config.maxRestarts))
  useEffect(() => { setMaxDraft(String(config.maxRestarts)) }, [config.maxRestarts])

  const submit = (): void => {
    const keyword = draftKeyword.trim()
    if (keyword === '') return
    actions.addRule(keyword, draftColor)
    setDraftKeyword('')
  }

  return (
    <div className={css.root}>
      <div className={css.title}>思维链关键词</div>
      <div className={css.hint}>
        在思维链(Think)文本中标下划线,区块底部显示命中的关键词色条。动作(通知/停止并重启)默认关闭,在左侧边栏每个工作区行前的圆点开关处按工作区启用。
      </div>
      <div className={css.section}>匹配</div>
      <label className={css.row}>
        <input type="checkbox" checked={config.caseSensitive} onChange={event => actions.setCaseSensitive(event.target.checked)} />
        区分大小写
      </label>
      <div className={css.section}>关键词规则</div>
      <div className={css.box}>
        {config.rules.map(rule => (
          <div key={rule.id} className={css.item}>
            <input type="color" value={rule.color} title="颜色" className={css.colorInput} onChange={event => actions.updateRule(rule.id, { color: event.target.value })} />
            <input type="text" value={rule.keyword} placeholder="关键词" className={css.textInput} onChange={event => actions.updateRule(rule.id, { keyword: event.target.value })} />
            <select
              value={behaviorOf(rule)}
              className={css.select}
              title="该关键词在思维链中新出现时执行的动作"
              onChange={(event) => {
                const next = event.target.value as ThinkKwBehavior
                if (next === 'restart' && behaviorOf(rule) !== 'restart') {
                  actions.resetBudget()
                  rearm(rule.id)
                }
                if (next === 'notify' && behaviorOf(rule) !== 'notify') {
                  rearm(rule.id)
                  if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
                    try { void Notification.requestPermission() } catch { /* ignore */ }
                  }
                }
                actions.updateRule(rule.id, { behavior: next })
              }}
            >
              <option value="none">无动作</option>
              <option value="notify">通知</option>
              <option value="restart">停止并重启</option>
            </select>
            {behaviorOf(rule) === 'restart' && (
              <RestartHitsInput rule={rule} onCommit={value => actions.updateRule(rule.id, { restartHits: value })} />
            )}
            {config.notifyFired.includes(rule.id) && behaviorOf(rule) === 'restart' && (
              <span className={css.warn}>
                通知已触发,重启被禁用
                <button
                  type="button"
                  className={css.miniButton}
                  onClick={() => { actions.resetNotifyFired(rule.id); rearm(rule.id) }}
                >
                  重置
                </button>
              </span>
            )}
            <button type="button" className={css.button} onClick={() => actions.removeRule(rule.id)}>删除</button>
          </div>
        ))}
        <div className={css.item}>
          <input type="text" value={draftKeyword} placeholder="新增关键词" className={css.textInput} onChange={event => setDraftKeyword(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') submit() }} />
          <input type="color" value={draftColor} title="颜色" className={css.colorInput} onChange={event => setDraftColor(event.target.value)} />
          <button type="button" className={css.button} onClick={submit}>添加</button>
        </div>
      </div>
      <div className={css.section}>动作</div>
      <div className={css.row}>
        连续重启上限
        <input
          type="number"
          min={1}
          step={1}
          value={maxDraft}
          className={css.numberInput}
          onChange={(event) => {
            setMaxDraft(event.target.value)
            const parsed = Math.floor(Number(event.target.value))
            if (Number.isFinite(parsed) && parsed >= 1) actions.setMaxRestarts(parsed)
          }}
          onBlur={() => setMaxDraft(String(config.maxRestarts))}
        />
        <span className={css.hint}>次</span>
      </div>
      <div className={css.hint}>
        「通知」10 秒冷却;「停止并重启」按关键词每次出现计数,会话内累计达到该词的设定值(默认 3)后触发,同一会话只触发一次。通知触发过 → 该规则的重启禁用(行内可重置)。配置自动保存到浏览器本地。
      </div>
    </div>
  )
}
