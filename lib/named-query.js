'use strict'

const esquery = require('esquery')
const estraverse = require('estraverse')

const identifier = /^[$A-Z_a-z][$\w]*$/

/**
 * Filters impossible targets before allocating ancestry and matching the full selector.
 *
 * @param {import('estree').Program} ast
 * @param {object} selector - The parsed ESQuery selector.
 * @param {object} query - The resolved name-based function query.
 * @param {Function} visit - Called with the node, parent, and ancestry.
 */
function traverseNamedQuery (ast, selector, query, visit) {
  const { className, functionName, expressionName, methodName, privateMethodName, objectName, propertyName, index = 0 } =
    query
  const names = [className, functionName, expressionName, methodName, privateMethodName, objectName, propertyName]
  if (!names.every(name => !name || (typeof name === 'string' && identifier.test(name)))) {
    esquery.traverse(ast, selector, visit)
    return
  }

  const method = methodName || privateMethodName || (className && 'constructor')
  const name = functionName || expressionName

  estraverse.traverse(ast, {
    fallback: 'iteration',
    enter (node, parent) {
      const classTarget = className && (node.id?.name === className ||
        (node.type === 'ClassExpression' && parent?.id?.name === className))
      const functionTarget = node.async != null && (
        (name && node.id?.name === name) ||
        (method && parent?.key?.name === method) ||
        (expressionName && (parent?.id?.name === expressionName ||
          parent?.left?.name === expressionName || parent?.left?.property?.name === expressionName)) ||
        (propertyName && parent?.left?.property?.name === propertyName)
      )
      if (!classTarget && !functionTarget) return

      const ancestry = this.parents().reverse()
      if (!esquery.matches(node, selector, ancestry)) return
      visit(node, parent, ancestry)

      // Class queries also visit class nodes that patch missing instance methods.
      if (!className && index === 0) this.break()
    },
  })
}

module.exports = { traverseNamedQuery }
