/* ============================================================
   管理端 PC 控制台 · 全部导航与 3-4 级页面
   ============================================================ */
(function () {
  'use strict';
  var S = window.Store, U = window.UI;
  var app = document.getElementById('app');
  var remembered = '';
  try { remembered = localStorage.getItem('hr-user') || ''; } catch (e) {}
  if (location.protocol !== 'file:' && window.__CLOUD_USER__) {
    var adminRoles = ['super_admin', 'county_admin', 'finance', 'operator'];
    remembered = window.__CLOUD_USER__ !== 'guest' && adminRoles.indexOf(window.__CLOUD_ROLE__) >= 0 ? window.__CLOUD_USER__ : '';
  }
  var state = {
    logged: !!remembered, route: 'dashboard', params: {}, sidebarOpen: false,
    productCategory: '全部', statsRegion: null, registrationListState: null,
    tickerPaused: { todo: false, order: false }
  };
  var currentListCfg = null;
  var routeStack = [];
  var PRODUCT_CATEGORY_ORDER = S.productCategories;
  function productCategories(products) {
    return ['全部'].concat(PRODUCT_CATEGORY_ORDER);
  }
  function temporaryPassword() {
    var bytes = new Uint8Array(12);
    (window.crypto || window.msCrypto).getRandomValues(bytes);
    var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    return Array.prototype.map.call(bytes, function (b) { return chars[b % chars.length]; }).join('');
  }
  function loginAs(u, p) {
    if (location.protocol === 'file:') { S.toast('本地离线预览不支持登录，请通过服务器地址访问', 'err'); return; }
    if (!window.__AUTH__) { S.toast('登录服务未加载，请刷新重试', 'err'); return; }
    window.__AUTH__.login(u, p).then(function () {
      try { localStorage.setItem('hr-user', u); } catch (e) {}
      location.reload();
    }).catch(function (e) { S.toast(e.message || '账号或密码错误', 'err'); });
  }
  function logoutAdmin() {
    function finish() {
      try { localStorage.removeItem('hr-user'); } catch (e) {}
      state.logged = false; state.route = null; state.params = {}; state.sidebarOpen = false;
      renderLogin();
    }
    if (location.protocol !== 'file:' && window.__AUTH__) {
      S.toast('正在退出登录…');
      window.__AUTH__.logout().then(finish).catch(function (e) {
        S.toast(e.message || '退出失败，请重试', 'err');
      });
      return;
    }
    finish();
  }

  function esc(s) { return S.esc(s); }
  function updateLocalEntity(entity, id, patch) {
    var item = S.find(entity, id);
    if (!item) return;
    Object.keys(patch).forEach(function (key) { item[key] = patch[key]; });
    S.save();
  }
  function paramsSignature(params) {
    return Object.keys(params || {}).sort().map(function (key) {
      return encodeURIComponent(key) + '=' + encodeURIComponent(params[key] == null ? '' : params[key]);
    }).join('&');
  }
  function routeParamsFromLocation() {
    var raw = String(location.hash || '').replace(/^#/, '');
    if (!raw) return null;
    var parts = raw.split('?');
    var route = parts.shift();
    try { route = decodeURIComponent(route); } catch (e) { return null; }
    if (!ROUTES[route]) return null;
    return { route: route, params: parseParams(parts.join('?')) };
  }
  function writeRouteLocation(path, params, replace) {
    var query = paramsSignature(params);
    var hash = '#' + path + (query ? '?' + query : '');
    if (location.hash === hash) return;
    try {
      history[replace ? 'replaceState' : 'pushState']({ adminRoute: path }, '', hash);
    } catch (e) {
      if (replace) location.replace(location.href.split('#')[0] + hash);
      else location.hash = hash;
    }
  }
  function restoreRouteLocation() {
    var target = routeParamsFromLocation();
    if (!target) return;
    state.route = target.route;
    state.params = target.params;
  }
  function syncRouteLocation() {
    var target = routeParamsFromLocation() || { route: 'dashboard', params: {} };
    if (state.route === target.route && paramsSignature(state.params) === paramsSignature(target.params)) return;
    routeStack = [];
    state.route = target.route;
    state.params = target.params;
    state.sidebarOpen = false;
    render();
  }
  function nav(path, params, goingBack) {
    if (String(path || '').indexOf('?') >= 0) {
      var navParts = String(path).split('?');
      path = navParts.shift();
      params = Object.assign(parseParams(navParts.join('?')), params || {});
    }
    var nextParams = params || {};
    var sameRoute = state.route === path && paramsSignature(state.params) === paramsSignature(nextParams);
    if (!goingBack && state.logged && state.route && !sameRoute) {
      routeStack.push({ route: state.route, params: state.params });
      if (routeStack.length > 50) routeStack.shift();
    }
    var sidebarWasOpen = state.sidebarOpen;
    state.route = path; state.params = nextParams; state.sidebarOpen = false;
    writeRouteLocation(path, nextParams, goingBack || sameRoute);
    if (sameRoute && !sidebarWasOpen) return;
    render(); var c = app.querySelector('.admin-content'); if (c) c.scrollTop = 0;
  }
  function parentRoute(path) {
    var parts = String(path || '').split('.');
    if (parts.length > 1) return parts.slice(0, -1).join('.');
    return 'dashboard';
  }
  function goBack() {
    var previous = routeStack.pop();
    if (previous) {
      nav(previous.route, previous.params || {}, true);
      return;
    }
    nav(parentRoute(state.route), {}, true);
  }
  function parseParams(s) {
    var o = {};
    String(s || '').split('&').forEach(function (kv) {
      if (!kv) return;
      var at = kv.indexOf('=');
      var key = at < 0 ? kv : kv.slice(0, at);
      var value = at < 0 ? '' : kv.slice(at + 1);
      try {
        o[decodeURIComponent(key)] = decodeURIComponent(value);
      } catch (e) {
        o[key] = value;
      }
    });
    return o;
  }

  /* ================= 导航树（对应 SOP 菜单，3-4 级） ================= */
  var NAV = [
    { grp: '工作台', items: [
      { k: 'dashboard', t: '经营概览', ic: '▦' },
      { k: 'dashboard.todo', t: '待办事项', ic: '✓' },
      { k: 'dashboard.stats', t: '数据看板', ic: '📊' }
    ]},
    { grp: '组织与审核', items: [
      { k: 'registrations', t: '县区经理注册审核', ic: '👤', cnt: 'REGISTRATIONS_PENDING' },
      { k: 'users', t: '县区经理账号', ic: '🪪' },
      { k: 'customerAccounts', t: '药店账户审核', ic: '🏪', cnt: 'CUSTOMER_ACCOUNTS_PENDING' },
      { k: 'roles', t: '角色与权限', ic: '🔐' }
    ]},
    { grp: '业务管理', items: [
      { k: 'customers', t: '客户与资质', ic: '🏢' },
      { k: 'licenses', t: '资质审核', ic: '📋', cnt: 'LICENSES_PENDING' },
      { k: 'products', t: '药品管理', ic: '💊' },
      { k: 'logistics', t: '仓储与发货方', ic: '🚚' },
      { k: 'promotions', t: '活动政策', ic: '🎯' },
      { k: 'orders', t: '订货单记录', ic: '📦', cnt: 'ORDERS_PENDING' },
      { k: 'tasks', t: '拜访与任务', ic: '📅' }
    ]},
    { grp: '会员积分', items: [
      { k: 'pointsRules', t: '积分规则', ic: '⚙️' },
      { k: 'gifts', t: '积分兑换广场', ic: '🎁' },
      { k: 'redemptions', t: '兑换单管理', ic: '📮' },
      { k: 'pointsLedger', t: '积分台账', ic: '📈' },
      { k: 'pointsReports', t: '积分报表', ic: '📊' }
    ]},
    { grp: '业绩与协同', items: [
      { k: 'ranking', t: '销售业绩排名', ic: '🏆' },
      { k: 'reminders', t: '开会提醒', ic: '📢' },
      { k: 'auditLogs', t: '审计日志', ic: '📜' }
    ]}
  ];

  function navPendingCount(key) {
    if (key === 'REGISTRATIONS_PENDING') {
      return S.get('registrations').filter(function (item) { return item.status === 'PENDING'; }).length;
    }
    if (key === 'CUSTOMER_ACCOUNTS_PENDING') {
      return S.get('customerAccounts').filter(function (item) { return item.status === 'PENDING'; }).length;
    }
    if (key === 'LICENSES_PENDING') {
      return S.get('licenses').filter(function (item) { return item.status === 'PENDING'; }).length;
    }
    if (key === 'ORDERS_PENDING') {
      return S.get('orders').filter(function (item) {
        return ['REGISTERED', 'PENDING_REVIEW', 'APPROVED', 'PAID', 'PICKED'].indexOf(item.status) >= 0;
      }).length;
    }
    return 0;
  }

  function activeNavRoute(route) {
    var current = String(route || '');
    var exact = '';
    var parent = '';
    NAV.forEach(function (group) {
      group.items.forEach(function (item) {
        if (item.k === current) {
          exact = item.k;
          return;
        }
        if (current.indexOf(item.k + '.') === 0 && item.k.length > parent.length) parent = item.k;
      });
    });
    return exact || parent;
  }

  var ROUTES = {
    dashboard: pDashboard, 'dashboard.todo': pTodo, 'dashboard.stats': pStats,
    registrations: pRegistrations, 'registrations.detail': pRegistrationDetail,
    users: pUsers, 'users.detail': pUserDetail,
    customerAccounts: pCustomerAccounts, 'customerAccounts.detail': pCustomerAccountDetail,
    roles: pRoles, 'roles.detail': pRoleDetail,
    customers: pCustomers, 'customers.detail': pCustomerDetail,
    licenses: pLicenses, 'licenses.detail': pLicenseDetail,
    products: pProducts, 'products.detail': pProductDetail, 'products.edit': pProductEdit,
    logistics: pLogistics,
    promotions: pPromotions, 'promotions.detail': pPromotionDetail, 'promotions.edit': pPromotionEdit,
    orders: pOrders, 'orders.detail': pOrderDetail,
    tasks: pTasks, 'tasks.detail': pTaskDetail,
    paymentSubjects: pPaymentSubjects, 'paymentSubjects.detail': pPaymentSubjectDetail,
    payments: pPayments, 'payments.detail': pPaymentDetail,
    reconcile: pReconcile,
    pointsRules: pPointsRules, 'pointsRules.detail': pPointsRuleDetail,
    gifts: pGifts, 'gifts.detail': pGiftDetail, 'gifts.edit': pGiftEdit,
    redemptions: pRedemptions, 'redemptions.detail': pRedemptionDetail,
    pointsLedger: pPointsLedger, 'pointsLedger.detail': pLedgerDetail,
    pointsReports: pPointsReports,
    ranking: pRanking, 'ranking.detail': pRankingDetail,
    reminders: pReminders, 'reminders.detail': pReminderDetail, 'reminders.edit': pReminderEdit,
    auditLogs: pAuditLogs, 'auditLogs.detail': pAuditLogDetail
  };

  function render() {
    if (!state.logged) { renderLogin(); return; }
    var oldSideNav = app.querySelector('.side-nav');
    var sidebarScroll = oldSideNav ? oldSideNav.scrollTop : 0;
    var fn = ROUTES[state.route] || pDashboard;
    app.innerHTML = '<div class="admin-shell">' + sidebar() +
      '<div class="admin-main"><header class="topbar">' +
      '<button class="btn menu-toggle" id="menu-toggle">☰</button>' +
      '<div class="crumb">管理端 / <b>' + esc(routeTitle()) + '</b></div>' +
      '<div class="row" style="margin-left:auto;gap:10px">' +
      '<label class="search"><span>🔍</span><input id="global-search" placeholder="搜索药品、订单、客户…"></label>' +
      '<button class="btn sm" data-nav="dashboard.todo">待办 <span class="badge warn">' + pendingTotal() + '</span></button>' +
      '<button class="btn sm" id="mobile-entry">📱 手机端</button>' +
      '<button class="avatar" id="pc-account" title="退出登录" style="width:32px;height:32px;border-radius:9px;background:linear-gradient(135deg,#0F766E,#14B8A6);color:#fff;display:grid;place-items:center;font-size:11px;font-weight:700">李</button></div></header>' +
      '<main class="admin-content">' + fn() + '</main></div></div>' + orderReminderTicker();
    var sideNav = app.querySelector('.side-nav');
    if (sideNav) {
      sideNav.scrollTop = sidebarScroll;
      var activeItem = sideNav.querySelector('.nav-item.on');
      if (activeItem) {
        var navRect = sideNav.getBoundingClientRect();
        var itemRect = activeItem.getBoundingClientRect();
        if (itemRect.top < navRect.top) sideNav.scrollTop -= navRect.top - itemRect.top + 8;
        else if (itemRect.bottom > navRect.bottom) sideNav.scrollTop += itemRect.bottom - navRect.bottom + 8;
      }
    }
    U.animateCounters(app);
    bindShell();
    bindOrderReminderPause();
    if (currentListCfg) {
      U.bindList(app, currentListCfg, function () { render(); }, nav);
      currentListCfg = null;
    }
    S.bindRipples(app);
    if (fn.after) fn.after();
  }
  function routeTitle() {
    for (var i = 0; i < NAV.length; i++) for (var j = 0; j < NAV[i].items.length; j++) {
      if (NAV[i].items[j].k === state.route) return NAV[i].items[j].t;
    }
    var groups = [
      ['registrations', '注册审核'], ['users', '县区经理账号'], ['customerAccounts', '药店账户'],
      ['customers', '客户详情'], ['licenses', '资质审核'], ['products', '药品管理'],
      ['promotions', '活动政策'], ['orders', '订货单记录'], ['payments', '支付记录'],
      ['gifts', '积分兑换'], ['redemptions', '兑换单管理'], ['reminders', '开会提醒'],
      ['auditLogs', '审计日志']
    ];
    for (var i = 0; i < groups.length; i++) {
      if (state.route.indexOf(groups[i][0]) === 0) return groups[i][1] + '详情';
    }
    return '详情';
  }

  function renderLogin() {
    app.innerHTML = '<div class="login-wrap"><div style="text-align:center;margin-bottom:26px">' +
      '<div style="width:58px;height:58px;border-radius:17px;background:linear-gradient(135deg,#F5E6B8,#C9A84C);display:grid;place-items:center;margin:0 auto 12px;color:#134E4A;font-size:23px;font-weight:800;box-shadow:0 10px 30px rgba(0,0,0,.2)">海</div>' +
      '<h1 style="font-size:23px">海涛团队订货系统 · 管理后台</h1><p style="font-size:12px;opacity:.75;margin-top:5px">专业 · 可信 · 有温度</p></div>' +
      '<div class="login-card"><div class="field"><label>管理账号</label><input class="input" id="ad-user" placeholder="请输入管理员账号"></div>' +
      '<div class="field"><label>密码</label><input class="input" id="ad-pwd" type="password" placeholder="请输入密码"></div>' +
      '<button class="btn primary block lg mt4" id="ad-btn">登 录</button>' +
      '<div class="small muted center mt3">请使用管理员分配的账号和密码</div></div></div>';
    document.getElementById('ad-btn').onclick = function () {
      var u = document.getElementById('ad-user').value.trim(), p = document.getElementById('ad-pwd').value;
      loginAs(u, p);
    };
  }
  function sidebar() {
    var activeRoute = activeNavRoute(state.route);
    return '<aside class="sidebar' + (state.sidebarOpen ? ' open' : '') + '"><div class="brand" data-nav="dashboard"><div class="logo">海</div><div><b>海涛团队订货系统</b><small>销售管理中心</small></div></div>' +
      '<nav class="side-nav">' + NAV.map(function (g) {
        return '<div class="nav-grp">' + g.grp + '</div>' + g.items.map(function (it) {
          var cnt = '';
          if (it.cnt) {
            var n = navPendingCount(it.cnt);
            if (n) cnt = '<span class="cnt">' + n + '</span>';
          }
          return '<div class="nav-item ' + (activeRoute === it.k ? 'on' : '') + '" data-nav="' + it.k + '"><span class="ic">' + it.ic + '</span>' + it.t + cnt + '</div>';
        }).join('');
      }).join('') + '</nav>' +
      '<div class="side-foot"><div class="av">管</div><div><b>系统管理员 · 超级管理员</b><small>承德地区 · 运营中心</small></div></div></aside>';
  }
  function bindShell() {
    app.querySelectorAll('[data-nav]').forEach(function (el) {
      el.onclick = function () { var p = el.dataset.nav.split('?'); nav(p[0], p[1] ? parseParams(p[1]) : {}); };
    });
    app.onclick = function (e) {
      var back = e.target.closest && e.target.closest('[data-back]');
      if (back) { e.preventDefault(); goBack(); return; }
      var cat = e.target.closest && e.target.closest('[data-product-cat]');
      if (cat) {
        e.preventDefault();
        state.productCategory = cat.getAttribute('data-product-cat');
        render();
      }
    };
    var mt = document.getElementById('menu-toggle');
    if (mt) mt.onclick = function () { state.sidebarOpen = !state.sidebarOpen; render(); };
    var me = document.getElementById('mobile-entry');
    if (me) me.onclick = function () { window.open('../admin-mobile/index.html', '_blank'); };
    var account = document.getElementById('pc-account');
    if (account) account.onclick = function () {
      U.confirm('退出登录', '确定退出当前管理员账号吗？', logoutAdmin, true);
    };
    var gs = document.getElementById('global-search');
    if (gs) gs.onkeydown = function (e) {
      if (e.key === 'Enter' && gs.value.trim()) {
        var q = gs.value.trim().toLowerCase();
        var p = S.get('products').filter(function (x) { return x.name.toLowerCase().indexOf(q) >= 0; })[0];
        if (p) { nav('products.detail?id=' + p.id); S.toast('找到药品：' + p.name); return; }
        var o = S.get('orders').filter(function (x) { return x.orderNo.toLowerCase().indexOf(q) >= 0 || x.customerName.toLowerCase().indexOf(q) >= 0; })[0];
        if (o) { nav('orders.detail?id=' + o.id); S.toast('找到订货单'); return; }
        var c = S.get('customers').filter(function (x) {
          return String(x.name + x.contact + x.phone + x.county).toLowerCase().indexOf(q) >= 0;
        })[0];
        if (c) { nav('customers.detail?id=' + c.id); S.toast('找到客户：' + c.name); return; }
        S.toast('未找到相关记录', 'err');
      }
    };
  }
  function head(title, sub, btns) {
    return '<div class="page-head"><div><h1>' + esc(title) + '</h1><p>' + esc(sub || '') + '</p></div><div class="row wrap">' + (btns || '') + '</div></div>';
  }
  function backBtn() { return '<button class="btn" data-back>← 返回</button>'; }
  function orderStateBadge(status) {
    if (['REGISTERED', 'PENDING_REVIEW', 'APPROVED', 'PAID'].indexOf(status) >= 0) {
      return '<span class="badge err">待仓库配货</span>';
    }
    if (status === 'PICKED') return '<span class="badge err">已配货待发货</span>';
    if (status === 'SHIPPED') return '<span class="badge ok">已发货待收货</span>';
    if (status === 'RECEIVED') return '<span class="badge ok">已完成</span>';
    return S.statusBadge(status);
  }
  function orderWorkflowClass(status) {
    if (['REGISTERED', 'PENDING_REVIEW', 'APPROVED', 'PAID', 'PICKED'].indexOf(status) >= 0) return 'order-workflow-pending';
    if (['SHIPPED', 'RECEIVED'].indexOf(status) >= 0) return 'order-workflow-done';
    return '';
  }
  function orderReminderTicker() {
    var items = S.get('orders').filter(function (order) {
      return ['REGISTERED', 'PENDING_REVIEW', 'APPROVED', 'PAID', 'PICKED', 'SHIPPED'].indexOf(order.status) >= 0;
    }).sort(function (a, b) {
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
    if (!items.length) return '';
    var html = items.map(function (order) {
      var shipped = order.status === 'SHIPPED';
      var state = shipped ? '已发货，待客户确认收货' : (order.status === 'PICKED' ? '已配货，待物流发货' : '业务员要货，待仓库配货');
      return '<button type="button" class="order-reminder-item ' + (shipped ? 'shipped' : 'pending') + '" data-nav="orders.detail?id=' + encodeURIComponent(order.id) + '">' +
        '<b>' + esc(state) + '</b><span>' + esc(order.orderNo) + ' · ' + esc(order.salesmanName || order.salesman) + ' · ' + esc(order.customerName) +
        ' · ' + order.items.length + ' 种药品 · ' + S.money(order.payable) +
        (shipped && order.trackingNo ? ' · ' + esc(order.carrier || '物流') + ' ' + esc(order.trackingNo) : '') +
        '</span></button>';
    }).join('');
    var paused = !!state.tickerPaused.order;
    return '<div class="order-reminder-ticker' + (paused ? ' paused' : '') + '" role="status" aria-label="订货单滚动提醒">' +
      '<div class="order-reminder-label"><span class="dot"></span>订货提醒</div>' +
      '<div class="order-reminder-viewport"><div class="order-reminder-track">' + html + html + html + html + '</div></div>' +
      '<div class="order-reminder-count">' + items.length + ' 单待闭环</div>' +
      '<button type="button" class="ticker-pause-btn order-reminder-pause" id="order-reminder-pause" aria-pressed="' + (paused ? 'true' : 'false') + '">' +
      (paused ? '▶ 继续' : 'Ⅱ 暂停') + '</button></div>';
  }
  function bindOrderReminderPause() {
    var ticker = document.querySelector('.order-reminder-ticker');
    var button = document.getElementById('order-reminder-pause');
    if (!ticker || !button) return;
    var hovering = false;
    var manual = !!state.tickerPaused.order;
    function update() {
      ticker.classList.toggle('paused', manual || hovering);
      button.setAttribute('aria-pressed', manual ? 'true' : 'false');
      button.textContent = manual ? '▶ 继续' : 'Ⅱ 暂停';
    }
    ticker.addEventListener('pointerenter', function () { hovering = true; update(); });
    ticker.addEventListener('pointerleave', function () { hovering = false; update(); });
    button.onclick = function (event) {
      event.preventDefault();
      event.stopPropagation();
      manual = !manual;
      state.tickerPaused.order = manual;
      update();
    };
    update();
  }

  /* ================= 工作台 ================= */
  function dateText(v) { return String(v || '').slice(0, 10); }
  function orderedOn(date) {
    return S.get('orders').filter(function (o) {
      return o.status !== 'REJECTED' && dateText(o.createdAt) === date;
    }).reduce(function (sum, o) { return sum + Number(o.payable || 0); }, 0);
  }
  function trendData(days) {
    var out = [];
    for (var i = days - 1; i >= 0; i--) {
      var day = S.today(-i);
      out.push({ label: day.slice(5), value: orderedOn(day) });
    }
    return out;
  }
  function pendingTotal() {
    return S.get('registrations').filter(function (r) { return r.status === 'PENDING'; }).length +
      S.get('customerAccounts').filter(function (a) { return a.status === 'PENDING'; }).length +
      S.get('licenses').filter(function (l) { return l.status === 'PENDING'; }).length +
      S.get('pointRedemptions').filter(function (r) { return r.status === 'PENDING_FULFILL'; }).length;
  }
  function growth(today, yesterday) {
    if (!yesterday) return today ? '今日新增成交' : '与昨日持平';
    var pct = (today - yesterday) / yesterday * 100;
    return (pct >= 0 ? '↑ ' : '↓ ') + Math.abs(pct).toFixed(1) + '% 较昨日';
  }
  function dashboardTicker() {
    var items = [];
    function add(count, text, path) {
      if (count > 0) items.push({ count: count, text: text, path: path });
    }
    add(S.get('registrations').filter(function (r) { return r.status === 'PENDING'; }).length, '县区经理注册待审核', 'registrations');
    add(S.get('customerAccounts').filter(function (a) { return a.status === 'PENDING'; }).length, '药店账户待审核', 'customerAccounts');
    add(S.get('orders').filter(function (o) { return o.status === 'REGISTERED' || o.status === 'PICKED'; }).length, '订货单待配货/发货', 'orders');
    add(S.get('licenses').filter(function (l) { return l.status === 'PENDING'; }).length, '客户资质待审核', 'licenses');
    add(S.get('pointRedemptions').filter(function (r) { return r.status === 'PENDING_FULFILL'; }).length, '兑换单待发货', 'redemptions');
    if (!items.length) items.push({ count: 0, text: '当前暂无待办事项', path: 'dashboard.todo' });
    var group = '<div class="todo-ticker-group">' + items.map(function (item) {
      return '<button type="button" class="todo-ticker-item" data-nav="' + esc(item.path) + '" title="点击进入' + esc(item.text) + '"><i></i><b>' + item.count + '</b> ' + esc(item.text) + '</button>';
    }).join('') + '</div>';
    var paused = !!state.tickerPaused.todo;
    return '<div class="todo-ticker' + (paused ? ' paused' : '') + '" aria-label="实时待办滚动屏"><div class="todo-ticker-label"><span class="dot pulse"></span>实时待办</div>' +
      '<div class="todo-ticker-viewport"><div class="todo-ticker-track">' + group + group + '</div></div>' +
      '<div class="todo-ticker-total">共 ' + pendingTotal() + ' 项</div>' +
      '<button type="button" class="ticker-pause-btn todo-ticker-pause" id="todo-ticker-pause" aria-pressed="' + (paused ? 'true' : 'false') + '">' +
      (paused ? '▶ 继续' : 'Ⅱ 暂停') + '</button></div>';
  }
  function pDashboard() {
    var today = S.today(), yesterday = S.today(-1);
    var todaySales = orderedOn(today), yesterdaySales = orderedOn(yesterday);
    var pend = S.get('orders').filter(function (o) { return o.status === 'REGISTERED' || o.status === 'PICKED'; }).length;
    var pts = S.get('customerAccounts').reduce(function (s, a) { return s + a.totalEarned; }, 0);
    var active = S.get('customers').filter(function (c) { return c.status === 'ACTIVE'; }).length;
    var monthStart = today.slice(0, 8) + '01';
    var newCustomers = S.get('customers').filter(function (c) { return dateText(c.createdAt) >= monthStart; }).length;
    return dashboardTicker() + head('经营概览', '数据更新于 ' + S.today() + ' 16:30 · 承德地区',
      '<button class="btn" data-nav="dashboard.stats">数据看板</button><button class="btn primary" id="export-report">导出报表</button>') +
      '<div class="kpi-grid mb4">' +
      stat('今日订货额', Math.round(todaySales), '¥', '', growth(todaySales, yesterdaySales)) +
      stat('待处理订货单', pend, '', '单', pend + ' 单待配货') +
      stat('积分发放总额', pts, '', '分', '按提交订货单累计', true) +
      stat('活跃客户门店', active, '', '家', '本月新增 ' + newCustomers + ' 家') + '</div>' +
      '<div class="grid" style="grid-template-columns:1.6fr 1fr">' +
      '<div class="panel"><div class="panel-head"><h3>近 12 日订货柱状图</h3><span class="small muted">订货金额</span></div><div class="panel-body">' +
      U.barChart(trendData(12), { format: function (v) { return '¥' + Number(v || 0).toLocaleString(); }, note: '按订货单提交日期统计' }) + '</div></div>' +
      '<div class="panel"><div class="panel-head"><h3>待办事项</h3><span class="small muted" style="cursor:pointer" data-nav="dashboard.todo">全部 ›</span></div><div class="panel-body">' +
      todoRow('👤', '县区经理注册审核', S.get('registrations').filter(function (r) { return r.status === 'PENDING'; }).length + ' 份申请待批复', 'registrations') +
      todoRow('🏪', '药店账户审核', S.get('customerAccounts').filter(function (a) { return a.status === 'PENDING'; }).length + ' 家药店待激活', 'customerAccounts') +
      todoRow('📦', '订货单记录', pend + ' 单待配货或发货', 'orders') +
      todoRow('🎁', '兑换单待发货', S.get('pointRedemptions').filter(function (r) { return r.status === 'PENDING_FULFILL'; }).length + ' 件礼品待履约', 'redemptions') +
      '</div></div></div>' +
      '<div class="panel mt4"><div class="panel-head"><h3>药品上架与价格</h3><span class="small muted" style="cursor:pointer" data-nav="products">管理全部 ›</span></div><div class="table-wrap">' +
      '<table class="tbl"><thead><tr><th>药品名称</th><th>规格/产地</th><th>参考价</th><th>活动方案</th><th>库存</th><th>状态</th></tr></thead><tbody>' +
      S.get('products').slice(0, 6).map(function (p) { return '<tr data-nav="products.detail?id=' + p.id + '"><td><div class="row" style="gap:9px"><div class="thumb">' + S.svgBox(p.img) + '</div><b>' + esc(p.name) + '</b></div></td><td class="muted">' + esc(p.spec) + '<br>' + esc(p.origin) + '</td><td class="money">' + S.money(p.memberPrice) + '</td><td>' + (S.get('promotions').some(function (m) { return m.status === 'ACTIVE' && m.productIds.indexOf(p.id) >= 0; }) ? '<span class="tag">有活动</span>' : '—') + '</td><td>' + p.stock + '</td><td>' + S.statusBadge(p.status) + '</td></tr>'; }).join('') +
      '</tbody></table></div></div>';
  }
  pDashboard.after = function () {
    var ticker = document.querySelector('.todo-ticker');
    if (ticker) {
      var button = document.getElementById('todo-ticker-pause');
      var hovering = false;
      var focused = false;
      var manual = !!state.tickerPaused.todo;
      function updateTicker() {
        ticker.classList.toggle('paused', manual || hovering || focused);
        button.setAttribute('aria-pressed', manual ? 'true' : 'false');
        button.textContent = manual ? '▶ 继续' : 'Ⅱ 暂停';
      }
      ticker.addEventListener('pointerenter', function () { hovering = true; updateTicker(); });
      ticker.addEventListener('pointerleave', function () { hovering = false; updateTicker(); });
      button.onclick = function (event) {
        event.preventDefault();
        event.stopPropagation();
        manual = !manual;
        state.tickerPaused.todo = manual;
        updateTicker();
      };
      ticker.querySelectorAll('[data-nav]').forEach(function (item) {
        item.addEventListener('pointerdown', function () { hovering = true; updateTicker(); });
        item.addEventListener('focus', function () { focused = true; updateTicker(); });
        item.addEventListener('blur', function () { focused = false; updateTicker(); });
      });
      updateTicker();
    }
    var e = document.getElementById('export-report');
    if (e) e.onclick = function () {
      U.exportCsv('经营报表-' + S.today() + '.csv', [['订单号','客户','县区经理','县区','订货金额','订单状态','日期']].concat(
        S.get('orders').map(function (o) { return [o.orderNo, o.customerName, o.salesmanName || o.salesman, o.county, o.payable, o.status, dateText(o.createdAt)]; })
      ));
      S.toast('报表已导出');
    };
  };
  function stat(label, val, prefix, suffix, sub, gold) {
    return '<div class="stat ' + (gold ? 'gold' : '') + ' enter"><div class="lb">' + label + '</div><div class="vl">' + prefix + '<span class="counter" data-to="' + val + '">0</span>' + (suffix ? '<small>' + suffix + '</small>' : '') + '</div><div class="sub">' + sub + '</div></div>';
  }
  function todoRow(ic, t, s, path) {
    return '<div class="todo-row" data-nav="' + path + '"><div class="todo-ic">' + ic + '</div><div class="grow"><div style="font-size:12px;font-weight:600">' + t + '</div><div class="small muted">' + s + '</div></div><span class="small muted">›</span></div>';
  }
  function pTodo() {
    return head('待办事项', '集中处理所有需要审批的业务') +
      '<div class="panel"><div class="panel-body">' +
      todoRow('👤', '县区经理注册审核', S.get('registrations').filter(function (r) { return r.status === 'PENDING'; }).length + ' 份申请', 'registrations') +
      todoRow('🏪', '药店账户审核', S.get('customerAccounts').filter(function (a) { return a.status === 'PENDING'; }).length + ' 家待激活', 'customerAccounts') +
      todoRow('📋', '资质审核', S.get('licenses').filter(function (l) { return l.status === 'PENDING'; }).length + ' 份待审核', 'licenses') +
      todoRow('📦', '订货单记录', S.get('orders').filter(function (o) { return o.status === 'REGISTERED' || o.status === 'PICKED'; }).length + ' 单待配货或发货', 'orders') +
      todoRow('🎁', '兑换单履约', S.get('pointRedemptions').filter(function (r) { return r.status === 'PENDING_FULFILL'; }).length + ' 件', 'redemptions') +
      '</div></div>';
  }
  function statsUserRegion(u) {
    return u.authorizedRegion || S.regionForCounty(u.county) || '未授权地区';
  }
  function statsRegionGroups() {
    var groups = {};
    S.get('users').filter(function (u) { return u.role === 'salesman' || !u.role; }).forEach(function (u) {
      var region = statsUserRegion(u);
      if (!groups[region]) groups[region] = { name: region, salesmen: [], areas: {} };
      groups[region].salesmen.push(u);
      var areas = u.authorizedAreas && u.authorizedAreas.length ? u.authorizedAreas : S.areasForRegion(region);
      areas.forEach(function (c) { groups[region].areas[c] = true; });
    });
    return Object.keys(groups).map(function (k) {
      groups[k].areas = Object.keys(groups[k].areas);
      return groups[k];
    }).sort(function (a, b) { return b.salesmen.length - a.salesmen.length || a.name.localeCompare(b.name); });
  }
  function statsRegionSummary(group) {
    if (!group) {
      return { orders: [], rows: [], counties: [], earnedCount: 0, points: 0, issueCount: 0 };
    }
    var users = {}, usernames = {}, areas = {}, areaList = group.areas.slice();
    group.salesmen.forEach(function (u) {
      users[u.username] = { salesman: u.username, name: u.name, county: u.county, team: u.team, status: u.status, orders: 0, amount: 0 };
      usernames[u.username] = true;
    });
    areaList.forEach(function (c) { areas[c] = true; });
    var orders = S.get('orders').filter(function (o) {
      return usernames[o.salesman] && areas[o.county] && o.status !== 'REJECTED';
    });
    orders.forEach(function (o) {
      var row = users[o.salesman];
      row.orders++;
      row.amount += Number(o.payable || 0);
    });
    var rows = Object.keys(users).map(function (k) { return users[k]; }).sort(function (a, b) {
      return b.amount - a.amount || b.orders - a.orders || a.name.localeCompare(b.name);
    });
    rows.forEach(function (r, i) { r.rank = i + 1; });
    var counties = areaList.map(function (county) {
      var list = orders.filter(function (o) { return o.county === county; });
      return {
        county: county,
        amount: list.reduce(function (sum, o) { return sum + Number(o.payable || 0); }, 0),
        orders: list.length
      };
    });
    var accountIds = {};
    S.get('customerAccounts').filter(function (a) {
      return usernames[a.owner] && areas[a.county];
    }).forEach(function (a) { accountIds[a.id] = true; });
    var earnLedgers = S.get('pointsLedgers').filter(function (l) { return l.type === 'EARN'; });
    var earnedOrders = orders.filter(function (o) {
      return S.get('pointsLedgers').some(function (l) { return l.type === 'EARN' && l.orderNo === o.orderNo; });
    });
    return {
      orders: orders, rows: rows, counties: counties, earnedCount: earnedOrders.length,
      points: S.get('customerAccounts').filter(function (a) { return accountIds[a.id]; })
        .reduce(function (sum, a) { return sum + Number(a.totalEarned || 0); }, 0),
      issueCount: orders.filter(function (o) { return !earnLedgers.some(function (l) { return l.orderNo === o.orderNo; }); }).length
    };
  }
  function pStats() {
    var groups = statsRegionGroups();
    var selected = state.statsRegion && groups.some(function (g) { return g.name === state.statsRegion; })
      ? state.statsRegion
      : (groups[0] && groups[0].name);
    state.statsRegion = selected;
    var group = groups.filter(function (g) { return g.name === selected; })[0];
    var summary = statsRegionSummary(group);
    var orderCount = summary.orders.length;
    var pointsRate = orderCount ? Math.round(summary.earnedCount / orderCount * 100) : 0;
    var countyBars = summary.counties.map(function (c) {
      return { label: c.county.replace(/族|自治县|区|县|市/g, '').slice(0, 4), value: c.amount };
    });
    return head('数据看板', '按后端授权地区、县区与县区经理维度的统计分析') +
      '<div class="filters mb3"><select class="select" id="stats-region" style="max-width:260px">' +
      (groups.length ? groups.map(function (g) { return '<option value="' + esc(g.name) + '"' + (g.name === selected ? ' selected' : '') + '>' + esc(g.name) + '</option>'; }).join('') : '<option>暂无授权地区</option>') +
      '</select><span class="small muted" style="align-self:center">' + (group ? group.areas.length + ' 个授权区县 · ' + group.salesmen.length + ' 名县区经理' : '暂无地区数据') + '</span></div>' +
      '<div class="kpi-grid mb4">' +
      stat('地区有效订单', orderCount, '', '单', selected || '未授权地区') +
      stat('已计积分订货单', summary.earnedCount, '', '单', '计分率 ' + pointsRate + '%') +
      stat('积分发放', summary.points, '', '分', '本地区累计') +
      stat('积分异常', summary.issueCount, '', '单', '提交后未积分') + '</div>' +
      '<div class="panel"><div class="panel-head"><h3>授权区县业绩柱状图</h3><span class="small muted">' + esc(selected || '—') + '</span></div><div class="panel-body">' +
      U.barChart(countyBars, { format: function (v) { return '¥' + Number(v || 0).toLocaleString(); }, note: '按当前授权地区的县区统计有效订单金额' }) + '</div></div>' +
      '<div class="panel mt4"><div class="panel-head"><h3>地区县区经理排名</h3><span class="small muted">共 ' + summary.rows.length + ' 名县区经理</span></div><div class="table-wrap"><table class="tbl"><thead><tr><th>排名</th><th>县区经理</th><th>所属县区</th><th>团队</th><th>状态</th><th>订单数</th><th>销售金额</th></tr></thead><tbody>' +
      (summary.rows.length ? summary.rows.map(function (r, i) {
        return '<tr data-nav="users.detail?username=' + encodeURIComponent(r.salesman) + '"><td><span class="badge ' + (i === 0 ? 'gold' : 'muted') + '">' + r.rank + '</span></td><td><b>' + esc(r.name) + '</b></td><td>' + esc(r.county) + '</td><td>' + esc(r.team || '—') + '</td><td>' + S.statusBadge(r.status) + '</td><td>' + r.orders + '</td><td class="money">' + S.money(r.amount) + '</td></tr>';
      }).join('') : '<tr><td colspan="7"><div class="empty">当前授权地区暂无县区经理</div></td></tr>') +
      '</tbody></table></div></div>';
  }
  pStats.after = function () {
    var select = document.getElementById('stats-region');
    if (select) select.onchange = function () { state.statsRegion = select.value; render(); };
  };

  /* ================= 注册与账号 ================= */
  function pRegistrations() {
    state.registrationListState = state.registrationListState || { q: '', filters: {}, page: 1, size: 12 };
    var cfg = {
      entity: 'registrations', title: '县区经理注册审核', subtitle: '免验证码注册 · 审核通过后县区经理方可登录',
      _state: state.registrationListState,
      searchKeys: ['name', 'username', 'phone', 'county'], searchPlace: '姓名/账号/电话',
      filters: [{ k: 'status', t: '状态', type: 'chips', options: [
        { v: '全部', t: '全部' }, { v: 'PENDING', t: '待审核' },
        { v: 'APPROVED', t: '已通过' }, { v: 'REJECTED', t: '已驳回' }
      ] }],
      sortBy: 'submittedAt', sortDesc: true,
      columns: [
        { k: 'name', t: '申请人', render: function (r) { return '<b>' + esc(r.name) + '</b><div class="small muted">' + esc(r.username) + '</div>'; } },
        { k: 'phone', t: '联系电话', render: function (r) { return '<b class="num">' + esc(r.phone || '—') + '</b>'; } },
        { k: 'county', t: '县区', render: function (r) { return esc(r.county) + '<div class="small muted">' + esc(r.team) + '</div>'; } },
        { k: 'submittedAt', t: '提交时间' },
        { k: 'status', t: '状态', render: function (r) { return S.statusBadge(r.status); } }
      ],
      rowClick: function (id) { nav('registrations.detail?id=' + id); }
    };
    currentListCfg = cfg;
    return U.renderList(cfg);
  }
  function pRegistrationDetail() {
    var r = S.find('registrations', state.params.id); if (!r) return '<div class="empty">记录不存在</div>';
    return head('注册申请详情', '申请编号 ' + r.id, backBtn()) +
      U.detail([
        { label: '姓名', value: r.name }, { label: '登录账号', value: r.username }, { label: '所属县区', value: r.county },
        { label: '团队', value: r.team }, { label: '联系电话', value: r.phone }, { label: '提交 IP', value: r.ip },
        { label: '提交时间', value: r.submittedAt }, { label: '状态', value: S.statusBadge(r.status), raw: true }
      ]) +
      '<div class="panel mt4"><div class="panel-body"><div class="field"><label>审核意见</label><textarea class="textarea" id="audit-note" placeholder="驳回时必填"></textarea></div>' +
      '<div class="form-actions"><button class="btn danger" id="rej">驳回</button><button class="btn" id="more">要求补充</button><button class="btn primary" id="appr">审核通过</button></div></div></div>';
  }
  pRegistrationDetail.after = function () {
    function act(status) {
      var note = document.getElementById('audit-note').value;
      if ((status === 'REJECTED' || status === 'NEED_MORE_INFO') && !note) { S.toast('请填写审核意见', 'err'); return; }
      if (location.protocol !== 'file:' && window.__ACTIONS__) {
        window.__ACTIONS__.reviewRegistration(state.params.id, status, note).then(function () {
          updateLocalEntity('registrations', state.params.id, { status: status, note: note });
          S.toast('审核已完成：' + ({ APPROVED: '已通过', REJECTED: '已驳回', NEED_MORE_INFO: '要求补充资料' }[status] || '状态已更新'));
          nav('registrations');
        }).catch(function (e) { S.toast(e.message || '审核失败', 'err'); });
        return;
      }
      S.update('registrations', state.params.id, { status: status, note: note });
      if (status === 'APPROVED') S.insert('users', { username: S.find('registrations', state.params.id).username, name: S.find('registrations', state.params.id).name, county: S.find('registrations', state.params.id).county, team: S.find('registrations', state.params.id).team, status: 'ACTIVE', avatar: S.find('registrations', state.params.id).name.charAt(0) });
      S.insert('auditLogs', { actor: '李佳', action: '审核县区经理注册', target: S.find('registrations', state.params.id).name, at: S.today() + ' ' + new Date().toTimeString().slice(0, 5), ip: '10.0.0.12' });
      S.toast('审核已完成：' + ({ APPROVED: '已通过', REJECTED: '已驳回', NEED_MORE_INFO: '要求补充资料' }[status] || '状态已更新'));
      nav('registrations');
    }
    document.getElementById('appr').onclick = function () { act('APPROVED'); };
    document.getElementById('rej').onclick = function () { act('REJECTED'); };
    document.getElementById('more').onclick = function () { act('NEED_MORE_INFO'); };
  };

  function pUsers() {
    return head('县区经理账号', '管理账号状态、角色与业务授权区域') + '<div class="panel"><div class="table-wrap"><table class="tbl"><thead><tr><th>姓名</th><th>账号</th><th>归属县区</th><th>授权地区</th><th>团队</th><th>电话</th><th>状态</th></tr></thead><tbody>' +
      S.get('users').map(function (u) { var region = u.authorizedRegion || S.regionForCounty(u.county); return '<tr data-nav="users.detail?username=' + encodeURIComponent(u.username) + '"><td><b>' + esc(u.name) + '</b></td><td>' + esc(u.username) + '</td><td>' + esc(u.county) + '</td><td><span class="tag">' + esc(region || '—') + '</span></td><td>' + esc(u.team) + '</td><td>' + esc(u.phone) + '</td><td>' + S.statusBadge(u.status) + '</td></tr>'; }).join('') +
      '</tbody></table></div></div>';
  }
  function pUserDetail() {
    var u = S.find('users', state.params.username); if (!u) return '<div class="empty">账号不存在</div>';
    var region = u.authorizedRegion || S.regionForCounty(u.county);
    var areas = S.areasForRegion(region, u.authorizedAreas || []);
    return head('县区经理详情', u.username, backBtn()) + U.detail([
      { label: '姓名', value: u.name }, { label: '登录账号', value: u.username }, { label: '县区', value: u.county },
      { label: '授权地区', value: region || '未授权' },
      { label: '团队', value: u.team }, { label: '联系电话', value: u.phone },
      { label: '系统角色', value: S.roleLabel(u.role || 'salesman') }, { label: '状态', value: u.status, raw: true, render: S.statusBadge(u.status) }
    ]) + '<div class="panel mt4"><div class="panel-body"><div class="form-actions">' +
      '<button class="btn danger" id="dis">禁用账号</button><button class="btn" id="reset">重置密码</button><button class="btn primary" id="en">启用账号</button></div>' +
      '<div class="field mt4"><label>分配角色</label><select class="select" id="user-role">' +
      [['salesman','县区经理'],['county_admin','县区管理员'],['finance','财务审核员'],['operator','运营人员'],['super_admin','超级管理员']].map(function (r) {
        return '<option value="' + r[0] + '"' + ((u.role || 'salesman') === r[0] ? ' selected' : '') + '>' + r[1] + '</option>';
      }).join('') + '</select></div><button class="btn primary mt3" id="role-save">保存角色</button>' +
      '<div class="divider"></div><div class="field"><label>业务授权地区</label><select class="select" id="user-region">' +
      S.regions.map(function (r) { return '<option value="' + esc(r.name) + '"' + (r.name === region ? ' selected' : '') + '>' + esc(r.name) + '</option>'; }).join('') +
      '</select><div class="small muted mt1">县区经理端药店地区选项将严格按此授权同步。</div></div>' +
      '<div class="field"><label>授权区县（仅限承德地区，每行一个）</label><textarea class="textarea" id="user-areas" placeholder="双桥区&#10;双滦区">' + esc(areas.join('\n')) + '</textarea><div class="small muted mt1">当前系统仅开放承德市及所属县区。</div></div>' +
      '<button class="btn primary mt2" id="region-save">保存授权地区</button></div></div>';
  }
  pUserDetail.after = function () {
    var disableButton = document.getElementById('dis');
    var enableButton = document.getElementById('en');
    var resetButton = document.getElementById('reset');
    var roleSave = document.getElementById('role-save');
    var regionSelect = document.getElementById('user-region');
    var regionSave = document.getElementById('region-save');
    if (disableButton) disableButton.onclick = function () { S.update('users', state.params.username, { status: 'DISABLED' }); S.toast('账号已禁用'); render(); };
    if (enableButton) enableButton.onclick = function () { S.update('users', state.params.username, { status: 'ACTIVE' }); S.toast('账号已启用'); render(); };
    if (resetButton) resetButton.onclick = function () {
      var pwd = temporaryPassword();
      function showPassword() {
        U.modal({ title: '临时密码', body: '<div class="small muted">新密码：<b>' + esc(pwd) + '</b><br>请通过安全渠道发给本人，并要求登录后立即修改。原登录会话已失效。</div>' });
      }
      if (location.protocol !== 'file:' && window.__ACTIONS__ && window.__ACTIONS__.entityUpdate) {
        window.__ACTIONS__.entityUpdate('users', state.params.username, { password: pwd })
          .then(showPassword)
          .catch(function (e) { S.toast(e.message || '密码重置失败', 'err'); });
        return;
      }
      S.update('users', state.params.username, { password: pwd });
      showPassword();
    };
    if (roleSave) roleSave.onclick = function () {
      S.update('users', state.params.username, { role: document.getElementById('user-role').value });
      S.toast('角色已保存，下次登录生效'); render();
    };
    if (!regionSelect) return;
    function syncRegionForm() {
      document.getElementById('user-areas').value = S.areasForRegion(regionSelect.value).join('\n');
    }
    regionSelect.onchange = syncRegionForm;
    if (regionSave) regionSave.onclick = function () {
      var region = '承德地区';
      var areas = document.getElementById('user-areas').value.split(/[\n,，]+/).map(function (x) { return x.trim(); }).filter(Boolean);
      if (!areas.length) { S.toast('请至少配置一个授权区县', 'err'); return; }
      S.update('users', state.params.username, { authorizedRegion: region, authorizedAreas: areas });
      S.toast('授权地区已保存，县区经理端将自动同步');
      render();
    };
  };
  function pCustomerAccounts() {
    return head('药店账户审核', '审核县区经理代注册的药店和诊所账户') +
      '<div class="panel"><div class="table-wrap"><table class="tbl"><thead><tr><th>药店/诊所</th><th>归属县区经理</th><th>县区</th><th>积分</th><th>状态</th></tr></thead><tbody>' +
      S.get('customerAccounts').map(function (a) { var c = S.find('customers', a.customerId); return '<tr data-nav="customerAccounts.detail?id=' + a.id + '"><td><b>' + esc(c ? c.name : '—') + '</b></td><td>' + esc(a.owner) + '</td><td>' + esc(a.county) + '</td><td>' + a.points.toLocaleString() + '</td><td>' + S.statusBadge(a.status) + '</td></tr>'; }).join('') +
      '</tbody></table></div></div>';
  }
  function pCustomerAccountDetail() {
    var a = S.find('customerAccounts', state.params.id); if (!a) return '<div class="empty">账号不存在</div>';
    var c = S.find('customers', a.customerId);
    return head('药店账户详情', c ? c.name : '—', backBtn()) + U.detail([
      { label: '药店', value: c ? c.name : '—' }, { label: '归属县区经理', value: a.owner },
      { label: '县区', value: a.county }, { label: '可用积分', value: a.points.toLocaleString() },
      { label: '累计获得', value: a.totalEarned.toLocaleString() }, { label: '状态', value: a.status, raw: true, render: S.statusBadge(a.status) }
    ]) + '<div class="panel mt4"><div class="panel-body"><div class="form-actions">' +
      '<button class="btn danger" id="dis">禁用</button><button class="btn" id="unlock">解锁</button><button class="btn primary" id="appr">审核通过</button></div></div></div>';
  }
  pCustomerAccountDetail.after = function () {
    var id = state.params.id;
    document.getElementById('appr').onclick = function () {
      var account = S.find('customerAccounts', id);
      var customer = account && S.find('customers', account.customerId);
      if (location.protocol === 'file:' && account && account.status !== 'ACTIVE') {
        S.insert('notifications', {
          userId: account.owner, title: '药店注册成功通知',
          content: (customer ? customer.name : '药店') + '（' + account.county + '）已通过管理员审核，业务员现在可以选择该药店账户选品下单。',
          type: 'CUSTOMER_APPROVED', read: false, createdAt: S.today()
        });
      }
      S.update('customerAccounts', id, { status: 'ACTIVE' }); S.toast('客户账号已激活'); nav('customerAccounts');
    };
    document.getElementById('dis').onclick = function () { S.update('customerAccounts', id, { status: 'DISABLED' }); S.toast('已禁用'); nav('customerAccounts'); };
    document.getElementById('unlock').onclick = function () { S.update('customerAccounts', id, { status: 'ACTIVE' }); S.toast('已解锁'); nav('customerAccounts'); };
  };
  function pRoles() {
    var roles = roleDefinitions();
    var catalog = permissionCatalog();
    return head('角色与权限', catalog.length + ' 个可配置权限项 · 点击编辑后保存即可生效') +
      '<div class="panel"><div class="table-wrap"><table class="tbl"><thead><tr><th>角色</th><th>职责</th><th>敏感操作</th><th>已授权</th><th>操作</th></tr></thead><tbody>' +
      roles.map(function (role) {
        return '<tr><td><b>' + esc(role.name) + '</b></td><td>' + esc(role.duties) + '</td><td>' + esc(role.sensitive) + '</td><td><span class="badge ' + (role.code === 'super_admin' ? 'gold' : 'info') + '">' + role.permissions.length + ' 项</span></td>' +
          '<td><button class="btn sm primary" data-nav="roles.detail?code=' + encodeURIComponent(role.code) + '&edit=1">编辑</button></td></tr>';
      }).join('') + '</tbody></table></div></div>';
  }
  var ROLE_FALLBACK = [
    { code: 'super_admin', key: 'ADMIN', name: '超级管理员', duties: '全量配置与审核', sensitive: '全部', permissions: ['registrations.review','products.manage','promotions.manage','paymentSubjects.manage','orders.view','payments.confirm','pointsRules.manage','gifts.manage'] },
    { code: 'county_admin', key: 'COUNTY_ADMIN', name: '县区管理员', duties: '本县区经理、客户、订单、排名', sensitive: '本县区数据', permissions: ['registrations.review','orders.view'] },
    { code: 'finance', key: 'FINANCE', name: '财务审核员', duties: '账户支付确认、回款核销、对账', sensitive: '资金确认', permissions: ['paymentSubjects.manage','orders.view','payments.confirm','pointsRules.manage'] },
    { code: 'operator', key: 'OPERATOR', name: '运营人员', duties: '药品图片/活动/会议/兑换商品', sensitive: '不可审核资金', permissions: ['products.manage','promotions.manage','orders.view','gifts.manage'] }
  ];
  var PERMISSION_FALLBACK = [
    { key:'registrations.review', name:'县区经理注册审核', description:'审核县区经理注册申请' },
    { key:'products.manage', name:'药品管理', description:'新增、编辑、上下架药品和图片' },
    { key:'promotions.manage', name:'活动政策管理', description:'配置和启停活动政策' },
    { key:'paymentSubjects.manage', name:'收款主体配置', description:'配置微信、支付宝和账户收款信息' },
    { key:'orders.view', name:'采购单查看', description:'查看采购单、药品明细和金额' },
    { key:'payments.confirm', name:'账户支付确认', description:'确认到账、驳回支付和退款' },
    { key:'pointsRules.manage', name:'积分规则管理', description:'配置积分发放和有效期规则' },
    { key:'gifts.manage', name:'积分兑换商品管理', description:'上架、编辑和调整兑换商品' }
  ];
  function roleDefinitions() {
    var roles = S.get('roles');
    return (roles && roles.length ? roles : ROLE_FALLBACK).map(function (role) {
      return Object.assign({ id: role.code }, role, { permissions: (role.permissions || []).slice() });
    });
  }
  function permissionCatalog() {
    var items = S.get('permissionCatalog');
    return items && items.length ? items : PERMISSION_FALLBACK;
  }
  function pRoleDetail() {
    var roles = roleDefinitions();
    var r = roles.filter(function (role) { return role.code === state.params.code; })[0] || roles[0];
    var catalog = permissionCatalog();
    var editing = state.params.edit === '1';
    var permissionRows = catalog.map(function (permission) {
      var allowed = r.permissions.indexOf(permission.key) >= 0;
      if (editing) {
        return '<label class="role-permission-row"><input type="checkbox" data-role-permission="' + esc(permission.key) + '"' +
          (allowed ? ' checked' : '') + (r.code === 'super_admin' ? ' disabled' : '') + '><span><b>' + esc(permission.name) + '</b><small>' + esc(permission.description) + '</small></span></label>';
      }
      return '<div class="role-permission-row"><span class="badge ' + (allowed ? 'ok' : 'muted') + '">' + (allowed ? '已授权' : '未授权') + '</span><span><b>' + esc(permission.name) + '</b><small>' + esc(permission.description) + '</small></span></div>';
    }).join('');
    if (editing) {
      return head('编辑角色权限', r.name, backBtn()) + U.form([
        { k: 'name', t: '角色名称', required: true, def: r.name },
        { k: 'duties', t: '职责说明', required: true, def: r.duties },
        { k: 'sensitive', t: '敏感操作范围', def: r.sensitive, full: true }
      ], {}, { formId: 'role-form', actions: '<button type="button" class="btn" id="role-cancel">取消</button><button type="button" class="btn primary" id="role-save">保存权限</button>' }) +
        '<div class="panel mt4"><div class="panel-head"><h3>可授权功能</h3>' + (r.code === 'super_admin' ? '<span class="small muted">超级管理员始终拥有全部权限</span>' : '<span class="small muted">勾选后保存</span>') + '</div><div class="panel-body role-permission-grid">' + permissionRows + '</div></div>';
    }
    return head('角色权限详情', r.name, backBtn() + '<button class="btn primary" id="role-edit">编辑权限</button>') + U.detail([
      { label: '角色名称', value: r.name }, { label: '职责', value: r.duties },
      { label: '敏感操作范围', value: r.sensitive }, { label: '已授权', value: r.permissions.length + ' / ' + catalog.length + ' 项' }
    ]) + '<div class="panel mt4"><div class="panel-head"><h3>权限结构</h3></div><div class="panel-body role-permission-grid">' + permissionRows + '</div></div>';
  }
  pRoleDetail.after = function () {
    var edit = document.getElementById('role-edit');
    if (edit) edit.onclick = function () { nav('roles.detail?code=' + encodeURIComponent(state.params.code || 'super_admin') + '&edit=1'); };
    var cancel = document.getElementById('role-cancel');
    if (cancel) cancel.onclick = function () { nav('roles.detail?code=' + encodeURIComponent(state.params.code), {}, true); };
    var save = document.getElementById('role-save');
    if (save) save.onclick = function () {
      var values = U.readForm(app, 'role-form');
      var permissions = Array.prototype.map.call(app.querySelectorAll('[data-role-permission]:checked'), function (input) {
        return input.getAttribute('data-role-permission');
      });
      var payload = { name: values.name, duties: values.duties, sensitive: values.sensitive, permissions: permissions };
      save.disabled = true; save.textContent = '正在保存…';
      function finish(role, allRoles, catalog, online) {
        window.__STORE_SILENT__ = true;
        S.data.roles = allRoles;
        S.data.permissionCatalog = catalog;
        S.save();
        window.__STORE_SILENT__ = false;
        S.toast('角色权限已保存');
        nav('roles.detail?code=' + encodeURIComponent(role.code));
      }
      if (location.protocol !== 'file:' && window.__ACTIONS__ && window.__ACTIONS__.saveRole) {
        window.__ACTIONS__.saveRole(state.params.code, payload).then(function (result) {
          finish(result.role, result.roles, result.permissionCatalog, true);
        }).catch(function (error) {
          save.disabled = false; save.textContent = '保存权限';
          S.toast(error.message || '保存失败', 'err');
        });
        return;
      }
      var allRoles = roleDefinitions();
      var current = allRoles.filter(function (role) { return role.code === state.params.code; })[0];
      if (current) {
        Object.assign(current, payload);
        if (current.code === 'super_admin') current.permissions = permissionCatalog().map(function (item) { return item.key; });
      }
      finish(current, allRoles, permissionCatalog(), false);
    };
  };

  /* ================= 客户与资质 ================= */
  function pCustomers() {
    return head('客户与资质管理', '药店、诊所客户开户、主数据与授信') + '<div class="panel"><div class="table-wrap"><table class="tbl"><thead><tr><th>客户名称</th><th>主体类型</th><th>县区</th><th>归属县区经理</th><th>联系人</th><th>等级</th><th>授信</th><th>资质</th></tr></thead><tbody>' +
      S.get('customers').map(function (c) {
        var template = S.qualificationTemplate(S.qualificationTypeOf(c));
        return '<tr data-nav="customers.detail?id=' + c.id + '"><td><b>' + esc(c.name) + '</b></td><td><span class="badge ' + (template.type === 'CLINIC' ? 'info' : 'gold') + '">' + esc(template.label) + '</span></td><td>' + esc(c.county) + '</td><td>' + esc(c.owner) + '</td><td>' + esc(c.contact) + '</td><td>' + c.level + '级</td><td>' + S.money(c.credit) + '</td><td>' + S.statusBadge(c.licenseStatus) + '</td></tr>';
      }).join('') +
      '</tbody></table></div></div>';
  }
  function pCustomerDetail() {
    var c = S.find('customers', state.params.id); if (!c) return '<div class="empty">客户不存在</div>';
    var acc = S.accountForCustomer(c.id);
    var os = S.get('orders').filter(function (o) { return o.customerId === c.id; });
    var license = S.get('licenses').filter(function (l) { return l.customerId === c.id; }).sort(function (a, b) {
      return String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''));
    })[0];
    return head('客户详情', c.name, backBtn()) + U.detail([
      { label: '主体类型', value: S.qualificationTemplate(S.qualificationTypeOf(c)).label },
      { label: '客户名称', value: c.name }, { label: '县区', value: c.county }, { label: '归属县区经理', value: c.owner },
      { label: '联系人', value: c.contact }, { label: '电话', value: c.phone }, { label: '等级', value: c.level + '级' },
      { label: '授信额度', value: S.money(c.credit) },
      { label: '药店账户', value: acc ? '已开通' : '未开通' }, { label: '可用积分', value: acc ? acc.points : 0 }
    ]) + (license ? '<div class="row mt3"><button class="btn primary" data-nav="licenses.detail?id=' + license.id + '">查看资质资料与下载</button></div>' : '') +
      '<div class="panel mt4"><div class="panel-head"><h3>历史订货单（' + os.length + '）</h3></div><div class="table-wrap"><table class="tbl"><thead><tr><th>订单号</th><th>金额</th><th>状态</th><th>日期</th></tr></thead><tbody>' +
      os.map(function (o) { return '<tr data-nav="orders.detail?id=' + o.id + '"><td>' + esc(o.orderNo) + '</td><td class="money">' + S.money(o.payable) + '</td><td>' + orderStateBadge(o.status) + '</td><td>' + esc(o.createdAt) + '</td></tr>'; }).join('') + '</tbody></table></div></div>';
  }
  function pLicenses() {
    return head('资质审核', '按药店/诊所分类核对营业执照、许可证、身份证和收货委托书') + '<div class="panel"><div class="table-wrap"><table class="tbl"><thead><tr><th>客户名称</th><th>主体类型</th><th>资料包</th><th>资料完整度</th><th>提交时间</th><th>状态</th></tr></thead><tbody>' +
      S.get('licenses').map(function (l) {
        var template = S.qualificationTemplate(S.qualificationTypeOf(l));
        var progress = S.qualificationProgress(l);
        return '<tr data-nav="licenses.detail?id=' + l.id + '"><td><b>' + esc(l.customerName) + '</b></td><td><span class="badge ' + (template.type === 'CLINIC' ? 'info' : 'gold') + '">' + esc(template.label) + '</span></td><td>' + esc(l.type) + '</td><td><span class="badge ' + (progress.complete === progress.required ? 'ok' : 'warn') + '">' + progress.complete + '/' + progress.required + ' 必备</span></td><td>' + esc(l.submittedAt) + '</td><td>' + S.statusBadge(l.status) + '</td></tr>';
      }).join('') +
      '</tbody></table></div></div>';
  }
  function pLicenseDetail() {
    var l = S.find('licenses', state.params.id); if (!l) return '<div class="empty">资质不存在</div>';
    var template = S.qualificationTemplate(S.qualificationTypeOf(l));
    return head('资质审核详情', l.customerName, backBtn()) + U.detail([
      { label: '主体类型', value: template.label }, { label: '客户名称', value: l.customerName },
      { label: '资料包', value: l.type },
      { label: '电子资料', value: S.qualificationDocuments(l).length + ' 份' }, { label: '提交时间', value: l.submittedAt },
      { label: '状态', value: S.statusBadge(l.status), raw: true }
    ]) + U.qualificationDocumentCards(l) + '<div class="panel mt4"><div class="panel-body"><div class="field"><label>审核意见</label><textarea class="textarea" id="l-note"></textarea></div><div class="form-actions">' +
      '<button class="btn danger" id="l-rej">驳回</button><button class="btn primary" id="l-appr">审核通过</button></div></div></div>';
  }
  pLicenseDetail.after = function () {
    var id = state.params.id;
    U.bindQualificationDocumentActions(app);
    document.getElementById('l-appr').onclick = function () { S.update('licenses', id, { status: 'ACTIVE' }); var l = S.find('licenses', id); S.update('customers', l.customerId, { licenseStatus: 'ACTIVE' }); S.toast('资质审核通过'); nav('licenses'); };
    document.getElementById('l-rej').onclick = function () { S.update('licenses', id, { status: 'REJECTED' }); S.toast('已驳回'); nav('licenses'); };
  };

  /* ================= 药品与活动 ================= */
  function pProducts() {
    var all = S.get('products');
    var current = state.productCategory || '全部';
    var products = all.filter(function (p) { return current === '全部' || p.cat === current; });
    var cats = productCategories(all);
    return head('药品管理', '图片、名称、规格、产地、价格 · 上架后同步县区经理端', '<button class="btn" id="import">批量导入</button><button class="btn primary" data-nav="products.edit?mode=new">+ 新增药品</button>') +
      '<div class="filters">' + cats.map(function (c) {
        return '<button class="btn sm ' + (current === c ? 'primary' : '') + '" data-product-cat="' + esc(c) + '">' + esc(c) + '</button>';
      }).join('') + '<span class="small muted" style="align-self:center;margin-left:auto">' + (current === '全部' ? '全部药品' : esc(current)) + ' · 共 ' + products.length + ' 种</span></div>' +
      '<div class="panel"><div class="table-wrap"><table class="tbl"><thead><tr><th>药品</th><th>编码</th><th>规格/产地</th><th>零售价</th><th>参考价</th><th>库存</th><th>状态</th></tr></thead><tbody id="product-table-body">' +
      (products.length ? products.map(function (p) { return '<tr data-product-row data-product-category="' + esc(p.cat) + '" data-nav="products.detail?id=' + p.id + '"><td><div class="row" style="gap:9px"><div class="thumb">' + S.svgBox(p.img) + '</div><div><b>' + esc(p.name) + '</b><div class="small muted">' + esc(p.cat) + '</div></div></div></td><td>' + esc(p.code) + '</td><td>' + esc(p.spec) + '<div class="small muted">' + esc(p.origin) + '</div></td><td class="money">' + S.money(p.price) + '</td><td>' + S.money(p.memberPrice) + '</td><td>' + p.stock + '</td><td>' + S.statusBadge(p.status) + '</td></tr>'; }).join('') : '<tr><td colspan="7"><div class="empty"><div class="ico">💊</div>该分类暂无药品</div></td></tr>') +
      '</tbody></table></div></div>';
  }
  pProducts.after = function () {
    var b = document.getElementById('import'); if (!b) return;
    b.onclick = function () {
      U.modal({
        title: '批量导入药品',
        className: 'modal-wide',
        body: '<div class="product-import-guide"><div class="product-import-step"><span>1</span><div><b>下载标准模板</b><p>下载 Excel 模板，按列填写药品资料。</p></div><button type="button" class="btn primary" id="product-template-download">下载 Excel 模板</button></div>' +
          '<div class="product-import-step"><span>2</span><div><b>选择填写后的 Excel</b><p>支持 .xlsx 和 .csv；单次最多 500 种药品。</p></div><label class="btn" style="cursor:pointer">选择 Excel 文件<input id="product-excel-file" type="file" accept=".xlsx,.csv" hidden></label></div>' +
          '<div class="small muted">药品图片不写入表格，导入完成后可在药品详情中单独上传。</div></div>' +
          '<div id="product-import-preview" class="product-import-preview"><div class="empty"><div class="ico">📄</div><div>选择 Excel 后将在这里预览和校验</div></div></div>',
        foot: '<button class="btn" data-close>取消</button><button class="btn primary" id="product-import-submit" disabled>开始导入</button>',
        onOpen: function (mask) {
          var input = mask.querySelector('#product-excel-file');
          var preview = mask.querySelector('#product-import-preview');
          var submit = mask.querySelector('#product-import-submit');
          var template = mask.querySelector('#product-template-download');
          var importRows = [];
          template.onclick = function () {
            template.disabled = true;
            template.textContent = '正在生成…';
            Promise.resolve(U.exportExcelWorkbook('药品批量导入模板-' + S.today(), U.productImportTemplateSheets()))
              .then(function (result) {
                template.disabled = false; template.textContent = '下载 Excel 模板';
                if (result && result.saved) S.toast('Excel 模板已生成');
              }).catch(function (error) {
                template.disabled = false; template.textContent = '下载 Excel 模板';
                S.toast(error.message || '模板生成失败', 'err');
              });
          };
          input.onchange = async function () {
            var file = input.files && input.files[0];
            if (!file) return;
            submit.disabled = true; importRows = [];
            preview.innerHTML = '<div class="empty"><div class="ico">⏳</div><div>正在解析 Excel…</div></div>';
            try {
              var matrix = await U.readSpreadsheetRows(file);
              if (matrix.length < 2) throw new Error('Excel 中没有药品数据');
              var headers = matrix[0].map(function (value) { return String(value || '').trim(); });
              var requiredHeaders = ['药品名称','药品编码','规格','产地','分类'];
              var missingHeaders = requiredHeaders.filter(function (header) { return headers.indexOf(header) < 0; });
              if (missingHeaders.length) throw new Error('模板缺少列：' + missingHeaders.join('、'));
              var columns = {
                name: '药品名称', code: '药品编码', spec: '规格', origin: '产地', maker: '厂家',
                price: '零售价', memberPrice: '参考价', stock: '库存', cat: '分类', status: '状态',
                drugType: '药品类别'
              };
              var index = {};
              Object.keys(columns).forEach(function (key) { index[key] = headers.indexOf(columns[key]); });
              var errors = [];
              matrix.slice(1).forEach(function (row, offset) {
                var line = offset + 2;
                if (!row || !row.some(function (value) { return String(value == null ? '' : value).trim(); })) return;
                function val(key) { return index[key] >= 0 ? String(row[index[key]] == null ? '' : row[index[key]]).trim() : ''; }
                var rawCat = val('cat');
                var cat = S.normalizeProductCategory(rawCat);
                if (!rawCat) errors.push('第 ' + line + ' 行未填写分类');
                if (!val('name')) errors.push('第 ' + line + ' 行未填写药品名称');
                if (!val('code')) errors.push('第 ' + line + ' 行未填写药品编码');
                if (!val('spec')) errors.push('第 ' + line + ' 行未填写规格');
                if (!val('origin')) errors.push('第 ' + line + ' 行未填写产地');
                if (!(Number(val('price')) > 0)) errors.push('第 ' + line + ' 行零售价无效');
                if (Number(val('stock') || 0) < 0) errors.push('第 ' + line + ' 行库存无效');
                importRows.push({
                  name: val('name'), code: val('code'), spec: val('spec'), origin: val('origin'), maker: val('maker'),
                  price: Number(val('price')) || 0,
                  memberPrice: Number(val('memberPrice')) || Number(val('price')) || 0,
                  stock: Math.max(0, parseInt(val('stock') || '0', 10) || 0),
                  cat: cat,
                  status: /已下架|OFFLINE|下架/i.test(val('status')) ? 'OFFLINE' : 'ACTIVE',
                  rx: /处方药/.test(val('drugType')) && !/非处方药/.test(val('drugType')),
                  warehouse: '承德中心仓', shipper: '顺丰医药', delivery: '常温', img: ''
                });
              });
              var duplicateCodes = {};
              importRows.forEach(function (row, i) {
                if (duplicateCodes[row.code] != null) errors.push('第 ' + (duplicateCodes[row.code] + 2) + ' 行与第 ' + (i + 2) + ' 行药品编码重复');
                else duplicateCodes[row.code] = i;
              });
              if (!importRows.length) errors.push('Excel 中没有可导入的药品');
              if (errors.length) {
                preview.innerHTML = '<div class="product-import-errors"><b>发现 ' + errors.length + ' 个问题</b><ul>' + errors.slice(0, 12).map(function (error) { return '<li>' + S.esc(error) + '</li>'; }).join('') + '</ul>' + (errors.length > 12 ? '<div class="small muted">还有 ' + (errors.length - 12) + ' 个问题未显示</div>' : '') + '</div>';
                submit.disabled = true;
                return;
              }
              preview.innerHTML = '<div class="row between mb2"><b>已识别 ' + importRows.length + ' 种药品</b><span class="badge ok">校验通过</span></div><div class="table-wrap"><table class="tbl"><thead><tr><th>药品名称</th><th>编码</th><th>规格</th><th>分类</th><th>零售价</th><th>库存</th></tr></thead><tbody>' +
                importRows.slice(0, 8).map(function (row) { return '<tr><td>' + S.esc(row.name) + '</td><td>' + S.esc(row.code) + '</td><td>' + S.esc(row.spec) + '</td><td>' + S.esc(row.cat) + '</td><td>' + S.money(row.price) + '</td><td>' + row.stock + '</td></tr>'; }).join('') +
                '</tbody></table></div>' + (importRows.length > 8 ? '<div class="small muted mt2">仅预览前 8 行，实际将导入 ' + importRows.length + ' 种药品</div>' : '');
              submit.disabled = false;
            } catch (error) {
              preview.innerHTML = '<div class="product-import-errors"><b>Excel 读取失败</b><div class="mt2">' + S.esc(error.message || error) + '</div></div>';
            }
          };
          submit.onclick = function () {
            if (!importRows.length) return;
            submit.disabled = true; submit.textContent = '正在导入…';
            if (location.protocol !== 'file:' && window.__ACTIONS__ && window.__ACTIONS__.importProducts) {
              window.__ACTIONS__.importProducts(importRows).then(function (result) {
                window.__STORE_SILENT__ = true;
                (result.products || []).forEach(function (product) { S.insert('products', product); });
                window.__STORE_SILENT__ = false;
                U.closeModal();
                render();
                S.toast('已导入 ' + result.count + ' 种药品并同步到业务员端');
              }).catch(function (error) {
                submit.disabled = false; submit.textContent = '开始导入';
                S.toast(error.message || '导入失败', 'err');
              });
              return;
            }
            importRows.forEach(function (row) { S.insert('products', Object.assign({ createdAt: S.today() }, row)); });
            U.closeModal(); render();
            S.toast('已导入 ' + importRows.length + ' 种药品');
          };
        }
      });
    };
  };
  function pProductDetail() {
    var p = S.find('products', state.params.id); if (!p) return '<div class="empty">药品不存在</div>';
    return head('药品详情', p.code, backBtn() + '<button class="btn primary" data-nav="products.edit?id=' + p.id + '">编辑</button>') + U.detail([
      { label: '药品名称', value: p.name }, { label: '编码', value: p.code }, { label: '规格', value: p.spec },
      { label: '产地', value: p.origin }, { label: '厂家', value: p.maker }, { label: '分类', value: p.cat },
      { label: '零售价', value: S.money(p.price) }, { label: '参考价', value: S.money(p.memberPrice) },
      { label: '可用库存', value: p.stock + ' 件' }, { label: '药品类别', value: p.rx ? '处方药' : '非处方药' },
      { label: '状态', value: p.status, raw: true, render: S.statusBadge(p.status) }
    ]) + '<div class="panel mt4"><div class="panel-body"><h3 style="font-size:13px;margin-bottom:12px">图片预览</h3><div style="width:120px;height:140px;border-radius:12px;background:linear-gradient(145deg,#EAF4F1,#D8EBE6);display:grid;place-items:center">' + S.svgBox(p.img).replace('width="30" height="36"', 'width="70" height="84"') + '</div></div></div>';
  }
  function imageUploader(current, onApply, options) {
    options = options || {};
    var fallback = options.fallback || 'A';
    var preview = options.preview || function (value) { return S.svgBox(value || fallback); };
    var title = options.title || '上传图片';
    var fieldLabel = options.fieldLabel || '图片';
    var description = options.description || '可直接调用手机后置摄像头拍照，也可从本地选择图片。';
    var successMessage = options.successMessage || '图片已应用，保存后同步';
    var chosen = '';
    function compress(file, callback, onError) {
      var reader = new FileReader();
      reader.onerror = onError;
      reader.onload = function () {
        var image = new Image();
        image.onerror = onError;
        image.onload = function () {
          var scale = Math.min(1, 1000 / Math.max(image.width, image.height));
          var canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(image.width * scale));
          canvas.height = Math.max(1, Math.round(image.height * scale));
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
          var quality = 0.78;
          var data = canvas.toDataURL('image/jpeg', quality);
          while (data.length > 360000 && quality > 0.42) {
            quality -= 0.08;
            data = canvas.toDataURL('image/jpeg', quality);
          }
          callback(data, Math.round(data.length * 0.75 / 1024), canvas.width, canvas.height);
        };
        image.src = reader.result;
      };
      reader.readAsDataURL(file);
    }
    U.modal({
      title: title,
      className: 'modal-wide',
      body: '<div class="product-upload-grid"><div><div class="product-upload-preview" id="product-upload-preview">' + preview(current || fallback) + '</div><div class="small muted center mt2">图片预览</div></div>' +
        '<div><div class="field"><label>' + esc(fieldLabel) + '</label><div class="camera-upload-actions"><label class="btn primary">📷 手机拍照<input id="product-image-camera" type="file" accept="image/*" capture="environment" hidden></label><label class="btn">从相册选择<input id="product-image-file" type="file" accept="image/*" hidden></label></div></div>' +
        '<div class="poster-tip">' + esc(description) + '</div>' +
        '<div class="small muted mt3" id="product-image-status">选择图片后自动压缩并预览</div></div></div>',
      foot: '<button class="btn" data-close>取消</button><button class="btn primary" data-ok>使用此图片</button>',
      onOpen: function (mask) {
        var camera = mask.querySelector('#product-image-camera');
        var input = mask.querySelector('#product-image-file');
        function handleFile(selected) {
          var file = selected.files && selected.files[0];
          if (!file) return;
          if (!/^image\//.test(file.type || '')) { S.toast('请选择图片文件', 'err'); return; }
          mask.querySelector('#product-image-status').textContent = '正在压缩图片…';
          compress(file, function (data, kb, width, height) {
            chosen = data;
            mask.querySelector('#product-upload-preview').innerHTML = preview(data);
            mask.querySelector('#product-image-status').textContent = '已压缩：' + width + '×' + height + '，约 ' + kb + ' KB';
          }, function () {
            mask.querySelector('#product-image-status').textContent = '图片读取失败，请更换图片';
            S.toast('图片读取失败', 'err');
          });
        }
        camera.onchange = function () { handleFile(camera); };
        input.onchange = function () { handleFile(input); };
      },
      onOk: function () {
        if (!chosen) { S.toast('请先选择并压缩图片', 'err'); return false; }
        onApply(chosen);
        S.toast(successMessage);
        return true;
      }
    });
  }
  function productImageUploader(current, onApply) {
    imageUploader(current, onApply, {
      title: '上传药品图片', fieldLabel: '药品图片', fallback: 'A',
      description: '可直接调用手机后置摄像头拍照，也可从相册选择。图片自动压缩后用于药品列表、详情和购物车。',
      successMessage: '药品图片已应用，保存药品后同步'
    });
  }
  function giftImageUploader(current, onApply) {
    imageUploader(current, onApply, {
      title: '上传兑换商品图片', fieldLabel: '商品图片', fallback: '🎁',
      preview: function (value) { return U.giftImage({ img: value || '🎁', name: '兑换商品' }, 'gift-hero'); },
      description: '可调用手机摄像头拍照，也可从本地文件选择。图片自动压缩后显示在积分兑换广场和兑换详情中。',
      successMessage: '商品图片已应用，保存商品后同步'
    });
  }
  var OCR_SCRIPT_PROMISE = null;
  var OCR_WORKER_PROMISE = null;
  var OCR_PROGRESS_HANDLER = null;
  function loadOcrEngine() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (OCR_SCRIPT_PROMISE) return OCR_SCRIPT_PROMISE;
    OCR_SCRIPT_PROMISE = new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = '/vendor/tesseract/tesseract.min.js';
      script.onload = function () { window.Tesseract ? resolve(window.Tesseract) : reject(new Error('图片识别引擎加载失败')); };
      script.onerror = function () { reject(new Error('图片识别引擎文件加载失败，请检查网络后重试')); };
      document.head.appendChild(script);
    });
    return OCR_SCRIPT_PROMISE;
  }
  async function getOcrWorker() {
    if (!OCR_WORKER_PROMISE) {
      OCR_WORKER_PROMISE = (async function () {
        var Tesseract = await loadOcrEngine();
        return Tesseract.createWorker('chi_sim', 1, {
          workerPath: '/vendor/tesseract/worker.min.js',
          corePath: '/vendor/tesseract/tesseract-core-lstm.wasm.js',
          langPath: '/vendor/tesseract/lang',
          gzip: true,
          logger: function (message) {
            if (OCR_PROGRESS_HANDLER) OCR_PROGRESS_HANDLER(message);
          }
        });
      })();
      OCR_WORKER_PROMISE.catch(function () { OCR_WORKER_PROMISE = null; });
    }
    return OCR_WORKER_PROMISE;
  }
  async function prepareOcrImage(file) {
    var bitmap = await createImageBitmap(file);
    var scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close && bitmap.close();
    return new Promise(function (resolve) {
      canvas.toBlob(function (blob) { resolve(blob || file); }, 'image/jpeg', 0.9);
    });
  }
  async function detectProductBarcode(file) {
    if (!('BarcodeDetector' in window)) return '';
    try {
      var detector = new BarcodeDetector({ formats: ['ean_13','ean_8','upc_a','upc_e','code_128','qr_code','data_matrix'] });
      var bitmap = await createImageBitmap(file);
      var codes = await detector.detect(bitmap);
      bitmap.close && bitmap.close();
      return codes && codes.length ? String(codes[0].rawValue || '') : '';
    } catch (e) { return ''; }
  }
  function scannedValue(lines, labels) {
    var expression = new RegExp('^(?:' + labels.join('|') + ')(?:名称|编号)?\\s*[:：]?\\s*(.*)', 'i');
    for (var i = 0; i < lines.length; i++) {
      var match = lines[i].match(expression);
      if (match) {
        var value = String(match[1] || '').trim();
        if (value) return value.replace(/^[：:\s]+/, '');
        if (lines[i + 1]) return String(lines[i + 1]).replace(/^[：:\s]+/, '').trim();
      }
    }
    return '';
  }
  function parseMedicineBoxText(text) {
    var lines = String(text || '').split(/\r?\n/).map(function (line) {
      return line
        .replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, function (all, ch) { return ch; })
        .replace(/\s+/g, ' ')
        .trim();
    }).filter(Boolean);
    var joined = lines.join('\n');
    var name = scannedValue(lines, ['药品名称','商品名称','产品名称','品名']);
    var spec = scannedValue(lines, ['规格','药品规格']);
    var origin = scannedValue(lines, ['产地','生产地','产地/生产地']);
    var maker = scannedValue(lines, ['生产企业名称','生产企业','生产厂家','厂家']);
    if (!spec) {
      var specMatch = joined.match(/(\d+(?:\.\d+)?\s*(?:mg|g|ml|毫升|克|毫克|μg|ug|IU))[^\n]{0,30}(?:×|\*|x|X)\s*\d+[^\n]{0,12}/i);
      if (specMatch) spec = specMatch[0];
    }
    if (!origin) {
      var originMatch = joined.match(/(河北|山东|江苏|浙江|广东|河南|四川|辽宁|吉林|黑龙江|安徽|湖北|湖南|江西|福建|山西|陕西|云南|贵州|广西|海南|甘肃|青海|宁夏|新疆|西藏|内蒙古|北京|天津|上海|重庆)(?:省|市|自治区)?(?:[\s·]+[^\s\n]{1,12}市)?/);
      if (originMatch) origin = originMatch[0];
    }
    if (!maker) {
      maker = lines.filter(function (line) {
        return line.length <= 70 && /(?:有限公司|股份有限公司|药业|制药|生物科技|医药集团)/.test(line) &&
          !/(?:地址|电话|网址|邮编)/.test(line);
      })[0] || '';
    }
    if (!name) {
      var candidates = lines.filter(function (line) {
        return line.length >= 3 && line.length <= 45 &&
          /(胶囊|片剂|片|颗粒|口服液|丸|软膏|乳膏|糖浆|滴眼液|注射液|喷雾剂|散剂|栓|贴膏)/.test(line) &&
          !/(规格|说明|成分|厂家|生产企业|批准文号|地址|电话|有效期|生产日期)/.test(line);
      });
      name = candidates.sort(function (a, b) { return a.length - b.length; })[0] || '';
      name = name.replace(/^(?:OTC|RX|甲类|乙类)\s*/i, '').trim();
    }
    return {
      name: name || '', spec: spec || '', origin: origin || '', maker: maker || '',
      rawText: lines.join('\n').slice(0, 3000)
    };
  }
  function fillScannedProductFields(data, barcode) {
    function set(name, value) {
      if (!value) return false;
      var field = document.querySelector('#prod-form [name="' + name + '"]');
      if (!field) return false;
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    var filled = [];
    if (set('name', data.name)) filled.push('产品名称');
    if (set('spec', data.spec)) filled.push('规格');
    if (set('origin', data.origin)) filled.push('产地');
    if (set('maker', data.maker)) filled.push('厂家');
    if (barcode && set('code', barcode)) filled.push('药品编码');
    return filled;
  }
  async function scanProductBox(file, statusElement, resultElement) {
    if (!/^image\//.test(file.type || '')) throw new Error('请拍照或选择药品盒图片');
    statusElement.style.display = 'block';
    statusElement.textContent = '正在读取药品盒，首次识别需加载中文模型（约 20MB）…';
    var worker = await getOcrWorker();
    OCR_PROGRESS_HANDLER = function (message) {
      if (!message) return;
      if (message.status === 'recognizing text') statusElement.textContent = '正在识别药品文字 ' + Math.round(Number(message.progress || 0) * 100) + '%…';
      else if (/loading|initializing|loading language/i.test(message.status || '')) statusElement.textContent = '正在加载本地识别引擎…';
    };
    var prepared = await prepareOcrImage(file);
    var barcodePromise = detectProductBarcode(file);
    var result = await worker.recognize(prepared);
    var barcode = await barcodePromise;
    OCR_PROGRESS_HANDLER = null;
    statusElement.textContent = '识别完成，请核对自动填写的内容';
    var data = parseMedicineBoxText(result.data && result.data.text);
    var filled = fillScannedProductFields(data, barcode);
    resultElement.style.display = 'block';
    resultElement.innerHTML = '<div class="row between wrap"><b>' + (filled.length ? '已自动填写：' + filled.join('、') : '未识别到可用字段') + '</b>' +
      (barcode ? '<span class="badge info">条码 ' + S.esc(barcode) + '</span>' : '') + '</div>' +
      '<div class="small muted mt2">请核对识别结果，未识别或错误的字段可直接修改。</div>' +
      (data.rawText ? '<details class="mt2"><summary>查看识别文字</summary><pre>' + S.esc(data.rawText) + '</pre></details>' : '');
    if (!filled.length) S.toast('未识别到药品字段，请调整角度后重拍或手动填写', 'err');
    else S.toast('药品盒识别完成，已填写 ' + filled.length + ' 个字段');
    return { data: data, barcode: barcode, filled: filled };
  }
  function pProductEdit() {
    var isNew = state.params.mode === 'new';
    var p = isNew ? {} : S.find('products', state.params.id);
    if (!p) return '<div class="empty">药品不存在</div>';
    var warehouses = S.get('warehouses').filter(function (item) { return item.status === 'ACTIVE'; });
    var shippers = S.get('shippers').filter(function (item) { return item.status === 'ACTIVE'; });
    function logisticsOptions(items, current) {
      var names = items.map(function (item) { return item.name; });
      if (current && names.indexOf(current) < 0) names.unshift(current + '（已停用）');
      return names.map(function (name) { return { v:name.replace(/（已停用）$/, ''), t:name }; });
    }
    var selectedWarehouse = p.warehouse || (warehouses[0] && warehouses[0].name) || '';
    var selectedShipperRecord = shippers.filter(function (item) { return item.name === p.shipper; })[0];
    var selectedShipper = p.shipper || (shippers[0] && shippers[0].name) || '';
    var selectedDelivery = p.delivery || (selectedShipperRecord && selectedShipperRecord.serviceType) || '常温';
    return head(isNew ? '新增药品' : '编辑药品', '完善药品资料、图片和销售状态，保存后同步县区经理端', backBtn()) +
      '<div class="activity-editor-grid"><div>' + U.form([
      { k: 'name', t: '产品名称', required: true, def: p.name },
      { k: 'code', t: '药品编码', required: true, def: p.code || 'YP' + Date.now().toString().slice(-6) },
      { k: 'spec', t: '规格', required: true, def: p.spec, ph: '如 0.35g×24粒/盒' },
      { k: 'origin', t: '产地', required: true, def: p.origin },
      { k: 'maker', t: '厂家', def: p.maker },
      { k: 'cat', t: '分类', type: 'select', options: PRODUCT_CATEGORY_ORDER, def: S.normalizeProductCategory(p.cat) },
      { k: 'drugType', t: '药品类别', type: 'select', options: ['处方药','非处方药'], def: p.rx ? '处方药' : '非处方药' },
      { k: 'price', t: '零售价（元）', type: 'number', required: true, def: p.price },
      { k: 'memberPrice', t: '参考价（元）', type: 'number', def: p.memberPrice, hint: '供门店选品时参考' },
      { k: 'stock', t: '库存数量', type: 'number', required: true, def: p.stock || 0 },
      { k: 'status', t: '销售状态', type: 'select', options: [
        { v: 'ACTIVE', t: '已上架' }, { v: 'OFFLINE', t: '已下架' }
      ], def: p.status || 'ACTIVE' },
      { k: 'warehouse', t: '仓储', type: 'select', required: true, options: logisticsOptions(warehouses, selectedWarehouse), def: selectedWarehouse, hint: '选项来自“仓储与发货方”中的启用仓储' },
      { k: 'shipper', t: '发货方', type: 'select', required: true, options: logisticsOptions(shippers, selectedShipper), def: selectedShipper, hint: '选项来自“仓储与发货方”中的启用发货方' },
      { k: 'delivery', t: '配送方式', def: selectedDelivery, hint: '选择发货方后自动带入其服务类型' },
      { k: 'img', type: 'hidden', def: p.img || '' }
    ], {}, { formId: 'prod-form', actions: backBtn() + '<button type="submit" class="btn primary">保存并同步前端</button>' }) +
      '</div><aside class="product-editor-side"><section class="panel product-scan-card"><div class="panel-head"><h3>手机扫描药品盒</h3><span class="badge info">本地识别</span></div>' +
      '<div class="panel-body"><div class="product-scan-icon">📷</div><div class="small muted center mt2">用手机拍摄药品盒正面，自动识别产品名称、规格、产地和厂家；条形码可用时会同时填入药品编码。</div>' +
      '<label class="btn primary block mt3" style="cursor:pointer">打开手机摄像头扫描<input id="product-box-camera" type="file" accept="image/*" capture="environment" hidden></label>' +
      '<div class="product-scan-status small muted" id="product-scan-status" style="display:none"></div><div class="product-scan-result" id="product-scan-result" style="display:none"></div>' +
      '<div class="poster-tip mt3">照片仅在本机浏览器内识别，不上传第三方云服务。首次使用需加载中文识别模型，后续会自动复用。</div></div></section>' +
      '<section class="panel product-photo-card"><div class="panel-head"><h3>药品图片</h3><button type="button" class="btn sm primary" id="product-image-upload">拍照或上传</button></div>' +
      '<div class="panel-body"><div class="product-upload-preview" id="product-image-preview">' + S.svgBox(p.img || 'A') + '</div>' +
      '<div class="poster-tip">支持手机后置摄像头拍照或从相册选择，图片自动压缩并同步到业务员端。</div></div></section></aside></div>';
  }
  ROUTES['products.edit'].after = function () {
    var f = document.getElementById('prod-form'); if (!f) return;
    var warehouseSelect = f.elements.warehouse;
    var shipperSelect = f.elements.shipper;
    var deliveryInput = f.elements.delivery;
    if (deliveryInput) deliveryInput.readOnly = true;
    function syncDelivery() {
      var shipper = S.get('shippers').filter(function (item) { return item.name === shipperSelect.value; })[0];
      if (shipper && deliveryInput) deliveryInput.value = shipper.serviceType || '常温';
    }
    if (shipperSelect) shipperSelect.onchange = syncDelivery;
    syncDelivery();
    var upload = document.getElementById('product-image-upload');
    if (upload) upload.onclick = function () {
      productImageUploader(document.querySelector('#prod-form [name="img"]').value, function (data) {
        document.querySelector('#prod-form [name="img"]').value = data;
        document.getElementById('product-image-preview').innerHTML = S.svgBox(data);
      });
    };
    var scanInput = document.getElementById('product-box-camera');
    if (scanInput) scanInput.onchange = function () {
      var file = scanInput.files && scanInput.files[0];
      if (!file) return;
      scanInput.disabled = true;
      scanProductBox(file, document.getElementById('product-scan-status'), document.getElementById('product-scan-result'))
        .catch(function (error) {
          document.getElementById('product-scan-status').style.display = 'block';
          document.getElementById('product-scan-status').textContent = error.message || '识别失败，请重试';
          S.toast(error.message || '药品盒识别失败', 'err');
        })
        .finally(function () { scanInput.disabled = false; scanInput.value = ''; });
    };
    f.onsubmit = function (e) {
      e.preventDefault(); var v = U.readForm(app, 'prod-form');
      ['price', 'memberPrice', 'stock'].forEach(function (k) { v[k] = +v[k] || 0; });
      if (!v.warehouse || !v.shipper) {
        S.toast('请先在“仓储与发货方”中新增并启用仓储和发货方', 'err');
        return;
      }
      v.rx = v.drugType === '处方药';
      delete v.drugType;
      var saved;
      if (state.params.mode === 'new') saved = S.insert('products', v);
      else { saved = S.update('products', state.params.id, v); }
      S.toast('已保存并同步到县区经理端'); nav('products.detail?id=' + saved.id);
    };
    bindShell();
  };
  function logisticsForm(kind, item) {
    var isWarehouse = kind === 'warehouses';
    var record = item || {};
    var fields = isWarehouse ? [
      { k: 'name', t: '仓储名称', required: true, def: record.name, ph: '如 承德中心仓' },
      { k: 'address', t: '仓储地址', def: record.address, ph: '请填写完整地址' },
      { k: 'manager', t: '负责人', def: record.manager },
      { k: 'phone', t: '联系电话', def: record.phone },
      { k: 'status', t: '使用状态', type: 'select', def: record.status || 'ACTIVE', options: [
        { v: 'ACTIVE', t: '启用' }, { v: 'DISABLED', t: '停用' }
      ] }
    ] : [
      { k: 'name', t: '发货方名称', required: true, def: record.name, ph: '如 顺丰医药' },
      { k: 'serviceType', t: '服务类型', def: record.serviceType, ph: '如 冷链/常温' },
      { k: 'contact', t: '联系人', def: record.contact },
      { k: 'phone', t: '联系电话', def: record.phone },
      { k: 'status', t: '使用状态', type: 'select', def: record.status || 'ACTIVE', options: [
        { v: 'ACTIVE', t: '启用' }, { v: 'DISABLED', t: '停用' }
      ] }
    ];
    var formId = isWarehouse ? 'warehouse-form' : 'shipper-form';
    U.modal({
      title: (item ? '编辑' : '新增') + (isWarehouse ? '仓储' : '发货方'),
      className: 'modal-wide',
      body: U.form(fields, {}, { formId: formId, actions: '' }),
      foot: '<button class="btn" data-close>取消</button><button class="btn primary" data-ok>保存</button>',
      onOk: function (mask) {
        var value = U.readForm(mask, formId);
        value.name = String(value.name || '').trim();
        if (!value.name) { S.toast('名称不能为空', 'err'); return false; }
        if (item) S.update(kind, item.id, value);
        else S.insert(kind, value);
        S.toast((isWarehouse ? '仓储' : '发货方') + '已保存，药品下拉选项已同步');
        render();
        return true;
      }
    });
  }
  function logisticsTable(kind, title, subtitle) {
    var items = S.get(kind);
    var isWarehouse = kind === 'warehouses';
    return '<section class="panel logistics-panel"><div class="panel-head"><div><h3>' + esc(title) + '</h3>' +
      '<div class="small muted mt1">' + esc(subtitle) + '</div></div>' +
      '<button class="btn sm primary" data-add-logistics="' + kind + '">+ 新增' + (isWarehouse ? '仓储' : '发货方') + '</button></div>' +
      '<div class="table-wrap"><table class="tbl logistics-table"><thead><tr><th>名称</th><th>' +
      (isWarehouse ? '地址' : '服务类型') + '</th><th>' +
      (isWarehouse ? '负责人' : '联系人') + '</th><th>电话</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
      (items.length ? items.map(function (item) {
        var active = item.status === 'ACTIVE';
        return '<tr><td><b>' + esc(item.name) + '</b></td><td>' +
          esc(isWarehouse ? item.address : item.serviceType) + '</td><td>' +
          esc(isWarehouse ? item.manager : item.contact) + '</td><td>' + esc(item.phone || '—') + '</td><td>' +
          S.statusBadge(item.status) + '</td><td><div class="row" style="gap:6px">' +
          '<button class="btn xs" data-edit-logistics="' + kind + '" data-id="' + esc(item.id) + '">编辑</button>' +
          '<button class="btn xs" data-toggle-logistics="' + kind + '" data-id="' + esc(item.id) + '">' +
          (active ? '停用' : '启用') + '</button>' +
          '<button class="btn xs danger" data-delete-logistics="' + kind + '" data-id="' + esc(item.id) + '">删除</button></div></td></tr>';
      }).join('') : '<tr><td colspan="6"><div class="empty">暂无' + esc(title) + '，请点击右上角新增</div></td></tr>') +
      '</tbody></table></div></section>';
  }
  function pLogistics() {
    var warehouses = S.get('warehouses');
    var shippers = S.get('shippers');
    var activeWarehouses = warehouses.filter(function (w) { return w.status === 'ACTIVE'; }).length;
    var activeShippers = shippers.filter(function (ship) { return ship.status === 'ACTIVE'; }).length;
    return head('仓储与发货方', '统一维护药品仓储和承运方，修改后立即同步到药品编辑下拉选项',
      '<button class="btn" data-add-logistics="warehouses">+ 新增仓储</button><button class="btn primary" data-add-logistics="shippers">+ 新增发货方</button>') +
      '<div class="logistics-kpis mb4"><div class="logistics-kpi"><span>启用仓储</span><b>' + activeWarehouses + '</b><small>共 ' + warehouses.length + ' 个</small></div>' +
      '<div class="logistics-kpi"><span>启用发货方</span><b>' + activeShippers + '</b><small>共 ' + shippers.length + ' 个</small></div>' +
      '<div class="logistics-kpi"><span>已配置药品</span><b>' + S.get('products').filter(function (p) { return p.warehouse && p.shipper; }).length + '</b><small>仓储与发货方均已指定</small></div></div>' +
      '<div class="logistics-grid">' + logisticsTable('warehouses', '仓储管理', '停用的仓储不会出现在新增药品选项中') +
      logisticsTable('shippers', '发货方管理', '停用的发货方不会出现在新增药品选项中') + '</div>';
  }
  pLogistics.after = function () {
    app.querySelectorAll('[data-add-logistics]').forEach(function (button) {
      button.onclick = function () { logisticsForm(button.getAttribute('data-add-logistics')); };
    });
    app.querySelectorAll('[data-edit-logistics]').forEach(function (button) {
      button.onclick = function () {
        var kind = button.getAttribute('data-edit-logistics');
        logisticsForm(kind, S.find(kind, button.getAttribute('data-id')));
      };
    });
    app.querySelectorAll('[data-toggle-logistics]').forEach(function (button) {
      button.onclick = function () {
        var kind = button.getAttribute('data-toggle-logistics');
        var item = S.find(kind, button.getAttribute('data-id'));
        if (!item) return;
        var wasActive = item.status === 'ACTIVE';
        S.update(kind, item.id, { status: item.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' });
        S.toast(wasActive ? '已停用' : '已启用');
        render();
      };
    });
    app.querySelectorAll('[data-delete-logistics]').forEach(function (button) {
      button.onclick = function () {
        var kind = button.getAttribute('data-delete-logistics');
        var item = S.find(kind, button.getAttribute('data-id'));
        if (!item) return;
        var label = kind === 'warehouses' ? '仓储' : '发货方';
        U.confirm('删除' + label, '确定删除“' + item.name + '”吗？删除后不会出现在新增药品选项中，已有历史订单不受影响。', function () {
          S.remove(kind, item.id);
          S.toast(label + '已删除');
          render();
        }, true);
      };
    });
  };
  function promotionGenerator(itemId) {
    var items = S.get('promotions');
    if (!items.length) { S.toast('请先新建活动', 'err'); return; }
    U.openPosterGenerator({
      title: '活动图片生成器',
      items: items,
      itemId: itemId,
      onApply: function (result, item) {
        if (!item || !item.id) return;
        S.update('promotions', item.id, { image: result.image, imageTemplate: result.imageTemplate });
        render();
      }
    });
  }
  function promotionAdminCard(m) {
    return '<article class="activity-admin-card" data-nav="promotions.detail?id=' + m.id + '">' +
      '<div class="activity-admin-cover"><img src="' + esc(U.promotionImage(m)) + '" alt="' + esc(m.title) + '活动图片">' +
      '<div class="activity-overlay"><span class="tag g">' + esc(m.status === 'ACTIVE' ? '已启用' : (m.status === 'DRAFT' ? '草稿' : '已停用')) + '</span></div></div>' +
      '<div class="activity-admin-body"><div class="activity-admin-title"><h3>' + esc(m.title) + '</h3>' + S.statusBadge(m.status) + '</div>' +
      '<div class="activity-admin-summary">' + esc(m.summary || m.rule) + '</div><div class="activity-admin-desc">' + esc(U.promotionDescription(m)) + '</div>' +
      '<div class="activity-admin-meta"><span class="tag">' + esc(m.rule) + '</span><span class="tag">' + m.productIds.length + ' 种药品</span><span class="tag">' + esc(m.start || '待定') + ' 至 ' + esc(m.end || '待定') + '</span></div>' +
      '<div class="activity-admin-actions"><button class="btn sm">查看详情</button><button class="btn sm primary" data-poster-edit="' + m.id + '">生成活动图片</button></div></div></article>';
  }
  function pPromotions() {
    var items = S.get('promotions');
    var active = items.filter(function (m) { return m.status === 'ACTIVE'; }).length;
    var draft = items.filter(function (m) { return m.status === 'DRAFT'; }).length;
    return head('活动政策', '统一管理活动规则、详细说明和县区经理端主视觉', '<button class="btn" id="poster-generator">活动图片生成器</button><button class="btn primary" data-nav="promotions.edit?mode=new">+ 新建活动</button>') +
      '<div class="activity-kpis"><div class="activity-kpi"><span>活动总数</span><b>' + items.length + '</b></div><div class="activity-kpi"><span>已启用活动</span><b>' + active + '</b></div><div class="activity-kpi"><span>待完善草稿</span><b>' + draft + '</b></div></div>' +
      (items.length ? '<div class="activity-admin-grid">' + items.map(promotionAdminCard).join('') + '</div>' : '<div class="empty"><div class="ico">🎯</div>暂无活动政策</div>');
  }
  pPromotions.after = function () {
    var gen = document.getElementById('poster-generator');
    if (gen) gen.onclick = function () { promotionGenerator(S.get('promotions')[0] && S.get('promotions')[0].id); };
    app.querySelectorAll('[data-poster-edit]').forEach(function (b) {
      b.onclick = function (e) {
        e.preventDefault(); e.stopPropagation();
        promotionGenerator(b.getAttribute('data-poster-edit'));
      };
    });
  };
  function pPromotionDetail() {
    var m = S.find('promotions', state.params.id); if (!m) return '<div class="empty">活动不存在</div>';
    var products = m.productIds.map(function (id) { return S.find('products', id); }).filter(Boolean);
    return head('活动详情', m.id, backBtn() + '<button class="btn" id="detail-poster-generator">生成活动图片</button><button class="btn primary" data-nav="promotions.edit?id=' + m.id + '">编辑活动</button>') +
      '<div class="activity-detail-grid"><div><img class="activity-detail-poster" src="' + esc(U.promotionImage(m)) + '" alt="' + esc(m.title) + '活动图片">' +
      '<div class="panel mt4"><div class="panel-head"><h3>活动详细说明</h3>' + S.statusBadge(m.status) + '</div><div class="panel-body"><div class="activity-admin-summary">' + esc(m.summary || m.rule) + '</div><div class="activity-copy mt3">' + esc(U.promotionDescription(m)) + '</div></div></div></div>' +
      '<div><div class="panel"><div class="panel-head"><h3>政策配置</h3></div><div class="panel-body">' + U.detail([
        { label: '活动名称', value: m.title }, { label: '规则类型', value: m.type }, { label: '核心政策', value: m.rule },
        { label: '优先级', value: m.priority }, { label: '开始时间', value: m.start || '待定' }, { label: '结束时间', value: m.end || '待定' },
        { label: '状态', value: m.status, raw: true, render: S.statusBadge(m.status) }, { label: '适用药品', value: products.length + ' 种' }
      ]) + '</div></div><div class="panel mt4"><div class="panel-head"><h3>适用药品</h3><span class="small muted">共 ' + products.length + ' 种</span></div><div class="panel-body activity-product-list">' +
      (products.length ? products.map(function (p) {
        return '<div class="activity-product" data-nav="products.detail?id=' + p.id + '"><div class="thumb">' + S.svgBox(p.img) + '</div><div class="grow"><b>' + esc(p.name) + '</b><div class="small muted">' + esc(p.spec) + ' · 库存 ' + p.stock + '</div></div><span class="small muted">›</span></div>';
      }).join('') : '<div class="empty">暂未配置适用药品</div>') + '</div></div></div></div>';
  }
  pPromotionDetail.after = function () {
    var b = document.getElementById('detail-poster-generator');
    if (b) b.onclick = function () { promotionGenerator(state.params.id); };
  };
  function pPromotionEdit() {
    var isNew = state.params.mode === 'new';
    var m = isNew ? {} : S.find('promotions', state.params.id);
    if (!m) return '<div class="empty">活动不存在</div>';
    return head(isNew ? '新建活动' : '编辑活动', '完善政策与活动说明，生成主视觉后同步到县区经理端', backBtn()) +
      '<div class="activity-editor-grid"><div>' + U.form([
      { k: 'title', t: '活动名称', required: true, full: true, def: m.title },
      { k: 'summary', t: '活动摘要', required: true, full: true, def: m.summary, ph: '一句话说明活动价值与适用场景' },
      { k: 'type', t: '规则类型', type: 'select', options: ['满减','折扣','会员价','买赠','宣讲','培训','物料'], def: m.type || '满减' },
      { k: 'rule', t: '规则参数', required: true, def: m.rule, ph: '如 满2000减120' },
      { k: 'priority', t: '优先级', type: 'number', def: m.priority || 1 },
      { k: 'start', t: '开始时间', type: 'date', def: m.start || S.today() },
      { k: 'end', t: '结束时间', type: 'date', def: m.end || S.today(30) },
      { k: 'status', t: '展示状态', type: 'select', options: [
        { v: 'ACTIVE', t: '立即启用（业务员端显示）' },
        { v: 'DRAFT', t: '保存草稿（业务员端不显示）' },
        { v: 'OFFLINE', t: '停用（业务员端不显示）' }
      ], def: m.status || 'ACTIVE', hint: '单个活动固定展示；多个活动自动连续滚动。' },
      { k: 'productIds', t: '适用药品（逗号分隔药品ID）', full: true, def: (m.productIds || []).join(','), hint: '如 P1001,P1003' },
      { k: 'description', t: '详细活动说明', type: 'textarea', required: true, full: true, def: m.description, ph: '请填写活动背景、执行要求、客户沟通重点和费用规则' },
      { k: 'image', type: 'hidden', def: m.image || '' },
      { k: 'imageTemplate', type: 'hidden', def: m.imageTemplate || 'emerald' }
    ], {}, { formId: 'prom-form', actions: backBtn() + '<button type="submit" class="btn primary" id="prom-save">保存并同步业务员端</button>' }) +
      '</div><aside class="panel activity-preview-card"><div class="panel-head"><h3>活动主视觉</h3><button type="button" class="btn sm" id="edit-poster-generator">生成图片</button></div>' +
      '<div class="panel-body"><img class="activity-image-preview" id="promo-image-preview" src="' + esc(U.promotionImage(m)) + '" alt="活动图片预览">' +
      '<div class="poster-tip">建议使用简洁主标题和一句政策摘要生成海报。保存时若尚未生成图片，系统会自动生成默认主视觉。</div></div></aside></div>';
  }
  ROUTES['promotions.edit'].after = function () {
    var f = document.getElementById('prom-form'); if (!f) return;
    var gen = document.getElementById('edit-poster-generator');
    if (gen) gen.onclick = function () {
      var v = U.readForm(app, 'prom-form');
      U.openPosterGenerator({
        title: '生成活动图片',
        source: {
          title: v.title, summary: v.summary, type: v.type, rule: v.rule, start: v.start, end: v.end,
          productIds: (v.productIds || '').split(',').filter(Boolean), imageTemplate: v.imageTemplate
        },
        onApply: function (result) {
          document.querySelector('#prom-form [name="image"]').value = result.image;
          document.querySelector('#prom-form [name="imageTemplate"]').value = result.imageTemplate;
          document.getElementById('promo-image-preview').src = result.image;
        }
      });
    };
    f.onsubmit = function (e) {
      e.preventDefault(); var v = U.readForm(app, 'prom-form');
      v.productIds = (v.productIds || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
      if (v.start && v.end && v.end < v.start) {
        S.toast('结束时间不能早于开始时间', 'err');
        return;
      }
      if (!v.image) {
        v.image = U.poster({
          title: v.title, summary: v.summary, type: v.type, rule: v.rule, start: v.start, end: v.end,
          productCount: v.productIds.length, theme: v.imageTemplate || 'emerald'
        });
      }
      if (!v.imageTemplate) v.imageTemplate = 'emerald';
      var isNew = state.params.mode === 'new';
      var before = isNew ? null : S.clone(m);
      var saved = isNew ? S.insert('promotions', v) : S.update('promotions', state.params.id, v);
      var saveButton = document.getElementById('prom-save');
      if (saveButton) {
        saveButton.disabled = true;
        saveButton.textContent = '正在同步业务员端…';
      }
      var pending = saved && saved.__persistPromise;
      Promise.resolve(pending).then(function () {
        S.toast(v.status === 'ACTIVE' ? '活动已发布并同步到业务员端' : '活动已保存，业务员端不显示当前状态');
        nav('promotions.detail?id=' + saved.id);
      }).catch(function () {
        // Server persistence failed. Remove the optimistic local change and keep the form open for retry.
        if (isNew) {
          S.data.promotions = S.get('promotions').filter(function (item) { return item.id !== saved.id; });
        } else {
          var current = S.find('promotions', state.params.id);
          if (current && before) Object.keys(before).forEach(function (key) { current[key] = before[key]; });
        }
        S.save();
        if (saveButton) {
          saveButton.disabled = false;
          saveButton.textContent = '保存并同步业务员端';
        }
      });
    };
    bindShell();
  };

  /* ================= 订货单 ================= */
  function pOrders() {
    return head('订货单记录', '业务员选择药店和参考价药品后直接提交；管理员可查看订货药店、药品明细和订货金额', '<button class="btn primary" id="orders-export">导出 Excel</button>') +
      '<div class="panel"><div class="table-wrap"><table class="tbl"><thead><tr><th>订单号</th><th>药店</th><th>县区经理</th><th>县区</th><th>品种</th><th>参考价合计</th><th>政策</th><th>订货金额</th><th>状态</th></tr></thead><tbody>' +
      S.get('orders').map(function (o) { return '<tr data-nav="orders.detail?id=' + o.id + '" class="' + orderWorkflowClass(o.status) + '"><td><b class="order-no">' + esc(o.orderNo) + '</b><div class="small muted">' + esc(o.createdAt) + '</div></td><td>' + esc(o.customerName) + '</td><td>' + esc(o.salesmanName || o.salesman) + '</td><td>' + esc(o.county) + '</td><td>' + o.items.length + '</td><td>' + S.money(o.totalAmount) + '</td><td><span class="tag">' + esc(o.promotion) + '</span></td><td class="money">' + S.money(o.payable) + '</td><td class="order-state">' + orderStateBadge(o.status) + '</td></tr>'; }).join('') +
      '</tbody></table></div></div>';
  }
  pOrders.after = function () {
    var button = document.getElementById('orders-export');
    if (!button) return;
    button.onclick = function () {
      button.disabled = true;
      button.textContent = '正在生成…';
      Promise.resolve(U.exportExcelWorkbook('采购订单明细-' + S.today(), U.orderExportSheets(S.get('orders'))))
        .then(function (result) {
          button.disabled = false;
          button.textContent = '导出 Excel';
          if (result && result.saved) S.toast(result.method === 'picker' ? 'Excel 已保存' : 'Excel 已开始下载');
        })
        .catch(function (error) {
          button.disabled = false;
          button.textContent = '导出 Excel';
          S.toast(error.message || '导出失败', 'err');
        });
    };
  };
  function pOrderDetail() {
    var o = S.find('orders', state.params.id); if (!o) return '<div class="empty">订单不存在</div>';
    var shippers = S.get('shippers').filter(function (item) { return item.status === 'ACTIVE'; });
    var actions = '';
    if (o.status === 'REGISTERED') {
      actions = '<div class="panel mt4"><div class="panel-body"><div class="row between wrap"><div><b>仓库配货</b><div class="small muted mt1">核对订货药品和数量后确认完成配货。</div></div><button class="btn primary" id="order-pick">确认仓库配货</button></div></div></div>';
    } else if (o.status === 'PICKED') {
      actions = '<div class="panel mt4"><div class="panel-head"><h3>物流发货</h3></div><div class="panel-body"><div class="form-grid">' +
        '<div class="field"><label>物流公司</label><select class="select" id="order-carrier">' +
        (shippers.length ? shippers.map(function (item) { return '<option value="' + esc(item.name) + '">' + esc(item.name) + '</option>'; }).join('') : '<option value="顺丰医药">顺丰医药</option>') +
        '</select></div><div class="field"><label>物流单号</label><input class="input" id="order-tracking" placeholder="请输入物流单号"></div></div>' +
        '<div class="form-actions"><button class="btn primary" id="order-ship">确认物流发货</button></div></div></div>';
    } else if (o.status === 'SHIPPED') {
      actions = '<div class="panel mt4"><div class="panel-body"><div class="row between"><div><b>已发货，等待业务员确认收货</b><div class="small muted mt1">' + esc(o.carrier || '') + ' · ' + esc(o.trackingNo || '') + '</div></div><span class="badge info">物流运输中</span></div></div></div>';
    } else if (o.status === 'RECEIVED') {
      actions = '<div class="panel mt4"><div class="panel-body"><div class="row between"><div><b>订单闭环已完成</b><div class="small muted mt1">客户已于 ' + esc(o.customerReceivedAt || '') + ' 确认收货。</div></div><span class="badge ok">已收货</span></div></div></div>';
    }
    return head('订货单详情', o.orderNo, backBtn()) + U.detail([
      { label: '县区经理', value: o.salesmanName || o.salesman }, { label: '所属县区', value: o.county },
      { label: '药店', value: o.customerName },
      { label: '登记方式', value: o.registrationSource || '客户订单记录' },
      { label: '订单状态', value: orderStateBadge(o.status), raw: true },
      { label: '配货时间', value: o.warehousePickedAt || '待配货' },
      { label: '物流公司', value: o.carrier || '待发货' },
      { label: '物流单号', value: o.trackingNo || '待发货' },
      { label: '发货时间', value: o.shippedAt || '待发货' },
      { label: '收货时间', value: o.customerReceivedAt || '待收货' },
      { label: '参考价合计', value: S.money(o.totalAmount) },
      { label: '享受政策', value: o.promotion }, { label: '订货金额', value: S.money(o.payable) }
    ]) + '<div class="panel mt4"><div class="panel-head"><h3>药品明细</h3></div><div class="table-wrap"><table class="tbl"><thead><tr><th>药品</th><th>规格</th><th>产地</th><th>单价</th><th>数量</th><th>小计</th></tr></thead><tbody>' +
      o.items.map(function (i) { return '<tr><td><div class="row" style="gap:8px"><div class="thumb">' + S.svgBox(i.img) + '</div>' + esc(i.name) + '</div></td><td>' + esc(i.spec) + '</td><td>' + esc(i.origin) + '</td><td>' + S.money(i.price) + '</td><td>' + i.qty + '</td><td class="money">' + S.money(i.subtotal) + '</td></tr>'; }).join('') +
      '</tbody></table></div></div>' +
      '<div class="panel mt4"><div class="panel-head"><h3>订单闭环</h3></div><div class="panel-body">' + U.timeline([
        { t: '业务员提交订货单', d: o.createdAt, done: true },
        { t: '仓库完成配货', d: o.warehousePickedAt || '待配货', done: !!o.warehousePickedAt },
        { t: '物流完成发货', d: o.shippedAt || '待发货', done: !!o.shippedAt },
        { t: '客户确认收货', d: o.customerReceivedAt || '待收货', done: !!o.customerReceivedAt }
      ]) + '</div></div>' + actions;
  }
  pOrderDetail.after = function () {
    var id = state.params.id;
    var pick = document.getElementById('order-pick');
    if (pick) pick.onclick = function () {
      pick.disabled = true; pick.textContent = '正在确认配货…';
      if (location.protocol !== 'file:' && window.__ACTIONS__) {
        window.__ACTIONS__.pickOrder(id).then(function () { location.reload(); })
          .catch(function (error) {
            pick.disabled = false; pick.textContent = '确认仓库配货';
            S.toast(error.message || '配货确认失败', 'err');
          });
      } else {
        S.update('orders', id, { status: 'PICKED', warehousePickedAt: S.today() });
        S.toast('仓库配货已完成'); render();
      }
    };
    var ship = document.getElementById('order-ship');
    if (ship) ship.onclick = function () {
      var carrier = document.getElementById('order-carrier').value.trim();
      var trackingNo = document.getElementById('order-tracking').value.trim();
      if (!carrier || !trackingNo) { S.toast('请填写物流公司和物流单号', 'err'); return; }
      ship.disabled = true; ship.textContent = '正在确认发货…';
      if (location.protocol !== 'file:' && window.__ACTIONS__) {
        window.__ACTIONS__.ship(id, carrier, trackingNo).then(function () { location.reload(); })
          .catch(function (error) {
            ship.disabled = false; ship.textContent = '确认物流发货';
            S.toast(error.message || '发货确认失败', 'err');
          });
      } else {
        S.update('orders', id, { status: 'SHIPPED', carrier: carrier, trackingNo: trackingNo, shippedAt: S.today() });
        S.toast('物流发货已完成'); render();
      }
    };
  };
  function taskStatusBadge(status) {
    if (status === '待执行') return '<span class="badge warn">待执行</span>';
    if (status === '待审核') return '<span class="badge info">待审核</span>';
    if (status === '已完成') return '<span class="badge ok">已完成</span>';
    return S.statusBadge(status);
  }
  function taskOwnerLabel(username) {
    var user = S.find('users', username);
    return user ? (user.name + ' · ' + (user.county || '')) : username;
  }
  function taskPhotoCards(task) {
    var photos = Array.isArray(task.photos) ? task.photos : [];
    if (!photos.length) return '<div class="empty"><div class="ico">📷</div><div>业务员尚未上传现场照片</div></div>';
    return '<div class="row wrap" style="gap:12px">' + photos.map(function (photo, index) {
      return '<div data-task-photo="' + esc(photo.url) + '" data-task-photo-name="' + esc(photo.fileName || ('现场照片-' + (index + 1))) +
        '" style="width:220px;max-width:100%;border:1px solid var(--line);border-radius:12px;overflow:hidden;background:var(--surface)">' +
        '<div data-photo-loading style="height:165px;display:grid;place-items:center;background:var(--surface-variant);font-size:11px;color:var(--muted)">正在加载现场照片…</div>' +
        '<a data-photo-link href="#" target="_blank" rel="noopener" style="display:none">' +
          '<img data-photo-image alt="现场照片' + (index + 1) + '" style="display:block;width:100%;height:165px;object-fit:cover">' +
        '</a>' +
        '<div data-photo-error style="display:none;min-height:165px;padding:16px;align-items:center;justify-content:center;flex-direction:column;gap:8px;text-align:center;color:var(--err);font-size:11px">' +
          '<div data-photo-error-text>照片加载失败</div><button type="button" class="btn sm" data-photo-retry>重新加载</button></div>' +
        '<div class="small" style="padding:8px 10px">现场照片 ' + (index + 1) + ' · <span data-photo-caption class="muted">加载中</span></div></div>';
    }).join('') + '</div>';
  }
  function bindTaskPhotoEvidence() {
    app.querySelectorAll('[data-task-photo]').forEach(function (container) {
      function load() {
        var source = container.getAttribute('data-task-photo');
        var loading = container.querySelector('[data-photo-loading]');
        var error = container.querySelector('[data-photo-error]');
        var errorText = container.querySelector('[data-photo-error-text]');
        var link = container.querySelector('[data-photo-link]');
        var image = container.querySelector('[data-photo-image]');
        var caption = container.querySelector('[data-photo-caption]');
        var retry = container.querySelector('[data-photo-retry]');
        function showError(message) {
          loading.style.display = 'none';
          link.style.display = 'none';
          error.style.display = 'flex';
          errorText.textContent = '照片加载失败：' + (message || '请重新加载');
          caption.textContent = '加载失败';
          retry.onclick = load;
        }
        loading.style.display = 'grid';
        error.style.display = 'none';
        link.style.display = 'none';
        caption.textContent = '加载中';
        fetch(source, { credentials: 'same-origin', cache: 'no-store' })
          .then(function (response) {
            if (!response.ok) throw new Error('HTTP ' + response.status);
            var type = response.headers.get('content-type') || '';
            if (type.indexOf('image/') !== 0) throw new Error('返回内容不是图片');
            return response.blob();
          })
          .then(function (blob) {
            var objectUrl = URL.createObjectURL(blob);
            image.onload = function () {
              loading.style.display = 'none';
              error.style.display = 'none';
              link.style.display = 'block';
              link.href = objectUrl;
              link.download = container.getAttribute('data-task-photo-name') || '现场照片.jpg';
              caption.textContent = '点击查看原图';
            };
            image.onerror = function () {
              URL.revokeObjectURL(objectUrl);
              showError('图片解码失败');
            };
            image.src = objectUrl;
          })
          .catch(function (failure) {
            showError(failure.message);
          });
      }
      load();
    });
  }
  function taskAssignCustomers(ownerName) {
    var owner = S.find('users', ownerName) || {};
    var allowed = Array.isArray(owner.authorizedAreas) ? owner.authorizedAreas : [];
    var customers = S.get('customers').filter(function (customer) {
      if (customer.status && customer.status !== 'ACTIVE') return false;
      if (!owner.county || customer.county === owner.county) return true;
      return allowed.indexOf(customer.county) >= 0;
    });
    return customers.length ? customers : S.get('customers').filter(function (customer) { return customer.status === 'ACTIVE'; });
  }
  function taskDateTimeValue(date) {
    var target = date || new Date();
    target.setSeconds(0, 0);
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return target.getFullYear() + '-' + pad(target.getMonth() + 1) + '-' + pad(target.getDate()) +
      'T' + pad(target.getHours()) + ':' + pad(target.getMinutes());
  }
  function openTaskAssign() {
    var owners = S.get('users').filter(function (user) {
      return (!user.role || user.role === 'salesman') && user.status !== 'DISABLED';
    });
    if (!owners.length) { S.toast('暂无可派单的县区业务经理', 'err'); return; }
    var currentMinute = taskDateTimeValue();
    var todayMax = currentMinute.slice(0, 10) + 'T23:59';
    function customerOptions(ownerName) {
      return taskAssignCustomers(ownerName).map(function (customer) {
        var type = S.qualificationTypeOf(customer) === 'CLINIC' ? '诊所' : '药店';
        return '<option value="' + esc(customer.id) + '">' + esc(customer.name) + ' · ' + esc(customer.county) + ' · ' + type + '</option>';
      }).join('');
    }
    U.modal({
      title: '派发拜访任务',
      className: 'modal-wide',
      body: '<div class="form-grid">' +
        '<div class="field"><label>负责业务经理<span class="req">*</span></label><select class="select" id="task-owner">' +
          owners.map(function (owner) { return '<option value="' + esc(owner.username) + '">' + esc(owner.name || owner.username) + ' · ' + esc(owner.county || '') + '</option>'; }).join('') +
        '</select></div>' +
        '<div class="field"><label>拜访药店或诊所<span class="req">*</span></label><select class="select" id="task-customer">' + customerOptions(owners[0].username) + '</select></div>' +
        '<div class="field full"><label>任务标题<span class="req">*</span></label><input class="input" id="task-title" value="拜访回访任务"></div>' +
        '<div class="field"><label>指定到达时间<span class="req">*</span></label><input class="input" type="datetime-local" id="task-date" value="' + currentMinute + '" max="' + todayMax + '"><div class="small muted mt1">只能安排在今天，且不得早于当前发布时间</div></div>' +
        '<div class="field"><label>任务类型</label><input class="input" id="task-type" value="到店拜访" readonly></div>' +
        '<div class="field full"><label>拜访要求</label><textarea class="textarea" id="task-note" placeholder="填写本次拜访目的、需要回访或检查的内容"></textarea></div>' +
      '</div>',
      foot: '<button class="btn" data-close>取消</button><button class="btn primary" data-ok>确认派发</button>',
      onOpen: function (mask) {
        var owner = mask.querySelector('#task-owner');
        var customer = mask.querySelector('#task-customer');
        function syncCustomer() {
          customer.innerHTML = customerOptions(owner.value);
          var selected = taskAssignCustomers(owner.value).filter(function (item) { return item.id === customer.value; })[0];
          if (selected) mask.querySelector('#task-title').value = '拜访 · ' + selected.name;
        }
        owner.onchange = syncCustomer;
        customer.onchange = function () {
          var selected = S.find('customers', customer.value);
          if (selected) mask.querySelector('#task-title').value = '拜访 · ' + selected.name;
        };
        syncCustomer();
      },
      onOk: function (mask) {
        var owner = mask.querySelector('#task-owner').value;
        var customer = S.find('customers', mask.querySelector('#task-customer').value);
        var scheduledAt = mask.querySelector('#task-date').value;
        var title = mask.querySelector('#task-title').value.trim();
        var note = mask.querySelector('#task-note').value.trim();
        if (!owner || !customer || !scheduledAt || !title) {
          S.toast('请选择业务经理、药店和到达时间', 'err');
          return false;
        }
        if (scheduledAt.slice(0, 10) !== currentMinute.slice(0, 10)) {
          S.toast('拜访任务只能安排在发布任务的当天', 'err');
          return false;
        }
        if (scheduledAt < currentMinute) {
          S.toast('指定到达时间不能早于任务发布时间', 'err');
          return false;
        }
        S.insert('tasks', {
          title: title, type: mask.querySelector('#task-type').value || '到店拜访',
          owner: owner, customer: customer.name, customerId: customer.id,
          customerType: S.qualificationTypeOf(customer), county: customer.county,
          date: scheduledAt.replace('T', ' '), scheduledAt: scheduledAt,
          status: '待执行', note: note
        });
        S.toast('拜访任务已派发，业务员端将实时收到');
        setTimeout(render, 0);
      }
    });
  }
  function pTasks() {
    var tasks = S.get('tasks').slice().sort(function (a, b) {
      return String(b.scheduledAt || b.date || '').localeCompare(String(a.scheduledAt || a.date || ''));
    });
    var waiting = tasks.filter(function (task) { return task.status === '待执行'; }).length;
    var reports = tasks.filter(function (task) { return task.status === '待审核'; }).length;
    return head('拜访与任务', '指定业务经理、药店或诊所及到达时间；业务员现场汇报并拍照，后台留痕审核',
      '<button class="btn primary" id="task-assign">+ 派发拜访任务</button>') +
      '<div class="row wrap mb3"><span class="badge warn">待执行 ' + waiting + '</span><span class="badge info">待审核汇报 ' + reports + '</span><span class="badge muted">全部 ' + tasks.length + '</span></div>' +
      '<div class="panel"><div class="table-wrap"><table class="tbl"><thead><tr><th>任务</th><th>拜访对象</th><th>负责经理</th><th>计划到达</th><th>汇报照片</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
      (tasks.length ? tasks.map(function (task) {
        var photos = Array.isArray(task.photos) ? task.photos.length : 0;
        return '<tr data-nav="tasks.detail?id=' + encodeURIComponent(task.id) + '"><td><b>' + esc(task.title) + '</b><div class="small muted">' + esc(task.type) + '</div></td>' +
          '<td>' + esc(task.customer || '—') + '<div class="small muted">' + esc(task.county || '') + '</div></td>' +
          '<td>' + esc(taskOwnerLabel(task.owner)) + '</td><td>' + esc(task.scheduledAt ? task.scheduledAt.replace('T', ' ') : task.date || '—') + '</td>' +
          '<td>' + (photos ? '<span class="badge ok">📷 ' + photos + ' 张</span>' : '<span class="badge muted">未上传</span>') + '</td>' +
          '<td>' + taskStatusBadge(task.status) + '</td>' +
          '<td><button type="button" class="btn xs danger" data-task-delete="' + esc(task.id) + '">删除</button></td></tr>';
      }).join('') : '<tr><td colspan="7"><div class="empty"><div class="ico">📅</div><div>暂无拜访任务</div></div></td></tr>') +
      '</tbody></table></div></div>';
  }
  pTasks.after = function () {
    var button = document.getElementById('task-assign');
    if (button) button.onclick = openTaskAssign;
    app.querySelectorAll('[data-task-delete]').forEach(function (remove) {
      remove.onclick = function (event) {
        event.preventDefault();
        event.stopPropagation();
        var task = S.find('tasks', remove.getAttribute('data-task-delete'));
        if (!task) return;
        U.confirm('删除拜访任务', '确定删除“' + esc(task.title) + '”吗？删除后业务员端将不再显示该任务，任务照片也会一并清除。', function () {
          S.remove('tasks', task.id);
          S.toast('拜访任务已删除');
          render();
        }, true);
      };
    });
  };
  function pTaskDetail() {
    var task = S.find('tasks', state.params.id); if (!task) return '<div class="empty">任务不存在</div>';
    var reviewButtons = task.status === '待审核'
      ? '<button class="btn" id="task-return">退回补充</button><button class="btn primary" id="task-complete">确认任务完成</button>'
      : '';
    return head('拜访任务详情', task.id, backBtn() + '<button class="btn danger" id="task-delete-detail">删除任务</button>' + reviewButtons) + U.detail([
      { label: '任务标题', value: task.title }, { label: '任务类型', value: task.type },
      { label: '拜访对象', value: task.customer }, { label: '负责业务经理', value: taskOwnerLabel(task.owner) },
      { label: '指定到达时间', value: task.scheduledAt ? task.scheduledAt.replace('T', ' ') : task.date },
      { label: '任务发布时间', value: task.assignedAt ? String(task.assignedAt).replace('T', ' ').slice(0, 19) : '历史任务未记录' },
      { label: '状态', value: taskStatusBadge(task.status), raw: true },
      { label: '实际到达时间', value: task.arrivedAt ? String(task.arrivedAt).replace('T', ' ').slice(0, 19) : '尚未到达' },
      { label: '汇报提交时间', value: task.submittedAt ? String(task.submittedAt).replace('T', ' ').slice(0, 19) : '尚未提交' },
      { label: '派发要求', value: task.note || '无', full: true },
      { label: '拜访汇报', value: task.report || '业务员尚未提交汇报', full: true },
      { label: '管理员审核意见', value: task.reviewNote || '无', full: true }
    ]) + '<div class="panel mt4"><div class="panel-head"><h3>现场照片凭证</h3><span class="badge ' + (Array.isArray(task.photos) && task.photos.length ? 'ok' : 'muted') + '">' +
      (Array.isArray(task.photos) ? task.photos.length : 0) + ' 张</span></div><div class="panel-body">' + taskPhotoCards(task) + '</div></div>';
  }
  pTaskDetail.after = function () {
    var taskId = state.params.id;
    bindTaskPhotoEvidence();
    var removeTask = document.getElementById('task-delete-detail');
    if (removeTask) removeTask.onclick = function () {
      var task = S.find('tasks', taskId);
      if (!task) return;
      U.confirm('删除拜访任务', '确定删除“' + esc(task.title) + '”吗？删除后业务员端将不再显示该任务，任务照片也会一并清除。', function () {
        S.remove('tasks', taskId);
        S.toast('拜访任务已删除');
        nav('tasks');
      }, true);
    };
    function review(status, title, promptText) {
      U.modal({
        title: title,
        body: '<div class="field"><label>审核意见</label><textarea class="textarea" id="task-review-note" placeholder="' + esc(promptText) + '"></textarea></div>',
        foot: '<button class="btn" data-close>取消</button><button class="btn primary" data-ok>确认提交</button>',
        onOk: function (mask) {
          if (location.protocol !== 'file:' && window.__ACTIONS__ && window.__ACTIONS__.reviewTask) {
            var reviewNote = mask.querySelector('#task-review-note').value;
            window.__ACTIONS__.reviewTask(taskId, status, reviewNote)
              .then(function () {
                updateLocalEntity('tasks', taskId, { status: status, reviewedAt: S.today(), reviewNote: reviewNote });
                S.toast(status === '已完成' ? '拜访任务已确认完成' : '任务已退回业务员补充');
                nav('tasks');
              })
              .catch(function (error) { S.toast(error.message || '任务审核失败', 'err'); });
          } else {
            S.update('tasks', taskId, { status: status, reviewedAt: S.today(), reviewNote: mask.querySelector('#task-review-note').value });
            nav('tasks');
          }
        }
      });
    }
    var complete = document.getElementById('task-complete');
    if (complete) complete.onclick = function () { review('已完成', '确认拜访完成', '可填写现场核验意见'); };
    var back = document.getElementById('task-return');
    if (back) back.onclick = function () { review('待执行', '退回业务员补充', '请说明需要补充或重新提交的内容'); };
  };

  /* ================= 支付 ================= */
  function pPaymentSubjects() {
    return head('收款主体配置', '医药公司微信 / 商家微信支付宝 / 公司银行账户', '<button class="btn primary" id="add-subject">+ 新增主体</button>') +
      '<div class="panel"><div class="table-wrap"><table class="tbl"><thead><tr><th>渠道</th><th>主体类型</th><th>账户名称</th><th>账号</th><th>银行</th><th>优先级</th><th>状态</th></tr></thead><tbody>' +
      S.get('paymentSubjects').map(function (p) { return '<tr data-nav="paymentSubjects.detail?id=' + p.id + '"><td>' + esc(p.channel) + '</td><td><b>' + esc(p.type) + '</b></td><td>' + esc(p.name) + '</td><td class="muted">' + esc(p.account) + '</td><td>' + esc(p.bank) + '</td><td>' + p.priority + '</td><td>' + S.statusBadge(p.status) + '</td></tr>'; }).join('') +
      '</tbody></table></div></div>';
  }
  pPaymentSubjects.after = function () {
    var b = document.getElementById('add-subject'); if (!b) return;
    b.onclick = function () {
      U.modal({
        title: '新增收款主体',
        body: '<div class="field"><label>支付渠道</label><select class="select" id="ps-channel"><option>微信支付</option><option>支付宝</option><option>账户支付</option></select></div>' +
          '<div class="field"><label>主体类型</label><input class="input" id="ps-type" placeholder="如 商家微信"></div>' +
          '<div class="field"><label>账户名称</label><input class="input" id="ps-name" placeholder="收款主体名称"></div>' +
          '<div class="field"><label>账号</label><input class="input" id="ps-account"></div>' +
          '<div class="field"><label>银行</label><input class="input" id="ps-bank" value="—"></div>',
        onOk: function (mask) {
          var name = mask.querySelector('#ps-name').value.trim();
          var type = mask.querySelector('#ps-type').value.trim();
          if (!name || !type) { S.toast('请填写主体类型和账户名称', 'err'); return false; }
          S.insert('paymentSubjects', {
            channel: mask.querySelector('#ps-channel').value,
            type: type, name: name,
            account: mask.querySelector('#ps-account').value.trim(),
            bank: mask.querySelector('#ps-bank').value.trim() || '—',
            priority: (S.get('paymentSubjects').length + 1),
            status: 'ACTIVE'
          });
          S.toast('收款主体已新增'); render();
        }
      });
    };
  };
  function pPaymentSubjectDetail() {
    var p = S.find('paymentSubjects', state.params.id); if (!p) return '<div class="empty">主体不存在</div>';
    return head('收款主体详情', p.id, backBtn()) + U.detail([
      { label: '渠道', value: p.channel }, { label: '主体类型', value: p.type }, { label: '账户名称', value: p.name },
      { label: '账号（脱敏）', value: p.account }, { label: '银行', value: p.bank }, { label: '优先级', value: p.priority },
      { label: '状态', value: p.status, raw: true, render: S.statusBadge(p.status) }
    ]) + '<div class="panel mt4"><div class="panel-body"><div class="form-actions"><button class="btn danger" id="ps-off">停用</button><button class="btn primary" id="ps-on">启用</button></div></div></div>';
  }
  pPaymentSubjectDetail.after = function () {
    var id = state.params.id;
    document.getElementById('ps-off').onclick = function () { S.update('paymentSubjects', id, { status: 'OFFLINE' }); S.toast('已停用'); render(); };
    document.getElementById('ps-on').onclick = function () { S.update('paymentSubjects', id, { status: 'ACTIVE' }); S.toast('已启用'); render(); };
  };
  function pPayments() {
    return head('支付记录', '微信 / 支付宝 / 账户支付 · 状态与回调') + '<div class="panel"><div class="table-wrap"><table class="tbl"><thead><tr><th>支付单号</th><th>订单号</th><th>渠道</th><th>收款主体</th><th>金额</th><th>状态</th><th>支付时间</th></tr></thead><tbody>' +
      S.get('payments').map(function (p) { return '<tr data-nav="payments.detail?id=' + p.id + '"><td><b>' + esc(p.paymentNo) + '</b></td><td>' + esc(p.orderNo) + '</td><td>' + esc(p.channel) + '</td><td>' + esc(p.subject) + '</td><td class="money">' + S.money(p.amount) + '</td><td>' + S.statusBadge(p.status) + '</td><td>' + esc(p.paidAt || '—') + '</td></tr>'; }).join('') +
      '</tbody></table></div></div>';
  }
  function pPaymentDetail() {
    var p = S.find('payments', state.params.id); if (!p) return '<div class="empty">支付单不存在</div>';
    return head('支付单详情', p.paymentNo, backBtn()) + U.detail([
      { label: '支付单号', value: p.paymentNo }, { label: '订单号', value: p.orderNo }, { label: '渠道', value: p.channel },
      { label: '收款主体', value: p.subject }, { label: '金额', value: S.money(p.amount) },
      { label: '状态', value: p.status, raw: true, render: S.statusBadge(p.status) }, { label: '支付时间', value: p.paidAt }
    ]) + (p.channel === '账户支付' && p.status === 'PENDING' ? '<div class="panel mt4"><div class="panel-body"><div class="form-actions"><button class="btn danger" id="pay-rej">驳回</button><button class="btn primary" id="pay-conf">确认到账</button></div></div></div>' : '');
  }
  pPaymentDetail.after = function () {
    var c = document.getElementById('pay-conf'), r = document.getElementById('pay-rej');
    if (c) c.onclick = function () {
      if (location.protocol !== 'file:' && window.__ACTIONS__) {
        window.__ACTIONS__.confirmPayment(state.params.id).then(function () {
          updateLocalEntity('payments', state.params.id, { status: 'PAID', paidAt: S.today() });
          S.toast('账户支付已确认');
          nav('payments');
        })
          .catch(function (e) { S.toast(e.message || '确认失败', 'err'); });
      } else {
        S.update('payments', state.params.id, { status: 'PAID', paidAt: S.today() });
        S.toast('账户支付已确认'); nav('payments');
      }
    };
    if (r) r.onclick = function () {
      if (location.protocol !== 'file:' && window.__ACTIONS__) {
        window.__ACTIONS__.rejectPayment(state.params.id).then(function () {
          updateLocalEntity('payments', state.params.id, { status: 'FAILED' });
          S.toast('已驳回');
          nav('payments');
        })
          .catch(function (e) { S.toast(e.message || '驳回失败', 'err'); });
      } else {
        S.update('payments', state.params.id, { status: 'FAILED' }); S.toast('已驳回'); nav('payments');
      }
    };
  };
  function pReconcile() {
    var paid = S.get('payments').filter(function (p) { return p.status === 'PAID'; });
    var earned = S.get('pointsLedgers').filter(function (l) { return l.type === 'EARN'; });
    var issues = paid.filter(function (p) { return !earned.some(function (l) { return l.orderNo === p.orderNo; }); });
    return head('对账管理', '支付成功订单与积分流水一致性核对', '<button class="btn primary" id="do-reconcile">重新对账</button>') +
      '<div class="kpi-grid mb4">' +
      stat('支付成功笔数', paid.length, '', '笔', '已支付订单') +
      stat('积分入账笔数', earned.length, '', '笔', '积分发放流水') +
      stat('待补记异常', issues.length, '', '笔', '支付成功未积分') +
      stat('对账一致率', paid.length ? Math.round((1 - issues.length / paid.length) * 100) : 100, '', '%', '按订单核对') + '</div>' +
      '<div class="panel"><div class="panel-head"><h3>异常池 · 支付成功但未积分</h3></div><div class="table-wrap">' +
      (issues.length ? '<table class="tbl"><thead><tr><th>支付单号</th><th>订单号</th><th>渠道</th><th>金额</th><th>支付时间</th><th>操作</th></tr></thead><tbody>' +
        issues.map(function (p) { return '<tr><td>' + esc(p.paymentNo) + '</td><td>' + esc(p.orderNo) + '</td><td>' + esc(p.channel) + '</td><td class="money">' + S.money(p.amount) + '</td><td>' + esc(p.paidAt) + '</td><td><button class="btn sm primary" data-fix="' + esc(p.orderNo) + '">补记积分</button></td></tr>'; }).join('') +
        '</tbody></table>' : '<div class="empty"><div class="ico">✅</div><div>对账一致，无异常</div></div>') +
      '</div></div>';
  }
  pReconcile.after = function () {
    var b = document.getElementById('do-reconcile');
    if (b) b.onclick = function () {
      if (location.protocol !== 'file:' && window.__ACTIONS__) {
        b.disabled = true;
        window.__ACTIONS__.reconcile().then(function (r) {
          b.disabled = false;
          U.modal({ title: '服务端财务对账', body: '<div style="font-size:13px;line-height:2">支付成功：<b>' + r.paidCount + '</b> 笔<br>积分入账：<b>' + r.earnedLedgerCount + '</b> 笔<br>退款：<b>' + r.refundCount + '</b> 笔<br>异常：<b>' + r.issueCount + '</b><br>一致率：<b>' + r.consistency + '%</b></div>' });
        }).catch(function (e) { b.disabled = false; S.toast(e.message || '对账失败', 'err'); });
      } else {
        S.toast('对账完成'); render();
      }
    };
    app.querySelectorAll('[data-fix]').forEach(function (btn) {
      btn.onclick = function () {
        var o = S.get('orders').filter(function (x) { return x.orderNo === btn.dataset.fix; })[0];
        var acc = o ? S.accountForCustomer(o.customerId) : null;
        if (acc) {
          S.addPoints(acc.id, Math.floor(o.payable), 'EARN', '对账补记：支付成功未积分', { orderNo: o.orderNo });
          S.toast('已补记积分并写入审计'); render();
        } else S.toast('未找到对应客户账号', 'err');
      };
    });
  };

  /* ================= 积分 ================= */
  function pPointsRules() {
    var roundingText = { NONE: '不取整', DOWN: '向下取整', UP: '向上取整', ROUND: '四舍五入' };
    var timingText = { BEHAVIOR: '提交订货单后', PAID: '提交订货单后', APPROVED: '审核通过后' };
    var rules = S.get('pointsRules') || [];
    var editId = (rules[0] && rules[0].id) || 'PR1';
    return head('积分规则', '同一时间仅一条生效 · 修改后自动同步县区经理端', '<button class="btn primary" data-nav="pointsRules.detail?id=' + encodeURIComponent(editId) + '">编辑积分规则</button>') +
      '<div class="panel"><div class="table-wrap"><table class="tbl"><thead><tr><th>规则ID</th><th>积分比例</th><th>取整</th><th>计分时点</th><th>有效期</th><th>状态</th></tr></thead><tbody>' +
      (rules.length ? rules.map(function (r) { return '<tr data-nav="pointsRules.detail?id=' + r.id + '"><td>' + r.id + '</td><td><b>1元 = ' + r.earnRate + '分</b></td><td>' + esc(roundingText[r.rounding] || r.rounding) + '</td><td>' + esc(timingText[r.timing] || r.timing) + '</td><td>' + (r.expireMonths ? r.expireMonths + ' 个月' : '长期有效') + '</td><td>' + S.statusBadge(r.status) + '</td></tr>'; }).join('') : '<tr><td colspan="6"><div class="empty"><div class="ico">⚙️</div>积分规则正在初始化，请刷新页面后重试</div></td></tr>') +
      '</tbody></table></div></div>';
  }
  function pPointsRuleDetail() {
    var r = S.find('pointsRules', state.params.id) || S.get('pointsRules')[0] || {
      id: state.params.id || 'PR1', earnRate: 1, rounding: 'DOWN',
      timing: 'PAID', expireMonths: 0, status: 'ACTIVE'
    };
    return head('编辑积分规则', r.id, backBtn()) + U.form([
      { k: 'earnRate', t: '积分比例（1元 = X分）', type: 'number', step: '0.01', def: r.earnRate, full: true, hint: '例如填写 2，表示每订货 1 元获得 2 积分' },
      { k: 'rounding', t: '积分取整方式', type: 'select', options: [
        { v: 'NONE', t: '不取整（按整数分计算）' }, { v: 'DOWN', t: '向下取整' },
        { v: 'UP', t: '向上取整' }, { v: 'ROUND', t: '四舍五入' }
      ], def: r.rounding || 'NONE' },
      { k: 'timing', t: '积分发放时点', type: 'select', options: [
        { v: 'BEHAVIOR', t: '提交订货单后' }, { v: 'PAID', t: '提交订货单后' }, { v: 'APPROVED', t: '审核通过后' }
      ], def: r.timing || 'PAID' },
      { k: 'expireMonths', t: '有效期（月，0 表示长期）', type: 'number', def: r.expireMonths || 0 },
      { k: 'status', t: '规则状态', type: 'select', options: [
        { v: 'ACTIVE', t: '启用' }, { v: 'DRAFT', t: '草稿' }, { v: 'EXPIRED', t: '已失效' }
      ], def: r.status || 'ACTIVE' }
    ], {}, { formId: 'rule-form', actions: backBtn() + '<button type="submit" class="btn primary">保存并同步县区经理端</button>' });
  }
  ROUTES['pointsRules.detail'].after = function () {
    var f = document.getElementById('rule-form'); if (!f) return;
    f.onsubmit = function (e) {
      e.preventDefault();
      var v = U.readForm(app, 'rule-form');
      v.earnRate = +v.earnRate;
      v.expireMonths = +v.expireMonths || 0;
      if (!(v.earnRate > 0)) { S.toast('积分比例必须大于 0', 'err'); return; }
      var rules = S.get('pointsRules') || [];
      var id = state.params.id || (rules[0] && rules[0].id) || 'PR1';
      if (v.status === 'ACTIVE') {
        rules.filter(function (rule) { return rule.id !== id && rule.status === 'ACTIVE'; })
          .forEach(function (rule) { S.update('pointsRules', rule.id, { status: 'DRAFT' }); });
      }
      var existing = S.find('pointsRules', id);
      if (existing) S.update('pointsRules', id, v);
      else S.insert('pointsRules', Object.assign({ id: id }, v));
      S.toast('积分规则已保存，正在同步县区经理端');
      nav('pointsRules');
    };
    bindShell();
  };
  function pGifts() {
    return head('积分兑换广场', '上架兑换商品 · 维护图片、所需积分、库存与限购', '<button class="btn primary" data-nav="gifts.edit?mode=new">+ 上架商品</button>') +
      '<div class="panel"><div class="table-wrap"><table class="tbl"><thead><tr><th>商品</th><th>规格</th><th>所需积分</th><th>库存</th><th>限购</th><th>状态</th></tr></thead><tbody>' +
      S.get('giftProducts').map(function (g) { return '<tr data-nav="gifts.detail?id=' + g.id + '"><td><div class="gift-row-main">' + U.giftImage(g, 'gift-thumb') + '<div class="gift-row-copy"><b>' + esc(g.name) + '</b><div class="small muted">兑换奖品</div></div></div></td><td>' + esc(g.spec) + '</td><td><span class="badge gold">' + g.points.toLocaleString() + ' 分</span></td><td>' + g.stock + '</td><td>' + g.limit + ' 件</td><td>' + S.statusBadge(g.status) + '</td></tr>'; }).join('') +
      '</tbody></table></div></div>';
  }
  function pGiftDetail() {
    var g = S.find('giftProducts', state.params.id); if (!g) return '<div class="empty">商品不存在</div>';
    return head('兑换商品详情', g.id, backBtn() + '<button class="btn primary" data-nav="gifts.edit?id=' + g.id + '">编辑</button>') +
      '<div class="panel mb4"><div class="panel-body" style="text-align:center;padding:24px">' + U.giftImage(g, 'gift-hero') +
      '<h3 style="font-size:18px;margin:0">' + esc(g.name) + '</h3><div class="small muted mt1">' + esc(g.spec) + '</div></div></div>' + U.detail([
      { label: '商品名称', value: g.name }, { label: '规格', value: g.spec }, { label: '所需积分', value: g.points.toLocaleString() },
      { label: '库存', value: g.stock + ' 件' }, { label: '每人限购', value: g.limit + ' 件' }, { label: '状态', value: g.status, raw: true, render: S.statusBadge(g.status) }
    ]);
  }
  function pGiftEdit() {
    var isNew = state.params.mode === 'new';
    var g = isNew ? {} : S.find('giftProducts', state.params.id);
    if (!g) return '<div class="empty">商品不存在</div>';
    var image = g.img || '🎁';
    return head(isNew ? '上架兑换商品' : '编辑兑换商品', '', backBtn()) +
      '<div class="activity-editor-grid"><div>' + U.form([
        { k: 'name', t: '商品名称', required: true, def: g.name },
        { k: 'spec', t: '规格', required: true, def: g.spec },
        { k: 'points', t: '所需积分', type: 'number', required: true, def: g.points },
        { k: 'stock', t: '兑换数量（库存）', type: 'number', required: true, def: g.stock },
        { k: 'limit', t: '每人限购', type: 'number', def: g.limit || 2 },
        { k: 'img', type: 'hidden', def: image },
        { k: 'status', t: '状态', type: 'select', options: [
          { v: 'ACTIVE', t: '已启用' }, { v: 'OFFLINE', t: '已下架' }
        ], def: g.status || 'ACTIVE' }
      ], {}, { formId: 'gift-form', actions: backBtn() + '<button type="submit" class="btn primary">保存并同步前端</button>' }) +
      '</div><aside class="panel"><div class="panel-head"><h3>商品图片</h3><button type="button" class="btn sm primary" id="gift-image-upload">拍照或上传</button></div>' +
      '<div class="panel-body"><div class="product-upload-preview" id="gift-image-preview" style="max-width:280px;margin:0 auto">' + U.giftImage({ img: image, name: g.name || '兑换商品' }, 'gift-hero') + '</div>' +
      '<div class="small muted center mt2" id="gift-image-status">可从本地选择图片，或直接调用手机摄像头拍照</div></div></aside></div>';
  }
  ROUTES['gifts.edit'].after = function () {
    var f = document.getElementById('gift-form'); if (!f) return;
    var uploader = document.getElementById('gift-image-upload');
    if (uploader) uploader.onclick = function () {
      var hidden = f.querySelector('[name="img"]');
      giftImageUploader(hidden.value, function (data) {
        hidden.value = data;
        document.getElementById('gift-image-preview').innerHTML = U.giftImage({ img: data, name: '兑换商品' }, 'gift-hero');
        var status = document.getElementById('gift-image-status');
        status.textContent = '图片已上传并生成预览，保存后同步到积分兑换广场';
      });
    };
    f.onsubmit = function (e) {
      e.preventDefault(); var v = U.readForm(app, 'gift-form');
      ['points', 'stock', 'limit'].forEach(function (k) { v[k] = +v[k] || 0; });
      var saved = state.params.mode === 'new' ? S.insert('giftProducts', v) : S.update('giftProducts', state.params.id, v);
      S.toast('已保存并同步到前端积分广场'); nav('gifts.detail?id=' + saved.id);
    };
    bindShell();
  };
  function giftForRedemption(record) {
    var gift = record && record.giftId ? S.find('giftProducts', record.giftId) : null;
    return gift || S.get('giftProducts').filter(function (g) { return g.name === record.productName; })[0] || null;
  }
  function pRedemptions() {
    return head('兑换单管理', '兑换流程：已创建 → 待发货 → 已发货 → 已完成；取消后自动返还积分') +
      '<div class="panel"><div class="table-wrap"><table class="tbl"><thead><tr><th>兑换单号</th><th>客户</th><th>商品</th><th>积分</th><th>数量</th><th>县区</th><th>业务员</th><th>操作人</th><th>状态</th><th>物流</th><th>操作</th></tr></thead><tbody>' +
      S.get('pointRedemptions').map(function (r) {
        var gift = giftForRedemption(r) || { name: r.productName, img: '🎁' };
        return '<tr><td><b>' + esc(r.no) + '</b></td><td>' + esc(r.customerName) + '</td><td><div class="gift-row-main">' + U.giftImage(gift, 'gift-thumb') + '<div class="gift-row-copy">' + esc(r.productName) + '</div></div></td><td>' + r.points.toLocaleString() + '</td><td>' + r.qty + '</td><td>' + esc(r.county || '—') + '</td><td>' + esc(r.salesmanName || r.salesman || '—') + '</td><td>' + esc(r.operator) + '</td><td>' + S.statusBadge(r.status) + '</td><td>' + esc(r.trackingNo || '—') + '</td><td><button class="btn sm primary" data-nav="redemptions.detail?id=' + r.id + '">详单</button></td></tr>';
      }).join('') +
      '</tbody></table></div></div>';
  }
  function pRedemptionDetail() {
    var r = S.find('pointRedemptions', state.params.id); if (!r) return '<div class="empty">兑换单不存在</div>';
    var gift = giftForRedemption(r) || { name: r.productName, img: '🎁' };
    return head('兑换详单', r.no, backBtn()) + '<div class="panel mb4"><div class="panel-body" style="text-align:center;padding:22px">' + U.giftImage(gift, 'gift-hero') +
      '<h3 style="font-size:17px">' + esc(r.productName) + '</h3></div></div>' + U.detail([
      { label: '兑换单号', value: r.no }, { label: '客户', value: r.customerName }, { label: '商品', value: r.productName },
      { label: '县区', value: r.county || '—' }, { label: '业务员', value: r.salesmanName || r.salesman || '—' },
      { label: '消耗积分', value: r.points.toLocaleString() }, { label: '数量', value: r.qty }, { label: '操作人', value: r.operator },
      { label: '状态', value: r.status, raw: true, render: S.statusBadge(r.status) }, { label: '物流单号', value: r.trackingNo || '待发货' }
    ]) + '<div class="panel mt4"><div class="panel-body"><div class="form-actions">' +
      '<button class="btn danger" id="rd-cancel">取消并返还积分</button><button class="btn" id="rd-ship">发货</button><button class="btn primary" id="rd-done">完成</button></div></div></div>';
  }
  pRedemptionDetail.after = function () {
    var id = state.params.id;
    document.getElementById('rd-ship').onclick = function () { S.update('pointRedemptions', id, { status: 'SHIPPED', trackingNo: 'SF' + Date.now().toString().slice(-10) }); S.toast('已发货'); render(); };
    document.getElementById('rd-done').onclick = function () { S.update('pointRedemptions', id, { status: 'COMPLETED' }); S.toast('兑换单已完成'); render(); };
    document.getElementById('rd-cancel').onclick = function () {
      var r = S.find('pointRedemptions', id);
      U.confirm('取消兑换单', '未发货取消将返还 ' + r.points.toLocaleString() + ' 积分并恢复库存，确认继续？', function () {
        var a = S.find('customerAccounts', r.customerAccountId);
        if (a) S.addPoints(a.id, r.points, 'REFUND', '兑换单取消返还', { redemptionId: r.id });
        S.update('pointRedemptions', id, { status: 'CANCELLED' }); S.toast('已取消并返还积分'); render();
      }, true);
    };
  };
  function pPointsLedger() {
    return head('积分台账', '积分发放、兑换、冲回和退还全量流水', '<button class="btn" id="ledger-export">导出对账</button>') +
      '<div class="panel"><div class="table-wrap"><table class="tbl"><thead><tr><th>流水编号</th><th>客户账号</th><th>类型</th><th>积分</th><th>变动后余额</th><th>关联单号</th><th>说明</th><th>时间</th></tr></thead><tbody>' +
      S.get('pointsLedgers').slice(0, 60).map(function (l) { return '<tr data-nav="pointsLedger.detail?id=' + l.id + '"><td>' + esc(l.id) + '</td><td>' + esc(l.customerAccountId) + '</td><td>' + S.statusBadge(l.type === 'EARN' ? 'ACTIVE' : (l.type === 'REDEEM' ? 'SHIPPED' : 'REVERSE')) + (l.type === 'EARN' ? '获得' : (l.type === 'REDEEM' ? '兑换' : '冲回')) + '</td><td class="' + (l.points > 0 ? 'badge ok' : 'badge err') + '">' + (l.points > 0 ? '+' : '') + l.points + '</td><td>' + l.balanceAfter + '</td><td>' + esc(l.orderNo || l.redemptionId || '—') + '</td><td class="muted">' + esc(l.note) + '</td><td>' + esc(l.createdAt) + '</td></tr>'; }).join('') +
      '</tbody></table></div></div>';
  }
  pPointsLedger.after = function () {
    var b = document.getElementById('ledger-export'); if (!b) return;
    b.onclick = function () {
      U.exportCsv('积分台账-' + S.today() + '.csv', [['流水编号','客户账号','类型','积分','变动后余额','关联单号','说明','时间']].concat(
        S.get('pointsLedgers').map(function (l) {
          return [l.id, l.customerAccountId, l.type, l.points, l.balanceAfter, l.orderNo || l.redemptionId || '', l.note, l.createdAt];
        })
      ));
      S.toast('积分台账已导出');
    };
  };
  function pLedgerDetail() {
    var l = S.find('pointsLedgers', state.params.id); if (!l) return '<div class="empty">流水不存在</div>';
    return head('积分流水详情', l.id, backBtn()) + U.detail([
      { label: '流水编号', value: l.id }, { label: '客户账号', value: l.customerAccountId }, { label: '类型', value: S.statusLabel(l.type) },
      { label: '积分变动', value: (l.points > 0 ? '+' : '') + l.points }, { label: '变动后余额', value: l.balanceAfter },
      { label: '关联订单', value: l.orderNo || '—' }, { label: '兑换单', value: l.redemptionId || '—' },
      { label: '说明', value: l.note, full: true }, { label: '时间', value: l.createdAt }
    ]);
  }
  function pPointsReports() {
    var byType = {};
    S.get('pointsLedgers').forEach(function (l) { byType[l.type] = (byType[l.type] || 0) + Math.abs(l.points); });
    var earnOrders = {};
    S.get('pointsLedgers').filter(function (l) { return l.type === 'EARN' && l.orderNo; }).forEach(function (l) { earnOrders[l.orderNo] = true; });
    var issueCount = S.get('payments').filter(function (p) { return p.status === 'PAID' && !earnOrders[p.orderNo]; }).length;
    var pointBars = ['EARN', 'REDEEM', 'REVERSE', 'REFUND'].map(function (type) {
      return { label: ({ EARN:'发放', REDEEM:'兑换', REVERSE:'冲回', REFUND:'退还' })[type], value: byType[type] || 0, accent: type !== 'EARN' };
    });
    return head('积分报表', '发放/兑换/冲回汇总与客户排行', '<button class="btn primary" id="pr-export">导出 Excel</button>') +
      '<div class="kpi-grid mb4">' + stat('累计发放', byType.EARN || 0, '', '分', '按支付成功计分', true) + stat('累计兑换', byType.REDEEM || 0, '', '分', '兑换礼品消耗') +
      stat('累计冲回', byType.REVERSE || 0, '', '分', '退款按比例冲回') + stat('异常待处理', issueCount, '', '笔', '支付成功未积分') + '</div>' +
      '<div class="panel mb4"><div class="panel-head"><h3>积分流水柱状图</h3></div><div class="panel-body">' +
      U.barChart(pointBars, { format: function (v) { return Number(v || 0).toLocaleString() + '分'; }, note: '按积分流水类型统计' }) + '</div></div>' +
      '<div class="panel"><div class="panel-head"><h3>药店积分排行</h3></div><div class="table-wrap"><table class="tbl"><thead><tr><th>排名</th><th>药店/诊所</th><th>可用积分</th><th>累计获得</th><th>已兑换</th></tr></thead><tbody>' +
      S.get('customerAccounts').slice().sort(function (a, b) { return b.points - a.points; }).slice(0, 10).map(function (a, i) {
        var customer = S.find('customers', a.customerId);
        return '<tr><td><span class="badge ' + (i < 3 ? 'gold' : 'muted') + '">' + (i + 1) + '</span></td><td>' + esc(customer ? customer.name : '—') + '</td><td class="badge gold">' + a.points.toLocaleString() + '</td><td>' + a.totalEarned.toLocaleString() + '</td><td>' + a.totalRedeemed.toLocaleString() + '</td></tr>';
      }).join('') + '</tbody></table></div></div>';
  }
  pPointsReports.after = function () {
    var b = document.getElementById('pr-export'); if (!b) return;
    b.onclick = function () {
      U.exportCsv('积分报表-' + S.today() + '.csv', [['药店/诊所','可用积分','累计获得','累计兑换','累计冲回']].concat(
        S.get('customerAccounts').map(function (a) { var customer = S.find('customers', a.customerId); return [customer ? customer.name : '—', a.points, a.totalEarned, a.totalRedeemed, a.totalReversed]; })
      ));
      S.toast('积分报表已导出');
    };
  };

  /* ================= 业绩/会议/审计 ================= */
  function pRanking() {
    return head('销售业绩排名', '按县区筛选 · 当日/指定日期/日期范围') +
      '<div class="panel mb4"><div class="panel-body"><div class="grid" style="grid-template-columns:repeat(4,1fr);gap:12px">' +
      '<div class="field"><label>县区</label><select class="select" id="rk-county"><option>全部</option>' + S.counts.map(function (c) { return '<option>' + c + '</option>'; }).join('') + '</select></div>' +
      '<div class="field"><label>开始日期</label><input class="input" type="date" id="rk-start" value="' + S.today(-30) + '"></div>' +
      '<div class="field"><label>结束日期</label><input class="input" type="date" id="rk-end" value="' + S.today() + '"></div>' +
      '<div class="field"><label>操作</label><button class="btn primary" id="rk-query">查询排名</button></div></div></div></div>' +
      '<div class="panel mb4"><div class="panel-head"><h3>业绩柱状图</h3><span class="small muted">按销售额</span></div><div class="panel-body" id="rk-chart">' + rankChart(S.rankings('全部')) + '</div></div>' +
      '<div class="panel"><div class="panel-head"><h3 id="rk-title">业绩排名明细</h3><button class="btn sm" id="rk-export">导出 CSV</button></div><div class="table-wrap" id="rk-body">' + rankTable(S.rankings('全部')) + '</div></div>';
  }
  function rankChart(rows) {
    return U.barChart(rows.map(function (r, i) {
      return { label: r.name, value: r.amount, accent: i === 0 };
    }), { format: function (v) { return '¥' + Number(v || 0).toLocaleString(); }, note: '县区经理销售金额对比' });
  }
  function rankTable(rows) {
    if (!rows.length) return '<div class="empty">暂无数据</div>';
    var max = rows[0].amount || 1;
    return '<table class="tbl"><thead><tr><th>排名</th><th>县区经理</th><th>县区</th><th>订单数</th><th>销售额</th><th>完成率</th></tr></thead><tbody>' +
      rows.map(function (r, i) { return '<tr data-nav="ranking.detail?user=' + encodeURIComponent(r.salesman) + '"><td><span class="badge ' + (i < 3 ? 'gold' : 'muted') + '">' + (i + 1) + '</span></td><td><b>' + esc(r.name) + '</b></td><td>' + esc(r.county) + '</td><td>' + r.orders + '</td><td class="money">' + S.money(r.amount) + '</td><td><div style="width:100px"><div class="rankbar"><i style="width:' + (r.amount / max * 100) + '%"></i></div></div></td></tr>'; }).join('') +
      '</tbody></table>';
  }
  pRanking.after = function () {
    function upd() {
      var c = document.getElementById('rk-county'), s = document.getElementById('rk-start'), e = document.getElementById('rk-end');
      var rows = S.rankings(c.value, s.value, e.value);
      document.getElementById('rk-chart').innerHTML = rankChart(rows);
      document.getElementById('rk-body').innerHTML = rankTable(rows);
      bindShell();
    }
    document.getElementById('rk-query').onclick = upd;
    document.getElementById('rk-export').onclick = function () {
      var c = document.getElementById('rk-county'), s = document.getElementById('rk-start'), e = document.getElementById('rk-end');
      var rows = S.rankings(c.value, s.value, e.value);
      U.exportCsv('销售业绩-' + S.today() + '.csv', [['县区经理','县区','订单数','销售额']].concat(
        rows.map(function (r) { return [r.name, r.county, r.orders, r.amount]; })
      ));
      S.toast('排名报表已导出');
    };
  };
  function pRankingDetail() {
    var u = state.params.user, r = S.rankings('全部').filter(function (x) { return x.salesman === u; })[0] || { name: u, county: '—', orders: 0, amount: 0 };
    var os = S.get('orders').filter(function (o) { return o.salesman === u; });
    var trend = [];
    for (var i = 6; i >= 0; i--) {
      var day = S.today(-i);
      var amount = os.filter(function (o) { return o.status !== 'REJECTED' && String(o.createdAt || '').slice(0, 10) === day; })
        .reduce(function (sum, o) { return sum + Number(o.payable || 0); }, 0);
      trend.push({ label: day.slice(5), value: amount });
    }
    return head('县区经理业绩明细', r.name, backBtn()) + U.detail([
      { label: '县区经理', value: r.name }, { label: '县区', value: r.county }, { label: '订单数', value: r.orders }, { label: '销售金额', value: S.money(r.amount) }
    ]) + '<div class="panel mt4"><div class="panel-head"><h3>近 7 日回款柱状图</h3></div><div class="panel-body">' +
      U.barChart(trend, { format: function (v) { return '¥' + Number(v || 0).toLocaleString(); } }) + '</div></div>' +
      '<div class="panel mt4"><div class="panel-head"><h3>订单明细</h3></div><div class="table-wrap"><table class="tbl"><thead><tr><th>订单号</th><th>客户</th><th>金额</th><th>状态</th><th>日期</th></tr></thead><tbody>' +
      os.map(function (o) { return '<tr data-nav="orders.detail?id=' + o.id + '"><td>' + esc(o.orderNo) + '</td><td>' + esc(o.customerName) + '</td><td class="money">' + S.money(o.payable) + '</td><td>' + orderStateBadge(o.status) + '</td><td>' + esc(o.createdAt) + '</td></tr>'; }).join('') +
      '</tbody></table></div></div>';
  }
  function pReminders() {
    return head('开会提醒', '按主题、时间、内容发送 · 县区经理应用通知 + 通知历史', '<button class="btn primary" data-nav="reminders.edit?mode=new">+ 新建提醒</button>') +
      '<div class="panel"><div class="table-wrap"><table class="tbl"><thead><tr><th>主题</th><th>标题</th><th>时间</th><th>范围</th><th>送达</th><th>已读</th><th>状态</th></tr></thead><tbody>' +
      S.get('meetingReminders').map(function (m) { return '<tr data-nav="reminders.detail?id=' + m.id + '"><td>' + esc(m.topic) + '</td><td><b>' + esc(m.title) + '</b></td><td>' + esc(m.time) + '</td><td>' + esc(m.scope) + '</td><td>' + m.reach + '</td><td>' + m.read + '</td><td>' + S.statusBadge(m.status) + '</td></tr>'; }).join('') +
      '</tbody></table></div></div>';
  }
  function pReminderDetail() {
    var m = S.find('meetingReminders', state.params.id); if (!m) return '<div class="empty">提醒不存在</div>';
    return head('提醒详情', m.id, backBtn() + '<button class="btn primary" data-nav="reminders.edit?id=' + m.id + '">编辑</button>') + U.detail([
      { label: '主题', value: m.topic }, { label: '标题', value: m.title }, { label: '会议时间', value: m.time },
      { label: '接收范围', value: m.scope }, { label: '应送达', value: m.reach }, { label: '已读', value: m.read },
      { label: '状态', value: m.status, raw: true, render: S.statusBadge(m.status) }, { label: '内容', value: m.content, full: true }
    ]) + (m.status === 'DRAFT' ? '<div class="panel mt4"><div class="panel-body"><div class="form-actions"><button class="btn primary" id="rm-send">立即发送</button></div></div></div>' : '');
  }
  pReminderDetail.after = function () {
    var b = document.getElementById('rm-send');
    if (b) b.onclick = function () {
      if (location.protocol !== 'file:' && window.__ACTIONS__) {
        b.disabled = true;
        window.__ACTIONS__.sendReminder(state.params.id).then(function (j) {
          S.toast('提醒已发送，覆盖 ' + j.reach + ' 名县区经理'); location.reload();
        }).catch(function (e) { b.disabled = false; S.toast(e.message || '发送失败', 'err'); });
        return;
      }
      S.update('meetingReminders', state.params.id, { status: 'SENT', sentAt: S.today(), reach: 28 });
      S.insert('notifications', { userId: 'salesman', title: S.find('meetingReminders', state.params.id).title, content: S.find('meetingReminders', state.params.id).content, type: 'MEETING', read: false, createdAt: S.today() });
      S.toast('提醒已发送，县区经理应用将收到通知'); render();
    };
  };
  function pReminderEdit() {
    var isNew = state.params.mode === 'new';
    var m = isNew ? {} : S.find('meetingReminders', state.params.id);
    if (!m) return '<div class="empty">提醒不存在</div>';
    var meetingTime = S.splitDateTime(m.time);
    return head(isNew ? '新建开会提醒' : '编辑开会提醒', '', backBtn()) + U.form([
      { k: 'topic', t: '主题', required: true, def: m.topic },
      { k: 'title', t: '标题', required: true, def: m.title },
      { k: 'meetingDate', t: '会议日期', type: 'date', required: true, def: meetingTime.date },
      { k: 'meetingClock', t: '会议时间', type: 'select', required: true, options: S.timeSelectOptions(meetingTime.time), def: meetingTime.time },
      { k: 'scope', t: '接收范围', type: 'select', options: ['全员'].concat(S.areasForRegion('承德地区')).concat(['指定团队']), def: m.scope || '全员' },
      { k: 'status', t: '状态', type: 'select', options: [{ v: 'DRAFT', t: '草稿' }, { v: 'SENT', t: '已发送' }], def: m.status || 'DRAFT' },
      { k: 'content', t: '内容', type: 'textarea', full: true, required: true, def: m.content }
    ], {}, { formId: 'rm-form', actions: backBtn() + '<button type="submit" class="btn primary">保存</button>' });
  }
  ROUTES['reminders.edit'].after = function () {
    var f = document.getElementById('rm-form'); if (!f) return;
    f.onsubmit = function (e) {
      e.preventDefault(); var v = U.readForm(app, 'rm-form'); v.reach = 0; v.read = 0;
      v.time = v.meetingDate + ' ' + v.meetingClock;
      delete v.meetingDate; delete v.meetingClock;
      var saved = state.params.mode === 'new' ? S.insert('meetingReminders', v) : S.update('meetingReminders', state.params.id, v);
      S.toast('提醒已保存'); nav('reminders.detail?id=' + saved.id);
    };
    bindShell();
  };
  function pAuditLogs() {
    return head('审计日志', '所有审核、配置、支付确认与高危操作留痕') + '<div class="panel"><div class="table-wrap"><table class="tbl"><thead><tr><th>日志ID</th><th>操作人</th><th>操作</th><th>对象</th><th>时间</th><th>IP</th></tr></thead><tbody>' +
      S.get('auditLogs').map(function (a) { return '<tr data-nav="auditLogs.detail?id=' + a.id + '"><td>' + esc(a.id) + '</td><td><b>' + esc(a.actor) + '</b></td><td>' + esc(a.action) + '</td><td>' + esc(a.target) + '</td><td>' + esc(a.at) + '</td><td class="muted">' + esc(a.ip) + '</td></tr>'; }).join('') +
      '</tbody></table></div></div>';
  }
  function pAuditLogDetail() {
    var a = S.find('auditLogs', state.params.id); if (!a) return '<div class="empty">日志不存在</div>';
    return head('审计详情', a.id, backBtn()) + U.detail([
      { label: '日志ID', value: a.id }, { label: '操作人', value: a.actor }, { label: '操作', value: a.action },
      { label: '对象', value: a.target }, { label: '时间', value: a.at }, { label: 'IP', value: a.ip },
      { label: '变更前', value: '—', full: true }, { label: '变更后', value: a.target, full: true }
    ]);
  }

  window.addEventListener('popstate', function () {
    if (state.logged) syncRouteLocation();
  });
  window.addEventListener('cloud:state', function () {
    if (state.logged) render();
  });
  window.__testNav = nav;
  window.__testBack = goBack;
  restoreRouteLocation();
  render();
})();
