// YouTube ツールボックス - content script
// 統合した3機能:
//   1) 数字キー1〜9のシーク無効化
//   2) ウィンドウフルスクリーン（Wキー／コントロールバーのボタン。状態は記憶され、
//      ページ移動・リロード・新しいタブでも維持される）
//      ウィンドウFS中はプレーヤーが画面全体を覆い、ページ側の動画タイトルが
//      見えなくなるため、プレーヤー上部にタイトルを重ねて表示する
//      （本家YouTubeの全画面タイトルと同じ挙動：開始時・マウス操作時・
//       タイトル変化時に現れ、一時停止中も含め3秒で自動で消える）
//   3) Fキーで「ウィンドウフルスクリーン＋F11相当のブラウザフルスクリーン」連動
//      （ブラウザ側の切り替えは background.js が chrome.windows API で行う。
//       コンボはページ移動で完全解除される）
//   操作時には画面上部にポップアップ（トースト）で状態を表示する。
//   4) タイムスタンプクリック時のスクロール防止（コメント・概要欄の時刻リンクと
//      チャプターを、ページ遷移やスクロールなしに直接シークする）
//   5) 投稿者名を、ハンドル（@...）からチャンネル名に戻す
//      （対象：動画ページのコメント＋ライブチャットとそのリプレイ。
//       表示形式は設定で「チャンネル名」「チャンネル名 (@ユーザー名)」「@ユーザー名 (チャンネル名)」から選択）
//   6) ライブ時計：プレイヤーの時間表示の隣に、再生位置に対応する実時刻
//      （配信開始時刻＋再生位置）を表示する（ライブ／プレミア公開のみ）。
//      進行中のライブ配信・プレミア公開では、実時刻の代わりに配信開始からの
//      経過時間を表示する
//   7) コントロールバーのピクチャーインピクチャー（PiP）ボタン
//      （ウィンドウFSボタンの左隣。クリックでPiPの開始／終了）
//   8) 表示の整理（styles.css で実施）：本家の全画面表示中は動画右下の
//      チャンネル透かしを隠し（ウィンドウFSはYouTube側では全画面でない
//      ため透かし自体が出ず対象外）、動画終了時の関連動画
//      （エンドスクリーン）はフルスクリーンかどうかに関わらず常に隠す
//   各機能はツールバーのアイコンをクリックすると出るポップアップから
//   個別にオン／オフできる（設定は chrome.storage.local の tmSettings）。
//   ウィンドウFSの追加設定として「ウィンドウを動画サイズに合わせる」もある
//   （ウィンドウ自体の拡縮は background.js が chrome.windows で行う）。
//   もう1つの追加設定「動画の終了時にフルスクリーンを解除する」（初期値オフ）:
//   動画が最後まで再生されたら（ライブ配信・プレミア公開の終了時を含む）、
//   ウィンドウFS／F11連動コンボに加え、通常の全画面も自動で終了する。
//   ウィンドウFS中は、通常の全画面の呼び出し（動画のダブルクリック／
//   プレイヤーの全画面ボタン）をブロックする（Fキーは 3) で上書き済み）。
//   イベントの先回りに加え、全画面APIの呼び出し自体も fsblock.js
//   （MAIN world）がウィンドウFS中だけ無効化する。
//   逆に通常の全画面の間は、競合や表示崩れを避けるため、ウィンドウFS
//   関連の操作（Wキー／ボタン／Fキー連動）を無効にする（Fキーは通常通り
//   全画面の終了として働く）。
//
// 注意: YouTubeはTrusted Typesを有効化しているため、innerHTMLへの文字列代入は使わない。
// DOMはすべて createElement / createElementNS / textContent で組み立てる。
(function () {
  'use strict';

  var ACTIVE_CLASS = 'tm-winfs-active';
  var BUTTON_CLASS = 'tm-winfs-button';
  var TITLE_ID = 'tm-winfs-title';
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

  /* ---------- パニックボタン（設定メニューからの一括解除） ---------- */
  // ポップアップのボタンから全タブへ送られる 'tm-winfs-panic' を受けて、
  // このタブのウィンドウFS関連をすべて解除する：F11連動コンボ中ならコンボ
  // ごと終了し、サイズ合わせ中ならウィンドウを元の大きさに戻し、
  // 記憶した状態も消す（他のタブは storage の変更通知でも追従する）。

  function panicExitWinfs() {
    if (comboOn) {
      exitCombo();
      showToast('フルスクリーンをすべて解除しました');
    } else if (isActive()) {
      setActive(false);
      showToast('ウィンドウフルスクリーンをすべて解除しました');
    }
    saveWinfsState(false);
    requestUnfit();
  }

  try {
    chrome.runtime.onMessage.addListener(function (msg) {
      if (msg && msg.type === 'tm-winfs-panic') panicExitWinfs();
    });
  } catch (err) {}

  // 記憶したWinFS状態をこのタブに適用する（オンの場合のみ）
  function applyStoredWinfsState() {
    try {
      chrome.storage.local.get(STORAGE_KEY, function (res) {
        if (res && res[STORAGE_KEY] && !comboOn && !isActive()) setActive(true);
      });
    } catch (err) {}
  }

  // 起動時に記憶した状態を復元し、他のタブでの変更にも追従する
  function restoreWinfsState() {
    applyStoredWinfsState();
    try {
      chrome.storage.onChanged.addListener(function (changes, area) {
        if (area !== 'local' || !changes[STORAGE_KEY] || comboOn) return;
        var on = !!changes[STORAGE_KEY].newValue;
        // 通常全画面の間はオンへの追従を見送る（競合・表示崩れ防止）。
        // 全画面を抜けた時点で下の fullscreenchange が追従し直す。
        if (on && document.fullscreenElement) return;
        if (on !== isActive()) setActive(on);
      });
    } catch (err) {}
    // 通常全画面を抜けたら、記憶されたWinFS状態に追従し直す
    // （全画面中に他のタブでオンにされた場合の取りこぼし対策）
    document.addEventListener('fullscreenchange', function () {
      if (!document.fullscreenElement && settings.winfs) applyStoredWinfsState();
    });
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
    // 通常全画面の間はウィンドウの拡縮をしない（競合・表示崩れ防止）
    if (document.fullscreenElement) return;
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
    // タイトル表示の追従（ON時は作って見せ、OFF時は取り除く）
    if (on) {
      ensureWinfsTitle();
      showWinfsTitle();
    } else {
      removeWinfsTitle();
    }
  }

  function toggle() {
    if (comboOn) {
      exitCombo();
      showToast('フルスクリーンを終了しました');
      return;
    }
    // 通常全画面の間はウィンドウFSをオンにしない（競合・表示崩れ防止）。
    // 万一両方有効になっている場合のオフ操作は許可する。
    if (!isActive() && document.fullscreenElement) {
      showToast('通常の全画面中はウィンドウフルスクリーンは使えません');
      return;
    }
    var on = !isActive();
    setActive(on);
    showToast(on ? 'ウィンドウフルスクリーン ON' : 'ウィンドウフルスクリーン OFF');
  }

  /* ---------- ウィンドウFS時の動画タイトル表示 ---------- */
  // ウィンドウFS中は #movie_player が画面全体を覆うため、その下にある
  // ページ側のタイトル（ytd-watch-metadata の h1）が見えなくなる。
  // その補完として、プレーヤーの上部にタイトルを重ねて表示する。
  // 表示は本家YouTubeの全画面タイトルに忠実に寄せる：マウスを動かしたとき・
  // 再生開始直後・別の動画に移ったときに現れ、一時停止中かどうかに関わらず
  // 3秒で消える。再表示はマウス操作（移動）で行う。

  var winfsTitleTimer = null;

  // 現在の動画タイトルを取る。ページ側の見出しを最優先し、
  // 取れない場合はプレーヤー内蔵のタイトル、最後に document.title を使う。
  function getVideoTitle() {
    var h1 = document.querySelector('ytd-watch-metadata h1 yt-formatted-string')
      || document.querySelector('ytd-watch-metadata h1');
    var t = h1 ? (h1.textContent || '').trim() : '';
    if (t) return t;
    var link = document.querySelector('#movie_player .ytp-title-link');
    t = link ? (link.textContent || '').trim() : '';
    if (t) return t;
    t = (document.title || '').replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube\s*$/, '').trim();
    return t;
  }

  function createWinfsTitle() {
    var el = document.createElement('div');
    el.id = TITLE_ID;
    el.style.cssText = [
      'position:absolute',
      'top:0',
      'left:0',
      'right:0',
      'padding:20px 24px 40px',
      'background:linear-gradient(to bottom, rgba(0,0,0,0.7), rgba(0,0,0,0))',
      'color:#fff',
      'font-size:22px',
      'line-height:1.35',
      'font-weight:500',
      'text-shadow:0 1px 3px rgba(0,0,0,0.6)',
      'pointer-events:none',
      'z-index:100',
      'opacity:0',
      'transition:opacity 0.3s ease',
      'overflow:hidden',
      'display:-webkit-box',
      '-webkit-line-clamp:2',
      '-webkit-box-orient:vertical',
      'word-break:break-word'
    ].join(';');
    return el;
  }

  function scheduleWinfsTitleHide() {
    if (winfsTitleTimer) clearTimeout(winfsTitleTimer);
    winfsTitleTimer = setTimeout(function () {
      winfsTitleTimer = null;
      // 本家と同じく、一時停止中でも容赦なく消す。再表示はマウス操作で。
      var el = document.getElementById(TITLE_ID);
      if (el) el.style.opacity = '0';
    }, 3000);
  }

  function showWinfsTitle() {
    var el = document.getElementById(TITLE_ID);
    if (!el) return;
    if (el.style.opacity !== '1') el.style.opacity = '1';
    scheduleWinfsTitleHide();
  }

  function removeWinfsTitle() {
    if (winfsTitleTimer) {
      clearTimeout(winfsTitleTimer);
      winfsTitleTimer = null;
    }
    var el = document.getElementById(TITLE_ID);
    if (el) el.remove();
  }

  function ensureWinfsTitle() {
    if (!isActive() || !settings.winfs || location.pathname !== '/watch') {
      removeWinfsTitle();
      return;
    }
    var player = document.querySelector('#movie_player');
    if (!player) return;
    var el = document.getElementById(TITLE_ID);
    var created = false;
    if (!el) {
      el = createWinfsTitle();
      created = true;
    }
    if (el.parentNode !== player) player.appendChild(el);
    var title = getVideoTitle();
    if (!title) return;
    // 値が変わるときだけ書き換える（ライブ時計と同じく、毎回の書き換えが
    // MutationObserver 経由で ensureAll を再入させるのを防ぐ）
    if (el.textContent !== title) {
      el.textContent = title;
      el.setAttribute('title', title);
      showWinfsTitle();
    } else if (created) {
      showWinfsTitle();
    }
  }

  /* ---------- 動画の終了時にフルスクリーンを解除する ---------- */
  // 設定 exitOnEnd がオンのとき、動画が最後まで再生されたら
  // ウィンドウFS（F11連動コンボ中ならコンボごと）を自動で終了する。
  // 通常の全画面（YouTube標準の全画面）のときも同じく解除する。
  // ライブ配信・プレミア公開は、配信が終わって再生が終端に達した時点で
  // video の ended が立つため、同じ仕組みで扱える。
  // ended イベントの取りこぼし対策として、再生中の定期チェックでも
  // video.ended を見て同じ処理を行う（1回の終了につき1回だけ）。

  var endExitHandled = false; // この「終了」に対して解除済みかどうか

  function exitFullscreenOnEnd() {
    if (!settings.exitOnEnd || endExitHandled) return;
    var nativeFs = !!document.fullscreenElement;
    if (!isActive() && !nativeFs) return;
    endExitHandled = true;
    if (nativeFs) {
      var p = null;
      try { p = document.exitFullscreen(); } catch (err) {}
      if (p && p.catch) p.catch(function () {});
    }
    if (comboOn) {
      exitCombo();
      showToast('動画が終了したため、フルスクリーンを終了しました');
    } else if (isActive()) {
      setActive(false);
      showToast('動画が終了したため、ウィンドウフルスクリーンを終了しました');
    } else {
      showToast('動画が終了したため、フルスクリーンを終了しました');
    }
  }

  function checkVideoEnded() {
    var video = document.querySelector('#movie_player video') || document.querySelector('video');
    if (video && video.ended) exitFullscreenOnEnd();
  }

  /* ---------- WinFS中の通常フルスクリーン呼び出しブロック ---------- */
  // ウィンドウFS中（F11連動コンボ中を含む）に、動画のダブルクリックや
  // プレイヤーの全画面ボタンから YouTube 本来の全画面が呼ばれると、
  // ウィンドウFSと二重の全画面状態になってしまう。そのため capture
  // フェーズで先回りしてイベントを止める。受ける場所は document では
  // なく window（数字キー無効化と同じ）：document で受けると YouTube 側の
  // ハンドラが先に動いてしまう場合があった（v1.13.0 の実機報告）。
  // Fキーはキーハンドラ側で上書き済み。
  // さらに本命の対策として、fsblock.js（MAIN world）が全画面API
  // （requestFullscreen）の呼び出し自体をウィンドウFS中だけ無効化する。
  // イベントをどう経由しても、APIが動かなければ全画面にはならない。
  // v1.13.0 にあった fullscreenchange での即時解除は、コンボへの干渉の
  // 可能性を排除するため廃止した（API無効化で代替できる）。

  function blockNativeFullscreen(event) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    showToast('ウィンドウフルスクリーン中は通常の全画面は使えません');
  }

  // 動画（プレイヤー全体）のダブルクリックによる全画面化を止める
  window.addEventListener('dblclick', function (e) {
    if (!settings.winfs || !isActive()) return;
    var player = document.querySelector('#movie_player');
    if (player && e.target && player.contains(e.target)) blockNativeFullscreen(e);
  }, true);

  // プレイヤーの全画面ボタンのクリックを止める
  window.addEventListener('click', function (e) {
    if (!settings.winfs || !isActive()) return;
    var t = e.target;
    if (!t || t.nodeType !== 1) return;
    var btn = t.closest ? t.closest('.ytp-fullscreen-button') : null;
    if (btn) blockNativeFullscreen(e);
  }, true);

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
    endExitHandled = false;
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

    // Fキーで「ウィンドウFS＋ブラウザFS」を同時切り替え（YouTube標準のFキーを上書き）。
    // ただし通常全画面の間は上書きせず、YouTube標準の「全画面終了」に任せる
    // （競合・表示崩れ防止のため、通常全画面中はWinFS関連の操作を無効にする）。
    if ((e.key === 'f' || e.key === 'F') && hasPlayer && settings.winfs && settings.combo &&
        !document.fullscreenElement) {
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
    exitOnEnd: false, // 動画の終了時にフルスクリーンを解除する
    pip: true,        // コントロールバーのPiPボタン
    timestamp: true,  // タイムスタンプのスクロール防止
    names: true,      // コメント・ライブチャットの名前をチャンネル名に戻す
    nameFormat: 'name', // 名前の表示形式: 'name' | 'nameHandle' | 'handleName'
    clock: true       // ライブ時計
  };
  var settings = {};
  for (var sk in DEFAULT_SETTINGS) settings[sk] = DEFAULT_SETTINGS[sk];

  var NAME_FORMATS = ['name', 'nameHandle', 'handleName'];

  function applySettings(saved) {
    if (saved) {
      for (var k in DEFAULT_SETTINGS) {
        if (typeof saved[k] === 'boolean') settings[k] = saved[k];
      }
      if (typeof saved.nameFormat === 'string' && NAME_FORMATS.indexOf(saved.nameFormat) !== -1) {
        settings.nameFormat = saved.nameFormat;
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
    if (!settings.winfs) {
      var btn = document.querySelector('.' + BUTTON_CLASS);
      if (btn) btn.remove();
      if (comboOn) exitCombo();
      else if (isActive()) setActive(false);
    } else if (!settings.combo && comboOn) {
      exitCombo();
    }
    if (!settings.clock) removeClock();
    if (!settings.pip) removePipButton();
    if (!settings.fit) requestUnfit();
    else if (isActive() && !comboOn) requestFit();
    // 名前の表示形式が変わったら、置換済みの名前にも新しい形式を反映する
    processCommentNames();
    ensureAll();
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

  /* ---------- 投稿者の名前をハンドルからチャンネル名に戻す ---------- */
  // 拡張機能「YouTubeコメント欄の名前を元に戻す」と同等の中心機能を自前実装したもの
  // （元のコードは組み込まず、仕組みのみ参考にした）。
  // 対象は動画ページのコメント投稿者名と、ライブチャット（そのリプレイを含む）の
  // 投稿者名。ライブチャットは別フレーム（/live_chat）で動くため、manifest 側で
  // そのURLにもこのスクリプトを注入している。
  // 名前の解決：チャンネルIDからはチャンネルページの og:title（名前）と
  // canonical / vanity URL（ハンドル）を取得し、取れない場合はRSSフィードの
  // タイトルで名前だけでも補う。ハンドル形式のリンクは og:title から名前を取る。
  // 表示形式は設定 nameFormat で切り替える：
  //   'name'       チャンネル名
  //   'nameHandle' チャンネル名 (@ユーザー名)
  //   'handleName' @ユーザー名 (チャンネル名)
  // ハンドルが分からない場合はどの形式でもチャンネル名のみになる。

  var channelInfoCache = {};  // key -> {name, handle}（name:'' は取得失敗）
  var nameWaiters = {};       // key -> [適用関数]

  function decodeEntities(s) {
    return s.replace(/&amp;/g, '&').replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  }

  // ハンドルの表記ゆれを直す。チャンネルページのHTMLから取ったハンドルは、
  // 日本語部分が %E3%81%82… のようにパーセントエンコードされていたり、
  // JSON内の \u3042… のようなエスケープのままだったりするため、そのまま
  // 表示すると化ける。表示直前にここで一括してデコードする。
  function normalizeHandle(handle) {
    if (!handle) return '';
    var out = String(handle).trim();
    out = out.replace(/\\u([0-9a-fA-F]{4})/g, function (m, hex) {
      return String.fromCharCode(parseInt(hex, 16));
    });
    try {
      out = decodeURIComponent(out);
    } catch (err) {
      // '%' を素で含むハンドル等ではデコードできないので元の表記を使う
    }
    return out.trim();
  }

  function formatAuthorName(name, handle) {
    if (!name) return '';
    handle = normalizeHandle(handle);
    if (handle && handle.charAt(0) !== '@') handle = '@' + handle;
    if (!handle) return name;
    if (settings.nameFormat === 'nameHandle') return name + ' (' + handle + ')';
    if (settings.nameFormat === 'handleName') return handle + ' (' + name + ')';
    return name;
  }

  // RSSフィードのタイトル（＝チャンネル名）だけを取得する（フォールバック用）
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

  // チャンネルページから名前（og:title）とハンドル（canonical / vanity URL）を取る
  function fetchInfoByChannelId(channelId, done) {
    fetch('https://www.youtube.com/channel/' + encodeURIComponent(channelId))
      .then(function (res) { return res.ok ? res.text() : ''; })
      .then(function (html) {
        var name = '';
        var handle = '';
        var m = /<meta property="og:title" content="([^"]*)"/.exec(html || '');
        if (m) name = decodeEntities(m[1]).trim();
        var h = /<link rel="canonical" href="https?:\/\/www\.youtube\.com\/(@[^"]+)"/.exec(html || '')
          || /"vanityChannelUrl":"https?:\\\/\\\/www\.youtube\.com\\\/(@(?:\\.|[^"\\])+)"/.exec(html || '');
        if (h) handle = decodeEntities(h[1]).trim();
        if (name) {
          done({ name: name, handle: handle });
          return;
        }
        fetchNameByChannelId(channelId, function (n) {
          done({ name: n, handle: handle });
        });
      })
      .catch(function () {
        fetchNameByChannelId(channelId, function (n) {
          done({ name: n, handle: '' });
        });
      });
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

  function resolveChannelInfo(key, fetcher, apply) {
    if (channelInfoCache[key] !== undefined) {
      if (channelInfoCache[key].name) apply(channelInfoCache[key]);
      return;
    }
    if (nameWaiters[key]) {
      nameWaiters[key].push(apply);
      return;
    }
    nameWaiters[key] = [apply];
    fetcher(function (info) {
      channelInfoCache[key] = info || { name: '', handle: '' };
      var ws = nameWaiters[key] || [];
      delete nameWaiters[key];
      if (channelInfoCache[key].name) {
        for (var i = 0; i < ws.length; i++) ws[i](channelInfoCache[key]);
      }
    });
  }

  /* ----- コメント欄 ----- */

  function processAuthorLink(link) {
    var href = link.getAttribute('href') || '';
    if (!href) return;

    var key = null;
    var fetcher = null;
    var idMatch = /\/channel\/(UC[\w-]+)/.exec(href);
    var handleMatch = /\/(@[^\/?#]+)/.exec(href);
    if (idMatch) {
      (function (id) {
        key = 'id:' + id;
        fetcher = function (done) { fetchInfoByChannelId(id, done); };
      })(idMatch[1]);
    } else if (handleMatch) {
      (function (h) {
        key = 'h:' + h;
        fetcher = function (done) {
          fetchNameByHandle(h, function (n) { done({ name: n, handle: h }); });
        };
      })(handleMatch[1]);
    }
    if (!key) return;

    var apply = function (info) {
      if (link.getAttribute('href') !== href) return; // 別の投稿者に使い回されていたら何もしない
      if (!info || !info.name) return;
      if (!link.title) link.title = (link.textContent || '').trim();
      var text = formatAuthorName(info.name, info.handle);
      if (text && link.textContent !== text) link.textContent = text;
    };

    // YouTubeはDOM要素を使い回すため、処理済み判定はhrefとセットで持つ。
    // 処理済みでも、表示形式が変わっていたらキャッシュから再適用する。
    if (link.getAttribute('data-tm-name-for') === href) {
      var cached = channelInfoCache[key];
      if (cached) apply(cached);
      return;
    }
    link.setAttribute('data-tm-name-for', href);
    resolveChannelInfo(key, fetcher, apply);
  }

  function processCommentNames() {
    if (!settings.names) return;
    if (location.pathname !== '/watch') return;
    var links = document.querySelectorAll(
      'ytd-comment-thread-renderer #author-text, ytd-comment-view-model #author-text, ytd-comment-renderer #author-text'
    );
    for (var i = 0; i < links.length; i++) processAuthorLink(links[i]);
  }

  /* ----- ライブチャット（リプレイを含む） ----- */
  // チャットの投稿者名要素（#author-name）から、その投稿者のチャンネルIDを取る。
  // レンダラー要素の Polymer データ（data.authorExternalChannelId）を、要素自身と
  // 祖先要素・ShadyDOM のホスト経由で探す（元拡張機能のライブチャット対応と同じ筋）。

  function channelIdFromDataHolder(obj) {
    try {
      if (!obj) return null;
      if (obj.data && obj.data.authorExternalChannelId) return obj.data.authorExternalChannelId;
      if (obj.__data && obj.__data.data && obj.__data.data.authorExternalChannelId) {
        return obj.__data.data.authorExternalChannelId;
      }
      var dh = obj.__dataHost;
      if (dh && dh.__data && dh.__data.data && dh.__data.data.authorExternalChannelId) {
        return dh.__data.data.authorExternalChannelId;
      }
    } catch (err) {}
    return null;
  }

  function extractChatChannelId(nameEl) {
    var node = nameEl;
    for (var i = 0; node && i < 12; i++) {
      var id = channelIdFromDataHolder(node);
      if (id) return id;
      if (node.host) {
        id = channelIdFromDataHolder(node.host);
        if (id) return id;
      }
      var next = node.parentNode || null;
      if (!next && node.__shady && node.__shady.parentNode) {
        next = node.__shady.parentNode.host || node.__shady.parentNode;
      }
      node = next;
    }
    return null;
  }

  function processChatAuthor(nameEl) {
    var id = extractChatChannelId(nameEl);
    if (!id) return;
    var key = 'id:' + id;

    var apply = function (info) {
      if (!info || !info.name) return;
      var text = formatAuthorName(info.name, info.handle);
      if (text && nameEl.textContent !== text) nameEl.textContent = text;
    };

    // 処理済みでも、表示形式が変わっていたらキャッシュから再適用する
    if (nameEl.getAttribute('data-tm-chat-for') === id) {
      var cached = channelInfoCache[key];
      if (cached) apply(cached);
      return;
    }
    nameEl.setAttribute('data-tm-chat-for', id);
    resolveChannelInfo(key, function (done) { fetchInfoByChannelId(id, done); }, apply);
  }

  function processChatNames() {
    if (!settings.names) return;
    if (location.pathname.indexOf('/live_chat') !== 0) return;
    var els = document.querySelectorAll(
      'yt-live-chat-text-message-renderer #author-name,' +
      'yt-live-chat-paid-message-renderer #author-name,' +
      'yt-live-chat-paid-sticker-renderer #author-name,' +
      'yt-live-chat-membership-item-renderer #author-name'
    );
    for (var i = 0; i < els.length; i++) processChatAuthor(els[i]);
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
  // ただし進行中のライブ配信・プレミア公開では、実時刻はほぼ現在時刻になって
  // 意味が薄いため、代わりに配信開始からの経過時間（例: (経過 1:23:45)）を
  // 表示する。進行中かどうかはページ読み込み時点の情報で判定するため、
  // 視聴中に配信が終了しても、再読み込み・ページ移動までは経過表示のままになる。

  var CLOCK_FORMAT = '(Y-M-D H:I:S)';
  var liveInfoCache = {};     // videoId -> {start: 開始時刻(ms), live: 進行中か} / null（ライブでない）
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

  // ページHTML（または埋め込みJSON）から配信開始時刻と進行中かどうかを取り出す
  // liveBroadcastDetails が複数現れる場合は、開始時刻が取れた最初のものを使う
  function extractLiveInfo(text) {
    if (!text) return null;
    var idx = text.indexOf('liveBroadcastDetails');
    while (idx !== -1) {
      var seg = text.slice(idx, idx + 600);
      var m = /"startTimestamp":"([^"]+)"/.exec(seg);
      if (m) {
        var t = new Date(m[1]).getTime();
        if (!isNaN(t)) {
          var live;
          var lm = /"isLiveNow":(true|false)/.exec(seg);
          if (lm) {
            live = lm[1] === 'true';
          } else {
            // isLiveNow が無い場合は、終了時刻が無く開始済みなら進行中とみなす
            live = seg.indexOf('"endTimestamp"') === -1 && t <= Date.now();
          }
          return { start: t, live: live };
        }
      }
      idx = text.indexOf('liveBroadcastDetails', idx + 1);
    }
    return null;
  }

  // 初期表示のページに埋め込まれたプレイヤー情報から探す（別動画の情報と
  // 混ざらないよう、対象のvideoIdを含むスクリプトだけを見る）
  function liveInfoFromDom(videoId) {
    var scripts = document.querySelectorAll('script');
    for (var i = 0; i < scripts.length; i++) {
      var txt = scripts[i].textContent || '';
      if (txt.indexOf('liveBroadcastDetails') !== -1 &&
          txt.indexOf('"videoId":"' + videoId + '"') !== -1) {
        var info = extractLiveInfo(txt);
        if (info !== null) return info;
      }
    }
    return null;
  }

  function resolveLiveInfo(videoId, done) {
    if (liveInfoCache[videoId] !== undefined) {
      done(liveInfoCache[videoId]);
      return;
    }
    if (liveStartPending[videoId]) {
      setTimeout(function () { resolveLiveInfo(videoId, done); }, 500);
      return;
    }
    liveStartPending[videoId] = true;

    var fromDom = liveInfoFromDom(videoId);
    if (fromDom !== null) {
      liveInfoCache[videoId] = fromDom;
      liveStartPending[videoId] = false;
      done(fromDom);
      return;
    }
    // ページ遷移（SPA）で埋め込み情報が古い場合は、その動画のページを取得して探す
    fetch('https://www.youtube.com/watch?v=' + encodeURIComponent(videoId))
      .then(function (res) { return res.ok ? res.text() : ''; })
      .then(function (html) {
        var info = extractLiveInfo(html);
        liveInfoCache[videoId] = info;
        liveStartPending[videoId] = false;
        done(info);
      })
      .catch(function () {
        liveInfoCache[videoId] = null;
        liveStartPending[videoId] = false;
        done(null);
      });
  }

  function removeClock() {
    var el = document.getElementById('tm-live-clock');
    if (el) el.remove();
  }

  // 見えている要素を選ぶ。YouTubeのページには隠れた複製のコントロールが
  // 含まれることがあり（右側コントロールで確認済み）、先頭の要素が隠れていると
  // 時計も一緒に見えなくなってしまう。進行中ライブではプレイヤーのUI組み替えで
  // 複製の並びが変わるため、毎回見えている方を選ぶ。
  function visibleEl(selector) {
    var els = document.querySelectorAll(selector);
    for (var i = 0; i < els.length; i++) {
      if (els[i].offsetParent !== null) return els[i];
    }
    return els.length ? els[0] : null;
  }

  function insertClock(info) {
    // 置き場所は時間表示（.ytp-time-display）の直後。時間表示の中
    // （再生位置／長さ／「ライブ」バッジの並び）に割り込むと、進行中ライブで
    // プレイヤーがその並びを組み替えたときに時計が消えてしまうため、外に置く。
    var anchor = visibleEl('#movie_player .ytp-time-display') ||
      visibleEl('.ytp-time-display') ||
      visibleEl('#movie_player .ytp-time-duration') ||
      visibleEl('.ytp-time-duration');
    if (!anchor || !anchor.parentNode) return;
    var el = document.getElementById('tm-live-clock');
    if (!el) {
      el = document.createElement('span');
      el.id = 'tm-live-clock';
      el.style.cssText = 'color: #ddd; font-size: 13px; align-self: center;';
    }
    if (el.previousSibling !== anchor) {
      anchor.parentNode.insertBefore(el, anchor.nextSibling);
    }
    // 同じ値でもsetAttributeするとDOM変更として記録され、MutationObserver経由で
    // ensureClockが再入してしまうため、変わるときだけ書き換える
    if (el.getAttribute('data-live-start') !== '' + info.start) {
      el.setAttribute('data-live-start', '' + info.start);
    }
    var liveAttr = info.live ? '1' : '0';
    if (el.getAttribute('data-live-now') !== liveAttr) {
      el.setAttribute('data-live-now', liveAttr);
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
    var text;
    if (el.getAttribute('data-live-now') === '1') {
      // 進行中は配信開始からの経過時間を表示する（実時刻だとほぼ現在時刻になるため）
      var elapsed = Math.max(0, Math.floor((Date.now() - start) / 1000));
      var eh = Math.floor(elapsed / 3600);
      var em = Math.floor((elapsed % 3600) / 60);
      var es = elapsed % 60;
      text = ' (経過 ' + eh + ':' + zerofill(em, 2) + ':' + zerofill(es, 2) + ')';
    } else {
      var current = document.querySelector('#movie_player .ytp-time-current') ||
        document.querySelector('.ytp-time-current');
      // シークバー操作中も表示位置に追従させるため、再生位置の表示テキストを使う
      var sec = null;
      var curTxt = current && current.textContent ? current.textContent.trim() : '';
      if (curTxt.charAt(0) === '-') {
        // 時間表示をクリックして残り時間表示（例: -12:34）になっている場合は
        // 再生位置 = 長さ - 残り時間 で求める
        var durEl = visibleEl('#movie_player .ytp-time-duration') ||
          visibleEl('.ytp-time-duration');
        var durTxt = durEl && durEl.textContent ? durEl.textContent.trim() : '';
        if (durTxt && durTxt.charAt(0) !== '-') {
          sec = convertTimeToSec(durTxt) - convertTimeToSec(curTxt.slice(1));
        }
      } else if (curTxt) {
        sec = convertTimeToSec(curTxt);
      }
      if (sec === null) {
        var video = document.querySelector('video');
        if (!video) return;
        sec = Math.floor(video.currentTime || 0);
      }
      if (sec < 0) sec = 0;
      text = ' ' + formatClock(new Date(start + sec * 1000));
    }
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
    resolveLiveInfo(videoId, function (info) {
      // 取得中に別の動画へ移っていたら何もしない
      if (tsVideoIdFromUrl(location.href) !== videoId) return;
      if (info === null) removeClock();
      else insertClock(info);
    });
  }

  /* ---------- 起動 ---------- */

  function ensureAll() {
    ensureButton();
    ensurePipButton();
    ensureClock();
    ensureWinfsTitle();
    processChatNames();
  }

  function start() {
    loadSettings();
    ensureAll();
    restoreWinfsState();
    processCommentNames();
    processChatNames();
    // コメント・チャットはスクロールや新規投稿で随時読み込まれるため、
    // 定期的に未処理分を拾う
    setInterval(function () {
      processCommentNames();
      processChatNames();
    }, 2000);
    // YouTubeはSPAでDOMが差し替わるため、監視してボタン等を維持する
    var observer = new MutationObserver(ensureAll);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    window.addEventListener('yt-navigate-finish', onNavigateFinish);
    // ウィンドウFS中、マウスを動かしたらタイトルを出し直す
    document.addEventListener('mousemove', function () {
      if (isActive()) showWinfsTitle();
    });
    // 一時停止したらタイトルを出し、再生を再開したら消去タイマーを仕切り直す
    document.addEventListener('pause', function (e) {
      if (isActive() && e.target && e.target.tagName === 'VIDEO') showWinfsTitle();
    }, true);
    document.addEventListener('play', function (e) {
      if (isActive() && e.target && e.target.tagName === 'VIDEO') showWinfsTitle();
    }, true);
    // 動画が最後まで再生されたら、設定に応じてフルスクリーンを解除する。
    // ended はバブルしないため capture で受ける。再生が始まったら
    // 「解除済み」フラグを戻し、次の終了でも解除できるようにする。
    document.addEventListener('ended', function (e) {
      if (e.target && e.target.tagName === 'VIDEO') exitFullscreenOnEnd();
    }, true);
    document.addEventListener('play', function (e) {
      if (e.target && e.target.tagName === 'VIDEO') endExitHandled = false;
    }, true);
    // ended イベントを取りこぼした場合の保険（ライブ終了時など）
    setInterval(checkVideoEnded, 2000);
    // ボタンの取りこぼし対策の定期チェック（軽い確認のみ）
    setInterval(ensureButton, 1500);
    // ライブ時計も、プレイヤーのDOM組み替えで消えた場合に備えて定期的に置き直す
    setInterval(ensureClock, 1500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
