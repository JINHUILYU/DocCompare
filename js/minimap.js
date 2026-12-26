/**
 * Panorama Diff Minimap & Overview Navigator (VS Code Minimap + Beyond Compare Dual-Pane Thumbnail)
 * Supports all 3 comparison modes:
 * - Table Compare (split & unified, multiline variable-height rows)
 * - Structured Document Compare (Word .docx & Markdown blocks + embedded tables)
 * - Line-by-line Code / Text Compare
 */
(function (global) {
  'use strict';

  const containerEl = document.getElementById('diffMinimap');
  const trackEl = document.getElementById('minimapTrack');
  const canvasEl = document.getElementById('minimapCanvas');
  const lensEl = document.getElementById('minimapLens');
  const hoverLineEl = document.getElementById('minimapHoverLine');
  const tooltipEl = document.getElementById('minimapTooltip');

  let enabled = true;
  let primaryScroller = null;
  let secondaryScroller = null;
  let activeScrollHandler = null;
  let cachedSegments = []; // [{ y0Ratio, y1Ratio, status, leftFill, rightFill, isTable, label, anchorId }]
  let activeFocusAnchorId = null;
  let searchMarkerRatios = []; // normalized [0..1] vertical positions for search hits
  let activeSearchMarkerIdx = -1;
  let redrawRaf = 0;
  let isDragging = false;
  let dragGrabOffsetPx = 0;

  function getThemePalette() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    if (isDark) {
      return {
        bg: '#111827',
        gutterBg: '#0b1120',
        divider: 'rgba(148, 163, 184, 0.16)',
        equalBar: 'rgba(148, 163, 184, 0.26)',
        modBg: 'rgba(245, 158, 11, 0.28)',
        modBar: '#fbbf24',
        modGutter: '#f59e0b',
        delBg: 'rgba(239, 68, 68, 0.30)',
        delBar: '#f87171',
        delGutter: '#ef4444',
        insBg: 'rgba(34, 197, 94, 0.28)',
        insBar: '#4ade80',
        insGutter: '#22c55e',
        missingTint: 'rgba(15, 23, 42, 0.45)',
        focusColor: '#60a5fa',
        searchHitTick: '#38bdf8',
        searchActiveTick: '#f97316',
        searchActiveBorder: '#fff7ed',
      };
    }
    return {
      bg: '#f8fafc',
      gutterBg: '#eef2f6',
      divider: 'rgba(148, 163, 184, 0.28)',
      equalBar: 'rgba(100, 116, 139, 0.26)',
      modBg: 'rgba(245, 158, 11, 0.22)',
      modBar: '#d97706',
      modGutter: '#f59e0b',
      delBg: 'rgba(239, 68, 68, 0.22)',
      delBar: '#dc2626',
      delGutter: '#ef4444',
      insBg: 'rgba(34, 197, 94, 0.22)',
      insBar: '#16a34a',
      insGutter: '#22c55e',
      missingTint: 'rgba(203, 213, 225, 0.35)',
      focusColor: '#2563eb',
      searchHitTick: '#0284c7',
      searchActiveTick: '#f97316',
      searchActiveBorder: '#ffffff',
    };
  }

  function detachScrollerListener() {
    if (primaryScroller && activeScrollHandler) {
      primaryScroller.removeEventListener('scroll', activeScrollHandler);
    }
    primaryScroller = null;
    secondaryScroller = null;
    activeScrollHandler = null;
  }

  function detectScrollers(renderRoot) {
    const splitLeft = document.getElementById('splitLeftPane');
    const splitRight = document.getElementById('splitRightPane');
    if (splitLeft && splitRight) {
      return { primary: splitLeft, secondary: splitRight };
    }
    const unifiedTbl = document.getElementById('unifiedScrollContainer');
    if (unifiedTbl) {
      return { primary: unifiedTbl, secondary: null };
    }
    const docScroll = renderRoot.querySelector('.doc-scroll');
    if (docScroll) {
      return { primary: docScroll, secondary: null };
    }
    const txtScroll = renderRoot.querySelector('.text-diff-scroll');
    if (txtScroll) {
      return { primary: txtScroll, secondary: null };
    }
    return { primary: null, secondary: null };
  }

  function estimateFillRatio(str, cap) {
    if (!str) return 0;
    const trimmed = str.trim();
    if (!trimmed) return 0;
    return Math.min(1, Math.max(0.16, trimmed.length / (cap || 72)));
  }

  function shortPreview(str) {
    if (!str) return '';
    const clean = str.replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    return clean.length > 20 ? clean.slice(0, 20) + '…' : clean;
  }

  const STATUS_CN = {
    modified: '修改',
    added: '新增',
    removed: '删除',
    equal: '相同',
  };

  /**
   * Measure actual DOM positions in primaryScroller and build normalized segments [0..1].
   */
  function collectMeasuredSegments(diffResult) {
    if (!primaryScroller || !diffResult) return [];
    const totalH = Math.max(primaryScroller.scrollHeight, primaryScroller.clientHeight, 1);
    const segments = [];

    if (diffResult.mode === 'table') {
      const tbl = primaryScroller.querySelector('table.diff-grid');
      if (!tbl) return [];
      const baseOffset = tbl.offsetTop || 0;
      const rowLookup = new Map();
      for (const r of diffResult.rows) {
        rowLookup.set(String(r.pairIndex), r);
      }

      const trNodes = tbl.querySelectorAll('tbody > tr[data-pair-idx]');
      for (let i = 0; i < trNodes.length; i++) {
        const tr = trNodes[i];
        const pairKey = tr.getAttribute('data-pair-idx');
        const rowData = rowLookup.get(pairKey);
        if (!rowData) continue;

        const top = baseOffset + tr.offsetTop;
        const height = Math.max(2, tr.offsetHeight);
        let textA = '';
        let textB = '';
        for (let c = 0; c < rowData.cells.length && (textA.length < 60 || textB.length < 60); c++) {
          const cell = rowData.cells[c];
          if (cell.valA) textA += (textA ? ' ' : '') + cell.valA;
          if (cell.valB) textB += (textB ? ' ' : '') + cell.valB;
        }

        const numTag =
          rowData.rowNumA != null && rowData.rowNumB != null
            ? rowData.rowNumA === rowData.rowNumB
              ? `行 ${rowData.rowNumA}`
              : `行 ${rowData.rowNumA}→${rowData.rowNumB}`
            : rowData.rowNumA != null
            ? `旧表行 ${rowData.rowNumA}`
            : `新表行 ${rowData.rowNumB}`;
        const snippet = shortPreview(textB || textA);

        segments.push({
          y0: top / totalH,
          y1: (top + height) / totalH,
          status: rowData.status,
          leftFill: rowData.status === 'added' ? 0 : estimateFillRatio(textA, 90),
          rightFill: rowData.status === 'removed' ? 0 : estimateFillRatio(textB, 90),
          isTable: true,
          anchorId: rowData.status !== 'equal' ? String(rowData.pairIndex) : null,
          label: `${numTag} · ${STATUS_CN[rowData.status]}${snippet ? ': ' + snippet : ''}`,
        });
      }
      return segments;
    }

    if (diffResult.mode === 'document') {
      const scrollerRect = primaryScroller.getBoundingClientRect();
      const sTop = primaryScroller.scrollTop;
      const itemLookup = new Map();
      for (const it of diffResult.items) {
        itemLookup.set(String(it.index), it);
      }

      const nodes = primaryScroller.querySelectorAll('.doc-container > [data-item-index]');
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        const key = node.getAttribute('data-item-index');
        const it = itemLookup.get(key);
        if (!it) continue;

        const r = node.getBoundingClientRect();
        const top = r.top - scrollerRect.top + sTop;
        const height = Math.max(4, r.height);
        const isTbl = it.blockType === 'table';
        const snippet = isTbl ? '内嵌表格' : shortPreview(it.textB || it.textA);
        const typeLabel = it.blockType === 'heading' ? `标题 H${it.level || 1}` : isTbl ? '表格' : '段落';

        segments.push({
          y0: top / totalH,
          y1: (top + height) / totalH,
          status: it.status,
          leftFill: it.status === 'added' ? 0 : isTbl ? 0.92 : estimateFillRatio(it.textA, 100),
          rightFill: it.status === 'removed' ? 0 : isTbl ? 0.92 : estimateFillRatio(it.textB, 100),
          isTable: isTbl,
          anchorId: it.status !== 'equal' ? String(it.index) : null,
          label: `${typeLabel} · ${STATUS_CN[it.status]}${snippet ? ': ' + snippet : ''}`,
        });
      }
      return segments;
    }

    // Text / Code / Markdown Source Line Mode
    const tbl = primaryScroller.querySelector('table.code-diff-table');
    if (!tbl) return [];
    const baseOffset = tbl.offsetTop || 0;
    const rowLookup = new Map();
    for (const r of diffResult.rows) {
      rowLookup.set(String(r.index), r);
    }

    const trNodes = tbl.querySelectorAll('tbody > tr[data-item-index]');
    const step = trNodes.length > 4000 ? Math.ceil(trNodes.length / 2500) : 1;

    for (let i = 0; i < trNodes.length; i++) {
      const tr = trNodes[i];
      const key = tr.getAttribute('data-item-index');
      const rData = rowLookup.get(key);
      if (!rData) continue;
      if (step > 1 && rData.status === 'equal' && i % step !== 0) continue;

      const top = baseOffset + tr.offsetTop;
      const height = Math.max(2, tr.offsetHeight * (rData.status === 'equal' ? step : 1));
      const numTag =
        rData.lineA != null && rData.lineB != null
          ? rData.lineA === rData.lineB
            ? `行 ${rData.lineA}`
            : `行 ${rData.lineA}→${rData.lineB}`
          : rData.lineA != null
          ? `旧行 ${rData.lineA}`
          : `新行 ${rData.lineB}`;
      const snippet = shortPreview(rData.textB || rData.textA);

      segments.push({
        y0: top / totalH,
        y1: (top + height) / totalH,
        status: rData.status,
        leftFill: rData.status === 'added' ? 0 : estimateFillRatio(rData.textA, 78),
        rightFill: rData.status === 'removed' ? 0 : estimateFillRatio(rData.textB, 78),
        isTable: false,
        anchorId: rData.status !== 'equal' ? String(rData.index) : null,
        label: `${numTag} · ${STATUS_CN[rData.status]}${snippet ? ': ' + snippet : ''}`,
      });
    }
    return segments;
  }

  /**
   * Paint Retina Canvas with dual-column text/cell silhouettes + right-edge diff overview gutter.
   */
  function paintCanvas() {
    if (!trackEl || !canvasEl) return;
    const cssW = trackEl.clientWidth;
    const cssH = trackEl.clientHeight;
    if (cssW <= 0 || cssH <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pxW = Math.round(cssW * dpr);
    const pxH = Math.round(cssH * dpr);
    if (canvasEl.width !== pxW || canvasEl.height !== pxH) {
      canvasEl.width = pxW;
      canvasEl.height = pxH;
    }

    const ctx = canvasEl.getContext('2d');
    ctx.save();
    ctx.scale(dpr, dpr);

    const pal = getThemePalette();
    const gutterW = 7;
    const bodyW = cssW - gutterW - 1;
    const halfW = Math.floor(bodyW / 2);
    const leftX = 3;
    const rightX = halfW + 3;
    const colMaxBarW = Math.max(8, halfW - 6);

    // Clear backgrounds
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, cssW, cssH);
    ctx.fillStyle = pal.gutterBg;
    ctx.fillRect(cssW - gutterW, 0, gutterW, cssH);

    // Center divider & gutter border
    ctx.fillStyle = pal.divider;
    ctx.fillRect(halfW, 0, 1, cssH);
    ctx.fillRect(cssW - gutterW - 1, 0, 1, cssH);

    let focusY = null;

    for (let i = 0; i < cachedSegments.length; i++) {
      const seg = cachedSegments[i];
      const yStart = seg.y0 * cssH;
      const rawH = Math.max(1.2, (seg.y1 - seg.y0) * cssH);
      const isDiff = seg.status !== 'equal';
      const drawH = isDiff ? Math.max(2.5, rawH) : rawH;

      if (seg.anchorId && seg.anchorId === activeFocusAnchorId) {
        focusY = yStart + drawH / 2;
      }

      // 1. Background shading for changed segments (dual-pane Beyond Compare style)
      if (seg.status === 'modified') {
        ctx.fillStyle = pal.modBg;
        ctx.fillRect(0, yStart, bodyW, drawH);
      } else if (seg.status === 'removed') {
        ctx.fillStyle = pal.delBg;
        ctx.fillRect(0, yStart, halfW, drawH);
        ctx.fillStyle = pal.missingTint;
        ctx.fillRect(halfW + 1, yStart, halfW - 1, drawH);
      } else if (seg.status === 'added') {
        ctx.fillStyle = pal.missingTint;
        ctx.fillRect(0, yStart, halfW, drawH);
        ctx.fillStyle = pal.insBg;
        ctx.fillRect(halfW + 1, yStart, halfW - 1, drawH);
      }

      // 2. Micro text / table-cell silhouette lines (VS Code minimap texture)
      const leftColor =
        seg.status === 'modified'
          ? pal.modBar
          : seg.status === 'removed'
          ? pal.delBar
          : pal.equalBar;
      const rightColor =
        seg.status === 'modified'
          ? pal.modBar
          : seg.status === 'added'
          ? pal.insBar
          : pal.equalBar;

      const lineStep = 3.2;
      const maxLines = Math.max(1, Math.min(24, Math.floor(drawH / lineStep)));

      for (let ln = 0; ln < maxLines; ln++) {
        const ly = yStart + ln * lineStep + 0.6;
        if (ly >= cssH) break;
        const barH = Math.min(1.6, Math.max(1.0, drawH - ln * lineStep));
        const taper = ln === maxLines - 1 && maxLines > 1 ? 0.68 : 1.0;

        if (seg.leftFill > 0) {
          ctx.fillStyle = leftColor;
          const wL = Math.max(3, colMaxBarW * seg.leftFill * taper);
          if (seg.isTable && colMaxBarW >= 18) {
            // Render multi-cell miniature blocks for table rows
            const c1 = Math.min(6, wL * 0.25);
            ctx.fillRect(leftX, ly, c1, barH);
            if (wL > c1 + 2) {
              ctx.fillRect(leftX + c1 + 2, ly, wL - c1 - 2, barH);
            }
          } else {
            ctx.fillRect(leftX, ly, wL, barH);
          }
        }

        if (seg.rightFill > 0) {
          ctx.fillStyle = rightColor;
          const wR = Math.max(3, colMaxBarW * seg.rightFill * taper);
          if (seg.isTable && colMaxBarW >= 18) {
            const c1 = Math.min(6, wR * 0.25);
            ctx.fillRect(rightX, ly, c1, barH);
            if (wR > c1 + 2) {
              ctx.fillRect(rightX + c1 + 2, ly, wR - c1 - 2, barH);
            }
          } else {
            ctx.fillRect(rightX, ly, wR, barH);
          }
        }
      }

      // 3. Right-edge high-visibility Overview Gutter tick (minimum 3.5px tall so single-line diffs pop!)
      if (isDiff) {
        const tickH = Math.max(3.5, drawH);
        const tickY = Math.min(cssH - tickH, yStart);
        ctx.fillStyle =
          seg.status === 'modified'
            ? pal.modGutter
            : seg.status === 'removed'
            ? pal.delGutter
            : pal.insGutter;
        ctx.fillRect(cssW - gutterW + 1, tickY, gutterW - 2, tickH);
      }
    }

    // 4. Search hit ticks on the inner/left edge of the right-hand diff overview gutter
    if (searchMarkerRatios.length > 0) {
      const passiveH = 2.5;
      const passiveW = 6.5;
      const passiveX = Math.max(0, cssW - gutterW - 4.5);
      const drawnBuckets = new Set();

      ctx.fillStyle = pal.searchHitTick;
      for (let i = 0; i < searchMarkerRatios.length; i++) {
        if (i === activeSearchMarkerIdx) continue;
        const r = Math.min(1, Math.max(0, searchMarkerRatios[i]));
        const ty = Math.max(0, Math.min(cssH - passiveH, r * cssH - passiveH / 2));
        const bucket = Math.round(ty * 2);
        if (drawnBuckets.has(bucket)) continue;
        drawnBuckets.add(bucket);
        ctx.fillRect(passiveX, ty, passiveW, passiveH);
      }

      if (activeSearchMarkerIdx >= 0 && activeSearchMarkerIdx < searchMarkerRatios.length) {
        const ar = Math.min(1, Math.max(0, searchMarkerRatios[activeSearchMarkerIdx]));
        const activeH = 4;
        const activeX = Math.max(0, cssW - gutterW - 6.5);
        const activeW = cssW - activeX - 0.5;
        const ay = Math.max(0, Math.min(cssH - activeH, ar * cssH - activeH / 2));

        ctx.fillStyle = pal.searchActiveBorder;
        ctx.fillRect(Math.max(0, activeX - 0.5), Math.max(0, ay - 0.5), activeW + 1, activeH + 1);
        ctx.fillStyle = pal.searchActiveTick;
        ctx.fillRect(activeX, ay, activeW, activeH);
      }
    }

    // 5. Active jump-cursor indicator triangle & line (Beyond Compare blue pointer)
    if (focusY != null) {
      const fy = Math.max(4, Math.min(cssH - 4, focusY));
      ctx.fillStyle = pal.focusColor;
      ctx.fillRect(0, fy - 0.75, cssW, 1.5);
      ctx.beginPath();
      ctx.moveTo(0, fy - 4.5);
      ctx.lineTo(6.5, fy);
      ctx.lineTo(0, fy + 4.5);
      ctx.closePath();
      ctx.fill();
    }

    ctx.restore();
  }

  /**
   * Update floating viewport lens position without repainting Canvas (120Hz zero-jank).
   */
  function updateLensPosition() {
    if (!primaryScroller || !trackEl || !lensEl) return;
    const trackH = trackEl.clientHeight;
    if (trackH <= 0) return;

    const totalH = Math.max(primaryScroller.scrollHeight, primaryScroller.clientHeight, 1);
    const clientH = primaryScroller.clientHeight;
    const maxScroll = Math.max(0, totalH - clientH);

    if (maxScroll <= 1) {
      lensEl.style.top = '0px';
      lensEl.style.height = `${trackH}px`;
      return;
    }

    const lensH = Math.max(22, Math.min(trackH, Math.round((clientH / totalH) * trackH)));
    const ratio = Math.min(1, Math.max(0, primaryScroller.scrollTop / maxScroll));
    const lensTop = Math.round(ratio * (trackH - lensH));

    lensEl.style.top = `${lensTop}px`;
    lensEl.style.height = `${lensH}px`;
  }

  function scrollMainToTrackY(trackY, grabOffset) {
    if (!primaryScroller || !trackEl) return;
    const trackH = trackEl.clientHeight;
    const totalH = Math.max(primaryScroller.scrollHeight, primaryScroller.clientHeight, 1);
    const clientH = primaryScroller.clientHeight;
    const maxScroll = Math.max(0, totalH - clientH);
    if (maxScroll <= 0 || trackH <= 0) return;

    const lensH = Math.max(22, Math.min(trackH, Math.round((clientH / totalH) * trackH)));
    const movableTrack = Math.max(1, trackH - lensH);
    const desiredLensTop = Math.min(movableTrack, Math.max(0, trackY - grabOffset));
    const targetScrollTop = (desiredLensTop / movableTrack) * maxScroll;

    primaryScroller.scrollTop = targetScrollTop;
    if (secondaryScroller) {
      secondaryScroller.scrollTop = targetScrollTop;
    }
    updateLensPosition();
  }

  function findSegmentAtRatio(yRatio) {
    if (cachedSegments.length === 0) return null;
    let lo = 0;
    let hi = cachedSegments.length - 1;
    let best = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = cachedSegments[mid];
      if (yRatio < s.y0) {
        best = s;
        hi = mid - 1;
      } else if (yRatio > s.y1) {
        best = s;
        lo = mid + 1;
      } else {
        return s;
      }
    }
    return best;
  }

  function refresh(renderRoot, diffResult) {
    if (!containerEl) return;
    if (!enabled || !diffResult) {
      containerEl.classList.add('hidden');
      detachScrollerListener();
      return;
    }

    containerEl.classList.remove('hidden');
    detachScrollerListener();

    const scrollers = detectScrollers(renderRoot);
    primaryScroller = scrollers.primary;
    secondaryScroller = scrollers.secondary;

    if (!primaryScroller) {
      containerEl.classList.add('hidden');
      return;
    }

    activeScrollHandler = () => {
      if (!isDragging) {
        updateLensPosition();
      }
    };
    primaryScroller.addEventListener('scroll', activeScrollHandler, { passive: true });

    scheduleRedraw(diffResult);
  }

  let latestDiffResultRef = null;
  function scheduleRedraw(diffResult) {
    if (diffResult !== undefined) {
      latestDiffResultRef = diffResult;
    }
    if (!enabled || !primaryScroller || !latestDiffResultRef) return;
    if (redrawRaf) cancelAnimationFrame(redrawRaf);
    redrawRaf = requestAnimationFrame(() => {
      redrawRaf = 0;
      if (!enabled || !primaryScroller || !latestDiffResultRef) return;
      cachedSegments = collectMeasuredSegments(latestDiffResultRef);
      paintCanvas();
      updateLensPosition();
    });
  }

  function setEnabled(flag, renderRoot, diffResult) {
    enabled = Boolean(flag);
    if (!enabled) {
      containerEl.classList.add('hidden');
      tooltipEl.classList.add('hidden');
      detachScrollerListener();
    } else if (renderRoot && diffResult) {
      refresh(renderRoot, diffResult);
    }
  }

  function setActiveFocusAnchor(anchorId) {
    activeFocusAnchorId = anchorId != null ? String(anchorId) : null;
    if (enabled && primaryScroller) {
      paintCanvas();
    }
  }

  function setSearchMarkers(ratios, activeIndex) {
    searchMarkerRatios = Array.isArray(ratios)
      ? ratios.filter((r) => typeof r === 'number' && Number.isFinite(r))
      : [];
    activeSearchMarkerIdx =
      typeof activeIndex === 'number' &&
      activeIndex >= 0 &&
      activeIndex < searchMarkerRatios.length
        ? activeIndex
        : -1;
    if (enabled && primaryScroller) {
      paintCanvas();
    }
  }

  function hide() {
    searchMarkerRatios = [];
    activeSearchMarkerIdx = -1;
    if (containerEl) containerEl.classList.add('hidden');
    if (tooltipEl) tooltipEl.classList.add('hidden');
    detachScrollerListener();
  }

  // =========================================================
  // Interactive Mouse Drag, Click-to-Jump, Hover Preview & Wheel
  // =========================================================
  function bindInteractiveEvents() {
    if (!trackEl || !lensEl) return;

    // Dragging starting directly on the viewport lens
    lensEl.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const lensRect = lensEl.getBoundingClientRect();
      dragGrabOffsetPx = e.clientY - lensRect.top;
      startDragLoop();
    });

    // Clicking anywhere on the minimap track -> center lens on click & allow continuous drag
    trackEl.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const trackRect = trackEl.getBoundingClientRect();
      const clickY = e.clientY - trackRect.top;
      const lensH = lensEl.offsetHeight || 30;
      dragGrabOffsetPx = lensH / 2;
      scrollMainToTrackY(clickY, dragGrabOffsetPx);
      startDragLoop();
    });

    function startDragLoop() {
      isDragging = true;
      lensEl.classList.add('dragging');

      function onMove(ev) {
        const trackRect = trackEl.getBoundingClientRect();
        const y = ev.clientY - trackRect.top;
        scrollMainToTrackY(y, dragGrabOffsetPx);
        updateHoverTooltip(ev.clientY);
      }

      function onUp() {
        isDragging = false;
        lensEl.classList.remove('dragging');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      }

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    }

    function updateHoverTooltip(clientY) {
      if (!trackEl || !hoverLineEl || !tooltipEl || cachedSegments.length === 0) return;
      const rect = trackEl.getBoundingClientRect();
      const y = clientY - rect.top;
      if (y < 0 || y > rect.height) {
        hoverLineEl.classList.add('hidden');
        tooltipEl.classList.add('hidden');
        return;
      }

      hoverLineEl.style.top = `${Math.round(y)}px`;
      hoverLineEl.classList.remove('hidden');

      const seg = findSegmentAtRatio(y / Math.max(1, rect.height));
      if (!seg) {
        tooltipEl.classList.add('hidden');
        return;
      }

      const dotColor =
        seg.status === 'modified'
          ? '#f59e0b'
          : seg.status === 'removed'
          ? '#ef4444'
          : seg.status === 'added'
          ? '#22c55e'
          : '#94a3b8';

      tooltipEl.innerHTML = `<span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${dotColor};margin-right:6px;vertical-align:middle;"></span><span>${escapeTooltip(seg.label)}</span>`;
      const headerH = 20;
      const tipTop = Math.max(4, Math.min(rect.height + headerH - 30, headerH + y - 13));
      tooltipEl.style.top = `${Math.round(tipTop)}px`;
      tooltipEl.classList.remove('hidden');
    }

    trackEl.addEventListener('mousemove', (e) => {
      updateHoverTooltip(e.clientY);
    });

    trackEl.addEventListener('mouseleave', () => {
      if (!isDragging) {
        hoverLineEl.classList.add('hidden');
        tooltipEl.classList.add('hidden');
      }
    });

    // Forward mouse wheel / trackpad swipe over minimap directly to main scroller
    containerEl.addEventListener(
      'wheel',
      (e) => {
        if (!primaryScroller || e.ctrlKey || e.metaKey) return;
        e.preventDefault();
        primaryScroller.scrollTop += e.deltaY;
        if (secondaryScroller) {
          secondaryScroller.scrollTop = primaryScroller.scrollTop;
        }
        updateLensPosition();
      },
      { passive: false }
    );
  }

  function escapeTooltip(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  bindInteractiveEvents();

  global.DiffMinimap = {
    refresh,
    scheduleRedraw,
    setEnabled,
    setActiveFocusAnchor,
    setSearchMarkers,
    hide,
  };
})(window);
