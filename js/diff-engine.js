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

  const IDENT_ANCHOR_RE = /[A-Za-z_][A-Za-z0-9_]{4,}/g;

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

  function rowSimilarity(cellsA, cellsB) {
    const len = Math.max(cellsA.length, cellsB.length);
    if (len === 0) return 1;
    let nonEmptyCols = 0;
    let weightedSum = 0;
    let totalWeight = 0;
    let maxPrimarySim = 0;

    for (let c = 0; c < len; c++) {
      const va = (cellsA[c] || '').trim();
      const vb = (cellsB[c] || '').trim();
      if (!va && !vb) continue;
      nonEmptyCols++;

      // If one side was blank (e.g. newly filled attribute columns like N/A, 评审, 否),
      // apply only a light penalty weight so it does not drown out the main content column!
      if (!va || !vb) {
        totalWeight += 0.22;
        continue;
      }

      const maxLen = Math.max(va.length, vb.length);
      const weight = 1 + Math.min(10, Math.sqrt(maxLen) * 0.55);
      let sim = va === vb ? 1 : textSimilarity(va, vb);
      if (sim < 0.85 && maxLen >= 12) {
        const idBonus = identifierOverlapBonus(va, vb);
        if (idBonus > 0) {
          sim = Math.min(1, sim * 0.65 + idBonus * 0.45);
        }
      }
      if (maxLen >= 10 && sim > maxPrimarySim) {
        maxPrimarySim = sim;
      }
      weightedSum += sim * weight;
      totalWeight += weight;
    }
    if (nonEmptyCols === 0) return 1;
    const avg = totalWeight > 0 ? weightedSum / totalWeight : 0;
    // Blend weighted average with best primary content column match
    return maxPrimarySim > avg ? avg * 0.55 + maxPrimarySim * 0.45 : avg;
  }

  /**
   * Align two small chunks of unequal rows using Needleman-Wunsch similarity DP.
   * Returns pairs of { idxA: number|null, idxB: number|null }
   */
  function alignRowChunkBySimilarity(rowsA, indicesA, rowsB, indicesB) {
    const n = indicesA.length;
    const m = indicesB.length;
    if (n === 0) return indicesB.map((ib) => ({ idxA: null, idxB: ib }));
    if (m === 0) return indicesA.map((ia) => ({ idxA: ia, idxB: null }));

    // 1-to-1 single row replacement between exact anchors: pair as modified unless one side is empty
    if (n === 1 && m === 1) {
      const sim = rowSimilarity(rowsA[indicesA[0]], rowsB[indicesB[0]]);
      if (sim >= 0.14) {
        return [{ idxA: indicesA[0], idxB: indicesB[0] }];
      }
    }

    // If chunk is huge (> 160x160), pair greedily by sliding window to keep UI instant
    if (n * m > 25600) {
      const out = [];
      let i = 0;
      let j = 0;
      while (i < n && j < m) {
        const simCur = rowSimilarity(rowsA[indicesA[i]], rowsB[indicesB[j]]);
        const simSkipB = j + 1 < m ? rowSimilarity(rowsA[indicesA[i]], rowsB[indicesB[j + 1]]) : -1;
        const simSkipA = i + 1 < n ? rowSimilarity(rowsA[indicesA[i + 1]], rowsB[indicesB[j]]) : -1;
        if (simCur >= 0.32 && simCur >= simSkipA && simCur >= simSkipB) {
          out.push({ idxA: indicesA[i++], idxB: indicesB[j++] });
        } else if (simSkipB > simSkipA && simSkipB >= 0.38) {
          out.push({ idxA: null, idxB: indicesB[j++] });
        } else if (simSkipA >= 0.38) {
          out.push({ idxA: indicesA[i++], idxB: null });
        } else if (simCur >= 0.25) {
          out.push({ idxA: indicesA[i++], idxB: indicesB[j++] });
        } else {
          out.push({ idxA: indicesA[i++], idxB: null });
          out.push({ idxA: null, idxB: indicesB[j++] });
        }
      }
      while (i < n) out.push({ idxA: indicesA[i++], idxB: null });
      while (j < m) out.push({ idxA: null, idxB: indicesB[j++] });
      return out;
    }

    const PAIR_THRESHOLD = 0.30;
    const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
    const move = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1)); // 1: diag, 2: up (del A), 3: left (ins B)

    for (let i = 1; i <= n; i++) move[i][0] = 2;
    for (let j = 1; j <= m; j++) move[0][j] = 3;

    for (let i = 1; i <= n; i++) {
      const rA = rowsA[indicesA[i - 1]];
      for (let j = 1; j <= m; j++) {
        const rB = rowsB[indicesB[j - 1]];
        const sim = rowSimilarity(rA, rB);
        let best = dp[i - 1][j];
        let dir = 2;
        if (dp[i][j - 1] > best) {
          best = dp[i][j - 1];
          dir = 3;
        }
        if (sim >= PAIR_THRESHOLD) {
          const diagScore = dp[i - 1][j - 1] + (sim - PAIR_THRESHOLD + 0.05);
          if (diagScore >= best) {
            best = diagScore;
            dir = 1;
          }
        }
        dp[i][j] = best;
        move[i][j] = dir;
      }
    }

    const pairs = [];
    let i = n;
    let j = m;
    while (i > 0 || j > 0) {
      const d = move[i][j];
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
   * Align columns between left header and right header.
   * Returns [{ title, colA: number|null, colB: number|null, status: 'both'|'left-only'|'right-only' }]
   */
  function alignTableColumns(rowsA, rowsB, opts) {
    const maxColsA = rowsA.reduce((m, r) => Math.max(m, r.length), 0);
    const maxColsB = rowsB.reduce((m, r) => Math.max(m, r.length), 0);
    const maxCols = Math.max(maxColsA, maxColsB);

    const hasHeader = opts && opts.hasHeader !== false && (rowsA.length > 0 || rowsB.length > 0);
    const alignByName = hasHeader && (!opts || opts.alignColsByName !== false);

    const headA = hasHeader && rowsA[0] ? rowsA[0] : [];
    const headB = hasHeader && rowsB[0] ? rowsB[0] : [];

    if (alignByName && headA.length > 0 && headB.length > 0) {
      const normA = [];
      for (let c = 0; c < maxColsA; c++) {
        normA.push((headA[c] || '').trim());
      }
      const normB = [];
      for (let c = 0; c < maxColsB; c++) {
        normB.push((headB[c] || '').trim());
      }
      // Check if there is meaningful header name overlap
      const nonEmptyNamedOverlap = normA.filter((h) => h !== '' && normB.includes(h)).length;
      if (nonEmptyNamedOverlap >= Math.min(normA.filter(Boolean).length, normB.filter(Boolean).length) * 0.5 && nonEmptyNamedOverlap > 0) {
        const colOps = myersDiff(
          Array.from({ length: maxColsA }, (_, i) => i),
          Array.from({ length: maxColsB }, (_, i) => i),
          (idx) => {
            // Note: myersDiff calls keyFn on both arrays, so pass objects instead!
            return String(idx);
          }
        );
        // Let's pass typed header items so keyFn gets exact normalized column name
        const itemsA = Array.from({ length: maxColsA }, (_, i) => ({
          idx: i,
          name: normA[i] || `__COL_${i}`,
          raw: headA[i] || global.DocParsers.indexToColLetters(i),
        }));
        const itemsB = Array.from({ length: maxColsB }, (_, i) => ({
          idx: i,
          name: normB[i] || `__COL_${i}`,
          raw: headB[i] || global.DocParsers.indexToColLetters(i),
        }));
        const ops = myersDiff(itemsA, itemsB, (it) => it.name.toLowerCase());
        return ops.map((o, k) => {
          if (o.op === 'equal') {
            return {
              colKey: k,
              title: o.itemB.raw || o.itemA.raw || global.DocParsers.indexToColLetters(k),
              letter: global.DocParsers.indexToColLetters(k),
              colA: o.itemA.idx,
              colB: o.itemB.idx,
              status: 'both',
            };
          }
          if (o.op === 'delete') {
            return {
              colKey: k,
              title: o.itemA.raw || global.DocParsers.indexToColLetters(o.itemA.idx),
              letter: global.DocParsers.indexToColLetters(k),
              colA: o.itemA.idx,
              colB: null,
              status: 'left-only',
            };
          }
          return {
            colKey: k,
            title: o.itemB.raw || global.DocParsers.indexToColLetters(o.itemB.idx),
            letter: global.DocParsers.indexToColLetters(k),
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
      const letter = global.DocParsers.indexToColLetters(c);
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

  /**
   * Full smart diff of two 2D table sheets (rowsA, rowsB).
   */
  function diffTables(rowsA, rowsB, options) {
    const opts = Object.assign(
      {
        hasHeader: true,
        alignColsByName: true,
        keyColIndex: 'auto', // 'auto' | 'positional' | number (aligned column index)
        ignoreWhitespace: false,
        ignoreCase: false,
      },
      options || {}
    );

    const safeA = rowsA || [];
    const safeB = rowsB || [];
    const columns = alignTableColumns(safeA, safeB, opts);
    const startRow = opts.hasHeader && (safeA.length > 0 || safeB.length > 0) ? 1 : 0;

    // Project data rows onto aligned column space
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

    let rowPairs = [];

    if (opts.keyColIndex === 'positional') {
      const maxLen = Math.max(dataA.length, dataB.length);
      for (let i = 0; i < maxLen; i++) {
        rowPairs.push({
          idxA: i < dataA.length ? i : null,
          idxB: i < dataB.length ? i : null,
        });
      }
    } else if (typeof opts.keyColIndex === 'number' && opts.keyColIndex >= 0 && opts.keyColIndex < columns.length) {
      // Key-column anchored alignment (handles duplicate or blank keys gracefully)
      const kCol = opts.keyColIndex;
      const bucketsB = new Map();
      const nonKeyB = [];
      dataB.forEach((row, idxB) => {
        const keyVal = normalizeForCompare(row.cells[kCol], opts).trim();
        if (keyVal !== '') {
          if (!bucketsB.has(keyVal)) bucketsB.set(keyVal, []);
          bucketsB.get(keyVal).push(idxB);
        } else {
          nonKeyB.push(idxB);
        }
      });

      // Use Myers over non-empty unique keys as order anchors, and match remaining keys
      const matchedB = new Set();
      const pairedA = new Map();
      dataA.forEach((row, idxA) => {
        const keyVal = normalizeForCompare(row.cells[kCol], opts).trim();
        if (keyVal !== '' && bucketsB.has(keyVal)) {
          const list = bucketsB.get(keyVal);
          if (list.length > 0) {
            const idxB = list.shift();
            pairedA.set(idxA, idxB);
            matchedB.add(idxB);
          }
        }
      });

      // Interleave unmatched rows around matched key anchors in natural order
      let curB = 0;
      let pendingA = [];
      function flushUnmatched(limitB) {
        const pendingB = [];
        while (curB < limitB) {
          if (!matchedB.has(curB)) pendingB.push(curB);
          curB++;
        }
        if (pendingA.length > 0 || pendingB.length > 0) {
          const subPairs = alignRowChunkBySimilarity(
            dataA.map((d) => d.cells),
            pendingA,
            dataB.map((d) => d.cells),
            pendingB
          );
          rowPairs.push(...subPairs);
          pendingA = [];
        }
      }

      for (let idxA = 0; idxA < dataA.length; idxA++) {
        if (pairedA.has(idxA)) {
          const targetB = pairedA.get(idxA);
          flushUnmatched(targetB);
          if (curB === targetB) curB++;
          rowPairs.push({ idxA, idxB: targetB });
        } else {
          pendingA.push(idxA);
        }
      }
      flushUnmatched(dataB.length);
    } else {
      // Smart Auto Alignment: Exact fingerprint anchors via Myers -> Similarity DP inside hunks
      const cellsListA = dataA.map((d) => d.cells);
      const cellsListB = dataB.map((d) => d.cells);
      const rowKey = (cells) =>
        cells.map((v) => normalizeForCompare(v, opts)).join('\u001F');

      const coarseOps = myersDiff(
        cellsListA.map((c, idx) => ({ idx, key: rowKey(c) })),
        cellsListB.map((c, idx) => ({ idx, key: rowKey(c) })),
        (item) => item.key
      );

      let chunkA = [];
      let chunkB = [];
      function flushChunk() {
        if (chunkA.length === 0 && chunkB.length === 0) return;
        const aligned = alignRowChunkBySimilarity(cellsListA, chunkA, cellsListB, chunkB);
        rowPairs.push(...aligned);
        chunkA = [];
        chunkB = [];
      }

      for (const op of coarseOps) {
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

    // Build cell-level diffs & statistics
    const colHasDiff = new Array(columns.length).fill(false);
    columns.forEach((col, c) => {
      if (col.status !== 'both') colHasDiff[c] = true;
    });

    let modifiedRows = 0;
    let addedRows = 0;
    let removedRows = 0;
    let unchangedRows = 0;
    let modifiedCells = 0;

    const alignedRows = rowPairs.map((pair, pairIndex) => {
      const rA = pair.idxA != null ? dataA[pair.idxA] : null;
      const rB = pair.idxB != null ? dataB[pair.idxB] : null;

      if (rA && !rB) {
        removedRows++;
        rA.cells.forEach((val, c) => {
          if (val !== '') colHasDiff[c] = true;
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
          if (val !== '') colHasDiff[c] = true;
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

      // Both rows present -> compare cell by cell
      let rowChanged = false;
      const cellItems = columns.map((col, c) => {
        const va = rA.cells[c];
        const vb = rB.cells[c];
        if (col.status === 'left-only') {
          if (va !== '') rowChanged = true;
          return {
            status: va !== '' ? 'removed' : 'equal',
            valA: va,
            valB: '',
            tokens: va ? [{ op: 'delete', text: va }] : [],
          };
        }
        if (col.status === 'right-only') {
          if (vb !== '') rowChanged = true;
          return {
            status: vb !== '' ? 'added' : 'equal',
            valA: '',
            valB: vb,
            tokens: vb ? [{ op: 'insert', text: vb }] : [],
          };
        }

        const same = normalizeForCompare(va, opts) === normalizeForCompare(vb, opts);
        if (same) {
          return {
            status: 'equal',
            valA: va,
            valB: vb,
            tokens: null,
          };
        }
        rowChanged = true;
        colHasDiff[c] = true;
        modifiedCells++;
        return {
          status: 'modified',
          valA: va,
          valB: vb,
          tokens: diffInlineTokens(va, vb, opts),
        };
      });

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
    });

    return {
      mode: 'table',
      columns,
      rows: alignedRows,
      stats: {
        totalRows: alignedRows.length,
        modifiedRows,
        addedRows,
        removedRows,
        unchangedRows,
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
  };
})(window);
