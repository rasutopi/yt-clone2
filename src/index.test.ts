import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

process.env.APP_USERNAME = 'test-user';
process.env.APP_PASSWORD = 'test-password';
process.env.JWT_SECRET = 'test-secret-with-more-than-thirty-two-bytes';

const { app } = await import('./index');

const loginResponse = await app.request('/api/auth/login', {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    username: 'test-user',
    password: 'test-password',
    next: '/settings',
  }),
});
const sessionCookie = loginResponse.headers.get('set-cookie')?.split(';')[0];

async function authRequest(path: string, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  if (sessionCookie) headers.set('cookie', sessionCookie);
  return app.request(path, { ...init, headers });
}

describe('site authentication', () => {
  it('redirects unauthenticated pages and rejects unauthenticated API requests', async () => {
    const pageResponse = await app.request('/settings');
    const apiResponse = await app.request('/api/home');
    const assetResponse = await app.request('/assets/app.js');
    const loginPage = await app.request('/login?next=%2Fsettings');

    assert.equal(pageResponse.status, 302);
    assert.equal(pageResponse.headers.get('location'), '/login?next=%2Fsettings');
    assert.equal(apiResponse.status, 401);
    assert.equal(assetResponse.status, 302);
    assert.equal(loginPage.status, 200);
    assert.match(await loginPage.text(), /name="password"/);
  });

  it('issues a valid HttpOnly JWT cookie on successful login', async () => {
    assert.equal(loginResponse.status, 303);
    assert.equal(loginResponse.headers.get('location'), '/settings');
    assert.match(loginResponse.headers.get('set-cookie') ?? '', /HttpOnly/);
    assert.match(loginResponse.headers.get('set-cookie') ?? '', /SameSite=Strict/);
    assert.equal((await authRequest('/api/video/short')).status, 400);
  });

  it('rejects invalid credentials and prevents external post-login redirects', async () => {
    const invalidLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        username: 'test-user',
        password: 'wrong-password',
        next: 'https://example.com',
      }),
    });

    assert.equal(invalidLogin.status, 401);
    assert.match(await invalidLogin.text(), /ユーザー名またはパスワードが正しくありません/);

    const externalNextLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        username: 'test-user',
        password: 'test-password',
        next: 'https://example.com',
      }),
    });
    assert.equal(externalNextLogin.headers.get('location'), '/');
  });

  it('clears the session cookie on logout', async () => {
    const response = await app.request('/api/auth/logout', { method: 'POST' });

    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/login');
    assert.match(response.headers.get('set-cookie') ?? '', /Max-Age=0/);
  });
});

describe('GET /api/search', () => {
  it('requires a non-empty search query', async () => {
    const response = await authRequest('/api/search?q=%20%20');

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: '検索キーワードを入力してください。',
    });
  });

  it('rejects queries longer than 100 characters', async () => {
    const query = 'a'.repeat(101);
    const response = await authRequest(`/api/search?q=${query}`);

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: '検索キーワードは100文字以内で入力してください。',
    });
  });

  it('rejects unsupported filters before calling YouTube', async () => {
    const response = await authRequest('/api/search?q=music&type=unknown');

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: '検索フィルターの値が不正です。',
    });
  });
});

describe('public resource routes', () => {
  it('validates channel and playlist IDs', async () => {
    const channelResponse = await authRequest('/api/channel/not-a-channel');
    const playlistResponse = await authRequest('/api/playlist/short');
    const relatedResponse = await authRequest('/api/related/short');
    const videoResponse = await authRequest('/api/video/short');
    const commentsResponse = await authRequest('/api/comments/short');
    const commentRepliesResponse = await authRequest('/api/comments/short/invalid/replies');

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
    const homeResponse = await authRequest('/api/home?cursor=unknown');
    const searchResponse = await authRequest('/api/search?cursor=unknown');
    const commentsResponse = await authRequest('/api/comments/vcJ8enqerNY?cursor=unknown');
    const commentRepliesResponse = await authRequest(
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
      authRequest('/watch?v=short'),
      authRequest('/channel/not-a-channel'),
      authRequest('/playlist?list=short'),
      authRequest('/results'),
      authRequest('/history'),
      authRequest('/settings'),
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
