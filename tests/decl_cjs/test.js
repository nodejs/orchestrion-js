/**
 * Unless explicitly stated otherwise all files in this repository are licensed under the Apache-2.0 License.
 * This product includes software developed at Datadog (https://www.datadoghq.com/). Copyright 2025 Datadog, Inc.
 **/
const { tracingChannel } = require('node:diagnostics_channel')

const { fetch, collect } = require('./instrumented.js')
const { assert, getContext } = require('../common/preamble.js')

async function main () {
  assert.strictEqual(fetch.length, 1)
  assert.strictEqual(collect.length, 0)
  assert.deepStrictEqual(await collect(2, 3), [2, 3])
  assert.deepStrictEqual(await fetch(), [])
  assert.deepStrictEqual(await fetch(undefined, 'extra'), [undefined, 'extra'])

  const context = getContext('orchestrion:undici:fetch.decl')
  const result = await fetch('https://example.com')
  assert.strictEqual(result, 42)
  assert.deepStrictEqual(context, {
    start: true,
    end: true,
    asyncStart: 42,
    asyncEnd: 42
  })
  assert.deepStrictEqual(await fetch(undefined), [undefined])
  assert.deepStrictEqual(await fetch(undefined, 'extra'), [undefined, 'extra'])

  const receiver = {}
  const channel = tracingChannel('orchestrion:undici:fetch.decl')
  const subscriber = {
    /** @param {{ self: object, arguments: (string|number|undefined)[] }} message */
    start (message) {
      assert.strictEqual(message.self, receiver)
      message.arguments.push(1)
    }
  }
  channel.subscribe(subscriber)
  try {
    assert.deepStrictEqual(await fetch.call(receiver), [1])
    assert.deepStrictEqual(await fetch.call(receiver, undefined), [undefined, 1])
    assert.deepStrictEqual(await fetch.call(receiver, undefined, 'extra'), [undefined, 'extra', 1])
    assert.deepStrictEqual(await collect.call(receiver), [1])
    assert.deepStrictEqual(await collect.call(receiver, 2, 3), [2, 3, 1])
  } finally {
    channel.unsubscribe(subscriber)
  }
}

main()
