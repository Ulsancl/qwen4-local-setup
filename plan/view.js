;(() => {
  'use strict'
  const $ = id => document.getElementById(id)
  const catalog = globalThis.releaseCatalog
  const profile = globalThis.modelProfile
  const { estimate, labels, formatSize, duration, speed, validateReport, exportTable } = globalThis.transferPlan
  const categories = { main: '본체', aux: '보조 모델', tools: '런타임' }
  const rows = new Map()
  const held = new Set()
  let plan, report = null, filter = 'all', reading = 0, toastTimer

  function element(tag, cls, text) {
    const el = document.createElement(tag)
    if (cls) el.className = cls
    if (text !== undefined) el.textContent = text
    return el
  }
  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    const use = document.createElementNS(svg.namespaceURI, 'use')
    use.setAttribute('href', '#' + name)
    svg.setAttribute('aria-hidden', 'true')
    svg.append(use)
    return svg
  }
  function notify(text) {
    clearTimeout(toastTimer)
    $('toast').textContent = text
    toastTimer = setTimeout(() => { $('toast').textContent = '' }, 2800)
  }

  function hashLine(hash, label) {
    const line = element('div', 'hash')
    const code = element('code', '', hash)
    const copy = element('button', 'copy')
    copy.setAttribute('aria-label', label + ' SHA-256 복사')
    copy.append(icon('copy'))
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(hash)
        notify('SHA-256 값을 복사했습니다.')
      } catch {
        const range = document.createRange()
        range.selectNodeContents(code)
        const selection = window.getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
        notify('선택한 값을 직접 복사하세요.')
      }
    })
    line.append(code, copy)
    return line
  }

  function fileInfo(group, container) {
    const title = profile.names[group.index][0]
    const base = element('div', 'target')
    base.append(
      element('strong', '', group.type === 'archive' ? '설치 표식 경로' : '설치 파일 경로'),
      element('code', 'path', profile.rootNames[group.target] + '/' + group.path)
    )
    if (group.parts.length > 1) {
      base.append(element('strong', '', '병합 후 SHA-256'), hashLine(group.sha256, title + ' 병합 파일'))
    }
    const list = element('ol', 'parts')
    list.setAttribute('aria-label', title + ' 릴리스 파일과 기준 SHA-256')
    for (const file of group.parts) {
      const item = element('li')
      const line = element('div', 'file')
      line.append(
        element('b', 'asset', file.asset),
        element('span', 'size', formatSize(file.size)),
        element('span', 'state ' + file.state, labels[file.state])
      )
      item.append(line)
      if (file.state === 'resume') {
        item.append(element('p', 'resume-size', '남은 전송량 ' + formatSize(file.remainingBytes)))
      }
      item.append(hashLine(file.sha256, file.asset))
      list.append(item)
    }
    container.replaceChildren(base, list)
  }

  function makeRow(index) {
    const [name, subtitle, color] = profile.names[index]
    const item = element('div', 'package ' + color)
    const line = element('div', 'line')
    const open = element('button', 'expand')
    const badge = element('span', 'badge')
    badge.append(icon(color))
    const cell = element('span', 'desc')
    cell.append(element('strong', '', name), element('span', '', subtitle))
    const split = element('span', 'split-files')
    const data = element('span', 'amount')
    const state = element('span', 'state')
    const detail = element('div', 'detail')
    detail.id = 'detail-' + index
    detail.hidden = true
    open.setAttribute('aria-controls', detail.id)
    open.setAttribute('aria-expanded', 'false')
    open.append(badge, cell, split, data, icon('arrow'), element('span', 'sr', '파일 정보'))
    open.addEventListener('click', () => {
      detail.hidden = !detail.hidden
      open.setAttribute('aria-expanded', String(!detail.hidden))
      if (!detail.hidden) fileInfo(plan.groups[index], detail)
      else detail.replaceChildren()
    })

    const label = element('label', 'held')
    const input = element('input')
    input.type = 'checkbox'
    input.setAttribute('aria-label', name + ' 보유 가정')
    input.addEventListener('change', () => {
      if (report) return
      if (input.checked) held.add(index)
      else held.delete(index)
      update()
    })
    label.append(input, element('span', '', '보유 가정'))
    line.append(open, label, state)
    item.append(line, detail)
    rows.set(index, { item, line, open, split, data, state, label, input, detail })
    $('groups').append(item)
  }

  function describe(group) {
    if (group.targetState === 'mismatch') return ['mismatch', '최종본 불일치']
    if (group.targetState === 'unreadable') return ['unreadable', '읽기 오류']
    for (const key of ['unreadable', 'mismatch', 'restart', 'resume']) {
      if (group.parts.some(p => p.state === key)) return [key, labels[key]]
    }
    if (!group.toGet && group.targetState === 'missing') return ['cached', '캐시 일치']
    if (group.toGet < group.parts.length && group.toGet > 0) return ['cached', '일부 일치']
    return [group.targetState, labels[group.targetState]]
  }

  function refreshRow(group) {
    const { item, open, input, split, data, state, label, detail } = rows.get(group.index)
    const [status, title] = describe(group)
    item.hidden = filter !== 'all' && filter !== group.type
    label.hidden = Boolean(report)
    input.checked = held.has(group.index)
    state.hidden = !report
    state.textContent = title
    state.className = 'state ' + status
    item.classList.toggle('complete', !group.remainingBytes)
    const count = group.parts.length
    const description = count === 1 ? (group.type === 'archive' ? 'ZIP' : '단일 파일') : count + '개 파트'
    split.replaceChildren(element('span', '', description))
    if (count > 1) {
      const bars = element('span', 'pieces')
      bars.setAttribute('aria-hidden', 'true')
      for (const part of group.parts) bars.append(element('i', part.remainingBytes ? 'pending' : ''))
      split.append(bars)
    }
    data.replaceChildren(element('span', 'sr', '남은 용량'), element('strong', '', formatSize(group.remainingBytes)))
    if (group.remainingBytes !== group.size) data.append(element('span', '', '전체 ' + formatSize(group.size)))
    if (!detail.hidden) fileInfo(group, detail)
  }

  function division() {
    const bar = $('distribution'), legend = $('legend')
    bar.replaceChildren()
    legend.replaceChildren()
    for (const [key, label] of Object.entries(categories)) {
      const bytes = plan.groups.reduce((a, g) => a + (profile.names[g.index][2] === key ? g.remainingBytes : 0), 0)
      if (bytes) {
        const segment = element('span', key)
        segment.style.width = (100 * bytes / plan.total) + '%'
        bar.append(segment)
      }
      const text = element('li', key, label + ' ')
      text.append(element('b', '', formatSize(bytes)))
      legend.append(text)
    }
  }

  function bitsNow() {
    return speed($('rate').value, $('unit').value)
  }
  function setRate(bits) {
    $('rate').value = String(bits / ($('unit').value === 'Mbps' ? 1e6 : 8e6))
    updateTime()
  }
  function updateTime() {
    const bits = bitsNow()
    const megabits = $('unit').value === 'Mbps'
    const other = megabits ? ' MB/s' : ' Mbps'
    const valid = megabits ? '0.1~100000 Mbps' : '0.0125~12500 MB/s'
    $('rate').setAttribute('aria-invalid', String(!bits))
    $('rate-error').textContent = bits ? '' : valid + ' 범위의 숫자를 입력하세요.'
    $('conversion').textContent = bits ? Number((bits / (megabits ? 8e6 : 1e6)).toFixed(6)) + other : ''
    $('time').textContent = duration(plan.remaining, bits)
    for (const button of $('presets').children) {
      button.setAttribute('aria-pressed', String(bits === Number(button.dataset.bits)))
    }
    $('announcement').textContent = [
      '남은 전송량 ' + formatSize(plan.remaining), '예상 시간 ' + $('time').textContent,
      '전체 ' + plan.count + '개 중 ' + plan.toGet + '개 다운로드'
    ].join(' · ')
  }

  function update() {
    plan = estimate(catalog, report, held)
    const mode = report ? '점검 결과' : held.size ? '보유 가정' : '새 설치'
    $('mode').textContent = mode
    $('bytes').textContent = formatSize(plan.remaining)
    $('totals').textContent = '전체 ' + formatSize(plan.total) + '  ·  ' + plan.count + '개 중 ' + plan.toGet + '개 받기'
    $('reset').hidden = !report && !held.size
    $('note').classList.toggle('issue', Boolean(plan.issues))
    if (report) {
      const checked = new Date(report.checkedUtc).toLocaleString('ko-KR')
      const problems = plan.issues ? '확인 필요 ' + plan.issues + '건. 세부 파일을 확인하세요. ' : ''
      $('note').textContent = problems + checked + ' 점검 기준입니다. 설치 표식은 내용 검증을 뜻하지 않습니다. ' +
        (report.resumeSupported ? '이어받기 가능 여부에 따라 전송량이 달라집니다.' : '이어받기 없이 계산했습니다.')
    } else {
      $('note').textContent = '이미 설치한 항목을 선택하면 예상 전송량에서 빠집니다. 실제 설치 설정은 바뀌지 않습니다.'
    }
    for (const row of plan.groups) refreshRow(row)
    division()
    updateTime()
  }

  function chooseFilter(key) {
    filter = key
    for (const button of $('filters').children) {
      button.setAttribute('aria-pressed', String(key === button.dataset.type))
    }
    for (const group of plan.groups) rows.get(group.index).item.hidden = key !== 'all' && key !== group.type
  }

  async function loadReport(files) {
    const ticket = ++reading
    $('message').textContent = ''
    if (files.length !== 1 || !files[0].size || files[0].size > 256 * 1024) {
      $('message').textContent = '비어 있지 않은 256 KiB 이하의 점검 JSON 한 개를 선택하세요.'
      return
    }
    let data
    try {
      data = JSON.parse((await files[0].text()).replace(/^\uFEFF/, ''))
    } catch {
      if (ticket === reading) $('message').textContent = 'JSON을 읽을 수 없습니다. UTF-8 점검 파일을 선택하세요.'
      return
    }
    if (ticket !== reading) return
    let next
    try { next = validateReport(catalog, data) }
    catch (error) {
      $('message').textContent = error.message
      return
    }
    report = next
    held.clear()
    chooseFilter('all')
    update()
    $('message').textContent = ''
    notify('점검 결과를 불러왔습니다.')
  }

  $('release').textContent = catalog.tag
  catalog.groups.map((g, i) => i).sort((a, b) => catalog.groups[b].size - catalog.groups[a].size).forEach(makeRow)
  $('rate').addEventListener('input', updateTime)
  let lastUnit = $('unit').value
  $('unit').addEventListener('change', () => {
    const bits = speed($('rate').value, lastUnit)
    lastUnit = $('unit').value
    if (bits) setRate(bits)
    else updateTime()
  })
  for (const btn of $('presets').children) btn.addEventListener('click', () => setRate(Number(btn.dataset.bits)))
  for (const btn of $('filters').children) btn.addEventListener('click', () => chooseFilter(btn.dataset.type))
  $('how').addEventListener('click', () => $('guide').showModal())
  $('reset').addEventListener('click', () => {
    reading++
    report = null
    held.clear()
    chooseFilter('all')
    $('message').textContent = ''
    $('files').focus({ preventScroll: true })
    update()
  })
  $('import').addEventListener('click', () => $('report').click())
  $('report').addEventListener('change', event => {
    const files = Array.from(event.target.files)
    event.target.value = ''
    if (files.length) loadReport(files)
  })
  window.addEventListener('dragover', event => {
    if (!event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    $('drop').hidden = false
  })
  window.addEventListener('dragleave', event => {
    if (!event.relatedTarget) $('drop').hidden = true
  })
  window.addEventListener('drop', event => {
    event.preventDefault()
    $('drop').hidden = true
    if (!$('guide').open) loadReport(Array.from(event.dataTransfer.files))
  })
  $('export').addEventListener('click', () => {
    const sheet = exportTable(plan, $('mode').textContent)
    const link = element('a')
    link.href = URL.createObjectURL(new Blob([sheet], { type: 'text/tab-separated-values;charset=utf-8' }))
    link.download = profile.id + '-plan.tsv'
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  })
  update()
})()
