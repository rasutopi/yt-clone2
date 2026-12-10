# YourTube

YouTube.jsとHonoで作った、動画検索・再生用の独立したWebクライアントです。検索結果はYouTube.jsから取得し、動画はYouTubeのプライバシー強化埋め込みプレイヤーで再生します。YouTubeとは提携していません。

## 機能

- 動画・チャンネル・プレイリスト検索、並び替え、アップロード日・長さのフィルター
- ホーム、検索・チャンネル・プレイリスト一覧、関連動画の無限スクロール
- YouTube風の `/watch?v=...`、`/channel/...`、`/playlist?list=...`、`/results?search_query=...` 形式のURL
- URLへの直接アクセスや再読み込みでは、Honoがページ内容を含むHTMLをサーバーから返却
- アプリ内の移動はSPAとして動作し、再生を維持したままURL・戻る／進むを同期
- 動画カードや再生ページでチャンネルアイコンを表示し、チャンネルページへ移動
- 動画の概要欄とチャンネルページの説明を表示
- ホームの公開おすすめ動画と、再生ページのYouTube API由来の関連動画
- ページを移動しても再生を続けるミニプレイヤー
- 公開チャンネルの動画一覧と公開プレイリストの閲覧・再生。ホームや関連動画にもプレイリストを表示
- `/watch?v=動画ID&list=再生リストID` から再生リストを連続再生し、再生キューを表示
- 動画・チャンネル・プレイリストのリンクは通常のリンク操作にも対応
- ミニプレイヤーから再生画面を開くと、現在の動画と再生リストをURLに反映
- YouTubeプレイリストURLまたはIDからの直接オープン
- 再生履歴のブラウザー内保存（最大100件、アカウント同期なし）

サイト全体を環境変数で設定する単一アカウントで保護します。ログインセッションはHttpOnly/SameSite Cookieに保存したJWTで管理し、有効期限は8時間です。YouTubeへのログインや非公開コンテンツには対応していません。

## 開発

### Node.js

Node.js 20以降を使用する場合は、プロジェクトのルートで実行します。

```sh
npm install
```

PowerShellでログイン情報とJWT署名鍵を設定して起動します。`JWT_SECRET` には `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"` で生成した値を設定してください。

```powershell
$env:APP_USERNAME = "your-user"
$env:APP_PASSWORD = "use-a-strong-password"
$env:JWT_SECRET = "<生成した32バイト以上のランダム値>"
npm run dev:node
```

本番相当の起動には `npm run start:node` を使用します。環境変数を設定せずに起動した場合は、サイトへのアクセスとログインが拒否されます。HTTPSの本番環境では `NODE_ENV=production` を設定するとセッションCookieに `Secure` 属性が付きます。

### Bun

Bunをインストールしたあと、プロジェクトのルートで実行します。

```sh
bun install
bun run dev
```

Bun起動時も同じ認証用環境変数が必要です。ブラウザーで `http://localhost:3000` を開きます。ポートを変える場合は `PORT` 環境変数を設定してください。

## 検証

```sh
npm run typecheck
npm test
```

YouTubeの内部APIを利用しています。YouTubeおよび各チャンネルとは独立して運営されています。
