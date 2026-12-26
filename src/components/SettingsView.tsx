import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Download, HardDrive, KeyRound, Link2, LogOut, Play, RefreshCw, Save, Trash2 } from 'lucide-react';
import type { ApiClientConfig } from '../lib/api';
import { tempMailApi } from '../lib/api';
import type { AutoReplyConfig, Lang, OpenSettings, S3AttachmentItem, ThemeMode, WebhookConfig } from '../lib/types';
import { MiuixCard, MiuixSwitch } from './MiuixUI';

const WEBHOOK_PRESETS: { name: string; settings: Partial<WebhookConfig> }[] = [
  {
    name: 'Telegram Bot',
    settings: {
      enabled: true,
      url: 'https://api.telegram.org/botYOUR_BOT_TOKEN/sendMessage',
      method: 'POST',
      headers: JSON.stringify({ 'Content-Type': 'application/json' }, null, 2),
      body: JSON.stringify(
        {
          chat_id: 'YOUR_CHAT_ID',
          text: 'New Email\nFrom: ${from}\nTo: ${to}\nSubject: ${subject}\nURL: ${url}',
        },
        null,
        2,
      ),
    },
  },
  {
    name: 'Discord',
    settings: {
      enabled: true,
      url: 'https://discord.com/api/webhooks/YOUR_ID/YOUR_TOKEN',
      method: 'POST',
      headers: JSON.stringify({ 'Content-Type': 'application/json' }, null, 2),
      body: JSON.stringify(
        {
          content: '**New Email**\nFrom: ${from}\nTo: ${to}\nSubject: ${subject}\nURL: ${url}',
        },
        null,
        2,
      ),
    },
  },
  {
    name: 'WeChat Work',
    settings: {
      enabled: true,
      url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=YOUR_KEY',
      method: 'POST',
      headers: JSON.stringify({ 'Content-Type': 'application/json' }, null, 2),
      body: JSON.stringify(
        {
          msgtype: 'text',
          text: {
            content: 'New Email\nFrom: ${from}\nTo: ${to}\nSubject: ${subject}\nURL: ${url}',
          },
        },
        null,
        2,
      ),
    },
  },
  {
    name: 'Bark',
    settings: {
      enabled: true,
      url: 'https://api.day.app/push',
      method: 'POST',
      headers: JSON.stringify({ 'Content-Type': 'application/json' }, null, 2),
      body: JSON.stringify(
        {
          device_key: 'YOUR_KEY',
          title: '${subject}',
          body: 'From: ${from}\nTo: ${to}',
          url: '${url}',
          group: 'email',
        },
        null,
        2,
      ),
    },
  },
  {
    name: 'ntfy',
    settings: {
      enabled: true,
      url: 'https://ntfy.sh/YOUR_TOPIC',
      method: 'POST',
      headers: JSON.stringify({ 'Content-Type': 'application/json' }, null, 2),
      body: JSON.stringify(
        {
          topic: 'YOUR_TOPIC',
          title: '${subject}',
          message: 'From: ${from}\nTo: ${to}\n\n${parsedText}',
        },
        null,
        2,
      ),
    },
  },
];

export function SettingsView({
  lang,
  themeMode,
  autoLoadRemoteImages,
  apiBase,
  siteAuth,
  jwt,
  address,
  openSettings,
  apiCfg,
  onChangeLang,
  onChangeTheme,
  onChangeAutoLoadRemoteImages,
  onSaveConnection,
  onLogoutMailbox,
  onClearInbox,
  onClearSent,
  onDeleteMailbox,
  onToast,
}: {
  lang: Lang;
  themeMode: ThemeMode;
  autoLoadRemoteImages: boolean;
  apiBase: string;
  siteAuth: string;
  jwt: string;
  address: string;
  openSettings: OpenSettings | null;
  apiCfg: ApiClientConfig;
  onChangeLang: (l: Lang) => void;
  onChangeTheme: (m: ThemeMode) => void;
  onChangeAutoLoadRemoteImages: (enabled: boolean) => void;
  onSaveConnection: (base: string, auth: string) => void;
  onLogoutMailbox: () => void;
  onClearInbox: () => void;
  onClearSent: () => void;
  onDeleteMailbox: () => void;
  onToast: (msg: string) => void;
}) {
  const [baseInput, setBaseInput] = useState(apiBase);
  const [authInput, setAuthInput] = useState(siteAuth);
  const [newPassword, setNewPassword] = useState('');

  const [autoReply, setAutoReply] = useState<AutoReplyConfig>({
    enabled: false,
    name: '',
    subject: '',
    message: '',
    source_prefix: '',
  });
  const [autoReplyStatus, setAutoReplyStatus] = useState<'idle' | 'loading' | 'loaded' | 'error'>('idle');
  const [autoReplyError, setAutoReplyError] = useState('');

  const [webhook, setWebhook] = useState<WebhookConfig>({
    enabled: false,
    url: '',
    method: 'POST',
    headers: '{}',
    body: '{}',
  });
  const [webhookStatus, setWebhookStatus] = useState<'idle' | 'loading' | 'loaded' | 'error'>('idle');
  const [webhookError, setWebhookError] = useState('');
  const [savingAutoReply, setSavingAutoReply] = useState(false);
  const [savingWebhook, setSavingWebhook] = useState(false);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);

  const [s3Files, setS3Files] = useState<S3AttachmentItem[]>([]);
  const [s3Loading, setS3Loading] = useState(false);
  const [s3Error, setS3Error] = useState('');
  const [s3BusyKey, setS3BusyKey] = useState<string | null>(null);

  const apiCfgRef = useRef(apiCfg);
  apiCfgRef.current = apiCfg;
  const autoReplyGenRef = useRef(0);
  const webhookGenRef = useRef(0);
  const s3GenRef = useRef(0);
  const passGenRef = useRef(0);

  useEffect(() => {
    setBaseInput(apiBase);
    setAuthInput(siteAuth);
  }, [apiBase, siteAuth]);

  useEffect(() => {
    passGenRef.current += 1;
    setSavingAutoReply(false);
    setSavingWebhook(false);
    setTestingWebhook(false);
    setChangingPassword(false);
    setNewPassword('');
    setS3BusyKey(null);
  }, [jwt, apiBase]);

  const loadAutoReply = useCallback(async () => {
    const gen = ++autoReplyGenRef.current;
    if (!jwt || !openSettings?.enableAutoReply) {
      setAutoReplyStatus('idle');
      setAutoReplyError('');
      return;
    }
    setAutoReplyStatus('loading');
    setAutoReplyError('');
    try {
      const res = await tempMailApi.getAutoReply(apiCfgRef.current);
      if (gen !== autoReplyGenRef.current) return;
      setAutoReply({
        enabled: Boolean(res?.enabled),
        name: res?.name || '',
        subject: res?.subject || '',
        message: res?.message || '',
        source_prefix: res?.source_prefix || '',
      });
      setAutoReplyStatus('loaded');
    } catch (e: unknown) {
      if (gen !== autoReplyGenRef.current) return;
      setAutoReplyStatus('error');
      setAutoReplyError(e instanceof Error ? e.message : 'Failed to load auto-reply settings');
    }
  }, [jwt, apiBase, openSettings?.enableAutoReply]);

  const loadWebhook = useCallback(async () => {
    const gen = ++webhookGenRef.current;
    if (!jwt || !openSettings?.enableWebhook) {
      setWebhookStatus('idle');
      setWebhookError('');
      return;
    }
    setWebhookStatus('loading');
    setWebhookError('');
    try {
      const res = await tempMailApi.getWebhook(apiCfgRef.current);
      if (gen !== webhookGenRef.current) return;
      const toJsonStr = (val: unknown) => {
        if (typeof val === 'string') return val || '{}';
        if (val && typeof val === 'object') return JSON.stringify(val, null, 2);
        return '{}';
      };
      setWebhook({
        ...(res && typeof res === 'object' ? res : {}),
        enabled: Boolean(res?.enabled),
        url: res?.url || '',
        method: res?.method || 'POST',
        headers: toJsonStr(res?.headers),
        body: toJsonStr(res?.body),
      });
      setWebhookStatus('loaded');
    } catch (e: unknown) {
      if (gen !== webhookGenRef.current) return;
      setWebhookStatus('error');
      setWebhookError(e instanceof Error ? e.message : 'Failed to load webhook settings');
    }
  }, [jwt, apiBase, openSettings?.enableWebhook]);

  const loadS3Files = useCallback(async () => {
    const gen = ++s3GenRef.current;
    if (!jwt || !openSettings?.isS3Enabled) {
      setS3Files([]);
      setS3Error('');
      return;
    }
    setS3Loading(true);
    setS3Error('');
    try {
      const res = await tempMailApi.listS3Attachments(apiCfgRef.current);
      if (gen !== s3GenRef.current) return;
      setS3Files(res?.results || []);
    } catch (e: unknown) {
      if (gen !== s3GenRef.current) return;
      setS3Error(e instanceof Error ? e.message : 'Failed to load S3 attachments');
    } finally {
      if (gen === s3GenRef.current) setS3Loading(false);
    }
  }, [jwt, apiBase, openSettings?.isS3Enabled]);

  useEffect(() => {
    loadAutoReply();
  }, [loadAutoReply]);

  useEffect(() => {
    loadWebhook();
  }, [loadWebhook]);

  useEffect(() => {
    loadS3Files();
  }, [loadS3Files]);

  const handleChangePassword = async () => {
    if (!newPassword.trim() || changingPassword) return;
    const gen = ++passGenRef.current;
    const targetJwt = jwt;
    setChangingPassword(true);
    try {
      await tempMailApi.changeAddressPassword(apiCfgRef.current, newPassword.trim());
      if (gen !== passGenRef.current || apiCfgRef.current.jwt !== targetJwt) return;
      setNewPassword('');
      onToast(lang === 'zh' ? '邮箱密码修改成功' : 'Mailbox password updated');
    } catch (e: unknown) {
      if (gen !== passGenRef.current || apiCfgRef.current.jwt !== targetJwt) return;
      onToast(e instanceof Error ? e.message : 'Update failed');
    } finally {
      if (gen === passGenRef.current) setChangingPassword(false);
    }
  };

  return (
    <div className="stage-scroll">
      <div className="stage-container" style={{ maxWidth: 860 }}>
        <h2 style={{ fontSize: 22, fontWeight: 700 }}>{lang === 'zh' ? '偏好与邮箱设置' : 'Settings'}</h2>

        {/* Appearance */}
        <MiuixCard>
          <div className="miuix-pref-row">
            <div>
              <div style={{ fontWeight: 600, fontSize: 15.5 }}>{lang === 'zh' ? '外观模式' : 'Theme'}</div>
              <div style={{ fontSize: 13.5, color: 'var(--miuix-on-surface-summary)', marginTop: 3 }}>
                {lang === 'zh' ? '支持浅色、深色或跟随系统自动切换' : 'Light, dark, or follow OS'}
              </div>
            </div>
            <div className="miuix-segmented">
              {(['system', 'light', 'dark'] as ThemeMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={`miuix-segmented-btn ${themeMode === mode ? 'active' : ''}`}
                  onClick={() => onChangeTheme(mode)}
                >
                  {mode === 'system'
                    ? lang === 'zh' ? '系统' : 'System'
                    : mode === 'light'
                    ? lang === 'zh' ? '浅色' : 'Light'
                    : lang === 'zh' ? '深色' : 'Dark'}
                </button>
              ))}
            </div>
          </div>

          <div className="miuix-pref-row">
            <div>
              <div style={{ fontWeight: 600, fontSize: 15.5 }}>{lang === 'zh' ? '界面语言' : 'Language'}</div>
            </div>
            <div className="miuix-segmented">
              <button
                type="button"
                className={`miuix-segmented-btn ${lang === 'zh' ? 'active' : ''}`}
                onClick={() => onChangeLang('zh')}
              >
                中文
              </button>
              <button
                type="button"
                className={`miuix-segmented-btn ${lang === 'en' ? 'active' : ''}`}
                onClick={() => onChangeLang('en')}
              >
                English
              </button>
            </div>
          </div>
          <div className="miuix-pref-row">
            <div>
              <div style={{ fontWeight: 600, fontSize: 15.5 }}>{lang === 'zh' ? '自动加载外部图片' : 'Auto-load Remote Images'}</div>
              <div style={{ fontSize: 13.5, color: 'var(--miuix-on-surface-summary)', marginTop: 3 }}>
                {lang === 'zh' ? '关闭后将默认拦截邮件远程图片以保护隐私，可在单封邮件中手动放行' : 'Disable to block remote images by default and load per email'}
              </div>
            </div>
            <MiuixSwitch checked={autoLoadRemoteImages} onChange={onChangeAutoLoadRemoteImages} />
          </div>
        </MiuixCard>

        {/* Mailbox Credential & Password */}
        {address && (
          <MiuixCard>
            <div className="miuix-pref-row" style={{ flexWrap: 'wrap' }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 15.5 }}>{lang === 'zh' ? '当前邮箱凭证 (JWT)' : 'Current Mailbox JWT'}</div>
                <div style={{ fontSize: 14, color: 'var(--miuix-on-surface-summary)', marginTop: 3 }}>
                  {address}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="miuix-btn miuix-btn-outline miuix-btn-sm"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(`${window.location.origin}/?jwt=${encodeURIComponent(jwt)}`);
                      onToast(lang === 'zh' ? '已复制快捷登录链接' : 'Login link copied');
                    } catch {
                      onToast(lang === 'zh' ? '复制失败，请手动复制' : 'Copy failed');
                    }
                  }}
                >
                  <Link2 size={14} />
                  {lang === 'zh' ? '复制链接' : 'Copy Link'}
                </button>
                <button
                  type="button"
                  className="miuix-btn miuix-btn-outline miuix-btn-sm"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(jwt);
                      onToast(lang === 'zh' ? '已复制 JWT' : 'JWT copied');
                    } catch {
                      onToast(lang === 'zh' ? '复制失败，请手动复制' : 'Copy failed');
                    }
                  }}
                >
                  <Copy size={14} />
                  {lang === 'zh' ? '复制 JWT' : 'Copy JWT'}
                </button>
                <button
                  type="button"
                  className="miuix-btn miuix-btn-outline miuix-btn-sm"
                  onClick={onLogoutMailbox}
                >
                  <LogOut size={14} />
                  {lang === 'zh' ? '退出邮箱' : 'Sign Out'}
                </button>
              </div>
            </div>

            {openSettings?.enableAddressPassword && (
              <div className="miuix-pref-row" style={{ flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 15.5 }}>{lang === 'zh' ? '修改邮箱密码' : 'Change Mailbox Password'}</div>
                  <div style={{ fontSize: 13.5, color: 'var(--miuix-on-surface-summary)', marginTop: 3 }}>
                    {lang === 'zh' ? '可用于下次直接通过邮箱+密码登录' : 'Used for email + password login'}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    className="miuix-input"
                    type="password"
                    autoComplete="new-password"
                    style={{ width: 210, height: 36, minHeight: 36, padding: '0 12px' }}
                    placeholder={lang === 'zh' ? '输入新密码' : 'New password'}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    className="miuix-btn miuix-btn-primary miuix-btn-sm"
                    disabled={changingPassword || !newPassword.trim()}
                    onClick={handleChangePassword}
                  >
                    <KeyRound size={14} />
                    {changingPassword ? '...' : lang === 'zh' ? '更新' : 'Update'}
                  </button>
                </div>
              </div>
            )}

            {openSettings?.enableUserDeleteEmail && (
              <div className="miuix-pref-row" style={{ flexWrap: 'wrap' }}>
                <div style={{ fontWeight: 600, fontSize: 15.5 }}>{lang === 'zh' ? '危险操作' : 'Danger Zone'}</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="miuix-btn miuix-btn-outline miuix-btn-sm" onClick={onClearInbox}>
                    {lang === 'zh' ? '清空收件箱' : 'Clear Inbox'}
                  </button>
                  <button type="button" className="miuix-btn miuix-btn-outline miuix-btn-sm" onClick={onClearSent}>
                    {lang === 'zh' ? '清空发件箱' : 'Clear Sent'}
                  </button>
                  <button type="button" className="miuix-btn miuix-btn-danger miuix-btn-sm" onClick={onDeleteMailbox}>
                    <Trash2 size={13} />
                    {lang === 'zh' ? '删除邮箱' : 'Delete Mailbox'}
                  </button>
                </div>
              </div>
            )}
          </MiuixCard>
        )}

        {/* Auto Reply */}
        {address && openSettings?.enableAutoReply && (
          <MiuixCard padded>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <span style={{ fontWeight: 700, fontSize: 16 }}>{lang === 'zh' ? '自动回复' : 'Auto Reply'}</span>
              {autoReplyStatus === 'loaded' && (
                <MiuixSwitch checked={autoReply.enabled} onChange={(enabled) => setAutoReply({ ...autoReply, enabled })} />
              )}
            </div>
            {autoReplyStatus === 'loading' ? (
              <div style={{ fontSize: 13.5, color: 'var(--miuix-on-surface-summary)' }}>
                {lang === 'zh' ? '正在加载自动回复配置...' : 'Loading auto-reply settings...'}
              </div>
            ) : autoReplyStatus === 'error' ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ fontSize: 13.5, color: 'var(--miuix-error)' }}>
                  {lang === 'zh' ? `加载失败：${autoReplyError}` : `Failed to load: ${autoReplyError}`}
                </div>
                <button type="button" className="miuix-btn miuix-btn-outline miuix-btn-sm" onClick={loadAutoReply}>
                  <RefreshCw size={13} />
                  {lang === 'zh' ? '重试加载' : 'Retry'}
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <input
                  className="miuix-input"
                  disabled={autoReplyStatus !== 'loaded'}
                  placeholder={lang === 'zh' ? '自动回复发件人名称（可选）' : 'Sender display name (optional)'}
                  value={autoReply.name}
                  onChange={(e) => setAutoReply({ ...autoReply, name: e.target.value })}
                />
                <input
                  className="miuix-input"
                  disabled={autoReplyStatus !== 'loaded'}
                  placeholder={lang === 'zh' ? '发件人过滤（留空匹配全部，支持 /regex/）' : 'Source filter (blank = all)'}
                  value={autoReply.source_prefix}
                  onChange={(e) => setAutoReply({ ...autoReply, source_prefix: e.target.value })}
                />
                <input
                  className="miuix-input"
                  disabled={autoReplyStatus !== 'loaded'}
                  maxLength={255}
                  placeholder={lang === 'zh' ? '回复主题（最多 255 字符）' : 'Reply subject (max 255 chars)'}
                  value={autoReply.subject}
                  onChange={(e) => setAutoReply({ ...autoReply, subject: e.target.value })}
                />
                <div>
                  <textarea
                    className="miuix-textarea"
                    disabled={autoReplyStatus !== 'loaded'}
                    maxLength={255}
                    style={{ minHeight: 88 }}
                    placeholder={lang === 'zh' ? '自动回复内容（最多 255 字符）' : 'Auto-reply message (max 255 chars)'}
                    value={autoReply.message}
                    onChange={(e) => setAutoReply({ ...autoReply, message: e.target.value })}
                  />
                  {autoReply.message.length > 200 && (
                    <div className="miuix-tabular" style={{ fontSize: 12, color: 'var(--miuix-on-surface-summary)', textAlign: 'right', marginTop: 4 }}>
                      {autoReply.message.length} / 255
                    </div>
                  )}
                </div>
                <div>
                  <button
                    type="button"
                    className="miuix-btn miuix-btn-primary miuix-btn-sm"
                    disabled={autoReplyStatus !== 'loaded' || savingAutoReply}
                    onClick={async () => {
                      if (savingAutoReply) return;
                      const gen = autoReplyGenRef.current;
                      setSavingAutoReply(true);
                      try {
                        await tempMailApi.saveAutoReply(apiCfgRef.current, autoReply);
                        if (gen !== autoReplyGenRef.current) return;
                        onToast(lang === 'zh' ? '已保存自动回复' : 'Saved');
                      } catch (e: unknown) {
                        if (gen !== autoReplyGenRef.current) return;
                        onToast(e instanceof Error ? e.message : 'Save failed');
                      } finally {
                        if (gen === autoReplyGenRef.current) setSavingAutoReply(false);
                      }
                    }}
                  >
                    <Save size={13} />
                    {savingAutoReply ? '...' : lang === 'zh' ? '保存' : 'Save'}
                  </button>
                </div>
              </div>
            )}
          </MiuixCard>
        )}

        {/* Webhook */}
        {address && openSettings?.enableWebhook && (
          <MiuixCard padded>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <span style={{ fontWeight: 700, fontSize: 16 }}>Webhook</span>
              {webhookStatus === 'loaded' && (
                <MiuixSwitch checked={webhook.enabled} onChange={(enabled) => setWebhook((prev) => ({ ...prev, enabled }))} />
              )}
            </div>
            {webhookStatus === 'loading' ? (
              <div style={{ fontSize: 13.5, color: 'var(--miuix-on-surface-summary)' }}>
                {lang === 'zh' ? '正在加载 Webhook 配置...' : 'Loading webhook settings...'}
              </div>
            ) : webhookStatus === 'error' ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ fontSize: 13.5, color: 'var(--miuix-error)' }}>
                  {lang === 'zh' ? `加载失败：${webhookError}` : `Failed to load: ${webhookError}`}
                </div>
                <button type="button" className="miuix-btn miuix-btn-outline miuix-btn-sm" onClick={loadWebhook}>
                  <RefreshCw size={13} />
                  {lang === 'zh' ? '重试加载' : 'Retry'}
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12.5, color: 'var(--miuix-on-surface-summary)' }}>
                    {lang === 'zh' ? '快速预设：' : 'Presets:'}
                  </span>
                  {WEBHOOK_PRESETS.map((preset) => (
                    <button
                      key={preset.name}
                      type="button"
                      className="miuix-btn miuix-btn-outline miuix-btn-sm"
                      style={{ height: 28, fontSize: 12, padding: '0 9px' }}
                      disabled={webhookStatus !== 'loaded'}
                      onClick={() => {
                        setWebhook((prev) => ({ ...prev, ...preset.settings }));
                        onToast(lang === 'zh' ? `已填充 ${preset.name} 模板，请替换其中的 Key/Token` : `Applied ${preset.name} preset`);
                      }}
                    >
                      {preset.name}
                    </button>
                  ))}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr', gap: 8 }}>
                  <select
                    className="miuix-select"
                    disabled={webhookStatus !== 'loaded'}
                    value={webhook.method === 'PUT' ? 'PUT' : 'POST'}
                    onChange={(e) => setWebhook((prev) => ({ ...prev, method: e.target.value }))}
                  >
                    <option value="POST">POST</option>
                    <option value="PUT">PUT</option>
                  </select>
                  <input
                    className="miuix-input"
                    disabled={webhookStatus !== 'loaded'}
                    placeholder="https://example.com/webhook"
                    value={webhook.url}
                    onChange={(e) => setWebhook((prev) => ({ ...prev, url: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="miuix-label">Headers (JSON)</label>
                  <textarea
                    className="miuix-textarea miuix-mono"
                    disabled={webhookStatus !== 'loaded'}
                    style={{ minHeight: 72, fontSize: 12.5 }}
                    value={webhook.headers}
                    onChange={(e) => setWebhook((prev) => ({ ...prev, headers: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="miuix-label">Body (JSON / Template)</label>
                  <textarea
                    className="miuix-textarea miuix-mono"
                    disabled={webhookStatus !== 'loaded'}
                    style={{ minHeight: 96, fontSize: 12.5 }}
                    value={webhook.body}
                    onChange={(e) => setWebhook((prev) => ({ ...prev, body: e.target.value }))}
                  />
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="miuix-btn miuix-btn-primary miuix-btn-sm"
                    disabled={webhookStatus !== 'loaded' || savingWebhook}
                    onClick={async () => {
                      if (savingWebhook) return;
                      try {
                        const parsed = JSON.parse(webhook.headers || '{}');
                        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                          throw new Error('not object');
                        }
                      } catch {
                        onToast(lang === 'zh' ? 'Webhook Headers 必须是合法的 JSON 对象' : 'Webhook Headers must be a valid JSON object');
                        return;
                      }
                      const gen = webhookGenRef.current;
                      setSavingWebhook(true);
                      try {
                        await tempMailApi.saveWebhook(apiCfgRef.current, webhook);
                        if (gen !== webhookGenRef.current) return;
                        onToast(lang === 'zh' ? '已保存 Webhook' : 'Saved');
                      } catch (e: unknown) {
                        if (gen !== webhookGenRef.current) return;
                        onToast(e instanceof Error ? e.message : 'Save failed');
                      } finally {
                        if (gen === webhookGenRef.current) setSavingWebhook(false);
                      }
                    }}
                  >
                    <Save size={13} />
                    {savingWebhook ? '...' : lang === 'zh' ? '保存' : 'Save'}
                  </button>
                  <button
                    type="button"
                    className="miuix-btn miuix-btn-outline miuix-btn-sm"
                    disabled={webhookStatus !== 'loaded' || testingWebhook || !webhook.url.trim()}
                    onClick={async () => {
                      if (testingWebhook) return;
                      try {
                        const parsed = JSON.parse(webhook.headers || '{}');
                        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                          throw new Error('not object');
                        }
                      } catch {
                        onToast(lang === 'zh' ? 'Webhook Headers 必须是合法的 JSON 对象' : 'Webhook Headers must be a valid JSON object');
                        return;
                      }
                      const gen = webhookGenRef.current;
                      setTestingWebhook(true);
                      try {
                        await tempMailApi.testWebhook(apiCfgRef.current, webhook);
                        if (gen !== webhookGenRef.current) return;
                        onToast(lang === 'zh' ? 'Webhook 测试请求已发送成功' : 'Webhook test succeeded');
                      } catch (e: unknown) {
                        if (gen !== webhookGenRef.current) return;
                        onToast(e instanceof Error ? e.message : 'Webhook test failed');
                      } finally {
                        if (gen === webhookGenRef.current) setTestingWebhook(false);
                      }
                    }}
                  >
                    <Play size={13} />
                    {testingWebhook ? '...' : lang === 'zh' ? '测试 Webhook' : 'Test'}
                  </button>
                </div>
              </div>
            )}
          </MiuixCard>
        )}

        {/* S3 Attachments */}
        {address && openSettings?.isS3Enabled && (
          <MiuixCard padded>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <span style={{ fontWeight: 700, fontSize: 16, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <HardDrive size={16} />
                {lang === 'zh' ? 'S3 附件管理' : 'S3 Attachments'} ({s3Files.length})
              </span>
              <button
                type="button"
                className="miuix-btn miuix-btn-outline miuix-btn-sm"
                disabled={s3Loading}
                onClick={() => void loadS3Files()}
              >
                <RefreshCw size={13} />
                {lang === 'zh' ? '刷新' : 'Refresh'}
              </button>
            </div>
            {s3Loading ? (
              <div style={{ fontSize: 13.5, color: 'var(--miuix-on-surface-summary)' }}>
                {lang === 'zh' ? '正在加载 S3 附件列表...' : 'Loading S3 attachments...'}
              </div>
            ) : s3Error ? (
              <div style={{ fontSize: 13.5, color: 'var(--miuix-error)' }}>{s3Error}</div>
            ) : s3Files.length === 0 ? (
              <div style={{ fontSize: 13.5, color: 'var(--miuix-on-surface-summary)' }}>
                {lang === 'zh' ? '暂无已保存到 S3 的附件（可在阅读带附件的邮件时点击「存至 S3」）' : 'No S3 attachments yet'}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {s3Files.map((file) => (
                  <div
                    key={file.key}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '8px 12px',
                      borderRadius: 10,
                      background: 'var(--miuix-surface)',
                      border: '1px solid var(--miuix-border)',
                    }}
                  >
                    <span className="miuix-mono" style={{ fontSize: 13, wordBreak: 'break-all', flex: 1 }}>
                      {file.key}
                    </span>
                    <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="miuix-btn miuix-btn-outline miuix-btn-sm"
                        disabled={s3BusyKey === file.key}
                        onClick={async () => {
                          const gen = s3GenRef.current;
                          setS3BusyKey(file.key);
                          try {
                            const { url } = await tempMailApi.getS3AttachmentDownloadUrl(apiCfgRef.current, file.key);
                            if (gen !== s3GenRef.current) return;
                            if (!url || !/^https?:\/\//i.test(url)) {
                              throw new Error(lang === 'zh' ? '无效的下载链接' : 'Invalid download URL');
                            }
                            const win = window.open(url, '_blank', 'noopener,noreferrer');
                            if (!win) {
                              onToast(lang === 'zh' ? '浏览器拦截了弹窗，请允许弹窗后重试' : 'Popup blocked; please allow popups');
                            }
                          } catch (e: unknown) {
                            if (gen !== s3GenRef.current) return;
                            onToast(e instanceof Error ? e.message : 'Download failed');
                          } finally {
                            if (gen === s3GenRef.current) setS3BusyKey(null);
                          }
                        }}
                      >
                        <Download size={13} />
                        {lang === 'zh' ? '下载' : 'Download'}
                      </button>
                      <button
                        type="button"
                        className="miuix-btn miuix-btn-danger miuix-btn-sm"
                        disabled={s3BusyKey === file.key}
                        onClick={async () => {
                          if (!window.confirm(lang === 'zh' ? `确定删除 S3 附件 ${file.key}？` : `Delete ${file.key}?`)) return;
                          const gen = s3GenRef.current;
                          setS3BusyKey(file.key);
                          try {
                            await tempMailApi.deleteS3Attachment(apiCfgRef.current, file.key);
                            if (gen !== s3GenRef.current) return;
                            onToast(lang === 'zh' ? '已删除 S3 附件' : 'Deleted');
                            await loadS3Files();
                          } catch (e: unknown) {
                            if (gen !== s3GenRef.current) return;
                            onToast(e instanceof Error ? e.message : 'Delete failed');
                          } finally {
                            if (gen === s3GenRef.current) setS3BusyKey(null);
                          }
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </MiuixCard>
        )}

        {/* Advanced Connection */}
        <MiuixCard padded>
          <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 14 }}>
            {lang === 'zh' ? '连接配置（高级）' : 'Connection (Advanced)'}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>
              <label className="miuix-label">{lang === 'zh' ? '后端 API 地址' : 'API Base URL'}</label>
              <input
                className="miuix-input"
                placeholder={lang === 'zh' ? '留空默认使用当前域名同源代理（推荐）' : 'Leave blank for same-origin proxy (recommended)'}
                value={baseInput}
                onChange={(e) => {
                  const next = e.target.value;
                  const prevNorm = baseInput.trim().replace(/\/+$/, '');
                  const nextNorm = next.trim().replace(/\/+$/, '');
                  const currentNorm = apiBase.trim().replace(/\/+$/, '');
                  setBaseInput(next);
                  // Clear stale site password when switching to a different backend host
                  if (nextNorm !== currentNorm && prevNorm === currentNorm) {
                    setAuthInput('');
                  } else if (nextNorm === currentNorm) {
                    setAuthInput(siteAuth);
                  }
                }}
              />
            </div>
            <div>
              <label className="miuix-label">{lang === 'zh' ? '站点访问密码（如站点开启了密码保护）' : 'Site Password (x-custom-auth)'}</label>
              <input
                className="miuix-input"
                type="password"
                placeholder="Optional"
                value={authInput}
                onChange={(e) => setAuthInput(e.target.value)}
              />
            </div>
            <div>
              <button
                type="button"
                className="miuix-btn miuix-btn-dark miuix-btn-sm"
                onClick={() => onSaveConnection(baseInput.trim(), authInput)}
              >
                <Save size={13} />
                {lang === 'zh' ? '保存连接' : 'Save Connection'}
              </button>
            </div>
          </div>
        </MiuixCard>
      </div>
    </div>
  );
}
