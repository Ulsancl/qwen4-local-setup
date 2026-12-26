const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { presets, capacity, tokens, inspect } = require('../plan/profiles.js')

const read = name => readFileSync(join(__dirname, '..', name), 'utf8')
const template = read('atomic/server.args.template')
const launcher = read('atomic/Start-Qwen.ps1')
const gufo = read('atomic/gufo/Start-GufoServer.ps1')
const hub = read('center/MarketDesk/control/Hub.cs')
const sample = {
  windowProfile: 'q4-full-v1', context: 1048576, port: 18086, pid: 1,
  model: 'C:\\Documents\\private\\Qwen4-35B-A3B-Unbound-Q8_0-00001-of-00002.gguf'
}

test('Gufo defaults follow the shipped launcher and control center', () => {
  assert(gufo.includes("'--context', '" + presets.gufo.context + "'"))
  assert(gufo.includes('[int]$Port = ' + sample.port))
  assert(gufo.includes("windowProfile='" + sample.windowProfile + "'"))
  assert(gufo.includes(presets.gufo.fields[3][2]))
  assert(hub.includes('-Quant Q8 -NoBrowser') && hub.includes('EnsureBase(true)'))
  assert(hub.includes('BackendPort=' + sample.port))
  assert(launcher.includes("if ($target -eq 'Q8' -and -not $Vulkan) { return Open-DefaultGufo }"))
  assert.equal(inspect(JSON.stringify(sample)).matches, 4)
})

test('Vulkan defaults match the installer template, including CRLF and comments', () => {
  assert.equal(presets.vulkan.context, presets.vulkan.fields[0][2])
  assert.equal(inspect(template).matches, 5)
  const result = inspect('\uFEFF# header\r\n' + template.replace(/\r?\n/g, '\r\n') + '\r\n# --device')
  assert.equal(result.matches, 5)
  assert.equal(result.kind, 'vulkan')
  assert.equal(inspect(template.replace('65536', '32768')).rows[0].actual, 32768)
})

test('missing, invalid and duplicate arguments are not silently accepted', () => {
  const testFile = '--parallel\n1\n--ctx-size\n--device\nVulkan0\n--parallel\n2'
  assert.deepEqual(inspect(testFile).rows.map(row => row.state), ['형식 확인', '중복', '일치', '누락', '누락'])
  const different = inspect(JSON.stringify({ ...sample, port: 99999, windowProfile: undefined, model: 'different' }))
  assert.deepEqual(different.rows.map(row => row.state), ['일치', '형식 확인', '누락', '다름'])
})

test('unrelated, malformed or oversized files are rejected', () => {
  for (const value of ['[]', '{}', '{', 'x\0z', '', 'x'.repeat(65537), '--ctx-size\n42', '{"context":33}']) {
    assert.throws(() => inspect(value))
  }
})

test('results never echo paths, identifiers or untrusted text', () => {
  const recorded = JSON.stringify(inspect(JSON.stringify({ ...sample, pid: 88175, windowProfile: '<x>' })))
  for (const text of ['private', '<x>', '88175', 'Documents']) assert(!recorded.includes(text))
  const fields = JSON.stringify(inspect(template.replace('Vulkan0', '<section>') + '\n--path\nsecret'))
  assert(!fields.includes('secret') && !fields.includes('<section>'))
})

test('context totals stay exact at limits and when the request exceeds a window', () => {
  assert.equal(tokens('1,048,576'), 1048576)
  for (const value of ['', '-9', '1e2', '2,0,2', '23.2', '10,000,001']) assert.equal(tokens(value), null)
  assert.equal(capacity(65536, 49152, 16384).free, 0)
  assert.equal(capacity(1048576, 49152, 12288).free, 987136)
  assert.deepEqual(capacity(65536, 73728, 24576), { free: -32768, entry: 65536, answer: 0, percent: 150 })
  assert.equal(capacity(65536, null, 0), null)
  assert.equal(capacity(0, 0, 0), null)
})
