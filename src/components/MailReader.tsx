import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  CloudUpload,
  Copy,
  Download,
  ExternalLink,
  Forward,
  Image as ImageIcon,
  Info,
  Languages,
  Mail,
  MailOpen,
  Maximize2,
  Minimize2,
  Paperclip,
  Reply,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ApiClientConfig } from '../lib/api';
import { tempMailApi } from '../lib/api';
import {
  buildSafeEmailIframeDoc,
  downloadBlob,
  formatBytes,
  htmlToReadableText,
  previewBlobInNewTab,
  splitLinkifiedText,
} from '../lib/mail';
import type { Lang, ParsedAttachment, ParsedMail } from '../lib/types';
import { MiuixDialog } from './MiuixUI';

function renderLinkifiedText(text: string): React.ReactNode {
  return splitLinkifiedText(text).map((seg, idx) =>
    seg.href ? (
      <a
        key={idx}
        href={seg.href}
        target="_blank"
        rel="noopener noreferrer"
        style={{ color: 'var(--miuix-primary)', textDecoration: 'underline', wordBreak: 'break-all' }}
      >
        {seg.text}
      </a>
    ) : (
      seg.text
    ),
  );
}

// Strict allowlist: never preview script-capable MIME types (e.g. image/svg+xml, text/html, text/xml) on app origin
const SAFE_PREVIEW_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/avif',
  'image/x-icon',
  'application/pdf',
  'text/plain',
]);

function canPreviewAttachment(att: ParsedAttachment): boolean {
  const mime = (att.mimeType || '').split(';')[0].trim().toLowerCase();
  return SAFE_PREVIEW_MIMES.has(mime);
}

function senderInitial(source: string): string {
  const clean = source.replace(/^["'\s]+/, '');
  return (clean[0] || '?').toUpperCase();
}

function splitSender(source: string): { name: string; addr: string } {
  const m = /^(.+?)\s*<([^>]+)>$/.exec(source);
  if (m) return { name: m[1].replace(/^"|"$/g, '').trim(), addr: m[2].trim() };
  return { name: source, addr: '' };
}

export function MailReader({
  mail,
  lang,
  apiCfg,
  enableDelete,
  enableReadStatus,
  enableAi,
  enableS3 = false,
  autoLoadRemoteImages = true,
  showReplyActions = true,
  hasPrevMail = false,
  hasNextMail = false,
  onPrevMail,
  onNextMail,
  onSaveToS3,
  onClose,
  onReply,
  onForward,
  onDelete,
  onToggleUnread,
  onToast,
}: {
  mail: ParsedMail;
  lang: Lang;
  apiCfg: ApiClientConfig;
  enableDelete: boolean;
  enableReadStatus: boolean;
  enableAi: boolean;
  enableS3?: boolean;
  autoLoadRemoteImages?: boolean;
  showReplyActions?: boolean;
  hasPrevMail?: boolean;
  hasNextMail?: boolean;
  onPrevMail?: () => void;
  onNextMail?: () => void;
  onSaveToS3?: (mail: ParsedMail, att: ParsedAttachment) => Promise<void>;
  onClose: () => void;
  onReply?: (mail: ParsedMail) => void;
  onForward?: (mail: ParsedMail) => void;
  onDelete?: (mail: ParsedMail) => void;
  onToggleUnread?: (mail: ParsedMail) => void;
  onToast: (msg: string) => void;
}) {
  const [viewMode, setViewMode] = useState<'html' | 'text'>(mail.html ? 'html' : 'text');
  const [zoom, setZoom] = useState(100);
  const [fullscreen, setFullscreen] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [summary, setSummary] = useState('');
  const [translated, setTranslated] = useState<{ content: string; format: 'html' | 'text'; subject?: string } | null>(null);
  const [showTranslated, setShowTranslated] = useState(false);
  const [allowRemoteImagesForMail, setAllowRemoteImagesForMail] = useState(false);
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [savingS3Id, setSavingS3Id] = useState<string | null>(null);
  const activeMailIdRef = useRef(mail.id);
  const aiReqGenRef = useRef(0);
  const downloadTimersRef = useRef<number[]>([]);

  useEffect(() => {
    activeMailIdRef.current = mail.id;
    aiReqGenRef.current += 1;
    setAiBusy(false);
    setViewMode(mail.html ? 'html' : 'text');
    setZoom(100);
    setSummary('');
    setTranslated(null);
    setShowTranslated(false);
    setAllowRemoteImagesForMail(false);
    setAttachmentsOpen(false);
    setDetailsOpen(false);
    setSavingS3Id(null);
    downloadTimersRef.current.forEach((id) => window.clearTimeout(id));
    downloadTimersRef.current = [];
  }, [mail.id, mail.html]);

  useEffect(() => {
    return () => {
      downloadTimersRef.current.forEach((id) => window.clearTimeout(id));
      downloadTimersRef.current = [];
    };
  }, []);

  useEffect(() => {
    if (!fullscreen || attachmentsOpen || detailsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullscreen, attachmentsOpen, detailsOpen]);

  const { name: senderName, addr: senderAddr } = splitSender(mail.source);

  const downloadEml = () => {
    const blob = new Blob([mail.raw], { type: 'message/rfc822' });
    downloadBlob(
      blob,
      `${(mail.subject || 'mail').replace(/[\\/:*?"<>|]/g, '_').slice(0, 48)}.eml`,
    );
  };

  const handleSummarize = async () => {
    if (aiBusy) return;
    const reqMailId = mail.id;
    const reqGen = ++aiReqGenRef.current;
    const textContent = (mail.text || '').trim() || (mail.html ? htmlToReadableText(mail.html) : '');
    setAiBusy(true);
    try {
      const res = await tempMailApi.summarizeMail(apiCfg, mail.id, {
        subject: mail.subject || '',
        text: textContent,
      });
      if (activeMailIdRef.current !== reqMailId || aiReqGenRef.current !== reqGen) return;
      setSummary(res.summary || res.text || res.result || '');
    } catch (e: unknown) {
      if (activeMailIdRef.current !== reqMailId || aiReqGenRef.current !== reqGen) return;
      onToast(e instanceof Error ? e.message : 'AI summary failed');
    } finally {
      if (activeMailIdRef.current === reqMailId && aiReqGenRef.current === reqGen) setAiBusy(false);
    }
  };

  const handleTranslate = async () => {
    if (aiBusy) return;
    const useHtml = viewMode === 'html' && Boolean(mail.html);
    const activeFormat: 'html' | 'text' = useHtml ? 'html' : 'text';
    if (translated && translated.format === activeFormat) {
      setShowTranslated((v) => !v);
      return;
    }
    const reqMailId = mail.id;
    const reqGen = ++aiReqGenRef.current;
    const targetLanguage = lang === 'zh' ? 'zh' : 'en';
    const textContent = (mail.text || '').trim() || (mail.html ? htmlToReadableText(mail.html) : '');
    setAiBusy(true);
    try {
      const res = await tempMailApi.translateMail(apiCfg, mail.id, {
        subject: mail.subject || '',
        targetLanguage,
        ...(useHtml ? { html: mail.html } : { text: textContent }),
      });
      if (activeMailIdRef.current !== reqMailId || aiReqGenRef.current !== reqGen) return;
      const out = useHtml
        ? (res.html || res.translation || res.text || res.result || '')
        : (res.text || res.translation || res.result || res.html || '');
      if (out) {
        const resFormat: 'html' | 'text' = useHtml
          ? (res.html ? 'html' : 'text')
          : (res.text || res.translation || res.result ? 'text' : 'html');
        setTranslated({
          content: out,
          format: resFormat,
          subject: typeof res.subject === 'string' && res.subject.trim() ? res.subject : undefined,
        });
        if (resFormat !== viewMode) setViewMode(resFormat);
        setShowTranslated(true);
      }
    } catch (e: unknown) {
      if (activeMailIdRef.current !== reqMailId || aiReqGenRef.current !== reqGen) return;
      onToast(e instanceof Error ? e.message : 'AI translate failed');
    } finally {
      if (activeMailIdRef.current === reqMailId && aiReqGenRef.current === reqGen) setAiBusy(false);
    }
  };

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      onToast(lang === 'zh' ? `已复制验证码: ${code}` : `Copied code: ${code}`);
    } catch {
      onToast(lang === 'zh' ? '复制失败，请手动复制' : 'Copy failed');
    }
  };

  const activeTranslated = translated && translated.format === viewMode && showTranslated ? translated : null;
  const effectiveAllowRemoteImages = autoLoadRemoteImages || allowRemoteImagesForMail;
  const htmlSource = activeTranslated?.format === 'html' ? activeTranslated.content : mail.html;
  const { iframeDoc, blockedRemoteCount } = useMemo(
    () =>
      buildSafeEmailIframeDoc(htmlSource, zoom, {
        blockRemoteImages: !effectiveAllowRemoteImages,
      }),
    [htmlSource, zoom, effectiveAllowRemoteImages],
  );

  const downloadableAttachments = useMemo(() => {
    const nonInline = mail.attachments.filter((a) => !a.isInline);
    return nonInline.length > 0 ? nonInline : mail.attachments;
  }, [mail.attachments]);

  const handleSaveS3 = async (att: ParsedAttachment) => {
    if (!onSaveToS3 || savingS3Id) return;
    const reqMailId = mail.id;
    setSavingS3Id(att.id);
    try {
      await onSaveToS3(mail, att);
    } finally {
      if (activeMailIdRef.current === reqMailId) {
        setSavingS3Id(null);
      }
    }
  };

  const handleDownloadAll = () => {
    downloadTimersRef.current.forEach((id) => window.clearTimeout(id));
    downloadTimersRef.current = downloadableAttachments.map((att, idx) =>
      window.setTimeout(() => downloadBlob(att.blob, att.filename), idx * 180),
    );
  };

  const containerStyle: React.CSSProperties = fullscreen
    ? {
        position: 'fixed',
        inset: 0,
        zIndex: 110,
        background: 'var(--miuix-bg)',
        display: 'flex',
        flexDirection: 'column',
      }
    : { display: 'flex', flexDirection: 'column', height: '100%' };

  return (
    <div style={containerStyle}>
      {/* Top Action Icon Bar */}
      <div className="reader-toolbar">
        <button
          type="button"
          className="miuix-btn miuix-btn-ghost miuix-btn-icon"
          onClick={onClose}
          title={lang === 'zh' ? '返回' : 'Back'}
        >
          <ArrowLeft size={16} />
        </button>

        {enableReadStatus && onToggleUnread && (
          <button
            type="button"
            className="miuix-btn miuix-btn-ghost miuix-btn-icon"
            onClick={() => onToggleUnread(mail)}
            title={mail.isUnread ? (lang === 'zh' ? '标为已读' : 'Mark Read') : (lang === 'zh' ? '标为未读' : 'Mark Unread')}
          >
            {mail.isUnread ? <MailOpen size={16} /> : <Mail size={16} />}
          </button>
        )}

        <button
          type="button"
          className="miuix-btn miuix-btn-ghost miuix-btn-icon"
          onClick={downloadEml}
          title={lang === 'zh' ? '下载 EML 原文' : 'Download EML'}
        >
          <Download size={16} />
        </button>

        {mail.attachments.length > 0 && (
          <button
            type="button"
            className="miuix-btn miuix-btn-tinted miuix-btn-sm"
            style={{ height: 32, padding: '0 10px', gap: 5 }}
            onClick={() => setAttachmentsOpen(true)}
            title={lang === 'zh' ? '查看与下载附件' : 'View & Download Attachments'}
          >
            <Paperclip size={14} />
            <span>{lang === 'zh' ? '附件' : 'Files'}</span>
            <span className="miuix-tabular" style={{ fontWeight: 700 }}>{mail.attachments.length}</span>
          </button>
        )}

        <button
          type="button"
          className="miuix-btn miuix-btn-ghost miuix-btn-icon"
          onClick={() => setDetailsOpen(true)}
          title={lang === 'zh' ? '邮件详情' : 'Mail Details'}
        >
          <Info size={16} />
        </button>

        {(onPrevMail || onNextMail) && (
          <>
            <button
              type="button"
              className="miuix-btn miuix-btn-ghost miuix-btn-icon"
              disabled={!hasPrevMail}
              onClick={onPrevMail}
              title={lang === 'zh' ? '上一封' : 'Previous Mail'}
            >
              <ChevronUp size={16} />
            </button>
            <button
              type="button"
              className="miuix-btn miuix-btn-ghost miuix-btn-icon"
              disabled={!hasNextMail}
              onClick={onNextMail}
              title={lang === 'zh' ? '下一封' : 'Next Mail'}
            >
              <ChevronDown size={16} />
            </button>
          </>
        )}

        {enableDelete && onDelete && (
          <button
            type="button"
            className="miuix-btn miuix-btn-ghost miuix-btn-icon"
            style={{ color: 'var(--miuix-error)' }}
            onClick={() => onDelete(mail)}
            title={lang === 'zh' ? '删除邮件' : 'Delete'}
          >
            <Trash2 size={16} />
          </button>
        )}

        <div style={{ width: 1, height: 18, background: 'var(--miuix-divider)', margin: '0 6px' }} />

        {mail.html && mail.text && (
          <div className="miuix-segmented">
            <button
              type="button"
              className={`miuix-segmented-btn ${viewMode === 'html' ? 'active' : ''}`}
              onClick={() => setViewMode('html')}
            >
              HTML
            </button>
            <button
              type="button"
              className={`miuix-segmented-btn ${viewMode === 'text' ? 'active' : ''}`}
              onClick={() => setViewMode('text')}
            >
              {lang === 'zh' ? '纯文本' : 'Text'}
            </button>
          </div>
        )}

        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 4 }}>
          {viewMode === 'html' && mail.html && (
            <div className="miuix-segmented" style={{ marginRight: 4 }}>
              <button
                type="button"
                className="miuix-segmented-btn"
                onClick={() => setZoom((z) => Math.max(70, z - 10))}
                title="Zoom Out"
              >
                <ZoomOut size={13} />
              </button>
              <span style={{ fontSize: 12.5, padding: '0 6px', color: 'var(--miuix-on-surface-summary)' }} className="miuix-tabular">
                {zoom}%
              </span>
              <button
                type="button"
                className="miuix-segmented-btn"
                onClick={() => setZoom((z) => Math.min(150, z + 10))}
                title="Zoom In"
              >
                <ZoomIn size={13} />
              </button>
            </div>
          )}

          <button
            type="button"
            className="miuix-btn miuix-btn-ghost miuix-btn-icon"
            onClick={() => setFullscreen((f) => !f)}
            title={fullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
          >
            {fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
          <button
            type="button"
            className="miuix-btn miuix-btn-ghost miuix-btn-icon"
            onClick={onClose}
            title="Close"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Sender & Subject Header */}
      <div className="reader-header">
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 14 }}>
          <div className="mail-avatar mail-avatar-lg">{senderInitial(senderName)}</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <span style={{ fontWeight: 700, fontSize: 15.5 }}>{senderName}</span>
              {senderAddr && (
                <span style={{ fontSize: 13.5, color: 'var(--miuix-on-surface-summary)' }}>
                  &lt;{senderAddr}&gt;
                </span>
              )}
              <button
                type="button"
                className="miuix-badge miuix-badge-neutral miuix-tabular"
                style={{ border: 'none', cursor: 'pointer', fontSize: 12.5, fontWeight: 500 }}
                title={
                  mail.messageId
                    ? `ID: ${mail.id} · Message-ID: ${mail.messageId}`
                    : `ID: ${mail.id}`
                }
                onClick={async () => {
                  const val = String(mail.id);
                  try {
                    await navigator.clipboard.writeText(val);
                    onToast(lang === 'zh' ? `已复制邮件ID: ${val}` : `Copied Mail ID: ${val}`);
                  } catch {
                    onToast(lang === 'zh' ? '复制失败，请手动复制' : 'Copy failed');
                  }
                }}
              >
                {lang === 'zh' ? `邮件ID: ${mail.id}` : `Mail ID: ${mail.id}`}
              </button>
            </div>
            <h1 style={{ fontSize: 20, fontWeight: 700, marginTop: 5, lineHeight: 1.35 }}>
              {activeTranslated?.subject || mail.subject}
            </h1>
          </div>
        </div>

        {/* AI Code / Trust Strip */}
        {mail.aiExtract?.result && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-start',
              flexWrap: 'wrap',
              gap: 14,
              padding: '9px 14px',
              borderRadius: 10,
              background: 'var(--miuix-success-soft)',
              color: 'var(--miuix-success)',
              fontSize: 13.5,
              fontWeight: 600,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <ShieldCheck size={16} />
              {lang === 'zh' ? 'AI 提取验证码 / 关键信息' : 'AI Extracted Code'}
            </span>
            <button
              type="button"
              className="miuix-btn miuix-btn-sm miuix-btn-outline"
              style={{ color: 'var(--miuix-success)', borderColor: 'currentColor', height: 32 }}
              onClick={() => copyCode(mail.aiExtract!.result!)}
            >
              <span className="miuix-tabular" style={{ fontSize: 14, fontWeight: 700, letterSpacing: '0.06em' }}>
                {mail.aiExtract.result}
              </span>
              <Copy size={13} />
            </button>
          </div>
        )}

        {/* Meta Row */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '8px 16px',
            fontSize: 13.5,
            color: 'var(--miuix-on-surface-summary)',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span>{lang === 'zh' ? '收件邮箱：' : 'To:'}</span>
            <span className="miuix-badge miuix-badge-success" style={{ fontSize: 13, fontWeight: 500, padding: '3px 10px' }}>
              {mail.address}
            </span>
          </span>
          <span className="miuix-tabular">
            {lang === 'zh' ? '时间：' : 'Date: '}
            {mail.createdAt}
          </span>
        </div>

        {summary && (
          <div
            style={{
              padding: '10px 14px',
              borderRadius: 10,
              background: 'var(--miuix-tertiary-container)',
              color: 'var(--miuix-on-surface)',
              fontSize: 13,
              lineHeight: 1.6,
            }}
          >
            <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--miuix-on-tertiary-container)', marginBottom: 4 }}>
              ✨ {lang === 'zh' ? 'AI 邮件摘要' : 'AI Summary'}
            </div>
            {summary}
          </div>
        )}

        {!effectiveAllowRemoteImages && blockedRemoteCount > 0 && viewMode === 'html' && mail.html && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
              padding: '8px 12px',
              borderRadius: 10,
              background: 'var(--miuix-warning-soft)',
              color: 'var(--miuix-warning)',
              fontSize: 13,
              fontWeight: 500,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <ImageIcon size={15} />
              {lang === 'zh'
                ? `已为隐私保护拦截 ${blockedRemoteCount} 处外部图片/资源`
                : `Blocked ${blockedRemoteCount} remote image(s) for privacy`}
            </span>
            <button
              type="button"
              className="miuix-btn miuix-btn-outline miuix-btn-sm"
              style={{ height: 30, color: 'var(--miuix-warning)', borderColor: 'currentColor' }}
              onClick={() => setAllowRemoteImagesForMail(true)}
            >
              {lang === 'zh' ? '加载外部图片' : 'Load Remote Images'}
            </button>
          </div>
        )}

        {mail.attachments.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            {downloadableAttachments.slice(0, 4).map((att) => (
              <button
                key={att.id}
                type="button"
                className="miuix-btn miuix-btn-outline miuix-btn-sm"
                title={lang === 'zh' ? `点击下载 ${att.filename}` : `Download ${att.filename}`}
                onClick={() => downloadBlob(att.blob, att.filename)}
              >
                <Download size={13} />
                <span style={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {att.filename}
                </span>
                <span style={{ opacity: 0.72 }}>({formatBytes(att.size)})</span>
              </button>
            ))}
            {(mail.attachments.length > downloadableAttachments.length || downloadableAttachments.length > 4 || enableS3) && (
              <button
                type="button"
                className="miuix-btn miuix-btn-tinted miuix-btn-sm"
                onClick={() => setAttachmentsOpen(true)}
              >
                <Paperclip size={13} />
                {lang === 'zh' ? `全部附件 (${mail.attachments.length})` : `All Attachments (${mail.attachments.length})`}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Scrollable Message Body */}
      <div className="reader-body-wrap">
        {viewMode === 'html' && mail.html ? (
          <iframe
            title="mail-html-viewer"
            className="reader-iframe"
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            srcDoc={iframeDoc}
          />
        ) : (
          <pre
            style={{
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontFamily: 'inherit',
              fontSize: 15,
              lineHeight: 1.72,
              color: 'var(--miuix-on-surface)',
              WebkitFontSmoothing: 'auto',
            }}
          >
            {renderLinkifiedText(
              activeTranslated?.format === 'text' ? activeTranslated.content : mail.text || mail.raw,
            )}
          </pre>
        )}
      </div>

      {/* Attachments Modal */}
      <MiuixDialog
        open={attachmentsOpen}
        title={lang === 'zh' ? `邮件附件 (${mail.attachments.length})` : `Attachments (${mail.attachments.length})`}
        subtitle={mail.subject}
        maxWidth={560}
        onClose={() => setAttachmentsOpen(false)}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {mail.attachments.map((att) => (
            <div
              key={att.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '10px 12px',
                borderRadius: 12,
                background: 'var(--miuix-surface)',
                border: '1px solid var(--miuix-border)',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: 14, wordBreak: 'break-all' }}>{att.filename}</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                  <span className="miuix-badge miuix-badge-neutral miuix-tabular" style={{ fontSize: 11.5 }}>
                    {formatBytes(att.size)}
                  </span>
                  <span className="miuix-badge miuix-badge-neutral" style={{ fontSize: 11.5 }}>
                    {att.mimeType}
                  </span>
                  {att.isInline && (
                    <span className="miuix-badge miuix-badge-primary" style={{ fontSize: 11.5 }}>
                      {lang === 'zh' ? '内嵌资源' : 'Inline'}
                    </span>
                  )}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                {canPreviewAttachment(att) && (
                  <button
                    type="button"
                    className="miuix-btn miuix-btn-outline miuix-btn-sm"
                    onClick={() => previewBlobInNewTab(att.blob)}
                    title={lang === 'zh' ? '新标签页预览' : 'Preview in new tab'}
                  >
                    <ExternalLink size={13} />
                    {lang === 'zh' ? '预览' : 'Preview'}
                  </button>
                )}
                {enableS3 && onSaveToS3 && (
                  <button
                    type="button"
                    className="miuix-btn miuix-btn-outline miuix-btn-sm"
                    disabled={savingS3Id === att.id}
                    onClick={() => void handleSaveS3(att)}
                  >
                    <CloudUpload size={13} />
                    {savingS3Id === att.id ? '...' : lang === 'zh' ? '存至 S3' : 'Save S3'}
                  </button>
                )}
                <button
                  type="button"
                  className="miuix-btn miuix-btn-primary miuix-btn-sm"
                  onClick={() => downloadBlob(att.blob, att.filename)}
                >
                  <Download size={13} />
                  {lang === 'zh' ? '下载' : 'Download'}
                </button>
              </div>
            </div>
          ))}
          {downloadableAttachments.length > 1 && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
              <button type="button" className="miuix-btn miuix-btn-dark miuix-btn-sm" onClick={handleDownloadAll}>
                <Download size={13} />
                {lang === 'zh' ? `下载全部附件 (${downloadableAttachments.length})` : `Download All (${downloadableAttachments.length})`}
              </button>
            </div>
          )}
        </div>
      </MiuixDialog>

      {/* Mail Details Modal */}
      <MiuixDialog
        open={detailsOpen}
        title={lang === 'zh' ? '邮件详细信息' : 'Mail Details'}
        maxWidth={540}
        onClose={() => setDetailsOpen(false)}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13.5 }}>
          <div>
            <div className="miuix-label">{lang === 'zh' ? '主题' : 'Subject'}</div>
            <div style={{ wordBreak: 'break-word', fontWeight: 600 }}>{mail.subject}</div>
          </div>
          <div>
            <div className="miuix-label">{lang === 'zh' ? '发件人' : 'From'}</div>
            <div style={{ wordBreak: 'break-all' }}>{mail.source}</div>
          </div>
          {mail.originalSource && mail.originalSource !== mail.source && (
            <div>
              <div className="miuix-label">{lang === 'zh' ? 'SMTP 信封发件人' : 'SMTP Envelope Sender'}</div>
              <div style={{ wordBreak: 'break-all' }}>{mail.originalSource}</div>
            </div>
          )}
          <div>
            <div className="miuix-label">{lang === 'zh' ? '收件邮箱' : 'To'}</div>
            <div style={{ wordBreak: 'break-all' }}>{mail.address}</div>
          </div>
          <div>
            <div className="miuix-label">{lang === 'zh' ? '接收时间' : 'Received At'}</div>
            <div className="miuix-tabular">{mail.createdAt}</div>
          </div>
          {mail.messageId && (
            <div>
              <div className="miuix-label">Message-ID</div>
              <div className="miuix-mono" style={{ fontSize: 12.5, wordBreak: 'break-all' }}>{mail.messageId}</div>
            </div>
          )}
          <div>
            <div className="miuix-label">{lang === 'zh' ? '邮件 ID' : 'Mail ID'}</div>
            <div className="miuix-tabular">{mail.id}</div>
          </div>
          {mail.attachments.length > 0 && (
            <div>
              <div className="miuix-label">{lang === 'zh' ? `附件 (${mail.attachments.length})` : `Attachments (${mail.attachments.length})`}</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {mail.attachments.map((att) => (
                  <div key={att.id} style={{ fontSize: 13 }}>
                    {att.filename} · {formatBytes(att.size)} ({att.mimeType})
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </MiuixDialog>

      {/* Pinned Bottom Reply / Forward Bar */}
      {showReplyActions && (
        <div className="reader-footer-bar">
          {onReply && (
            <button
              type="button"
              className="miuix-btn miuix-btn-dark"
              style={{ flex: 1, height: 38, fontSize: 14 }}
              onClick={() => onReply(mail)}
            >
              <Reply size={15} />
              {lang === 'zh' ? '回复' : 'Reply'}
            </button>
          )}
          {onForward && (
            <button
              type="button"
              className="miuix-btn miuix-btn-outline"
              style={{ flex: 1, height: 38, fontSize: 14 }}
              onClick={() => onForward(mail)}
            >
              <Forward size={15} />
              {lang === 'zh' ? '转发' : 'Forward'}
            </button>
          )}
          {enableAi && (
            <>
              <button
                type="button"
                className="miuix-btn miuix-btn-outline"
                style={{ height: 38 }}
                disabled={aiBusy}
                onClick={handleSummarize}
                title={lang === 'zh' ? 'AI 摘要' : 'AI Summary'}
              >
                <Sparkles size={15} />
                <span>{lang === 'zh' ? '摘要' : 'AI'}</span>
              </button>
              <button
                type="button"
                className="miuix-btn miuix-btn-outline"
                style={{ height: 38 }}
                disabled={aiBusy}
                onClick={handleTranslate}
                title={lang === 'zh' ? 'AI 翻译' : 'Translate'}
              >
                <Languages size={15} />
                <span>
                  {activeTranslated
                    ? lang === 'zh'
                      ? '原文'
                      : 'Orig'
                    : lang === 'zh'
                    ? '翻译'
                    : 'Trans'}
                </span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
