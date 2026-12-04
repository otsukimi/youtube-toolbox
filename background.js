// YouTube ツールボックス - service worker
// content script からの依頼で、chrome.windows API を使ってブラウザウィンドウ自体を
// 操作する。
// - winfs-f11 : F11キー相当のフルスクリーン化。終了時は入る直前の状態に戻す。
// - winfs-fit : ウィンドウを動画の解像度に合わせて拡縮する。終了時は元の
//   大きさ・位置・状態（最大化など）に戻す。
chrome.runtime.onMessage.addListener(function (msg, sender) {
  if (!msg || !sender.tab) return;
  var winId = sender.tab.windowId;

  if (msg.type === 'winfs-f11') {
    chrome.windows.get(winId, function (win) {
      if (chrome.runtime.lastError || !win) return;

      if (msg.action === 'enter') {
        if (win.state === 'fullscreen') return;
        var data = {};
        data['prevState_' + winId] = win.state;
        chrome.storage.session.set(data, function () {
          chrome.windows.update(winId, { state: 'fullscreen' });
        });
      } else if (msg.action === 'exit') {
        if (win.state !== 'fullscreen') return;
        chrome.storage.session.get('prevState_' + winId, function (res) {
          var prev = res && res['prevState_' + winId];
          var target = prev === 'maximized' ? 'maximized' : 'normal';
          chrome.windows.update(winId, { state: target });
        });
      }
    });
    return;
  }

  if (msg.type === 'winfs-fit') {
    chrome.windows.get(winId, function (win) {
      if (chrome.runtime.lastError || !win) return;
      var key = 'fitPrev_' + winId;

      if (msg.action === 'enter') {
        if (win.state === 'fullscreen') return;
        if (!msg.videoWidth || !msg.videoHeight) return;
        // 目標サイズ：動画の解像度にブラウザの枠（タブバー等）の分を加えたもの。
        // 画面に収まらない場合は、アスペクト比を保って縮小する。
        var chromeW = msg.chromeWidth || 0;
        var chromeH = msg.chromeHeight || 0;
        var maxW = Math.max(240, (msg.availWidth || 99999) - chromeW);
        var maxH = Math.max(240, (msg.availHeight || 99999) - chromeH);
        var scale = Math.min(1, maxW / msg.videoWidth, maxH / msg.videoHeight);
        var updates = {
          state: 'normal',
          width: Math.round(msg.videoWidth * scale) + chromeW,
          height: Math.round(msg.videoHeight * scale) + chromeH
        };
        chrome.storage.session.get(key, function (res) {
          if (res && res[key]) {
            // 既にサイズ合わせ中（動画が変わった等）：元の大きさは保持し、
            // サイズだけ合わせ直す
            chrome.windows.update(winId, updates);
          } else {
            var data = {};
            data[key] = {
              state: win.state,
              left: win.left,
              top: win.top,
              width: win.width,
              height: win.height
            };
            chrome.storage.session.set(data, function () {
              chrome.windows.update(winId, updates);
            });
          }
        });
      } else if (msg.action === 'exit') {
        chrome.storage.session.get(key, function (res) {
          var prev = res && res[key];
          if (!prev) return;
          chrome.storage.session.remove(key, function () {
            if (prev.state === 'maximized') {
              chrome.windows.update(winId, { state: 'maximized' });
            } else {
              var upd = { state: 'normal', width: prev.width, height: prev.height };
              if (typeof prev.left === 'number') upd.left = prev.left;
              if (typeof prev.top === 'number') upd.top = prev.top;
              chrome.windows.update(winId, upd);
            }
          });
        });
      }
    });
  }
});
