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
