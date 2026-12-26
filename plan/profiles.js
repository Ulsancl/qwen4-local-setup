// Read only the fields needed for comparison. Do not keep file paths, PIDs or unknown values.
;(function (root) {
  'use strict'
  const firstModel = 'Qwen4-35B-A3B-Unbound-Q8_0-00001-of-00002.gguf'
  const presets = {
    gufo: {
      name: 'Gufo', context: 1048576, source: 'gufo/state/process.json',
      fields: [
        ['context', '문맥 크기', 1048576],
        ['port', '엔진 포트', 18086],
        ['windowProfile', '문맥 프로필', 'q4-full-v1'],
        ['model', '본체 파일명', firstModel]
      ]
    },
    vulkan: {
      name: 'Vulkan', context: 65536, source: 'server.args',
      fields: [
        ['--ctx-size', '문맥 크기', 65536],
        ['--parallel', '병렬 슬롯', 1],
        ['--device', '장치', 'Vulkan0'],
        ['--reasoning', '추론', 'off'],
        ['--spec-type', '초안 방식', 'draft-mtp']
      ]
    }
  }

  function tokens(text) {
    const str = String(text).trim()
    if (!/^(?:\d{1,8}|\d{1,3}(?:,\d{3}){1,2})$/.test(str)) return null
    const value = Number(str.replaceAll(',', ''))
    return value <= 10000000 ? value : null
  }

  function capacity(context, input, reserve) {
    if (![context, input, reserve].every(v => Number.isSafeInteger(v) && v >= 0) || !context) return null
    const free = context - input - reserve
    const entry = Math.min(input, context)
    const answer = Math.min(reserve, context - entry)
    return { free, entry, answer, percent: (input + reserve) / context * 100 }
  }

  function compare([key, label, expected], values) {
    const row = { key, label, expected }
    if (!values.length) return { ...row, state: '누락' }
    if (values.length > 1) return { ...row, state: '중복' }
    const raw = values[0]
    if (typeof expected === 'number') {
      const numeric = typeof raw === 'string' && key.startsWith('--') && /^\d+$/.test(raw) ? Number(raw) : raw
      if (!Number.isSafeInteger(numeric) || numeric <= 0 || numeric > 10000000 ||
          (key === 'port' && numeric > 65535)) return { ...row, state: '형식 확인' }
      return { ...row, state: expected === numeric ? '일치' : '다름', actual: numeric }
    }
    if (typeof raw !== 'string' || !raw.trim()) return { ...row, state: '형식 확인' }
    const matches = key === 'model'
      ? raw.split(/[\\/]/).pop().toLowerCase() === expected.toLowerCase()
      : raw === expected
    return { ...row, state: matches ? '일치' : '다름' }
  }

  function inspect(content) {
    const text = content.replace(/^\uFEFF/, '').trim()
    if (!text || text.length > 65536 || text.includes('\0')) throw Error('설정 파일을 확인하세요.')
    const kind = text.startsWith('{') ? 'gufo' : 'vulkan'
    const { fields } = presets[kind]
    let rows
    if (kind === 'gufo') {
      let data
      try { data = JSON.parse(text) } catch { throw Error('Gufo의 JSON 형식을 확인하세요.') }
      if (!fields.filter(([key]) => Object.hasOwn(data, key)).length ||
          !Object.hasOwn(data, 'context') || !['model', 'windowProfile'].some(k => Object.hasOwn(data, k))) {
        throw Error('Gufo의 process.json을 선택하세요.')
      }
      rows = fields.map(field => compare(field, Object.hasOwn(data, field[0]) ? [data[field[0]]] : []))
    } else {
      // The launcher reads one argument per line and ignores blank lines and comments.
      const lines = text.split(/\r\n?|\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'))
      const known = new Map(fields.map(([key]) => [key, []]))
      for (let i = 0; i < lines.length; i++) {
        const key = lines[i]
        if (!known.has(key)) continue
        const next = lines[i + 1]
        known.get(key).push(!next || next.startsWith('--') ? '' : next)
      }
      if (!known.get('--ctx-size').length || [...known.values()].filter(arr => arr.length).length < 2) {
        throw Error('한 줄에 인수 하나씩 저장한 Vulkan의 server.args를 선택하세요.')
      }
      rows = fields.map(field => compare(field, known.get(field[0])))
    }
    return { kind, rows, matches: rows.filter(row => row.state === '일치').length }
  }

  const api = { presets, tokens, inspect, capacity }
  if (typeof module !== 'undefined') module.exports = api
  else root.profileCheck = api
})(globalThis)
