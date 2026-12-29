'use strict'

const semifies = require('semifies')

let Transformer

/**
 * Matches instrumentation configs against a given module/file/version triple and
 * returns a cached {@link Transformer} for matching configs.
 */
class InstrumentationMatcher {
  #configsByModule = new Map()
  #dcModule = null
  #transformers = {}
  #customTransforms = {}

  /**
   * @param {readonly import('../index').InstrumentationConfig[]} configs - Instrumentation rules in registration order.
   * @param {string} [dcModule] - The diagnostics_channel module specifier to inject.
   *   Defaults to `'diagnostics_channel'`.
   */
  constructor (configs, dcModule) {
    for (let i = 0; i < configs.length; i++) {
      if (!(i in configs)) {
        continue
      }
      const config = configs[i]
      const { name } = config.module
      const group = this.#configsByModule.get(name)
      if (group) {
        group.push(config)
      } else {
        this.#configsByModule.set(name, [config])
      }
    }
    this.#dcModule = dcModule || 'diagnostics_channel'
  }

  /** Releases all cached transformers, freeing any associated resources. */
  free () {
    this.#transformers = {}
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

    if (this.#transformers[id]) {
      return this.#transformers[id]
    }

    const candidates = this.#configsByModule.get(moduleName)
    if (!candidates) {
      return
    }

    const configs = candidates.filter(({ module: mod }) =>
      (typeof mod.filePath === 'string' ? mod.filePath === filePath : mod.filePath.test(filePath)) &&
      semifies(version, mod.versionRange)
    )

    if (configs.length === 0) {
      return
    }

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

module.exports = { InstrumentationMatcher }
