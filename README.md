# koishi-plugin-foxy-misc

Foxy 机器人的杂项工具集。当前包含一个功能：**按用户忽略消息**。

被列入名单的用户，其消息会在进入任何其它插件之前被丢弃 —— ChatLuna 不会回复、指令不会触发、复读与统计类插件也收不到。对机器人而言，这个人就像不存在。

> 这个插件不修改 ChatLuna，也不依赖它的内部实现，因此 ChatLuna 升级不会影响它；反过来它也不会影响 ChatLuna 的更新。

判断依据是会话里的 `userId`，与平台无关：QQ、Discord、Telegram 等的号段都能用，本文以 QQ 为例。

## 安装

```bash
npm install koishi-plugin-foxy-misc --registry=https://registry.npmjs.org
```

或在 Koishi 控制台的「插件市场」搜索 `foxy-misc` 安装。

安装后在插件列表里启用，配置里的「忽略用户」填上 QQ 号即可生效。

## 配置示例

```yaml
foxy-misc:m1sc01:
  enableIgnore: true
  ignoreUserIds:
    - '3364552338'
  ignoreGuildIds: []      # 留空 = 所有群都忽略
  ignorePrivate: true     # 私聊也忽略
  ignoreLog: true
  enableCommands: true
  adminUserIds:
    - '2242711967'
```

只想在某个群里忽略某人时，把群号写进 `ignoreGuildIds`：

```yaml
  ignoreGuildIds:
    - '123456789'
```

## 配置

| 选项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enableIgnore` | boolean | `true` | 总开关。关闭后不拦截任何消息，名单保留。 |
| `ignoreUserIds` | string[] | `[]` | 永久忽略的用户 ID（QQ 号）。与指令添加的名单合并生效。 |
| `ignoreGuildIds` | string[] | `[]` | 只在这些群忽略。留空表示所有群都忽略。 |
| `ignorePrivate` | boolean | `true` | 是否同时忽略私聊。关闭后只拦群聊。 |
| `ignoreLog` | boolean | `false` | 被忽略时输出一条日志，用于确认规则是否生效。 |
| `storeFile` | string | `data/foxy-misc/ignore.json` | 指令新增的名单存放位置；相对路径基于 Koishi 数据目录。 |
| `enableCommands` | boolean | `true` | 是否注册 `misc.ignore` 系列指令。 |
| `adminUserIds` | string[] | `[]` | 允许使用指令的用户 ID。拥有 4 级及以上权限的用户同样可用。 |

行为优先级：

1. `enableIgnore` 关闭 → 一律放行。
2. 消息没有 `userId` → 放行。
3. `userId` 等于机器人自己 → 放行（防止误配把自己屏蔽）。
4. `userId` 不在名单（配置 + 运行时）→ 放行。
5. 私聊：按 `ignorePrivate`。
6. 群聊：`ignoreGuildIds` 为空则忽略，否则只有列出的群才忽略。

## 指令

| 指令 | 说明 |
| --- | --- |
| `misc.ignore.add <userId>` | 把某个用户加入忽略名单（立即生效，无需重启） |
| `misc.ignore.remove <userId>` | 把某个用户移出名单 |
| `misc.ignore.list` | 查看当前被忽略的用户与生效范围 |

用指令添加的名单会写入 `storeFile`，重启后仍然有效。配置里 `ignoreUserIds` 写的 ID 不能用指令删除，需要到控制台里改 —— 这样两处来源的边界是清楚的。

权限：`adminUserIds` 里列出的用户，或权限等级 ≥ 4 的用户；`adminUserIds` 留空时不限制（仅建议在单人机器人里这么用）。

## 工作原理

Koishi 的中间件是一条链，处理函数只要不调用 `next()`，链就在这里断开，后面的中间件与指令都收不到这条消息。本插件用 `ctx.middleware(fn, true)` 把自己插到链首：

```js
ctx.middleware((session, next) => {
  if (!shouldIgnore(session)) return next()
  return   // 不调用 next()：整条链断开
}, true)
```

这带来两个结果：

- **一次性屏蔽所有插件**。不需要每个插件单独支持黑名单，也不用担心某个插件漏配。
- **完全静默**。不会回复「你不在此列」之类的提示，对方看到的就是没有回应。

## 与「QQ 拉黑」的区别

QQ 的「加入黑名单」作用在关系链上：对方不能私聊你、不能加你好友。但**群消息不经过这一层**，群里谁说话都会全量推送给机器人。所以在 QQ 客户端里拉黑一个人，群里的消息机器人照收、ChatLuna 照回。

客户端里的「屏蔽此人消息」「消息免打扰」属于本地显示层，只在你的界面上生效；机器人走的是协议端（如 NapCat），收到的是原始事件，看不到这类设置。

另外，登录机器人账号会把协议端顶下线，中间这段时间机器人整体失联 —— 为了忽略一个人并不划算。

## 限制

- 只影响**已经送达适配器**的消息。协议端没有推送的消息（例如被平台风控拦截）本插件同样收不到。
- 忽略是**按 `userId`** 判断的，与昵称、群名片无关；QQ 号变更后需要重新配置。
- 被忽略的用户**无法通过聊天自救**（连指令也被吞掉），移出名单必须由管理员操作。
- 忽略只作用于消息事件。如果其它插件通过协议端主动拉取（例如读取群成员列表、历史消息）拿到的数据，不受此限制。

## 卸载

在控制台停用或移除插件即可。指令写入的名单保存在 `storeFile`（默认 `data/foxy-misc/ignore.json`），卸载后不会自动删除，需要的话手动清理。

## 许可

MIT
## 戳一戳

> 事件来源：同时监听 Koishi 的 `notice` 与 `internal/session`（部分协议端只派发后者），用 1.2 秒窗口去重；字段取 `session.onebot.target_id / user_id / group_id`，与 `bot-poke` 一致。

由「戳一戳」配置段控制。事件来自 OneBot 的 `notice/poke`，只处理**戳机器人自己**的情况，戳别人不归本插件管。

| 配置项 | 说明 | 默认 |
| --- | --- | --- |
| `enablePoke` | 总开关 | 开 |
| `pokeBackChance` | 反戳回去的概率 | 0.5 |
| `pokeReplyChance` | 回应一句话的概率 | 0.3 |
| `pokeReplyTexts` | 固定回应文案，随机取一条 | 内置三句 |
| `pokeWake` | 把戳一戳当成一次 @，交给下游（ChatLuna 等）处理 | 开 |
| `pokeWakeChance` | 命中唤醒的概率 | 0.3 |
| `pokeWakeTexts` | 伪造给模型的消息内容 | `（戳了戳你）` |
| `pokeCooldownSec` | 同一会话同一人的冷却秒数 | 30 |
| `pokeRespectIgnore` | 忽略名单里的人戳也不回应 | 开 |

反戳优先调用协议端的 `send_poke`；协议端不支持时静默跳过（不会报错刷屏）。

唤醒是「尽力而为」：它把这条事件伪造成一条普通消息重新派发，因此能否真正唤醒取决于下游插件是否按普通消息接收。若你的 ChatLuna 不吃这条消息，把 `pokeWake` 关掉、只用 `pokeReplyTexts` 回一句即可。

## 私聊首条兜底

ChatLuna 的伪装类插件（如 `koishi-plugin-chatluna-character`）在私聊里按「固定间隔触发」计数说话：**每轮对话的第一条消息只用来把计数点起来，不会触发回复**，第二条起才会回应。表现就是「隔一段时间再说第一句，机器人不理你」。

本插件补这一下：私聊里**新一轮对话的第一条消息**发出后等几秒，如果这段时间内没有任何插件往该会话发过消息，就用 `chatluna.invoke()` 补一次回复。

| 配置项 | 说明 | 默认 |
| --- | --- | --- |
| `enableFirstReply` | 总开关 | 开 |
| `firstReplyQuietSec` | 多久没说话算「新一轮对话」的开始（秒） | 30 |
| `firstReplyDelaySec` | 等待多少秒仍未看到回复再补发（秒） | 4 |
| `firstReplyRespectIgnore` | 忽略名单里的人不兜底 | 是 |

判定规则：

- 只处理私聊；群聊不介入。
- 指令（以 `/` 开头）、被 @、消息里带机器人名字的都不兜底——这些本来就会立即触发。
- 同一轮对话里只兜底第一条；下游插件已经在等消息窗口内回复过的，也不再补。
- 需要 ChatLuna 服务可用（`ctx.get('chatluna')`），否则跳过并记 debug 日志。
- 兜底走 `chatluna.invoke({ conversation: { type: 'route' }, delivery: 'channel', persist: true })`，所以补出来的回复和正常对话共享同一份会话历史。

这也是**唯一**一处会主动发起对话的地方；不装 ChatLuna 时该段完全不会生效。
