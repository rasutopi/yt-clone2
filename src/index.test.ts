import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { app } from './index';

describe('GET /api/search', () => {
  it('requires a non-empty search query', async () => {
    const response = await app.request('/api/search?q=%20%20');

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: '検索キーワードを入力してください。',
    });
  });

  it('rejects queries longer than 100 characters', async () => {
    const query = 'a'.repeat(101);
    const response = await app.request(`/api/search?q=${query}`);

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: '検索キーワードは100文字以内で入力してください。',
    });
  });

  it('rejects unsupported filters before calling YouTube', async () => {
    const response = await app.request('/api/search?q=music&type=unknown');

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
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

    assert.equal(channelResponse.status, 400);
    assert.equal(playlistResponse.status, 400);
    assert.equal(relatedResponse.status, 400);
    assert.equal(videoResponse.status, 400);
    assert.equal(commentsResponse.status, 400);
    assert.equal(commentRepliesResponse.status, 400);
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

    assert.equal(homeResponse.status, 410);
    assert.equal(searchResponse.status, 410);
    assert.equal(commentsResponse.status, 410);
    assert.equal(commentRepliesResponse.status, 410);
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

    assert.deepEqual(responses.map((response) => response.status), [200, 200, 200, 200, 200, 200]);
    const watchHtml = await responses[0].text();
    const historyHtml = await responses[4].text();
    const settingsHtml = await responses[5].text();
    assert.equal(watchHtml.includes('有効な動画IDを指定してください。'), true);
    assert.equal(watchHtml.includes('{"route":"watch"'), true);
    assert.equal(historyHtml.includes('{"route":"history"'), true);
    assert.equal(settingsHtml.includes('{"route":"settings"'), true);
    assert.equal(settingsHtml.includes('youtube-nocookie.com'), true);
    assert.equal(settingsHtml.includes('<option value="low" selected>低画質（既定）</option>'), true);
    assert.equal(settingsHtml.includes('{{HEADER}}'), false);
    assert.equal(settingsHtml.includes('{{SIDEBAR}}'), false);
    assert.equal(settingsHtml.includes('{{SETTINGS_VIEW}}'), false);
    assert.equal(watchHtml.includes('{{INITIAL_STATE}}'), false);
  });
});
