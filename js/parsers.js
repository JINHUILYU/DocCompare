/**
 * Multi-format offline document parsers:
 * - Excel (.xlsx, .xlsm) & Delimited Tables (.csv, .tsv) -> Structured multi-sheet Table model
 * - Word (.docx) -> Structured Document model (headings, paragraphs, lists, embedded tables)
 * - Markdown (.md, .markdown) -> Dual Text + Structured Document/GFM-Table model
 * - JSON / Code / Plain Text (.json, .xml, .yaml, .yml, .txt, .log, .c, .h, .cpp, .py, .js, .ts, .html, .css, ...)
 */
(function (global) {
  'use strict';

  const {
    openZip,
    childrenByLocalName,
    firstChildByLocalName,
    getAttr,
    decodeTextBuffer,
  } = global.ZipXml;

  function normalizeNewlines(str) {
    if (str == null) return '';
    return String(str).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }

  function colLettersToIndex(letters) {
    let idx = 0;
    for (let i = 0; i < letters.length; i++) {
      const code = letters.charCodeAt(i);
      if (code >= 65 && code <= 90) {
        idx = idx * 26 + (code - 64);
      } else if (code >= 97 && code <= 122) {
        idx = idx * 26 + (code - 96);
      }
    }
    return idx - 1;
  }

  function indexToColLetters(index) {
    let n = index + 1;
    let s = '';
    while (n > 0) {
      const rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function parseCellRef(ref) {
    if (!ref) return null;
    const m = /^\$?([A-Za-z]+)\$?(\d+)$/.exec(String(ref).trim());
    if (!m) return null;
    return {
      col: colLettersToIndex(m[1]),
      row: parseInt(m[2], 10) - 1,
    };
  }

  function parseMergeRef(ref) {
    if (!ref) return null;
    const parts = String(ref).split(':');
    if (parts.length !== 2) return null;
    const a = parseCellRef(parts[0]);
    const b = parseCellRef(parts[1]);
    if (!a || !b) return null;
    return {
      r1: Math.min(a.row, b.row),
      c1: Math.min(a.col, b.col),
      r2: Math.max(a.row, b.row),
      c2: Math.max(a.col, b.col),
    };
  }

  /**
   * Extract text from an Excel <si> or <is> element while ignoring <rPh> phonetic furigana/pinyin nodes.
   */
  function extractExcelRichText(containerNode) {
    if (!containerNode) return '';
    const directT = firstChildByLocalName(containerNode, 't');
    if (directT && childrenByLocalName(containerNode, 'r').length === 0) {
      return normalizeNewlines(directT.textContent || '');
    }
    const runs = childrenByLocalName(containerNode, 'r');
    if (runs.length > 0) {
      let buf = '';
      for (const r of runs) {
        const t = firstChildByLocalName(r, 't');
        if (t) buf += t.textContent || '';
      }
      return normalizeNewlines(buf);
    }
    return directT ? normalizeNewlines(directT.textContent || '') : '';
  }

  // Built-in Excel date numFmtIds
  const BUILTIN_DATE_FMTS = new Set([
    14, 15, 16, 17, 18, 19, 20, 21, 22,
    27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
    45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58,
  ]);

  function isDateFormatCode(fmtCode) {
    if (!fmtCode) return false;
    // Strip quoted strings, color/condition brackets, and escaped chars
    const cleaned = fmtCode
      .replace(/"[^"]*"/g, '')
      .replace(/\[[^\]]*\]/g, '')
      .replace(/\\./g, '')
      .toLowerCase();
    if (/[0#?]/.test(cleaned)) return false;
    return /[ymdhs]/.test(cleaned);
  }

  function excelSerialToDateString(serial) {
    if (!Number.isFinite(serial) || serial < 0 || serial > 2958465) {
      return String(serial);
    }
    // Excel 1900 leap-year bug adjustment
    let days = Math.floor(serial);
    const frac = serial - days;
    if (days >= 60) days -= 1;
    // 1899-12-31 base when days >= 1
    const baseUtc = Date.UTC(1899, 11, 31);
    const totalSeconds = Math.round(frac * 86400);
    const dt = new Date(baseUtc + days * 86400000 + totalSeconds * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    const yyyy = dt.getUTCFullYear();
    const mm = pad(dt.getUTCMonth() + 1);
    const dd = pad(dt.getUTCDate());
    if (totalSeconds === 0) {
      return `${yyyy}-${mm}-${dd}`;
    }
    const hh = pad(dt.getUTCHours());
    const mi = pad(dt.getUTCMinutes());
    const ss = pad(dt.getUTCSeconds());
    if (days <= 0) {
      return `${hh}:${mi}:${ss}`;
    }
    return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
  }

  function formatCleanNumber(rawStr) {
    if (!rawStr) return '';
    const num = Number(rawStr);
    if (!Number.isFinite(num)) return rawStr;
    // Clean floating point artifacts like 1.2000000000000002 while keeping big ints intact
    if (Math.abs(num) < 1e15 && rawStr.includes('.')) {
      return String(parseFloat(num.toPrecision(15)));
    }
    return rawStr;
  }

  function trimEmptyEdges(rows) {
    let maxRow = -1;
    let maxCol = -1;
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      if (!row) continue;
      for (let c = 0; c < row.length; c++) {
        if (row[c] != null && String(row[c]).trim() !== '') {
          if (r > maxRow) maxRow = r;
          if (c > maxCol) maxCol = c;
        }
      }
    }
    if (maxRow < 0 || maxCol < 0) return [];
    const out = [];
    for (let r = 0; r <= maxRow; r++) {
      const src = rows[r] || [];
      const dst = new Array(maxCol + 1);
      for (let c = 0; c <= maxCol; c++) {
        dst[c] = src[c] != null ? String(src[c]) : '';
      }
      out.push(dst);
    }
    return out;
  }

  /**
   * Parse a single OOXML worksheet XML Document into { name, rows, merges }.
   * Preserves non-duplicated merged cell values while recording 0-based merge bounds,
   * and falls back to '=FORMULA' when <f> has formula text without a cached <v>.
   */
  function parseXlsxSheet(shDoc, sheetName, sharedStrings, xfIsDate) {
    const sheetData = firstChildByLocalName(shDoc.documentElement, 'sheetData');
    const rawRows = [];

    if (sheetData) {
      let nextRowIdx = 0;
      for (const rowEl of childrenByLocalName(sheetData, 'row')) {
        const rAttr = getAttr(rowEl, 'r');
        const rowIdx = rAttr ? Math.max(0, parseInt(rAttr, 10) - 1) : nextRowIdx;
        nextRowIdx = rowIdx + 1;
        if (!rawRows[rowIdx]) rawRows[rowIdx] = [];
        const rowArr = rawRows[rowIdx];

        let nextColIdx = 0;
        for (const cEl of childrenByLocalName(rowEl, 'c')) {
          const ref = parseCellRef(getAttr(cEl, 'r'));
          const colIdx = ref ? ref.col : nextColIdx;
          nextColIdx = colIdx + 1;

          const tAttr = getAttr(cEl, 't') || '';
          const sAttr = getAttr(cEl, 's');
          const styleIdx = sAttr != null ? parseInt(sAttr, 10) : -1;
          const vEl = firstChildByLocalName(cEl, 'v');
          const vText = vEl ? vEl.textContent || '' : '';

          let val = '';
          if (tAttr === 's') {
            if (vText !== '') {
              const sstIdx = parseInt(vText, 10);
              val = Number.isFinite(sstIdx) && sharedStrings[sstIdx] != null ? sharedStrings[sstIdx] : '';
            }
          } else if (tAttr === 'inlineStr') {
            const isEl = firstChildByLocalName(cEl, 'is');
            val = extractExcelRichText(isEl);
          } else if (tAttr === 'b') {
            if (vText !== '') {
              val = vText === '1' || vText.toLowerCase() === 'true' ? 'TRUE' : 'FALSE';
            }
          } else if (tAttr === 'str' || tAttr === 'e') {
            if (vText !== '') {
              val = normalizeNewlines(vText);
            }
          } else if (vText !== '') {
            if (styleIdx >= 0 && xfIsDate[styleIdx] && !Number.isNaN(Number(vText))) {
              val = excelSerialToDateString(Number(vText));
            } else {
              val = formatCleanNumber(vText);
            }
          }

          if (val === '' && vText === '') {
            const fEl = firstChildByLocalName(cEl, 'f');
            if (fEl) {
              const formulaText = normalizeNewlines(fEl.textContent || '').trim();
              if (formulaText !== '') {
                val = formulaText.startsWith('=') ? formulaText : '=' + formulaText;
              }
            }
          }

          rowArr[colIdx] = val;
        }
      }
    }

    const merges = [];
    const mergeCellsEl = firstChildByLocalName(shDoc.documentElement, 'mergeCells');
    if (mergeCellsEl) {
      for (const mcEl of childrenByLocalName(mergeCellsEl, 'mergeCell')) {
        const parsedMerge = parseMergeRef(getAttr(mcEl, 'ref'));
        if (parsedMerge) {
          merges.push(parsedMerge);
        }
      }
    }

    return {
      name: sheetName,
      rows: trimEmptyEdges(rawRows),
      merges,
    };
  }

  /**
   * Parse Excel (.xlsx / .xlsm) into { kind: 'table', fileName, sheets: [{ name, rows, merges }] }
   */
  async function parseXlsx(arrayBuffer, fileName) {
    const zip = await openZip(arrayBuffer);

    // 1. Shared strings
    const sharedStrings = [];
    if (zip.has('xl/sharedStrings.xml')) {
      const sstDoc = await zip.readXml('xl/sharedStrings.xml');
      if (sstDoc && sstDoc.documentElement) {
        const siList = childrenByLocalName(sstDoc.documentElement, 'si');
        for (const si of siList) {
          sharedStrings.push(extractExcelRichText(si));
        }
      }
    }

    // 2. Styles (to detect date cells)
    const xfIsDate = [];
    if (zip.has('xl/styles.xml')) {
      const stylesDoc = await zip.readXml('xl/styles.xml');
      if (stylesDoc && stylesDoc.documentElement) {
        const customFmts = new Map();
        const numFmtsEl = firstChildByLocalName(stylesDoc.documentElement, 'numFmts');
        if (numFmtsEl) {
          for (const nf of childrenByLocalName(numFmtsEl, 'numFmt')) {
            const id = parseInt(getAttr(nf, 'numFmtId') || '-1', 10);
            const code = getAttr(nf, 'formatCode') || '';
            if (id >= 0) customFmts.set(id, code);
          }
        }
        const cellXfsEl = firstChildByLocalName(stylesDoc.documentElement, 'cellXfs');
        if (cellXfsEl) {
          for (const xf of childrenByLocalName(cellXfsEl, 'xf')) {
            const fmtId = parseInt(getAttr(xf, 'numFmtId') || '0', 10);
            const isDate =
              BUILTIN_DATE_FMTS.has(fmtId) ||
              (customFmts.has(fmtId) && isDateFormatCode(customFmts.get(fmtId)));
            xfIsDate.push(isDate);
          }
        }
      }
    }

    // 3. Workbook & relationships
    const relMap = new Map();
    if (zip.has('xl/_rels/workbook.xml.rels')) {
      const relDoc = await zip.readXml('xl/_rels/workbook.xml.rels');
      if (relDoc && relDoc.documentElement) {
        for (const rel of childrenByLocalName(relDoc.documentElement, 'Relationship')) {
          const id = getAttr(rel, 'Id');
          let target = getAttr(rel, 'Target') || '';
          target = target.replace(/^\/+/, '');
          if (!target.startsWith('xl/')) {
            target = 'xl/' + target.replace(/^\.\//, '');
          }
          if (id) relMap.set(id, target);
        }
      }
    }

    const sheetEntries = [];
    if (zip.has('xl/workbook.xml')) {
      const wbDoc = await zip.readXml('xl/workbook.xml');
      const sheetsEl = wbDoc && firstChildByLocalName(wbDoc.documentElement, 'sheets');
      if (sheetsEl) {
        let idx = 1;
        for (const sh of childrenByLocalName(sheetsEl, 'sheet')) {
          const name = getAttr(sh, 'name') || `Sheet${idx}`;
          const rId = getAttr(sh, 'id');
          let path = (rId && relMap.get(rId)) || `xl/worksheets/sheet${idx}.xml`;
          if (!zip.has(path) && zip.has(`xl/worksheets/sheet${idx}.xml`)) {
            path = `xl/worksheets/sheet${idx}.xml`;
          }
          sheetEntries.push({ name, path });
          idx++;
        }
      }
    }

    if (sheetEntries.length === 0) {
      const fallbackPaths = zip
        .listPaths()
        .filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(p))
        .sort();
      fallbackPaths.forEach((p, i) => sheetEntries.push({ name: `Sheet${i + 1}`, path: p }));
    }

    const sheets = [];
    for (const entry of sheetEntries) {
      if (!zip.has(entry.path)) continue;
      const shDoc = await zip.readXml(entry.path);
      if (!shDoc || !shDoc.documentElement) continue;
      sheets.push(parseXlsxSheet(shDoc, entry.name, sharedStrings, xfIsDate));
    }

    return {
      kind: 'table',
      formatLabel: 'Excel 表格',
      fileName,
      sheets,
    };
  }

  /**
   * Auto-detect CSV delimiter and parse with RFC 4180 multiline quoted-field state machine.
   */
  function detectDelimiter(text) {
    const sample = text.slice(0, 8192);
    const candidates = [',', '\t', ';'];
    let best = ',';
    let bestScore = -1;
    for (const delim of candidates) {
      let inQuotes = false;
      let lineCounts = [];
      let count = 0;
      for (let i = 0; i < sample.length && lineCounts.length < 15; i++) {
        const ch = sample[i];
        if (ch === '"') {
          if (inQuotes && sample[i + 1] === '"') {
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (!inQuotes && ch === delim) {
          count++;
        } else if (!inQuotes && ch === '\n') {
          lineCounts.push(count);
          count = 0;
        }
      }
      if (count > 0) lineCounts.push(count);
      const nonZero = lineCounts.filter((c) => c > 0);
      if (nonZero.length === 0) continue;
      const first = nonZero[0];
      const consistent = nonZero.filter((c) => c === first).length;
      const score = consistent * 10 + first;
      if (score > bestScore) {
        bestScore = score;
        best = delim;
      }
    }
    return best;
  }

  function parseDelimitedText(rawText, fileName, forcedDelimiter) {
    const text = normalizeNewlines(rawText);
    const delim = forcedDelimiter || detectDelimiter(text);
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else {
        if (ch === '"' && field === '') {
          inQuotes = true;
        } else if (ch === delim) {
          row.push(field);
          field = '';
        } else if (ch === '\n') {
          row.push(field);
          rows.push(row);
          row = [];
          field = '';
        } else {
          field += ch;
        }
      }
    }
    if (field !== '' || row.length > 0) {
      row.push(field);
      rows.push(row);
    }

    const baseName = fileName.replace(/\.[^.]+$/, '') || 'Sheet1';
    return {
      kind: 'table',
      formatLabel: delim === '\t' ? 'TSV 表格' : 'CSV 表格',
      fileName,
      sheets: [
        {
          name: baseName,
          rows: trimEmptyEdges(rows),
        },
      ],
    };
  }

  /**
   * Parse Word (.docx) into structured blocks (headings, paragraphs, lists, embedded tables)
   * AND plain-text lines for cross-format comparisons (e.g. .docx vs .md).
   */
  async function parseDocx(arrayBuffer, fileName) {
    const zip = await openZip(arrayBuffer);
    if (!zip.has('word/document.xml')) {
      throw new Error('未找到 word/document.xml，不是有效的 .docx Word 文档');
    }

    // 1. Parse styles.xml to detect heading levels
    const styleHeadingLevel = new Map();
    if (zip.has('word/styles.xml')) {
      const stylesDoc = await zip.readXml('word/styles.xml');
      if (stylesDoc && stylesDoc.documentElement) {
        for (const st of childrenByLocalName(stylesDoc.documentElement, 'style')) {
          const styleId = getAttr(st, 'styleId') || '';
          const nameEl = firstChildByLocalName(st, 'name');
          const styleName = (nameEl && getAttr(nameEl, 'val')) || '';
          const pPr = firstChildByLocalName(st, 'pPr');
          const outlineEl = pPr && firstChildByLocalName(pPr, 'outlineLvl');
          const outlineVal = outlineEl ? parseInt(getAttr(outlineEl, 'val') || '9', 10) : 9;

          let lvl = null;
          const m = /^(?:heading\s*|标题\s*|titre\s*)([1-6])$/i.exec(styleName.trim()) ||
            /^(?:heading|标题)([1-6])$/i.exec(styleId.trim()) ||
            /^([1-6])$/.exec(styleId.trim());
          if (m) {
            lvl = parseInt(m[1], 10);
          } else if (outlineVal >= 0 && outlineVal <= 5) {
            lvl = outlineVal + 1;
          }
          if (lvl && styleId) {
            styleHeadingLevel.set(styleId, lvl);
          }
        }
      }
    }

    function extractParagraphContent(pEl) {
      let buf = '';
      function walk(node) {
        if (!node || !node.childNodes) return;
        for (let i = 0; i < node.childNodes.length; i++) {
          const ch = node.childNodes[i];
          if (ch.nodeType !== 1) continue;
          const ln = ch.localName;
          // Skip deleted revision runs and field instructions
          if (ln === 'del' || ln === 'instrText' || ln === 'pPr' || ln === 'rPr') continue;
          if (ln === 't') {
            buf += ch.textContent || '';
          } else if (ln === 'tab') {
            buf += '\t';
          } else if (ln === 'br' || ln === 'cr') {
            buf += '\n';
          } else {
            walk(ch);
          }
        }
      }
      walk(pEl);

      let headingLevel = null;
      let isList = false;
      let listLevel = 0;
      const pPr = firstChildByLocalName(pEl, 'pPr');
      if (pPr) {
        const pStyle = firstChildByLocalName(pPr, 'pStyle');
        const styleId = pStyle && getAttr(pStyle, 'val');
        if (styleId && styleHeadingLevel.has(styleId)) {
          headingLevel = styleHeadingLevel.get(styleId);
        }
        const outlineEl = firstChildByLocalName(pPr, 'outlineLvl');
        if (!headingLevel && outlineEl) {
          const ov = parseInt(getAttr(outlineEl, 'val') || '9', 10);
          if (ov >= 0 && ov <= 5) headingLevel = ov + 1;
        }
        const numPr = firstChildByLocalName(pPr, 'numPr');
        if (numPr) {
          isList = true;
          const ilvl = firstChildByLocalName(numPr, 'ilvl');
          listLevel = ilvl ? parseInt(getAttr(ilvl, 'val') || '0', 10) : 0;
        }
      }

      return {
        text: normalizeNewlines(buf),
        headingLevel,
        isList,
        listLevel,
      };
    }

    function extractTableGrid(tblEl) {
      const rows = [];
      for (const tr of childrenByLocalName(tblEl, 'tr')) {
        const rowCells = [];
        for (const tc of childrenByLocalName(tr, 'tc')) {
          const paras = [];
          for (const ch of tc.childNodes) {
            if (ch.nodeType !== 1) continue;
            if (ch.localName === 'p') {
              paras.push(extractParagraphContent(ch).text);
            } else if (ch.localName === 'tbl') {
              // Nested table fallback: flatten rows with tab
              const nested = extractTableGrid(ch);
              for (const nr of nested) paras.push(nr.join(' | '));
            }
          }
          // Trim trailing blank paragraphs inside cell while keeping intentional multiline breaks
          while (paras.length > 1 && paras[paras.length - 1].trim() === '') {
            paras.pop();
          }
          rowCells.push(paras.join('\n'));

          // Handle horizontal merged cells (<w:gridSpan w:val="N"/>)
          const tcPr = firstChildByLocalName(tc, 'tcPr');
          const gridSpan = tcPr && firstChildByLocalName(tcPr, 'gridSpan');
          const span = gridSpan ? parseInt(getAttr(gridSpan, 'val') || '1', 10) : 1;
          for (let s = 1; s < span; s++) {
            rowCells.push('');
          }
        }
        if (rowCells.length > 0) rows.push(rowCells);
      }
      return trimEmptyEdges(rows);
    }

    const docXml = await zip.readXml('word/document.xml');
    const body = docXml && firstChildByLocalName(docXml.documentElement, 'body');
    const blocks = [];
    const plainLines = [];
    let tableCounter = 0;

    function processContainer(container) {
      if (!container) return;
      for (let i = 0; i < container.childNodes.length; i++) {
        const el = container.childNodes[i];
        if (el.nodeType !== 1) continue;
        const ln = el.localName;
        if (ln === 'p') {
          const info = extractParagraphContent(el);
          if (info.text.trim() === '') continue;
          if (info.headingLevel) {
            blocks.push({
              type: 'heading',
              level: info.headingLevel,
              text: info.text,
            });
            plainLines.push(`${'#'.repeat(info.headingLevel)} ${info.text}`);
          } else if (info.isList) {
            blocks.push({
              type: 'list',
              level: info.listLevel,
              text: info.text,
            });
            plainLines.push(`${'  '.repeat(info.listLevel)}• ${info.text}`);
          } else {
            blocks.push({
              type: 'paragraph',
              text: info.text,
            });
            plainLines.push(info.text);
          }
        } else if (ln === 'tbl') {
          const rows = extractTableGrid(el);
          if (rows.length > 0) {
            tableCounter++;
            blocks.push({
              type: 'table',
              tableIndex: tableCounter,
              rows,
            });
            plainLines.push(`[表格 ${tableCounter}]`);
            for (const r of rows) {
              plainLines.push('| ' + r.map((c) => c.replace(/\n/g, ' ↵ ')).join(' | ') + ' |');
            }
          }
        } else if (ln === 'sdt') {
          // Structured Document Tag (TOC / Content Control)
          const sdtContent = firstChildByLocalName(el, 'sdtContent');
          processContainer(sdtContent);
        }
      }
    }

    processContainer(body);

    return {
      kind: 'document',
      formatLabel: 'Word 文档',
      fileName,
      blocks,
      text: plainLines.join('\n'),
    };
  }

  /**
   * Parse Markdown into both raw text AND structured blocks (headings, code blocks, GFM tables, lists, paragraphs)
   * so Markdown can be compared in either "源码视图" or "结构/预览视图" (and even compared against Word .docx!).
   */
  function parseMarkdownBlocks(rawText) {
    const text = normalizeNewlines(rawText);
    const lines = text.split('\n');
    const blocks = [];
    let i = 0;
    let tableCounter = 0;

    function isGfmTableDivider(line) {
      if (!line || !line.includes('|')) return false;
      const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
      const parts = trimmed.split('|');
      return parts.length >= 1 && parts.every((p) => /^\s*:?-{3,}:?\s*$/.test(p));
    }

    function splitGfmRow(line) {
      let s = line.trim();
      if (s.startsWith('|')) s = s.slice(1);
      if (s.endsWith('|')) s = s.slice(0, -1);
      const cells = [];
      let cur = '';
      for (let k = 0; k < s.length; k++) {
        if (s[k] === '\\' && s[k + 1] === '|') {
          cur += '|';
          k++;
        } else if (s[k] === '|') {
          cells.push(cur.trim().replace(/<br\s*\/?>/gi, '\n'));
          cur = '';
        } else {
          cur += s[k];
        }
      }
      cells.push(cur.trim().replace(/<br\s*\/?>/gi, '\n'));
      return cells;
    }

    while (i < lines.length) {
      const line = lines[i];
      if (line.trim() === '') {
        i++;
        continue;
      }

      // Fenced code block
      const fenceMatch = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(line);
      if (fenceMatch) {
        const fence = fenceMatch[2];
        const lang = fenceMatch[3].trim();
        const codeLines = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(fence)) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        blocks.push({
          type: 'code',
          lang,
          text: codeLines.join('\n'),
        });
        continue;
      }

      // ATX Heading
      const hMatch = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
      if (hMatch) {
        blocks.push({
          type: 'heading',
          level: hMatch[1].length,
          text: hMatch[2],
        });
        i++;
        continue;
      }

      // GFM Table
      if (line.includes('|') && i + 1 < lines.length && isGfmTableDivider(lines[i + 1])) {
        const tblRows = [splitGfmRow(line)];
        i += 2; // skip header & divider
        while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
          tblRows.push(splitGfmRow(lines[i]));
          i++;
        }
        tableCounter++;
        blocks.push({
          type: 'table',
          tableIndex: tableCounter,
          rows: trimEmptyEdges(tblRows),
        });
        continue;
      }

      // List item
      const listMatch = /^(\s*)([-*+]|\d+\.)\s+(.+)$/.exec(line);
      if (listMatch) {
        const indent = Math.floor(listMatch[1].replace(/\t/g, '  ').length / 2);
        blocks.push({
          type: 'list',
          level: indent,
          text: listMatch[3],
        });
        i++;
        continue;
      }

      // Blockquote or Paragraph (merge consecutive plain lines)
      const paraLines = [line];
      i++;
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !/^(#{1,6})\s+/.test(lines[i]) &&
        !/^(\s*)(`{3,}|~{3,})/.test(lines[i]) &&
        !/^(\s*)([-*+]|\d+\.)\s+/.test(lines[i]) &&
        !(lines[i].includes('|') && i + 1 < lines.length && isGfmTableDivider(lines[i + 1]))
      ) {
        paraLines.push(lines[i]);
        i++;
      }
      blocks.push({
        type: 'paragraph',
        text: paraLines.join('\n'),
      });
    }

    return blocks;
  }

  /**
   * Unified entry point: parse a File or { name, arrayBuffer } into normalized document model.
   */
  async function parseFileInput(fileOrObj) {
    const fileName = fileOrObj.name || '未命名文件';
    const arrayBuffer =
      fileOrObj.arrayBuffer instanceof Function
        ? await fileOrObj.arrayBuffer()
        : fileOrObj.buffer || fileOrObj.arrayBuffer;

    const extMatch = /\.([^.]+)$/.exec(fileName.toLowerCase());
    const ext = extMatch ? extMatch[1] : '';

    if (ext === 'xlsx' || ext === 'xlsm') {
      return await parseXlsx(arrayBuffer, fileName);
    }
    if (ext === 'csv') {
      const text = decodeTextBuffer(arrayBuffer);
      return parseDelimitedText(text, fileName, null);
    }
    if (ext === 'tsv') {
      const text = decodeTextBuffer(arrayBuffer);
      return parseDelimitedText(text, fileName, '\t');
    }
    if (ext === 'docx') {
      return await parseDocx(arrayBuffer, fileName);
    }
    if (ext === 'xls' || ext === 'doc') {
      throw new Error(
        `检测到旧版二进制 Office 格式 (.${ext})。若使用离线页面直接拖拽，请先另存为 .${ext}x；或通过项目自带的 ./docdiff 命令行启动本地 Python 解析服务直接打开。`
      );
    }

    // Markdown, JSON, XML, Code, or Plain Text
    const rawText = normalizeNewlines(decodeTextBuffer(arrayBuffer));
    if (ext === 'md' || ext === 'markdown') {
      return {
        kind: 'markdown',
        formatLabel: 'Markdown 文档',
        fileName,
        text: rawText,
        blocks: parseMarkdownBlocks(rawText),
      };
    }

    let prettyJson = null;
    if (ext === 'json') {
      try {
        prettyJson = JSON.stringify(JSON.parse(rawText), null, 2);
      } catch (_) {
        prettyJson = null;
      }
    }

    const labelMap = {
      json: 'JSON 文件',
      xml: 'XML 文件',
      html: 'HTML 文件',
      htm: 'HTML 文件',
      yaml: 'YAML 文件',
      yml: 'YAML 文件',
      py: 'Python 代码',
      js: 'JavaScript 代码',
      ts: 'TypeScript 代码',
      c: 'C 源码',
      h: 'C/C++ 头文件',
      cpp: 'C++ 源码',
      java: 'Java 代码',
      sql: 'SQL 脚本',
      txt: '纯文本',
      log: '日志文件',
    };

    return {
      kind: 'text',
      formatLabel: labelMap[ext] || (ext ? `${ext.toUpperCase()} 文本` : '文本文件'),
      fileName,
      ext,
      text: rawText,
      prettyJson,
    };
  }

  global.DocParsers = {
    parseFileInput,
    parseXlsxSheet,
    parseDelimitedText,
    parseMarkdownBlocks,
    indexToColLetters,
    parseMergeRef,
    normalizeNewlines,
  };
})(window);
