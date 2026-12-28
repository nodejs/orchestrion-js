'use strict'

const esquery = require('esquery')

/**
 * Finds the nodes each matcher selects, in source order, without changing the AST.
 *
 * A name-based selector can only select a node that contains one of its names, or
 * the direct child of such a node. So when every matcher has `names`, the walk
 * skips each subtree whose source text contains none of them. A matcher without
 * `names` (a raw `astQuery`) can select anything and gets a full traversal.
 *
 * @param {import('estree').Program} ast - AST parsed with `ranges: true`.
 * @param {string} code - The source that `ast` was parsed from.
 * @param {{ query: string, names: string[]|null }[]} matchers
 * @returns {[node: object, parent: object, ancestry: object[]][][]} Matches per matcher.
 */
function findTargets (ast, code, matchers) {
  const found = matchers.map(() => [])
  const named = []

  matchers.forEach(({ query, names }, i) => {
    const selector = esquery.parse(query)
    if (names) {
      named.push({ selector, names, matches: found[i] })
    } else {
      esquery.traverse(ast, selector, (node, parent, ancestry) => {
        found[i].push([node, parent, ancestry.slice()])
      })
    }
  })

  if (named.length === 0) return found

  const offsets = nameOffsets(code, new Set(named.flatMap(({ names }) => names)))
  if (offsets.length === 0) return found

  const ancestry = []

  const visit = (node, parent) => {
    for (const { selector, matches } of named) {
      if (esquery.matches(node, selector, ancestry)) {
        matches.push([node, parent, ancestry.slice()])
      }
    }

    if (node.type !== 'Program' && !containsOffset(offsets, node.start, node.end)) return

    ancestry.unshift(node)
    for (const key in node) {
      const child = node[key]
      if (child === null || typeof child !== 'object') continue
      if (Array.isArray(child)) {
        for (const item of child) {
          if (typeof item?.type === 'string') visit(item, node)
        }
      } else if (typeof child.type === 'string') {
        visit(child, node)
      }
    }
    ancestry.shift()
  }

  visit(ast, null)

  return found
}

/** Sorted start offsets of every occurrence of `names` in `code`. */
function nameOffsets (code, names) {
  const offsets = []
  for (const name of names) {
    for (let i = code.indexOf(name); i !== -1; i = code.indexOf(name, i + 1)) offsets.push(i)
  }
  return offsets.sort((a, b) => a - b)
}

/** Whether any of the sorted `offsets` falls in `[start, end)`. */
function containsOffset (offsets, start, end) {
  let low = 0
  let high = offsets.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (offsets[mid] < start) low = mid + 1
    else high = mid
  }
  return offsets[low] < end
}

module.exports = { findTargets }
