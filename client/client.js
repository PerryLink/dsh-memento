// SPDX-License-Identifier: Apache-2.0
// client/client.js — dsh-memento 浏览器半侧（零构建 vanilla，单模块）。
//
// host 端 dsh.client 扫描把本文件作为 classic script 注入 __DSH_BOOT__ 图，
// 执行时经 window.__ModuleLoader__.load 注册唯一 factory（id = 插件名，与
// 宿主 graph row 一致；同文件多个 load 会产生永远不被物化的孤儿 factory）。
// apply 挂载两块表面：浮层抽屉面板 + 宿主设置弹窗的一级设置项。
// 面板只读：条目浏览/搜索/预算条/审计尾，全部走本插件自注册的
// /api/memento/* JSON 路由（只走公开 API）。写与审批在 DSH 内置审批 UI 完成，
// 面板不产生任何模型可见内容、不做任何审批决策。
// 面板文案随 Config.language（en/zh）切换，语言来自 entries 路由响应。
// 设置页按宿主线取设置句柄：0.1.7-alpha 起是 ctx.configForms.get(entryId)
// （namespace = profile entry id），旧线是 ctx.settingsScope.bind({namespace})；
// 两者都不写进 inject（另一条线的服务在对面宿主上永不到场，会把 fiber 永久挂起，
// 面板一起消失），缺席时卡片降级为只读。暂存—保存语义与宿主内置卡片一致；
// factory 的 require 由宿主模块系统提供（react 为平台内置模块）。

;(function () {
  'use strict'
  if (typeof window === 'undefined' || !window.__ModuleLoader__ || !window.__ModuleLoader__.load) return
  window.__ModuleLoader__.load({
    id: 'dsh-memento',
    /**
     * 物化回调。require 是宿主模块系统（react 等平台内置模块）——本仓包里没有
     * 这些模块的类型面，故按不透明函数面声明，返回值交给消费点自行收窄。
     * @param {(id: string) => any} require - 宿主模块解析函数。
     * @returns {{name: string, inject: string[], apply: (ctx: any) => void}} 客户端插件定义。
     */
    factory: function (require) {
      const react = require('react')
      /** createElement 简写（宿主平台内置 react，无需构建期 JSX 编译）。 */
      const jsx = react.createElement

const PANEL_ID = 'dsh-memento-panel'

/** 悬浮入口位置（localStorage，per-device）。 */
const FAB_POSITION_KEY = 'dsh.memento.fab.position.v1'
/** 悬浮入口与视口边缘的最小间距（px）。 */
const FAB_MARGIN = 8
/** 超过该位移才算拖动，避免手抖吞掉点击（px）。 */
const FAB_DRAG_THRESHOLD = 4

/** 本页已渲染的悬浮入口按钮引用（设置页 panel.enabled 开关即时切换用）。 */
/** @type {HTMLElement | null} */
let panelOpenButton = null

/**
 * 悬浮窗开关的即时生效面：切显隐；开启时按钮缺失（上次探测为关）则重建。
 * @param {boolean} visible - 目标可见性。
 * @returns {void}
 */
function setPanelButtonVisible(visible) {
  if (panelOpenButton === null) panelOpenButton = document.getElementById('mem-open')
  if (panelOpenButton !== null) {
    panelOpenButton.style.display = visible ? '' : 'none'
  }
}

/**
 * 面板文案模板。
 * @typedef {object} PanelStrings
 * @property {string} open
 * @property {string} title
 * @property {string} refresh
 * @property {string} close
 * @property {string} filter
 * @property {string} empty
 * @property {(shown: number, total: number) => string} truncated
 * @property {(n: number) => string} groupCount
 * @property {string} budgets
 * @property {string} audit
 * @property {string} loading
 * @property {string} auditEmpty
 * @property {string} proposals
 * @property {string} proposalsEmpty
 * @property {(message: string) => string} loadFailed
 */
/** 面板文案（en 源文 / zh 译文；语言来自 /api/memento/entries 响应的 language 字段，缺省 en）。 */
/** @type {Record<string, PanelStrings>} */
const STRINGS = {
  en: {
    open: '🧠 Memory',
    title: 'dsh-memento memory',
    refresh: 'Refresh',
    close: 'Close',
    filter: 'Filter entries by text…',
    empty: 'Memory is empty (or nothing matches the filter). Use the memory tool to write (approval happens in the built-in approval UI).',
    truncated: (shown, total) => `Showing the first ${shown} of ${total} entries — narrow the filter to see more.`,
    groupCount: (n) => `(${n})`,
    budgets: 'Budget usage',
    audit: 'Recent audit',
    loading: 'Loading…',
    auditEmpty: 'Audit is empty',
    proposals: 'Pending proposals',
    proposalsEmpty: 'No pending proposals (generated after session compaction; decide via /memory proposals approve|dismiss)',
    loadFailed: (message) => `Load failed: ${message} (panel is read-only; make sure the Web profile has dsh-memento loaded)`,
  },
  zh: {
    open: '🧠 记忆',
    title: 'dsh-memento 记忆',
    refresh: '刷新',
    close: '关闭',
    filter: '按文本过滤条目…',
    empty: '记忆为空（或没有匹配当前过滤）。写操作请用 memory 工具（审批在 DS 内置审批 UI 完成）。',
    truncated: (shown, total) => `仅显示前 ${shown} 条，共 ${total} 条——用过滤框缩小范围。`,
    groupCount: (n) => `（${n} 条）`,
    budgets: '预算用量',
    audit: '最近审计',
    loading: '加载中…',
    auditEmpty: '审计为空',
    proposals: '待审批提案',
    proposalsEmpty: '暂无待审批提案（会话压缩后自动生成；用 /memory proposals approve|dismiss 处理）',
    loadFailed: (message) => `加载失败：${message}（面板只读；请确认 Web profile 已装载 dsh-memento）`,
  },
}

/**
 * 面板数据行。只声明面板真正消费的字段：服务端返回更宽的条目行，
 * 面板只读展示 track/scope/text 并经预算表读 used/limit。
 * @typedef {object} PanelEntryRow
 * @property {string} id
 * @property {string} track
 * @property {string} scope
 * @property {string} text
 * @property {string} [workspaceKey]
 * @property {string} [agentKey]
 * @property {number} [createdAt]
 * @property {number} [recallCount]
 */
/**
 * 预算用量行（/api/memento/entries 的 budgets[]）。
 * @typedef {object} PanelBudgetRow
 * @property {string} track
 * @property {string} scope
 * @property {number} used
 * @property {number} limit
 */
/**
 * 审计行（/api/memento/audit 的 rows[]）。
 * @typedef {object} PanelAuditRow
 * @property {number} ts
 * @property {string} action
 * @property {string} [track]
 * @property {string} [scope]
 * @property {string} [outcome]
 * @property {string} [source]
 */
/**
 * 待审批提案（/api/memento/proposals 的 proposals[]）。
 * @typedef {object} PanelProposalRow
 * @property {string} id
 * @property {string} track
 * @property {string} scope
 * @property {string} text
 * @property {number} createdAt
 * @property {'add'|'replace'|'remove'} [action]
 * @property {string | null} [targetId]
 * @property {string[]} [tags]
 */
/**
 * 面板 API 的浏览器 URL。DSH 公共部署可以把应用挂在挂载前缀下（例如 /ui/）：
 * 监听器仍服务 origin-root 路由，但浏览器必须请求 /ui/api/...。相对 document.baseURI
 * 解析即可同时覆盖根路径和挂载前缀；没有 DOM 的测试环境回退 origin-root。
 * @param {string} endpoint - 以 entries/audit/proposals 开头的相对路径。
 * @returns {string} 浏览器请求 URL。
 */
function panelApi(endpoint) {
  const relative = endpoint.replace(/^\/+/, '')
  if (typeof document !== 'undefined' && typeof document.baseURI === 'string' && document.baseURI.length > 0) {
    try {
      return new URL(`api/memento/${relative}`, document.baseURI).toString()
    } catch {
      // 非法 baseURI（极旧宿主/测试）时回退 root 路径，不让面板崩溃。
    }
  }
  return `/api/memento/${relative}`
}

/**
 * 启动探测：panel.enabled=false 时入口按钮不渲染（设置面板可随时改回）；
 * 探测失败按开启处理，行为与未引入开关前的版本一致。
 * @returns {Promise<{enabled: boolean, language: string}>}。
 */
    async function probePanelState() {
      try {
        const response = await fetch(panelApi('entries?limit=1'))
    if (response.ok) {
      const data = await response.json()
      if (data.error === undefined) {
        return { enabled: data.panel?.enabled !== false, language: data.language ?? 'en' }
      }
    }

  } catch {
    // 探测失败：保持默认开启。
  }
  return { enabled: true, language: 'en' }
}

/**
 * shell.overlay 的 React 宿主：只提供一个稳定容器，真实面板仍由 installPanel
 * 构建（固定定位）。这样卸载由 slot/Cordis 生命周期负责，不再把节点永久挂到
 * document.body 上。
 * @param {unknown} node - React ref 传入的容器节点（卸载时为 null）。
 * @returns {void}
 */
/** @type {(() => void) | null} */
let panelDispose = null
const attachPanelNode = (/** @type {Element | null | undefined} */ node) => {
  panelDispose?.()
  panelDispose = null
  if (node === null || node === undefined) return
  let active = true
  /** @type {(() => void) | null} */
  let cleanup = null
  panelDispose = () => {
    active = false
    if (cleanup !== null) {
      cleanup()
      cleanup = null
    }
    panelDispose = null
  }
  void (async () => {
    const state = await probePanelState()
    if (!active || !state.enabled) return
    cleanup = installPanel(state, node)
    if (!active) {
      cleanup()
      cleanup = null
    }
  })()
}

/**
 * shell.overlay 槽位组件。只渲染一个带 ref 的 div；面板 DOM 在该节点挂载后安装。
 * @returns {unknown} React 元素。
 */
function MementoOverlay() {
  return jsx('div', { ref: attachPanelNode, 'data-dsh-memento-overlay': '1' })
}

/**
 * 挂载面板（入口按钮 + 抽屉）。
 * @param {{enabled: boolean, language: string}} state - 启动探测结果。
 * @param {Element} container - slot 提供的挂载点。
 * @returns {() => void} 清理函数（移除节点、样式与 window 监听）。
 */
function installPanel(state, container) {
  let S = STRINGS[state.language] ?? STRINGS.en

  const style = document.createElement('style')
  style.textContent = `
#dsh-memento-panel { position: fixed; z-index: 2147483000; font: 13px/1.5 system-ui, "Segoe UI", sans-serif; color: var(--dsw-alias-label-primary, #d7e2f2); }
#mem-open { position: fixed; right: 16px; bottom: 56px; z-index: 2147483000; padding: 8px 14px; border: 1px solid var(--dsw-alias-border-l2, #3f6fae);
  border-radius: 999px;
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2, #0d1526)); color: var(--dsw-alias-brand-primary, #7db4ff);
  cursor: grab; touch-action: none; user-select: none;
  box-shadow: var(--dsw-elevation-prominent, 0 4px 14px rgba(0,0,0,.35)); }
#mem-open:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-3, #16233c)); }
#mem-open[data-dragging="1"] { cursor: grabbing; }
@media (max-width: 640px) { #mem-open:not([data-positioned="1"]) { bottom: 132px; } }
#mem-drawer { position: fixed; right: 0; top: 0; bottom: 0; width: 460px; max-width: 92vw; display: flex; flex-direction: column;
  background: var(--dsw-alias-bg-base, #101827); color: var(--dsw-alias-label-primary, #d7e2f2);
  border-left: 1px solid var(--dsw-alias-border-l2, #24344d); box-shadow: var(--dsw-elevation-prominent, -8px 0 24px rgba(0,0,0,.4)); }
#mem-head { padding: 10px 12px; border-bottom: 1px solid var(--dsw-alias-border-l2, #24344d); display: flex; gap: 8px; align-items: center; }
#mem-head b { flex: 1; }
#mem-head button { background: var(--dsw-alias-bg-layer-2, #1c2a42); color: var(--dsw-alias-label-primary, #cfe1f7); border: 1px solid var(--dsw-alias-border-l3, #2f4466); border-radius: 6px; padding: 4px 10px; cursor: pointer; }
#mem-head button:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-3, #27395a)); }
#mem-filter { margin: 8px 12px; padding: 6px 8px; background: var(--dsw-alias-bg-layer-1, #0b1120); color: var(--dsw-alias-label-primary, #d7e2f2); border: 1px solid var(--dsw-alias-border-l3, #24344d); border-radius: 6px; }
#mem-body { flex: 1; overflow: auto; padding: 0 12px 12px; }
.mem-group { margin: 10px 0 4px; color: var(--dsw-alias-label-secondary, #8fb4e8); }
.mem-entry { padding: 6px 8px; margin: 3px 0; border: 1px solid var(--dsw-alias-border-l2, #24344d); border-radius: 8px; background: var(--dsw-alias-bg-layer-1, #131e33); }
.mem-entry .t { display: block; color: var(--dsw-alias-label-primary, #e6eefb); }
.mem-entry .m { display: block; color: var(--dsw-alias-label-secondary, #9fb4d4); font-size: 11px; }
.mem-bar { height: 6px; margin: 6px 0 2px; background: var(--dsw-alias-bg-layer-2, #0b1120); border-radius: 3px; overflow: hidden; border: 1px solid var(--dsw-alias-border-l2, #24344d); }
.mem-bar i { display: block; height: 100%; background: var(--dsw-alias-brand-primary, #3f6fae); }
.mem-row { margin: 6px 0; color: var(--dsw-alias-label-secondary, #9fb4d4); }
.mem-audit { margin: 6px 0; padding: 4px 8px; border-left: 2px solid var(--dsw-alias-brand-primary, #3f6fae); color: var(--dsw-alias-label-secondary, #9fb4d4); font-size: 12px; }
.mem-empty { color: var(--dsw-alias-label-tertiary, #8fa8cc); margin: 10px 0; }
`

  const openBtn = document.createElement('button')
  openBtn.id = 'mem-open'
  openBtn.textContent = S.open
  panelOpenButton = openBtn

  const root = document.createElement('div')
  root.id = PANEL_ID
  const drawer = document.createElement('div')
  drawer.id = 'mem-drawer'
  drawer.style.display = 'none'
  drawer.innerHTML = `
    <div id="mem-head"><b id="mem-title">${S.title}</b>
      <button id="mem-refresh" title="${S.refresh}">${S.refresh}</button>
      <button id="mem-close" title="${S.close}">✕</button>
    </div>
    <input id="mem-filter" placeholder="${S.filter}" />
    <div id="mem-body"></div>
  `
  root.appendChild(openBtn)
  root.appendChild(drawer)
  container.appendChild(root)
  document.head.appendChild(style)

  const body = document.getElementById('mem-body')
  const filter = /** @type {HTMLInputElement} */ (document.getElementById('mem-filter'))
  const titleLabel = document.getElementById('mem-title')
  const refreshBtn = document.getElementById('mem-refresh')
  const closeBtn = document.getElementById('mem-close')
  const filterInput = /** @type {HTMLInputElement} */ (document.getElementById('mem-filter'))

  // ── 悬浮入口：可拖动 + 位置记忆 + 视口夹取 + 双击复位 ─────────────────────
  /** @returns {{width: number, height: number}} 当前视口尺寸。 */
  const viewportSize = () => ({
    width: Number.isFinite(window.innerWidth) ? window.innerWidth : 1024,
    height: Number.isFinite(window.innerHeight) ? window.innerHeight : 768,
  })

  /**
   * 把一个坐标夹进视口内（保留 FAB_MARGIN 边距）。
   * @param {number} value - 目标坐标。
   * @param {number} size - 悬浮钮在该轴上的尺寸。
   * @param {number} limit - 视口在该轴上的尺寸。
   * @returns {number} 夹取后的坐标。
   */
  const clampAxis = (value, size, limit) => Math.min(
    Math.max(value, FAB_MARGIN),
    Math.max(FAB_MARGIN, limit - size - FAB_MARGIN),
  )

  /** @returns {{x: number, y: number} | null} 上次持久化的位置，损坏/不可用时为 null。 */
  const readFabPosition = () => {
    try {
      const raw = localStorage.getItem(FAB_POSITION_KEY)
      if (raw === null) return null
      const parsed = JSON.parse(raw)
      if (Number.isFinite(parsed?.x) && Number.isFinite(parsed?.y)) return { x: parsed.x, y: parsed.y }
    } catch {
      // 隐私模式或损坏值：退回 CSS 默认位置。
    }
    return null
  }

  /** @param {{x: number, y: number}} position - 要持久化的位置。 */
  const storeFabPosition = (position) => {
    try {
      localStorage.setItem(FAB_POSITION_KEY, JSON.stringify(position))
    } catch {
      // 存储不可用不阻断拖动。
    }
  }

  const clearFabPosition = () => {
    try {
      localStorage.removeItem(FAB_POSITION_KEY)
    } catch {
      // 存储不可用不阻断复位。
    }
  }

  /**
   * 应用并夹取一个位置；返回实际落点。
   * @param {number} x - 目标 left。
   * @param {number} y - 目标 top。
   * @returns {{x: number, y: number}} 夹取后的落点。
   */
  const applyFabPosition = (x, y) => {
    const rect = openBtn.getBoundingClientRect()
    const viewport = viewportSize()
    const left = clampAxis(x, rect.width || 96, viewport.width)
    const top = clampAxis(y, rect.height || 36, viewport.height)
    openBtn.style.left = `${left}px`
    openBtn.style.top = `${top}px`
    openBtn.style.right = 'auto'
    openBtn.style.bottom = 'auto'
    openBtn.dataset.positioned = '1'
    return { x: left, y: top }
  }

  /** 清掉持久化与内联坐标，回到 CSS 默认位置（窄屏 media query 也重新生效）。 */
  const resetFabPosition = () => {
    clearFabPosition()
    openBtn.style.left = ''
    openBtn.style.top = ''
    openBtn.style.right = ''
    openBtn.style.bottom = ''
    delete openBtn.dataset.positioned
  }

  const storedFab = readFabPosition()
  if (storedFab !== null) applyFabPosition(storedFab.x, storedFab.y)

  /** @type {{id: number, startX: number, startY: number, offsetX: number, offsetY: number, moved: boolean} | null} */
  let fabDrag = null
  let fabSuppressClick = false

  /**
   * 结束一次拖动；移动过则持久化并吞掉紧随的 click。
   * @param {PointerEvent} event - pointerup / pointercancel。
   * @returns {void}
   */
  const endFabDrag = (event) => {
    if (fabDrag === null) return
    if (event?.pointerId !== undefined && event.pointerId !== fabDrag.id) return
    const moved = fabDrag.moved
    fabDrag = null
    delete openBtn.dataset.dragging
    try {
      openBtn.releasePointerCapture?.(event?.pointerId)
    } catch {
      // 指针可能已释放。
    }
    if (moved) {
      fabSuppressClick = true
      // The click that follows this pointerup (if any) is swallowed synchronously; clear the
      // flag on the next task so a drag that ended outside the button cannot eat a later click.
      setTimeout(() => { fabSuppressClick = false }, 0)
      const rect = openBtn.getBoundingClientRect()
      storeFabPosition({ x: rect.left, y: rect.top })
    }
  }

  openBtn.addEventListener('pointerdown', (event) => {
    if (event.button !== undefined && event.button !== 0) return
    const rect = openBtn.getBoundingClientRect()
    fabDrag = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      moved: false,
    }
    try {
      openBtn.setPointerCapture?.(event.pointerId)
    } catch {
      // 指针捕获是增强项，失败仍可拖动。
    }
  })

  openBtn.addEventListener('pointermove', (event) => {
    if (fabDrag === null || event.pointerId !== fabDrag.id) return
    if (!fabDrag.moved && Math.hypot(event.clientX - fabDrag.startX, event.clientY - fabDrag.startY) < FAB_DRAG_THRESHOLD) return
    fabDrag.moved = true
    openBtn.dataset.dragging = '1'
    applyFabPosition(event.clientX - fabDrag.offsetX, event.clientY - fabDrag.offsetY)
    event.preventDefault?.()
  })

  openBtn.addEventListener('pointerup', endFabDrag)
  openBtn.addEventListener('pointercancel', endFabDrag)

  openBtn.addEventListener('dblclick', (event) => {
    event.preventDefault()
    resetFabPosition()
  })

  /** 视口变化时把已定位的按钮重新夹回可见区域。 */
  const reclampFab = () => {
    if (openBtn.dataset.positioned !== '1') return
    const rect = openBtn.getBoundingClientRect()
    applyFabPosition(rect.left, rect.top)
  }
  const onViewportChange = () => reclampFab()
  window.addEventListener('resize', onViewportChange)
  window.addEventListener('orientationchange', onViewportChange)

  /**
   * 按服务端 language 切换文案并刷新静态标签（语言随配置，运行期不变）。
   * @param {string} language - 服务端 language 字段。
   * @returns {void}
   */
  const applyLanguage = (language) => {
    S = STRINGS[language] ?? STRINGS.en
    openBtn.textContent = S.open
    titleLabel.textContent = S.title
    refreshBtn.title = S.refresh
    refreshBtn.textContent = S.refresh
    closeBtn.title = S.close
    filterInput.placeholder = S.filter
  }

  /** @type {PanelEntryRow[]} */
  let entries = []
  let lastFilter = ''
  let lastTotal = 0
  let lastTruncated = false

  const render = () => {
    const visible = entries.filter((entry) => entry.text.toLowerCase().includes(lastFilter.toLowerCase()))
    const groups = new Map()
    for (const entry of visible) {
      const key = `${entry.track}/${entry.scope}`
      const list = groups.get(key)
      if (list === undefined) groups.set(key, [entry])
      else list.push(entry)
    }
    if (visible.length === 0) {
      body.innerHTML = `<div class="mem-empty">${S.empty}</div>`
      return
    }
    let html = lastTruncated
      ? `<div class="mem-empty">${S.truncated(entries.length, lastTotal)}</div>`
      : ''
    for (const [key, list] of groups) {
      html += `<div class="mem-group">${key}${S.groupCount(list.length)}</div>`
      for (const entry of list) {
        const agentTag = typeof entry.agentKey === 'string' && entry.agentKey.length > 0 ? ` · agent ${escapeHtml(entry.agentKey)}` : ''
        html += `<div class="mem-entry"><span class="t">${escapeHtml(entry.text)}</span><span class="m">${escapeHtml(entry.source)}${agentTag} · ${new Date(entry.createdAt).toLocaleString()}</span></div>`
      }
    }
    body.innerHTML = html
  }

  /**
   * 渲染预算条与两个异步槽位骨架。
   * @param {PanelBudgetRow[]} budgets - 预算用量行。
   * @returns {void}
   */
  const renderBudget = (budgets) => {
    if (!Array.isArray(budgets) || budgets.length === 0) return
    let html = `<div class="mem-group">${S.budgets}</div>`
    for (const row of budgets) {
      const pct = row.limit > 0 ? Math.min(100, Math.round((row.used / row.limit) * 100)) : 0
      html += `<div class="mem-row">${row.track}/${row.scope}: ${row.used}/${row.limit}<div class="mem-bar"><i style="width:${pct}%"></i></div></div>`
    }
    html += `<div class="mem-group">${S.audit}</div>`
    html += `<div id="mem-audit-slot"><div class="mem-empty">${S.loading}</div></div>`
    html += `<div class="mem-group">${S.proposals}</div>`
    html += `<div id="mem-proposal-slot"><div class="mem-empty">${S.loading}</div></div>`
    body.insertAdjacentHTML('beforeend', html)
  }

  /**
   * 渲染审计槽位。
   * @param {PanelAuditRow[]} rows - 审计行。
   * @returns {void}
   */
  const renderAudit = (rows) => {
    const slot = document.getElementById('mem-audit-slot')
    if (slot === null) return
    if (!Array.isArray(rows) || rows.length === 0) {
      slot.innerHTML = `<div class="mem-empty">${S.auditEmpty}</div>`
      return
    }
    slot.innerHTML = rows.map((row) =>
      `<div class="mem-audit">${new Date(row.ts).toLocaleString()} ${escapeHtml(row.action)}${row.track ? ` ${escapeHtml(row.track)}/${escapeHtml(row.scope)}` : ''} · ${escapeHtml(row.outcome ?? '')} · ${escapeHtml(row.source ?? '')}</div>`).join('')
  }

  /**
   * 渲染待审批提案槽位。
   * @param {PanelProposalRow[]} proposals - 待审批提案。
   * @returns {void}
   */
  const renderProposals = (proposals) => {
    const slot = document.getElementById('mem-proposal-slot')
    if (slot === null) return
    if (!Array.isArray(proposals) || proposals.length === 0) {
      slot.innerHTML = `<div class="mem-empty">${S.proposalsEmpty}</div>`
      return
    }
    slot.innerHTML = proposals.map((proposal) => {
      const action = proposal.action !== undefined && proposal.action !== 'add'
        ? `[${escapeHtml(proposal.action)}${proposal.targetId ? `:${escapeHtml(proposal.targetId)}` : ''}] `
        : ''
      const tags = Array.isArray(proposal.tags) && proposal.tags.length > 0
        ? `[tags:${escapeHtml(proposal.tags.join(','))}] `
        : ''
      return `<div class="mem-audit">[${escapeHtml(proposal.id)}] ${escapeHtml(proposal.track)}/${escapeHtml(proposal.scope)} · ${action}${tags}${escapeHtml(proposal.text.length > 160 ? `${proposal.text.slice(0, 160)}…` : proposal.text)}</div>`
    }).join('')
  }

  const refresh = async () => {
    try {
      const response = await fetch(panelApi('entries?limit=200'))
      if (!response.ok) throw new Error(`entries ${response.status}`)
      const data = await response.json()
      if (data.error !== undefined) throw new Error(data.error)
      applyLanguage(data.language)
      entries = Array.isArray(data.entries) ? data.entries : []
      lastTotal = Number.isInteger(data.total) ? data.total : entries.length
      lastTruncated = data.truncated === true
      render()
      renderBudget(data.budgets)
      void fetch(panelApi('audit?limit=20'))
        .then((res) => res.json())
        .then((audit) => renderAudit(audit.rows))
        .catch(() => renderAudit([]))
      void fetch(panelApi('proposals'))
        .then((res) => res.json())
        .then((data) => renderProposals(data.proposals))
        .catch(() => renderProposals([]))
    } catch (error) {
      body.innerHTML = `<div class="mem-empty">${S.loadFailed(String(error && error.message ? error.message : error))}</div>`
    }
  }

  openBtn.addEventListener('click', () => {
    if (fabSuppressClick) {
      fabSuppressClick = false
      return
    }
    drawer.style.display = drawer.style.display === 'none' ? 'flex' : 'none'
    if (drawer.style.display !== 'none') void refresh()
  })
  closeBtn.addEventListener('click', () => { drawer.style.display = 'none' })
  refreshBtn.addEventListener('click', () => void refresh())
  filter.addEventListener('input', () => {
    lastFilter = filter.value
    render()
  })

  return () => {
    window.removeEventListener?.('resize', onViewportChange)
    window.removeEventListener?.('orientationchange', onViewportChange)
    try {
      root.remove?.()
      if (root.parentNode !== undefined && root.parentNode !== null) root.parentNode.removeChild(root)
      style.remove?.()
    } catch {
      // 节点可能已被宿主/热重载移除；清理保持幂等。
    }
    if (panelOpenButton === openBtn) panelOpenButton = null
  }
}

/**
 * HTML 转义（面板所有插值文本都经此，避免记忆内容当标记注入）。
 * @param {unknown} value - 待转义值（非字符串先 String()）。
 * @returns {string} 转义后的文本。
 */
function escapeHtml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

// ── 宿主设置页（settings.section 一级项，id = dsh-memento）──────────────

      /**
       * 设置 namespace 的两个名字（与 index.mjs 的 SETTINGS_ENTRY_ID /
       * SETTINGS_NAMESPACE 同值）。
       *
       * 字面量在这里重写一遍而不是从 index.mjs 取：客户端打包面不允许跨插件取
       * value（宿主客户端构建的纯度门），宿主半的测试直接读 cordis.patch.yml
       * 断言 entry id，两侧由那一处断言钉住。
       */
      const SETTINGS_ENTRY_ID = 'memento'
      const LEGACY_SETTINGS_NAMESPACE = 'dsh-memento'

      /**
       * 设置句柄缺席时的只读替身：卡片照旧显示，只是显示为只读（与旧线
       * 「namespace 未注册」时的形态一致）。
       * @type {{getSnapshot: () => any, subscribe: (fn: () => void) => () => void, set: (field: string, value: unknown) => Promise<boolean>}}
       */
      const UNAVAILABLE_SCOPE = {
        getSnapshot: () => ({ status: 'unavailable', value: undefined, base: undefined, user: undefined, writable: false }),
        subscribe: () => () => {},
        set: async () => false,
      }

      /**
       * 取宿主服务（先走 ctx.get，缺席回退属性面）。
       * @param {any} ctx - 客户端上下文。
       * @param {string} name - 服务名。
       * @returns {any} 服务面或 undefined。
       */
      function serviceOf(ctx, name) {
        if (typeof ctx.get === 'function') return ctx.get(name)
        return ctx[name]
      }

      /**
       * 解析设置句柄。两条宿主线各自只有一个在场：
       * - 0.1.7-alpha 起：`ctx.configForms.get(entryId)`（ConfigForm：
       *   `{getSnapshot, subscribe, set, unset, mutate}`，namespace = profile entry id）；
       * - 旧线（0.1.2-rc.1 / 0.1.5-alpha.1 / 0.1.6-0）：`ctx.settingsScope.bind({namespace})`。
       *
       * 两者都**不写进 inject**：对面那条线的服务在另一侧宿主上永不到场，写进去会让
       * fiber 永久 PENDING——整个客户端插件（含只读面板）都不会挂载。缺席即降级为只读。
       * @param {any} ctx - 客户端上下文。
       * @returns {any} 设置句柄。
       */
      function resolveSettingsScope(ctx) {
        const configForms = serviceOf(ctx, 'configForms')
        if (configForms !== undefined && configForms !== null && typeof configForms.get === 'function') {
          return configForms.get(SETTINGS_ENTRY_ID)
        }
        const settingsScope = serviceOf(ctx, 'settingsScope')
        if (settingsScope !== undefined && settingsScope !== null && typeof settingsScope.bind === 'function') {
          return settingsScope.bind({ namespace: LEGACY_SETTINGS_NAMESPACE })
        }
        return UNAVAILABLE_SCOPE
      }

      /**
       * 设置句柄的服务生命周期代理。
       *
       * DSH 0.3.0 的客户端服务按需激活：memento 的 apply 可能早于 ui-settings 的
       * configForms 激活。一次解析并缓存 UNAVAILABLE 会让设置卡片永久只读（0.3.0-rc.1
       * 抓图已记录该症状）。这里监听 Cordis 的 internal/service（provide 与移除都会发），
       * 在服务出现/替换/消失时切换底层 ConfigForm 并通知卡片重渲染；旧线 settingsScope
       * 同样处理。不把任一设置服务写进 inject，避免另一条宿主线的 fiber 永久 PENDING。
       * @param {any} ctx - 客户端上下文。
       * @returns {{getSnapshot: () => any, subscribe: (fn: () => void) => () => void, set: (field: string, value: unknown) => Promise<boolean>, dispose: () => void}} 代理句柄。
       */
      function createLiveSettingsScope(ctx) {
        /** @type {Set<() => void>} */
        const listeners = new Set()
        let disposed = false
        let current = resolveSettingsScope(ctx)
        /** @type {() => void} */
        let unsubscribeCurrent = subscribeScope(current)
        /** @type {Array<() => void>} */
        const offs = []
        const notify = () => {
          if (disposed) return
          for (const listener of [...listeners]) listener()
        }
        const rebind = () => {
          if (disposed) return
          const next = resolveSettingsScope(ctx)
          if (next === current) return
          unsubscribeCurrent()
          current = next
          unsubscribeCurrent = subscribeScope(current)
          notify()
        }
        if (typeof ctx.on === 'function') {
          const off = ctx.on('internal/service', (/** @type {string} */ name) => {
            if (name === 'configForms' || name === 'settingsScope') rebind()
          })
          if (typeof off === 'function') offs.push(off)
        }
        function subscribeScope(/** @type {any} */ scope) {
          if (scope === undefined || scope === null || typeof scope.subscribe !== 'function') return () => {}
          const off = scope.subscribe(/** @type {() => void} */ () => {
            if (!disposed) notify()
          })
          return typeof off === 'function' ? off : () => {}
        }
        return {
          getSnapshot: () => current.getSnapshot(),
          subscribe(/** @type {() => void} */ fn) {
            listeners.add(fn)
            return () => { listeners.delete(fn) }
          },
          set: (/** @type {string} */ field, /** @type {unknown} */ value) => current.set(field, value),
          dispose() {
            if (disposed) return
            disposed = true
            unsubscribeCurrent()
            for (const off of offs.splice(0)) off()
            listeners.clear()
          },
        }
      }

      /** 卡片文案（en 源文 / zh 译文；语言跟随 namespace value.language，保存后即时切换）。 */
      /** @type {Record<string, Record<string, string>>} */
      const CARD_STRINGS = {
        en: {
          title: 'dsh-memento memory',
          description: 'Approval-gated cross-session memory. Writes, snapshot wording and the floating panel follow these values.',
          sectionPermissions: 'Write approval policy',
          sectionPanel: 'Floating panel',
          sectionLanguage: 'Language',
          sectionBudgets: 'Character budgets (per track/layer)',
          sectionLimits: 'Query & command limits',
          sectionRecall: 'Recall defaults',
          sectionPanelPage: 'Panel page limits',
          sectionProposals: 'Auto-capture proposals',
          sectionStorage: 'Storage & audit retention',
          sectionAdvanced: 'Advanced (applied after DSH reload)',
          writePolicy: 'Global write policy',
          writePolicies: 'Per-track/scope policies',
          writePoliciesHint: 'One per line: track/scope=policy or source:name=policy. Unknown keys fail validation on save.',
          panelEnabled: 'Show the floating panel button',
          language: 'Language',
          budgetUserGlobal: 'user / user-global',
          budgetUserWorkspace: 'user / workspace',
          budgetAgentGlobal: 'agent / user-global',
          budgetAgentWorkspace: 'agent / workspace',
          maxEntriesPerQuery: 'query default limit',
          commandListLimit: '/memory list|query page limit',
          commandAuditLimit: '/memory audit page limit',
          recallHistoryLimit: 'history sessions per recall',
          recallSnippetCap: 'snippets per session',
          recallSnippetChars: 'snippet characters',
          recallWindowDays: 'history window (days)',
          recallHistoryScope: 'history scope',
          recallHistoryAgents: 'history agents',
          recallTaskAware: 'Task-aware recall (pre-step, excludes baseline)',
          recallTaskLimit: 'task recall entries',
          recallTaskMaxChars: 'task recall max characters',
          panelEntriesLimit: 'entries page limit',
          panelAuditLimit: 'audit page limit',
          proposalsEnabled: 'Generate proposals after compaction',
          proposalsMaxChars: 'proposal max characters',
          proposalsMaxPending: 'max pending proposals',
          proposalsSourceGoal: 'Goal completion proposals',
          proposalsSourceTeamTask: 'Team task completion proposals',
          proposalsSourceWorkflow: 'Workflow completion proposals',
          proposalsSourceFeedback: 'Human feedback proposals (privacy-sensitive)',
          sharedUserGlobals: 'Share user-global writes across presets',
          storageBackend: 'Storage backend (sqlite / single-document JSON)',
          dbPath: 'Memory database path',
          dbPathHint: 'Empty = default ($DSH_HOME/dsh-memento/memory.db). Saving reopens the store immediately.',
          snapshotOrder: 'Snapshot section order',
          snapshotDelivery: 'Snapshot delivery (system section / runtime context)',
          snapshotRefresh: 'Snapshot refresh (frozen / live)',
          snapshotContextOrder: 'Runtime context order',
          snapshotDeltaMaxChars: 'Delta snapshot max characters',
          auditRetentionDays: 'Audit retention (days, 0 = unlimited)',
          retrievalVector: 'Vector recall (when an embedding provider exists)',
          retrievalEmbeddingId: 'Embedding provider id',
          reloadHint: 'Applied after DSH reload',
          overridden: 'Overridden',
          reset: 'Reset',
          resetField: 'Reset field',
          save: 'Save',
          saving: 'Saving…',
          discard: 'Discard',
          unsaved: 'Unsaved changes',
          saveFailed: 'Save failed — drafts kept for correction.',
          readOnly: 'Read-only (settings service unavailable).',
          invalidNumber: 'Must be a whole number.',
          invalidPolicy: 'Must be ask, auto or off.',
        },
        zh: {
          title: 'dsh-memento 记忆',
          description: '带审批门的跨会话记忆。写入策略、快照文案与悬浮窗跟随这些值。',
          sectionPermissions: '写审批策略',
          sectionPanel: '悬浮窗',
          sectionLanguage: '语言',
          sectionBudgets: '字符预算（每轨道/层）',
          sectionLimits: '查询与命令上限',
          sectionRecall: '召回默认值',
          sectionPanelPage: '面板页上限',
          sectionProposals: '自动捕捉提案',
          sectionStorage: '存储与审计保留',
          sectionAdvanced: '高级（DSH 重载后生效）',
          writePolicy: '全局写策略',
          writePolicies: '按轨道/层粒度策略',
          writePoliciesHint: '每行一条：track/scope=策略 或 source:name=策略。保存时无法识别的键会被校验拒绝。',
          panelEnabled: '显示悬浮窗入口按钮',
          language: '语言',
          budgetUserGlobal: 'user / user-global',
          budgetUserWorkspace: 'user / workspace',
          budgetAgentGlobal: 'agent / user-global',
          budgetAgentWorkspace: 'agent / workspace',
          maxEntriesPerQuery: 'query 默认上限',
          commandListLimit: '/memory list|query 单页上限',
          commandAuditLimit: '/memory audit 单页上限',
          recallHistoryLimit: '每次召回扫描会话数',
          recallSnippetCap: '每会话片段数',
          recallSnippetChars: '片段字符数',
          recallWindowDays: '历史窗口（天）',
          recallHistoryScope: '历史范围',
          recallHistoryAgents: '历史 agent 过滤',
          recallTaskAware: '任务感知召回（pre-step，排除 baseline）',
          recallTaskLimit: '任务召回条目数',
          recallTaskMaxChars: '任务召回最大字符数',
          panelEntriesLimit: '条目单页上限',
          panelAuditLimit: '审计单页上限',
          proposalsEnabled: '压缩结束后生成提案',
          proposalsMaxChars: '提案最大字符数',
          proposalsMaxPending: '待审批提案上限',
          proposalsSourceGoal: '目标完成提案',
          proposalsSourceTeamTask: '团队任务完成提案',
          proposalsSourceWorkflow: '工作流结束提案',
          proposalsSourceFeedback: '人工反馈提案（隐私敏感）',
          sharedUserGlobals: 'user-global 写入跨 preset 共享',
          storageBackend: '存储后端（sqlite / 单文档 JSON）',
          dbPath: '记忆库路径',
          dbPathHint: '留空 = 默认（$DSH_HOME/dsh-memento/memory.db）。保存后立即重开记忆库。',
          snapshotOrder: '快照段注入顺序',
          snapshotDelivery: '快照投递面（system / context）',
          snapshotRefresh: '快照刷新策略（frozen / live）',
          snapshotContextOrder: 'runtime context 顺序',
          snapshotDeltaMaxChars: 'delta 快照最大字符数',
          auditRetentionDays: '审计保留天数（0 = 不限）',
          retrievalVector: '向量召回（存在 embedding provider 时）',
          retrievalEmbeddingId: 'Embedding provider id',
          reloadHint: 'DSH 重载后生效',
          overridden: '已覆盖',
          reset: '重置',
          resetField: '重置该字段',
          save: '保存',
          saving: '保存中…',
          discard: '放弃修改',
          unsaved: '有未保存修改',
          saveFailed: '保存失败——草稿已保留，可修正后重试。',
          readOnly: '只读（设置服务不可用）。',
          invalidNumber: '必须是整数。',
          invalidPolicy: '必须是 ask、auto 或 off。',
        },
      }

      /** 顶层字段名（保存按顶层聚合：scope.set(topField, 合并值)，不依赖点路径写入面）。 */
      const POLICIES = ['ask', 'auto', 'off']

      /**
       * 简版快照 store（useSyncExternalStore 形状：{getSnapshot, subscribe}+set）。
       * @param {Record<string, any>} initial - 顶层设置值。
       * @returns {{getSnapshot: () => Record<string, any>, subscribe: (fn: () => void) => () => void, set: (next: Record<string, any>) => void}} store。
       */
      function createSnapshotStore(initial) {
        let snapshot = initial
        /** @type {Set<() => void>} */
        const listeners = new Set()
        return {
          getSnapshot() { return snapshot },
          subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn) } },
          set(next) { snapshot = next; for (const fn of listeners) fn() },
        }
      }

      /**
       * 读点路径（'a.b' → obj?.a?.b）。
       * @param {any} obj - 起点对象。
       * @param {string} path - 点路径。
       * @returns {any} 路径值（缺失为 undefined）。
       */
      function pathValue(obj, path) {
        let cursor = obj
        for (const key of path.split('.')) {
          if (cursor === null || typeof cursor !== 'object') return undefined
          cursor = cursor[key]
        }
        return cursor
      }

      /**
       * 判定子字段是否被用户层覆盖（user 层子路径 hasOwn）。
       * @param {any} user - 设置用户层。
       * @param {string} path - 点路径。
       * @returns {boolean} 用户层是否显式写了该子字段。
       */
      function pathStored(user, path) {
        const keys = path.split('.')
        const last = keys.pop()
        let cursor = user
        for (const key of keys) {
          if (cursor === null || typeof cursor !== 'object') return false
          cursor = cursor[key]
        }
        return cursor !== null && typeof cursor === 'object' && Object.hasOwn(cursor, last)
      }

      /**
       * 深合并（草稿子树 → 当前顶层值；数组与标量直接替换）。
       * @param {any} base - 当前值。
       * @param {any} patch - 草稿子树。
       * @returns {any} 合并结果。
       */
      function deepMerge(base, patch) {
        if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch
        const out = { ...(base !== null && typeof base === 'object' && !Array.isArray(base) ? base : {}) }
        for (const [key, value] of Object.entries(patch)) out[key] = deepMerge(out[key], value)
        return out
      }

      /** 子字段规格：path + kind（number/text/bool/choice/policies）+ choice 候选 + key（文案键）。 */
      const FIELD_SPECS = [
        { path: 'writePolicy', kind: 'choice', choices: POLICIES, key: 'writePolicy' },
        { path: 'writePolicies', kind: 'policies', key: 'writePolicies' },
        { path: 'panel.enabled', kind: 'bool', key: 'panelEnabled' },
        { path: 'language', kind: 'choice', choices: ['en', 'zh'], key: 'language' },
        { path: 'budgets.user.userGlobal', kind: 'number', key: 'budgetUserGlobal' },
        { path: 'budgets.user.workspace', kind: 'number', key: 'budgetUserWorkspace' },
        { path: 'budgets.agent.userGlobal', kind: 'number', key: 'budgetAgentGlobal' },
        { path: 'budgets.agent.workspace', kind: 'number', key: 'budgetAgentWorkspace' },
        { path: 'maxEntriesPerQuery', kind: 'number', key: 'maxEntriesPerQuery' },
        { path: 'commandListLimit', kind: 'number', key: 'commandListLimit' },
        { path: 'commandAuditLimit', kind: 'number', key: 'commandAuditLimit' },
        { path: 'recall.historyLimitDefault', kind: 'number', key: 'recallHistoryLimit' },
        { path: 'recall.snippetCap', kind: 'number', key: 'recallSnippetCap' },
        { path: 'recall.snippetChars', kind: 'number', key: 'recallSnippetChars' },
        { path: 'recall.windowDays', kind: 'number', key: 'recallWindowDays' },
        { path: 'recall.historyScope', kind: 'choice', choices: ['workspace', 'global'], key: 'recallHistoryScope' },
        { path: 'recall.historyAgents', kind: 'choice', choices: ['all', 'current'], key: 'recallHistoryAgents' },
        { path: 'recall.taskAware', kind: 'bool', key: 'recallTaskAware' },
        { path: 'recall.taskRecallLimit', kind: 'number', key: 'recallTaskLimit' },
        { path: 'recall.taskRecallMaxChars', kind: 'number', key: 'recallTaskMaxChars' },
        { path: 'panelEntriesLimit', kind: 'number', key: 'panelEntriesLimit' },
        { path: 'panelAuditLimit', kind: 'number', key: 'panelAuditLimit' },
        { path: 'proposals.enabled', kind: 'bool', key: 'proposalsEnabled' },
        { path: 'proposals.maxChars', kind: 'number', key: 'proposalsMaxChars' },
        { path: 'proposals.maxPending', kind: 'number', key: 'proposalsMaxPending' },
        { path: 'proposals.sources.goal', kind: 'bool', key: 'proposalsSourceGoal' },
        { path: 'proposals.sources.teamTask', kind: 'bool', key: 'proposalsSourceTeamTask' },
        { path: 'proposals.sources.workflow', kind: 'bool', key: 'proposalsSourceWorkflow' },
        { path: 'proposals.sources.feedback', kind: 'bool', key: 'proposalsSourceFeedback' },
        { path: 'sharedUserGlobals', kind: 'bool', key: 'sharedUserGlobals' },
        { path: 'storageBackend', kind: 'choice', choices: ['sqlite', 'json'], key: 'storageBackend' },
        { path: 'dbPath', kind: 'text', key: 'dbPath' },
        { path: 'snapshotOrder', kind: 'number', key: 'snapshotOrder' },
        { path: 'snapshotDelivery', kind: 'choice', choices: ['system', 'context'], key: 'snapshotDelivery' },
        { path: 'snapshotRefresh', kind: 'choice', choices: ['frozen', 'live', 'delta'], key: 'snapshotRefresh' },
        { path: 'snapshotContextOrder', kind: 'number', key: 'snapshotContextOrder' },
        { path: 'snapshotDeltaMaxChars', kind: 'number', key: 'snapshotDeltaMaxChars' },
        { path: 'auditRetentionDays', kind: 'number', key: 'auditRetentionDays' },
        { path: 'retrieval.vector', kind: 'bool', key: 'retrievalVector' },
        { path: 'retrieval.embeddingId', kind: 'text', key: 'retrievalEmbeddingId' },
      ]
      const SPEC_BY_PATH = new Map(FIELD_SPECS.map((spec) => [spec.path, spec]))
      const RELOAD_PATHS = new Set(['snapshotOrder', 'snapshotDelivery', 'snapshotRefresh', 'snapshotContextOrder'])

      /**
       * 草稿文本 → 顶层字段写入计划；无法解析的草稿返回 undefined（阻塞保存）。
       * @param {{path: string, kind: string, key: string, choices?: string[]}} spec - 子字段规格。
       * @param {string} text - 控件里的草稿文本。
       * @param {any} currentValue - 当前快照值（text 类字段用于回退判定）。
       * @returns {{ok: true, value: any} | {ok: false}} 解析结果。
       */
      function parseDraftText(spec, text, currentValue) {
        if (spec.kind === 'bool') {
          if (text === 'true') return { ok: true, value: true }
          if (text === 'false') return { ok: true, value: false }
          return { ok: false }
        }
        if (spec.kind === 'choice') {
          return spec.choices.includes(text) ? { ok: true, value: text } : { ok: false }
        }
        if (spec.kind === 'number') {
          const trimmed = text.trim()
          const parsed = Number(trimmed)
          return trimmed !== '' && Number.isFinite(parsed) && Number.isInteger(parsed) ? { ok: true, value: parsed } : { ok: false }
        }
        if (spec.kind === 'policies') {
          /** @type {Record<string, string>} */
          const next = {}
          for (const rawLine of text.split('\n')) {
            const line = rawLine.trim()
            if (line === '') continue
            const eq = line.indexOf('=')
            if (eq <= 0) return { ok: false }
            const key = line.slice(0, eq).trim()
            const policy = line.slice(eq + 1).trim()
            if (key === '' || !POLICIES.includes(policy)) return { ok: false }
            next[key] = policy
          }
          return { ok: true, value: next }
        }
        // text：空串 = 恢复 base 语义由 clear 处理，这里空串写空字符串（dbPath 空 = 默认路径）。
        void currentValue
        return { ok: true, value: text }
      }

      /**
       * 子字段格式化（快照值 → 控件文本）。
       * @param {any} value - 快照值。
       * @returns {string} 控件文本。
       */
      function formatValue(value) {
        if (value === undefined || value === null) return ''
        if (typeof value === 'boolean') return value ? 'true' : 'false'
        return String(value)
      }

      /**
       * policies 顶层对象的控件文本（每行 key=policy）。
       * @param {any} value - policies 顶层对象。
       * @returns {string} 多行文本。
       */
      function formatPolicies(value) {
        if (value === null || typeof value !== 'object') return ''
        return Object.entries(value).map(([key, policy]) => `${key}=${policy}`).join('\n')
      }

      /**
       * 暂存表单（学宿主 CardForm：staged → save 才写；revision 栅防并发覆盖）。
       * 顶层聚合：同顶层字段的多个子字段草稿一次 scope.set(top, 合并值)。
       *
       * 两条宿主线的句柄形状在本类用到的那一面上一致（`getSnapshot` 返回
       * `{status, value, user, base, writable}`、`subscribe`、`set(field, value)`）：
       * 旧线是 settingsScope，0.1.7 线是 ConfigForm。`set` 走**路径寻址写入**
       * （顶层聚合值按顶层字段整体写），因此不会像整体替换那样静默删掉已存字段。
       */
      class CardForm {
        /**
         * @param {any} scope - 宿主设置句柄（settingsScope 或 ConfigForm）。
         * @param {(tops: Map<string, object>) => void} onLanded - 落盘成功回调（panel 显隐同步用）。
         */
        constructor(scope, onLanded) {
          this.scope = scope
          /** @type {((tops: Map<string, object>) => void) | undefined} 落盘成功回调（panel 显隐同步用）。 */
          this.onLanded = onLanded
          /** @type {Map<string, string>} */
          this.staged = new Map()
          this.saving = false
          this.failed = false
          this.listeners = new Set()
          scope.subscribe(() => this.publish())
        }

        /**
         * 绑定读取投影。
         * @param {() => Record<string, any>} project - 快照投影（每次读当前 scope）。
         * @returns {{getSnapshot: () => Record<string, any>, subscribe: (fn: () => void) => () => void, set: (next: Record<string, any>) => void}} store。
         */
        bind(project) {
          const store = createSnapshotStore(project())
          this.listeners.add(() => store.set(project()))
          return store
        }

        /**
         * 暂存一个子字段草稿。
         * @param {string} path - 子字段点路径。
         * @param {string} text - 控件文本。
         * @returns {void}
         */
        stage(path, text) {
          this.staged.set(path, text)
          this.failed = false
          this.publish()
        }

        discard() {
          if (this.staged.size === 0 && !this.failed) return
          this.staged.clear()
          this.failed = false
          this.publish()
        }

        async save() {
          if (this.saving || this.staged.size === 0) return
          const snapshot = this.scope.getSnapshot()
          if (snapshot.status !== 'ready' || !snapshot.writable) return
          /** @type {Map<string, object>} */
          const tops = new Map()
          let valid = true
          for (const [path, text] of this.staged) {
            const spec = SPEC_BY_PATH.get(path)
            const keys = path.split('.')
            const top = keys[0]
            const parsed = parseDraftText(spec, text, snapshot.value)
            if (!parsed.ok) { valid = false; continue }
            const base = tops.get(top) ?? (snapshot.value !== null && typeof snapshot.value === 'object' ? snapshot.value[top] : undefined)
            const merged = keys.length === 1
              ? parsed.value
              : deepMerge(base, (() => {
                  /** @type {Record<string, any>} */
                  const out = {}
                  /** @type {Record<string, any>} */
                  let cursor = out
                  for (let i = 1; i < keys.length - 1; i++) {
                    cursor[keys[i]] = {}
                    cursor = cursor[keys[i]]
                  }
                  cursor[keys[keys.length - 1]] = parsed.value
                  return out
                })())
            tops.set(top, merged)
          }
          if (!valid || this.staged.size === 0) { this.publish(); return }
          this.saving = true
          this.failed = false
          this.publish()
          let landed = true
          for (const [top, value] of tops) {
            try {
              await this.scope.set(top, value)
            } catch {
              landed = false
            }
          }
          if (landed && typeof this.onLanded === 'function') this.onLanded(tops)
          if (landed) this.staged.clear()
          this.saving = false
          this.failed = !landed
          this.publish()
        }

        /**
         * 单个子字段的控件状态（草稿或快照文本 / 是否被用户层覆盖 / 草稿是否非法）。
         * @param {string} path - 子字段点路径。
         * @returns {{text: string, overridden: boolean, invalid: boolean}} 控件状态。
         */
        fieldState(path) {
          const spec = SPEC_BY_PATH.get(path)
          const snapshot = this.scope.getSnapshot()
          const staged = this.staged.get(path)
          const effective = pathValue(snapshot.value, path)
          const overridden = pathStored(snapshot.user, path)
          if (staged === undefined) {
            const text = spec.kind === 'policies' ? formatPolicies(effective) : formatValue(effective)
            return { text, overridden, invalid: false }
          }
          const parsed = parseDraftText(spec, staged, snapshot.value)
          return { text: staged, overridden, invalid: !parsed.ok }
        }

        shell() {
          const snapshot = this.scope.getSnapshot()
          let invalid = false
          for (const [path, text] of this.staged) {
            if (!parseDraftText(SPEC_BY_PATH.get(path), text, snapshot.value).ok) invalid = true
          }
          // 界面语言跟随「所选」语言：草稿里的 language 合法即生效，保存与否不影响 UI 语言。
          const stagedLanguage = this.staged.get('language')
          const draftLanguage = stagedLanguage === 'en' || stagedLanguage === 'zh' ? stagedLanguage : undefined
          return {
            available: snapshot.status === 'ready',
            writable: snapshot.writable === true,
            dirty: this.staged.size > 0,
            invalid,
            saving: this.saving,
            failed: this.failed,
            language: draftLanguage ?? snapshot.value?.language,
          }
        }

        publish() {
          for (const listener of this.listeners) listener()
        }
      }

      /** 字段分组（卡片 UI 布局；reload 组标注重载生效）。 */
      const FIELD_GROUPS = [
        { key: 'sectionPermissions', paths: ['writePolicy', 'writePolicies', 'sharedUserGlobals'] },
        { key: 'sectionPanel', paths: ['panel.enabled'] },
        { key: 'sectionLanguage', paths: ['language'] },
        { key: 'sectionBudgets', paths: ['budgets.user.userGlobal', 'budgets.user.workspace', 'budgets.agent.userGlobal', 'budgets.agent.workspace'] },
        { key: 'sectionLimits', paths: ['maxEntriesPerQuery', 'commandListLimit', 'commandAuditLimit'] },
        { key: 'sectionRecall', paths: ['recall.historyLimitDefault', 'recall.snippetCap', 'recall.snippetChars', 'recall.windowDays', 'recall.historyScope', 'recall.historyAgents', 'recall.taskAware', 'recall.taskRecallLimit', 'recall.taskRecallMaxChars', 'retrieval.vector', 'retrieval.embeddingId'] },
        { key: 'sectionPanelPage', paths: ['panelEntriesLimit', 'panelAuditLimit'] },
        { key: 'sectionProposals', paths: ['proposals.enabled', 'proposals.maxChars', 'proposals.maxPending', 'proposals.sources.goal', 'proposals.sources.teamTask', 'proposals.sources.workflow', 'proposals.sources.feedback'] },
        { key: 'sectionStorage', paths: ['storageBackend', 'dbPath', 'auditRetentionDays'] },
        { key: 'sectionAdvanced', paths: ['snapshotOrder', 'snapshotDelivery', 'snapshotRefresh', 'snapshotContextOrder', 'snapshotDeltaMaxChars'] },
      ]

      let styleInstalled = false
      const CARD_CSS = `
.memsec { max-width: 720px; color: inherit; font-size: 13px; }
.memsec-title { margin: 0 0 4px; font-size: 16px; font-weight: 600; }
.memsec-desc { margin: 0 0 8px; font-size: 13px; color: var(--dsw-alias-label-secondary, #8a93a6); }
.memsec-note { margin: 0 0 8px; font-size: 12px; color: var(--dsw-alias-label-tertiary, #98a2b3); }
.memsec-group { margin: 20px 0 0; padding-bottom: 4px; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary, #6f87ad); }
.memcard-field { display: flex; flex-direction: column; padding: 8px 0; border-top: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.22)); }
.memcard-row { display: flex; flex: 1; flex-wrap: wrap; min-width: 0; align-items: center; gap: 8px; }
.memcard-label { flex: 1 1 auto; min-width: 0; font-size: 13px; }
.memcard-input { border: 1px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.35)); background: var(--dsw-alias-bg-layer-1, transparent); color: var(--dsw-alias-label-primary, inherit); border-radius: 6px; padding: 4px 8px; font: inherit; min-width: 0; width: 240px; }
.memcard-input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary, #e5534b); }
.memcard-textarea { flex-basis: 100%; width: 100%; min-height: 64px; font: 12px/1.5 ui-monospace, monospace; resize: vertical; }
.memcard-hint, .memcard-invalid { margin: 2px 0 0; font-size: 12px; }
.memcard-hint { color: var(--dsw-alias-label-tertiary, #98a2b3); }
.memcard-invalid { color: var(--dsw-alias-state-error-primary, #e5534b); }
.memcard-override { font-size: 11px; color: var(--dsw-alias-label-secondary, #98a2b3); white-space: nowrap; }
.memcard-badge { white-space: nowrap; background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.15)); color: var(--dsw-alias-label-secondary, #98a2b3); border-radius: 999px; padding: 1px 8px; font-size: 11px; }
.memcard-reset { font: inherit; font-size: 12px; color: var(--dsw-alias-label-secondary, #98a2b3); cursor: pointer; background: 0 0; border: none; padding: 0; white-space: nowrap; }
.memsec-footer { display: flex; gap: 8px; align-items: center; margin: 0 0 6px; }
.memsec-spacer { flex: 1; }
.memsec-dirty { font-size: 12px; color: var(--dsw-alias-label-secondary, #98a2b3); }
.memsec-failed { font-size: 12px; color: var(--dsw-alias-state-error-primary, #e5534b); }
.memsec-btn { font: inherit; font-size: 13px; border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.35)); background: transparent; color: inherit; border-radius: 6px; padding: 4px 14px; cursor: pointer; }
.memsec-btn:disabled { opacity: 0.5; cursor: default; }
`

      /**
       * 单字段控件行（label + input/checkbox/select + override 徽标 + reset + hint/invalid）。
       * @param {{t: (key: string) => string, spec: {path: string, kind: string, key: string, choices?: string[]}, state: {text: string, invalid: boolean, overridden: boolean}, disabled: boolean, onEdit: (text: string) => void, onReset: () => void}} props - 组件属性。
       * @returns {unknown} react 元素。
       */
      function FieldRow(props) {
        const { t, spec, state, disabled, onEdit, onReset } = props
        const label = t(spec.key ?? spec.path)
        const reloadBadge = RELOAD_PATHS.has(spec.path) ? jsx('span', { className: 'memcard-badge', title: t('reloadHint') }, '⟳') : null
        const invalid = spec.kind === 'choice' ? t('invalidPolicy') : t('invalidNumber')
        const control = spec.kind === 'bool'
          ? jsx('input', {
              type: 'checkbox', disabled,
              checked: state.text === 'true',
              onChange: (/** @type {{target: {checked: boolean}}} */ event) => onEdit(event.target.checked ? 'true' : 'false'),
            })
          : spec.kind === 'choice'
            ? jsx('select', {
                className: 'memcard-input', disabled, value: state.text,
                onChange: (/** @type {{target: {value: string}}} */ event) => onEdit(event.target.value),
              }, spec.choices.map((choice) => jsx('option', { key: choice, value: choice }, choice)))
            : spec.kind === 'policies'
              ? jsx('textarea', {
                  className: 'memcard-input memcard-textarea', disabled,
                  value: state.text, 'aria-invalid': state.invalid,
                  onChange: (/** @type {{target: {value: string}}} */ event) => onEdit(event.target.value),
                })
              : jsx('input', {
                  type: spec.kind === 'number' ? 'text' : 'text',
                  inputMode: spec.kind === 'number' ? 'numeric' : undefined,
                  className: 'memcard-input', disabled,
                  value: state.text, 'aria-invalid': state.invalid,
                  onChange: (/** @type {{target: {value: string}}} */ event) => onEdit(event.target.value),
                })
        return jsx('div', { className: 'memcard-field' },
          jsx('div', { className: 'memcard-row' },
            jsx('label', { className: 'memcard-label' }, label, state.overridden ? jsx('span', { className: 'memcard-override' }, ` · ${t('overridden')}`) : null, reloadBadge),
            state.overridden ? jsx('button', { type: 'button', className: 'memcard-reset', disabled, title: t('resetField'), onClick: onReset }, t('reset')) : null,
            control,
          ),
          spec.path === 'writePolicies' ? jsx('p', { className: 'memcard-hint' }, t('writePoliciesHint'))
            : spec.path === 'dbPath' ? jsx('p', { className: 'memcard-hint' }, t('dbPathHint'))
              : null,
          state.invalid ? jsx('p', { className: 'memcard-invalid' }, invalid) : null,
        )
      }

      /**
       * 设置页组件（settings.section 渲染入口；hooks share: mementoCard → useMementoCard）。
       * @param {{useMementoCard: (select: (snapshot: any) => any) => any, discard: () => void, save: () => void, edit: (path: string, text: string) => void, base: any}} props - 宿主注入的组件属性。
       * @returns {unknown} react 元素。
       */
      function MementoSection(props) {
        const state = props.useMementoCard((snapshot) => snapshot)
        const language = state.language === 'zh' ? 'zh' : 'en'
        /** 文案取值（缺键回退键名）；语言取「所选」语言。 */
        /** @type {(key: string) => string} */
        const t = (key) => CARD_STRINGS[language][key] ?? key
        const blocked = !state.dirty || state.saving || state.invalid
        return jsx('div', { className: 'memsec' },
          jsx('h2', { className: 'memsec-title' }, t('title')),
          jsx('p', { className: 'memsec-desc' }, t('description')),
          !state.available || !state.writable ? jsx('p', { className: 'memsec-note' }, t('readOnly')) : null,
          jsx('div', { className: 'memsec-footer' },
            state.dirty ? jsx('span', { className: 'memsec-dirty' }, t('unsaved')) : null,
            state.failed ? jsx('span', { className: 'memsec-failed' }, t('saveFailed')) : null,
            jsx('span', { className: 'memsec-spacer' }),
            jsx('button', { type: 'button', className: 'memsec-btn', disabled: !state.dirty || state.saving, onClick: props.discard }, t('discard')),
            jsx('button', { type: 'button', className: 'memsec-btn', disabled: blocked, onClick: props.save }, state.saving ? t('saving') : t('save')),
          ),
          state.available
            ? FIELD_GROUPS.map((group) => jsx('div', { key: group.key },
                jsx('div', { className: 'memsec-group' }, t(group.key)),
                group.paths.map((path) => {
                  const spec = SPEC_BY_PATH.get(path)
                  return jsx(FieldRow, {
                    key: path, t, spec, disabled: !state.writable,
                    state: state.fields[path],
                    onEdit: (/** @type {string} */ text) => props.edit(path, text),
                    onReset: () => {
                      const baseValue = pathValue(props.base, path)
                      props.edit(path, spec.kind === 'policies' ? formatPolicies(baseValue) : formatValue(baseValue))
                    },
                  })
                }),
              ))
            : null,
        )
      }

      /** 控制器：设置句柄 → 暂存表单 → 设置页快照。保存落盘后同步本页悬浮按钮显隐。 */
      class MementoCardController {
        /** @param {any} scope - 宿主设置句柄（0.1.7 线 = ConfigForm(entryId)；旧线 = settingsScope）。 */
        constructor(scope) {
          this.scope = scope
          this.form = new CardForm(scope, (tops) => {
            const panel = tops instanceof Map ? tops.get('panel') : undefined
            if (panel !== null && typeof panel === 'object' && 'enabled' in panel) {
              setPanelButtonVisible(panel.enabled === true)
            }
          })
          this.store = this.form.bind(() => this.projection())
        }

        projection() {
          /** @type {Record<string, {text: string, overridden: boolean, invalid: boolean}>} */
          const fields = {}
          for (const spec of FIELD_SPECS) fields[spec.path] = this.form.fieldState(spec.path)
          return { ...this.form.shell(), fields, base: this.scope.getSnapshot().base }
        }

        inject() {
          return {
            hooks: { mementoCard: this.store },
            /** @param {string} path - 子字段点路径。 @param {string} text - 草稿文本。 @returns {void} */
            edit: (path, text) => this.form.stage(path, text),
            discard: () => this.form.discard(),
            save: () => { void this.form.save() },
          }
        }
      }

      /**
       * 客户端插件挂载：面板 + 设置页一级项。
       *
       * 设置页**恒注册**（不按 namespace 是否在场门控）：在线为可编辑卡片，离线为只读
       * 卡片——与旧线 namespace 未注册时的形态一致，卡片不会整块消失。
       * @param {any} ctx - 宿主客户端上下文（slots + configForms 或 settingsScope）。
       * @returns {void}
       */
      function apply(ctx) {
        if (!styleInstalled && typeof document !== 'undefined') {
          styleInstalled = true
          const tag = document.createElement('style')
          tag.dataset.plugin = 'dsh-memento'
          tag.textContent = CARD_CSS
          document.head.appendChild(tag)
        }
        const settingsScope = createLiveSettingsScope(ctx)
        const controller = new MementoCardController(settingsScope)
        ctx.effect(() => () => settingsScope.dispose(), 'dsh-memento: settings scope')
        ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'dsh-memento',
          order: 16,
          label: 'dsh-memento',
          inject: () => controller.inject(),
        }, MementoSection)), 'dsh-memento: settings section')
        ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'dsh-memento.panel',
        }, MementoOverlay)), 'dsh-memento: overlay slot')
      }

      return {
        name: 'memento-client',
        // 只要 slots：设置句柄两条线各只有一个在场，写进 inject 会让对面宿主的 fiber
        // 永久 PENDING（面板也挂不上）。解析走 resolveSettingsScope 的可选读取。
        inject: ['slots'],
        apply,
      }
    },
  })
})()
