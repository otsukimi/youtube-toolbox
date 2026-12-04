'use strict';

// YouTube ツールボックスの設定ポップアップ。
// 各機能のオン／オフを chrome.storage.local の tmSettings に保存する。
// content.js が同じキーを読み、変更は開いているタブにも即時反映される。

var DEFAULT_SETTINGS = {
  numkey: true,
  winfs: true,
  combo: true,
  fit: false,
  pip: true,
  timestamp: true,
  names: true,
  clock: true
};

chrome.storage.local.get({ tmSettings: null }, function (items) {
  var saved = (items && items.tmSettings) || {};
  var settings = {};
  Object.keys(DEFAULT_SETTINGS).forEach(function (key) {
    settings[key] = (typeof saved[key] === 'boolean') ? saved[key] : DEFAULT_SETTINGS[key];
  });

  var boxes = document.querySelectorAll('input[type="checkbox"][data-key]');
  boxes.forEach(function (box) {
    var key = box.getAttribute('data-key');
    box.checked = !!settings[key];
    box.addEventListener('change', function () {
      settings[key] = box.checked;
      chrome.storage.local.set({ tmSettings: settings });
    });
  });
});
