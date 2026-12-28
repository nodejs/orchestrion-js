/**
 * Unless explicitly stated otherwise all files in this repository are licensed under the Apache-2.0 License.
 * This product includes software developed at Datadog (https://www.datadoghq.com/). Copyright 2025 Datadog, Inc.
 **/
async function fetch (url) {
  if (typeof url !== 'string') return Array.from(arguments)
  return 42
}

/** @param {...number} args */
async function collect (...args) {
  return args
}

module.exports = { fetch, collect }
