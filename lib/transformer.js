'use strict'

const esquery = require('esquery')
const { parse } = require('meriyah')
const { generate } = require('astring')
const transforms = require('./transforms')

let SourceMapConsumer
let SourceMapGenerator

/**
 * Applies a set of instrumentation configs to JavaScript source code by parsing
 * it into an AST, locating the target functions via esquery selectors, injecting
 * diagnostics_channel tracing wrappers, and regenerating the source.
 */
class Transformer {
  #moduleName = null
  #version = null
  #filePath = null
  #configs = []
  #dcModule = null
  #customTransforms = {}

  /**
   * @param {string} moduleName - The npm package name being instrumented.
   * @param {string} version - The installed semver version string.
   * @param {string} filePath - The relative file path within the package.
   * @param {object[]} configs - Instrumentation configuration objects for this file.
   * @param {string} dcModule - The diagnostics_channel module specifier to inject.
   * @param {Record<string, Function>} [customTransforms] - Optional custom operator overrides.
   */
  constructor (moduleName, version, filePath, configs, dcModule, customTransforms = {}) {
    this.#moduleName = moduleName // TODO: moduleName false for user module
    this.#version = version
    this.#filePath = filePath
    this.#configs = configs
    this.#dcModule = dcModule
    this.#customTransforms = customTransforms
  }

  /** No-op — freeing resources is not needed for the JavaScript implementation. */
  free () {}

  /**
   * The npm package name being instrumented.
   *
   * @returns {string}
   */
  get moduleName () {
    return this.#moduleName
  }

  /**
   * The relative file path within the npm package being instrumented.
   *
   * @returns {string}
   */
  get filePath () {
    return this.#filePath
  }

  /**
   * Instruments `code` by injecting diagnostics_channel tracing around the
   * target functions defined by this transformer's configs.
   *
   * @param {string|Buffer} code - Original JavaScript source, or a Buffer containing UTF-8 source.
   * @param {'esm'|'cjs'|'unknown'} moduleType - Whether the source is an ES module or CommonJS.
   * @param {string|object|null} [sourcemap] - Existing source map (raw string or object) to chain from.
   * @param {object} [options]
   * @param {string} [options.sourceFile] - Path of the file being transformed, used as the source
   *   name in the generated source map. Defaults to `<moduleName>/<filePath>`.
   * @param {boolean} [options.sourceMap] - Set to `false` to skip the source map. Defaults to `true`.
   * @returns {{ code: string, map?: string }}
   *   The transformed source and an optional updated source map.
   * @throws {Error} If no injection points are found for any config.
   */
  transform (code, moduleType, sourcemap, options) {
    const emitMap = options?.sourceMap !== false

    if (Buffer.isBuffer(code)) code = code.toString()
    if (!code) return { code }

    let ast
    let aliases = {}
    let injectionCount = 0

    const mergedTransforms = { ...transforms, ...this.#customTransforms, defaults: { ...transforms } }

    for (const config of this.#configs) {
      const { astQuery, functionQuery = {} } = config

      if (!ast) {
        const options = {
          loc: emitMap || needsLocations(this.#configs, this.#customTransforms),
          ranges: true,
          raw: true,
          module: moduleType === 'esm',
        }

        try {
          ast = parse(code, options)
        } catch {
          ast = parse(code, { ...options, module: !options.module })
        }

        if (moduleType === 'esm') { // TODO: cjs
          aliases = this.#collectExportAliases(ast)
        }
      }

      const resolvedFunctionQuery = this.#resolveExportAlias(functionQuery, aliases)
      // A raw `astQuery` selector takes precedence over the name-based
      // `functionQuery`: it chooses which node(s) to instrument, while
      // `functionQuery` still supplies behaviour (kind/index/callbackIndex).
      // This is the escape hatch for shapes the name-based queries can't
      // express (e.g. an anonymous arrow returned by a factory).
      const query = astQuery || this.#fromFunctionQuery(resolvedFunctionQuery)
      const state = {
        ...config,
        dcModule: this.#dcModule,
        moduleType,
        moduleVersion: this.#version,
        functionQuery: resolvedFunctionQuery,
        transforms: mergedTransforms
      }

      state.operator = this.#getOperator(state)

      esquery.traverse(ast, esquery.parse(query), (...args) => {
        injectionCount++
        this.#visit(state, ...args)
      })
    }

    if (injectionCount === 0 && this.#configs.length > 0) {
      const names = this.#configs.map(({ astQuery, functionQuery = {} }) => {
        if (astQuery) return astQuery
        const resolvedQuery = this.#resolveExportAlias(functionQuery, aliases)
        const queryName = (q) => q.methodName || q.privateMethodName || q.functionName || q.expressionName || 'constructor'
        const originalName = queryName(functionQuery)
        const originalAlias = functionQuery.className || functionQuery.functionName || functionQuery.expressionName
        const resolvedAlias = resolvedQuery.className || resolvedQuery.functionName || resolvedQuery.expressionName
        if (originalAlias && originalAlias !== resolvedAlias) {
          return `${originalAlias} (local name: ${resolvedAlias})`
        }
        return originalName
      })
      throw new Error(`Failed to find injection points for: ${JSON.stringify(names)}`)
    }

    if (ast && !emitMap) return { code: generate(ast) }

    if (ast) {
      const sourceFile = options?.sourceFile || `${this.#moduleName}/${this.#filePath}`
      SourceMapConsumer ??= require('source-map').SourceMapConsumer
      SourceMapGenerator ??= require('source-map').SourceMapGenerator

      const generator = new SourceMapGenerator({ file: sourceFile })
      // Embed the source so the map works without the file on disk.
      generator.setSourceContent(sourceFile, code)

      const generatedCode = generate(ast, { sourceMap: generator })
      if (sourcemap) {
        // Chain through the input map so positions resolve to the original source.
        generator.applySourceMap(new SourceMapConsumer(sourcemap), sourceFile)
      }
      const map = generator.toString()

      return { code: generatedCode, map }
    }

    return { code }
  }

  /**
   * Visitor called for each AST node that matches a config's query.
   * Handles index-based filtering and delegates to the appropriate transform.
   *
   * @param {object} state - Merged config + runtime state for this traversal.
   * @param {...unknown} args - `(node, parent, ancestry)` from esquery traverse.
   */
  #visit (state, ...args) {
    const transform = typeof state.transform === 'function'
      ? state.transform
      : state.transforms[state.operator]
    const { index = 0 } = state.functionQuery
    const [node] = args
    const type = node.init?.type || node.type

    // Class nodes are visited for traceInstanceMethod (missing method patching),
    // but when selecting by index we only want to count and match function nodes.
    if (type !== 'ClassDeclaration' && type !== 'ClassExpression') {
      // A VariableDeclarator whose init is not a class (e.g. an IIFE wrapping a
      // nested class like `let Server = (() => { class Server {} })()`) is only
      // matched because `[id.name="Server"]` is broad.  It is not a function node
      // and should not be instrumented or counted toward the function index.
      if (node.type === 'VariableDeclarator') return

      state.functionIndex = ++state.functionIndex || 0

      if (index !== null && index !== state.functionIndex) return
    }

    transform(state, ...args)
  }

  /**
   * Resolves the operator name (transform function key) for a config.
   *
   * If the config has an explicit `transform` name it is used directly;
   * otherwise the operator is derived from the `kind` field of `functionQuery`.
   *
   * @param {{ transform?: string, functionQuery: { kind?: string } }} state
   * @returns {string} Operator name, e.g. `'tracePromise'`.
   */
  #getOperator ({ transform, functionQuery: { kind } }) {
    if (typeof transform === 'string') return transform

    switch (kind) {
      case 'Async': return 'tracePromise'
      case 'Auto': return 'traceAuto'
      case 'Callback': return 'traceCallback'
      case 'Sync': return 'traceSync'
      default: return 'traceSync'
    }
  }

  /**
   * Collects a map of exported name → local name from `export { local as exported }`
   * declarations so that instrumentation configs that reference export names can be
   * resolved to local identifiers.
   *
   * @param {import('estree').Program} ast
   * @returns {Record<string, string>} Map of exported name to local name.
   */
  #collectExportAliases (ast) {
    const aliases = {}
    for (const node of ast.body) {
      if (node.type === 'ExportNamedDeclaration' && !node.source) {
        for (const spec of node.specifiers) {
          if (spec.exported && spec.local) {
            const exportedName = spec.exported.name ?? spec.exported.value
            const localName = spec.local.name ?? spec.local.value
            if (exportedName && localName) {
              aliases[exportedName] = localName
            }
          }
        }
      }
    }
    return aliases
  }

  /**
   * If `functionQuery.isExportAlias` is set, replaces the exported identifier in
   * `functionQuery` with the corresponding local name from `aliases`.
   *
   * @param {object} functionQuery
   * @param {Record<string, string>} aliases - Map produced by {@link #collectExportAliases}.
   * @returns {object} Resolved function query (may be the original object if unchanged).
   */
  #resolveExportAlias (functionQuery, aliases) {
    if (!functionQuery.isExportAlias) return functionQuery
    const { functionName, expressionName, className } = functionQuery
    if (functionName && aliases[functionName]) {
      return { ...functionQuery, functionName: aliases[functionName] }
    }
    if (expressionName && aliases[expressionName]) {
      return { ...functionQuery, expressionName: aliases[expressionName] }
    }
    if (className && aliases[className]) {
      return { ...functionQuery, className: aliases[className] }
    }
    return functionQuery
  }

  /**
   * Builds a comma-separated esquery selector string from a `functionQuery` descriptor.
   *
   * Handles class methods, standalone functions, and expression assignments, producing
   * multiple selector alternatives joined with `, `.
   *
   * @param {object} functionQuery
   * @param {string} [functionQuery.className]
   * @param {string} [functionQuery.methodName]
   * @param {string} [functionQuery.privateMethodName]
   * @param {string} [functionQuery.functionName]
   * @param {string} [functionQuery.expressionName]
   * @returns {string} esquery selector.
   */
  #fromFunctionQuery (functionQuery) {
    const { functionName, expressionName, className, objectName, propertyName } = functionQuery
    const type = functionQuery.privateMethodName ? 'PrivateIdentifier' : 'Identifier'
    const queries = []

    let method = functionQuery.methodName || functionQuery.privateMethodName

    if (className) {
      method ??= 'constructor'
      queries.push(
        `[id.name="${className}"]`,
        `[id.name="${className}"] > ClassExpression`,
        `[id.name="${className}"] > ClassBody > [key.name="${method}"][key.type=${type}] > [async]`,
        `[id.name="${className}"] > ClassExpression > ClassBody > [key.name="${method}"][key.type=${type}] > [async]`
      )
    } else if (method) {
      queries.push(
        `ClassBody > [key.name="${method}"][key.type=${type}] > [async]`,
        `Property[key.name="${method}"][key.type=${type}] > [async]`
      )
    }

    if (functionName) {
      queries.push(`FunctionDeclaration[id.name="${functionName}"][async]`)
    } else if (expressionName) {
      queries.push(
        `FunctionExpression[id.name="${expressionName}"][async]`,
        `ArrowFunctionExpression[id.name="${expressionName}"][async]`,
        `VariableDeclarator[id.name="${expressionName}"] > FunctionExpression[async]`,
        `VariableDeclarator[id.name="${expressionName}"] > ArrowFunctionExpression[async]`,
        `AssignmentExpression[left.property.name="${expressionName}"] > FunctionExpression[async]`,
        `AssignmentExpression[left.property.name="${expressionName}"] > ArrowFunctionExpression[async]`,
        `AssignmentExpression[left.name="${expressionName}"] > FunctionExpression[async]`,
        `AssignmentExpression[left.name="${expressionName}"] > ArrowFunctionExpression[async]`
      )
    }

    if (objectName || propertyName) {
      if (!objectName || !propertyName) {
        throw new Error(
          `functionQuery: 'objectName' and 'propertyName' must be used together (got objectName=${objectName}, propertyName=${propertyName})`
        )
      }
      const objectSelector = objectName === 'this'
        ? 'left.object.type=ThisExpression'
        : `left.object.name="${objectName}"`
      queries.push(
        `AssignmentExpression[${objectSelector}][left.property.name="${propertyName}"] > [async]`
      )
    }
    return queries.join(', ')
  }
}

/**
 * Whether code other than the built-in transforms may read `node.loc`: an `astQuery` that
 * mentions `loc` (a selector can only test it by spelling it out), a transform function, a
 * custom transform that a config names, or a custom transform that replaces a built-in one
 * (built-ins call others via `state.transforms`).
 *
 * @param {object[]} configs - The configs that apply to the file.
 * @param {Record<string, Function>} customTransforms
 * @returns {boolean}
 */
function needsLocations (configs, customTransforms) {
  return configs.some(({ astQuery, transform }) =>
    /\bloc\b/.test(astQuery ?? '') || typeof transform === 'function' ||
    (typeof transform === 'string' && Object.hasOwn(customTransforms, transform))
  ) || Object.keys(customTransforms).some(name => Object.hasOwn(transforms, name))
}

module.exports = { Transformer, needsLocations }
