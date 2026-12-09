/* ============================================================
   海涛团队订货系统 · 共享数据层（localStorage 持久化）
   覆盖 SOP 全部实体：账号/审核/客户/资质/药品/活动/购物车/订单/
   支付/排名/会议/通知/积分/兑换/审计/任务拜访
   ============================================================ */
(function (global) {
  'use strict';
  var KEY = 'hr-med-store-v1';

  function uid(prefix) { return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function today(offset) {
    var d = new Date();
    if (offset) d.setDate(d.getDate() + offset);
    return d.toISOString().slice(0, 10);
  }
  function splitDateTime(value) {
    var match = /^(\d{4}-\d{2}-\d{2})(?:[T\s]+(\d{2}:\d{2}))?/.exec(String(value || '').trim());
    return {
      date: match ? match[1] : today(),
      time: match && match[2] ? match[2] : '15:00'
    };
  }
  function timeSelectOptions(value) {
    var options = [];
    for (var hour = 0; hour < 24; hour++) {
      options.push((hour < 10 ? '0' : '') + hour + ':00');
      options.push((hour < 10 ? '0' : '') + hour + ':30');
    }
    var selected = String(value || '').slice(0, 5);
    if (/^\d{2}:\d{2}$/.test(selected) && options.indexOf(selected) < 0) {
      options.push(selected);
      options.sort();
    }
    return options;
  }
  function money(n) { return '¥' + Number(n || 0).toFixed(2); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  var COUNTY_DEFS = [
    { name: '承德市', code: '130800', level: '市', group: '市区', sort: 0, status: 'ACTIVE' },
    { name: '双桥区', code: '130802', level: '区', group: '市区', sort: 1, status: 'ACTIVE' },
    { name: '双滦区', code: '130803', level: '区', group: '市区', sort: 2, status: 'ACTIVE' },
    { name: '鹰手营子矿区', code: '130804', level: '区', group: '市区', sort: 3, status: 'ACTIVE' },
    { name: '承德县', code: '130821', level: '县', group: '县', sort: 4, status: 'ACTIVE' },
    { name: '兴隆县', code: '130822', level: '县', group: '县', sort: 5, status: 'ACTIVE' },
    { name: '滦平县', code: '130824', level: '县', group: '县', sort: 6, status: 'ACTIVE' },
    { name: '隆化县', code: '130825', level: '县', group: '县', sort: 7, status: 'ACTIVE' },
    { name: '丰宁满族自治县', code: '130826', level: '自治县', group: '自治县', sort: 8, status: 'ACTIVE' },
    { name: '宽城满族自治县', code: '130827', level: '自治县', group: '自治县', sort: 9, status: 'ACTIVE' },
    { name: '围场满族蒙古族自治县', code: '130828', level: '自治县', group: '自治县', sort: 10, status: 'ACTIVE' },
    { name: '平泉市', code: '130881', level: '县级市', group: '县级市', sort: 11, status: 'ACTIVE' }
  ];
  var CHENGDE_AREAS = COUNTY_DEFS.filter(function (item) { return item.name !== '承德市'; }).map(function (item) { return item.name; });
  var COUNTIES = COUNTY_DEFS.map(function (item) { return item.name; });
  var REGIONS = [{ name: '承德地区', areas: CHENGDE_AREAS.slice() }];
  var PRODUCT_CATEGORIES = ['抗微生物药（抗生素）', '解热镇痛抗炎药', '心血管系统用药', '消化系统用药', '降血糖药（内分泌系统用药）', '营养补充药', '中成药'];
  var REGION_ALIASES = {
    '承德市': '承德地区', '济南市': '承德地区', '石家庄市': '承德地区',
    '北京市': '承德地区', '天津市': '承德地区',
    '丰宁县': '承德地区', '宽城县': '承德地区', '围场县': '承德地区', '平泉县': '承德地区'
  };
  var PRODUCT_SEED = [
    { name: '连花清瘟胶囊', spec: '0.35g×24粒/盒', origin: '河北·石家庄', maker: '石家庄以岭药业', price: 22.00, memberPrice: 18.50, stock: 486, cat: '中成药', rx: false, img: 'A' },
    { name: '阿莫西林胶囊', spec: '0.25g×36粒/盒', origin: '山东·济南', maker: '济南永宁制药', price: 12.80, memberPrice: 12.80, stock: 1200, cat: '抗微生物药（抗生素）', rx: true, img: 'B' },
    { name: '复方丹参滴丸', spec: '27mg×180丸/瓶', origin: '天津·滨海', maker: '天津天士力', price: 42.00, memberPrice: 36.00, stock: 320, cat: '心血管系统用药', rx: false, img: 'C' },
    { name: '二甲双胍缓释片', spec: '0.5g×30片/盒', origin: '江苏·连云港', maker: '江苏德源药业', price: 9.60, memberPrice: 9.60, stock: 860, cat: '降血糖药（内分泌系统用药）', rx: true, img: 'D' },
    { name: '布洛芬缓释胶囊', spec: '0.3g×20粒/盒', origin: '山东·青岛', maker: '青岛黄海制药', price: 15.50, memberPrice: 13.80, stock: 640, cat: '解热镇痛抗炎药', rx: false, img: 'E' },
    { name: '藿香正气口服液', spec: '10ml×10支/盒', origin: '四川·绵阳', maker: '四川太极集团', price: 18.00, memberPrice: 15.50, stock: 520, cat: '中成药', rx: false, img: 'F' },
    { name: '头孢克肟分散片', spec: '0.1g×12片/盒', origin: '广东·广州', maker: '广州白云山', price: 28.00, memberPrice: 24.00, stock: 280, cat: '抗微生物药（抗生素）', rx: true, img: 'G' },
    { name: '硝苯地平控释片', spec: '30mg×7片/盒', origin: '上海·浦东', maker: '上海现代制药', price: 33.00, memberPrice: 29.00, stock: 410, cat: '心血管系统用药', rx: true, img: 'H' },
    { name: '板蓝根颗粒', spec: '10g×20袋/包', origin: '广东·佛山', maker: '广州白云山', price: 11.80, memberPrice: 10.50, stock: 980, cat: '中成药', rx: false, img: 'I' },
    { name: '奥美拉唑肠溶胶囊', spec: '20mg×21粒/盒', origin: '山东·烟台', maker: '烟台荣昌制药', price: 19.90, memberPrice: 17.00, stock: 730, cat: '消化系统用药', rx: false, img: 'J' },
    { name: '甘油果糖氯化钠注射液', spec: '250ml/瓶', origin: '辽宁·大连', maker: '大连天宇药业', price: 26.00, memberPrice: 26.00, stock: 190, cat: '心血管系统用药', rx: true, img: 'K' },
    { name: '维生素C片', spec: '0.1g×100片/瓶', origin: '山东·济南', maker: '济南永宁制药', price: 6.50, memberPrice: 5.80, stock: 1500, cat: '营养补充药', rx: false, img: 'L' }
  ];
  function normalizeProductCategory(value) {
    var text = String(value == null ? '' : value).trim();
    var aliases = {
      '抗微生物药': PRODUCT_CATEGORIES[0], '抗生素': PRODUCT_CATEGORIES[0], '抗菌药': PRODUCT_CATEGORIES[0],
      '解热镇痛': PRODUCT_CATEGORIES[1], '解热镇痛抗炎': PRODUCT_CATEGORIES[1],
      '心脑血管': PRODUCT_CATEGORIES[2], '心血管': PRODUCT_CATEGORIES[2], '输液': PRODUCT_CATEGORIES[2],
      '消化系统': PRODUCT_CATEGORIES[3], '慢病用药': PRODUCT_CATEGORIES[4],
      '降血糖药': PRODUCT_CATEGORIES[4], '内分泌系统用药': PRODUCT_CATEGORIES[4],
      '营养补充': PRODUCT_CATEGORIES[5], '中成药': PRODUCT_CATEGORIES[6]
    };
    if (PRODUCT_CATEGORIES.indexOf(text) >= 0) return text;
    if (aliases[text]) return aliases[text];
    if (/(?:胰岛素|格列|双胍|降糖)/.test(text)) return PRODUCT_CATEGORIES[4];
    if (/(?:维生素|钙片|营养|氨基酸)/.test(text)) return PRODUCT_CATEGORIES[5];
    if (/(?:心|血压|血脂|丹参|硝苯)/.test(text)) return PRODUCT_CATEGORIES[2];
    if (/(?:胃|肠|拉唑|消化)/.test(text)) return PRODUCT_CATEGORIES[3];
    if (/(?:痛|热|炎|布洛芬)/.test(text)) return PRODUCT_CATEGORIES[1];
    if (/(?:霉素|西林|头孢|沙星|抗微生物|抗菌)/.test(text)) return PRODUCT_CATEGORIES[0];
    return PRODUCT_CATEGORIES[6];
  }
  var GIFTS = [
    { name: '恒温保温杯', spec: '500ml 316不锈钢', points: 1000, stock: 45, img: '🎁' },
    { name: '品牌双肩包', spec: '商务通勤款', points: 2500, stock: 20, img: '🎒' },
    { name: '精制礼盒套装', spec: '节日定制款', points: 5000, stock: 12, img: '🎀' },
    { name: '电子血压计', spec: '上臂式全自动', points: 8000, stock: 8, img: '🩺' },
    { name: '健康体检卡', spec: '三甲医院通用', points: 12000, stock: 6, img: '💳' },
    { name: '便携按摩仪', spec: '颈椎肩颈两用', points: 3600, stock: 15, img: '💆' }
  ];
  var WAREHOUSES = [
    { id: 'W1', name: '承德中心仓', address: '承德市双桥区物流园', manager: '刘仓管', phone: '138****8101', status: 'ACTIVE' },
    { id: 'W2', name: '承德双滦仓', address: '承德市双滦区医药产业园', manager: '王仓管', phone: '138****8102', status: 'ACTIVE' },
    { id: 'W3', name: '承德平泉仓', address: '承德市平泉市医药产业园', manager: '赵仓管', phone: '138****8103', status: 'ACTIVE' }
  ];
  var SHIPPERS = [
    { id: 'S1', name: '顺丰医药', serviceType: '冷链/常温', contact: '顺丰客户经理', phone: '95338', status: 'ACTIVE' },
    { id: 'S2', name: '京东医药', serviceType: '常温配送', contact: '京东医药客户经理', phone: '950616', status: 'ACTIVE' },
    { id: 'S3', name: '海涛团队自有配送', serviceType: '区域配送', contact: '配送调度中心', phone: '400-800-1001', status: 'ACTIVE' },
    { id: 'S4', name: '华北冷链专线', serviceType: '冷链专线', contact: '冷链调度中心', phone: '400-800-1002', status: 'ACTIVE' }
  ];
  var PHARMACY_NAMES = ['仁和大药房', '康泰医药连锁', '百姓大药房', '益寿堂药店', '同德堂药房', '国大药房', '漱玉平民大药房', '立健药店', '鑫源药房', '健康人大药房', '百草堂药店', '普惠药房'];
  var SALESMEN = [
    { username: 'salesman', name: '张明远', county: '双桥区', team: '承德一部', phone: '138****2019', status: 'ACTIVE', avatar: '张' },
    { username: 'wangjg', name: '王建国', county: '双桥区', team: '承德一部', phone: '139****3366', status: 'ACTIVE', avatar: '王' },
    { username: 'chenli', name: '陈丽', county: '双滦区', team: '承德二部', phone: '137****6688', status: 'ACTIVE', avatar: '陈' },
    { username: 'liuwei', name: '刘伟', county: '承德县', team: '承德二部', phone: '136****1122', status: 'ACTIVE', avatar: '刘' },
    { username: 'zhaomin', name: '赵敏', county: '鹰手营子矿区', team: '承德三部', phone: '135****7788', status: 'ACTIVE', avatar: '赵' },
    { username: 'sunhao', name: '孙浩', county: '兴隆县', team: '承德三部', phone: '188****9900', status: 'PENDING', avatar: '孙' }
  ];

  function seed() {
    var products = PRODUCT_SEED.map(function (p, i) {
      return {
        id: 'P' + (1001 + i), code: 'YP' + String(1001 + i), name: p.name, spec: p.spec, origin: p.origin,
        maker: p.maker, price: p.price, memberPrice: p.memberPrice, stock: p.stock, cat: p.cat, rx: p.rx,
        img: p.img, status: i === 10 ? 'OFFLINE' : 'ACTIVE', createdAt: today(-30 + i), warehouse: '承德双滦仓',
        shipper: '顺丰医药', delivery: '冷链/常温'
      };
    });

    var customers = [];
    var accounts = [];
    for (var i = 0; i < 12; i++) {
      var cid = 'C' + (2001 + i);
      var county = CHENGDE_AREAS[i % CHENGDE_AREAS.length];
      var owner = SALESMEN[i % 5].username;
      customers.push({
        id: cid, name: PHARMACY_NAMES[i], county: county, owner: owner,
        contact: ['王经理', '李经理', '赵经理', '孙经理', '周经理'][i % 5],
        phone: '138****' + String(1000 + i * 37).slice(-4),
        level: ['A', 'B', 'C'][i % 3],
        licenseStatus: i % 7 === 6 ? 'PENDING' : 'ACTIVE',
        credit: 5000 + i * 1200,
        address: '承德市' + county + '迎宾路' + (100 + i) + '号',
        status: 'ACTIVE', createdAt: today(-90 + i * 3)
      });
      accounts.push({
        id: 'CA' + (3001 + i), customerId: cid, accountNo: 'PH' + String(3001 + i),
        login: 'pharmacy' + (i + 1),
        status: i === 11 ? 'PENDING' : (i === 10 ? 'DISABLED' : 'ACTIVE'),
        points: [12860, 8650, 24300, 4200, 15800, 980, 31200, 6750, 11040, 2890, 46000, 0][i],
        totalEarned: 0, totalRedeemed: 0, totalReversed: 0,
        owner: owner, county: county, createdAt: today(-60 + i * 2)
      });
    }
    accounts.forEach(function (a, i) {
      a.totalEarned = a.points + [1200, 800, 3400, 600, 2100, 300, 5600, 900, 1400, 500, 7200, 0][i];
      a.totalRedeemed = a.totalEarned - a.points;
    });

    var licenses = customers.map(function (c, i) {
      return {
        id: 'L' + (4001 + i), customerId: c.id, customerName: c.name,
        type: ['药品经营许可证', 'GSP认证证书', '营业执照'][i % 3],
        no: '鲁药监' + String(20240001 + i), expire: today(180 + i * 12),
        files: 2, status: c.licenseStatus, submittedAt: today(-20 + i), reviewedAt: c.licenseStatus === 'ACTIVE' ? today(-18 + i) : null
      };
    });

    var promotions = [
      {
        id: 'PM1', title: '春季订货会 · 满2000减120', summary: '重点品种联合订货，阶梯满减助力门店备货',
        description: '春季重点品种联合订货活动，覆盖连花清瘟胶囊、复方丹参滴丸和布洛芬缓释胶囊。活动期间，单张采购单中上述适用药品合计满 2000 元立减 120 元。建议县区经理提前盘点客户库存与近 30 天动销，结合门店客群制定备货组合；优惠由系统在下单时自动核算，最终金额以采购单审核结果为准。',
        imageTemplate: 'emerald', type: '满减', rule: '满2000减120', productIds: ['P1001','P1003','P1005'], priority: 1, start: today(-10), end: today(20), status: 'ACTIVE'
      },
      {
        id: 'PM2', title: '会员专享价 · 慢病用药', summary: '慢病常备品种会员价，稳定门店复购',
        description: '面向已激活会员客户开放慢病用药专享价格，重点覆盖二甲双胍缓释片和硝苯地平控释片。活动执行会员价 9 折，县区经理应优先联系慢病客群稳定、复购周期明确的药店，协助门店优化常备库存。下单时系统按会员政策自动计算优惠，不再与其他同优先级活动重复叠加。',
        imageTemplate: 'blue', type: '会员价', rule: '会员价9折', productIds: ['P1004','P1008'], priority: 2, start: today(-5), end: today(40), status: 'ACTIVE'
      },
      {
        id: 'PM3', title: '新客户首访 · 拜访物料', summary: '新客户首单支持计划，提升首次合作转化',
        description: '新客户首次拜访配套政策，帮助县区经理完成门店建档、资质收集和首单转化。适用药品合计满 1000 元赠品牌保温杯 1 个，赠品数量有限，以兑换登记顺序为准。拜访前应确认客户证照、联系人和采购偏好，拜访后及时录入跟进记录，便于后续复购与会员积分运营。',
        imageTemplate: 'gold', type: '买赠', rule: '满1000赠保温杯', productIds: ['P1002','P1009'], priority: 3, start: today(-2), end: today(25), status: 'DRAFT'
      }
    ];

    var orders = [];
    var statuses = ['REGISTERED', 'REGISTERED', 'REGISTERED', 'REGISTERED', 'REJECTED', 'REGISTERED', 'REGISTERED', 'REGISTERED'];
    var payStatuses = ['PAID', 'PENDING', 'PENDING', 'PAID', 'CLOSED', 'PAID', 'PENDING', 'PENDING'];
    for (var j = 0; j < 16; j++) {
      var cust = customers[j % 12];
      var items = [];
      var n = 2 + (j % 3);
      var total = 0;
      for (var k = 0; k < n; k++) {
        var prod = products[(j + k * 2) % 12];
        var qty = 2 + ((j + k) % 5) * 3;
        var sub = prod.price * qty;
        total += sub;
        items.push({ productId: prod.id, name: prod.name, spec: prod.spec, origin: prod.origin, img: prod.img, price: prod.price, qty: qty, subtotal: sub });
      }
      var payable = Math.round(total * 0.94 * 100) / 100;
      orders.push({
        id: 'O' + (5001 + j), orderNo: 'CG' + today().replace(/-/g, '') + String(5001 + j),
        customerId: cust.id, customerName: cust.name, county: cust.county,
        salesman: cust.owner, salesmanName: (SALESMEN.filter(function (s) { return s.username === cust.owner; })[0] || {}).name || '张明远',
        items: items, totalAmount: total, discount: total - payable, payable: payable,
        promotion: j % 3 === 0 ? '春季订货会·满2000减120' : (j % 3 === 1 ? '会员专享价' : '无'),
        status: statuses[j % 8], paymentStatus: payStatuses[j % 8],
        channel: ['微信支付', '支付宝', '账户支付'][j % 3],
        createdAt: today(-Math.floor(j / 2)), reviewedAt: today(-Math.floor(j / 2) + 1)
      });
    }

    var payments = orders.map(function (o, i) {
      return {
        id: 'PY' + (6001 + i), paymentNo: 'PAY' + String(6001 + i), orderNo: o.orderNo,
        channel: o.channel, subject: o.channel === '微信支付' ? '医药公司微信' : (o.channel === '支付宝' ? '商家支付宝' : '公司银行账户'),
        amount: o.payable, status: o.paymentStatus === 'PAID' ? 'PAID' : (o.paymentStatus === 'CLOSED' ? 'CLOSED' : 'PENDING'),
        paidAt: o.paymentStatus === 'PAID' ? o.createdAt : null, voucher: null,
        createdAt: o.createdAt
      };
    });

    var paymentSubjects = [
      { id: 'PS1', channel: '微信支付', type: '医药公司微信', name: '海涛团队订货系统官方微信', account: 'hr-med-official', bank: '—', priority: 1, status: 'ACTIVE' },
      { id: 'PS2', channel: '微信支付', type: '商家微信', name: '承德一部商家微信', account: 'wx_cd1_2026', bank: '—', priority: 2, status: 'ACTIVE' },
      { id: 'PS3', channel: '支付宝', type: '商家支付宝', name: '海涛团队订货系统旗舰店', account: 'hr-med@163.com', bank: '—', priority: 1, status: 'ACTIVE' },
      { id: 'PS4', channel: '账户支付', type: '公司银行账户', name: '海涛团队订货系统有限公司', account: '6222 **** **** 8891', bank: '中国银行承德分行', priority: 1, status: 'ACTIVE' }
    ];

    var reminders = [
      { id: 'M1', topic: '销售复盘', title: '春季销售复盘会', time: today() + ' 15:00', content: '请各县区经理携带本月采购单与客户资质汇总表参会。会议将同步 Q2 活动政策与积分兑换规则调整，请提前10分钟到场。', scope: '全员', status: 'SENT', sentAt: today() + ' 09:20', reach: 28, read: 19 },
      { id: 'M2', topic: '政策培训', title: '新版活动政策培训', time: today(2) + ' 10:00', content: '讲解满减、会员价与买赠三类规则的叠加逻辑，以及前端展示口径。', scope: '双桥区', status: 'SENT', sentAt: today() + ' 10:05', reach: 8, read: 3 },
      { id: 'M3', topic: '积分规则', title: '积分兑换规则调整说明', time: today(5) + ' 14:30', content: '积分有效期与兑换商品限购数量调整，请提前知悉。', scope: '全员', status: 'DRAFT', sentAt: null, reach: 0, read: 0 }
    ];

    var notifications = [
      { id: 'N1', userId: 'salesman', title: '春季销售复盘会', content: reminders[0].content, type: 'MEETING', read: false, createdAt: today() + ' 09:20' },
      { id: 'N2', userId: 'salesman', title: '采购单已审核通过', content: '采购单 ' + orders[0].orderNo + ' 已通过审核，可进行支付。', type: 'ORDER', read: true, createdAt: today() + ' 08:40' },
      { id: 'N3', userId: 'salesman', title: '积分到账提醒', content: '本店积分 +1,280，当前可用积分 12,860。', type: 'POINTS', read: false, createdAt: today(-1) + ' 17:30' },
      { id: 'N4', userId: 'salesman', title: '客户账号已激活', content: '仁和大药房客户账号已通过审核并激活。', type: 'ACCOUNT', read: true, createdAt: today(-2) + ' 11:15' }
    ];

    var ledgers = [];
    accounts.forEach(function (a, i) {
      var earned = a.totalEarned;
      var redeemed = a.totalRedeemed;
      var n = 0;
      while (earned > 0 && n < 6) {
        var pts = Math.min(earned, n === 0 ? Math.round(earned * 0.4) : 800 + (i % 4) * 220);
        if (pts <= 0) break;
        ledgers.push({ id: 'PL' + (7001 + ledgers.length), customerAccountId: a.id, type: 'EARN', points: pts,
          balanceAfter: earned - redeemed, orderNo: 'CG' + today(-n * 3).replace(/-/g, '') + String(5001 + i),
          note: '订单支付成功，按实付金额1元=1分', createdAt: today(-n * 3) });
        earned -= pts; n++;
      }
      if (redeemed > 0) {
        ledgers.push({ id: 'PL' + (7001 + ledgers.length), customerAccountId: a.id, type: 'REDEEM', points: -redeemed,
          balanceAfter: a.points, redemptionId: 'RD' + (8001 + i), note: '积分商城兑换礼品', createdAt: today(-2) });
      }
      if (i === 3) ledgers.push({ id: 'PL' + (7001 + ledgers.length), customerAccountId: a.id, type: 'REVERSE', points: -260,
        balanceAfter: a.points, orderNo: orders[4] && orders[4].orderNo, note: '订单退款，积分按比例冲回', createdAt: today(-4) });
    });

    var redemptions = [
      { id: 'RD8001', no: 'DH20261203001', customerAccountId: 'CA3001', giftId: 'G7001', customerName: '仁和大药房', productName: '恒温保温杯', points: 1000, qty: 1, status: 'COMPLETED', operator: '张明远', createdAt: today(-6), trackingNo: 'SF1234567890' },
      { id: 'RD8002', no: 'DH20261203002', customerAccountId: 'CA3003', giftId: 'G7002', customerName: '百姓大药房', productName: '品牌双肩包', points: 2500, qty: 1, status: 'SHIPPED', operator: '陈丽', createdAt: today(-3), trackingNo: 'SF9876543210' },
      { id: 'RD8003', no: 'DH20261203003', customerAccountId: 'CA3005', giftId: 'G7004', customerName: '同德堂药房', productName: '电子血压计', points: 8000, qty: 1, status: 'PENDING_FULFILL', operator: '张明远', createdAt: today(-1), trackingNo: null },
      { id: 'RD8004', no: 'DH20261203004', customerAccountId: 'CA3008', giftId: 'G7003', customerName: '立健药店', productName: '精制礼盒套装', points: 5000, qty: 1, status: 'CANCELLED', operator: '刘伟', createdAt: today(-5), trackingNo: null }
    ];

    var registrations = [
      { id: 'R9001', username: 'sunhao', name: '孙浩', county: '兴隆县', team: '承德三部', phone: '18831409900', status: 'PENDING', ip: '192.168.1.28', submittedAt: today(), note: '' },
      { id: 'R9002', username: 'zhouxia', name: '周霞', county: '滦平县', team: '承德四部', phone: '18731434433', status: 'PENDING', ip: '192.168.1.66', submittedAt: today(-1), note: '' },
      { id: 'R9003', username: 'wukai', name: '吴凯', county: '隆化县', team: '承德四部', phone: '18631482211', status: 'APPROVED', ip: '192.168.1.91', submittedAt: today(-4), note: '资料齐全' }
    ];

    var tasks = [
      { id: 'T1', title: '仁和大药房 · 季度回访', type: '拜访', owner: 'salesman', customer: '仁和大药房', date: today(), status: '待执行', note: '确认Q2订购计划' },
      { id: 'T2', title: '康泰医药 · 资质 renewal', type: '任务', owner: 'salesman', customer: '康泰医药连锁', date: today(1), status: '待执行', note: '收集GSP证书' },
      { id: 'T3', title: '百姓大药房 · 积分兑换回访', type: '拜访', owner: 'salesman', customer: '百姓大药房', date: today(-1), status: '已完成', note: '兑换单已发货' }
    ];

    var auditLogs = [
      { id: 'A1', actor: '李佳', action: '审核通过县区经理注册', target: '吴凯', at: today(-4) + ' 10:22', ip: '10.0.0.12' },
      { id: 'A2', actor: '李佳', action: '启用客户账号', target: '漱玉平民大药房', at: today(-3) + ' 09:15', ip: '10.0.0.12' },
      { id: 'A3', actor: '张明远', action: '代客户兑换礼品', target: '恒温保温杯 ×1', at: today(-6) + ' 16:40', ip: '192.168.1.28' },
      { id: 'A4', actor: '李佳', action: '修改积分规则', target: '1元=1分 → 保持不变', at: today(-8) + ' 14:05', ip: '10.0.0.12' }
    ];

    return {
      users: SALESMEN, registrations: registrations, customers: customers, customerAccounts: accounts,
      licenses: licenses, products: products, warehouses: WAREHOUSES, shippers: SHIPPERS, promotions: promotions, carts: {}, orders: orders,
      payments: payments, paymentSubjects: paymentSubjects, meetingReminders: reminders,
      notifications: notifications, pointsRules: [{ id: 'PR1', earnRate: 1, rounding: 'DOWN', timing: 'PAID', expireMonths: 0, status: 'ACTIVE' }],
      pointsLedgers: ledgers, giftProducts: GIFTS.map(function (g, i) {
        return { id: 'G' + (7001 + i), name: g.name, spec: g.spec, points: g.points, stock: g.stock, img: g.img, limit: 2, status: 'ACTIVE' };
      }),
      pointRedemptions: redemptions, auditLogs: auditLogs, tasks: tasks,
      counties: COUNTY_DEFS.map(function (item) { return clone(item); }), meta: { lastSync: today() }
    };
  }

  var data;
  try {
    var raw = global.localStorage && global.localStorage.getItem(KEY);
    data = raw ? JSON.parse(raw) : seed();
  } catch (e) { data = seed(); }

  function save() {
    try { global.localStorage && global.localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) {}
  }
  function get(entity) { return data[entity]; }
  function find(entity, id) {
    var arr = data[entity] || [];
    for (var i = 0; i < arr.length; i++) if (arr[i].id === id || arr[i].username === id || arr[i].login === id) return arr[i];
    return null;
  }
  function regionForCounty(county) {
    var value = String(county || '').trim();
    if (!value) return '';
    return '承德地区';
  }
  function areasForRegion(regionName, customAreas) {
    if (customAreas && customAreas.length) {
      return customAreas.filter(function (item) { return CHENGDE_AREAS.indexOf(item) >= 0; });
    }
    return CHENGDE_AREAS.slice();
  }
  function countyAll() {
    var rows = data && data.counties;
    if (Array.isArray(rows) && rows.length && typeof rows[0] === 'object') return clone(rows);
    return clone(COUNTY_DEFS);
  }
  function countyByName(name) {
    var rows = countyAll();
    for (var i = 0; i < rows.length; i++) if (rows[i].name === name) return rows[i];
    return null;
  }
  function countyGroups() {
    var order = ['市区', '县', '自治县', '县级市'];
    var map = {};
    countyAll().filter(function (item) { return item.status !== 'INACTIVE'; }).forEach(function (item) {
      var group = item.group || '其他';
      (map[group] = map[group] || []).push(item);
    });
    return order.filter(function (group) { return map[group] && map[group].length; }).map(function (group) {
      return { group: group, items: map[group] };
    });
  }
  function authorizedRegion(user) {
    var u = find('users', user || global.__CLOUD_USER__ || 'salesman') || {};
    return u.authorizedRegion || regionForCounty(u.county) || (data.authorization && data.authorization.region) || '承德地区';
  }
  function authorizedAreas(user) {
    var u = find('users', user || global.__CLOUD_USER__ || 'salesman') || {};
    return areasForRegion(u.authorizedRegion || regionForCounty(u.county), u.authorizedAreas || []);
  }
  function insert(entity, obj) {
    obj.id = obj.id || uid(entity.slice(0, 2).toUpperCase());
    (data[entity] = data[entity] || []).unshift(obj); save();
    var pending = persistEntity('create', entity, obj);
    try {
      Object.defineProperty(obj, '__persistPromise', {
        value: pending, enumerable: false, configurable: true
      });
    } catch (e) {}
    return obj;
  }
  function update(entity, id, patch) {
    var o = find(entity, id); if (!o) return null;
    Object.keys(patch).forEach(function (k) { o[k] = patch[k]; }); save();
    var pending = persistEntity('update', entity, o, patch);
    try {
      Object.defineProperty(o, '__persistPromise', {
        value: pending, enumerable: false, configurable: true
      });
    } catch (e) {}
    return o;
  }
  function remove(entity, id) {
    var arr = data[entity] || [];
    var i = arr.findIndex(function (x) { return x.id === id; });
    if (i >= 0) {
      arr.splice(i, 1); save();
      persistEntity('remove', entity, { id: id });
      return true;
    }
    return false;
  }
  function reset() { data = seed(); save(); }
  function persistEntity(kind, entity, obj, patch) {
    if (window.__STORE_SILENT__ || location.protocol === 'file:' || !window.__ACTIONS__) {
      return Promise.resolve({ skipped: true });
    }
    var auto = ['products', 'warehouses', 'shippers', 'promotions', 'paymentSubjects', 'meetingReminders',
      'giftProducts', 'pointsRules', 'customers', 'customerAccounts', 'licenses', 'users', 'tasks'];
    if (auto.indexOf(entity) < 0) return Promise.resolve({ skipped: true });
    var adminEntities = ['products', 'warehouses', 'shippers', 'promotions', 'paymentSubjects',
      'meetingReminders', 'giftProducts', 'pointsRules', 'users'];
    if (adminEntities.indexOf(entity) >= 0 &&
        ['super_admin', 'county_admin', 'finance', 'operator'].indexOf(window.__CLOUD_ROLE__) < 0) {
      return Promise.resolve({ skipped: true });
    }
    var req;
    if (kind === 'create') req = window.__ACTIONS__.entityCreate(entity, obj);
    else if (kind === 'update') req = window.__ACTIONS__.entityUpdate(entity, obj.id || obj.username || obj.login, patch);
    else req = window.__ACTIONS__.entityRemove(entity, obj.id);
    req.catch(function (e) {
      if (global.Store && global.Store.toast) global.Store.toast(e.message || '数据保存失败', 'err');
    });
    return req;
  }

  /* 个人偏好设置（按用户隔离的对象，随主数据持久化） */
  function defaultSettings(user) {
    var profile = (data.users || []).filter(function (item) { return item.username === user; })[0] || {};
    return { name: profile.name || '', phone: profile.phone || '', county: profile.county || '', team: profile.team || '',
      notifyMeeting: true, notifyAudit: true, notifyPoints: true, notifyOrders: true,
      payDefault: 'WECHAT', language: 'zh-CN', motion: true };
  }
  function getSettings(user) {
    if (!data.settings) data.settings = {};
    if (!data.settings[user]) data.settings[user] = defaultSettings(user);
    return data.settings[user];
  }
  function setSettings(user, patch) {
    var s = getSettings(user);
    Object.keys(patch).forEach(function (k) { s[k] = patch[k]; });
    save();
    if (!window.__STORE_SILENT__ && location.protocol !== 'file:' && window.__ACTIONS__) {
      window.__ACTIONS__.saveSettings(s).catch(function () {});
    }
    return s;
  }

  function cartKey(owner) { return 'cart_' + owner; }
  function getCart(owner) { return data.carts[cartKey(owner)] || []; }
  function setCart(owner, items) {
    data.carts[cartKey(owner)] = items; save();
    if (!window.__STORE_SILENT__ && location.protocol !== 'file:' && window.__ACTIONS__) {
      window.__ACTIONS__.saveCart(items, owner).catch(function () {});
    }
  }
  function addToCart(owner, productId, qty) {
    var items = getCart(owner);
    var line = items.filter(function (i) { return i.productId === productId; })[0];
    if (line) line.qty += (qty || 1); else items.push({ productId: productId, qty: qty || 1 });
    setCart(owner, items); return items;
  }
  function setQty(owner, productId, qty) {
    var items = getCart(owner);
    var line = items.filter(function (i) { return i.productId === productId; })[0];
    if (line) { if (qty <= 0) items = items.filter(function (i) { return i.productId !== productId; }); else line.qty = qty; }
    setCart(owner, items); return items;
  }
  function clearCart(owner) { setCart(owner, []); }

  function accountForCustomer(customerId) {
    return (data.customerAccounts || []).filter(function (a) { return a.customerId === customerId; })[0] || null;
  }
  function customerForAccount(accountId) {
    var a = find('customerAccounts', accountId);
    return a ? find('customers', a.customerId) : null;
  }
  function addPoints(accountId, pts, type, note, ref) {
    var a = find('customerAccounts', accountId); if (!a) return null;
    a.points = Math.max(0, a.points + pts);
    if (pts > 0) a.totalEarned += pts;
    if (type === 'REDEEM' && pts < 0) a.totalRedeemed += -pts;
    if (type === 'REVERSE' && pts < 0) a.totalReversed += -pts;
    insert('pointsLedgers', {
      customerAccountId: accountId, type: type, points: pts, balanceAfter: a.points,
      orderNo: ref && ref.orderNo || null, redemptionId: ref && ref.redemptionId || null,
      note: note || '', createdAt: today()
    });
    save(); return a;
  }
  function rankings(county, start, end) {
    var map = {};
    data.orders.forEach(function (o) {
      if (county && county !== '全部' && o.county !== county) return;
      if (start && o.createdAt < start) return;
      if (end && o.createdAt > end) return;
      if (!map[o.salesman]) map[o.salesman] = { salesman: o.salesman, name: o.salesmanName, county: o.county, orders: 0, amount: 0 };
      var m = map[o.salesman];
      if (o.status !== 'REJECTED') { m.orders++; m.amount += o.payable; }
    });
    return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) { return b.amount - a.amount; });
  }
  function toast(msg, type) {
    var el = document.getElementById('global-toast');
    if (!el) { el = document.createElement('div'); el.id = 'global-toast'; el.className = 'toast'; document.body.appendChild(el); }
    el.className = 'toast show' + (type === 'err' ? ' err' : '');
    el.innerHTML = '<i class="ti">' + (type === 'err' ? '!' : '✓') + '</i><span>' + msg + '</span>';
    clearTimeout(el._t); el._t = setTimeout(function () { el.className = 'toast'; }, 2200);
  }
  function ripple(e) {
    var btn = e.currentTarget;
    var r = btn.getBoundingClientRect();
    var s = document.createElement('span'); s.className = 'ripple';
    s.style.left = ((e.clientX || r.left + r.width / 2) - r.left - 10) + 'px';
    s.style.top = ((e.clientY || r.top + r.height / 2) - r.top - 10) + 'px';
    btn.appendChild(s); setTimeout(function () { s.remove(); }, 600);
  }
  function bindRipples(root) {
    (root || document).querySelectorAll('.btn').forEach(function (b) {
      if (b._rip) return; b._rip = true; b.addEventListener('click', ripple);
    });
  }
  function confetti() {
    var c = document.createElement('div'); c.className = 'confetti'; document.body.appendChild(c);
    var colors = ['#C9A84C', '#F5E6B8', '#0F766E', '#14B8A6', '#E9C46A'];
    for (var i = 0; i < 36; i++) {
      var s = document.createElement('i');
      s.style.left = Math.random() * 100 + '%'; s.style.background = colors[i % colors.length];
      s.style.setProperty('--dur', (1.4 + Math.random() * 1.3) + 's');
      s.style.setProperty('--delay', (Math.random() * .4) + 's');
      c.appendChild(s);
    }
    setTimeout(function () { c.remove(); }, 3200);
  }
  function svgBox(letter) {
    var direct = String(letter || '');
    if (/^(data:image\/|https?:\/\/|\/uploads\/)/.test(direct)) {
      return '<img src="' + direct.replace(/["<>]/g, '') + '" alt="" loading="lazy" style="width:100%;height:100%;object-fit:cover;display:block;border-radius:inherit">';
    }
    var cs = { A: ['#D9EDE7', '#8FC7BA'], B: ['#E8F0FA', '#9BBEE8'], C: ['#F7EAD8', '#E0BE8C'], D: ['#EDE7F6', '#BBA7D8'], E: ['#FCE8E6', '#E8A9A3'], F: ['#E6F4E9', '#9DCBAA'], G: ['#E8F0FA', '#A5BFE0'], H: ['#F3EDE6', '#D4B79A'], I: ['#E6F5F2', '#9ED8CE'], J: ['#FDF3E3', '#E5C98F'], K: ['#E8EEF2', '#AFC0CC'], L: ['#F5F0E0', '#D9C98F'] };
    var c = cs[letter] || cs.A;
    return '<svg viewBox="0 0 60 72" width="30" height="36"><rect x="8" y="12" width="44" height="54" rx="5" fill="' + c[0] + '" stroke="' + c[1] + '" stroke-width="1.5"/><rect x="8" y="12" width="44" height="12" rx="5" fill="' + c[1] + '"/><rect x="14" y="32" width="32" height="4" rx="2" fill="' + c[1] + '" opacity=".7"/><rect x="14" y="40" width="22" height="3" rx="1.5" fill="' + c[1] + '" opacity=".5"/><circle cx="30" cy="54" r="7" fill="none" stroke="' + c[1] + '" stroke-width="1.5"/></svg>';
  }
  var STATUS_LABELS = {
    ACTIVE: '已启用', REGISTERED: '已登记', PICKED: '仓库已配货', RECEIVED: '已收货',
    PENDING: '待审核', PENDING_REVIEW: '待审核', REJECTED: '已驳回', DISABLED: '已禁用',
    LOCKED: '已锁定', PAID: '已支付', NOT_REQUIRED: '无需付款', CLOSED: '已关闭',
    FAILED: '失败', APPROVED: '已通过', SENT: '已发送', DRAFT: '草稿', EXPIRED: '已过期',
    OFFLINE: '已下架', COMPLETED: '已完成', SHIPPED: '已发货', DELIVERED: '已送达',
    PENDING_FULFILL: '待发货', CANCELLED: '已取消', CREATED: '已创建',
    NEED_MORE_INFO: '待补充', SUCCESS: '成功', EARN: '积分发放', REDEEM: '积分兑换',
    REVERSE: '积分冲回', REFUND: '积分退还', 待执行: '待执行', 已完成: '已完成'
  };
  var STATUS_STYLES = {
    ACTIVE: 'ok', REGISTERED: 'ok', PICKED: 'info', RECEIVED: 'ok',
    PENDING: 'warn', PENDING_REVIEW: 'warn', REJECTED: 'err', DISABLED: 'muted',
    LOCKED: 'err', PAID: 'ok', NOT_REQUIRED: 'ok', CLOSED: 'muted', FAILED: 'err',
    APPROVED: 'ok', SENT: 'ok', DRAFT: 'muted', EXPIRED: 'muted', OFFLINE: 'muted',
    COMPLETED: 'ok', SHIPPED: 'info', DELIVERED: 'ok', PENDING_FULFILL: 'warn',
    CANCELLED: 'muted', CREATED: 'info', NEED_MORE_INFO: 'warn', SUCCESS: 'ok',
    EARN: 'ok', REDEEM: 'info', REVERSE: 'warn', REFUND: 'warn', 待执行: 'warn', 已完成: 'ok'
  };
  var ROLE_LABELS = {
    super_admin: '超级管理员', ADMIN: '超级管理员',
    county_admin: '县区管理员', COUNTY_ADMIN: '县区管理员',
    finance: '财务审核员', FINANCE: '财务审核员',
    operator: '运营人员', OPERATOR: '运营人员',
    salesman: '县区经理'
  };
  function statusLabel(status) { return STATUS_LABELS[status] || status || '—'; }
  function roleLabel(role) {
    return ROLE_LABELS[role] || ROLE_LABELS[String(role || '').toUpperCase()] || '管理员';
  }
  function statusBadge(s) {
    var m = [statusLabel(s), STATUS_STYLES[s] || 'muted'];
    return '<span class="badge ' + m[1] + '">' + m[0] + '</span>';
  }
  var QUALIFICATION_TEMPLATES = {
    PHARMACY: {
      label: '药店',
      primaryLabel: '药品经营许可证编号',
      documents: [
        { category: 'BUSINESS_LICENSE', label: '营业执照', required: true, hint: '经营范围应包含药品零售或相关经营项目' },
        { category: 'DRUG_LICENSE', label: '药品经营许可证', required: true, hint: '许可证须在有效期内' },
        { category: 'ID_FRONT', label: '负责人身份证复印件（人像面）', required: true, hint: '与营业执照法定代表人或负责人一致' },
        { category: 'ID_BACK', label: '负责人身份证复印件（国徽面）', required: true, hint: '证件边缘和号码须完整清晰' },
        { category: 'RECEIVING_AUTHORIZATION', label: '收货委托书/提货授权书', required: true, hint: '载明提货人、身份证号及授权范围' },
        { category: 'INVOICE_INFO', label: '开票资料', required: false, hint: '开票名称、税号及地址电话' }
      ]
    },
    CLINIC: {
      label: '诊所',
      primaryLabel: '医疗机构执业许可证编号',
      documents: [
        { category: 'MEDICAL_LICENSE', label: '医疗机构执业许可证或诊所备案证', required: true, hint: '提供其中一种，机构名称和诊疗科目须清晰完整' },
        { category: 'ID_FRONT', label: '负责人身份证复印件（人像面）', required: true, hint: '与医疗机构执业许可证负责人一致' },
        { category: 'ID_BACK', label: '负责人身份证复印件（国徽面）', required: true, hint: '证件边缘和号码须完整清晰' },
        { category: 'RECEIVING_AUTHORIZATION', label: '收货委托书/提货授权书', required: true, hint: '载明提货人、身份证号及授权范围' }
      ]
    }
  };
  function qualificationTypeOf(customerOrLicense) {
    var source = customerOrLicense || {};
    var type = String(source.customerType || source.applicantType || '').toUpperCase();
    if (QUALIFICATION_TEMPLATES[type]) return type;
    var name = String(source.customerName || source.name || '');
    return /(?:诊所|门诊|卫生室|卫生院|医疗中心)/.test(name) ? 'CLINIC' : 'PHARMACY';
  }
  function qualificationTemplate(type) {
    var key = QUALIFICATION_TEMPLATES[String(type || '').toUpperCase()] ? String(type).toUpperCase() : qualificationTypeOf(type);
    var template = QUALIFICATION_TEMPLATES[key];
    return {
      type: key,
      label: template.label,
      primaryLabel: template.primaryLabel,
      documents: template.documents.map(function (doc) { return Object.assign({}, doc); })
    };
  }
  function qualificationDocuments(license) {
    return license && Array.isArray(license.documents)
      ? license.documents.filter(function (doc) { return doc && doc.id && doc.category; })
      : [];
  }
  function qualificationMissing(license) {
    var template = qualificationTemplate(qualificationTypeOf(license));
    var have = {};
    qualificationDocuments(license).forEach(function (doc) { have[doc.category] = true; });
    return template.documents.filter(function (doc) { return doc.required && !have[doc.category]; });
  }
  function qualificationProgress(license) {
    var template = qualificationTemplate(qualificationTypeOf(license));
    var required = template.documents.filter(function (doc) { return doc.required; });
    var have = {};
    qualificationDocuments(license).forEach(function (doc) { have[doc.category] = true; });
    return {
      complete: required.filter(function (doc) { return have[doc.category]; }).length,
      required: required.length,
      missing: qualificationMissing(license)
    };
  }
  function fmtDate(d) { return d || '—'; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  global.Store = {
    KEY: KEY, data: data, seed: seed, reset: reset, save: save, get: get, find: find, insert: insert, update: update, remove: remove,
    countyAll: countyAll, countyGroups: countyGroups, countyByName: countyByName,
    getSettings: getSettings, setSettings: setSettings,
    uid: uid, today: today, splitDateTime: splitDateTime, timeSelectOptions: timeSelectOptions,
    money: money, clone: clone, esc: esc,
    getCart: getCart, setCart: setCart, addToCart: addToCart, setQty: setQty, clearCart: clearCart,
    accountForCustomer: accountForCustomer, customerForAccount: customerForAccount, addPoints: addPoints,
    rankings: rankings, toast: toast, ripple: ripple, bindRipples: bindRipples, confetti: confetti,
    svgBox: svgBox, statusBadge: statusBadge, statusLabel: statusLabel, roleLabel: roleLabel,
    fmtDate: fmtDate, counts: COUNTIES,
    qualificationTemplate: qualificationTemplate, qualificationTypeOf: qualificationTypeOf,
    qualificationDocuments: qualificationDocuments, qualificationMissing: qualificationMissing,
    qualificationProgress: qualificationProgress,
    productCategories: PRODUCT_CATEGORIES.slice(), normalizeProductCategory: normalizeProductCategory,
    regions: REGIONS, regionForCounty: regionForCounty, areasForRegion: areasForRegion,
    authorizedRegion: authorizedRegion, authorizedAreas: authorizedAreas
  };
})(window);
