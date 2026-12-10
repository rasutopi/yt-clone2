import { describe, expect, it } from 'bun:test';
import { app } from './index';

describe('GET /api/search', () => {
  it('requires a non-empty search query', async () => {
    const response = await app.request('/api/search?q=%20%20');

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: '検索キーワードを入力してください。',
    });
  });

  it('rejects queries longer than 100 characters', async () => {
    const query = 'a'.repeat(101);
    const response = await app.request(`/api/search?q=${query}`);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: '検索キーワードは100文字以内で入力してください。',
    });
  });

  it('rejects unsupported filters before calling YouTube', async () => {
    const response = await app.request('/api/search?q=music&type=unknown');

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: '検索フィルターの値が不正です。',
    });
  });
});

describe('public resource routes', () => {
  it('validates channel and playlist IDs', async () => {
    const channelResponse = await app.request('/api/channel/not-a-channel');
    const playlistResponse = await app.request('/api/playlist/short');
    const relatedResponse = await app.request('/api/related/short');
    const videoResponse = await app.request('/api/video/short');
    const commentsResponse = await app.request('/api/comments/short');
    const commentRepliesResponse = await app.request('/api/comments/short/invalid/replies');

    expect(channelResponse.status).toBe(400);
    expect(playlistResponse.status).toBe(400);
    expect(relatedResponse.status).toBe(400);
    expect(videoResponse.status).toBe(400);
    expect(commentsResponse.status).toBe(400);
    expect(commentRepliesResponse.status).toBe(400);
  });
});

describe('continuation routes', () => {
  it('rejects unknown continuation cursors', async () => {
    const homeResponse = await app.request('/api/home?cursor=unknown');
    const searchResponse = await app.request('/api/search?cursor=unknown');
    const commentsResponse = await app.request('/api/comments/vcJ8enqerNY?cursor=unknown');
    const commentRepliesResponse = await app.request(
      '/api/comments/vcJ8enqerNY/Ugxxxxxxxxxxxxxxxxxxxxxx/replies?cursor=unknown',
    );

    expect(homeResponse.status).toBe(410);
    expect(searchResponse.status).toBe(410);
    expect(commentsResponse.status).toBe(410);
    expect(commentRepliesResponse.status).toBe(410);
  });
});

describe('server-rendered page routes', () => {
  it('returns server-rendered HTML for shareable YouTube-style paths', async () => {
    const responses = await Promise.all([
      app.request('/watch?v=short'),
      app.request('/channel/not-a-channel'),
      app.request('/playlist?list=short'),
      app.request('/results'),
      app.request('/history'),
      app.request('/settings'),
    ]);

    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200, 200, 200]);
    const watchHtml = await responses[0].text();
    const historyHtml = await responses[4].text();
    const settingsHtml = await responses[5].text();
    expect(watchHtml.includes('有効な動画IDを指定してください。')).toBe(true);
    expect(watchHtml.includes('{"route":"watch"')).toBe(true);
    expect(historyHtml.includes('{"route":"history"')).toBe(true);
    expect(settingsHtml.includes('{"route":"settings"')).toBe(true);
    expect(settingsHtml.includes('youtube-nocookie.com')).toBe(true);
    expect(settingsHtml.includes('<option value="low" selected>低画質（既定）</option>')).toBe(true);
    expect(settingsHtml.includes('{{HEADER}}')).toBe(false);
    expect(settingsHtml.includes('{{SIDEBAR}}')).toBe(false);
    expect(settingsHtml.includes('{{SETTINGS_VIEW}}')).toBe(false);
    expect(watchHtml.includes('{{INITIAL_STATE}}')).toBe(false);
  });
});
