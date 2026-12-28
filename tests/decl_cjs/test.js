/**
 * Unless explicitly stated otherwise all files in this repository are licensed under the Apache-2.0 License.
 * This product includes software developed at Datadog (https://www.datadoghq.com/). Copyright 2025 Datadog, Inc.
 **/
const { fetch } = require('./instrumented.js')
const { assert, getContext } = require('../common/preamble.js')
async function main () {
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
}

main()
