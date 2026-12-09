/* ============================================================
   云端共享适配器 · 由服务器自动注入各端页面
   作用：把 store.js 唯一的 localStorage key 重定向到服务端，
   实现「多人访问同一份数据」，且不改动任何业务代码。
   ============================================================ */
(function () {
  'use strict';
  var KEY = 'hr-med-store-v1';
  // 轮询间隔由服务端下发（环境变量 POLL_MS，默认 5000ms）
  var POLL = Number(window.__CLOUD_POLL_MS__) || 5000;
  var init = window.__CLOUD_INIT__ || { version: 0, data: null };
  var version = init.version || 0;
  var mem = Object.create(null);
  if (init.data) mem[KEY] = JSON.stringify(init.data);

  var dirty = false, timer = null, pending = null, pendingVersion = 0;

  var P = window.Storage && window.Storage.prototype;
  if (!P) return;
  var get0 = P.getItem, set0 = P.setItem, remove0 = P.removeItem;

  /* 当前身份由服务端会话注入，页面脚本不能通过 localStorage 冒充他人。
     file:// 离线原型仍保留本地身份兼容。 */
  function identity() {
    if (window.__CLOUD_USER__ && window.__CLOUD_USER__ !== 'guest') {
      return String(window.__CLOUD_USER__);
    }
    if (location.protocol !== 'file:') return '';
    try {
      var v = get0.call(window.localStorage, 'hr-user');
      if (v) return String(v);
    } catch (e) {}
    var m = /(?:^|;\s*)hru=([^;]+)/.exec(document.cookie || '');
    if (m) { try { return decodeURIComponent(m[1]); } catch (e) {} }
    return '';
  }
  var UID = identity();
  function api(path) { return path; }

  P.getItem = function (k) {
    if (k === KEY) return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : get0.call(this, k);
    return get0.call(this, k);
  };
  P.setItem = function (k, v) {
    if (k === KEY) { mem[k] = String(v); pending = null; dirty = false; return; }
    return set0.call(this, k, v);
  };
  P.removeItem = function (k) {
    if (k === KEY) { delete mem[k]; pending = null; dirty = false; return; }
    return remove0.call(this, k);
  };

  function schedule() { if (!timer) timer = setTimeout(flush, 150); }

  function flush() { timer = null; }

  /* ========== 在线检测 · 断线自动重连 · 版本自动升级 ========== */
  var BUILD = window.__BUILD__ || '';
  var online = true, fails = 0, retryTimer = null, checking = false, pendingBuild = '';

  function busyEditing() {
    var modal = document.getElementById('global-modal');
    if (modal) {
      return !!modal.querySelector('form,input:not([type="hidden"]),textarea,select,[contenteditable="true"]');
    }
    var ae = document.activeElement;
    if (!ae) return false;
    if (ae.isContentEditable) return true;
    if (ae.tagName === 'TEXTAREA') return ae.value !== ae.defaultValue;
    if (ae.tagName === 'SELECT') {
      return Array.prototype.some.call(ae.options, function (option) {
        return option.selected !== option.defaultSelected;
      });
    }
    if (ae.tagName === 'INPUT') {
      if (ae.type === 'checkbox' || ae.type === 'radio') return ae.checked !== ae.defaultChecked;
      return ae.value !== ae.defaultValue;
    }
    return false;
  }

  // 服务器 BUILD 与页面 BUILD 不同 = 发了新版，自动刷新一次拿到新页面
  function upgradeIfNewer(serverBuild) {
    if (!serverBuild || serverBuild === BUILD) return false;
    var tried = '';
    try { tried = get0.call(window.localStorage, 'hr-build') || ''; } catch (e) {}
    if (tried === serverBuild) { setStatus('有新版本，请下拉刷新', 'warn'); return false; }
    if (busyEditing()) { pendingBuild = serverBuild; setStatus('有新版本，填完自动升级', 'warn'); return false; }
    try { set0.call(window.localStorage, 'hr-build', serverBuild); } catch (e) {}
    online = true; fails = 0;
    setStatus('发现新版本，正在自动升级', 'warn');
    setTimeout(function () { location.reload(); }, 350);
    return true;
  }

  function markOffline() {
    fails++;
    online = false;
    setStatus(fails > 1 ? '连接断开（自动重连 ' + fails + ' 次）' : '连接断开，自动重连中', 'err');
    if (retryTimer) return;
    retryTimer = setTimeout(function () { retryTimer = null; checkHealth(); },
      Math.min(1500 * fails, 8000));
  }

  function markOnline() {
    if (!online) setStatus('已自动恢复连接', 'ok');
    online = true; fails = 0;
  }

  function checkHealth() {
    if (checking) return;
    checking = true;
    fetch('/api/health', { cache: 'no-store' })
      .then(function (r) { return r.json().then(function (j) { return { s: r.status, j: j }; }); })
      .then(function (o) {
        checking = false;
        if (o.s === 401) { online = false; setStatus('访问口令已过期，请重新扫码进入', 'err'); return; }
        if (!o.j || !o.j.ok) { markOffline(); return; }
        markOnline();
        if (upgradeIfNewer(o.j.build)) return;
        if (pendingBuild && !busyEditing()) upgradeIfNewer(pendingBuild);
      })
      .catch(function () { checking = false; markOffline(); });
  }

  var tick = 0;
  setInterval(function () {
    tick++;
    // 断线时每次都重试；在线时每 4 拍（约 20 秒）核一次版本，够快也不吵
    if (!online || tick % 4 === 0) checkHealth();
    if (!online || !UID || dirty || timer) return;
    fetch(api('/api/version'), { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (v) {
        if (v.version > version) {
          // 正在填写表单时暂缓同步，避免覆盖未提交内容
          if (busyEditing()) { pendingVersion = v.version; setStatus('有未提交内容，暂缓同步', 'warn'); return; }
          setStatus('检测到更新，正在同步', 'warn');
          fetchRemoteState(v.version);
        }
      }).catch(function () { markOffline(); });
  }, POLL);

  // 切回前台 / 网络恢复时立刻重连并检查新版本（手机放兜里再拿出来最常见）
  window.addEventListener('online', function () { fails = 0; checkHealth(); });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) { fails = 0; checkHealth(); }
  });
  document.addEventListener('focusout', function () {
    if (pendingVersion && !busyEditing()) fetchRemoteState(pendingVersion);
  }, true);

  function setStatus(text, kind) {
    var el = document.getElementById('__cloud_status');
    if (!el) {
      el = document.createElement('div');
      el.id = '__cloud_status';
      el.style.cssText = 'position:fixed;right:12px;bottom:' + (window.innerWidth < 700 ? '72px' : '12px') +
        ';z-index:850;font:11px/1.4 -apple-system,BlinkMacSystemFont,"Microsoft YaHei",sans-serif;padding:3px 9px;border-radius:10px;color:#fff;pointer-events:none;box-shadow:0 2px 8px rgba(0,0,0,.12);background:#0F766E;opacity:1;transform:translateY(0);transition:opacity .25s ease,transform .25s ease;';
      var mount = function () { if (document.body) document.body.appendChild(el); };
      if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
    }
    el.style.background = kind === 'err' ? '#B4443C' : (kind === 'warn' ? '#B07A18' : '#0F766E');
    el.textContent = '云端共享 · ' + text;
    el.style.opacity = '1';
    el.style.transform = 'translateY(0)';
    if (el._hideTimer) clearTimeout(el._hideTimer);
    if (kind !== 'err') {
      el._hideTimer = setTimeout(function () {
        el.style.opacity = '0';
        el.style.transform = 'translateY(6px)';
      }, kind === 'warn' ? 4500 : 2500);
    }
  }
  setStatus(init.data ? '已连接' : '初始化中', 'ok');

  function applyRemoteState(state) {
    var target = window.Store && window.Store.data;
    if (!target || !state || !state.data || typeof target !== 'object') return false;
    Object.keys(target).forEach(function (key) { delete target[key]; });
    Object.keys(state.data).forEach(function (key) { target[key] = state.data[key]; });
    version = Number(state.version) || version;
    pendingVersion = 0;
    init.version = version;
    init.data = state.data;
    if (window.Store && typeof window.Store.save === 'function') window.Store.save();
    setStatus('已同步最新数据', 'ok');
    try {
      window.dispatchEvent(new CustomEvent('cloud:state', { detail: { version: version } }));
    } catch (e) {}
    return true;
  }

  function fetchRemoteState(expectedVersion) {
    if (fetchRemoteState.running) return;
    fetchRemoteState.running = true;
    fetch(api('/api/state'), { cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) {
        if (!r.ok) throw new Error('state ' + r.status);
        return r.json();
      })
      .then(function (state) {
        if (!state || Number(state.version) < Number(expectedVersion || 0) || !applyRemoteState(state)) {
          setStatus('检测到更新，正在刷新', 'warn');
          setTimeout(function () { location.reload(); }, 350);
        }
        fetchRemoteState.running = false;
      })
      .catch(function () {
        fetchRemoteState.running = false;
        pendingVersion = expectedVersion;
        setStatus('同步失败，将自动重试', 'warn');
      });
  }

  // 供自检脚本使用（浏览器里无副作用）
  window.__cloud = { build: BUILD, check: checkHealth, upgrade: upgradeIfNewer };

  /* 服务器还没有任何数据（首次部署）：登录后由浏览器播一次种子数据，
     否则每台设备各自种一份，多人看不到彼此。 */
  if (!init.data && UID) {
    var seedOnce = function () {
      try {
        if (window.Store && typeof window.Store.reset === 'function') {
          window.Store.reset();
          setStatus('已初始化演示数据', 'ok');
        }
      } catch (e) {}
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', seedOnce);
    else setTimeout(seedOnce, 0);
  }
})();
