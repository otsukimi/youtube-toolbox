// YouTube ツールボックス - content script
// 統合した3機能:
//   1) 数字キー1〜9のシーク無効化（＋動作中インジケータ）
//   2) ウィンドウフルスクリーン（Wキー／コントロールバーのボタン。状態は記憶され、
//      ページ移動・リロード・新しいタブでも維持される）
//   3) Fキーで「ウィンドウフルスクリーン＋F11相当のブラウザフルスクリーン」連動
//      （ブラウザ側の切り替えは background.js が chrome.windows API で行う。
//       コンボはページ移動で完全解除される）
//   操作時には画面上部にポップアップ（トースト）で状態を表示する。
//   4) タイムスタンプクリック時のスクロール防止（コメント・概要欄の時刻リンクと
//      チャプターを、ページ遷移やスクロールなしに直接シークする）
//   5) コメント欄の投稿者名を、ハンドル（@...）からチャンネル名（ユーザー名）に戻す
//   6) ライブ時計：プレイヤーの時間表示の隣に、再生位置に対応する実時刻
//      （配信開始時刻＋再生位置）を表示する（ライブ／プレミア公開のみ）
//   7) コントロールバーのピクチャーインピクチャー（PiP）ボタン
//      （ウィンドウFSボタンの左隣。クリックでPiPの開始／終了）
//   各機能はツールバーのアイコンをクリックすると出るポップアップから
//   個別にオン／オフできる（設定は chrome.storage.local の tmSettings）。
//   ウィンドウFSの追加設定として「ウィンドウを動画サイズに合わせる」もある
//   （ウィンドウ自体の拡縮は background.js が chrome.windows で行う）。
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

  /* ---------- ウィンドウを動画サイズに合わせる ---------- */
  // ウィンドウFSの間だけ、ブラウザウィンドウ自体を動画の解像度に合わせて拡縮する
  // （background.js が chrome.windows で実行し、終了時は元の大きさ・位置に戻す）。

  function requestFit() {
    var video = document.querySelector('video');
    if (!video) return;
    if (!video.videoWidth || !video.videoHeight) {
      // 動画のメタデータがまだなら、読み込まれたタイミングで一度だけ再試行する
      video.addEventListener('loadedmetadata', function h() {
        video.removeEventListener('loadedmetadata', h);
        if (isActive() && settings.fit && !comboOn) requestFit();
      });
      return;
    }
    try {
      var p = chrome.runtime.sendMessage({
        type: 'winfs-fit',
        action: 'enter',
        videoWidth: video.videoWidth,
        videoHeight: video.videoHeight,
        chromeWidth: window.outerWidth - window.innerWidth,
        chromeHeight: window.outerHeight - window.innerHeight,
        availWidth: screen.availWidth,
        availHeight: screen.availHeight
      });
      if (p && p.catch) p.catch(function () {});
    } catch (err) {}
  }

  function requestUnfit() {
    try {
      var p = chrome.runtime.sendMessage({ type: 'winfs-fit', action: 'exit' });
      if (p && p.catch) p.catch(function () {});
    } catch (err) {}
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
    if (settings.fit) {
      // コンボ（F11連動）の入り口ではサイズ合わせをしない（直後に全画面化されるため）
      if (on && !comboOn) requestFit();
      if (!on) requestUnfit();
    }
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
    processCommentNames();
    var id = currentVideoId();
    // コンボ（ウィンドウFS＋ブラウザFS）は、別の動画へ移った／動画ページを
    // 離れたら完全解除する。単なるウィンドウFSは解除せず、記憶した状態を維持する。
    // 同じ動画内のタイムスタンプジャンプ等ではコンボも解除しない。
    if (id !== lastVideoId && comboOn) {
      exitAllNow();
    }
    // ウィンドウFSを維持したまま別の動画へ移ったら、新しい動画のサイズに合わせ直す
    if (id !== lastVideoId && isActive() && settings.fit && !comboOn) requestFit();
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
    if (settings.numkey && /^[1-9]$/.test(e.key)) {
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
    if ((e.key === 'f' || e.key === 'F') && hasPlayer && settings.winfs && settings.combo) {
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
    if ((e.key === 'w' || e.key === 'W') && hasPlayer && settings.winfs) {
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

  /* ---------- 機能のオン／オフ設定 ---------- */
  // ツールバーのアイコンをクリックすると出るポップアップ（popup.html）から変更する。
  // chrome.storage.local の tmSettings に保存され、開いているタブにも即時反映される。

  var DEFAULT_SETTINGS = {
    numkey: true,     // 数字キー1〜9のシーク無効化
    winfs: true,      // ウィンドウフルスクリーン（Wキー／ボタン）
    combo: true,      // FキーでF11連動フルスクリーン
    fit: false,       // ウィンドウFS時にウィンドウを動画サイズに合わせる
    pip: true,        // コントロールバーのPiPボタン
    timestamp: true,  // タイムスタンプのスクロール防止
    names: true,      // コメント欄の名前をユーザー名に戻す
    clock: true       // ライブ時計
  };
  var settings = {};
  for (var sk in DEFAULT_SETTINGS) settings[sk] = DEFAULT_SETTINGS[sk];

  function applySettings(saved) {
    if (saved) {
      for (var k in DEFAULT_SETTINGS) {
        if (typeof saved[k] === 'boolean') settings[k] = saved[k];
      }
    }
    onSettingsChanged();
  }

  function loadSettings() {
    try {
      chrome.storage.local.get({ tmSettings: null }, function (items) {
        applySettings(items && items.tmSettings);
      });
    } catch (e) { /* 読み込みに失敗しても初期値（全てオン）で動作する */ }
  }

  // 設定変更時の後片付け（オフにした機能の表示物を消す／入りっぱなしを解除する）
  function onSettingsChanged() {
    if (!settings.numkey) {
      var badge = document.getElementById(BADGE_ID);
      if (badge) badge.remove();
    }
    if (!settings.winfs) {
      var btn = document.querySelector('.' + BUTTON_CLASS);
      if (btn) btn.remove();
      if (comboOn) exitCombo();
      else if (winfsActive) setActive(false, true);
    } else if (!settings.combo && comboOn) {
      exitCombo();
    }
    if (!settings.clock) removeClock();
    if (!settings.pip) removePipButton();
    if (!settings.fit) requestUnfit();
    else if (isActive() && !comboOn) requestFit();
    ensureAll();
  }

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
    if (!settings.numkey) {
      var offBadge = document.getElementById(BADGE_ID);
      if (offBadge) offBadge.remove();
      return;
    }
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
    if (!settings.winfs) return;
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

  /* ---------- コントロールバーのPiPボタン（ウィンドウFSボタンの左隣） ---------- */

  var PIP_BUTTON_CLASS = 'tm-pip-button';

  function createPipIcon() {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '24');
    svg.setAttribute('height', '24');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.pointerEvents = 'none';
    var path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'M19 7h-8v6h8V7zm2-4H3a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h18a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm0 16H3V5h18v14z');
    svg.appendChild(path);
    return svg;
  }

  function isPipActive() {
    return !!document.pictureInPictureElement;
  }

  function updatePipButton() {
    var btn = document.querySelector('.' + PIP_BUTTON_CLASS);
    if (!btn) return;
    var on = isPipActive();
    btn.setAttribute('data-active', on ? '1' : '0');
    btn.style.color = on ? '#3ea6ff' : '#fff';
  }

  function togglePip() {
    try {
      if (isPipActive()) {
        document.exitPictureInPicture().catch(function () {});
        return;
      }
      var video = document.querySelector('#movie_player video') || document.querySelector('video');
      if (!video || video.disablePictureInPicture) return;
      var p = video.requestPictureInPicture();
      if (p && p.catch) p.catch(function () {});
    } catch (err) {}
  }

  function createPipButton() {
    var btn = document.createElement('button');
    btn.className = 'ytp-button ' + PIP_BUTTON_CLASS;
    btn.type = 'button';
    btn.title = 'ピクチャーインピクチャー';
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('data-active', isPipActive() ? '1' : '0');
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
      'color:' + (isPipActive() ? '#3ea6ff' : '#fff')
    ].join(';');
    btn.appendChild(createPipIcon());
    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      togglePip();
    });
    return btn;
  }

  function ensurePipButton() {
    if (!settings.pip) return;
    var controls = findRightControls();
    var existing = document.querySelector('.' + PIP_BUTTON_CLASS);
    if (existing) {
      if (controls && controls.contains(existing)) {
        updatePipButton();
        return;
      }
      existing.remove();
    }
    if (!controls) return;

    var btn = createPipButton();
    // ウィンドウFSボタンがあればその左隣、なければ全画面ボタンの左隣に入れる
    var scope = controls.closest('.ytp-chrome-controls') || controls;
    var winfsBtn = scope.querySelector('.' + BUTTON_CLASS);
    var fsBtn = scope.querySelector('.ytp-fullscreen-button');
    try {
      if (winfsBtn && winfsBtn.parentNode) {
        winfsBtn.parentNode.insertBefore(btn, winfsBtn);
      } else if (fsBtn && fsBtn.parentNode) {
        fsBtn.parentNode.insertBefore(btn, fsBtn);
      } else {
        controls.appendChild(btn);
      }
    } catch (err) {
      controls.appendChild(btn);
    }
  }

  function removePipButton() {
    var btn = document.querySelector('.' + PIP_BUTTON_CLASS);
    if (btn) btn.remove();
  }

  // PiPの開始／終了に合わせてボタンの色を切り替える
  document.addEventListener('enterpictureinpicture', updatePipButton);
  document.addEventListener('leavepictureinpicture', updatePipButton);

  /* ---------- タイムスタンプクリック時のスクロール防止 ---------- */
  // 拡張機能「prevent timestamp scrolling for YouTube」(Copyright (c) 2023 Akisato Li,
  // MIT License) のコードを基に組み込んだもの。コメント欄や概要欄のタイムスタンプ／
  // チャプターをクリックしたとき、ページ遷移やスクロールをせずにその時刻へシークする。

  function tsVideoIdFromUrl(url) {
    try {
      var u = new URL(url, 'https://www.youtube.com/watch');
      if (u.pathname === '/watch') return u.searchParams.get('v');
      if (u.pathname.indexOf('/live/') === 0) return u.pathname.split('/')[2] || null;
      return null;
    } catch (err) {
      return null;
    }
  }

  function tsParam(url, key) {
    try {
      return new URL(url, 'https://www.youtube.com/watch').searchParams.get(key);
    } catch (err) {
      return null;
    }
  }

  // "90" / "90s" / "1m30s" / "1h2m3s" を秒に変換する
  function tsParseTime(t) {
    if (t === null || t === undefined) return 0;
    if (/^\d+$/.test(t)) return parseInt(t, 10);
    var m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t);
    if (!m) return parseInt(t, 10) || 0;
    return (parseInt(m[1] || '0', 10) * 3600)
      + (parseInt(m[2] || '0', 10) * 60)
      + parseInt(m[3] || '0', 10);
  }

  // 要素のテキストがタイムスタンプ形式（例: 12:34 / 1:02:03）かどうか
  function tsIsTimestampText(ele) {
    var str = ele.textContent || '';
    var ctColon = 0;
    var ctNum = 0;
    for (var i = 0; i < str.length; i++) {
      var c = str[i];
      if (c === ':') {
        if (ctNum === 1 || ctNum === 2) { ctNum = 0; ctColon++; }
        else return false;
      } else if (c >= '0' && c <= '9') {
        ctNum++;
      } else {
        return false;
      }
    }
    return ctNum === 2 && (ctColon === 1 || ctColon === 2);
  }

  // ページ翻訳で <font> が挟まる場合の調整（元コードの挙動に合わせる）
  function tsToOriginal(ele) {
    if (ele.tagName === 'FONT' && ele.parentElement && ele.parentElement.parentElement) {
      return ele.parentElement.parentElement;
    }
    return ele;
  }

  function tsIsEndpoint(videoId, ele) {
    return !!ele &&
      ele.tagName === 'A' &&
      ele.getAttribute('id') === 'endpoint' &&
      tsVideoIdFromUrl(ele.getAttribute('href')) === videoId &&
      tsParam(ele.getAttribute('href'), 't') !== null;
  }

  // チャプターのendpointはクリック対象の子要素になっていることがあるため、
  // 最大3回まで親要素をたどって探す
  function tsGetEndpoint(videoId, ele) {
    for (var i = 0; i < 4; i++) {
      if (!ele) break;
      if (tsIsEndpoint(videoId, ele)) return ele;
      ele = ele.parentElement;
    }
    return null;
  }

  function tsSeek(linkEle, event) {
    var video = document.querySelector('video');
    if (!video) return;
    video.currentTime = tsParseTime(tsParam(linkEle.getAttribute('href'), 't'));
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }

  document.addEventListener('click', function (event) {
    if (!settings.timestamp) return;
    if (!(location.pathname === '/watch' || location.pathname.indexOf('/live/') === 0)) return;
    var videoId = tsVideoIdFromUrl(location.href);
    if (!videoId) return;
    var target = event.target;
    if (!target || target.nodeType !== 1) return;

    // タイムスタンプ（この動画への時刻リンク）
    if (tsIsTimestampText(target)) {
      var link = tsToOriginal(target);
      if (link && link.getAttribute && tsVideoIdFromUrl(link.getAttribute('href')) === videoId) {
        tsSeek(link, event);
        return;
      }
    }

    // チャプター
    var endpoint = tsGetEndpoint(videoId, tsToOriginal(target));
    if (endpoint) tsSeek(endpoint, event);
  }, true);

  /* ---------- コメント欄の名前をハンドルからユーザー名に戻す ---------- */
  // 拡張機能「YouTubeコメント欄の名前を元に戻す」と同等の中心機能を自前実装したもの
  // （元のコードは組み込まず、仕組みのみ参考にした）。
  // 投稿者のチャンネルIDからRSSフィードのタイトル（＝チャンネル名）を取得して
  // 置き換える。ハンドル形式のリンクはチャンネルページの og:title から解決する。
  // 対象は動画ページのコメント投稿者名のみ（ライブチャット・Studioは対象外）。

  var channelNameCache = {};  // key -> チャンネル名（'' は取得失敗）
  var nameWaiters = {};       // key -> [適用関数]

  function decodeEntities(s) {
    return s.replace(/&amp;/g, '&').replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  }

  function fetchNameByChannelId(channelId, done) {
    fetch('https://www.youtube.com/feeds/videos.xml?channel_id=' + encodeURIComponent(channelId))
      .then(function (res) { return res.ok ? res.text() : ''; })
      .then(function (xml) {
        var name = '';
        if (xml) {
          var doc = new DOMParser().parseFromString(xml, 'text/xml');
          var title = doc.querySelector('title');
          if (title) name = (title.textContent || '').trim();
        }
        done(name);
      })
      .catch(function () { done(''); });
  }

  function fetchNameByHandle(handle, done) {
    fetch('https://www.youtube.com/' + handle)
      .then(function (res) { return res.ok ? res.text() : ''; })
      .then(function (html) {
        var name = '';
        var m = /<meta property="og:title" content="([^"]*)"/.exec(html || '');
        if (m) name = decodeEntities(m[1]).trim();
        done(name);
      })
      .catch(function () { done(''); });
  }

  function resolveChannelName(key, fetcher, apply) {
    if (channelNameCache[key] !== undefined) {
      if (channelNameCache[key]) apply(channelNameCache[key]);
      return;
    }
    if (nameWaiters[key]) {
      nameWaiters[key].push(apply);
      return;
    }
    nameWaiters[key] = [apply];
    fetcher(function (name) {
      channelNameCache[key] = name;
      var ws = nameWaiters[key] || [];
      delete nameWaiters[key];
      if (name) {
        for (var i = 0; i < ws.length; i++) ws[i](name);
      }
    });
  }

  function processAuthorLink(link) {
    var href = link.getAttribute('href') || '';
    if (!href) return;
    // YouTubeはDOM要素を使い回すため、処理済み判定はhrefとセットで持つ
    if (link.getAttribute('data-tm-name-for') === href) return;
    link.setAttribute('data-tm-name-for', href);

    var apply = function (name) {
      if (link.getAttribute('href') !== href) return; // 別の投稿者に使い回されていたら何もしない
      if (!link.title) link.title = (link.textContent || '').trim();
      link.textContent = name;
    };

    var idMatch = /\/channel\/(UC[\w-]+)/.exec(href);
    if (idMatch) {
      (function (id) {
        resolveChannelName('id:' + id, function (done) { fetchNameByChannelId(id, done); }, apply);
      })(idMatch[1]);
      return;
    }
    var handleMatch = /\/(@[^\/?#]+)/.exec(href);
    if (handleMatch) {
      (function (h) {
        resolveChannelName('h:' + h, function (done) { fetchNameByHandle(h, done); }, apply);
      })(handleMatch[1]);
    }
  }

  function processCommentNames() {
    if (!settings.names) return;
    if (location.pathname !== '/watch') return;
    var links = document.querySelectorAll(
      'ytd-comment-thread-renderer #author-text, ytd-comment-view-model #author-text, ytd-comment-renderer #author-text'
    );
    for (var i = 0; i < links.length; i++) processAuthorLink(links[i]);
  }

  /* ---------- ライブ時計 ---------- */
  // 拡張機能「YouTubeLiveClock」の時計表示要素だけを抽出して自前実装したもの
  // （元のコードは組み込まず、表示の仕組みのみ参考にした）。
  // プレイヤーの時間表示（再生位置 / 長さ）の右隣に、再生位置に対応する実時刻
  // （配信開始時刻＋再生位置）を表示する。対象はライブ配信とプレミア公開
  // （いずれもアーカイブ含む）で、開始時刻が取得できない通常動画では表示しない。
  // 開始時刻はページ内のプレイヤー情報（liveBroadcastDetails.startTimestamp）から
  // 取得する。本家のような外部APIは使わない。表示形式は本家の初期設定
  // 「(Y-M-D H:I:S)」に固定（例: (2026-12-04 03:04:05)）。

  var CLOCK_FORMAT = '(Y-M-D H:I:S)';
  var liveStartCache = {};    // videoId -> 開始時刻(ms) / null（ライブでない）
  var liveStartPending = {};  // videoId -> true（取得中）
  var clockTimerStarted = false;

  function zerofill(num, digit) {
    return (Array(digit).join('0') + num).slice(-digit);
  }

  // 本家の createClockFormatter と同じ記法で日時を整形する
  function formatClock(date) {
    var parts = {
      Y: function () { return '' + date.getFullYear(); },
      y: function () { return ('' + date.getFullYear()).substring(2, 4); },
      M: function () { return zerofill(date.getMonth() + 1, 2); },
      m: function () { return '' + (date.getMonth() + 1); },
      D: function () { return zerofill(date.getDate(), 2); },
      d: function () { return '' + date.getDate(); },
      H: function () { return zerofill(date.getHours(), 2); },
      h: function () { return '' + date.getHours(); },
      I: function () { return zerofill(date.getMinutes(), 2); },
      i: function () { return '' + date.getMinutes(); },
      S: function () { return zerofill(date.getSeconds(), 2); },
      s: function () { return '' + date.getSeconds(); },
      W: function () { return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getDay()]; },
      w: function () { return ['日', '月', '火', '水', '木', '金', '土'][date.getDay()]; }
    };
    var out = '';
    for (var i = 0; i < CLOCK_FORMAT.length; i++) {
      var c = CLOCK_FORMAT[i];
      out += parts[c] ? parts[c]() : c;
    }
    return out;
  }

  // "1:23:45" のような時刻テキストを秒に変換する（本家の convertTimeToSec 相当）
  function convertTimeToSec(str) {
    var p = (str || '').split(':');
    var sec = 0;
    if (p.length === 2) sec = p[0] * 60 + p[1] * 1;
    else if (p.length === 3) sec = p[0] * 3600 + p[1] * 60 + p[2] * 1;
    else if (p.length === 4) sec = p[0] * 86400 + p[1] * 3600 + p[2] * 60 + p[3] * 1;
    return sec;
  }

  // ページHTML（または埋め込みJSON）から配信開始時刻を取り出す
  function extractLiveStart(text) {
    if (!text) return null;
    var idx = text.indexOf('liveBroadcastDetails');
    if (idx === -1) return null;
    var m = /"startTimestamp":"([^"]+)"/.exec(text.slice(idx, idx + 600));
    if (!m) return null;
    var t = new Date(m[1]).getTime();
    return isNaN(t) ? null : t;
  }

  // 初期表示のページに埋め込まれたプレイヤー情報から探す（別動画の情報と
  // 混ざらないよう、対象のvideoIdを含むスクリプトだけを見る）
  function liveStartFromDom(videoId) {
    var scripts = document.querySelectorAll('script');
    for (var i = 0; i < scripts.length; i++) {
      var txt = scripts[i].textContent || '';
      if (txt.indexOf('liveBroadcastDetails') !== -1 &&
          txt.indexOf('"videoId":"' + videoId + '"') !== -1) {
        var t = extractLiveStart(txt);
        if (t !== null) return t;
      }
    }
    return null;
  }

  function resolveLiveStart(videoId, done) {
    if (liveStartCache[videoId] !== undefined) {
      done(liveStartCache[videoId]);
      return;
    }
    if (liveStartPending[videoId]) {
      setTimeout(function () { resolveLiveStart(videoId, done); }, 500);
      return;
    }
    liveStartPending[videoId] = true;

    var fromDom = liveStartFromDom(videoId);
    if (fromDom !== null) {
      liveStartCache[videoId] = fromDom;
      liveStartPending[videoId] = false;
      done(fromDom);
      return;
    }
    // ページ遷移（SPA）で埋め込み情報が古い場合は、その動画のページを取得して探す
    fetch('https://www.youtube.com/watch?v=' + encodeURIComponent(videoId))
      .then(function (res) { return res.ok ? res.text() : ''; })
      .then(function (html) {
        var t = extractLiveStart(html);
        liveStartCache[videoId] = t;
        liveStartPending[videoId] = false;
        done(t);
      })
      .catch(function () {
        liveStartCache[videoId] = null;
        liveStartPending[videoId] = false;
        done(null);
      });
  }

  function removeClock() {
    var el = document.getElementById('tm-live-clock');
    if (el) el.remove();
  }

  function insertClock(start) {
    var duration = document.querySelector('#movie_player .ytp-time-duration') ||
      document.querySelector('.ytp-time-duration');
    if (!duration || !duration.parentNode) return;
    var el = document.getElementById('tm-live-clock');
    if (!el) {
      el = document.createElement('span');
      el.id = 'tm-live-clock';
      el.style.cssText = 'color: #ddd;';
    }
    if (el.previousSibling !== duration) {
      duration.parentNode.insertBefore(el, duration.nextSibling);
    }
    // 同じ値でもsetAttributeするとDOM変更として記録され、MutationObserver経由で
    // ensureClockが再入してしまうため、変わるときだけ書き換える
    if (el.getAttribute('data-live-start') !== '' + start) {
      el.setAttribute('data-live-start', '' + start);
    }
    updateClock();
    if (!clockTimerStarted) {
      clockTimerStarted = true;
      setInterval(updateClock, 500);
    }
  }

  function updateClock() {
    var el = document.getElementById('tm-live-clock');
    if (!el) return;
    var start = parseInt(el.getAttribute('data-live-start') || '', 10);
    if (isNaN(start)) return;
    var current = document.querySelector('#movie_player .ytp-time-current') ||
      document.querySelector('.ytp-time-current');
    var sec;
    if (current && current.textContent) {
      // シークバー操作中も表示位置に追従させるため、再生位置の表示テキストを使う
      sec = convertTimeToSec(current.textContent.trim());
    } else {
      var video = document.querySelector('video');
      if (!video) return;
      sec = Math.floor(video.currentTime || 0);
    }
    var text = ' ' + formatClock(new Date(start + sec * 1000));
    // 同じ文字列でも代入するとテキストノードが差し替わりDOM変更が発生し、
    // MutationObserver → ensureAll → ensureClock → updateClock の無限ループで
    // ページがフリーズする（時計が出るライブ／アーカイブページでのみ発生）。
    // 変わるときだけ書き換えること。
    if (el.textContent !== text) el.textContent = text;
  }

  function ensureClock() {
    if (!settings.clock) {
      removeClock();
      return;
    }
    if (!(location.pathname === '/watch' || location.pathname.indexOf('/live/') === 0)) {
      removeClock();
      return;
    }
    var videoId = tsVideoIdFromUrl(location.href);
    if (!videoId) {
      removeClock();
      return;
    }
    resolveLiveStart(videoId, function (start) {
      // 取得中に別の動画へ移っていたら何もしない
      if (tsVideoIdFromUrl(location.href) !== videoId) return;
      if (start === null) removeClock();
      else insertClock(start);
    });
  }

  /* ---------- 起動 ---------- */

  function ensureAll() {
    ensureBadge();
    ensureButton();
    ensurePipButton();
    ensureClock();
  }

  function start() {
    loadSettings();
    ensureAll();
    restoreWinfsState();
    processCommentNames();
    // コメントはスクロールで随時読み込まれるため、定期的に未処理分を拾う
    setInterval(processCommentNames, 2000);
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
