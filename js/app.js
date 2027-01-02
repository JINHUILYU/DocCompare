/**
 * DocCompare Interactive Controller & Renderer
 */
(function (global) {
  'use strict';

  const { parseFileInput, parseDelimitedText, parseMarkdownBlocks } = global.DocParsers;
  const { diffTables, diffDocuments, diffTextLines } = global.DiffEngine;

  const state = {
    leftDoc: null,
    rightDoc: null,
    layout: 'split', // 'split' | 'unified'
    docView: 'structured', // 'structured' | 'source' (for Word / Markdown)
    wordWrap: true,
    onlyDiff: false,
    hideSameCols: false,
    ignoreAutoSequence: false,
    ignoreWhitespace: false,
    prettyJson: true,
    hasHeader: true,
    keyColValue: 'auto', // 'auto' | 'positional' | 'col:0' ...
    colWidthPreset: 'auto', // 'auto' | 'wide' | 'compact'
    customColWidths: new Map(), // colKey -> px
    activeSheetIndex: 0,
    pairedSheets: [], // [{ name, rowsA, rowsB, diffCache }]
    searchQuery: '',
    searchMode: 'locate', // 'locate' | 'filter'
    pinnedContextAnchor: null, // { mode, sheetIdx, pairIdx, itemIndex }
    expandedHunks: new Set(),
    diffAnchors: [], // DOM elements for prev/next diff navigation
    activeDiffIdx: -1,
    outlineVisible: false,
    currentResult: null,
    zoomLevel: 1.0,
    isFitWidthActive: false,
    lastTableNaturalWidth: 0,
    showMinimap: true,
    sheetColConfigs: new Map(), // sheetIdx -> { order: number[], hidden: Set<number>, ignored: Set<number> }
    gotoSide: 'right', // 'right' | 'left'
    hasPendingDiskUpdate: false,
    autoReloadOnChange: false,
    latestWatchToken: '',
    dismissedWatchToken: '',
  };

  // DOM References
  const el = {
    appShell: document.getElementById('appShell'),
    leftSlot: document.getElementById('leftSlot'),
    rightSlot: document.getElementById('rightSlot'),
    leftFileName: document.getElementById('leftFileName'),
    rightFileName: document.getElementById('rightFileName'),
    leftFileMeta: document.getElementById('leftFileMeta'),
    rightFileMeta: document.getElementById('rightFileMeta'),
    leftFileInput: document.getElementById('leftFileInput'),
    rightFileInput: document.getElementById('rightFileInput'),
    multiFileInput: document.getElementById('multiFileInput'),
    swapBtn: document.getElementById('swapBtn'),
    pasteModalBtn: document.getElementById('pasteModalBtn'),
    welcomePasteBtn: document.getElementById('welcomePasteBtn'),
    pickBothBtn: document.getElementById('pickBothBtn'),
    exportHtmlBtn: document.getElementById('exportHtmlBtn'),
    themeToggleBtn: document.getElementById('themeToggleBtn'),
    layoutSegmented: document.getElementById('layoutSegmented'),
    docViewGroup: document.getElementById('docViewGroup'),
    docViewSegmented: document.getElementById('docViewSegmented'),
    wrapToggle: document.getElementById('wrapToggle'),
    wrapChip: document.getElementById('wrapChip'),
    onlyDiffToggle: document.getElementById('onlyDiffToggle'),
    onlyDiffChip: document.getElementById('onlyDiffChip'),
    hideSameColsToggle: document.getElementById('hideSameColsToggle'),
    hideSameColsChip: document.getElementById('hideSameColsChip'),
    ignoreSeqChip: document.getElementById('ignoreSeqChip'),
    ignoreSeqToggle: document.getElementById('ignoreSeqToggle'),
    ignoreSeqLabel: document.getElementById('ignoreSeqLabel'),
    ignoreWsToggle: document.getElementById('ignoreWsToggle'),
    ignoreWsChip: document.getElementById('ignoreWsChip'),
    prettyJsonToggle: document.getElementById('prettyJsonToggle'),
    prettyJsonChip: document.getElementById('prettyJsonChip'),
    tableControlsGroup: document.getElementById('tableControlsGroup'),
    keyColSelect: document.getElementById('keyColSelect'),
    colWidthPreset: document.getElementById('colWidthPreset'),
    headerRowToggle: document.getElementById('headerRowToggle'),
    headerRowChip: document.getElementById('headerRowChip'),
    outlineToggleBtn: document.getElementById('outlineToggleBtn'),
    outlineSidebar: document.getElementById('outlineSidebar'),
    outlineList: document.getElementById('outlineList'),
    outlineCount: document.getElementById('outlineCount'),
    searchModeSegmented: document.getElementById('searchModeSegmented'),
    searchInput: document.getElementById('searchInput'),
    searchCountLabel: document.getElementById('searchCountLabel'),
    prevSearchBtn: document.getElementById('prevSearchBtn'),
    nextSearchBtn: document.getElementById('nextSearchBtn'),
    searchPaneToggleBtn: document.getElementById('searchPaneToggleBtn'),
    searchNavSidebar: document.getElementById('searchNavSidebar'),
    closeSearchNavBtn: document.getElementById('closeSearchNavBtn'),
    prevDiffBtn: document.getElementById('prevDiffBtn'),
    nextDiffBtn: document.getElementById('nextDiffBtn'),
    diffCursorLabel: document.getElementById('diffCursorLabel'),
    statsBar: document.getElementById('statsBar'),
    sheetsBar: document.getElementById('sheetsBar'),
    welcomeState: document.getElementById('welcomeState'),
    welcomeDropCard: document.getElementById('welcomeDropCard'),
    diffRenderRoot: document.getElementById('diffRenderRoot'),
    pasteModal: document.getElementById('pasteModal'),
    closePasteModalBtn: document.getElementById('closePasteModalBtn'),
    cancelPasteBtn: document.getElementById('cancelPasteBtn'),
    confirmPasteBtn: document.getElementById('confirmPasteBtn'),
    pasteLeftArea: document.getElementById('pasteLeftArea'),
    pasteRightArea: document.getElementById('pasteRightArea'),
    pasteFormatSelect: document.getElementById('pasteFormatSelect'),
    brandHomeBtn: document.getElementById('brandHomeBtn'),
    reloadFilesBtn: document.getElementById('reloadFilesBtn'),
    historyModalBtn: document.getElementById('historyModalBtn'),
    historyCountBadge: document.getElementById('historyCountBadge'),
    welcomeHistoryCard: document.getElementById('welcomeHistoryCard'),
    welcomeHistoryTotal: document.getElementById('welcomeHistoryTotal'),
    welcomeHistorySearch: document.getElementById('welcomeHistorySearch'),
    welcomeClearHistoryBtn: document.getElementById('welcomeClearHistoryBtn'),
    welcomeHistoryList: document.getElementById('welcomeHistoryList'),
    historyModal: document.getElementById('historyModal'),
    closeHistoryModalBtn: document.getElementById('closeHistoryModalBtn'),
    modalHistorySearch: document.getElementById('modalHistorySearch'),
    modalClearHistoryBtn: document.getElementById('modalClearHistoryBtn'),
    modalHistoryList: document.getElementById('modalHistoryList'),
    zoomOutBtn: document.getElementById('zoomOutBtn'),
    zoomInBtn: document.getElementById('zoomInBtn'),
    zoomSelect: document.getElementById('zoomSelect'),
    zoomFitBtn: document.getElementById('zoomFitBtn'),
    updateAvailableBtn: document.getElementById('updateAvailableBtn'),
    minimapToggle: document.getElementById('minimapToggle'),
    minimapChip: document.getElementById('minimapChip'),
    colManagerAnchor: document.getElementById('colManagerAnchor'),
    colManagerBtn: document.getElementById('colManagerBtn'),
    colManagerCount: document.getElementById('colManagerCount'),
    colManagerPopover: document.getElementById('colManagerPopover'),
    colManagerList: document.getElementById('colManagerList'),
    colShowAllBtn: document.getElementById('colShowAllBtn'),
    colResetOrderBtn: document.getElementById('colResetOrderBtn'),
    colContextMenu: document.getElementById('colContextMenu'),
    gotoLineAnchor: document.getElementById('gotoLineAnchor'),
    gotoLineBtn: document.getElementById('gotoLineBtn'),
    gotoLinePopover: document.getElementById('gotoLinePopover'),
    gotoPopoverTitle: document.getElementById('gotoPopoverTitle'),
    gotoSideSegmented: document.getElementById('gotoSideSegmented'),
    gotoRangeHint: document.getElementById('gotoRangeHint'),
    gotoLineInput: document.getElementById('gotoLineInput'),
    gotoConfirmBtn: document.getElementById('gotoConfirmBtn'),
    gotoFeedback: document.getElementById('gotoFeedback'),
    fileChangedModal: document.getElementById('fileChangedModal'),
    closeFileChangedModalBtn: document.getElementById('closeFileChangedModalBtn'),
    fileChangedList: document.getElementById('fileChangedList'),
    autoReloadSessionToggle: document.getElementById('autoReloadSessionToggle'),
    deferReloadBtn: document.getElementById('deferReloadBtn'),
    confirmReloadBtn: document.getElementById('confirmReloadBtn'),
    reloadToast: document.getElementById('reloadToast'),
  };

  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function renderTextWithQueryHighlight(rawText, query) {
    const s = rawText == null ? '' : String(rawText);
    if (!s) return '';
    if (!query) return escapeHtml(s);
    const qLower = query.toLowerCase();
    const sLower = s.toLowerCase();
    let idx = 0;
    let out = '';
    while (idx < s.length) {
      const hit = sLower.indexOf(qLower, idx);
      if (hit === -1) {
        out += escapeHtml(s.slice(idx));
        break;
      }
      if (hit > idx) out += escapeHtml(s.slice(idx, hit));
      out += `<mark class="kw-hit">${escapeHtml(s.slice(hit, hit + query.length))}</mark>`;
      idx = hit + query.length;
    }
    return out;
  }

  function renderTokensHtml(tokens, viewSide, query) {
    if (!tokens || tokens.length === 0) return '';
    let html = '';
    for (const seg of tokens) {
      if (viewSide === 'left' && seg.op === 'insert') continue;
      if (viewSide === 'right' && seg.op === 'delete') continue;
      const inner = renderTextWithQueryHighlight(seg.text, query);
      if (seg.op === 'equal') {
        html += inner;
      } else if (seg.op === 'delete') {
        html +=
          viewSide === 'unified'
            ? `<del class="diff-del">${inner}</del>`
            : `<span class="diff-del-side">${inner}</span>`;
      } else if (seg.op === 'insert') {
        html +=
          viewSide === 'unified'
            ? `<ins class="diff-ins">${inner}</ins>`
            : `<span class="diff-ins-side">${inner}</span>`;
      }
    }
    return html;
  }

  function updateSlotUI(side, doc) {
    const slot = side === 'left' ? el.leftSlot : el.rightSlot;
    const nameEl = side === 'left' ? el.leftFileName : el.rightFileName;
    const metaEl = side === 'left' ? el.leftFileMeta : el.rightFileMeta;
    if (!doc) {
      slot.classList.remove('loaded');
      nameEl.classList.add('placeholder');
      nameEl.textContent = side === 'left' ? '点击选择或拖入旧版文件...' : '点击选择或拖入新版文件...';
      metaEl.textContent = '';
      return;
    }
    slot.classList.add('loaded');
    nameEl.classList.remove('placeholder');
    nameEl.textContent = doc.fileName;
    nameEl.title = doc.filePath || doc.fileName;
    if (doc.kind === 'table') {
      const totalRows = doc.sheets.reduce((acc, s) => acc + s.rows.length, 0);
      metaEl.textContent = `${doc.formatLabel} · ${doc.sheets.length} 表 / ${totalRows} 行`;
    } else if (doc.kind === 'document') {
      metaEl.textContent = `${doc.formatLabel} · ${doc.blocks.length} 段/表`;
    } else {
      const lineCnt = doc.text ? doc.text.split('\n').length : 0;
      metaEl.textContent = `${doc.formatLabel} · ${lineCnt} 行`;
    }
  }

  async function loadSingleFile(side, file) {
    try {
      const parsed = await parseFileInput(file);
      if (side === 'left') state.leftDoc = parsed;
      else state.rightDoc = parsed;
      updateSlotUI(side, parsed);
      clearDiskUpdateState();
      lastSentWatchSignature = null;
      updateReloadBtnVisibility();
      state.activeSheetIndex = 0;
      state.customColWidths.clear();
      state.sheetColConfigs.clear();
      state.keyColValue = 'auto';
      state.expandedHunks.clear();
      state.pinnedContextAnchor = null;
      lastSearchOriginAnchor = null;
      if (state.leftDoc && state.rightDoc) {
        recomputeAndRender(true, true, { autoFocusFirst: Boolean(state.searchQuery) });
      }
    } catch (err) {
      alert(`解析文件 "${file.name}" 失败：\n${err.message || err}`);
    }
  }

  async function loadTwoFiles(fileA, fileB) {
    try {
      const [docA, docB] = await Promise.all([parseFileInput(fileA), parseFileInput(fileB)]);
      state.leftDoc = docA;
      state.rightDoc = docB;
      updateSlotUI('left', docA);
      updateSlotUI('right', docB);
      clearDiskUpdateState();
      lastSentWatchSignature = null;
      updateReloadBtnVisibility();
      state.activeSheetIndex = 0;
      state.customColWidths.clear();
      state.sheetColConfigs.clear();
      state.keyColValue = 'auto';
      state.expandedHunks.clear();
      state.pinnedContextAnchor = null;
      lastSearchOriginAnchor = null;
      recomputeAndRender(true, true, { autoFocusFirst: Boolean(state.searchQuery) });
    } catch (err) {
      alert(`文件解析失败：\n${err.message || err}`);
    }
  }

  /**
   * Decide effective comparison mode given leftDoc and rightDoc.
   * Returns 'table' | 'document' | 'text'
   */
  function resolveComparisonMode() {
    const a = state.leftDoc;
    const b = state.rightDoc;
    if (!a || !b) return null;

    if (a.kind === 'table' && b.kind === 'table') {
      return 'table';
    }
    const bothStructuredCapable =
      (a.kind === 'document' || a.kind === 'markdown') &&
      (b.kind === 'document' || b.kind === 'markdown');
    if (bothStructuredCapable) {
      return state.docView === 'structured' ? 'document' : 'text';
    }
    return 'text';
  }

  function extractPlainTextForDoc(doc) {
    if (!doc) return '';
    if (doc.kind === 'text' && doc.ext === 'json' && state.prettyJson && doc.prettyJson) {
      return doc.prettyJson;
    }
    if (doc.text != null) return doc.text;
    if (doc.kind === 'table') {
      return doc.sheets
        .map(
          (sh) =>
            `=== [${sh.name}] ===\n` +
            sh.rows.map((r) => r.map((c) => c.replace(/\n/g, ' ↵ ')).join('\t')).join('\n')
        )
        .join('\n\n');
    }
    return '';
  }

  /**
   * Pair sheets across two Table documents by name (or single-sheet fallback).
   */
  function buildPairedSheets(docA, docB) {
    const sheetsA = docA.sheets || [];
    const sheetsB = docB.sheets || [];
    if (sheetsA.length === 1 && sheetsB.length === 1) {
      const title =
        sheetsA[0].name === sheetsB[0].name
          ? sheetsB[0].name
          : `${sheetsA[0].name} ↔ ${sheetsB[0].name}`;
      return [{ name: title, rowsA: sheetsA[0].rows, rowsB: sheetsB[0].rows }];
    }

    const usedB = new Set();
    const pairs = [];
    for (const sa of sheetsA) {
      const matchIdx = sheetsB.findIndex(
        (sb, idx) => !usedB.has(idx) && sb.name.trim().toLowerCase() === sa.name.trim().toLowerCase()
      );
      if (matchIdx !== -1) {
        usedB.add(matchIdx);
        pairs.push({ name: sheetsB[matchIdx].name, rowsA: sa.rows, rowsB: sheetsB[matchIdx].rows });
      } else {
        pairs.push({ name: `${sa.name} (仅旧版)`, rowsA: sa.rows, rowsB: [] });
      }
    }
    sheetsB.forEach((sb, idx) => {
      if (!usedB.has(idx)) {
        pairs.push({ name: `${sb.name} (仅新版)`, rowsA: [], rowsB: sb.rows });
      }
    });
    return pairs;
  }

  function updateToolbarVisibility(effectiveMode) {
    const a = state.leftDoc;
    const b = state.rightDoc;
    const isTable = effectiveMode === 'table';
    const canStructuredDoc =
      a &&
      b &&
      (a.kind === 'document' || a.kind === 'markdown') &&
      (b.kind === 'document' || b.kind === 'markdown');
    const hasJson =
      a && b && ((a.ext === 'json' && a.prettyJson) || (b.ext === 'json' && b.prettyJson));

    el.tableControlsGroup.classList.toggle('hidden', !isTable);
    el.hideSameColsChip.classList.toggle('hidden', !isTable);
    if (!isTable && el.ignoreSeqChip) {
      el.ignoreSeqChip.classList.add('hidden');
    }
    el.zoomFitBtn.classList.toggle('hidden', !isTable);
    el.sheetsBar.classList.toggle('hidden', !(isTable && state.pairedSheets.length > 1));
    el.docViewGroup.classList.toggle('hidden', !canStructuredDoc);
    el.prettyJsonChip.classList.toggle('hidden', !hasJson);
  }

  // =========================================================
  // Content-Only Lossless Zoom (True Column-Width + Typography Scaling) & Exact Fit-to-Page
  // =========================================================
  const MIN_ZOOM = 0.15;
  const MAX_ZOOM = 2.0;

  function clampZoom(z) {
    if (!Number.isFinite(z)) return 1.0;
    return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 1000) / 1000));
  }

  function syncZoomSelectLabel(z) {
    const pctText = `${Math.round(z * 100)}%`;
    const matchedOption = Array.from(el.zoomSelect.options).find(
      (opt) => !opt.hasAttribute('data-custom-zoom') && Math.abs(parseFloat(opt.value) - z) < 0.006
    );
    const existingCustom = el.zoomSelect.querySelector('option[data-custom-zoom]');
    if (matchedOption) {
      if (existingCustom) existingCustom.remove();
      matchedOption.selected = true;
    } else {
      const customOpt = existingCustom || document.createElement('option');
      customOpt.setAttribute('data-custom-zoom', '1');
      customOpt.value = String(z);
      customOpt.textContent = pctText;
      if (!existingCustom) {
        el.zoomSelect.insertBefore(customOpt, el.zoomSelect.firstChild);
      }
      customOpt.selected = true;
    }
  }

  function syncExplicitTableTotalWidths() {
    el.diffRenderRoot.querySelectorAll('table.diff-grid').forEach((tbl) => {
      let sum = 0;
      tbl.querySelectorAll('col').forEach((c) => {
        sum += parseInt(c.style.width, 10) || 0;
      });
      if (sum > 0) {
        tbl.style.width = `${sum}px`;
      }
    });
  }

  function applyScaledColWidthsInDom(z) {
    el.diffRenderRoot.querySelectorAll('col[data-base-width]').forEach((colEl) => {
      const baseW = parseFloat(colEl.getAttribute('data-base-width')) || 120;
      const minW = colEl.hasAttribute('data-rownum-col') ? 20 : 22;
      colEl.style.width = `${Math.max(minW, Math.floor(baseW * z))}px`;
    });
    syncExplicitTableTotalWidths();
  }

  function applyZoomLevel(newZoom, fromFitBtn) {
    const z = clampZoom(newZoom);
    state.zoomLevel = z;
    state.isFitWidthActive = Boolean(fromFitBtn);
    el.zoomFitBtn.classList.toggle('active', state.isFitWidthActive);
    el.diffRenderRoot.style.setProperty('--z', String(z));
    applyScaledColWidthsInDom(z);
    syncZoomSelectLabel(z);

    if (resolveComparisonMode() === 'table' && state.layout === 'split') {
      syncSplitTableRowHeights();
    } else if (global.DiffMinimap) {
      global.DiffMinimap.scheduleRedraw();
    }
  }

  function stepZoom(direction) {
    const cur = state.zoomLevel;
    const step = cur < 0.5 ? 0.05 : cur < 1.2 ? 0.1 : 0.15;
    applyZoomLevel(Math.round((cur + direction * step) * 20) / 20, false);
  }

  function getActiveTableScrollPane() {
    if (state.layout === 'unified') {
      return document.getElementById('unifiedScrollContainer');
    }
    return document.getElementById('splitLeftPane');
  }

  /**
   * Fit all visible columns strictly inside a single viewport width with ZERO horizontal scrollbar.
   */
  function fitColumnsExactlyToViewport() {
    if (resolveComparisonMode() !== 'table' || state.lastTableNaturalWidth <= 0) {
      applyZoomLevel(1.0, false);
      return;
    }

    const pane = getActiveTableScrollPane();
    let availW = pane && pane.clientWidth > 0 ? pane.clientWidth : el.diffRenderRoot.clientWidth;
    if (!pane && state.layout === 'split') availW = Math.floor(availW / 2);

    // First pass: estimate zoom ratio with a small safety margin for vertical scrollbar appearance
    let z = clampZoom(Math.min(1.0, (availW - 4) / state.lastTableNaturalWidth));
    state.zoomLevel = z;
    state.isFitWidthActive = true;
    el.zoomFitBtn.classList.add('active');
    el.diffRenderRoot.style.setProperty('--z', String(z));
    applyScaledColWidthsInDom(z);

    // Second pass: measure actual live pane.clientWidth (after any vertical scrollbar appears!)
    // and ensure sum of <col> widths never exceeds pane.clientWidth by even 1px.
    const livePane = getActiveTableScrollPane();
    if (livePane && livePane.clientWidth > 0 && livePane.scrollWidth > livePane.clientWidth) {
      const targetPaneW = livePane.clientWidth - 1;
      const firstTable = livePane.querySelector('table.diff-grid');
      if (firstTable) {
        const cols = Array.from(firstTable.querySelectorAll('col[data-base-width]'));
        const rowNumCol = cols.find((c) => c.hasAttribute('data-rownum-col'));
        const dataCols = cols.filter((c) => !c.hasAttribute('data-rownum-col'));
        const baseSumData = dataCols.reduce(
          (acc, c) => acc + (parseFloat(c.getAttribute('data-base-width')) || 120),
          0
        );
        const rowNumBase = rowNumCol ? parseFloat(rowNumCol.getAttribute('data-base-width')) || 52 : 52;
        const refinedZ = clampZoom(Math.min(1.0, targetPaneW / (rowNumBase + baseSumData + 2)));
        state.zoomLevel = refinedZ;
        el.diffRenderRoot.style.setProperty('--z', String(refinedZ));

        const rnPx = Math.max(18, Math.floor(rowNumBase * refinedZ));
        const budget = Math.max(dataCols.length * 16, targetPaneW - rnPx - 1);

        // Apply exact pixel budget across both panes so total width <= livePane.clientWidth
        el.diffRenderRoot.querySelectorAll('col[data-rownum-col]').forEach((c) => {
          c.style.width = `${rnPx}px`;
        });
        if (baseSumData > 0 && dataCols.length > 0) {
          const colWidthsPx = dataCols.map((dc) => {
            const bW = parseFloat(dc.getAttribute('data-base-width')) || 120;
            return Math.max(16, Math.floor((bW / baseSumData) * budget));
          });
          let over = rnPx + colWidthsPx.reduce((a, b) => a + b, 0) - targetPaneW;
          while (over > 0) {
            let maxIdx = 0;
            for (let i = 1; i < colWidthsPx.length; i++) {
              if (colWidthsPx[i] > colWidthsPx[maxIdx]) maxIdx = i;
            }
            if (colWidthsPx[maxIdx] <= 16) break;
            colWidthsPx[maxIdx]--;
            over--;
          }
          dataCols.forEach((dc, idx) => {
            const colKey = dc.getAttribute('data-col-key');
            const exactPx = colWidthsPx[idx];
            el.diffRenderRoot.querySelectorAll(`col[data-col-key="${colKey}"]`).forEach((targetCol) => {
              targetCol.style.width = `${exactPx}px`;
            });
          });
        }
        syncExplicitTableTotalWidths();
      }
    }

    syncZoomSelectLabel(state.zoomLevel);
    if (state.layout === 'split') {
      syncSplitTableRowHeights();
    } else if (global.DiffMinimap) {
      global.DiffMinimap.scheduleRedraw();
    }
  }

  function toggleFitTableWidth() {
    if (resolveComparisonMode() !== 'table' || state.lastTableNaturalWidth <= 0) {
      applyZoomLevel(1.0, false);
      return;
    }
    if (state.isFitWidthActive) {
      applyZoomLevel(1.0, false);
    } else {
      fitColumnsExactlyToViewport();
    }
  }

  function parseKeyColOption() {
    if (state.keyColValue === 'auto') return 'auto';
    if (state.keyColValue === 'positional') return 'positional';
    if (state.keyColValue.startsWith('col:')) {
      const n = parseInt(state.keyColValue.slice(4), 10);
      return Number.isFinite(n) ? n : 'auto';
    }
    return 'auto';
  }

  function populateKeyColSelect(columns) {
    const prev = state.keyColValue;
    let html =
      '<option value="auto">行对齐: 智能相似度 (推荐)</option>' +
      '<option value="positional">行对齐: 按行号逐行</option>';
    columns.forEach((col, idx) => {
      const label = escapeHtml(col.title.length > 18 ? col.title.slice(0, 18) + '…' : col.title);
      html += `<option value="col:${idx}">主键列: [${col.letter}] ${label}</option>`;
    });
    el.keyColSelect.innerHTML = html;
    if ([...el.keyColSelect.options].some((o) => o.value === prev)) {
      el.keyColSelect.value = prev;
    } else {
      state.keyColValue = 'auto';
      el.keyColSelect.value = 'auto';
    }
  }

  function renderStatsPills(stats, extraNote) {
    if (!stats) {
      el.statsBar.innerHTML = '';
      return;
    }
    const mod = stats.modifiedRows != null ? stats.modifiedRows : stats.modifiedBlocks || 0;
    const ins = stats.addedRows != null ? stats.addedRows : stats.addedBlocks || 0;
    const del = stats.removedRows != null ? stats.removedRows : stats.removedBlocks || 0;
    const eq =
      stats.unchangedRows != null
        ? stats.unchangedRows
        : stats.equalRows != null
        ? stats.equalRows
        : stats.unchangedBlocks || 0;
    let html = '';
    if (extraNote) {
      html += `<span style="color:var(--text-muted);font-size:11.5px;margin-right:4px;">${escapeHtml(extraNote)}</span>`;
    }
    if (mod + ins + del === 0) {
      html += `<span class="stat-pill ins">✓ 内容完全一致 (${eq})</span>`;
    } else {
      html += `<span class="stat-pill mod">修改 ${mod}</span>`;
      html += `<span class="stat-pill ins">新增 ${ins}</span>`;
      html += `<span class="stat-pill del">删除 ${del}</span>`;
      html += `<span class="stat-pill eq">相同 ${eq}</span>`;
    }
    el.statsBar.innerHTML = html;
  }

  function renderOutline(outlineItems) {
    if (!outlineItems || outlineItems.length === 0) {
      el.outlineToggleBtn.classList.add('hidden');
      el.outlineSidebar.classList.add('hidden');
      return;
    }
    el.outlineToggleBtn.classList.remove('hidden');
    el.outlineSidebar.classList.toggle('hidden', !state.outlineVisible);
    el.outlineCount.textContent = `${outlineItems.length} 节`;

    el.outlineList.innerHTML = outlineItems
      .map((item) => {
        const indent = Math.max(0, (item.level - 1) * 12);
        return `<div class="outline-item" data-target-idx="${item.index}" style="padding-left:${8 + indent}px;" title="${escapeHtml(item.title)}">
          <span class="outline-dot ${item.status}"></span>
          <span style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(item.title)}</span>
        </div>`;
      })
      .join('');

    el.outlineList.querySelectorAll('.outline-item').forEach((node) => {
      node.addEventListener('click', () => {
        const idx = node.getAttribute('data-target-idx');
        const target = el.diffRenderRoot.querySelector(`[data-item-index="${idx}"]`);
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });
    });
  }

  /**
   * Smart column width calculation based on actual cell line lengths & multiline depth.
   */
  function computeColumnWidths(tableDiff, visibleCols) {
    const preset = state.colWidthPreset;
    const widths = new Map();
    for (const col of visibleCols) {
      if (state.customColWidths.has(col.colKey)) {
        widths.set(col.colKey, state.customColWidths.get(col.colKey));
        continue;
      }
      const cIdx = col.colKey;
      const ignoredExtraChars = col.isIgnored ? 8 : 0;
      let maxVisualChars = Math.min(30, (col.title || '').length * 1.8 + 4 + ignoredExtraChars);
      let maxTotalChars = 0;

      // Sample up to 250 rows to gauge ideal reading width
      const limit = Math.min(tableDiff.rows.length, 250);
      for (let r = 0; r < limit; r++) {
        const cell = tableDiff.rows[r].cells[cIdx];
        if (!cell) continue;
        const sample = (cell.valB || '').length >= (cell.valA || '').length ? cell.valB : cell.valA;
        if (!sample) continue;
        if (sample.length > maxTotalChars) maxTotalChars = sample.length;
        const lines = sample.split('\n');
        for (const ln of lines) {
          // Estimate visual width (CJK ~ 1.75x ASCII)
          let vis = 0;
          for (let k = 0; k < ln.length && vis < 120; k++) {
            vis += ln.charCodeAt(k) > 255 ? 1.75 : 1;
          }
          if (vis > maxVisualChars) maxVisualChars = vis;
        }
      }

      let px;
      if (preset === 'compact') {
        px = Math.max(84, Math.min(300, Math.round(maxVisualChars * 7.5 + 24)));
      } else if (preset === 'wide') {
        px =
          maxTotalChars > 120
            ? Math.max(460, Math.min(760, Math.round(maxVisualChars * 9.5 + 40)))
            : Math.max(105, Math.min(420, Math.round(maxVisualChars * 9 + 28)));
      } else {
        // 'auto' balanced preset: narrow columns stay compact, long multiline text columns get 420~560px
        if (maxTotalChars > 160) {
          px = state.layout === 'unified' ? 540 : 440;
        } else if (maxTotalChars > 60) {
          px = Math.min(380, Math.max(240, Math.round(maxVisualChars * 8.5 + 28)));
        } else {
          px = Math.max(92, Math.min(240, Math.round(maxVisualChars * 8.5 + 26)));
        }
      }
      if (col.isIgnored) {
        const minIgnoredPx = preset === 'compact' ? 138 : 152;
        if (px < minIgnoredPx) px = minIgnoredPx;
      }
      widths.set(col.colKey, px);
    }
    return widths;
  }

  function rowMatchesQuery(cells, queryLower, visibleCols) {
    if (!queryLower) return true;
    if (Array.isArray(visibleCols)) {
      for (const col of visibleCols) {
        const cell = cells[col.colKey];
        if (!cell) continue;
        if (
          (cell.valA && cell.valA.toLowerCase().includes(queryLower)) ||
          (cell.valB && cell.valB.toLowerCase().includes(queryLower))
        ) {
          return true;
        }
      }
      return false;
    }
    for (const cell of cells) {
      if (
        (cell.valA && cell.valA.toLowerCase().includes(queryLower)) ||
        (cell.valB && cell.valB.toLowerCase().includes(queryLower))
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Synchronize paired <tr> row heights across left & right split table panes
   * so multiline wrapped cells stay strictly aligned horizontally.
   */
  let syncHeightRaf = 0;
  function syncSplitTableRowHeightsNow() {
    if (syncHeightRaf) {
      cancelAnimationFrame(syncHeightRaf);
      syncHeightRaf = 0;
    }
    const leftTable = el.diffRenderRoot.querySelector('table[data-pane="left"]');
    const rightTable = el.diffRenderRoot.querySelector('table[data-pane="right"]');
    if (!leftTable || !rightTable) return;

    const leftRows = leftTable.querySelectorAll('tr[data-sync-row]');
    const rightRows = rightTable.querySelectorAll('tr[data-sync-row]');
    const count = Math.min(leftRows.length, rightRows.length);

    // Step 1: reset explicit heights to measure natural wrapped content height
    for (let i = 0; i < count; i++) {
      leftRows[i].style.height = '';
      rightRows[i].style.height = '';
    }
    // Step 2: batch read natural heights
    const heights = new Array(count);
    for (let i = 0; i < count; i++) {
      heights[i] = Math.max(leftRows[i].offsetHeight, rightRows[i].offsetHeight);
    }
    // Step 3: batch write unified heights
    for (let i = 0; i < count; i++) {
      const h = `${heights[i]}px`;
      leftRows[i].style.height = h;
      rightRows[i].style.height = h;
    }
    if (global.DiffMinimap) {
      global.DiffMinimap.scheduleRedraw();
    }
  }

  function syncSplitTableRowHeights() {
    if (syncHeightRaf) cancelAnimationFrame(syncHeightRaf);
    syncHeightRaf = requestAnimationFrame(() => {
      syncHeightRaf = 0;
      syncSplitTableRowHeightsNow();
    });
  }

  // =========================================================
  // Element-Relative Viewport Anchor Capture & Restoration
  // =========================================================
  let lastSearchOriginAnchor = null;

  function escapeAttrVal(val) {
    const s = String(val);
    if (typeof global.CSS !== 'undefined' && typeof global.CSS.escape === 'function') {
      return global.CSS.escape(s);
    }
    return s.replace(/["\\]/g, '\\$&');
  }

  function getViewportScrollers() {
    if (!el.diffRenderRoot) {
      return { primary: null, secondary: null, kind: null };
    }
    const splitLeft = el.diffRenderRoot.querySelector('#splitLeftPane');
    if (splitLeft) {
      const splitRight = el.diffRenderRoot.querySelector('#splitRightPane');
      return { primary: splitLeft, secondary: splitRight || null, kind: 'split-table' };
    }
    const unified = el.diffRenderRoot.querySelector('#unifiedScrollContainer');
    if (unified) {
      return { primary: unified, secondary: null, kind: 'unified-table' };
    }
    const docScroll = el.diffRenderRoot.querySelector('.doc-scroll');
    if (docScroll) {
      return { primary: docScroll, secondary: null, kind: 'doc' };
    }
    const textScroll = el.diffRenderRoot.querySelector('.text-diff-scroll');
    if (textScroll) {
      return { primary: textScroll, secondary: null, kind: 'text' };
    }
    return { primary: null, secondary: null, kind: null };
  }

  function buildAnchorRecord(anchorEl, primary, scrollerRect, scrollTop, scrollLeft, secondaryScrollLeft) {
    if (!anchorEl) {
      return {
        attrName: null,
        attrVal: null,
        parentItemIndex: null,
        pairIdx: null,
        itemIndex: null,
        offsetTop: 0,
        scrollTop,
        scrollLeft,
        secondaryScrollLeft,
      };
    }
    const hasPair = anchorEl.hasAttribute('data-pair-idx');
    const attrName = hasPair ? 'data-pair-idx' : 'data-item-index';
    const attrVal = anchorEl.getAttribute(attrName);
    const parentItemEl = hasPair ? anchorEl.closest('[data-item-index]') : null;
    const parentItemIndex =
      parentItemEl && primary.contains(parentItemEl)
        ? parentItemEl.getAttribute('data-item-index')
        : null;

    const rawPair = hasPair ? parseInt(attrVal, 10) : NaN;
    const rawItem =
      attrName === 'data-item-index'
        ? parseInt(attrVal, 10)
        : parentItemIndex != null
        ? parseInt(parentItemIndex, 10)
        : NaN;

    const anchorRect = anchorEl.getBoundingClientRect();
    return {
      attrName,
      attrVal,
      parentItemIndex,
      pairIdx: Number.isFinite(rawPair) ? rawPair : null,
      itemIndex: Number.isFinite(rawItem) ? rawItem : null,
      offsetTop: anchorRect.top - scrollerRect.top,
      scrollTop,
      scrollLeft,
      secondaryScrollLeft,
    };
  }

  function captureViewportAnchor() {
    const { primary, secondary, kind } = getViewportScrollers();
    if (!primary || el.diffRenderRoot.classList.contains('hidden')) return null;

    const scrollerRect = primary.getBoundingClientRect();
    if (scrollerRect.height <= 0) return null;

    const scrollTop =
      primary.scrollTop === 0 && secondary && secondary.scrollTop > 0
        ? (primary.scrollTop = secondary.scrollTop)
        : primary.scrollTop;
    const scrollLeft = primary.scrollLeft;
    const secondaryScrollLeft = secondary ? secondary.scrollLeft : null;

    let stickyHeaderOffset = 0;
    if (kind === 'split-table' || kind === 'unified-table') {
      const thead = primary.querySelector('table.diff-grid > thead');
      if (thead) {
        stickyHeaderOffset = thead.getBoundingClientRect().height || thead.offsetHeight || 0;
      }
    }

    // Priority 1: Active search context row or active hit's closest [data-pair-idx], [data-item-index]
    // if currently visible inside primary's viewport
    let activeCandidate = null;
    const activeRowInPrimary = primary.querySelector('.search-context-row-active');
    if (activeRowInPrimary) {
      activeCandidate =
        activeRowInPrimary.hasAttribute('data-pair-idx') ||
        activeRowInPrimary.hasAttribute('data-item-index')
          ? activeRowInPrimary
          : activeRowInPrimary.closest('[data-pair-idx], [data-item-index]');
    }
    if (!activeCandidate) {
      const activeMark = el.diffRenderRoot.querySelector('mark.kw-hit-active');
      if (activeMark) {
        const markOwner = activeMark.closest('[data-pair-idx], [data-item-index]');
        if (markOwner && primary.contains(markOwner)) {
          activeCandidate = markOwner;
        } else if (markOwner && kind === 'split-table' && markOwner.hasAttribute('data-pair-idx')) {
          const pIdx = markOwner.getAttribute('data-pair-idx');
          activeCandidate = primary.querySelector(`tr[data-pair-idx="${escapeAttrVal(pIdx)}"]`);
        }
      }
    }

    if (activeCandidate && primary.contains(activeCandidate)) {
      const rect = activeCandidate.getBoundingClientRect();
      const topThreshold = scrollerRect.top + Math.max(24, stickyHeaderOffset);
      if (
        rect.height > 0 &&
        rect.bottom > topThreshold &&
        rect.top < scrollerRect.bottom - 16
      ) {
        return buildAnchorRecord(
          activeCandidate,
          primary,
          scrollerRect,
          scrollTop,
          scrollLeft,
          secondaryScrollLeft
        );
      }
    }

    // Priority 2: First visible [data-pair-idx] or [data-item-index] inside primary
    // whose rect.bottom > scrollerRect.top + stickyHeaderOffset + 8
    const minVisibleBottom = scrollerRect.top + stickyHeaderOffset + 8;
    let candidates;
    if (kind === 'split-table' || kind === 'unified-table') {
      candidates = primary.querySelectorAll('tbody > tr[data-pair-idx]');
    } else if (kind === 'doc') {
      candidates = primary.querySelectorAll('.doc-container > [data-item-index]');
    } else {
      candidates = primary.querySelectorAll('tbody > tr[data-item-index], [data-pair-idx], [data-item-index]');
    }

    for (let i = 0; i < candidates.length; i++) {
      const node = candidates[i];
      const rect = node.getBoundingClientRect();
      if (rect.height <= 0) continue;
      if (rect.bottom > minVisibleBottom && rect.top < scrollerRect.bottom) {
        if (kind === 'doc' && rect.top < scrollerRect.top) {
          const innerRows = node.querySelectorAll('tbody > tr[data-pair-idx]');
          for (let j = 0; j < innerRows.length; j++) {
            const rRect = innerRows[j].getBoundingClientRect();
            if (rRect.height > 0 && rRect.bottom > minVisibleBottom && rRect.top < scrollerRect.bottom) {
              return buildAnchorRecord(
                innerRows[j],
                primary,
                scrollerRect,
                scrollTop,
                scrollLeft,
                secondaryScrollLeft
              );
            }
          }
        }
        return buildAnchorRecord(
          node,
          primary,
          scrollerRect,
          scrollTop,
          scrollLeft,
          secondaryScrollLeft
        );
      }
    }

    return buildAnchorRecord(
      null,
      primary,
      scrollerRect,
      scrollTop,
      scrollLeft,
      secondaryScrollLeft
    );
  }

  function restoreViewportAnchor(anchor) {
    if (!anchor) return;
    if (syncHeightRaf) {
      syncSplitTableRowHeightsNow();
    }

    const { primary, secondary } = getViewportScrollers();
    if (!primary) return;

    let targetEl = null;
    if (anchor.attrName && anchor.attrVal != null) {
      const escapedVal = escapeAttrVal(anchor.attrVal);
      if (anchor.parentItemIndex != null) {
        const escapedParent = escapeAttrVal(anchor.parentItemIndex);
        targetEl =
          primary.querySelector(
            `[data-item-index="${escapedParent}"] [${anchor.attrName}="${escapedVal}"]`
          ) || primary.querySelector(`[data-item-index="${escapedParent}"]`);
      } else {
        targetEl = primary.querySelector(`[${anchor.attrName}="${escapedVal}"]`);
      }
    }

    let nextTop;
    if (targetEl) {
      const curOffset =
        targetEl.getBoundingClientRect().top - primary.getBoundingClientRect().top;
      nextTop = Math.max(0, primary.scrollTop + (curOffset - anchor.offsetTop));
    } else {
      nextTop = Math.max(0, anchor.scrollTop || 0);
    }

    const nextLeft = Math.max(0, anchor.scrollLeft || 0);
    if (typeof primary.scrollTo === 'function') {
      primary.scrollTo({ top: nextTop, left: nextLeft, behavior: 'instant' });
    }
    primary.scrollTop = nextTop;
    primary.scrollLeft = nextLeft;
    if (secondary) {
      const secLeft = Math.max(
        0,
        anchor.secondaryScrollLeft != null ? anchor.secondaryScrollLeft : nextLeft
      );
      if (typeof secondary.scrollTo === 'function') {
        secondary.scrollTo({ top: primary.scrollTop, left: secLeft, behavior: 'instant' });
      }
      secondary.scrollTop = primary.scrollTop;
      secondary.scrollLeft = secLeft;
    }

    if (global.DiffMinimap) {
      global.DiffMinimap.scheduleRedraw();
    }
  }

  function bindColumnResizers(rootContainer, tableDiff, visibleCols) {
    const resizers = rootContainer.querySelectorAll('.col-resizer');
    resizers.forEach((handle) => {
      const colKey = parseInt(handle.getAttribute('data-col-key'), 10);

      handle.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        state.customColWidths.delete(colKey);
        state.isFitWidthActive = false;
        el.zoomFitBtn.classList.remove('active');
        const fresh = computeColumnWidths(tableDiff, visibleCols).get(colKey) || 180;
        const z = state.zoomLevel || 1;
        rootContainer.querySelectorAll(`col[data-col-key="${colKey}"]`).forEach((c) => {
          c.setAttribute('data-base-width', String(fresh));
          c.style.width = `${Math.max(22, Math.floor(fresh * z))}px`;
        });
        syncExplicitTableTotalWidths();
        if (state.layout === 'split') syncSplitTableRowHeights();
        else if (global.DiffMinimap) global.DiffMinimap.scheduleRedraw();
      });

      handle.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const colEls = rootContainer.querySelectorAll(`col[data-col-key="${colKey}"]`);
        if (colEls.length === 0) return;
        const startX = e.clientX;
        const zoomFactor = state.zoomLevel || 1;
        const startBaseWidth =
          parseFloat(colEls[0].getAttribute('data-base-width')) ||
          Math.round((parseInt(colEls[0].style.width, 10) || 160) / zoomFactor);
        handle.classList.add('resizing');
        state.isFitWidthActive = false;
        el.zoomFitBtn.classList.remove('active');

        function onMove(ev) {
          const newBaseW = Math.max(52, Math.round(startBaseWidth + (ev.clientX - startX) / zoomFactor));
          const scaledPx = Math.max(22, Math.floor(newBaseW * zoomFactor));
          state.customColWidths.set(colKey, newBaseW);
          colEls.forEach((c) => {
            c.setAttribute('data-base-width', String(newBaseW));
            c.style.width = `${scaledPx}px`;
          });
          syncExplicitTableTotalWidths();
        }

        function onUp() {
          handle.classList.remove('resizing');
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          if (state.layout === 'split') syncSplitTableRowHeights();
          else if (global.DiffMinimap) global.DiffMinimap.scheduleRedraw();
        }

        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
    });
  }

  // =========================================================
  // View-Only Column Visibility & Drag-to-Reorder Management
  // (Strictly in-memory display transform — NEVER modifies source files)
  // =========================================================
  function syncIgnoreAutoSeqUI(enabled) {
    state.ignoreAutoSequence = Boolean(enabled);
    if (el.ignoreSeqToggle) el.ignoreSeqToggle.checked = state.ignoreAutoSequence;
    if (el.ignoreSeqChip) el.ignoreSeqChip.classList.toggle('checked', state.ignoreAutoSequence);
  }

  function getActiveSheetColConfig(tableDiff) {
    const total = tableDiff && tableDiff.columns ? tableDiff.columns.length : 0;
    const sheetIdx = state.activeSheetIndex;
    let cfg = state.sheetColConfigs.get(sheetIdx);
    if (!cfg) {
      cfg = {
        order: Array.from({ length: total }, (_, i) => i),
        hidden: new Set(),
        ignored: new Set(),
      };
      state.sheetColConfigs.set(sheetIdx, cfg);
      return cfg;
    }

    if (!(cfg.hidden instanceof Set)) {
      cfg.hidden = new Set(Array.isArray(cfg.hidden) ? cfg.hidden : []);
    }
    if (!(cfg.ignored instanceof Set)) {
      cfg.ignored = new Set(Array.isArray(cfg.ignored) ? cfg.ignored : []);
    }

    // Reconcile order array if column count changed (e.g. toggling hasHeader)
    const validOrder = cfg.order.filter((k) => Number.isInteger(k) && k >= 0 && k < total);
    const seen = new Set(validOrder);
    for (let i = 0; i < total; i++) {
      if (!seen.has(i)) validOrder.push(i);
    }
    cfg.order = validOrder;
    for (const h of Array.from(cfg.hidden)) {
      if (h < 0 || h >= total) cfg.hidden.delete(h);
    }
    for (const ig of Array.from(cfg.ignored)) {
      if (ig < 0 || ig >= total) cfg.ignored.delete(ig);
    }
    return cfg;
  }

  function isDefaultColOrder(order) {
    for (let i = 0; i < order.length; i++) {
      if (order[i] !== i) return false;
    }
    return true;
  }

  function serializeSheetColConfigs() {
    const obj = {};
    state.sheetColConfigs.forEach((cfg, sheetIdx) => {
      const ignoredArr = Array.from(cfg.ignored || []);
      if (cfg.hidden.size > 0 || ignoredArr.length > 0 || !isDefaultColOrder(cfg.order)) {
        obj[sheetIdx] = {
          order: cfg.order.slice(),
          hidden: Array.from(cfg.hidden),
          ignored: ignoredArr,
        };
      }
    });
    return obj;
  }

  function hydrateSheetColConfigs(rawObj) {
    state.sheetColConfigs.clear();
    if (!rawObj || typeof rawObj !== 'object') return;
    for (const key of Object.keys(rawObj)) {
      const idx = parseInt(key, 10);
      const item = rawObj[key];
      if (!Number.isFinite(idx) || !item) continue;
      state.sheetColConfigs.set(idx, {
        order: Array.isArray(item.order) ? item.order.slice() : [],
        hidden: new Set(Array.isArray(item.hidden) ? item.hidden : []),
        ignored: new Set(Array.isArray(item.ignored) ? item.ignored : []),
      });
    }
  }

  function persistCurrentViewPrefsToHistory() {
    if (global.HistoryStore && state.leftDoc && state.rightDoc && state.currentResult) {
      global.HistoryStore.recordComparison(state.leftDoc, state.rightDoc, state.currentResult, {
        layout: state.layout,
        docView: state.docView,
        zoom: state.zoomLevel,
        ignoreAutoSequence: state.ignoreAutoSequence,
        colConfigs: serializeSheetColConfigs(),
      });
    }
  }

  function applyColViewChange() {
    closeColContextMenu();
    recomputeAndRender(
      false,
      false,
      !state.searchQuery
        ? { preserveViewport: true }
        : { preserveHitIndex: getActiveSearchHitIndex() }
    );
    if (!el.colManagerPopover.classList.contains('hidden') && state.currentResult && state.currentResult.mode === 'table') {
      renderColManagerPopoverList(state.currentResult);
    }
    persistCurrentViewPrefsToHistory();
  }

  function setColumnManualHidden(colKey, hide) {
    if (!state.currentResult || state.currentResult.mode !== 'table') return;
    const cfg = getActiveSheetColConfig(state.currentResult);
    if (hide) cfg.hidden.add(colKey);
    else cfg.hidden.delete(colKey);
    applyColViewChange();
  }

  function setColumnDiffIgnored(colKey, shouldIgnore) {
    if (!state.currentResult || state.currentResult.mode !== 'table') return;
    const tableDiff = state.currentResult;
    const cfg = getActiveSheetColConfig(tableDiff);
    const col = tableDiff.columns[colKey];
    if (!col) return;

    if (shouldIgnore) {
      if (col.isAutoSequence) {
        syncIgnoreAutoSeqUI(true);
      } else {
        cfg.ignored.add(colKey);
      }
    } else {
      cfg.ignored.delete(colKey);
      if (col.isAutoSequence && state.ignoreAutoSequence) {
        syncIgnoreAutoSeqUI(false);
      }
    }
    applyColViewChange();
  }

  function keepOnlyColumnAndDiffs(colKey) {
    if (!state.currentResult || state.currentResult.mode !== 'table') return;
    const cfg = getActiveSheetColConfig(state.currentResult);
    cfg.hidden.clear();
    state.currentResult.columns.forEach((c) => {
      if (c.colKey !== colKey && !c.hasDiff) {
        cfg.hidden.add(c.colKey);
      }
    });
    applyColViewChange();
  }

  function resetSheetColumns(resetHidden, resetOrder, resetIgnored) {
    if (!state.currentResult || state.currentResult.mode !== 'table') return;
    const cfg = getActiveSheetColConfig(state.currentResult);
    if (resetHidden) cfg.hidden.clear();
    if (resetOrder) {
      cfg.order = Array.from({ length: state.currentResult.columns.length }, (_, i) => i);
    }
    if (resetIgnored && cfg.ignored) {
      cfg.ignored.clear();
    }
    applyColViewChange();
  }

  function reorderColumnToTarget(dragColKey, targetColKey, insertAfter) {
    if (!state.currentResult || state.currentResult.mode !== 'table') return;
    if (dragColKey === targetColKey) return;
    const cfg = getActiveSheetColConfig(state.currentResult);
    const nextOrder = cfg.order.filter((k) => k !== dragColKey);
    const targetPos = nextOrder.indexOf(targetColKey);
    if (targetPos === -1) return;
    nextOrder.splice(insertAfter ? targetPos + 1 : targetPos, 0, dragColKey);
    cfg.order = nextOrder;
    applyColViewChange();
  }

  function moveVisibleColumnStep(colKey, mode, visibleCols) {
    if (!state.currentResult || state.currentResult.mode !== 'table') return;
    const cfg = getActiveSheetColConfig(state.currentResult);
    if (mode === 'first') {
      cfg.order = [colKey].concat(cfg.order.filter((k) => k !== colKey));
      applyColViewChange();
      return;
    }
    if (mode === 'last') {
      cfg.order = cfg.order.filter((k) => k !== colKey).concat([colKey]);
      applyColViewChange();
      return;
    }
    const visKeys = visibleCols.map((c) => c.colKey);
    const curVisIdx = visKeys.indexOf(colKey);
    if (curVisIdx === -1) return;
    if (mode === 'left' && curVisIdx > 0) {
      reorderColumnToTarget(colKey, visKeys[curVisIdx - 1], false);
    } else if (mode === 'right' && curVisIdx < visKeys.length - 1) {
      reorderColumnToTarget(colKey, visKeys[curVisIdx + 1], true);
    }
  }

  function moveColumnInManagerOrder(colKey, delta) {
    if (!state.currentResult || state.currentResult.mode !== 'table') return;
    const cfg = getActiveSheetColConfig(state.currentResult);
    const pos = cfg.order.indexOf(colKey);
    const targetPos = pos + delta;
    if (pos < 0 || targetPos < 0 || targetPos >= cfg.order.length) return;
    const copy = cfg.order.slice();
    const tmp = copy[pos];
    copy[pos] = copy[targetPos];
    copy[targetPos] = tmp;
    cfg.order = copy;
    applyColViewChange();
  }

  function updateColManagerButtonBadge(tableDiff, visibleCount) {
    const total = tableDiff.columns.length;
    const cfg = getActiveSheetColConfig(tableDiff);
    const hasManualIgnored = Boolean(cfg.ignored && cfg.ignored.size > 0);
    const isCustom = cfg.hidden.size > 0 || hasManualIgnored || !isDefaultColOrder(cfg.order);
    el.colManagerCount.textContent = `(${visibleCount}/${total})`;
    el.colManagerBtn.classList.toggle('customized', isCustom);
  }

  function positionColManagerPopover() {
    if (!el.colManagerPopover || el.colManagerPopover.classList.contains('hidden')) return;
    el.colManagerPopover.style.left = '';
    el.colManagerPopover.style.right = '';
    const rect = el.colManagerPopover.getBoundingClientRect();
    const anchorRect = el.colManagerAnchor
      ? el.colManagerAnchor.getBoundingClientRect()
      : rect;
    const margin = 8;
    if (rect.left < margin) {
      el.colManagerPopover.style.right = 'auto';
      el.colManagerPopover.style.left = `${Math.round(margin - anchorRect.left)}px`;
    } else if (rect.right > window.innerWidth - margin) {
      el.colManagerPopover.style.left = 'auto';
      el.colManagerPopover.style.right = `${Math.round(anchorRect.right - (window.innerWidth - margin))}px`;
    }
  }

  function renderColManagerPopoverList(tableDiff) {
    if (!tableDiff || !el.colManagerList) return;
    const cfg = getActiveSheetColConfig(tableDiff);
    const total = cfg.order.length;

    let html = '';
    cfg.order.forEach((colKey, idx) => {
      const col = tableDiff.columns[colKey];
      if (!col) return;
      const isHidden = cfg.hidden.has(colKey);
      const isAutoSeqIgnored = Boolean(col.isAutoSequence && state.ignoreAutoSequence);
      const isManualIgnored = cfg.ignored.has(colKey);
      const isColIgnored = Boolean(col.isIgnored) || isAutoSeqIgnored || isManualIgnored;
      const dot = !isColIgnored && col.hasDiff ? '<span class="col-diff-dot" title="该列存在差异"></span>' : '';
      const ignoreBtnTitle = isColIgnored
        ? '已忽略该列差异（点击恢复检测差异）'
        : '忽略此列差异（不计入修改统计）';
      html += `<div class="col-manager-row ${isHidden ? 'is-hidden-col' : ''}" data-mgr-col="${colKey}">
        <label class="col-mgr-check" title="${escapeHtml(col.title)}">
          <input type="checkbox" data-mgr-toggle="${colKey}" ${isHidden ? '' : 'checked'} />
          <span class="col-letter">${col.letter}</span>
          ${dot}
          <span class="col-mgr-label">${escapeHtml(col.title)}</span>
        </label>
        <button type="button" class="col-mgr-ignore-btn ${isColIgnored ? 'active' : ''}" data-mgr-ignore="${colKey}" title="${ignoreBtnTitle}">${isColIgnored ? '已忽略' : '忽略差异'}</button>
        <div class="col-mgr-move-btns">
          <button type="button" class="col-mgr-move-btn" data-mgr-up="${colKey}" ${idx === 0 ? 'disabled' : ''} title="向前移动一列">↑</button>
          <button type="button" class="col-mgr-move-btn" data-mgr-down="${colKey}" ${idx === total - 1 ? 'disabled' : ''} title="向后移动一列">↓</button>
        </div>
      </div>`;
    });

    el.colManagerList.innerHTML = html;

    el.colManagerList.querySelectorAll('[data-mgr-toggle]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const k = parseInt(cb.getAttribute('data-mgr-toggle'), 10);
        setColumnManualHidden(k, !cb.checked);
      });
    });

    el.colManagerList.querySelectorAll('[data-mgr-ignore]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const k = parseInt(btn.getAttribute('data-mgr-ignore'), 10);
        const col = tableDiff.columns[k];
        if (!col) return;
        const isIgnoredNow =
          Boolean(col.isIgnored) ||
          Boolean(col.isAutoSequence && state.ignoreAutoSequence) ||
          cfg.ignored.has(k);
        setColumnDiffIgnored(k, !isIgnoredNow);
      });
    });

    el.colManagerList.querySelectorAll('[data-mgr-up]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const k = parseInt(btn.getAttribute('data-mgr-up'), 10);
        moveColumnInManagerOrder(k, -1);
      });
    });

    el.colManagerList.querySelectorAll('[data-mgr-down]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const k = parseInt(btn.getAttribute('data-mgr-down'), 10);
        moveColumnInManagerOrder(k, 1);
      });
    });

    positionColManagerPopover();
  }

  function closeColContextMenu() {
    if (el.colContextMenu) {
      el.colContextMenu.classList.add('hidden');
      el.colContextMenu.innerHTML = '';
    }
  }

  function openColContextMenu(clientX, clientY, col, tableDiff, visibleCols) {
    if (!el.colContextMenu) return;
    closeGotoLinePopover();
    const cfg = getActiveSheetColConfig(tableDiff);
    const visKeys = visibleCols.map((c) => c.colKey);
    const visIdx = visKeys.indexOf(col.colKey);
    const isAutoSeqIgnored = Boolean(col.isAutoSequence && state.ignoreAutoSequence);
    const isManualIgnored = cfg.ignored.has(col.colKey);
    const isColIgnored = Boolean(col.isIgnored) || isAutoSeqIgnored || isManualIgnored;
    const hasCustom =
      cfg.hidden.size > 0 || cfg.ignored.size > 0 || !isDefaultColOrder(cfg.order);
    const shortTitle = col.title.length > 14 ? col.title.slice(0, 14) + '…' : col.title;

    el.colContextMenu.innerHTML = `
      <button type="button" class="col-ctx-item" data-ctx-act="toggleIgnore">
        <span>${isColIgnored ? '✓ 恢复检测此列差异' : '⊘ 忽略此列差异（不计入修改）'}</span>
      </button>
      <div class="col-ctx-sep"></div>
      <button type="button" class="col-ctx-item" data-ctx-act="hide">
        <span>隐藏列 [${col.letter}] ${escapeHtml(shortTitle)}</span>
      </button>
      <button type="button" class="col-ctx-item" data-ctx-act="onlyThisAndDiff">
        <span>仅保留此列与差异列</span>
      </button>
      <div class="col-ctx-sep"></div>
      <button type="button" class="col-ctx-item" data-ctx-act="moveLeft" ${visIdx <= 0 ? 'disabled' : ''}>
        <span>← 向左移动一列</span>
      </button>
      <button type="button" class="col-ctx-item" data-ctx-act="moveRight" ${visIdx < 0 || visIdx >= visKeys.length - 1 ? 'disabled' : ''}>
        <span>→ 向右移动一列</span>
      </button>
      <button type="button" class="col-ctx-item" data-ctx-act="moveFirst" ${visIdx <= 0 ? 'disabled' : ''}>
        <span>⇤ 移至最左侧</span>
      </button>
      <button type="button" class="col-ctx-item" data-ctx-act="moveLast" ${visIdx < 0 || visIdx >= visKeys.length - 1 ? 'disabled' : ''}>
        <span>⇥ 移至最右侧</span>
      </button>
      <div class="col-ctx-sep"></div>
      <button type="button" class="col-ctx-item" data-ctx-act="resetAll" ${hasCustom ? '' : 'disabled'}>
        <span>↺ 显示全部列并重置顺序</span>
      </button>
    `;

    el.colContextMenu.classList.remove('hidden');
    const menuW = el.colContextMenu.offsetWidth || 220;
    const menuH = el.colContextMenu.offsetHeight || 260;
    const left = Math.max(6, Math.min(window.innerWidth - menuW - 6, clientX));
    const top = Math.max(6, Math.min(window.innerHeight - menuH - 6, clientY));
    el.colContextMenu.style.left = `${left}px`;
    el.colContextMenu.style.top = `${top}px`;

    el.colContextMenu.querySelectorAll('[data-ctx-act]').forEach((item) => {
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        const act = item.getAttribute('data-ctx-act');
        if (act === 'toggleIgnore') setColumnDiffIgnored(col.colKey, !isColIgnored);
        else if (act === 'hide') setColumnManualHidden(col.colKey, true);
        else if (act === 'onlyThisAndDiff') keepOnlyColumnAndDiffs(col.colKey);
        else if (act === 'moveLeft') moveVisibleColumnStep(col.colKey, 'left', visibleCols);
        else if (act === 'moveRight') moveVisibleColumnStep(col.colKey, 'right', visibleCols);
        else if (act === 'moveFirst') moveVisibleColumnStep(col.colKey, 'first', visibleCols);
        else if (act === 'moveLast') moveVisibleColumnStep(col.colKey, 'last', visibleCols);
        else if (act === 'resetAll') resetSheetColumns(true, true, true);
      });
    });
  }

  function bindColumnHeaderInteractions(rootContainer, tableDiff, visibleCols) {
    // 0. Click '#' corner header (th.rownum-col) to open Go-to-Row popover
    rootContainer.querySelectorAll('th.rownum-col').forEach((th) => {
      th.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openGotoLinePopover();
      });
    });

    // 1. Quick hide '✕' button on column header
    rootContainer.querySelectorAll('.col-hide-btn').forEach((btn) => {
      btn.addEventListener('mousedown', (e) => e.stopPropagation());
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const colKey = parseInt(btn.getAttribute('data-hide-col'), 10);
        setColumnManualHidden(colKey, true);
      });
    });

    // 2. Right-click context menu & Mouse drag-to-reorder on column headers
    const colMap = new Map(visibleCols.map((c) => [c.colKey, c]));

    rootContainer.querySelectorAll('th.draggable-col-th').forEach((th) => {
      const colKey = parseInt(th.getAttribute('data-th-col-key'), 10);
      const colObj = colMap.get(colKey);
      if (!colObj) return;

      th.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openColContextMenu(e.clientX, e.clientY, colObj, tableDiff, visibleCols);
      });

      th.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        if (e.target.closest('.col-resizer') || e.target.closest('.col-hide-btn')) return;
        closeColContextMenu();

        const startX = e.clientX;
        const startY = e.clientY;
        const ownerTable = th.closest('table.diff-grid');
        const scrollPane = th.closest('.table-split-pane, .table-unified-scroll');
        let dragging = false;
        let ghostEl = null;
        let dropTargetKey = null;
        let dropInsertAfter = false;

        function clearIndicators() {
          rootContainer.querySelectorAll('th.drop-before, th.drop-after').forEach((n) => {
            n.classList.remove('drop-before', 'drop-after');
          });
        }

        function onMove(ev) {
          if (!dragging) {
            if (Math.abs(ev.clientX - startX) < 6 && Math.abs(ev.clientY - startY) < 6) return;
            dragging = true;
            rootContainer.querySelectorAll(`th[data-th-col-key="${colKey}"]`).forEach((n) => {
              n.classList.add('col-dragging-source');
            });
            ghostEl = document.createElement('div');
            ghostEl.className = 'col-drag-ghost';
            ghostEl.innerHTML = `<span class="col-letter">${colObj.letter}</span><span>${escapeHtml(colObj.title)}</span>`;
            document.body.appendChild(ghostEl);
          }

          ghostEl.style.left = `${ev.clientX + 12}px`;
          ghostEl.style.top = `${ev.clientY + 12}px`;

          // Auto-scroll horizontally when dragging near left/right edge of table pane
          if (scrollPane) {
            const pRect = scrollPane.getBoundingClientRect();
            if (ev.clientX < pRect.left + 42) {
              scrollPane.scrollLeft -= 14;
            } else if (ev.clientX > pRect.right - 42) {
              scrollPane.scrollLeft += 14;
            }
          }

          clearIndicators();
          dropTargetKey = null;

          if (!ownerTable) return;
          const siblingThs = Array.from(ownerTable.querySelectorAll('th.draggable-col-th'));
          let bestTh = null;
          let bestDist = Infinity;

          for (const candidate of siblingThs) {
            const r = candidate.getBoundingClientRect();
            if (ev.clientX >= r.left && ev.clientX <= r.right) {
              bestTh = candidate;
              break;
            }
            const center = (r.left + r.right) / 2;
            const dist = Math.abs(ev.clientX - center);
            if (dist < bestDist) {
              bestDist = dist;
              bestTh = candidate;
            }
          }

          if (bestTh) {
            const tKey = parseInt(bestTh.getAttribute('data-th-col-key'), 10);
            if (tKey !== colKey) {
              const r = bestTh.getBoundingClientRect();
              dropTargetKey = tKey;
              dropInsertAfter = ev.clientX > (r.left + r.right) / 2;
              const cls = dropInsertAfter ? 'drop-after' : 'drop-before';
              rootContainer.querySelectorAll(`th[data-th-col-key="${tKey}"]`).forEach((n) => {
                n.classList.add(cls);
              });
            }
          }
        }

        function onUp() {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          clearIndicators();
          rootContainer.querySelectorAll('.col-dragging-source').forEach((n) => {
            n.classList.remove('col-dragging-source');
          });
          if (ghostEl) {
            ghostEl.remove();
            ghostEl = null;
          }
          if (dragging && dropTargetKey != null && dropTargetKey !== colKey) {
            reorderColumnToTarget(colKey, dropTargetKey, dropInsertAfter);
          }
        }

        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
    });
  }

  /**
   * Build HTML table string for either unified or single side of split table.
   */
  function buildTableHtml(
    tableDiff,
    visibleCols,
    widthsMap,
    modeSide,
    query,
    allowColOps,
    forceAllRows,
    pinnedPairIdxOverride
  ) {
    const z = state.zoomLevel || 1;
    const rowNumWidth = modeSide === 'unified' ? 78 : 52;
    const scaledRowNumW = Math.max(20, Math.floor(rowNumWidth * z));
    let totalTablePx = scaledRowNumW;
    let colgroup = `<colgroup><col data-rownum-col="1" data-base-width="${rowNumWidth}" style="width:${scaledRowNumW}px;" />`;
    for (const col of visibleCols) {
      const w = widthsMap.get(col.colKey) || 180;
      const scaledW = Math.max(22, Math.floor(w * z));
      totalTablePx += scaledW;
      colgroup += `<col data-col-key="${col.colKey}" data-base-width="${w}" style="width:${scaledW}px;" />`;
    }
    colgroup += '</colgroup>';

    const rnTitleAttr = allowColOps ? ' title="点击跳转到指定行"' : '';
    const theadStyleAttr = allowColOps ? ' style="position:sticky;top:0;z-index:6;"' : '';
    let thead = `<thead${theadStyleAttr}><tr data-sync-row="head"><th class="rownum-col col-rownum"${rnTitleAttr}>#</th>`;
    for (const col of visibleCols) {
      const isIgnored = Boolean(col.isIgnored);
      const dot = !isIgnored && col.hasDiff ? '<span class="col-diff-dot" title="该列存在差异"></span>' : '';
      const ignoredTag = isIgnored
        ? '<span class="col-ignored-tag" title="该列差异已忽略，不计入修改统计">忽略差异</span>'
        : '';
      const statusBadge =
        col.status === 'left-only'
          ? '<span class="slot-tag left" style="font-size:10px;padding:0 4px;">删列</span>'
          : col.status === 'right-only'
          ? '<span class="slot-tag right" style="font-size:10px;padding:0 4px;">新列</span>'
          : '';
      const thClasses = [];
      if (allowColOps) thClasses.push('draggable-col-th');
      if (isIgnored) thClasses.push('col-is-ignored');
      const dragCls = thClasses.length > 0 ? `class="${thClasses.join(' ')}"` : '';
      const thKeyAttr = allowColOps ? `data-th-col-key="${col.colKey}"` : '';
      const tipSuffix = allowColOps
        ? '（按住左右拖动可移动列，右键更多操作，拖右边缘调宽；不修改源文件）'
        : '';
      const hideBtnHtml = allowColOps
        ? `<button type="button" class="col-hide-btn" data-hide-col="${col.colKey}" title="隐藏此列（不修改源文件）">✕</button>`
        : '';

      thead += `<th ${dragCls} ${thKeyAttr} title="${escapeHtml(col.title)}${tipSuffix}">
        <div class="th-inner">
          <span class="col-letter">${col.letter}</span>
          ${dot}
          ${statusBadge}
          <span class="col-title">${renderTextWithQueryHighlight(col.title, query)}</span>
          ${ignoredTag}
          ${hideBtnHtml}
        </div>
        <div class="col-resizer" data-col-key="${col.colKey}"></div>
      </th>`;
    }
    thead += '</tr></thead>';

    const queryLower = query ? query.toLowerCase() : '';
    const isFilterMode = state.searchMode === 'filter';
    const rows = tableDiff.rows;
    const keepRow = new Uint8Array(rows.length);

    if (forceAllRows) {
      keepRow.fill(1);
    } else if (isFilterMode && queryLower) {
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (state.onlyDiff && r.status === 'equal') continue;
        if (!rowMatchesQuery(r.cells, queryLower, visibleCols)) continue;
        keepRow[i] = 1;
      }
    } else if (!state.onlyDiff) {
      // Locate mode (default): keep all surrounding rows visible in full context!
      keepRow.fill(1);
    } else {
      // Locate mode (or empty query) + onlyDiff ON: keep diff rows PLUS any search-matching or pinned row with ±2 neighboring context rows
      const TABLE_LOCATE_CTX = 2;
      const pinnedPairIdx =
        typeof pinnedPairIdxOverride === 'number'
          ? pinnedPairIdxOverride
          : allowColOps &&
            state.pinnedContextAnchor &&
            state.pinnedContextAnchor.mode === 'table' &&
            state.pinnedContextAnchor.sheetIdx === state.activeSheetIndex &&
            typeof state.pinnedContextAnchor.pairIdx === 'number'
          ? state.pinnedContextAnchor.pairIdx
          : null;

      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (r.status !== 'equal') {
          keepRow[i] = 1;
        }
        if (
          (queryLower && rowMatchesQuery(r.cells, queryLower, visibleCols)) ||
          (pinnedPairIdx !== null && r.pairIndex === pinnedPairIdx)
        ) {
          const from = Math.max(0, i - TABLE_LOCATE_CTX);
          const to = Math.min(rows.length - 1, i + TABLE_LOCATE_CTX);
          for (let k = from; k <= to; k++) {
            keepRow[k] = 1;
          }
        }
      }
    }

    let tbody = '<tbody>';
    let renderedCount = 0;

    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
      if (!keepRow[rIdx]) continue;
      const row = rows[rIdx];
      renderedCount++;

      const isDiffRow = row.status !== 'equal';
      const diffAttr = isDiffRow ? `data-diff-anchor="${row.pairIndex}"` : '';
      const rowClass = `row-${row.status}`;

      let rowNumLabel = '';
      if (modeSide === 'unified') {
        const a = row.rowNumA != null ? row.rowNumA : '·';
        const b = row.rowNumB != null ? row.rowNumB : '·';
        rowNumLabel = a === b ? `${a}` : `${a}→${b}`;
      } else if (modeSide === 'left') {
        rowNumLabel = row.rowNumA != null ? `${row.rowNumA}` : '';
      } else {
        rowNumLabel = row.rowNumB != null ? `${row.rowNumB}` : '';
      }

      tbody += `<tr class="${rowClass}" data-sync-row="${row.pairIndex}" data-pair-idx="${row.pairIndex}" ${diffAttr}>`;
      tbody += `<td class="rownum-col col-rownum">${rowNumLabel}</td>`;

      const isMissingSide =
        (modeSide === 'left' && row.status === 'added') ||
        (modeSide === 'right' && row.status === 'removed');

      for (const col of visibleCols) {
        const cell = row.cells[col.colKey];
        if (isMissingSide) {
          tbody += '<td class="cell-missing-row"><div class="cell-body"></div></td>';
          continue;
        }

        let tdClass = '';
        let tdTitleAttr = '';
        let cellHtml = '';

        if (modeSide === 'left' && col.status === 'right-only') {
          tdClass = 'cell-missing-row';
        } else if (modeSide === 'right' && col.status === 'left-only') {
          tdClass = 'cell-missing-row';
        } else if (cell && cell.isIgnoredDiff) {
          tdClass = 'cell-ignored-diff';
          tdTitleAttr = ` title="已忽略此列差异：${escapeHtml(cell.valA || '空')} → ${escapeHtml(cell.valB || '空')}"`;
          if (modeSide === 'unified') {
            const hasA = Boolean(cell.valA);
            const hasB = Boolean(cell.valB);
            if (hasA && hasB) {
              cellHtml = `<span class="ignored-old-val">${renderTextWithQueryHighlight(cell.valA, query)}</span><span class="ignored-arrow"> → </span><span>${renderTextWithQueryHighlight(cell.valB, query)}</span>`;
            } else if (hasB) {
              cellHtml = `<span>${renderTextWithQueryHighlight(cell.valB, query)}</span>`;
            } else if (hasA) {
              cellHtml = `<span class="ignored-old-val">${renderTextWithQueryHighlight(cell.valA, query)}</span>`;
            }
          } else {
            cellHtml = renderTextWithQueryHighlight(
              modeSide === 'left' ? cell.valA : cell.valB,
              query
            );
          }
        } else if (modeSide === 'unified') {
          if (cell.status === 'modified') {
            tdClass = 'cell-modified';
            cellHtml = renderTokensHtml(cell.tokens, 'unified', query);
          } else if (cell.status === 'removed') {
            tdClass = 'cell-removed';
            cellHtml = renderTokensHtml(cell.tokens, 'unified', query);
          } else if (cell.status === 'added') {
            tdClass = 'cell-added';
            cellHtml = renderTokensHtml(cell.tokens, 'unified', query);
          } else {
            cellHtml = renderTextWithQueryHighlight(cell.valB || cell.valA, query);
          }
        } else if (modeSide === 'left') {
          if (cell.status === 'modified') {
            tdClass = 'cell-modified';
            cellHtml = renderTokensHtml(cell.tokens, 'left', query);
          } else if (cell.status === 'removed') {
            tdClass = 'cell-removed';
            cellHtml = renderTokensHtml(cell.tokens, 'left', query);
          } else {
            cellHtml = renderTextWithQueryHighlight(cell.valA, query);
          }
        } else {
          if (cell.status === 'modified') {
            tdClass = 'cell-modified';
            cellHtml = renderTokensHtml(cell.tokens, 'right', query);
          } else if (cell.status === 'added') {
            tdClass = 'cell-added';
            cellHtml = renderTokensHtml(cell.tokens, 'right', query);
          } else {
            cellHtml = renderTextWithQueryHighlight(cell.valB, query);
          }
        }

        tbody += `<td class="${tdClass}"${tdTitleAttr}><div class="cell-body">${cellHtml}</div></td>`;
      }
      tbody += '</tr>';
    }

    if (renderedCount === 0) {
      const msg = state.onlyDiff
        ? '当前工作表没有差异行（可取消勾选“只看差异”查看完整表格）'
        : '未找到匹配搜索条件的行';
      tbody += `<tr><td colspan="${visibleCols.length + 1}" style="text-align:center;padding:36px;color:var(--text-muted);">${escapeHtml(msg)}</td></tr>`;
    }

    tbody += '</tbody>';
    const paneAttr = modeSide === 'left' || modeSide === 'right' ? `data-pane="${modeSide}"` : '';
    return `<table class="diff-grid" style="width:${totalTablePx}px;" ${paneAttr}>${colgroup}${thead}${tbody}</table>`;
  }

  function renderTableView(tableDiff) {
    const allCols = tableDiff.columns;
    const cfg = getActiveSheetColConfig(tableDiff);
    const orderedCols = cfg.order.map((k) => allCols[k]).filter(Boolean);

    // 1. Apply user manual hidden columns first
    let visibleCols = orderedCols.filter((c) => !cfg.hidden.has(c.colKey));
    const manualHiddenCount = orderedCols.length - visibleCols.length;

    // 2. Apply "hide unchanged columns" filter if checked
    let autoSameHiddenCount = 0;
    if (state.hideSameCols && visibleCols.length > 0) {
      const keyIdx = parseKeyColOption();
      const preferredAnchorKey =
        typeof keyIdx === 'number' && !cfg.hidden.has(keyIdx)
          ? keyIdx
          : visibleCols[0].colKey;
      const beforeLen = visibleCols.length;
      visibleCols = visibleCols.filter((c) => c.hasDiff || c.colKey === preferredAnchorKey);
      autoSameHiddenCount = beforeLen - visibleCols.length;
    }

    updateColManagerButtonBadge(tableDiff, visibleCols.length);

    if (el.ignoreSeqChip) {
      const hasAutoSeq = Boolean(tableDiff.hasAutoSequenceCol);
      el.ignoreSeqChip.classList.toggle('hidden', !hasAutoSeq);
      el.ignoreSeqChip.classList.toggle('checked', state.ignoreAutoSequence);
    }
    if (el.ignoreSeqToggle) {
      el.ignoreSeqToggle.checked = state.ignoreAutoSequence;
    }
    if (el.ignoreSeqLabel) {
      const seqCnt = tableDiff.seqOnlyModCount || 0;
      el.ignoreSeqLabel.textContent =
        seqCnt > 0 ? `忽略序号顺延 (${seqCnt})` : '忽略序号顺延';
    }

    const notes = [];
    if (tableDiff.detectedHeaderRowNum && tableDiff.detectedHeaderRowNum > 1) {
      notes.push(`已识别第 ${tableDiff.detectedHeaderRowNum} 行为列名`);
    }
    const ignoredColCount = allCols.filter((c) => c.isIgnored).length;
    if (ignoredColCount > 0) {
      notes.push(`已忽略 ${ignoredColCount} 列差异`);
    }
    if (manualHiddenCount > 0) notes.push(`手动隐藏 ${manualHiddenCount} 列`);
    if (autoSameHiddenCount > 0) notes.push(`隐藏无差异 ${autoSameHiddenCount} 列`);
    if (!isDefaultColOrder(cfg.order)) notes.push('已调整列序');
    renderStatsPills(tableDiff.stats, notes.join(' · '));
    renderOutline(null);

    if (visibleCols.length === 0) {
      state.lastTableNaturalWidth = 0;
      el.diffRenderRoot.innerHTML = `<div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;color:var(--text-muted);">
        <div>当前工作表的所有列均已被隐藏（源文件未做任何修改）</div>
        <button type="button" class="btn btn-primary" id="emptyShowAllColsBtn">恢复显示全部列</button>
      </div>`;
      const restoreBtn = document.getElementById('emptyShowAllColsBtn');
      if (restoreBtn) {
        restoreBtn.addEventListener('click', () => resetSheetColumns(true, false));
      }
      return;
    }

    const widthsMap = computeColumnWidths(tableDiff, visibleCols);
    const rowNumW = state.layout === 'unified' ? 78 : 52;
    let totalNaturalW = rowNumW + 4;
    for (const col of visibleCols) {
      totalNaturalW += widthsMap.get(col.colKey) || 180;
    }
    state.lastTableNaturalWidth = totalNaturalW;

    if (state.layout === 'unified') {
      el.diffRenderRoot.innerHTML = `<div class="table-unified-scroll" id="unifiedScrollContainer">
        ${buildTableHtml(tableDiff, visibleCols, widthsMap, 'unified', state.searchQuery, true)}
      </div>`;
      bindColumnResizers(el.diffRenderRoot, tableDiff, visibleCols);
      bindColumnHeaderInteractions(el.diffRenderRoot, tableDiff, visibleCols);
    } else {
      el.diffRenderRoot.innerHTML = `<div class="table-split-container">
        <div class="table-split-pane left-pane" id="splitLeftPane">
          ${buildTableHtml(tableDiff, visibleCols, widthsMap, 'left', state.searchQuery, true)}
        </div>
        <div class="table-split-pane right-pane" id="splitRightPane">
          ${buildTableHtml(tableDiff, visibleCols, widthsMap, 'right', state.searchQuery, true)}
        </div>
      </div>`;

      const leftPane = document.getElementById('splitLeftPane');
      const rightPane = document.getElementById('splitRightPane');
      let syncingFrom = null;
      let syncResetTimer = 0;

      function syncScroll(src, dst, sideName) {
        if (syncingFrom && syncingFrom !== sideName) return;
        syncingFrom = sideName;
        dst.scrollTop = src.scrollTop;
        dst.scrollLeft = src.scrollLeft;
        clearTimeout(syncResetTimer);
        syncResetTimer = setTimeout(() => {
          syncingFrom = null;
        }, 40);
      }

      leftPane.addEventListener('scroll', () => syncScroll(leftPane, rightPane, 'left'), { passive: true });
      rightPane.addEventListener('scroll', () => syncScroll(rightPane, leftPane, 'right'), { passive: true });

      bindColumnResizers(el.diffRenderRoot, tableDiff, visibleCols);
      bindColumnHeaderInteractions(el.diffRenderRoot, tableDiff, visibleCols);
      syncSplitTableRowHeights();
    }
  }

  /**
   * Render Word (.docx) or Markdown structured blocks view (including embedded tables!).
   */
  function renderDocumentView(docDiff) {
    renderStatsPills(docDiff.stats);
    renderOutline(docDiff.outline);

    const q = state.searchQuery;
    const qLower = q ? q.toLowerCase() : '';
    const isFilterMode = state.searchMode === 'filter';

    function blockMatchesQuery(item, ql) {
      if (!ql) return true;
      if (item.blockType === 'table') {
        const headerHit = item.tableDiff.columns.some(
          (c) => c.title && c.title.toLowerCase().includes(ql)
        );
        if (headerHit) return true;
        return item.tableDiff.rows.some((r) => rowMatchesQuery(r.cells, ql));
      }
      return Boolean(
        (item.textA && item.textA.toLowerCase().includes(ql)) ||
          (item.textB && item.textB.toLowerCase().includes(ql))
      );
    }

    function renderEmbeddedTableUnified(tblDiff, forceAllRows, pinnedPairIdx) {
      const widths = computeColumnWidths(tblDiff, tblDiff.columns);
      return `<div class="embedded-table-wrap">${buildTableHtml(tblDiff, tblDiff.columns, widths, 'unified', q, false, forceAllRows, pinnedPairIdx)}</div>`;
    }

    function renderEmbeddedTableSide(tblDiff, side, forceAllRows, pinnedPairIdx) {
      const widths = computeColumnWidths(tblDiff, tblDiff.columns);
      return `<div class="embedded-table-wrap">${buildTableHtml(tblDiff, tblDiff.columns, widths, side, q, false, forceAllRows, pinnedPairIdx)}</div>`;
    }

    function blockTypeClass(item) {
      if (item.blockType === 'heading') return `doc-heading-${Math.min(6, Math.max(1, item.level || 1))}`;
      if (item.blockType === 'list') return 'doc-list-item';
      if (item.blockType === 'code') return 'doc-code-block';
      return '';
    }

    const items = docDiff.items;
    const keepBlock = new Uint8Array(items.length);
    const pinnedDocItemIdx =
      state.onlyDiff &&
      state.pinnedContextAnchor &&
      state.pinnedContextAnchor.mode === 'document' &&
      typeof state.pinnedContextAnchor.itemIndex === 'number'
        ? state.pinnedContextAnchor.itemIndex
        : null;
    const pinnedDocPairIdx =
      pinnedDocItemIdx !== null && typeof state.pinnedContextAnchor.pairIdx === 'number'
        ? state.pinnedContextAnchor.pairIdx
        : null;

    if (isFilterMode && qLower) {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (state.onlyDiff && item.status === 'equal') continue;
        if (!blockMatchesQuery(item, qLower)) continue;
        keepBlock[i] = 1;
      }
    } else if (!state.onlyDiff) {
      // Locate mode: keep all blocks visible so surrounding headings, paragraphs & tables remain intact
      keepBlock.fill(1);
    } else {
      // Locate mode (or empty query) + onlyDiff ON: keep diff blocks + matching/pinned blocks + ±1 neighboring context blocks
      const DOC_LOCATE_CTX = 1;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.status !== 'equal') {
          keepBlock[i] = 1;
        }
        if (
          (qLower && blockMatchesQuery(item, qLower)) ||
          (pinnedDocItemIdx !== null && item.index === pinnedDocItemIdx)
        ) {
          const from = Math.max(0, i - DOC_LOCATE_CTX);
          const to = Math.min(items.length - 1, i + DOC_LOCATE_CTX);
          for (let k = from; k <= to; k++) {
            keepBlock[k] = 1;
          }
        }
      }
    }

    let html = '<div class="doc-scroll"><div class="doc-container">';
    let count = 0;

    for (let i = 0; i < items.length; i++) {
      if (!keepBlock[i]) continue;
      const item = items[i];
      count++;

      const isDiff = item.status !== 'equal';
      const diffAttr = isDiff ? `data-diff-anchor="${item.index}"` : '';
      const forceContextTableRows =
        !(isFilterMode && qLower) &&
        state.onlyDiff &&
        item.blockType === 'table' &&
        item.status === 'equal' &&
        (!qLower || !blockMatchesQuery(item, qLower));
      const embeddedPinnedPair =
        pinnedDocItemIdx !== null && item.index === pinnedDocItemIdx ? pinnedDocPairIdx : null;

      if (state.layout === 'unified') {
        html += `<div class="doc-block-card doc-row status-${item.status} doc-${item.status}" data-item-index="${item.index}" ${diffAttr}>`;
        if (item.blockType === 'table') {
          html += `<div class="block-meta-tag"><span>内嵌表格</span><span>修改单元格: ${item.tableDiff.stats.modifiedCells}</span></div>`;
          html += renderEmbeddedTableUnified(item.tableDiff, forceContextTableRows, embeddedPinnedPair);
        } else {
          const cls = blockTypeClass(item);
          const bodyHtml =
            item.status === 'equal'
              ? renderTextWithQueryHighlight(item.textB || item.textA, q)
              : renderTokensHtml(item.tokens, 'unified', q);
          html += `<div class="doc-block-text doc-cell ${cls}">${bodyHtml}</div>`;
        }
        html += '</div>';
      } else {
        // Side-by-side paired CSS Grid row -> naturally equal height on left and right!
        html += `<div class="doc-row-split doc-row doc-${item.status}" data-item-index="${item.index}" ${diffAttr}>`;
        if (item.blockType === 'table') {
          const leftCardCls = item.status === 'added' ? 'status-placeholder' : `status-${item.status}`;
          const rightCardCls = item.status === 'removed' ? 'status-placeholder' : `status-${item.status}`;
          html += `<div class="doc-block-card ${leftCardCls}">${
            item.status === 'added'
              ? '<span style="color:var(--text-muted)">（旧版无此表格）</span>'
              : renderEmbeddedTableSide(item.tableDiff, 'left', forceContextTableRows, embeddedPinnedPair)
          }</div>`;
          html += `<div class="doc-block-card ${rightCardCls}">${
            item.status === 'removed'
              ? '<span style="color:var(--text-muted)">（新版已删除此表格）</span>'
              : renderEmbeddedTableSide(item.tableDiff, 'right', forceContextTableRows, embeddedPinnedPair)
          }</div>`;
        } else {
          const cls = blockTypeClass(item);
          if (item.status === 'added') {
            html += `<div class="doc-block-card status-placeholder"></div>`;
            html += `<div class="doc-block-card status-added"><div class="doc-block-text doc-cell ${cls}">${renderTokensHtml(item.tokens, 'right', q)}</div></div>`;
          } else if (item.status === 'removed') {
            html += `<div class="doc-block-card status-removed"><div class="doc-block-text doc-cell ${cls}">${renderTokensHtml(item.tokens, 'left', q)}</div></div>`;
            html += `<div class="doc-block-card status-placeholder"></div>`;
          } else if (item.status === 'modified') {
            html += `<div class="doc-block-card status-modified"><div class="doc-block-text doc-cell ${cls}">${renderTokensHtml(item.tokens, 'left', q)}</div></div>`;
            html += `<div class="doc-block-card status-modified"><div class="doc-block-text doc-cell ${cls}">${renderTokensHtml(item.tokens, 'right', q)}</div></div>`;
          } else {
            const plainA = renderTextWithQueryHighlight(item.textA != null ? item.textA : item.textB, q);
            const plainB = renderTextWithQueryHighlight(item.textB != null ? item.textB : item.textA, q);
            html += `<div class="doc-block-card"><div class="doc-block-text doc-cell ${cls}">${plainA}</div></div>`;
            html += `<div class="doc-block-card"><div class="doc-block-text doc-cell ${cls}">${plainB}</div></div>`;
          }
        }
        html += '</div>';
      }
    }

    if (count === 0) {
      html += `<div style="text-align:center;padding:48px;color:var(--text-muted);">没有符合当前过滤条件的内容</div>`;
    }
    html += '</div></div>';
    el.diffRenderRoot.innerHTML = html;
  }

  /**
   * Render Line-by-line Text / Markdown Source / Code / JSON diff view.
   */
  function renderTextLineView(textDiff) {
    renderStatsPills(textDiff.stats);
    renderOutline(textDiff.outline);

    const rows = textDiff.rows;
    const q = state.searchQuery;
    const qLower = q ? q.toLowerCase() : '';
    const isFilterMode = state.searchMode === 'filter';
    const CONTEXT = 3;

    function textRowMatches(r) {
      return Boolean(
        qLower &&
          ((r.textA && r.textA.toLowerCase().includes(qLower)) ||
            (r.textB && r.textB.toLowerCase().includes(qLower)))
      );
    }

    const pinnedTextIdx =
      state.onlyDiff &&
      state.pinnedContextAnchor &&
      state.pinnedContextAnchor.mode === 'text' &&
      typeof state.pinnedContextAnchor.itemIndex === 'number'
        ? state.pinnedContextAnchor.itemIndex
        : null;

    // Determine visible flags across Locate vs Filter modes and onlyDiff
    const keep = new Uint8Array(rows.length);
    if (isFilterMode && qLower) {
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (state.onlyDiff && r.status === 'equal') continue;
        if (textRowMatches(r)) keep[i] = 1;
      }
    } else if (!state.onlyDiff) {
      // Locate mode without onlyDiff: 100% of file lines visible in full context
      keep.fill(1);
    } else {
      // Locate mode (or empty query) with onlyDiff: keep ±CONTEXT around diff lines, search-matching lines, and pinned anchor
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (
          r.status !== 'equal' ||
          (qLower && textRowMatches(r)) ||
          (pinnedTextIdx !== null && r.index === pinnedTextIdx)
        ) {
          const from = Math.max(0, i - CONTEXT);
          const to = Math.min(rows.length - 1, i + CONTEXT);
          for (let k = from; k <= to; k++) keep[k] = 1;
        }
      }
    }

    const allowExpandedHunks = !(isFilterMode && qLower);
    const colSpan = state.layout === 'split' ? 4 : 3;
    let html = '<div class="text-diff-scroll"><table class="code-diff-table"><tbody>';
    let idx = 0;
    let rendered = 0;

    while (idx < rows.length) {
      if (!keep[idx] && !(allowExpandedHunks && state.expandedHunks.has(idx))) {
        const hunkStart = idx;
        while (idx < rows.length && !keep[idx]) idx++;
        const skipped = idx - hunkStart;
        if (allowExpandedHunks) {
          html += `<tr class="collapsed-banner" data-expand-hunk="${hunkStart}"><td colspan="${colSpan}">↕ 展开中间省略的 ${skipped} 行相同内容</td></tr>`;
        }
        continue;
      }

      // If this hunk was manually expanded, mark contiguous skipped lines visible
      if (!keep[idx] && allowExpandedHunks && state.expandedHunks.has(idx)) {
        while (idx < rows.length && !keep[idx]) {
          html += renderSingleTextRow(rows[idx], q);
          rendered++;
          idx++;
        }
        continue;
      }

      html += renderSingleTextRow(rows[idx], q);
      rendered++;
      idx++;
    }

    if (rendered === 0) {
      html += `<tr><td colspan="${colSpan}" style="text-align:center;padding:42px;color:var(--text-muted);font-family:var(--font-sans);">两个文件内容完全一致，或无匹配搜索项</td></tr>`;
    }

    html += '</tbody></table></div>';
    el.diffRenderRoot.innerHTML = html;

    el.diffRenderRoot.querySelectorAll('tr[data-expand-hunk]').forEach((banner) => {
      banner.addEventListener('click', () => {
        const prevHitIdx = getActiveSearchHitIndex();
        const anchor = !state.searchQuery ? captureViewportAnchor() : null;
        const h = parseInt(banner.getAttribute('data-expand-hunk'), 10);
        state.expandedHunks.add(h);
        renderTextLineView(textDiff);
        collectDiffAnchors(false);
        if (global.DiffMinimap) global.DiffMinimap.refresh(el.diffRenderRoot, textDiff);
        refreshSearchNavigator({
          autoFocusFirst: false,
          preserveHitIndex: prevHitIdx,
        });
        if (anchor) restoreViewportAnchor(anchor);
      });
    });
  }

  function renderSingleTextRow(r, q) {
    const isDiff = r.status !== 'equal';
    const diffAttr = isDiff ? `data-diff-anchor="${r.index}"` : '';
    const trCls = `line-${r.status}`;

    if (state.layout === 'unified') {
      const la = r.lineA != null ? r.lineA : '';
      const lb = r.lineB != null ? r.lineB : '';
      const body =
        r.status === 'equal'
          ? renderTextWithQueryHighlight(r.textB, q)
          : renderTokensHtml(r.tokens, 'unified', q);
      return `<tr class="${trCls}" data-item-index="${r.index}" ${diffAttr}>
        <td class="ln">${la}</td>
        <td class="ln">${lb}</td>
        <td class="code-cell code-unified">${body}</td>
      </tr>`;
    }

    // Side-by-side 4-column table row (auto-synced row height with word wrap!)
    const la = r.lineA != null ? r.lineA : '';
    const lb = r.lineB != null ? r.lineB : '';
    let leftBody = '';
    let rightBody = '';
    let leftCls = 'code-cell code-left';
    let rightCls = 'code-cell code-right';

    if (r.status === 'equal') {
      leftBody = renderTextWithQueryHighlight(r.textA, q);
      rightBody = renderTextWithQueryHighlight(r.textB, q);
    } else if (r.status === 'removed') {
      leftBody = renderTokensHtml(r.tokens, 'left', q);
      rightCls += ' code-empty';
    } else if (r.status === 'added') {
      leftCls += ' code-empty';
      rightBody = renderTokensHtml(r.tokens, 'right', q);
    } else {
      leftBody = renderTokensHtml(r.tokens, 'left', q);
      rightBody = renderTokensHtml(r.tokens, 'right', q);
    }

    return `<tr class="${trCls}" data-item-index="${r.index}" ${diffAttr}>
      <td class="ln">${la}</td>
      <td class="${leftCls}">${leftBody}</td>
      <td class="ln ln-sep">${lb}</td>
      <td class="${rightCls}">${rightBody}</td>
    </tr>`;
  }

  function renderSheetTabsBar() {
    if (state.pairedSheets.length <= 1) {
      el.sheetsBar.classList.add('hidden');
      el.sheetsBar.innerHTML = '';
      return;
    }
    el.sheetsBar.classList.remove('hidden');
    el.sheetsBar.innerHTML = state.pairedSheets
      .map((sh, idx) => {
        const diffCnt = sh.diffCache ? sh.diffCache.stats.totalDiffRows : 0;
        const badgeCls = diffCnt > 0 ? 'sheet-badge has-diff' : 'sheet-badge';
        const badgeTxt = diffCnt > 0 ? diffCnt : '✓';
        const activeCls = idx === state.activeSheetIndex ? 'active' : '';
        return `<button type="button" class="sheet-tab ${activeCls}" data-sheet-idx="${idx}">
          <span>${escapeHtml(sh.name)}</span>
          <span class="${badgeCls}">${badgeTxt}</span>
        </button>`;
      })
      .join('');

    el.sheetsBar.querySelectorAll('.sheet-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.getAttribute('data-sheet-idx'), 10);
        if (idx !== state.activeSheetIndex) {
          state.activeSheetIndex = idx;
          state.customColWidths.clear();
          state.keyColValue = 'auto';
          state.pinnedContextAnchor = null;
          lastSearchOriginAnchor = null;
          recomputeAndRender(false, false, { autoFocusFirst: Boolean(state.searchQuery) });
        }
      });
    });
  }

  /**
   * Collect unique diff anchor positions for Prev/Next Diff navigation.
   */
  function collectDiffAnchors(resetCursor) {
    // In split table mode both left and right panes have data-diff-anchor, deduplicate by anchor id
    const seen = new Set();
    const list = [];
    el.diffRenderRoot.querySelectorAll('[data-diff-anchor]').forEach((node) => {
      const id = node.getAttribute('data-diff-anchor');
      if (!seen.has(id)) {
        seen.add(id);
        list.push({ id, node });
      }
    });
    state.diffAnchors = list;
    if (resetCursor) {
      state.activeDiffIdx = list.length > 0 ? 0 : -1;
    } else if (state.activeDiffIdx >= list.length) {
      state.activeDiffIdx = list.length - 1;
    }
    updateDiffNavUI();
  }

  function updateDiffNavUI() {
    const total = state.diffAnchors.length;
    el.prevDiffBtn.disabled = total === 0;
    el.nextDiffBtn.disabled = total === 0;
    el.diffCursorLabel.textContent =
      total > 0 && state.activeDiffIdx >= 0 ? `${state.activeDiffIdx + 1}/${total}` : '0/0';
  }

  function jumpToDiff(delta) {
    const total = state.diffAnchors.length;
    if (total === 0) return;
    if (state.activeDiffIdx < 0) state.activeDiffIdx = 0;
    else state.activeDiffIdx = (state.activeDiffIdx + delta + total) % total;

    el.diffRenderRoot.querySelectorAll('.diff-target-active').forEach((n) => {
      n.classList.remove('diff-target-active');
    });

    const targetId = state.diffAnchors[state.activeDiffIdx].id;
    const matches = el.diffRenderRoot.querySelectorAll(`[data-diff-anchor="${targetId}"]`);
    matches.forEach((n) => n.classList.add('diff-target-active'));
    if (matches[0]) {
      matches[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (global.DiffMinimap) {
      global.DiffMinimap.setActiveFocusAnchor(targetId);
    }
    updateDiffNavUI();
  }

  // =========================================================
  // Go to Specified Row / Line / Excel Cell / Document Block (⌘L / Ctrl+L)
  // =========================================================
  function syncGotoSideUI() {
    if (!el.gotoSideSegmented) return;
    el.gotoSideSegmented.querySelectorAll('button[data-goto-side]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-goto-side') === state.gotoSide);
    });
  }

  function setGotoFeedback(msg, isWarn) {
    if (!el.gotoFeedback) return;
    if (!msg) {
      el.gotoFeedback.textContent = '';
      el.gotoFeedback.classList.add('hidden');
      el.gotoFeedback.classList.remove('is-warn');
      return;
    }
    el.gotoFeedback.textContent = msg;
    el.gotoFeedback.classList.toggle('is-warn', Boolean(isWarn));
    el.gotoFeedback.classList.remove('hidden');
  }

  function updateGotoPopoverMeta() {
    const mode = resolveComparisonMode();
    const res = state.currentResult;
    if (!mode || !res) return;

    syncGotoSideUI();

    if (mode === 'table') {
      if (el.gotoPopoverTitle) el.gotoPopoverTitle.textContent = '跳转到指定行 / 单元格';
      if (el.gotoSideSegmented) el.gotoSideSegmented.classList.remove('hidden');
      if (el.gotoLineInput) {
        el.gotoLineInput.placeholder = '行号或单元格 (如 45、C45、L45)...';
      }
      let minA = Infinity;
      let maxA = -Infinity;
      let minB = Infinity;
      let maxB = -Infinity;
      for (const r of res.rows || []) {
        if (typeof r.rowNumA === 'number') {
          if (r.rowNumA < minA) minA = r.rowNumA;
          if (r.rowNumA > maxA) maxA = r.rowNumA;
        }
        if (typeof r.rowNumB === 'number') {
          if (r.rowNumB < minB) minB = r.rowNumB;
          if (r.rowNumB > maxB) maxB = r.rowNumB;
        }
      }
      const rangeB = Number.isFinite(minB) ? `${minB}~${maxB} 行` : '无数据行';
      const rangeA = Number.isFinite(minA) ? `${minA}~${maxA} 行` : '无数据行';
      if (el.gotoRangeHint) {
        el.gotoRangeHint.textContent = `当前表行号：右侧 ${rangeB} · 左侧 ${rangeA}（支持 C45 定位列）`;
      }
    } else if (mode === 'text') {
      if (el.gotoPopoverTitle) el.gotoPopoverTitle.textContent = '跳转到指定行';
      if (el.gotoSideSegmented) el.gotoSideSegmented.classList.remove('hidden');
      if (el.gotoLineInput) {
        el.gotoLineInput.placeholder = '输入行号 (如 120、L120、R120)...';
      }
      let maxA = 0;
      let maxB = 0;
      for (const r of res.rows || []) {
        if (typeof r.lineA === 'number' && r.lineA > maxA) maxA = r.lineA;
        if (typeof r.lineB === 'number' && r.lineB > maxB) maxB = r.lineB;
      }
      const rangeB = maxB > 0 ? `1~${maxB} 行` : '0 行';
      const rangeA = maxA > 0 ? `1~${maxA} 行` : '0 行';
      if (el.gotoRangeHint) {
        el.gotoRangeHint.textContent = `代码/文本行号：右侧 ${rangeB} · 左侧 ${rangeA}`;
      }
    } else if (mode === 'document') {
      const totalItems = (res.items && res.items.length) || 0;
      const upper = Math.max(1, totalItems);
      if (el.gotoPopoverTitle) el.gotoPopoverTitle.textContent = '跳转到段落 / 内容块';
      if (el.gotoSideSegmented) el.gotoSideSegmented.classList.add('hidden');
      if (el.gotoLineInput) {
        el.gotoLineInput.placeholder = `输入段落/块序号 (1 ~ ${upper})...`;
      }
      if (el.gotoRangeHint) {
        el.gotoRangeHint.textContent = `共 ${totalItems} 个结构化段落/表格块（输入 1~${upper}）`;
      }
    }
  }

  function closeGotoLinePopover() {
    if (el.gotoLinePopover) el.gotoLinePopover.classList.add('hidden');
    if (el.gotoLineBtn) el.gotoLineBtn.classList.remove('active');
    setGotoFeedback('', false);
  }

  function openGotoLinePopover() {
    if (
      !el.gotoLinePopover ||
      !state.leftDoc ||
      !state.rightDoc ||
      !state.currentResult ||
      el.diffRenderRoot.classList.contains('hidden')
    ) {
      return;
    }
    const pasteOpen = el.pasteModal && !el.pasteModal.classList.contains('hidden');
    const historyOpen = el.historyModal && !el.historyModal.classList.contains('hidden');
    if (pasteOpen || historyOpen || isFileChangedModalOpen()) return;

    if (el.colManagerPopover) el.colManagerPopover.classList.add('hidden');
    closeColContextMenu();

    updateGotoPopoverMeta();
    setGotoFeedback('', false);
    el.gotoLinePopover.classList.remove('hidden');
    if (el.gotoLineBtn) el.gotoLineBtn.classList.add('active');
    if (el.gotoLineInput) {
      el.gotoLineInput.focus();
      el.gotoLineInput.select();
    }
  }

  function toggleGotoLinePopover() {
    if (!el.gotoLinePopover) return;
    if (el.gotoLinePopover.classList.contains('hidden')) {
      openGotoLinePopover();
    } else {
      closeGotoLinePopover();
    }
  }

  function normalizeGotoRaw(raw) {
    if (raw == null) return '';
    return String(raw)
      .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
      .replace(/\u3000/g, ' ');
  }

  function parseGotoInput(raw) {
    const mode = resolveComparisonMode();
    const res = state.currentResult;
    const trimmed = normalizeGotoRaw(raw).trim();
    if (!trimmed) {
      return { valid: false, message: '请输入有效的正整数行号' };
    }

    let sideOverride = null;
    let rest = trimmed;

    // 1. Explicit Chinese side prefix ("左45", "右45", "左C45", "右:120") or colon-separated L:/R: ("L:45", "R:45", "L:C45")
    const cnPrefixMatch = /^(左|右)\s*[:：\-]?\s*(.+)$/.exec(rest);
    if (cnPrefixMatch) {
      sideOverride = cnPrefixMatch[1] === '左' ? 'left' : 'right';
      rest = cnPrefixMatch[2].trim();
    } else {
      const colonSideMatch = /^(left|right|[lrLR])\s*[:：]\s*(.+)$/i.exec(rest);
      if (colonSideMatch) {
        sideOverride = colonSideMatch[1].toLowerCase().startsWith('l') ? 'left' : 'right';
        rest = colonSideMatch[2].trim();
      }
    }

    // 2. Pure positive integer (supports "#45", "第45行", "第 12 段", "45")
    const pureNumMatch = /^(?:#|第)?\s*(\d+)\s*[行段块节]?$/.exec(rest);
    if (pureNumMatch) {
      const num = parseInt(pureNumMatch[1], 10);
      if (!Number.isFinite(num) || num <= 0) {
        return { valid: false, message: '请输入有效的正整数行号' };
      }
      return { valid: true, rowNum: num, colLetter: null, sideOverride };
    }

    // 3. Mode-aware letter + number or row:col patterns
    if (mode === 'table' && res && Array.isArray(res.columns)) {
      const colSet = new Set(res.columns.map((c) => String(c.letter || '').toUpperCase()));
      const firstCol = res.columns[0] ? res.columns[0].letter : 'A';
      const lastCol = res.columns[res.columns.length - 1]
        ? res.columns[res.columns.length - 1].letter
        : firstCol;

      // Pattern A: "C45", "AA120", "L45", "R45"
      const cellMatch = /^([A-Za-z]{1,3})\s*(\d+)$/.exec(rest);
      if (cellMatch) {
        const letters = cellMatch[1].toUpperCase();
        const num = parseInt(cellMatch[2], 10);
        if (!Number.isFinite(num) || num <= 0) {
          return { valid: false, message: '请输入有效的正整数行号' };
        }
        if (colSet.has(letters)) {
          return { valid: true, rowNum: num, colLetter: letters, sideOverride };
        }
        if (sideOverride === null && (letters === 'L' || letters === 'R')) {
          return {
            valid: true,
            rowNum: num,
            colLetter: null,
            sideOverride: letters === 'L' ? 'left' : 'right',
          };
        }
        return {
          valid: false,
          message: `当前表格不存在 ${letters} 列（可用列 ${firstCol}~${lastCol}）`,
        };
      }

      // Pattern B: "45:C" or "45,C"
      const rowColMatch = /^(\d+)\s*[:：,]\s*([A-Za-z]{1,3})$/.exec(rest);
      if (rowColMatch) {
        const num = parseInt(rowColMatch[1], 10);
        const letters = rowColMatch[2].toUpperCase();
        if (!Number.isFinite(num) || num <= 0) {
          return { valid: false, message: '请输入有效的正整数行号' };
        }
        if (colSet.has(letters)) {
          return { valid: true, rowNum: num, colLetter: letters, sideOverride };
        }
        return {
          valid: false,
          message: `当前表格不存在 ${letters} 列（可用列 ${firstCol}~${lastCol}）`,
        };
      }
    } else if (mode === 'text' || mode === 'document') {
      // In text/document mode (no Excel columns), L120 / R120 always denotes Left / Right side
      const lrMatch = /^([LlRr])\s*(\d+)$/.exec(rest);
      if (lrMatch) {
        const num = parseInt(lrMatch[2], 10);
        if (!Number.isFinite(num) || num <= 0) {
          return { valid: false, message: '请输入有效的正整数行号' };
        }
        return {
          valid: true,
          rowNum: num,
          colLetter: null,
          sideOverride: sideOverride || (lrMatch[1].toUpperCase() === 'L' ? 'left' : 'right'),
        };
      }
    }

    return { valid: false, message: '请输入有效的正整数行号' };
  }

  function clearGotoHighlights() {
    if (!el.diffRenderRoot) return;
    el.diffRenderRoot.querySelectorAll('.goto-target-active').forEach((node) => {
      node.classList.remove('goto-target-active');
    });
    el.diffRenderRoot.querySelectorAll('.goto-cell-active').forEach((node) => {
      node.classList.remove('goto-cell-active');
    });
  }

  let gotoLockRaf = 0;

  function dismissGotoPopoverBeforeScroll() {
    if (el.gotoLineInput && document.activeElement === el.gotoLineInput) {
      el.gotoLineInput.blur();
    }
    closeGotoLinePopover();
  }

  function scrollTargetToFirstRow(opts) {
    const {
      mode,
      primaryPane,
      siblingPane,
      anchorEl,
      targetCellEl,
      isHeaderRow,
    } = opts || {};
    if (!primaryPane) return;

    if (gotoLockRaf) {
      cancelAnimationFrame(gotoLockRaf);
      gotoLockRaf = 0;
    }

    if (mode === 'table') {
      // Never inject artificial bottom padding; ensure any stale inline paddingBottom is cleared
      if (primaryPane.style.paddingBottom) primaryPane.style.paddingBottom = '';
      if (siblingPane && siblingPane.style.paddingBottom) siblingPane.style.paddingBottom = '';

      let targetTop = 0;
      if (!isHeaderRow && anchorEl) {
        const thead = primaryPane.querySelector('table.diff-grid > thead');
        const stickyTopH = thead ? thead.getBoundingClientRect().height : 0;
        const pRect = primaryPane.getBoundingClientRect();
        const rRect = anchorEl.getBoundingClientRect();
        const rawDesiredTop = primaryPane.scrollTop + (rRect.top - pRect.top) - stickyTopH;
        const naturalMaxTop = Math.max(0, primaryPane.scrollHeight - primaryPane.clientHeight);
        targetTop = Math.max(0, Math.min(naturalMaxTop, Math.round(rawDesiredTop)));
      }

      let targetLeft = primaryPane.scrollLeft;
      if (targetCellEl) {
        const maxScrollLeft = Math.max(0, primaryPane.scrollWidth - primaryPane.clientWidth);
        if (maxScrollLeft > 2) {
          const cellOwnerPane =
            targetCellEl.closest('#splitLeftPane, #splitRightPane, #unifiedScrollContainer') ||
            primaryPane;
          const rnCol = cellOwnerPane.querySelector('.rownum-col, .col-rownum');
          const stickyLeftW = rnCol
            ? rnCol.getBoundingClientRect().width || rnCol.offsetWidth || 52
            : 0;
          const usableW = Math.max(60, primaryPane.clientWidth - stickyLeftW);
          const ownerRect = cellOwnerPane.getBoundingClientRect();
          const cRect = targetCellEl.getBoundingClientRect();
          const cellLeftInTable = cRect.left - ownerRect.left + cellOwnerPane.scrollLeft;
          const desiredLeft =
            cRect.width > usableW
              ? cellLeftInTable - stickyLeftW - 8
              : cellLeftInTable + cRect.width / 2 - (stickyLeftW + usableW / 2);
          targetLeft = Math.max(0, Math.min(maxScrollLeft, Math.round(desiredLeft)));
        } else {
          targetLeft = 0;
        }
      }

      // Synchronous, race-free dual-pane scroll assignment (clamped naturally, no smooth race)
      primaryPane.scrollTop = targetTop;
      primaryPane.scrollLeft = targetLeft;
      if (siblingPane) {
        siblingPane.scrollTop = targetTop;
        siblingPane.scrollLeft = targetLeft;
      }

      // Post-paint 1px precision lock strictly clamped within [0, liveMaxTop]
      gotoLockRaf = requestAnimationFrame(() => {
        gotoLockRaf = 0;
        if (!primaryPane.isConnected) return;
        if (!isHeaderRow && anchorEl && anchorEl.isConnected) {
          const liveThead = primaryPane.querySelector('table.diff-grid > thead');
          const liveStickyH = liveThead ? liveThead.getBoundingClientRect().height : 0;
          const liveMaxTop = Math.max(0, primaryPane.scrollHeight - primaryPane.clientHeight);
          const drift =
            anchorEl.getBoundingClientRect().top -
            primaryPane.getBoundingClientRect().top -
            liveStickyH;
          const nextTop = Math.max(
            0,
            Math.min(liveMaxTop, primaryPane.scrollTop + Math.round(drift))
          );
          if (nextTop !== primaryPane.scrollTop) {
            primaryPane.scrollTop = nextTop;
          }
        }
        if (siblingPane && siblingPane.isConnected) {
          const sibMaxTop = Math.max(0, siblingPane.scrollHeight - siblingPane.clientHeight);
          siblingPane.scrollTop = Math.max(0, Math.min(sibMaxTop, primaryPane.scrollTop));
          siblingPane.scrollLeft = primaryPane.scrollLeft;
        }
        if (global.DiffMinimap) {
          global.DiffMinimap.scheduleRedraw();
        }
      });
      return;
    }

    if (mode === 'text') {
      const scrollEl = primaryPane;
      if (scrollEl.style.paddingBottom) scrollEl.style.paddingBottom = '';
      if (!anchorEl) return;

      const sRect = scrollEl.getBoundingClientRect();
      const rRect = anchorEl.getBoundingClientRect();
      const rawDesiredTop = scrollEl.scrollTop + (rRect.top - sRect.top);
      const naturalMaxTop = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
      const targetTop = Math.max(0, Math.min(naturalMaxTop, Math.round(rawDesiredTop)));

      scrollEl.scrollTop = targetTop;

      gotoLockRaf = requestAnimationFrame(() => {
        gotoLockRaf = 0;
        if (!scrollEl.isConnected || !anchorEl || !anchorEl.isConnected) return;
        const liveMaxTop = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
        const drift = anchorEl.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top;
        const nextTop = Math.max(
          0,
          Math.min(liveMaxTop, scrollEl.scrollTop + Math.round(drift))
        );
        if (nextTop !== scrollEl.scrollTop) {
          scrollEl.scrollTop = nextTop;
        }
        if (global.DiffMinimap) {
          global.DiffMinimap.scheduleRedraw();
        }
      });
      return;
    }

    if (mode === 'document') {
      const scrollEl = primaryPane;
      if (scrollEl.style.paddingBottom) scrollEl.style.paddingBottom = '';
      if (!anchorEl) return;

      const topMargin = 6;
      const sRect = scrollEl.getBoundingClientRect();
      const rRect = anchorEl.getBoundingClientRect();
      const rawDesiredTop = scrollEl.scrollTop + (rRect.top - sRect.top) - topMargin;
      const naturalMaxTop = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
      const targetTop = Math.max(0, Math.min(naturalMaxTop, Math.round(rawDesiredTop)));

      scrollEl.scrollTop = targetTop;

      gotoLockRaf = requestAnimationFrame(() => {
        gotoLockRaf = 0;
        if (!scrollEl.isConnected || !anchorEl || !anchorEl.isConnected) return;
        const liveMaxTop = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
        const drift =
          anchorEl.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top - topMargin;
        const nextTop = Math.max(
          0,
          Math.min(liveMaxTop, scrollEl.scrollTop + Math.round(drift))
        );
        if (nextTop !== scrollEl.scrollTop) {
          scrollEl.scrollTop = nextTop;
        }
        if (global.DiffMinimap) {
          global.DiffMinimap.scheduleRedraw();
        }
      });
    }
  }

  function executeGotoLine() {
    if (!state.leftDoc || !state.rightDoc || !state.currentResult) return;
    const rawVal = el.gotoLineInput ? el.gotoLineInput.value : '';
    const parsed = parseGotoInput(rawVal);
    if (!parsed.valid) {
      setGotoFeedback(parsed.message || '请输入有效的正整数行号', true);
      if (el.gotoLineInput) {
        el.gotoLineInput.focus();
        el.gotoLineInput.select();
      }
      return;
    }

    const mode = resolveComparisonMode();
    const res = state.currentResult;
    const targetSide = parsed.sideOverride || state.gotoSide || 'right';

    if (mode === 'table') {
      const rows = res.rows || [];
      const colObj = parsed.colLetter
        ? (res.columns || []).find(
            (c) => String(c.letter || '').toUpperCase() === parsed.colLetter
          )
        : null;

      // Ensure specified column is visible before measuring or jumping
      let colVisibilityChanged = false;
      if (colObj) {
        const cfg = getActiveSheetColConfig(res);
        if (cfg.hidden.has(colObj.colKey)) {
          cfg.hidden.delete(colObj.colKey);
          colVisibilityChanged = true;
        }
        if (state.hideSameCols && !colObj.hasDiff) {
          const colInDom = el.diffRenderRoot.querySelector(
            `col[data-col-key="${colObj.colKey}"]`
          );
          if (!colInDom || colVisibilityChanged) {
            state.hideSameCols = false;
            if (el.hideSameColsToggle) el.hideSameColsToggle.checked = false;
            if (el.hideSameColsChip) el.hideSameColsChip.classList.remove('checked');
            colVisibilityChanged = true;
          }
        }
      }

      // Special case: Row 1 when hasHeader is true (and Row 1 was consumed as header) -> scroll cleanly to top header
      if (
        state.hasHeader &&
        parsed.rowNum === 1 &&
        !rows.some((r) => r.rowNumA === 1 || r.rowNumB === 1)
      ) {
        dismissGotoPopoverBeforeScroll();
        if (colVisibilityChanged) {
          recomputeAndRender(false, false, { autoFocusFirst: false });
        }
        if (state.layout === 'split') syncSplitTableRowHeightsNow();
        clearGotoHighlights();

        const headRows = Array.from(el.diffRenderRoot.querySelectorAll('table.diff-grid > thead > tr'));
        let primaryHeadCell = null;
        headRows.forEach((trEl) => {
          void trEl.offsetWidth;
          trEl.classList.add('goto-target-active');
          if (colObj) {
            const thEl = trEl.querySelector(`th[data-th-col-key="${colObj.colKey}"]`);
            if (thEl) {
              void thEl.offsetWidth;
              thEl.classList.add('goto-cell-active');
              const ownerPane = trEl.closest('#splitLeftPane, #splitRightPane, #unifiedScrollContainer');
              if (
                !primaryHeadCell ||
                (targetSide === 'right' && ownerPane && ownerPane.id === 'splitRightPane') ||
                (targetSide === 'left' && ownerPane && ownerPane.id === 'splitLeftPane')
              ) {
                primaryHeadCell = thEl;
              }
            }
          }
        });

        const splitLeft = el.diffRenderRoot.querySelector('#splitLeftPane');
        const splitRight = el.diffRenderRoot.querySelector('#splitRightPane');
        const unified = el.diffRenderRoot.querySelector('#unifiedScrollContainer');
        const primaryPane =
          splitLeft && splitRight
            ? targetSide === 'right'
              ? splitRight
              : splitLeft
            : unified || splitLeft;
        const siblingPane =
          splitLeft && splitRight
            ? primaryPane === splitRight
              ? splitLeft
              : splitRight
            : null;

        scrollTargetToFirstRow({
          mode: 'table',
          primaryPane,
          siblingPane,
          anchorEl: null,
          targetCellEl: primaryHeadCell,
          isHeaderRow: true,
        });
        if (global.DiffMinimap) global.DiffMinimap.scheduleRedraw();
        return;
      }

      if (rows.length === 0) {
        setGotoFeedback('当前工作表没有可跳转的数据行', true);
        return;
      }

      dismissGotoPopoverBeforeScroll();

      const sideProp = targetSide === 'left' ? 'rowNumA' : 'rowNumB';
      const fallbackProp = targetSide === 'left' ? 'rowNumB' : 'rowNumA';
      let matchedRow = rows.find((r) => r[sideProp] === parsed.rowNum);
      if (!matchedRow && !parsed.sideOverride) {
        let maxSide = -Infinity;
        for (const r of rows) {
          const rn = r[sideProp];
          if (typeof rn === 'number' && rn > maxSide) maxSide = rn;
        }
        if (!Number.isFinite(maxSide) || parsed.rowNum > maxSide) {
          matchedRow = rows.find((r) => r[fallbackProp] === parsed.rowNum) || null;
        }
      }
      if (!matchedRow) {
        let bestRow = null;
        let bestDiff = Infinity;
        for (const r of rows) {
          const rn = r[sideProp];
          if (typeof rn !== 'number') continue;
          const d = Math.abs(rn - parsed.rowNum);
          if (d < bestDiff) {
            bestDiff = d;
            bestRow = r;
          }
        }
        if (!bestRow) {
          for (const r of rows) {
            const rn = r[fallbackProp];
            if (typeof rn !== 'number') continue;
            const d = Math.abs(rn - parsed.rowNum);
            if (d < bestDiff) {
              bestDiff = d;
              bestRow = r;
            }
          }
        }
        matchedRow = bestRow || rows[0];
      }

      const targetPairIdx = matchedRow.pairIndex;
      const rowInDom = Boolean(
        el.diffRenderRoot.querySelector(`tr[data-pair-idx="${targetPairIdx}"]`)
      );
      let needRerender = colVisibilityChanged;

      if (state.searchMode === 'filter' && state.searchQuery && !rowInDom) {
        state.searchMode = 'locate';
        syncSearchModeUI();
        needRerender = true;
      }
      if (state.onlyDiff && (!rowInDom || matchedRow.status === 'equal')) {
        state.pinnedContextAnchor = {
          mode: 'table',
          sheetIdx: state.activeSheetIndex,
          pairIdx: targetPairIdx,
          itemIndex: null,
        };
        if (!rowInDom) needRerender = true;
      }

      if (needRerender) {
        recomputeAndRender(false, false, { autoFocusFirst: false });
      }
      if (state.layout === 'split') {
        syncSplitTableRowHeightsNow();
      }

      clearGotoHighlights();
      const targetTrs = Array.from(
        el.diffRenderRoot.querySelectorAll(`tr[data-pair-idx="${targetPairIdx}"]`)
      );
      targetTrs.forEach((trEl) => {
        void trEl.offsetWidth;
        trEl.classList.add('goto-target-active');
      });

      const splitLeft = el.diffRenderRoot.querySelector('#splitLeftPane');
      const splitRight = el.diffRenderRoot.querySelector('#splitRightPane');
      const unified = el.diffRenderRoot.querySelector('#unifiedScrollContainer');
      const primaryPane =
        splitLeft && splitRight
          ? targetSide === 'right'
            ? splitRight
            : splitLeft
          : unified || splitLeft;
      const siblingPane =
        splitLeft && splitRight
          ? primaryPane === splitRight
            ? splitLeft
            : splitRight
          : null;

      let primaryCellEl = null;
      if (colObj) {
        const matchedCells = [];
        targetTrs.forEach((trEl) => {
          const ownerTbl = trEl.closest('table.diff-grid');
          if (!ownerTbl) return;
          const visCols = Array.from(ownerTbl.querySelectorAll('colgroup > col[data-col-key]'));
          const visIdx = visCols.findIndex(
            (c) => parseInt(c.getAttribute('data-col-key'), 10) === colObj.colKey
          );
          if (visIdx !== -1 && trEl.cells && trEl.cells[visIdx + 1]) {
            matchedCells.push(trEl.cells[visIdx + 1]);
          }
        });
        const nonMissing = matchedCells.filter((td) => !td.classList.contains('cell-missing-row'));
        const cellsToHighlight = nonMissing.length > 0 ? nonMissing : matchedCells;
        cellsToHighlight.forEach((td) => {
          void td.offsetWidth;
          td.classList.add('goto-cell-active');
          if (!primaryCellEl || (primaryPane && primaryPane.contains(td))) {
            primaryCellEl = td;
          }
        });
        if (!primaryCellEl && matchedCells.length > 0) {
          primaryCellEl =
            matchedCells.find((td) => primaryPane && primaryPane.contains(td)) || matchedCells[0];
        }
      }

      const anchorTr =
        targetTrs.find((trEl) => primaryPane && primaryPane.contains(trEl)) || targetTrs[0];
      scrollTargetToFirstRow({
        mode: 'table',
        primaryPane,
        siblingPane,
        anchorEl: anchorTr,
        targetCellEl: primaryCellEl,
        isHeaderRow: false,
      });

      if (global.DiffMinimap) {
        if (matchedRow.status !== 'equal') {
          global.DiffMinimap.setActiveFocusAnchor(String(targetPairIdx));
        }
        global.DiffMinimap.scheduleRedraw();
      }
      return;
    }

    if (mode === 'text') {
      const rows = res.rows || [];
      if (rows.length === 0) {
        setGotoFeedback('当前文本没有可跳转的行', true);
        return;
      }

      dismissGotoPopoverBeforeScroll();

      const sideProp = targetSide === 'left' ? 'lineA' : 'lineB';
      const fallbackProp = targetSide === 'left' ? 'lineB' : 'lineA';
      let matchedRow = rows.find((r) => r[sideProp] === parsed.rowNum);
      if (!matchedRow && !parsed.sideOverride) {
        let maxSide = -Infinity;
        for (const r of rows) {
          const ln = r[sideProp];
          if (typeof ln === 'number' && ln > maxSide) maxSide = ln;
        }
        if (!Number.isFinite(maxSide) || parsed.rowNum > maxSide) {
          matchedRow = rows.find((r) => r[fallbackProp] === parsed.rowNum) || null;
        }
      }
      if (!matchedRow) {
        let bestRow = null;
        let bestDiff = Infinity;
        for (const r of rows) {
          const ln = r[sideProp];
          if (typeof ln !== 'number') continue;
          const d = Math.abs(ln - parsed.rowNum);
          if (d < bestDiff) {
            bestDiff = d;
            bestRow = r;
          }
        }
        if (!bestRow) {
          for (const r of rows) {
            const ln = r[fallbackProp];
            if (typeof ln !== 'number') continue;
            const d = Math.abs(ln - parsed.rowNum);
            if (d < bestDiff) {
              bestDiff = d;
              bestRow = r;
            }
          }
        }
        matchedRow = bestRow || rows[0];
      }

      const targetItemIdx = matchedRow.index;
      const rowInDom = Boolean(
        el.diffRenderRoot.querySelector(`tr[data-item-index="${targetItemIdx}"]`)
      );
      let needRerender = false;

      if (state.searchMode === 'filter' && state.searchQuery && !rowInDom) {
        state.searchMode = 'locate';
        syncSearchModeUI();
        needRerender = true;
      }
      if (state.onlyDiff && (!rowInDom || matchedRow.status === 'equal')) {
        state.pinnedContextAnchor = {
          mode: 'text',
          sheetIdx: state.activeSheetIndex,
          pairIdx: null,
          itemIndex: targetItemIdx,
        };
        if (!rowInDom) needRerender = true;
      }

      if (needRerender) {
        recomputeAndRender(false, false, { autoFocusFirst: false });
      }

      clearGotoHighlights();
      const targetTr = el.diffRenderRoot.querySelector(`tr[data-item-index="${targetItemIdx}"]`);
      if (targetTr) {
        void targetTr.offsetWidth;
        targetTr.classList.add('goto-target-active');
        const textScroll = el.diffRenderRoot.querySelector('.text-diff-scroll');
        scrollTargetToFirstRow({
          mode: 'text',
          primaryPane: textScroll,
          siblingPane: null,
          anchorEl: targetTr,
          targetCellEl: null,
          isHeaderRow: false,
        });
      }

      if (global.DiffMinimap) {
        if (matchedRow.status !== 'equal') {
          global.DiffMinimap.setActiveFocusAnchor(String(targetItemIdx));
        }
        global.DiffMinimap.scheduleRedraw();
      }
      return;
    }

    if (mode === 'document') {
      const items = res.items || [];
      if (items.length === 0) {
        setGotoFeedback('当前文档没有可跳转的段落或内容块', true);
        return;
      }

      dismissGotoPopoverBeforeScroll();

      const clamped = Math.max(1, Math.min(items.length, parsed.rowNum));
      const matchedItem = items[clamped - 1];
      const targetItemIdx = matchedItem ? matchedItem.index : clamped - 1;
      const blockInDom = Boolean(
        el.diffRenderRoot.querySelector(`.doc-container > [data-item-index="${targetItemIdx}"]`)
      );
      let needRerender = false;

      if (state.searchMode === 'filter' && state.searchQuery && !blockInDom) {
        state.searchMode = 'locate';
        syncSearchModeUI();
        needRerender = true;
      }
      if (state.onlyDiff && (!blockInDom || (matchedItem && matchedItem.status === 'equal'))) {
        state.pinnedContextAnchor = {
          mode: 'document',
          sheetIdx: state.activeSheetIndex,
          pairIdx: null,
          itemIndex: targetItemIdx,
        };
        if (!blockInDom) needRerender = true;
      }

      if (needRerender) {
        recomputeAndRender(false, false, { autoFocusFirst: false });
      }

      clearGotoHighlights();
      const targetBlock = el.diffRenderRoot.querySelector(
        `.doc-container > [data-item-index="${targetItemIdx}"]`
      );
      if (targetBlock) {
        void targetBlock.offsetWidth;
        targetBlock.classList.add('goto-target-active');
        const docScroll = el.diffRenderRoot.querySelector('.doc-scroll');
        scrollTargetToFirstRow({
          mode: 'document',
          primaryPane: docScroll,
          siblingPane: null,
          anchorEl: targetBlock,
          targetCellEl: null,
          isHeaderRow: false,
        });
      }

      if (global.DiffMinimap) {
        if (matchedItem && matchedItem.status !== 'equal') {
          global.DiffMinimap.setActiveFocusAnchor(String(targetItemIdx));
        }
        global.DiffMinimap.scheduleRedraw();
      }
    }
  }

  let lastSentWatchSignature = null;
  let reloadToastFadeTimer = 0;
  let reloadToastHideTimer = 0;

  function isFileChangedModalOpen() {
    return Boolean(el.fileChangedModal && !el.fileChangedModal.classList.contains('hidden'));
  }

  function hideFileChangedModal() {
    if (el.fileChangedModal) {
      el.fileChangedModal.classList.add('hidden');
    }
  }

  function syncReloadBtnBadge() {
    if (!el.reloadFilesBtn) return;
    if (state.hasPendingDiskUpdate) {
      el.reloadFilesBtn.classList.add('has-disk-update');
      el.reloadFilesBtn.textContent = '↻ 刷新 (有更新)';
    } else {
      el.reloadFilesBtn.classList.remove('has-disk-update');
      el.reloadFilesBtn.textContent = '↻ 刷新';
    }
  }

  function clearDiskUpdateState() {
    state.hasPendingDiskUpdate = false;
    state.latestWatchToken = '';
    state.dismissedWatchToken = '';
    hideFileChangedModal();
    syncReloadBtnBadge();
  }

  function deferReload() {
    if (state.latestWatchToken) {
      state.dismissedWatchToken = state.latestWatchToken;
    }
    hideFileChangedModal();
    syncReloadBtnBadge();
  }

  function triggerDiskReload(fromConfirmModal) {
    if (fromConfirmModal && el.autoReloadSessionToggle) {
      state.autoReloadOnChange = Boolean(el.autoReloadSessionToggle.checked);
    }
    state.dismissedWatchToken = '';
    hideFileChangedModal();
    const leftPath = (state.leftDoc && state.leftDoc.filePath) || null;
    const rightPath = (state.rightDoc && state.rightDoc.filePath) || null;
    if (hasNativeBridge() && (leftPath || rightPath)) {
      postNativeMessage({
        action: 'reloadPaths',
        leftPath,
        rightPath,
      });
    }
  }

  function showReloadToast(message) {
    if (!el.reloadToast) return;
    clearTimeout(reloadToastFadeTimer);
    clearTimeout(reloadToastHideTimer);
    el.reloadToast.textContent = message || '已自动刷新外部更新的文件';
    el.reloadToast.classList.remove('hidden', 'is-fading');
    reloadToastFadeTimer = setTimeout(() => {
      if (el.reloadToast) {
        el.reloadToast.classList.add('is-fading');
      }
    }, 2050);
    reloadToastHideTimer = setTimeout(() => {
      if (el.reloadToast) {
        el.reloadToast.classList.add('hidden');
        el.reloadToast.classList.remove('is-fading');
      }
    }, 2400);
  }

  function syncWatchedPathsToNative(forceResend) {
    if (!hasNativeBridge()) return;
    const isHome =
      !state.leftDoc ||
      !state.rightDoc ||
      !el.diffRenderRoot ||
      el.diffRenderRoot.classList.contains('hidden');
    const leftPath = isHome ? null : (state.leftDoc && state.leftDoc.filePath) || null;
    const rightPath = isHome ? null : (state.rightDoc && state.rightDoc.filePath) || null;
    const sig = isHome ? '__HOME__' : `${leftPath || ''}||${rightPath || ''}`;
    if (!forceResend && sig === lastSentWatchSignature) {
      return;
    }
    lastSentWatchSignature = sig;
    postNativeMessage({
      action: 'watchPaths',
      leftPath,
      rightPath,
    });
  }

  function updateReloadBtnVisibility() {
    const canReloadDisk = Boolean(
      hasNativeBridge() &&
        ((state.leftDoc && state.leftDoc.filePath) ||
          (state.rightDoc && state.rightDoc.filePath))
    );
    if (el.reloadFilesBtn) {
      el.reloadFilesBtn.classList.toggle('hidden', !canReloadDisk);
      syncReloadBtnBadge();
    }
  }

  function getSearchPlaceholder(mode) {
    const isWinOrLinux = /Win|Linux/i.test(navigator.platform || navigator.userAgent || '');
    if (mode === 'filter') {
      return '搜索过滤条目...';
    }
    return isWinOrLinux ? '查找定位内容 (Ctrl+F)...' : '查找定位内容 (⌘F)...';
  }

  function syncSearchModeUI() {
    if (el.searchModeSegmented) {
      el.searchModeSegmented.querySelectorAll('button[data-search-mode]').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-search-mode') === state.searchMode);
      });
    }
    if (el.searchInput) {
      el.searchInput.placeholder = getSearchPlaceholder(state.searchMode);
    }
  }

  function getActiveSearchHitIndex() {
    if (!global.SearchNavigator || typeof global.SearchNavigator.getState !== 'function') {
      return undefined;
    }
    const navSt = global.SearchNavigator.getState();
    if (!navSt) return undefined;
    if (typeof navSt.activeHitIndex === 'number' && navSt.activeHitIndex >= 0) {
      return navSt.activeHitIndex;
    }
    if (typeof navSt.activeIndex === 'number' && navSt.activeIndex >= 0) {
      return navSt.activeIndex;
    }
    return undefined;
  }

  function refreshSearchNavigator(navOpts) {
    if (!global.SearchNavigator || typeof global.SearchNavigator.refresh !== 'function') return;
    const opts = navOpts || {};
    global.SearchNavigator.refresh({
      renderRoot: el.diffRenderRoot,
      query: state.searchQuery,
      searchMode: state.searchMode,
      comparisonMode: resolveComparisonMode(),
      layout: state.layout,
      pairedSheets: state.pairedSheets,
      activeSheetIndex: state.activeSheetIndex,
      currentResult: state.currentResult,
      autoFocusFirst: Boolean(opts.autoFocusFirst),
      preserveHitIndex: opts.preserveHitIndex,
    });
  }

  function initSearchNavigator() {
    syncSearchModeUI();
    if (!global.SearchNavigator || typeof global.SearchNavigator.init !== 'function') return;
    global.SearchNavigator.init({
      onRequestLocateMode(preserveHitIndex) {
        const fallbackIdx = getActiveSearchHitIndex();
        const targetIdx =
          typeof preserveHitIndex === 'number' && preserveHitIndex >= 0
            ? preserveHitIndex
            : fallbackIdx;
        state.searchMode = 'locate';
        syncSearchModeUI();
        if (state.leftDoc && state.rightDoc) {
          recomputeAndRender(false, false, {
            autoFocusFirst: targetIdx == null,
            preserveHitIndex: targetIdx,
          });
        } else {
          refreshSearchNavigator({
            autoFocusFirst: targetIdx == null,
            preserveHitIndex: targetIdx,
          });
        }
      },
      onJumpToSheet(sheetIdx) {
        if (
          typeof sheetIdx !== 'number' ||
          sheetIdx < 0 ||
          sheetIdx >= state.pairedSheets.length
        ) {
          return;
        }
        state.activeSheetIndex = sheetIdx;
        state.customColWidths.clear();
        state.keyColValue = 'auto';
        state.pinnedContextAnchor = null;
        lastSearchOriginAnchor = null;
        recomputeAndRender(false, false, { autoFocusFirst: true });
      },
      onPaneVisibilityChange() {
        if (!state.leftDoc || !state.rightDoc) return;
        const mode = resolveComparisonMode();
        if (mode === 'table') {
          if (state.isFitWidthActive && state.lastTableNaturalWidth > 0) {
            fitColumnsExactlyToViewport();
          } else if (state.layout === 'split') {
            syncSplitTableRowHeights();
          } else if (global.DiffMinimap) {
            global.DiffMinimap.scheduleRedraw();
          }
        } else if (global.DiffMinimap) {
          global.DiffMinimap.scheduleRedraw();
        }
      },
    });
  }

  /**
   * Main orchestrator: compute diffs and render active view.
   */
  function recomputeAndRender(recomputeAllSheets, shouldRecordHistory, searchNavOpts) {
    if (!state.leftDoc || !state.rightDoc) return;

    const opts = searchNavOpts || {};
    const prevActiveHitIdx = getActiveSearchHitIndex();
    const explicitAnchor =
      opts.preserveViewportAnchor && typeof opts.preserveViewportAnchor === 'object'
        ? opts.preserveViewportAnchor
        : null;
    const explicitZeroHitAnchor =
      opts.fallbackAnchorOnZeroHits && typeof opts.fallbackAnchorOnZeroHits === 'object'
        ? opts.fallbackAnchorOnZeroHits
        : null;
    const capturedAnchor =
      explicitAnchor ||
      explicitZeroHitAnchor ||
      (opts.preserveViewport || opts.fallbackAnchorOnZeroHits === true
        ? captureViewportAnchor()
        : null);

    el.welcomeState.classList.add('hidden');
    el.diffRenderRoot.classList.remove('hidden');
    el.exportHtmlBtn.disabled = false;
    if (el.gotoLineBtn) el.gotoLineBtn.disabled = false;
    updateReloadBtnVisibility();

    const mode = resolveComparisonMode();
    const diffOpts = {
      hasHeader: state.hasHeader,
      alignColsByName: true,
      keyColIndex: parseKeyColOption(),
      ignoreWhitespace: state.ignoreWhitespace,
      ignoreCase: false,
    };

    if (mode === 'table') {
      const buildSheetDiffOpts = (sIdx) =>
        Object.assign({}, diffOpts, {
          ignoreAutoSequence: state.ignoreAutoSequence,
          ignoredColKeys: state.sheetColConfigs.has(sIdx)
            ? state.sheetColConfigs.get(sIdx).ignored
            : null,
        });

      if (recomputeAllSheets || state.pairedSheets.length === 0) {
        state.pairedSheets = buildPairedSheets(state.leftDoc, state.rightDoc);
        state.pairedSheets.forEach((sh, sIdx) => {
          sh.diffCache = diffTables(sh.rowsA, sh.rowsB, buildSheetDiffOpts(sIdx));
        });
      } else {
        const activeSh = state.pairedSheets[state.activeSheetIndex];
        if (activeSh) {
          activeSh.diffCache = diffTables(
            activeSh.rowsA,
            activeSh.rowsB,
            buildSheetDiffOpts(state.activeSheetIndex)
          );
        }
      }

      updateToolbarVisibility('table');
      renderSheetTabsBar();

      const activeSheet = state.pairedSheets[state.activeSheetIndex] || state.pairedSheets[0];
      if (activeSheet && activeSheet.diffCache) {
        populateKeyColSelect(activeSheet.diffCache.columns);
        state.currentResult = activeSheet.diffCache;
        renderTableView(activeSheet.diffCache);
      }
    } else if (mode === 'document') {
      updateToolbarVisibility('document');
      const blocksA = state.leftDoc.blocks || parseMarkdownBlocks(extractPlainTextForDoc(state.leftDoc));
      const blocksB = state.rightDoc.blocks || parseMarkdownBlocks(extractPlainTextForDoc(state.rightDoc));
      const docDiff = diffDocuments(blocksA, blocksB, diffOpts);
      state.currentResult = docDiff;
      renderDocumentView(docDiff);
    } else {
      updateToolbarVisibility('text');
      const textA = extractPlainTextForDoc(state.leftDoc);
      const textB = extractPlainTextForDoc(state.rightDoc);
      const textDiff = diffTextLines(textA, textB, diffOpts);
      state.currentResult = textDiff;
      renderTextLineView(textDiff);
    }

    if (mode === 'table' && state.isFitWidthActive && state.lastTableNaturalWidth > 0) {
      fitColumnsExactlyToViewport();
    } else {
      el.diffRenderRoot.style.setProperty('--z', String(state.zoomLevel || 1));
    }

    collectDiffAnchors(true);
    if (global.DiffMinimap) {
      const firstAnchor = state.diffAnchors[0] ? state.diffAnchors[0].id : null;
      global.DiffMinimap.setActiveFocusAnchor(firstAnchor);
      global.DiffMinimap.refresh(el.diffRenderRoot, state.currentResult);
    }

    refreshSearchNavigator(
      searchNavOpts
        ? {
            autoFocusFirst: Boolean(opts.autoFocusFirst),
            preserveHitIndex: opts.preserveHitIndex,
          }
        : {
            autoFocusFirst: false,
            preserveHitIndex: prevActiveHitIdx,
          }
    );

    // Restore element-relative viewport anchor AFTER refreshSearchNavigator (which closes/opens
    // the 288px #searchNavSidebar and triggers row-height / fit-width reflow).
    let shouldRestoreAnchor = Boolean(explicitAnchor || opts.preserveViewport);
    if (!shouldRestoreAnchor && opts.fallbackAnchorOnZeroHits && state.searchQuery) {
      const navSt =
        global.SearchNavigator && typeof global.SearchNavigator.getState === 'function'
          ? global.SearchNavigator.getState()
          : null;
      const totalHits = navSt
        ? navSt.totalHits
        : el.diffRenderRoot.querySelectorAll('mark.kw-hit').length;
      if (totalHits === 0) {
        shouldRestoreAnchor = true;
      }
    }
    if (shouldRestoreAnchor && capturedAnchor) {
      restoreViewportAnchor(capturedAnchor);
    }

    if (el.gotoLinePopover && !el.gotoLinePopover.classList.contains('hidden')) {
      updateGotoPopoverMeta();
    }

    if (shouldRecordHistory && global.HistoryStore && state.currentResult) {
      global.HistoryStore.recordComparison(state.leftDoc, state.rightDoc, state.currentResult, {
        layout: state.layout,
        docView: state.docView,
        zoom: state.zoomLevel,
        ignoreAutoSequence: state.ignoreAutoSequence,
        colConfigs: serializeSheetColConfigs(),
      });
    }

    syncWatchedPathsToNative(false);
  }

  // =========================================================
  // Comparison History Rendering & Restoration
  // =========================================================
  function formatHistoryTime(ts) {
    if (!ts) return '';
    const diffSec = Math.floor((Date.now() - ts) / 1000);
    if (diffSec < 60) return '刚刚';
    const d = new Date(ts);
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate()
    ) {
      return `今天 ${hhmm}`;
    }
    const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (
      d.getFullYear() === yest.getFullYear() &&
      d.getMonth() === yest.getMonth() &&
      d.getDate() === yest.getDate()
    ) {
      return `昨天 ${hhmm}`;
    }
    if (d.getFullYear() === now.getFullYear()) {
      return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm}`;
    }
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm}`;
  }

  function formatDirHint(leftPath, rightPath) {
    if (!leftPath && !rightPath) return '本地快照';
    function parentDir(p) {
      if (!p) return '';
      const parts = p.replace(/\\/g, '/').split('/').filter(Boolean);
      if (parts.length <= 2) return '/' + parts.slice(0, -1).join('/');
      return '…/' + parts.slice(-3, -1).join('/');
    }
    const dA = parentDir(leftPath);
    const dB = parentDir(rightPath);
    return dA === dB ? dA : `${dA} ⇄ ${dB}`;
  }

  function kindIcon(kind) {
    if (kind === 'table') return '📊';
    if (kind === 'document') return '📝';
    if (kind === 'markdown') return '📑';
    return '📄';
  }

  function buildHistoryListHtml(entries, filterQuery) {
    const q = (filterQuery || '').trim().toLowerCase();
    const filtered = q
      ? entries.filter(
          (it) =>
            (it.leftName && it.leftName.toLowerCase().includes(q)) ||
            (it.rightName && it.rightName.toLowerCase().includes(q)) ||
            (it.leftPath && it.leftPath.toLowerCase().includes(q)) ||
            (it.rightPath && it.rightPath.toLowerCase().includes(q))
        )
      : entries;

    if (filtered.length === 0) {
      return `<div class="history-empty-tip">${
        entries.length === 0 ? '暂无对比历史记录，对比过的文件会自动保存在这里' : '没有匹配该关键词的历史记录'
      }</div>`;
    }

    return filtered
      .map((item) => {
        const st = item.stats || { mod: 0, ins: 0, del: 0, eq: 0 };
        const hasDiff = st.mod + st.ins + st.del > 0;
        let statsHtml = '';
        if (!hasDiff) {
          statsHtml = `<span class="stat-pill ins">✓ 一致</span>`;
        } else {
          if (st.mod > 0) statsHtml += `<span class="stat-pill mod">改 ${st.mod}</span>`;
          if (st.ins > 0) statsHtml += `<span class="stat-pill ins">增 ${st.ins}</span>`;
          if (st.del > 0) statsHtml += `<span class="stat-pill del">删 ${st.del}</span>`;
        }

        const pinCls = item.pinned ? 'pinned' : '';
        const pinChar = item.pinned ? '★' : '☆';
        const fullTooltip =
          item.leftPath && item.rightPath
            ? `基准: ${item.leftPath}\n对比: ${item.rightPath}\n点击直接加载`
            : `${item.leftName} ⇄ ${item.rightName}\n点击直接加载`;

        const subInfo = `${item.formatLabel || '文档'} · ${formatDirHint(item.leftPath, item.rightPath)} · ${formatHistoryTime(item.updatedAt)}`;

        return `<div class="history-item" data-history-id="${escapeHtml(item.id)}" title="${escapeHtml(fullTooltip)}">
          <button type="button" class="history-pin-btn ${pinCls}" data-pin-id="${escapeHtml(item.id)}" title="${item.pinned ? '取消置顶收藏' : '收藏置顶该对比组合'}">${pinChar}</button>
          <span class="history-icon">${kindIcon(item.kind)}</span>
          <div class="history-main">
            <div class="history-names">
              <span class="history-fname">${escapeHtml(item.leftName)}</span>
              <span class="history-arrow">⇄</span>
              <span class="history-fname">${escapeHtml(item.rightName)}</span>
            </div>
            <div class="history-sub">${escapeHtml(subInfo)}</div>
          </div>
          <div class="history-stats">${statsHtml}</div>
          <button type="button" class="history-del-btn" data-del-id="${escapeHtml(item.id)}" title="删除此条历史记录">✕</button>
        </div>`;
      })
      .join('');
  }

  function bindHistoryContainerEvents(container) {
    container.querySelectorAll('[data-pin-id]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-pin-id');
        global.HistoryStore.togglePin(id);
      });
    });

    container.querySelectorAll('[data-del-id]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-del-id');
        global.HistoryStore.removeEntry(id);
      });
    });

    container.querySelectorAll('.history-item').forEach((row) => {
      row.addEventListener('click', async () => {
        const id = row.getAttribute('data-history-id');
        try {
          const res = await global.HistoryStore.loadEntryData(id);
          el.historyModal.classList.add('hidden');
          if (!res.handledByNative) {
            applyRestoredDocs(res.leftDoc, res.rightDoc, res.meta);
          }
        } catch (err) {
          alert(err.message || String(err));
        }
      });
    });
  }

  function applyRestoredDocs(leftDoc, rightDoc, meta) {
    state.leftDoc = leftDoc;
    state.rightDoc = rightDoc;
    updateSlotUI('left', leftDoc);
    updateSlotUI('right', rightDoc);
    clearDiskUpdateState();
    lastSentWatchSignature = null;
    updateReloadBtnVisibility();
    state.activeSheetIndex = 0;
    state.customColWidths.clear();
    state.sheetColConfigs.clear();
    state.keyColValue = 'auto';
    state.expandedHunks.clear();
    state.pinnedContextAnchor = null;
    lastSearchOriginAnchor = null;

    if (meta && meta.prefs) {
      if (meta.prefs.colConfigs) {
        hydrateSheetColConfigs(meta.prefs.colConfigs);
      }
      if (typeof meta.prefs.ignoreAutoSequence === 'boolean') {
        syncIgnoreAutoSeqUI(meta.prefs.ignoreAutoSequence);
      }
      if (meta.prefs.layout && (meta.prefs.layout === 'split' || meta.prefs.layout === 'unified')) {
        state.layout = meta.prefs.layout;
        el.layoutSegmented.querySelectorAll('button').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-layout') === state.layout);
        });
      }
      if (meta.prefs.docView && (meta.prefs.docView === 'structured' || meta.prefs.docView === 'source')) {
        state.docView = meta.prefs.docView;
        el.docViewSegmented.querySelectorAll('button').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-docview') === state.docView);
        });
      }
      if (typeof meta.prefs.zoom === 'number') {
        applyZoomLevel(meta.prefs.zoom, false);
      }
    }
    recomputeAndRender(true, true, { autoFocusFirst: Boolean(state.searchQuery) });
  }

  function refreshHistoryViews() {
    if (!global.HistoryStore) return;
    const list = global.HistoryStore.getList();
    const count = list.length;

    // Top bar badge
    el.historyCountBadge.textContent = String(count);
    el.historyCountBadge.classList.toggle('hidden', count === 0);

    // Welcome screen inline history card
    el.welcomeHistoryCard.classList.toggle('hidden', count === 0);
    el.welcomeState.classList.toggle('no-history', count === 0);
    el.welcomeHistoryTotal.textContent = `(${count} 条)`;
    el.welcomeHistoryList.innerHTML = buildHistoryListHtml(list, el.welcomeHistorySearch.value);
    bindHistoryContainerEvents(el.welcomeHistoryList);

    // Modal list
    el.modalHistoryList.innerHTML = buildHistoryListHtml(list, el.modalHistorySearch.value);
    bindHistoryContainerEvents(el.modalHistoryList);
  }

  function showHomeView() {
    state.pinnedContextAnchor = null;
    lastSearchOriginAnchor = null;
    clearDiskUpdateState();
    closeGotoLinePopover();
    if (el.gotoLineBtn) el.gotoLineBtn.disabled = true;
    el.diffRenderRoot.classList.add('hidden');
    el.outlineSidebar.classList.add('hidden');
    if (el.searchNavSidebar) el.searchNavSidebar.classList.add('hidden');
    if (el.searchPaneToggleBtn) el.searchPaneToggleBtn.classList.remove('active');
    el.sheetsBar.classList.add('hidden');
    if (global.DiffMinimap) global.DiffMinimap.hide();
    el.welcomeState.classList.remove('hidden');
    syncWatchedPathsToNative(true);
    refreshHistoryViews();
  }

  /**
   * Export current comparison view into a standalone single-file HTML report.
   */
  async function exportStandaloneHtml() {
    if (!state.leftDoc || !state.rightDoc) return;
    let cssText = '';
    try {
      const sheet = Array.from(document.styleSheets).find((s) => s.href && s.href.includes('styles.css'));
      if (sheet && sheet.cssRules) {
        cssText = Array.from(sheet.cssRules)
          .map((r) => r.cssText)
          .join('\n');
      }
    } catch (_) {
      // Fallback fetch when running over http://
      try {
        const resp = await fetch('css/styles.css');
        cssText = await resp.text();
      } catch (__) {}
    }

    const themeAttr = document.documentElement.getAttribute('data-theme') || 'light';
    const wrapClass = state.wordWrap ? 'wrap-enabled' : 'wrap-disabled';
    const title = `对比报告: ${state.leftDoc.fileName} ↔ ${state.rightDoc.fileName}`;

    const reportHtml = `<!DOCTYPE html>
<html lang="zh-CN" data-theme="${themeAttr}">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(title)}</title>
<style>
${cssText}
html, body { overflow: auto !important; height: auto !important; }
.report-header { padding: 14px 20px; background: var(--bg-panel); border-bottom: 1px solid var(--border); display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; }
.table-unified-scroll, .table-split-pane, .doc-scroll, .text-diff-scroll { overflow: visible !important; }
.table-split-container { overflow-x: auto !important; }
.col-resizer { display: none; }
</style>
</head>
<body class="${wrapClass}">
  <div class="report-header">
    <div>
      <strong>${escapeHtml(state.leftDoc.fileName)}</strong>
      <span style="margin:0 8px;color:var(--text-muted);">⇄</span>
      <strong>${escapeHtml(state.rightDoc.fileName)}</strong>
    </div>
    <div class="stats-bar">${el.statsBar.innerHTML}</div>
  </div>
  <div>${el.diffRenderRoot.innerHTML}</div>
</body>
</html>`;

    const defaultFileName = `对比报告_${state.leftDoc.fileName}_vs_${state.rightDoc.fileName}.html`;
    if (hasNativeBridge()) {
      postNativeMessage({
        action: 'saveReport',
        fileName: defaultFileName,
        content: reportHtml,
      });
      return;
    }

    const blob = new Blob([reportHtml], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = defaultFileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  /**
   * Parse pasted clipboard text into an appropriate Doc model.
   */
  function buildDocFromPastedText(rawText, labelName, fmtChoice) {
    const text = (rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    let fmt = fmtChoice;
    if (fmt === 'auto') {
      const trimmed = text.trim();
      if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        try {
          JSON.parse(trimmed);
          fmt = 'json';
        } catch (_) {}
      }
      if (fmt === 'auto') {
        const firstLines = text.split('\n').slice(0, 6).filter(Boolean);
        if (firstLines.length >= 1 && firstLines.every((l) => l.includes('\t'))) {
          fmt = 'tsv';
        } else if (/^(#{1,6}\s+|\|.*\|)/m.test(text)) {
          fmt = 'markdown';
        } else {
          fmt = 'text';
        }
      }
    }

    if (fmt === 'tsv') return parseDelimitedText(text, `${labelName}.tsv`, '\t');
    if (fmt === 'csv') return parseDelimitedText(text, `${labelName}.csv`, ',');
    if (fmt === 'markdown') {
      return {
        kind: 'markdown',
        formatLabel: '粘贴 Markdown',
        fileName: `${labelName}.md`,
        text,
        blocks: parseMarkdownBlocks(text),
      };
    }
    if (fmt === 'json') {
      let pretty = null;
      try {
        pretty = JSON.stringify(JSON.parse(text), null, 2);
      } catch (_) {}
      return {
        kind: 'text',
        formatLabel: '粘贴 JSON',
        fileName: `${labelName}.json`,
        ext: 'json',
        text,
        prettyJson: pretty,
      };
    }
    return {
      kind: 'text',
      formatLabel: '粘贴文本',
      fileName: `${labelName}.txt`,
      ext: 'txt',
      text,
    };
  }

  function hasMacBridge() {
    return Boolean(
      window.webkit &&
        window.webkit.messageHandlers &&
        window.webkit.messageHandlers.nativeBridge
    );
  }

  function hasWinBridge() {
    return Boolean(
      window.chrome &&
        window.chrome.webview &&
        typeof window.chrome.webview.postMessage === 'function'
    );
  }

  function hasNativeBridge() {
    return hasMacBridge() || hasWinBridge();
  }

  function postNativeMessage(msg) {
    if (hasMacBridge()) {
      window.webkit.messageHandlers.nativeBridge.postMessage(msg);
    } else if (hasWinBridge()) {
      window.chrome.webview.postMessage(msg);
    }
  }

  /**
   * On Windows WebView2, forwarding dropped File objects via postMessageWithAdditionalObjects
   * lets the C# host read CoreWebView2File.Path so comparison history records real disk paths!
   */
  function tryForwardDropToWebView2(files, specificSide, clientX, clientY) {
    if (
      hasWinBridge() &&
      typeof window.chrome.webview.postMessageWithAdditionalObjects === 'function'
    ) {
      try {
        window.chrome.webview.postMessageWithAdditionalObjects(
          {
            action: 'nativeDropFiles',
            side: specificSide || null,
            clientX: clientX || 0,
            clientY: clientY || 0,
          },
          files.slice(0, 2)
        );
        return true;
      } catch (_) {
        return false;
      }
    }
    return false;
  }

  function base64ToArrayBuffer(b64) {
    const bin = atob(b64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes.buffer;
  }

  // =========================================================
  // Event Listeners & Drag-and-Drop Wiring
  // =========================================================
  let pendingSearchFlushFn = null;

  function setupEvents() {
    el.leftSlot.addEventListener('click', () => {
      if (hasNativeBridge()) postNativeMessage({ action: 'pickFile', side: 'left' });
      else el.leftFileInput.click();
    });
    el.rightSlot.addEventListener('click', () => {
      if (hasNativeBridge()) postNativeMessage({ action: 'pickFile', side: 'right' });
      else el.rightFileInput.click();
    });
    el.pickBothBtn.addEventListener('click', () => {
      if (hasNativeBridge()) postNativeMessage({ action: 'pickBothFiles' });
      else el.multiFileInput.click();
    });

    el.leftFileInput.addEventListener('change', (e) => {
      if (e.target.files[0]) loadSingleFile('left', e.target.files[0]);
      e.target.value = '';
    });
    el.rightFileInput.addEventListener('change', (e) => {
      if (e.target.files[0]) loadSingleFile('right', e.target.files[0]);
      e.target.value = '';
    });
    el.multiFileInput.addEventListener('change', (e) => {
      const files = Array.from(e.target.files || []);
      if (files.length >= 2) {
        loadTwoFiles(files[0], files[1]);
      } else if (files.length === 1) {
        loadSingleFile(!state.leftDoc ? 'left' : 'right', files[0]);
      }
      e.target.value = '';
    });

    // Drag and drop on individual slots and global window (supports dropping 2 files at once!)
    function bindDropTarget(targetEl, specificSide) {
      targetEl.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        targetEl.classList.add('drag-over');
      });
      targetEl.addEventListener('dragleave', (e) => {
        e.preventDefault();
        targetEl.classList.remove('drag-over');
      });
      targetEl.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        targetEl.classList.remove('drag-over');
        const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
        if (files.length === 0) return;
        if (tryForwardDropToWebView2(files, specificSide, e.clientX, e.clientY)) return;
        if (files.length >= 2) {
          loadTwoFiles(files[0], files[1]);
        } else if (specificSide) {
          loadSingleFile(specificSide, files[0]);
        } else {
          loadSingleFile(!state.leftDoc ? 'left' : 'right', files[0]);
        }
      });
    }

    bindDropTarget(el.leftSlot, 'left');
    bindDropTarget(el.rightSlot, 'right');
    bindDropTarget(el.welcomeDropCard, null);
    document.body.addEventListener('dragover', (e) => e.preventDefault());
    document.body.addEventListener('drop', (e) => {
      e.preventDefault();
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      if (files.length === 0) return;
      if (tryForwardDropToWebView2(files, null, e.clientX, e.clientY)) return;
      if (files.length >= 2) loadTwoFiles(files[0], files[1]);
      else if (files.length === 1) loadSingleFile(!state.leftDoc ? 'left' : 'right', files[0]);
    });

    // Swap Left & Right
    el.swapBtn.addEventListener('click', () => {
      if (!state.leftDoc && !state.rightDoc) return;
      const tmp = state.leftDoc;
      state.leftDoc = state.rightDoc;
      state.rightDoc = tmp;
      clearDiskUpdateState();
      lastSentWatchSignature = null;
      state.sheetColConfigs.clear();
      state.pinnedContextAnchor = null;
      lastSearchOriginAnchor = null;
      updateSlotUI('left', state.leftDoc);
      updateSlotUI('right', state.rightDoc);
      updateReloadBtnVisibility();
      if (state.leftDoc && state.rightDoc) {
        recomputeAndRender(true, true, { autoFocusFirst: Boolean(state.searchQuery) });
      }
    });

    // Layout Segmented (Split vs Unified)
    el.layoutSegmented.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-layout');
        if (next === state.layout) return;
        state.layout = next;
        el.layoutSegmented.querySelectorAll('button').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.customColWidths.clear();
        recomputeAndRender(false, false, {
          preserveViewport: !state.searchQuery,
          preserveHitIndex: getActiveSearchHitIndex(),
        });
      });
    });

    // Doc View Segmented (Structured vs Source)
    el.docViewSegmented.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-docview');
        if (next === state.docView) return;
        state.docView = next;
        state.pinnedContextAnchor = null;
        lastSearchOriginAnchor = null;
        el.docViewSegmented.querySelectorAll('button').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        recomputeAndRender(false);
      });
    });

    // Checkbox Toggles
    function bindChipToggle(checkbox, chip, prop, requiresFullRecompute) {
      checkbox.addEventListener('change', () => {
        state[prop] = checkbox.checked;
        chip.classList.toggle('checked', checkbox.checked);
        if (prop === 'wordWrap') {
          el.appShell.classList.toggle('wrap-enabled', state.wordWrap);
          el.appShell.classList.toggle('wrap-disabled', !state.wordWrap);
          if (resolveComparisonMode() === 'table' && state.layout === 'split') {
            syncSplitTableRowHeights();
          } else if (global.DiffMinimap) {
            global.DiffMinimap.scheduleRedraw();
          }
          return;
        }
        if (prop === 'showMinimap') {
          if (global.DiffMinimap) {
            global.DiffMinimap.setEnabled(
              state.showMinimap,
              el.diffRenderRoot,
              !el.diffRenderRoot.classList.contains('hidden') ? state.currentResult : null
            );
          }
          if (state.isFitWidthActive && resolveComparisonMode() === 'table') {
            fitColumnsExactlyToViewport();
          }
          return;
        }
        if (prop === 'onlyDiff') {
          state.pinnedContextAnchor = null;
        }
        const preserveView =
          !state.searchQuery &&
          (prop === 'onlyDiff' ||
            prop === 'hideSameCols' ||
            prop === 'ignoreAutoSequence' ||
            prop === 'ignoreWhitespace' ||
            prop === 'prettyJson');
        recomputeAndRender(
          Boolean(requiresFullRecompute),
          false,
          preserveView
            ? { preserveViewport: true }
            : { preserveHitIndex: getActiveSearchHitIndex() }
        );
        if (prop === 'ignoreAutoSequence') {
          if (
            !el.colManagerPopover.classList.contains('hidden') &&
            state.currentResult &&
            state.currentResult.mode === 'table'
          ) {
            renderColManagerPopoverList(state.currentResult);
          }
          persistCurrentViewPrefsToHistory();
        }
      });
    }

    bindChipToggle(el.wrapToggle, el.wrapChip, 'wordWrap', false);
    bindChipToggle(el.onlyDiffToggle, el.onlyDiffChip, 'onlyDiff', false);
    bindChipToggle(el.hideSameColsToggle, el.hideSameColsChip, 'hideSameCols', false);
    if (el.ignoreSeqToggle && el.ignoreSeqChip) {
      bindChipToggle(el.ignoreSeqToggle, el.ignoreSeqChip, 'ignoreAutoSequence', false);
    }
    bindChipToggle(el.ignoreWsToggle, el.ignoreWsChip, 'ignoreWhitespace', true);
    bindChipToggle(el.prettyJsonToggle, el.prettyJsonChip, 'prettyJson', false);
    bindChipToggle(el.minimapToggle, el.minimapChip, 'showMinimap', false);
    bindChipToggle(el.headerRowToggle, el.headerRowChip, 'hasHeader', true);

    el.keyColSelect.addEventListener('change', () => {
      state.keyColValue = el.keyColSelect.value;
      recomputeAndRender(false);
    });

    el.colWidthPreset.addEventListener('change', () => {
      state.colWidthPreset = el.colWidthPreset.value;
      state.customColWidths.clear();
      recomputeAndRender(
        false,
        false,
        !state.searchQuery
          ? { preserveViewport: true }
          : { preserveHitIndex: getActiveSearchHitIndex() }
      );
    });

    // Column Manager Popover, Go-to-Row Popover & Header Context Menu Global Dismissal
    el.colManagerBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeColContextMenu();
      closeGotoLinePopover();
      const willOpen = el.colManagerPopover.classList.contains('hidden');
      if (willOpen && state.currentResult && state.currentResult.mode === 'table') {
        renderColManagerPopoverList(state.currentResult);
        el.colManagerPopover.classList.remove('hidden');
        positionColManagerPopover();
      } else {
        el.colManagerPopover.classList.add('hidden');
      }
    });

    el.colManagerPopover.addEventListener('click', (e) => e.stopPropagation());
    el.colShowAllBtn.addEventListener('click', () => resetSheetColumns(true, false));
    el.colResetOrderBtn.addEventListener('click', () => resetSheetColumns(false, true));

    if (el.gotoLineBtn) {
      el.gotoLineBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleGotoLinePopover();
      });
    }
    if (el.gotoLinePopover) {
      el.gotoLinePopover.addEventListener('click', (e) => e.stopPropagation());
    }
    if (el.gotoSideSegmented) {
      el.gotoSideSegmented.querySelectorAll('button[data-goto-side]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const nextSide = btn.getAttribute('data-goto-side');
          if (nextSide === 'left' || nextSide === 'right') {
            state.gotoSide = nextSide;
            syncGotoSideUI();
            setGotoFeedback('', false);
            if (el.gotoLineInput) {
              el.gotoLineInput.focus();
              el.gotoLineInput.select();
            }
          }
        });
      });
    }
    if (el.gotoConfirmBtn) {
      el.gotoConfirmBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
      });
      el.gotoConfirmBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        executeGotoLine();
      });
    }
    if (el.gotoLineInput) {
      el.gotoLineInput.addEventListener('input', () => {
        setGotoFeedback('', false);
      });
      el.gotoLineInput.addEventListener('keydown', (e) => {
        const isEnterKey =
          e.key === 'Enter' ||
          (e.isComposing && (e.code === 'Enter' || e.code === 'NumpadEnter'));
        if (isEnterKey) {
          if (!e.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            e.stopPropagation();
            executeGotoLine();
          } else {
            const normVal = normalizeGotoRaw(el.gotoLineInput.value).trim();
            if (
              /^(?:#|第)?\s*(?:left|right|[lrLR左右])?\s*[:：\-]?\s*[A-Za-z]{0,3}\s*\d+/i.test(
                normVal
              )
            ) {
              setTimeout(() => {
                if (el.gotoLinePopover && !el.gotoLinePopover.classList.contains('hidden')) {
                  executeGotoLine();
                }
              }, 0);
            }
          }
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeGotoLinePopover();
        }
      });
    }

    window.addEventListener('click', (e) => {
      if (!el.colManagerPopover.classList.contains('hidden') && !e.target.closest('#colManagerAnchor')) {
        el.colManagerPopover.classList.add('hidden');
      }
      if (!el.colContextMenu.classList.contains('hidden') && !e.target.closest('#colContextMenu')) {
        closeColContextMenu();
      }
      if (
        el.gotoLinePopover &&
        !el.gotoLinePopover.classList.contains('hidden') &&
        !e.target.closest('#gotoLineAnchor')
      ) {
        closeGotoLinePopover();
      }
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (isFileChangedModalOpen()) {
          e.preventDefault();
          e.stopPropagation();
          deferReload();
          return;
        }
        el.colManagerPopover.classList.add('hidden');
        closeColContextMenu();
        closeGotoLinePopover();
      } else if (
        e.key === 'Enter' &&
        !e.isComposing &&
        isFileChangedModalOpen() &&
        !(el.pasteModal && !el.pasteModal.classList.contains('hidden')) &&
        !(el.historyModal && !el.historyModal.classList.contains('hidden'))
      ) {
        if (
          document.activeElement === el.deferReloadBtn ||
          document.activeElement === el.closeFileChangedModalBtn
        ) {
          e.preventDefault();
          e.stopPropagation();
          deferReload();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        triggerDiskReload(true);
      }
    });

    el.outlineToggleBtn.addEventListener('click', () => {
      state.outlineVisible = !state.outlineVisible;
      el.outlineSidebar.classList.toggle('hidden', !state.outlineVisible);
      if (resolveComparisonMode() === 'table' && state.layout === 'split') {
        syncSplitTableRowHeights();
      }
    });

    let searchTimer = 0;
    function applySearchQueryImmediate() {
      clearTimeout(searchTimer);
      searchTimer = 0;

      const prevQ = state.searchQuery;
      const nextQ = el.searchInput ? el.searchInput.value.trim() : '';
      if (nextQ === prevQ) {
        return false;
      }

      const preSearchAnchor = state.leftDoc && state.rightDoc ? captureViewportAnchor() : null;
      const effectiveAnchor =
        preSearchAnchor && preSearchAnchor.attrName ? preSearchAnchor : lastSearchOriginAnchor;

      // Case 1: Clearing search (prevQ !== '' && nextQ === '') in Locate or Filter mode
      if (nextQ === '') {
        if (
          state.onlyDiff &&
          effectiveAnchor &&
          (effectiveAnchor.pairIdx != null || effectiveAnchor.itemIndex != null)
        ) {
          state.pinnedContextAnchor = {
            mode: resolveComparisonMode(),
            sheetIdx: state.activeSheetIndex,
            pairIdx: effectiveAnchor.pairIdx,
            itemIndex: effectiveAnchor.itemIndex,
          };
        } else {
          state.pinnedContextAnchor = null;
        }
        lastSearchOriginAnchor = null;
        state.searchQuery = '';
        state.expandedHunks.clear();
        if (state.leftDoc && state.rightDoc) {
          recomputeAndRender(false, false, {
            autoFocusFirst: false,
            preserveViewportAnchor: effectiveAnchor || preSearchAnchor,
          });
        } else {
          refreshSearchNavigator({ autoFocusFirst: false });
        }
        return true;
      }

      // Case 2: Non-empty search query (preserve viewport if 0 hits on active view)
      if (preSearchAnchor && preSearchAnchor.attrName) {
        lastSearchOriginAnchor = preSearchAnchor;
      }
      state.pinnedContextAnchor = null;
      state.searchQuery = nextQ;
      state.expandedHunks.clear();
      if (state.leftDoc && state.rightDoc) {
        recomputeAndRender(false, false, {
          autoFocusFirst: true,
          fallbackAnchorOnZeroHits: effectiveAnchor || preSearchAnchor,
        });
      } else {
        refreshSearchNavigator({ autoFocusFirst: true });
      }
      return true;
    }
    pendingSearchFlushFn = applySearchQueryImmediate;

    if (el.searchModeSegmented) {
      el.searchModeSegmented.querySelectorAll('button[data-search-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const nextMode = btn.getAttribute('data-search-mode');
          if (!nextMode || nextMode === state.searchMode) return;
          const prevHitIdx = getActiveSearchHitIndex();
          state.searchMode = nextMode;
          syncSearchModeUI();
          if (state.leftDoc && state.rightDoc) {
            if (!state.searchQuery) {
              recomputeAndRender(false, false, {
                autoFocusFirst: false,
                preserveViewport: true,
              });
            } else if (nextMode === 'locate' && prevHitIdx != null) {
              recomputeAndRender(false, false, {
                autoFocusFirst: false,
                preserveHitIndex: prevHitIdx,
                fallbackAnchorOnZeroHits: true,
              });
            } else {
              recomputeAndRender(false, false, {
                autoFocusFirst: true,
                fallbackAnchorOnZeroHits: true,
              });
            }
          } else {
            refreshSearchNavigator({
              autoFocusFirst: false,
              preserveHitIndex: prevHitIdx,
            });
          }
        });
      });
    }

    if (el.searchInput) {
      el.searchInput.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
          searchTimer = 0;
          applySearchQueryImmediate();
        }, 150);
      });

      el.searchInput.addEventListener('search', () => {
        applySearchQueryImmediate();
      });

      el.searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          const flushedNewQuery = applySearchQueryImmediate();
          if (global.SearchNavigator && typeof global.SearchNavigator.step === 'function') {
            if (e.shiftKey) {
              global.SearchNavigator.step(-1);
            } else if (!flushedNewQuery) {
              global.SearchNavigator.step(1);
            }
          }
        } else if (e.key === 'Escape') {
          e.preventDefault();
          el.colManagerPopover.classList.add('hidden');
          closeColContextMenu();
          closeGotoLinePopover();
          el.searchInput.blur();
        }
      });
    }

    if (el.prevSearchBtn) {
      el.prevSearchBtn.addEventListener('click', () => {
        applySearchQueryImmediate();
        if (global.SearchNavigator && typeof global.SearchNavigator.step === 'function') {
          global.SearchNavigator.step(-1);
        }
      });
    }
    if (el.nextSearchBtn) {
      el.nextSearchBtn.addEventListener('click', () => {
        const flushedNewQuery = applySearchQueryImmediate();
        if (!flushedNewQuery && global.SearchNavigator && typeof global.SearchNavigator.step === 'function') {
          global.SearchNavigator.step(1);
        }
      });
    }
    if (el.searchPaneToggleBtn) {
      el.searchPaneToggleBtn.addEventListener('click', () => {
        if (global.SearchNavigator && typeof global.SearchNavigator.togglePane === 'function') {
          global.SearchNavigator.togglePane();
        }
      });
    }

    el.prevDiffBtn.addEventListener('click', () => jumpToDiff(-1));
    el.nextDiffBtn.addEventListener('click', () => jumpToDiff(1));

    // Zoom toolbar buttons, trackpad pinch, Cmd/Ctrl + wheel, and keyboard shortcuts
    el.zoomOutBtn.addEventListener('click', () => stepZoom(-1));
    el.zoomInBtn.addEventListener('click', () => stepZoom(1));
    el.zoomSelect.addEventListener('change', () => {
      applyZoomLevel(parseFloat(el.zoomSelect.value), false);
    });
    el.zoomFitBtn.addEventListener('click', toggleFitTableWidth);

    // Trackpad pinch-to-zoom (macOS WebKit gesture events)
    let gestureStartZoom = 1.0;
    window.addEventListener(
      'gesturestart',
      (e) => {
        e.preventDefault();
        gestureStartZoom = state.zoomLevel;
      },
      { passive: false }
    );
    window.addEventListener(
      'gesturechange',
      (e) => {
        e.preventDefault();
        if (typeof e.scale === 'number' && e.scale > 0) {
          applyZoomLevel(gestureStartZoom * e.scale, false);
        }
      },
      { passive: false }
    );

    // Cmd / Ctrl + mouse wheel (also handles Chromium/WebKit ctrl-wheel pinch)
    window.addEventListener(
      'wheel',
      (e) => {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          const factor = Math.exp(-e.deltaY * 0.0045);
          applyZoomLevel(state.zoomLevel * factor, false);
        }
      },
      { passive: false }
    );

    // Keyboard shortcuts: search locate/step/pane, [ / ] for diff nav, Cmd/Ctrl + (- / = / + / 0) for zoom, plus Windows WebView2 app shortcuts
    window.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      const isEditingField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      // Global Search Navigation Shortcuts (macOS ⌘, Windows/Linux Ctrl, and F3 / Shift+F3)
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'F3') {
        e.preventDefault();
        global.NativeHost.menuCommand(e.shiftKey ? 'findPrev' : 'findNext');
        return;
      }
      if (e.metaKey || e.ctrlKey) {
        if (e.altKey && !e.shiftKey && e.code === 'KeyF') {
          e.preventDefault();
          global.NativeHost.menuCommand('toggleSearchPane');
          return;
        }
        if (!e.altKey && e.code === 'KeyG') {
          e.preventDefault();
          global.NativeHost.menuCommand(e.shiftKey ? 'findPrev' : 'findNext');
          return;
        }
        if (!e.altKey && !e.shiftKey && e.code === 'KeyF') {
          const pasteOpen = el.pasteModal && !el.pasteModal.classList.contains('hidden');
          const historyOpen = el.historyModal && !el.historyModal.classList.contains('hidden');
          if (!pasteOpen && !historyOpen && !isFileChangedModalOpen()) {
            e.preventDefault();
            global.NativeHost.menuCommand('focusSearch');
            return;
          }
        }
        if (!e.altKey && !e.shiftKey && e.code === 'KeyL') {
          const pasteOpen = el.pasteModal && !el.pasteModal.classList.contains('hidden');
          const historyOpen = el.historyModal && !el.historyModal.classList.contains('hidden');
          if (!pasteOpen && !historyOpen && !isFileChangedModalOpen()) {
            e.preventDefault();
            global.NativeHost.menuCommand('gotoLine');
            return;
          }
        }
      }

      if (hasWinBridge()) {
        if (!e.ctrlKey && !e.altKey && !e.shiftKey && e.key === 'F5') {
          e.preventDefault();
          global.NativeHost.menuCommand('reloadFiles');
          return;
        }
        if (e.ctrlKey && !e.metaKey) {
          if (e.altKey && !e.shiftKey) {
            if (e.code === 'Digit1') {
              e.preventDefault();
              postNativeMessage({ action: 'pickFile', side: 'left' });
              return;
            }
            if (e.code === 'Digit2') {
              e.preventDefault();
              postNativeMessage({ action: 'pickFile', side: 'right' });
              return;
            }
            if (e.code === 'KeyW') {
              e.preventDefault();
              global.NativeHost.menuCommand('toggleWrap');
              return;
            }
            if (e.code === 'KeyD') {
              e.preventDefault();
              global.NativeHost.menuCommand('toggleOnlyDiff');
              return;
            }
            if (e.code === 'KeyK') {
              e.preventDefault();
              global.NativeHost.menuCommand('toggleHideSameCols');
              return;
            }
            if (e.code === 'KeyR') {
              e.preventDefault();
              global.NativeHost.menuCommand('resetColumns');
              return;
            }
            if (e.code === 'KeyM') {
              e.preventDefault();
              global.NativeHost.menuCommand('toggleMinimap');
              return;
            }
          } else if (e.shiftKey && !e.altKey) {
            if (e.code === 'KeyH') {
              e.preventDefault();
              global.NativeHost.menuCommand('showHistory');
              return;
            }
            if (e.code === 'KeyS') {
              e.preventDefault();
              global.NativeHost.menuCommand('swap');
              return;
            }
            if (e.code === 'KeyV' && !isEditingField) {
              e.preventDefault();
              global.NativeHost.menuCommand('pasteModal');
              return;
            }
            if (e.code === 'KeyL') {
              e.preventDefault();
              global.NativeHost.menuCommand('toggleTheme');
              return;
            }
            if (e.code === 'Digit0') {
              e.preventDefault();
              global.NativeHost.menuCommand('goHome');
              return;
            }
          } else if (!e.shiftKey && !e.altKey) {
            if (e.code === 'KeyO') {
              e.preventDefault();
              postNativeMessage({ action: 'pickBothFiles' });
              return;
            }
            if (e.code === 'KeyR') {
              e.preventDefault();
              global.NativeHost.menuCommand('reloadFiles');
              return;
            }
            if (e.code === 'KeyS') {
              e.preventDefault();
              global.NativeHost.menuCommand('exportReport');
              return;
            }
            if (e.code === 'KeyF') {
              e.preventDefault();
              global.NativeHost.menuCommand('focusSearch');
              return;
            }
            if (e.code === 'KeyL') {
              e.preventDefault();
              global.NativeHost.menuCommand('gotoLine');
              return;
            }
            if (e.code === 'KeyU') {
              e.preventDefault();
              postNativeMessage({ action: 'showUpdatePrompt' });
              return;
            }
            if (e.code === 'Digit1') {
              e.preventDefault();
              global.NativeHost.menuCommand('layoutSplit');
              return;
            }
            if (e.code === 'Digit2') {
              e.preventDefault();
              global.NativeHost.menuCommand('layoutUnified');
              return;
            }
          }
        }
      }

      if (e.metaKey || e.ctrlKey) {
        if (e.key === '=' || e.key === '+') {
          e.preventDefault();
          stepZoom(1);
          return;
        }
        if (e.key === '-' || e.key === '_') {
          e.preventDefault();
          stepZoom(-1);
          return;
        }
        if (e.key === '0') {
          e.preventDefault();
          if (e.altKey) toggleFitTableWidth();
          else applyZoomLevel(1.0, false);
          return;
        }
      }
      if (isEditingField || isFileChangedModalOpen()) return;
      if (e.key === '[') {
        e.preventDefault();
        jumpToDiff(-1);
      } else if (e.key === ']') {
        e.preventDefault();
        jumpToDiff(1);
      }
    });

    window.addEventListener('resize', () => {
      if (el.colManagerPopover && !el.colManagerPopover.classList.contains('hidden')) {
        positionColManagerPopover();
      }
      if (state.isFitWidthActive && resolveComparisonMode() === 'table') {
        fitColumnsExactlyToViewport();
      } else if (resolveComparisonMode() === 'table' && state.layout === 'split') {
        syncSplitTableRowHeights();
      } else if (global.DiffMinimap) {
        global.DiffMinimap.scheduleRedraw();
      }
    });

    // Theme Switcher
    el.themeToggleBtn.addEventListener('click', () => {
      const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      document.documentElement.setAttribute('data-theme', isDark ? 'light' : 'dark');
      el.themeToggleBtn.textContent = isDark ? '☾' : '☀';
      if (global.DiffMinimap) global.DiffMinimap.scheduleRedraw();
    });

    // Export HTML Report
    el.exportHtmlBtn.addEventListener('click', exportStandaloneHtml);

    // Paste Modal
    function openPasteModal() {
      el.pasteModal.classList.remove('hidden');
      el.pasteLeftArea.focus();
    }
    function closePasteModal() {
      el.pasteModal.classList.add('hidden');
    }
    el.pasteModalBtn.addEventListener('click', openPasteModal);
    el.welcomePasteBtn.addEventListener('click', openPasteModal);
    el.closePasteModalBtn.addEventListener('click', closePasteModal);
    el.cancelPasteBtn.addEventListener('click', closePasteModal);
    el.confirmPasteBtn.addEventListener('click', () => {
      const fmt = el.pasteFormatSelect.value;
      state.leftDoc = buildDocFromPastedText(el.pasteLeftArea.value, '旧稿片段', fmt);
      state.rightDoc = buildDocFromPastedText(el.pasteRightArea.value, '新稿片段', fmt);
      updateSlotUI('left', state.leftDoc);
      updateSlotUI('right', state.rightDoc);
      clearDiskUpdateState();
      lastSentWatchSignature = null;
      updateReloadBtnVisibility();
      state.activeSheetIndex = 0;
      state.customColWidths.clear();
      state.sheetColConfigs.clear();
      state.pinnedContextAnchor = null;
      lastSearchOriginAnchor = null;
      closePasteModal();
      recomputeAndRender(true, true, { autoFocusFirst: Boolean(state.searchQuery) });
    });

    // Brand Home & History Modal & Reload Disk Files & Native Update Pill
    el.brandHomeBtn.addEventListener('click', showHomeView);

    el.updateAvailableBtn.addEventListener('click', () => {
      if (hasNativeBridge()) {
        postNativeMessage({ action: 'showUpdatePrompt' });
      }
    });

    el.reloadFilesBtn.addEventListener('click', () => {
      triggerDiskReload(false);
    });

    if (el.closeFileChangedModalBtn) {
      el.closeFileChangedModalBtn.addEventListener('click', deferReload);
    }
    if (el.deferReloadBtn) {
      el.deferReloadBtn.addEventListener('click', deferReload);
    }
    if (el.confirmReloadBtn) {
      el.confirmReloadBtn.addEventListener('click', () => {
        triggerDiskReload(true);
      });
    }
    if (el.fileChangedModal) {
      el.fileChangedModal.addEventListener('click', (e) => {
        if (e.target === el.fileChangedModal) {
          deferReload();
        }
      });
    }

    function openHistoryModal() {
      refreshHistoryViews();
      el.historyModal.classList.remove('hidden');
      el.modalHistorySearch.focus();
    }
    function closeHistoryModal() {
      el.historyModal.classList.add('hidden');
    }

    el.historyModalBtn.addEventListener('click', openHistoryModal);
    el.closeHistoryModalBtn.addEventListener('click', closeHistoryModal);
    el.historyModal.addEventListener('click', (e) => {
      if (e.target === el.historyModal) closeHistoryModal();
    });

    el.welcomeHistorySearch.addEventListener('input', refreshHistoryViews);
    el.modalHistorySearch.addEventListener('input', refreshHistoryViews);

    el.welcomeClearHistoryBtn.addEventListener('click', () => {
      if (global.HistoryStore.getList().length === 0) return;
      global.HistoryStore.clearAll(true);
    });
    el.modalClearHistoryBtn.addEventListener('click', () => {
      if (global.HistoryStore.getList().length === 0) return;
      global.HistoryStore.clearAll(true);
    });
  }

  /**
   * Optional CLI helper integration: when launched via `./docdiff fileA fileB`,
   * fetch pre-staged files from local loopback server `/api/init`.
   */
  async function checkLocalCliBootstrap() {
    if (hasNativeBridge()) return;
    if (!/^https?:$/i.test(window.location.protocol)) return;
    try {
      const resp = await fetch('/api/init', { cache: 'no-store' });
      if (!resp.ok) return;
      const payload = await resp.json();
      if (!payload || !payload.hasInit) return;

      async function hydrateSide(item) {
        if (!item) return null;
        if (item.preParsedDoc) return item.preParsedDoc;
        if (item.base64) {
          const bin = atob(item.base64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          return await parseFileInput({ name: item.fileName, buffer: bytes.buffer });
        }
        return null;
      }

      const [docA, docB] = await Promise.all([hydrateSide(payload.left), hydrateSide(payload.right)]);
      if (docA) {
        state.leftDoc = docA;
        updateSlotUI('left', docA);
      }
      if (docB) {
        state.rightDoc = docB;
        updateSlotUI('right', docB);
      }
      if (state.leftDoc && state.rightDoc) {
        recomputeAndRender(true, true, { autoFocusFirst: Boolean(state.searchQuery) });
      }
    } catch (_) {
      // Static server without /api/init — ignore silently
    }
  }

  // =========================================================
  // macOS Native Desktop App Bridge (window.NativeHost)
  // =========================================================
  async function hydrateNativeItem(item) {
    if (!item) return null;
    const doc = item.preParsedDoc
      ? item.preParsedDoc
      : await parseFileInput({ name: item.fileName, buffer: base64ToArrayBuffer(item.base64) });
    if (item.filePath) {
      doc.filePath = item.filePath;
    }
    return doc;
  }

  global.NativeHost = {
    async loadNativeItem(side, item, preserveViewPosition) {
      if (!item) return;
      try {
        const prevSheet = state.activeSheetIndex;
        const doc = await hydrateNativeItem(item);
        if (side === 'left') state.leftDoc = doc;
        else state.rightDoc = doc;
        updateSlotUI(side, doc);
        clearDiskUpdateState();
        lastSentWatchSignature = null;
        if (!preserveViewPosition) {
          state.activeSheetIndex = 0;
          state.customColWidths.clear();
          state.sheetColConfigs.clear();
          state.keyColValue = 'auto';
          state.expandedHunks.clear();
          state.pinnedContextAnchor = null;
          lastSearchOriginAnchor = null;
        } else if (
          (state.leftDoc && state.leftDoc.sheets) ||
          (state.rightDoc && state.rightDoc.sheets)
        ) {
          const pairedCount =
            state.leftDoc &&
            state.rightDoc &&
            state.leftDoc.kind === 'table' &&
            state.rightDoc.kind === 'table'
              ? buildPairedSheets(state.leftDoc, state.rightDoc).length
              : Math.max(
                  ((state.leftDoc && state.leftDoc.sheets) || []).length,
                  ((state.rightDoc && state.rightDoc.sheets) || []).length
                );
          state.activeSheetIndex = Math.min(prevSheet, Math.max(0, pairedCount - 1));
        }
        updateReloadBtnVisibility();
        if (state.leftDoc && state.rightDoc) {
          recomputeAndRender(
            true,
            true,
            preserveViewPosition
              ? {
                  preserveViewport: true,
                  autoFocusFirst: false,
                  preserveHitIndex: getActiveSearchHitIndex(),
                }
              : { autoFocusFirst: Boolean(state.searchQuery) }
          );
        }
      } catch (err) {
        alert(`解析文件 "${item.fileName}" 失败：\n${err.message || err}`);
      }
    },

    async loadNativePair(itemA, itemB, preserveViewPosition) {
      if (!itemA && itemB && preserveViewPosition && state.leftDoc) {
        return this.loadNativeItem('right', itemB, true);
      }
      if (itemA && !itemB && preserveViewPosition && state.rightDoc) {
        return this.loadNativeItem('left', itemA, true);
      }
      try {
        const prevSheet = state.activeSheetIndex;
        const [docA, docB] = await Promise.all([hydrateNativeItem(itemA), hydrateNativeItem(itemB)]);
        state.leftDoc = docA;
        state.rightDoc = docB;
        updateSlotUI('left', docA);
        updateSlotUI('right', docB);
        clearDiskUpdateState();
        lastSentWatchSignature = null;
        if (!preserveViewPosition) {
          state.activeSheetIndex = 0;
          state.customColWidths.clear();
          state.sheetColConfigs.clear();
          state.keyColValue = 'auto';
          state.expandedHunks.clear();
          state.pinnedContextAnchor = null;
          lastSearchOriginAnchor = null;
        } else if ((docA && docA.sheets) || (docB && docB.sheets)) {
          const pairedCount =
            docA && docB && docA.kind === 'table' && docB.kind === 'table'
              ? buildPairedSheets(docA, docB).length
              : Math.max(
                  ((docA && docA.sheets) || []).length,
                  ((docB && docB.sheets) || []).length
                );
          state.activeSheetIndex = Math.min(prevSheet, Math.max(0, pairedCount - 1));
        }
        el.historyModal.classList.add('hidden');
        updateReloadBtnVisibility();
        recomputeAndRender(
          true,
          true,
          preserveViewPosition
            ? {
                preserveViewport: true,
                autoFocusFirst: false,
                preserveHitIndex: getActiveSearchHitIndex(),
              }
            : { autoFocusFirst: Boolean(state.searchQuery) }
        );
      } catch (err) {
        alert(`文件解析失败：\n${err.message || err}`);
      }
    },

    notifyFilesChanged(payload) {
      if (!payload || typeof payload !== 'object') return;
      if (
        !state.leftDoc ||
        !state.rightDoc ||
        !el.diffRenderRoot ||
        el.diffRenderRoot.classList.contains('hidden')
      ) {
        return;
      }
      if (!payload.leftChanged && !payload.rightChanged) {
        return;
      }

      state.hasPendingDiskUpdate = true;
      updateReloadBtnVisibility();
      syncReloadBtnBadge();

      if (state.autoReloadOnChange === true) {
        triggerDiskReload(false);
        showReloadToast('已自动刷新外部更新的文件');
        return;
      }

      if (payload.revisionToken && payload.revisionToken === state.dismissedWatchToken) {
        return;
      }

      state.latestWatchToken = payload.revisionToken || '';

      if (el.fileChangedList) {
        let itemsHtml = '';
        if (payload.leftChanged) {
          const lName =
            payload.leftName || (state.leftDoc && state.leftDoc.fileName) || '基准文件';
          const lPath = (state.leftDoc && state.leftDoc.filePath) || lName;
          const lTime = payload.leftMtimeText ? `已更新 · ${payload.leftMtimeText}` : '已更新';
          itemsHtml += `<div class="file-changed-item">
            <span class="slot-tag left">基准 (左)</span>
            <span class="file-changed-name" title="${escapeHtml(lPath)}">${escapeHtml(lName)}</span>
            <span class="file-changed-time">${escapeHtml(lTime)}</span>
          </div>`;
        }
        if (payload.rightChanged) {
          const rName =
            payload.rightName || (state.rightDoc && state.rightDoc.fileName) || '对比文件';
          const rPath = (state.rightDoc && state.rightDoc.filePath) || rName;
          const rTime = payload.rightMtimeText ? `已更新 · ${payload.rightMtimeText}` : '已更新';
          itemsHtml += `<div class="file-changed-item">
            <span class="slot-tag right">对比 (右)</span>
            <span class="file-changed-name" title="${escapeHtml(rPath)}">${escapeHtml(rName)}</span>
            <span class="file-changed-time">${escapeHtml(rTime)}</span>
          </div>`;
        }
        el.fileChangedList.innerHTML = itemsHtml;
      }

      const wasAlreadyOpen = isFileChangedModalOpen();
      if (!wasAlreadyOpen && el.autoReloadSessionToggle) {
        el.autoReloadSessionToggle.checked = Boolean(state.autoReloadOnChange);
      }

      if (el.fileChangedModal) {
        el.fileChangedModal.classList.remove('hidden');
        const otherModalOpen =
          (el.pasteModal && !el.pasteModal.classList.contains('hidden')) ||
          (el.historyModal && !el.historyModal.classList.contains('hidden'));
        if (!otherModalOpen && !wasAlreadyOpen && el.confirmReloadBtn) {
          el.confirmReloadBtn.focus();
        }
      }
    },

    restoreHistorySnapshot(snapshotPayload, meta, fallbackNotice) {
      el.historyModal.classList.add('hidden');
      if (snapshotPayload && snapshotPayload.leftDoc && snapshotPayload.rightDoc) {
        applyRestoredDocs(snapshotPayload.leftDoc, snapshotPayload.rightDoc, meta);
        if (fallbackNotice) {
          setTimeout(() => alert(fallbackNotice), 60);
        }
      } else if (fallbackNotice) {
        alert(fallbackNotice);
      }
    },

    receiveHistoryList(list) {
      if (global.HistoryStore) {
        global.HistoryStore.receiveNativeHistoryList(list);
      }
    },

    notifyUpdateAvailable(versionTag) {
      if (el.updateAvailableBtn && versionTag) {
        el.updateAvailableBtn.textContent = `⬆ 新版 ${versionTag}`;
        el.updateAvailableBtn.classList.remove('hidden');
      }
    },

    async handleNativeDrop(clientX, clientY, items) {
      document.querySelectorAll('.drag-over').forEach((n) => n.classList.remove('drag-over'));
      if (!items || items.length === 0) return;
      if (items.length >= 2) {
        await this.loadNativePair(items[0], items[1]);
        return;
      }
      // Single file dropped: detect target side from drop coordinates
      let side = null;
      const hit = document.elementFromPoint(clientX, clientY);
      if (hit) {
        if (hit.closest('#leftSlot') || hit.closest('#splitLeftPane')) side = 'left';
        else if (hit.closest('#rightSlot') || hit.closest('#splitRightPane')) side = 'right';
      }
      if (!side) {
        if (!state.leftDoc) side = 'left';
        else if (!state.rightDoc) side = 'right';
        else side = clientX < window.innerWidth / 2 ? 'left' : 'right';
      }
      await this.loadNativeItem(side, items[0]);
    },

    setDragHover(clientX, clientY, active) {
      el.leftSlot.classList.remove('drag-over');
      el.rightSlot.classList.remove('drag-over');
      el.welcomeDropCard.classList.remove('drag-over');
      if (!active) return;
      const hit = document.elementFromPoint(clientX, clientY);
      if (hit && hit.closest('#leftSlot')) el.leftSlot.classList.add('drag-over');
      else if (hit && hit.closest('#rightSlot')) el.rightSlot.classList.add('drag-over');
      else if (!el.welcomeState.classList.contains('hidden')) el.welcomeDropCard.classList.add('drag-over');
      else if (clientX < window.innerWidth / 2) el.leftSlot.classList.add('drag-over');
      else el.rightSlot.classList.add('drag-over');
    },

    menuCommand(cmd) {
      switch (cmd) {
        case 'swap':
          el.swapBtn.click();
          break;
        case 'pasteModal':
          el.pasteModalBtn.click();
          break;
        case 'exportReport':
          if (!el.exportHtmlBtn.disabled) exportStandaloneHtml();
          break;
        case 'layoutSplit':
          el.layoutSegmented.querySelector('[data-layout="split"]').click();
          break;
        case 'layoutUnified':
          el.layoutSegmented.querySelector('[data-layout="unified"]').click();
          break;
        case 'toggleWrap':
          el.wrapToggle.checked = !el.wrapToggle.checked;
          el.wrapToggle.dispatchEvent(new Event('change'));
          break;
        case 'toggleOnlyDiff':
          el.onlyDiffToggle.checked = !el.onlyDiffToggle.checked;
          el.onlyDiffToggle.dispatchEvent(new Event('change'));
          break;
        case 'toggleHideSameCols':
          if (!el.hideSameColsChip.classList.contains('hidden')) {
            el.hideSameColsToggle.checked = !el.hideSameColsToggle.checked;
            el.hideSameColsToggle.dispatchEvent(new Event('change'));
          }
          break;
        case 'prevDiff':
          jumpToDiff(-1);
          break;
        case 'nextDiff':
          jumpToDiff(1);
          break;
        case 'focusSearch':
          if (el.searchInput) {
            el.searchInput.focus();
            el.searchInput.select();
          }
          break;
        case 'findNext': {
          const flushedNewQuery = pendingSearchFlushFn ? pendingSearchFlushFn() : false;
          if (!flushedNewQuery && global.SearchNavigator && typeof global.SearchNavigator.step === 'function') {
            global.SearchNavigator.step(1);
          }
          break;
        }
        case 'findPrev':
          if (pendingSearchFlushFn) pendingSearchFlushFn();
          if (global.SearchNavigator && typeof global.SearchNavigator.step === 'function') {
            global.SearchNavigator.step(-1);
          }
          break;
        case 'toggleSearchPane':
          if (global.SearchNavigator && typeof global.SearchNavigator.togglePane === 'function') {
            global.SearchNavigator.togglePane();
          }
          break;
        case 'gotoLine':
          openGotoLinePopover();
          break;
        case 'toggleTheme':
          el.themeToggleBtn.click();
          break;
        case 'showHistory':
          if (el.historyModal.classList.contains('hidden')) {
            el.historyModalBtn.click();
          } else {
            el.historyModal.classList.add('hidden');
          }
          break;
        case 'goHome':
          showHomeView();
          break;
        case 'reloadFiles':
          if (!el.reloadFilesBtn.classList.contains('hidden')) {
            el.reloadFilesBtn.click();
          }
          break;
        case 'zoomIn':
          stepZoom(1);
          break;
        case 'zoomOut':
          stepZoom(-1);
          break;
        case 'zoomReset':
          applyZoomLevel(1.0, false);
          break;
        case 'zoomFitWidth':
          toggleFitTableWidth();
          break;
        case 'toggleMinimap':
          el.minimapToggle.checked = !el.minimapToggle.checked;
          el.minimapToggle.dispatchEvent(new Event('change'));
          break;
        case 'resetColumns':
          resetSheetColumns(true, true, true);
          break;
      }
    },
  };

  // Adapt shortcut symbols in tooltips automatically on Windows / Linux
  if (/Win|Linux/i.test(navigator.platform || navigator.userAgent || '')) {
    document.querySelectorAll('[title]').forEach((node) => {
      const t = node.getAttribute('title');
      if (t && /[⌘⌥⇧]/.test(t)) {
        node.setAttribute(
          'title',
          t.replace(/⇧/g, 'Shift+').replace(/⌥/g, 'Alt+').replace(/⌘/g, 'Ctrl+').replace(/\+\+/g, '+')
        );
      }
    });
  }

  initSearchNavigator();
  setupEvents();
  if (global.HistoryStore) {
    global.HistoryStore.subscribe(refreshHistoryViews);
    global.HistoryStore.init();
  }
  checkLocalCliBootstrap();
})(window);
