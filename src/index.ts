import { Hono, type Context } from 'hono';
import { Innertube, YTNodes } from 'youtubei.js';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = new Hono();
const sessionCookieName = 'yourtube_session';
const sessionLifetimeSeconds = 8 * 60 * 60;
let innertubePromise: ReturnType<typeof Innertube.create> | undefined;

const searchTypes = ['video', 'channel', 'playlist'] as const;
const uploadDates = ['all', 'today', 'week', 'month', 'year'] as const;
const durations = ['all', 'under_three_mins', 'three_to_twenty_mins', 'over_twenty_mins'] as const;
const priorities = ['relevance', 'popularity'] as const;
const pageSize = 24;
const cursorLifetimeMs = 30 * 60 * 1000;

interface AuthConfiguration {
  username: string;
  password: string;
  jwtSecret: string;
}

function getAuthConfiguration(): AuthConfiguration | null {
  const { APP_USERNAME, APP_PASSWORD, JWT_SECRET } = process.env;
  if (!APP_USERNAME || !APP_PASSWORD || !JWT_SECRET || Buffer.byteLength(JWT_SECRET) < 32) {
    return null;
  }
  return { username: APP_USERNAME, password: APP_PASSWORD, jwtSecret: JWT_SECRET };
}

function safeEqual(left: string, right: string) {
  return timingSafeEqual(
    createHash('sha256').update(left).digest(),
    createHash('sha256').update(right).digest(),
  );
}

function signSession(username: string, secret: string) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({
    sub: username,
    iat: now,
    exp: now + sessionLifetimeSeconds,
  })).toString('base64url');
  const unsignedToken = `${header}.${payload}`;
  const signature = createHmac('sha256', secret).update(unsignedToken).digest('base64url');
  return `${unsignedToken}.${signature}`;
}

function isValidSession(token: string | undefined, config: AuthConfiguration) {
  if (!token) return false;
  const [headerPart, payloadPart, signaturePart, extraPart] = token.split('.');
  if (!headerPart || !payloadPart || !signaturePart || extraPart !== undefined) return false;

  const unsignedToken = `${headerPart}.${payloadPart}`;
  const expectedSignature = createHmac('sha256', config.jwtSecret).update(unsignedToken).digest();
  const receivedSignature = Buffer.from(signaturePart, 'base64url');
  if (
    receivedSignature.length !== expectedSignature.length ||
    !timingSafeEqual(receivedSignature, expectedSignature)
  ) {
    return false;
  }

  try {
    const header = JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8')) as { alg?: unknown };
    const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as {
      sub?: unknown;
      exp?: unknown;
    };
    return header.alg === 'HS256'
      && payload.sub === config.username
      && typeof payload.exp === 'number'
      && payload.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

function getSessionToken(cookieHeader: string | undefined) {
  const sessionCookie = cookieHeader
    ?.split(';')
    .map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith(`${sessionCookieName}=`));
  return sessionCookie?.slice(sessionCookieName.length + 1);
}

function getSafeNextPath(value: string | undefined) {
  if (!value || value.includes('\\')) return '/';
  const base = new URL('http://localhost');
  try {
    const destination = new URL(value, base);
    return destination.origin === base.origin
      ? `${destination.pathname}${destination.search}${destination.hash}`
      : '/';
  } catch {
    return '/';
  }
}

function getLoginHtml(nextPath: string, errorMessage = '') {
  const error = errorMessage
    ? `<p class="error" role="alert">${escapeHtml(errorMessage)}</p>`
    : '';
  return `<!doctype html>
<html lang="ja">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex,nofollow">
    <title>ログイン - YourTube</title>
    <style>
      :root{color-scheme:dark;font-family:Arial,"Noto Sans JP",sans-serif;background:#0f0f0f;color:#f1f1f1}
      *{box-sizing:border-box}body{min-height:100vh;margin:0;display:grid;place-items:center;padding:24px}
      main{width:min(100%,400px);padding:36px;border:1px solid #303030;border-radius:16px;background:#181818}
      h1{margin:0 0 8px;font-size:26px}p{color:#aaa;line-height:1.6}
      label{display:block;margin:20px 0 8px;font-size:14px}input{width:100%;padding:12px;border:1px solid #444;border-radius:8px;background:#0f0f0f;color:#f1f1f1;font:inherit}
      button{width:100%;margin-top:24px;padding:12px;border:0;border-radius:8px;background:#ff0033;color:#fff;font:inherit;font-weight:700;cursor:pointer}
      .error{color:#ff8585}.brand{margin-bottom:28px;color:#ff0033;font-weight:700;letter-spacing:.04em}
    </style>
  </head>
  <body>
    <main>
      <div class="brand">▶ YourTube</div>
      <h1>ログイン</h1>
      <p>続けるにはユーザー名とパスワードを入力してください。</p>
      ${error}
      <form method="post" action="/api/auth/login">
        <input type="hidden" name="next" value="${escapeHtml(nextPath)}">
        <label for="username">ユーザー名</label>
        <input id="username" name="username" type="text" autocomplete="username" required maxlength="256" autofocus>
        <label for="password">パスワード</label>
        <input id="password" name="password" type="password" autocomplete="current-password" required maxlength="1024">
        <button type="submit">ログイン</button>
      </form>
    </main>
  </body>
</html>`;
}

function getSessionCookie(token: string, secure: boolean) {
  return `${sessionCookieName}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionLifetimeSeconds}${secure ? '; Secure' : ''}`;
}

const clearSessionCookie = `${sessionCookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;

app.use('*', async (c, next) => {
  const requestUrl = new URL(c.req.url);
  if (
    requestUrl.pathname === '/login'
    || requestUrl.pathname === '/api/auth/login'
    || requestUrl.pathname === '/api/auth/logout'
  ) {
    await next();
    return;
  }

  const config = getAuthConfiguration();
  if (!config) {
    return c.text('Authentication is not configured. Set APP_USERNAME, APP_PASSWORD, and a 32-byte JWT_SECRET.', 503);
  }

  if (isValidSession(getSessionToken(c.req.header('cookie')), config)) {
    await next();
    return;
  }

  if (requestUrl.pathname.startsWith('/api/')) {
    return c.json({ error: 'ログインが必要です。' }, 401);
  }

  if (getSessionToken(c.req.header('cookie'))) c.header('Set-Cookie', clearSessionCookie);
  const currentPath = `${requestUrl.pathname}${requestUrl.search}`;
  return c.redirect(`/login?next=${encodeURIComponent(currentPath)}`, 302);
});

interface PageBatch<T> {
  items: T[];
  hasMore: boolean;
  next: () => Promise<PageBatch<T>>;
}

interface StoredContinuation {
  createdAt: number;
  type: string;
  next: () => Promise<PageBatch<unknown>>;
  pending?: Promise<{ type: string; items: unknown[]; nextCursor: string | null }>;
}

interface SerializedComment {
  id: string;
  text: string;
  author: string;
  avatar: string | null;
  publishedTime: string;
  likeCount: string;
  replyCount: string;
  hasReplies: boolean;
  pinned: boolean;
}

type YouTubeComments = Awaited<ReturnType<InstanceType<typeof Innertube>['getComments']>>;
type YouTubeCommentThread = YouTubeComments['contents'][number];
type YouTubeReplyContinuation = Awaited<ReturnType<YouTubeCommentThread['getContinuation']>>;

const continuations = new Map<string, StoredContinuation>();

function isOneOf<const T extends readonly string[]>(value: string, values: T): value is T[number] {
  return values.includes(value);
}

function getInnertube() {
  innertubePromise ??= Innertube.create().catch((error: unknown) => {
    innertubePromise = undefined;
    throw error;
  });
  return innertubePromise;
}

function formatDuration(value: string | null | undefined) {
  const text = value?.trim();
  if (!text || !/^\d+$/.test(text)) return text || null;

  const seconds = Number(text);
  if (!Number.isSafeInteger(seconds)) return text;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return hours
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
    : `${minutes}:${String(remainder).padStart(2, '0')}`;
}

function formatViewCount(value: string | null | undefined) {
  const text = value?.trim();
  if (!text || !/^\d+$/.test(text)) return text || null;

  const count = Number(text);
  return Number.isSafeInteger(count) && count >= 1000
    ? new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(count)
    : text;
}

function formatUploadDate(value: string | null | undefined) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(date);
}

function linkifyDescription(value: string) {
  const urlPattern = /https?:\/\/[^\s<>"']+/g;
  let html = '';
  let previousIndex = 0;
  for (const match of value.matchAll(urlPattern)) {
    const rawUrl = match[0];
    const url = rawUrl.replace(/[.,!?;:，。！？、）)\]]+$/u, '');
    if (!url) continue;
    const index = match.index ?? 0;
    html += escapeHtml(value.slice(previousIndex, index));
    html += `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`;
    html += escapeHtml(rawUrl.slice(url.length));
    previousIndex = index + rawUrl.length;
  }
  return html + escapeHtml(value.slice(previousIndex));
}

function emptyPage<T>(): PageBatch<T> {
  return { items: [], hasMore: false, next: async () => emptyPage<T>() };
}

function createPage<T>(items: T[], next?: () => Promise<PageBatch<T>>): PageBatch<T> {
  const pageItems = items.slice(0, pageSize);
  const remaining = items.slice(pageSize);
  const nextPage = remaining.length
    ? async () => createPage(remaining, next)
    : next;

  return {
    items: pageItems,
    hasMore: Boolean(nextPage),
    next: nextPage ?? (async () => emptyPage<T>()),
  };
}

function createFeedPage<
  TFeed extends { has_continuation: boolean; getContinuation(): Promise<TFeed> },
  TItem,
>(
  feed: TFeed,
  getItems: (feed: TFeed) => TItem[],
): PageBatch<TItem> {
  return createPage(
    getItems(feed),
    feed.has_continuation
      ? async () => createFeedPage(await feed.getContinuation(), getItems)
      : undefined,
  );
}

function serializeCommentThreads(threads: YouTubeCommentThread[]): SerializedComment[] {
  return threads.flatMap((thread) => {
    const comment = thread.comment;
    if (!comment) return [];

    return [{
      id: comment.comment_id,
      text: comment.content?.toString() ?? '',
      author: comment.author?.name ?? '不明なユーザー',
      avatar: comment.author?.best_thumbnail?.url ?? comment.creator_thumbnail_url ?? null,
      publishedTime: comment.published_time ?? '',
      likeCount: comment.like_count ?? '',
      replyCount: comment.reply_count ?? '',
      hasReplies: thread.has_replies,
      pinned: comment.is_pinned,
    }];
  });
}

function createCommentsPage(comments: YouTubeComments): PageBatch<SerializedComment> {
  return createPage(
    serializeCommentThreads(comments.contents),
    comments.has_continuation
      ? async () => createCommentsPage(await comments.getContinuation())
      : undefined,
  );
}

function createCommentReplyContinuationPage(
  continuation: YouTubeReplyContinuation,
): PageBatch<SerializedComment> {
  return createPage(
    serializeCommentThreads(continuation.replies),
    continuation.has_continuation
      ? async () => createCommentReplyContinuationPage(await continuation.getContinuation())
      : undefined,
  );
}

function createCommentRepliesPage(thread: YouTubeCommentThread): PageBatch<SerializedComment> {
  return createPage(
    serializeCommentThreads(thread.replies ?? []),
    thread.has_continuation
      ? async () => createCommentReplyContinuationPage(await thread.getContinuation())
      : undefined,
  );
}

function serializePage<T>(page: PageBatch<T>, type: string) {
  let nextCursor: string | null = null;
  if (page.hasMore) {
    const now = Date.now();
    for (const [cursor, continuation] of continuations) {
      if (now - continuation.createdAt > cursorLifetimeMs) continuations.delete(cursor);
    }
    while (continuations.size >= 500) {
      const oldest = continuations.keys().next().value;
      if (oldest === undefined) break;
      continuations.delete(oldest);
    }

    nextCursor = crypto.randomUUID();
    continuations.set(nextCursor, {
      createdAt: now,
      type,
      next: page.next as () => Promise<PageBatch<unknown>>,
    });
  }
  return { items: page.items, nextCursor };
}

async function continuePage(cursor: string) {
  const continuation = continuations.get(cursor);
  if (!continuation) return null;

  continuation.pending ??= continuation
    .next()
    .then((page) => {
      continuations.delete(cursor);
      return { type: continuation.type, ...serializePage(page, continuation.type) };
    })
    .catch((error: unknown) => {
      continuation.pending = undefined;
      throw error;
    });
  return continuation.pending;
}

interface ChannelFallback {
  channelId?: string | null;
  channel?: string | null;
  channelThumbnail?: string | null;
}

function serializeLockupVideo(video: YTNodes.LockupView, channelFallback?: ChannelFallback) {
  const rows = video.metadata?.metadata?.metadata_rows ?? [];
  const metadataParts = rows.flatMap((row) =>
    (row.metadata_parts ?? []).map((part) => part.text?.toString() ?? ''),
  );
  const thumbnail =
    video.content_image instanceof YTNodes.ThumbnailView
      ? video.content_image.image.at(-1)?.url
      : video.content_image instanceof YTNodes.CollectionThumbnailView
        ? video.content_image.primary_thumbnail?.image.at(-1)?.url
        : undefined;
  const channelImage =
    video.metadata?.image instanceof YTNodes.DecoratedAvatarView
      ? video.metadata.image.avatar?.image.at(-1)?.url
      : video.metadata?.image instanceof YTNodes.AvatarStackView
        ? video.metadata.image.avatars.at(0)?.image.at(-1)?.url
        : undefined;

  const rawDuration = video.duration.text || null;
  const viewParts = metadataParts.filter((part) => part && part !== rawDuration);

  return {
    videoId: video.content_id ?? '',
    title: video.metadata?.title?.toString() ?? '',
    channel: channelFallback?.channel ?? metadataParts[0] ?? '',
    channelId: channelFallback?.channelId ?? null,
    channelThumbnail: channelImage ?? channelFallback?.channelThumbnail ?? null,
    thumbnail: thumbnail ?? null,
    duration: formatDuration(rawDuration),
    views: viewParts.slice(-2).map((part) => formatViewCount(part)).filter(Boolean).join(' · ') || null,
  };
}

function serializePlaylistItem(
  playlist: YTNodes.LockupView | YTNodes.Playlist | YTNodes.GridPlaylist,
) {
  if (playlist instanceof YTNodes.LockupView) {
    const thumbnail =
      playlist.content_image instanceof YTNodes.ThumbnailView
        ? playlist.content_image.image.at(-1)?.url
        : playlist.content_image instanceof YTNodes.CollectionThumbnailView
          ? playlist.content_image.primary_thumbnail?.image.at(-1)?.url
          : undefined;
    const channel =
      playlist.metadata?.metadata?.metadata_rows
        .flatMap((row) => row.metadata_parts ?? [])
        .map((part) => part.text?.toString() ?? '')
        .find(Boolean) ?? '';

    return {
      playlistId: playlist.content_id ?? '',
      title: playlist.metadata?.title?.toString() ?? 'プレイリスト',
      channel,
      thumbnail: thumbnail ?? null,
      videoCount: '',
    };
  }

  return {
    playlistId: playlist.id,
    title: playlist.title.toString(),
    channel:
      playlist instanceof YTNodes.GridPlaylist
        ? playlist.author?.name ?? ''
        : 'name' in playlist.author
          ? playlist.author.name
          : playlist.author.toString(),
    thumbnail: playlist.thumbnails.at(-1)?.url ?? null,
    videoCount: playlist.video_count.toString(),
  };
}

type FeedEntry = ReturnType<typeof serializeVideo> | ReturnType<typeof serializePlaylistItem>;

function mixPlaylists<TVideo, TPlaylist>(videos: TVideo[], playlists: TPlaylist[]) {
  const mixed: Array<TVideo | TPlaylist> = [];
  let playlistIndex = 0;
  for (const [index, video] of videos.entries()) {
    mixed.push(video);
    if ((index + 1) % 6 === 0 && playlistIndex < playlists.length) {
      mixed.push(playlists[playlistIndex++]);
    }
  }
  mixed.push(...playlists.slice(playlistIndex));
  return mixed;
}

function createWatchNextPage<TInfo extends {
  wn_has_continuation: boolean;
  getWatchNextContinuation(): Promise<TInfo>;
}>(
  info: TInfo,
  getItems: (info: TInfo) => FeedEntry[],
): PageBatch<FeedEntry> {
  return createPage(
    getItems(info),
    info.wn_has_continuation
      ? async () => createWatchNextPage(await info.getWatchNextContinuation(), getItems)
      : undefined,
  );
}

function serializeVideo(
  video:
    | YTNodes.Video
    | YTNodes.GridVideo
    | YTNodes.CompactVideo
    | YTNodes.PlaylistVideo
    | YTNodes.LockupView,
  channelFallback?: ChannelFallback,
) {
  if (video instanceof YTNodes.LockupView) {
    return serializeLockupVideo(video, channelFallback);
  }

  const isPlaylistVideo = video instanceof YTNodes.PlaylistVideo;
  const isGridVideo = video instanceof YTNodes.GridVideo;
  const isRegularVideo = video instanceof YTNodes.Video;

  return {
    videoId: isPlaylistVideo ? video.id : video.video_id,
    title: video.title.toString(),
    channel: video.author.name,
    channelId: video.author.id,
    channelThumbnail: video.author.best_thumbnail?.url ?? channelFallback?.channelThumbnail ?? null,
    thumbnail: video.thumbnails.at(-1)?.url ?? null,
    duration: isPlaylistVideo
      ? formatDuration(video.duration.text)
      : isGridVideo
        ? formatDuration(video.duration?.toString())
        : isRegularVideo
          ? formatDuration(video.duration.text)
          : formatDuration(video.duration.text),
    views: isGridVideo
      ? formatViewCount(video.short_view_count.toString())
      : isPlaylistVideo
        ? null
        : formatViewCount(video.short_view_count?.toString()),
  };
}

interface SsrVideo {
  videoId: string;
  title: string;
  channel?: string | null;
  channelId?: string | null;
  channelThumbnail?: string | null;
  thumbnail?: string | null;
  duration?: string | null;
  views?: string | null;
  viewCount?: string | null;
  uploadDate?: string | null;
  description?: string | null;
}

interface SsrPlaylist {
  playlistId: string;
  title: string;
  channel?: string | null;
  thumbnail?: string | null;
  videoCount?: string | null;
}

interface SsrChannelResult {
  channelId: string;
  title: string;
  thumbnail?: string | null;
  subscribers?: string | null;
}

interface SsrPlaylistDetails {
  playlistId: string;
  title: string;
  channel?: string | null;
  description?: string | null;
  thumbnail?: string | null;
  videoCount?: string | null;
}

type SsrItem = SsrVideo | SsrPlaylist | SsrChannelResult;
type SsrRoute = 'home' | 'results' | 'channel' | 'playlist' | 'watch' | 'history' | 'settings';

interface SsrState {
  route: SsrRoute;
  pageTitle: string;
  status?: string;
  items?: SsrItem[];
  nextCursor?: string | null;
  searchQuery?: string;
  searchType?: string;
  prioritize?: string;
  uploadDate?: string;
  duration?: string;
  channel?: {
    channelId: string;
    title: string;
    description?: string | null;
    thumbnail?: string | null;
    subscribers?: string | null;
  };
  playlist?: SsrPlaylistDetails;
  video?: SsrVideo;
  playlistId?: string | null;
  relatedItems?: SsrItem[];
  relatedCursor?: string | null;
  watchPlaylist?: {
    title: string;
    items: SsrItem[];
    nextCursor?: string | null;
    status?: string;
  };
  relatedError?: boolean;
}

function escapeHtml(value: unknown) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return entities[character];
  });
}

function isSsrPlaylist(item: SsrItem): item is SsrPlaylist {
  return 'playlistId' in item;
}

function isSsrVideo(item: SsrItem): item is SsrVideo {
  return 'videoId' in item;
}

function isSsrChannel(item: SsrItem): item is SsrChannelResult {
  return 'channelId' in item && !('videoId' in item);
}

function renderSsrChannelCard(channel: SsrChannelResult) {
  const image = channel.thumbnail
    ? `<img src="${escapeHtml(channel.thumbnail)}" alt="" loading="lazy" />`
    : `<span class="channel-avatar-large" aria-hidden="true">${escapeHtml(channel.title.charAt(0) || '?')}</span>`;
  return `
    <a class="channel-result" href="/channel/${encodeURIComponent(channel.channelId)}" data-channel-id="${escapeHtml(channel.channelId)}">
      ${image}
      <span class="result-card-copy">
        <strong>${escapeHtml(channel.title)}</strong>
        <span>${escapeHtml(channel.subscribers || 'チャンネル')}</span>
      </span>
    </a>
  `;
}

function renderSsrVideo(video: SsrVideo, listId = '') {
  const channelUrl = video.channelId ? `/channel/${encodeURIComponent(video.channelId)}` : '';
  const watchUrl = `/watch?v=${encodeURIComponent(video.videoId)}${listId ? `&list=${encodeURIComponent(listId)}` : ''}`;
  const channelImage = video.channelThumbnail
    ? `<img src="${escapeHtml(video.channelThumbnail)}" alt="" loading="lazy" />`
    : escapeHtml(video.channel?.trim().charAt(0) || '?');
  const channelAvatar = channelUrl
    ? `<a class="channel-avatar channel-avatar-link" href="${escapeHtml(channelUrl)}" data-channel-id="${escapeHtml(video.channelId)}" aria-label="${escapeHtml(video.channel)} のチャンネル">${channelImage}</a>`
    : `<span class="channel-avatar" aria-hidden="true">${channelImage}</span>`;
  const channelName = channelUrl
    ? `<a class="card-channel channel-link" href="${escapeHtml(channelUrl)}" data-channel-id="${escapeHtml(video.channelId)}">${escapeHtml(video.channel)}</a>`
    : `<span class="card-channel">${escapeHtml(video.channel)}</span>`;
  const duration = video.duration
    ? `<span class="video-duration">${escapeHtml(video.duration)}</span>`
    : '';
  const details = [video.views, video.duration].filter(Boolean).join(' · ');
  const thumbnail = video.thumbnail
    ? `<img src="${escapeHtml(video.thumbnail)}" alt="" loading="lazy" />`
    : '<span class="thumbnail-fallback" aria-hidden="true"></span>';

  return `
    <article class="video-card">
      <a class="video-card-main" href="${escapeHtml(watchUrl)}" data-video-id="${escapeHtml(video.videoId)}" data-list-id="${escapeHtml(listId)}" aria-label="動画を再生: ${escapeHtml(video.title)}">
        <span class="thumbnail">${thumbnail}${duration}</span>
      </a>
      <span class="card-content">
        ${channelAvatar}
        <span class="card-copy">
          <a class="card-title video-title-button" href="${escapeHtml(watchUrl)}" data-video-id="${escapeHtml(video.videoId)}" data-list-id="${escapeHtml(listId)}">${escapeHtml(video.title)}</a>
          ${channelName}
          <span class="card-details">${escapeHtml(details)}</span>
        </span>
      </span>
    </article>
  `;
}

function renderSsrPlaylist(playlist: SsrPlaylist) {
  const image = playlist.thumbnail
    ? `<img src="${escapeHtml(playlist.thumbnail)}" alt="" loading="lazy" />`
    : '<span class="playlist-thumb-fallback" aria-hidden="true">再生リスト</span>';
  const count = formatSsrPlaylistCount(playlist.videoCount) ||
    (playlist.playlistId.startsWith('RD') ? '自動生成ミックス' : '公開プレイリスト');

  return `
    <a class="playlist-result" href="/playlist?list=${encodeURIComponent(playlist.playlistId)}" data-playlist-id="${escapeHtml(playlist.playlistId)}">
      <span class="playlist-result-thumb">
        ${image}
        <span class="playlist-result-badge">再生リスト</span>
      </span>
      <span class="playlist-result-copy">
        <strong>${escapeHtml(playlist.title)}</strong>
        <span class="playlist-result-channel">${escapeHtml(playlist.channel)}</span>
        <span class="playlist-result-count">${count}</span>
      </span>
    </a>
  `;
}

function formatSsrPlaylistCount(value: string | null | undefined) {
  if (!value) return '';
  const count = value.match(/[\d,.]+\s*[KMB]?/i)?.[0]?.trim();
  return count ? `${count} 本` : value;
}

function renderSsrCompactPlaylist(playlist: SsrPlaylist, sidebar = false) {
  const image = playlist.thumbnail
    ? `<img src="${escapeHtml(playlist.thumbnail)}" alt="" loading="lazy" />`
    : '<span class="playlist-thumb-fallback" aria-hidden="true">再生リスト</span>';
  const count = formatSsrPlaylistCount(playlist.videoCount) ||
    (playlist.playlistId.startsWith('RD') ? '自動生成ミックス' : '公開プレイリスト');
  return `
    <a class="playlist-entry${sidebar ? ' is-sidebar' : ''}" href="/playlist?list=${encodeURIComponent(playlist.playlistId)}" data-playlist-id="${escapeHtml(playlist.playlistId)}">
      <span class="playlist-entry-thumb">${image}</span>
      <span class="playlist-entry-copy">
        <strong>${escapeHtml(playlist.title)}</strong>
        <span class="playlist-entry-channel">${escapeHtml(playlist.channel)}</span>
        <span class="playlist-entry-count">${escapeHtml(count)}</span>
      </span>
    </a>
  `;
}

function renderSsrItem(item: SsrItem, listId = '') {
  if (isSsrPlaylist(item)) return renderSsrPlaylist(item);
  if (isSsrChannel(item)) return renderSsrChannelCard(item);
  return renderSsrVideo(item, listId);
}

function renderSsrRelated(item: SsrItem, listId = '', currentVideoId = '') {
  if (isSsrPlaylist(item)) return renderSsrCompactPlaylist(item, true);
  if (isSsrChannel(item)) return renderSsrChannelCard(item);
  const watchUrl = `/watch?v=${encodeURIComponent(item.videoId)}${listId ? `&list=${encodeURIComponent(listId)}` : ''}`;
  const thumbnail = item.thumbnail
    ? `<img src="${escapeHtml(item.thumbnail)}" alt="" loading="lazy" />`
    : '';
  const isCurrent = item.videoId === currentVideoId;
  return `
    <a class="next-video${isCurrent ? ' is-current' : ''}" href="${escapeHtml(watchUrl)}" data-video-id="${escapeHtml(item.videoId)}" data-list-id="${escapeHtml(listId)}"${isCurrent ? ' aria-current="true"' : ''}>
      <span class="next-thumbnail">${thumbnail}</span>
      <span class="next-copy">
        <span class="next-title">${escapeHtml(item.title)}</span>
        <span>${escapeHtml(item.channel)}</span>
        <span>${escapeHtml([item.views, item.duration].filter(Boolean).join(' · '))}</span>
      </span>
    </a>
  `;
}

function renderSsrPlaylistVideo(video: SsrVideo, playlistId: string, number: number) {
  const watchUrl = `/watch?v=${encodeURIComponent(video.videoId)}&list=${encodeURIComponent(playlistId)}`;
  const thumbnail = video.thumbnail
    ? `<img src="${escapeHtml(video.thumbnail)}" alt="" loading="lazy" />`
    : '<span class="thumbnail-fallback" aria-hidden="true"></span>';
  const duration = video.duration
    ? `<span class="video-duration">${escapeHtml(video.duration)}</span>`
    : '';
  const details = [video.views, video.duration].filter(Boolean).join(' · ');
  const channel = video.channelId
    ? `<a class="playlist-video-channel channel-link" href="/channel/${encodeURIComponent(video.channelId)}" data-channel-id="${escapeHtml(video.channelId)}">${escapeHtml(video.channel)}</a>`
    : `<span class="playlist-video-channel">${escapeHtml(video.channel)}</span>`;
  return `
    <article class="playlist-video-row">
      <a class="playlist-video-thumbnail" href="${escapeHtml(watchUrl)}" data-video-id="${escapeHtml(video.videoId)}" data-list-id="${escapeHtml(playlistId)}" aria-label="プレイリストの${number}番目: ${escapeHtml(video.title)}">${thumbnail}${duration}</a>
      <span class="playlist-video-copy">
        <a class="playlist-video-title" href="${escapeHtml(watchUrl)}" data-video-id="${escapeHtml(video.videoId)}" data-list-id="${escapeHtml(playlistId)}">${escapeHtml(video.title)}</a>
        ${channel}
        <span class="playlist-video-details">${escapeHtml(details)}</span>
      </span>
    </article>
  `;
}

function renderSsrChannel(channel: NonNullable<SsrState['channel']>, items: SsrItem[]) {
  const avatar = channel.thumbnail
    ? `<img class="entity-avatar" src="${escapeHtml(channel.thumbnail)}" alt="" />`
    : `<span class="entity-avatar entity-avatar-fallback">${escapeHtml(channel.title.charAt(0) || '?')}</span>`;
  return `
    <header class="entity-header">
      ${avatar}
      <div>
        <h1>${escapeHtml(channel.title)}</h1>
        <p class="entity-subtitle">${escapeHtml(channel.subscribers)}</p>
        <p class="entity-description">${escapeHtml(channel.description)}</p>
      </div>
    </header>
    <h2 class="entity-section-title">動画</h2>
    <div class="video-grid">${items.map((item) => renderSsrItem(item)).join('')}</div>
  `;
}

function renderSsrPlaylistPage(playlist: NonNullable<SsrState['playlist']>, items: SsrItem[]) {
  const image = playlist.thumbnail
    ? `<img class="playlist-result-image" src="${escapeHtml(playlist.thumbnail)}" alt="" />`
    : '<span class="playlist-thumb-fallback playlist-result-image" aria-hidden="true">再生リスト</span>';
  const summary = [playlist.channel, formatSsrPlaylistCount(playlist.videoCount)].filter(Boolean).join(' · ');
  const label = playlist.playlistId.startsWith('RD') ? '自動生成ミックス' : '公開プレイリスト';
  let videoNumber = 0;
  const visibleItems = items.filter(isSsrVideo);
  const renderedItems = visibleItems.map((item) => {
    return renderSsrPlaylistVideo(item, playlist.playlistId, ++videoNumber);
  }).join('');
  return `
    <div class="playlist-page-layout">
      <header class="playlist-page-header">
        ${image}
        <div class="playlist-page-copy">
          <p class="eyebrow">${label}</p>
          <h1>${escapeHtml(playlist.title)}</h1>
          <p class="entity-subtitle">${escapeHtml(summary)}</p>
          <p class="entity-description">${escapeHtml(playlist.description)}</p>
          ${visibleItems.length ? '<button class="entity-play-button" id="play-playlist" type="button">▶ すべて再生</button>' : ''}
        </div>
      </header>
      <div class="playlist-video-list">${renderedItems}</div>
    </div>
  `;
}

function renderSsrWatch(state: SsrState) {
  const video = state.video;
  if (!video) {
    return {
      title: '動画を開けませんでした',
      channel: '',
      description: '',
      descriptionMeta: '',
      descriptionHidden: 'hidden',
      descriptionToggleHidden: 'hidden',
      player: '',
      related: `<p class="related-message">${escapeHtml(state.status || '動画を開けませんでした。')}</p>`,
      playlistTitle: '再生リスト',
      playlistHref: '/playlist',
      playlistId: '',
      playlistHtml: '',
      playlistHidden: 'hidden',
      playerClass: '',
      playerHidden: 'hidden',
      miniTitle: '',
    };
  }

  const channelContent = video.channelThumbnail
    ? `<img class="channel-avatar" src="${escapeHtml(video.channelThumbnail)}" alt="" />`
    : `<span class="channel-avatar" aria-hidden="true">${escapeHtml(video.channel?.trim().charAt(0) || '?')}</span>`;
  const channel = video.channelId
    ? `<a class="watch-channel-link" href="/channel/${encodeURIComponent(video.channelId)}" data-channel-id="${escapeHtml(video.channelId)}">${channelContent}<span>${escapeHtml(video.channel)}</span></a>`
    : `<span class="watch-channel-link">${channelContent}<span>${escapeHtml(video.channel)}</span></span>`;
  const player = `
    <iframe id="youtube-player-frame" title="${escapeHtml(video.title)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>
  `;
  const description = video.description?.trim() ?? '';
  const descriptionMeta = [
    video.viewCount ? `${video.viewCount} 回視聴` : '',
    formatUploadDate(video.uploadDate) ?? '',
  ].filter(Boolean).join(' · ');
  const related = state.relatedItems?.length
    ? state.relatedItems.map((item) => renderSsrRelated(item, state.playlistId ?? '')).join('')
    : `<p class="related-message">${escapeHtml(state.status || '関連動画は見つかりませんでした。')}</p>`;
  const queueItems = (state.watchPlaylist?.items ?? []).filter((item) => 'videoId' in item);
  const playlistHtml = queueItems
    .map((item) => renderSsrRelated(item, state.playlistId ?? '', video.videoId))
    .join('');
  const queueHtml = playlistHtml || (state.watchPlaylist?.status
    ? `<p class="related-message">${escapeHtml(state.watchPlaylist.status)}</p>`
    : '');
  return {
    title: escapeHtml(video.title),
    channel,
    description: description ? linkifyDescription(description) : escapeHtml('概要欄はありません。'),
    descriptionMeta: escapeHtml(descriptionMeta),
    descriptionHidden: '',
    descriptionToggleHidden: description.length >= 200 ? '' : 'hidden',
    player,
    related,
    playlistTitle: escapeHtml(state.watchPlaylist?.title || '再生リスト'),
    playlistHref: state.playlistId ? `/playlist?list=${encodeURIComponent(state.playlistId)}` : '/playlist',
    playlistId: escapeHtml(state.playlistId || ''),
    playlistHtml: queueHtml,
    playlistHidden: state.playlistId ? '' : 'hidden',
    playerClass: 'is-watch',
    playerHidden: '',
    miniTitle: escapeHtml(video.title),
  };
}

function safeJson(value: unknown) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

async function getAppHtml(state: SsrState) {
  const templateParts = [
    ['HEADER', 'header'],
    ['SIDEBAR', 'sidebar'],
    ['SETTINGS_VIEW', 'settings'],
    ['FEED_VIEW', 'feed'],
    ['ENTITY_VIEW', 'entity'],
    ['WATCH_VIEW', 'watch'],
    ['PLAYER', 'player'],
  ] as const;
  const [layout, ...fragments] = await Promise.all([
    readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
    ...templateParts.map(([, name]) =>
      readFile(new URL(`../public/templates/${name}.html`, import.meta.url), 'utf8'),
    ),
  ]);
  let html = layout;
  for (const [[token], fragment] of templateParts.map((part, index) => [part, fragments[index]] as const)) {
    html = html.replaceAll(`{{${token}}}`, () => fragment);
  }
  const isFeed = state.route === 'home' || state.route === 'results' || state.route === 'history';
  const isEntity = state.route === 'channel' || state.route === 'playlist';
  const hasVideo = state.route === 'watch' && Boolean(state.video);
  const results = state.items ?? [];
  const watch = renderSsrWatch(state);
  const searchType = state.searchType ?? 'video';
  const prioritize = state.prioritize ?? 'relevance';
  const uploadDate = state.uploadDate ?? 'all';
  const duration = state.duration ?? 'all';
  const replacements: Record<string, string> = {
    '{{DOCUMENT_TITLE}}': `YourTube${state.pageTitle ? ` - ${escapeHtml(state.pageTitle)}` : ''}`,
    '{{SEARCH_QUERY}}': escapeHtml(state.searchQuery),
    '{{FILTER_HIDDEN}}': state.route === 'results' ? '' : 'hidden',
    '{{TYPE_VIDEO_SELECTED}}': searchType === 'video' ? 'selected' : '',
    '{{TYPE_CHANNEL_SELECTED}}': searchType === 'channel' ? 'selected' : '',
    '{{TYPE_PLAYLIST_SELECTED}}': searchType === 'playlist' ? 'selected' : '',
    '{{PRIORITIZE_RELEVANCE_SELECTED}}': prioritize === 'relevance' ? 'selected' : '',
    '{{PRIORITIZE_POPULARITY_SELECTED}}': prioritize === 'popularity' ? 'selected' : '',
    '{{UPLOAD_ALL_SELECTED}}': uploadDate === 'all' ? 'selected' : '',
    '{{UPLOAD_TODAY_SELECTED}}': uploadDate === 'today' ? 'selected' : '',
    '{{UPLOAD_WEEK_SELECTED}}': uploadDate === 'week' ? 'selected' : '',
    '{{UPLOAD_MONTH_SELECTED}}': uploadDate === 'month' ? 'selected' : '',
    '{{UPLOAD_YEAR_SELECTED}}': uploadDate === 'year' ? 'selected' : '',
    '{{DURATION_ALL_SELECTED}}': duration === 'all' ? 'selected' : '',
    '{{DURATION_UNDER_SELECTED}}': duration === 'under_three_mins' ? 'selected' : '',
    '{{DURATION_MID_SELECTED}}': duration === 'three_to_twenty_mins' ? 'selected' : '',
    '{{DURATION_OVER_SELECTED}}': duration === 'over_twenty_mins' ? 'selected' : '',
    '{{FEED_HIDDEN}}': isFeed || (state.route === 'watch' && !hasVideo) ? '' : 'hidden',
    '{{ENTITY_HIDDEN}}': isEntity ? '' : 'hidden',
    '{{WATCH_HIDDEN}}': hasVideo ? '' : 'hidden',
    '{{SETTINGS_HIDDEN}}': state.route === 'settings' ? '' : 'hidden',
    '{{PAGE_TITLE}}': escapeHtml(state.pageTitle),
    '{{RESULTS_COUNT}}': results.length ? `${results.length} 件` : '',
    '{{STATUS_CLASS}}': state.status ? 'is-visible' : '',
    '{{STATUS_TEXT}}': escapeHtml(state.status),
    '{{RESULTS_HTML}}': results.map((item) => renderSsrItem(item)).join(''),
    '{{ENTITY_STATUS_CLASS}}': state.status ? 'is-visible' : '',
    '{{ENTITY_STATUS}}': escapeHtml(state.status),
    '{{ENTITY_HTML}}': state.route === 'channel' && state.channel
      ? renderSsrChannel(state.channel, results)
      : state.route === 'playlist' && state.playlist
        ? renderSsrPlaylistPage(state.playlist, results)
        : '',
    '{{VIDEO_TITLE}}': watch.title,
    '{{VIDEO_CHANNEL}}': watch.channel,
    '{{VIDEO_DESCRIPTION}}': watch.description,
    '{{VIDEO_DESCRIPTION_META}}': watch.descriptionMeta,
    '{{DESCRIPTION_HIDDEN}}': watch.descriptionHidden,
    '{{DESCRIPTION_TOGGLE_HIDDEN}}': watch.descriptionToggleHidden,
    '{{PLAYLIST_SECTION_HIDDEN}}': watch.playlistHidden,
    '{{WATCH_PLAYLIST_TITLE}}': watch.playlistTitle,
    '{{WATCH_PLAYLIST_HREF}}': watch.playlistHref,
    '{{WATCH_PLAYLIST_ID}}': watch.playlistId,
    '{{WATCH_PLAYLIST_HTML}}': watch.playlistHtml,
    '{{RELATED_HTML}}': watch.related,
    '{{RETRY_RELATED_HIDDEN}}': state.relatedError ? '' : 'hidden',
    '{{PLAYER_CLASS}}': watch.playerClass,
    '{{PLAYER_HIDDEN}}': watch.playerHidden,
    '{{PLAYER_HTML}}': watch.player,
    '{{MINI_PLAYER_TITLE}}': watch.miniTitle,
    '{{INITIAL_STATE}}': safeJson(state),
  };
  for (const [token, value] of Object.entries(replacements)) {
    html = html.replaceAll(token, () => value);
  }
  return html;
}

async function fetchPageApi<T>(path: string, cookie: string | undefined): Promise<T> {
  const response = await app.request(path, { headers: cookie ? { cookie } : undefined });
  const payload = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error || 'ページのデータを取得できませんでした。');
  return payload;
}

app.get('/login', (c) => {
  if (!getAuthConfiguration()) {
    return c.text('Authentication is not configured. Set APP_USERNAME, APP_PASSWORD, and a 32-byte JWT_SECRET.', 503);
  }
  const nextPath = getSafeNextPath(c.req.query('next'));
  c.header('Cache-Control', 'no-store');
  return c.html(getLoginHtml(nextPath));
});

app.post('/api/auth/login', async (c) => {
  const config = getAuthConfiguration();
  if (!config) {
    return c.text('Authentication is not configured. Set APP_USERNAME, APP_PASSWORD, and a 32-byte JWT_SECRET.', 503);
  }

  const form = await c.req.formData();
  const username = String(form.get('username') ?? '');
  const password = String(form.get('password') ?? '');
  const nextPath = getSafeNextPath(String(form.get('next') ?? ''));
  if (
    username.length > 256
    || password.length > 1024
    || !safeEqual(username, config.username)
    || !safeEqual(password, config.password)
  ) {
    c.status(401);
    c.header('Cache-Control', 'no-store');
    return c.html(getLoginHtml(nextPath, 'ユーザー名またはパスワードが正しくありません。'));
  }

  c.header('Set-Cookie', getSessionCookie(signSession(username, config.jwtSecret), process.env.NODE_ENV === 'production'));
  c.header('Cache-Control', 'no-store');
  return c.redirect(nextPath, 303);
});

app.post('/api/auth/logout', (c) => {
  c.header('Set-Cookie', clearSessionCookie);
  c.header('Cache-Control', 'no-store');
  return c.redirect('/login', 303);
});

async function renderPage(c: Context, state: SsrState) {
  return c.html(await getAppHtml(state));
}

app.get('/', async (c) => {
  try {
    const page = await fetchPageApi<{ items: SsrItem[]; nextCursor: string | null }>(
      '/api/home',
      c.req.header('cookie'),
    );
    return renderPage(c, {
      route: 'home',
      pageTitle: 'おすすめ動画',
      status: page.items.length ? 'YouTubeの公開コンテンツから動画を表示しています。' : 'おすすめ動画が見つかりませんでした。',
      ...page,
    });
  } catch (error) {
    console.error('Could not render server-side home page:', error);
    return renderPage(c, {
      route: 'home',
      pageTitle: 'おすすめ動画',
      status: error instanceof Error ? error.message : 'おすすめ動画を読み込めませんでした。',
    });
  }
});

app.get('/watch', async (c) => {
  const videoId = c.req.query('v');
  const playlistId = c.req.query('list') ?? null;
  if (!videoId || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    return renderPage(c, {
      route: 'watch',
      pageTitle: '動画を開けませんでした',
      status: '有効な動画IDを指定してください。',
    });
  }

  try {
    const cookie = c.req.header('cookie');
    const videoResponse = await fetchPageApi<{ video: SsrVideo }>(
      `/api/video/${encodeURIComponent(videoId)}`,
      cookie,
    );
    const relatedPromise = fetchPageApi<{ items: SsrItem[]; nextCursor: string | null }>(
      `/api/related/${encodeURIComponent(videoId)}`,
      cookie,
    ).then((page) => ({ ...page, error: '' })).catch((error: unknown) => {
      console.error('Could not render related videos server-side:', error);
      return {
        items: [],
        nextCursor: null,
        error: error instanceof Error ? error.message : '関連動画を読み込めませんでした。',
      };
    });
    const playlistPromise = playlistId
      ? fetchPageApi<{
          playlist: SsrPlaylistDetails;
          items: SsrItem[];
        nextCursor: string | null;
        }>(`/api/playlist/${encodeURIComponent(playlistId)}`, cookie).catch((error: unknown) => {
          console.error('Could not render playlist queue server-side:', error);
          return {
            playlist: { playlistId, title: '再生リスト' },
            items: [],
            nextCursor: null,
            error: error instanceof Error ? error.message : '再生リストを読み込めませんでした。',
          };
        })
      : Promise.resolve(null);
    const [related, playlist] = await Promise.all([relatedPromise, playlistPromise]);
    const playlistVideos = playlist?.items.filter(isSsrVideo) ?? [];
    const queueItems = playlist && playlistVideos.some((item) => 'videoId' in item && item.videoId === videoId)
      ? playlistVideos
      : playlist
        ? [videoResponse.video, ...playlistVideos]
        : [];
    return renderPage(c, {
      route: 'watch',
      pageTitle: videoResponse.video.title,
      video: videoResponse.video,
      playlistId,
      relatedItems: related.items,
      relatedCursor: related.nextCursor,
      watchPlaylist: playlist
        ? {
            title: playlist.playlist.title,
            items: queueItems,
            nextCursor: playlist.nextCursor,
            status: 'error' in playlist ? playlist.error : '',
          }
        : undefined,
      status: related.error || (related.items.length ? '' : '関連動画は見つかりませんでした。'),
      relatedError: Boolean(related.error),
    });
  } catch (error) {
    console.error('Could not render server-side video page:', error);
    return renderPage(c, {
      route: 'watch',
      pageTitle: '動画を開けませんでした',
      status: error instanceof Error ? error.message : '動画を開けませんでした。',
    });
  }
});

app.get('/results', async (c) => {
  const searchQuery = (c.req.query('search_query') ?? c.req.query('q') ?? '').trim();
  const searchType = c.req.query('type') ?? 'video';
  const prioritize = c.req.query('prioritize') ?? 'relevance';
  const uploadDate = c.req.query('uploadDate') ?? 'all';
  const duration = c.req.query('duration') ?? 'all';
  const title = searchQuery ? `「${searchQuery}」の検索結果` : '検索結果';
  if (!searchQuery) {
    return renderPage(c, {
      route: 'results',
      pageTitle: title,
      searchQuery,
      searchType,
      prioritize,
      uploadDate,
      duration,
      status: '検索キーワードを入力してください。',
    });
  }

  try {
    const apiParams = new URLSearchParams({
      q: searchQuery,
      type: searchType,
      prioritize,
      uploadDate,
      duration,
    });
    const page = await fetchPageApi<{ type: string; items: SsrItem[]; nextCursor: string | null }>(
      `/api/search?${apiParams}`,
      c.req.header('cookie'),
    );
    return renderPage(c, {
      route: 'results',
      pageTitle: title,
      searchQuery,
      searchType: page.type,
      prioritize,
      uploadDate,
      duration,
      status: page.items.length
        ? page.type === 'channel'
          ? 'チャンネルを選ぶとページを表示します。'
          : page.type === 'playlist'
            ? 'プレイリストを選ぶと動画一覧を表示します。'
            : '動画を選ぶと再生できます。'
        : '結果が見つかりませんでした。別のキーワードを試してください。',
      ...page,
    });
  } catch (error) {
    console.error('Could not render server-side search results:', error);
    return renderPage(c, {
      route: 'results',
      pageTitle: title,
      searchQuery,
      searchType,
      prioritize,
      uploadDate,
      duration,
      status: error instanceof Error ? error.message : '検索結果を読み込めませんでした。',
    });
  }
});

app.get('/channel/:id', async (c) => {
  const channelId = c.req.param('id');
  if (!/^UC[A-Za-z0-9_-]{22}$/.test(channelId)) {
    return renderPage(c, {
      route: 'channel',
      pageTitle: 'チャンネル',
      status: '有効なチャンネルIDを指定してください。',
    });
  }

  try {
    const page = await fetchPageApi<{
      channel: NonNullable<SsrState['channel']>;
      items: SsrItem[];
      nextCursor: string | null;
    }>(`/api/channel/${encodeURIComponent(channelId)}`, c.req.header('cookie'));
    return renderPage(c, {
      route: 'channel',
      pageTitle: page.channel.title,
      status: page.items.length ? '' : 'このチャンネルに表示できる動画はありません。',
      ...page,
    });
  } catch (error) {
    console.error('Could not render server-side channel page:', error);
    return renderPage(c, {
      route: 'channel',
      pageTitle: 'チャンネル',
      status: error instanceof Error ? error.message : 'チャンネルを読み込めませんでした。',
    });
  }
});

app.get('/playlist', async (c) => {
  const playlistId = c.req.query('list') ?? '';
  if (!/^[A-Za-z0-9_-]{10,100}$/.test(playlistId)) {
    return renderPage(c, {
      route: 'playlist',
      pageTitle: 'プレイリスト',
      status: '有効なプレイリストIDを指定してください。',
    });
  }

  try {
    const page = await fetchPageApi<{
      playlist: NonNullable<SsrState['playlist']>;
      items: SsrItem[];
      nextCursor: string | null;
    }>(`/api/playlist/${encodeURIComponent(playlistId)}`, c.req.header('cookie'));
    return renderPage(c, {
      route: 'playlist',
      pageTitle: page.playlist.title,
      status: page.items.length ? '' : 'このプレイリストに表示できる動画はありません。',
      ...page,
    });
  } catch (error) {
    console.error('Could not render server-side playlist page:', error);
    return renderPage(c, {
      route: 'playlist',
      pageTitle: 'プレイリスト',
      status: error instanceof Error ? error.message : 'プレイリストを読み込めませんでした。',
    });
  }
});

app.get('/history', async (c) =>
  renderPage(c, { route: 'history', pageTitle: '再生履歴' }),
);

app.get('/settings', async (c) =>
  renderPage(c, { route: 'settings', pageTitle: '設定' }),
);

app.get('/assets/app.css', async (c) => {
  const css = await readFile(new URL('../public/app.css', import.meta.url), 'utf8');
  return c.body(css, 200, { 'Content-Type': 'text/css; charset=utf-8' });
});

app.get('/assets/app.js', async (c) => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  return c.body(js, 200, { 'Content-Type': 'text/javascript; charset=utf-8' });
});

app.get('/assets/favicon.svg', async (c) => {
  const icon = await readFile(new URL('../public/favicon.svg', import.meta.url), 'utf8');
  return c.body(icon, 200, { 'Content-Type': 'image/svg+xml; charset=utf-8' });
});

app.get('/api/home', async (c) => {
  const cursor = c.req.query('cursor');
  if (cursor) {
    try {
      const page = await continuePage(cursor);
      return page
        ? c.json(page)
        : c.json({ error: '続きの読み込み期限が切れました。もう一度最初から読み込んでください。' }, 410);
    } catch (error) {
      console.error('YouTube home continuation failed:', error);
      return c.json({ error: 'おすすめ動画の続きを取得できませんでした。' }, 502);
    }
  }

  try {
    const innertube = await getInnertube();
    let page: PageBatch<FeedEntry>;

    try {
      const feed = await innertube.getHomeFeed();
      const getItems = (currentFeed: typeof feed) => {
        const videos = currentFeed.videos
          .filterType(
            YTNodes.LockupView,
            YTNodes.Video,
            YTNodes.GridVideo,
            YTNodes.CompactVideo,
            YTNodes.PlaylistVideo,
          )
          .filter(
            (video) =>
              !(video instanceof YTNodes.LockupView) ||
              (video.content_type === 'VIDEO' && Boolean(video.content_id)),
          )
          .map((video) => serializeVideo(video));
        const playlists = currentFeed.playlists
          .filterType(YTNodes.LockupView, YTNodes.Playlist, YTNodes.GridPlaylist)
          .filter(
            (playlist) =>
              !(playlist instanceof YTNodes.LockupView) ||
              (playlist.content_type === 'PLAYLIST' && Boolean(playlist.content_id)),
          )
          .map((playlist) => serializePlaylistItem(playlist));
        return mixPlaylists(videos, playlists);
      };
      page = createFeedPage(feed, getItems);
    } catch (error) {
      console.warn('YouTube home feed unavailable; using popular search:', error);
      page = emptyPage();
    }

    if (page.items.length === 0 && !page.hasMore) {
      const search = await innertube.search('話題の動画', {
        type: 'video',
        prioritize: 'popularity',
      });
      const getItems = (currentSearch: typeof search) => {
        const videos = currentSearch.results
          .filterType(YTNodes.LockupView, YTNodes.Video, YTNodes.GridVideo, YTNodes.CompactVideo)
          .filter(
            (video) =>
              !(video instanceof YTNodes.LockupView) ||
              (video.content_type === 'VIDEO' && Boolean(video.content_id)),
          )
          .map((video) => serializeVideo(video));
        const playlists = currentSearch.results
          .filterType(YTNodes.LockupView)
          .filter(
            (item): item is YTNodes.LockupView & { content_id: string } =>
              item.content_type === 'PLAYLIST' && typeof item.content_id === 'string',
          )
          .map((playlist) => serializePlaylistItem(playlist));
        return mixPlaylists(videos, playlists);
      };
      page = createFeedPage(search, getItems);
    }

    return c.json({ type: 'video', ...serializePage(page, 'video') });
  } catch (error) {
    console.error('YouTube home recommendations failed:', error);
    return c.json(
      { error: 'おすすめ動画を取得できませんでした。時間をおいて再試行してください。' },
      502,
    );
  }
});

app.get('/api/search', async (c) => {
  const cursor = c.req.query('cursor');
  if (cursor) {
    try {
      const page = await continuePage(cursor);
      return page
        ? c.json(page)
        : c.json({ error: '続きの読み込み期限が切れました。もう一度検索してください。' }, 410);
    } catch (error) {
      console.error('YouTube search continuation failed:', error);
      return c.json({ error: '検索結果の続きを取得できませんでした。' }, 502);
    }
  }

  const query = c.req.query('q')?.trim();
  const type = c.req.query('type') ?? 'video';
  const uploadDate = c.req.query('uploadDate') ?? 'all';
  const duration = c.req.query('duration') ?? 'all';
  const prioritize = c.req.query('prioritize') ?? 'relevance';

  if (!query) {
    return c.json({ error: '検索キーワードを入力してください。' }, 400);
  }

  if (query.length > 100) {
    return c.json({ error: '検索キーワードは100文字以内で入力してください。' }, 400);
  }

  if (
    !isOneOf(type, searchTypes) ||
    !isOneOf(uploadDate, uploadDates) ||
    !isOneOf(duration, durations) ||
    !isOneOf(prioritize, priorities)
  ) {
    return c.json({ error: '検索フィルターの値が不正です。' }, 400);
  }

  try {
    const innertube = await getInnertube();
    const filters = {
      type,
      upload_date: uploadDate,
      duration,
      prioritize,
    };

    const search = await innertube.search(query, filters);
    if (type === 'video') {
      const getItems = (currentSearch: typeof search) =>
        currentSearch.results
          .filterType(YTNodes.LockupView, YTNodes.Video, YTNodes.GridVideo, YTNodes.CompactVideo)
          .filter(
            (video) =>
              !(video instanceof YTNodes.LockupView) ||
              (video.content_type === 'VIDEO' && Boolean(video.content_id)),
          )
          .map((video) => serializeVideo(video));
      return c.json({ type, ...serializePage(createFeedPage(search, getItems), type) });
    }

    if (type === 'channel') {
      const getItems = (currentSearch: typeof search) =>
        currentSearch.results
          .filterType(YTNodes.Channel, YTNodes.GridChannel)
          .map((channel) => ({
            channelId: channel.id,
            title: channel.author.name,
            thumbnail: channel.author.best_thumbnail?.url ?? null,
            subscribers:
              channel instanceof YTNodes.GridChannel
                ? channel.subscribers.toString()
                : channel.subscriber_count.toString(),
          }));
      return c.json({ type, ...serializePage(createFeedPage(search, getItems), type) });
    }

    const getItems = (currentSearch: typeof search) => {
      const lockupPlaylists = currentSearch.results
        .filterType(YTNodes.LockupView)
        .filter(
          (item): item is YTNodes.LockupView & { content_id: string } =>
            item.content_type === 'PLAYLIST' && typeof item.content_id === 'string',
        )
        .map((playlist) => {
          const thumbnail =
            playlist.content_image instanceof YTNodes.ThumbnailView
              ? playlist.content_image.image.at(-1)?.url
              : playlist.content_image instanceof YTNodes.CollectionThumbnailView
                ? playlist.content_image.primary_thumbnail?.image.at(-1)?.url
                : undefined;
          const channel =
            playlist.metadata?.metadata?.metadata_rows
              .flatMap((row) => row.metadata_parts ?? [])
              .map((part) => part.text?.toString() ?? '')
              .find(Boolean) ?? '';

          return {
            playlistId: playlist.content_id,
            title: playlist.metadata?.title?.toString() ?? 'プレイリスト',
            channel,
            thumbnail: thumbnail ?? null,
            videoCount: '',
          };
        });
      const legacyPlaylists = currentSearch.results
        .filterType(YTNodes.Playlist, YTNodes.GridPlaylist)
        .map((playlist) => ({
          playlistId: playlist.id,
          title: playlist.title.toString(),
          channel:
            playlist instanceof YTNodes.GridPlaylist
              ? playlist.author?.name ?? ''
              : 'name' in playlist.author
                ? playlist.author.name
                : playlist.author.toString(),
          thumbnail: playlist.thumbnails.at(-1)?.url ?? null,
          videoCount: playlist.video_count.toString(),
        }));
      return [...lockupPlaylists, ...legacyPlaylists];
    };
    return c.json({ type, ...serializePage(createFeedPage(search, getItems), type) });
  } catch (error) {
    console.error('YouTube search failed:', error);
    return c.json(
      { error: 'YouTubeから検索結果を取得できませんでした。時間をおいて再試行してください。' },
      502,
    );
  }
});

app.get('/api/related/:id', async (c) => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) {
    return c.json({ error: '有効な動画IDを指定してください。' }, 400);
  }

  const cursor = c.req.query('cursor');
  if (cursor) {
    try {
      const page = await continuePage(cursor);
      return page
        ? c.json(page)
        : c.json({ error: '関連動画の続きの読み込み期限が切れました。' }, 410);
    } catch (error) {
      console.error('YouTube related videos continuation failed:', error);
      return c.json({ error: '関連動画の続きを取得できませんでした。' }, 502);
    }
  }

  try {
    const innertube = await getInnertube();
    const info = await innertube.getInfo(id);
    const getItems = (currentInfo: typeof info): FeedEntry[] => {
      if (!currentInfo.watch_next_feed) return [];
      const entries = currentInfo.watch_next_feed
        .filterType(
          YTNodes.LockupView,
          YTNodes.Video,
          YTNodes.GridVideo,
          YTNodes.CompactVideo,
          YTNodes.Playlist,
          YTNodes.GridPlaylist,
        )
        .filter((item) => {
          if (item instanceof YTNodes.LockupView) {
            return (
              (item.content_type === 'VIDEO' && item.content_id !== id) ||
              (item.content_type === 'PLAYLIST' && Boolean(item.content_id))
            );
          }
          if (item instanceof YTNodes.Playlist || item instanceof YTNodes.GridPlaylist) return true;
          return item.video_id !== id;
        })
        .map((item) =>
          item instanceof YTNodes.LockupView && item.content_type === 'PLAYLIST'
            ? serializePlaylistItem(item)
            : item instanceof YTNodes.Playlist || item instanceof YTNodes.GridPlaylist
              ? serializePlaylistItem(item)
              : serializeVideo(item),
        );
      return entries;
    };

    return c.json({ ...serializePage(createWatchNextPage(info, getItems), 'video') });
  } catch (error) {
    console.error('YouTube related videos lookup failed:', error);
    return c.json(
      { error: '関連動画を取得できませんでした。時間をおいて再試行してください。' },
      502,
    );
  }
});

app.get('/api/video/:id', async (c) => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) {
    return c.json({ error: '有効な動画IDを指定してください。' }, 400);
  }

  try {
    const innertube = await getInnertube();
    const info = await innertube.getInfo(id);
    const basicInfo = info.basic_info;
    const owner = info.secondary_info?.owner;
    const infoDescription = info.secondary_info?.description.toString().trim();
    const basicDescription = basicInfo.short_description?.trim();
    const viewCount = basicInfo.view_count ? formatViewCount(String(basicInfo.view_count)) : null;
    return c.json({
      video: {
        videoId: id,
        title: basicInfo.title ?? id,
        channel: basicInfo.channel?.name ?? owner?.author.name ?? basicInfo.author ?? '',
        channelId: basicInfo.channel?.id ?? owner?.author.id ?? basicInfo.channel_id ?? null,
        channelThumbnail:
          owner?.avatar_stack?.avatars.at(0)?.image.at(-1)?.url ??
          owner?.author.best_thumbnail?.url ??
          null,
        thumbnail: basicInfo.thumbnail?.at(-1)?.url ?? null,
        duration: basicInfo.duration ? formatDuration(String(basicInfo.duration)) : null,
        views: viewCount,
        viewCount,
        uploadDate: basicInfo.upload_date ?? basicInfo.publish_date ?? null,
        description:
          (basicDescription && basicDescription !== 'N/A' ? basicDescription : null) ??
          (infoDescription && infoDescription !== 'N/A' ? infoDescription : ''),
      },
    });
  } catch (error) {
    console.error('YouTube video lookup failed:', error);
    return c.json(
      { error: '動画を取得できませんでした。公開動画IDを確認してください。' },
      502,
    );
  }
});

app.get('/api/video/:id/url', async (c) => {
  const id = c.req.param('id');

  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) {
    return c.json({ error: '有効な動画IDを指定してください。' }, 400);
  }

  try {
    const innertube = await getInnertube();
    const info = await innertube.getInfo(id);

    const progressiveFormats = info.streaming_data?.formats ?? [];
    const adaptiveFormats = info.streaming_data?.adaptive_formats ?? [];

    // 動画と音声を同時に持つ形式を優先し、MP4を選ぶ
    let format =
      progressiveFormats.find((item) =>
        item.mime_type?.includes('video/mp4') &&
        item.url,
      ) ??
      progressiveFormats.find((item) => item.url) ??
      adaptiveFormats.find((item) =>
        item.mime_type?.includes('video/mp4') &&
        item.has_video &&
        item.url,
      ) ??
      adaptiveFormats.find((item) => item.url);

    // URLが見つからない場合は、復号情報を持つ形式だけを試す
    if (!format?.url) {
      for (const candidate of [...progressiveFormats, ...adaptiveFormats]) {
        if (!candidate.url && (candidate.signature_cipher || candidate.cipher)) {
          const decipheredUrl = await candidate.decipher(innertube.session.player);
          if (decipheredUrl) {
            candidate.url = decipheredUrl;
          }
        }

        if (candidate.url) {
          format = candidate;
          break;
        }
      }
    }

    if (format?.url) {
      return c.json({
        videoId: id,
        googlevideoUrl: format.url,
      });
    }

    const hlsUrl = info.streaming_data?.hls_manifest_url;
    if (hlsUrl) {
      return c.json({
        videoId: id,
        hlsUrl,
      });
    }

    return c.json({
      videoId: id,
      embedUrl: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&playsinline=1`,
    });
  } catch (error) {
    console.error('YouTube video URL lookup failed:', error);

    return c.json({
      videoId: id,
      embedUrl: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&playsinline=1`,
    });
  }
});

app.get('/api/comments/:id', async (c) => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) {
    return c.json({ error: '有効な動画IDを指定してください。' }, 400);
  }

  const cursor = c.req.query('cursor');
  if (cursor) {
    try {
      const page = await continuePage(cursor);
      return page?.type === 'comments'
        ? c.json(page)
        : c.json({ error: 'コメントの続きの読み込み期限が切れました。' }, 410);
    } catch (error) {
      console.error('YouTube comment continuation failed:', error);
      return c.json({ error: 'コメントの続きを取得できませんでした。' }, 502);
    }
  }

  try {
    const innertube = await getInnertube();
    const comments = await innertube.getComments(id);
    const page = createCommentsPage(comments);
    return c.json({
      ...serializePage(page, 'comments'),
      count: comments.header?.count?.toString() ?? comments.header?.comments_count?.toString() ?? '',
    });
  } catch (error) {
    console.error('YouTube comments lookup failed:', error);
    return c.json(
      { error: 'コメントを取得できませんでした。コメントが無効な動画の可能性があります。' },
      502,
    );
  }
});

app.get('/api/comments/:videoId/:commentId/replies', async (c) => {
  const videoId = c.req.param('videoId');
  const commentId = c.req.param('commentId');
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId) || !/^[A-Za-z0-9_-]{5,200}$/.test(commentId)) {
    return c.json({ error: '有効な動画IDとコメントIDを指定してください。' }, 400);
  }

  const cursor = c.req.query('cursor');
  if (cursor) {
    try {
      const page = await continuePage(cursor);
      return page?.type === 'comment-replies'
        ? c.json(page)
        : c.json({ error: '返信の続きの読み込み期限が切れました。' }, 410);
    } catch (error) {
      console.error('YouTube comment reply continuation failed:', error);
      return c.json({ error: '返信の続きを取得できませんでした。' }, 502);
    }
  }

  try {
    const innertube = await getInnertube();
    const comments = await innertube.getComments(videoId, undefined, commentId);
    const thread = comments.contents.find((item) => item.comment?.comment_id === commentId);
    if (!thread) return c.json({ error: 'コメントが見つかりませんでした。' }, 404);
    if (!thread.has_replies) return c.json({ items: [], nextCursor: null });

    await thread.getReplies();
    return c.json(serializePage(createCommentRepliesPage(thread), 'comment-replies'));
  } catch (error) {
    console.error('YouTube comment replies lookup failed:', error);
    return c.json({ error: '返信を取得できませんでした。' }, 502);
  }
});

app.get('/api/channel/:id', async (c) => {
  const id = c.req.param('id');
  if (!/^UC[A-Za-z0-9_-]{22}$/.test(id)) {
    return c.json({ error: '有効なチャンネルIDを指定してください。' }, 400);
  }

  const cursor = c.req.query('cursor');
  if (cursor) {
    try {
      const page = await continuePage(cursor);
      return page
        ? c.json(page)
        : c.json({ error: '続きの読み込み期限が切れました。もう一度チャンネルを開いてください。' }, 410);
    } catch (error) {
      console.error('YouTube channel continuation failed:', error);
      return c.json({ error: 'チャンネル動画の続きを取得できませんでした。' }, 502);
    }
  }

  try {
    const innertube = await getInnertube();
    const channel = await innertube.getChannel(id);
    const videosPage = await channel.getVideos();
    const channelFallback = {
      channelId: id,
      channel: channel.metadata.title ?? channel.title ?? id,
      channelThumbnail: channel.metadata.avatar?.at(-1)?.url ?? null,
    };
    const page = createPage(
      videosPage.videos
        .filterType(YTNodes.LockupView)
        .filter((video) => video.content_type === 'VIDEO' && Boolean(video.content_id))
        .map((video) => serializeVideo(video, channelFallback)),
      videosPage.has_continuation
        ? async () =>
            createFeedPage(await videosPage.getContinuation(), (next) =>
              next.videos
                .filterType(YTNodes.LockupView)
                .filter((video) => video.content_type === 'VIDEO' && Boolean(video.content_id))
                .map((video) => serializeVideo(video, channelFallback)),
            )
        : undefined,
    );
    const header = channel.header;
    const headerMetadata =
      header instanceof YTNodes.PageHeader ? header.content?.metadata?.metadata_rows ?? [] : [];
    const headerText = headerMetadata
      .flatMap((row) => row.metadata_parts ?? [])
      .map((part) => part.text?.toString() ?? '');
    const subscriberCount = headerText.find((text) => /subscribers?|登録者/i.test(text));

    return c.json({
      channel: {
        channelId: id,
        title: channel.metadata.title ?? channel.title ?? id,
        description: channel.metadata.description ?? '',
        thumbnail: channel.metadata.avatar?.at(-1)?.url ?? null,
        subscribers:
          subscriberCount ??
          (header && 'subscribers' in header && header.subscribers ? String(header.subscribers) : null),
      },
      ...serializePage(page, 'video'),
    });
  } catch (error) {
    console.error('YouTube channel lookup failed:', error);
    return c.json(
      { error: 'チャンネルを取得できませんでした。公開チャンネルIDを確認してください。' },
      502,
    );
  }
});

app.get('/api/playlist/:id', async (c) => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9_-]{10,100}$/.test(id)) {
    return c.json({ error: '有効なプレイリストIDを指定してください。' }, 400);
  }

  const cursor = c.req.query('cursor');
  if (cursor) {
    try {
      const page = await continuePage(cursor);
      return page
        ? c.json(page)
        : c.json({ error: '続きの読み込み期限が切れました。もう一度プレイリストを開いてください。' }, 410);
    } catch (error) {
      console.error('YouTube playlist continuation failed:', error);
      return c.json({ error: 'プレイリストの続きを取得できませんでした。' }, 502);
    }
  }

  try {
    const innertube = await getInnertube();
    if (/^RD[A-Za-z0-9_-]{11}$/.test(id)) {
      const radioVideoId = id.slice(2);
      const info = await innertube.getInfo(radioVideoId);
      const owner = info.secondary_info?.owner;
      const getItems = (currentInfo: typeof info): FeedEntry[] => {
        if (!currentInfo.watch_next_feed) return [];
        return currentInfo.watch_next_feed
          .filterType(
            YTNodes.LockupView,
            YTNodes.Video,
            YTNodes.GridVideo,
            YTNodes.CompactVideo,
            YTNodes.Playlist,
            YTNodes.GridPlaylist,
          )
          .filter((item) => {
            if (item instanceof YTNodes.LockupView) {
              return (
                (item.content_type === 'VIDEO' && item.content_id !== radioVideoId) ||
                (item.content_type === 'PLAYLIST' && Boolean(item.content_id))
              );
            }
            if (item instanceof YTNodes.Playlist || item instanceof YTNodes.GridPlaylist) return true;
            return item.video_id !== radioVideoId;
          })
          .map((item) =>
            item instanceof YTNodes.LockupView && item.content_type === 'PLAYLIST'
              ? serializePlaylistItem(item)
              : item instanceof YTNodes.Playlist || item instanceof YTNodes.GridPlaylist
                ? serializePlaylistItem(item)
                : serializeVideo(item),
          );
      };
      const seed: ReturnType<typeof serializeVideo> = {
        videoId: radioVideoId,
        title: info.basic_info.title ?? radioVideoId,
        channel: info.basic_info.channel?.name ?? owner?.author.name ?? '',
        channelId: info.basic_info.channel?.id ?? owner?.author.id ?? null,
        channelThumbnail: owner?.author.best_thumbnail?.url ?? null,
        thumbnail: info.basic_info.thumbnail?.at(-1)?.url ?? null,
        duration: info.basic_info.duration ? formatDuration(String(info.basic_info.duration)) : null,
        views: info.basic_info.view_count ? formatViewCount(String(info.basic_info.view_count)) : null,
      };
      const page = createPage(
        [seed, ...getItems(info)],
        info.wn_has_continuation
          ? async () => createWatchNextPage(await info.getWatchNextContinuation(), getItems)
          : undefined,
      );

      return c.json({
        playlist: {
          playlistId: id,
          title: `ミックス - ${seed.title}`,
          channel: seed.channel,
          description: 'YouTubeが自動生成したミックスです。',
          thumbnail: seed.thumbnail,
          videoCount: '',
        },
        ...serializePage(page, 'video'),
      });
    }

    const playlist = await innertube.getPlaylist(id);
    const getItems = (currentPage: typeof playlist) => currentPage.items
        .filterType(YTNodes.LockupView)
        .filter((video) => video.content_type === 'VIDEO' && Boolean(video.content_id))
        .map((video) => serializeVideo(video));
    const page = createFeedPage(playlist, getItems);

    return c.json({
      playlist: {
        playlistId: id,
        title: playlist.info.title ?? playlist.info.subtitle?.toString() ?? 'プレイリスト',
        channel: playlist.info.author.name,
        description: playlist.info.description ?? '',
        thumbnail: playlist.info.thumbnails.at(-1)?.url ?? null,
        videoCount: playlist.info.total_items,
      },
      ...serializePage(page, 'video'),
    });
  } catch (error) {
    console.error('YouTube playlist lookup failed:', error);
    return c.json(
      { error: 'プレイリストを取得できませんでした。公開プレイリストIDを確認してください。' },
      502,
    );
  }
});

export { app };

const port = Number(process.env.PORT ?? 3000);

if (
  !('Bun' in globalThis)
  && process.argv[1]
  && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
      const body = request.method === 'GET' || request.method === 'HEAD'
        ? undefined
        : Buffer.from(await new Promise<Uint8Array>((resolveBody, rejectBody) => {
            const chunks: Buffer[] = [];
            request.on('data', (chunk: Buffer) => chunks.push(chunk));
            request.on('end', () => resolveBody(Buffer.concat(chunks)));
            request.on('error', rejectBody);
          }));
      const webRequest = new Request(url, {
        method: request.method,
        headers: request.headers as HeadersInit,
        body,
      });
      const webResponse = await app.fetch(webRequest);
      response.statusCode = webResponse.status;
      webResponse.headers.forEach((value, name) => response.setHeader(name, value));
      response.end(Buffer.from(await webResponse.arrayBuffer()));
    } catch (error) {
      console.error(error);
      response.statusCode = 500;
      response.end('Internal Server Error');
    }
  }).listen(port);
  console.log(`Server started at http://localhost:${port}`);
}

export default {
  port,
  fetch: app.fetch,
};
