'use strict';

// YouTube ツールボックスの設定ポップアップ。
// 各機能のオン／オフを chrome.storage.local の tmSettings に保存する。
// content.js が同じキーを読み、変更は開いているタブにも即時反映される。

var DEFAULT_SETTINGS = {
  numkey: true,
  winfs: true,
  combo: true,
  fit: false,
  exitOnEnd: false,
  pip: true,
  timestamp: true,
  names: true,
  nameFormat: 'name',
  clock: true
};

chrome.storage.local.get({ tmSettings: null }, function (items) {
  var saved = (items && items.tmSettings) || {};
  var settings = {};
  Object.keys(DEFAULT_SETTINGS).forEach(function (key) {
    if (key === 'nameFormat') {
      settings[key] = (typeof saved[key] === 'string' &&
        ['name', 'nameHandle', 'handleName'].indexOf(saved[key]) !== -1)
        ? saved[key] : DEFAULT_SETTINGS[key];
    } else {
      settings[key] = (typeof saved[key] === 'boolean') ? saved[key] : DEFAULT_SETTINGS[key];
    }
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

  // ウィンドウフルスクリーン配下の小項目（F11連動／サイズ合わせ）は、
  // 本体がオフのときは操作できないようグレーアウトする（保存値自体は保持する）。
  // 「動画の終了時にフルスクリーンを解除」は通常の全画面にも効くため、
  // 本体のオン／オフとは独立した項目として「その他の機能」に置いている。
  var subKeys = ['combo', 'fit'];
  var winfsBox = document.querySelector('input[type="checkbox"][data-key="winfs"]');
  function refreshSubStates() {
    var on = !!(winfsBox && winfsBox.checked);
    boxes.forEach(function (box) {
      if (subKeys.indexOf(box.getAttribute('data-key')) === -1) return;
      box.disabled = !on;
      var row = box.closest('.row');
      if (row) row.classList.toggle('disabled', !on);
    });
  }
  if (winfsBox) winfsBox.addEventListener('change', refreshSubStates);
  refreshSubStates();

  // 名前の表示形式（プルダウン）。「名前をチャンネル名に戻す」がオフのときは
  // 操作できないようグレーアウトする（保存値自体は保持する）
  var formatSelect = document.querySelector('select[data-setting="nameFormat"]');
  var namesBox = document.querySelector('input[type="checkbox"][data-key="names"]');
  if (formatSelect) {
    formatSelect.value = settings.nameFormat;
    formatSelect.addEventListener('change', function () {
      settings.nameFormat = formatSelect.value;
      chrome.storage.local.set({ tmSettings: settings });
    });
  }
  function refreshFormatState() {
    var on = !!(namesBox && namesBox.checked);
    if (formatSelect) {
      formatSelect.disabled = !on;
      var row = formatSelect.closest('.row');
      if (row) row.classList.toggle('disabled', !on);
    }
  }
  if (namesBox) namesBox.addEventListener('change', refreshFormatState);
  refreshFormatState();

  // パニックボタン：ウィンドウフルスクリーン関連をすべて解除する。
  // 記憶（tmWinfsActive）を消すと、全タブの content.js が storage の変更通知で
  // 通常のウィンドウFSを解除する。F11連動コンボは通知では解除されないため、
  // 全タブへ直接メッセージも送ってコンボごと終了させる（URLで絞る権限は
  // 持っていないので全タブに送り、受け手のないタブのエラーは無視する）。
  var panicButton = document.getElementById('winfsPanic');
  if (panicButton) {
    panicButton.addEventListener('click', function () {
      chrome.storage.local.set({ tmWinfsActive: false });
      try {
        chrome.tabs.query({}, function (tabs) {
          (tabs || []).forEach(function (tab) {
            try {
              chrome.tabs.sendMessage(tab.id, { type: 'tm-winfs-panic' }, function () {
                void chrome.runtime.lastError;
              });
            } catch (err) {}
          });
        });
      } catch (err) {}
      var original = panicButton.textContent;
      panicButton.textContent = '解除しました';
      setTimeout(function () { panicButton.textContent = original; }, 1600);
    });
  }
});
