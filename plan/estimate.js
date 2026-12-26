// The same calculations run in a file:// page and in the dependency-free tests.
;(function (root) {
  'use strict'

  const labels = {
    missing: '받을 파일', assumed: '보유 가정', marker: '설치 표식',
    verified: '최종본 일치', cached: '캐시 일치', resume: '이어받기 예상',
    restart: '다시 받기', mismatch: '불일치', unreadable: '읽기 오류'
  }
  const sum = (entries, key) => entries.reduce((acc, entry) => acc + entry[key], 0)
  const ready = state => ['verified', 'marker'].includes(state)
  const warning = state => ['mismatch', 'unreadable'].includes(state)

  function validateReport(catalog, report) {
    const invalid = () => { throw Error('점검 결과의 파일 구성이나 용량을 확인하세요.') }
    if (!report || report.version !== 1 || !Array.isArray(report.groups)) {
      throw Error('Setup.cmd -PlanJson으로 만든 점검 파일을 선택하세요.')
    }
    if (report.repo !== catalog.repo || report.tag !== catalog.tag || report.manifestSha256 !== catalog.manifestSha256) {
      throw Error('이 프로젝트의 릴리스와 일치하지 않습니다. 같은 폴더에서 다시 점검하세요.')
    }
    if (report.groups.length !== catalog.groups.length || typeof report.resumeSupported !== 'boolean') invalid()
    if (typeof report.checkedUtc !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(report.checkedUtc) ||
        !Number.isFinite(Date.parse(report.checkedUtc)) ||
        new Date(report.checkedUtc).toISOString() !== report.checkedUtc.replace('Z', '.000Z')) invalid()

    const groups = catalog.groups.map((group, index) => {
      const row = report.groups[index]
      if (!row || !Array.isArray(row.transfers) || row.transfers.length !== group.parts.length) invalid()
      const { target } = row
      const archive = group.type === 'archive'
      const direct = !archive && group.parts.length === 1 && group.path.split('/').pop() === group.parts[0].asset
      const targets = archive ? ['marker', 'missing', 'unreadable'] : ['verified', 'missing', 'mismatch', 'unreadable']
      if (!targets.includes(target)) invalid()
      const transfers = group.parts.map((part, n) => {
        const file = row.transfers[n]
        if (!file || file.asset !== part.asset || !Number.isSafeInteger(file.remainingBytes)) invalid()
        const { state, remainingBytes } = file
        if (ready(target)) {
          if (state !== target || remainingBytes !== 0) invalid()
        } else if (state === 'cached') {
          if (direct || remainingBytes !== 0) invalid()
        } else if (state === 'resume') {
          if (!report.resumeSupported || remainingBytes <= 0 || remainingBytes >= part.size) invalid()
        } else if (!['missing', 'restart', 'mismatch', 'unreadable'].includes(state) || remainingBytes !== part.size) invalid()
        return { state, remainingBytes }
      })
      return { target, transfers }
    })
    if (report.totalBytes !== sum(catalog.groups, 'size') ||
        report.remainingBytes !== groups.reduce((a, row) => a + sum(row.transfers, 'remainingBytes'), 0)) invalid()
    // Only keep checked fields. Never use a file name, command or path supplied by the report.
    return { checkedUtc: report.checkedUtc, resumeSupported: report.resumeSupported, groups }
  }

  function estimate(catalog, report, held = new Set()) {
    const groups = catalog.groups.map((group, index) => {
      const measured = report?.groups[index]
      const target = measured?.target ?? (held.has(index) ? 'assumed' : 'missing')
      const parts = group.parts.map((part, i) => {
        const data = measured?.transfers[i] ?? {
          state: target, remainingBytes: target === 'assumed' ? 0 : part.size
        }
        return { ...part, ...data }
      })
      return {
        ...group, index, parts, targetState: target,
        remainingBytes: sum(parts, 'remainingBytes'),
        toGet: parts.filter(part => part.remainingBytes > 0).length,
        attention: warning(target) || parts.some(part => warning(part.state))
      }
    })
    return {
      groups, total: sum(groups, 'size'), remaining: sum(groups, 'remainingBytes'),
      count: groups.reduce((a, row) => a + row.parts.length, 0), toGet: sum(groups, 'toGet'),
      issues: groups.filter(row => row.attention).length
    }
  }

  function formatSize(bytes) {
    if (!bytes) return '0 B'
    const unit = Math.max(0, Math.min(4, Math.floor(Math.log2(bytes) / 10)))
    return (bytes / 1024 ** unit).toFixed([0, 1, 1, 2, 2][unit]) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit]
  }

  // Use integer bits per second internally. 1 Mbps is 1,000,000 bits per second.
  function speed(text, unit) {
    const val = String(text).trim().replace(',', '.')
    const valid = unit === 'MB/s' ? /^\d{0,6}(?:\.\d{1,9})?$/ : /^\d{0,6}(?:\.\d{1,6})?$/
    if (!valid.test(val)) return null
    const bits = Math.round(Number(val) * (unit === 'MB/s' ? 8e6 : 1e6))
    return bits >= 100000 && bits <= 1e11 && Math.abs(Number(val) * (unit === 'MB/s' ? 8e6 : 1e6) - bits) < 0.0001 ? bits : null
  }

  function duration(bytes, bits) {
    if (!bytes) return '0초'
    if (!bits) return '—'
    const seconds = Math.ceil(bytes * 8 / bits)
    const units = [[86400, '일'], [3600, '시간'], [60, '분'], [1, '초']]
    let left = seconds
    const values = []
    for (const [scale, name] of units) {
      const n = Math.floor(left / scale)
      if (n) values.push(n + name)
      left %= scale
      if (values.length === 2) break
    }
    return values.join(' ')
  }

  function exportTable(plan, mode) {
    const columns = ['계산 기준', '구성', '대상 상태', '릴리스 파일', '파일 상태', '전체 바이트', '남은 바이트', '파일 SHA-256']
    const lines = plan.groups.flatMap(group => group.parts.map(part => [
      mode, group.type === 'model' ? '모델' : '런타임', labels[group.targetState],
      part.asset, labels[part.state], part.size, part.remainingBytes, part.sha256
    ]))
    const cell = value => String(value).replace(/[\r\n\t]/g, ' ').replace(/^([=+@-])/, "'$1")
    return '\uFEFF' + [columns, ...lines].map(row => row.map(cell).join('\t')).join('\r\n') + '\r\n'
  }

  const api = { labels, estimate, validateReport, formatSize, speed, duration, exportTable }
  if (typeof module !== 'undefined') module.exports = api
  else root.transferPlan = api
})(globalThis)
