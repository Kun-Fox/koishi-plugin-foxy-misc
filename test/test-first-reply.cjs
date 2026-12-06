// 私聊首条兜底的假 ctx 测试：验证「只在新一轮对话的第一条消息上兜底」
const assert = require('node:assert')
const plugin = require('../lib/index.js')

const calls = []
const timers = []

const bot = { sendMessage: async () => undefined }

function makeCtx() {
  const handlers = []
  const chatluna = {
    invoke: async (input) => { calls.push(input); return { ok: true } },
  }
  const ctx = {
    logger: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
    on(name, fn) { handlers.push({ name, fn }) },
    effect(fn) { const d = fn(); return d },
    middleware(fn) { handlers.push({ name: 'middleware', fn }); return fn },
    command() { return { action() { return this } } },
    get(name) { return name === 'chatluna' ? chatluna : undefined },
    chatluna,
    bots: [bot],
  }
  return { ctx, handlers }
}

function session(extra = {}) {
  return {
    isDirect: true,
    channelId: 'private:10001',
    userId: '10001',
    selfId: '99999',
    content: '在吗',
    stripped: { appel: false },
    bot: { user: { name: 'Foxy' } },
    ...extra,
  }
}

async function main() {
  const { ctx, handlers } = makeCtx()
  const config = {
    ...plugin.Config(undefined),
    enableFirstReply: true,
    firstReplyQuietSec: 5,
    firstReplyDelaySec: 1,
    firstReplyRespectIgnore: true,
    enableIgnore: true,
    ignorePrivate: true,
    ignoreUserIds: [],
    ignoreGuildIds: [],
    storeFile: require('node:path').join(require('node:os').tmpdir(), 'foxy-misc-first-reply.json'),
  }
  plugin.apply(ctx, config)

  const onMessage = handlers.filter((h) => h.name === 'message').map((h) => h.fn)
  assert.ok(onMessage.length >= 1, '应注册 message 监听')

  // 第一轮：第一条应触发兜底
  for (const fn of onMessage) fn(session())
  await new Promise((r) => setTimeout(r, 1300))
  assert.equal(calls.length, 1, '第一条应兜底一次，实际 ' + calls.length)
  assert.equal(calls[0].message, '在吗')
  assert.equal(calls[0].delivery, 'channel')
  assert.equal(calls[0].persist, true)

  // 紧跟的第二条：不算新一轮，不兜底
  for (const fn of onMessage) fn(session({ content: '在吗在吗' }))
  await new Promise((r) => setTimeout(r, 1300))
  assert.equal(calls.length, 1, '同一轮的第二条不应兜底')

  // 静默超过 quietSec 后：算新一轮，再兜底一次
  await new Promise((r) => setTimeout(r, 5200))
  for (const fn of onMessage) fn(session({ content: '睡了没' }))
  await new Promise((r) => setTimeout(r, 1300))
  assert.equal(calls.length, 2, '静默后的新一条应再兜底，实际 ' + calls.length)

  // 被 @ / 带昵称 / 指令：跳过
  for (const fn of onMessage) fn(session({ content: '/help' }))
  for (const fn of onMessage) fn(session({ content: 'Foxy 你好', stripped: { appel: false } }))
  for (const fn of onMessage) fn(session({ content: '在吗', stripped: { appel: true } }))
  await new Promise((r) => setTimeout(r, 150))
  assert.equal(calls.length, 2, '指令/@/带昵称不应兜底')

  // 群聊：跳过
  for (const fn of onMessage) fn(session({ isDirect: false, guildId: '555', channelId: '555' }))
  await new Promise((r) => setTimeout(r, 1300))
  assert.equal(calls.length, 2, '群聊不应兜底')

  // 下游插件已经回复过：不再兜底
  await new Promise((r) => setTimeout(r, 6000))
  for (const fn of onMessage) fn(session({ content: '还在吗' }))
  await bot.sendMessage('private:10001', '在的')
  await new Promise((r) => setTimeout(r, 1300))
  assert.equal(calls.length, 2, '已被下游回复时不应兜底')

  console.log('PASS  首条兜底：%d 次调用，边界条件均正确（含去重）', calls.length)
}

main().catch((error) => {
  console.error('FAIL', error.message)
  process.exit(1)
})
