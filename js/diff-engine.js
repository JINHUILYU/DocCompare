/**
 * Smart multi-level Diff Engine:
 * 1. Token-aware Myers O(ND) inline diff (Chinese character + English identifier + newline preservation)
 * 2. Smart Table diff (column matching + Key-column or Anchor+Similarity DP row alignment + per-cell multiline diff)
 * 3. Structured Document diff (Word .docx / Markdown blocks: headings, paragraphs, lists, code, embedded tables)
 * 4. Line-by-line Text/Code diff with intra-line token highlighting
 */
(function (global) {
  'use strict';

  function normalizeForCompare(str, opts) {
    let s = str == null ? '' : String(str);
    if (opts && opts.ignoreWhitespace) {
      s = s.replace(/[ \t\u00A0]+/g, ' ').replace(/ *\n */g, '\n').trim();
    }
    if (opts && opts.ignoreCase) {
      s = s.toLowerCase();
    }
    return s;
  }

  /**
   * Tokenize mixed Chinese/English/Code text into semantic units:
   * - Newlines '\n' stay individual tokens so multiline rendering never breaks
   * - Contiguous ASCII words/identifiers/numbers stay whole tokens (e.g. CHANNEL_READY, v0.9.3)
   * - Contiguous horizontal spaces/tabs stay together
   * - CJK characters and punctuation are individual tokens for character-precise Chinese diffs
   */
  const TOKEN_REGEX = /\n|[ \t]+|[A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*|[\u4E00-\u9FFF\u3400-\u4DBF]|[^\n \tA-Za-z0-9_]/gu;

  function tokenizeInline(text) {
    if (!text) return [];
    const matches = String(text).match(TOKEN_REGEX);
    return matches || [];
  }

  /**
   * Generic Myers O(ND) diff over two arrays of items with custom key extractor.
   * Returns array of { op: 'equal' | 'delete' | 'insert', itemA?, itemB?, idxA?, idxB? }
   */
  function myersDiff(arrA, arrB, keyFn) {
    const N = arrA.length;
    const M = arrB.length;
    if (N === 0 && M === 0) return [];
    if (N === 0) {
      return arrB.map((item, i) => ({ op: 'insert', itemB: item, idxB: i }));
    }
    if (M === 0) {
      return arrA.map((item, i) => ({ op: 'delete', itemA: item, idxA: i }));
    }

    const keysA = keyFn ? arrA.map(keyFn) : arrA;
    const keysB = keyFn ? arrB.map(keyFn) : arrB;

    // Trim common prefix and suffix first for huge speedup
    let start = 0;
    while (start < N && start < M && keysA[start] === keysB[start]) {
      start++;
    }
    let endA = N - 1;
    let endB = M - 1;
    while (endA >= start && endB >= start && keysA[endA] === keysB[endB]) {
      endA--;
      endB--;
    }

    const prefixOps = [];
    for (let i = 0; i < start; i++) {
      prefixOps.push({ op: 'equal', itemA: arrA[i], itemB: arrB[i], idxA: i, idxB: i });
    }
    const suffixOps = [];
    for (let i = 1; endA + i < N; i++) {
      suffixOps.push({
        op: 'equal',
        itemA: arrA[endA + i],
        itemB: arrB[endB + i],
        idxA: endA + i,
        idxB: endB + i,
      });
    }

    const subN = endA - start + 1;
    const subM = endB - start + 1;
    if (subN === 0 && subM === 0) {
      return prefixOps.concat(suffixOps);
    }
    if (subN === 0) {
      const mid = [];
      for (let j = start; j <= endB; j++) {
        mid.push({ op: 'insert', itemB: arrB[j], idxB: j });
      }
      return prefixOps.concat(mid, suffixOps);
    }
    if (subM === 0) {
      const mid = [];
      for (let i = start; i <= endA; i++) {
        mid.push({ op: 'delete', itemA: arrA[i], idxA: i });
      }
      return prefixOps.concat(mid, suffixOps);
    }

    const maxD = subN + subM;
    // Guard against pathological giant inputs (> 6000 edits) with fast hash-anchor fallback
    if (maxD > 7000) {
      return prefixOps.concat(
        fallbackHistogramDiff(arrA, arrB, keysA, keysB, start, endA, start, endB),
        suffixOps
      );
    }

    const offset = maxD;
    let v = new Int32Array(2 * maxD + 1);
    const trace = [];

    let foundD = -1;
    for (let d = 0; d <= maxD; d++) {
      trace.push(v.slice());
      for (let k = -d; k <= d; k += 2) {
        let x;
        if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
          x = v[offset + k + 1];
        } else {
          x = v[offset + k - 1] + 1;
        }
        let y = x - k;
        while (x < subN && y < subM && keysA[start + x] === keysB[start + y]) {
          x++;
          y++;
        }
        v[offset + k] = x;
        if (x >= subN && y >= subM) {
          foundD = d;
          break;
        }
      }
      if (foundD !== -1) break;
    }

    // Backtrack
    const midOps = [];
    let x = subN;
    let y = subM;
    for (let d = foundD; d > 0; d--) {
      const vPrev = trace[d];
      const k = x - y;
      let prevK;
      if (k === -d || (k !== d && vPrev[offset + k - 1] < vPrev[offset + k + 1])) {
        prevK = k + 1;
      } else {
        prevK = k - 1;
      }
      const prevX = vPrev[offset + prevK];
      const prevY = prevX - prevK;

      while (x > prevX && y > prevY) {
        x--;
        y--;
        midOps.push({
          op: 'equal',
          itemA: arrA[start + x],
          itemB: arrB[start + y],
          idxA: start + x,
          idxB: start + y,
        });
      }
      if (d > 0) {
        if (x === prevX) {
          y--;
          midOps.push({ op: 'insert', itemB: arrB[start + y], idxB: start + y });
        } else {
          x--;
          midOps.push({ op: 'delete', itemA: arrA[start + x], idxA: start + x });
        }
      }
    }
    while (x > 0 && y > 0) {
      x--;
      y--;
      midOps.push({
        op: 'equal',
        itemA: arrA[start + x],
        itemB: arrB[start + y],
        idxA: start + x,
        idxB: start + y,
      });
    }
    midOps.reverse();
    return prefixOps.concat(midOps, suffixOps);
  }

  /**
   * Rare-anchor divide-and-conquer fallback for massive arrays (>7000 tokens/lines).
   */
  function fallbackHistogramDiff(arrA, arrB, keysA, keysB, sA, eA, sB, eB) {
    const freqA = new Map();
    const posA = new Map();
    for (let i = sA; i <= eA; i++) {
      const k = keysA[i];
      freqA.set(k, (freqA.get(k) || 0) + 1);
      if (!posA.has(k)) posA.set(k, i);
    }
    const freqB = new Map();
    let bestKey = null;
    let bestCount = Infinity;
    let bestPosB = -1;
    for (let j = sB; j <= eB; j++) {
      const k = keysB[j];
      if (freqA.has(k)) {
        const c = (freqB.get(k) || 0) + 1;
        freqB.set(k, c);
      }
    }
    for (let j = sB; j <= eB; j++) {
      const k = keysB[j];
      if (freqB.has(k)) {
        const score = freqA.get(k) + freqB.get(k);
        if (score < bestCount) {
          bestCount = score;
          bestKey = k;
          bestPosB = j;
        }
      }
    }

    if (bestKey !== null && bestCount <= 20) {
      const pA = posA.get(bestKey);
      const pB = bestPosB;
      const left =
        pA > sA || pB > sB
          ? myersDiff(
              arrA.slice(sA, pA),
              arrB.slice(sB, pB),
              (_, idx) => null // handled below
            )
          : [];
      // Re-index slices safely via recursive helper
      const leftPart = sliceDiff(arrA, arrB, keysA, keysB, sA, pA - 1, sB, pB - 1);
      const anchor = [
        { op: 'equal', itemA: arrA[pA], itemB: arrB[pB], idxA: pA, idxB: pB },
      ];
      const rightPart = sliceDiff(arrA, arrB, keysA, keysB, pA + 1, eA, pB + 1, eB);
      return leftPart.concat(anchor, rightPart);
    }

    const out = [];
    for (let i = sA; i <= eA; i++) out.push({ op: 'delete', itemA: arrA[i], idxA: i });
    for (let j = sB; j <= eB; j++) out.push({ op: 'insert', itemB: arrB[j], idxB: j });
    return out;
  }

  function sliceDiff(arrA, arrB, keysA, keysB, sA, eA, sB, eB) {
    if (sA > eA && sB > eB) return [];
    if (sA > eA) {
      const out = [];
      for (let j = sB; j <= eB; j++) out.push({ op: 'insert', itemB: arrB[j], idxB: j });
      return out;
    }
    if (sB > eB) {
      const out = [];
      for (let i = sA; i <= eA; i++) out.push({ op: 'delete', itemA: arrA[i], idxA: i });
      return out;
    }
    if (eA - sA + (eB - sB) <= 5000) {
      const subA = arrA.slice(sA, eA + 1);
      const subB = arrB.slice(sB, eB + 1);
      const ops = myersDiff(subA, subB, (item) => String(item));
      return ops.map((o) => ({
        op: o.op,
        itemA: o.itemA,
        itemB: o.itemB,
        idxA: o.idxA != null ? sA + o.idxA : undefined,
        idxB: o.idxB != null ? sB + o.idxB : undefined,
      }));
    }
    return fallbackHistogramDiff(arrA, arrB, keysA, keysB, sA, eA, sB, eB);
  }

  /**
   * Inline token diff returning merged segments: [{ op: 'equal'|'delete'|'insert', text }]
   */
  function diffInlineTokens(textA, textB, opts) {
    const a = textA == null ? '' : String(textA);
    const b = textB == null ? '' : String(textB);
    if (a === b) {
      return a ? [{ op: 'equal', text: a }] : [];
    }
    if (normalizeForCompare(a, opts) === normalizeForCompare(b, opts)) {
      return b ? [{ op: 'equal', text: b }] : [];
    }
    if (!a) return [{ op: 'insert', text: b }];
    if (!b) return [{ op: 'delete', text: a }];

    const tokensA = tokenizeInline(a);
    const tokensB = tokenizeInline(b);
    const keyFn =
      opts && opts.ignoreCase
        ? (tok) => tok.toLowerCase()
        : null;

    const rawOps = myersDiff(tokensA, tokensB, keyFn);

    // Coalesce consecutive operations of the same kind
    const merged = [];
    for (const op of rawOps) {
      const txt = op.op === 'insert' ? op.itemB : op.itemA;
      const last = merged[merged.length - 1];
      if (last && last.op === op.op) {
        last.text += txt;
      } else {
        merged.push({ op: op.op, text: txt });
      }
    }

    // Light semantic cleanup: absorb single horizontal-space 'equal' island sandwiched between edits
    const cleaned = [];
    for (let i = 0; i < merged.length; i++) {
      const cur = merged[i];
      const prev = cleaned[cleaned.length - 1];
      const next = merged[i + 1];
      if (
        cur.op === 'equal' &&
        cur.text !== '\n' &&
        /^[ \t,，、]$/.test(cur.text) &&
        prev &&
        prev.op !== 'equal' &&
        next &&
        next.op !== 'equal'
      ) {
        // Fold tiny punctuation/space bridge into delete+insert so highlight stays visually cohesive
        if (prev.op === 'delete') {
          prev.text += cur.text;
          cleaned.push({ op: 'insert', text: cur.text });
        } else {
          cleaned.push({ op: 'delete', text: cur.text });
          prev.text += cur.text;
        }
        continue;
      }
      if (prev && prev.op === cur.op) {
        prev.text += cur.text;
      } else {
        cleaned.push({ op: cur.op, text: cur.text });
      }
    }
    return cleaned;
  }

  /**
   * Fast bigram Dice similarity in [0, 1] between two strings.
   */
  function textSimilarity(strA, strB) {
    const a = (strA || '').trim();
    const b = (strB || '').trim();
    if (!a && !b) return 1;
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.length === 1 || b.length === 1) {
      return a === b ? 1 : a.includes(b) || b.includes(a) ? 0.5 : 0;
    }

    // Cap sample length for fast comparison on very long cells
    const sa = a.length > 600 ? a.slice(0, 300) + a.slice(-300) : a;
    const sb = b.length > 600 ? b.slice(0, 300) + b.slice(-300) : b;

    const bigramsA = new Map();
    for (let i = 0; i < sa.length - 1; i++) {
      const bg = sa.slice(i, i + 2);
      bigramsA.set(bg, (bigramsA.get(bg) || 0) + 1);
    }
    let matches = 0;
    for (let j = 0; j < sb.length - 1; j++) {
      const bg = sb.slice(j, j + 2);
      const cnt = bigramsA.get(bg) || 0;
      if (cnt > 0) {
        bigramsA.set(bg, cnt - 1);
        matches++;
      }
    }
    return (2 * matches) / (sa.length - 1 + (sb.length - 1));
  }

  const PAIR_THRESHOLD = 0.30;
  const IDENT_ANCHOR_RE =
    /[A-Za-z0-9]+(?:[-_./\u2010-\u2015][A-Za-z0-9]+)+|[A-Za-z_][A-Za-z0-9_]{3,}|\b\d{4,}\b/g;
  const STRUCTURED_ID_VALUE_RE =
    /^(?:[A-Za-z0-9]+[-_./:\u2010-\u2015][A-Za-z0-9\-_./:\u2010-\u2015]+|[A-Za-z]{2,}\d{2,}|\d{3,}[A-Za-z]+)$/;
  const PRIMARY_ID_HEADER_RE =
    /^(?:id|编号|编码|标识|代码|条目编号|需求编号|需求id|对象标识|检查项编码|key|code|req[_\s-]?id)$/i;

  function identifierOverlapBonus(strA, strB) {
    const idsA = strA.match(IDENT_ANCHOR_RE);
    const idsB = strB.match(IDENT_ANCHOR_RE);
    if (!idsA || !idsB) return 0;
    const setA = new Set(idsA.map((s) => s.toLowerCase()));
    const setB = new Set(idsB.map((s) => s.toLowerCase()));
    let hit = 0;
    for (const id of setA) {
      if (setB.has(id)) hit++;
    }
    if (hit === 0) return 0;
    return hit / Math.min(setA.size, setB.size);
  }

  // =========================================================================
  // Stage 1: Smart Multi-Row Header Detection (detectEffectiveHeaderRow)
  // =========================================================================
  function scoreHeaderCandidateRow(row, rIdx, sheetMaxCols, merges) {
    if (!row || sheetMaxCols <= 0) {
      return {
        fillCount: 0,
        fillRatio: 0,
        labelCount: 0,
        distinctLabels: 0,
        templateCount: 0,
        score: 0,
      };
    }

    let fillCount = 0;
    let labelCount = 0;
    let templateCount = 0;
    let dataLikeCount = 0;
    const labelSet = new Set();

    for (let c = 0; c < sheetMaxCols; c++) {
      const raw = row[c] != null ? String(row[c]).trim() : '';
      if (!raw) continue;
      fillCount++;

      if (/^<[\s\S]+>$/.test(raw)) {
        templateCount++;
      } else if (
        /^[+-]?\d+(?:\.\d+)?%?$/.test(raw) ||
        /^[A-Za-z]{2,}[-_\u2010-\u2015][A-Za-z0-9\-_\u2010-\u2015]*\d{3,}$/.test(raw) ||
        /^\d{4}[-/年]\d{1,2}[-/月]\d{1,2}/.test(raw)
      ) {
        dataLikeCount++;
      } else if (!raw.includes('\n') && raw.length >= 1 && raw.length <= 36 && !/[。；]$/.test(raw)) {
        labelCount++;
        labelSet.add(raw.toLowerCase());
      }
    }

    let hMergeSpan = 0;
    if (Array.isArray(merges)) {
      for (let i = 0; i < merges.length; i++) {
        const m = merges[i];
        if (m && m.r1 <= rIdx && rIdx <= m.r2 && m.c2 > m.c1) {
          hMergeSpan += m.c2 - m.c1;
        }
      }
    }

    const fillRatio = fillCount / sheetMaxCols;
    const distinctLabels = labelSet.size;
    const score =
      distinctLabels * 1.2 +
      fillRatio * 2.5 -
      templateCount * 1.5 -
      dataLikeCount * 1.0 -
      hMergeSpan * 0.35;

    return {
      fillCount,
      fillRatio,
      labelCount,
      distinctLabels,
      templateCount,
      score,
    };
  }

  function detectSheetHeaderIdx(rows, sheetMaxCols, merges) {
    if (!rows || rows.length === 0 || sheetMaxCols < 2) return 0;
    const maxCandidate = Math.min(6, rows.length - 1);
    const c0 = scoreHeaderCandidateRow(rows[0], 0, sheetMaxCols, merges);

    // 100% backward-compatible standard 1-row header fast path
    if (c0.fillRatio >= 0.6 && c0.templateCount === 0) {
      return 0;
    }

    let bestIdx = 0;
    let bestScore = c0.score;
    for (let r = 1; r <= maxCandidate; r++) {
      const cr = scoreHeaderCandidateRow(rows[r], r, sheetMaxCols, merges);
      const hasDramaticFillGain =
        cr.fillCount >= c0.fillCount + 2 || (c0.fillCount <= 1 && cr.fillCount >= 2);
      if (
        hasDramaticFillGain &&
        cr.fillRatio >= 0.65 &&
        cr.templateCount === 0 &&
        cr.distinctLabels >= Math.max(2, Math.ceil(cr.fillCount * 0.7)) &&
        cr.score > c0.score + 1.5 &&
        cr.score > bestScore + 0.35
      ) {
        bestIdx = r;
        bestScore = cr.score;
      }
    }
    return bestIdx;
  }

  function detectEffectiveHeaderRow(rowsA, rowsB, opts) {
    const safeA = rowsA || [];
    const safeB = rowsB || [];
    const maxColsA = safeA.reduce((m, r) => Math.max(m, r ? r.length : 0), 0);
    const maxColsB = safeB.reduce((m, r) => Math.max(m, r ? r.length : 0), 0);
    const maxCols = Math.max(maxColsA, maxColsB);

    const wantHeader =
      (!opts || opts.hasHeader !== false) && (safeA.length > 0 || safeB.length > 0);
    if (!wantHeader) {
      return {
        hasEffectiveHeader: false,
        headerConsumed: false,
        headerIdxA: -1,
        headerIdxB: -1,
        headA: [],
        headB: [],
        startRow: 0,
        detectedHeaderRowNum: null,
        maxColsA,
        maxColsB,
        maxCols,
      };
    }

    if (maxCols < 2) {
      return {
        hasEffectiveHeader: true,
        headerConsumed: true,
        headerIdxA: 0,
        headerIdxB: 0,
        headA: safeA[0] || [],
        headB: safeB[0] || [],
        startRow: 1,
        detectedHeaderRowNum: 1,
        maxColsA,
        maxColsB,
        maxCols,
      };
    }

    const headerIdxA = safeA.length > 0 ? detectSheetHeaderIdx(safeA, maxColsA, opts && opts.mergesA) : 0;
    const headerIdxB = safeB.length > 0 ? detectSheetHeaderIdx(safeB, maxColsB, opts && opts.mergesB) : 0;
    const isMultiRowBanner =
      (safeA.length > 0 && headerIdxA > 0) || (safeB.length > 0 && headerIdxB > 0);

    if (isMultiRowBanner) {
      // Beyond Compare style: use true header row for column titles & name-alignment,
      // while keeping ALL rows 1..N in dataA/dataB at their exact Excel row numbers!
      return {
        hasEffectiveHeader: true,
        headerConsumed: false,
        headerIdxA,
        headerIdxB,
        headA: safeA.length > 0 && safeA[headerIdxA] ? safeA[headerIdxA] : [],
        headB: safeB.length > 0 && safeB[headerIdxB] ? safeB[headerIdxB] : [],
        startRow: 0,
        detectedHeaderRowNum: (safeB.length > 0 ? headerIdxB : headerIdxA) + 1,
        maxColsA,
        maxColsB,
        maxCols,
      };
    }

    return {
      hasEffectiveHeader: true,
      headerConsumed: true,
      headerIdxA: 0,
      headerIdxB: 0,
      headA: safeA[0] || [],
      headB: safeB[0] || [],
      startRow: 1,
      detectedHeaderRowNum: 1,
      maxColsA,
      maxColsB,
      maxCols,
    };
  }

  /**
   * Align columns between left header and right header.
   * Returns [{ colKey, title, letter, colA: number|null, colB: number|null, status: 'both'|'left-only'|'right-only' }]
   */
  function alignTableColumns(headA, headB, maxColsA, maxColsB, hasHeader, alignColsByName) {
    const maxCols = Math.max(maxColsA, maxColsB);
    const colLetterFn =
      global.DocParsers && typeof global.DocParsers.indexToColLetters === 'function'
        ? global.DocParsers.indexToColLetters
        : (idx) => {
            let n = idx + 1;
            let s = '';
            while (n > 0) {
              const rem = (n - 1) % 26;
              s = String.fromCharCode(65 + rem) + s;
              n = Math.floor((n - 1) / 26);
            }
            return s;
          };

    if (hasHeader && alignColsByName && headA.length > 0 && headB.length > 0) {
      const normA = [];
      for (let c = 0; c < maxColsA; c++) {
        normA.push((headA[c] || '').trim());
      }
      const normB = [];
      for (let c = 0; c < maxColsB; c++) {
        normB.push((headB[c] || '').trim());
      }
      const nonEmptyNamedOverlap = normA.filter((h) => h !== '' && normB.includes(h)).length;
      if (
        nonEmptyNamedOverlap >=
          Math.min(normA.filter(Boolean).length, normB.filter(Boolean).length) * 0.5 &&
        nonEmptyNamedOverlap > 0
      ) {
        const itemsA = Array.from({ length: maxColsA }, (_, i) => ({
          idx: i,
          name: normA[i] || `__COL_${i}`,
          raw: (headA[i] || '').trim() || colLetterFn(i),
        }));
        const itemsB = Array.from({ length: maxColsB }, (_, i) => ({
          idx: i,
          name: normB[i] || `__COL_${i}`,
          raw: (headB[i] || '').trim() || colLetterFn(i),
        }));
        const ops = myersDiff(itemsA, itemsB, (it) => it.name.toLowerCase());
        return ops.map((o, k) => {
          if (o.op === 'equal') {
            return {
              colKey: k,
              title: o.itemB.raw || o.itemA.raw || colLetterFn(k),
              letter: colLetterFn(k),
              colA: o.itemA.idx,
              colB: o.itemB.idx,
              status: 'both',
            };
          }
          if (o.op === 'delete') {
            return {
              colKey: k,
              title: o.itemA.raw || colLetterFn(o.itemA.idx),
              letter: colLetterFn(k),
              colA: o.itemA.idx,
              colB: null,
              status: 'left-only',
            };
          }
          return {
            colKey: k,
            title: o.itemB.raw || colLetterFn(o.itemB.idx),
            letter: colLetterFn(k),
            colA: null,
            colB: o.itemB.idx,
            status: 'right-only',
          };
        });
      }
    }

    // Positional column alignment
    const cols = [];
    for (let c = 0; c < maxCols; c++) {
      const inA = c < maxColsA;
      const inB = c < maxColsB;
      const letter = colLetterFn(c);
      let title = letter;
      if (hasHeader) {
        const ha = (headA[c] || '').trim();
        const hb = (headB[c] || '').trim();
        if (ha && hb && ha !== hb) {
          title = `${ha} → ${hb}`;
        } else {
          title = hb || ha || letter;
        }
      }
      cols.push({
        colKey: c,
        title,
        letter,
        colA: inA ? c : null,
        colB: inB ? c : null,
        status: inA && inB ? 'both' : inA ? 'left-only' : 'right-only',
      });
    }
    return cols;
  }

  // =========================================================================
  // Stage 2: Information-Theoretic Column Profiling (profileColumns)
  // =========================================================================
  function profileColumns(columns, dataA, dataB, opts) {
    const colCount = columns.length;
    const totalRows = dataA.length + dataB.length;
    const idfDenom = Math.log(totalRows + 3);
    const colProfiles = new Array(colCount);

    let primaryIdColKey = null;
    let bestIdColScore = -1;
    let hasAutoSequenceCol = false;

    for (let c = 0; c < colCount; c++) {
      const freqMap = new Map();
      const uniqueAll = new Set();
      const uniqueA = new Set();
      const uniqueB = new Set();

      let nonEmptyCount = 0;
      let intCountA = 0;
      let intCountB = 0;
      let stepPlusOneCount = 0;
      let compactSingleLineCount = 0;
      let idRegexMatchCount = 0;

      // Scan side A
      let prevNum = null;
      for (let i = 0; i < dataA.length; i++) {
        const raw = dataA[i].cells[c];
        const trimmed = raw != null ? String(raw).trim() : '';
        if (!trimmed) continue;
        nonEmptyCount++;

        const norm = normalizeForCompare(trimmed, opts).trim();
        if (norm) {
          freqMap.set(norm, (freqMap.get(norm) || 0) + 1);
          uniqueAll.add(norm);
          uniqueA.add(norm);
        }

        if (/^\d+$/.test(trimmed)) {
          const num = parseInt(trimmed, 10);
          intCountA++;
          if (prevNum !== null && num === prevNum + 1) {
            stepPlusOneCount++;
          }
          prevNum = num;
        }

        if (!trimmed.includes('\n') && trimmed.length <= 56 && !/\s{2,}/.test(trimmed) && trimmed.split(/\s+/).length <= 3) {
          compactSingleLineCount++;
          if (STRUCTURED_ID_VALUE_RE.test(trimmed)) {
            idRegexMatchCount++;
          }
        }
      }

      // Scan side B (resetting prevNum at table boundary)
      prevNum = null;
      for (let j = 0; j < dataB.length; j++) {
        const raw = dataB[j].cells[c];
        const trimmed = raw != null ? String(raw).trim() : '';
        if (!trimmed) continue;
        nonEmptyCount++;

        const norm = normalizeForCompare(trimmed, opts).trim();
        if (norm) {
          freqMap.set(norm, (freqMap.get(norm) || 0) + 1);
          uniqueAll.add(norm);
          uniqueB.add(norm);
        }

        if (/^\d+$/.test(trimmed)) {
          const num = parseInt(trimmed, 10);
          intCountB++;
          if (prevNum !== null && num === prevNum + 1) {
            stepPlusOneCount++;
          }
          prevNum = num;
        }

        if (!trimmed.includes('\n') && trimmed.length <= 56 && !/\s{2,}/.test(trimmed) && trimmed.split(/\s+/).length <= 3) {
          compactSingleLineCount++;
          if (STRUCTURED_ID_VALUE_RE.test(trimmed)) {
            idRegexMatchCount++;
          }
        }
      }

      const intCount = intCountA + intCountB;
      const stepDenominators = Math.max(0, intCountA - 1) + Math.max(0, intCountB - 1);
      const isAutoSequence =
        intCount >= 5 &&
        nonEmptyCount > 0 &&
        intCount / nonEmptyCount >= 0.75 &&
        stepDenominators > 0 &&
        stepPlusOneCount / Math.max(1, stepDenominators) >= 0.82;

      if (isAutoSequence) {
        hasAutoSequenceCol = true;
      }

      const cardinality = nonEmptyCount > 0 ? uniqueAll.size / nonEmptyCount : 0;
      const perSideCardinality =
        nonEmptyCount > 0 ? (uniqueA.size + uniqueB.size) / nonEmptyCount : 0;
      const idMatchRatio = nonEmptyCount > 0 ? idRegexMatchCount / nonEmptyCount : 0;
      const compactRatio = nonEmptyCount > 0 ? compactSingleLineCount / nonEmptyCount : 0;

      const isIdentifierCol =
        !isAutoSequence &&
        nonEmptyCount >= 2 &&
        compactRatio >= 0.85 &&
        idMatchRatio >= 0.45 &&
        cardinality >= 0.18;

      let idColScore = 0;
      if (isIdentifierCol) {
        const fillCoverage = totalRows > 0 ? nonEmptyCount / totalRows : 0;
        const headerBonus = PRIMARY_ID_HEADER_RE.test((columns[c].title || '').trim()) ? 0.08 : 0;
        idColScore =
          fillCoverage * 0.40 +
          idMatchRatio * 0.30 +
          perSideCardinality * 0.30 +
          headerBonus;
        // Strict '>' preserves leftmost tie-break
        if (idColScore > bestIdColScore) {
          bestIdColScore = idColScore;
          primaryIdColKey = columns[c].colKey;
        }
      }

      function getIdf(normVal) {
        if (!normVal || idfDenom <= 0) return 0.5;
        const freq = freqMap.get(normVal) || 0;
        const val = Math.log((totalRows + 2) / (freq + 1)) / idfDenom;
        return val < 0.15 ? 0.15 : val > 1.0 ? 1.0 : val;
      }

      function getFreq(normVal) {
        return normVal ? freqMap.get(normVal) || 0 : 0;
      }

      colProfiles[c] = {
        colKey: columns[c].colKey,
        isAutoSequence,
        isIdentifierCol,
        idColScore,
        cardinality,
        perSideCardinality,
        nonEmptyCount,
        freqMap,
        getIdf,
        getFreq,
      };
    }

    return {
      colProfiles,
      primaryIdColKey,
      hasAutoSequenceCol,
    };
  }

  // =========================================================================
  // Stage 3: 4-Tier Hierarchical Row Alignment
  // =========================================================================
  function rowSimilarity(cellsA, cellsB, ctx) {
    const len = Math.max(cellsA.length, cellsB.length);
    if (len === 0) return 1;

    // Fallback when called directly without table profiling context
    if (!ctx || !ctx.colProfiles) {
      let nonEmpty = 0;
      let wSum = 0;
      let tW = 0;
      let maxPrim = 0;
      for (let c = 0; c < len; c++) {
        const va = (cellsA[c] || '').trim();
        const vb = (cellsB[c] || '').trim();
        if (!va && !vb) continue;
        nonEmpty++;
        if (!va || !vb) {
          tW += 0.22;
          continue;
        }
        const maxLen = Math.max(va.length, vb.length);
        const w = 1 + Math.min(10, Math.sqrt(maxLen) * 0.55);
        let sim = va === vb ? 1 : textSimilarity(va, vb);
        if (sim < 0.85 && maxLen >= 12) {
          const idB = identifierOverlapBonus(va, vb);
          if (idB > 0) sim = Math.min(1, sim * 0.65 + idB * 0.45);
        }
        if (maxLen >= 10 && sim > maxPrim) maxPrim = sim;
        wSum += sim * w;
        tW += w;
      }
      if (nonEmpty === 0) return 1;
      const avg = tW > 0 ? wSum / tW : 0;
      return maxPrim > avg ? avg * 0.55 + maxPrim * 0.45 : avg;
    }

    const { colProfiles, primaryIdColKey, manualIgnored, opts } = ctx;
    let nonEmptyCols = 0;
    let weightedSum = 0;
    let totalWeight = 0;
    let maxPrimarySim = 0;

    let substantiveLongCols = 0;
    let identicalRareLongCols = 0;

    for (let c = 0; c < len; c++) {
      const prof = colProfiles[c];
      if (prof && manualIgnored && manualIgnored.has(prof.colKey)) {
        continue;
      }

      const va = normalizeForCompare(cellsA[c], opts).trim();
      const vb = normalizeForCompare(cellsB[c], opts).trim();
      if (!va && !vb) continue;
      nonEmptyCols++;

      // Auto-sequence columns carry tiny weight (0.04) with numeric distance decay
      if (prof && prof.isAutoSequence) {
        if (!va || !vb) {
          totalWeight += 0.01;
          continue;
        }
        let seqSim = 0;
        if (va === vb) {
          seqSim = 1;
        } else if (/^\d+$/.test(va) && /^\d+$/.test(vb)) {
          const diff = Math.abs(parseInt(va, 10) - parseInt(vb, 10));
          seqSim = 1 / (1 + diff * 0.25);
        } else {
          seqSim = textSimilarity(va, vb);
        }
        weightedSum += seqSim * 0.04;
        totalWeight += 0.04;
        continue;
      }

      const isPrimaryId = primaryIdColKey != null && c === primaryIdColKey;
      const maxLen = Math.max(va.length, vb.length);

      if (!isPrimaryId && maxLen >= 16) {
        substantiveLongCols++;
        if (va === vb && (!prof || prof.getFreq(va) <= 2)) {
          identicalRareLongCols++;
        }
      }

      // Light penalty when one side was blank (e.g. newly filled review description/attribute)
      if (!va || !vb) {
        const idfOther = prof ? prof.getIdf(va || vb) : 0.5;
        totalWeight += 0.16 + 0.10 * idfOther;
        continue;
      }

      const idfVal = prof ? Math.max(prof.getIdf(va), prof.getIdf(vb)) : 0.6;
      const baseLenW = 1 + Math.min(10, Math.sqrt(maxLen) * 0.55);
      const weight = baseLenW * idfVal * (isPrimaryId ? 1.85 : 1.0);

      let sim = va === vb ? 1 : textSimilarity(va, vb);
      if (sim < 0.85 && maxLen >= 12) {
        const idBonus = identifierOverlapBonus(va, vb);
        if (idBonus > 0) {
          sim = Math.min(1, sim * 0.65 + idBonus * 0.45);
        }
      }
      if (!isPrimaryId && maxLen >= 10 && idfVal >= 0.35 && sim > maxPrimarySim) {
        maxPrimarySim = sim;
      }

      weightedSum += sim * weight;
      totalWeight += weight;
    }

    if (nonEmptyCols === 0) return 1;
    const avg = totalWeight > 0 ? weightedSum / totalWeight : 0;
    let rawSim = maxPrimarySim > avg ? avg * 0.55 + maxPrimarySim * 0.45 : avg;

    // Structured-ID Bonus & Hard Mismatch Repulsion
    if (
      primaryIdColKey != null &&
      (!manualIgnored || !manualIgnored.has(primaryIdColKey))
    ) {
      const idA = normalizeForCompare(cellsA[primaryIdColKey], opts).trim();
      const idB = normalizeForCompare(cellsB[primaryIdColKey], opts).trim();
      if (
        idA &&
        idB &&
        STRUCTURED_ID_VALUE_RE.test(idA) &&
        STRUCTURED_ID_VALUE_RE.test(idB)
      ) {
        if (idA === idB) {
          rawSim = Math.min(1, rawSim * 0.65 + 0.35);
        } else {
          const isGenuineIdRename =
            substantiveLongCols >= 1 &&
            identicalRareLongCols / substantiveLongCols >= 0.85;
          if (!isGenuineIdRename) {
            return Math.min(rawSim * 0.25, 0.10);
          }
        }
      }
    }

    return rawSim;
  }

  /**
   * Longest Increasing Subsequence over candidate anchor pairs sorted by ascending posA.
   * Each element in candidatePairs is { posA, posB, ia, ib } with strictly increasing posA.
   * O(K log K) time.
   */
  function computeAnchorLIS(candidatePairs) {
    const k = candidatePairs.length;
    if (k === 0) return [];
    if (k === 1) return [candidatePairs[0]];

    const tailIndices = new Int32Array(k);
    const prevIndices = new Int32Array(k);
    prevIndices.fill(-1);
    let length = 0;

    for (let i = 0; i < k; i++) {
      const targetB = candidatePairs[i].posB;
      let lo = 0;
      let hi = length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (candidatePairs[tailIndices[mid]].posB < targetB) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }
      if (lo > 0) {
        prevIndices[i] = tailIndices[lo - 1];
      }
      tailIndices[lo] = i;
      if (lo === length) {
        length++;
      }
    }

    const lis = new Array(length);
    let cur = tailIndices[length - 1];
    for (let idx = length - 1; idx >= 0; idx--) {
      lis[idx] = candidatePairs[cur];
      cur = prevIndices[cur];
    }
    return lis;
  }

  function packSortedBigrams(trimmedStr) {
    const len = trimmedStr.length;
    if (len < 2) return null;
    const sample =
      len > 600 ? trimmedStr.slice(0, 300) + trimmedStr.slice(-300) : trimmedStr;
    const bgCount = sample.length - 1;
    const arr = new Uint32Array(bgCount);
    for (let i = 0; i < bgCount; i++) {
      arr[i] = ((sample.charCodeAt(i) & 0xffff) << 16) | (sample.charCodeAt(i + 1) & 0xffff);
    }
    arr.sort();
    return arr;
  }

  function sortedBigramDice(bgA, bgB) {
    const lenA = bgA.length;
    const lenB = bgB.length;
    let i = 0;
    let j = 0;
    let matches = 0;
    while (i < lenA && j < lenB) {
      const a = bgA[i];
      const b = bgB[j];
      if (a === b) {
        matches++;
        i++;
        j++;
      } else if (a < b) {
        i++;
      } else {
        j++;
      }
    }
    return (2 * matches) / (lenA + lenB);
  }

  function prepareRowForSimilarity(cells, ctx) {
    if (!ctx || !ctx.colProfiles) return null;
    const { colProfiles, primaryIdColKey, manualIgnored, opts } = ctx;
    const colCount = colProfiles.length;
    const norm = new Array(colCount);
    const idf = new Float32Array(colCount);
    const freq = new Int32Array(colCount);
    const seqNum = new Int32Array(colCount);
    const bigrams = new Array(colCount);
    const idents = new Array(colCount);

    let nonEmptyAny = false;
    let rareLongCount = 0;

    for (let c = 0; c < colCount; c++) {
      const prof = colProfiles[c];
      if (manualIgnored && manualIgnored.has(prof.colKey)) {
        norm[c] = '';
        seqNum[c] = -1;
        bigrams[c] = null;
        idents[c] = null;
        continue;
      }
      const v = normalizeForCompare(cells[c], opts).trim();
      norm[c] = v;
      if (!v) {
        idf[c] = 0.5;
        freq[c] = 0;
        seqNum[c] = -1;
        bigrams[c] = null;
        idents[c] = null;
        continue;
      }
      nonEmptyAny = true;
      if (prof.isAutoSequence) {
        seqNum[c] = /^\d+$/.test(v) ? parseInt(v, 10) : -1;
        bigrams[c] = seqNum[c] === -1 ? packSortedBigrams(v) : null;
        idents[c] = null;
        continue;
      }
      seqNum[c] = -1;
      idf[c] = prof.getIdf(v);
      freq[c] = prof.getFreq(v);
      if (c !== primaryIdColKey && v.length >= 16 && freq[c] <= 2) {
        rareLongCount++;
      }
      bigrams[c] = v.length >= 2 ? packSortedBigrams(v) : null;
      if (v.length >= 12) {
        const m = v.match(IDENT_ANCHOR_RE);
        if (m && m.length > 0) {
          const uniq = Array.from(new Set(m.map((s) => s.toLowerCase()))).sort();
          idents[c] = uniq;
        } else {
          idents[c] = null;
        }
      } else {
        idents[c] = null;
      }
    }

    let hasStructuredId = false;
    let idVal = '';
    if (
      primaryIdColKey != null &&
      (!manualIgnored || !manualIgnored.has(primaryIdColKey))
    ) {
      idVal = norm[primaryIdColKey] || '';
      if (idVal && STRUCTURED_ID_VALUE_RE.test(idVal)) {
        hasStructuredId = true;
      }
    }

    return {
      norm,
      idf,
      freq,
      seqNum,
      bigrams,
      idents,
      nonEmptyAny,
      rareLongCount,
      hasStructuredId,
      idVal,
    };
  }

  function sortedStringSetOverlap(arrA, arrB) {
    if (!arrA || !arrB) return 0;
    const lenA = arrA.length;
    const lenB = arrB.length;
    let i = 0;
    let j = 0;
    let hit = 0;
    while (i < lenA && j < lenB) {
      const a = arrA[i];
      const b = arrB[j];
      if (a === b) {
        hit++;
        i++;
        j++;
      } else if (a < b) {
        i++;
      } else {
        j++;
      }
    }
    return hit === 0 ? 0 : hit / Math.min(lenA, lenB);
  }

  function preparedRowSimilarity(pA, pB, ctx) {
    if (!pA.nonEmptyAny && !pB.nonEmptyAny) return 1;
    if (!pA.nonEmptyAny || !pB.nonEmptyAny) return 0;

    // Fast O(1) Structured-ID Mismatch Repulsion early exit before column bigrams!
    const bothHaveStructId = pA.hasStructuredId && pB.hasStructuredId;
    const sameStructId = bothHaveStructId && pA.idVal === pB.idVal;
    if (bothHaveStructId && !sameStructId) {
      if (pA.rareLongCount === 0 || pB.rareLongCount === 0) {
        return 0.05;
      }
    }

    const { colProfiles, primaryIdColKey, manualIgnored } = ctx;
    const colCount = colProfiles.length;
    let nonEmptyCols = 0;
    let weightedSum = 0;
    let totalWeight = 0;
    let maxPrimarySim = 0;
    let substantiveLongCols = 0;
    let identicalRareLongCols = 0;

    for (let c = 0; c < colCount; c++) {
      const prof = colProfiles[c];
      if (manualIgnored && manualIgnored.has(prof.colKey)) continue;

      const va = pA.norm[c];
      const vb = pB.norm[c];
      if (!va && !vb) continue;
      nonEmptyCols++;

      if (prof.isAutoSequence) {
        if (!va || !vb) {
          totalWeight += 0.01;
          continue;
        }
        let seqSim = 0;
        if (va === vb) {
          seqSim = 1;
        } else if (pA.seqNum[c] >= 0 && pB.seqNum[c] >= 0) {
          seqSim = 1 / (1 + Math.abs(pA.seqNum[c] - pB.seqNum[c]) * 0.25);
        } else if (pA.bigrams[c] && pB.bigrams[c]) {
          seqSim = sortedBigramDice(pA.bigrams[c], pB.bigrams[c]);
        }
        weightedSum += seqSim * 0.04;
        totalWeight += 0.04;
        continue;
      }

      const isPrimaryId = primaryIdColKey != null && c === primaryIdColKey;
      const lenA = va.length;
      const lenB = vb.length;
      const maxLen = lenA >= lenB ? lenA : lenB;

      if (!isPrimaryId && maxLen >= 16) {
        substantiveLongCols++;
        if (va === vb && pA.freq[c] <= 2) {
          identicalRareLongCols++;
        }
      }

      if (!va || !vb) {
        const idfOther = va ? pA.idf[c] : pB.idf[c];
        totalWeight += 0.16 + 0.10 * idfOther;
        continue;
      }

      const idfVal = pA.idf[c] >= pB.idf[c] ? pA.idf[c] : pB.idf[c];
      const baseLenW = 1 + Math.min(10, Math.sqrt(maxLen) * 0.55);
      const weight = baseLenW * idfVal * (isPrimaryId ? 1.85 : 1.0);

      let sim;
      if (va === vb) {
        sim = 1;
      } else if (lenA === 1 || lenB === 1) {
        sim = va.includes(vb) || vb.includes(va) ? 0.5 : 0;
      } else {
        sim = sortedBigramDice(pA.bigrams[c], pB.bigrams[c]);
      }

      if (sim < 0.85 && maxLen >= 12 && pA.idents[c] && pB.idents[c]) {
        const idBonus = sortedStringSetOverlap(pA.idents[c], pB.idents[c]);
        if (idBonus > 0) {
          sim = Math.min(1, sim * 0.65 + idBonus * 0.45);
        }
      }
      if (!isPrimaryId && maxLen >= 10 && idfVal >= 0.35 && sim > maxPrimarySim) {
        maxPrimarySim = sim;
      }

      weightedSum += sim * weight;
      totalWeight += weight;
    }

    if (nonEmptyCols === 0) return 1;
    const avg = totalWeight > 0 ? weightedSum / totalWeight : 0;
    let rawSim = maxPrimarySim > avg ? avg * 0.55 + maxPrimarySim * 0.45 : avg;

    if (bothHaveStructId) {
      if (sameStructId) {
        rawSim = Math.min(1, rawSim * 0.65 + 0.35);
      } else {
        const isGenuineIdRename =
          substantiveLongCols >= 1 &&
          identicalRareLongCols / substantiveLongCols >= 0.85;
        if (!isGenuineIdRename) {
          return Math.min(rawSim * 0.25, 0.10);
        }
      }
    }

    return rawSim;
  }

  /**
   * Tier 3: Full Exact Flat-Buffer NW DP (n * m <= 90000) or Wide-Banded Flat-Buffer NW DP (n * m > 90000).
   * Zero 1-row greedy cutoff! Uses O(n + m) precomputed packed sorted bigrams for < 15 ms speed.
   */
  function alignRowChunkBySimilarity(rowsA, indicesA, rowsB, indicesB, ctx) {
    const n = indicesA.length;
    const m = indicesB.length;
    if (n === 0) return indicesB.map((ib) => ({ idxA: null, idxB: ib }));
    if (m === 0) return indicesA.map((ia) => ({ idxA: ia, idxB: null }));

    if (n === 1 && m === 1) {
      const sim = rowSimilarity(rowsA[indicesA[0]], rowsB[indicesB[0]], ctx);
      if (sim >= 0.14) {
        return [{ idxA: indicesA[0], idxB: indicesB[0] }];
      }
    }

    const usePrepared = Boolean(ctx && ctx.colProfiles);
    const prepA = usePrepared
      ? indicesA.map((ia) => prepareRowForSimilarity(rowsA[ia], ctx))
      : null;
    const prepB = usePrepared
      ? indicesB.map((ib) => prepareRowForSimilarity(rowsB[ib], ctx))
      : null;

    // Subcase A: Full Exact Needleman-Wunsch DP using flat Float32Array & Uint8Array
    if (n * m <= 90000) {
      const W = m + 1;
      const total = (n + 1) * W;
      const dp = new Float32Array(total);
      const move = new Uint8Array(total); // 1: diag, 2: up (del A), 3: left (ins B)

      for (let i = 1; i <= n; i++) move[i * W] = 2;
      for (let j = 1; j <= m; j++) move[j] = 3;

      for (let i = 1; i <= n; i++) {
        const pRowA = usePrepared ? prepA[i - 1] : null;
        const rA = usePrepared ? null : rowsA[indicesA[i - 1]];
        const rowBase = i * W;
        const prevBase = (i - 1) * W;
        for (let j = 1; j <= m; j++) {
          const idx = rowBase + j;
          let best = dp[prevBase + j];
          let dir = 2;
          const leftScore = dp[idx - 1];
          if (leftScore > best) {
            best = leftScore;
            dir = 3;
          }
          const sim = usePrepared
            ? preparedRowSimilarity(pRowA, prepB[j - 1], ctx)
            : rowSimilarity(rA, rowsB[indicesB[j - 1]], ctx);
          if (sim >= PAIR_THRESHOLD) {
            const diagScore = dp[prevBase + j - 1] + (sim - PAIR_THRESHOLD + 1e-4);
            if (diagScore > best + 1e-6) {
              best = diagScore;
              dir = 1;
            }
          }
          dp[idx] = best;
          move[idx] = dir;
        }
      }

      const pairs = [];
      let i = n;
      let j = m;
      while (i > 0 || j > 0) {
        const d = move[i * W + j];
        if (i > 0 && j > 0 && d === 1) {
          pairs.push({ idxA: indicesA[i - 1], idxB: indicesB[j - 1] });
          i--;
          j--;
        } else if (i > 0 && (j === 0 || d === 2)) {
          pairs.push({ idxA: indicesA[i - 1], idxB: null });
          i--;
        } else {
          pairs.push({ idxA: null, idxB: indicesB[j - 1] });
          j--;
        }
      }
      pairs.reverse();
      return pairs;
    }

    // Subcase B: Wide-Banded Needleman-Wunsch DP for massive chunks (n * m > 90000)
    const bandRadius = Math.max(180, Math.abs(n - m) + 128);
    const jMinArr = new Int32Array(n + 1);
    const jMaxArr = new Int32Array(n + 1);
    const rowOffsets = new Int32Array(n + 1);

    let totalCells = 0;
    for (let i = 0; i <= n; i++) {
      const centerJ = Math.round((i * m) / Math.max(1, n));
      let jMin = i === 0 ? 0 : Math.max(0, centerJ - bandRadius);
      let jMax = i === n ? m : Math.min(m, centerJ + bandRadius);
      if (i > 0) {
        if (jMin < jMinArr[i - 1]) jMin = jMinArr[i - 1];
        if (jMax < jMaxArr[i - 1]) jMax = jMaxArr[i - 1];
      }
      jMinArr[i] = jMin;
      jMaxArr[i] = jMax;
      rowOffsets[i] = totalCells;
      totalCells += jMax - jMin + 1;
    }

    const dp = new Float32Array(totalCells);
    const move = new Uint8Array(totalCells);

    // Row 0 initialization
    const jMax0 = jMaxArr[0];
    for (let j = 1; j <= jMax0; j++) {
      move[j] = 3;
    }

    for (let i = 1; i <= n; i++) {
      const pRowA = usePrepared ? prepA[i - 1] : null;
      const rA = usePrepared ? null : rowsA[indicesA[i - 1]];
      const jMin = jMinArr[i];
      const jMax = jMaxArr[i];
      const curOff = rowOffsets[i];
      const prevMin = jMinArr[i - 1];
      const prevMax = jMaxArr[i - 1];
      const prevOff = rowOffsets[i - 1];

      for (let j = jMin; j <= jMax; j++) {
        const curIdx = curOff + (j - jMin);
        let best = -1e30;
        let dir = 2;

        // Up: (i - 1, j)
        if (j >= prevMin && j <= prevMax) {
          best = dp[prevOff + (j - prevMin)];
          dir = 2;
        }
        // Left: (i, j - 1)
        if (j > jMin) {
          const leftScore = dp[curIdx - 1];
          if (leftScore > best) {
            best = leftScore;
            dir = 3;
          }
        }
        // Diag: (i - 1, j - 1)
        if (j >= 1 && j - 1 >= prevMin && j - 1 <= prevMax) {
          const sim = usePrepared
            ? preparedRowSimilarity(pRowA, prepB[j - 1], ctx)
            : rowSimilarity(rA, rowsB[indicesB[j - 1]], ctx);
          if (sim >= PAIR_THRESHOLD) {
            const diagScore = dp[prevOff + (j - 1 - prevMin)] + (sim - PAIR_THRESHOLD + 1e-4);
            if (diagScore > best + 1e-6) {
              best = diagScore;
              dir = 1;
            }
          }
        }

        dp[curIdx] = best < 0 ? 0 : best;
        move[curIdx] = dir;
      }
    }

    const pairs = [];
    let i = n;
    let j = m;
    while (i > 0 || j > 0) {
      const jMin = jMinArr[i];
      const d = move[rowOffsets[i] + (j - jMin)];
      if (i > 0 && j > 0 && d === 1) {
        pairs.push({ idxA: indicesA[i - 1], idxB: indicesB[j - 1] });
        i--;
        j--;
      } else if (i > 0 && (j === 0 || d === 2)) {
        pairs.push({ idxA: indicesA[i - 1], idxB: null });
        i--;
      } else {
        pairs.push({ idxA: null, idxB: indicesB[j - 1] });
        j--;
      }
    }
    pairs.reverse();
    return pairs;
  }

  /**
   * Tier 2: Patience Unique-Anchor LIS Splitting (splitChunkByUniqueAnchors).
   * Splits large unanchored chunks using keys occurring ONCE in subA and ONCE in subB
   * (Pass 0: primaryIdColKey; Pass 1: high-entropy composite non-sequence columns),
   * locking 1,500+ edited DOORS rows in O(N log N) before running Tier 3 NW DP on tiny gaps.
   */
  function extractUniqueAnchorKeyFn(ctx, pass) {
    const { colProfiles, primaryIdColKey, effectiveIgnoredCols, opts } = ctx;
    if (pass === 0) {
      if (primaryIdColKey == null || effectiveIgnoredCols.has(primaryIdColKey)) {
        return null;
      }
      return (cells) => normalizeForCompare(cells[primaryIdColKey], opts).trim();
    }

    // Pass 1: secondary identifier columns or high-entropy non-sequence composite key
    const candidateCols = [];
    for (let c = 0; c < colProfiles.length; c++) {
      const prof = colProfiles[c];
      if (prof.isAutoSequence || effectiveIgnoredCols.has(prof.colKey)) continue;
      if (prof.colKey === primaryIdColKey) continue;
      if (prof.cardinality >= 0.12 && prof.nonEmptyCount >= 4) {
        candidateCols.push(c);
      }
    }
    if (candidateCols.length === 0) return null;
    candidateCols.sort((a, b) => colProfiles[b].cardinality - colProfiles[a].cardinality);
    const chosen = candidateCols.slice(0, 3);

    return (cells) => {
      let nonEmpty = 0;
      let totalLen = 0;
      const parts = new Array(chosen.length);
      for (let k = 0; k < chosen.length; k++) {
        const v = normalizeForCompare(cells[chosen[k]], opts).trim();
        parts[k] = v;
        if (v) {
          nonEmpty++;
          totalLen += v.length;
        }
      }
      if (nonEmpty === 0 || totalLen < 4) return '';
      return parts.join('\u001F');
    };
  }

  function splitChunkByUniqueAnchors(rowsA, indicesA, rowsB, indicesB, ctx, pass) {
    const n = indicesA.length;
    const m = indicesB.length;
    const curPass = pass || 0;

    if (n < 4 || m < 4 || curPass > 1) {
      return alignRowChunkBySimilarity(rowsA, indicesA, rowsB, indicesB, ctx);
    }

    for (let p = curPass; p <= 1; p++) {
      const keyFn = extractUniqueAnchorKeyFn(ctx, p);
      if (!keyFn) continue;

      const countA = new Map();
      const posMapA = new Map();
      for (let posA = 0; posA < n; posA++) {
        const k = keyFn(rowsA[indicesA[posA]]);
        if (!k) continue;
        countA.set(k, (countA.get(k) || 0) + 1);
        posMapA.set(k, posA);
      }

      const countB = new Map();
      const posMapB = new Map();
      for (let posB = 0; posB < m; posB++) {
        const k = keyFn(rowsB[indicesB[posB]]);
        if (!k || countA.get(k) !== 1) continue;
        countB.set(k, (countB.get(k) || 0) + 1);
        posMapB.set(k, posB);
      }

      const candidates = [];
      for (const [k, cntB] of countB.entries()) {
        if (cntB === 1) {
          const posA = posMapA.get(k);
          const posB = posMapB.get(k);
          const ia = indicesA[posA];
          const ib = indicesB[posB];
          if (rowSimilarity(rowsA[ia], rowsB[ib], ctx) >= PAIR_THRESHOLD) {
            candidates.push({ posA, posB, ia, ib });
          }
        }
      }

      if (candidates.length === 0) continue;
      candidates.sort((a, b) => a.posA - b.posA);
      const anchors = computeAnchorLIS(candidates);
      if (anchors.length === 0) continue;

      const out = [];
      let prevPosA = 0;
      let prevPosB = 0;
      for (let aIdx = 0; aIdx < anchors.length; aIdx++) {
        const anc = anchors[aIdx];
        if (anc.posA > prevPosA || anc.posB > prevPosB) {
          const subA = indicesA.slice(prevPosA, anc.posA);
          const subB = indicesB.slice(prevPosB, anc.posB);
          const subAligned = splitChunkByUniqueAnchors(rowsA, subA, rowsB, subB, ctx, p + 1);
          for (let s = 0; s < subAligned.length; s++) out.push(subAligned[s]);
        }
        out.push({ idxA: anc.ia, idxB: anc.ib });
        prevPosA = anc.posA + 1;
        prevPosB = anc.posB + 1;
      }
      if (prevPosA < n || prevPosB < m) {
        const tailA = indicesA.slice(prevPosA);
        const tailB = indicesB.slice(prevPosB);
        const tailAligned = splitChunkByUniqueAnchors(rowsA, tailA, rowsB, tailB, ctx, p + 1);
        for (let s = 0; s < tailAligned.length; s++) out.push(tailAligned[s]);
      }
      return out;
    }

    return alignRowChunkBySimilarity(rowsA, indicesA, rowsB, indicesB, ctx);
  }

  /**
   * Build sequence-agnostic content row fingerprint for Tier 1 exact Myers anchoring.
   */
  function buildContentRowKeyBuilder(columns, colProfiles, effectiveIgnoredCols, opts) {
    const contentCols = [];
    const seqCols = [];
    for (let c = 0; c < columns.length; c++) {
      const col = columns[c];
      const prof = colProfiles[c];
      if (effectiveIgnoredCols.has(col.colKey)) continue;
      if (prof.isAutoSequence) {
        seqCols.push(c);
      } else {
        contentCols.push(c);
      }
    }
    const activeCols = contentCols.length > 0 ? contentCols : seqCols;
    const checkLowEntropy = contentCols.length >= 2;

    return function contentRowKey(cells, rowIdx, side) {
      let nonEmptyContent = 0;
      let totalChars = 0;
      const parts = new Array(activeCols.length);

      for (let k = 0; k < activeCols.length; k++) {
        const val = normalizeForCompare(cells[activeCols[k]], opts);
        parts[k] = val;
        const trimmed = val.trim();
        if (trimmed) {
          nonEmptyContent++;
          totalChars += trimmed.length;
        }
      }

      if (checkLowEntropy && nonEmptyContent < 2 && totalChars < 6) {
        // Prevent blank separator rows or single-word boilerplate rows from acting as false cross-section anchors
        if (seqCols.length > 0) {
          const seqParts = seqCols.map((sc) => normalizeForCompare(cells[sc], opts).trim()).filter(Boolean);
          if (seqParts.length > 0) {
            return parts.join('\u001F') + '\u001E#SEQ:' + seqParts.join(',');
          }
        }
        return parts.join('\u001F') + `\u001E#LOW:${side}:${rowIdx}`;
      }

      return parts.join('\u001F');
    };
  }

  /**
   * Align a duplicate-key bucket (listA, listB) sharing the same explicit key value:
   * runs sequence-agnostic exact Myers first so unchanged duplicate items lock to their exact twin,
   * then runs NW similarity DP on remaining items so newly added items isolate cleanly as 'added'.
   */
  function alignExplicitKeyBucket(cellsListA, listA, cellsListB, listB, contentRowKey, ctx) {
    if (listA.length === 1 && listB.length === 1) {
      return [{ idxA: listA[0], idxB: listB[0] }];
    }
    const ops = myersDiff(
      listA.map((ia) => ({ idx: ia, key: contentRowKey(cellsListA[ia], ia, 'A') })),
      listB.map((ib) => ({ idx: ib, key: contentRowKey(cellsListB[ib], ib, 'B') })),
      (it) => it.key
    );
    const out = [];
    let subA = [];
    let subB = [];
    function flushSub() {
      if (subA.length === 0 && subB.length === 0) return;
      const aligned = alignRowChunkBySimilarity(cellsListA, subA, cellsListB, subB, ctx);
      for (let i = 0; i < aligned.length; i++) out.push(aligned[i]);
      subA = [];
      subB = [];
    }
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (op.op === 'equal') {
        flushSub();
        out.push({ idxA: op.itemA.idx, idxB: op.itemB.idx });
      } else if (op.op === 'delete') {
        subA.push(op.itemA.idx);
      } else {
        subB.push(op.itemB.idx);
      }
    }
    flushSub();
    return out;
  }

  /**
   * Align unanchored gap rows in Explicit Key Column Mode:
   * Blank-key rows (e.g. top metadata rows) can pair by similarity, while rows carrying
   * non-empty unmatched keys are strictly isolated as removed/added (never paired across different keys!).
   */
  function alignExplicitKeyGap(cellsListA, gapA, cellsListB, gapB, keyValsA, keyValsB, ctx) {
    if (gapA.length === 0) return gapB.map((ib) => ({ idxA: null, idxB: ib }));
    if (gapB.length === 0) return gapA.map((ia) => ({ idxA: ia, idxB: null }));

    const n = gapA.length;
    const m = gapB.length;
    if (n * m > 90000) {
      const out = [];
      for (let i = 0; i < n; i++) out.push({ idxA: gapA[i], idxB: null });
      for (let j = 0; j < m; j++) out.push({ idxA: null, idxB: gapB[j] });
      return out;
    }

    const W = m + 1;
    const dp = new Float32Array((n + 1) * W);
    const move = new Uint8Array((n + 1) * W);
    for (let i = 1; i <= n; i++) move[i * W] = 2;
    for (let j = 1; j <= m; j++) move[j] = 3;

    for (let i = 1; i <= n; i++) {
      const ia = gapA[i - 1];
      const kA = keyValsA[ia];
      const rowBase = i * W;
      const prevBase = (i - 1) * W;
      for (let j = 1; j <= m; j++) {
        const ib = gapB[j - 1];
        const kB = keyValsB[ib];
        const idx = rowBase + j;
        let best = dp[prevBase + j];
        let dir = 2;
        if (dp[idx - 1] > best) {
          best = dp[idx - 1];
          dir = 3;
        }
        // Only allow pairing when both rows have empty keys (e.g. metadata/banner rows)
        if (kA === '' && kB === '') {
          const sim = rowSimilarity(cellsListA[ia], cellsListB[ib], ctx);
          if (sim >= PAIR_THRESHOLD) {
            const diagScore = dp[prevBase + j - 1] + (sim - PAIR_THRESHOLD + 1e-4);
            if (diagScore > best + 1e-6) {
              best = diagScore;
              dir = 1;
            }
          }
        }
        dp[idx] = best;
        move[idx] = dir;
      }
    }

    const pairs = [];
    let i = n;
    let j = m;
    while (i > 0 || j > 0) {
      const d = move[i * W + j];
      if (i > 0 && j > 0 && d === 1) {
        pairs.push({ idxA: gapA[i - 1], idxB: gapB[j - 1] });
        i--;
        j--;
      } else if (i > 0 && (j === 0 || d === 2)) {
        pairs.push({ idxA: gapA[i - 1], idxB: null });
        i--;
      } else {
        pairs.push({ idxA: null, idxB: gapB[j - 1] });
        j--;
      }
    }
    pairs.reverse();
    return pairs;
  }

  // =========================================================================
  // Stage 4: Ignored Columns, Row Diff Records & Full 4-Stage diffTables
  // =========================================================================
  function toKeySet(raw) {
    const set = new Set();
    if (!raw) return set;
    if (raw instanceof Set || Array.isArray(raw) || typeof raw[Symbol.iterator] === 'function') {
      for (const k of raw) {
        if (typeof k === 'number' && Number.isFinite(k)) {
          set.add(k);
        }
      }
    }
    return set;
  }

  /**
   * Full smart 4-stage diff of two 2D table sheets (rowsA, rowsB).
   */
  function diffTables(rowsA, rowsB, options) {
    const opts = Object.assign(
      {
        hasHeader: true,
        alignColsByName: true,
        keyColIndex: 'auto', // 'auto' | 'positional' | number (aligned column index)
        ignoreWhitespace: false,
        ignoreCase: false,
        ignoredColKeys: null,
        ignoreAutoSequence: false,
      },
      options || {}
    );

    const safeA = rowsA || [];
    const safeB = rowsB || [];

    // Stage 1: Smart Multi-Row Header Detection & Column Alignment
    const headerInfo = detectEffectiveHeaderRow(safeA, safeB, opts);
    const columns = alignTableColumns(
      headerInfo.headA,
      headerInfo.headB,
      headerInfo.maxColsA,
      headerInfo.maxColsB,
      headerInfo.hasEffectiveHeader,
      opts.alignColsByName !== false
    );
    const startRow = headerInfo.startRow;

    function projectRows(srcRows, side) {
      const out = [];
      for (let r = startRow; r < srcRows.length; r++) {
        const src = srcRows[r] || [];
        const proj = new Array(columns.length);
        for (let c = 0; c < columns.length; c++) {
          const idx = side === 'A' ? columns[c].colA : columns[c].colB;
          proj[c] = idx != null && src[idx] != null ? String(src[idx]) : '';
        }
        out.push({ origRowNum: r + 1, cells: proj });
      }
      return out;
    }

    const dataA = projectRows(safeA, 'A');
    const dataB = projectRows(safeB, 'B');

    // Stage 2: Information-Theoretic Column Profiling
    const { colProfiles, primaryIdColKey, hasAutoSequenceCol } = profileColumns(
      columns,
      dataA,
      dataB,
      opts
    );

    const manualIgnored = toKeySet(opts.ignoredColKeys);
    const effectiveIgnoredCols = new Set(manualIgnored);
    for (let c = 0; c < columns.length; c++) {
      const col = columns[c];
      const prof = colProfiles[c];
      col.isAutoSequence = Boolean(prof.isAutoSequence);
      col.isIdentifierCol = Boolean(prof.isIdentifierCol);
      col.isPrimaryId = col.colKey === primaryIdColKey;
      if (opts.ignoreAutoSequence && col.isAutoSequence) {
        effectiveIgnoredCols.add(col.colKey);
      }
      col.isIgnored = effectiveIgnoredCols.has(col.colKey);
      col.hasIgnoredDiff = false;
    }

    const alignCtx = {
      columns,
      colProfiles,
      primaryIdColKey,
      manualIgnored,
      effectiveIgnoredCols,
      opts,
    };

    const cellsListA = dataA.map((d) => d.cells);
    const cellsListB = dataB.map((d) => d.cells);
    const contentRowKey = buildContentRowKeyBuilder(
      columns,
      colProfiles,
      effectiveIgnoredCols,
      opts
    );

    // Stage 3: 4-Tier Hierarchical Row Alignment
    let rowPairs = [];

    if (opts.keyColIndex === 'positional') {
      const maxLen = Math.max(dataA.length, dataB.length);
      for (let i = 0; i < maxLen; i++) {
        rowPairs.push({
          idxA: i < dataA.length ? i : null,
          idxB: i < dataB.length ? i : null,
        });
      }
    } else if (
      typeof opts.keyColIndex === 'number' &&
      opts.keyColIndex >= 0 &&
      opts.keyColIndex < columns.length
    ) {
      const kCol = opts.keyColIndex;
      const keyValsA = new Array(dataA.length);
      const keyValsB = new Array(dataB.length);
      const bucketsA = new Map();
      const bucketsB = new Map();

      for (let ia = 0; ia < dataA.length; ia++) {
        const kv = normalizeForCompare(dataA[ia].cells[kCol], opts).trim();
        keyValsA[ia] = kv;
        if (kv !== '') {
          if (!bucketsA.has(kv)) bucketsA.set(kv, []);
          bucketsA.get(kv).push(ia);
        }
      }
      for (let ib = 0; ib < dataB.length; ib++) {
        const kv = normalizeForCompare(dataB[ib].cells[kCol], opts).trim();
        keyValsB[ib] = kv;
        if (kv !== '') {
          if (!bucketsB.has(kv)) bucketsB.set(kv, []);
          bucketsB.get(kv).push(ib);
        }
      }

      // Align each shared key (using similarity/Myers within duplicate-key buckets — fixes Bug E!)
      const matchedB = new Set();
      const actionsAtA = new Map(); // idxA -> { anchorB: number|null, records: Array<{idxA, idxB}> }

      for (const [kv, listA] of bucketsA.entries()) {
        if (!bucketsB.has(kv)) continue;
        const listB = bucketsB.get(kv);
        for (let k = 0; k < listB.length; k++) matchedB.add(listB[k]);

        const bucketPairs = alignExplicitKeyBucket(
          cellsListA,
          listA,
          cellsListB,
          listB,
          contentRowKey,
          alignCtx
        );

        let pendingInserts = [];
        let lastAnchoredA = listA[0];
        for (let p = 0; p < bucketPairs.length; p++) {
          const bp = bucketPairs[p];
          if (bp.idxA != null) {
            lastAnchoredA = bp.idxA;
            const recs = pendingInserts.concat([bp]);
            pendingInserts = [];
            const firstB = recs.find((r) => r.idxB != null);
            actionsAtA.set(bp.idxA, {
              anchorB: firstB ? firstB.idxB : null,
              records: recs,
            });
          } else {
            pendingInserts.push(bp);
          }
        }
        if (pendingInserts.length > 0) {
          const entry = actionsAtA.get(lastAnchoredA);
          if (entry) {
            entry.records.push(...pendingInserts);
          } else {
            actionsAtA.set(lastAnchoredA, {
              anchorB: pendingInserts[0].idxB,
              records: pendingInserts,
            });
          }
        }
      }

      let curB = 0;
      let pendingA = [];
      function flushUnmatchedKeyGap(limitB) {
        const pendingB = [];
        while (curB < limitB) {
          if (!matchedB.has(curB)) pendingB.push(curB);
          curB++;
        }
        if (pendingA.length > 0 || pendingB.length > 0) {
          const gapPairs = alignExplicitKeyGap(
            cellsListA,
            pendingA,
            cellsListB,
            pendingB,
            keyValsA,
            keyValsB,
            alignCtx
          );
          for (let g = 0; g < gapPairs.length; g++) rowPairs.push(gapPairs[g]);
          pendingA = [];
        }
      }

      for (let idxA = 0; idxA < dataA.length; idxA++) {
        if (actionsAtA.has(idxA)) {
          const act = actionsAtA.get(idxA);
          if (act.anchorB != null) {
            flushUnmatchedKeyGap(act.anchorB);
          }
          for (let r = 0; r < act.records.length; r++) {
            const rec = act.records[r];
            rowPairs.push(rec);
            if (rec.idxB != null && curB <= rec.idxB) {
              curB = rec.idxB + 1;
            }
          }
        } else {
          pendingA.push(idxA);
        }
      }
      flushUnmatchedKeyGap(dataB.length);
    } else {
      // Smart Auto Alignment:
      // Tier 1 (Sequence-Agnostic Exact Content Myers) -> Tier 2 (Patience Unique-Anchor LIS) -> Tier 3 (Exact / Wide-Banded NW DP)
      const coarseOps = myersDiff(
        cellsListA.map((c, idx) => ({ idx, key: contentRowKey(c, idx, 'A') })),
        cellsListB.map((c, idx) => ({ idx, key: contentRowKey(c, idx, 'B') })),
        (item) => item.key
      );

      let chunkA = [];
      let chunkB = [];
      function flushChunk() {
        if (chunkA.length === 0 && chunkB.length === 0) return;
        const aligned = splitChunkByUniqueAnchors(
          cellsListA,
          chunkA,
          cellsListB,
          chunkB,
          alignCtx,
          0
        );
        for (let i = 0; i < aligned.length; i++) rowPairs.push(aligned[i]);
        chunkA = [];
        chunkB = [];
      }

      for (let i = 0; i < coarseOps.length; i++) {
        const op = coarseOps[i];
        if (op.op === 'equal') {
          flushChunk();
          rowPairs.push({ idxA: op.itemA.idx, idxB: op.itemB.idx });
        } else if (op.op === 'delete') {
          chunkA.push(op.itemA.idx);
        } else {
          chunkB.push(op.itemB.idx);
        }
      }
      flushChunk();
    }

    // Stage 4: Build cell-level diffs, ignored-column states & seqOnlyModCount statistics
    const colHasDiff = new Array(columns.length).fill(false);
    const colHasIgnoredDiff = new Array(columns.length).fill(false);
    columns.forEach((col, c) => {
      if (col.status !== 'both') {
        if (col.isIgnored) colHasIgnoredDiff[c] = true;
        else colHasDiff[c] = true;
      }
    });

    let modifiedRows = 0;
    let addedRows = 0;
    let removedRows = 0;
    let unchangedRows = 0;
    let modifiedCells = 0;
    let seqOnlyModCount = 0;

    const alignedRows = rowPairs.map((pair, pairIndex) => {
      const rA = pair.idxA != null ? dataA[pair.idxA] : null;
      const rB = pair.idxB != null ? dataB[pair.idxB] : null;

      if (rA && !rB) {
        removedRows++;
        rA.cells.forEach((val, c) => {
          if (val !== '') {
            if (columns[c].isIgnored) colHasIgnoredDiff[c] = true;
            else colHasDiff[c] = true;
          }
        });
        return {
          pairIndex,
          status: 'removed',
          rowNumA: rA.origRowNum,
          rowNumB: null,
          cells: columns.map((_, c) => ({
            status: 'removed',
            valA: rA.cells[c],
            valB: '',
            tokens: rA.cells[c] ? [{ op: 'delete', text: rA.cells[c] }] : [],
          })),
        };
      }

      if (!rA && rB) {
        addedRows++;
        rB.cells.forEach((val, c) => {
          if (val !== '') {
            if (columns[c].isIgnored) colHasIgnoredDiff[c] = true;
            else colHasDiff[c] = true;
          }
        });
        return {
          pairIndex,
          status: 'added',
          rowNumA: null,
          rowNumB: rB.origRowNum,
          cells: columns.map((_, c) => ({
            status: 'added',
            valA: '',
            valB: rB.cells[c],
            tokens: rB.cells[c] ? [{ op: 'insert', text: rB.cells[c] }] : [],
          })),
        };
      }

      // Paired row (rA && rB)
      let rowChanged = false;
      let hasNonSeqNonManualDiff = false;
      let hasAutoSeqDiff = false;

      const cellItems = columns.map((col, c) => {
        const va = rA.cells[c];
        const vb = rB.cells[c];
        const isManualIgn = manualIgnored.has(col.colKey);
        const isEffIgn = col.isIgnored;

        let isCellDiff = false;
        if (col.status === 'left-only') {
          isCellDiff = va !== '';
        } else if (col.status === 'right-only') {
          isCellDiff = vb !== '';
        } else {
          isCellDiff = normalizeForCompare(va, opts) !== normalizeForCompare(vb, opts);
        }

        if (!isCellDiff) {
          return {
            status: 'equal',
            valA: va,
            valB: vb,
            tokens: null,
          };
        }

        // Track sequence-only modifications independently of opts.ignoreAutoSequence
        if (!isManualIgn) {
          if (col.isAutoSequence) {
            hasAutoSeqDiff = true;
          } else {
            hasNonSeqNonManualDiff = true;
          }
        }

        if (isEffIgn) {
          colHasIgnoredDiff[c] = true;
          return {
            status: 'equal',
            isIgnoredDiff: true,
            valA: va,
            valB: vb,
            tokens: diffInlineTokens(va, vb, opts),
          };
        }

        rowChanged = true;
        colHasDiff[c] = true;

        if (col.status === 'left-only') {
          return {
            status: 'removed',
            valA: va,
            valB: '',
            tokens: va ? [{ op: 'delete', text: va }] : [],
          };
        }
        if (col.status === 'right-only') {
          return {
            status: 'added',
            valA: '',
            valB: vb,
            tokens: vb ? [{ op: 'insert', text: vb }] : [],
          };
        }

        modifiedCells++;
        return {
          status: 'modified',
          valA: va,
          valB: vb,
          tokens: diffInlineTokens(va, vb, opts),
        };
      });

      if (!hasNonSeqNonManualDiff && hasAutoSeqDiff) {
        seqOnlyModCount++;
      }

      if (rowChanged) {
        modifiedRows++;
      } else {
        unchangedRows++;
      }

      return {
        pairIndex,
        status: rowChanged ? 'modified' : 'equal',
        rowNumA: rA.origRowNum,
        rowNumB: rB.origRowNum,
        cells: cellItems,
      };
    });

    columns.forEach((col, c) => {
      col.hasDiff = colHasDiff[c];
      col.hasIgnoredDiff = colHasIgnoredDiff[c];
    });

    return {
      mode: 'table',
      columns,
      rows: alignedRows,
      hasAutoSequenceCol,
      seqOnlyModCount,
      detectedHeaderRowNum: headerInfo.detectedHeaderRowNum,
      primaryIdColKey,
      stats: {
        totalRows: alignedRows.length,
        modifiedRows,
        addedRows,
        removedRows,
        unchangedRows,
        equalRows: unchangedRows,
        modifiedCells,
        totalDiffRows: modifiedRows + addedRows + removedRows,
      },
    };
  }

  /**
   * Align and compare structured Document blocks (Word .docx / Markdown blocks).
   */
  function diffDocuments(blocksA, blocksB, options) {
    const opts = Object.assign({ ignoreWhitespace: false, ignoreCase: false }, options || {});
    const listA = blocksA || [];
    const listB = blocksB || [];

    function blockKey(blk) {
      if (blk.type === 'table') {
        const flat = blk.rows
          .map((r) => r.map((c) => normalizeForCompare(c, opts)).join('\u001F'))
          .join('\u001E');
        return `TBL:${flat}`;
      }
      return `${blk.type}:${blk.level || 0}:${normalizeForCompare(blk.text, opts)}`;
    }

    function blockSimilarity(a, b) {
      if (a.type === 'table' && b.type === 'table') {
        const textA = a.rows.map((r) => r.join(' ')).join('\n');
        const textB = b.rows.map((r) => r.join(' ')).join('\n');
        return 0.25 + 0.75 * textSimilarity(textA, textB);
      }
      if ((a.type === 'table') !== (b.type === 'table')) return 0;
      const typeBonus = a.type === b.type ? 0.1 : 0;
      return Math.min(1, typeBonus + 0.9 * textSimilarity(a.text, b.text));
    }

    const coarseOps = myersDiff(
      listA.map((b, idx) => ({ idx, key: blockKey(b) })),
      listB.map((b, idx) => ({ idx, key: blockKey(b) })),
      (it) => it.key
    );

    const pairs = [];
    let chunkA = [];
    let chunkB = [];

    function flushBlockChunk() {
      if (chunkA.length === 0 && chunkB.length === 0) return;
      const n = chunkA.length;
      const m = chunkB.length;
      if (n === 0) {
        chunkB.forEach((ib) => pairs.push({ idxA: null, idxB: ib }));
      } else if (m === 0) {
        chunkA.forEach((ia) => pairs.push({ idxA: ia, idxB: null }));
      } else if (n === 1 && m === 1 && listA[chunkA[0]].type === listB[chunkB[0]].type) {
        pairs.push({ idxA: chunkA[0], idxB: chunkB[0] });
      } else {
        const THRESH = 0.28;
        const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
        const mv = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
        for (let i = 1; i <= n; i++) mv[i][0] = 2;
        for (let j = 1; j <= m; j++) mv[0][j] = 3;
        for (let i = 1; i <= n; i++) {
          for (let j = 1; j <= m; j++) {
            const sim = blockSimilarity(listA[chunkA[i - 1]], listB[chunkB[j - 1]]);
            let best = dp[i - 1][j];
            let dir = 2;
            if (dp[i][j - 1] > best) {
              best = dp[i][j - 1];
              dir = 3;
            }
            if (sim >= THRESH) {
              const sc = dp[i - 1][j - 1] + (sim - THRESH + 0.05);
              if (sc >= best) {
                best = sc;
                dir = 1;
              }
            }
            dp[i][j] = best;
            mv[i][j] = dir;
          }
        }
        const sub = [];
        let i = n;
        let j = m;
        while (i > 0 || j > 0) {
          const d = mv[i][j];
          if (i > 0 && j > 0 && d === 1) {
            sub.push({ idxA: chunkA[i - 1], idxB: chunkB[j - 1] });
            i--;
            j--;
          } else if (i > 0 && (j === 0 || d === 2)) {
            sub.push({ idxA: chunkA[i - 1], idxB: null });
            i--;
          } else {
            sub.push({ idxA: null, idxB: chunkB[j - 1] });
            j--;
          }
        }
        sub.reverse();
        pairs.push(...sub);
      }
      chunkA = [];
      chunkB = [];
    }

    for (const op of coarseOps) {
      if (op.op === 'equal') {
        flushBlockChunk();
        pairs.push({ idxA: op.itemA.idx, idxB: op.itemB.idx });
      } else if (op.op === 'delete') {
        chunkA.push(op.itemA.idx);
      } else {
        chunkB.push(op.itemB.idx);
      }
    }
    flushBlockChunk();

    let modifiedBlocks = 0;
    let addedBlocks = 0;
    let removedBlocks = 0;
    let unchangedBlocks = 0;
    const outline = [];

    const items = pairs.map((p, index) => {
      const bA = p.idxA != null ? listA[p.idxA] : null;
      const bB = p.idxB != null ? listB[p.idxB] : null;

      if (bA && !bB) {
        removedBlocks++;
        if (bA.type === 'heading') {
          outline.push({ index, level: bA.level || 1, title: bA.text, status: 'removed' });
        }
        return {
          index,
          status: 'removed',
          numA: p.idxA + 1,
          numB: null,
          blockType: bA.type,
          level: bA.level || 0,
          lang: bA.lang || '',
          textA: bA.text || '',
          textB: '',
          tokens: bA.type !== 'table' ? [{ op: 'delete', text: bA.text || '' }] : null,
          tableDiff: bA.type === 'table' ? diffTables(bA.rows, [], opts) : null,
        };
      }

      if (!bA && bB) {
        addedBlocks++;
        if (bB.type === 'heading') {
          outline.push({ index, level: bB.level || 1, title: bB.text, status: 'added' });
        }
        return {
          index,
          status: 'added',
          numA: null,
          numB: p.idxB + 1,
          blockType: bB.type,
          level: bB.level || 0,
          lang: bB.lang || '',
          textA: '',
          textB: bB.text || '',
          tokens: bB.type !== 'table' ? [{ op: 'insert', text: bB.text || '' }] : null,
          tableDiff: bB.type === 'table' ? diffTables([], bB.rows, opts) : null,
        };
      }

      // Paired blocks
      if (bA.type === 'table' && bB.type === 'table') {
        const tblDiff = diffTables(bA.rows, bB.rows, opts);
        const changed = tblDiff.stats.totalDiffRows > 0;
        if (changed) modifiedBlocks++;
        else unchangedBlocks++;
        return {
          index,
          status: changed ? 'modified' : 'equal',
          numA: p.idxA + 1,
          numB: p.idxB + 1,
          blockType: 'table',
          tableDiff: tblDiff,
        };
      }

      const sameText = normalizeForCompare(bA.text, opts) === normalizeForCompare(bB.text, opts);
      const status = sameText ? 'equal' : 'modified';
      if (sameText) unchangedBlocks++;
      else modifiedBlocks++;

      if (bB.type === 'heading' || bA.type === 'heading') {
        outline.push({
          index,
          level: bB.level || bA.level || 1,
          title: bB.text || bA.text,
          status,
        });
      }

      return {
        index,
        status,
        numA: p.idxA + 1,
        numB: p.idxB + 1,
        blockType: bB.type || bA.type,
        level: bB.level || bA.level || 0,
        lang: bB.lang || bA.lang || '',
        textA: bA.text || '',
        textB: bB.text || '',
        tokens: sameText ? null : diffInlineTokens(bA.text || '', bB.text || '', opts),
      };
    });

    return {
      mode: 'document',
      items,
      outline,
      stats: {
        totalBlocks: items.length,
        modifiedBlocks,
        addedBlocks,
        removedBlocks,
        unchangedBlocks,
        totalDiffRows: modifiedBlocks + addedBlocks + removedBlocks,
      },
    };
  }

  /**
   * Line-level diff for Plain Text / Markdown Source / Code / JSON with intra-line token highlighting.
   */
  function diffTextLines(textA, textB, options) {
    const opts = Object.assign({ ignoreWhitespace: false, ignoreCase: false }, options || {});
    const linesA = textA ? String(textA).split('\n') : [];
    const linesB = textB ? String(textB).split('\n') : [];

    const coarseOps = myersDiff(
      linesA.map((line, idx) => ({ idx, line, norm: normalizeForCompare(line, opts) })),
      linesB.map((line, idx) => ({ idx, line, norm: normalizeForCompare(line, opts) })),
      (it) => it.norm
    );

    const rows = [];
    let modifiedLines = 0;
    let addedLines = 0;
    let removedLines = 0;
    let unchangedLines = 0;
    const outline = [];

    let delBuf = [];
    let insBuf = [];

    function recordHeadingIfPresent(lineText, rowIndex, status) {
      const m = /^(#{1,6})\s+(.+?)\s*#*$/.exec(lineText || '');
      if (m) {
        outline.push({ index: rowIndex, level: m[1].length, title: m[2], status });
      }
    }

    function flushLineHunk() {
      if (delBuf.length === 0 && insBuf.length === 0) return;
      const n = delBuf.length;
      const m = insBuf.length;
      const common = Math.min(n, m);

      for (let k = 0; k < common; k++) {
        const a = delBuf[k];
        const b = insBuf[k];
        const sim = textSimilarity(a.line, b.line);
        if (sim >= 0.22 || (n === 1 && m === 1)) {
          modifiedLines++;
          const rowIndex = rows.length;
          rows.push({
            index: rowIndex,
            status: 'modified',
            lineA: a.idx + 1,
            lineB: b.idx + 1,
            textA: a.line,
            textB: b.line,
            tokens: diffInlineTokens(a.line, b.line, opts),
          });
          recordHeadingIfPresent(b.line || a.line, rowIndex, 'modified');
        } else {
          removedLines++;
          let rIdx = rows.length;
          rows.push({
            index: rIdx,
            status: 'removed',
            lineA: a.idx + 1,
            lineB: null,
            textA: a.line,
            textB: '',
            tokens: [{ op: 'delete', text: a.line }],
          });
          recordHeadingIfPresent(a.line, rIdx, 'removed');

          addedLines++;
          rIdx = rows.length;
          rows.push({
            index: rIdx,
            status: 'added',
            lineA: null,
            lineB: b.idx + 1,
            textA: '',
            textB: b.line,
            tokens: [{ op: 'insert', text: b.line }],
          });
          recordHeadingIfPresent(b.line, rIdx, 'added');
        }
      }

      for (let k = common; k < n; k++) {
        const a = delBuf[k];
        removedLines++;
        const rowIndex = rows.length;
        rows.push({
          index: rowIndex,
          status: 'removed',
          lineA: a.idx + 1,
          lineB: null,
          textA: a.line,
          textB: '',
          tokens: [{ op: 'delete', text: a.line }],
        });
        recordHeadingIfPresent(a.line, rowIndex, 'removed');
      }

      for (let k = common; k < m; k++) {
        const b = insBuf[k];
        addedLines++;
        const rowIndex = rows.length;
        rows.push({
          index: rowIndex,
          status: 'added',
          lineA: null,
          lineB: b.idx + 1,
          textA: '',
          textB: b.line,
          tokens: [{ op: 'insert', text: b.line }],
        });
        recordHeadingIfPresent(b.line, rowIndex, 'added');
      }

      delBuf = [];
      insBuf = [];
    }

    for (const op of coarseOps) {
      if (op.op === 'equal') {
        flushLineHunk();
        unchangedLines++;
        const rowIndex = rows.length;
        rows.push({
          index: rowIndex,
          status: 'equal',
          lineA: op.itemA.idx + 1,
          lineB: op.itemB.idx + 1,
          textA: op.itemA.line,
          textB: op.itemB.line,
          tokens: null,
        });
        recordHeadingIfPresent(op.itemB.line, rowIndex, 'equal');
      } else if (op.op === 'delete') {
        delBuf.push(op.itemA);
      } else {
        insBuf.push(op.itemB);
      }
    }
    flushLineHunk();

    return {
      mode: 'text',
      rows,
      outline,
      stats: {
        totalLines: rows.length,
        modifiedRows: modifiedLines,
        addedRows: addedLines,
        removedRows: removedLines,
        unchangedRows: unchangedLines,
        totalDiffRows: modifiedLines + addedLines + removedLines,
      },
    };
  }

  global.DiffEngine = {
    diffInlineTokens,
    diffTables,
    diffDocuments,
    diffTextLines,
    textSimilarity,
    rowSimilarity,
    detectEffectiveHeaderRow,
    profileColumns,
  };
})(window);
