const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const build = require('../plan/build.cjs')
const { estimate, validateReport, formatSize, speed, duration, exportTable } = require('../plan/estimate.js')
require('../plan/release.js')
require('../plan/profile.js')
const catalog = globalThis.releaseCatalog
const profile = globalThis.modelProfile
const file = name => readFileSync(join(__dirname, '..', name), 'utf8').replace(/\r\n/g, '\n')
const original = JSON.parse(file('release-manifest.json').replace(/^\uFEFF/, ''))
const total = original.archives.concat(original.files).reduce((a, entry) => a + entry.size, 0)
const parts = original.archives.concat(original.files.flatMap(entry => entry.parts))

function emptyReport() {
  return {
    version: 1,
    repo: catalog.repo, tag: catalog.tag, manifestSha256: catalog.manifestSha256,
    totalBytes: total, remainingBytes: total,
    checkedUtc: '2026-01-01T00:00:00Z', resumeSupported: true,
    groups: catalog.groups.map(group => ({
      target: 'missing',
      transfers: group.parts.map(file => ({ asset: file.asset, state: 'missing', remainingBytes: file.size }))
    }))
  }
}

test('offline catalog matches the release and every group has a title and target', () => {
  assert.equal(file('plan/release.js'), build())
  assert.equal(profile.names.length, catalog.groups.length)
  assert(file('Plan.html').includes('<h1 id="title">' + profile.title + '</h1>'))
  for (const [i, group] of catalog.groups.entries()) {
    const [name, caption, category] = profile.names[i]
    assert(name && caption && ['main', 'aux', 'tools'].includes(category))
    assert(profile.rootNames[group.target])
    assert(group.path)
  }
})

test('fresh install counts each release asset exactly once with 64-bit sizes', () => {
  const plan = estimate(catalog)
  assert(total > 2 ** 32)
  assert.equal(plan.total, total)
  assert.equal(plan.remaining, total)
  assert.equal(plan.toGet, parts.length)
  assert.equal(plan.count, parts.length)
  assert.deepEqual(plan, estimate(catalog, validateReport(catalog, emptyReport())))
})

test('assumptions only remove their own group and do not mutate the catalog', () => {
  const held = new Set()
  let expected = total
  for (const [i, group] of catalog.groups.entries()) {
    held.add(i)
    expected -= group.size
    assert.equal(estimate(catalog, null, held).remaining, expected)
  }
  assert.equal(expected, 0)
  assert.equal(estimate(catalog).remaining, total)
})

test('marker, cached part, resumed transfer and damaged target stay distinct', () => {
  const report = emptyReport()
  const hydrated = report.groups[0]
  hydrated.target = 'marker'
  Object.assign(hydrated.transfers[0], { state: 'marker', remainingBytes: 0 })
  const n = catalog.groups.findIndex(group => group.parts.length > 1)
  const [first, second] = report.groups[n].transfers
  const needed = total - catalog.groups[0].size - first.remainingBytes - second.remainingBytes + 25
  report.groups[n].target = 'mismatch'
  Object.assign(first, { state: 'cached', remainingBytes: 0 })
  Object.assign(second, { state: 'resume', remainingBytes: 25 })
  report.remainingBytes = needed
  const plan = estimate(catalog, validateReport(catalog, report), new Set([n]))
  assert.equal(plan.remaining, needed)
  assert.equal(plan.toGet, parts.length - 2)
  assert.equal(plan.issues, 1)
  assert.equal(plan.groups[n].targetState, 'mismatch')
  assert.equal(plan.groups[0].targetState, 'marker')
  assert.equal(plan.groups[n].parts[1].state, 'resume')
  report.resumeSupported = false
  assert.throws(() => validateReport(catalog, report))
})

test('completed models and archive markers reduce all transfers to zero', () => {
  const report = emptyReport()
  for (const [i, group] of catalog.groups.entries()) {
    const row = report.groups[i]
    row.target = group.type === 'model' ? 'verified' : 'marker'
    for (const part of row.transfers) Object.assign(part, { state: row.target, remainingBytes: 0 })
  }
  report.remainingBytes = 0
  const plan = estimate(catalog, validateReport(catalog, report))
  assert.equal(plan.remaining, 0)
  assert.equal(plan.toGet, 0)
})

test('reject foreign, truncated, contradictory or malformed reports', () => {
  for (const mutate of [
    r => r.version++, r => r.repo += 'x', r => r.tag = 'old', r => r.manifestSha256 = '',
    r => r.checkedUtc = '2026-02-30T05:00:00Z', r => r.resumeSupported = 1,
    r => r.groups.pop(), r => r.groups.reverse(), r => r.groups[0] = null,
    r => r.groups[0].transfers.pop(), r => r.totalBytes++, r => r.remainingBytes--,
    r => r.groups[0].transfers[0].asset = '<img>', r => r.groups[0].target = 'verified',
    r => r.groups[0].transfers[0].state = 'cached', r => r.groups[0].transfers[0].state = 'assumed',
    r => r.groups[0].transfers[0].remainingBytes = -1, r => r.groups[0].transfers[0].remainingBytes = 0.5
  ]) {
    const r = emptyReport()
    mutate(r)
    assert.throws(() => validateReport(catalog, r), Error, mutate.toString())
  }
})

test('speed units preserve elapsed time, exact zero and invalid entries', () => {
  for (const rate of ['0.1', '10.25', '100', '456.123456', '100000']) {
    const bits = speed(rate, 'Mbps')
    assert.equal(bits, Math.round(Number(rate) * 1e6))
    assert.equal(speed(bits / 8e6, 'MB/s'), bits)
  }
  assert.equal(speed('12,5', 'MB/s'), 1e8)
  for (const invalid of ['-1', 'Infinity', '1e6', 'NaN', '0', '0.09', '100001', '']) {
    assert.equal(speed(invalid, 'Mbps'), null)
  }
  assert.equal(duration(0, null), '0초')
  assert.equal(duration(1, null), '—')
  assert.equal(duration(1, 1e8), '1초')
  assert.equal(duration(750000000, 1e8), '1분')
  assert.equal(duration(45000000001, 1e8), '1시간 1초')
  assert.equal(formatSize(2 ** 30), '1.00 GiB')
  assert.equal(formatSize(2 ** 40), '1.00 TiB')
})

test('the UTF-8 table includes every transfer and release digest', () => {
  const text = exportTable(estimate(catalog, null, new Set([0])), '보유 가정')
  assert(text.startsWith('\uFEFF계산 기준'))
  const lines = text.trimEnd().split('\r\n').slice(1)
  assert.equal(lines.length, parts.length)
  assert.equal(lines.reduce((a, line) => a + Number(line.split('\t')[6]), 0), total - catalog.groups[0].size)
  for (const [i, line] of lines.entries()) {
    const columns = line.split('\t')
    assert.equal(columns.length, 8)
    assert.equal(columns[3], parts[i].asset)
    assert.equal(columns[7], parts[i].sha256)
  }
})
