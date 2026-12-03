# Simple Serial Monitor

COM ポートと TCP に対応した Windows x64 用のシリアルモニターです。VS Code から独立して動作する単体アプリです。

[Windows インストーラーをダウンロード](https://github.com/kumamuk-git/SimpleSerialMonitor/releases/latest)

![ダークテーマでサンプルデータを受信した画面](docs/screenshots/monitor-dark.png)

模擬 COM ポートでサンプルデータを受信したときの画面です。[ライトテーマの画面](docs/screenshots/monitor-light.png)

## インストール

リリースの Assets から `SimpleSerialMonitor-Setup-1.0.0.exe` をダウンロードして実行してください。インストール後はスタートメニューから「Simple Serial Monitor」を開けます。インストーラーは未署名です。

## 使い方

1. COM ポートとボーレート、または TCP のホストとポート番号を指定し、「接続」を押します。ボーレートは一覧から選べます。任意の値を使う場合は「カスタム…」を選んで入力します。
2. 送信欄にデータを入力して Enter を押します。受信の表示形式と送信形式は、テキスト、HEX、BIN から選べます。送信時は改行コードも指定できます。
3. ログを残す場合はツールバーのログ保存ボタンでファイルを選びます。保存開始後に受信したバイトをそのまま記録します。画面の表示形式やタイムスタンプの設定はファイルに影響しません。

## COM ポートの通知とタスクトレイ

ウィンドウを閉じるとそのモニターの接続は切れますが、タスクトレイでは COM ポートの監視が続きます。新しい COM ポートの通知をクリックすると、そのポートが選択されたモニターが開きます。通信を始めるときは「接続」を押してください。

タスクトレイアイコンの右クリックメニューから、新規モニターの起動、自動起動の設定、アプリの終了ができます。「Windows ログイン時に起動」を有効にすると、ログイン時はトレイだけが起動します。

通知の表示は Windows の通知設定に従います。

## ソースからの実行とビルド

Node.js 22.12 以降を使用してください。

```powershell
npm ci
npm start
npm test
npm run build
```

`npm run build` は `dist` に Windows x64 用インストーラーを出力します。

## ライセンスと参考資料

このアプリのソースコードは [MIT ライセンス](LICENSE) で公開します。同梱するソフトウェアのライセンスは [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt) とインストール先のライセンスファイルに記載しています。

Microsoft 製 Serial Monitor 拡張機能の公開仕様を参考に、単体アプリとして独立に実装しました。COM ポートの追加通知は PortPop を参考にしました。

- [Microsoft Serial Monitor の公開仕様](https://learn.microsoft.com/en-us/cpp/embedded/serial-monitor?view=msvc-170)
- [PortPop](https://github.com/tomozh/PortPop)

