/* ============================================================
   产品图片适配层 · 由服务器自动注入各端页面
   作用：把 store.js 里 svgBox(字母占位) 渲染的药品图，
   替换为 /uploads/ 下的真实缩略图。
   根目录 116 页原型不做任何修改；图片文件不写入 db.json。
   ============================================================ */
(function () {
  'use strict';
  var IMAGES = {}, hooked = false, tries = 0;

  function imgTag(im) {
    var src = String(im.thumb || '').replace(/["<>]/g, '');
    return '<img src="' + src + '" alt="" loading="lazy" ' +
      'style="width:100%;height:100%;object-fit:cover;display:block;border-radius:inherit">';
  }

  // store.js 暴露的是 window.Store；app.js 里的 S 只是它的局部别名，指向同一对象。
  // 覆盖 Store.svgBox 后，购物广场 / 详情 / 购物车的所有渲染都会自动使用真实图片。
  function hook() {
    var target = window.Store;
    if (hooked || !target || typeof target.svgBox !== 'function') return false;
    var orig = target.svgBox;
    target.svgBox = function (letter) {
      var im = IMAGES[String(letter)];
      if (im && im.thumb) return imgTag(im);
      return orig.apply(this, arguments);
    };
    hooked = true;
    return true;
  }

  // 补首屏已渲染的购物广场卡片：由 data-nav 里的药品 ID 反查占位字母
  function scanCards() {
    if (!document.querySelectorAll) return;
    var root = window.__CLOUD_INIT__;
    var products = (root && root.data && root.data.products) || [];
    var byId = {};
    products.forEach(function (p) { if (p && p.id) byId[p.id] = p.img; });
    var cards = document.querySelectorAll('.pcard[data-nav]');
    Array.prototype.forEach.call(cards, function (card) {
      var m = /id=([^&]+)/.exec(card.getAttribute('data-nav') || '');
      var letter = m && byId[m[1]];
      var im = letter && IMAGES[String(letter)];
      var box = card.querySelector('.pimg');
      if (im && box && !box.getAttribute('data-cloud-img')) {
        box.innerHTML = imgTag(im);
        box.setAttribute('data-cloud-img', '1');
      }
    });
  }

  // 药品详情等后续渲染的图片占位，在图片映射加载完成后替换为真实图片。
  function scanProductImages() {
    if (!document.querySelectorAll) return;
    var boxes = document.querySelectorAll('[data-product-image-key]');
    Array.prototype.forEach.call(boxes, function (box) {
      var key = box.getAttribute('data-product-image-key') || '';
      var im = IMAGES[key];
      if (!im || !im.thumb || box.getAttribute('data-cloud-img') === im.thumb) return;
      box.innerHTML = imgTag(im);
      box.setAttribute('data-cloud-img', im.thumb);
    });
  }

  function observeProductImages() {
    if (!window.MutationObserver || !document.body) return;
    new MutationObserver(scanProductImages).observe(document.body, { childList: true, subtree: true });
  }

  function load() {
    if (!window.fetch) return;
    fetch('/api/images', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        IMAGES = (j && j.images) || {};
        hook();
        scanCards();
        scanProductImages();
        setTimeout(scanCards, 600);
        setTimeout(scanProductImages, 600);
        setTimeout(scanCards, 1800);
        setTimeout(scanProductImages, 1800);
      }).catch(function () { /* 图片映射获取失败时保持原占位图 */ });
  }

  // 等 self-contained 页面里的 Store 对象就绪后再挂接
  var t = setInterval(function () {
    tries++;
    if (hook() || tries > 200) clearInterval(t);
  }, 60);

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load);
  else load();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', observeProductImages);
  else observeProductImages();
})();
