'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { Schema } = require('koishi')

const PLUGIN_NAME = 'foxy-misc'

/** 把配置里的 ID 数组整理成字符串集合，顺带去掉空白项 */
function toIdSet(values) {
  const set = new Set()
  for (const value of values || []) {
    const id = String(value == null ? '' : value).trim()
    if (id) set.add(id)
  }
  return set
}

/** 运行时可增删的忽略名单，落盘成一个 JSON 文件 */
class IgnoreStore {
  constructor(file, logger) {
    this.file = file
    this.logger = logger
    this.ids = new Set()
  }

  load() {
    this.ids = new Set()
    try {
      const raw = fs.readFileSync(this.file, 'utf8')
      const data = JSON.parse(raw)
      const list = Array.isArray(data) ? data : data && data.users
      this.ids = toIdSet(list)
    } catch (error) {
      if (error && error.code !== 'ENOENT') {
        this.logger.warn('读取忽略名单失败：%s', error.message)
      }
    }
    return this.ids
  }

  save() {
    const dir = path.dirname(this.file)
    fs.mkdirSync(dir, { recursive: true })
    const payload = JSON.stringify({ users: [...this.ids] }, null, 2) + '\n'
    const temp = this.file + '.tmp'
    fs.writeFileSync(temp, payload, 'utf8')
    fs.renameSync(temp, this.file)
  }

  has(id) {
    return this.ids.has(String(id))
  }

  add(id) {
    const key = String(id).trim()
    if (!key) return false
    if (this.ids.has(key)) return false
    this.ids.add(key)
    this.save()
    return true
  }

  remove(id) {
    const key = String(id).trim()
    if (!this.ids.delete(key)) return false
    this.save()
    return true
  }

  list() {
    return [...this.ids]
  }
}

const Config = Schema.intersect([
  Schema.object({
    enableIgnore: Schema.boolean()
      .description('启用按用户忽略消息。关闭后本插件不拦截任何消息，名单仍然保留。')
      .default(true),
    ignoreUserIds: Schema.array(Schema.string())
      .role('table')
      .description('永久忽略的用户 ID（QQ 号）。与指令添加的名单合并生效。')
      .default([]),
    ignoreGuildIds: Schema.array(Schema.string())
      .role('table')
      .description('只在这些群忽略；留空表示所有群都忽略。私聊是否忽略由下一项决定。')
      .default([]),
    ignorePrivate: Schema.boolean()
      .description('是否同时忽略私聊消息。关闭后只拦群聊。')
      .default(true),
    ignoreLog: Schema.boolean()
      .description('被忽略时输出一条日志，便于确认规则是否生效。')
      .default(false),
    storeFile: Schema.string()
      .description('指令新增的名单存放位置；相对路径基于 Koishi 数据目录。')
      .default('data/foxy-misc/ignore.json'),
  }).description('忽略用户'),
  Schema.object({
    enablePoke: Schema.boolean()
      .description('启用戳一戳响应。关闭后本插件完全不处理戳一戳事件。')
      .default(true),
    pokeBackChance: Schema.percent()
      .description('反戳回去的概率（0~1）。设为 0 表示从不反戳。')
      .default(0.5),
    pokeReplyChance: Schema.percent()
      .description('回应一句话的概率（0~1）。与「唤醒对话」互斥，命中唤醒时不再走固定文案。')
      .default(0.3),
    pokeReplyTexts: Schema.array(Schema.string())
      .role('table')
      .description('固定回应文案，随机取一条。留空则使用默认的几句。')
      .default([]),
    pokeWake: Schema.boolean()
      .description('把戳一戳当成一次 @（概率触发）交给下游模型处理，用来唤醒 ChatLuna 之类的对话插件。')
      .default(true),
    pokeWakeChance: Schema.percent()
      .description('命中唤醒的概率（0~1）。')
      .default(0.3),
    pokeWakeTexts: Schema.array(Schema.string())
      .role('table')
      .description('唤醒时伪造给模型的消息内容，随机取一条。')
      .default(['（戳了戳你）']),
    pokeCooldownSec: Schema.number()
      .description('同一个人在同一个会话里的戳一戳冷却秒数，避免连续戳刷屏。')
      .default(30),
    pokeRespectIgnore: Schema.boolean()
      .description('忽略名单里的人戳一戳也不回应。')
      .default(true),
    pokeDebug: Schema.boolean()
      .description('把收到的 notice 原样写进 data/foxy-misc/poke-debug.log，用来排查戳一戳字段。')
      .default(false),
  }).description('戳一戳'),
  Schema.object({
    enableFirstReply: Schema.boolean()
      .description('私聊首条消息兜底：ChatLuna 伪装类插件（character）在私聊里对「每轮对话的第一句」往往不触发，这里补一次回复。')
      .default(true),
    firstReplyQuietSec: Schema.number()
      .description('多久没说话算「新一轮对话」的开始（秒）。只有新一轮的第一条消息才会兜底。')
      .default(30),
    firstReplyDelaySec: Schema.number()
      .description('等待多少秒仍未看到回复再补发（秒）。')
      .default(4),
    firstReplyRespectIgnore: Schema.boolean()
      .description('忽略名单里的人不兜底。')
      .default(true),
  }).description('私聊首条兜底'),
  Schema.object({
    enableCommands: Schema.boolean()
      .description('注册 misc.ignore 系列指令，用于在聊天中增删名单（无需重启）。')
      .default(true),
    adminUserIds: Schema.array(Schema.string())
      .role('table')
      .description('允许使用上述指令的用户 ID；拥有 4 级及以上权限的用户同样可用。')
      .default([]),
  }).description('指令'),
])

function resolveStoreFile(ctx, file) {
  const target = String(file || 'data/foxy-misc/ignore.json').trim()
  if (!target) return path.join(ctx.baseDir || process.cwd(), 'data', 'foxy-misc', 'ignore.json')
  if (path.isAbsolute(target)) return target
  const base = ctx.baseDir || process.cwd()
  if (target.startsWith('data/') || target.startsWith('data\\')) {
    return path.join(base, target)
  }
  return path.join(base, 'data', target)
}

/** 戳一戳：概率反戳 + 概率唤醒对话 */
/** 调试用：把收到的 notice 原样记到 data/foxy-misc/poke-debug.log，用来确认字段名 */
function traceNotice(ctx, session, source) {
  try {
    const line = JSON.stringify({
      at: new Date().toISOString(),
      source,
      type: session.type,
      subtype: session.subtype,
      userId: session.userId,
      targetId: session.targetId,
      operatorId: session.operatorId,
      channelId: session.channelId,
      guildId: session.guildId,
      selfId: session.selfId,
      content: typeof session.content === 'string' ? session.content.slice(0, 200) : null,
    })
    const file = resolveStoreFile(ctx, 'data/foxy-misc/poke-debug.log')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, line + '\n')
  } catch {}
}

function registerPoke(ctx, config, logger, permanent, store) {
  if (!config.enablePoke) return

  const cooldown = new Map()
  const seen = new Map()
  const pick = (list) => list[Math.floor(Math.random() * list.length)]
  const replyTexts = (config.pokeReplyTexts && config.pokeReplyTexts.length)
    ? config.pokeReplyTexts
    : ['戳我干嘛…', '在呢。', '嗯？']
  const wakeTexts = (config.pokeWakeTexts && config.pokeWakeTexts.length)
    ? config.pokeWakeTexts
    : ['（戳了戳你）']

  function cooling(key) {
    const now = Date.now()
    const span = (Number(config.pokeCooldownSec) || 0) * 1000
    const last = cooldown.get(key) || 0
    if (span > 0 && now - last < span) return true
    cooldown.set(key, now)
    if (cooldown.size > 2000) cooldown.clear()
    return false
  }

  /** 同一次戳会被 notice 与 internal/session 各派发一次，1.2 秒内同人同频道只处理一次 */
  function duplicate(key) {
    const now = Date.now()
    const last = seen.get(key) || 0
    if (now - last < 1200) return true
    seen.set(key, now)
    if (seen.size > 2000) seen.clear()
    return false
  }

  /** OneBot 适配器把原始事件放在 session.onebot，字段名是 target_id / user_id / group_id */
  function fields(session) {
    const raw = session.onebot || {}
    return {
      target: session.targetId != null ? session.targetId : raw.target_id,
      userId: session.userId != null ? session.userId : raw.user_id,
      groupId: session.guildId != null ? session.guildId : raw.group_id,
    }
  }

  /** 反戳：按 bot-poke 的写法走 internal._get('send_poke')，再退到标准元素 */
  async function pokeBack(session, userId, groupId) {
    const payload = { user_id: Number(userId) }
    if (groupId != null) payload.group_id = Number(groupId)
    const internal = session.bot && session.bot.internal
    try {
      if (internal && typeof internal._get === 'function') {
        await internal._get('send_poke', payload)
        return true
      }
      if (internal && typeof internal.send_poke === 'function') {
        await internal.send_poke(payload)
        return true
      }
    } catch (error) {
      logger.debug('反戳失败：%s', error && error.message)
    }
    try {
      await session.bot.sendMessage(session.channelId, [{ type: 'poke', data: { id: String(userId) } }])
      return true
    } catch (error) {
      logger.debug('反戳失败：%s', error && error.message)
      return false
    }
  }

  function chatlunaOf() {
    const holder = (typeof ctx.get === 'function' ? ctx.get('chatluna') : null) || ctx.chatluna
    if (holder && typeof holder.invoke === 'function') return holder
    if (holder && holder.chatluna && typeof holder.chatluna.invoke === 'function') return holder.chatluna
    return null
  }

  /** 唤醒：优先按 chatluna-poke 的写法直接 invoke，拿不到服务再退回伪造消息 */
  async function wake(session, text) {
    const chatluna = chatlunaOf()
    if (chatluna) {
      try {
        const result = await chatluna.invoke({
          session,
          message: text,
          conversation: { type: 'route' },
          delivery: 'channel',
          persist: true,
          source: { kind: 'poke', id: `${session.channelId}:${session.userId}:${Date.now()}` },
        })
        if (result && result.ok) return true
        logger.debug('唤醒 invoke 未成功：%s', result && result.error && result.error.message)
      } catch (error) {
        logger.debug('唤醒 invoke 异常：%s', error && error.message)
      }
    }
    try {
      session.content = text
      session.stripped = { content: text, prefix: '', appel: true, at: true, quote: false }
      session.elements = [{ type: 'text', attrs: { content: text } }]
      ctx.emit(session, 'message', session)
      return true
    } catch (error) {
      logger.debug('唤醒失败：%s', error && error.message)
      return false
    }
  }

  async function handle(session, via) {
    if (!session) return
    if (config.pokeDebug) traceNotice(ctx, session, via)
    if (session.subtype !== 'poke') return
    const { target, userId, groupId } = fields(session)
    // 只处理「戳机器人自己」，戳别人不归本插件管
    if (target == null || !session.selfId || String(target) !== String(session.selfId)) return
    if (!userId || String(userId) === String(session.selfId)) return
    if (config.pokeRespectIgnore) {
      const key = String(userId)
      if (permanent.has(key) || store.has(key)) return
    }
    if (duplicate(`${session.channelId}:${userId}`)) return
    if (cooling(`${session.channelId}:${userId}`)) return

    if (config.pokeBackChance > 0 && Math.random() < config.pokeBackChance) {
      await pokeBack(session, userId, groupId)
    }
    if (config.pokeWake && Math.random() < config.pokeWakeChance) {
      await wake(session, pick(wakeTexts))
    }
    if (config.pokeReplyChance > 0 && Math.random() < config.pokeReplyChance) {
      try {
        await session.send(pick(replyTexts))
      } catch (error) {
        logger.debug('回话失败：%s', error && error.message)
      }
    }
  }

  ctx.on('notice', (session) => handle(session, 'notice'))
  // 有些协议端只把戳一戳派发到 internal/session，这里再挂一道，靠 duplicate() 去重
  ctx.on('internal/session', (session) => handle(session, 'internal/session'))
}


/** 私聊首条兜底：伪装类插件对「每轮第一句」不触发时，补一次回复 */
function registerFirstReply(ctx, config, logger, permanent, store, shouldIgnore) {
  if (!config.enableFirstReply) return

  // channelId -> { lastUserAt, timer }
  const state = new Map()
  const delayMs = Math.max(1, Number(config.firstReplyDelaySec) || 4) * 1000
  const quietMs = Math.max(0, Number(config.firstReplyQuietSec) || 30) * 1000

  // 已经有人回过话的频道 -> 时间戳；用来避免和下游插件重复回复
  const answered = new Map()

  function watchSends() {
    const patched = new Map()
    const remember = (channelId) => {
      const key = String(channelId ?? '')
      if (!key) return
      answered.set(key, Date.now())
      const item = state.get(key)
      if (item?.timer) {
        clearTimeout(item.timer)
        item.timer = null
      }
    }
    const apply = (bot) => {
      if (!bot || patched.has(bot) || typeof bot.sendMessage !== 'function') return
      const original = bot.sendMessage
      const wrapped = function (...args) {
        try {
          remember(args[0])
        } catch {}
        return original.apply(this, args)
      }
      bot.sendMessage = wrapped
      patched.set(bot, original)
    }
    for (const bot of ctx.bots || []) apply(bot)
    ctx.on('bot-connect', apply)
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => () => {
        for (const [bot, original] of patched) bot.sendMessage = original
        patched.clear()
      })
    }
  }

  watchSends()

  function chatlunaOf() {
    if (typeof ctx.get === 'function') {
      const service = ctx.get('chatluna')
      if (service?.invoke) return service
    }
    const service = ctx.chatluna
    if (service?.invoke) return service
    return null
  }

  function skip(session) {
    if (!session.isDirect) return true
    const content = String(session.content || '').trim()
    if (!content) return true
    if (content.startsWith('/')) return true
    if (session.stripped?.appel) return true
    const botName = session.bot?.user?.name
    if (botName && content.includes(botName)) return true
    if (config.firstReplyRespectIgnore && shouldIgnore(session)) return true
    return false
  }

  async function fire(session, content, armedAt) {
    const channel = String(session.channelId || session.userId)
    if ((answered.get(channel) || 0) >= armedAt) {
      logger.debug('首条兜底跳过：%s 已被其他插件回复', channel)
      return
    }
    const service = chatlunaOf()
    if (!service) {
      logger.debug('首条兜底跳过：chatluna 服务不可用')
      return
    }
    const key = `${session.channelId || session.userId}:${Date.now()}`
    try {
      const result = await service.invoke({
        session,
        message: content,
        conversation: { type: 'route' },
        delivery: 'channel',
        persist: true,
        source: { kind: 'first-reply', id: key },
      })
      if (result && result.ok === false) {
        logger.warn('首条兜底回复失败: %s', result.error?.message || 'unknown error')
      }
    } catch (error) {
      logger.warn('首条兜底回复异常: %s', error?.message || String(error))
    }
  }

  ctx.on('message', (session) => {
    if (skip(session)) return
    const channel = String(session.channelId || session.userId)
    const now = Date.now()
    const prev = state.get(channel) || { lastUserAt: 0, timer: null }
    const isBurstStart = now - prev.lastUserAt > quietMs
    prev.lastUserAt = now
    state.set(channel, prev)
    if (!isBurstStart) return

    if (prev.timer) clearTimeout(prev.timer)
    const content = String(session.content || '').trim()
    const armedAt = Date.now()
    prev.timer = setTimeout(() => {
      prev.timer = null
      fire(session, content, armedAt).catch(() => void 0)
    }, delayMs)
    if (prev.timer.unref) prev.timer.unref()
  })

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      for (const item of state.values()) {
        if (item.timer) clearTimeout(item.timer)
      }
      state.clear()
    })
  }
}


function apply(ctx, config) {
  const logger = ctx.logger(PLUGIN_NAME)
  const store = new IgnoreStore(resolveStoreFile(ctx, config.storeFile), logger)
  store.load()

  const permanent = toIdSet(config.ignoreUserIds)
  const guildScope = toIdSet(config.ignoreGuildIds)

  /** 判断这条消息是否应当被完全丢弃 */
  function shouldIgnore(session) {
    if (!config.enableIgnore) return false
    const userId = session.userId
    if (!userId) return false
    // 机器人自己发出的消息永远放行，避免误配导致自己屏蔽自己
    if (session.selfId && String(userId) === String(session.selfId)) return false
    const key = String(userId)
    if (!permanent.has(key) && !store.has(key)) return false
    const guildId = session.guildId
    if (!guildId) return Boolean(config.ignorePrivate)
    if (guildScope.size === 0) return true
    return guildScope.has(String(guildId))
  }

  if (config.pokeDebug) {
    ctx.on('message', (session) => {
      if (!String(session.content || '').includes('poke')) return
      traceNotice(ctx, session, 'message')
    })
  }

  ctx.middleware((session, next) => {
    if (!shouldIgnore(session)) return next()
    if (config.ignoreLog) {
      logger.info(
        '忽略 %s(%s) 在 %s 的消息',
        session.username || '未命名',
        session.userId,
        session.guildId || '私聊',
      )
    }
    // 不调用 next()，整条中间件链在这里断开：ChatLuna、指令、其它插件都不会收到这条消息
    return
  }, true)

  registerPoke(ctx, config, logger, permanent, store)
  registerFirstReply(ctx, config, logger, permanent, store, shouldIgnore)

  if (!config.enableCommands) return

  const admins = toIdSet(config.adminUserIds)

  function isAdmin(session) {
    if (!session) return false
    if (session.selfId && String(session.userId) === String(session.selfId)) return true
    if (admins.size === 0) return true
    if (admins.has(String(session.userId))) return true
    const authority = session.user && session.user.authority
    return typeof authority === 'number' && authority >= 4
  }

  function deny(session) {
    if (isAdmin(session)) return null
    return '只有管理员可以修改忽略名单。'
  }

  ctx.command('misc.ignore.add <userId:string>', '把某个用户加入忽略名单')
    .action(({ session }, userId) => {
      const blocked = deny(session)
      if (blocked) return blocked
      const id = String(userId || '').trim()
      if (!/^\d{5,15}$/.test(id)) return '用户 ID 看起来不对，应为 5~15 位数字。'
      if (permanent.has(id)) return `${id} 已在配置的固定名单里，无需重复添加。`
      if (!store.add(id)) return `${id} 已经在忽略名单里了。`
      return `已忽略 ${id}。`
    })

  ctx.command('misc.ignore.remove <userId:string>', '把某个用户移出忽略名单')
    .action(({ session }, userId) => {
      const blocked = deny(session)
      if (blocked) return blocked
      const id = String(userId || '').trim()
      if (permanent.has(id)) return `${id} 写在配置的固定名单里，请到控制台里删除。`
      if (!store.remove(id)) return `${id} 不在运行时名单里。`
      return `已恢复接收 ${id} 的消息。`
    })

  ctx.command('misc.ignore.list', '查看当前被忽略的用户')
    .action(({ session }) => {
      const blocked = deny(session)
      if (blocked) return blocked
      const runtime = store.list()
      const fixed = [...permanent]
      if (fixed.length === 0 && runtime.length === 0) return '当前没有忽略任何用户。'
      const lines = []
      if (fixed.length) lines.push(`固定名单（配置文件）：${fixed.join('、')}`)
      if (runtime.length) lines.push(`运行时名单（指令添加）：${runtime.join('、')}`)
      const scope = guildScope.size ? `仅在这些群生效：${[...guildScope].join('、')}` : '在所有群生效'
      lines.push(`范围：${scope}；私聊${config.ignorePrivate ? '也忽略' : '不忽略'}。`)
      return lines.join('\n')
    })
}

module.exports = { name: PLUGIN_NAME, Config, apply, IgnoreStore, toIdSet }
