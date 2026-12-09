/* ============================================================
   管理端手机端 · 审批工作台（3-4 级页面）
   ============================================================ */
(function () {
  'use strict';
  var S = window.Store, U = window.UI;
  var app = document.getElementById('app');
  document.body.classList.add('admin-mobile-app');
  var remembered = '';
  try { remembered = localStorage.getItem('hr-user') || ''; } catch (e) {}
  if (location.protocol !== 'file:' && window.__CLOUD_USER__) {
    var adminRoles = ['super_admin', 'county_admin', 'finance', 'operator'];
    remembered = window.__CLOUD_USER__ !== 'guest' && adminRoles.indexOf(window.__CLOUD_ROLE__) >= 0 ? window.__CLOUD_USER__ : '';
  }
  var state = { logged: !!remembered, route: remembered ? 'home' : null, params: {}, tab: 'home', productCategory: '全部' };
  var routeStack = [];
  var PRODUCT_CATEGORY_ORDER = S.productCategories;
  function productCategories(products) {
    return ['全部'].concat(PRODUCT_CATEGORY_ORDER);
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
      state.logged = false; state.route = null; state.params = {}; state.tab = 'home';
      routeStack.length = 0;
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
  function orderStateBadge(status) {
    if (['REGISTERED', 'PENDING_REVIEW', 'APPROVED', 'PAID'].indexOf(status) >= 0) {
      return '<span class="badge err">待仓库配货</span>';
    }
    if (status === 'PICKED') return '<span class="badge err">已配货待发货</span>';
    if (status === 'SHIPPED') return '<span class="badge ok">已发货待收货</span>';
    if (status === 'RECEIVED') return '<span class="badge ok">已完成</span>';
    return S.statusBadge(status);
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
    state.route = path; state.params = params || {}; render();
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
  function parseParams(s) { var o = {}; s.split('&').forEach(function (kv) { var a = kv.split('='); o[a[0]] = decodeURIComponent(a[1] || ''); }); return o; }
  function productImageBox(product, className) {
    var key = String(product && product.img || '');
    var mapped = key && !/^(data:image\/|https?:\/\/|\/uploads\/)/.test(key);
    var image = S.svgBox(key);
    if (className === 'mobile-product-detail-photo') {
      image = image.replace('width="30" height="36"', 'width="104" height="125"');
    }
    return '<div class="' + className + '"' + (mapped ? ' data-product-image-key="' + esc(key) + '"' : '') + '>' + image + '</div>';
  }

  var ROUTES = {
    home: pHome,
    approvals: pApprovals, 'approvals.reg': pRegList, 'approvals.reg.detail': pRegDetail,
    'approvals.customer': pCustomerList, 'approvals.customer.detail': pCustomerDetail,
    'approvals.license': pLicenseList, 'approvals.license.detail': pLicenseDetail,
    'approvals.payment': pPaymentList, 'approvals.payment.detail': pPaymentDetail,
    orders: pOrderRecords, 'orders.detail': pOrderDetail,
    data: pData, 'data.products': pProducts, 'data.products.detail': pProductDetail,
    'data.promotions': pPromotions, 'data.promotions.detail': pPromotionDetail,
    'data.gifts': pGifts, 'data.gifts.detail': pGiftDetail, 'data.gifts.edit': pGiftEdit,
    'data.rules': pRules,
    ranking: pRanking, 'ranking.detail': pRankingDetail,
    reminders: pReminders, 'reminders.detail': pReminderDetail, 'reminders.edit': pReminderEdit,
    notices: pNotices,
    profile: pProfile, 'profile.audit': pAudit
  };

  function render() {
    if (!state.logged) { renderLogin(); return; }
    var fn = ROUTES[state.route] || pHome;
    app.innerHTML = '<div class="mobile-shell">' + (state.route === 'home' ? '' : appbar()) + fn() + tabbar() + '</div>';
    U.animateCounters(app); bindCommon(); S.bindRipples(app); if (fn.after) fn.after();
  }
  function appbar() {
    var t = ({ approvals: '审批中心', orders: '订货单记录', data: '数据配置', ranking: '业绩排名', reminders: '开会提醒', notices: '通知', profile: '我的' })[state.route.split('.')[0]] || '管理端';
    return '<div class="appbar"><div class="back" data-back>‹</div><h2>' + esc(t) + '</h2><div class="act" data-nav="home">⌂</div></div>';
  }
  function tabbar() {
    var tabs = [{ k: 'home', t: '工作台', p: 'M3 10l9-7 9 7v10H3z' }, { k: 'approvals', t: '审批', p: 'M9 11l3 3L22 4M21 12v7H3V5h11' },
      { k: 'data', t: '配置', p: 'M4 7h16M4 12h16M4 17h10' }, { k: 'ranking', t: '业绩', p: 'M4 19V9m5 10V5m5 14v-7m5 7V8' },
      { k: 'profile', t: '我的', p: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 8a7 7 0 0 1 14 0' }];
    return '<div class="tabbar">' + tabs.map(function (x) {
      var on = state.tab === x.k || state.route.indexOf(x.k) === 0;
      return '<div class="tb ' + (on ? 'on' : '') + '" data-tab="' + x.k + '"><svg viewBox="0 0 24 24"><path d="' + x.p + '"/></svg><span>' + x.t + '</span></div>';
    }).join('') + '</div>';
  }
  function bindCommon() {
    app.querySelectorAll('[data-tab]').forEach(function (el) { el.onclick = function () { state.tab = el.dataset.tab; nav(el.dataset.tab); }; });
    app.querySelectorAll('[data-nav]').forEach(function (el) { el.onclick = function () { var p = el.dataset.nav.split('?'); nav(p[0], p[1] ? parseParams(p[1]) : {}); }; });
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
  }
  function qi(path, ic, t, bg) { return '<div class="qi" data-nav="' + path + '"><div class="ic" style="background:' + bg + '">' + ic + '</div><span>' + t + '</span></div>'; }

  function renderLogin() {
    app.innerHTML = '<div class="login-wrap"><div style="text-align:center;margin-bottom:26px">' +
      '<div style="width:58px;height:58px;border-radius:17px;background:linear-gradient(135deg,#F5E6B8,#C9A84C);display:grid;place-items:center;margin:0 auto 12px;color:#134E4A;font-size:23px;font-weight:800;box-shadow:0 10px 30px rgba(0,0,0,.2)">海</div>' +
      '<h1 style="font-size:23px">海涛团队订货系统 · 管理端</h1><p style="font-size:12px;opacity:.75;margin-top:5px">审批工作台 · 移动版</p></div>' +
      '<div class="login-card"><div class="field"><label>管理账号</label><input class="input" id="ad-user" placeholder="请输入管理员账号"></div>' +
      '<div class="field"><label>密码</label><input class="input" id="ad-pwd" type="password" placeholder="请输入密码"></div>' +
      '<button class="btn primary block lg mt4" id="ad-btn">登 录</button>' +
      '<div class="small muted center mt3">请使用管理员分配的账号和密码</div></div></div>';
    document.getElementById('ad-btn').onclick = function () {
      var u = document.getElementById('ad-user').value.trim(), p = document.getElementById('ad-pwd').value;
      loginAs(u, p);
    };
  }

  /* ============ 工作台 ============ */
  function homeTodoItems() {
    var registrations = S.get('registrations').filter(function (r) { return r.status === 'PENDING'; });
    var accounts = S.get('customerAccounts').filter(function (a) { return a.status === 'PENDING'; });
    var newOrders = S.get('orders').filter(function (o) { return o.status === 'REGISTERED' || o.status === 'PICKED'; });
    var licenses = S.get('licenses').filter(function (l) { return l.status === 'PENDING'; });
    return [
      { title: '县区经理注册审核', count: registrations.length, unit: '份待批', path: 'approvals.reg', color: 'warn' },
      { title: '药店账户审核', count: accounts.length, unit: '家待激活', path: 'approvals.customer', color: 'warn' },
      { title: '订货单记录', count: newOrders.length, unit: '单已登记', path: 'orders', color: 'info' },
      { title: '资质审核', count: licenses.length, unit: '份待审核', path: 'approvals.license', color: 'info' }
    ];
  }
  function mobileTodoTicker() {
    var items = homeTodoItems();
    function group() {
      return '<div class="mobile-todo-group">' + items.map(function (item) {
        return '<button type="button" class="mobile-todo-chip" data-nav="' + esc(item.path) + '" data-todo-focus>' +
          '<span class="mobile-todo-name">' + esc(item.title) + '</span>' +
          '<span class="badge ' + item.color + '">' + item.count + ' ' + item.unit + '</span></button>';
      }).join('') + '</div>';
    }
    return '<div class="sec mobile-todo-sec"><div class="mobile-todo-head"><div class="sec-t">实时待办</div><span class="small muted">向左滚动 · 点击处理</span></div>' +
      '<div class="mobile-todo-marquee" id="mobile-todo-marquee"><div class="mobile-todo-track">' + group() + group() + '</div></div></div>';
  }
  function pHome() {
    var pendReg = S.get('registrations').filter(function (r) { return r.status === 'PENDING'; }).length;
    var pendCust = S.get('customerAccounts').filter(function (a) { return a.status === 'PENDING'; }).length;
    var pendLic = S.get('licenses').filter(function (l) { return l.status === 'PENDING'; }).length;
    var registeredOrders = S.get('orders').filter(function (o) { return o.status === 'REGISTERED' || o.status === 'PICKED'; }).length;
    var sales = S.get('orders').filter(function (o) { return o.status !== 'REJECTED'; }).reduce(function (s, o) { return s + o.payable; }, 0);
    var loginUser = window.__CLOUD_USER__ || remembered || 'admin';
    var me = S.find('users', loginUser) || { name: '系统管理员', role: 'super_admin', avatar: '管', county: '双桥区' };
    var region = S.authorizedRegion(loginUser) || '承德地区';
    var area = me.county || '双桥区';
    return '<div class="mobile-scroll"><div class="hero"><div class="row between"><div><div class="small" style="opacity:.8">管理端 · 审批工作台</div><div style="font-size:19px;font-weight:700;margin-top:2px">' + esc(me.name) + ' · ' + esc(S.roleLabel(me.role)) + '</div></div>' +
      '<div class="avatar">' + esc(me.avatar || String(me.name || '管').charAt(0)) + '</div></div><div class="row mt3" style="gap:8px"><span class="badge" style="background:rgba(255,255,255,.16);color:#fff">📍 ' + esc(region) + ' · ' + esc(area) + '</span><span class="badge" style="background:rgba(255,255,255,.16);color:#fff">全量权限</span></div></div>' +
      '<div class="kpi-wrap"><div class="kpi" data-nav="approvals"><div class="lb">待办审批</div><div class="vl" style="color:var(--warn)">' + (pendReg + pendCust + pendLic) + '</div></div>' +
      '<div class="kpi" data-nav="ranking"><div class="lb">今日销售</div><div class="vl"><span class="counter" data-to="' + Math.round(sales) + '">0</span></div></div>' +
      '<div class="kpi" data-nav="data.gifts"><div class="lb">兑换待处理</div><div class="vl">' + S.get('pointRedemptions').filter(function (r) { return r.status === 'PENDING_FULFILL'; }).length + '</div></div></div>' +
      mobileTodoTicker() +
      '<div class="sec"><div class="sec-t">快捷审批</div><div style="display:grid;grid-template-columns:repeat(4,1fr);gap:7px">' +
      qi('approvals.reg', '👤', '注册审核', '#E6F5F2') + qi('approvals.customer', '🏪', '药店账户', '#FBF3DF') +
      qi('orders', '📦', '订单记录', '#E8F0FC') + qi('approvals.license', '📋', '资质', '#F3E9F7') + '</div></div>' +
      '<div class="sec"><div class="sec-t">我的待办</div>' +
      todo('approvals.reg', '👤', '县区经理注册审核', pendReg + ' 份申请待批复', 'warn') +
      todo('approvals.customer', '🏪', '药店账户审核', pendCust + ' 家药店待激活', 'warn') +
      todo('orders', '📦', '订货单记录', registeredOrders + ' 单已登记', 'info') +
      todo('approvals.license', '📋', '资质审核', pendLic + ' 份待审核', 'info') +
      '</div>' +
      '<div class="sec"><div class="sec-t">数据与协同</div><div style="display:grid;grid-template-columns:repeat(4,1fr);gap:7px">' +
      qi('data.products', '💊', '药品', '#E6F5F2') + qi('data.promotions', '🎯', '活动', '#FBF3DF') +
      qi('reminders', '📢', '会议', '#E8F0FC') + qi('ranking', '🏆', '排名', '#F3E9F7') + '</div></div>' +
      '<div class="sec"><button class="btn block" data-nav="profile.audit">查看审计日志 ›</button></div></div>';
  }
  function todo(path, ic, t, s, color) {
    return '<div class="li" data-nav="' + path + '"><div class="t"><span>' + ic + '</span>' + t + '<span class="badge ' + color + '" style="margin-left:auto">' + s + '</span></div></div>';
  }

  /* ============ 审批中心 ============ */
  function pApprovals() {
    return '<div class="mobile-scroll mt3"><div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px">' +
      qi('approvals.reg', '👤', '注册审核', '#E6F5F2') + qi('approvals.customer', '🏪', '药店账户', '#FBF3DF') +
      qi('approvals.license', '📋', '资质审核', '#E8F0FC') +
      qi('data.gifts', '🎁', '兑换履约', '#FBF3DF') +
      '</div><div class="sec"><div class="sec-t">待办汇总</div>' +
      todo('approvals.reg', '👤', '县区经理注册', S.get('registrations').filter(function (r) { return r.status === 'PENDING'; }).length + ' 待审', 'warn') +
      '</div></div>';
  }
  function pRegList() {
    return '<div class="mobile-scroll mt3">' + S.get('registrations').filter(function (r) { return r.status === 'PENDING'; }).map(function (r) {
      return '<div class="li" data-nav="approvals.reg.detail?id=' + r.id + '"><div class="t">' + esc(r.name) + '（' + esc(r.username) + '）' + S.statusBadge('PENDING') + '</div>' +
        '<div class="s">联系电话 ' + esc(r.phone || '—') + ' · ' + esc(r.county) + ' · ' + esc(r.team) + '<br>提交于 ' + esc(r.submittedAt) + ' · IP ' + esc(r.ip) + '</div></div>';
    }).join('') + '</div>';
  }
  function pRegDetail() {
    var r = S.find('registrations', state.params.id); if (!r) return '<div class="empty">记录不存在</div>';
    return '<div class="mobile-scroll mt3">' + U.detail([
      { label: '姓名', value: r.name }, { label: '账号', value: r.username }, { label: '县区', value: r.county },
      { label: '团队', value: r.team }, { label: '联系电话', value: r.phone }, { label: '提交IP', value: r.ip },
      { label: '状态', value: S.statusBadge(r.status), raw: true }
    ]) + '<div class="field mt4"><label>审核意见</label><textarea class="textarea" id="r-note"></textarea></div>' +
      '<div class="row mt3" style="gap:8px"><button class="btn danger grow" id="r-rej">驳回</button><button class="btn primary grow" id="r-appr">通过</button></div></div>';
  }
  pRegDetail.after = function () {
    var id = state.params.id;
    function act(st) {
      if (location.protocol !== 'file:' && window.__ACTIONS__) {
        window.__ACTIONS__.reviewRegistration(id, st, document.getElementById('r-note').value)
          .then(function () {
            updateLocalEntity('registrations', id, { status: st, note: document.getElementById('r-note').value });
            S.toast('审核完成');
            nav('approvals.reg');
          })
          .catch(function (e) { S.toast(e.message || '审核失败', 'err'); });
        return;
      }
      S.update('registrations', id, { status: st, note: document.getElementById('r-note').value });
      if (st === 'APPROVED') {
        var r = S.find('registrations', id);
        S.insert('users', { username: r.username, name: r.name, county: r.county, team: r.team, phone: r.phone, status: 'ACTIVE', avatar: r.name.charAt(0) });
      }
      S.toast('审核完成'); nav('approvals.reg');
    }
    document.getElementById('r-appr').onclick = function () { act('APPROVED'); };
    document.getElementById('r-rej').onclick = function () { act('REJECTED'); };
  };
  function pCustomerList() {
    return '<div class="mobile-scroll mt3">' + S.get('customerAccounts').filter(function (a) { return a.status === 'PENDING'; }).map(function (a) {
      var c = S.find('customers', a.customerId);
      return '<div class="li" data-nav="approvals.customer.detail?id=' + a.id + '"><div class="t">' + esc(c ? c.name : a.login) + S.statusBadge(a.status) + '</div>' +
        '<div class="s">归属 ' + esc(a.owner) + '<br>积分 ' + a.points.toLocaleString() + ' · ' + esc(a.county) + '</div></div>';
    }).join('') + '</div>';
  }
  function pCustomerDetail() {
    var a = S.find('customerAccounts', state.params.id); if (!a) return '<div class="empty">账号不存在</div>';
    var c = S.find('customers', a.customerId);
    var license = S.get('licenses').filter(function (l) { return l.customerId === a.customerId; }).sort(function (x, y) {
      return String(y.submittedAt || '').localeCompare(String(x.submittedAt || ''));
    })[0];
    return '<div class="mobile-scroll mt3">' + U.detail([
      { label: '主体类型', value: c ? S.qualificationTemplate(S.qualificationTypeOf(c)).label : '—' },
      { label: '客户名称', value: c ? c.name : '—' }, { label: '归属县区经理', value: a.owner },
      { label: '县区', value: a.county }, { label: '可用积分', value: a.points.toLocaleString() }, { label: '状态', value: a.status, raw: true, render: S.statusBadge(a.status) }
    ]) + (license ? '<div class="row mt3"><button class="btn primary block" data-nav="approvals.license.detail?id=' + license.id + '">查看资质资料与下载</button></div>' : '') +
      '<div class="row mt4" style="gap:8px">' +
      '<button class="btn danger grow" id="c-dis">禁用</button><button class="btn primary grow" id="c-appr">通过激活</button></div></div>';
  }
  pCustomerDetail.after = function () {
    var id = state.params.id;
    document.getElementById('c-appr').onclick = function () {
      var account = S.find('customerAccounts', id);
      var customer = account && S.find('customers', account.customerId);
      if (location.protocol === 'file:' && account && account.status !== 'ACTIVE') {
        S.insert('notifications', {
          userId: account.owner, title: '药店注册成功通知',
          content: (customer ? customer.name : '药店') + '（' + account.county + '）已通过管理员审核，业务员现在可以选择该药店账户选品下单。',
          type: 'CUSTOMER_APPROVED', read: false, createdAt: S.today()
        });
      }
      S.update('customerAccounts', id, { status: 'ACTIVE' }); S.toast('客户账号已激活'); nav('approvals.customer');
    };
    document.getElementById('c-dis').onclick = function () { S.update('customerAccounts', id, { status: 'DISABLED' }); S.toast('已禁用'); nav('approvals.customer'); };
  };
  function pLicenseList() {
    return '<div class="mobile-scroll mt3">' + S.get('licenses').filter(function (l) { return l.status === 'PENDING'; }).map(function (l) {
      var template = S.qualificationTemplate(S.qualificationTypeOf(l));
      var progress = S.qualificationProgress(l);
      return '<div class="li" data-nav="approvals.license.detail?id=' + l.id + '"><div class="t">' + esc(l.customerName) +
        '<span class="badge ' + (template.type === 'CLINIC' ? 'info' : 'gold') + '">' + esc(template.label) + '</span>' + S.statusBadge('PENDING') + '</div>' +
        '<div class="s">' + esc(l.type) + '<br>必备资料 ' + progress.complete + '/' + progress.required + '</div></div>';
    }).join('') + '</div>';
  }
  function pLicenseDetail() {
    var l = S.find('licenses', state.params.id); if (!l) return '<div class="empty">资质不存在</div>';
    var template = S.qualificationTemplate(S.qualificationTypeOf(l));
    return '<div class="mobile-scroll mt3">' + U.detail([
      { label: '主体类型', value: template.label }, { label: '客户名称', value: l.customerName },
      { label: '资料包', value: l.type },
      { label: '电子资料', value: S.qualificationDocuments(l).length + ' 份' }, { label: '状态', value: S.statusBadge(l.status), raw: true }
    ]) + U.qualificationDocumentCards(l) + '<div class="row mt4" style="gap:8px"><button class="btn danger grow" id="l-rej">驳回</button><button class="btn primary grow" id="l-appr">通过</button></div></div>';
  }
  pLicenseDetail.after = function () {
    var id = state.params.id;
    U.bindQualificationDocumentActions(app);
    document.getElementById('l-appr').onclick = function () { S.update('licenses', id, { status: 'ACTIVE' }); var l = S.find('licenses', id); S.update('customers', l.customerId, { licenseStatus: 'ACTIVE' }); S.toast('资质已通过'); nav('approvals.license'); };
    document.getElementById('l-rej').onclick = function () { S.update('licenses', id, { status: 'REJECTED' }); S.toast('已驳回'); nav('approvals.license'); };
  };
  function pOrderRecords() {
    var list = S.get('orders').slice().sort(function (a, b) {
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
    return '<div class="mobile-scroll mt3"><div class="row between mb3"><span class="small muted">共 ' + list.length + ' 张订货单 · 含药品明细</span><button class="btn primary sm" id="orders-export">导出 Excel</button></div>' + (list.length ? list.map(function (o) {
      return '<div class="li" data-nav="orders.detail?id=' + o.id + '"><div class="t">' + esc(o.customerName) + '</div>' +
        '<div class="s">' + esc(o.orderNo) + ' · ' + esc(o.salesmanName || o.salesman) + ' · ' + esc(o.county) + '<br>' +
        o.items.length + ' 种药品 · 订货金额 ' + S.money(o.payable) + '</div>' +
        '<div class="b"><span class="small muted">' + esc(o.registrationSource || '客户下单自动登记') + '</span><span class="small muted">查看明细 ›</span></div></div>';
    }).join('') : '<div class="empty">暂无订单记录</div>') + '</div>';
  }
  pOrderRecords.after = function () {
    var button = document.getElementById('orders-export');
    if (!button) return;
    button.onclick = function () {
      button.disabled = true;
      button.textContent = '生成中…';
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
    var action = '';
    if (o.status === 'REGISTERED') {
      action = '<div class="panel mt4"><div class="panel-body"><div class="row between"><div><b>仓库配货</b><div class="small muted mt1">核对药品和数量后确认</div></div><button class="btn primary sm" id="order-pick">确认配货</button></div></div></div>';
    } else if (o.status === 'PICKED') {
      action = '<div class="panel mt4"><div class="panel-head"><h3>物流发货</h3></div><div class="panel-body"><div class="field"><label>物流公司</label><select class="select" id="order-carrier">' +
        (shippers.length ? shippers.map(function (item) { return '<option value="' + esc(item.name) + '">' + esc(item.name) + '</option>'; }).join('') : '<option value="顺丰医药">顺丰医药</option>') +
        '</select></div><div class="field"><label>物流单号</label><input class="input" id="order-tracking" placeholder="请输入物流单号"></div>' +
        '<button class="btn primary block mt3" id="order-ship">确认物流发货</button></div></div>';
    }
    return '<div class="mobile-scroll mt3">' + U.detail([
      { label: '订单号', value: o.orderNo }, { label: '县区经理', value: o.salesmanName || o.salesman }, { label: '县区', value: o.county },
      { label: '药店', value: o.customerName }, { label: '订单状态', value: orderStateBadge(o.status), raw: true },
      { label: '配货时间', value: o.warehousePickedAt || '待配货' },
      { label: '物流公司', value: o.carrier || '待发货' }, { label: '物流单号', value: o.trackingNo || '待发货' },
      { label: '收货时间', value: o.customerReceivedAt || '待收货' },
      { label: '参考价合计', value: S.money(o.totalAmount) }, { label: '政策', value: o.promotion },
      { label: '订货金额', value: S.money(o.payable) },
      { label: '登记方式', value: o.registrationSource || '客户订单记录' }
    ]) + '<div class="panel mt4"><div class="panel-head"><h3>药品明细</h3></div><div class="panel-body">' +
      o.items.map(function (i) {
        return '<div class="row" style="align-items:flex-start;padding:10px 0;border-bottom:1px solid var(--line)">' +
          '<div class="thumb">' + S.svgBox(i.img) + '</div><div class="grow"><div style="font-weight:700">' + esc(i.name) + '</div>' +
          '<div class="small muted mt1">规格 ' + esc(i.spec || '—') + ' · 产地 ' + esc(i.origin || '—') + '</div>' +
          '<div class="row between mt2"><span class="small muted">' + S.money(i.price) + ' × ' + i.qty + '</span><b class="money">' + S.money(i.subtotal) + '</b></div></div></div>';
      }).join('') + '</div></div>' + action +
      '<div class="panel mt4"><div class="panel-head"><h3>订单闭环</h3></div><div class="panel-body">' + U.timeline([
        { t: '业务员提交订货单', d: o.createdAt, done: true },
        { t: '仓库完成配货', d: o.warehousePickedAt || '待配货', done: !!o.warehousePickedAt },
        { t: '物流完成发货', d: o.shippedAt || '待发货', done: !!o.shippedAt },
        { t: '客户确认收货', d: o.customerReceivedAt || '待收货', done: !!o.customerReceivedAt }
      ]) + '</div></div></div>';
  }
  pOrderDetail.after = function () {
    var id = state.params.id;
    var pick = document.getElementById('order-pick');
    if (pick) pick.onclick = function () {
      pick.disabled = true; pick.textContent = '正在确认…';
      if (location.protocol !== 'file:' && window.__ACTIONS__) {
        window.__ACTIONS__.pickOrder(id).then(function () {
          S.update('orders', id, {
            status: 'PICKED', warehousePickedAt: new Date().toISOString(),
            warehouseOperator: window.__CLOUD_USER__ || state.user || 'admin'
          });
          render();
        })
          .catch(function (error) {
            pick.disabled = false; pick.textContent = '确认配货';
            S.toast(error.message || '配货确认失败', 'err');
          });
      } else {
        S.update('orders', id, { status: 'PICKED', warehousePickedAt: S.today() }); render();
      }
    };
    var ship = document.getElementById('order-ship');
    if (ship) ship.onclick = function () {
      var carrier = document.getElementById('order-carrier').value.trim();
      var trackingNo = document.getElementById('order-tracking').value.trim();
      if (!carrier || !trackingNo) { S.toast('请填写物流公司和物流单号', 'err'); return; }
      ship.disabled = true; ship.textContent = '正在确认…';
      if (location.protocol !== 'file:' && window.__ACTIONS__) {
        window.__ACTIONS__.ship(id, carrier, trackingNo).then(function () {
          S.update('orders', id, {
            status: 'SHIPPED', carrier: carrier, trackingNo: trackingNo,
            shippedAt: new Date().toISOString()
          });
          render();
        })
          .catch(function (error) {
            ship.disabled = false; ship.textContent = '确认物流发货';
            S.toast(error.message || '发货确认失败', 'err');
          });
      } else {
        S.update('orders', id, { status: 'SHIPPED', carrier: carrier, trackingNo: trackingNo, shippedAt: S.today() }); render();
      }
    };
  };
  function pPaymentList() {
    return '<div class="mobile-scroll mt3">' + S.get('payments').filter(function (p) { return p.status === 'PENDING' && p.channel === '账户支付'; }).map(function (p) {
      return '<div class="li" data-nav="approvals.payment.detail?id=' + p.id + '"><div class="t">' + esc(p.channel) + S.statusBadge('PENDING') + '</div>' +
        '<div class="s">' + esc(p.paymentNo) + '<br>' + esc(p.subject) + ' · ' + esc(p.orderNo) + '</div><div class="b"><span class="money">' + S.money(p.amount) + '</span></div></div>';
    }).join('') + '</div>';
  }
  function pPaymentDetail() {
    var p = S.find('payments', state.params.id); if (!p) return '<div class="empty">支付单不存在</div>';
    return '<div class="mobile-scroll mt3">' + U.detail([
      { label: '支付单号', value: p.paymentNo }, { label: '订单号', value: p.orderNo }, { label: '渠道', value: p.channel },
      { label: '收款主体', value: p.subject }, { label: '金额', value: S.money(p.amount) }, { label: '状态', value: p.status, raw: true, render: S.statusBadge(p.status) }
    ]) + '<div class="row mt4" style="gap:8px"><button class="btn danger grow" id="p-rej">驳回</button><button class="btn primary grow" id="p-conf">确认到账</button></div></div>';
  }
  pPaymentDetail.after = function () {
    var id = state.params.id;
    document.getElementById('p-conf').onclick = function () {
      if (location.protocol !== 'file:' && window.__ACTIONS__) {
        window.__ACTIONS__.confirmPayment(id).then(function () {
          updateLocalEntity('payments', id, { status: 'PAID', paidAt: S.today() });
          S.toast('账户支付已确认');
          nav('approvals.payment');
        })
          .catch(function (e) { S.toast(e.message || '确认失败', 'err'); });
      } else {
        S.update('payments', id, { status: 'PAID', paidAt: S.today() }); S.toast('账户支付已确认'); nav('approvals.payment');
      }
    };
    document.getElementById('p-rej').onclick = function () {
      if (location.protocol !== 'file:' && window.__ACTIONS__) {
        window.__ACTIONS__.rejectPayment(id).then(function () {
          updateLocalEntity('payments', id, { status: 'FAILED' });
          S.toast('已驳回');
          nav('approvals.payment');
        })
          .catch(function (e) { S.toast(e.message || '驳回失败', 'err'); });
      } else {
        S.update('payments', id, { status: 'FAILED' }); S.toast('已驳回'); nav('approvals.payment');
      }
    };
  };

  /* ============ 数据配置 ============ */
  function pData() {
    return '<div class="mobile-scroll mt3"><div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px">' +
      qi('data.products', '💊', '药品管理', '#E6F5F2') + qi('data.promotions', '🎯', '活动政策', '#FBF3DF') +
      qi('data.gifts', '🎁', '兑换广场', '#E8F0FC') + qi('data.rules', '⚙️', '积分规则', '#F3E9F7') +
      '</div><div class="sec"><div class="sec-t">说明</div><div class="li"><div class="s">管理端修改后同步到县区经理端与客户端。药品需上架、活动需启用、兑换商品需上架才会对前端可见。</div></div></div></div>';
  }
  function pProducts() {
    var all = S.get('products');
    var current = state.productCategory || '全部';
    var products = all.filter(function (p) { return current === '全部' || p.cat === current; });
    var cats = productCategories(all);
    return '<div class="mobile-scroll mt3"><div class="row" style="gap:6px;overflow:auto;padding-bottom:7px">' + cats.map(function (c) {
      return '<button class="btn sm ' + (current === c ? 'primary' : '') + '" data-product-cat="' + esc(c) + '">' + esc(c) + '</button>';
    }).join('') + '</div><div class="small muted mb3">' + (current === '全部' ? '全部药品' : '当前分类：' + esc(current)) + ' · 共 ' + products.length + ' 种</div>' +
      (products.length ? products.map(function (p) {
      return '<div class="li mobile-product-row" data-product-row data-product-category="' + esc(p.cat) + '" data-nav="data.products.detail?id=' + p.id + '">' +
        productImageBox(p, 'mobile-product-list-photo') +
        '<div class="grow"><div class="t">' + esc(p.name) + S.statusBadge(p.status) + '</div>' +
        '<div class="s">' + esc(p.cat) + ' · ' + esc(p.spec) + ' · ' + esc(p.origin) + '<br>零售 ' + S.money(p.price) + ' · 会员 ' + S.money(p.memberPrice) + ' · 库存 ' + p.stock + '</div></div><span class="muted">›</span></div>';
    }).join('') : '<div class="empty"><div class="ico">💊</div>该分类暂无药品</div>') + '</div>';
  }
  function pProductDetail() {
    var p = S.find('products', state.params.id); if (!p) return '<div class="empty">药品不存在</div>';
    return '<div class="mobile-scroll mt3"><section class="mobile-product-detail-hero">' +
      productImageBox(p, 'mobile-product-detail-photo') +
      '<div class="mobile-product-detail-summary"><div class="small muted">' + esc(p.cat || '未分类') + '</div>' +
      '<h3>' + esc(p.name) + '</h3><div class="small muted">' + esc(p.spec) + '</div>' +
      '<div class="row mt2" style="gap:8px"><strong class="money">' + S.money(p.price) + '</strong>' + S.statusBadge(p.status) + '</div>' +
      '<div class="small muted mt2">可用库存 ' + p.stock + ' 件</div></div></section>' + U.detail([
      { label: '药品名称', value: p.name }, { label: '编码', value: p.code }, { label: '规格', value: p.spec },
      { label: '产地', value: p.origin }, { label: '厂家', value: p.maker }, { label: '分类', value: p.cat },
      { label: '零售价', value: S.money(p.price) }, { label: '参考价', value: S.money(p.memberPrice) },
      { label: '可用库存', value: p.stock + ' 件' }, { label: '药品类别', value: p.rx ? '处方药' : '非处方药' },
      { label: '状态', value: S.statusBadge(p.status), raw: true }
    ]) + '<div class="row mt4" style="gap:8px"><button class="btn grow" id="pd-off">下架并同步</button><button class="btn primary grow" id="pd-on">上架并同步</button></div></div>';
  }
  pProductDetail.after = function () {
    var id = state.params.id;
    var on = document.getElementById('pd-on');
    var off = document.getElementById('pd-off');
    function setStatus(status) {
      var product = S.find('products', id);
      if (!product) return;
      on.disabled = true; off.disabled = true;
      function finish(ok, message) {
        if (ok) {
          product.status = status;
          S.save();
          S.toast(message);
          goBack();
          return;
        }
        on.disabled = false; off.disabled = false;
        S.toast(message || '保存失败，请重试', 'err');
      }
      if (location.protocol !== 'file:' && window.__ACTIONS__) {
        window.__ACTIONS__.entityUpdate('products', id, { status: status })
          .then(function () { finish(true, status === 'ACTIVE' ? '已上架，电脑端将自动同步' : '已下架，电脑端将自动同步'); })
          .catch(function (e) { finish(false, e.message || '保存失败，请重试'); });
      } else {
        S.update('products', id, { status: status });
        finish(true, status === 'ACTIVE' ? '已上架' : '已下架');
      }
    }
    on.onclick = function () { setStatus('ACTIVE'); };
    off.onclick = function () { setStatus('OFFLINE'); };
  };
  function pPromotions() {
    return '<div class="mobile-scroll mt3">' + S.get('promotions').map(function (m) {
      return '<article class="activity-list-card" data-nav="data.promotions.detail?id=' + m.id + '">' +
        '<div class="activity-cover"><img src="' + esc(U.promotionImage(m)) + '" alt="' + esc(m.title) + '活动图片">' +
        '<div class="activity-overlay"><span class="tag g">' + esc(m.status === 'ACTIVE' ? '已启用' : (m.status === 'DRAFT' ? '草稿' : '已停用')) + '</span></div></div>' +
        '<div class="activity-list-body"><div class="activity-list-title"><span>' + esc(m.title) + '</span>' + S.statusBadge(m.status) + '</div>' +
        '<div class="activity-list-summary">' + esc(m.summary || m.rule) + '</div><div class="activity-list-desc">' + esc(U.promotionDescription(m)) + '</div>' +
        '<div class="activity-list-meta"><span class="tag">' + esc(m.rule) + '</span><span class="tag">' + m.productIds.length + ' 种药品</span></div></div></article>';
    }).join('') + '</div>';
  }
  function pPromotionDetail() {
    var m = S.find('promotions', state.params.id); if (!m) return '<div class="empty">活动不存在</div>';
    var products = m.productIds.map(function (id) { return S.find('products', id); }).filter(Boolean);
    return '<div class="mobile-scroll mt3"><div class="mobile-activity-cover"><img src="' + esc(U.promotionImage(m)) + '" alt="' + esc(m.title) + '活动图片"></div>' +
      '<div class="sec"><div class="activity-list-title"><span>' + esc(m.title) + '</span>' + S.statusBadge(m.status) + '</div>' +
      '<div class="activity-list-summary">' + esc(m.summary || m.rule) + '</div></div>' +
      '<div class="card" style="padding:15px"><div class="sec-t">活动详细说明</div><div class="activity-copy">' + esc(U.promotionDescription(m)) + '</div></div>' +
      '<div class="mt3">' + U.detail([
        { label: '类型', value: m.type }, { label: '核心政策', value: m.rule },
        { label: '有效期', value: m.start + ' 至 ' + m.end }, { label: '适用药品', value: products.length + ' 种' },
        { label: '状态', value: m.status, raw: true, render: S.statusBadge(m.status) }
      ]) + '</div>' +
      '<div class="row mt4" style="gap:8px"><button class="btn grow" id="pm-generate">生成活动图片</button><button class="btn primary grow" id="pm-on">启用并同步前端</button></div></div>';
  }
  pPromotionDetail.after = function () {
    document.getElementById('pm-on').onclick = function () { S.update('promotions', state.params.id, { status: 'ACTIVE' }); S.toast('活动已启用'); goBack(); };
    document.getElementById('pm-generate').onclick = function () {
      U.openPosterGenerator({
        title: '生成活动图片',
        items: S.get('promotions'),
        itemId: state.params.id,
        onApply: function (result, item) {
          S.update('promotions', item.id, { image: result.image, imageTemplate: result.imageTemplate });
          render();
        }
      });
    };
  };
  function pGifts() {
    return '<div class="mobile-scroll mt3">' + S.get('giftProducts').map(function (g) {
      return '<div class="li gift-row-main" data-nav="data.gifts.detail?id=' + g.id + '">' + U.giftImage(g, 'gift-thumb') +
        '<div class="gift-row-copy"><div class="t">' + esc(g.name) + S.statusBadge(g.status) + '</div>' +
        '<div class="s">' + esc(g.spec) + '<br>' + g.points.toLocaleString() + ' 分 · 库存 ' + g.stock + ' · 限购 ' + g.limit + '</div></div></div>';
    }).join('') + '<button class="btn primary block mt3" data-nav="data.gifts.edit?mode=new">+ 上架兑换商品</button></div>';
  }
  function pGiftDetail() {
    var g = S.find('giftProducts', state.params.id); if (!g) return '<div class="empty">商品不存在</div>';
    return '<div class="mobile-scroll mt3"><div class="card" style="padding:20px;text-align:center">' + U.giftImage(g, 'gift-hero') +
      '<h3 style="font-size:17px;margin:0">' + esc(g.name) + '</h3><div class="small muted mt1">' + esc(g.spec) + '</div>' +
      '<div class="badge gold mt2">' + g.points.toLocaleString() + ' 分</div></div>' + U.detail([
      { label: '名称', value: g.name }, { label: '规格', value: g.spec }, { label: '所需积分', value: g.points.toLocaleString() },
      { label: '库存', value: g.stock }, { label: '限购', value: g.limit }, { label: '状态', value: g.status, raw: true, render: S.statusBadge(g.status) }
    ]) + '<button class="btn primary block mt4" data-nav="data.gifts.edit?id=' + g.id + '">编辑积分与数量</button></div>';
  }
  function pGiftEdit() {
    var g = state.params.mode === 'new' ? {} : S.find('giftProducts', state.params.id);
    if (!g) return '<div class="empty">商品不存在</div>';
    return '<div class="mobile-scroll mt3">' + U.form([
      { k: 'name', t: '商品名称', required: true, def: g.name }, { k: 'spec', t: '规格', required: true, def: g.spec },
      { k: 'points', t: '所需积分', type: 'number', required: true, def: g.points },
      { k: 'stock', t: '兑换数量（库存）', type: 'number', required: true, def: g.stock },
      { k: 'limit', t: '每人限购', type: 'number', def: g.limit || 2 },
      { k: 'img', t: '商品图片地址或图标', def: g.img || '🎁', hint: '支持图片 URL、/uploads 路径、Data URL 或 emoji 图标' }
    ], {}, { formId: 'gift-form', actions: '<button class="btn" data-back>取消</button><button type="submit" class="btn primary">保存同步</button>' }) + '</div>';
  }
  ROUTES['data.gifts.edit'].after = function () {
    var f = document.getElementById('gift-form'); if (!f) return;
    f.onsubmit = function (e) {
      e.preventDefault(); var v = U.readForm(app, 'gift-form');
      ['points', 'stock', 'limit'].forEach(function (k) { v[k] = +v[k] || 0; });
      v.status = 'ACTIVE';
      var saved = state.params.mode === 'new' ? S.insert('giftProducts', v) : S.update('giftProducts', state.params.id, v);
      S.toast('已同步到前端积分广场'); nav('data.gifts.detail?id=' + saved.id);
    };
    bindCommon();
  };
  function pRules() {
    return '<div class="mobile-scroll mt3">' + S.get('pointsRules').map(function (r) {
      return '<div class="li"><div class="t">1元 = ' + r.earnRate + '分' + S.statusBadge(r.status) + '</div>' +
        '<div class="s">取整 ' + r.rounding + ' · 计分时点 ' + r.timing + ' · ' + (r.expireMonths || '长期有效') + '</div></div>';
    }).join('') + '</div>';
  }

  /* ============ 排名/会议/我的 ============ */
  function pRanking() {
    var rows = S.rankings('全部');
    return '<div class="mobile-scroll mt3"><div class="field"><label>县区筛选</label><select class="select" id="rk-c"><option>全部</option>' + S.counts.map(function (c) { return '<option>' + c + '</option>'; }).join('') + '</select></div>' +
      '<div class="panel mt3"><div class="panel-head"><h3>业绩柱状图</h3></div><div class="panel-body" id="rk-chart">' + rankChart(rows) + '</div></div>' +
      '<div id="rk-list" class="mt3">' + rankList(rows) + '</div></div>';
  }
  function rankChart(rows) {
    return U.barChart(rows.map(function (r, i) {
      return { label: r.name, value: r.amount, accent: i === 0 };
    }), { format: function (v) { return '¥' + Number(v || 0).toLocaleString(); }, note: '县区经理销售额对比' });
  }
  function rankList(rows) {
    if (!rows.length) return '<div class="empty">暂无数据</div>';
    var max = rows[0].amount || 1;
    return rows.map(function (r, i) {
      return '<div class="li" data-nav="ranking.detail?user=' + encodeURIComponent(r.salesman) + '"><div class="t"><span class="badge ' + (i < 3 ? 'gold' : 'muted') + '">' + (i + 1) + '</span>' + esc(r.name) + '</div>' +
        '<div class="s">' + esc(r.county) + ' · ' + r.orders + ' 单</div><div class="progress mt2"><i style="width:' + (r.amount / max * 100) + '%"></i></div>' +
        '<div class="b"><span class="money">' + S.money(r.amount) + '</span></div></div>';
    }).join('');
  }
  pRanking.after = function () {
    var c = document.getElementById('rk-c');
    if (c) c.onchange = function () {
      var rows = S.rankings(c.value);
      document.getElementById('rk-chart').innerHTML = rankChart(rows);
      document.getElementById('rk-list').innerHTML = rankList(rows);
      bindCommon();
    };
  };
  function pRankingDetail() {
    var u = state.params.user, r = S.rankings('全部').filter(function (x) { return x.salesman === u; })[0] || { name: u, orders: 0, amount: 0, county: '—' };
    var os = S.get('orders').filter(function (o) { return o.salesman === u; });
    return '<div class="mobile-scroll mt3">' + U.detail([
      { label: '县区经理', value: r.name }, { label: '县区', value: r.county }, { label: '订单数', value: r.orders }, { label: '销售额', value: S.money(r.amount) }
    ]) + '<div class="sec"><div class="sec-t">订单明细</div>' + os.slice(0, 8).map(function (o) {
      return '<div class="li"><div class="t">' + esc(o.customerName) + orderStateBadge(o.status) + '</div><div class="s">' + esc(o.orderNo) + '</div><div class="b"><span class="money">' + S.money(o.payable) + '</span></div></div>';
    }).join('') + '</div></div>';
  }
  function pReminders() {
    return '<div class="mobile-scroll mt3">' + S.get('meetingReminders').map(function (m) {
      return '<div class="li" data-nav="reminders.detail?id=' + m.id + '"><div class="t">' + esc(m.title) + S.statusBadge(m.status) + '</div>' +
        '<div class="s">' + esc(m.topic) + ' · ' + esc(m.time) + '<br>' + esc(m.scope) + '</div></div>';
    }).join('') + '<button class="btn primary block mt3" data-nav="reminders.edit?mode=new">+ 新建开会提醒</button></div>';
  }
  function pReminderDetail() {
    var m = S.find('meetingReminders', state.params.id); if (!m) return '<div class="empty">提醒不存在</div>';
    return '<div class="mobile-scroll mt3">' + U.detail([
      { label: '主题', value: m.topic }, { label: '标题', value: m.title }, { label: '时间', value: m.time },
      { label: '范围', value: m.scope }, { label: '送达', value: m.reach }, { label: '已读', value: m.read },
      { label: '内容', value: m.content, full: true }, { label: '状态', value: m.status, raw: true, render: S.statusBadge(m.status) }
    ]) + (m.status === 'DRAFT' ? '<button class="btn primary block mt4" id="rm-send">立即发送</button>' : '') + '</div>';
  }
  pReminderDetail.after = function () {
    var b = document.getElementById('rm-send'); if (!b) return;
    b.onclick = function () {
      if (location.protocol !== 'file:' && window.__ACTIONS__) {
        b.disabled = true;
        window.__ACTIONS__.sendReminder(state.params.id).then(function (j) {
          S.toast('已发送，覆盖 ' + j.reach + ' 名县区经理'); goBack();
        }).catch(function (e) { b.disabled = false; S.toast(e.message || '发送失败', 'err'); });
        return;
      }
      S.update('meetingReminders', state.params.id, { status: 'SENT', reach: 28 });
      var m = S.find('meetingReminders', state.params.id);
      S.insert('notifications', { userId: 'salesman', title: m.title, content: m.content, type: 'MEETING', read: false, createdAt: S.today() });
      S.toast('已发送，县区经理应用将收到通知'); goBack();
    };
  };
  function pReminderEdit() {
    var m = state.params.mode === 'new' ? {} : S.find('meetingReminders', state.params.id);
    if (!m) return '<div class="empty">提醒不存在</div>';
    var meetingTime = S.splitDateTime(m.time);
    return '<div class="mobile-scroll mt3">' + U.form([
      { k: 'topic', t: '主题', required: true, def: m.topic }, { k: 'title', t: '标题', required: true, def: m.title },
      { k: 'meetingDate', t: '会议日期', type: 'date', required: true, def: meetingTime.date },
      { k: 'meetingClock', t: '会议时间', type: 'select', required: true, options: S.timeSelectOptions(meetingTime.time), def: meetingTime.time },
      { k: 'scope', t: '范围', type: 'select', options: ['全员'].concat(S.areasForRegion('承德地区')), def: m.scope || '全员' },
      { k: 'content', t: '内容', type: 'textarea', full: true, required: true, def: m.content }
    ], {}, { formId: 'rm-form', actions: '<button class="btn" data-back>取消</button><button type="submit" class="btn primary">保存</button>' }) + '</div>';
  }
  ROUTES['reminders.edit'].after = function () {
    var f = document.getElementById('rm-form'); if (!f) return;
    f.onsubmit = function (e) {
      e.preventDefault(); var v = U.readForm(app, 'rm-form'); v.status = 'DRAFT'; v.reach = 0; v.read = 0;
      v.time = v.meetingDate + ' ' + v.meetingClock;
      delete v.meetingDate; delete v.meetingClock;
      var saved = state.params.mode === 'new' ? S.insert('meetingReminders', v) : S.update('meetingReminders', state.params.id, v);
      S.toast('提醒已保存'); nav('reminders.detail?id=' + saved.id);
    };
    bindCommon();
  };
  function pNotices() {
    return '<div class="mobile-scroll mt3">' + S.get('notifications').map(function (n) {
      return '<div class="li"><div class="t">' + (n.read ? '' : '<span class="dot pulse"></span>') + esc(n.title) + '</div><div class="s">' + esc(n.content) + '<br>' + esc(n.createdAt) + '</div></div>';
    }).join('') + '</div>';
  }
  function pProfile() {
    var loginUser = window.__CLOUD_USER__ || remembered || 'admin';
    var me = S.find('users', loginUser) || { name: '系统管理员', role: 'super_admin', avatar: '管', county: '双桥区' };
    return '<div class="mobile-scroll"><div class="hero" style="padding:18px 16px 40px"><div class="row"><div class="avatar" style="width:50px;height:50px;font-size:17px">' + esc(me.avatar || String(me.name || '管').charAt(0)) + '</div>' +
      '<div><div style="font-size:17px;font-weight:700">' + esc(me.name) + '</div><div class="small" style="opacity:.8">' + esc(S.roleLabel(me.role)) + ' · 承德地区 · ' + esc(me.county || '双桥区') + '</div></div></div></div>' +
      '<div class="sec" style="margin-top:-24px;position:relative;z-index:2"><div class="panel"><div class="panel-body">' +
      '<div class="row between" style="padding:11px 0;border-bottom:1px solid var(--line)" data-nav="profile.audit"><span>📜 审计日志</span><span class="muted">›</span></div>' +
      '<div class="row between" style="padding:11px 0;border-bottom:1px solid var(--line)" data-nav="reminders"><span>📢 开会提醒</span><span class="muted">›</span></div>' +
      '<div class="row between" style="padding:11px 0" data-nav="notices"><span>🔔 通知中心</span><span class="muted">›</span></div>' +
      '</div></div></div><div class="sec"><a class="btn block" href="../admin-pc/index.html">前往电脑管理控制台 ›</a>' +
      '<button class="btn danger block mt3" id="admin-logout">退出登录</button></div></div>';
  }
  pProfile.after = function () {
    var button = document.getElementById('admin-logout');
    if (!button) return;
    button.onclick = function () {
      U.confirm('退出登录', '确定退出当前管理员账号吗？', logoutAdmin, true);
    };
  };
  function pAudit() {
    return '<div class="mobile-scroll mt3">' + S.get('auditLogs').map(function (a) {
      return '<div class="li"><div class="t">' + esc(a.action) + '</div><div class="s">' + esc(a.actor) + ' · ' + esc(a.target) + '<br>' + esc(a.at) + ' · ' + esc(a.ip) + '</div></div>';
    }).join('') + '</div>';
  }

  window.__testNav = nav;
  window.__testBack = goBack;
  window.addEventListener('cloud:state', function () {
    if (state.logged) render();
  });
  render();
})();
