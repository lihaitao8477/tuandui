/* ============================================================
   海涛团队订货系统 · 共享 UI 组件与通用 CRUD 引擎
   ============================================================ */
(function (global) {
  'use strict';
  var S = global.Store;
  function esc(s) { return S.esc(s); }

  /* ---------- 通用列表页 ----------
     cfg: { title, subtitle, entity, columns:[{k,t,render,width}], filters:[{k,t,type,options}],
            toolbar:[{label,icon,cls,action}], rowClick, searchKeys, statusKey, breadcrumb }
  */
  function renderList(cfg) {
    var rows = (cfg.rows || S.get(cfg.entity) || []).slice();
    var state = cfg._state || (cfg._state = { q: '', filters: {}, page: 1, size: cfg.size || 12 });

    // 搜索
    if (state.q && cfg.searchKeys) {
      var q = state.q.toLowerCase();
      rows = rows.filter(function (r) {
        return cfg.searchKeys.some(function (k) { return String(r[k] || '').toLowerCase().indexOf(q) >= 0; });
      });
    }
    // 筛选
    Object.keys(state.filters).forEach(function (k) {
      var v = state.filters[k];
      if (v && v !== '全部') rows = rows.filter(function (r) { return String(r[k]) === String(v); });
    });
    // 排序
    if (cfg.sortBy) rows.sort(function (a, b) {
      var av = a[cfg.sortBy], bv = b[cfg.sortBy];
      return cfg.sortDesc ? (av < bv ? 1 : -1) : (av > bv ? 1 : -1);
    });

    var total = rows.length;
    var pages = Math.max(1, Math.ceil(total / state.size));
    if (state.page > pages) state.page = pages;
    var pageRows = rows.slice((state.page - 1) * state.size, state.page * state.size);

    var filtersHtml = '';
    if (cfg.searchKeys || cfg.filters) {
      filtersHtml = '<div class="filters">';
      if (cfg.searchKeys) filtersHtml += '<label class="search"><span class="muted">🔍</span><input data-role="search" placeholder="搜索' + esc(cfg.searchPlace || '关键字') + '" value="' + esc(state.q) + '"></label>';
      (cfg.filters || []).forEach(function (f) {
        var opts = f.options || ['全部'];
        if (f.type === 'select') {
          filtersHtml += '<select class="select" data-filter="' + f.k + '" style="width:auto;min-width:110px">' +
            opts.map(function (o) {
              var val = typeof o === 'object' ? o.v : o, lab = typeof o === 'object' ? o.t : o;
              return '<option value="' + esc(val) + '"' + (String(state.filters[f.k] || '') === String(val) ? ' selected' : '') + '>' + esc(lab) + '</option>';
            }).join('') + '</select>';
        } else {
          filtersHtml += opts.map(function (o) {
            var val = typeof o === 'object' ? o.v : o, lab = typeof o === 'object' ? o.t : o;
            return '<button class="btn sm ' + ((state.filters[f.k] || (f.default || '全部')) === val ? 'primary' : '') + '" data-fchip="' + f.k + '" data-val="' + esc(val) + '">' + esc(lab) + '</button>';
          }).join('');
        }
      });
      filtersHtml += '</div>';
    }

    var toolbarHtml = (cfg.toolbar || []).map(function (b, i) {
      return '<button class="btn ' + (b.cls || '') + '" data-tool="' + i + '">' + (b.icon || '') + ' ' + esc(b.label) + '</button>';
    }).join('');

    var thead = (cfg.columns || []).map(function (c) { return '<th' + (c.width ? ' style="width:' + c.width + '"' : '') + '>' + esc(c.t) + '</th>'; }).join('');
    var tbody = pageRows.map(function (r, idx) {
      var tds = (cfg.columns || []).map(function (c) {
        var v = c.render ? c.render(r, idx) : esc(r[c.k] == null ? '—' : r[c.k]);
        return '<td>' + v + '</td>';
      }).join('');
      return '<tr data-row="' + esc(r.id) + '">' + tds + '</tr>';
    }).join('');

    var pager = '';
    if (pages > 1 || total > 0) {
      pager = '<div class="row between mt3 small muted"><span>共 ' + total + ' 条 · 第 ' + state.page + '/' + pages + ' 页</span><div class="row">' +
        '<button class="btn sm" data-page="prev"' + (state.page <= 1 ? ' disabled' : '') + '>上一页</button>' +
        '<button class="btn sm" data-page="next"' + (state.page >= pages ? ' disabled' : '') + '>下一页</button></div></div>';
    }

    return '<div class="page-head">' +
      '<div><h1>' + esc(cfg.title) + '</h1>' + (cfg.subtitle ? '<p>' + esc(cfg.subtitle) + '</p>' : '') + '</div>' +
      '<div class="row wrap">' + toolbarHtml + '</div></div>' +
      '<div class="panel"><div class="panel-body">' + filtersHtml +
      (pageRows.length ? '<div class="table-wrap"><table class="tbl"><thead><tr>' + thead + '</tr></thead><tbody>' + tbody + '</tbody></table></div>' + pager :
        '<div class="empty"><div class="ico">📭</div><div>暂无数据</div></div>') +
      '</div></div>';
  }

  function bindList(root, cfg, rerender, navigate) {
    var state = cfg._state || {};
    var si = root.querySelector('[data-role="search"]');
    if (si) {
      var t;
      si.oninput = function () {
        clearTimeout(t); var v = si.value;
        t = setTimeout(function () { state.q = v; state.page = 1; rerender(); var n = document.querySelector('[data-role="search"]'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 250);
      };
    }
    root.querySelectorAll('[data-fchip]').forEach(function (b) {
      b.onclick = function () { state.filters[b.dataset.fchip] = b.dataset.val; state.page = 1; rerender(); };
    });
    root.querySelectorAll('[data-filter]').forEach(function (s) {
      s.onchange = function () { state.filters[s.dataset.filter] = s.value; state.page = 1; rerender(); };
    });
    root.querySelectorAll('[data-page]').forEach(function (b) {
      b.onclick = function () { state.page += (b.dataset.page === 'next' ? 1 : -1); rerender(); };
    });
    root.querySelectorAll('[data-tool]').forEach(function (b) {
      b.onclick = function () { var tool = cfg.toolbar[+b.dataset.tool]; if (tool && tool.action) tool.action(); };
    });
    root.querySelectorAll('[data-row]').forEach(function (tr) {
      tr.onclick = function (e) {
        if (e.target.closest('button')) return;
        if (cfg.rowClick) cfg.rowClick(tr.dataset.row);
      };
    });
    S.bindRipples(root);
  }

  /* ---------- 详情展示 ---------- */
  function detail(rows, opts) {
    opts = opts || {};
    return '<div class="panel"><div class="panel-body">' +
      (opts.title ? '<h3 style="font-size:15px;margin-bottom:16px">' + esc(opts.title) + '</h3>' : '') +
      '<div class="grid c2">' + rows.map(function (r) {
        var rendered = r.render ? (typeof r.render === 'function' ? r.render(r.value) : r.render) : '';
        if (r.full) return '<div class="full divider">' + (r.label ? '<div class="small muted mb2">' + esc(r.label) + '</div>' : '') + (rendered || r.value) + '</div>';
        return '<div><div class="small muted">' + esc(r.label) + '</div><div class="mt1" style="font-size:13px;font-weight:' + (r.bold === false ? 400 : 600) + '">' + (rendered || (r.raw ? r.value : esc(r.value == null ? '—' : r.value))) + '</div></div>';
      }).join('') + '</div></div></div>';
  }

  /* ---------- 表单 ---------- */
  function form(fields, values, opts) {
    values = values || {}; opts = opts || {};
    var actionHtml = Object.prototype.hasOwnProperty.call(opts, 'actions')
      ? opts.actions
      : '<button type="button" class="btn" data-act="cancel">取消</button><button type="submit" class="btn primary">保存</button>';
    return '<div class="panel"><div class="panel-body"><form id="' + (opts.formId || 'main-form') + '">' +
      '<div class="form-grid">' + fields.map(function (f) {
        var v = values[f.k] == null ? (f.def || '') : values[f.k];
        var wrap = '<div class="field' + (f.full ? ' full' : '') + '"><label>' + esc(f.t) + (f.required ? '<span class="req">*</span>' : '') + '</label>';
        if (f.type === 'select') {
          wrap += '<select class="select" name="' + f.k + '"' + (f.required ? ' required' : '') + '>' +
            (f.options || []).map(function (o) {
              var val = typeof o === 'object' ? o.v : o, lab = typeof o === 'object' ? o.t : o;
              return '<option value="' + esc(val) + '"' + (String(v) === String(val) ? ' selected' : '') + '>' + esc(lab) + '</option>';
            }).join('') + '</select>';
        } else if (f.type === 'textarea') {
          wrap += '<textarea class="textarea" name="' + f.k + '" placeholder="' + esc(f.ph || '') + '"' + (f.required ? ' required' : '') + '>' + esc(v) + '</textarea>';
        } else if (f.type === 'checkbox') {
          wrap += '<label class="row" style="font-weight:400"><input type="checkbox" name="' + f.k + '"' + (v ? ' checked' : '') + '> ' + esc(f.ph || '启用') + '</label>';
        } else if (f.type === 'hidden') {
          return '<input type="hidden" name="' + f.k + '" value="' + esc(v) + '">';
        } else {
          wrap += '<input class="input" type="' + (f.type || 'text') + '" name="' + f.k + '" value="' + esc(v) + '" placeholder="' + esc(f.ph || '') + '"' + (f.step ? ' step="' + esc(f.step) + '"' : '') + (f.required ? ' required' : '') + '>';
        }
        if (f.hint) wrap += '<div class="small muted mt1">' + esc(f.hint) + '</div>';
        return wrap + '</div>';
      }).join('') + '</div>' +
      (actionHtml ? '<div class="form-actions">' + actionHtml + '</div>' : '') +
      '</form></div></div>';
  }
  function readForm(root, formId) {
    var form = root.querySelector('#' + (formId || 'main-form'));
    if (!form) return {};
    var out = {};
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name) return;
      out[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    });
    return out;
  }

  /* ---------- 客户资质资料包 ---------- */
  function fileSize(bytes) {
    var size = Number(bytes) || 0;
    if (size >= 1024 * 1024) return (size / 1024 / 1024).toFixed(1) + ' MB';
    if (size >= 1024) return Math.max(1, Math.round(size / 1024)) + ' KB';
    return size + ' B';
  }
  function fileMime(file) {
    if (file && file.type) return file.type;
    var ext = String(file && file.name || '').split('.').pop().toLowerCase();
    return ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf' })[ext] || '';
  }
  function copyText(text, callback) {
    function fallback() {
      var area = document.createElement('textarea');
      area.value = text;
      area.style.cssText = 'position:fixed;left:-9999px;top:0';
      document.body.appendChild(area);
      area.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      area.remove();
      if (callback) callback(ok);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { if (callback) callback(true); }).catch(fallback);
    } else fallback();
  }
  function absoluteUrl(url) {
    try { return new URL(url, location.href).href; } catch (e) { return String(url || ''); }
  }
  function documentIcon(mime) {
    return String(mime || '').indexOf('pdf') >= 0 ? '文档' : '图片';
  }
  function qualificationUploader(type, existingDocuments) {
    var template = S.qualificationTemplate(type);
    var existing = {};
    (existingDocuments || []).forEach(function (doc) { if (doc && doc.category) existing[doc.category] = doc; });
    return '<div class="qualification-uploader">' +
      '<div class="qualification-title"><div><b>' + esc(template.label) + '注册资料清单</b><div class="small muted">图片或文档文件，单个文件不超过 6MB；带 * 的材料必须上传。</div></div>' +
      '<span class="badge info">' + template.documents.filter(function (doc) { return doc.required; }).length + ' 项必备</span></div>' +
      '<div class="qualification-upload-grid">' + template.documents.map(function (doc) {
        var current = existing[doc.category];
        return '<div class="qualification-upload-card" data-qdoc-category="' + esc(doc.category) + '">' +
          '<div class="row between" style="align-items:flex-start"><div class="grow"><b>' + esc(doc.label) + (doc.required ? '<span class="req">*</span>' : '<span class="badge muted">选填</span>') + '</b>' +
          '<div class="small muted mt1">' + esc(doc.hint || '') + '</div></div></div>' +
          '<div class="qdoc-current" data-qdoc-current>' + (current
            ? '<span class="badge ok">已上传</span><span class="qdoc-file">' + esc(current.fileName || doc.label) + '</span>'
            : '<span class="badge warn">未上传</span>') + '</div>' +
          '<label class="qdoc-pick"><input type="file" data-qdoc-input accept="image/*,application/pdf"><span>' + (current ? '重新上传' : '选择文件') + '</span></label>' +
          '<div class="qdoc-state small muted" data-qdoc-state></div></div>';
      }).join('') + '</div></div>';
  }
  function bindQualificationUploads(root, options) {
    options = options || {};
    var docs = {};
    var pending = {};
    var template = S.qualificationTemplate(options.type);
    S.qualificationDocuments({ documents: options.documents || [] }).forEach(function (doc) { docs[doc.category] = doc; });
    root.querySelectorAll('[data-qdoc-input]').forEach(function (input) {
      input.onchange = function () {
        var file = input.files && input.files[0];
        if (!file) return;
        var category = input.closest('[data-qdoc-category]').getAttribute('data-qdoc-category');
        var mime = fileMime(file);
        if (!/^(image\/(?:jpeg|png|webp|gif)|application\/pdf)$/.test(mime)) {
          S.toast('仅支持常见图片格式或文档文件', 'err');
          input.value = '';
          return;
        }
        if (file.size > 6 * 1024 * 1024) {
          S.toast('单个文件不能超过 6MB', 'err');
          input.value = '';
          return;
        }
        if (!window.__ACTIONS__ || !window.__ACTIONS__.uploadLicenseFile) {
          S.toast('当前为离线预览，联网登录后才能上传资料', 'err');
          return;
        }
        var card = input.closest('[data-qdoc-category]');
        var state = card.querySelector('[data-qdoc-state]');
        state.textContent = '正在上传 ' + file.name + '…';
        var upload = new Promise(function (resolve) {
          var reader = new FileReader();
          reader.onload = function () {
            window.__ACTIONS__.uploadLicenseFile({
              fileName: file.name,
              dataUrl: reader.result,
              category: category,
              customerType: template.type,
              customerId: options.customerId || ''
            }).then(function (result) {
              docs[category] = result.document;
              delete pending[category];
              card.querySelector('[data-qdoc-current]').innerHTML = '<span class="badge ok">已上传</span><span class="qdoc-file">' + esc(result.document.fileName) + '</span>';
              state.textContent = '上传成功 · ' + fileSize(result.document.size);
              input.value = '';
              S.toast('资料已上传');
              resolve(result.document);
            }).catch(function (error) {
              delete pending[category];
              state.textContent = error.message || '上传失败';
              S.toast(error.message || '上传失败', 'err');
              resolve(null);
            });
          };
          reader.onerror = function () {
            delete pending[category];
            state.textContent = '文件读取失败';
            resolve(null);
          };
          reader.readAsDataURL(file);
        });
        pending[category] = upload;
      };
    });
    return {
      documents: function () {
        return template.documents.map(function (doc) { return docs[doc.category]; }).filter(Boolean);
      },
      missing: function () {
        return template.documents.filter(function (doc) { return doc.required && !docs[doc.category]; });
      },
      wait: function () { return Promise.all(Object.keys(pending).map(function (key) { return pending[key]; })); }
    };
  }
  function qualificationDocumentCards(license) {
    var docs = S.qualificationDocuments(license);
    var byCategory = {};
    docs.forEach(function (doc) { byCategory[doc.category] = doc; });
    var template = S.qualificationTemplate(S.qualificationTypeOf(license));
    var progress = S.qualificationProgress(license);
    return '<div class="qualification-document-panel">' +
      '<div class="row between wrap"><div><b>' + esc(template.label) + '资质资料包</b><div class="small muted mt1">必备材料 ' + progress.complete + '/' + progress.required + (progress.complete === progress.required ? ' · 资料齐全' : ' · 仍需补充') + '</div></div>' +
      '<span class="badge ' + (progress.complete === progress.required ? 'ok' : 'warn') + '">' + (progress.complete === progress.required ? '资料齐全' : '资料不完整') + '</span></div>' +
      '<div class="qualification-doc-gallery mt3">' + template.documents.map(function (definition) {
        var doc = byCategory[definition.category];
        if (!doc) {
          return '<article class="qualification-doc-card missing"><div class="qualification-doc-media"><div class="qdoc-missing-cover">缺</div></div>' +
            '<div class="qualification-doc-name"><b>' + esc(definition.label) + '</b>' + (definition.required ? '<span class="badge err">必备</span>' : '<span class="badge muted">选填</span>') + '</div>' +
            '<div class="qualification-doc-desc">' + esc(definition.hint || '') + '</div></article>';
        }
        var url = absoluteUrl(doc.url || ('/api/license-files/' + encodeURIComponent(doc.id)));
        var previewUrl = url + (url.indexOf('?') >= 0 ? '&' : '?') + 'inline=1';
        var isImage = /^image\//.test(String(doc.mimeType || ''));
        var media = isImage
          ? '<img src="' + esc(previewUrl) + '" alt="' + esc(doc.fileName || definition.label) + '" loading="lazy" data-qdoc-thumb><div class="qdoc-image-fallback">预览图加载失败</div><span class="qdoc-zoom-hint">点击预览</span>'
          : '<div class="qdoc-pdf-cover"><b>文档</b><small>点击预览</small></div>';
        return '<article class="qualification-doc-card previewable" role="button" tabindex="0" data-preview-doc="' + esc(previewUrl) + '" data-preview-name="' + esc(doc.fileName || definition.label) + '" data-preview-mime="' + esc(doc.mimeType || '') + '">' +
          '<div class="qualification-doc-media">' + media + '</div>' +
          '<div class="qualification-doc-name"><b>' + esc(definition.label) + '</b><span class="badge ok">已上传</span></div>' +
          '<div class="qualification-doc-desc">' + esc(doc.fileName) + ' · ' + fileSize(doc.size) + '</div>' +
          '<div class="qualification-doc-actions"><button type="button" class="btn xs primary" data-preview-trigger>预览</button>' +
          '<a class="btn xs" href="' + esc(url) + '" download>下载</a>' +
          '<button type="button" class="btn xs" data-copy-doc="' + esc(url) + '">复制</button></div></article>';
      }).join('') + '</div>' +
      (docs.length ? '' : '<div class="small muted mt3">' + (Number(license && license.files || 0) ? '该记录为历史资质，仅登记了附件数量，尚未迁移电子文件。' : '暂无电子资料。') + '</div>') +
      '</div>';
  }
  function previewQualificationDocument(url, name, mimeType) {
    var isImage = /^image\//.test(String(mimeType || ''));
    var media = isImage
      ? '<div class="document-preview-stage"><img class="document-preview-image" src="' + esc(url) + '" alt="' + esc(name) + '"></div>'
      : '<div class="document-preview-stage pdf"><iframe src="' + esc(url) + '" title="' + esc(name) + '"></iframe></div>';
    modal({
      title: name || '资料预览',
      className: 'modal-wide document-preview-modal',
      body: '<div class="document-preview-toolbar">' +
        (isImage ? '<button type="button" class="btn sm" data-zoom-out>缩小</button><span class="document-zoom-label">100%</span><button type="button" class="btn sm" data-zoom-in>放大</button>' : '<span class="small muted">文档可使用预览窗口内的缩放工具</span>') +
        '</div>' + media,
      foot: '<a class="btn primary" href="' + esc(url.replace(/[?&]inline=1(?:&|$)/, '')) + '" download>下载原文件</a><button class="btn" data-close>关闭</button>',
      onOpen: function (mask) {
        var image = mask.querySelector('.document-preview-image');
        var label = mask.querySelector('.document-zoom-label');
        var zoom = 1;
        function setZoom(next) {
          if (!image) return;
          zoom = Math.max(0.5, Math.min(3, next));
          image.style.transform = 'scale(' + zoom + ')';
          if (label) label.textContent = Math.round(zoom * 100) + '%';
        }
        var minus = mask.querySelector('[data-zoom-out]');
        var plus = mask.querySelector('[data-zoom-in]');
        if (minus) minus.onclick = function () { setZoom(zoom - 0.25); };
        if (plus) plus.onclick = function () { setZoom(zoom + 0.25); };
        if (image) image.ondblclick = function () { setZoom(zoom > 1 ? 1 : 2); };
      }
    });
  }
  function bindQualificationDocumentActions(root) {
    root.querySelectorAll('[data-qdoc-thumb]').forEach(function (image) {
      image.addEventListener('error', function () {
        image.style.display = 'none';
        var fallback = image.parentElement && image.parentElement.querySelector('.qdoc-image-fallback');
        if (fallback) fallback.style.display = 'grid';
      });
    });
    root.querySelectorAll('[data-preview-doc]').forEach(function (item) {
      function open(event) {
        if (event && event.target.closest('button,a')) return;
        if (event) event.preventDefault();
        previewQualificationDocument(
          item.getAttribute('data-preview-doc'),
          item.getAttribute('data-preview-name'),
          item.getAttribute('data-preview-mime')
        );
      }
      item.addEventListener('click', open);
      item.addEventListener('keydown', function (event) { if (event.key === 'Enter' || event.key === ' ') open(event); });
      var trigger = item.querySelector('[data-preview-trigger]');
      if (trigger) trigger.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        previewQualificationDocument(
          item.getAttribute('data-preview-doc'),
          item.getAttribute('data-preview-name'),
          item.getAttribute('data-preview-mime')
        );
      });
    });
    root.querySelectorAll('[data-copy-doc]').forEach(function (button) {
      button.onclick = function (event) {
        event.preventDefault();
        event.stopPropagation();
        copyText(button.getAttribute('data-copy-doc'), function (ok) {
          S.toast(ok ? '下载链接已复制' : '复制失败，请长按查看按钮复制', ok ? '' : 'err');
        });
      };
    });
  }

  /* ---------- 模态框 ---------- */
  function modal(opts) {
    closeModal();
    var mask = document.createElement('div');
    mask.className = 'mask show'; mask.id = 'global-modal';
    mask.innerHTML = '<div class="modal' + (opts.className ? ' ' + esc(opts.className) : '') + '"><div class="modal-head"><h3>' + esc(opts.title || '提示') + '</h3><span class="x" data-close>×</span></div>' +
      '<div class="modal-body">' + (opts.body || '') + '</div>' +
      '<div class="modal-foot">' + (opts.foot || '<button class="btn" data-close>取消</button><button class="btn primary" data-ok>确定</button>') + '</div></div>';
    document.body.appendChild(mask);
    mask.querySelector('[data-close]').onclick = closeModal;
    mask.querySelectorAll('[data-close]').forEach(function (b) { b.onclick = closeModal; });
    var ok = mask.querySelector('[data-ok]');
    if (ok) ok.onclick = function () { if (!opts.onOk || opts.onOk(mask) !== false) closeModal(); };
    mask.onclick = function (e) { if (e.target === mask) closeModal(); };
    S.bindRipples(mask);
    if (opts.onOpen) opts.onOpen(mask);
    return mask;
  }
  function closeModal() { var m = document.getElementById('global-modal'); if (m) m.remove(); }

  /* ---------- 确认框 ---------- */
  function confirm(title, msg, onOk, danger) {
    modal({ title: title, body: '<div style="font-size:13px;line-height:1.7">' + msg + '</div>',
      foot: '<button class="btn" data-close>取消</button><button class="btn ' + (danger ? 'danger' : 'primary') + '" data-ok>确认</button>', onOk: onOk });
  }

  /* ---------- 状态时间线 ---------- */
  function timeline(steps) {
    return '<div class="col" style="gap:0">' + steps.map(function (s, i) {
      return '<div class="row" style="align-items:flex-start;gap:12px;padding:8px 0">' +
        '<div style="display:flex;flex-direction:column;align-items:center;flex:none">' +
        '<div style="width:20px;height:20px;border-radius:50%;background:' + (s.done ? 'var(--primary)' : 'var(--line-strong)') + ';color:#fff;display:grid;place-items:center;font-size:10px;font-weight:700">' + (s.done ? '✓' : (i + 1)) + '</div>' +
        (i < steps.length - 1 ? '<div style="width:1px;height:18px;background:var(--line)"></div>' : '') + '</div>' +
        '<div><div style="font-size:12px;font-weight:600">' + esc(s.t) + '</div><div class="small muted">' + esc(s.d || '') + '</div></div></div>';
    }).join('') + '</div>';
  }

  /* ---------- 通用审核页 ---------- */
  function reviewPage(cfg) {
    var item = S.find(cfg.entity, cfg.id);
    if (!item) return '<div class="empty">记录不存在</div>';
    return '<div class="page-head"><div><h1>' + esc(cfg.title) + '</h1><p>' + esc(item.id || '') + '</p></div>' +
      '<div class="row"><button class="btn" data-nav="' + esc(cfg.back) + '">返回列表</button></div></div>' +
      detail(cfg.rows(item)) +
      '<div class="panel mt4"><div class="panel-body"><div class="field"><label>审核意见</label><textarea class="textarea" id="review-note" placeholder="请填写审核意见（驳回时必填）"></textarea></div>' +
      '<div class="form-actions"><button class="btn danger" data-review="REJECT">驳回</button>' +
      '<button class="btn" data-review="NEED_MORE_INFO">要求补充</button>' +
      '<button class="btn primary" data-review="APPROVE">审核通过</button></div></div></div>';
  }

  /* ---------- 统计卡片 ---------- */
  function stats(cards) {
    return '<div class="grid c4 mb4">' + cards.map(function (c, i) {
      return '<div class="stat ' + (c.gold ? 'gold' : '') + ' enter d' + Math.min(i + 1, 6) + '"><div class="lb">' + esc(c.label) + '</div>' +
        '<div class="vl"><span class="counter" data-to="' + (c.rawValue || 0) + '">' + (c.prefix || '') + '0</span>' + (c.suffix ? '<small>' + c.suffix + '</small>' : '') + '</div>' +
        '<div class="sub">' + esc(c.sub || '') + '</div></div>';
    }).join('') + '</div>';
  }
  function animateCounters(root) {
    root.querySelectorAll('.counter').forEach(function (el) {
      var to = +el.dataset.to || 0, prefix = el.textContent.charAt(0);
      if (prefix !== '¥' && prefix !== '+' && prefix !== '¥') prefix = '';
      var st = performance.now();
      function step(t) {
        var p = Math.min((t - st) / 800, 1), e = 1 - Math.pow(1 - p, 3);
        el.textContent = prefix + Math.round(to * e).toLocaleString();
        if (p < 1) requestAnimationFrame(step);
      }
      requestAnimationFrame(step);
    });
  }

  function barChart(data, options) {
    options = options || {};
    var rows = data || [];
    var max = rows.reduce(function (m, x) { return Math.max(m, Math.abs(Number(x.value) || 0)); }, 0) || 1;
    var format = options.format || function (v) { return Number(v || 0).toLocaleString(); };
    return '<div class="ui-bar-chart">' + rows.map(function (x, i) {
      var value = Number(x.value) || 0;
      var height = Math.max(3, Math.round(Math.abs(value) / max * 126));
      return '<div class="bc-col"><div class="bc-bar ' + (x.accent ? 'accent' : '') + '" style="height:' + height + 'px" ' +
        'data-value="' + esc(format(value)) + '"></div><span class="bc-label">' + esc(x.label || '') + '</span></div>';
    }).join('') + '</div>' +
      (options.note ? '<div class="bar-chart-note"><span>' + esc(options.note) + '</span><span>峰值 ' + esc(format(max)) + '</span></div>' : '');
  }

  function exportCsv(filename, rows) {
    var content = rows.map(function (row) {
      return row.map(function (v) {
        var s = String(v == null ? '' : v).replace(/"/g, '""');
        return /[",\n]/.test(s) ? '"' + s + '"' : s;
      }).join(',');
    }).join('\r\n');
    var blob = new Blob(['\ufeff' + content], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function excelColumn(index) {
    var name = '';
    var n = index + 1;
    while (n > 0) {
      var rem = (n - 1) % 26;
      name = String.fromCharCode(65 + rem) + name;
      n = Math.floor((n - 1) / 26);
    }
    return name;
  }
  function excelCell(value, style, numeric) {
    var attrs = style ? ' ss:StyleID="' + style + '"' : '';
    if (value == null || value === '') return '<Cell' + attrs + '/>';
    if (numeric && typeof value === 'number' && isFinite(value)) {
      return '<Cell' + attrs + '><Data ss:Type="Number">' + value + '</Data></Cell>';
    }
    return '<Cell' + attrs + '><Data ss:Type="String">' + xmlEsc(value) + '</Data></Cell>';
  }
  function excelSheetXml(sheet) {
    var rows = sheet.rows || [];
    var maxCols = Math.max(1, rows.reduce(function (max, row) { return Math.max(max, row.length); }, 0));
    var widths = sheet.widths || [];
    var columns = '';
    for (var c = 0; c < maxCols; c++) {
      columns += '<Column ss:AutoFitWidth="0" ss:Width="' + (widths[c] || 92) + '"/>';
    }
    var body = rows.map(function (row, rowIndex) {
      var cells = '';
      for (var col = 0; col < maxCols; col++) {
        var style = rowIndex === 0 ? 'Header' : (sheet.moneyColumns && sheet.moneyColumns.indexOf(col) >= 0 ? 'Money' : '');
        cells += excelCell(row[col], style, rowIndex > 0);
      }
      return '<Row>' + cells + '</Row>';
    }).join('');
    var lastCell = excelColumn(maxCols - 1) + Math.max(1, rows.length);
    return '<Worksheet ss:Name="' + xmlEsc(String(sheet.name || '工作表').slice(0, 31)) + '">' +
      '<Table>' + columns + body + '</Table>' +
      (rows.length > 1 ? '<AutoFilter x:Range="R1C1:R' + rows.length + 'C' + maxCols + '" xmlns="urn:schemas-microsoft-com:office:excel"/>' : '') +
      '<WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel"><FreezePanes/><FrozenNoSplit/><SplitHorizontal>1</SplitHorizontal><TopRowBottomPane>1</TopRowBottomPane><ActivePane>2</ActivePane><ProtectObjects>False</ProtectObjects><ProtectScenarios>False</ProtectScenarios></WorksheetOptions>' +
      '</Worksheet>';
  }
  function buildExcelWorkbook(sheets) {
    return '<?xml version="1.0" encoding="UTF-8"?>' +
      '<?mso-application progid="Excel.Sheet"?>' +
      '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet" xmlns:html="http://www.w3.org/TR/REC-html40">' +
      '<Styles><Style ss:ID="Default" ss:Name="Normal"><Alignment ss:Vertical="Center"/><Borders/><Font ss:FontName="等线" ss:Size="11"/><Interior/><NumberFormat/><Protection/></Style>' +
      '<Style ss:ID="Header"><Alignment ss:Vertical="Center" ss:WrapText="1"/><Font ss:FontName="等线" ss:Size="11" ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#0F766E" ss:Pattern="Solid"/></Style>' +
      '<Style ss:ID="Money"><NumberFormat ss:Format="#,##0.00"/></Style></Styles>' +
      (sheets || []).map(excelSheetXml).join('') +
      '</Workbook>';
  }
  function utf8Bytes(value) { return new TextEncoder().encode(String(value)); }
  var crcTable = null;
  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        crcTable[n] = c >>> 0;
      }
    }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function concatBytes(parts) {
    var total = parts.reduce(function (sum, part) { return sum + part.length; }, 0);
    var out = new Uint8Array(total);
    var offset = 0;
    parts.forEach(function (part) { out.set(part, offset); offset += part.length; });
    return out;
  }
  function uint16(value) { return [value & 255, (value >>> 8) & 255]; }
  function uint32(value) { return [value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255]; }
  function zipStore(files) {
    var nowDate = new Date();
    var dosTime = (nowDate.getHours() << 11) | (nowDate.getMinutes() << 5) | Math.floor(nowDate.getSeconds() / 2);
    var dosDate = ((nowDate.getFullYear() - 1980) << 9) | ((nowDate.getMonth() + 1) << 5) | nowDate.getDate();
    var localParts = [];
    var centralParts = [];
    var offset = 0;
    files.forEach(function (file) {
      var name = utf8Bytes(file.name);
      var data = typeof file.data === 'string' ? utf8Bytes(file.data) : file.data;
      var crc = crc32(data);
      var local = new Uint8Array([].concat(
        uint32(0x04034B50), uint16(20), uint16(0x0800), uint16(0),
        uint16(dosTime), uint16(dosDate), uint32(crc), uint32(data.length), uint32(data.length),
        uint16(name.length), uint16(0)
      ));
      localParts.push(local, name, data);
      var central = new Uint8Array([].concat(
        uint32(0x02014B50), uint16(20), uint16(20), uint16(0x0800), uint16(0),
        uint16(dosTime), uint16(dosDate), uint32(crc), uint32(data.length), uint32(data.length),
        uint16(name.length), uint16(0), uint16(0), uint16(0), uint16(0), uint32(0), uint32(offset)
      ));
      centralParts.push(central, name);
      offset += local.length + name.length + data.length;
    });
    var centralBytes = concatBytes(centralParts);
    var end = new Uint8Array([].concat(
      uint32(0x06054B50), uint16(0), uint16(0), uint16(files.length), uint16(files.length),
      uint32(centralBytes.length), uint32(offset), uint16(0)
    ));
    return concatBytes(localParts.concat([centralBytes, end]));
  }
  function xlsxCell(value, rowIndex, colIndex, style, numeric) {
    var ref = excelColumn(colIndex) + (rowIndex + 1);
    var attrs = ' r="' + ref + '"' + (style ? ' s="' + style + '"' : '');
    if (value == null || value === '') return '<c' + attrs + '/>';
    if (numeric && typeof value === 'number' && isFinite(value)) return '<c' + attrs + '><v>' + value + '</v></c>';
    return '<c' + attrs + ' t="inlineStr"><is><t xml:space="preserve">' + xmlEsc(value) + '</t></is></c>';
  }
  function xlsxSheetXml(sheet) {
    var rows = sheet.rows || [];
    var maxCols = Math.max(1, rows.reduce(function (max, row) { return Math.max(max, row.length); }, 0));
    var widths = sheet.widths || [];
    var cols = '';
    for (var c = 0; c < maxCols; c++) {
      cols += '<col min="' + (c + 1) + '" max="' + (c + 1) + '" width="' + ((widths[c] || 92) / 7).toFixed(1) + '" customWidth="1"/>';
    }
    var sheetData = rows.map(function (row, rowIndex) {
      var cells = '';
      for (var col = 0; col < maxCols; col++) {
        var style = rowIndex === 0 ? 1 : (sheet.moneyColumns && sheet.moneyColumns.indexOf(col) >= 0 ? 2 : 0);
        cells += xlsxCell(row[col], rowIndex, col, style, rowIndex > 0);
      }
      return '<row r="' + (rowIndex + 1) + '">' + cells + '</row>';
    }).join('');
    var range = 'A1:' + excelColumn(maxCols - 1) + Math.max(1, rows.length);
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
      '<cols>' + cols + '</cols><sheetData>' + sheetData + '</sheetData><autoFilter ref="' + range + '"/></worksheet>';
  }
  function buildExcelPackage(sheets) {
    sheets = sheets || [];
    var contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets.map(function (_, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join('') + '</Types>';
    var rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
    var workbook = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      sheets.map(function (sheet, i) { return '<sheet name="' + xmlEsc(String(sheet.name || ('工作表' + (i + 1))).slice(0, 31)) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') + '</sheets></workbook>';
    var workbookRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets.map(function (_, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') +
      '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>';
    var styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="等线"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="等线"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0F766E"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>';
    var files = [
      { name: '[Content_Types].xml', data: contentTypes },
      { name: '_rels/.rels', data: rootRels },
      { name: 'xl/workbook.xml', data: workbook },
      { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
      { name: 'xl/styles.xml', data: styles }
    ];
    sheets.forEach(function (sheet, i) { files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: xlsxSheetXml(sheet) }); });
    return zipStore(files);
  }
  async function exportExcelWorkbook(filename, sheets) {
    var bytes = buildExcelPackage(sheets);
    var blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    var safeName = String(filename || '导出数据').replace(/[\\/:*?"<>|]/g, '-') + '.xlsx';
    if (window.showSaveFilePicker) {
      try {
        var handle = await window.showSaveFilePicker({
          suggestedName: safeName,
          types: [{ description: 'Excel 工作簿', accept: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] } }]
        });
        var writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        return { saved: true, method: 'picker', filename: safeName };
      } catch (error) {
        if (error && error.name === 'AbortError') return { saved: false, method: 'cancelled', filename: safeName };
      }
    }
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = safeName; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
    return { saved: true, method: 'download', filename: safeName };
  }
  function orderExportSheets(orders) {
    var list = (orders || S.get('orders') || []).slice().sort(function (a, b) {
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
    var detailRows = [['订单号','下单日期','县区','业务经理','客户/药店','药品编码','药品名称','规格','产地','参考单价（元）','数量','小计（元）','参考价合计（元）','优惠（元）','订货金额（元）','活动政策']];
    var summaryRows = [['订单号','下单日期','县区','业务经理','客户/药店','品种数','参考价合计（元）','优惠（元）','订货金额（元）','活动政策']];
    list.forEach(function (order) {
      var items = order.items || [];
      summaryRows.push([
        order.orderNo || '', String(order.createdAt || '').slice(0, 10), order.county || '',
        order.salesmanName || order.salesman || '', order.customerName || '', items.length,
        Number(order.totalAmount || 0), Number(order.discount || 0), Number(order.payable || 0),
        order.promotion || ''
      ]);
      items.forEach(function (item) {
        detailRows.push([
          order.orderNo || '', String(order.createdAt || '').slice(0, 10), order.county || '',
          order.salesmanName || order.salesman || '', order.customerName || '',
          item.productId || '', item.name || '', item.spec || '', item.origin || '',
          Number(item.price || 0), Number(item.qty || 0), Number(item.subtotal || 0),
          Number(order.totalAmount || 0), Number(order.discount || 0), Number(order.payable || 0),
          order.promotion || ''
        ]);
      });
      if (!items.length) {
        detailRows.push([
          order.orderNo || '', String(order.createdAt || '').slice(0, 10), order.county || '',
          order.salesmanName || order.salesman || '', order.customerName || '',
          '', '（无药品明细）', '', '', 0, 0, 0, Number(order.totalAmount || 0),
          Number(order.discount || 0), Number(order.payable || 0), order.promotion || ''
        ]);
      }
    });
    return [
      { name: '订单药品明细', rows: detailRows, moneyColumns: [9,11,12,13,14], widths: [125,80,82,80,110,80,130,110,105,82,55,72,95,72,95,150] },
      { name: '订单汇总', rows: summaryRows, moneyColumns: [6,7,8], widths: [125,80,82,80,120,55,95,72,95,150] }
    ];
  }
  function productImportTemplateSheets() {
    return [
      {
        name: '药品导入',
        rows: [['药品名称','药品编码','规格','产地','厂家','零售价','参考价','库存','分类','状态','药品类别']],
        widths: [150,90,120,105,130,75,75,70,190,75,95]
      },
      {
        name: '填写说明',
        rows: [
          ['项目','填写要求'],
          ['药品名称、药品编码、规格、产地','必填；同一张表中药品编码不能重复，也不能与系统已有编码重复'],
          ['零售价、参考价','填写数字，参考价留空时使用零售价'],
          ['库存','填写非负整数'],
          ['分类','必须从以下 7 类中选择：' + S.productCategories.join('、')],
          ['状态','填写“已上架”或“已下架”；留空默认已上架'],
          ['药品类别','填写“处方药”或“非处方药”；留空默认非处方药'],
          ['药品图片','图片不在 Excel 中填写；导入完成后再进入药品详情单独上传']
        ],
        widths: [180,520]
      }
    ];
  }
  function xmlText(element) {
    return Array.from(element.getElementsByTagName('*'))
      .filter(node => node.localName === 't')
      .map(node => node.textContent || '')
      .join('');
  }
  function excelColumnIndex(ref) {
    var letters = String(ref || '').match(/^[A-Z]+/i);
    if (!letters) return 0;
    var value = 0;
    for (var i = 0; i < letters[0].length; i++) value = value * 26 + letters[0].toUpperCase().charCodeAt(i) - 64;
    return Math.max(0, value - 1);
  }
  async function unzipEntries(buffer) {
    var bytes = new Uint8Array(buffer);
    var view = new DataView(buffer);
    var eocd = -1;
    for (var i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
      if (view.getUint32(i, true) === 0x06054B50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('Excel 文件结构无效');
    var count = view.getUint16(eocd + 10, true);
    var offset = view.getUint32(eocd + 16, true);
    var entries = {};
    var decoder = new TextDecoder('utf-8');
    for (var n = 0; n < count; n++) {
      if (view.getUint32(offset, true) !== 0x02014B50) throw new Error('Excel 文件目录损坏');
      var method = view.getUint16(offset + 10, true);
      var compSize = view.getUint32(offset + 20, true);
      var nameLen = view.getUint16(offset + 28, true);
      var extraLen = view.getUint16(offset + 30, true);
      var commentLen = view.getUint16(offset + 32, true);
      var localOffset = view.getUint32(offset + 42, true);
      var name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
      var localNameLen = view.getUint16(localOffset + 26, true);
      var localExtraLen = view.getUint16(localOffset + 28, true);
      var dataStart = localOffset + 30 + localNameLen + localExtraLen;
      var compressed = bytes.slice(dataStart, dataStart + compSize);
      if (method === 0) entries[name] = compressed;
      else if (method === 8 && window.DecompressionStream) {
        var stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        entries[name] = new Uint8Array(await new Response(stream).arrayBuffer());
      } else throw new Error('浏览器无法解压该 Excel 文件');
      offset += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }
  async function readSpreadsheetRows(file) {
    var name = String(file && file.name || '').toLowerCase();
    if (name.endsWith('.csv')) {
      var csv = await file.text();
      var lines = csv.replace(/^\ufeff/, '').split(/\r?\n/).filter(line => line.trim());
      function csvCells(line) {
        var cells = [], value = '', quoted = false;
        for (var i = 0; i < line.length; i++) {
          var ch = line[i];
          if (ch === '"') {
            if (quoted && line[i + 1] === '"') { value += '"'; i++; }
            else quoted = !quoted;
          } else if (ch === ',' && !quoted) { cells.push(value); value = ''; }
          else value += ch;
        }
        cells.push(value);
        return cells;
      }
      return lines.map(csvCells);
    }
    var entries = await unzipEntries(await file.arrayBuffer());
    var sheetEntry = entries['xl/worksheets/sheet1.xml'];
    if (!sheetEntry) throw new Error('Excel 中找不到药品导入工作表');
    var parser = new DOMParser();
    var sharedStrings = [];
    if (entries['xl/sharedStrings.xml']) {
      var sharedDoc = parser.parseFromString(new TextDecoder('utf-8').decode(entries['xl/sharedStrings.xml']), 'application/xml');
      sharedStrings = Array.from(sharedDoc.getElementsByTagName('*')).filter(node => node.localName === 'si').map(xmlText);
    }
    var sheetDoc = parser.parseFromString(new TextDecoder('utf-8').decode(sheetEntry), 'application/xml');
    if (sheetDoc.getElementsByTagName('parsererror').length) throw new Error('Excel 工作表 XML 无法解析');
    var result = [];
    Array.from(sheetDoc.getElementsByTagName('*')).filter(node => node.localName === 'row').forEach(rowNode => {
      var cells = [];
      Array.from(rowNode.children).filter(node => node.localName === 'c').forEach(cellNode => {
        var type = cellNode.getAttribute('t');
        var valueNode = Array.from(cellNode.children).find(node => node.localName === 'v');
        var raw = valueNode ? valueNode.textContent : '';
        if (type === 's') raw = sharedStrings[Number(raw)] == null ? '' : sharedStrings[Number(raw)];
        else if (type === 'inlineStr') {
          var inline = Array.from(cellNode.children).find(node => node.localName === 'is');
          raw = inline ? xmlText(inline) : '';
        }
        cells[excelColumnIndex(cellNode.getAttribute('r'))] = raw;
      });
      if (cells.length) result.push(cells);
    });
    return result;
  }

  /* ---------- 活动海报生成 ---------- */
  var POSTER_THEMES = {
    emerald: { name: '青绿专业', bg1: '#063B39', bg2: '#0F766E', glow: '#14B8A6', accent: '#F0D58A', soft: '#D9F3EE' },
    blue: { name: '医疗科技', bg1: '#0B2447', bg2: '#155E9E', glow: '#38BDF8', accent: '#BAE6FD', soft: '#E0F2FE' },
    gold: { name: '礼遇金秋', bg1: '#3F2A12', bg2: '#8A5A1F', glow: '#D6A84B', accent: '#FFE6A8', soft: '#FFF4D6' },
    jade: { name: '清雅国药', bg1: '#173B35', bg2: '#527A68', glow: '#8CC3AD', accent: '#F4E6B5', soft: '#EDF7F1' }
  };
  function posterThemes() {
    return Object.keys(POSTER_THEMES).map(function (k) { return { v: k, t: POSTER_THEMES[k].name }; });
  }
  function xmlEsc(v) {
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  }
  function posterLines(value, maxChars, maxLines) {
    var text = String(value || '').replace(/\s+/g, ' ').trim();
    var out = [];
    while (text && out.length < maxLines) {
      out.push(text.slice(0, maxChars));
      text = text.slice(maxChars);
    }
    if (text && out.length) out[out.length - 1] = out[out.length - 1].slice(0, Math.max(1, maxChars - 1)) + '…';
    return out;
  }
  function poster(opts) {
    opts = opts || {};
    var theme = POSTER_THEMES[opts.theme] || POSTER_THEMES.emerald;
    var titleLines = posterLines(opts.title || '海涛团队订货系统活动政策', 16, 2);
    var summaryLines = posterLines(opts.summary || '精选品种 · 专属政策 · 专业服务', 28, 2);
    var type = xmlEsc(opts.type || '活动政策');
    var rule = xmlEsc(opts.rule || '详情请咨询业务经理');
    var dates = xmlEsc((opts.start || '') + (opts.end ? ' 至 ' + opts.end : ''));
    var products = Number(opts.productCount || 0);
    var titleMarkup = titleLines.map(function (line, i) {
      return '<text x="82" y="' + (270 + i * 76) + '" fill="#FFFFFF" font-size="62" font-weight="700" font-family="Microsoft YaHei,Arial,sans-serif">' + xmlEsc(line) + '</text>';
    }).join('');
    var summaryMarkup = summaryLines.map(function (line, i) {
      return '<text x="86" y="' + (402 + i * 38) + '" fill="' + theme.soft + '" opacity=".92" font-size="25" font-family="Microsoft YaHei,Arial,sans-serif">' + xmlEsc(line) + '</text>';
    }).join('');
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675" viewBox="0 0 1200 675">' +
      '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="' + theme.bg1 + '"/><stop offset="1" stop-color="' + theme.bg2 + '"/></linearGradient>' +
      '<linearGradient id="gold" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="' + theme.accent + '"/><stop offset="1" stop-color="#FFF7D6"/></linearGradient>' +
      '<filter id="shadow"><feDropShadow dx="0" dy="10" stdDeviation="16" flood-color="#001A18" flood-opacity=".22"/></filter></defs>' +
      '<rect width="1200" height="675" fill="url(#bg)"/>' +
      '<circle cx="1085" cy="92" r="245" fill="' + theme.glow + '" opacity=".12"/>' +
      '<circle cx="1110" cy="610" r="350" fill="#FFFFFF" opacity=".045"/>' +
      '<path d="M930 0 L1200 0 L1200 675 L1040 675 Z" fill="#FFFFFF" opacity=".035"/>' +
      '<path d="M965 126 C1080 74 1152 152 1118 258 C1090 347 979 369 910 300 C858 247 886 164 965 126Z" fill="none" stroke="' + theme.accent + '" stroke-width="2" opacity=".28"/>' +
      '<path d="M1018 194 C1062 172 1100 205 1085 250 C1072 287 1028 298 996 268 C971 244 984 208 1018 194Z" fill="' + theme.accent + '" opacity=".12"/>' +
      '<rect x="0" y="0" width="13" height="675" fill="url(#gold)"/>' +
      '<text x="82" y="82" fill="#FFFFFF" font-size="24" font-weight="700" letter-spacing="3" font-family="Microsoft YaHei,Arial,sans-serif">海涛团队订货系统 · 专业医药渠道</text>' +
      '<rect x="82" y="108" width="170" height="42" rx="21" fill="' + theme.accent + '" opacity=".94"/>' +
      '<text x="167" y="136" text-anchor="middle" fill="' + theme.bg1 + '" font-size="20" font-weight="700" font-family="Microsoft YaHei,Arial,sans-serif">' + type + '</text>' +
      titleMarkup + summaryMarkup +
      '<rect x="82" y="493" width="800" height="82" rx="18" fill="#FFFFFF" opacity=".11"/>' +
      '<rect x="82" y="493" width="8" height="82" rx="4" fill="' + theme.accent + '"/>' +
      '<text x="112" y="525" fill="' + theme.soft + '" font-size="18" opacity=".72" font-family="Microsoft YaHei,Arial,sans-serif">核心政策</text>' +
      '<text x="112" y="558" fill="#FFFFFF" font-size="27" font-weight="700" font-family="Microsoft YaHei,Arial,sans-serif">' + rule + '</text>' +
      '<text x="82" y="625" fill="' + theme.soft + '" opacity=".8" font-size="19" font-family="Microsoft YaHei,Arial,sans-serif">' + dates + '</text>' +
      '<text x="1120" y="625" text-anchor="end" fill="#FFFFFF" opacity=".78" font-size="19" font-family="Microsoft YaHei,Arial,sans-serif">适用 ' + products + ' 种药品</text>' +
      '<circle cx="1080" cy="306" r="77" fill="#FFFFFF" opacity=".08" stroke="' + theme.accent + '" stroke-opacity=".42"/>' +
      '<path d="M1042 307h76M1080 269v76" stroke="' + theme.accent + '" stroke-width="8" stroke-linecap="round" opacity=".8"/>' +
      '<text x="1080" y="414" text-anchor="middle" fill="' + theme.soft + '" opacity=".72" font-size="18" font-family="Microsoft YaHei,Arial,sans-serif">专业渠道 · 品质保障</text>' +
      '</svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }
  function promotionImage(p) {
    p = p || {};
    if (/^(data:image\/|https?:\/\/|\/uploads\/)/.test(String(p.image || ''))) return p.image;
    return poster({
      title: p.title, summary: p.summary || p.rule, type: p.type, rule: p.rule,
      start: p.start, end: p.end, productCount: (p.productIds || []).length,
      theme: p.imageTemplate || 'emerald'
    });
  }
  function promotionDescription(p) {
    p = p || {};
    if (p.description) return p.description;
    return (p.title || '本次活动') + '为' + (p.type || '渠道') + '活动，核心政策为“' + (p.rule || '以审核结果为准') +
      '”。活动适用于 ' + ((p.productIds || []).length) + ' 种药品，执行期为 ' + (p.start || '待定') + ' 至 ' + (p.end || '待定') +
      '。县区经理应结合客户库存、采购计划和活动规则提前沟通，订单提交后由系统自动计算政策金额，最终以审核确认结果为准。';
  }
  function openPosterGenerator(opts) {
    opts = opts || {};
    var items = opts.items || [];
    var current = items.filter(function (x) { return x.id === opts.itemId; })[0] || items[0] || opts.source || {};
    var lastImage = '';
    function inputVal(mask, id) { var el = mask.querySelector('#' + id); return el ? el.value : ''; }
    function fill(mask, item) {
      current = item || current;
      mask.querySelector('#poster-title').value = current.title || '';
      mask.querySelector('#poster-summary').value = current.summary || current.rule || '';
      mask.querySelector('#poster-type').value = current.type || '活动政策';
      mask.querySelector('#poster-rule').value = current.rule || '';
      mask.querySelector('#poster-start').value = current.start || '';
      mask.querySelector('#poster-end').value = current.end || '';
      mask.querySelector('#poster-products').value = (current.productIds || []).length || 0;
      var theme = current.imageTemplate || 'emerald';
      var sel = mask.querySelector('#poster-theme');
      if (sel) sel.value = theme;
      refresh(mask);
    }
    function refresh(mask) {
      lastImage = poster({
        title: inputVal(mask, 'poster-title'),
        summary: inputVal(mask, 'poster-summary'),
        type: inputVal(mask, 'poster-type'),
        rule: inputVal(mask, 'poster-rule'),
        start: inputVal(mask, 'poster-start'),
        end: inputVal(mask, 'poster-end'),
        productCount: Number(inputVal(mask, 'poster-products') || 0),
        theme: inputVal(mask, 'poster-theme')
      });
      var img = mask.querySelector('#poster-preview');
      if (img) img.src = lastImage;
    }
    var selector = '';
    if (items.length) {
      selector = '<div class="field"><label>选择要生成图片的活动</label><select class="select" id="poster-activity">' +
        items.map(function (x) {
          return '<option value="' + esc(x.id) + '"' + (x.id === current.id ? ' selected' : '') + '>' + esc(x.title) + '</option>';
        }).join('') + '</select></div>';
    }
    return modal({
      title: opts.title || '活动图片生成器',
      className: 'modal-wide',
      body: '<div class="poster-generator">' + selector +
        '<div class="poster-generator-grid"><div class="poster-generator-form">' +
        '<div class="field"><label>主标题</label><input class="input" id="poster-title" maxlength="48"></div>' +
        '<div class="field"><label>活动摘要</label><input class="input" id="poster-summary" maxlength="80"></div>' +
        '<div class="form-grid"><div class="field"><label>活动类型</label><input class="input" id="poster-type" maxlength="12"></div>' +
        '<div class="field"><label>海报模板</label><select class="select" id="poster-theme">' + posterThemes().map(function (t) {
          return '<option value="' + t.v + '">' + esc(t.t) + '</option>';
        }).join('') + '</select></div></div>' +
        '<div class="field"><label>核心政策</label><input class="input" id="poster-rule" maxlength="42"></div>' +
        '<div class="form-grid"><div class="field"><label>开始日期</label><input class="input" type="date" id="poster-start"></div>' +
        '<div class="field"><label>结束日期</label><input class="input" type="date" id="poster-end"></div></div>' +
        '<div class="field"><label>适用药品数量</label><input class="input" type="number" min="0" id="poster-products"></div>' +
        '</div><div class="poster-generator-preview"><div class="small muted mb2">1200 × 675 · 实时预览</div>' +
        '<img id="poster-preview" alt="活动图片预览"><div class="poster-tip">图片将作为活动主视觉，同步展示在县区经理端活动列表和活动详情页。</div></div></div></div>',
      foot: '<button class="btn" data-close>取消</button><button class="btn" data-poster-download>下载图片</button><button class="btn primary" data-ok>应用并保存</button>',
      onOpen: function (mask) {
        fill(mask, current);
        var activity = mask.querySelector('#poster-activity');
        if (activity) activity.onchange = function () {
          fill(mask, items.filter(function (x) { return x.id === activity.value; })[0] || current);
        };
        mask.querySelectorAll('input,select').forEach(function (el) {
          if (el.id === 'poster-activity') return;
          el.oninput = function () { refresh(mask); };
          el.onchange = function () { refresh(mask); };
        });
        var dl = mask.querySelector('[data-poster-download]');
        if (dl) dl.onclick = function () {
          refresh(mask);
          var a = document.createElement('a');
          a.href = lastImage;
          a.download = (inputVal(mask, 'poster-title') || '活动图片') + '.svg';
          document.body.appendChild(a); a.click(); a.remove();
        };
      },
      onOk: function (mask) {
        refresh(mask);
        var result = {
          image: lastImage,
          imageTemplate: inputVal(mask, 'poster-theme'),
          title: inputVal(mask, 'poster-title'),
          summary: inputVal(mask, 'poster-summary'),
          rule: inputVal(mask, 'poster-rule')
        };
        if (opts.onApply) opts.onApply(result, current);
        S.toast('活动图片已生成');
        return true;
      }
    });
  }

  function giftImage(gift, className) {
    var raw = String(gift && gift.img || '🎁');
    var image = /^(data:image\/|https?:\/\/|\/uploads\/)/.test(raw)
      ? '<img src="' + esc(raw) + '" alt="' + esc(gift.name || '兑换商品') + '" loading="lazy">'
      : '<span class="gift-emoji" aria-hidden="true">' + esc(raw) + '</span>';
    return '<div class="gift-media ' + esc(className || '') + '">' + image + '</div>';
  }

  global.UI = {
    renderList: renderList, bindList: bindList, detail: detail, form: form, readForm: readForm,
    modal: modal, closeModal: closeModal, confirm: confirm, timeline: timeline,
    reviewPage: reviewPage, stats: stats, animateCounters: animateCounters,
    barChart: barChart, exportCsv: exportCsv, exportExcelWorkbook: exportExcelWorkbook,
    buildExcelWorkbook: buildExcelWorkbook, buildExcelPackage: buildExcelPackage, orderExportSheets: orderExportSheets,
    productImportTemplateSheets: productImportTemplateSheets, readSpreadsheetRows: readSpreadsheetRows,
    poster: poster, posterThemes: posterThemes,
    promotionImage: promotionImage, promotionDescription: promotionDescription, giftImage: giftImage,
    openPosterGenerator: openPosterGenerator, qualificationUploader: qualificationUploader,
    bindQualificationUploads: bindQualificationUploads, qualificationDocumentCards: qualificationDocumentCards,
    bindQualificationDocumentActions: bindQualificationDocumentActions, previewQualificationDocument: previewQualificationDocument,
    copyText: copyText, fileSize: fileSize
  };
})(window);
