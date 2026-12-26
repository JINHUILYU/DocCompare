/**
 * Word-Style Contextual Locate Search & Results Navigation Pane
 * Supports all 3 comparison modes (Table, Structured Document, Text/Code Lines)
 * and both layouts (Split side-by-side & Unified inline).
 */
(function (global) {
  'use strict';

  const MAX_RENDERED_CARDS = 500;
  const SNIPPET_BEFORE_CHARS = 34;
  const SNIPPET_AFTER_CHARS = 46;

  const DIFF_BADGE_LABELS = {
    modified: '修改',
    added: '新增',
    removed: '删除',
    equal: '相同',
  };

  const EMPTY_PROMPT_TEXT =
    '在上方搜索框输入关键词，即可像 Word 一样列出所有匹配上下文并一键定位';
  const DEFAULT_SUBBAR_TEXT = '点击任一结果即可跳转到原文并查看完整上下文';
  const LOCATE_SUBBAR_TEXT = '定位模式：点击结果或按 Enter / ▲▼ 在完整上下文中跳转';

  let callbacks = {
    onRequestLocateMode: null,
    onJumpToSheet: null,
    onPaneVisibilityChange: null,
  };

  let initialized = false;
  let hits = []; // [{ markEl, rowEl, pairIdx, locationLabel, diffStatus, snippetHtml }]
  let activeHitIdx = -1;
  let cachedRatios = [];
  let ratioMeasureRaf = 0;

  let currentQuery = '';
  let currentSearchMode = 'locate';
  let currentRenderRoot = null;

  let userDismissedPane = false;
  let manuallyPinnedWhenEmpty = false;

  function getDom() {
    return {
      countLabel: document.getElementById('searchCountLabel'),
      prevBtn: document.getElementById('prevSearchBtn'),
      nextBtn: document.getElementById('nextSearchBtn'),
      paneToggleBtn: document.getElementById('searchPaneToggleBtn'),
      sidebar: document.getElementById('searchNavSidebar'),
      summary: document.getElementById('searchNavSummary'),
      closeBtn: document.getElementById('closeSearchNavBtn'),
      subbar: document.getElementById('searchNavSubbar'),
      list: document.getElementById('searchNavList'),
    };
  }

  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isPaneOpen() {
    const { sidebar } = getDom();
    return Boolean(sidebar && !sidebar.classList.contains('hidden'));
  }

  function applyPaneVisibility(open, notifyCallback) {
    const { sidebar, paneToggleBtn } = getDom();
    if (!sidebar) return;
    const wasOpen = !sidebar.classList.contains('hidden');
    const nextOpen = Boolean(open);
    sidebar.classList.toggle('hidden', !nextOpen);
    if (paneToggleBtn) {
      paneToggleBtn.classList.toggle('active', nextOpen);
    }
    if (notifyCallback !== false && wasOpen !== nextOpen && typeof callbacks.onPaneVisibilityChange === 'function') {
      callbacks.onPaneVisibilityChange(nextOpen);
    }
  }

  function renderEmptyPromptInPane() {
    const { summary, subbar, list } = getDom();
    if (summary) summary.textContent = '0 处匹配';
    if (subbar) subbar.textContent = DEFAULT_SUBBAR_TEXT;
    if (list) {
      list.innerHTML = `<div class="search-nav-empty">${escapeHtml(EMPTY_PROMPT_TEXT)}</div>`;
    }
  }

  function setPaneOpen(open) {
    const targetOpen = Boolean(open);
    if (targetOpen) {
      if (!currentQuery) {
        manuallyPinnedWhenEmpty = true;
        renderEmptyPromptInPane();
      } else {
        userDismissedPane = false;
      }
      applyPaneVisibility(true, true);
      if (currentQuery && activeHitIdx >= 0) {
        scrollActiveCardIntoView();
      }
    } else {
      manuallyPinnedWhenEmpty = false;
      if (currentQuery) {
        userDismissedPane = true;
      }
      applyPaneVisibility(false, true);
    }
  }

  function togglePane() {
    setPaneOpen(!isPaneOpen());
    return isPaneOpen();
  }

  function clearActiveDomHighlights(root) {
    const scope = root || currentRenderRoot || document;
    scope.querySelectorAll('mark.kw-hit-active').forEach((el) => {
      el.classList.remove('kw-hit-active');
    });
    scope.querySelectorAll('.search-context-row-active').forEach((el) => {
      el.classList.remove('search-context-row-active');
    });
  }

  function pushMinimapMarkers(ratios, activeIndex) {
    if (global.DiffMinimap && typeof global.DiffMinimap.setSearchMarkers === 'function') {
      global.DiffMinimap.setSearchMarkers(ratios, activeIndex);
    }
  }

  // =========================================================
  // Reading-Order Hit Collection (Row-Interleaved for Split Tables)
  // =========================================================
  function collectInterleavedSplitTableMarks(leftRoot, rightRoot) {
    const leftBuckets = new Map();
    const rightBuckets = new Map();
    const keyOrder = [];
    const keySeen = new Set();

    function addKey(k) {
      if (!keySeen.has(k)) {
        keySeen.add(k);
        keyOrder.push(k);
      }
    }

    function seedRowOrder(root) {
      if (!root) return;
      if (root.querySelector('thead')) addKey('__thead__');
      const trs = root.querySelectorAll('tbody > tr');
      for (let i = 0; i < trs.length; i++) {
        const pIdx = trs[i].getAttribute('data-pair-idx');
        addKey(pIdx != null ? `pair:${pIdx}` : `row:${i}`);
      }
    }

    seedRowOrder(leftRoot);
    seedRowOrder(rightRoot);

    function bucketMarks(root, map) {
      if (!root) return;
      const marks = root.querySelectorAll('mark.kw-hit');
      for (let i = 0; i < marks.length; i++) {
        const m = marks[i];
        let key = '__other__';
        if (m.closest('thead')) {
          key = '__thead__';
        } else {
          const tr = m.closest('tbody > tr, tr');
          if (tr) {
            const pIdx = tr.getAttribute('data-pair-idx');
            key = pIdx != null ? `pair:${pIdx}` : `row:${tr.sectionRowIndex}`;
          }
        }
        addKey(key);
        let list = map.get(key);
        if (!list) {
          list = [];
          map.set(key, list);
        }
        list.push(m);
      }
    }

    bucketMarks(leftRoot, leftBuckets);
    bucketMarks(rightRoot, rightBuckets);

    const ordered = [];
    for (let i = 0; i < keyOrder.length; i++) {
      const k = keyOrder[i];
      const lList = leftBuckets.get(k);
      if (lList) {
        for (let j = 0; j < lList.length; j++) ordered.push(lList[j]);
      }
      const rList = rightBuckets.get(k);
      if (rList) {
        for (let j = 0; j < rList.length; j++) ordered.push(rList[j]);
      }
    }
    return ordered;
  }

  function collectMarksInReadingOrder(renderRoot, comparisonMode) {
    if (!renderRoot) return [];

    // 1. Split Table mode: interleave left & right panes row-by-row via data-pair-idx
    const splitLeft = renderRoot.querySelector('#splitLeftPane');
    const splitRight = renderRoot.querySelector('#splitRightPane');
    if (splitLeft && splitRight) {
      return collectInterleavedSplitTableMarks(splitLeft, splitRight);
    }

    // 2. Document mode with side-by-side embedded tables inside .doc-row-split
    if (comparisonMode === 'document') {
      const hasEmbeddedSplitTbl = renderRoot.querySelector(
        '.doc-row-split table[data-pane="left"]'
      );
      if (hasEmbeddedSplitTbl) {
        const items = renderRoot.querySelectorAll('.doc-container > [data-item-index]');
        if (items.length > 0) {
          const ordered = [];
          for (let i = 0; i < items.length; i++) {
            const itemEl = items[i];
            const leftTbl = itemEl.querySelector('table[data-pane="left"]');
            const rightTbl = itemEl.querySelector('table[data-pane="right"]');
            if (leftTbl && rightTbl) {
              const tblMarks = collectInterleavedSplitTableMarks(leftTbl, rightTbl);
              for (let j = 0; j < tblMarks.length; j++) ordered.push(tblMarks[j]);
            } else {
              const itemMarks = itemEl.querySelectorAll('mark.kw-hit');
              for (let j = 0; j < itemMarks.length; j++) ordered.push(itemMarks[j]);
            }
          }
          return ordered;
        }
      }
    }

    // 3. Unified table, unified document, or line-by-line code/text diff table
    return Array.from(renderRoot.querySelectorAll('mark.kw-hit'));
  }

  // =========================================================
  // Hit Metadata: Location Labels, Diff Status & Context Snippets
  // =========================================================
  function extractCleanThTitle(th) {
    if (!th) return '';
    if (th.classList.contains('rownum-col') || th.classList.contains('col-rownum')) {
      return '行号';
    }
    const titleEl = th.querySelector('.col-title');
    if (titleEl && titleEl.textContent) {
      const clean = titleEl.textContent.replace(/\s+/g, ' ').trim();
      if (clean) return clean;
    }
    return (th.textContent || '')
      .replace(/✕/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function escapeAttrSelector(val) {
    const s = String(val);
    if (typeof global.CSS !== 'undefined' && typeof global.CSS.escape === 'function') {
      return global.CSS.escape(s);
    }
    return s.replace(/["\\]/g, '\\$&');
  }

  function extractTableHitLocation(markEl, tr, layout, isEmbedded) {
    const prefix = isEmbedded ? '表格' : '';
    let rowPart = `${prefix}行`;

    if (tr && tr.closest('thead')) {
      rowPart = `${prefix}表头`;
    } else if (tr) {
      const rnCell = tr.querySelector('.rownum-col, .col-rownum');
      let rn = rnCell ? rnCell.textContent.trim() : '';
      if (!rn && layout === 'split') {
        const pairIdx = tr.getAttribute('data-pair-idx');
        const scope = tr.closest('.table-split-container, .doc-row-split');
        if (pairIdx != null && scope) {
          const siblings = scope.querySelectorAll(
            `tr[data-pair-idx="${escapeAttrSelector(pairIdx)}"]`
          );
          for (let i = 0; i < siblings.length; i++) {
            const sibRn = siblings[i].querySelector('.rownum-col, .col-rownum');
            if (sibRn && sibRn.textContent.trim()) {
              rn = sibRn.textContent.trim();
              break;
            }
          }
        }
      }
      rowPart = rn ? `${prefix}第 ${rn} 行` : `${prefix}行`;
    }

    let colTitle = '';
    const cell = markEl.closest('td, th');
    const table = markEl.closest('table');
    if (cell && table && Number.isInteger(cell.cellIndex) && cell.cellIndex >= 0) {
      const headRow = table.querySelector('thead tr');
      if (headRow && headRow.cells && headRow.cells[cell.cellIndex]) {
        colTitle = extractCleanThTitle(headRow.cells[cell.cellIndex]);
      }
    }

    let sideSuffix = '';
    if (layout === 'split') {
      if (markEl.closest('#splitLeftPane, table[data-pane="left"]')) {
        sideSuffix = ' (左)';
      } else if (markEl.closest('#splitRightPane, table[data-pane="right"]')) {
        sideSuffix = ' (右)';
      }
    }

    return colTitle ? `${rowPart} · ${colTitle}${sideSuffix}` : `${rowPart}${sideSuffix}`;
  }

  function buildDocumentHeadingLookup(renderRoot, currentResult) {
    // Map data-item-index (string) -> { precedingHeading: string, selfHeading: string, level: number }
    const map = new Map();
    let lastHeading = '';

    function shortenHeading(raw) {
      const clean = String(raw || '')
        .replace(/^#{1,6}\s+/, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!clean) return '';
      return clean.length > 22 ? clean.slice(0, 22) + '…' : clean;
    }

    if (currentResult && Array.isArray(currentResult.items)) {
      for (let i = 0; i < currentResult.items.length; i++) {
        const it = currentResult.items[i];
        const key = String(it.index);
        if (it.blockType === 'heading') {
          const hText = shortenHeading(it.textB || it.textA);
          if (hText) lastHeading = hText;
          map.set(key, {
            precedingHeading: lastHeading || '文档内容',
            selfHeading: hText,
            level: it.level || 1,
          });
        } else {
          map.set(key, {
            precedingHeading: lastHeading || '文档内容',
            selfHeading: '',
            level: 0,
          });
        }
      }
      return map;
    }

    // Fallback DOM pass if currentResult.items is unavailable
    if (renderRoot) {
      const nodes = renderRoot.querySelectorAll('.doc-container > [data-item-index]');
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        const key = node.getAttribute('data-item-index');
        const hEl = node.querySelector('[class*="doc-heading-"], h1, h2, h3, h4, h5, h6');
        if (hEl) {
          const hText = shortenHeading(hEl.textContent);
          if (hText) lastHeading = hText;
          const m = (hEl.className || '').match(/doc-heading-(\d)/);
          map.set(key, {
            precedingHeading: lastHeading || '文档内容',
            selfHeading: hText,
            level: m ? parseInt(m[1], 10) : 1,
          });
        } else {
          map.set(key, {
            precedingHeading: lastHeading || '文档内容',
            selfHeading: '',
            level: 0,
          });
        }
      }
    }
    return map;
  }

  function extractDocumentHitLocation(markEl, layout, headingLookup) {
    const itemNode = markEl.closest('[data-item-index]');
    const itemKey = itemNode ? itemNode.getAttribute('data-item-index') : null;
    const hInfo = (itemKey != null && headingLookup.get(itemKey)) || {
      precedingHeading: '文档内容',
      selfHeading: '',
      level: 0,
    };

    let sideSuffix = '';
    if (layout === 'split') {
      if (markEl.closest('table[data-pane="left"]')) {
        sideSuffix = ' (左)';
      } else if (markEl.closest('table[data-pane="right"]')) {
        sideSuffix = ' (右)';
      } else {
        const splitRow = markEl.closest('.doc-row-split, .doc-row');
        const card = markEl.closest('.doc-block-card, .doc-cell');
        if (splitRow && card && splitRow.children.length >= 2) {
          if (splitRow.children[0].contains(card)) sideSuffix = ' (左)';
          else if (splitRow.children[1].contains(card)) sideSuffix = ' (右)';
        }
      }
    }

    const embeddedTr = markEl.closest('table.diff-grid tr, .embedded-table-wrap tr');
    if (embeddedTr) {
      const tblLoc = extractTableHitLocation(markEl, embeddedTr, layout, true);
      return `${hInfo.precedingHeading} · ${tblLoc}`;
    }

    if (hInfo.selfHeading) {
      return `标题 H${hInfo.level || 1} · ${hInfo.selfHeading}${sideSuffix}`;
    }
    if (markEl.closest('.doc-list-item')) {
      return `${hInfo.precedingHeading} · 列表项${sideSuffix}`;
    }
    if (markEl.closest('.doc-code-block')) {
      return `${hInfo.precedingHeading} · 代码块${sideSuffix}`;
    }
    return `${hInfo.precedingHeading} · 段落${sideSuffix}`;
  }

  function extractTextHitLocation(markEl, tr, layout) {
    if (!tr) return '文本内容';
    const lnCells = tr.querySelectorAll('.ln');
    const la = lnCells[0] ? lnCells[0].textContent.trim() : '';
    const lb = lnCells[1] ? lnCells[1].textContent.trim() : '';

    if (layout === 'split') {
      if (markEl.closest('.code-left')) {
        return la ? `第 ${la} 行 (左)` : lb ? `右 ${lb} 行 (左)` : '文本行 (左)';
      }
      if (markEl.closest('.code-right')) {
        return lb ? `第 ${lb} 行 (右)` : la ? `左 ${la} 行 (右)` : '文本行 (右)';
      }
    }

    if (la && lb) {
      return la === lb ? `第 ${lb} 行` : `左 ${la} / 右 ${lb} 行`;
    }
    if (lb) return `第 ${lb} 行`;
    if (la) return `第 ${la} 行`;
    return '文本行';
  }

  function detectStatusFromElement(el) {
    if (!el || !el.classList) return null;
    const cl = el.classList;
    if (
      cl.contains('cell-modified') ||
      cl.contains('row-modified') ||
      cl.contains('doc-modified') ||
      cl.contains('status-modified') ||
      cl.contains('line-modified')
    ) {
      return 'modified';
    }
    if (
      cl.contains('cell-added') ||
      cl.contains('row-added') ||
      cl.contains('doc-added') ||
      cl.contains('status-added') ||
      cl.contains('line-added')
    ) {
      return 'added';
    }
    if (
      cl.contains('cell-removed') ||
      cl.contains('row-removed') ||
      cl.contains('doc-removed') ||
      cl.contains('status-removed') ||
      cl.contains('line-removed')
    ) {
      return 'removed';
    }
    return null;
  }

  function inferDiffStatus(markEl, renderRoot) {
    const tr = markEl.closest('tr');
    if (tr) {
      const cell = markEl.closest('td, th');
      const cellStatus = detectStatusFromElement(cell);
      if (cellStatus) return cellStatus;
      const rowStatus = detectStatusFromElement(tr);
      return rowStatus || 'equal';
    }

    let cur = markEl.parentElement;
    while (cur && cur !== renderRoot && cur !== document.body) {
      const st = detectStatusFromElement(cur);
      if (st) return st;
      cur = cur.parentElement;
    }
    return 'equal';
  }

  function getContainerTextRecord(container, cacheMap) {
    let rec = cacheMap.get(container);
    if (rec) return rec;

    let fullText = '';
    const offsets = new Map();
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null);
    let node = walker.nextNode();

    while (node) {
      const parent = node.parentElement;
      if (!parent || !parent.closest('.col-hide-btn')) {
        const val = node.nodeValue || '';
        if (val.length > 0) {
          const hitMark = parent ? parent.closest('mark.kw-hit') : null;
          const start = fullText.length;
          fullText += val;
          const end = fullText.length;
          if (hitMark && container.contains(hitMark)) {
            const existing = offsets.get(hitMark);
            if (existing) {
              existing.end = end;
            } else {
              offsets.set(hitMark, { start, end });
            }
          }
        }
      }
      node = walker.nextNode();
    }

    rec = { fullText, offsets };
    cacheMap.set(container, rec);
    return rec;
  }

  function collapseSnippetWhitespace(str) {
    if (!str) return '';
    return str
      .replace(/\r\n|\r/g, '\n')
      .replace(/[ \t]*\n+[ \t]*/g, ' ↵ ')
      .replace(/[ \t]{2,}/g, ' ');
  }

  function buildSnippetHtml(markEl, cacheMap) {
    const container =
      markEl.closest(
        '.cell-body, .col-title, .doc-block-text, .doc-cell, .code-cell, td, th, .doc-block-card'
      ) || markEl.parentElement;

    if (!container) {
      return `<mark>${escapeHtml(markEl.textContent || '')}</mark>`;
    }

    const { fullText, offsets } = getContainerTextRecord(container, cacheMap);
    const range = offsets.get(markEl);
    if (!range) {
      return `<mark>${escapeHtml(markEl.textContent || '')}</mark>`;
    }

    let before = collapseSnippetWhitespace(fullText.slice(0, range.start)).replace(/^\s+/, '');
    const matchText =
      collapseSnippetWhitespace(fullText.slice(range.start, range.end)) ||
      markEl.textContent ||
      '';
    let after = collapseSnippetWhitespace(fullText.slice(range.end)).replace(/\s+$/, '');

    if (before.length > SNIPPET_BEFORE_CHARS) {
      before = '…' + before.slice(before.length - SNIPPET_BEFORE_CHARS).replace(/^\s+/, '');
    }
    if (after.length > SNIPPET_AFTER_CHARS) {
      after = after.slice(0, SNIPPET_AFTER_CHARS).replace(/\s+$/, '') + '…';
    }

    return `${escapeHtml(before)}<mark>${escapeHtml(matchText)}</mark>${escapeHtml(after)}`;
  }

  function resolveRowElement(markEl) {
    const tr = markEl.closest('tr');
    if (tr) return tr;
    return (
      markEl.closest('.doc-row') ||
      markEl.closest('.doc-row-split') ||
      markEl.closest('.doc-block-card')
    );
  }

  // =========================================================
  // Multi-Sheet Excel Background Match Counting
  // =========================================================
  function countSubstrings(text, qLower) {
    if (!text || !qLower) return 0;
    const s = String(text).toLowerCase();
    const step = qLower.length;
    if (step === 0) return 0;
    let count = 0;
    let pos = 0;
    while (pos <= s.length - step) {
      const idx = s.indexOf(qLower, pos);
      if (idx === -1) break;
      count++;
      pos = idx + step;
    }
    return count;
  }

  function countRowsOccurrences(rows, qLower) {
    if (!Array.isArray(rows) || !qLower) return 0;
    let total = 0;
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      if (!Array.isArray(row)) continue;
      for (let c = 0; c < row.length; c++) {
        const cell = row[c];
        if (cell != null && cell !== '') {
          total += countSubstrings(cell, qLower);
        }
      }
    }
    return total;
  }

  function scanOtherSheets(pairedSheets, activeSheetIndex, query) {
    if (!Array.isArray(pairedSheets) || pairedSheets.length <= 1 || !query) {
      return [];
    }
    const qLower = query.toLowerCase();
    const results = [];
    for (let idx = 0; idx < pairedSheets.length; idx++) {
      if (idx === activeSheetIndex) continue;
      const sh = pairedSheets[idx];
      if (!sh) continue;
      const countA = countRowsOccurrences(sh.rowsA, qLower);
      const countB = countRowsOccurrences(sh.rowsB, qLower);
      if (countA + countB > 0) {
        let countLabel = '';
        if (countA > 0 && countB > 0) {
          countLabel = `左 ${countA} / 右 ${countB} 处`;
        } else if (countB > 0) {
          countLabel = `新表 ${countB} 处`;
        } else {
          countLabel = `旧表 ${countA} 处`;
        }
        results.push({
          sheetIndex: idx,
          name: sh.name || `Sheet ${idx + 1}`,
          countA,
          countB,
          total: countA + countB,
          countLabel,
        });
      }
    }
    return results;
  }

  // =========================================================
  // Minimap Normalized Vertical Hit Ratios [0..1]
  // =========================================================
  function findPrimaryScroller(renderRoot) {
    if (!renderRoot) return null;
    const splitLeft = renderRoot.querySelector('#splitLeftPane');
    if (splitLeft) return splitLeft;
    const unified = renderRoot.querySelector('#unifiedScrollContainer');
    if (unified) return unified;
    const docScroll = renderRoot.querySelector('.doc-scroll');
    if (docScroll) return docScroll;
    const txtScroll = renderRoot.querySelector('.text-diff-scroll');
    if (txtScroll) return txtScroll;
    return null;
  }

  function computeVerticalHitRatios(renderRoot) {
    if (!renderRoot || hits.length === 0) return [];
    const primary = findPrimaryScroller(renderRoot);
    if (!primary) return [];

    const scrollerMetrics = new Map();
    function getMetrics(scroller) {
      let m = scrollerMetrics.get(scroller);
      if (!m) {
        m = {
          rect: scroller.getBoundingClientRect(),
          scrollTop: scroller.scrollTop,
          totalH: Math.max(scroller.scrollHeight, scroller.clientHeight, 1),
        };
        scrollerMetrics.set(scroller, m);
      }
      return m;
    }

    const ratios = new Array(hits.length);
    for (let i = 0; i < hits.length; i++) {
      const markEl = hits[i].markEl;
      const ownScroller =
        markEl.closest(
          '#splitLeftPane, #splitRightPane, #unifiedScrollContainer, .doc-scroll, .text-diff-scroll'
        ) || primary;
      const m = getMetrics(ownScroller);
      const r = markEl.getBoundingClientRect();
      const centerY = r.top - m.rect.top + m.scrollTop + r.height / 2;
      ratios[i] = Math.min(1, Math.max(0, centerY / m.totalH));
    }
    return ratios;
  }

  // =========================================================
  // Sidebar Subbar & Results Card List Rendering
  // =========================================================
  function updateSubbarUI(searchMode) {
    const { subbar } = getDom();
    if (!subbar) return;
    if (searchMode === 'filter') {
      subbar.innerHTML =
        '当前为过滤模式（已隐藏上下文） ' +
        '<button type="button" class="search-switch-locate-btn">切换定位模式看上下文</button>';
    } else {
      subbar.textContent = LOCATE_SUBBAR_TEXT;
    }
  }

  function renderNavListUI(ctx, otherSheetItems, targetActiveIdx) {
    const { summary, list } = getDom();
    if (summary) {
      summary.textContent = `${hits.length} 处匹配`;
    }
    if (!list) return;

    const parts = [];
    const isMultiSheetTable =
      ctx.comparisonMode === 'table' &&
      Array.isArray(ctx.pairedSheets) &&
      ctx.pairedSheets.length > 1;

    if (isMultiSheetTable) {
      const activeSheet = ctx.pairedSheets[ctx.activeSheetIndex];
      const sheetTitle = activeSheet && activeSheet.name ? activeSheet.name : '当前工作表';
      parts.push(
        `<div class="search-sheet-group"><span>📊 当前表：${escapeHtml(
          sheetTitle
        )}</span><span>${hits.length} 处</span></div>`
      );
    }

    if (hits.length === 0) {
      const otherHint =
        otherSheetItems.length > 0 ? '（下方其他工作表存在匹配项，点击即可跳转）' : '';
      parts.push(
        `<div class="search-nav-empty">当前视图未找到“${escapeHtml(
          ctx.query
        )}”的匹配项${otherHint}</div>`
      );
    } else {
      const renderCount = Math.min(hits.length, MAX_RENDERED_CARDS);
      for (let i = 0; i < renderCount; i++) {
        const h = hits[i];
        const activeCls = i === targetActiveIdx ? ' active' : '';
        const badgeText = DIFF_BADGE_LABELS[h.diffStatus] || '相同';
        parts.push(
          `<button type="button" class="search-hit-card${activeCls}" data-hit-index="${i}">` +
            `<div class="search-hit-header">` +
              `<span class="search-hit-loc" title="${escapeHtml(h.locationLabel)}">${escapeHtml(
                h.locationLabel
              )}</span>` +
              `<span class="search-hit-badge badge-${h.diffStatus}">${badgeText}</span>` +
            `</div>` +
            `<div class="search-hit-snippet">${h.snippetHtml}</div>` +
          `</button>`
        );
      }

      if (hits.length > MAX_RENDERED_CARDS) {
        parts.push(
          `<div class="search-nav-empty" style="padding:10px 8px;font-size:11.5px;">` +
            `共 ${hits.length} 处匹配，列表仅展示前 ${MAX_RENDERED_CARDS} 条（可用 ▲ / ▼ 遍历全部 ${hits.length} 处）` +
          `</div>`
        );
      }
    }

    for (let i = 0; i < otherSheetItems.length; i++) {
      const item = otherSheetItems[i];
      parts.push(
        `<button type="button" class="search-sheet-group other-sheet" data-sheet-index="${
          item.sheetIndex
        }" title="点击切换到工作表「${escapeHtml(item.name)}」并定位匹配项">` +
          `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">📊 其他表：${escapeHtml(
            item.name
          )}</span>` +
          `<span style="flex-shrink:0;">${escapeHtml(item.countLabel)} →</span>` +
        `</button>`
      );
    }

    list.innerHTML = parts.join('');
  }

  function updateToolbarCounterUI() {
    const { countLabel, prevBtn, nextBtn } = getDom();
    const total = hits.length;

    if (countLabel) {
      if (!currentQuery) {
        countLabel.classList.add('hidden');
        countLabel.classList.remove('no-hit');
        countLabel.textContent = '0/0';
      } else {
        countLabel.classList.remove('hidden');
        if (total === 0 || activeHitIdx < 0) {
          countLabel.textContent = '0/0';
          countLabel.classList.add('no-hit');
        } else {
          countLabel.textContent = `${activeHitIdx + 1}/${total}`;
          countLabel.classList.remove('no-hit');
        }
      }
    }

    const disableNav = !currentQuery || total === 0;
    if (prevBtn) prevBtn.disabled = disableNav;
    if (nextBtn) nextBtn.disabled = disableNav;
  }

  function scrollActiveCardIntoView() {
    if (!isPaneOpen() || activeHitIdx < 0) return;
    const { list } = getDom();
    if (!list) return;
    const activeCard = list.querySelector(`.search-hit-card[data-hit-index="${activeHitIdx}"]`);
    if (activeCard && typeof activeCard.scrollIntoView === 'function') {
      activeCard.scrollIntoView({ block: 'nearest' });
    }
  }

  // =========================================================
  // Smooth Vertical & Horizontal Centered Context Scrolling
  // =========================================================
  function scrollMarkIntoCenteredView(markEl, behavior) {
    if (!markEl) return;
    const scrollBehavior = behavior || 'smooth';

    // Handle inner horizontal overflow wrapper for embedded tables inside Document view
    const embeddedWrap = markEl.closest('.embedded-table-wrap');
    if (embeddedWrap && embeddedWrap.scrollWidth > embeddedWrap.clientWidth + 2) {
      const wrapRect = embeddedWrap.getBoundingClientRect();
      const mRect = markEl.getBoundingClientRect();
      const stickyCol = embeddedWrap.querySelector('.rownum-col, .col-rownum');
      const stickyLeftW =
        stickyCol && !markEl.closest('.rownum-col, .col-rownum') ? stickyCol.offsetWidth || 52 : 0;
      const usableW = Math.max(60, embeddedWrap.clientWidth - stickyLeftW);
      const markCenterX = mRect.left - wrapRect.left + embeddedWrap.scrollLeft + mRect.width / 2;
      const desiredLeft = Math.max(
        0,
        Math.min(
          embeddedWrap.scrollWidth - embeddedWrap.clientWidth,
          markCenterX - (stickyLeftW + usableW / 2)
        )
      );
      if (typeof embeddedWrap.scrollTo === 'function') {
        embeddedWrap.scrollTo({ left: desiredLeft, behavior: scrollBehavior });
      } else {
        embeddedWrap.scrollLeft = desiredLeft;
      }
    }

    const scroller = markEl.closest(
      '#splitLeftPane, #splitRightPane, #unifiedScrollContainer, .doc-scroll, .text-diff-scroll'
    );
    if (!scroller) {
      if (typeof markEl.scrollIntoView === 'function') {
        markEl.scrollIntoView({ behavior: scrollBehavior, block: 'center', inline: 'center' });
      }
      return;
    }

    const sRect = scroller.getBoundingClientRect();
    const mRect = markEl.getBoundingClientRect();

    // Account for sticky table header and sticky row-number column
    let stickyTopH = 0;
    let stickyLeftW = 0;
    const ownerTable = markEl.closest('table.diff-grid');
    if (ownerTable && scroller.contains(ownerTable)) {
      if (!markEl.closest('thead')) {
        const thead = ownerTable.querySelector('thead');
        if (thead) stickyTopH = thead.offsetHeight || 36;
      }
      if (!markEl.closest('.rownum-col, .col-rownum')) {
        const rnCol = ownerTable.querySelector('.rownum-col, .col-rownum');
        if (rnCol) stickyLeftW = rnCol.offsetWidth || 52;
      }
    }

    const usableH = Math.max(40, scroller.clientHeight - stickyTopH);
    const markCenterY = mRect.top - sRect.top + scroller.scrollTop + mRect.height / 2;
    const targetTop = Math.max(
      0,
      Math.min(
        Math.max(0, scroller.scrollHeight - scroller.clientHeight),
        Math.round(markCenterY - (stickyTopH + usableH * 0.45))
      )
    );

    let targetLeft = scroller.scrollLeft;
    const maxScrollLeft = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    if (maxScrollLeft > 2 && (!embeddedWrap || embeddedWrap === scroller)) {
      const usableW = Math.max(60, scroller.clientWidth - stickyLeftW);
      const markCenterX = mRect.left - sRect.left + scroller.scrollLeft + mRect.width / 2;
      targetLeft = Math.max(
        0,
        Math.min(maxScrollLeft, Math.round(markCenterX - (stickyLeftW + usableW / 2)))
      );
    }

    if (typeof scroller.scrollTo === 'function') {
      scroller.scrollTo({
        top: targetTop,
        left: targetLeft,
        behavior: scrollBehavior,
      });
    } else {
      scroller.scrollTop = targetTop;
      scroller.scrollLeft = targetLeft;
    }
  }

  // =========================================================
  // Public Core Actions: focusHit, step, refresh, init
  // =========================================================
  function focusHit(index, opts) {
    const options = opts || {};
    clearActiveDomHighlights(currentRenderRoot);

    const { list } = getDom();
    if (list) {
      list.querySelectorAll('.search-hit-card.active').forEach((card) => {
        card.classList.remove('active');
      });
    }

    if (hits.length === 0 || index < 0 || index >= hits.length) {
      activeHitIdx = -1;
      updateToolbarCounterUI();
      pushMinimapMarkers(cachedRatios, -1);
      return;
    }

    activeHitIdx = index;
    const hit = hits[index];

    if (hit.markEl) {
      hit.markEl.classList.add('kw-hit-active');
    }

    if (hit.rowEl) {
      hit.rowEl.classList.add('search-context-row-active');
      if (hit.pairIdx != null && hit.pairIdx !== '') {
        const pairScope =
          hit.rowEl.closest('.table-split-container, .doc-row-split') || currentRenderRoot;
        if (pairScope) {
          pairScope
            .querySelectorAll(`tr[data-pair-idx="${escapeAttrSelector(hit.pairIdx)}"]`)
            .forEach((pairedTr) => {
              pairedTr.classList.add('search-context-row-active');
            });
        }
      }
    }

    if (list) {
      const card = list.querySelector(`.search-hit-card[data-hit-index="${index}"]`);
      if (card) {
        card.classList.add('active');
        if (isPaneOpen() && typeof card.scrollIntoView === 'function') {
          card.scrollIntoView({ block: 'nearest' });
        }
      }
    }

    updateToolbarCounterUI();

    if (options.scroll !== false && hit.markEl) {
      scrollMarkIntoCenteredView(hit.markEl, options.behavior || 'smooth');
    }

    pushMinimapMarkers(cachedRatios, activeHitIdx);
  }

  function step(delta) {
    if (hits.length === 0) return;
    const stepDelta = delta < 0 ? -1 : 1;
    const base = activeHitIdx >= 0 ? activeHitIdx : stepDelta > 0 ? -1 : 0;
    const nextIdx = (base + stepDelta + hits.length) % hits.length;
    focusHit(nextIdx, { scroll: true, behavior: 'smooth' });
  }

  function refresh(ctx) {
    if (ratioMeasureRaf) {
      cancelAnimationFrame(ratioMeasureRaf);
      ratioMeasureRaf = 0;
    }

    const context = ctx || {};
    const renderRoot = context.renderRoot || document.getElementById('diffRenderRoot');
    const query = context.query != null ? String(context.query).trim() : '';
    const searchMode = context.searchMode === 'filter' ? 'filter' : 'locate';
    const comparisonMode = context.comparisonMode || 'text';
    const layout = context.layout || 'split';

    currentRenderRoot = renderRoot;
    currentQuery = query;
    currentSearchMode = searchMode;

    // Empty query reset branch
    if (!query) {
      hits = [];
      activeHitIdx = -1;
      cachedRatios = [];
      userDismissedPane = false;

      clearActiveDomHighlights(renderRoot);
      updateToolbarCounterUI();

      if (!manuallyPinnedWhenEmpty) {
        applyPaneVisibility(false, true);
        renderEmptyPromptInPane();
      } else {
        applyPaneVisibility(true, false);
        renderEmptyPromptInPane();
      }

      pushMinimapMarkers([], -1);
      return;
    }

    // Non-empty query: auto-open sidebar first (unless dismissed in this session)
    // so viewport widths are already settled before measuring scroll/minimap positions.
    if (!userDismissedPane) {
      applyPaneVisibility(true, true);
    }

    const orderedMarks = collectMarksInReadingOrder(renderRoot, comparisonMode);
    const snippetCache = new WeakMap();
    const headingLookup =
      comparisonMode === 'document'
        ? buildDocumentHeadingLookup(renderRoot, context.currentResult)
        : null;

    const nextHits = new Array(orderedMarks.length);
    for (let i = 0; i < orderedMarks.length; i++) {
      const markEl = orderedMarks[i];
      const rowEl = resolveRowElement(markEl);
      const pairIdx = rowEl && rowEl.getAttribute ? rowEl.getAttribute('data-pair-idx') : null;

      let locationLabel = '';
      if (comparisonMode === 'table') {
        locationLabel = extractTableHitLocation(markEl, markEl.closest('tr'), layout, false);
      } else if (comparisonMode === 'document') {
        locationLabel = extractDocumentHitLocation(markEl, layout, headingLookup);
      } else {
        locationLabel = extractTextHitLocation(markEl, markEl.closest('tr'), layout);
      }

      nextHits[i] = {
        markEl,
        rowEl,
        pairIdx,
        locationLabel,
        diffStatus: inferDiffStatus(markEl, renderRoot),
        snippetHtml: buildSnippetHtml(markEl, snippetCache),
      };
    }
    hits = nextHits;

    const otherSheetItems =
      comparisonMode === 'table'
        ? scanOtherSheets(context.pairedSheets, context.activeSheetIndex, query)
        : [];

    updateSubbarUI(searchMode);

    const hasValidPreserve =
      Number.isInteger(context.preserveHitIndex) &&
      context.preserveHitIndex >= 0 &&
      context.preserveHitIndex < hits.length;
    const targetIdx = hasValidPreserve
      ? context.preserveHitIndex
      : hits.length > 0
      ? 0
      : -1;

    renderNavListUI(
      {
        query,
        comparisonMode,
        pairedSheets: context.pairedSheets,
        activeSheetIndex: context.activeSheetIndex,
      },
      otherSheetItems,
      targetIdx
    );

    cachedRatios = computeVerticalHitRatios(renderRoot);

    const shouldScroll = Boolean(
      context.autoFocusFirst ||
        (context.preserveHitIndex != null && context.preserveHitIndex >= 0)
    );
    focusHit(targetIdx, { scroll: shouldScroll, behavior: 'smooth' });

    // Re-measure minimap ratios on next animation frame after split-table row height sync settles
    if (hits.length > 0 && renderRoot) {
      ratioMeasureRaf = requestAnimationFrame(() => {
        ratioMeasureRaf = 0;
        if (!currentQuery || hits.length === 0) return;
        cachedRatios = computeVerticalHitRatios(currentRenderRoot);
        pushMinimapMarkers(cachedRatios, activeHitIdx);
      });
    }
  }

  function init(initCallbacks) {
    if (initCallbacks && typeof initCallbacks === 'object') {
      callbacks = {
        onRequestLocateMode: initCallbacks.onRequestLocateMode || null,
        onJumpToSheet: initCallbacks.onJumpToSheet || null,
        onPaneVisibilityChange: initCallbacks.onPaneVisibilityChange || null,
      };
    }

    if (initialized) return;
    initialized = true;

    const { closeBtn, subbar, list } = getDom();

    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        manuallyPinnedWhenEmpty = false;
        if (currentQuery) {
          userDismissedPane = true;
        }
        applyPaneVisibility(false, true);
      });
    }

    if (subbar) {
      subbar.addEventListener('click', (e) => {
        const switchBtn = e.target && e.target.closest('.search-switch-locate-btn');
        if (switchBtn && typeof callbacks.onRequestLocateMode === 'function') {
          callbacks.onRequestLocateMode(activeHitIdx >= 0 ? activeHitIdx : 0);
        }
      });
    }

    if (list) {
      list.addEventListener('click', (e) => {
        const target = e.target;
        if (!target || typeof target.closest !== 'function') return;

        const card = target.closest('.search-hit-card[data-hit-index]');
        if (card) {
          const idx = parseInt(card.getAttribute('data-hit-index'), 10);
          if (Number.isInteger(idx) && idx >= 0 && idx < hits.length) {
            focusHit(idx, { scroll: true, behavior: 'smooth' });
          }
          return;
        }

        const sheetBtn = target.closest('.search-sheet-group.other-sheet[data-sheet-index]');
        if (sheetBtn && typeof callbacks.onJumpToSheet === 'function') {
          const sheetIdx = parseInt(sheetBtn.getAttribute('data-sheet-index'), 10);
          if (Number.isInteger(sheetIdx) && sheetIdx >= 0) {
            callbacks.onJumpToSheet(sheetIdx);
          }
        }
      });
    }
  }

  function getState() {
    return {
      query: currentQuery,
      searchMode: currentSearchMode,
      totalHits: hits.length,
      hitCount: hits.length,
      activeHitIndex: activeHitIdx,
      activeIndex: activeHitIdx,
      paneOpen: isPaneOpen(),
      isOpen: isPaneOpen(),
      userDismissedPane,
    };
  }

  global.SearchNavigator = {
    init,
    refresh,
    focusHit,
    step,
    togglePane,
    setPaneOpen,
    isPaneOpen,
    getState,
  };
})(window);
