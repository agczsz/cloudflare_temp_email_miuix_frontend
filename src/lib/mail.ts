import PostalMime from 'postal-mime';
import DOMPurify from 'dompurify';
import type { ComposeDraft, ParsedMail, RawMailRow } from './types';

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
    const fromAddr = parsed.from?.address || row.source;
    const displaySource = parsed.from?.name && parsed.from?.address
      ? `${parsed.from.name} <${parsed.from.address}>`
      : fromAddr;

    let html = parsed.html || '';
    const attachments = (parsed.attachments || []).map((att, idx) => {
      const contentBytes = att.content instanceof Uint8Array
        ? new Uint8Array(att.content)
        : new TextEncoder().encode(String(att.content ?? ''));
      const blob = new Blob([contentBytes], { type: att.mimeType || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      if (att.contentId && html) {
        const cleanCid = att.contentId.replace(/^<|>$/g, '');
        html = html.replaceAll(`cid:${cleanCid}`, url);
      }
      return {
        id: att.contentId || `${row.id}-${idx}`,
        filename: att.filename || `attachment-${idx + 1}`,
        mimeType: att.mimeType || 'application/octet-stream',
        size: contentBytes.byteLength,
        url,
      };
    });

    return {
      id: row.id,
      source: displaySource,
      originalSource: row.source,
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
    return {
      id: row.id,
      source: row.source,
      originalSource: row.source,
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

export function sanitizeEmailHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick'],
  });
}

export function buildReplyDraft(mail: ParsedMail): ComposeDraft {
  let toName = '';
  let toMail = mail.originalSource;
  const match = /^(.+?)\s*<([^>]+)>$/.exec(mail.source);
  if (match) {
    toName = match[1].replace(/^"|"$/g, '').trim();
    toMail = match[2].trim();
  }

  const rawSubject = (mail.subject || '').trim();
  const hasPrefix = /^(re|回复|回覆)\s*[:：]/i.test(rawSubject);
  const subject = hasPrefix ? rawSubject : `Re: ${rawSubject}`;

  const originalMessageId = (mail.messageId || extractHeaderFromRaw(mail.raw, 'message-id')).trim();
  const existingRefs = splitMessageIds(mail.references || extractHeaderFromRaw(mail.raw, 'references'));
  const refChain = [...new Set([...existingRefs, ...(originalMessageId ? [originalMessageId] : [])])].join(' ');

  const quotedText = (mail.text || '').trim();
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
  return {
    fromName: '',
    toName: '',
    toMail: '',
    subject,
    content: `${headerInfo}${mail.text || ''}`,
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
