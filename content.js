// YouTube ツールボックス - content script
// 統合した3機能:
//   1) 数字キー1〜9のシーク無効化（＋動作中インジケータ）
//   2) ウィンドウフルスクリーン（Wキー／コントロールバーのボタン。状態は記憶され、
//      ページ移動・リロード・新しいタブでも維持される）
//   3) Fキーで「ウィンドウフルスクリーン＋F11相当のブラウザフルスクリーン」連動
//      （ブラウザ側の切り替えは background.js が chrome.windows API で行う。
//       コンボはページ移動で完全解除される）
//   操作時には画面上部にポップアップ（トースト）で状態を表示する。
//
// 注意: YouTubeはTrusted Typesを有効化しているため、innerHTMLへの文字列代入は使わない。
// DOMはすべて createElement / createElementNS / textContent で組み立てる。
(function () {
  'use strict';

  var ACTIVE_CLASS = 'tm-winfs-active';
  var BUTTON_CLASS = 'tm-winfs-button';
  var BADGE_ID = 'tm-numseek-badge';
  var SVG_NS = 'http://www.w3.org/2000/svg';

  /* ---------- 共通 ---------- */

  // イベントの対象がテキスト入力可能な要素かどうか
  function isEditable(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.isContentEditable) return true; // コメント欄など contenteditable
    var tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  /* ---------- ウィンドウFS状態の記憶（chrome.storage） ---------- */

  var STORAGE_KEY = 'tmWinfsActive';

  function saveWinfsState(on) {
    try {
      var obj = {};
      obj[STORAGE_KEY] = !!on;
      chrome.storage.local.set(obj, function () { void chrome.runtime.lastError; });
    } catch (err) {
      // storageが使えない環境では記憶なしで動作する
    }
  }

  // 起動時に記憶した状態を復元し、他のタブでの変更にも追従する
  function restoreWinfsState() {
    try {
      chrome.storage.local.get(STORAGE_KEY, function (res) {
        if (res && res[STORAGE_KEY] && !comboOn) setActive(true);
      });
    } catch (err) {}
    try {
      chrome.storage.onChanged.addListener(function (changes, area) {
        if (area !== 'local' || !changes[STORAGE_KEY] || comboOn) return;
        var on = !!changes[STORAGE_KEY].newValue;
        if (on !== isActive()) setActive(on);
      });
    } catch (err) {}
  }

  /* ---------- 操作時のポップアップ（トースト） ---------- */

  var toastEl = null;
  var toastTimer = null;

  function showToast(text) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.style.cssText = [
        'position:fixed',
        'top:18px',
        'left:50%',
        'transform:translateX(-50%)',
        'z-index:100001',
        'background:rgba(0,0,0,0.82)',
        'color:#fff',
        'font-size:14px',
        'line-height:1.4',
        'padding:8px 16px',
        'border-radius:8px',
        'pointer-events:none',
        'opacity:0',
        'transition:opacity 0.18s ease',
        'white-space:nowrap'
      ].join(';');
      (document.body || document.documentElement).appendChild(toastEl);
    }
    toastEl.textContent = text;
    requestAnimationFrame(function () {
      if (toastEl) toastEl.style.opacity = '1';
    });
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastTimer = null;
      if (toastEl) toastEl.style.opacity = '0';
    }, 1600);
  }

  /* ---------- ウィンドウフルスクリーンの切り替え ---------- */

  function isActive() {
    return document.documentElement.classList.contains(ACTIVE_CLASS);
  }

  function notifyResize() {
    // YouTube側にサイズ再計算させる
    window.dispatchEvent(new Event('resize'));
  }

  function setActive(on) {
    document.documentElement.classList.toggle(ACTIVE_CLASS, on);
    saveWinfsState(on);
    var btn = document.querySelector('.' + BUTTON_CLASS);
    if (btn) {
      btn.setAttribute('data-active', on ? '1' : '0');
      btn.style.color = on ? '#3ea6ff' : '#fff';
      btn.title = on ? 'ウィンドウフルスクリーンを終了 (W)' : 'ウィンドウフルスクリーン (W)';
      btn.setAttribute('aria-label', btn.title);
    }
    // レイアウト確定後に数回リサイズを通知すると操作バーの幅が追従しやすい
    notifyResize();
    setTimeout(notifyResize, 50);
    setTimeout(notifyResize, 300);
  }

  function toggle() {
    if (comboOn) {
      exitCombo();
      showToast('フルスクリーンを終了しました');
      return;
    }
    var on = !isActive();
    setActive(on);
    showToast(on ? 'ウィンドウフルスクリーン ON' : 'ウィンドウフルスクリーン OFF');
  }

  /* ---------- Fキー用：ウィンドウFS＋ブラウザFS（F11相当）の同時切り替え ---------- */

  var comboOn = false;
  var comboTimer = null;
  var COMBO_DELAY_MS = 400;

  function clearComboTimer() {
    if (comboTimer) {
      clearTimeout(comboTimer);
      comboTimer = null;
    }
  }

  function signalBackground(action) {
    try {
      var p = chrome.runtime.sendMessage({ type: 'winfs-f11', action: action });
      if (p && p.catch) p.catch(function () {});
    } catch (err) {
      // backgroundが応答しない場合はウィンドウFSのみで継続する
    }
  }

  // 入る時：ウィンドウFS →（遅延）→ ブラウザFS の順。
  // 同時に切り替えるとYouTube側のサイズ再計算が中間状態で走り、シークバーがずれるため。
  function enterCombo() {
    clearComboTimer();
    comboOn = true;
    setActive(true);
    comboTimer = setTimeout(function () {
      comboTimer = null;
      if (!comboOn) return;
      signalBackground('enter');
    }, COMBO_DELAY_MS);
  }

  // 終了時：ブラウザFS →（遅延）→ ウィンドウFS の逆順。
  function exitCombo() {
    clearComboTimer();
    comboOn = false;
    signalBackground('exit');
    comboTimer = setTimeout(function () {
      comboTimer = null;
      setActive(false);
    }, COMBO_DELAY_MS);
  }

  /* ---------- ページ移動時の扱い（コンボは完全解除、ウィンドウFSは維持） ---------- */

  // 現在の動画ID（watchページ以外では null）
  function currentVideoId() {
    if (location.pathname !== '/watch') return null;
    var m = /[?&]v=([^&]+)/.exec(location.search);
    return m ? m[1] : null;
  }

  var lastVideoId = currentVideoId();

  // 移動時は間を置かず即座に解除する（プレーヤー自体が差し替わるため、
  // コンボ終了時の400msずらしは不要）
  function exitAllNow() {
    if (comboOn) {
      clearComboTimer();
      comboOn = false;
      signalBackground('exit');
    }
    if (isActive()) setActive(false);
  }

  function onNavigateFinish() {
    ensureAll();
    var id = currentVideoId();
    // コンボ（ウィンドウFS＋ブラウザFS）は、別の動画へ移った／動画ページを
    // 離れたら完全解除する。単なるウィンドウFSは解除せず、記憶した状態を維持する。
    // 同じ動画内のタイムスタンプジャンプ等ではコンボも解除しない。
    if (id !== lastVideoId && comboOn) {
      exitAllNow();
    }
    lastVideoId = id;
  }

  /* ---------- キーボード（数字キー無効化＋フルスクリーン操作を1つのハンドラに統合） ---------- */

  window.addEventListener('keydown', function (e) {
    // 動画ページ（/watch）以外ではキー操作を一切しない
    if (location.pathname !== '/watch') return;

    // Ctrl/Alt/Meta 付きはブラウザや拡張機能のショートカットの可能性があるので触らない
    if (e.ctrlKey || e.altKey || e.metaKey) return;

    // 日本語入力の変換中は触らない
    if (e.isComposing) return;

    var editable = isEditable(e.target) || isEditable(document.activeElement);

    // 数字キー1〜9のシーク無効化（0は対象外。テンキーも e.key が '1'〜'9' になる）
    if (/^[1-9]$/.test(e.key)) {
      // テキスト入力状態では通常通り入力できるようにする
      if (editable) return;
      // YouTube側のキーハンドラに届く前に止める（captureフェーズで先回り）
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      return;
    }

    // 以降のキー操作はテキスト入力中には行わない
    if (editable) return;

    var hasPlayer = !!document.querySelector('#movie_player');

    // Fキーで「ウィンドウFS＋ブラウザFS」を同時切り替え（YouTube標準のFキーを上書き）
    if ((e.key === 'f' || e.key === 'F') && hasPlayer) {
      e.preventDefault();
      e.stopPropagation();
      if (comboOn) {
        exitCombo();
        showToast('フルスクリーンを終了しました');
      } else {
        enterCombo();
        showToast('ウィンドウ＋ブラウザ フルスクリーン ON');
      }
      return;
    }

    // WキーでウィンドウFSを切り替え（動画ページのみ）
    if ((e.key === 'w' || e.key === 'W') && hasPlayer) {
      e.preventDefault();
      e.stopPropagation();
      toggle();
      return;
    }

    // Escで終了
    if (e.key === 'Escape' && isActive()) {
      if (comboOn) {
        exitCombo();
        showToast('フルスクリーンを終了しました');
      } else {
        setActive(false);
        showToast('ウィンドウフルスクリーン OFF');
      }
    }
  }, true);

  /* ---------- 数字キー無効化の動作中インジケータ ---------- */

  function createBadge() {
    var badge = document.createElement('span');
    badge.id = BADGE_ID;
    badge.title = '拡張機能「YouTube ツールボックス」が動作中です（数字キー1-9のシーク無効化）';
    badge.style.cssText = [
      'display:inline-flex',
      'align-items:center',
      'gap:5px',
      'margin-left:8px',
      'font-size:12px',
      'line-height:1.7',
      'white-space:nowrap',
      'vertical-align:middle',
      'color:var(--yt-spec-text-primary, #888)'
    ].join(';');

    var dot = document.createElement('span');
    dot.style.cssText = 'width:7px;height:7px;border-radius:50%;background:#2ba640;flex:none';
    badge.appendChild(dot);
    badge.appendChild(document.createTextNode('1 ~ 9キー無効化中'));
    return badge;
  }

  function ensureBadge() {
    if (document.getElementById(BADGE_ID)) return;
    // 指定の場所：動画ページのメニュー（ytd-watch-metadata内）
    var target = document.querySelector('#menu > .ytd-watch-metadata.style-scope')
      || document.querySelector('ytd-watch-metadata #menu');
    if (!target) return;
    target.appendChild(createBadge());
  }

  /* ---------- コントロールバーのボタン（全画面ボタンの左隣） ---------- */

  function createIcon() {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '24');
    svg.setAttribute('height', '24');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.pointerEvents = 'none';
    var path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm1 2v4h14V5H5zm0 6v8h14v-8H5z');
    svg.appendChild(path);
    return svg;
  }

  function createButton() {
    var btn = document.createElement('button');
    btn.className = 'ytp-button ' + BUTTON_CLASS;
    btn.type = 'button';
    btn.title = 'ウィンドウフルスクリーン (W)';
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('data-active', isActive() ? '1' : '0');
    // Flow Youtube Chat等と同じ流儀で、見た目はインラインスタイルで完結させる
    btn.style.cssText = [
      'background:none',
      'border:none',
      'cursor:pointer',
      'width:48px',
      'height:100%',
      'min-height:36px',
      'padding:0',
      'position:relative',
      'overflow:visible',
      'outline:none',
      'display:inline-flex',
      'align-items:center',
      'justify-content:center',
      'flex:none',
      'vertical-align:top',
      'color:' + (isActive() ? '#3ea6ff' : '#fff')
    ].join(';');
    btn.appendChild(createIcon());
    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      toggle();
    });
    return btn;
  }

  // 表示されている .ytp-right-controls を探す。
  // ページ内には非表示の複製が存在することがあり、先頭の要素が常に対象とは限らない
  // （Flow Youtube Chat も offsetParent で表示中のものを選んでいる）。
  function findRightControls() {
    var player = document.querySelector('#movie_player');
    var inPlayer = player ? player.querySelector('.ytp-right-controls') : null;
    if (inPlayer && (inPlayer.offsetParent !== null || isActive())) return inPlayer;
    var all = document.querySelectorAll('.ytp-right-controls');
    for (var i = 0; i < all.length; i++) {
      if (all[i].offsetParent !== null) return all[i];
    }
    return inPlayer || all[0] || null;
  }

  function ensureButton() {
    var controls = findRightControls();
    var existing = document.querySelector('.' + BUTTON_CLASS);
    if (existing) {
      // 表示中のコントロールバーの中にある場合だけ維持する。
      // 隠れたプレーヤー側に入ってしまっている場合は作り直す。
      if (controls && controls.contains(existing)) return;
      existing.remove();
    }
    if (!controls) return;

    var btn = createButton();
    // 全画面ボタンの「親要素」に対して、その直前に挿入する（ネストしていても左隣になる）
    var scope = controls.closest('.ytp-chrome-controls') || controls;
    var fsBtn = scope.querySelector('.ytp-fullscreen-button');
    try {
      if (fsBtn && fsBtn.parentNode) {
        fsBtn.parentNode.insertBefore(btn, fsBtn);
      } else {
        controls.appendChild(btn);
      }
    } catch (err) {
      controls.appendChild(btn);
    }
  }

  /* ---------- 起動 ---------- */

  function ensureAll() {
    ensureBadge();
    ensureButton();
  }

  function start() {
    ensureAll();
    restoreWinfsState();
    // YouTubeはSPAでDOMが差し替わるため、監視してインジケータとボタンを維持する
    var observer = new MutationObserver(ensureAll);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    window.addEventListener('yt-navigate-finish', onNavigateFinish);
    // ボタンの取りこぼし対策の定期チェック（軽い確認のみ）
    setInterval(ensureButton, 1500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
