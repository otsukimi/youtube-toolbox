// YouTube ツールボックス - 全画面APIブロック（MAIN world）
// ウィンドウフルスクリーン中（<html> に tm-winfs-active クラスがある間）は、
// ページ側から Fullscreen API（Element.prototype.requestFullscreen）が
// 呼ばれても全画面化しないようにする。ダブルクリック・全画面ボタン・
// Fキーなど、どの経路からの呼び出しでも防ぐための本体側の受け口。
// content.js（isolated world）からはページ側のプロトタイプを書き換え
// られないため、このファイルだけ MAIN world で実行する（manifest.json 参照）。
// 判定はクラスだけを見る：クラスの付け外しは content.js の setActive が
// 行い、DOMは world 間で共有されるため、この方法で状態が伝わる。
// コンボ（F11連動）は chrome.windows によるブラウザ側の全画面化で、
// このAPIを使わないため影響を受けない。
(function () {
  'use strict';

  function winfsActive() {
    return !!(document.documentElement &&
      document.documentElement.classList &&
      document.documentElement.classList.contains('tm-winfs-active'));
  }

  function wrap(name) {
    var proto = Element.prototype;
    var orig = proto[name];
    if (typeof orig !== 'function' || orig.__tmBlocked) return;
    var wrapped = function () {
      if (winfsActive()) {
        // 本来の requestFullscreen は Promise を返す。成功扱いの解決済み
        // Promise を返し、呼び出し側のエラー処理を刺激しない。
        return Promise.resolve();
      }
      return orig.apply(this, arguments);
    };
    wrapped.__tmBlocked = true;
    proto[name] = wrapped;
  }

  wrap('requestFullscreen');
  wrap('webkitRequestFullscreen');
  wrap('webkitRequestFullScreen');
})();
