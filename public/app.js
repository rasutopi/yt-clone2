const form = document.querySelector('#search-form');
const input = document.querySelector('#search-input');
const resultsElement = document.querySelector('#results');
const resultsTitle = document.querySelector('#results-title');
const resultsCount = document.querySelector('#results-count');
const statusElement = document.querySelector('#status');
const clearHistoryButton = document.querySelector('#clear-history');
const feedView = document.querySelector('#feed-view');
const watchView = document.querySelector('#watch-view');
const entityView = document.querySelector('#entity-view');
const entityContent = document.querySelector('#entity-content');
const entityStatus = document.querySelector('#entity-status');
const filterToolbar = document.querySelector('#filter-toolbar');
const searchType = document.querySelector('#search-type');
const playerElement = document.querySelector('#player');
const playerSlot = document.querySelector('#player-slot');
const persistentPlayer = document.querySelector('#persistent-player');
const miniPlayerTitle = document.querySelector('#mini-player-title');
const expandPlayerButton = document.querySelector('#expand-player');
const closePlayerButton = document.querySelector('#close-player');
const playerMetaElement = document.querySelector('#player-meta');
const historyStatusElement = document.querySelector('#history-status');
const videoDescriptionElement = document.querySelector('#video-description');
const videoDescriptionMeta = document.querySelector('#video-description-meta');
const videoDescriptionText = document.querySelector('#video-description-text');
const relatedVideosElement = document.querySelector('#related-videos');
const relatedLoadMoreStatus = document.querySelector('#related-load-more-status');
const relatedLoadMoreSentinel = document.querySelector('#related-load-more-sentinel');
const retryRelatedButton = document.querySelector('#retry-related');
const watchPlaylistSection = document.querySelector('#watch-playlist-section');
const watchPlaylistTitle = document.querySelector('#watch-playlist-title');
const watchPlaylistElement = document.querySelector('#watch-playlist');
const watchPlaylistStatus = document.querySelector('#watch-playlist-status');
const commentsStatus = document.querySelector('#comments-status');
const commentsList = document.querySelector('#comments-list');
const commentsCount = document.querySelector('#comments-count');
const commentsLoadMoreButton = document.querySelector('#comments-load-more');
const menuToggle = document.querySelector('#menu-toggle');
const settingsView = document.querySelector('#settings-view');
const streamingQualitySelect = document.querySelector('#streaming-quality');
const settingsStatus = document.querySelector('#settings-status');
const loadMoreRegion = document.querySelector('#load-more-region');
const loadMoreStatus = document.querySelector('#load-more-status');
const loadMoreSentinel = document.querySelector('#load-more-sentinel');
const retryLoadMoreButton = document.querySelector('#retry-load-more');
const historyKey = 'yourtube:watch-history:v1';

let currentResults = [];
let relatedResults = [];
let playlistResults = [];
let currentVideo;
let activePlaylistId = null;
let commentsResults = [];
let lastView = 'feed';
let activeRequest;
let entityRequestNumber = 0;
let homeRequestNumber = 0;
let relatedRequestNumber = 0;
let playlistRequestNumber = 0;
let commentsRequestNumber = 0;
let videoDetailsRequestNumber = 0;
let hasPlayerVideo = false;
let playlistNextCursor = null;
let playlistContinuationLoading = false;
let playlistContinuationRequestNumber = 0;
let lastEndedVideoId = null;
let youtubeIframeApiPromise;
let youtubePlayer;
let pagination;
let relatedPagination;
let commentsPagination;
let playbackQuality = 'low';
const loadMoreObserver = new IntersectionObserver(
  (entries) => {
    if (entries.some((entry) => entry.isIntersecting)) loadMore();
  },
  { rootMargin: '700px 0px' },
);
const relatedObserver = new IntersectionObserver(
  (entries) => {
    if (entries.some((entry) => entry.isIntersecting)) loadMoreRelated();
  },
  { rootMargin: '500px 0px' },
);
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => {
    const entities = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return entities[character];
  });
}

function formatUploadDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(date);
}

function linkifyDescription(value) {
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

async function requestJson(url) {
  const response = await fetch(url);
  const payload = await response.json();

  if (!response.ok) {
    throw new Error(payload.error || 'リクエストに失敗しました。');
  }
  return payload;
}

function getStreamingEmbedUrl(videoId, startAt = 0) {
  const params = new URLSearchParams({
    autoplay: '1',
    enablejsapi: '1',
    origin: window.location.origin,
    vq: playbackQuality === 'high' ? 'hd1080' : 'small',
  });
  if (startAt > 0) params.set('start', String(startAt));
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?${params}`;
}

function initializePlaybackSettings() {
  try {
    const savedQuality = window.localStorage.getItem('yourtube:streaming-quality:v1');
    if (savedQuality === 'low' || savedQuality === 'high') playbackQuality = savedQuality;
  } catch (error) {
    console.error('Could not load playback settings:', error);
    settingsStatus.textContent = '保存済みの再生設定を読み込めませんでした。既定の設定を使用します。';
  }
  streamingQualitySelect.value = playbackQuality;
}

function loadSelectedPlayer(video, startAt = 0) {
  destroyYouTubePlayer();

  playerElement.innerHTML = `
    <iframe
      id="youtube-player-frame"
      title="${escapeHtml(video.title)}"
      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
      referrerpolicy="strict-origin-when-cross-origin"
      allowfullscreen
    ></iframe>
  `;
  const iframe = playerElement.querySelector('iframe');
  iframe.src = getStreamingEmbedUrl(video.videoId, startAt);
  initializeYouTubePlayer(iframe, video.videoId);
}

function updateVideoDescription(description, loading = false) {
  const text = typeof description === 'string' ? description.trim() : '';
  const metadata = [
    currentVideo?.viewCount ? `${currentVideo.viewCount} 回視聴` : '',
    formatUploadDate(currentVideo?.uploadDate),
  ].filter(Boolean);
  videoDescriptionElement.hidden = false;
  videoDescriptionElement.classList.remove('is-expanded');
  videoDescriptionMeta.textContent = metadata.join(' · ');
  videoDescriptionText.innerHTML = linkifyDescription(
    loading ? '概要欄を読み込んでいます...' : text || '概要欄はありません。',
  );
  const toggle = videoDescriptionElement.querySelector('button');
  toggle.hidden = loading || text.length < 200;
  toggle.textContent = 'もっと見る';
  toggle.setAttribute('aria-expanded', 'false');
}

async function loadVideoDetails(videoId) {
  const requestNumber = ++videoDetailsRequestNumber;
  updateVideoDescription('', true);
  try {
    const payload = await requestJson(`/api/video/${encodeURIComponent(videoId)}`);
    if (requestNumber !== videoDetailsRequestNumber || currentVideo?.videoId !== videoId) return;
    currentVideo = { ...currentVideo, ...payload.video };
    updateVideoDescription(payload.video.description);
  } catch (error) {
    if (requestNumber !== videoDetailsRequestNumber || currentVideo?.videoId !== videoId) return;
    console.error('Could not load video details:', error);
    updateVideoDescription('概要欄を読み込めませんでした。');
  }
}

async function loadVideoComments(videoId) {
  const requestNumber = ++commentsRequestNumber;
  commentsPagination = undefined;
  commentsResults = [];
  commentsList.replaceChildren();
  commentsCount.textContent = '';
  commentsStatus.textContent = 'コメントを読み込んでいます...';
  commentsLoadMoreButton.hidden = true;
  commentsLoadMoreButton.disabled = false;
  commentsLoadMoreButton.textContent = '再試行';

  try {
    const payload = await requestJson(`/api/comments/${encodeURIComponent(videoId)}`);
    if (requestNumber !== commentsRequestNumber || currentVideo?.videoId !== videoId) return;
    commentsResults = payload.items;
    commentsCount.textContent = payload.count || '';
    commentsList.innerHTML = commentsResults.map((comment) => renderComment(comment, videoId)).join('');
    commentsStatus.textContent = commentsResults.length ? '' : 'コメントはありません。';
    if (payload.nextCursor) {
      commentsPagination = {
        cursor: payload.nextCursor,
        hasMore: true,
        loading: false,
        seenIds: new Set(commentsResults.map((comment) => comment.id)),
        videoId,
      };
      commentsLoadMoreButton.textContent = 'コメントをさらに表示';
      commentsLoadMoreButton.hidden = false;
    }
  } catch (error) {
    if (requestNumber !== commentsRequestNumber || currentVideo?.videoId !== videoId) return;
    console.error('Could not load video comments:', error);
    commentsStatus.textContent = error.message || 'コメントを読み込めませんでした。';
    commentsLoadMoreButton.textContent = '再試行';
    commentsLoadMoreButton.hidden = false;
  }
}

async function loadMoreComments() {
  const activePagination = commentsPagination;
  if (!activePagination?.hasMore || activePagination.loading) return;

  activePagination.loading = true;
  commentsLoadMoreButton.disabled = true;
  commentsStatus.textContent = 'コメントを読み込んでいます...';
  const url = new URL(`/api/comments/${encodeURIComponent(activePagination.videoId)}`, window.location.origin);
  url.searchParams.set('cursor', activePagination.cursor);
  try {
    const payload = await requestJson(`${url.pathname}${url.search}`);
    if (commentsPagination !== activePagination) return;
    const items = payload.items.filter((comment) => {
      if (!comment.id || activePagination.seenIds.has(comment.id)) return false;
      activePagination.seenIds.add(comment.id);
      return true;
    });
    commentsResults.push(...items);
    if (items.length) {
      commentsList.insertAdjacentHTML(
        'beforeend',
        items.map((comment) => renderComment(comment, activePagination.videoId)).join(''),
      );
    }
    activePagination.cursor = payload.nextCursor;
    activePagination.hasMore = Boolean(payload.nextCursor);
    if (!activePagination.hasMore) {
      commentsStatus.textContent = commentsResults.length ? '' : 'コメントはありません。';
      commentsLoadMoreButton.hidden = true;
    } else {
      commentsStatus.textContent = '';
      commentsLoadMoreButton.textContent = 'コメントをさらに表示';
      commentsLoadMoreButton.hidden = false;
    }
  } catch (error) {
    if (commentsPagination !== activePagination) return;
    console.error('Could not load more comments:', error);
    commentsStatus.textContent = error.message || 'コメントを読み込めませんでした。';
    commentsLoadMoreButton.textContent = '再試行';
    commentsLoadMoreButton.hidden = false;
  } finally {
    activePagination.loading = false;
    commentsLoadMoreButton.disabled = false;
  }
}

function getCommentRepliesUrl(videoId, commentId, cursor) {
  const url = new URL(
    `/api/comments/${encodeURIComponent(videoId)}/${encodeURIComponent(commentId)}/replies`,
    window.location.origin,
  );
  if (cursor) url.searchParams.set('cursor', cursor);
  return `${url.pathname}${url.search}`;
}

async function loadCommentReplies(toggleButton) {
  const repliesElement = toggleButton.nextElementSibling;
  const videoId = toggleButton.dataset.videoId;
  const commentId = toggleButton.dataset.commentId;
  if (!repliesElement || !videoId || !commentId) return;

  toggleButton.disabled = true;
  repliesElement.hidden = false;
  repliesElement.innerHTML = '<p class="comment-replies-status" role="status">返信を読み込んでいます...</p>';
  try {
    const payload = await requestJson(getCommentRepliesUrl(videoId, commentId));
    if (!commentsList.contains(toggleButton) || currentVideo?.videoId !== videoId) return;
    repliesElement.innerHTML = payload.items.length
      ? payload.items.map((reply) => renderComment(reply, videoId, false)).join('')
      : '<p class="comment-replies-status" role="status">返信はありません。</p>';
    if (payload.nextCursor) {
      repliesElement.insertAdjacentHTML(
        'beforeend',
        `<button class="comment-replies-more" type="button" data-video-id="${escapeHtml(videoId)}" data-comment-id="${escapeHtml(commentId)}" data-cursor="${escapeHtml(payload.nextCursor)}">返信をさらに表示</button>`,
      );
    }
    toggleButton.dataset.loaded = 'true';
  } catch (error) {
    if (!commentsList.contains(toggleButton) || currentVideo?.videoId !== videoId) return;
    repliesElement.innerHTML = `
      <p class="comment-replies-status" role="status">${escapeHtml(error.message || '返信を読み込めませんでした。')}</p>
      <button class="comment-replies-retry" type="button">再試行</button>
    `;
    console.error('Could not load comment replies:', error);
  } finally {
    toggleButton.disabled = false;
  }
}

async function loadMoreCommentReplies(button) {
  const videoId = button.dataset.videoId;
  const commentId = button.dataset.commentId;
  const cursor = button.dataset.cursor;
  if (!videoId || !commentId || !cursor) return;

  button.disabled = true;
  button.textContent = '返信を読み込んでいます...';
  try {
    const payload = await requestJson(getCommentRepliesUrl(videoId, commentId, cursor));
    if (!commentsList.contains(button) || currentVideo?.videoId !== videoId) return;
    const html = payload.items.map((reply) => renderComment(reply, videoId, false)).join('');
    if (html) button.insertAdjacentHTML('beforebegin', html);
    if (payload.nextCursor) {
      button.dataset.cursor = payload.nextCursor;
      button.textContent = '返信をさらに表示';
      button.disabled = false;
    } else {
      button.remove();
    }
  } catch (error) {
    if (!commentsList.contains(button) || currentVideo?.videoId !== videoId) return;
    button.textContent = '再試行';
    button.disabled = false;
    console.error('Could not load more comment replies:', error);
  }
}

function loadYouTubeIframeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (youtubeIframeApiPromise) return youtubeIframeApiPromise;

  youtubeIframeApiPromise = new Promise((resolve, reject) => {
    const previousCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (window.YT?.Player) resolve(window.YT);
      if (typeof previousCallback === 'function') previousCallback();
    };

    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.addEventListener('error', () => {
      youtubeIframeApiPromise = undefined;
      reject(new Error('YouTubeプレイヤーAPIを読み込めませんでした。'));
    }, { once: true });
    document.head.append(script);
  });
  return youtubeIframeApiPromise;
}

function initializeYouTubePlayer(iframe, videoId) {
  if (!iframe) return;
  loadYouTubeIframeApi()
    .then((youtube) => {
      if (iframe !== playerElement.querySelector('iframe') || currentVideo?.videoId !== videoId) return;
      youtubePlayer = new youtube.Player(iframe, {
        events: {
          onStateChange: (event) => {
            if (
              event.data !== youtube.PlayerState.ENDED ||
              !activePlaylistId ||
              currentVideo?.videoId !== videoId ||
              lastEndedVideoId === videoId
            ) return;
            lastEndedVideoId = videoId;
            void advancePlaylist(videoId);
          },
        },
      });
    })
    .catch((error) => {
      console.error('Could not initialize YouTube IFrame API:', error);
      if (currentVideo?.videoId === videoId && activePlaylistId) {
        watchPlaylistStatus.textContent = error.message || '次の動画を自動再生できませんでした。';
      }
    });
}

function destroyYouTubePlayer() {
  if (youtubePlayer) {
    youtubePlayer.destroy();
    youtubePlayer = undefined;
  }
}

function clearPagination() {
  loadMoreObserver.unobserve(loadMoreSentinel);
  pagination = undefined;
  loadMoreRegion.hidden = true;
  loadMoreStatus.textContent = '';
  retryLoadMoreButton.hidden = true;
}

function setupPagination(target, endpoint, payload, render) {
  clearPagination();
  pagination = {
    cursor: payload.nextCursor,
    endpoint,
    hasMore: Boolean(payload.nextCursor),
    loading: false,
    render,
    target,
    seenIds: new Set(
      currentResults.map((item) => item.videoId ?? item.channelId ?? item.playlistId).filter(Boolean),
    ),
  };
  target.insertAdjacentElement('afterend', loadMoreRegion);
  loadMoreRegion.hidden = !pagination.hasMore;
  if (pagination.hasMore) loadMoreObserver.observe(loadMoreSentinel);
}

async function loadMore() {
  const activePagination = pagination;
  if (!activePagination?.hasMore || activePagination.loading) return;

  activePagination.loading = true;
  loadMoreStatus.textContent = '続きを読み込んでいます...';
  retryLoadMoreButton.hidden = true;
  const url = new URL(activePagination.endpoint, window.location.origin);
  url.searchParams.set('cursor', activePagination.cursor);

  try {
    const payload = await requestJson(`${url.pathname}${url.search}`);
    if (pagination !== activePagination) return;

    const items = payload.items.filter((item) => {
      const id = item.videoId ?? item.channelId ?? item.playlistId;
      if (!id) return true;
      if (activePagination.seenIds.has(id)) return false;
      activePagination.seenIds.add(id);
      return true;
    });
    currentResults.push(...items);
    if (items.length) {
      const firstIndex = currentResults.length - items.length + 1;
      activePagination.target.insertAdjacentHTML(
        'beforeend',
        items.map((item, index) => activePagination.render(item, firstIndex + index)).join(''),
      );
    }

    activePagination.cursor = payload.nextCursor;
    activePagination.hasMore = Boolean(payload.nextCursor);
    activePagination.loading = false;
    resultsCount.textContent = currentResults.length ? `${currentResults.length} 件` : '';

    if (!activePagination.hasMore) {
      loadMoreObserver.unobserve(loadMoreSentinel);
      loadMoreRegion.hidden = true;
    } else if (items.length) {
      loadMoreStatus.textContent = '';
    } else {
      loadMoreStatus.textContent = '新しい項目がありません。続きを確認するにはボタンを押してください。';
      retryLoadMoreButton.hidden = false;
      loadMoreObserver.unobserve(loadMoreSentinel);
    }
  } catch (error) {
    if (pagination !== activePagination) return;
    console.error('Could not load more results:', error);
    activePagination.loading = false;
    loadMoreStatus.textContent = error.message || '続きを読み込めませんでした。';
    retryLoadMoreButton.hidden = false;
    loadMoreObserver.unobserve(loadMoreSentinel);
  }
}

function renderVideoCard(video, listId = '') {
  const thumbnail = video.thumbnail
    ? `<img src="${escapeHtml(video.thumbnail)}" alt="" loading="lazy" />`
    : '<span class="thumbnail-fallback" aria-hidden="true"></span>';
  const duration = video.duration
    ? `<span class="video-duration">${escapeHtml(video.duration)}</span>`
    : '';
  const initial = escapeHtml(video.channel?.trim().charAt(0) || '?');
  const watchedAt = video.watchedAt
    ? new Date(video.watchedAt).toLocaleDateString('ja-JP')
    : '';
  const details = [video.views, video.duration, watchedAt].filter(Boolean).join(' · ');
  const channelImage = video.channelThumbnail
    ? `<img src="${escapeHtml(video.channelThumbnail)}" alt="" loading="lazy" />`
    : initial;
  const channelUrl = video.channelId
    ? `/channel/${encodeURIComponent(video.channelId)}`
    : null;
  const channelAvatar = channelUrl
    ? `<a class="channel-avatar channel-avatar-link" href="${escapeHtml(channelUrl)}" data-channel-id="${escapeHtml(video.channelId)}" aria-label="${escapeHtml(video.channel)} のチャンネル">${channelImage}</a>`
    : `<span class="channel-avatar" aria-hidden="true">${channelImage}</span>`;
  const channelName = channelUrl
    ? `<a class="card-channel channel-link" href="${escapeHtml(channelUrl)}" data-channel-id="${escapeHtml(video.channelId)}">${escapeHtml(video.channel)}</a>`
    : `<span class="card-channel">${escapeHtml(video.channel)}</span>`;
  const watchUrl = new URL('/watch', window.location.origin);
  watchUrl.searchParams.set('v', video.videoId);
  if (listId) watchUrl.searchParams.set('list', listId);

  return `
    <article class="video-card">
      <a class="video-card-main" href="${escapeHtml(watchUrl.pathname + watchUrl.search)}" data-video-id="${escapeHtml(video.videoId)}" data-list-id="${escapeHtml(listId)}" aria-label="動画を再生: ${escapeHtml(video.title)}">
        <span class="thumbnail">${thumbnail}${duration}</span>
      </a>
      <span class="card-content">
        ${channelAvatar}
        <span class="card-copy">
          <a class="card-title video-title-button" href="${escapeHtml(watchUrl.pathname + watchUrl.search)}" data-video-id="${escapeHtml(video.videoId)}" data-list-id="${escapeHtml(listId)}">${escapeHtml(video.title)}</a>
          ${channelName}
          <span class="card-details">${escapeHtml(details)}</span>
        </span>
      </span>
    </article>
  `;
}

function renderChannelResult(channel) {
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

function renderPlaylistResult(playlist) {
  const image = playlist.thumbnail
    ? `<img src="${escapeHtml(playlist.thumbnail)}" alt="" loading="lazy" />`
    : '<span class="playlist-thumb-fallback" aria-hidden="true">再生リスト</span>';
  const count = formatPlaylistCount(playlist.videoCount) ||
    (playlist.playlistId.startsWith('RD') ? '自動生成ミックス' : '公開プレイリスト');

  return `
    <a class="playlist-result" href="/playlist?list=${encodeURIComponent(playlist.playlistId)}" data-playlist-id="${escapeHtml(playlist.playlistId)}">
      <span class="playlist-result-thumb">
        ${image}
        <span class="playlist-result-badge">再生リスト</span>
      </span>
      <span class="playlist-result-copy">
        <strong>${escapeHtml(playlist.title)}</strong>
        <span class="playlist-result-channel">${escapeHtml(playlist.channel || '')}</span>
        <span class="playlist-result-count">${escapeHtml(count)}</span>
      </span>
    </a>
  `;
}

function renderCompactPlaylist(playlist, sidebar = false) {
  const image = playlist.thumbnail
    ? `<img src="${escapeHtml(playlist.thumbnail)}" alt="" loading="lazy" />`
    : '<span class="playlist-thumb-fallback" aria-hidden="true">再生リスト</span>';
  const count = formatPlaylistCount(playlist.videoCount) ||
    (playlist.playlistId.startsWith('RD') ? '自動生成ミックス' : '公開プレイリスト');

  return `
    <a class="playlist-entry${sidebar ? ' is-sidebar' : ''}" href="/playlist?list=${encodeURIComponent(playlist.playlistId)}" data-playlist-id="${escapeHtml(playlist.playlistId)}">
      <span class="playlist-entry-thumb">${image}</span>
      <span class="playlist-entry-copy">
        <strong>${escapeHtml(playlist.title)}</strong>
        <span class="playlist-entry-channel">${escapeHtml(playlist.channel || '')}</span>
        <span class="playlist-entry-count">${escapeHtml(count)}</span>
      </span>
    </a>
  `;
}

function renderFeedItem(item) {
  return item.playlistId ? renderPlaylistResult(item) : renderVideoCard(item);
}

function renderPlaylistVideo(video, playlistId, number) {
  const watchUrl = `/watch?v=${encodeURIComponent(video.videoId)}&list=${encodeURIComponent(playlistId)}`;
  const thumbnail = video.thumbnail
    ? `<img src="${escapeHtml(video.thumbnail)}" alt="" loading="lazy" />`
    : '<span class="thumbnail-fallback" aria-hidden="true"></span>';
  const duration = video.duration
    ? `<span class="video-duration">${escapeHtml(video.duration)}</span>`
    : '';
  const details = [video.views, video.duration].filter(Boolean).join(' · ');
  const channelUrl = video.channelId
    ? `<a class="playlist-video-channel channel-link" href="/channel/${encodeURIComponent(video.channelId)}" data-channel-id="${escapeHtml(video.channelId)}">${escapeHtml(video.channel)}</a>`
    : `<span class="playlist-video-channel">${escapeHtml(video.channel)}</span>`;

  return `
    <article class="playlist-video-row${currentVideo?.videoId === video.videoId && activePlaylistId === playlistId ? ' is-current' : ''}">
      <a class="playlist-video-thumbnail" href="${escapeHtml(watchUrl)}" data-video-id="${escapeHtml(video.videoId)}" data-list-id="${escapeHtml(playlistId)}" aria-label="プレイリストの${number}番目: ${escapeHtml(video.title)}">
        ${thumbnail}${duration}
      </a>
      <span class="playlist-video-copy">
        <a class="playlist-video-title" href="${escapeHtml(watchUrl)}" data-video-id="${escapeHtml(video.videoId)}" data-list-id="${escapeHtml(playlistId)}">${escapeHtml(video.title)}</a>
        ${channelUrl}
        <span class="playlist-video-details">${escapeHtml(details)}</span>
      </span>
    </article>
  `;
}

function renderPlaylistEntry(item, playlistId, number = 1) {
  if (item.playlistId || !item.videoId) return '';
  const videoNumber = currentResults
    .slice(0, number - 1)
    .filter((entry) => Boolean(entry.videoId))
    .length + 1;
  return renderPlaylistVideo(item, playlistId, videoNumber);
}

function formatPlaylistCount(value) {
  if (!value) return '';
  const count = String(value).match(/[\d,.]+\s*[KMB]?/i)?.[0]?.trim();
  return count ? `${count} 本` : String(value);
}

function renderRelatedVideo(video, listId = '', isCurrent = false) {
  const thumbnail = video.thumbnail
    ? `<img src="${escapeHtml(video.thumbnail)}" alt="" loading="lazy" />`
    : '';

  return `
    <a class="next-video${isCurrent ? ' is-current' : ''}" href="/watch?v=${encodeURIComponent(video.videoId)}${listId ? `&list=${encodeURIComponent(listId)}` : ''}" data-video-id="${escapeHtml(video.videoId)}" data-list-id="${escapeHtml(listId)}"${isCurrent ? ' aria-current="true"' : ''}>
      <span class="next-thumbnail">${thumbnail}</span>
      <span class="next-copy">
        <span class="next-title">${escapeHtml(video.title)}</span>
        <span>${escapeHtml(video.channel)}</span>
        <span>${escapeHtml([video.views, video.duration].filter(Boolean).join(' · '))}</span>
      </span>
    </a>
  `;
}

function renderRelatedItem(item, listId = '') {
  return item.playlistId ? renderCompactPlaylist(item, true) : renderRelatedVideo(item, listId);
}

function renderComment(comment, videoId, allowReplies = true) {
  const avatar = comment.avatar
    ? `<img src="${escapeHtml(comment.avatar)}" alt="" loading="lazy" />`
    : `<span aria-hidden="true">${escapeHtml(comment.author.charAt(0) || '?')}</span>`;
  const details = [
    comment.likeCount
      ? `<span class="comment-like-count"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M1 21h4V9H1v12zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L13.17 1 6.59 7.59C6.22 7.95 6 8.45 6 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-1z"></path></svg>${escapeHtml(comment.likeCount)}</span>`
      : '',
    comment.replyCount ? `<span>返信 ${escapeHtml(comment.replyCount)}</span>` : '',
  ].filter(Boolean);
  const replies = allowReplies && comment.hasReplies
    ? `
      <button class="comment-replies-toggle" type="button" data-video-id="${escapeHtml(videoId)}" data-comment-id="${escapeHtml(comment.id)}" aria-expanded="false">
        ${comment.replyCount ? `返信 ${escapeHtml(comment.replyCount)} 件を表示` : '返信を表示'}
      </button>
      <div class="comment-replies" data-replies-for="${escapeHtml(comment.id)}" hidden></div>
    `
    : '';

  return `
    <article class="comment-item">
      <span class="comment-avatar">${avatar}</span>
      <div class="comment-content">
        <div class="comment-author-line">
          <strong>${escapeHtml(comment.author)}</strong>
          ${comment.pinned ? '<span class="comment-pinned">固定</span>' : ''}
          ${comment.publishedTime ? `<time>${escapeHtml(comment.publishedTime)}</time>` : ''}
        </div>
        <p>${escapeHtml(comment.text)}</p>
        ${details.length ? `<span class="comment-details">${details.join('')}</span>` : ''}
        ${replies}
      </div>
    </article>
  `;
}

function renderPlaylistQueueItem(item, listId, currentVideoId) {
  return item.playlistId
    ? renderCompactPlaylist(item, true)
    : renderRelatedVideo(item, listId, item.videoId === currentVideoId);
}

function readHistory() {
  const serialized = window.localStorage.getItem(historyKey);
  if (!serialized) return [];

  const history = JSON.parse(serialized);
  if (!Array.isArray(history)) {
    throw new Error('保存された再生履歴の形式が正しくありません。');
  }
  return history;
}

function saveHistory(video) {
  const history = readHistory().filter((item) => item.videoId !== video.videoId);
  history.unshift({ ...video, watchedAt: new Date().toISOString() });
  window.localStorage.setItem(historyKey, JSON.stringify(history.slice(0, 100)));
}

function positionWatchPlayer() {
  if (!hasPlayerVideo || watchView.hidden || !persistentPlayer.classList.contains('is-watch')) return;

  const bounds = playerSlot.getBoundingClientRect();
  persistentPlayer.style.left = `${bounds.left}px`;
  persistentPlayer.style.top = `${bounds.top}px`;
  persistentPlayer.style.width = `${bounds.width}px`;
  persistentPlayer.style.visibility =
    bounds.bottom <= 0 || bounds.top >= window.innerHeight ? 'hidden' : 'visible';
}

function setPlayerWatchMode() {
  if (!hasPlayerVideo) return;
  persistentPlayer.hidden = false;
  persistentPlayer.classList.add('is-watch');
  persistentPlayer.classList.remove('is-mini');
  persistentPlayer.style.right = 'auto';
  persistentPlayer.style.bottom = 'auto';
  persistentPlayer.style.visibility = 'visible';
  positionWatchPlayer();
}

function setPlayerMiniMode() {
  if (!hasPlayerVideo) return;
  persistentPlayer.hidden = false;
  persistentPlayer.classList.remove('is-watch');
  persistentPlayer.classList.add('is-mini');
  persistentPlayer.style.removeProperty('left');
  persistentPlayer.style.removeProperty('top');
  persistentPlayer.style.removeProperty('width');
  persistentPlayer.style.removeProperty('right');
  persistentPlayer.style.removeProperty('bottom');
  persistentPlayer.style.removeProperty('visibility');
}

async function loadMoreRelated() {
  const activePagination = relatedPagination;
  if (!activePagination?.hasMore || activePagination.loading) return;

  activePagination.loading = true;
  relatedLoadMoreStatus.textContent = '関連動画を読み込んでいます...';
  retryRelatedButton.hidden = true;
  const url = new URL(`/api/related/${encodeURIComponent(activePagination.videoId)}`, window.location.origin);
  url.searchParams.set('cursor', activePagination.cursor);

  try {
    const payload = await requestJson(`${url.pathname}${url.search}`);
    if (relatedPagination !== activePagination) return;
    const items = payload.items.filter((item) => {
      const id = item.videoId ?? item.playlistId;
      if (!id || activePagination.seenIds.has(id)) return false;
      activePagination.seenIds.add(id);
      return true;
    });
    relatedResults.push(...items);
    if (items.length) {
      relatedVideosElement.insertAdjacentHTML('beforeend', items.map((item) => renderRelatedItem(item, activePagination.listId)).join(''));
    }

    activePagination.cursor = payload.nextCursor;
    activePagination.hasMore = Boolean(payload.nextCursor);
    activePagination.loading = false;
    if (!activePagination.hasMore) {
      relatedObserver.unobserve(relatedLoadMoreSentinel);
      relatedLoadMoreStatus.textContent = '';
    } else if (items.length) {
      relatedLoadMoreStatus.textContent = '';
      relatedObserver.observe(relatedLoadMoreSentinel);
    } else {
      relatedLoadMoreStatus.textContent = '新しい関連動画がありません。続きを確認するにはボタンを押してください。';
      retryRelatedButton.hidden = false;
      relatedObserver.unobserve(relatedLoadMoreSentinel);
    }
  } catch (error) {
    if (relatedPagination !== activePagination) return;
    console.error('Could not load more related videos:', error);
    activePagination.loading = false;
    relatedLoadMoreStatus.textContent = error.message || '関連動画を読み込めませんでした。';
    retryRelatedButton.hidden = false;
    relatedObserver.unobserve(relatedLoadMoreSentinel);
  }
}

async function loadRelatedVideos(video, listId) {
  const requestNumber = ++relatedRequestNumber;
  relatedResults = [];
  relatedPagination = undefined;
  relatedObserver.unobserve(relatedLoadMoreSentinel);
  retryRelatedButton.hidden = true;
  relatedLoadMoreStatus.textContent = '';
  relatedVideosElement.innerHTML = '<p class="related-message">関連動画を読み込んでいます...</p>';

  try {
    const payload = await requestJson(`/api/related/${encodeURIComponent(video.videoId)}`);
    if (requestNumber !== relatedRequestNumber || currentVideo?.videoId !== video.videoId) return;

    relatedResults = payload.items;
    relatedVideosElement.innerHTML = relatedResults.length
      ? relatedResults.map((item) => renderRelatedItem(item, listId)).join('')
      : '<p class="related-message">関連動画は見つかりませんでした。</p>';
    if (payload.nextCursor) {
      relatedPagination = {
        cursor: payload.nextCursor,
        hasMore: true,
        loading: false,
        listId,
        seenIds: new Set(relatedResults.map((item) => item.videoId ?? item.playlistId).filter(Boolean)),
        videoId: video.videoId,
      };
      relatedObserver.observe(relatedLoadMoreSentinel);
    }
  } catch (error) {
    if (requestNumber !== relatedRequestNumber || currentVideo?.videoId !== video.videoId) return;
    console.error('Could not load related videos:', error);
    relatedVideosElement.innerHTML = `<p class="related-message">${escapeHtml(error.message || '関連動画を読み込めませんでした。')}</p>`;
    retryRelatedButton.hidden = false;
  }
}

async function loadWatchPlaylist(listId, video) {
  const requestNumber = ++playlistRequestNumber;
  playlistContinuationRequestNumber += 1;
  playlistContinuationLoading = false;
  activePlaylistId = listId;
  watchPlaylistSection.hidden = !listId;
  watchPlaylistElement.replaceChildren();
  watchPlaylistStatus.textContent = '';
  playlistResults = [];
  playlistNextCursor = null;
  watchPlaylistTitle.href = listId ? `/playlist?list=${encodeURIComponent(listId)}` : '/playlist';
  watchPlaylistTitle.dataset.playlistId = listId || '';
  if (!listId) return;

  watchPlaylistTitle.textContent = '再生リストを読み込んでいます...';
  try {
    const payload = await requestJson(`/api/playlist/${encodeURIComponent(listId)}`);
    if (requestNumber !== playlistRequestNumber || currentVideo?.videoId !== video.videoId) return;
    playlistResults = payload.items.filter((item) => typeof item.videoId === 'string');
    playlistNextCursor = payload.nextCursor || null;
    const queueItems = playlistResults.some((item) => item.videoId === video.videoId)
      ? playlistResults
      : [video, ...playlistResults];
    playlistResults = queueItems;
    watchPlaylistTitle.textContent = payload.playlist.title;
    watchPlaylistElement.innerHTML = queueItems
      .map((item) => renderPlaylistQueueItem(item, listId, video.videoId))
      .join('');
  } catch (error) {
    if (requestNumber !== playlistRequestNumber) return;
    console.error('Could not load watch playlist:', error);
    watchPlaylistTitle.textContent = '再生リスト';
    watchPlaylistElement.innerHTML = `<p class="related-message">${escapeHtml(error.message || '再生リストを読み込めませんでした。')}</p>`;
  }
}

function updatePlaylistQueueCurrent(videoId) {
  for (const link of watchPlaylistElement.querySelectorAll('.next-video[data-video-id]')) {
    const isCurrent = link.dataset.videoId === videoId;
    link.classList.toggle('is-current', isCurrent);
    if (isCurrent) link.setAttribute('aria-current', 'true');
    else link.removeAttribute('aria-current');
  }
}

async function advancePlaylist(endedVideoId) {
  const listId = activePlaylistId;
  if (!listId || currentVideo?.videoId !== endedVideoId) return;

  const currentIndex = playlistResults.findIndex((item) => item.videoId === endedVideoId);
  if (currentIndex < 0) return;
  if (playlistResults[currentIndex + 1]) {
    playVideo(playlistResults[currentIndex + 1], true, listId);
    return;
  }
  if (playlistContinuationLoading) return;

  const continuationRequestNumber = ++playlistContinuationRequestNumber;
  playlistContinuationLoading = true;
  const seenCursors = new Set();
  try {
    while (
      playlistNextCursor &&
      continuationRequestNumber === playlistContinuationRequestNumber &&
      currentVideo?.videoId === endedVideoId &&
      activePlaylistId === listId
    ) {
      if (seenCursors.has(playlistNextCursor)) {
        watchPlaylistStatus.textContent = '再生リストの続きを取得できませんでした。';
        return;
      }
      seenCursors.add(playlistNextCursor);
      const url = new URL(`/api/playlist/${encodeURIComponent(listId)}`, window.location.origin);
      url.searchParams.set('cursor', playlistNextCursor);
      const payload = await requestJson(`${url.pathname}${url.search}`);
      if (
        continuationRequestNumber !== playlistContinuationRequestNumber ||
        currentVideo?.videoId !== endedVideoId ||
        activePlaylistId !== listId
      ) return;

      playlistNextCursor = payload.nextCursor || null;
      const seenVideoIds = new Set(playlistResults.map((item) => item.videoId));
      const nextVideos = payload.items.filter(
        (item) => typeof item.videoId === 'string' && !seenVideoIds.has(item.videoId),
      );
      if (!nextVideos.length) continue;

      playlistResults.push(...nextVideos);
      watchPlaylistElement.insertAdjacentHTML(
        'beforeend',
        nextVideos.map((item) => renderPlaylistQueueItem(item, listId, endedVideoId)).join(''),
      );
      playVideo(nextVideos[0], true, listId);
      return;
    }

    if (
      continuationRequestNumber !== playlistContinuationRequestNumber ||
      currentVideo?.videoId !== endedVideoId ||
      activePlaylistId !== listId
    ) return;
    watchPlaylistStatus.textContent = '再生リストは最後まで再生しました。';
  } catch (error) {
    if (continuationRequestNumber !== playlistContinuationRequestNumber) return;
    console.error('Could not load the next playlist videos:', error);
    watchPlaylistStatus.textContent = error.message || '次の動画を読み込めませんでした。';
  } finally {
    if (continuationRequestNumber === playlistContinuationRequestNumber) {
      playlistContinuationLoading = false;
    }
  }
}

function playVideo(video, updateUrl = true, listId = null) {
  if (watchView.hidden) {
    lastView = entityView.hidden ? 'feed' : 'entity';
  }
  const previousPlaylistId = activePlaylistId;
  activePlaylistId = listId;
  if (updateUrl) {
    const params = { v: video.videoId };
    if (listId) params.list = listId;
    setLocation(params, false, { yourTubeWatch: true }, '/watch');
  }

  hasPlayerVideo = true;
  currentVideo = video;
  document.title = `YourTube - ${video.title}`;
  settingsView.hidden = true;
  videoDetailsRequestNumber += 1;
  lastEndedVideoId = null;
  loadSelectedPlayer(video);
  playerMetaElement.querySelector('h2').textContent = video.title;
  const channelImage = video.channelThumbnail
    ? `<img class="channel-avatar" src="${escapeHtml(video.channelThumbnail)}" alt="" />`
    : `<span class="channel-avatar" aria-hidden="true">${escapeHtml(video.channel?.trim().charAt(0) || '?')}</span>`;
  const channelContent = `${channelImage}<span>${escapeHtml(video.channel || '')}</span>`;
  playerMetaElement.querySelector('.watch-channel').innerHTML = video.channelId
    ? `<a class="watch-channel-link" href="/channel/${encodeURIComponent(video.channelId)}" data-channel-id="${escapeHtml(video.channelId)}">${channelContent}</a>`
    : `<span class="watch-channel-link">${channelContent}</span>`;
  if (typeof video.description === 'string') updateVideoDescription(video.description);
  else void loadVideoDetails(video.videoId);
  miniPlayerTitle.textContent = video.title;

  try {
    saveHistory(video);
    historyStatusElement.textContent = '';
  } catch (error) {
    console.error('Could not save watch history:', error);
    historyStatusElement.textContent = '再生履歴を保存できませんでした。ブラウザーの保存設定をご確認ください。';
  }

  feedView.hidden = true;
  entityView.hidden = true;
  watchView.hidden = false;
  setPlayerWatchMode();
  loadRelatedVideos(video, listId);
  loadVideoComments(video.videoId);
  if (!listId || listId !== previousPlaylistId || !playlistResults.length) {
    loadWatchPlaylist(listId, video);
  } else {
    watchPlaylistStatus.textContent = '';
    updatePlaylistQueueCurrent(video.videoId);
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function showFeed() {
  entityRequestNumber += 1;
  clearPagination();
  setPlayerMiniMode();
  watchView.hidden = true;
  entityView.hidden = true;
  settingsView.hidden = true;
  feedView.hidden = false;
  filterToolbar.hidden = false;
  clearHistoryButton.hidden = true;
}

async function loadHome(updateUrl = false) {
  if (updateUrl) setLocation({}, false, {}, '/');
  activeRequest?.abort();
  form.classList.remove('is-loading');
  const requestNumber = ++homeRequestNumber;

  showFeed();
  filterToolbar.hidden = true;
  resultsTitle.textContent = 'おすすめ動画';
  resultsCount.textContent = '';
  resultsElement.replaceChildren();
  currentResults = [];
  statusElement.textContent = 'おすすめ動画を読み込んでいます...';
  statusElement.classList.add('is-visible');

  try {
    const payload = await requestJson('/api/home');
    if (requestNumber !== homeRequestNumber) return;

    currentResults = payload.items;
    resultsElement.innerHTML = currentResults.map(renderFeedItem).join('');
    resultsCount.textContent = currentResults.length ? `${currentResults.length} 件` : '';
    setupPagination(resultsElement, '/api/home', payload, renderFeedItem);
    statusElement.textContent = currentResults.length
      ? 'YouTubeの公開コンテンツから動画を表示しています。'
      : 'おすすめ動画が見つかりませんでした。検索して動画を探してみましょう。';
  } catch (error) {
    if (requestNumber !== homeRequestNumber) return;
    console.error('Could not load home recommendations:', error);
    statusElement.textContent = error.message || 'おすすめ動画を読み込めませんでした。';
  }
}

function updateFilterVisibility() {
  document.querySelectorAll('.video-filter').forEach((control) => {
    control.hidden = searchType.value !== 'video';
  });
}

function setLocation(params, replace = false, state = {}, pathname = window.location.pathname) {
  const url = new URL(window.location.href);
  url.pathname = pathname;
  url.search = '';
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  if (replace) {
    window.history.replaceState(state, '', url);
  } else {
    window.history.pushState(state, '', url);
  }
}

function showEntityLoading(message) {
  activeRequest?.abort();
  entityRequestNumber += 1;
  homeRequestNumber += 1;
  clearPagination();
  setPlayerMiniMode();
  feedView.hidden = true;
  watchView.hidden = true;
  entityView.hidden = false;
  settingsView.hidden = true;
  filterToolbar.hidden = true;
  clearHistoryButton.hidden = true;
  entityContent.replaceChildren();
  entityStatus.textContent = message;
  entityStatus.classList.add('is-visible');
  return entityRequestNumber;
}

function showSettings(updateUrl = true) {
  if (updateUrl) setLocation({}, false, {}, '/settings');
  activeRequest?.abort();
  entityRequestNumber += 1;
  homeRequestNumber += 1;
  clearPagination();
  setPlayerMiniMode();
  feedView.hidden = true;
  watchView.hidden = true;
  entityView.hidden = true;
  settingsView.hidden = false;
  filterToolbar.hidden = true;
  clearHistoryButton.hidden = true;
}

async function openChannel(channelId, updateUrl = true) {
  if (updateUrl) setLocation({}, false, {}, `/channel/${encodeURIComponent(channelId)}`);
  const requestNumber = showEntityLoading('チャンネルを読み込んでいます...');

  try {
    const payload = await requestJson(`/api/channel/${encodeURIComponent(channelId)}`);
    if (requestNumber !== entityRequestNumber) return;

    currentResults = payload.items;
    const avatar = payload.channel.thumbnail
      ? `<img class="entity-avatar" src="${escapeHtml(payload.channel.thumbnail)}" alt="" />`
      : `<span class="entity-avatar entity-avatar-fallback">${escapeHtml(payload.channel.title.charAt(0) || '?')}</span>`;
    entityContent.innerHTML = `
      <header class="entity-header">
        ${avatar}
        <div>
          <h1>${escapeHtml(payload.channel.title)}</h1>
          <p class="entity-subtitle">${escapeHtml(payload.channel.subscribers || '')}</p>
          <p class="entity-description">${escapeHtml(payload.channel.description)}</p>
        </div>
      </header>
      <h2 class="entity-section-title">動画</h2>
      <div class="video-grid">${currentResults.map(renderVideoCard).join('')}</div>
    `;
    setupPagination(
      entityContent.querySelector('.video-grid'),
      `/api/channel/${encodeURIComponent(channelId)}`,
      payload,
      renderVideoCard,
    );
    entityStatus.textContent = currentResults.length
      ? ''
      : 'このチャンネルに表示できる動画はありません。';
    entityStatus.classList.toggle('is-visible', currentResults.length === 0);
  } catch (error) {
    if (requestNumber !== entityRequestNumber) return;
    console.error('Could not load channel:', error);
    entityStatus.textContent = error.message || 'チャンネルを読み込めませんでした。';
  }
}

async function openPlaylist(playlistId, updateUrl = true) {
  if (updateUrl) setLocation({ list: playlistId }, false, {}, '/playlist');
  const requestNumber = showEntityLoading('プレイリストを読み込んでいます...');

  try {
    const payload = await requestJson(`/api/playlist/${encodeURIComponent(playlistId)}`);
    if (requestNumber !== entityRequestNumber) return;

    currentResults = payload.items.filter((item) => typeof item.videoId === 'string');
    const image = payload.playlist.thumbnail
      ? `<img class="playlist-result-image" src="${escapeHtml(payload.playlist.thumbnail)}" alt="" />`
      : '<span class="playlist-thumb-fallback playlist-result-image" aria-hidden="true">再生リスト</span>';
    entityContent.innerHTML = `
      <div class="playlist-page-layout">
        <header class="playlist-page-header">
          ${image}
          <div class="playlist-page-copy">
            <p class="eyebrow">公開プレイリスト</p>
            <h1>${escapeHtml(payload.playlist.title)}</h1>
            <p class="entity-subtitle">${escapeHtml([payload.playlist.channel, formatPlaylistCount(payload.playlist.videoCount)].filter(Boolean).join(' · '))}</p>
            <p class="entity-description">${escapeHtml(payload.playlist.description)}</p>
            ${currentResults.length ? '<button class="entity-play-button" id="play-playlist" type="button">▶ すべて再生</button>' : ''}
          </div>
        </header>
        <div class="playlist-video-list">${currentResults.map((item, index) => renderPlaylistEntry(item, playlistId, index + 1)).join('')}</div>
      </div>
    `;
    setupPagination(
      entityContent.querySelector('.playlist-video-list'),
      `/api/playlist/${encodeURIComponent(playlistId)}`,
      payload,
      (item, index) => renderPlaylistEntry(item, playlistId, index),
    );
    entityStatus.textContent = currentResults.length
      ? ''
      : 'このプレイリストに表示できる動画はありません。';
    entityStatus.classList.toggle('is-visible', currentResults.length === 0);
  } catch (error) {
    if (requestNumber !== entityRequestNumber) return;
    console.error('Could not load playlist:', error);
    entityStatus.textContent = error.message || 'プレイリストを読み込めませんでした。';
  }
}

function playlistIdFromQuery(query) {
  try {
    const url = new URL(query);
    if (url.hostname === 'youtube.com' || url.hostname.endsWith('.youtube.com')) {
      return url.searchParams.get('list');
    }
  } catch {
    // The query may be a search term rather than a URL.
  }

  return /^(PL|UU|LL|FL|RD|OLAK5uy_)[A-Za-z0-9_-]{10,100}$/.test(query) ? query : null;
}

function showHistory(updateUrl = true) {
  if (updateUrl) setLocation({}, false, {}, '/history');
  activeRequest?.abort();
  entityRequestNumber += 1;
  homeRequestNumber += 1;
  clearPagination();
  setPlayerMiniMode();
  watchView.hidden = true;
  entityView.hidden = true;
  settingsView.hidden = true;
  feedView.hidden = false;
  filterToolbar.hidden = true;
  clearHistoryButton.hidden = false;
  resultsTitle.textContent = '再生履歴';
  resultsCount.textContent = '';
  resultsElement.replaceChildren();

  try {
    currentResults = readHistory();
    resultsElement.innerHTML = currentResults.map(renderVideoCard).join('');
    statusElement.textContent = currentResults.length
      ? 'このブラウザーで再生した動画です。'
      : '再生履歴はまだありません。';
  } catch (error) {
    console.error('Could not load watch history:', error);
    currentResults = [];
    statusElement.textContent = '再生履歴を読み込めませんでした。ブラウザーの保存設定をご確認ください。';
  }

  statusElement.classList.add('is-visible');
}

function showPlayerReturnView() {
  if (window.history.state?.yourTubeWatch) {
    window.history.back();
    return;
  }

  setLocation({}, true, {}, '/');
  loadHome(false);
}

function closePlayer() {
  if (!watchView.hidden) showPlayerReturnView();
  relatedRequestNumber += 1;
  playlistRequestNumber += 1;
  relatedPagination = undefined;
  relatedObserver.unobserve(relatedLoadMoreSentinel);
  hasPlayerVideo = false;
  destroyYouTubePlayer();
  playlistContinuationRequestNumber += 1;
  playlistContinuationLoading = false;
  commentsRequestNumber += 1;
  videoDetailsRequestNumber += 1;
  currentVideo = undefined;
  activePlaylistId = null;
  lastEndedVideoId = null;
  relatedResults = [];
  playlistResults = [];
  commentsResults = [];
  commentsPagination = undefined;
  commentsList.replaceChildren();
  commentsCount.textContent = '';
  commentsStatus.textContent = '';
  commentsLoadMoreButton.hidden = true;
  playlistNextCursor = null;
  watchPlaylistStatus.textContent = '';
  watchPlaylistSection.hidden = true;
  playerElement.replaceChildren();
  persistentPlayer.hidden = true;
  persistentPlayer.classList.remove('is-watch', 'is-mini');
  persistentPlayer.removeAttribute('style');
}

entityContent.addEventListener('click', (event) => {
  if (event.target.closest('#play-playlist')) {
    if (currentResults.length) playVideo(currentResults[0], true, new URLSearchParams(window.location.search).get('list'));
  }
});

document.addEventListener('click', (event) => {
  const link = event.target.closest('a[data-video-id], a[data-channel-id], a[data-playlist-id]');
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

  if (link.dataset.videoId) {
    const video = [...currentResults, ...relatedResults, ...playlistResults].find(
      (item) => item.videoId === link.dataset.videoId,
    );
    if (!video) return;
    event.preventDefault();
    playVideo(video, true, link.dataset.listId || null);
  } else if (link.dataset.channelId) {
    event.preventDefault();
    openChannel(link.dataset.channelId);
  } else if (link.dataset.playlistId) {
    event.preventDefault();
    openPlaylist(link.dataset.playlistId);
  }
});

document.querySelector('#back-to-results').addEventListener('click', showPlayerReturnView);
document.querySelector('#back-to-feed').addEventListener('click', () => {
  loadHome(true);
});
document.querySelector('#show-history').addEventListener('click', () => showHistory());
document.querySelector('.brand').addEventListener('click', (event) => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  loadHome(true);
});
document.querySelector('.sidebar-nav a[href="/"]').addEventListener('click', (event) => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  loadHome(true);
});
expandPlayerButton.addEventListener('click', () => {
  if (!hasPlayerVideo) return;
  const currentParams = new URLSearchParams(window.location.search);
  if (
    window.location.pathname !== '/watch' ||
    currentParams.get('v') !== currentVideo.videoId ||
    currentParams.get('list') !== activePlaylistId
  ) {
    const params = { v: currentVideo.videoId };
    if (activePlaylistId) params.list = activePlaylistId;
    setLocation(params, false, { yourTubeWatch: true }, '/watch');
  }
  feedView.hidden = true;
  entityView.hidden = true;
  watchView.hidden = false;
  setPlayerWatchMode();
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
closePlayerButton.addEventListener('click', closePlayer);
retryLoadMoreButton.addEventListener('click', () => {
  if (!pagination?.hasMore) return;
  loadMoreObserver.observe(loadMoreSentinel);
  loadMore();
});
retryRelatedButton.addEventListener('click', () => {
  if (relatedPagination) loadMoreRelated();
  else if (currentVideo) loadRelatedVideos(currentVideo, activePlaylistId);
});
commentsLoadMoreButton.addEventListener('click', () => {
  if (commentsPagination) loadMoreComments();
  else if (currentVideo) loadVideoComments(currentVideo.videoId);
});
commentsList.addEventListener('click', (event) => {
  const retryButton = event.target.closest('.comment-replies-retry');
  if (retryButton) {
    const toggleButton = retryButton.parentElement.previousElementSibling;
    if (toggleButton) void loadCommentReplies(toggleButton);
    return;
  }

  const moreButton = event.target.closest('.comment-replies-more');
  if (moreButton) {
    void loadMoreCommentReplies(moreButton);
    return;
  }

  const toggleButton = event.target.closest('.comment-replies-toggle');
  if (!toggleButton) return;
  const expanded = toggleButton.getAttribute('aria-expanded') === 'true';
  toggleButton.setAttribute('aria-expanded', String(!expanded));
  toggleButton.nextElementSibling.hidden = expanded;
  if (!expanded && toggleButton.dataset.loaded !== 'true') void loadCommentReplies(toggleButton);
});
clearHistoryButton.addEventListener('click', () => {
  try {
    window.localStorage.removeItem(historyKey);
    currentResults = [];
    resultsElement.replaceChildren();
    resultsCount.textContent = '';
    statusElement.textContent = '再生履歴を削除しました。';
  } catch (error) {
    console.error('Could not clear watch history:', error);
    statusElement.textContent = '再生履歴を削除できませんでした。ブラウザーの保存設定をご確認ください。';
  }
});

menuToggle.addEventListener('click', () => {
  const isExpanded = menuToggle.getAttribute('aria-expanded') === 'true';
  document.body.classList.toggle('sidebar-collapsed', isExpanded);
  menuToggle.setAttribute('aria-expanded', String(!isExpanded));
});

function savePlaybackSettings() {
  let saved = true;
  try {
    window.localStorage.setItem('yourtube:streaming-quality:v1', playbackQuality);
  } catch (error) {
    saved = false;
    console.error('Could not save playback settings:', error);
  }

  let startAt = 0;
  try {
    const currentTime = youtubePlayer?.getCurrentTime();
    if (Number.isFinite(currentTime) && currentTime > 0) startAt = Math.floor(currentTime);
  } catch (error) {
    console.error('Could not read playback position before applying settings:', error);
  }
  if (currentVideo) loadSelectedPlayer(currentVideo, startAt);
  settingsStatus.textContent = saved
    ? '設定を保存しました。'
    : '設定を保存できませんでした。今回はこのタブで選択した設定を使用します。';
}

streamingQualitySelect.addEventListener('change', () => {
  if (streamingQualitySelect.value !== 'low' && streamingQualitySelect.value !== 'high') return;
  playbackQuality = streamingQualitySelect.value;
  savePlaybackSettings();
});

window.addEventListener(
  'scroll',
  () => {
    if (persistentPlayer.classList.contains('is-watch')) {
      window.requestAnimationFrame(positionWatchPlayer);
    }
  },
  { passive: true },
);
window.addEventListener('resize', positionWatchPlayer);

document.querySelector('#focus-search').addEventListener('click', () => {
  input.focus();
});

videoDescriptionElement.querySelector('button').addEventListener('click', (event) => {
  const expanded = videoDescriptionElement.classList.toggle('is-expanded');
  event.currentTarget.textContent = expanded ? '一部表示' : 'もっと見る';
  event.currentTarget.setAttribute('aria-expanded', String(expanded));
});

document.querySelector('#search-type').addEventListener('change', updateFilterVisibility);
initializePlaybackSettings();
async function performSearch(query, params, updateUrl = true) {
  if (updateUrl) {
    const routeParams = Object.fromEntries(params.entries());
    routeParams.search_query = routeParams.q;
    delete routeParams.q;
    setLocation(routeParams, false, {}, '/results');
  }
  activeRequest?.abort();
  homeRequestNumber += 1;
  const request = new AbortController();
  activeRequest = request;
  showFeed();
  filterToolbar.hidden = false;
  searchType.value = params.get('type') || 'video';
  document.querySelector('#search-prioritize').value = params.get('prioritize') || 'relevance';
  document.querySelector('#search-upload-date').value = params.get('uploadDate') || 'all';
  document.querySelector('#search-duration').value = params.get('duration') || 'all';
  updateFilterVisibility();
  input.value = query;
  resultsElement.replaceChildren();
  currentResults = [];
  resultsTitle.textContent = `「${query}」の検索結果`;
  resultsCount.textContent = '';
  statusElement.textContent = '動画を探しています...';
  statusElement.classList.add('is-visible');
  form.classList.add('is-loading');
  const requestParams = new URLSearchParams(params);
  requestParams.set('q', query);

  try {
    const response = await fetch(`/api/search?${requestParams}`, { signal: request.signal });
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || '検索に失敗しました。');
    }

    currentResults = payload.items;
    if (payload.type === 'channel') {
      resultsElement.innerHTML = currentResults.map(renderChannelResult).join('');
      setupPagination(resultsElement, '/api/search', payload, renderChannelResult);
    } else if (payload.type === 'playlist') {
      resultsElement.innerHTML = currentResults.map(renderPlaylistResult).join('');
      setupPagination(resultsElement, '/api/search', payload, renderPlaylistResult);
    } else {
      resultsElement.innerHTML = currentResults.map(renderVideoCard).join('');
      setupPagination(resultsElement, '/api/search', payload, renderVideoCard);
    }
    resultsCount.textContent = `${currentResults.length} 件`;
    statusElement.textContent = currentResults.length
      ? payload.type === 'channel'
        ? 'チャンネルを選ぶとページを表示します。'
        : payload.type === 'playlist'
          ? 'プレイリストを選ぶと動画一覧を表示します。'
          : '動画を選ぶと再生できます。'
      : '結果が見つかりませんでした。別のキーワードを試してください。';
  } catch (error) {
    if (error.name === 'AbortError') return;
    statusElement.textContent = error.message || '通信に失敗しました。もう一度お試しください。';
  } finally {
    if (activeRequest === request) {
      form.classList.remove('is-loading');
    }
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const query = input.value.trim();
  if (!query) {
    input.focus();
    return;
  }

  const playlistId = playlistIdFromQuery(query);
  if (playlistId) {
    await openPlaylist(playlistId);
    return;
  }

  const params = new URLSearchParams({
    q: query,
    type: searchType.value,
    prioritize: document.querySelector('#search-prioritize').value,
    uploadDate: document.querySelector('#search-upload-date').value,
    duration: document.querySelector('#search-duration').value,
  });
  await performSearch(query, params);
});

async function renderRoute(params) {
  activeRequest?.abort();
  const pathname = window.location.pathname;
  if (pathname === '/settings') {
    showSettings(false);
    return;
  }
  if (pathname === '/watch' || params.has('v')) {
    const videoId = params.get('v');
    if (!videoId) {
      loadHome(true);
      return;
    }
    clearPagination();
    try {
      const payload = await requestJson(`/api/video/${encodeURIComponent(videoId)}`);
      if (new URLSearchParams(window.location.search).get('v') !== videoId) return;
      playVideo(payload.video, false, params.get('list'));
    } catch (error) {
      console.error('Could not restore video from URL:', error);
      setLocation({}, true, {}, '/');
      loadHome(false);
      statusElement.textContent = error.message || '動画を開けませんでした。';
    }
    return;
  }
  const channelMatch = pathname.match(/^\/channel\/(UC[A-Za-z0-9_-]{22})$/);
  const channelId = channelMatch?.[1] ?? params.get('channel');
  if (channelId) {
    openChannel(channelId, false);
  } else if (pathname === '/playlist' || params.has('list')) {
    const playlistId = params.get('list');
    if (playlistId) openPlaylist(playlistId, false);
    else loadHome(true);
  } else if (pathname === '/history' || params.has('history')) {
    showHistory(false);
  } else if (pathname === '/results' || params.has('search_query') || params.has('q')) {
    const query = params.get('search_query') ?? params.get('q');
    if (query) await performSearch(query, params, false);
    else loadHome(true);
  } else {
    loadHome(false);
  }
}

function hydrateInitialPage(state) {
  const items = state.items || [];
  currentResults = items;

  if (state.route === 'settings') {
    showSettings(false);
    return;
  }

  if (state.route === 'history') {
    showHistory(false);
    return;
  }

  if (state.route === 'home') {
    setupPagination(resultsElement, '/api/home', state, renderFeedItem);
    return;
  }

  if (state.route === 'results') {
    input.value = state.searchQuery || '';
    searchType.value = state.searchType || 'video';
    document.querySelector('#search-prioritize').value = state.prioritize || 'relevance';
    document.querySelector('#search-upload-date').value = state.uploadDate || 'all';
    document.querySelector('#search-duration').value = state.duration || 'all';
    updateFilterVisibility();
    if (state.searchType === 'channel') {
      setupPagination(resultsElement, '/api/search', state, renderChannelResult);
    } else if (state.searchType === 'playlist') {
      setupPagination(resultsElement, '/api/search', state, renderPlaylistResult);
    } else {
      setupPagination(resultsElement, '/api/search', state, renderVideoCard);
    }
    return;
  }

  if (state.route === 'channel') {
    const videoGrid = entityContent.querySelector('.video-grid');
    if (videoGrid) {
      setupPagination(
        videoGrid,
        `/api/channel/${encodeURIComponent(state.channel?.channelId || '')}`,
        state,
        renderVideoCard,
      );
    }
    return;
  }

  if (state.route === 'playlist') {
    const playlistId = state.playlist?.playlistId || '';
    const playlistGrid = entityContent.querySelector('.playlist-video-list');
    if (playlistGrid) {
      setupPagination(
        playlistGrid,
        `/api/playlist/${encodeURIComponent(playlistId)}`,
        state,
        (item, index) => renderPlaylistEntry(item, playlistId, index),
      );
    }
    return;
  }

  if (state.route !== 'watch' || !state.video) return;

  currentVideo = state.video;
  activePlaylistId = state.playlistId || null;
  relatedResults = state.relatedItems || [];
  playlistResults = state.watchPlaylist?.items.filter((item) => typeof item.videoId === 'string') || [];
  playlistNextCursor = state.watchPlaylist?.nextCursor || null;
  watchPlaylistStatus.textContent = state.watchPlaylist?.status || '';
  retryRelatedButton.hidden = !state.relatedError;
  hasPlayerVideo = true;
  feedView.hidden = true;
  entityView.hidden = true;
  watchView.hidden = false;
  setPlayerWatchMode();
  loadSelectedPlayer(state.video);
  loadVideoComments(state.video.videoId);
  if (state.relatedCursor) {
    relatedPagination = {
      cursor: state.relatedCursor,
      hasMore: true,
      loading: false,
      listId: activePlaylistId,
      seenIds: new Set(relatedResults.map((item) => item.videoId ?? item.playlistId).filter(Boolean)),
      videoId: state.video.videoId,
    };
    relatedObserver.observe(relatedLoadMoreSentinel);
  }
  try {
    saveHistory(state.video);
  } catch (error) {
    console.error('Could not save watch history:', error);
    historyStatusElement.textContent = '再生履歴を保存できませんでした。ブラウザーの保存設定をご確認ください。';
  }
}

window.addEventListener('popstate', () => {
  renderRoute(new URLSearchParams(window.location.search));
});

updateFilterVisibility();
const initialStateElement = document.querySelector('#yourtube-initial');
try {
  const initialState = initialStateElement?.textContent?.trim();
  if (initialState) {
    hydrateInitialPage(JSON.parse(initialState));
  } else {
    renderRoute(new URLSearchParams(window.location.search));
  }
} catch (error) {
  console.error('Could not hydrate server-rendered page:', error);
  renderRoute(new URLSearchParams(window.location.search));
}
