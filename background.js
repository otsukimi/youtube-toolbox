// YouTube ツールボックス - service worker
// content script からの依頼で、chrome.windows API を使いブラウザウィンドウ自体を
// フルスクリーン化する（F11キーと同等）。終了時は、入る直前の状態（最大化など）に戻す。
chrome.runtime.onMessage.addListener(function (msg, sender) {
  if (!msg || msg.type !== 'winfs-f11' || !sender.tab) return;
  var winId = sender.tab.windowId;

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
});
