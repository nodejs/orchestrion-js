'use strict'

const { generate } = require('astring')

let genMapping
let legacySourceMap
let traceMapping

/**
 * Generates code and maps it back to the input, or through an existing map.
 *
 * @param {import('estree').Program} ast
 * @param {string} source
 * @param {string} sourceFile
 * @param {string|object|null|undefined} inputMap
 */
function generateWithSourceMap (ast, source, sourceFile, inputMap) {
  if (inputMap) {
    legacySourceMap ??= require('source-map')
    const generator = new legacySourceMap.SourceMapGenerator({ file: sourceFile })
    generator.setSourceContent(sourceFile, source)
    const code = generate(ast, { sourceMap: generator })
    generator.applySourceMap(createLookup(inputMap), sourceFile)
    return { code, map: generator.toString() }
  }

  genMapping ??= require('@jridgewell/gen-mapping')
  const { GenMapping, addSegment, setSourceContent, toEncodedMap } = genMapping
  const generator = new GenMapping({ file: sourceFile })
  setSourceContent(generator, sourceFile, source)

  const code = generate(ast, {
    sourceMap: {
      file: sourceFile,
      addMapping ({ generated, original, name }) {
        addSegment(generator, generated.line - 1, generated.column, sourceFile, original.line - 1, original.column, name)
      },
    },
  })
  return { code, map: JSON.stringify(toEncodedMap(generator)) }
}

/**
 * Uses the compact decoded mappings for position lookup when they have
 * unambiguous columns and the same source names as the legacy consumer.
 *
 * @param {string|object} inputMap
 */
function createLookup (inputMap) {
  // The legacy consumer also accepts JSON with an anti-XSSI prefix.
  const parsed = typeof inputMap === 'string' && !inputMap.startsWith(")]}'")
    ? JSON.parse(inputMap)
    : inputMap
  const consumer = new legacySourceMap.SourceMapConsumer(parsed)
  if (typeof parsed.mappings !== 'string' || parsed.sections) return consumer

  traceMapping ??= require('@jridgewell/trace-mapping')
  const { TraceMap, decodedMappings, originalPositionFor } = traceMapping
  const map = new TraceMap(parsed)
  const sources = consumer.sources
  if (sources.length !== map.resolvedSources.length ||
      sources.some((source, index) => source !== map.resolvedSources[index])) return consumer

  // The two consumers can choose different segments at a duplicate column.
  for (const line of decodedMappings(map)) {
    for (let index = 1; index < line.length; index++) {
      if (line[index - 1][0] === line[index][0]) return consumer
    }
  }

  return {
    sources,
    sourceContentFor: source => consumer.sourceContentFor(source),
    originalPositionFor: position => originalPositionFor(map, position),
  }
}

module.exports = { generateWithSourceMap }
