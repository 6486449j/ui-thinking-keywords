# @deepseek-ai/dsh-client-ui-thinking-keywords

dsh Web GUI 的思维链关键词插件(持久化版本)。

- 思维链(Think)文本内关键词彩色下划线 + 区块底部按命中关键词去重的色条;折叠时按完整文本检测。
- 每条规则可下拉选择动作:无动作 / 通知(应用内弹窗 + 已授权系统通知,10 秒冷却)/ 停止并重启(停止当前回合 → 同工作区新建会话 → 重发首条用户提示词)。
- 某规则「通知」触发过 → 该规则的「重启」禁用,行内可重置。
- 连续重启上限默认 1000,可调。
- 通知/重启默认全关;侧边栏每个工作区行前的圆点开关按工作区启用。
- 配置自动保存到浏览器本地(localStorage),并自动迁移动态插件时代的旧配置。

## 启用

在 bundle 组合(例如 `packages/bundle/web-app/cordis.patch.yml`)中添加:

```yaml
- id: ui-thinking-keywords
  name: '@deepseek-ai/dsh-client-ui-thinking-keywords'
```

并在组合 bundle 的 package.json 中声明依赖。分享给他人:发布(或拷贝)本包 +
声明依赖 + 添加上述一行即可,无需任何 Host 端行(停止/发送走会话服务)。
