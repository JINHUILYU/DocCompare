/**
 * Pure native browser/Node ZIP & XML reader using DataView + DecompressionStream('deflate-raw').
 * Zero external CDN dependencies — works 100% offline over file:// and http://.
 */
(function (global) {
  'use strict';

  const utf8Decoder = new TextDecoder('utf-8');

  async function inflateRaw(compressedBytes) {
    if (compressedBytes.byteLength === 0) return new Uint8Array(0);
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(compressedBytes);
    writer.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(buf);
  }

  /**
   * Opens a ZIP archive from an ArrayBuffer and indexes its Central Directory.
   */
  async function openZip(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const view = new DataView(arrayBuffer);
    const len = bytes.length;

    if (len < 22) {
      throw new Error('文件过小，不是有效的 ZIP/OOXML 文档');
    }

    // Locate End of Central Directory (EOCD) signature 0x06054b50
    const minSearch = Math.max(0, len - 65557);
    let eocdOffset = -1;
    for (let i = len - 22; i >= minSearch; i--) {
      if (
        bytes[i] === 0x50 &&
        bytes[i + 1] === 0x4b &&
        bytes[i + 2] === 0x05 &&
        bytes[i + 3] === 0x06
      ) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset === -1) {
      throw new Error('未找到 ZIP 目录结构（若为加密文档或旧版二进制 .xls/.doc，请使用本地 Python 模式打开或另存为 .xlsx/.docx）');
    }

    const totalEntries = view.getUint16(eocdOffset + 10, true);
    const cdSize = view.getUint32(eocdOffset + 12, true);
    const cdOffset = view.getUint32(eocdOffset + 16, true);

    const entries = new Map();
    let ptr = cdOffset;
    const cdEnd = Math.min(len, cdOffset + cdSize);

    for (let idx = 0; idx < totalEntries && ptr + 46 <= cdEnd; idx++) {
      const sig = view.getUint32(ptr, true);
      if (sig !== 0x02014b50) break;

      const method = view.getUint16(ptr + 10, true);
      const compSize = view.getUint32(ptr + 20, true);
      const uncompSize = view.getUint32(ptr + 24, true);
      const nameLen = view.getUint16(ptr + 28, true);
      const extraLen = view.getUint16(ptr + 30, true);
      const commentLen = view.getUint16(ptr + 32, true);
      const localHeaderOffset = view.getUint32(ptr + 42, true);

      const rawName = utf8Decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
      const normName = rawName.replace(/\\/g, '/').replace(/^\/+/, '');

      entries.set(normName, {
        name: normName,
        method,
        compSize,
        uncompSize,
        localHeaderOffset,
      });

      ptr += 46 + nameLen + extraLen + commentLen;
    }

    async function readBytes(entryPath) {
      const norm = entryPath.replace(/\\/g, '/').replace(/^\/+/, '');
      const entry = entries.get(norm);
      if (!entry) return null;

      const lh = entry.localHeaderOffset;
      if (lh + 30 > len || view.getUint32(lh, true) !== 0x04034b50) {
        throw new Error(`ZIP 条目损坏: ${norm}`);
      }
      const localNameLen = view.getUint16(lh + 26, true);
      const localExtraLen = view.getUint16(lh + 28, true);
      const dataStart = lh + 30 + localNameLen + localExtraLen;
      const compBytes = bytes.subarray(dataStart, dataStart + entry.compSize);

      if (entry.method === 0) {
        return compBytes.slice();
      }
      if (entry.method === 8) {
        return await inflateRaw(compBytes);
      }
      throw new Error(`不支持的 ZIP 压缩算法 (method=${entry.method}): ${norm}`);
    }

    async function readText(entryPath) {
      const data = await readBytes(entryPath);
      if (!data) return null;
      return utf8Decoder.decode(data);
    }

    async function readXml(entryPath) {
      const xmlStr = await readText(entryPath);
      if (!xmlStr) return null;
      const parser = new DOMParser();
      const doc = parser.parseFromString(xmlStr, 'application/xml');
      const errNode = doc.querySelector('parsererror');
      if (errNode) {
        throw new Error(`XML 解析失败 (${entryPath}): ${errNode.textContent.slice(0, 120)}`);
      }
      return doc;
    }

    return {
      entries,
      has(path) {
        return entries.has(path.replace(/\\/g, '/').replace(/^\/+/, ''));
      },
      listPaths() {
        return Array.from(entries.keys());
      },
      readBytes,
      readText,
      readXml,
    };
  }

  // Namespace-agnostic XML DOM helpers
  function childrenByLocalName(node, localName) {
    const out = [];
    if (!node || !node.childNodes) return out;
    for (let i = 0; i < node.childNodes.length; i++) {
      const ch = node.childNodes[i];
      if (ch.nodeType === 1 && ch.localName === localName) {
        out.push(ch);
      }
    }
    return out;
  }

  function firstChildByLocalName(node, localName) {
    if (!node || !node.childNodes) return null;
    for (let i = 0; i < node.childNodes.length; i++) {
      const ch = node.childNodes[i];
      if (ch.nodeType === 1 && ch.localName === localName) {
        return ch;
      }
    }
    return null;
  }

  function descendantsByLocalName(node, localName, out) {
    const res = out || [];
    if (!node || !node.childNodes) return res;
    for (let i = 0; i < node.childNodes.length; i++) {
      const ch = node.childNodes[i];
      if (ch.nodeType === 1) {
        if (ch.localName === localName) res.push(ch);
        descendantsByLocalName(ch, localName, res);
      }
    }
    return res;
  }

  function getAttr(el, localName) {
    if (!el || !el.attributes) return null;
    // Try direct first
    if (el.hasAttribute(localName)) return el.getAttribute(localName);
    for (let i = 0; i < el.attributes.length; i++) {
      const attr = el.attributes[i];
      if (attr.localName === localName || attr.name === localName) {
        return attr.value;
      }
    }
    return null;
  }

  /**
   * Smart text decoding for plain text / CSV / Markdown:
   * tries strict UTF-8 first, then falls back to GB18030 (covers GBK/GB2312 Chinese files).
   */
  function decodeTextBuffer(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    // UTF-16 LE / BE BOM check
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
      return new TextDecoder('utf-16le').decode(bytes.subarray(2));
    }
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    }
    // Strict UTF-8 first
    try {
      const strictUtf8 = new TextDecoder('utf-8', { fatal: true });
      let text = strictUtf8.decode(bytes);
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      return text;
    } catch (_) {
      try {
        return new TextDecoder('gb18030').decode(bytes);
      } catch (__) {
        return new TextDecoder('utf-8').decode(bytes);
      }
    }
  }

  global.ZipXml = {
    openZip,
    childrenByLocalName,
    firstChildByLocalName,
    descendantsByLocalName,
    getAttr,
    decodeTextBuffer,
  };
})(window);
