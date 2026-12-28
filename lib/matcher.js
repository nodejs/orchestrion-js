'use strict'

const semifies = require('semifies')

let Transformer

/**
 * Matches instrumentation configs against a given module/file/version triple and
 * returns a cached {@link Transformer} for matching configs.
 */
class InstrumentationMatcher {
  #configs = []
  #configsByModule
  #dcModule = null
  #transformers = {}
  #customTransforms = {}

  /**
   * @param {readonly object[]} configs - Array of instrumentation configuration objects.
   * @param {string} [dcModule] - The diagnostics_channel module specifier to inject.
   *   Defaults to `'diagnostics_channel'`.
   */
  constructor (configs, dcModule) {
    this.#configs = configs
    this.#dcModule = dcModule || 'diagnostics_channel'
  }

  /** Releases all cached transformers, freeing any associated resources. */
  free () {
    this.#transformers = {}
    this.#configsByModule = undefined
  }

  /**
   * Registers a custom transform function under the given operator name.
   *
   * Custom transforms override built-in ones of the same name everywhere they
   * are dispatched: when an instrumentation config references the name via
   * `transform`, when it is selected via `functionQuery.kind`, and when one
   * transform invokes another internally (e.g. `tracingChannelDeclaration`
   * calling `tracingChannelImport`).
   *
   * @param {string} name - Operator name (e.g. `'traceSync'`).
   * @param {Function} fn - Transform function `(state, node, parent, ancestry) => void`.
   */
  addTransform (name, fn) {
    this.#customTransforms[name] = fn
  }

  /**
   * Returns a {@link Transformer} for the given module/file/version, or `undefined`
   * if no registered config matches.
   *
   * Results are cached by a `moduleName/filePath@version` key.
   *
   * @param {string} moduleName - The npm package name (e.g. `'express'`).
   * @param {string} version - The installed semver version string.
   * @param {string} filePath - The relative file path within the package.
   * @returns {import('./transformer').Transformer|undefined}
   */
  getTransformer (moduleName, version, filePath) {
    filePath = filePath.replace(/\\/g, '/')

    const id = `${moduleName}/${filePath}@${version}`

    if (this.#transformers[id]) return this.#transformers[id]

    if (this.#configsByModule === undefined) {
      this.#configsByModule = indexFrozenConfigs(this.#configs) ?? null
    }
    const candidates = this.#configsByModule ? this.#configsByModule.get(moduleName) : this.#configs
    if (!candidates) return

    const configs = candidates.filter(({ module: mod }) =>
      mod.name === moduleName &&
      (typeof mod.filePath === 'string' ? mod.filePath === filePath : mod.filePath.test(filePath)) &&
      semifies(version, mod.versionRange)
    )

    if (configs.length === 0) return

    Transformer ??= require('./transformer').Transformer
    this.#transformers[id] = new Transformer(
      moduleName,
      version,
      filePath,
      configs,
      this.#dcModule,
      this.#customTransforms
    )

    return this.#transformers[id]
  }
}

/**
 * Mutable routing fields must be read on each uncached lookup.
 *
 * @param {readonly object[]} configs
 */
function indexFrozenConfigs (configs) {
  if (!Object.isFrozen(configs) || Object.getPrototypeOf(configs) !== Array.prototype ||
      Object.hasOwn(configs, 'filter')) return

  const index = new Map()
  for (let i = 0; i < configs.length; i++) {
    const config = Object.getOwnPropertyDescriptor(configs, i)?.value
    if (!config || !Object.isFrozen(config)) return
    const target = Object.getOwnPropertyDescriptor(config, 'module')?.value
    if (!target || !Object.isFrozen(target)) return
    const name = Object.getOwnPropertyDescriptor(target, 'name')?.value
    if (typeof name !== 'string') return

    const group = index.get(name)
    if (group) group.push(config)
    else index.set(name, [config])
  }
  return index
}

module.exports = { InstrumentationMatcher }
