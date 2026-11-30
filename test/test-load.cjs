'use strict'

/**
 * 加载测试：在真实的 Koishi App 里挂载本插件，确认能被正常加载、
 * 指令注册成功、启动与停止都不报错。
 *
 * 运行前需要能 require('koishi')：
 *   NODE_PATH=<Koishi 实例的 node_modules> node test/test-load.cjs
 */

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { App } = require('koishi')

const plugin = require('../lib/index.js')

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxy-misc-load-'))
  let app
  let passed = 0
  try {
    app = new App({ root, baseDir: root })
    app.plugin(plugin, {
      enableIgnore: true,
      ignoreUserIds: ['10001'],
      ignoreGuildIds: ['500000'],
      ignorePrivate: true,
      enableCommands: true,
      adminUserIds: ['20002'],
    })
    await app.start()
    console.log('  ok  App 启动成功')

    const list = app.$commander._commandList
    const names = list.map((item) => item.name)
    for (const name of ['misc.ignore.add', 'misc.ignore.remove', 'misc.ignore.list']) {
      assert.ok(names.includes(name), '缺少指令 ' + name)
    }
    passed++
    console.log('  ok  三条指令已注册：' + names.filter((n) => n.startsWith('misc')).join(', '))

    const add = list.find((item) => item.name === 'misc.ignore.add')
    assert.strictEqual(add._parent && add._parent.name, 'misc.ignore', '父指令层级不对')
    passed++
    console.log('  ok  指令层级为 misc.ignore.add')

    await app.stop(true)
    passed++
    console.log('  ok  App 正常停止')

    console.log('\n加载测试通过 ' + passed + ' 项')
  } finally {
    if (app) {
      try {
        await app.stop(true)
      } catch {}
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error('FAIL', (error && error.stack) || error)
    process.exit(1)
  },
)
