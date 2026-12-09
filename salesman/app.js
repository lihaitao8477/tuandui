/* ============================================================
   县区经理移动端 · 全部页面与路由
   ============================================================ */
(function () {
  'use strict';
  var S = window.Store, U = window.UI;
  var app = document.getElementById('app');
  /* 登录身份持久化：云端共享版据此隔离各县区经理数据 */
  var remembered = '';
  try { remembered = localStorage.getItem('hr-user') || ''; } catch (e) {}
  if (location.protocol !== 'file:' && window.__CLOUD_USER__) {
    remembered = window.__CLOUD_USER__ !== 'guest' && window.__CLOUD_ROLE__ === 'salesman'
      ? window.__CLOUD_USER__
      : '';
  }
  var rememberedAccount = '';
  try { rememberedAccount = localStorage.getItem('hr-account-' + (remembered || 'salesman')) || ''; } catch (e) {}
  var rememberedView = '';
  try { rememberedView = localStorage.getItem('hr-view-mode-' + (remembered || 'salesman')) || ''; } catch (e) {}
  var state = { logged: !!remembered, user: remembered || 'salesman', role: 'salesman', tab: 'home', route: remembered ? 'home' : null, params: {}, filterCat: '全部', regStep: 1, selectedCustomer: null, accountId: rememberedAccount || null, viewMode: rememberedView === 'salesman' ? 'salesman' : 'store', tickerPaused: {} };
  var routeStack = [];
  function authorizedAreas() { return S.authorizedAreas(state.user); }
  function authorizedRegion() { return S.authorizedRegion(state.user); }
  function activePointsRule() {
    return S.get('pointsRules').filter(function (r) { return r.status === 'ACTIVE'; })[0] || { earnRate: 1, rounding: 'DOWN', timing: 'PAID', expireMonths: 0 };
  }
  function pointsFromAmount(amount) {
    var rule = activePointsRule(), raw = Number(amount || 0) * Number(rule.earnRate || 1);
    if (rule.rounding === 'UP') return Math.ceil(raw);
    if (rule.rounding === 'ROUND') return Math.round(raw);
    return Math.floor(raw);
  }
  function accountList() {
    var areas = authorizedAreas();
    return S.get('customerAccounts').filter(function (a) {
      return a.owner === state.user && areas.indexOf(a.county) >= 0;
    });
  }
  function activeAccounts() {
    return accountList().filter(function (a) { return a.status === 'ACTIVE'; });
  }
  function isSalesmanView() { return state.viewMode === 'salesman'; }
  function currentAccount() {
    if (isSalesmanView()) return null;
    var active = activeAccounts();
    return active.filter(function (a) { return a.id === state.accountId; })[0] || active[0] || null;
  }
  function currentCustomer() {
    var account = currentAccount();
    return account ? S.find('customers', account.customerId) : null;
  }
  function cartOwner() {
    var account = currentAccount();
    return account ? state.user + '#' + account.id : state.user;
  }
  function switchAccount(accountId) {
    var account = activeAccounts().filter(function (a) { return a.id === accountId; })[0];
    if (!account) { S.toast('该药店账户尚未审核通过', 'err'); return; }
    state.accountId = account.id;
    state.viewMode = 'store';
    try {
      localStorage.setItem('hr-account-' + state.user, account.id);
      localStorage.setItem('hr-view-mode-' + state.user, 'store');
    } catch (e) {}
    U.closeModal();
    S.toast('已切换药店账户');
    nav('home', { tab: 'home' });
  }
  function switchSalesmanView() {
    state.viewMode = 'salesman';
    try { localStorage.setItem('hr-view-mode-' + state.user, 'salesman'); } catch (e) {}
    U.closeModal();
    S.toast('已切换到县区经理主页');
    nav('home', { tab: 'home' });
  }
  function noAccountPage(message) {
    return '<div class="mobile-scroll"><div class="empty"><div class="ico">🏪</div><div>' +
      esc(message || '请先注册药店并等待管理员审核通过') +
      '</div>' + (activeAccounts().length
        ? '<button class="btn primary mt3" data-account-switch>选择药店账户</button>'
        : '<button class="btn primary mt3" data-nav="customers.register">去药店注册</button>') + '</div></div>';
  }
  function ensureCommerceAccount() {
    if (currentAccount()) return true;
    if (activeAccounts().length) openAccountSwitcher();
    else nav('customers.register');
    return false;
  }
  function openAccountSwitcher() {
    var accounts = activeAccounts();
    if (!accounts.length) { S.toast('暂无已审核通过的药店账户', 'err'); return; }
    var current = currentAccount();
    var mask = U.modal({
      title: '切换账户视图',
      body: '<div class="account-switch-list" data-account-switch-list>' +
        '<button class="account-switch-item salesman-view-item ' + (isSalesmanView() ? 'on' : '') + '" data-salesman-view>' +
        '<span class="account-switch-icon">👤</span><span class="grow"><b>县区经理主页 · ' + esc((S.find('users', state.user) || {}).name || state.user) + '</b><small>查看本人全部药店销售与 ' + esc(authorizedRegion()) + '业绩排名</small></span>' +
        '<span class="badge ' + (isSalesmanView() ? 'ok' : 'muted') + '">' + (isSalesmanView() ? '当前' : '进入') + '</span></button>' +
        accounts.map(function (a) {
        var c = S.find('customers', a.customerId) || {};
        return '<button class="account-switch-item ' + (current && current.id === a.id ? 'on' : '') + '" data-account-choice="' + a.id + '">' +
          '<span class="account-switch-icon">🏪</span><span class="grow"><b>' + esc(c.name || a.login) + '</b><small>' + esc(a.county) + ' · ' + Number(a.points || 0).toLocaleString() + ' 分</small></span>' +
          '<span class="badge ' + (current && current.id === a.id ? 'ok' : 'muted') + '">' + (current && current.id === a.id ? '当前' : '进入') + '</span></button>';
      }).join('') + '</div>',
      foot: '<button class="btn" data-close>关闭</button>'
    });
    mask.querySelectorAll('[data-account-choice]').forEach(function (b) {
      b.onclick = function () { switchAccount(b.getAttribute('data-account-choice')); };
    });
    var salesmanView = mask.querySelector('[data-salesman-view]');
    if (salesmanView) salesmanView.onclick = switchSalesmanView;
  }

  function loginAs(u, p) {
    if (location.protocol === 'file:') { S.toast('本地离线预览不支持登录，请通过服务器地址访问', 'err'); return; }
    if (!window.__AUTH__) { S.toast('登录服务未加载，请刷新重试', 'err'); return; }
    window.__AUTH__.login(u, p).then(function (result) {
      if (!result || result.role !== 'salesman') {
        return window.__AUTH__.logout().then(function () {
          throw new Error('该账号不是业务员账号，请使用业务员账号登录');
        });
      }
      try { localStorage.setItem('hr-user', u); } catch (e) {}
      location.reload();
    }).catch(function (e) { S.toast(e.message || '账号或密码错误', 'err'); });
  }
  function logoutUser() {
    try {
      localStorage.removeItem('hr-user');
    } catch (e) {}
  }

  function esc(s) { return S.esc(s); }
  function orderStateBadge(status) {
    return S.statusBadge(['REGISTERED', 'PENDING_REVIEW', 'APPROVED', 'PAID'].indexOf(status) >= 0 ? 'REGISTERED' : status);
  }
  var PRODUCT_CATEGORY_ORDER = S.productCategories;
  function productCategories(activeOnly) {
    return ['全部'].concat(PRODUCT_CATEGORY_ORDER);
  }
  function nav(path, params, goingBack) {
    if (String(path || '').indexOf('?') >= 0) {
      var navParts = String(path).split('?');
      path = navParts.shift();
      params = Object.assign(parseParams(navParts.join('?')), params || {});
    }
    if (!goingBack && state.logged && state.route && state.route !== path) {
      routeStack.push({ route: state.route, params: state.params, tab: state.tab });
      if (routeStack.length > 50) routeStack.shift();
    }
    state.route = path; state.params = params || {};
    if (params && params.tab) state.tab = params.tab;
    render();
    var sc = document.querySelector('.mobile-scroll'); if (sc) sc.scrollTop = 0;
    try { if (window.scrollTo) window.scrollTo(0, 0); } catch (e) {}
  }
  function parentRoute(path) {
    var parts = String(path || '').split('.');
    if (parts.length > 1) return parts.slice(0, -1).join('.');
    return 'home';
  }
  function goBack() {
    var previous = routeStack.pop();
    if (previous) {
      state.tab = previous.tab || state.tab;
      nav(previous.route, previous.params || {}, true);
      return;
    }
    nav(parentRoute(state.route), {}, true);
  }

  /* ================= 路由表 ================= */
  var ROUTES = {
    home: pageHome,
    'home.quick': pageQuickEntries,
    'home.ranking': pageRanking, 'home.ranking.detail': pageRankingDetail,
    'home.reminders': pageReminders, 'home.reminders.detail': pageReminderDetail,
    'home.notifications': pageNotifications, 'home.tasks': pageTasks, 'home.tasks.detail': pageTaskDetail,
    plaza: pagePlaza, 'plaza.category': pagePlazaCategory, 'plaza.detail': pageProductDetail,
    'plaza.activity': pageActivity, 'plaza.activity.detail': pageActivityDetail,
    cart: pageCart, 'cart.checkout': pageCheckout,
    orders: pageOrders, 'orders.detail': pageOrderDetail, 'orders.track': pageOrderTrack,
    customers: pageCustomers, 'customers.detail': pageCustomerDetail,
    'customers.license': pageLicenses, 'customers.license.add': pageLicenseAdd, 'customers.license.detail': pageLicenseDetail,
    'customers.register': pageCustomerRegister, 'customers.register.detail': pageCustomerRegisterDetail,
    'customers.points': pageCustomerPoints, 'customers.points.ledger': pagePointsLedger,
    points: pagePointsCenter, 'points.plaza': pagePointsPlaza, 'points.plaza.detail': pageGiftDetail,
    'points.redeem': pageRedeemConfirm, 'points.redeem.orders': pageRedeemOrders, 'points.redeem.orders.detail': pageRedeemOrderDetail,
    profile: pageProfile, 'profile.settings': pageSettings, 'profile.register': pageOwnRegister,
    'profile.help': pageHelp, 'profile.security': pageSecurity, 'profile.about': pageAbout
  };

  function render() {
    if (!state.logged) { renderLogin(); return; }
    var fn = ROUTES[state.route] || pageHome;
    var reminderDock = salesmanReminderDock();
    app.innerHTML = '<div class="mobile-shell' + (reminderDock ? ' has-reminders' : '') + '">' + (state.route === 'home' ? '' : appbar()) +
      fn() + reminderDock + tabbar() + '</div>';
    U.animateCounters(app);
    bindCommon();
    bindSalesmanReminderPause();
    S.bindRipples(app);
    if (fn.after) fn.after();
  }

  function appbar() {
    var titles = {
      plaza: '购物广场', 'plaza.category': '购物广场', cart: '购物车', customers: '客户管理', points: '会员积分', profile: '我的',
      orders: '订货单', 'home.ranking': '销售业绩排名', 'home.reminders': '开会提醒', 'home.notifications': '通知中心',
      'home.tasks': '拜访与任务', 'home.tasks.detail': '拜访任务详情', 'home.quick': '全部快捷入口',
      'customers.register': '药店注册',
      'profile.settings': '个人资料与偏好', 'profile.security': '账号安全', 'profile.register': '我的注册申请',
      'profile.help': '帮助与说明', 'profile.about': '关于平台'
    };
    var t = titles[state.route];
    if (!t) {
      var groups = [
        ['plaza.activity', '活动政策'], ['plaza', '药品详情'], ['cart', '订货单'],
        ['orders', '订货单详情'], ['customers.license', '资质详情'], ['customers.points', '客户积分'],
        ['customers.register', '客户注册'], ['customers', '客户详情'], ['points.redeem.orders', '兑换记录'],
        ['points.redeem', '积分兑换'], ['points.plaza', '礼品详情'], ['profile', '账号设置'],
        ['home.reminders', '会议详情'], ['home.ranking', '业绩详情']
      ];
      for (var i = 0; i < groups.length; i++) {
        if (state.route.indexOf(groups[i][0]) === 0) { t = groups[i][1]; break; }
      }
    }
    t = t || (ROUTES[state.route] ? '详情' : '海涛团队订货系统');
    return '<div class="appbar"><div class="back" data-back>‹</div><h2>' + esc(t) + '</h2><div class="act" data-nav="home">⌂</div></div>';
  }
  function tabbar() {
    var tabs = [
      { k: 'home', t: '工作台', ic: '<path d="M3 10l9-7 9 7v10H3z"/>' },
      { k: 'plaza', t: '购物广场', ic: '<path d="M4 7h16M4 12h16M4 17h10"/>' },
      { k: 'customers', t: '客户', ic: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>' },
      { k: 'points', t: '积分', ic: '<path d="M12 2l2.4 6.6L21 9l-4.8 4.2L18 21l-6-3.6L6 21l1.8-7.8L3 9l6.6-.4z"/>' },
      { k: 'profile', t: '我的', ic: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2"/>' }
    ];
    return '<div class="tabbar">' + tabs.map(function (x) {
      var active = state.tab === x.k || (x.k === 'home' && state.route.indexOf('home') === 0) ||
        (x.k === 'plaza' && (state.route.indexOf('plaza') === 0 || state.route.indexOf('cart') === 0 || state.route.indexOf('orders') === 0)) ||
        (x.k === 'customers' && state.route.indexOf('customers') === 0) ||
        (x.k === 'points' && state.route.indexOf('points') === 0) ||
        (x.k === 'profile' && state.route.indexOf('profile') === 0);
      return '<div class="tb ' + (active ? 'on' : '') + '" data-tab="' + x.k + '"><svg viewBox="0 0 24 24">' + x.ic + '</svg><span>' + x.t + '</span></div>';
    }).join('') + '</div>';
  }

  function bindCommon() {
    app.querySelectorAll('[data-tab]').forEach(function (el) {
      el.onclick = function () { state.tab = el.dataset.tab; nav(el.dataset.tab); };
    });
    app.querySelectorAll('[data-nav]').forEach(function (el) {
      el.onclick = function () { var p = el.dataset.nav.split('?'); nav(p[0], p[1] ? parseParams(p[1]) : {}); };
    });
    var customerSwitchTrigger = app.querySelector('[data-customer-switch-trigger]');
    var customerSwitchMenu = document.getElementById('customer-switch-popover');
    function closeCustomerSwitch() {
      if (!customerSwitchMenu) return;
      if (customerSwitchMenu.matches && customerSwitchMenu.matches(':popover-open')) customerSwitchMenu.hidePopover();
      customerSwitchMenu.classList.remove('open');
      if (customerSwitchTrigger) customerSwitchTrigger.setAttribute('aria-expanded', 'false');
    }
    if (customerSwitchTrigger && customerSwitchMenu) {
      customerSwitchTrigger.onclick = function (e) {
        e.preventDefault(); e.stopPropagation();
        var isOpen = customerSwitchMenu.matches && customerSwitchMenu.matches(':popover-open');
        if (isOpen) { closeCustomerSwitch(); return; }
        var rect = customerSwitchTrigger.getBoundingClientRect();
        customerSwitchMenu.style.top = Math.round(rect.bottom + 8) + 'px';
        customerSwitchMenu.style.right = Math.max(10, Math.round(window.innerWidth - rect.right)) + 'px';
        customerSwitchMenu.style.left = 'auto';
        if (typeof customerSwitchMenu.showPopover === 'function') customerSwitchMenu.showPopover();
        else customerSwitchMenu.classList.add('open');
        customerSwitchTrigger.setAttribute('aria-expanded', 'true');
      };
      app.querySelectorAll('[data-customer-switch-view]').forEach(function (item) {
        item.onclick = function (e) {
          e.preventDefault(); e.stopPropagation();
          var value = item.getAttribute('data-customer-switch-view');
          closeCustomerSwitch();
          if (value === '__manager__') switchSalesmanView();
          else switchAccount(value);
        };
      });
      var register = customerSwitchMenu.querySelector('[data-customer-switch-register]');
      if (register) register.onclick = function (e) {
        e.preventDefault();
        e.stopPropagation();
        closeCustomerSwitch();
        nav('customers.register.detail', { mode: 'new' });
      };
    }
    app.onclick = function (e) {
      var back = e.target.closest && e.target.closest('[data-back]');
      if (back) { e.preventDefault(); goBack(); return; }
      var switcher = e.target.closest && e.target.closest('[data-account-switch]');
      if (switcher) { e.preventDefault(); openAccountSwitcher(); return; }
      var useAccount = e.target.closest && e.target.closest('[data-use-account]');
      if (useAccount) { e.preventDefault(); switchAccount(useAccount.getAttribute('data-use-account')); return; }
      var cat = e.target.closest && e.target.closest('[data-cat]');
      if (cat) {
        e.preventDefault();
        state.filterCat = cat.getAttribute('data-cat');
        nav('plaza.category', { cat: state.filterCat });
      }
    };
  }
  function visitReminderItems() {
    return myTasks().filter(function (task) { return task.status === '待执行'; }).map(function (task) {
      var planned = task.scheduledAt ? task.scheduledAt.replace('T', ' ') : (task.date || '未设置时间');
      var overdue = planned < (S.today() + ' ' + new Date().toTimeString().slice(0, 5));
      return {
        id: task.id, overdue: overdue, title: task.title,
        text: (overdue ? '已到拜访时间 · ' : '待拜访 · ') + task.title + ' · ' + (task.customer || '') + ' · 计划 ' + planned + (task.note ? ' · ' + task.note : ''),
        route: 'home.tasks.detail?id=' + encodeURIComponent(task.id)
      };
    });
  }
  function meetingReminderItems() {
    var user = S.find('users', state.user) || {};
    var areas = authorizedAreas();
    return S.get('meetingReminders').filter(function (meeting) {
      if (meeting.status !== 'SENT') return false;
      if (String(meeting.time || '').slice(0, 10) < S.today()) return false;
      var scope = String(meeting.scope || '');
      return !scope || scope === '全员' || scope === '全部' || scope.indexOf(user.county || '') >= 0 ||
        areas.some(function (area) { return scope.indexOf(area) >= 0; });
    }).sort(function (a, b) { return String(a.time || '').localeCompare(String(b.time || '')); }).map(function (meeting) {
      return {
        id: meeting.id,
        text: meeting.title + ' · ' + meeting.topic + ' · 开会时间 ' + meeting.time + ' · ' + meeting.scope,
        route: 'home.reminders.detail?id=' + encodeURIComponent(meeting.id)
      };
    });
  }
  function reminderTrack(items, lane) {
    if (!items.length) {
      return '<span class="salesman-reminder-empty">' + (lane === 'visit' ? '暂无待拜访任务' : '暂无开会提醒') + '</span>';
    }
    var render = function (item, duplicate) {
      return '<button type="button" class="salesman-reminder-item ' + lane + (item.overdue ? ' overdue' : '') + '" data-nav="' + esc(item.route) + '" aria-hidden="' + (duplicate ? 'true' : 'false') + '">' +
        '<span>' + esc(item.text) + '</span></button>';
    };
    var html = items.map(function (item) { return render(item, false); }).join('');
    if (items.length > 1) html += items.map(function (item) { return render(item, true); }).join('');
    return '<div class="salesman-reminder-track ' + (items.length > 1 ? 'scrolling' : '') + '">' + html + '</div>';
  }
  function salesmanReminderDock() {
    var visits = visitReminderItems();
    var meetings = meetingReminderItems();
    if (!visits.length && !meetings.length) return '';
    var paused = !!state.tickerPaused.reminders;
    return '<div class="salesman-reminder-dock' + (paused ? ' paused' : '') + '" role="region" aria-label="业务员提醒">' +
      '<div class="salesman-reminder-content">' +
        '<div class="salesman-reminder-row visit"><span class="salesman-reminder-label">📋 拜访提醒</span><div class="salesman-reminder-viewport">' + reminderTrack(visits, 'visit') + '</div></div>' +
        '<div class="salesman-reminder-row meeting"><span class="salesman-reminder-label">📢 开会提醒</span><div class="salesman-reminder-viewport">' + reminderTrack(meetings, 'meeting') + '</div></div>' +
      '</div>' +
      '<button type="button" class="salesman-reminder-pause" id="salesman-reminder-pause" aria-pressed="' + (paused ? 'true' : 'false') + '">' + (paused ? '▶' : 'Ⅱ') + '</button>' +
    '</div>';
  }
  function bindSalesmanReminderPause() {
    var dock = app.querySelector('.salesman-reminder-dock');
    var button = document.getElementById('salesman-reminder-pause');
    if (!dock || !button) return;
    button.onclick = function () {
      state.tickerPaused.reminders = !state.tickerPaused.reminders;
      dock.classList.toggle('paused', state.tickerPaused.reminders);
      button.textContent = state.tickerPaused.reminders ? '▶' : 'Ⅱ';
      button.setAttribute('aria-pressed', state.tickerPaused.reminders ? 'true' : 'false');
    };
  }
  function parseParams(s) {
    var o = {}; s.split('&').forEach(function (kv) { var a = kv.split('='); o[a[0]] = decodeURIComponent(a[1] || ''); }); return o;
  }

  /* ================= 登录/注册 ================= */
  function renderLogin() {
    app.innerHTML = '<div class="login-wrap"><div style="text-align:center;margin-bottom:26px">' +
      '<div style="width:58px;height:58px;border-radius:17px;background:linear-gradient(135deg,#F5E6B8,#C9A84C);display:grid;place-items:center;margin:0 auto 12px;color:#134E4A;font-size:23px;font-weight:800;box-shadow:0 10px 30px rgba(0,0,0,.2)">海</div>' +
      '<h1 style="font-size:23px">海涛团队订货系统</h1><p style="font-size:12px;opacity:.75;margin-top:5px">专业 · 可信 · 有温度</p></div>' +
      '<div class="login-card"><div class="seg"><button class="on" data-login-tab="in">账号登录</button><button data-login-tab="up">注册申请</button></div>' +
      '<div id="login-body"></div></div>' +
      '<div style="margin-top:18px;font-size:11px;opacity:.6">请使用管理员审核通过的县区经理账号登录</div></div>';
    function showLogin() {
      document.getElementById('login-body').innerHTML =
        '<div class="field"><label>登录账号</label><input class="input" id="lg-user" placeholder="请输入手机号或账号"></div>' +
        '<div class="field"><label>密码</label><input class="input" id="lg-pwd" type="password" placeholder="请输入密码"></div>' +
        '<button class="btn primary block lg mt4" id="lg-btn">登 录</button>' +
        '<div class="small muted center mt3">注册无需手机验证码 · 提交后进入待审核</div>';
      document.getElementById('lg-btn').onclick = function () {
        var u = document.getElementById('lg-user').value.trim(), p = document.getElementById('lg-pwd').value;
        loginAs(u, p);
      };
    }
    function showRegister() {
      document.getElementById('login-body').innerHTML =
        '<div class="field"><label>姓名<span class="req">*</span></label><input class="input" id="rg-name" placeholder="请输入真实姓名"></div>' +
        '<div class="form-grid"><div class="field"><label>登录账号<span class="req">*</span></label><input class="input" id="rg-user" placeholder="设置登录账号"></div>' +
        '<div class="field"><label>密码<span class="req">*</span></label><input class="input" id="rg-pwd" type="password" placeholder="设置密码"></div></div>' +
        '<div class="form-grid"><div class="field"><label>所属县区<span class="req">*</span></label><select class="select" id="rg-county"><option value="">请选择所属县区</option>' + S.countyGroups().map(function (group) {
          return '<optgroup label="承德市 · ' + esc(group.group) + '">' + group.items.map(function (county) {
            return '<option value="' + esc(county.name) + '">' + esc(county.name) + '</option>';
          }).join('') + '</optgroup>';
        }).join('') + '</select></div>' +
        '<div class="field"><label>联系电话<span class="req">*</span></label><input class="input" id="rg-phone" inputmode="tel" placeholder="11 位手机号"></div></div>' +
        '<button class="btn primary block lg mt3" id="rg-btn">提交注册申请</button>' +
        '<div class="small muted center mt2">无需短信验证码 · 提交后等待管理员审核</div>';
      document.getElementById('rg-btn').onclick = function () {
        var button = document.getElementById('rg-btn');
        var name = document.getElementById('rg-name').value.trim();
        var user = document.getElementById('rg-user').value.trim();
        var password = document.getElementById('rg-pwd').value;
        var county = document.getElementById('rg-county').value;
        var phone = document.getElementById('rg-phone').value.trim();
        if (!name || !user || !county || !phone) { S.toast('请填写姓名、登录账号、所属县区和手机号', 'err'); return; }
        if (!/^[A-Za-z0-9_.-]{3,32}$/.test(user)) { S.toast('登录账号需为 3-32 位字母、数字、点、横线或下划线', 'err'); return; }
        if (!/^1[3-9]\d{9}$/.test(phone)) { S.toast('请输入正确的 11 位手机号', 'err'); return; }
        if (password.length < 10) { S.toast('密码至少 10 位', 'err'); return; }
        var payload = { username: user, name: name, password: password, county: county, phone: phone, team: '新团队' };
        function submitted(registration) {
          U.modal({ title: '注册申请已提交到管理员后台', body: '<div style="font-size:13px;line-height:1.8">申请编号：<b>' + esc((registration && registration.id) || '已生成') + '</b><br>申请状态：<span class="badge warn">待审核</span><br>管理员端的注册审核菜单会显示该申请，并已写入工作日志。</div>' });
          showLogin();
        }
        if (location.protocol !== 'file:' && window.__ACTIONS__ && window.__ACTIONS__.registerSalesman) {
          button.disabled = true;
          button.textContent = '正在提交到管理员后台…';
          window.__ACTIONS__.registerSalesman(payload).then(function (result) {
            submitted(result.registration);
          }).catch(function (error) {
            button.disabled = false;
            button.textContent = '提交注册申请';
            S.toast(error.message || '注册申请提交失败', 'err');
          });
          return;
        }
        S.insert('registrations', Object.assign({ status: 'PENDING', submittedAt: S.today(), note: '' }, payload));
        submitted();
      };
    }
    app.querySelectorAll('[data-login-tab]').forEach(function (b) {
      b.onclick = function () {
        app.querySelectorAll('[data-login-tab]').forEach(function (x) { x.classList.remove('on'); });
        b.classList.add('on');
        if (b.dataset.loginTab === 'in') showLogin(); else showRegister();
      };
    });
    showLogin();
  }

  function customerKind(customer) {
    return S.qualificationTypeOf(customer || {}) === 'CLINIC' ? '诊所' : '药店';
  }

  function customerSwitchPopover() {
    var accounts = activeAccounts();
    var current = currentAccount();
    return '<div id="customer-switch-popover" class="customer-switch-popover" popover="auto">' +
      '<div class="customer-switch-title"><b>客户切换</b><span>已审核通过的药店 / 诊所</span></div>' +
      '<div class="customer-switch-list">' +
        '<button type="button" class="customer-switch-option ' + (isSalesmanView() ? 'on' : '') + '" data-customer-switch-view="__manager__">' +
          '<span class="customer-switch-option-icon">👤</span><span class="grow"><b>县区经理主页</b><small>查看名下全部客户、订单和地区业绩</small></span>' +
          '<span class="customer-switch-check">' + (isSalesmanView() ? '当前' : '进入') + '</span></button>' +
        accounts.map(function (account) {
          var customer = S.find('customers', account.customerId) || {};
          var selected = !isSalesmanView() && current && current.id === account.id;
          return '<button type="button" class="customer-switch-option ' + (selected ? 'on' : '') + '" data-customer-switch-view="' + esc(account.id) + '">' +
            '<span class="customer-switch-option-icon">' + (customerKind(customer) === '诊所' ? '🏥' : '🏪') + '</span>' +
            '<span class="grow"><b>' + esc(customer.name || account.login) + '</b><small>' + customerKind(customer) + ' · ' + esc(account.county) + ' · ' + Number(account.points || 0).toLocaleString() + ' 分</small></span>' +
            '<span class="customer-switch-check">' + (selected ? '当前' : '切换') + '</span></button>';
        }).join('') +
        (accounts.length ? '' : '<div class="customer-switch-empty">暂无已审核通过的药店或诊所</div>') +
      '</div>' +
      '<button type="button" class="customer-switch-register" data-nav="customers.register" data-customer-switch-register>+ 注册新的药店 / 诊所</button>' +
    '</div>';
  }

  /* ================= 工作台 ================= */
  var BUSINESS_QUICK_ENTRIES = [
    { path: 'customers.register', icon: '👤', label: '客户注册', bg: '#E6F5F2' },
    { path: 'customers.license', icon: '📋', label: '客户资质', bg: '#FBF3DF' },
    { path: 'customers', icon: '🏪', label: '客户管理', bg: '#E8F5F1' },
    { path: 'plaza', icon: '💊', label: '购物广场', bg: '#E8F0FC' },
    { path: 'plaza.activity', icon: '🎯', label: '活动政策', bg: '#FBF3DF' },
    { path: 'orders', icon: '📦', label: '订货单', bg: '#E8F0FC' },
    { path: 'home.tasks', icon: '📝', label: '拜访任务', bg: '#F3E9F7' },
    { path: 'points', icon: '⭐', label: '会员积分', bg: '#FBF3DF' },
    { path: 'points.plaza', icon: '🎁', label: '积分广场', bg: '#F3E9F7' },
    { path: 'home.ranking', icon: '🏆', label: '销售排名', bg: '#FBF3DF' }
  ];
  var MESSAGE_QUICK_ENTRIES = [
    { path: 'home.notifications', icon: '🔔', label: '通知中心', bg: '#FCE8E6' },
    { path: 'home.reminders', icon: '📢', label: '开会提醒', bg: '#E6F5F2' },
    { path: 'profile.settings', icon: '👤', label: '个人资料', bg: '#F3E9F7' },
    { path: 'profile.security', icon: '🔐', label: '账号安全', bg: '#E8F0FC' },
    { path: 'profile.register', icon: '📄', label: '注册申请', bg: '#FBF3DF' },
    { path: 'profile.help', icon: '❓', label: '帮助说明', bg: '#E6F5F2' }
  ];
  function quickEntryGrid(items) {
    return '<div class="quick">' + items.map(function (item) {
      return qItem(item.path, item.icon, item.label, item.bg);
    }).join('') + '</div>';
  }
  function pageQuickEntries() {
    var total = BUSINESS_QUICK_ENTRIES.length + MESSAGE_QUICK_ENTRIES.length;
    return '<div class="mobile-scroll"><div class="hero" style="padding:20px 18px 26px">' +
      '<div class="small" style="opacity:.82">工作台快捷功能</div>' +
      '<div style="font-size:21px;font-weight:750;margin-top:5px">全部快捷入口</div>' +
      '<div class="small" style="opacity:.82;margin-top:6px">共 ' + total + ' 项，点击即可进入对应功能</div></div>' +
      '<div class="sec"><div class="sec-h"><div class="sec-t">业务办理</div><span class="small muted">' + BUSINESS_QUICK_ENTRIES.length + ' 项</span></div>' +
      quickEntryGrid(BUSINESS_QUICK_ENTRIES) + '</div>' +
      '<div class="sec"><div class="sec-h"><div class="sec-t">消息与账户</div><span class="small muted">' + MESSAGE_QUICK_ENTRIES.length + ' 项</span></div>' +
      quickEntryGrid(MESSAGE_QUICK_ENTRIES) + '</div></div>';
  }
  function pageHome() {
    var me = S.find('users', state.user) || S.get('users')[0];
    var account = currentAccount();
    var accountCustomer = currentCustomer();
    var storeView = !isSalesmanView() && account && accountCustomer;
    var allMyOrders = S.get('orders').filter(function (o) { return o.salesman === me.username; });
    var myOrders = isSalesmanView() ? allMyOrders : allMyOrders.filter(function (o) { return account && o.customerId === account.customerId; });
    var sales = myOrders.filter(function (o) { return String(o.createdAt || '').slice(0, 10) === S.today() && o.status !== 'REJECTED'; }).reduce(function (s, o) { return s + o.payable; }, 0);
    var toFulfill = myOrders.filter(function (o) { return o.status === 'REGISTERED' || o.status === 'APPROVED'; }).length;
    var notifications = S.get('notifications').filter(function (n) { return n.userId === state.user || n.userId === 'salesman'; });
    var unread = notifications.filter(function (n) { return !n.read; }).length;
    var approvedNotice = notifications.filter(function (n) { return !n.read && n.type === 'CUSTOMER_APPROVED'; })[0];
    var myCustomers = S.get('customers').filter(function (c) { return c.owner === me.username; });
    var myPoints = isSalesmanView()
      ? activeAccounts().reduce(function (sum, a) { return sum + Number(a.points || 0); }, 0)
      : (account ? Number(account.points || 0) : 0);
    var regionSummary = isSalesmanView() ? rankingSummary('全部', S.today(-30), S.today()) : null;
    var myRank = regionSummary ? regionSummary.rows.filter(function (r) { return r.salesman === state.user; })[0] : null;
    var activePromotions = S.get('promotions').filter(function (m) {
      return m.status === 'ACTIVE' && (!m.start || m.start <= S.today()) && (!m.end || m.end >= S.today());
    });
    return '<div class="mobile-scroll"><div class="hero"><div class="row between">' +
      '<div class="grow"><div class="small" style="opacity:.8">' + (storeView ? customerKind(accountCustomer) + '当前界面' : '早上好，欢迎回来') + '</div>' +
      '<div class="hero-account-title">' + esc(storeView ? accountCustomer.name : me.name + ' · 县区经理') + '</div></div>' +
      '<div class="row hero-actions"><button type="button" class="customer-switch-trigger" data-customer-switch-trigger aria-haspopup="listbox" aria-expanded="false">' +
      '<span>客户切换</span><b>⌄</b></button><div class="bell" data-nav="home.notifications">' +
      '<svg viewBox="0 0 24 24"><path d="M18 8a6 6 0 1 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></svg>' +
      (unread ? '<span class="dot pulse" style="position:absolute;top:8px;right:8px;background:#F47067;border:2px solid #115E59"></span>' : '') + '</div></div></div>' +
      '<div class="row mt3" style="gap:8px"><span class="badge" style="background:rgba(255,255,255,.16);color:#fff">📍 ' + esc(storeView ? accountCustomer.county : authorizedRegion()) + '</span>' +
      '<span class="badge" style="background:rgba(255,255,255,.16);color:#fff">' + (storeView ? '⭐ 当前积分 ' + Number(account.points || 0).toLocaleString() : '📋 今日拜访 ' + S.get('tasks').filter(function (t) { return t.status === '待执行'; }).length) + '</span></div></div>' +
      customerSwitchPopover() +
      '<div class="kpi-wrap"><div class="kpi" data-nav="home.ranking"><div class="lb">今日订货额</div><div class="vl"><span class="counter" data-to="' + Math.round(sales) + '">0</span></div></div>' +
      '<div class="kpi" data-nav="orders"><div class="lb">已提交订货单</div><div class="vl"><span class="counter" data-to="' + toFulfill + '">0</span></div></div>' +
      '<div class="kpi gold" data-nav="points"><div class="lb">' + (isSalesmanView() ? '全部药店积分' : '当前药店积分') + '</div><div class="vl"><span class="counter" data-to="' + myPoints + '">0</span></div></div></div>' +
      '<div class="sec"><div class="sec-h"><div class="sec-t">快捷入口</div><span class="sec-more" data-nav="home.quick">全部 ›</span></div>' +
      quickEntryGrid(BUSINESS_QUICK_ENTRIES.slice(0, 4)) + '</div>' +
      (isSalesmanView() ? '<div class="salesman-overview"><div class="salesman-overview-head"><div><div class="small muted">' + esc(authorizedRegion()) + '·县区经理视图</div><h3>全部药店销售概览</h3></div><button class="btn sm" data-account-switch>切换视图</button></div>' +
        '<div class="salesman-overview-grid"><div><span>药店</span><b>' + activeAccounts().length + '</b><small>已审核</small></div><div><span>订单</span><b>' + allMyOrders.length + '</b><small>全部药店</small></div><div><span>地区排名</span><b>' + (myRank ? '第' + myRank.rank + '名' : '—') + '</b><small>共 ' + (regionSummary ? regionSummary.rows.length : 0) + ' 人</small></div></div>' +
        '<button class="btn gold block mt3" data-nav="home.ranking">查看所属地区业绩排名</button></div>' : '') +
      (approvedNotice ? '<div class="approval-result-banner" data-nav="home.notifications"><div class="approval-result-icon">🏪</div><div class="grow"><b>药店注册成功通知</b><div class="small">' + esc(approvedNotice.content) + '</div></div><span>查看 ›</span></div>' : '') +
      homePromotionSlider(activePromotions) +
      '<div class="sec"><div class="sec-h"><div class="sec-t">销售趋势</div><span class="sec-more" data-nav="home.ranking">查看排名 ›</span></div>' +
      '<div class="panel"><div class="panel-body"><div id="mini-chart" style="height:110px;display:flex;align-items:flex-end;gap:6px"></div></div></div></div>' +
      '<div class="sec"><div class="sec-h"><div class="sec-t">近期订货单</div><span class="sec-more" data-nav="orders">全部 ›</span></div>' +
      myOrders.slice(0, 3).map(function (o) {
        return '<div class="list-item" data-nav="orders.detail?id=' + o.id + '"><div class="li-t">' + esc(o.customerName) + orderStateBadge(o.status) + '</div>' +
          '<div class="li-s">' + esc(o.orderNo) + ' · ' + o.items.length + ' 种药品 · ' + esc(o.createdAt) + '</div>' +
          '<div class="li-b"><span class="money" style="color:var(--err)">' + S.money(o.payable) + '</span><span class="small muted">详情 ›</span></div></div>';
      }).join('') + '</div></div>';
  }
  pageHome.after = function () {
    var c = document.getElementById('mini-chart'); if (!c) return;
    var account = currentAccount();
    var rows = [];
    for (var i = 6; i >= 0; i--) {
      var day = S.today(-i);
      var amount = S.get('orders').filter(function (o) {
        return o.salesman === state.user && (isSalesmanView() || (account && o.customerId === account.customerId)) &&
          o.status !== 'REJECTED' && String(o.createdAt || '').slice(0, 10) === day;
      }).reduce(function (sum, o) { return sum + Number(o.payable || 0); }, 0);
      rows.push({ label: day.slice(5), value: amount });
    }
    c.outerHTML = U.barChart(rows, { format: function (v) { return '¥' + Number(v || 0).toLocaleString(); }, note: '近 7 日订货金额' });
  };
  function homePromotionSlider(items) {
    if (!items.length) return '';
    var multiple = items.length > 1;
    function cards() {
      return items.map(function (item) {
        return '<article class="home-promo-scroll-card" data-nav="plaza.activity.detail?id=' + encodeURIComponent(item.id) + '">' +
          '<img class="home-promo-scroll-bg" src="' + esc(U.promotionImage(item)) + '" alt="">' +
          '<div class="home-promo-scroll-overlay"><span class="tag">' + esc(item.type || '活动政策') + '</span>' +
          '<h4>' + esc(item.title) + '</h4><p>' + esc(item.rule || item.summary || '') + '</p></div></article>';
      }).join('');
    }
    if (!multiple) return '<div class="home-promo-scroll single">' + cards() + '</div>';
    return '<div class="home-promo-scroll multiple" aria-label="活动政策滚动展示">' +
      '<div class="home-promo-scroll-track"><div class="home-promo-scroll-group">' + cards() + '</div>' +
      '<div class="home-promo-scroll-group" aria-hidden="true">' + cards() + '</div></div></div>';
  }
  function qItem(path, icon, label, bg) {
    return '<div class="qi" data-nav="' + path + '"><div class="ic" style="background:' + bg + '">' + icon + '</div><span>' + label + '</span></div>';
  }

  /* ================= 排名 ================= */
  function rankingSource() {
    var areas = authorizedAreas();
    var users = S.get('regionalSalesmen');
    var orders = S.get('regionalOrders');
    if (!Array.isArray(users)) {
      users = S.get('users').filter(function (u) { return (!u.role || u.role === 'salesman') && areas.indexOf(u.county) >= 0; });
    }
    if (!Array.isArray(orders)) {
      orders = S.get('orders').filter(function (o) { return areas.indexOf(o.county) >= 0; });
    }
    return { users: users, orders: orders };
  }
  function rankingSummary(area, start, end) {
    var source = rankingSource();
    var areas = authorizedAreas();
    var users = source.users.filter(function (u) { return areas.indexOf(u.county) >= 0; });
    var userMap = {};
    users.forEach(function (u) {
      userMap[u.username] = {
        salesman: u.username, name: u.name, county: u.county, team: u.team || '',
        status: u.status || 'ACTIVE', orders: 0, amount: 0, isSelf: u.username === state.user
      };
    });
    var orders = source.orders.filter(function (o) {
      return !!userMap[o.salesman] && (!area || area === '全部' || o.county === area) &&
        (!start || String(o.createdAt || '').slice(0, 10) >= start) &&
        (!end || String(o.createdAt || '').slice(0, 10) <= end);
    });
    orders.forEach(function (o) {
      if (o.status === 'REJECTED') return;
      var row = userMap[o.salesman];
      row.orders++;
      row.amount += Number(o.payable || 0);
    });
    var rows = Object.keys(userMap).map(function (k) { return userMap[k]; })
      .sort(function (a, b) { return b.amount - a.amount || b.orders - a.orders || a.name.localeCompare(b.name); });
    rows.forEach(function (r, i) { r.rank = i + 1; });
    var counties = areas.map(function (county) {
      var staff = users.filter(function (u) { return u.county === county; });
      var countyOrders = orders.filter(function (o) { return o.county === county && o.status !== 'REJECTED'; });
      return {
        county: county, salesmen: staff.length, orders: countyOrders.length,
        amount: countyOrders.reduce(function (sum, o) { return sum + Number(o.payable || 0); }, 0)
      };
    });
    return {
      rows: rows, counties: counties, orders: orders,
      totalAmount: rows.reduce(function (sum, r) { return sum + r.amount; }, 0),
      totalOrders: rows.reduce(function (sum, r) { return sum + r.orders; }, 0)
    };
  }
  function pageRanking() {
    var start = S.today(-30), end = S.today();
    var summary = rankingSummary('全部', start, end);
    return '<div class="mobile-scroll"><div class="panel mt3"><div class="panel-body">' +
      '<div class="field"><label>授权区域筛选</label><select class="select" id="rank-county"><option>全部</option>' + authorizedAreas().map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('') + '</select></div>' +
      '<div class="form-grid"><div class="field"><label>开始日期</label><input class="input" type="date" id="rank-start" value="' + start + '"></div>' +
      '<div class="field"><label>结束日期</label><input class="input" type="date" id="rank-end" value="' + end + '"></div></div>' +
      '<div class="small muted">当前统计范围：' + esc(authorizedRegion()) + '全部授权区县和全部县区经理</div></div></div>' +
      '<div class="panel mt3"><div class="panel-head"><h3>县区经理销售排名柱状图</h3><span class="small muted" id="rank-scope">全部</span></div><div class="panel-body">' +
      '<div class="row between mb3" id="rank-summary">' + rankSummary(summary) + '</div><div id="rank-chart">' + rankChart(summary.rows) + '</div></div></div>' +
      '<div class="panel mt3"><div class="panel-head"><h3>县区销售情况</h3><span class="small muted">授权区域</span></div><div class="panel-body"><div id="county-chart">' + countyChart(summary.counties) + '</div><div class="mt3" id="county-list">' + countyCards(summary.counties) + '</div></div></div>' +
      '<div class="sec"><div class="sec-t">县区经理排名</div><div id="rank-list">' + rankCards(summary.rows) + '</div></div></div>';
  }
  pageRanking.after = function () {
    function upd() {
      var c = document.getElementById('rank-county'), s = document.getElementById('rank-start'), e = document.getElementById('rank-end');
      if (!c) return;
      var summary = rankingSummary(c.value, s.value, e.value);
      document.getElementById('rank-scope').textContent = c.value === '全部' ? '全部' : c.value;
      document.getElementById('rank-summary').innerHTML = rankSummary(summary);
      document.getElementById('rank-chart').innerHTML = rankChart(summary.rows);
      document.getElementById('county-chart').innerHTML = countyChart(summary.counties);
      document.getElementById('county-list').innerHTML = countyCards(summary.counties);
      document.getElementById('rank-list').innerHTML = rankCards(summary.rows);
      bindCommon();
    }
    ['rank-county', 'rank-start', 'rank-end'].forEach(function (id) { var el = document.getElementById(id); if (el) el.onchange = upd; });
  };
  function rankSummary(summary) {
    return '<div><div class="small muted">参与排名</div><div style="font-size:18px;font-weight:750">' + summary.rows.length + ' 名县区经理</div></div>' +
      '<div class="right"><div class="small muted">合计 ' + summary.totalOrders + ' 单</div><div class="money" style="font-size:18px">' + S.money(summary.totalAmount) + '</div></div>';
  }
  function rankChart(rows) {
    return U.barChart(rows.map(function (r, i) {
      return { label: r.name, value: r.amount, accent: i === 0 };
    }), { format: function (v) { return '¥' + Number(v || 0).toLocaleString(); }, note: '授权区域县区经理销售额对比' });
  }
  function countyChart(counties) {
    return U.barChart(counties.map(function (c) {
      return { label: c.county.replace(/族|自治县|区|县|市/g, '').slice(0, 4), value: c.amount };
    }), { format: function (v) { return '¥' + Number(v || 0).toLocaleString(); }, note: '各授权区县销售额对比' });
  }
  function countyCards(counties) {
    return '<div class="ranking-county-grid">' + counties.map(function (c) {
      return '<div class="ranking-county-card"><div><b>' + esc(c.county) + '</b><div class="small muted">' + c.salesmen + ' 名县区经理 · ' + c.orders + ' 单</div></div><span class="money">' + S.money(c.amount) + '</span></div>';
    }).join('') + '</div>';
  }
  function rankCards(rows) {
    if (!rows.length) return '<div class="empty">暂无数据</div>';
    var max = rows[0].amount || 1;
    return rows.map(function (r, i) {
      return '<div class="list-item" data-nav="home.ranking.detail?user=' + encodeURIComponent(r.salesman) + '">' +
        '<div class="li-t"><span class="badge ' + (i === 0 ? 'gold' : 'muted') + '">' + (i + 1) + '</span> ' + esc(r.name) +
        (r.isSelf ? '<span class="badge info">我的业绩</span>' : '') + (r.status === 'ACTIVE' ? '' : '<span class="badge muted">已停用</span>') + '</div>' +
        '<div class="li-s">' + esc(r.county) + ' · ' + esc(r.team) + ' · ' + r.orders + ' 单</div>' +
        '<div class="progress mt2"><i style="width:' + (r.amount / max * 100) + '%"></i></div>' +
        '<div class="li-b"><span class="money">' + S.money(r.amount) + '</span><span class="small muted">查看明细 ›</span></div></div>';
    }).join('');
  }
  function pageRankingDetail() {
    var u = state.params.user;
    var summary = rankingSummary('全部');
    var r = summary.rows.filter(function (x) { return x.salesman === u; })[0] || { salesman: u, name: u, county: '—', team: '', orders: 0, amount: 0, rank: '—', status: '—' };
    var regionalOrders = summary.orders.filter(function (o) { return o.salesman === u; });
    var ownOrders = S.get('orders').filter(function (o) { return o.salesman === u; });
    var orders = u === state.user && ownOrders.length ? ownOrders : regionalOrders;
    var trend = [];
    for (var i = 6; i >= 0; i--) {
      var day = S.today(-i);
      var amount = orders.filter(function (o) {
        return o.status !== 'REJECTED' && String(o.createdAt || o.paidAt).slice(0, 10) === day;
      }).reduce(function (sum, o) { return sum + Number(o.payable || 0); }, 0);
      trend.push({ label: day.slice(5), value: amount });
    }
    return '<div class="mobile-scroll mt3">' + U.detail([
      { label: '县区经理', value: r.name }, { label: '所属县区', value: r.county },
      { label: '区域排名', value: '第 ' + r.rank + ' 名' }, { label: '账号状态', value: r.status === 'ACTIVE' ? '在职' : '已停用' },
      { label: '订货单', value: r.orders + ' 单' }, { label: '订货金额', value: S.money(r.amount) }
    ]) + '<div class="sec"><div class="sec-t">近 7 日订货额</div><div class="panel"><div class="panel-body">' +
      U.barChart(trend, { format: function (v) { return '¥' + Number(v || 0).toLocaleString(); } }) + '</div></div></div>' +
      '<div class="sec"><div class="sec-t">' + (u === state.user ? '我的订单明细' : '业务成交摘要') + '</div><div class="mt2">' +
      (u === state.user
        ? orders.map(function (o) { return '<div class="list-item"><div class="li-t">' + esc(o.customerName) + orderStateBadge(o.status) + '</div><div class="li-s">' + esc(o.orderNo) + ' · ' + esc(o.createdAt) + '</div><div class="li-b"><span class="money">' + S.money(o.payable) + '</span></div></div>'; }).join('')
        : orders.map(function (o) { return '<div class="list-item"><div class="li-t">' + esc(o.county) + orderStateBadge(o.status) + '</div><div class="li-s">' + esc(String(o.createdAt || '').slice(0, 10)) + ' · 客户信息已按权限隐藏</div><div class="li-b"><span class="money">' + S.money(o.payable) + '</span></div></div>'; }).join('')) +
      (orders.length ? '' : '<div class="empty">暂无成交记录</div>') +
      '</div></div></div>';
  }

  /* ================= 会议提醒 / 通知 ================= */
  function pageReminders() {
    return '<div class="mobile-scroll mt3">' + S.get('meetingReminders').map(function (m) {
      return '<div class="list-item" data-nav="home.reminders.detail?id=' + m.id + '"><div class="li-t">' + esc(m.title) + S.statusBadge(m.status) + '</div>' +
        '<div class="li-s">' + esc(m.topic) + ' · ' + esc(m.time) + '<br>接收范围：' + esc(m.scope) + '</div></div>';
    }).join('') + '</div>';
  }
  function pageReminderDetail() {
    var m = S.find('meetingReminders', state.params.id); if (!m) return '<div class="empty">提醒不存在</div>';
    return '<div class="mobile-scroll mt3">' + U.detail([
      { label: '主题', value: m.topic }, { label: '标题', value: m.title }, { label: '会议时间', value: m.time },
      { label: '接收范围', value: m.scope }, { label: '状态', value: m.status, raw: true, render: S.statusBadge(m.status) },
      { label: '内容', value: m.content, full: true }
    ]) + '</div>';
  }
  function pageNotifications() {
    var ns = S.get('notifications').filter(function (n) { return n.userId === 'salesman' || n.userId === state.user; });
    var kinds = {
      CUSTOMER_APPROVED: { icon: '🏪', label: '药店审核', cls: 'approval' },
      MEETING: { icon: '📢', label: '会议提醒', cls: 'meeting' },
      ACTIVITY: { icon: '🎯', label: '活动通知', cls: 'activity' },
      ORDER: { icon: '📦', label: '订单通知', cls: 'order' },
      POINTS: { icon: '⭐', label: '积分通知', cls: 'points' },
      TASK: { icon: '📋', label: '拜访任务', cls: 'task' },
      TASK_REVIEW: { icon: '✅', label: '任务审核', cls: 'approval' },
      ACCOUNT: { icon: '✅', label: '账号通知', cls: 'account' }
    };
    return '<div class="mobile-scroll mt3">' + ns.map(function (n) {
      var kind = kinds[n.type] || { icon: '🔔', label: '系统通知', cls: 'system' };
      return '<div class="list-item notification-item notification-' + kind.cls + '" data-notification-type="' + esc(n.type) + '" data-read="' + n.id + '">' +
        '<div class="li-t"><span class="notification-icon">' + kind.icon + '</span><span class="grow">' + (n.read ? '' : '<span class="dot pulse"></span>') + esc(n.title) + '</span><span class="badge ' + (kind.cls === 'approval' ? 'ok' : 'muted') + '">' + esc(kind.label) + '</span></div>' +
        '<div class="li-s">' + esc(n.content) + '</div><div class="small muted mt2">' + esc(n.createdAt) + '</div></div>';
    }).join('') + '<div class="sec"><span class="sec-more" data-nav="home.reminders">查看历史会议提醒 ›</span></div></div>';
  }
  pageNotifications.after = function () {
    app.querySelectorAll('[data-read]').forEach(function (el) {
      el.onclick = function () {
        var n = S.find('notifications', el.dataset.read);
        if (!n || n.read) return;
        if (location.protocol !== 'file:' && window.__ACTIONS__) {
          window.__ACTIONS__.readNotification(n.id).then(function () {
            window.__STORE_SILENT__ = true;
            S.update('notifications', n.id, { read: true });
            window.__STORE_SILENT__ = false;
            render();
          }).catch(function (e) { S.toast(e.message || '通知状态更新失败', 'err'); });
        } else {
          S.update('notifications', n.id, { read: true }); render();
        }
      };
    });
  };
  function visitStatusBadge(status) {
    if (status === '待执行') return '<span class="badge warn">待执行</span>';
    if (status === '待审核') return '<span class="badge info">待管理员审核</span>';
    if (status === '已完成') return '<span class="badge ok">已完成</span>';
    return S.statusBadge(status);
  }
  function taskDateValue(value) {
    if (!value) return null;
    var date = new Date(String(value).replace(' ', 'T'));
    return Number.isFinite(date.getTime()) ? date : null;
  }
  function localDayKey(date) {
    if (!date) return '';
    var pad = function (value) { return String(value).padStart(2, '0'); };
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }
  function taskSubmissionBlockReason(task) {
    var now = new Date();
    var assigned = taskDateValue(task.assignedAt);
    if (assigned && localDayKey(assigned) !== localDayKey(now)) {
      return '拜访汇报只能在任务发布当天提交';
    }
    var scheduled = taskDateValue(task.scheduledAt || task.date);
    if (scheduled && now.getTime() < scheduled.getTime()) {
      return '尚未到达管理员指定的到店时间，不能提前汇报';
    }
    return '';
  }
  function myTasks() {
    return S.get('tasks').filter(function (task) { return task.owner === state.user; })
      .sort(function (a, b) { return String(a.scheduledAt || a.date || '').localeCompare(String(b.scheduledAt || b.date || '')); });
  }
  function pageTasks() {
    var tasks = myTasks();
    return '<div class="mobile-scroll mt3">' +
      (tasks.length ? tasks.map(function (task) {
        var photos = Array.isArray(task.photos) ? task.photos.length : 0;
        return '<button class="list-item" data-nav="home.tasks.detail?id=' + encodeURIComponent(task.id) + '" style="width:100%;text-align:left;height:auto;display:block;margin-bottom:10px">' +
          '<div class="li-t">' + esc(task.title) + visitStatusBadge(task.status) + '</div>' +
          '<div class="li-s">' + esc(task.customer || '') + ' · 计划 ' + esc(task.scheduledAt ? task.scheduledAt.replace('T', ' ') : task.date || '') + '<br>' + esc(task.note || task.type || '') + '</div>' +
          (photos ? '<div class="small muted mt2">📷 已上传 ' + photos + ' 张现场照片</div>' : '') +
          '</button>';
      }).join('') : '<div class="empty"><div class="ico">📅</div><div>暂无拜访任务</div></div>') + '</div>';
  }
  function visitPhotoGallery(task) {
    var photos = Array.isArray(task.photos) ? task.photos : [];
    if (!photos.length) return '<div class="small muted mt2">现场照片尚未上传</div>';
    return '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-top:10px">' +
      photos.map(function (photo, index) {
        return '<div data-visit-photo="' + esc(photo.url) + '" style="border-radius:10px;overflow:hidden;border:1px solid var(--line);background:var(--surface)">' +
          '<div data-visit-photo-loading style="height:150px;display:grid;place-items:center;background:var(--surface-variant);font-size:11px;color:var(--muted)">正在加载现场照片…</div>' +
          '<a data-visit-photo-link href="#" target="_blank" rel="noopener" style="display:none">' +
            '<img data-visit-photo-image alt="拜访现场照片' + (index + 1) + '" style="display:block;width:100%;height:150px;object-fit:cover">' +
          '</a>' +
          '<div data-visit-photo-error style="display:none;height:150px;padding:12px;align-items:center;justify-content:center;flex-direction:column;gap:8px;text-align:center;color:var(--err);font-size:11px">' +
            '<div data-visit-photo-error-text>照片加载失败</div><button type="button" class="btn sm" data-visit-photo-retry>重新加载</button></div>' +
          '<div class="small muted" style="padding:6px 8px">现场照片 ' + (index + 1) + '</div></div>';
      }).join('') + '</div>';
  }
  function bindVisitPhotoEvidence() {
    app.querySelectorAll('[data-visit-photo]').forEach(function (container) {
      function load() {
        var source = container.getAttribute('data-visit-photo');
        var loading = container.querySelector('[data-visit-photo-loading]');
        var error = container.querySelector('[data-visit-photo-error]');
        var errorText = container.querySelector('[data-visit-photo-error-text]');
        var link = container.querySelector('[data-visit-photo-link]');
        var image = container.querySelector('[data-visit-photo-image]');
        var retry = container.querySelector('[data-visit-photo-retry]');
        function showError(message) {
          loading.style.display = 'none';
          link.style.display = 'none';
          error.style.display = 'flex';
          errorText.textContent = '照片加载失败：' + (message || '请重新加载');
          retry.onclick = load;
        }
        loading.style.display = 'grid';
        error.style.display = 'none';
        link.style.display = 'none';
        fetch(source, { credentials: 'same-origin', cache: 'no-store' })
          .then(function (response) {
            if (!response.ok) throw new Error('HTTP ' + response.status);
            if ((response.headers.get('content-type') || '').indexOf('image/') !== 0) throw new Error('返回内容不是图片');
            return response.blob();
          })
          .then(function (blob) {
            var objectUrl = URL.createObjectURL(blob);
            image.onload = function () {
              loading.style.display = 'none';
              error.style.display = 'none';
              link.style.display = 'block';
              link.href = objectUrl;
              link.download = '拜访现场照片.jpg';
            };
            image.onerror = function () {
              URL.revokeObjectURL(objectUrl);
              showError('图片解码失败');
            };
            image.src = objectUrl;
          })
          .catch(function (failure) { showError(failure.message); });
      }
      load();
    });
  }
  function pageTaskDetail() {
    var task = S.find('tasks', state.params.id);
    if (!task || task.owner !== state.user) return '<div class="mobile-scroll"><div class="empty"><div class="ico">📅</div><div>该拜访任务不存在或不属于当前账号</div></div></div>';
    var canSubmit = task.status === '待执行';
    var submitBlock = canSubmit ? taskSubmissionBlockReason(task) : '';
    return '<div class="mobile-scroll mt3"><div class="panel"><div class="panel-body">' +
      '<div class="row between"><div><h3 style="font-size:17px">' + esc(task.title) + '</h3><div class="small muted mt1">' + esc(task.type || '到店拜访') + '</div></div>' + visitStatusBadge(task.status) + '</div>' +
      '<div class="mt3" style="line-height:1.9"><b>拜访对象：</b>' + esc(task.customer || '') + '<br>' +
      '<b>计划到达：</b>' + esc(task.scheduledAt ? task.scheduledAt.replace('T', ' ') : task.date || '') + '<br>' +
      (task.assignedAt ? '<b>任务发布时间：</b>' + esc(String(task.assignedAt).replace('T', ' ').slice(0, 19)) + '<br>' : '') +
      '<b>派发要求：</b>' + esc(task.note || '无') + '</div>' +
      (task.report ? '<div class="mt3" style="padding:12px;border-radius:10px;background:var(--surface-variant)"><b>我的汇报</b><div class="small mt2">' + esc(task.report) + '</div></div>' : '') +
      visitPhotoGallery(task) +
      (task.reviewNote ? '<div class="small muted mt3">管理员意见：' + esc(task.reviewNote) + '</div>' : '') +
      '</div></div>' +
      (canSubmit ? '<div class="panel mt3"><div class="panel-body">' +
        '<h3 style="font-size:15px">现场到达确认</h3><div class="small muted mt2">填写本次拜访汇报，并拍摄药店或诊所现场照片。提交后管理员后台即可查看。</div>' +
        '<div class="field mt3"><label>拜访汇报<span class="req">*</span></label><textarea class="textarea" id="task-report" placeholder="请填写店主沟通内容、陈列检查、订货情况、需要跟进的问题等"></textarea></div>' +
        '<div class="field"><label>现场照片<span class="req">*</span></label><label class="btn primary block" style="cursor:pointer">📷 拍照上传<input id="task-photo" type="file" accept="image/*" capture="environment" hidden></label>' +
        '<div id="task-photo-preview" class="task-photo-frame mt2"><div class="task-photo-empty"><span>📷</span><b>现场照片取景区</b><small>点击上方“拍照上传”，拍摄药店或诊所现场</small></div></div>' +
        '<div id="task-photo-status" class="small muted mt2">尚未选择照片</div></div>' +
        (submitBlock ? '<div class="mt3" style="padding:10px 12px;border-radius:10px;background:var(--warn-bg);color:var(--warn);font-size:12px">' + esc(submitBlock) + '</div>' : '') +
        '<button class="btn primary block lg mt3" id="task-submit"' + (submitBlock ? ' disabled' : '') + '>' + (submitBlock ? '暂不能提交' : '确认到达并提交汇报') + '</button>' +
      '</div></div>' : '') + '</div>';
  }
  pageTaskDetail.after = function () {
    bindVisitPhotoEvidence();
    var photoInput = document.getElementById('task-photo');
    var submit = document.getElementById('task-submit');
    if (!photoInput || !submit) return;
    var photoData = '';
    var frame = document.getElementById('task-photo-preview');
    var photoStatus = document.getElementById('task-photo-status');
    function bindDeletePhoto() {
      var remove = document.getElementById('task-photo-remove');
      if (!remove) return;
      remove.onclick = function (event) {
        event.preventDefault();
        event.stopPropagation();
        photoData = '';
        photoInput.value = '';
        frame.classList.remove('has-photo');
        frame.innerHTML = '<div class="task-photo-empty"><span>📷</span><b>现场照片取景区</b><small>点击上方“拍照上传”，拍摄药店或诊所现场</small></div>';
        photoStatus.textContent = '照片已删除，可以重新拍照';
      };
    }
    photoInput.onchange = function () {
      var file = photoInput.files && photoInput.files[0];
      if (!file) return;
      if (!/^image\//.test(file.type || '')) { S.toast('请选择图片文件', 'err'); return; }
      photoStatus.textContent = '正在处理照片…';
      var reader = new FileReader();
      reader.onload = function () {
        var image = new Image();
        image.onload = function () {
          var scale = Math.min(1, 1200 / Math.max(image.width, image.height));
          var canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(image.width * scale));
          canvas.height = Math.max(1, Math.round(image.height * scale));
          var context = canvas.getContext('2d');
          context.fillStyle = '#fff';
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          photoData = canvas.toDataURL('image/jpeg', 0.78);
          frame.classList.add('has-photo');
          frame.innerHTML = '<img src="' + photoData + '" alt="待上传现场照片">' +
            '<button type="button" class="task-photo-remove" id="task-photo-remove" aria-label="删除当前照片">删除照片</button>';
          photoStatus.textContent = '照片已准备好，可提交给管理员；如拍错请点“删除照片”后重拍';
          bindDeletePhoto();
        };
        image.onerror = function () { photoData = ''; photoStatus.textContent = '照片读取失败，请重新拍摄'; };
        image.src = reader.result;
      };
      reader.onerror = function () { photoData = ''; photoStatus.textContent = '照片读取失败，请重新拍摄'; };
      reader.readAsDataURL(file);
    };
    submit.onclick = function () {
      var report = document.getElementById('task-report').value.trim();
      if (report.length < 2) { S.toast('请填写拜访汇报', 'err'); return; }
      if (!photoData) { S.toast('请拍摄并选择现场照片', 'err'); return; }
      var taskId = state.params.id;
      submit.disabled = true;
      submit.textContent = '正在上传并登记…';
      if (location.protocol !== 'file:' && window.__ACTIONS__ && window.__ACTIONS__.submitTaskReport) {
        window.__ACTIONS__.submitTaskReport(taskId, { report: report, photos: [photoData] })
          .then(function (result) {
            window.__STORE_SILENT__ = true;
            S.update('tasks', taskId, result.task || {});
            window.__STORE_SILENT__ = false;
            S.toast('拜访汇报和现场照片已提交管理员后台');
            render();
          }).catch(function (error) {
            submit.disabled = false;
            submit.textContent = '确认到达并提交汇报';
            S.toast(error.message || '提交失败', 'err');
          });
      } else {
        window.__STORE_SILENT__ = true;
        S.update('tasks', taskId, {
          status: '待审核', report: report, photos: [{ url: photoData, fileName: '现场照片.jpg', uploadedAt: S.today() }],
          arrivedAt: new Date().toISOString(), submittedAt: new Date().toISOString()
        });
        window.__STORE_SILENT__ = false;
        S.toast('拜访汇报已登记');
        render();
      }
    };
  };

  /* ================= 购物广场 ================= */
  function pagePlaza() { return plazaBody(state.filterCat || '全部'); }
  function plazaBody(cat) {
    var current = cat || '全部';
    var prods = S.get('products').filter(function (p) { return p.status === 'ACTIVE' && (current === '全部' || p.cat === current); });
    var cats = productCategories(true);
    return '<div class="mobile-scroll"><div class="sec" style="margin-top:12px"><div class="sec-h"><div class="sec-t">购物广场</div><span class="sec-more" data-nav="plaza.activity">活动政策 ›</span></div>' +
      '<div class="row" style="gap:6px;overflow:auto;padding-bottom:4px">' + cats.map(function (c) {
        return '<span class="fchip ' + (current === c ? 'on' : '') + '" data-cat="' + esc(c) + '" aria-pressed="' + (current === c ? 'true' : 'false') + '">' + esc(c) + '</span>';
      }).join('') + '</div><div class="small muted mt2">' + (current === '全部' ? '全部已上架药品' : '当前分类：' + esc(current)) + ' · 共 ' + prods.length + ' 种</div></div>' +
      '<div class="sec" style="margin-top:12px">' + (prods.length ? prods.map(function (p) {
        var promo = S.get('promotions').filter(function (m) { return m.status === 'ACTIVE' && m.productIds.indexOf(p.id) >= 0; })[0];
        return '<div class="pcard" data-product-row data-product-category="' + esc(p.cat) + '" data-nav="plaza.detail?id=' + p.id + '"><div class="pimg">' + (promo ? '<span class="promo">' + esc(promo.type) + '</span>' : '') + S.svgBox(p.img) + '</div>' +
          '<div class="info"><div class="nm">' + esc(p.name) + '</div><div class="sp">' + esc(p.spec) + '</div><div class="og">' + esc(p.cat) + ' · 产地 ' + esc(p.origin) + ' · 库存 ' + p.stock + '</div>' +
          '<div class="bt"><div class="pr"><small>¥</small>' + p.memberPrice.toFixed(2) + '</div>' +
          '<button class="add" data-add="' + p.id + '"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button></div></div></div>';
      }).join('') : '<div class="empty"><div class="ico">💊</div>该分类暂无已上架药品</div>') + '</div>' + cartBar() + '</div>';
  }
  function cartBar() {
    if (isSalesmanView()) {
      return '<div class="cartbar"><div class="cart-ico" data-account-switch>🏪</div><div class="grow"><div class="small muted">县区经理视图</div><div style="font-weight:700">选择药店后可独立选品和提交订货单</div></div><button class="btn primary" data-account-switch>选择药店</button></div>';
    }
    if (!currentAccount()) return '';
    var items = S.getCart(cartOwner());
    var n = items.reduce(function (s, i) { return s + i.qty; }, 0);
    var total = items.reduce(function (s, i) { var p = S.find('products', i.productId); return s + (p ? p.memberPrice * i.qty : 0); }, 0);
    return '<div class="cartbar"><div class="cart-ico" data-nav="cart">' + S.svgBox('A').replace('width="30" height="36"', 'width="21" height="25"') +
      '<span class="n">' + n + '</span></div><div class="grow"><div class="small muted">购物车合计（' + n + ' 件）</div><div style="color:var(--err);font-weight:750;font-size:17px">' + S.money(total) + '</div></div>' +
      '<button class="btn primary" data-nav="cart.checkout">去提交</button></div>';
  }
  function pagePlazaCategory() { return plazaBody(state.params.cat || '全部'); }
  function bindPlaza() {
    app.querySelectorAll('[data-add]').forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        if (!ensureCommerceAccount()) return;
        S.addToCart(cartOwner(), b.dataset.add, 1);
        var r = b.getBoundingClientRect(), c = document.querySelector('.cart-ico');
        if (c) {
          var f = document.createElement('div');
          f.style.cssText = 'position:fixed;left:' + r.left + 'px;top:' + r.top + 'px;width:26px;height:26px;border-radius:8px;background:linear-gradient(140deg,#CCFBF1,#14B8A6);z-index:9999;pointer-events:none';
          document.body.appendChild(f);
          var cr = c.getBoundingClientRect();
          var anim = f.animate && f.animate([{ transform: 'translate(0,0) scale(1)', opacity: 1 }, { transform: 'translate(' + ((cr.left + cr.width / 2) - (r.left + 13)) + 'px,' + ((cr.top + cr.height / 2) - (r.top + 13)) + 'px) scale(.25)', opacity: .2 }], { duration: 500, easing: 'cubic-bezier(.2,0,0,1)' });
          if (anim) anim.onfinish = function () { f.remove(); }; else setTimeout(function () { f.remove(); }, 500);
        }
        S.toast('已加入购物车'); render();
      };
    });
  }
  ROUTES.plaza.after = bindPlaza;
  ROUTES['plaza.category'].after = bindPlaza;

  function pageProductDetail() {
    var p = S.find('products', state.params.id); if (!p) return '<div class="empty">药品不存在</div>';
    var promo = S.get('promotions').filter(function (m) { return m.status === 'ACTIVE' && m.productIds.indexOf(p.id) >= 0; })[0];
    return '<div class="mobile-scroll mt3"><div class="card" style="padding:16px"><div class="row" style="gap:14px">' +
      '<div style="width:100px;height:110px;border-radius:13px;background:linear-gradient(145deg,#EAF4F1,#D8EBE6);display:grid;place-items:center">' + S.svgBox(p.img).replace('width="30" height="36"', 'width="60" height="72"') + '</div>' +
      '<div class="grow"><h3 style="font-size:15px">' + esc(p.name) + '</h3><div class="small muted mt1">' + esc(p.spec) + '</div>' +
      '<div class="small muted mt1">产地：' + esc(p.origin) + '</div><div class="small muted mt1">厂家：' + esc(p.maker) + '</div>' +
      (p.rx ? '<div class="badge warn mt2">处方药</div>' : '<div class="badge ok mt2">非处方药</div>') + '</div></div></div>' +
      (promo ? '<div class="banner mt3" style="margin:14px 0"><span class="tag">活动政策</span><h4>' + esc(promo.title) + '</h4><p>' + esc(promo.rule) + '</p></div>' : '') +
      '<div class="mt3">' + U.detail([
        { label: '药品分类', value: p.cat }, { label: '订货参考价', value: S.money(p.memberPrice) },
        { label: '可用库存', value: p.stock + ' 件' }, { label: '发货方', value: p.shipper },
        { label: '配送方式', value: p.delivery }, { label: '仓储', value: p.warehouse }
      ]) + '</div>' +
      '<div class="row mt4" style="gap:10px"><button class="btn grow" data-nav="plaza.activity">查看活动</button>' +
      '<button class="btn primary grow" id="detail-add">加入购物车</button></div></div>';
  }
  ROUTES['plaza.detail'].after = function () {
    var b = document.getElementById('detail-add'); if (b) b.onclick = function () {
      if (!ensureCommerceAccount()) return;
      S.addToCart(cartOwner(), state.params.id, 1); S.toast('已加入购物车'); render();
    };
  };
  function pageActivity() {
    var items = S.get('promotions');
    return '<div class="mobile-scroll mt3">' + (items.length ? items.map(function (m) {
      return '<article class="activity-list-card" data-nav="plaza.activity.detail?id=' + m.id + '">' +
        '<div class="activity-cover"><img src="' + esc(U.promotionImage(m)) + '" alt="' + esc(m.title) + '活动图片">' +
        '<div class="activity-overlay"><span class="tag g">' + esc(m.status === 'ACTIVE' ? '已激活' : (m.status === 'DRAFT' ? '草稿' : '已停用')) + '</span></div></div>' +
        '<div class="activity-list-body"><div class="activity-list-title"><span>' + esc(m.title) + '</span>' + S.statusBadge(m.status) + '</div>' +
        '<div class="activity-list-summary">' + esc(m.summary || m.rule) + '</div>' +
        '<div class="activity-list-desc">' + esc(U.promotionDescription(m)) + '</div>' +
        '<div class="activity-list-meta"><span class="tag">' + esc(m.rule) + '</span><span class="tag">' + m.productIds.length + ' 种药品</span>' +
        '<span class="tag">' + esc(m.start || '待定') + ' 至 ' + esc(m.end || '待定') + '</span></div></div></article>';
    }).join('') : '<div class="empty"><div class="ico">🎯</div>暂无活动政策</div>') + '</div>';
  }
  function pageActivityDetail() {
    var m = S.find('promotions', state.params.id); if (!m) return '<div class="empty">活动不存在</div>';
    var products = m.productIds.map(function (id) { return S.find('products', id); }).filter(Boolean);
    return '<div class="mobile-scroll mt3"><div class="activity-cover"><img src="' + esc(U.promotionImage(m)) + '" alt="' + esc(m.title) + '活动图片">' +
      '<div class="activity-overlay"><span class="tag g">' + esc(m.status === 'ACTIVE' ? '已激活' : (m.status === 'DRAFT' ? '草稿' : '已停用')) + '</span></div></div>' +
      '<div class="sec"><div class="activity-list-title"><span>' + esc(m.title) + '</span>' + S.statusBadge(m.status) + '</div>' +
      '<div class="activity-list-summary">' + esc(m.summary || m.rule) + '</div></div>' +
      '<div class="card" style="padding:15px"><div class="sec-t">活动详细说明</div><div class="activity-copy">' + esc(U.promotionDescription(m)) + '</div></div>' +
      '<div class="mt3">' + U.detail([
        { label: '规则类型', value: m.type }, { label: '核心政策', value: m.rule },
        { label: '开始时间', value: m.start || '待定' }, { label: '结束时间', value: m.end || '待定' },
        { label: '适用药品', value: products.length + ' 种' }, { label: '活动优先级', value: m.priority }
      ]) + '</div>' +
      '<div class="sec mt4"><div class="sec-t">适用药品</div><div class="activity-product-list">' +
      (products.length ? products.map(function (p) {
        return '<div class="activity-product" data-nav="plaza.detail?id=' + p.id + '"><div class="thumb">' + S.svgBox(p.img) + '</div><div class="grow"><b>' + esc(p.name) + '</b><div class="small muted">' + esc(p.spec) + ' · ' + S.money(p.price) + '</div></div><span class="small muted">›</span></div>';
      }).join('') : '<div class="empty">暂未配置适用药品</div>') + '</div></div>' +
      '<button class="btn primary block mt4" data-nav="plaza">去购物广场选品</button></div>';
  }

  /* ================= 购物车 / 订货单 ================= */
  function pricingForCart(items) {
    var total = items.reduce(function (sum, it) {
      var p = S.find('products', it.productId);
      return sum + (p ? p.memberPrice * it.qty : 0);
    }, 0);
    var today = S.today(), discount = 0, labels = [];
    S.get('promotions').filter(function (m) {
      return m.status === 'ACTIVE' && (!m.start || m.start <= today) && (!m.end || m.end >= today);
    }).sort(function (a, b) { return (a.priority || 99) - (b.priority || 99); }).forEach(function (m) {
      var matched = items.reduce(function (sum, it) {
        var p = S.find('products', it.productId);
        return sum + (p && m.productIds.indexOf(p.id) >= 0 ? p.memberPrice * it.qty : 0);
      }, 0);
      if (!matched) return;
      if (m.type === '满减') {
        var nums = String(m.rule || '').match(/(\d+(?:\.\d+)?)/g) || [];
        var threshold = Number(nums[0] || 0), reduce = Number(nums[1] || 0);
        if (threshold && reduce && matched >= threshold) { discount += Math.min(reduce, matched); labels.push(m.title); }
      } else if (m.type === '会员价') {
        var rateMatch = String(m.rule || '').match(/(\d+(?:\.\d+)?)\s*折/);
        var rate = rateMatch ? Number(rateMatch[1]) / 10 : 1;
        if (rate > 0 && rate < 1) { discount += matched * (1 - rate); labels.push(m.title); }
      }
    });
    discount = Math.round(Math.min(total, discount) * 100) / 100;
    return { total: Math.round(total * 100) / 100, discount: discount,
      payable: Math.round((total - discount) * 100) / 100,
      promotion: labels.join(' + ') || '无' };
  }
  function pageCart() {
    if (isSalesmanView()) return salesmanCartOverview();
    if (!currentAccount()) return noAccountPage();
    var items = S.getCart(cartOwner());
    if (!items.length) return '<div class="mobile-scroll"><div class="empty"><div class="ico">🛒</div><div>购物车是空的</div><button class="btn primary mt3" data-nav="plaza">去逛逛</button></div></div>';
    var price = pricingForCart(items);
    return '<div class="mobile-scroll mt3">' + items.map(function (i) {
      var p = S.find('products', i.productId); if (!p) return '';
      return '<div class="card" style="padding:12px;margin-bottom:9px"><div class="row" style="gap:11px">' +
        '<div style="width:58px;height:64px;border-radius:10px;background:var(--primary-tint);display:grid;place-items:center">' + S.svgBox(p.img) + '</div>' +
        '<div class="grow"><div style="font-size:13px;font-weight:700">' + esc(p.name) + '</div><div class="small muted">' + esc(p.spec) + '</div>' +
        '<div class="row between mt2"><span class="money" style="color:var(--err)">' + S.money(p.memberPrice * i.qty) + '</span>' +
        '<div class="row" style="gap:6px"><button class="btn sm" data-qty="' + p.id + '" data-d="-1">−</button>' +
        '<span style="min-width:20px;text-align:center;font-weight:700">' + i.qty + '</span>' +
        '<button class="btn sm" data-qty="' + p.id + '" data-d="1">+</button></div></div></div></div></div>';
    }).join('') +
      '<div class="panel mt4"><div class="panel-body"><div class="row between"><span class="muted">商品合计</span><span>' + S.money(price.total) + '</span></div>' +
      '<div class="row between mt2"><span class="muted">活动优惠</span><span style="color:var(--err)">' + (price.discount ? '−' + S.money(price.discount) : '无') + '</span></div>' +
      '<div class="divider"></div><div class="row between"><span class="bold">订货金额</span><span class="money" style="font-size:18px">' + S.money(price.payable) + '</span></div></div></div>' +
      '<div class="row mt4" style="gap:10px"><button class="btn" data-clear>清空购物车</button><button class="btn primary grow" data-nav="cart.checkout">提交订货单</button></div></div>';
  }
  function salesmanCartOverview() {
    var accounts = activeAccounts();
    return '<div class="mobile-scroll mt3"><div class="panel"><div class="panel-body"><h3 style="font-size:15px">全部药店购物车</h3><div class="small muted mt2">购物车按药店独立保存。选择药店后可加购并提交订货单。</div></div></div>' +
      '<div class="sec">' + (accounts.length ? accounts.map(function (a) {
        var c = S.find('customers', a.customerId) || {};
        var items = S.getCart(state.user + '#' + a.id);
        var amount = items.reduce(function (sum, item) {
          var p = S.find('products', item.productId);
          return sum + (p ? p.memberPrice * item.qty : 0);
        }, 0);
        return '<div class="store-account-card"><div class="store-account-head"><div class="store-account-icon">🛒</div><div class="grow"><b>' + esc(c.name || a.login) + '</b><div class="small muted">' + esc(a.county) + ' · ' + items.length + ' 种药品</div></div><span class="money">' + S.money(amount) + '</span></div>' +
          '<button class="btn primary block mt3" data-use-account="' + a.id + '">进入该药店购物车</button></div>';
      }).join('') : '<div class="empty">暂无已审核药店账户</div>') + '</div></div>';
  }
  ROUTES.cart.after = function () {
    app.querySelectorAll('[data-qty]').forEach(function (b) {
      b.onclick = function () { var owner = cartOwner(); var i = S.getCart(owner).filter(function (x) { return x.productId === b.dataset.qty; })[0]; S.setQty(owner, b.dataset.qty, i.qty + (+b.dataset.d)); render(); };
    });
    var c = app.querySelector('[data-clear]'); if (c) c.onclick = function () { U.confirm('清空购物车', '确定清空购物车中所有药品？', function () { S.clearCart(cartOwner()); render(); S.toast('购物车已清空'); }, true); };
  };
  function pageCheckout() {
    if (isSalesmanView()) return noAccountPage('县区经理视图用于查看汇总。请先选择一家已审核药店，再进行选品和提交订货单');
    var owner = cartOwner(), account = currentAccount(), customer = currentCustomer();
    var items = S.getCart(owner);
    if (!items.length) return '<div class="empty">购物车是空的</div>';
    if (!account || !customer) return '<div class="empty">请先选择审核通过的药店账户</div>';
    var price = pricingForCart(items);
    return '<div class="mobile-scroll mt3">' +
      '<div class="panel"><div class="panel-body"><h3 style="font-size:14px;margin-bottom:12px">当前采购药店</h3>' +
      '<div class="account-order-target"><b>' + esc(customer.name) + '</b><span>' + esc(customer.county) + '</span></div>' +
      '<div class="small muted mt2">本订单归属于当前药店账户，不会与其他药店混用。</div></div></div>' +
      '<div class="panel mt3"><div class="panel-body"><h3 style="font-size:14px;margin-bottom:12px">药品明细（' + items.length + ' 种）</h3>' +
      items.map(function (i) { var p = S.find('products', i.productId); return '<div class="row between small" style="padding:6px 0;border-bottom:1px solid var(--line)"><span>' + esc(p.name) + ' ×' + i.qty + '</span><span>' + S.money(p.memberPrice * i.qty) + '</span></div>'; }).join('') +
      '<div class="row between mt3"><span class="muted">参考价合计</span><span>' + S.money(price.total) + '</span></div>' +
      '<div class="row between mt2"><span class="muted">优惠</span><span style="color:var(--err)">' + (price.discount ? '−' + S.money(price.discount) : '无') + '</span></div>' +
      '<div class="row between mt2"><span class="muted">享受政策</span><span class="badge gold">' + esc(price.promotion) + '</span></div>' +
      '<div class="row between mt2"><span class="bold">订货金额</span><span class="money" style="font-size:18px">' + S.money(price.payable) + '</span></div></div></div>' +
      '<div class="panel mt3"><div class="panel-body"><div class="field"><label>备注</label><textarea class="textarea" id="ck-note" placeholder="选填"></textarea></div></div></div>' +
      '<button class="btn primary block lg mt4" id="ck-submit">提交订货单</button></div>';
  }
  ROUTES['cart.checkout'].after = function () {
    var b = document.getElementById('ck-submit'); if (!b) return;
    b.onclick = function () {
      var c = currentCustomer();
      if (location.protocol !== 'file:' && window.__ACTIONS__) {
        if (!c) { S.toast('请选择客户', 'err'); return; }
        b.disabled = true; b.textContent = '正在提交…';
        window.__ACTIONS__.createOrder({ customerId: c.id, note: document.getElementById('ck-note').value })
          .then(function (j) {
            window.__STORE_SILENT__ = true;
            S.insert('orders', j.order);
            S.clearCart(cartOwner());
            window.__STORE_SILENT__ = false;
            S.toast('订货单已提交并同步管理员后台');
            nav('orders.detail?id=' + j.order.id);
          }).catch(function (e) {
            b.disabled = false; b.textContent = '提交订货单';
            S.toast(e.message || '提交失败', 'err');
          });
        return;
      }
      var items = S.getCart(cartOwner()).map(function (i) { var p = S.find('products', i.productId); return { productId: p.id, name: p.name, spec: p.spec, origin: p.origin, img: p.img, price: p.memberPrice, qty: i.qty, subtotal: p.memberPrice * i.qty }; });
      var total = items.reduce(function (s, i) { return s + i.subtotal; }, 0);
      var priced = pricingForCart(S.getCart(cartOwner()));
      var order = S.insert('orders', {
        orderNo: 'CG' + S.today().replace(/-/g, '') + String(5000 + Math.floor(Math.random() * 900) + 100),
        customerId: c.id, customerName: c.name, county: c.county, salesman: state.user,
        salesmanName: (S.find('users', state.user) || {}).name, items: items, totalAmount: total,
        discount: priced.discount, payable: priced.payable, promotion: priced.promotion,
        status: 'REGISTERED', paymentStatus: 'NOT_REQUIRED', createdAt: S.today(), reviewedAt: S.today(),
        registrationSource: '客户下单自动登记', registeredAutomatically: true
      });
      S.clearCart(cartOwner());
      S.toast('订货单已提交并同步管理员后台');
      nav('orders.detail?id=' + order.id);
    };
  };
  /* ================= 订货单 ================= */
  function pageOrders() {
    var account = currentAccount();
    if (!account && !isSalesmanView()) return noAccountPage();
    var cfg = {
      entity: 'orders', title: isSalesmanView() ? '全部药店铺订货单' : '订货单',
      subtitle: isSalesmanView() ? '县区经理名下全部药店的订货记录' : (currentCustomer() ? currentCustomer().name : '当前药店') + '的订货记录',
      rows: S.get('orders').filter(function (o) { return o.salesman === state.user && (isSalesmanView() || (account && o.customerId === account.customerId)); }),
      searchKeys: ['orderNo', 'customerName', 'salesmanName'], searchPlace: '订单号/客户',
      filters: [{
        k: 'status', t: '状态', type: 'chips', options: [
          '全部',
          { v: 'REGISTERED', t: '已登记' },
          { v: 'PICKED', t: '仓库已配货' },
          { v: 'SHIPPED', t: '已发货' },
          { v: 'RECEIVED', t: '已收货' },
          { v: 'REJECTED', t: '已驳回' }
        ]
      }],
      sortBy: 'createdAt', sortDesc: true,
      columns: [
        { k: 'orderNo', t: '订单号', render: function (r) { return '<b>' + esc(r.orderNo) + '</b><div class="small muted">' + esc(r.createdAt) + '</div>'; } },
        { k: 'customerName', t: '药店', render: function (r) { return esc(r.customerName) + '<div class="small muted">' + esc(r.county) + '</div>'; } },
        { k: 'payable', t: '订货金额', render: function (r) { return '<span class="money">' + S.money(r.payable) + '</span>'; } },
        { k: 'status', t: '状态', render: function (r) { return orderStateBadge(r.status); } }
      ],
      rowClick: function (id) { nav('orders.detail?id=' + id); }
    };
    return '<div class="mobile-scroll mt3 orders-page">' + U.renderList(cfg) + '</div>';
  }
  pageOrders.after = function () {
    // 复用列表绑定：重构 cfg 不便，这里直接绑定事件委托
    var cfg = { _state: null, toolbar: [], filters: [{ k: 'status', type: 'chips', options: [] }], columns: [], rowClick: function () {} };
    // 使用 UI.bindList 需要 cfg._state；重新构造一个简化绑定
    var root = app;
    var si = root.querySelector('[data-role="search"]');
    if (si) { var t; si.oninput = function () { clearTimeout(t); var v = si.value; t = setTimeout(function () { state._q = v; pageOrdersFilter(v); }, 250); }; }
    root.querySelectorAll('[data-fchip]').forEach(function (b) { b.onclick = function () { root.querySelectorAll('[data-fchip]').forEach(function (x) { x.classList.remove('on'); }); b.classList.add('on'); state._st = b.dataset.val; pageOrdersFilter(state._q); }; });
    root.querySelectorAll('[data-row]').forEach(function (tr) { tr.onclick = function (e) { if (e.target.closest('button')) return; nav('orders.detail?id=' + tr.dataset.row); }; });
    S.bindRipples(root);
  };
  function pageOrdersFilter(q) {
    var st = state._st && state._st !== '全部' ? state._st : null;
    var account = currentAccount();
    var list = S.get('orders').filter(function (o) { return o.salesman === state.user && (isSalesmanView() || (account && o.customerId === account.customerId)) && (!st || o.status === st) && (!q || String(o.orderNo + o.customerName).toLowerCase().indexOf(q.toLowerCase()) >= 0); });
    var host = app.querySelector('.panel .panel-body');
    var tbl = host.querySelector('.table-wrap');
    if (!tbl) return;
    if (!list.length) { tbl.innerHTML = '<div class="empty">暂无数据</div>'; return; }
    tbl.innerHTML = '<table class="tbl"><thead><tr><th>订单号</th><th>药店</th><th>订货金额</th><th>状态</th></tr></thead><tbody>' +
      list.map(function (o) { return '<tr data-row="' + o.id + '"><td><b>' + esc(o.orderNo) + '</b><div class="small muted">' + esc(o.createdAt) + '</div></td><td>' + esc(o.customerName) + '<div class="small muted">' + esc(o.county) + '</div></td><td><span class="money">' + S.money(o.payable) + '</span></td><td>' + orderStateBadge(o.status) + '</td></tr>'; }).join('') +
      '</tbody></table>';
    host.querySelectorAll('[data-row]').forEach(function (tr) { tr.onclick = function () { nav('orders.detail?id=' + tr.dataset.row); }; });
  }
  function pageOrderDetail() {
    var o = S.find('orders', state.params.id); if (!o) return '<div class="empty">订单不存在</div>';
    var account = currentAccount();
    if (!account || o.customerId !== account.customerId) return '<div class="empty">该订单不属于当前药店账户</div>';
    return '<div class="mobile-scroll mt3">' +
      '<div class="panel"><div class="panel-body"><div class="row between"><span class="bold">' + esc(o.orderNo) + '</span>' + orderStateBadge(o.status) + '</div>' +
      '<div class="small muted mt2">创建时间：' + esc(o.createdAt) + '</div></div></div>' +
      '<div class="mt3">' + U.detail([
        { label: '县区经理', value: o.salesmanName || o.salesman }, { label: '所属县区', value: o.county },
        { label: '药店', value: o.customerName }, { label: '订单状态', value: orderStateBadge(o.status), raw: true },
        { label: '配货时间', value: o.warehousePickedAt || '待配货' },
        { label: '物流公司', value: o.carrier || '待发货' }, { label: '物流单号', value: o.trackingNo || '待发货' },
        { label: '发货时间', value: o.shippedAt || '待发货' }, { label: '收货时间', value: o.customerReceivedAt || '待收货' },
        { label: '享受政策', value: o.promotion }, { label: '总价', value: S.money(o.totalAmount) },
        { label: '订货金额', value: S.money(o.payable) }
      ]) + '</div>' +
      '<div class="panel mt3"><div class="panel-head"><h3>药品明细</h3></div><div class="panel-body">' +
      o.items.map(function (i) { return '<div class="row between" style="padding:8px 0;border-bottom:1px solid var(--line)"><div><div style="font-weight:600">' + esc(i.name) + '</div><div class="small muted">' + esc(i.spec) + ' · ' + esc(i.origin) + '</div></div><div class="right"><div>' + S.money(i.price) + ' × ' + i.qty + '</div><div class="money">' + S.money(i.subtotal) + '</div></div></div>'; }).join('') +
      '</div></div>' +
      '<div class="panel mt3"><div class="panel-head"><h3>状态流转</h3></div><div class="panel-body">' + U.timeline([
        { t: '业务员提交订货单', d: o.createdAt, done: true },
        { t: '仓库完成配货', d: o.warehousePickedAt || '待配货', done: !!o.warehousePickedAt },
        { t: '物流完成发货', d: o.shippedAt || '待发货', done: !!o.shippedAt },
        { t: '客户确认收货', d: o.customerReceivedAt || '待收货', done: !!o.customerReceivedAt }
      ]) + '</div></div>' +
      '<div class="row mt4" style="gap:10px"><button class="btn grow" data-nav="orders.track?id=' + o.id + '">查看进度</button>' +
      (o.status === 'SHIPPED' ? '<button class="btn primary grow" id="order-receive">确认收货</button>' : '<button class="btn primary grow" data-nav="orders">返回订货单</button>') +
      '</div></div>';
  }
  ROUTES['orders.detail'].after = function () {
    var button = document.getElementById('order-receive');
    if (!button) return;
    button.onclick = function () {
      var order = S.find('orders', state.params.id);
      if (!order) return;
      U.confirm('确认收货', '请确认 ' + order.customerName + ' 已收到本次订货，物流单号：' + (order.trackingNo || '—') + '。', function () {
        if (location.protocol !== 'file:' && window.__ACTIONS__) {
          window.__ACTIONS__.receiveOrder(order.id).then(function () {
            S.toast('已确认收货，订单闭环完成');
            S.update('orders', order.id, { status: 'RECEIVED', customerReceivedAt: new Date().toISOString() });
            render();
          }).catch(function (error) {
            S.toast(error.message || '确认收货失败', 'err');
          });
        } else {
          S.update('orders', order.id, { status: 'RECEIVED', customerReceivedAt: S.today() });
          S.toast('已确认收货，订单闭环完成'); render();
        }
      });
    };
  };
  function pageOrderTrack() {
    var o = S.find('orders', state.params.id); if (!o) return '<div class="empty">订单不存在</div>';
    var account = currentAccount();
    if (!account || o.customerId !== account.customerId) return '<div class="empty">该订单不属于当前药店账户</div>';
    return '<div class="mobile-scroll mt3"><div class="panel"><div class="panel-body">' + U.timeline([
      { t: '业务员提交订货单', d: o.createdAt, done: true },
      { t: '仓库完成配货', d: o.warehousePickedAt || '待配货', done: !!o.warehousePickedAt },
      { t: '物流完成发货', d: o.shippedAt || '待发货', done: !!o.shippedAt },
      { t: '客户确认收货', d: o.customerReceivedAt || '待收货', done: !!o.customerReceivedAt }
    ]) + '</div></div></div>';
  }

  /* ================= 客户管理 ================= */
  function pageCustomers() {
    var areas = authorizedAreas();
    var cfg = {
      entity: 'customers', title: '客户/药店', subtitle: '授权区域：' + authorizedRegion() + ' · 您负责的客户与资质状态',
      rows: S.get('customers').filter(function (c) { return areas.indexOf(c.county) >= 0; }),
      searchKeys: ['name', 'contact', 'county'], searchPlace: '药店名称',
      filters: [{ k: 'county', t: '县区', type: 'chips', options: ['全部'].concat(areas) }],
      sortBy: 'name',
      columns: [
        { k: 'name', t: '药店', render: function (r) { return '<b>' + esc(r.name) + '</b><div class="small muted">' + esc(r.contact) + ' · ' + esc(r.phone) + '</div>'; } },
        { k: 'level', t: '等级', render: function (r) { return '<span class="badge ' + (r.level === 'A' ? 'gold' : 'muted') + '">' + r.level + '级</span>'; } },
        { k: 'licenseStatus', t: '资质', render: function (r) { return S.statusBadge(r.licenseStatus); } }
      ],
      rowClick: function (id) { nav('customers.detail?id=' + id); }
    };
    return '<div class="mobile-scroll mt3">' + U.renderList(cfg) +
      '<div class="row mt4" style="gap:10px"><button class="btn primary grow" data-nav="customers.register">+ 授权客户注册</button><button class="btn grow" data-nav="customers.license">资质管理</button></div></div>';
  }
  pageCustomers.after = function () {
    var root = app, si = root.querySelector('[data-role="search"]');
    if (si) { var t; si.oninput = function () { clearTimeout(t); var v = si.value; t = setTimeout(function () { state._cq = v; filterCustomers(); }, 250); }; }
    root.querySelectorAll('[data-fchip]').forEach(function (b) { b.onclick = function () { root.querySelectorAll('[data-fchip]').forEach(function (x) { x.classList.remove('on'); }); b.classList.add('on'); state._cct = b.dataset.val; filterCustomers(); }; });
    root.querySelectorAll('[data-row]').forEach(function (tr) { tr.onclick = function (e) { if (e.target.closest('button')) return; nav('customers.detail?id=' + tr.dataset.row); }; });
    S.bindRipples(root);
  };
  function filterCustomers() {
    var q = state._cq || '', ct = state._cct && state._cct !== '全部' ? state._cct : null;
    var areas = authorizedAreas();
    var list = S.get('customers').filter(function (c) { return areas.indexOf(c.county) >= 0 && (!ct || c.county === ct) && (!q || String(c.name + c.contact + c.county).toLowerCase().indexOf(q.toLowerCase()) >= 0); });
    var tbl = app.querySelector('.table-wrap'); if (!tbl) return;
    tbl.innerHTML = list.length ? '<table class="tbl"><thead><tr><th>药店</th><th>等级</th><th>资质</th></tr></thead><tbody>' +
      list.map(function (c) { return '<tr data-row="' + c.id + '"><td><b>' + esc(c.name) + '</b><div class="small muted">' + esc(c.contact) + '</div></td><td><span class="badge ' + (c.level === 'A' ? 'gold' : 'muted') + '">' + c.level + '级</span></td><td>' + S.statusBadge(c.licenseStatus) + '</td></tr>'; }).join('') + '</tbody></table>' : '<div class="empty">暂无数据</div>';
    tbl.querySelectorAll('[data-row]').forEach(function (tr) { tr.onclick = function () { nav('customers.detail?id=' + tr.dataset.row); }; });
  }
  function pageCustomerDetail() {
    var c = S.find('customers', state.params.id); if (!c) return '<div class="empty">客户不存在</div>';
    var acc = S.accountForCustomer(c.id);
    return '<div class="mobile-scroll mt3">' + U.detail([
      { label: '药店名称', value: c.name }, { label: '所属县区', value: c.county }, { label: '归属县区经理', value: c.owner },
      { label: '联系人', value: c.contact }, { label: '联系电话', value: c.phone }, { label: '客户等级', value: c.level + '级' },
      { label: '授信额度', value: S.money(c.credit) }, { label: '资质状态', value: c.licenseStatus, raw: true, render: S.statusBadge(c.licenseStatus) },
      { label: '账号状态', value: acc ? (acc.status === 'ACTIVE' ? '已通过' : acc.status) : '—' }
    ]) + '<div class="row mt4 wrap" style="gap:8px">' +
      '<button class="btn" data-nav="customers.license?customer=' + c.id + '">资质管理</button>' +
      '<button class="btn gold" data-nav="customers.points?account=' + (acc ? acc.id : '') + '">积分 ' + (acc ? acc.points : 0) + '</button>' +
      (acc && acc.status === 'ACTIVE'
        ? '<button class="btn primary" data-use-account="' + acc.id + '">进入该药店账户</button>'
        : '<button class="btn primary" data-nav="customers.register">去注册药店账户</button>') + '</div></div>';
  }
  function pageLicenses() {
    var cid = state.params.customer;
    var list = S.get('licenses').filter(function (l) { return !cid || l.customerId === cid; });
    return '<div class="mobile-scroll mt3">' + list.map(function (l) {
      var progress = S.qualificationProgress(l);
      return '<div class="list-item" data-nav="customers.license.detail?id=' + l.id + '"><div class="li-t">' + esc(l.customerName) + S.statusBadge(l.status) + '</div>' +
        '<div class="li-s">' + esc(l.type) + '<br>必备资料 ' + progress.complete + '/' + progress.required + '</div></div>';
    }).join('') + '<button class="btn primary block mt4" data-nav="customers.license.add">+ 新增资质</button></div>';
  }
  function pageLicenseAdd() {
    return '<div class="mobile-scroll mt3">' + U.form([
      { k: 'customerId', t: '客户/药店', type: 'select', options: S.get('customers').map(function (c) { return { v: c.id, t: c.name }; }), required: true },
      { k: 'note', t: '备注', type: 'textarea', full: true }
    ], {}, { formId: 'lic-form', actions: '<button class="btn" data-nav="customers.license">取消</button><button type="submit" class="btn primary">提交资质资料包</button>' }) + '<div id="qualification-upload-root"></div></div>';
  }
  ROUTES['customers.license.add'].after = function () {
    var f = document.getElementById('lic-form');
    var customerSelect = f.elements.customerId;
    var uploadRoot = document.getElementById('qualification-upload-root');
    var uploads = null;
    function bindPackage() {
      var customer = S.find('customers', customerSelect.value);
      if (!customer || !uploadRoot) return;
      uploadRoot.innerHTML = U.qualificationUploader(S.qualificationTypeOf(customer));
      uploads = U.bindQualificationUploads(uploadRoot, { type: S.qualificationTypeOf(customer), customerId: customer.id });
      bindCommon();
    }
    bindPackage();
    customerSelect.onchange = bindPackage;
    f.onsubmit = function (e) {
      e.preventDefault();
      var v = U.readForm(app, 'lic-form');
      var c = S.find('customers', v.customerId);
      if (!c) { S.toast('请选择客户', 'err'); return; }
      Promise.resolve(uploads && uploads.wait()).then(function () {
        var missing = uploads ? uploads.missing() : [];
        if (missing.length) {
          S.toast('请上传：' + missing.map(function (doc) { return doc.label; }).join('、'), 'err');
          return;
        }
        S.insert('licenses', {
          customerId: v.customerId, customerName: c.name, customerType: S.qualificationTypeOf(c),
          type: S.qualificationTemplate(S.qualificationTypeOf(c)).label + '资质资料包',
          no: '', expire: '', files: uploads.documents().length, documents: uploads.documents(),
          status: 'PENDING', submittedAt: S.today(), note: v.note
        });
        S.update('customers', c.id, { licenseStatus: 'PENDING' });
        S.toast('资质资料包已提交审核'); nav('customers.license');
      });
    };
  };
  function pageLicenseDetail() {
    var l = S.find('licenses', state.params.id); if (!l) return '<div class="empty">资质不存在</div>';
    return '<div class="mobile-scroll mt3">' + U.detail([
      { label: '客户类型', value: S.qualificationTemplate(S.qualificationTypeOf(l)).label },
      { label: '客户名称', value: l.customerName }, { label: '证照类型', value: l.type },
      { label: '电子资料', value: S.qualificationDocuments(l).length + ' 份' },
      { label: '状态', value: S.statusBadge(l.status), raw: true },
      { label: '提交时间', value: l.submittedAt }
    ]) + U.qualificationDocumentCards(l) + '</div>';
  }
  pageLicenseDetail.after = function () { U.bindQualificationDocumentActions(app); };
  function pageCustomerRegister() {
    return '<div class="mobile-scroll mt3">' +
      '<div class="panel"><div class="panel-body"><h3 style="font-size:15px">药店 / 诊所注册</h3><div class="small muted mt2">当前授权区域：' + esc(authorizedRegion()) + '。请根据经营主体选择药店或诊所，并一次性提交对应证照、负责人身份证和收货委托书。管理员审核通过后，业务员即可选择该药店账户选品下单。</div>' +
      '<button class="btn primary block lg mt3" id="reg-new">+ 注册新客户</button></div></div>' +
      '<div class="sec"><div class="sec-h"><div class="sec-t">客户账户</div><span class="small muted">账户之间相互独立</span></div><div class="mt2" id="reg-list">' + regList() + '</div></div></div>';
  }
  pageCustomerRegister.after = function () {
    document.getElementById('reg-new').onclick = function () { nav('customers.register.detail', { mode: 'new' }); };
    bindRegList();
  };
  function regList() {
    var current = currentAccount();
    var list = accountList();
    return list.length ? list.map(function (a) {
      var c = S.find('customers', a.customerId);
      var active = a.status === 'ACTIVE';
      var label = active ? '已通过' : (a.status === 'PENDING' ? '待审核' : (a.status === 'REJECTED' ? '未通过' : '已停用'));
      var cls = active ? 'ok' : (a.status === 'PENDING' ? 'warn' : (a.status === 'REJECTED' ? 'err' : 'muted'));
      return '<div class="store-account-card ' + (current && current.id === a.id ? 'on' : '') + '">' +
        '<div class="store-account-head"><div class="store-account-icon">' + (c && S.qualificationTypeOf(c) === 'CLINIC' ? '🏥' : '🏪') + '</div><div class="grow"><b>' + esc(c ? c.name : a.login) + '</b><div class="small muted">' + esc(c ? S.qualificationTemplate(S.qualificationTypeOf(c)).label : '客户') + ' · ' + esc(a.county) + '</div></div><span class="badge ' + cls + '">' + label + '</span></div>' +
        '<div class="store-account-info"><span>积分 ' + Number(a.points || 0).toLocaleString() + '</span><span>' + (active ? '可正常采货' : (a.status === 'PENDING' ? '等待管理员审核' : '暂不可采货')) + '</span></div>' +
        '<div class="row mt3" style="gap:8px">' +
        (active ? '<button class="btn primary grow" data-use-account="' + a.id + '">' + (current && current.id === a.id ? '当前账户' : '进入该药店采货') + '</button>' : '<button class="btn grow" data-reg="' + a.id + '">查看审核状态</button>') +
        '</div></div>';
    }).join('') : '<div class="empty"><div class="ico">🏪</div>还没有注册客户</div>';
  }
  function bindRegList() {
    app.querySelectorAll('[data-reg]').forEach(function (el) { el.onclick = function () { nav('customers.register.detail?id=' + el.dataset.reg); }; });
  }
  function pageCustomerRegisterDetail() {
    var isNew = state.params.mode === 'new';
    var a = isNew ? null : S.find('customerAccounts', state.params.id);
    var c = a ? S.find('customers', a.customerId) : null;
    if (!isNew && !a) return '<div class="empty">记录不存在</div>';
    var areas = authorizedAreas();
    var packageLicense = c ? S.get('licenses').filter(function (l) { return l.customerId === c.id; }).sort(function (x, y) {
      return String(y.submittedAt || '').localeCompare(String(x.submittedAt || ''));
    })[0] : null;
    return '<div class="mobile-scroll mt3">' + U.form([
      { k: 'customerType', t: '经营主体类型', type: 'select', required: true, options: [{ v: 'PHARMACY', t: '药店' }, { v: 'CLINIC', t: '诊所/门诊' }], def: c ? S.qualificationTypeOf(c) : 'PHARMACY' },
      { k: 'name', t: '药店或诊所名称', required: true, def: c ? c.name : '', full: true },
      { k: 'county', t: '药店所在区县（' + authorizedRegion() + '）', type: 'select', options: areas, def: a ? a.county : areas[0] },
      { k: 'contact', t: '日常联系人', required: true, def: c ? c.contact : '' },
      { k: 'phone', t: '联系电话', required: true, def: c ? c.phone : '' }
    ], {}, { formId: 'reg-form', actions: '<button class="btn" data-back>取消</button><button type="submit" class="btn primary">' + (isNew ? '提交注册与资质' : '保存资料') + '</button>' }) +
      (isNew ? '<div id="qualification-upload-root"></div>' : (packageLicense ? U.qualificationDocumentCards(packageLicense) : '')) +
      (a ? '<div class="panel mt3"><div class="panel-body"><div class="row between"><span>当前状态</span>' + (a.status === 'ACTIVE' ? '<span class="badge ok">已通过</span>' : S.statusBadge(a.status)) + '</div><div class="small muted mt2">' + (a.status === 'ACTIVE' ? '管理员已审核通过，业务员可以选择该药店账户正常选品和提交订货单。' : '待管理端审核通过后，该药店账户才会出现在业务员的可选账户中。') + '</div></div></div>' : '') + '</div>';
  }
  ROUTES['customers.register.detail'].after = function () {
    var f = document.getElementById('reg-form');
    var typeSelect = f.elements.customerType;
    var uploadRoot = document.getElementById('qualification-upload-root');
    var uploads = null;
    function bindPackage(type) {
      if (!uploadRoot) return;
      uploadRoot.innerHTML = U.qualificationUploader(type);
      uploads = U.bindQualificationUploads(uploadRoot, { type: type });
      bindCommon();
      S.bindRipples(uploadRoot);
    }
    if (uploadRoot) bindPackage(typeSelect.value || 'PHARMACY');
    if (typeSelect && uploadRoot) typeSelect.onchange = function () { bindPackage(typeSelect.value || 'PHARMACY'); };
    U.bindQualificationDocumentActions(app);
    f.onsubmit = function (e) {
      e.preventDefault();
      var v = U.readForm(app, 'reg-form');
      if (authorizedAreas().indexOf(v.county) < 0) {
        S.toast('所选药店地区不在当前授权区域内', 'err'); return;
      }
      if (!(state.params.mode === 'new')) {
        var currentAccount = S.find('customerAccounts', state.params.id);
        var currentCustomer = currentAccount && S.find('customers', currentAccount.customerId);
        if (!currentCustomer) { S.toast('客户记录不存在', 'err'); return; }
        S.update('customers', currentCustomer.id, {
          customerType: v.customerType, name: v.name, county: v.county, contact: v.contact,
          phone: v.phone
        });
        S.toast('客户资料已保存'); nav('customers.register');
        return;
      }
      var submit = f.querySelector('[type="submit"]');
      submit.disabled = true;
      submit.textContent = '正在核对并提交…';
      Promise.resolve(uploads && uploads.wait()).then(function () {
        var missing = uploads ? uploads.missing() : [];
        if (missing.length) {
          submit.disabled = false; submit.textContent = '提交注册与资质';
          S.toast('请上传：' + missing.map(function (doc) { return doc.label; }).join('、'), 'err');
          return;
        }
        if (location.protocol === 'file:' || !window.__ACTIONS__ || !window.__ACTIONS__.registerCustomer) {
          submit.disabled = false; submit.textContent = '提交注册与资质';
          S.toast('请联网登录后提交客户资料', 'err');
          return;
        }
        window.__ACTIONS__.registerCustomer({
          customerType: v.customerType, name: v.name, county: v.county,
          contact: v.contact, phone: v.phone,
          documents: uploads.documents()
        }).then(function (result) {
          window.__STORE_SILENT__ = true;
          if (result.customer) S.insert('customers', result.customer);
          if (result.account) S.insert('customerAccounts', result.account);
          if (result.license) S.insert('licenses', result.license);
          window.__STORE_SILENT__ = false;
          S.toast('注册和资质资料已同步到管理员后台');
          nav('customers.register');
        }).catch(function (error) {
          submit.disabled = false; submit.textContent = '提交注册与资质';
          S.toast(error.message || '提交失败', 'err');
        });
      });
    };
    bindCommon();
  };
  function pageCustomerPoints() {
    var a = S.find('customerAccounts', state.params.account) || currentAccount();
    if (!a) return noAccountPage();
    var c = S.customerForAccount(a.id);
    return '<div class="mobile-scroll mt3">' +
      '<div class="panel" style="background:linear-gradient(135deg,var(--accent-tint),#fff)"><div class="panel-body center">' +
      '<div class="small muted">' + esc(c ? c.name : '') + ' · 可用积分</div><div style="font-size:34px;font-weight:800;color:#9A7B22" class="counter" data-to="' + a.points + '">0</div>' +
      '<div class="row mt2" style="justify-content:center;gap:14px"><span class="small muted">累计获得 ' + a.totalEarned + '</span><span class="small muted">已兑换 ' + a.totalRedeemed + '</span><span class="small muted">冲回 ' + a.totalReversed + '</span></div></div></div>' +
      '<div class="row mt4" style="gap:10px"><button class="btn primary grow" data-nav="points.plaza">去积分广场</button><button class="btn grow" data-nav="customers.points.ledger?account=' + a.id + '">积分流水</button></div></div>';
  }
  function pagePointsLedger() {
    var account = currentAccount();
    if (!account && !state.params.account) return noAccountPage();
    var aid = state.params.account || account.id;
    var list = S.get('pointsLedgers').filter(function (l) { return l.customerAccountId === aid; }).sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
    return '<div class="mobile-scroll mt3">' + list.map(function (l) {
      return '<div class="list-item"><div class="li-t">' + (l.type === 'EARN' ? '积分获得' : (l.type === 'REDEEM' ? '积分兑换' : '积分冲回')) +
        '<span class="money" style="margin-left:auto;color:' + (l.points > 0 ? 'var(--ok)' : 'var(--err)') + '">' + (l.points > 0 ? '+' : '') + l.points + '</span></div>' +
        '<div class="li-s">' + esc(l.note) + '<br>余额 ' + l.balanceAfter + ' · ' + esc(l.createdAt) + '</div>' +
        (l.orderNo ? '<div class="small muted mt1">关联订单 ' + esc(l.orderNo) + '</div>' : '') + '</div>';
    }).join('') + '</div>';
  }

  /* ================= 会员积分广场 ================= */
  function pagePointsCenter() {
    if (isSalesmanView()) return salesmanPointsOverview();
    var acc = currentAccount();
    if (!acc) return noAccountPage();
    var rule = activePointsRule();
    return '<div class="mobile-scroll"><div class="hero" style="padding:18px 18px 40px"><div class="row between"><div><div class="small" style="opacity:.8">会员积分中心</div><div style="font-size:17px;font-weight:700">我的积分账户</div></div><span class="badge gold">1元=' + rule.earnRate + '分</span></div>' +
      '<div style="font-size:36px;font-weight:800;margin-top:12px" class="counter" data-to="' + acc.points + '">0</div><div class="small" style="opacity:.8">可用积分</div></div>' +
      '<div class="kpi-wrap" style="grid-template-columns:repeat(3,1fr)"><div class="kpi"><div class="lb">累计获得</div><div class="vl" style="font-size:15px">' + acc.totalEarned + '</div></div>' +
      '<div class="kpi"><div class="lb">已兑换</div><div class="vl" style="font-size:15px">' + acc.totalRedeemed + '</div></div>' +
      '<div class="kpi gold"><div class="lb">已冲回</div><div class="vl" style="font-size:15px">' + acc.totalReversed + '</div></div></div>' +
      '<div class="sec"><div class="sec-h"><div class="sec-t">积分服务</div></div><div class="quick">' +
      qItem('points.plaza', '🎁', '积分广场', '#FBF3DF') + qItem('points.redeem.orders', '📋', '兑换记录', '#E8F0FC') +
      qItem('customers.points.ledger?account=' + acc.id, '📈', '积分流水', '#E6F5F2') + qItem('home.ranking', '🏆', '业绩排名', '#F3E9F7') + '</div></div>' +
      '<div class="sec"><div class="sec-h"><div class="sec-t">推荐兑换</div><span class="sec-more" data-nav="points.plaza">全部 ›</span></div>' +
      S.get('giftProducts').slice(0, 3).map(function (g) { return giftCard(g); }).join('') + '</div></div>';
  }
  function salesmanPointsOverview() {
    var accounts = activeAccounts();
    var total = accounts.reduce(function (sum, a) { return sum + Number(a.points || 0); }, 0);
    return '<div class="mobile-scroll"><div class="hero" style="padding:18px 18px 40px"><div class="row between"><div><div class="small" style="opacity:.8">县区经理视图</div><div style="font-size:17px;font-weight:700">全部药店积分</div></div><span class="badge gold">' + accounts.length + ' 家药店</span></div>' +
      '<div style="font-size:36px;font-weight:800;margin-top:12px" class="counter" data-to="' + total + '">0</div><div class="small" style="opacity:.8">累计可用积分</div></div>' +
      '<div class="sec"><div class="sec-h"><div class="sec-t">药店积分账户</div><span class="sec-more" data-account-switch>切换视图</span></div>' +
      (accounts.length ? accounts.map(function (a) {
        var c = S.find('customers', a.customerId) || {};
        return '<div class="store-account-card"><div class="store-account-head"><div class="store-account-icon">⭐</div><div class="grow"><b>' + esc(c.name || a.login) + '</b><div class="small muted">' + esc(a.county) + '</div></div><span class="money">' + Number(a.points || 0).toLocaleString() + ' 分</span></div>' +
          '<button class="btn primary block mt3" data-use-account="' + a.id + '">进入该药店积分账户</button></div>';
      }).join('') : '<div class="empty">暂无已审核药店账户</div>') + '</div></div>';
  }
  function giftRecordId(record) {
    return record && (record.giftId || (S.get('giftProducts').filter(function (g) {
      return g.name === record.productName;
    })[0] || {}).id) || '';
  }
  function giftForRecord(record) {
    var id = giftRecordId(record);
    return (id && S.find('giftProducts', id)) || S.get('giftProducts').filter(function (g) {
      return g.name === record.productName;
    })[0] || null;
  }
  function giftUsage(gift, accountId) {
    if (!gift || !accountId) return 0;
    return S.get('pointRedemptions').filter(function (record) {
      return record.customerAccountId === accountId &&
        giftRecordId(record) === gift.id && record.status !== 'CANCELLED';
    }).reduce(function (sum, record) { return sum + Number(record.qty || 1); }, 0);
  }
  function giftState(gift, account) {
    var limit = Math.max(1, Number(gift && gift.limit || 1));
    var used = giftUsage(gift, account && account.id);
    var points = Number(account && account.points || 0);
    return {
      limit: limit, used: used, remaining: Math.max(0, limit - used),
      stock: Number(gift && gift.stock || 0), points: points,
      canRedeem: !!gift && !!account && gift.status === 'ACTIVE' && gift.stock > 0 &&
        used < limit && points >= gift.points
    };
  }
  function giftCard(g) {
    var state = giftState(g, currentAccount());
    var limitText = state.remaining > 0 ? '本店还可兑 ' + state.remaining + ' 件' : '本店限购已满';
    return '<div class="pcard" data-nav="points.plaza.detail?id=' + g.id + '"><div class="pimg">' + U.giftImage(g, 'gift-plaza-image') + '</div>' +
      '<div class="info"><div class="nm">' + esc(g.name) + '</div><div class="sp">' + esc(g.spec) + '</div><div class="og">库存 ' + g.stock + ' 件 · 限购 ' + g.limit + ' 件</div>' +
      '<div class="og" style="color:' + (state.remaining > 0 ? 'var(--muted)' : 'var(--err)') + '">' + limitText + '</div>' +
      '<div class="bt"><div class="pr" style="color:#9A7B22">' + g.points.toLocaleString() + '<small style="font-size:9px"> 分</small></div><button class="btn sm primary">兑换</button></div></div></div>';
  }
  function pagePointsPlaza() {
    var rule = activePointsRule();
    return '<div class="mobile-scroll mt3"><div class="banner" style="margin:0 0 14px"><span class="tag">积分商城</span><h4>积分兑换礼品广场</h4><p>' + (isSalesmanView() ? '请先进入指定药店账户后兑换，积分互不通用' : '每1元积' + rule.earnRate + '分，兑换后积分自动扣减') + '</p><div class="coin">🎁</div></div>' +
      S.get('giftProducts').map(function (g) { return giftCard(g); }).join('') + '</div>';
  }
  function pageGiftDetail() {
    var g = S.find('giftProducts', state.params.id); if (!g) return '<div class="empty">商品不存在</div>';
    var acc = currentAccount();
    if (!acc) return noAccountPage();
    var availability = giftState(g, acc);
    var buttonText = availability.stock <= 0 ? '库存不足' : (availability.remaining <= 0 ? '本店限购已满' : (acc.points < g.points ? '积分不足' : '立即兑换'));
    return '<div class="mobile-scroll mt3"><div class="card" style="padding:20px;text-align:center">' + U.giftImage(g, 'gift-hero') +
      '<h3 style="font-size:16px;margin-top:10px">' + esc(g.name) + '</h3><div class="small muted mt1">' + esc(g.spec) + '</div>' +
      '<div style="font-size:26px;font-weight:800;color:#9A7B22;margin-top:12px">' + g.points.toLocaleString() + ' 分</div></div>' +
      '<div class="mt3">' + U.detail([{ label: '所需积分', value: g.points.toLocaleString() }, { label: '可用库存', value: g.stock + ' 件' }, { label: '每人限购', value: g.limit + ' 件' }, { label: '本店已兑换', value: availability.used + ' 件' }, { label: '当前可用积分', value: acc.points.toLocaleString() }]) + '</div>' +
      '<button class="btn primary block lg mt4" id="gift-redeem"' + (availability.canRedeem ? '' : ' disabled') + '>' + buttonText + '</button></div>';
  }
  ROUTES['points.plaza.detail'].after = function () {
    var b = document.getElementById('gift-redeem'); if (!b || b.disabled) return;
    b.onclick = function () { nav('points.redeem?id=' + state.params.id); };
  };
  function pageRedeemConfirm() {
    var g = S.find('giftProducts', state.params.id); if (!g) return '<div class="empty">商品不存在</div>';
    var acc = currentAccount();
    if (!acc) return noAccountPage();
    var c = S.customerForAccount(acc.id);
    var availability = giftState(g, acc);
    return '<div class="mobile-scroll mt3">' + U.detail([
      { label: '兑换商品', value: g.name }, { label: '所需积分', value: g.points.toLocaleString() },
      { label: '当前积分', value: acc.points.toLocaleString() }, { label: '兑换后积分', value: (acc.points - g.points).toLocaleString() },
      { label: '本店已兑换', value: availability.used + ' / ' + availability.limit + ' 件' },
      { label: '客户', value: c ? c.name : '—' }, { label: '操作人', value: (S.find('users', state.user) || {}).name || state.user }
    ]) + '<div class="panel mt3"><div class="panel-body"><div class="small muted">兑换成功后积分自动扣减，兑换单进入待发货状态。未发货取消将返还积分与库存。</div></div></div>' +
      '<button class="btn gold block lg mt4" id="redeem-go">确认兑换 · 扣除 ' + g.points.toLocaleString() + ' 分</button></div>';
  }
  ROUTES['points.redeem'].after = function () {
    var b = document.getElementById('redeem-go'); if (!b) return;
    b.onclick = function () {
      var g = S.find('giftProducts', state.params.id), acc = currentAccount(), c = acc ? S.customerForAccount(acc.id) : null;
      if (!g || !acc || !c) { S.toast('当前药店账户不可用', 'err'); return; }
      if (!g || !acc) { S.toast('兑换信息不完整', 'err'); return; }
      if (acc.points < g.points) { S.toast('积分不足', 'err'); return; }
      var availability = giftState(g, acc);
      if (availability.stock < 1) { S.toast('礼品库存不足', 'err'); return; }
      if (availability.remaining < 1) { S.toast('该礼品每人限购 ' + availability.limit + ' 件，当前账号已兑换 ' + availability.used + ' 件', 'err'); return; }
      if (location.protocol !== 'file:' && window.__ACTIONS__) {
        b.disabled = true;
        window.__ACTIONS__.redeemGift({ giftId: g.id, accountId: acc.id }).then(function (j) {
          acc.points = Number(j.remainingPoints);
          acc.totalRedeemed = Number(acc.totalRedeemed || 0) + Number(j.pointsSpent || g.points);
          g.stock = Number(j.remainingStock);
          S.save();
          var rd = S.insert('pointRedemptions', {
            id: j.redemptionId, no: 'DH' + S.today().replace(/-/g, '') + String(Date.now()).slice(-3),
            customerAccountId: acc.id, giftId: g.id, customerName: c ? c.name : '', productName: g.name,
            points: Number(j.pointsSpent || g.points), qty: 1, status: 'PENDING_FULFILL', operator: state.user,
            createdAt: S.today(), trackingNo: null
          });
          S.confetti(); S.toast('兑换成功，已扣 ' + Number(j.pointsSpent || g.points).toLocaleString() + ' 分');
          nav('points.redeem.orders.detail?id=' + rd.id);
        }).catch(function (e) {
          b.disabled = false;
          S.toast(e.message || '兑换失败', 'err');
        });
        return;
      }
      if (g.stock < 1) { S.toast('礼品库存不足', 'err'); return; }
      if (giftUsage(g, acc.id) >= Math.max(1, Number(g.limit || 1))) { S.toast('该礼品已达到限购数量', 'err'); return; }
      S.addPoints(acc.id, -g.points, 'REDEEM', '兑换 ' + g.name, { redemptionId: 'RD' + Date.now().toString().slice(-6) });
      var rd = S.insert('pointRedemptions', { no: 'DH' + S.today().replace(/-/g, '') + String(Date.now()).slice(-3),
        customerAccountId: acc.id, giftId: g.id, customerName: c ? c.name : '', productName: g.name, points: g.points, qty: 1,
        status: 'PENDING_FULFILL', operator: (S.find('users', state.user) || {}).name || state.user, createdAt: S.today(), trackingNo: null });
      S.update('giftProducts', g.id, { stock: Math.max(0, g.stock - 1) });
      S.confetti(); S.toast('兑换成功！积分已自动扣减');
      nav('points.redeem.orders.detail?id=' + rd.id);
    };
  };
  function pageRedeemOrders() {
    var account = currentAccount();
    if (!account) return noAccountPage();
    var list = S.get('pointRedemptions').filter(function (r) { return r.customerAccountId === account.id; });
    return '<div class="mobile-scroll mt3">' + (list.length ? list.map(function (r) {
      var gift = giftForRecord(r) || { name: r.productName, img: '🎁' };
      return '<div class="list-item" data-nav="points.redeem.orders.detail?id=' + r.id + '"><div class="gift-row-main">' + U.giftImage(gift, 'gift-thumb') +
        '<div class="gift-row-copy"><div class="li-t">' + esc(r.productName) + S.statusBadge(r.status) + '</div>' +
        '<div class="li-s">' + esc(r.no) + ' · ' + esc(r.customerName) + '<br>消耗 ' + r.points.toLocaleString() + ' 分 · ' + esc(r.createdAt) + '</div></div></div></div>';
    }).join('') : '<div class="empty">当前药店暂无兑换记录</div>') + '</div>';
  }
  function pageRedeemOrderDetail() {
    var r = S.find('pointRedemptions', state.params.id); if (!r) return '<div class="empty">兑换单不存在</div>';
    var account = currentAccount();
    if (!account || r.customerAccountId !== account.id) return '<div class="empty">该兑换单不属于当前药店账户</div>';
    var gift = giftForRecord(r) || { name: r.productName, img: '🎁' };
    return '<div class="mobile-scroll mt3"><div class="card" style="padding:18px;text-align:center">' + U.giftImage(gift, 'gift-hero') +
      '<h3 style="font-size:17px">' + esc(r.productName) + '</h3></div>' + U.detail([
      { label: '兑换单号', value: r.no }, { label: '商品', value: r.productName }, { label: '客户', value: r.customerName },
      { label: '消耗积分', value: r.points.toLocaleString() }, { label: '数量', value: r.qty }, { label: '操作人', value: r.operator },
      { label: '状态', value: r.status, raw: true, render: S.statusBadge(r.status) }, { label: '物流单号', value: r.trackingNo || '待发货' }
    ]) + '<div class="panel mt3"><div class="panel-body">' + U.timeline([
      { t: '提交兑换', d: r.createdAt, done: true }, { t: '积分扣减', d: r.createdAt, done: true },
      { t: '管理端发货', d: r.trackingNo || '待发货', done: !!r.trackingNo }, { t: '完成', d: r.status === 'COMPLETED' ? '已完成' : '待确认', done: r.status === 'COMPLETED' }
    ]) + '</div></div></div>';
  }

  /* ================= 我的 ================= */
  function pageProfile() {
    var me = S.find('users', state.user) || { username: state.user };
    var st = S.getSettings(state.user);
    var displayName = me.name || st.name || me.username;
    var displayCounty = me.county || st.county || '—';
    var displayTeam = me.team || st.team || '—';
    var myCustomers = S.get('customers').filter(function (c) { return c.owner === state.user; }).length;
    var myOrders = S.get('orders').filter(function (o) { return o.salesman === state.user; }).length;
    var myTasks = S.get('tasks').filter(function (t) { return t.owner === state.user && t.status !== '已完成'; }).length;
    var pts = S.get('customerAccounts').filter(function (a) { return a.owner === state.user; })
      .reduce(function (s, a) { return s + (a.points || 0); }, 0);
    return '<div class="mobile-scroll"><div class="hero" style="padding:20px 18px 52px"><div class="row between">' +
      '<div class="row" style="gap:12px"><div class="avatar" style="width:54px;height:54px;font-size:19px">' + esc(me.avatar || displayName.slice(0, 1)) + '</div>' +
      '<div><div style="font-size:18px;font-weight:700">' + esc(displayName) + '</div>' +
      '<div class="small" style="opacity:.85;margin-top:3px">' + esc(me.username || state.user) + ' · ' + esc(displayCounty) + ' · ' + esc(displayTeam) + '</div>' +
      '<div style="margin-top:6px"><span class="badge" style="background:rgba(255,255,255,.18);color:#fff">' + (me.status === 'ACTIVE' ? '✓ 在职' : '待审核') + '</span>' +
      '<span class="badge gold" style="margin-left:5px">医药销售县区经理</span></div></div></div>' +
      '<div class="bell" data-nav="profile.settings" style="background:rgba(255,255,255,.14)">⚙</div></div></div>' +
      '<div class="kpi-wrap" style="margin-top:-38px"><div class="kpi" data-nav="customers"><div class="lb">服务客户</div><div class="vl">' + myCustomers + '</div></div>' +
      '<div class="kpi" data-nav="orders"><div class="lb">订货单</div><div class="vl">' + myOrders + '</div></div>' +
      '<div class="kpi gold" data-nav="points"><div class="lb">客户总积分</div><div class="vl">' + pts.toLocaleString() + '</div></div></div>' +
      '<div class="sec"><div class="sec-t">业务工作</div><div class="panel"><div class="panel-body">' +
      menuRow('home.tasks', '📋', '我的拜访与任务', myTasks + ' 项待办') +
      menuRow('orders', '📦', '我的订货单') +
      menuRow('customers', '🏢', '客户与资质') +
      '</div></div></div>' +
      '<div class="sec"><div class="sec-t">消息与积分</div><div class="panel"><div class="panel-body">' +
      menuRow('home.notifications', '🔔', '通知中心') +
      menuRow('home.reminders', '📢', '开会提醒') +
      menuRow('points.plaza', '🎁', '会员积分广场') +
      menuRow('home.ranking', '🏆', '销售业绩排名') +
      '</div></div></div>' +
      '<div class="sec"><div class="sec-t">账号设置</div><div class="panel"><div class="panel-body">' +
      menuRow('profile.settings', '👤', '个人资料与偏好') +
      menuRow('profile.security', '🔐', '账号安全') +
      menuRow('profile.register', '📝', '我的注册申请') +
      menuRow('profile.help', '❓', '帮助与说明') +
      menuRow('profile.about', 'ℹ️', '关于平台') +
      '</div></div></div>' +
      '<div class="sec"><button class="btn block" id="logout" style="color:var(--err)">退出登录</button></div>' +
      '<div class="small muted center mt4">海涛团队订货系统 · V1.0.0</div></div>';
  }
  function menuRow(path, icon, label, extra) {
    return '<div class="row between" style="padding:11px 0;border-bottom:1px solid var(--line);cursor:pointer" data-nav="' + path + '">' +
      '<div class="row"><span style="font-size:17px">' + icon + '</span><span>' + label + '</span></div>' +
      '<div class="row" style="gap:4px">' + (extra ? '<span class="small muted">' + esc(extra) + '</span>' : '') + '<span class="muted">›</span></div></div>';
  }
  ROUTES.profile.after = function () { var b = document.getElementById('logout'); if (b) b.onclick = function () { state.logged = false; logoutUser(); renderLogin(); }; };

  function pageSettings() {
    var me = S.find('users', state.user) || { username: state.user };
    var s = S.getSettings(state.user);
    return '<div class="mobile-scroll mt3">' +
      '<div class="panel mb3"><div class="panel-body"><div class="row between"><div><div class="small muted">管理员授权地区</div><div style="font-size:16px;font-weight:750;color:var(--primary);margin-top:3px">' + esc(authorizedRegion()) + '</div></div><span class="badge ok">管理员配置</span></div>' +
      '<div class="small muted mt2">可用区县：' + authorizedAreas().map(function (c) { return esc(c); }).join('、') + '</div></div></div>' +
      '<div class="sec" style="margin-top:0"><div class="sec-t">个人资料</div>' + U.form([
        { k: 'name', t: '姓名', def: me.name || s.name, required: true, full: true },
        { k: 'phone', t: '联系电话', def: me.phone || s.phone },
        { k: 'team', t: '所属团队', def: me.team || s.team }
      ], {}, { formId: 'set-profile' }) + '</div>' +
      '<div class="sec"><div class="sec-t">消息通知</div><div class="panel"><div class="panel-body">' +
      toggleRow('notifyMeeting', '开会提醒', s.notifyMeeting, '管理端发送会议提醒时弹窗通知') +
      toggleRow('notifyAudit', '审核结果', s.notifyAudit, '资质审核状态变化提醒') +
      toggleRow('notifyPoints', '积分变动', s.notifyPoints, '积分获得、兑换扣减时提醒') +
      toggleRow('notifyOrders', '订单动态', s.notifyOrders, '订货单提交与处理状态提醒') +
      '</div></div></div>' +
      '<div class="sec"><div class="sec-t">业务偏好</div>' + U.form([
        { k: 'motion', t: '界面动效', type: 'checkbox', def: s.motion, ph: '开启动效（关闭后页面动画降级）', full: true }
      ], {}, { formId: 'set-pref' }) + '</div>' +
      '<div class="sec small muted">设置保存在本机并随业务数据同步，管理员端可查看配置生效情况。</div></div>';
  }
  function toggleRow(key, label, on, desc) {
    return '<div class="row between" style="padding:10px 0;border-bottom:1px solid var(--line)">' +
      '<div><div style="font-size:13px;font-weight:600">' + label + '</div><div class="small muted">' + desc + '</div></div>' +
      '<label class="switch"><input type="checkbox" data-toggle="' + key + '"' + (on ? ' checked' : '') + '><span class="slider"></span></label></div>';
  }
  ROUTES['profile.settings'].after = function () {
    var f1 = document.getElementById('set-profile'), f2 = document.getElementById('set-pref');
    if (f1) f1.onsubmit = function (e) {
      e.preventDefault(); var d = U.readForm(document, 'set-profile');
      S.setSettings(state.user, { name: d.name, phone: d.phone, team: d.team });
      var u = S.find('users', state.user); if (u) S.update('users', state.user, { name: d.name, phone: d.phone, team: d.team });
      S.toast('个人资料已保存');
    };
    if (f2) f2.onsubmit = function (e) {
      e.preventDefault(); var d = U.readForm(document, 'set-pref');
      S.setSettings(state.user, { motion: !!d.motion });
      document.body.classList.toggle('no-motion', !d.motion);
      S.toast('业务偏好已保存');
    };
    document.querySelectorAll('[data-toggle]').forEach(function (t) {
      t.onchange = function () { var p = {}; p[t.dataset.toggle] = t.checked; S.setSettings(state.user, p); S.toast('通知设置已更新'); };
    });
    var s = S.getSettings(state.user); document.body.classList.toggle('no-motion', !s.motion);
  };

  function pageSecurity() {
    var me = S.find('users', state.user) || { username: state.user };
    return '<div class="mobile-scroll mt3"><div class="sec" style="margin-top:0"><div class="sec-t">账号信息</div><div class="panel"><div class="panel-body">' +
      U.detail([{ label: '登录账号', value: state.user }, { label: '账号状态', value: me.status || 'ACTIVE', raw: true, render: S.statusBadge(me.status || 'ACTIVE') },
        { label: '授权地区', value: authorizedRegion() }, { label: '所属县区', value: me.county || '—' }, { label: '角色', value: '县区经理（注册审核通过）' }, { label: '最后登录', value: S.today() }]) +
      '</div></div></div>' +
      '<div class="sec"><div class="sec-t">修改密码</div>' + U.form([
        { k: 'old', t: '当前密码', type: 'password', required: true, full: true },
        { k: 'pwd', t: '新密码', type: 'password', required: true, ph: '至少 10 位，建议字母+数字+符号', full: true },
        { k: 'pwd2', t: '确认新密码', type: 'password', required: true, full: true }
      ], {}, { formId: 'sec-form' }) + '</div>' +
      '<div class="sec"><div class="sec-t">安全建议</div><div class="panel"><div class="panel-body small muted" style="line-height:1.9">' +
      '· 请使用不少于 10 位、包含字母、数字和符号的独立密码。<br>' +
      '· 连续 5 次密码错误账号将被锁定 15 分钟。<br>' +
      '· 县区经理代客户下单、兑换须记录操作人并由客户确认。<br>' +
      '· 跨药店数据访问由服务端强制隔离，返回 403。</div></div></div></div>';
  }
  ROUTES['profile.security'].after = function () {
    var f = document.getElementById('sec-form'); if (!f) return;
    f.onsubmit = function (e) {
      e.preventDefault(); var d = U.readForm(document, 'sec-form');
      if (!d.pwd || d.pwd.length < 10) { S.toast('新密码至少 10 位', 'err'); return; }
      if (d.pwd !== d.pwd2) { S.toast('两次密码不一致', 'err'); return; }
      if (!window.__AUTH__ || !window.__AUTH__.password) {
        S.toast('密码服务未加载，请刷新重试', 'err'); return;
      }
      var btn = f.querySelector('button[type="submit"]');
      if (btn) { btn.disabled = true; btn.textContent = '正在修改…'; }
      window.__AUTH__.password(d.old, d.pwd).then(function () {
        S.toast('密码修改成功，请妥善保管');
        f.reset();
      }).catch(function (error) {
        S.toast(error.message || '密码修改失败', 'err');
      }).finally(function () {
        if (btn) { btn.disabled = false; btn.textContent = '保存'; }
      });
    };
  };

  function pageOwnRegister() {
    var mine = S.get('registrations').filter(function (r) { return r.username === state.user; });
    var list = mine.length ? mine : S.get('registrations').slice(0, 2);
    return '<div class="mobile-scroll mt3">' +
      '<div class="panel"><div class="panel-body small muted">我的注册申请：无需手机验证码，提交后进入待审核。审核通过后方可登录；未通过可修改资料后重新提交。</div></div>' +
      list.map(function (r) {
        return '<div class="list-item mt3"><div class="li-t">' + esc(r.name) + '（' + esc(r.username) + '）' + S.statusBadge(r.status) + '</div>' +
          '<div class="li-s">' + esc(r.county) + ' · ' + esc(r.team || '') + ' · 提交于 ' + esc(r.submittedAt) + '<br>' + esc(r.note || (r.status === 'PENDING' ? '等待管理员审核' : '审核完成')) + '</div></div>';
      }).join('') + '</div>';
  }
  function pageHelp() {
    var rule = activePointsRule();
    return '<div class="mobile-scroll mt3"><div class="panel"><div class="panel-body">' +
      '<h3 style="font-size:14px;margin-bottom:10px">县区经理端功能说明</h3>' +
      '<div class="small muted" style="line-height:2">1. <b>注册审核</b>：无需手机验证码，提交后待管理员审核，通过后登录。<br>' +
      '2. <b>客户资质</b>：新增证照并上传，管理端审核通过后可用于下单。<br>' +
      '3. <b>购物广场</b>：按图片、价格、活动方案选药，支持数量调整。<br>' +
      '4. <b>订货单</b>：按参考价选品后直接提交，管理员后台同步显示药店、药品明细和订货金额，无需付款。<br>' +
      '5. <b>业绩排名</b>：按县区、当日或日期范围查询。<br>' +
      '6. <b>积分体系</b>：当前1元=' + rule.earnRate + '分，可兑换礼品，兑换后自动扣减。<br>' +
      '7. <b>药店账户</b>：管理员审核后由业务员选择账户操作，客户无需自行登录。<br>' +
      '8. <b>我的</b>：个人资料、通知偏好、账号安全与平台信息。</div></div></div></div>';
  }
  function pageAbout() {
    return '<div class="mobile-scroll"><div class="hero" style="padding:40px 18px 60px;text-align:center">' +
      '<div style="width:64px;height:64px;border-radius:18px;background:linear-gradient(135deg,#F5E6B8,#C9A84C);display:grid;place-items:center;margin:0 auto 14px;color:#134E4A;font-size:26px;font-weight:800">海</div>' +
      '<h2 style="font-size:20px">海涛团队订货系统</h2><p style="font-size:12px;opacity:.8;margin-top:6px">专业 · 可信 · 有温度</p></div>' +
      '<div class="sec" style="margin-top:-30px;position:relative;z-index:2"><div class="panel"><div class="panel-body">' +
      U.detail([{ label: '版本号', value: 'V1.0.0' }, { label: '适用端', value: '县区经理手机端 / 管理员电脑端 / 管理员手机端' },
        { label: '设计语言', value: '深青绿 #0F766E + 暖金 #C9A84C' }, { label: '数据说明', value: '业务数据由服务器统一保存并隔离授权' }]) +
      '</div></div></div>' +
      '<div class="sec"><div class="panel"><div class="panel-body small muted" style="line-height:1.9">' +
      '本平台覆盖县区经理注册审核、药店/诊所资质、参考价选品、订货单同步、业绩排名、会议提醒、活动政策与会员积分全链路。<br>' +
      '© 2026 海涛团队订货系统 · 内部业务系统</div></div></div></div>';
  }

  window.addEventListener('popstate', function () { if (state.logged) render(); });
  window.addEventListener('cloud:state', function () {
    if (!state.logged) return;
    var restoreSwitcher = !!document.querySelector('#global-modal [data-account-switch-list]');
    var customerSwitch = document.getElementById('customer-switch-popover');
    var restoreCustomerSwitcher = !!customerSwitch &&
      ((customerSwitch.matches && customerSwitch.matches(':popover-open')) || customerSwitch.classList.contains('open'));
    render();
    if (restoreSwitcher) openAccountSwitcher();
    if (restoreCustomerSwitcher) {
      var trigger = document.querySelector('[data-customer-switch-trigger]');
      if (trigger) trigger.click();
    }
  });
  window.__testNav = nav;
  window.__testBack = goBack;
  render();
})();
