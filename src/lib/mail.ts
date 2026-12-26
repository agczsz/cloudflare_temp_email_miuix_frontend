import PostalMime from 'postal-mime';
import DOMPurify from 'dompurify';
import type { ComposeDraft, ParsedMail, RawMailRow, SendboxItem } from './types';

function parseAddressString(rawAddr: string): { name: string; address: string } {
  const trimmed = (rawAddr || '').trim();
  if (!trimmed) return { name: '', address: '' };
  const angleMatch = /^(.*?)\s*<([^<>\s]+@[^<>\s]+)>$/.exec(trimmed);
  if (angleMatch) {
    return {
      name: angleMatch[1].replace(/^["']|["']$/g, '').trim(),
      address: angleMatch[2].trim(),
    };
  }
  const bareMatch = /([^\s<>,;]+@[^\s<>,;]+)/.exec(trimmed);
  if (bareMatch) {
    return { name: '', address: bareMatch[1].trim() };
  }
  return { name: '', address: trimmed };
}

export function htmlToReadableText(html: string): string {
  if (!html) return '';
  const clean = sanitizeEmailHtml(html);
  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(clean, 'text/html');
      doc.querySelectorAll('style, script, noscript').forEach((el) => el.remove());
      doc.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
      doc.querySelectorAll('p, div, li, tr, h1, h2, h3, h4, h5, h6, blockquote').forEach((el) => {
        el.append('\n');
      });
      const text = (doc.body?.textContent || '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
      if (text) return text;
    } catch {
      /* fallback below */
    }
  }
  return clean
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'download';
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function previewBlobInNewTab(blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const win = window.open(url, '_blank', 'noopener,noreferrer');
  if (!win) {
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }
  setTimeout(() => URL.revokeObjectURL(url), 120_000);
}

export function normalizeSendboxItem(row: SendboxItem): SendboxItem {
  try {
    const data = JSON.parse(row.raw) as Record<string, unknown>;
    if (!data || typeof data !== 'object') return row;

    let content = '';
    let isHtml = Boolean(data.is_html);
    if (typeof data.content === 'string') {
      content = data.content;
    } else if (Array.isArray(data.content) && data.content.length > 0) {
      // Legacy MailChannels / v1 sendbox payload: content: [{ type, value }]
      const entries = data.content as Array<{ type?: unknown; value?: unknown }>;
      const htmlEntry = entries.find(
        (e) =>
          typeof e?.type === 'string' &&
          e.type.toLowerCase().includes('html') &&
          typeof e?.value === 'string' &&
          e.value.trim().length > 0,
      );
      const nonEmptyEntry = entries.find((e) => typeof e?.value === 'string' && e.value.trim().length > 0);
      const firstEntry = htmlEntry || nonEmptyEntry || entries.find((e) => typeof e?.value === 'string') || entries[0];
      if (firstEntry && typeof firstEntry.value === 'string') {
        content = firstEntry.value;
      }
      if (firstEntry && typeof firstEntry.type === 'string' && firstEntry.type.toLowerCase().includes('html')) {
        isHtml = true;
      }
    } else if (data.content != null) {
      content = String(data.content);
    }

    let toMail = typeof data.to_mail === 'string' ? data.to_mail : '';
    let toName = typeof data.to_name === 'string' ? data.to_name : '';
    if (!toMail && Array.isArray(data.personalizations)) {
      const firstP = data.personalizations[0] as { to?: Array<{ email?: unknown; name?: unknown }> } | undefined;
      const firstTo = Array.isArray(firstP?.to) ? firstP.to[0] : undefined;
      if (firstTo) {
        if (typeof firstTo.email === 'string') toMail = firstTo.email;
        if (!toName && typeof firstTo.name === 'string') toName = firstTo.name;
      }
    }

    let fromName = typeof data.from_name === 'string' ? data.from_name : '';
    if (!fromName && data.from && typeof data.from === 'object') {
      const fromObj = data.from as { name?: unknown };
      if (typeof fromObj.name === 'string') fromName = fromObj.name;
    }

    return {
      ...row,
      parsed: {
        to_mail: toMail || undefined,
        to_name: toName || undefined,
        from_name: fromName || undefined,
        subject: typeof data.subject === 'string' ? data.subject : undefined,
        content,
        is_html: isHtml,
        in_reply_to: typeof data.in_reply_to === 'string' ? data.in_reply_to : undefined,
        references: typeof data.references === 'string' ? data.references : undefined,
      },
    };
  } catch {
    return row;
  }
}

function extractHeaderFromRaw(raw: string, headerName: string): string {
  if (!raw) return '';
  const sep = raw.search(/\r?\n\r?\n/);
  const block = sep === -1 ? raw : raw.slice(0, sep);
  const lines = block.split(/\r?\n/);
  const target = headerName.toLowerCase();
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    while (i + 1 < lines.length && /^[ \t]/.test(lines[i + 1])) {
      line += ' ' + lines[i + 1].trim();
      i++;
    }
    const colon = line.indexOf(':');
    if (colon > 0 && line.slice(0, colon).trim().toLowerCase() === target) {
      return line.slice(colon + 1).trim();
    }
  }
  return '';
}

function splitMessageIds(value: string): string[] {
  if (!value.trim()) return [];
  const matches = value.match(/<[^<>\s]+>/g);
  if (matches && matches.length > 0) return matches;
  return value.trim().split(/\s+/).filter(Boolean);
}

function toUint8Array(
  content: ArrayBuffer | Uint8Array | string | undefined,
  encoding?: 'base64' | 'utf8',
): Uint8Array<ArrayBuffer> {
  if (content instanceof Uint8Array) {
    const copy = new Uint8Array(new ArrayBuffer(content.byteLength));
    copy.set(content);
    return copy;
  }
  if (content instanceof ArrayBuffer) {
    const copy = new Uint8Array(new ArrayBuffer(content.byteLength));
    copy.set(new Uint8Array(content));
    return copy;
  }
  if (ArrayBuffer.isView(content)) {
    const view = content as ArrayBufferView;
    const copy = new Uint8Array(new ArrayBuffer(view.byteLength));
    copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
    return copy;
  }
  if (typeof content === 'string') {
    if (encoding === 'base64') {
      const bin = atob(content.replace(/\s+/g, ''));
      const bytes = new Uint8Array(new ArrayBuffer(bin.length));
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes;
    }
    const encoded = new TextEncoder().encode(content);
    const copy = new Uint8Array(new ArrayBuffer(encoded.byteLength));
    copy.set(encoded);
    return copy;
  }
  return new Uint8Array(new ArrayBuffer(0));
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(''));
}

function inferMimeType(mimeType?: string, filename?: string | null): string {
  const clean = (mimeType || '').split(';')[0].trim().toLowerCase();
  if (clean && clean !== 'application/octet-stream') return clean;
  const ext = (filename || '').split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'svg':
      return 'image/svg+xml';
    case 'bmp':
      return 'image/bmp';
    case 'ico':
      return 'image/x-icon';
    case 'avif':
      return 'image/avif';
    case 'pdf':
      return 'application/pdf';
    case 'txt':
      return 'text/plain';
    default:
      return clean || 'application/octet-stream';
  }
}

export async function parseRawMail(row: RawMailRow): Promise<ParsedMail> {
  const raw = row.raw || '';
  let aiExtract: ParsedMail['aiExtract'];
  if (row.metadata) {
    try {
      const meta = JSON.parse(row.metadata);
      if (meta?.ai_extract?.result) {
        aiExtract = meta.ai_extract;
      }
    } catch {
      /* ignore invalid metadata json */
    }
  }

  const fallbackMsgId = extractHeaderFromRaw(raw, 'message-id');
  const fallbackInReplyTo = extractHeaderFromRaw(raw, 'in-reply-to');
  const fallbackReferences = extractHeaderFromRaw(raw, 'references');

  try {
    const parsed = await PostalMime.parse(raw);
    const fromAddress = parsed.from?.address?.trim() || '';
    const fromName = parsed.from?.name?.trim() || '';
    const displayAddr = fromAddress || row.source;
    const displaySource = fromName && fromAddress
      ? `${fromName} <${fromAddress}>`
      : displayAddr;

    // Resolve explicit reply target: Reply-To -> From -> stored envelope source
    const firstReplyTo = (parsed.replyTo || []).find((entry) => entry?.address?.trim());
    const replyToAddress = firstReplyTo?.address?.trim() || fromAddress || row.source;
    const replyToName = firstReplyTo?.address?.trim()
      ? (firstReplyTo.name?.trim() || '')
      : fromAddress
      ? fromName
      : '';

    let html = parsed.html || '';
    const referencedCids = new Set<string>();
    if (html) {
      const cidRefRe = /cid:\s*(?:<([^<>]+)>|((?:(?!&(?:quot|apos|#39|#34);)[^\s"'`<>()\\])+))/gi;
      let cidMatch: RegExpExecArray | null;
      while ((cidMatch = cidRefRe.exec(html)) !== null) {
        const rawRef = String(cidMatch[1] || cidMatch[2] || '').trim();
        if (!rawRef) continue;
        referencedCids.add(rawRef.toLowerCase());
        try {
          referencedCids.add(decodeURIComponent(rawRef).toLowerCase());
        } catch {
          /* ignore invalid URI encoding */
        }
      }
    }

    const cidMap = new Map<string, string>();
    const attachments = (parsed.attachments || []).map((att, idx) => {
      const contentBytes = toUint8Array(att.content, att.encoding);
      const resolvedMime = inferMimeType(att.mimeType, att.filename);
      const blob = new Blob([contentBytes], { type: resolvedMime });
      const cleanCid = att.contentId ? att.contentId.replace(/^<|>$/g, '').trim() : '';
      const cleanFilename = (att.filename || '').trim();
      const cidKey = cleanCid.toLowerCase();
      let decodedCidKey = cidKey;
      try {
        decodedCidKey = decodeURIComponent(cleanCid).toLowerCase();
      } catch {
        /* ignore invalid URI encoding */
      }
      const fnameKey = cleanFilename.toLowerCase();
      const referencedInHtml = Boolean(
        (cidKey && (referencedCids.has(cidKey) || referencedCids.has(decodedCidKey))) ||
          (fnameKey && referencedCids.has(fnameKey)),
      );
      const isInline = Boolean((att.disposition === 'inline' || att.related || cleanCid) && referencedInHtml);

      // Build inline data: URI map so cid: images render reliably inside sandboxed iframe srcDoc
      if (att.contentId || att.disposition === 'inline' || att.related) {
        const dataUrl = `data:${resolvedMime};base64,${bytesToBase64(contentBytes)}`;
        if (cleanCid) {
          cidMap.set(cidKey, dataUrl);
          cidMap.set(decodedCidKey, dataUrl);
        }
        if (fnameKey && !cidMap.has(fnameKey)) {
          cidMap.set(fnameKey, dataUrl);
        }
      }

      return {
        id: cleanCid || `${row.id}-${idx}`,
        filename: cleanFilename || (cleanCid ? cleanCid.split('@')[0] : '') || `attachment-${idx + 1}`,
        mimeType: resolvedMime,
        size: contentBytes.byteLength,
        blob,
        isInline,
      };
    });

    if (html && cidMap.size > 0) {
      html = html.replace(
        /cid:\s*(?:<([^<>]+)>|((?:(?!&(?:quot|apos|#39|#34);)[^\s"'`<>()\\])+))/gi,
        (match, bracketed, bare) => {
        const rawCid = String(bracketed || bare || '').trim();
        if (!rawCid) return match;
        const lower = rawCid.toLowerCase();
        if (cidMap.has(lower)) return cidMap.get(lower)!;
        try {
          const decoded = decodeURIComponent(rawCid).toLowerCase();
          if (cidMap.has(decoded)) return cidMap.get(decoded)!;
        } catch {
          /* ignore */
        }
        return match;
      });
    }

    return {
      id: row.id,
      source: displaySource,
      originalSource: row.source,
      replyToAddress,
      replyToName,
      address: row.address,
      subject: parsed.subject || '(No Subject)',
      text: parsed.text || '',
      html,
      messageId: parsed.messageId || fallbackMsgId,
      inReplyTo: parsed.inReplyTo || fallbackInReplyTo,
      references: parsed.references || fallbackReferences,
      raw,
      isUnread: Boolean(row.is_unread),
      createdAt: row.created_at,
      attachments,
      aiExtract,
    };
  } catch {
    const rawReplyTo = parseAddressString(extractHeaderFromRaw(raw, 'reply-to'));
    const rawFrom = parseAddressString(extractHeaderFromRaw(raw, 'from'));
    const replyTarget = rawReplyTo.address ? rawReplyTo : rawFrom.address ? rawFrom : parseAddressString(row.source);
    return {
      id: row.id,
      source: rawFrom.address ? (rawFrom.name ? `${rawFrom.name} <${rawFrom.address}>` : rawFrom.address) : row.source,
      originalSource: row.source,
      replyToAddress: replyTarget.address || row.source,
      replyToName: replyTarget.name,
      address: row.address,
      subject: extractHeaderFromRaw(raw, 'subject') || '(No Subject)',
      text: raw,
      html: '',
      messageId: fallbackMsgId,
      inReplyTo: fallbackInReplyTo,
      references: fallbackReferences,
      raw,
      isUnread: Boolean(row.is_unread),
      createdAt: row.created_at,
      attachments: [],
      aiExtract,
    };
  }
}

const TRANSPARENT_PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBTAA7';
const REMOTE_URL_ATTRS = new Set(['src', 'srcset', 'imagesrcset', 'poster', 'background']);
const CSS_FETCHES_RE = /url\(|image-set|image\(|cross-fade|element\(|@import/i;
const CSS_COMMENT_RE = /\/\*[\s\S]*?\*\//g;
const CSS_FUNC_URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^'"\s)]+))\s*\)/gi;
const CSS_IMPORT_STR_RE = /(@import\s+)(["'])([^"']*)\2/gi;
const CSS_IMAGESET_BLOCK_RE = /((?:image-set|image|cross-fade)\s*\()([^()]*)\)/gi;
const CSS_QUOTED_STR_RE = /(["'])([^"']*)\1/g;
const CSS_ESCAPE_RE = /\\([0-9a-f]{1,6})[ \t\r\n\f]?|\\([^\r\n\f0-9a-f])/gi;

function isLocalUrl(value: string): boolean {
  const trimmed = (value || '').trim();
  if (!trimmed) return true;
  if (/^(?:cid:|blob:|data:image\/)/i.test(trimmed)) return true;
  if (/^[/.?#]/.test(trimmed)) return !/^[/\\]{2}/.test(trimmed);
  return !/[:\\]/.test(trimmed);
}

function decodeCssTextForCheck(cssText: string): string {
  return cssText.replace(CSS_ESCAPE_RE, (_m, hex, escaped) => {
    if (!hex) return escaped;
    const cp = Number.parseInt(hex, 16);
    if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '\uFFFD';
    return String.fromCodePoint(cp);
  });
}

function blockRemoteCssUrls(cssText: string, onBlocked: () => void): string {
  const stripped = cssText.includes('/*') ? cssText.replace(CSS_COMMENT_RE, '') : cssText;
  const normalized = stripped.includes('\\') ? decodeCssTextForCheck(stripped) : stripped;
  if (!CSS_FETCHES_RE.test(normalized)) return cssText;

  let changed = false;
  let result = normalized.replace(CSS_FUNC_URL_RE, (match, dq, sq, bare) => {
    const token = dq ?? sq ?? bare ?? '';
    if (isLocalUrl(token)) return match;
    onBlocked();
    changed = true;
    const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '';
    return `url(${quote}${TRANSPARENT_PIXEL}${quote})`;
  });

  result = result.replace(CSS_IMPORT_STR_RE, (match, prefix, quote, urlValue) => {
    if (isLocalUrl(urlValue)) return match;
    onBlocked();
    changed = true;
    return `${prefix}${quote}${TRANSPARENT_PIXEL}${quote}`;
  });

  if (/(?:image-set|image|cross-fade)\s*\(/i.test(result)) {
    result = result.replace(CSS_IMAGESET_BLOCK_RE, (blockMatch, head, body) => {
      const cleanedBody = String(body).replace(CSS_QUOTED_STR_RE, (strMatch, quote, urlValue) => {
        if (isLocalUrl(urlValue)) return strMatch;
        onBlocked();
        changed = true;
        return `${quote}${TRANSPARENT_PIXEL}${quote}`;
      });
      return cleanedBody === body ? blockMatch : `${head}${cleanedBody})`;
    });
  }

  return changed ? result : cssText;
}

let emailPurifierInstance: ReturnType<typeof DOMPurify> | null = null;
let blockingPurifierInstance: ReturnType<typeof DOMPurify> | null = null;
let lastBlockedRemoteCount = 0;

function enforceExternalLinksBlank(node: Element): void {
  if (node.tagName !== 'A' && node.tagName !== 'AREA') return;
  const href = (node.getAttribute('href') || '').trim();
  if (!href) return;
  // Keep in-page anchors and non-HTTP handler schemes out of blank tabs
  if (href.startsWith('#') || /^(?:mailto|tel|sms|callto|xmpp):/i.test(href)) {
    node.removeAttribute('target');
    return;
  }
  node.setAttribute('target', '_blank');
  node.setAttribute('rel', 'noopener noreferrer');
}

function getEmailPurifier(): ReturnType<typeof DOMPurify> {
  if (emailPurifierInstance) return emailPurifierInstance;
  const p = typeof window !== 'undefined' ? DOMPurify(window) : DOMPurify;
  p.addHook('afterSanitizeAttributes', (node) => {
    enforceExternalLinksBlank(node as Element);
  });
  emailPurifierInstance = p;
  return p;
}

function getBlockingEmailPurifier(): ReturnType<typeof DOMPurify> {
  if (blockingPurifierInstance) return blockingPurifierInstance;
  const p = typeof window !== 'undefined' ? DOMPurify(window) : DOMPurify;
  p.addHook('uponSanitizeAttribute', (node, data) => {
    if (!REMOTE_URL_ATTRS.has(data.attrName)) return;
    if (data.attrName === 'srcset' || data.attrName === 'imagesrcset') {
      const allLocal = String(data.attrValue || '')
        .split(',')
        .map((c) => c.trim().split(/\s+/)[0])
        .filter(Boolean)
        .every(isLocalUrl);
      if (allLocal) return;
    } else if (isLocalUrl(data.attrValue)) {
      return;
    }
    lastBlockedRemoteCount += 1;
    if (data.attrName === 'src' && (node as Element).tagName === 'IMG') {
      // Mutate attrValue so DOMPurify keeps the 1x1 transparent placeholder instead of removing `src`
      data.attrValue = TRANSPARENT_PIXEL;
      data.keepAttr = true;
    } else {
      data.keepAttr = false;
    }
  });
  p.addHook('afterSanitizeElements', (node) => {
    const el = node as Element;
    if (el.tagName === 'STYLE' && el.textContent) {
      const cleaned = blockRemoteCssUrls(el.textContent, () => {
        lastBlockedRemoteCount += 1;
      });
      if (cleaned !== el.textContent) el.textContent = cleaned;
    }
  });
  p.addHook('afterSanitizeAttributes', (node) => {
    const el = node as Element;
    enforceExternalLinksBlank(el);
    const style = el.getAttribute?.('style');
    if (style) {
      const cleaned = blockRemoteCssUrls(style, () => {
        lastBlockedRemoteCount += 1;
      });
      if (cleaned !== style) el.setAttribute('style', cleaned);
    }
  });
  blockingPurifierInstance = p;
  return p;
}

export function sanitizeEmailHtml(html: string): string {
  return getEmailPurifier().sanitize(html || '', {
    FORBID_TAGS: ['base', 'meta', 'script', 'link', 'iframe', 'frame', 'frameset', 'object', 'embed', 'form'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick'],
    ADD_TAGS: ['style'],
    ADD_ATTR: ['target', 'rel'],
    FORCE_BODY: true,
    ADD_DATA_URI_TAGS: ['img', 'source'],
  });
}

export function buildSafeEmailIframeDoc(
  rawHtml: string,
  zoom: number,
  options?: { blockRemoteImages?: boolean },
): { iframeDoc: string; blockedRemoteCount: number } {
  let renderedHtml = '';
  let blockedRemoteCount = 0;

  if (options?.blockRemoteImages) {
    lastBlockedRemoteCount = 0;
    renderedHtml = getBlockingEmailPurifier().sanitize(rawHtml || '', {
      FORBID_TAGS: ['base', 'meta', 'script', 'link', 'iframe', 'frame', 'frameset', 'object', 'embed', 'form'],
      FORBID_ATTR: ['onerror', 'onload', 'onclick'],
      ADD_TAGS: ['style'],
      ADD_ATTR: ['target', 'rel'],
      FORCE_BODY: true,
      ADD_DATA_URI_TAGS: ['img', 'source'],
    });
    blockedRemoteCount = lastBlockedRemoteCount;
  } else {
    renderedHtml = sanitizeEmailHtml(rawHtml || '');
  }

  const safeZoom = Math.max(50, Math.min(200, Math.round(Number(zoom) || 100)));
  // Per-link target="_blank" rel="noopener noreferrer" is enforced via DOMPurify hook above
  // (avoids turning #anchors or mailto:/tel: links into blank tabs via <base target="_blank">)
  const iframeDoc = `<!doctype html><html><head><meta charset="utf-8"><style>
    html { zoom: ${safeZoom}%; }
    body { margin: 18px 22px; line-height: 1.65; color: #111827; word-break: break-word; overflow-wrap: anywhere; }
    img { max-width: 100%; height: auto; }
    pre { overflow-x: auto; background: #f3f4f6; padding: 12px; border-radius: 8px; }
    a { color: #2563eb; }
  </style></head><body>${renderedHtml}</body></html>`;

  return { iframeDoc, blockedRemoteCount };
}

export interface LinkifiedSegment {
  text: string;
  href?: string;
}

const PLAIN_URL_RE = /https?:\/\/[^\s<>"'`)\]]+/gi;
const TRAILING_PUNCT_RE = /[.,;:!?，。；：！？]+$/;

export function splitLinkifiedText(text: string): LinkifiedSegment[] {
  if (!text) return [];
  const segments: LinkifiedSegment[] = [];
  let lastIndex = 0;
  PLAIN_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PLAIN_URL_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: text.slice(lastIndex, match.index) });
    }
    const raw = match[0];
    const clean = raw.replace(TRAILING_PUNCT_RE, '');
    const trailing = raw.slice(clean.length);
    if (clean) {
      segments.push({ text: clean, href: clean });
    }
    if (trailing) {
      segments.push({ text: trailing });
    }
    lastIndex = match.index + raw.length;
  }
  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex) });
  }
  return segments;
}

export function buildReplyDraft(mail: ParsedMail): ComposeDraft {
  const fallbackParsed = parseAddressString(mail.source);
  const toMail = (mail.replyToAddress || fallbackParsed.address || mail.originalSource).trim();
  const toName = mail.replyToAddress
    ? (mail.replyToName || '').trim()
    : fallbackParsed.name;

  const rawSubject = (mail.subject || '').trim();
  const hasPrefix = /^(re|回复|回覆)\s*[:：]/i.test(rawSubject);
  const subject = hasPrefix ? rawSubject : `Re: ${rawSubject}`;

  const originalMessageId = (mail.messageId || extractHeaderFromRaw(mail.raw, 'message-id')).trim();
  const existingRefs = splitMessageIds(mail.references || extractHeaderFromRaw(mail.raw, 'references'));
  const refChain = [...new Set([...existingRefs, ...(originalMessageId ? [originalMessageId] : [])])].join(' ');

  const quotedText = (mail.text || '').trim() || (mail.html ? htmlToReadableText(mail.html) : '');
  const quoteBlock = quotedText
    ? `\n\n--- On ${mail.createdAt}, ${mail.source} wrote ---\n` +
      quotedText.split(/\r?\n/).map((l) => `> ${l}`).join('\n')
    : '';

  return {
    fromName: '',
    toName,
    toMail,
    subject,
    content: quoteBlock,
    isHtml: false,
    inReplyTo: originalMessageId,
    references: refChain,
  };
}

export function buildForwardDraft(mail: ParsedMail): ComposeDraft {
  const rawSubject = (mail.subject || '').trim();
  const subject = /^(fwd|fw|转发)\s*[:：]/i.test(rawSubject) ? rawSubject : `Fwd: ${rawSubject}`;
  const headerInfo = `---------- Forwarded message ----------\nFrom: ${mail.source}\nDate: ${mail.createdAt}\nSubject: ${mail.subject}\n\n`;
  const plainBody = (mail.text || '').trim();
  const body = plainBody || (mail.html ? htmlToReadableText(mail.html) : '');
  return {
    fromName: '',
    toName: '',
    toMail: '',
    subject,
    content: `${headerInfo}${body}`,
    isHtml: false,
    inReplyTo: '',
    references: '',
  };
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, idx)).toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}
