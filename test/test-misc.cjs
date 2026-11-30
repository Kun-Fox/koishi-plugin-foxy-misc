'use strict'

/**
 * koishi-plugin-foxy-misc 的最小可执行测试。
 * 不依赖真实 Koishi 实例：用一个假的 ctx 捕获中间件与指令，
 * 然后按不同 session 形状断言"拦截 / 放行"是否符合预期。
 */

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const plugin = require('../lib/index.js')

let passed = 0
function check(name, fn) {
  try {
    fn()
    passed++
    console.log('  ok  ' + name)
  } catch (error) {
    console.error('FAIL  ' + name)
    console.error('      ' + (error && error.message))
    process.exitCode = 1
  }
}

function makeLogger(sink) {
  const make = (level) => (...args) => {
    sink.push({ level, msg: args.map((x) => String(x)).join(' ') })
  }
  return { info: make('info'), warn: make('warn'), error: make('error'), debug: make('debug') }
}

function makeCtx(baseDir) {
  const captured = { middlewares: [], commands: [], logs: [] }
  const logger = makeLogger(captured.logs)
  const ctx = {
    baseDir,
    logs: captured.logs,
    logger: () => logger,
    middleware(fn, prepend) {
      captured.middlewares.push({ fn, prepend })
      return fn
    },
    command(name, desc) {
      const record = { name, desc, action: null }
      captured.commands.push(record)
      const chain = {
        alias: () => chain,
        description: () => chain,
        usage: () => chain,
        example: () => chain,
        authority: () => chain,
        option: () => chain,
        action(fn) {
          record.action = fn
          return chain
        },
      }
      return chain
    },
  }
  return { ctx, captured }
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'foxy-misc-test-'))
const storeFile = 'data/foxy-misc/ignore.json'

function run(configOverrides, session, extra) {
  const { ctx, captured } = makeCtx(tempRoot)
  const config = Object.assign(
    {
      enableIgnore: true,
      ignoreUserIds: [],
      ignoreGuildIds: [],
      ignorePrivate: true,
      ignoreLog: false,
      storeFile,
      enableCommands: true,
      adminUserIds: [],
    },
    configOverrides || {},
  )
  plugin.apply(ctx, config)
  const mw = captured.middlewares[0]
  assert.ok(mw, '没有注册中间件')
  let nextCalled = false
  const result = mw.fn(session, () => {
    nextCalled = true
    return extra && extra.onNext ? extra.onNext() : 'next'
  })
  return { ignored: !nextCalled, nextCalled, result, captured, mw }
}

function session(over) {
  return Object.assign(
    {
      userId: '10001',
      selfId: '99999',
      guildId: '500000',
      username: '测试用户',
      content: 'hello',
    },
    over || {},
  )
}

console.log('\n[1] 中间件注册方式')
{
  const { captured } = run({}, session())
  check('prepend 为 true（排在所有中间件之前）', () => {
    assert.strictEqual(captured.middlewares.length, 1)
    assert.strictEqual(captured.middlewares[0].prepend, true)
  })
}

console.log('\n[2] 命中名单时整条链断开')
{
  const hit = run({ ignoreUserIds: ['10001'] }, session())
  check('名单内用户在范围内 → 不调用 next()', () => {
    assert.strictEqual(hit.nextCalled, false)
    assert.strictEqual(hit.result, undefined)
  })

  const miss = run({ ignoreUserIds: ['10001'] }, session({ userId: '10002' }))
  check('名单外用户 → 正常 next()', () => {
    assert.strictEqual(miss.nextCalled, true)
    assert.strictEqual(miss.result, 'next')
  })
}

console.log('\n[3] 群范围限定')
{
  const inScope = run({ ignoreUserIds: ['10001'], ignoreGuildIds: ['500000'] }, session())
  check('指定群内 → 拦截', () => assert.strictEqual(inScope.nextCalled, false))

  const outScope = run({ ignoreUserIds: ['10001'], ignoreGuildIds: ['500000'] }, session({ guildId: '600000' }))
  check('其它群 → 放行', () => assert.strictEqual(outScope.nextCalled, true))
}

console.log('\n[4] 私聊')
{
  const on = run({ ignoreUserIds: ['10001'], ignorePrivate: true }, session({ guildId: undefined }))
  check('ignorePrivate=true → 私聊也拦截', () => assert.strictEqual(on.nextCalled, false))

  const off = run({ ignoreUserIds: ['10001'], ignorePrivate: false }, session({ guildId: undefined }))
  check('ignorePrivate=false → 私聊放行', () => assert.strictEqual(off.nextCalled, true))

  const scoped = run({ ignoreUserIds: ['10001'], ignoreGuildIds: ['500000'], ignorePrivate: true }, session({ guildId: undefined }))
  check('群范围限定不影响私聊（仍按 ignorePrivate）', () => assert.strictEqual(scoped.nextCalled, false))
}

console.log('\n[5] 安全阀与总开关')
{
  const self = run({ ignoreUserIds: ['99999'] }, session({ userId: '99999', selfId: '99999' }))
  check('机器人自己的 ID 在名单里也不会被吞', () => assert.strictEqual(self.nextCalled, true))

  const off = run({ enableIgnore: false, ignoreUserIds: ['10001'] }, session())
  check('enableIgnore=false → 全部放行', () => assert.strictEqual(off.nextCalled, true))

  const noUser = run({ ignoreUserIds: ['10001'] }, session({ userId: undefined }))
  check('没有 userId 的 session → 放行', () => assert.strictEqual(noUser.nextCalled, true))
}

console.log('\n[6] 指令：增删查')
{
  const { ctx, captured } = makeCtx(tempRoot)
  plugin.apply(ctx, {
    enableIgnore: true,
    ignoreUserIds: [],
    ignoreGuildIds: [],
    ignorePrivate: true,
    ignoreLog: false,
    storeFile: 'data/foxy-misc/cmd.json',
    enableCommands: true,
    adminUserIds: ['20002'],
  })
  const byName = (n) => captured.commands.find((c) => c.name === n)
  const admin = { userId: '20002', selfId: '99999', guildId: '500000' }
  const normal = { userId: '30003', selfId: '99999', guildId: '500000' }

  check('注册了三条指令', () => {
    assert.ok(byName('misc.ignore.add <userId:string>'))
    assert.ok(byName('misc.ignore.remove <userId:string>'))
    assert.ok(byName('misc.ignore.list'))
  })

  check('非管理员被拒绝', () => {
    const out = byName('misc.ignore.add <userId:string>').action({ session: normal }, '12345')
    assert.match(out, /管理员/)
  })

  check('非法 ID 被拒绝', () => {
    const out = byName('misc.ignore.add <userId:string>').action({ session: admin }, 'abc')
    assert.match(out, /5~15 位数字/)
  })

  check('管理员添加成功', () => {
    const out = byName('misc.ignore.add <userId:string>').action({ session: admin }, '12345')
    assert.match(out, /已忽略 12345/)
    const file = path.join(tempRoot, 'data', 'foxy-misc', 'cmd.json')
    assert.ok(fs.existsSync(file), '名单文件没有落盘')
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.deepStrictEqual(data.users, ['12345'])
  })

  check('重复添加给出提示', () => {
    const out = byName('misc.ignore.add <userId:string>').action({ session: admin }, '12345')
    assert.match(out, /已经在忽略名单里/)
  })

  check('list 能列出运行时名单', () => {
    const out = byName('misc.ignore.list').action({ session: admin })
    assert.match(out, /12345/)
    assert.match(out, /所有群生效/)
  })

  check('移除成功', () => {
    const out = byName('misc.ignore.remove <userId:string>').action({ session: admin }, '12345')
    assert.match(out, /已恢复接收/)
    const data = JSON.parse(fs.readFileSync(path.join(tempRoot, 'data', 'foxy-misc', 'cmd.json'), 'utf8'))
    assert.deepStrictEqual(data.users, [])
  })

  check('移除不存在的 ID 给出提示', () => {
    const out = byName('misc.ignore.remove <userId:string>').action({ session: admin }, '12345')
    assert.match(out, /不在运行时名单/)
  })
}

console.log('\n[7] 运行时名单跨实例生效（读回文件）')
{
  const { ctx, captured } = makeCtx(tempRoot)
  plugin.apply(ctx, {
    enableIgnore: true,
    ignoreUserIds: [],
    ignoreGuildIds: [],
    ignorePrivate: true,
    ignoreLog: true,
    storeFile: 'data/foxy-misc/persist.json',
    enableCommands: true,
    adminUserIds: [],
  })
  const add = captured.commands.find((c) => c.name === 'misc.ignore.add <userId:string>')
  add.action({ session: { userId: '1', selfId: '99999' } }, '12345')

  // 重新加载一个实例，模拟重启
  const second = makeCtx(tempRoot)
  plugin.apply(second.ctx, {
    enableIgnore: true,
    ignoreUserIds: [],
    ignoreGuildIds: [],
    ignorePrivate: true,
    ignoreLog: true,
    storeFile: 'data/foxy-misc/persist.json',
    enableCommands: false,
    adminUserIds: [],
  })
  let called = false
  second.captured.middlewares[0].fn(session({ userId: '12345' }), () => {
    called = true
  })
  check('重启后运行时名单依然拦截', () => assert.strictEqual(called, false))
  check('拦截时按 ignoreLog 写日志', () => {
    assert.ok(second.ctx.logs.some((l) => /忽略/.test(l.msg)), '没有输出忽略日志')
  })
  check('未命中时不写日志', () => {
    const before = second.ctx.logs.length
    second.captured.middlewares[0].fn(session({ userId: '77777' }), () => {})
    assert.strictEqual(second.ctx.logs.length, before)
  })
}

console.log('\n[8] Config 结构')
{
  check('导出 name/Config/apply', () => {
    assert.strictEqual(plugin.name, 'foxy-misc')
    assert.ok(plugin.Config, '缺少 Config')
    assert.strictEqual(typeof plugin.apply, 'function')
  })
  check('Config 能生成默认值', () => {
    const value = plugin.Config(undefined)
    assert.strictEqual(value.enableIgnore, true)
    assert.strictEqual(value.ignorePrivate, true)
    assert.deepStrictEqual(value.ignoreUserIds, [])
    assert.strictEqual(value.storeFile, 'data/foxy-misc/ignore.json')
  })
}

fs.rmSync(tempRoot, { recursive: true, force: true })

console.log('\n通过 ' + passed + ' 项' + (process.exitCode ? '，有失败项' : ''))
