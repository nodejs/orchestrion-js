'use strict'

const esquery = require('esquery')

/**
 * Finds the nodes each selector matches, in source order, without changing the AST.
 *
 * Selectors with an anchor (see {@link findAnchor}) share one walk that skips subtrees
 * which cannot contain a match. Other selectors get a full esquery traversal.
 *
 * @param {import('estree').Program} ast - AST parsed with `ranges: true`.
 * @param {string} code - The source that `ast` was parsed from.
 * @param {string[]} queries - esquery selectors.
 * @returns {[node: object, parent: object, ancestry: object[]][][]} Matches per query.
 */
function findTargets (ast, code, queries) {
  const found = queries.map(() => [])
  const anchored = []

  queries.forEach((query, i) => {
    const selector = esquery.parse(query)
    // `esquery.parse('')` returns `undefined`, which `esquery.traverse` treats as matching nothing.
    const anchor = selector && !hasSubject(selector) && findAnchor(selector)
    if (anchor) {
      anchored.push({ selector, anchor, matches: found[i] })
    } else {
      esquery.traverse(ast, selector, (node, parent, ancestry) => {
        found[i].push([node, parent, ancestry.slice()])
      })
    }
  })

  if (anchored.length === 0) return found

  const offsets = nameOffsets(code, new Set(anchored.flatMap(({ anchor }) => anchor.names)))
  const maxDepth = Math.max(...anchored.map(({ anchor }) => anchor.depth))
  const ancestry = []

  // `depth`: how many more levels below the last name-containing node a match can be.
  const visit = (node, parent, depth) => {
    for (const { selector, matches } of anchored) {
      if (esquery.matches(node, selector, ancestry)) {
        matches.push([node, parent, ancestry.slice()])
      }
    }

    const childDepth = containsOffset(offsets, node.start, node.end) ? maxDepth : depth - 1
    if (childDepth < 0) return

    ancestry.unshift(node)
    for (const key in node) {
      const child = node[key]
      if (child === null || typeof child !== 'object') continue
      if (Array.isArray(child)) {
        for (const item of child) {
          if (typeof item?.type === 'string') visit(item, node, childDepth)
        }
      } else if (typeof child.type === 'string') {
        visit(child, node, childDepth)
      }
    }
    ancestry.shift()
  }

  visit(ast, null, 0)

  return found
}

/** Whether a selector uses `!`, which makes esquery report a different node than the one it matched. */
function hasSubject (selector) {
  if (selector === null || typeof selector !== 'object') return false
  return selector.subject === true || Object.values(selector).some(hasSubject)
}

/**
 * Bounds where a selector's matches can be: each is at most `depth` levels below a node
 * whose source text contains one of `names`. Only `[x.name="literal"]` attributes create
 * a bound, since that name is spelled inside the node they test. Returns `null` when
 * there is no bound (including any selector type not handled here).
 *
 * @param {object} selector - Selector parsed by esquery.
 * @returns {{ names: string[], depth: number }|null}
 */
function findAnchor (selector) {
  switch (selector.type) {
    // esquery compares values as strings, so "undefined" and "null" also match a missing name.
    case 'attribute': {
      const { name, operator, value } = selector
      const literal = operator === '=' && value.type === 'literal' && String(value.value)
      return name.endsWith('.name') && literal && literal !== 'undefined' && literal !== 'null'
        ? { names: [literal], depth: 0 }
        : null
    }

    // Every part tests the same node, so the tightest bound of any part holds.
    case 'compound':
      return selector.selectors.map(findAnchor).filter(Boolean).sort((a, b) => a.depth - b.depth)[0] ?? null

    // Any alternative can match, so all of them need a bound.
    case 'matches': {
      const anchors = selector.selectors.map(findAnchor)
      if (anchors.includes(null)) return null
      return {
        names: anchors.flatMap(({ names }) => names),
        depth: Math.max(...anchors.map(({ depth }) => depth))
      }
    }

    case 'child': {
      const left = findAnchor(selector.left)
      const right = findAnchor(selector.right)
      return right ?? (left && { names: left.names, depth: left.depth + 1 })
    }

    default:
      return null
  }
}

/** Sorted offsets in `code` where one of `names` may be spelled, including every `\u` escape. */
function nameOffsets (code, names) {
  const offsets = []
  for (const name of [...names, '\\u']) {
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
