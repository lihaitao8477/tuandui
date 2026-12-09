/* ============================================================
   管理员登录注入层（服务端自动注入，不改 116 页原型）
   电脑端扫码登录：登录页显示二维码，手机确认后建立一次性会话
   ============================================================ */
(function () {
  'use strict';
  var portal = /\/admin-(?:pc|mobile)(?:\/|$)/.test(location.pathname) ? 'admin' :
    (/\/salesman(?:\/|$)/.test(location.pathname) ? 'salesman' : '');
  window.__CLOUD_PORTAL__ = portal;
  if (portal && window.fetch && !window.__PORTAL_FETCH_PATCHED__) {
    var nativeFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      if (input instanceof Request) {
        var headers = new Headers(input.headers);
        headers.set('X-Portal', portal);
        return nativeFetch(new Request(input, { headers: headers }));
      }
      var options = Object.assign({}, init || {});
      options.headers = new Headers(options.headers || {});
      options.headers.set('X-Portal', portal);
      return nativeFetch(input, options);
    };
    window.__PORTAL_FETCH_PATCHED__ = true;
  }
  function request(path, body, method) {
    return fetch(path, {
      method: method || 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok || !j || !j.ok) {
          var e = new Error(j && j.error || '请求失败');
          e.status = r.status;
          throw e;
        }
        return j;
      });
    });
  }
  window.__AUTH__ = {
    login: function (username, password) { return request('/api/auth/login', { username: username, password: password }); },
    logout: function () { return request('/api/auth/logout', {}); },
    password: function (oldPassword, newPassword) {
      return request('/api/auth/password', { oldPassword: oldPassword, newPassword: newPassword });
    }
  };
  window.__ACTIONS__ = {
    entityCreate: function (entity, data) { return request('/api/entities/' + encodeURIComponent(entity), data); },
    entityUpdate: function (entity, id, data) {
      return request('/api/entities/' + encodeURIComponent(entity) + '/' + encodeURIComponent(id), data, 'PATCH');
    },
    entityRemove: function (entity, id) {
      return request('/api/entities/' + encodeURIComponent(entity) + '/' + encodeURIComponent(id), {}, 'DELETE');
    },
    createOrder: function (data) { return request('/api/orders', data); },
    reviewOrder: function (id, status) {
      return request('/api/orders/' + encodeURIComponent(id) + '/review', { status: status });
    },
    createPayment: function (data) { return request('/api/payments', data); },
    confirmPayment: function (id, providerTradeNo) {
      return request('/api/payments/' + encodeURIComponent(id) + '/confirm', { providerTradeNo: providerTradeNo || '' });
    },
    rejectPayment: function (id) {
      return request('/api/payments/' + encodeURIComponent(id) + '/reject', {});
    },
    refund: function (data) { return request('/api/refunds', data); },
    pickOrder: function (id) {
      return request('/api/orders/' + encodeURIComponent(id) + '/pick', {});
    },
    ship: function (id, carrier, trackingNo) {
      return request('/api/orders/' + encodeURIComponent(id) + '/ship', { carrier: carrier, trackingNo: trackingNo });
    },
    receiveOrder: function (id) {
      return request('/api/orders/' + encodeURIComponent(id) + '/receive', {});
    },
    reviewRegistration: function (id, status, note) {
      return request('/api/registrations/' + encodeURIComponent(id) + '/review', { status: status, note: note || '' });
    },
    registerSalesman: function (data) {
      return request('/api/register', data);
    },
    registerCustomer: function (data) {
      return request('/api/customer-registrations', data);
    },
    uploadLicenseFile: function (data) {
      return request('/api/license-files', data);
    },
    submitTaskReport: function (id, data) {
      return request('/api/tasks/' + encodeURIComponent(id) + '/report', data);
    },
    reviewTask: function (id, status, note) {
      return request('/api/tasks/' + encodeURIComponent(id) + '/review', {
        status: status, note: note || ''
      });
    },
    saveRole: function (code, data) {
      return request('/api/roles/' + encodeURIComponent(code), data);
    },
    importProducts: function (rows) {
      return request('/api/products/bulk-import', { rows: rows || [] });
    },
    redeemGift: function (data) { return request('/api/points/redeem', data); },
    updateRedemption: function (id, status, trackingNo) {
      return request('/api/redemptions/' + encodeURIComponent(id), { status: status, trackingNo: trackingNo || '' });
    },
    cancelRedemption: function (id) {
      return request('/api/redemptions/' + encodeURIComponent(id) + '/cancel', {});
    },
    saveCart: function (items, cartOwner) { return request('/api/carts', { items: items || [], cartOwner: cartOwner || '' }); },
    saveSettings: function (settings) { return request('/api/settings', { settings: settings || {} }); }
    ,
    readNotification: function (id) {
      return request('/api/notifications/' + encodeURIComponent(id) + '/read', {});
    },
    sendReminder: function (id) {
      return request('/api/reminders/' + encodeURIComponent(id) + '/send', {});
    },
    reconcile: function () {
      return fetch('/api/reconciliation', { credentials: 'same-origin', cache: 'no-store' })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (!j || !j.ok) throw new Error(j && j.error || '对账失败');
          return j.reconciliation;
        });
    }
  };

  var path = location.pathname;
  var isPC = /admin-pc/.test(path);
  var isMobile = /admin-mobile/.test(path);
  if (!isPC && !isMobile) return;

  var params = new URL(location.href).searchParams;

  function clickLogin() {
    var btn = document.getElementById('ad-btn');
    if (!btn) return false;
    try { btn.click(); return true; } catch (e) { return false; }
  }

  function waitLogin(limit) {
    var n = 0;
    var t = setInterval(function () {
      n++;
      if (clickLogin() || n > (limit || 150)) clearInterval(t);
    }, 100);
  }

  // 电脑端扫码登录：只在 PC 管理端登录页显示
  if (!isPC) return;

  var qid = null, box = null, drawer = null;

  function status(text, kind) {
    if (!box) return;
    var el = box.querySelector('.qr-status');
    if (!el) return;
    el.textContent = text;
    el.style.color = kind === 'err' ? '#B4443C' : (kind === 'ok' ? '#0F766E' : '#6B7C79');
  }

  function newQr() {
    qid = null;
    fetch('/api/auth/qr', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || !j.ok) { status('二维码获取失败，请刷新页面', 'err'); return; }
        qid = j.qid;
        var img = box.querySelector('.qr-img');
        img.src = j.img;
        img.style.visibility = 'visible';
        status('用手机扫二维码，在手机上点「确认登录」');
        poll();
      })
      .catch(function () { status('连接服务器失败，请刷新重试', 'err'); });
  }

  function poll() {
    if (!qid) return;
    fetch('/api/auth/poll?qid=' + encodeURIComponent(qid), { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (j.status === 'confirmed' && j.loginToken) { redeem(j.loginToken); return; }
        if (j.status === 'expired') {
          status('二维码已过期，正在刷新…', 'err');
          qid = null;
          setTimeout(newQr, 600);
          return;
        }
        setTimeout(poll, 1500);
      })
      .catch(function () { setTimeout(poll, 2500); });
  }

  function redeem(token) {
    fetch('/api/auth/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ qid: qid, loginToken: token })
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (j && j.ok) {
        status('扫码成功，正在进入后台…', 'ok');
        qid = null;
        setTimeout(function () { location.reload(); }, 250);
      } else {
        status('登录凭据已失效，正在刷新二维码…', 'err');
        qid = null;
        setTimeout(newQr, 800);
      }
    }).catch(function () { status('登录失败，请刷新页面重试', 'err'); });
  }

  function openDrawer() {
    if (!drawer) return;
    drawer.classList.add('open');
    drawer.querySelector('.qr-tab').setAttribute('aria-expanded', 'true');
    if (!qid) newQr();
  }

  function closeDrawer() {
    if (!drawer) return;
    drawer.classList.remove('open');
    drawer.querySelector('.qr-tab').setAttribute('aria-expanded', 'false');
  }

  function build() {
    var card = document.querySelector('.login-card');
    if (!card || !document.getElementById('ad-btn') || document.getElementById('__qr_drawer')) return false;
    drawer = document.createElement('div');
    drawer.id = '__qr_drawer';
    drawer.className = '__qr-drawer';
    drawer.innerHTML =
      '<style>' +
      '#__qr_drawer{position:absolute;right:-266px;top:16px;width:250px;z-index:1200;font-family:-apple-system,BlinkMacSystemFont,"Microsoft YaHei",sans-serif}' +
      '#__qr_drawer .qr-tab{position:absolute;left:-44px;top:8px;width:56px;height:106px;border:0;border-radius:18px 0 0 18px;background:linear-gradient(145deg,#E9D28B,#C9A84C);color:#134E4A;box-shadow:0 10px 28px rgba(0,0,0,.24);cursor:pointer;z-index:1;display:flex;flex-direction:column;align-items:flex-start;justify-content:center;padding-left:12px;gap:4px;transition:transform .25s ease,opacity .2s ease}' +
      '#__qr_drawer .qr-tab:hover{transform:translateX(-4px)}' +
      '#__qr_drawer .qr-tab b{font-size:19px;line-height:1}' +
      '#__qr_drawer .qr-tab small{font-size:10px;line-height:1.2;writing-mode:vertical-rl;letter-spacing:1px}' +
      '#__qr_drawer .qr-card{position:relative;z-index:2;width:250px;padding:18px 16px 16px;text-align:center;background:rgba(255,255,255,.98);border:1px solid rgba(15,118,110,.14);border-radius:18px;color:#173532;box-shadow:0 18px 48px rgba(0,0,0,.24);opacity:0;pointer-events:none;transform:translateX(-18px);transition:transform .32s cubic-bezier(.2,.8,.2,1),opacity .2s ease}' +
      '#__qr_drawer.open .qr-card{opacity:1;pointer-events:auto;transform:translateX(0)}' +
      '#__qr_drawer.open .qr-tab{opacity:0;pointer-events:none;transform:translateX(24px)}' +
      '#__qr_drawer .qr-close{position:absolute;right:9px;top:7px;width:28px;height:28px;border:0;border-radius:8px;background:transparent;color:#6B7C79;font-size:20px;cursor:pointer}' +
      '#__qr_drawer .qr-close:hover{background:#F0F5F3;color:#173532}' +
      '#__qr_drawer .qr-title{font-size:14px;font-weight:700;color:#134E4A;margin:0 26px 4px}' +
      '#__qr_drawer .qr-sub{font-size:11px;color:#6B7C79;margin-bottom:10px}' +
      '#__qr_drawer .qr-img{display:block;margin:0 auto;border-radius:10px;background:#fff;visibility:hidden}' +
      '#__qr_drawer .qr-status{font-size:11px;color:#6B7C79;margin-top:9px;min-height:18px;line-height:1.5}' +
      '@media(max-width:860px){#__qr_drawer{right:-214px;width:200px}#__qr_drawer .qr-card{width:200px}.qr-img{width:150px!important;height:150px!important}}' +
      '@media(max-height:620px){#__qr_drawer{top:8px}.qr-img{width:150px!important;height:150px!important}}' +
      '</style>' +
      '<button class="qr-tab" type="button" aria-label="打开管理员扫码登录" aria-expanded="false"><b>▦</b><small>扫码</small></button>' +
      '<div class="qr-card" role="dialog" aria-label="管理员扫码登录">' +
      '<button class="qr-close" type="button" aria-label="收起扫码登录">×</button>' +
      '<div class="qr-title">管理员扫码登录</div>' +
      '<div class="qr-sub">手机扫码并确认，电脑端自动登录</div>' +
      '<img class="qr-img" alt="登录二维码" width="176" height="176">' +
      '<div class="qr-status">点击后将加载登录二维码</div></div>';
    card.style.position = 'relative';
    card.appendChild(drawer);
    box = drawer.querySelector('.qr-card');
    drawer.querySelector('.qr-tab').onclick = openDrawer;
    drawer.querySelector('.qr-close').onclick = closeDrawer;
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeDrawer();
    });
    return true;
  }

  var tries = 0;
  var t = setInterval(function () {
    tries++;
    if (build() || tries > 120) clearInterval(t);
  }, 250);
})();
