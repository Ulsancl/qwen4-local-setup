;(() => {
  'use strict'
  const { presets, tokens, inspect, capacity } = globalThis.profileCheck
  const $ = name => document.getElementById(name)
  const display = n => typeof n === 'number' ? n.toLocaleString('ko-KR') : n
  const node = (tag, text, cls) => {
    const el = document.createElement(tag)
    if (text != null) el.textContent = text
    if (cls) el.className = cls
    return el
  }
  const readings = new Map()
  let revision = 0

  function calculate() {
    const entry = tokens($('request').value)
    const reserve = tokens($('reply').value)
    $('request').setAttribute('aria-invalid', String(entry === null))
    $('reply').setAttribute('aria-invalid', String(reserve === null))
    const invalid = entry === null || reserve === null
    $('problem').textContent = invalid ? '각 칸에 0부터 10,000,000 사이의 정수를 넣어 주세요.' : ''
    $('meters').replaceChildren()
    const summaries = []
    for (const { name, context } of Object.values(presets)) {
      const b = capacity(context, entry, reserve)
      const row = node('div', null, 'meter')
      const heading = node('h3', name)
      heading.append(node('span', display(context) + ' 토큰'))
      const track = node('div', null, 'track')
      track.setAttribute('aria-hidden', 'true')
      const result = node('div', null, 'split')
      if (b) {
        const label = b.free >= 0 ? '여유' : '초과'
        const amount = display(Math.abs(b.free)) + ' 토큰 ' + label
        for (const size of [b.entry, b.answer]) {
          const part = node('span')
          part.style.width = 100 * size / context + '%'
          track.append(part)
        }
        result.append(node('b', amount), node('span', '요청 합계 ' + b.percent.toFixed(1) + '%'))
        row.classList.toggle('over', b.free < 0)
        summaries.push(name + ' ' + amount)
      } else result.append(node('span', '입력값을 확인하세요.'))
      row.append(heading, track, result)
      $('meters').append(row)
    }
    $('progress').textContent = invalid ? '' : '총 ' + display(entry + reserve) + ' 토큰 · ' + summaries.join(' · ')
  }

  function showSettings() {
    $('clear').hidden = readings.size === 0
    $('references').replaceChildren()
    for (const [key, { name, source, fields }] of Object.entries(presets)) {
      const result = readings.get(key)
      const card = node('div', null, 'reference')
      const heading = node('h3', name)
      heading.append(node('span', result ? result.matches + ' / ' + fields.length + ' 일치' : '기준값'))
      card.append(heading, node('code', source, 'source'))
      const list = node('dl')
      fields.forEach(([id, title, expected], i) => {
        const row = result?.rows[i]
        const term = node('dt', title)
        term.append(node('code', id))
        const desc = node('dd', display(expected))
        if (row) {
          const actual = row.actual !== undefined && row.actual !== expected ? ' · 파일 ' + display(row.actual) : ''
          desc.append(node('span', row.state + actual, row.state === '일치' ? 'match' : 'different'))
        }
        list.append(term, desc)
      })
      card.append(list)
      $('references').append(card)
    }
  }

  async function readFile(file) {
    const id = ++revision
    $('invalid').textContent = $('status').textContent = ''
    function reportError(message) {
      if (id !== revision) return
      $('invalid').textContent = message + (readings.size ? ' 아래에는 이전 대조 결과가 표시됩니다.' : '')
    }
    if (!file.size || file.size > 65536) {
      reportError('비어 있지 않은 64 KiB 이하의 파일을 선택하세요.')
      return
    }
    let text
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()) }
    catch {
      reportError('UTF-8 파일을 읽을 수 없습니다.')
      return
    }
    if (id !== revision) return
    let comparison
    try { comparison = inspect(text) }
    catch (error) {
      reportError(error.message)
      return
    }
    readings.set(comparison.kind, comparison)
    showSettings()
    const summary = presets[comparison.kind].name + ' · ' + comparison.rows.length + '개 중 ' + comparison.matches + '개 일치'
    $('status').textContent = summary
  }

  for (const name of ['request', 'reply']) {
    $(name).addEventListener('input', calculate)
    $(name).addEventListener('blur', () => {
      const n = tokens($(name).value)
      if (n !== null) $(name).value = display(n)
    })
  }
  $('restore').addEventListener('click', () => {
    $('request').value = '49,152'
    $('reply').value = '12,288'
    calculate()
  })
  $('choose').addEventListener('click', () => $('local').click())
  $('local').addEventListener('change', event => {
    const file = event.target.files[0]
    event.target.value = ''
    if (file) readFile(file)
  })
  $('clear').addEventListener('click', () => {
    revision++
    readings.clear()
    showSettings()
    $('invalid').textContent = ''
    $('status').textContent = '설정 대조 결과를 지웠습니다.'
    $('choose').focus()
  })
  calculate()
  showSettings()
})()
