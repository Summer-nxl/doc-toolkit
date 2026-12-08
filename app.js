(function () {
  'use strict';

  var PDFLib = window.PDFLib;
  var BASE_W = 1000;        // 字号/间距的基准宽度：所有尺寸都相对页面宽度计算
  var MAX_PIXELS = 12e6;    // 单页水印图层最大像素，防止超大页面撑爆内存
  var FONT_FAMILY = '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif';

  // 运行环境能力检测：直接双击（file://）时浏览器既不给写目录的权限，也不让创建 Worker
  var isFileProto = location.protocol === 'file:';
  var supportsFS = !isFileProto && typeof window.showDirectoryPicker === 'function';
  var pdfjsReady = false;
  if (!isFileProto && window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
    pdfjsReady = true;
  }

  function setFont(ctx, size) {
    ctx.font = '600 ' + size.toFixed(1) + 'px ' + FONT_FAMILY;
  }

  var state = {
    items: [],
    seq: 0,
    activeId: null,
    wmImage: null,
    wmImageName: '',
    dirHandle: null,
    opts: {
      type: 'text',
      text: '内部资料 请勿外传',
      fontSize: 32,
      color: '#8a8a8a',
      opacity: 0.2,
      angle: 30,
      tile: true,
      gap: 60,
      imgScale: 30,
      position: 'mc'
    }
  };

  var $ = function (id) { return document.getElementById(id); };

  var dropzone = $('dropzone');
  var fileInput = $('fileInput');
  var fileList = $('fileList');
  var emptyTip = $('emptyTip');
  var wmFile = $('wmFile');
  var wmFileName = $('wmFileName');
  var previewCanvas = $('previewCanvas');
  var previewEmpty = $('previewEmpty');
  var previewMeta = $('previewMeta');
  var runBtn = $('runBtn');
  var runBtnText = $('runBtnText');
  var progress = $('progress');
  var progressFill = $('progressFill');
  var progressText = $('progressText');
  var resultTip = $('resultTip');
  var pickDirBtn = $('pickDirBtn');
  var dirLabel = $('dirLabel');
  var resetDirBtn = $('resetDirBtn');
  var dirTip = $('dirTip');
  var previewHint = $('previewHint');

  /* ============ 水印绘制核心 ============ */

  // 在 lw x lh 的逻辑画布上绘制水印（不处理页面旋转）
  function paintWatermark(ctx, lw, lh, opts, wmImg) {
    var s = lw / BASE_W;                 // 缩放系数：让字号永远占页面宽度的固定比例
    var angleRad = opts.angle * Math.PI / 180;

    ctx.save();
    ctx.globalAlpha = Math.max(0.02, Math.min(1, opts.opacity));

    if (opts.type === 'text') {
      var text = (opts.text || '').trim();
      if (!text) { ctx.restore(); return; }
      var fs = Math.max(1, opts.fontSize * s);
      setFont(ctx, fs);
      ctx.fillStyle = opts.color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      var tw = ctx.measureText(text).width;
      var th = fs * 1.15;

      if (opts.tile) {
        tileDraw(ctx, lw, lh, angleRad, tw, th, opts.gap * s, opts.gap * s, function (x, y) {
          ctx.fillText(text, x, y);
        });
      } else {
        // 单点放置时文字超宽就等比缩小，避免顶出页面
        var maxW = lw * 0.9;
        if (tw > maxW) {
          fs = fs * (maxW / tw);
          setFont(ctx, fs);
          tw = ctx.measureText(text).width;
          th = fs * 1.15;
        }
        var p = anchorPoint(lw, lh, opts.position, tw, th);
        ctx.translate(p.x, p.y);
        ctx.rotate(angleRad);
        ctx.fillText(text, 0, 0);
      }
    } else {
      if (!wmImg || !wmImg.naturalWidth) { ctx.restore(); return; }
      var iw = Math.max(4, lw * (opts.imgScale / 100));
      var ih = iw * (wmImg.naturalHeight / wmImg.naturalWidth);

      if (opts.tile) {
        tileDraw(ctx, lw, lh, angleRad, iw, ih, opts.gap * s, opts.gap * s, function (x, y) {
          ctx.drawImage(wmImg, x - iw / 2, y - ih / 2, iw, ih);
        });
      } else {
        var q = anchorPoint(lw, lh, opts.position, iw, ih);
        ctx.translate(q.x, q.y);
        ctx.rotate(angleRad);
        ctx.drawImage(wmImg, -iw / 2, -ih / 2, iw, ih);
      }
    }
    ctx.restore();
  }

  // 以画布中心为原点，旋转后铺满整个画布
  function tileDraw(ctx, lw, lh, angleRad, unitW, unitH, gapX, gapY, draw) {
    var stepX = unitW + gapX;
    var stepY = unitH + gapY;
    if (!(stepX > 0) || !(stepY > 0)) return;

    var R = Math.hypot(lw, lh) / 2 + Math.max(unitW, unitH);
    // 次数保护：极端小字号 + 零间距时按比例放大步长
    var count = (2 * R / stepX + 1) * (2 * R / stepY + 1);
    if (count > 4000) {
      var k = Math.sqrt(count / 4000);
      stepX *= k; stepY *= k;
    }

    ctx.save();
    ctx.translate(lw / 2, lh / 2);
    ctx.rotate(angleRad);
    for (var y = -R; y <= R; y += stepY) {
      for (var x = -R; x <= R; x += stepX) {
        draw(x, y);
      }
    }
    ctx.restore();
  }

  // 九宫格锚点，返回水印中心坐标
  function anchorPoint(lw, lh, pos, w, h) {
    var mx = lw * 0.055, my = lh * 0.055;
    var row = pos.charAt(0), col = pos.charAt(1);
    var x, y;
    if (col === 'l') x = mx + w / 2;
    else if (col === 'r') x = lw - mx - w / 2;
    else x = lw / 2;
    if (row === 't') y = my + h / 2;
    else if (row === 'b') y = lh - my - h / 2;
    else y = lh / 2;
    return { x: x, y: y };
  }

  // 生成透明水印图层画布。lw/lh 为页面尺寸（pt 或 px），rot 为页面 /Rotate
  function buildLayerCanvas(lw, lh, rot, opts, wmImg, pxScale) {
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(lw * pxScale));
    canvas.height = Math.max(1, Math.round(lh * pxScale));
    var ctx = canvas.getContext('2d');
    ctx.scale(pxScale, pxScale);

    // 页面被旋转过时，让水印在视觉上保持正立
    var dlw = lw, dlh = lh;
    if (rot === 90) {
      ctx.translate(0, lh); ctx.rotate(-Math.PI / 2); dlw = lh; dlh = lw;
    } else if (rot === 180) {
      ctx.translate(lw, lh); ctx.rotate(Math.PI);
    } else if (rot === 270) {
      ctx.translate(lw, 0); ctx.rotate(Math.PI / 2); dlw = lh; dlh = lw;
    }

    paintWatermark(ctx, dlw, dlh, opts, wmImg);
    return canvas;
  }

  function fitScale(w, h) {
    var s = Math.sqrt(MAX_PIXELS / Math.max(1, w * h));
    return Math.max(0.75, Math.min(2, s));
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise(function (resolve) {
      if (canvas.toBlob) canvas.toBlob(function (b) { resolve(b); }, type, quality);
      else resolve(dataURLToBlob(canvas.toDataURL(type, quality)));
    });
  }

  function dataURLToBlob(url) {
    var parts = url.split(',');
    var bin = atob(parts[1]);
    var mime = /:(.*?);/.exec(parts[0])[1];
    var arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
  }

  /* ============ 文件管理 ============ */

  function humanSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  }

  function addFiles(list) {
    var files = Array.prototype.slice.call(list || []);
    if (!files.length) return;

    files.forEach(function (file) {
      var isPdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
      var isImg = /^image\//.test(file.type);
      if (!isPdf && !isImg) return;

      var item = {
        id: 'f' + (++state.seq),
        file: file,
        kind: isPdf ? 'pdf' : 'image',
        name: file.name,
        size: file.size,
        pageCount: 0,
        aspect: 0.707,
        ready: false,
        error: '',
        buffer: null,
        thumbUrl: '',
        imgEl: null
      };
      state.items.push(item);

      if (isPdf) {
        file.arrayBuffer().then(function (buf) {
          item.buffer = new Uint8Array(buf);
          return PDFLib.PDFDocument.load(item.buffer.slice(0));
        }).then(function (doc) {
          var pages = doc.getPages();
          item.pageCount = pages.length;
          if (pages.length) {
            var sz = pages[0].getSize();
            var rot = ((pages[0].getRotation().angle % 360) + 360) % 360;
            var w = (rot === 90 || rot === 270) ? sz.height : sz.width;
            var h = (rot === 90 || rot === 270) ? sz.width : sz.height;
            item.aspect = w / h;
          }
          item.ready = true;
          afterLoad();
        }).catch(function (err) {
          item.error = /encrypt/i.test(String(err)) ? 'PDF 已加密，无法处理' : 'PDF 读取失败';
          item.ready = true;
          afterLoad();
        });
      } else {
        item.thumbUrl = URL.createObjectURL(file);
        var img = new Image();
        img.onload = function () {
          item.imgEl = img;
          item.w = img.naturalWidth;
          item.h = img.naturalHeight;
          item.aspect = item.w / item.h;
          item.ready = true;
          afterLoad();
        };
        img.onerror = function () {
          item.error = '图片读取失败';
          item.ready = true;
          afterLoad();
        };
        img.src = item.thumbUrl;
      }
    });

    if (state.items.length) state.activeId = state.items[state.items.length - 1].id;
    renderList();
    updateRunState();

    function afterLoad() {
      renderList();
      updateRunState();
      renderPreview();
    }
  }

  function renderList() {
    fileList.innerHTML = '';
    emptyTip.hidden = state.items.length > 0;

    state.items.forEach(function (item) {
      var li = document.createElement('li');
      li.className = 'file-item' + (item.id === state.activeId ? ' active' : '');
      li.dataset.id = item.id;

      var thumb = document.createElement('div');
      thumb.className = 'fi-thumb' + (item.kind === 'pdf' ? ' pdf' : '');
      if (item.kind === 'pdf') {
        thumb.textContent = 'PDF';
      } else if (item.thumbUrl) {
        var im = document.createElement('img');
        im.src = item.thumbUrl;
        thumb.appendChild(im);
      }

      var info = document.createElement('div');
      info.className = 'fi-info';
      var nm = document.createElement('div');
      nm.className = 'fi-name';
      nm.textContent = item.name;
      nm.title = item.name;
      var sub = document.createElement('div');
      sub.className = 'fi-sub';
      if (item.error) {
        sub.textContent = item.error;
        sub.style.color = '#c2453f';
      } else if (!item.ready) {
        sub.textContent = '读取中…';
      } else if (item.kind === 'pdf') {
        sub.textContent = item.pageCount + ' 页 · ' + humanSize(item.size);
      } else {
        sub.textContent = humanSize(item.size);
      }
      info.appendChild(nm);
      info.appendChild(sub);

      var del = document.createElement('button');
      del.className = 'fi-del';
      del.title = '移除';
      del.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
      del.addEventListener('click', function (e) {
        e.stopPropagation();
        removeItem(item.id);
      });

      li.appendChild(thumb);
      li.appendChild(info);
      li.appendChild(del);
      li.addEventListener('click', function () {
        state.activeId = item.id;
        renderList();
        renderPreview();
      });

      fileList.appendChild(li);
    });
  }

  function removeItem(id) {
    var idx = state.items.findIndex(function (x) { return x.id === id; });
    if (idx < 0) return;
    var it = state.items[idx];
    if (it.thumbUrl) URL.revokeObjectURL(it.thumbUrl);
    state.items.splice(idx, 1);
    if (state.activeId === id) {
      state.activeId = state.items.length ? state.items[Math.max(0, idx - 1)].id : null;
    }
    renderList();
    renderPreview();
    updateRunState();
  }

  function updateRunState() {
    var has = state.items.length > 0;
    runBtn.disabled = !has;
  }

  /* ============ 预览 ============ */

  var previewToken = 0;

  function getActiveItem() {
    return state.items.find(function (x) { return x.id === state.activeId; }) || state.items[0] || null;
  }

  // 把 PDF 第 1 页画到 ctx 上；同尺寸的渲染结果会缓存，拖参数时只重绘水印层
  async function drawPdfFirstPage(item, ctx, w, h, dpr) {
    if (!pdfjsReady) return false;
    try {
      if (!item.pdfDoc) {
        if (!item.buffer) return false;
        item.pdfDoc = await window.pdfjsLib.getDocument({ data: item.buffer.slice(0) }).promise;
      }
      var cacheKey = Math.round(w) + 'x' + Math.round(h) + '@' + dpr;
      if (item._pageCache && item._pageCache.key === cacheKey) {
        ctx.drawImage(item._pageCache.canvas, 0, 0, w, h);
        return true;
      }
      var page = await item.pdfDoc.getPage(Math.min(item.pageNo || 1, item.pdfDoc.numPages));
      var base = page.getViewport({ scale: 1 });
      var vp = page.getViewport({ scale: (w * dpr) / base.width });
      var tmp = document.createElement('canvas');
      tmp.width = Math.max(1, Math.round(vp.width));
      tmp.height = Math.max(1, Math.round(vp.height));
      var tctx = tmp.getContext('2d');
      tctx.fillStyle = '#ffffff';
      tctx.fillRect(0, 0, tmp.width, tmp.height);
      await page.render({ canvasContext: tctx, viewport: vp }).promise;
      item._pageCache = { key: cacheKey, canvas: tmp };
      ctx.drawImage(tmp, 0, 0, w, h);
      return true;
    } catch (e) {
      if (window.console) console.warn('PDF 预览渲染失败', e);
      return false;
    }
  }

  async function renderPreview() {
    var item = getActiveItem();
    var token = ++previewToken;

    if (!item) {
      previewCanvas.classList.remove('show');
      previewEmpty.classList.remove('hide');
      previewMeta.textContent = '';
      return;
    }

    previewEmpty.classList.add('hide');
    previewCanvas.classList.add('show');

    var stage = previewCanvas.parentElement;
    var availW = Math.max(120, stage.clientWidth - 34);
    var availH = Math.max(120, stage.clientHeight - 34);
    var aspect = item.aspect || 0.707;

    var w = availW, h = w / aspect;
    if (h > availH) { h = availH; w = h * aspect; }

    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    previewCanvas.style.width = Math.round(w) + 'px';
    previewCanvas.style.height = Math.round(h) + 'px';

    var pxW = Math.round(w * dpr), pxH = Math.round(h * dpr);
    if (previewCanvas.width !== pxW || previewCanvas.height !== pxH) {
      previewCanvas.width = pxW;
      previewCanvas.height = pxH;
    }

    var ctx = previewCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    // 1. 真实内容打底
    var drawn = false;
    if (item.kind === 'image' && item.imgEl) {
      ctx.drawImage(item.imgEl, 0, 0, w, h);
      drawn = true;
    } else if (item.kind === 'pdf') {
      drawn = await drawPdfFirstPage(item, ctx, w, h, dpr);
      if (token !== previewToken) return;   // 期间用户已经切到别的文件
    }

    if (!drawn && item.kind === 'pdf') {
      ctx.fillStyle = '#b9bec6';
      ctx.font = '600 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pdfjsReady ? '这一页预览失败，导出不受影响' : 'PDF 内容预览需用「启动.bat」打开', w / 2, 18);
    }

    if (token !== previewToken) return;

    // 2. 叠水印
    paintWatermark(ctx, w, h, state.opts, state.wmImage);

    previewMeta.textContent = item.kind === 'pdf'
      ? (item.pageCount ? '第 1 页 / 共 ' + item.pageCount + ' 页' : '')
      : (item.w ? item.w + '×' + item.h : '');
  }

  /* ============ 生成 ============ */

  function outName(name, ext) {
    var base = name.replace(/\.[^.]+$/, '');
    return base + '_水印.' + ext;
  }

  function timestamp() {
    var d = new Date();
    var p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes());
  }

  async function processPDF(item, opts, wmImg) {
    var doc = await PDFLib.PDFDocument.load(item.buffer.slice(0));
    var pages = doc.getPages();
    var cache = {};

    for (var i = 0; i < pages.length; i++) {
      var page = pages[i];
      var sz = page.getSize();
      var rot = ((page.getRotation().angle % 360) + 360) % 360;
      if (rot !== 90 && rot !== 180 && rot !== 270) rot = 0;
      var key = sz.width.toFixed(1) + 'x' + sz.height.toFixed(1) + '@' + rot;

      var emb = cache[key];
      if (!emb) {
        var canvas = buildLayerCanvas(sz.width, sz.height, rot, opts, wmImg, fitScale(sz.width, sz.height));
        var blob = await canvasToBlob(canvas, 'image/png');
        var buf = await blob.arrayBuffer();
        emb = await doc.embedPng(buf);
        cache[key] = emb;
      }
      page.drawImage(emb, { x: 0, y: 0, width: sz.width, height: sz.height });
    }

    var bytes = await doc.save();
    return new Blob([bytes], { type: 'application/pdf' });
  }

  async function processImage(item, opts, wmImg) {
    var img = item.imgEl || await new Promise(function (resolve, reject) {
      var im = new Image();
      im.onload = function () { resolve(im); };
      im.onerror = reject;
      im.src = item.thumbUrl;
    });

    var canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    var ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    paintWatermark(ctx, canvas.width, canvas.height, opts, wmImg);

    var isJpeg = /jpe?g$/i.test(item.name);
    var mime = isJpeg ? 'image/jpeg' : 'image/png';
    var blob = await canvasToBlob(canvas, mime, 0.93);
    return { blob: blob, ext: isJpeg ? 'jpg' : 'png' };
  }

  function download(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 8000);
  }

  /* ---- 保存到自选文件夹 ---- */

  // 重名时自动加 (1)(2)，不覆盖用户已有文件
  async function uniqueName(handle, name) {
    var dot = name.lastIndexOf('.');
    var base = dot > 0 ? name.slice(0, dot) : name;
    var ext = dot > 0 ? name.slice(dot) : '';
    var candidate = name;
    for (var n = 1; n < 300; n++) {
      try {
        await handle.getFileHandle(candidate);
      } catch (e) {
        return candidate;    // 不存在 → 可以用这个名字
      }
      candidate = base + '(' + (n + 1) + ')' + ext;
    }
    return base + '(' + Date.now() + ')' + ext;
  }

  async function writeToDir(name, blob) {
    var handle = state.dirHandle;
    if (!handle) throw new Error('未选择文件夹');
    var finalName = await uniqueName(handle, name);
    var fh = await handle.getFileHandle(finalName, { create: true });
    var w = await fh.createWritable();
    await w.write(blob);
    await w.close();
    return finalName;
  }

  // 记住上次选的文件夹（IndexedDB 能存句柄，localStorage 不行）
  function idb(fn) {
    return new Promise(function (resolve) {
      var req;
      try { req = indexedDB.open('wm-tool', 1); } catch (e) { resolve(null); return; }
      req.onupgradeneeded = function () {
        try { req.result.createObjectStore('kv'); } catch (e) { /* 已存在 */ }
      };
      req.onsuccess = function () { fn(req.result, resolve); };
      req.onerror = function () { resolve(null); };
    });
  }

  function idbSet(key, val) {
    return idb(function (db, resolve) {
      try {
        var tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(val, key);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { resolve(false); };
      } catch (e) { resolve(false); }
    });
  }

  function idbGet(key) {
    return idb(function (db, resolve) {
      try {
        var tx = db.transaction('kv', 'readonly');
        var r = tx.objectStore('kv').get(key);
        r.onsuccess = function () { resolve(r.result || null); };
        r.onerror = function () { resolve(null); };
      } catch (e) { resolve(null); }
    });
  }

  function updateDirUI() {
    if (!supportsFS) {
      pickDirBtn.disabled = true;
      pickDirBtn.classList.remove('chosen');
      pickDirBtn.title = '';
      dirLabel.textContent = '浏览器下载文件夹';
      resetDirBtn.hidden = true;
      dirTip.hidden = false;
      dirTip.textContent = '直接双击打开时，浏览器不允许网页指定文件夹。用「启动.bat」打开同一个页面，就能自己选保存目录。';
      if (previewHint) previewHint.textContent = '图片按原图 + 水印预览；PDF 的真实内容渲染需要本地服务，用「启动.bat」打开即可看到。';
      return;
    }
    dirTip.hidden = true;
    if (state.dirHandle) {
      dirLabel.textContent = state.dirHandle.name;
      pickDirBtn.classList.add('chosen');
      pickDirBtn.title = '点击更换文件夹';
      resetDirBtn.hidden = false;
    } else {
      dirLabel.textContent = '浏览器下载文件夹';
      pickDirBtn.classList.remove('chosen');
      pickDirBtn.title = '点击选择一个文件夹';
      resetDirBtn.hidden = true;
    }
  }

  async function pickDir() {
    if (!supportsFS) {
      showTip('当前方式下浏览器不允许选文件夹，请用「启动.bat」打开', true);
      return;
    }
    try {
      var handle = await window.showDirectoryPicker({ mode: 'readwrite', id: 'wm-out' });
      var perm = await handle.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        showTip('没有拿到这个文件夹的写入权限', true);
        return;
      }
      state.dirHandle = handle;
      updateDirUI();
      idbSet('dir', handle);
      showTip('后面的结果会直接存进「' + handle.name + '」');
    } catch (e) {
      // 用户点了取消，静默处理
    }
  }

  function setProgress(ratio, text) {
    progress.hidden = false;
    progressFill.style.width = Math.round(ratio * 100) + '%';
    progressText.textContent = text;
  }

  function showTip(msg, warn) {
    resultTip.hidden = false;
    resultTip.textContent = msg;
    resultTip.classList.toggle('warn', !!warn);
  }

  async function run() {
    if (!state.items.length) return;
    var opts = Object.assign({}, state.opts);

    if (opts.type === 'text' && !opts.text.trim()) {
      showTip('水印文字是空的，先填点内容', true);
      return;
    }
    if (opts.type === 'image' && !state.wmImage) {
      showTip('还没选水印图片', true);
      return;
    }

    runBtn.disabled = true;
    resultTip.hidden = true;
    runBtnText.textContent = '处理中…';

    var outputs = [];      // 走浏览器下载的
    var saved = [];        // 直接写进所选文件夹的
    var failed = [];
    var total = state.items.length;
    var folderName = state.dirHandle ? state.dirHandle.name : '';
    var useDir = !!state.dirHandle;

    try {
      for (var i = 0; i < total; i++) {
        var item = state.items[i];
        setProgress(i / total, (useDir ? '正在保存 ' : '正在处理 ') + (i + 1) + '/' + total + '：' + item.name);

        if (item.error) { failed.push(item.name); continue; }

        try {
          var name, blob;
          if (item.kind === 'pdf') {
            if (!item.buffer) throw new Error('文件未就绪');
            blob = await processPDF(item, opts, state.wmImage);
            name = outName(item.name, 'pdf');
          } else {
            var res = await processImage(item, opts, state.wmImage);
            blob = res.blob;
            name = outName(item.name, res.ext);
          }

          if (useDir) {
            try {
              saved.push(await writeToDir(name, blob));
            } catch (e) {
              // 写入失败（比如权限被撤销）→ 这部分改走浏览器下载
              if (window.console) console.warn('写入文件夹失败，改走下载', e);
              useDir = false;
              state.dirHandle = null;
              updateDirUI();
              outputs.push({ name: name, blob: blob });
            }
          } else {
            outputs.push({ name: name, blob: blob });
          }
        } catch (err) {
          failed.push(item.name);
          if (window.console) console.error(item.name, err);
        }
        // 让界面刷一帧，避免长任务看起来卡死
        await new Promise(function (r) { setTimeout(r, 0); });
      }

      setProgress(1, outputs.length ? '打包下载…' : '收尾…');

      var parts = [];
      if (saved.length) parts.push('已存入「' + folderName + '」' + saved.length + ' 个文件');

      if (outputs.length === 1) {
        download(outputs[0].blob, outputs[0].name);
        parts.push('已下载 ' + outputs[0].name);
      } else if (outputs.length > 1) {
        var zip = new JSZip();
        outputs.forEach(function (o) { zip.file(o.name, o.blob); });
        var zipBlob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
        download(zipBlob, '已加水印_' + timestamp() + '.zip');
        parts.push(outputs.length + ' 个已打包下载');
      }

      if (failed.length) {
        parts.push('失败 ' + failed.length + ' 个：' + failed.join('、'));
        showTip(parts.join('；'), true);
      } else if (parts.length) {
        showTip('完成：' + parts.join('；'));
      } else {
        showTip('没有生成成功的文件', true);
      }
    } catch (err) {
      showTip('出错了：' + (err && err.message ? err.message : String(err)), true);
      if (window.console) console.error(err);
    } finally {
      runBtn.disabled = false;
      runBtnText.textContent = '生成并下载';
      progress.hidden = true;
      progressFill.style.width = '0%';
    }
  }

  /* ============ 交互绑定 ============ */

  function syncOptsFromUI() {
    state.opts.text = $('wmText').value;
    state.opts.fontSize = +$('fontSize').value;
    state.opts.color = $('colorInput').value;
    state.opts.opacity = +$('opacity').value / 100;
    state.opts.angle = +$('angle').value;
    state.opts.tile = $('tileToggle').checked;
    state.opts.gap = +$('gap').value;
    state.opts.imgScale = +$('imgScale').value;
  }

  function syncLabels() {
    $('fontSizeVal').textContent = $('fontSize').value;
    $('opacityVal').textContent = $('opacity').value + '%';
    $('angleVal').textContent = $('angle').value + '°';
    $('gapVal').textContent = $('gap').value;
    $('imgScaleVal').textContent = $('imgScale').value + '%';
  }

  function onOptsChange() {
    syncOptsFromUI();
    syncLabels();
    var tile = $('tileToggle').checked;
    $('gapField').hidden = !tile;
    $('posField').hidden = tile;
    renderPreview();
  }

  // 拖放
  dropzone.addEventListener('click', function () { fileInput.click(); });
  dropzone.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
  });
  ['dragenter', 'dragover'].forEach(function (ev) {
    dropzone.addEventListener(ev, function (e) {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    dropzone.addEventListener(ev, function (e) {
      e.preventDefault();
      dropzone.classList.remove('dragover');
    });
  });
  dropzone.addEventListener('drop', function (e) {
    if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files);
  });
  // 整页拖放兜底
  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('drop', function (e) {
    e.preventDefault();
    if (e.target.closest && e.target.closest('.dropzone')) return;
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  });

  fileInput.addEventListener('change', function () {
    addFiles(fileInput.files);
    fileInput.value = '';
  });

  $('clearBtn').addEventListener('click', function () {
    state.items.forEach(function (it) { if (it.thumbUrl) URL.revokeObjectURL(it.thumbUrl); });
    state.items = [];
    state.activeId = null;
    renderList();
    renderPreview();
    updateRunState();
    resultTip.hidden = true;
  });

  // 水印类型
  $('typeSwitch').addEventListener('click', function (e) {
    var btn = e.target.closest('button');
    if (!btn) return;
    Array.prototype.forEach.call(this.children, function (b) { b.classList.remove('active'); });
    btn.classList.add('active');
    state.opts.type = btn.dataset.type;
    $('textOpts').hidden = state.opts.type !== 'text';
    $('imageOpts').hidden = state.opts.type !== 'image';
    renderPreview();
  });

  // 预设文字
  $('presetChips').addEventListener('click', function (e) {
    var btn = e.target.closest('button');
    if (!btn) return;
    $('wmText').value = btn.dataset.text;
    onOptsChange();
  });

  // 水印图片
  wmFile.addEventListener('change', function () {
    var f = wmFile.files && wmFile.files[0];
    if (!f) return;
    var url = URL.createObjectURL(f);
    var img = new Image();
    img.onload = function () {
      state.wmImage = img;
      state.wmImageName = f.name;
      wmFileName.textContent = f.name;
      renderPreview();
    };
    img.onerror = function () {
      wmFileName.textContent = '图片读取失败，换一张试试';
    };
    img.src = url;
  });

  // 滑块与开关
  ['fontSize', 'opacity', 'angle', 'gap', 'imgScale'].forEach(function (id) {
    $(id).addEventListener('input', onOptsChange);
  });
  $('colorInput').addEventListener('input', onOptsChange);
  $('wmText').addEventListener('input', onOptsChange);
  $('tileToggle').addEventListener('change', onOptsChange);

  // 九宫格位置
  $('positionGrid').addEventListener('click', function (e) {
    var btn = e.target.closest('button');
    if (!btn) return;
    Array.prototype.forEach.call(this.children, function (b) { b.classList.remove('active'); });
    btn.classList.add('active');
    state.opts.position = btn.dataset.pos;
    renderPreview();
  });

  runBtn.addEventListener('click', run);

  // 保存位置
  pickDirBtn.addEventListener('click', pickDir);
  resetDirBtn.addEventListener('click', function () {
    state.dirHandle = null;
    idbSet('dir', null);
    updateDirUI();
    showTip('已改回浏览器默认下载文件夹');
  });

  window.addEventListener('resize', function () {
    clearTimeout(window.__rt);
    window.__rt = setTimeout(renderPreview, 120);
  });

  // 初始化
  updateDirUI();
  if (supportsFS) {
    idbGet('dir').then(function (h) {
      if (!h || !h.queryPermission) return;
      h.queryPermission({ mode: 'readwrite' }).then(function (p) {
        if (p === 'granted') {
          state.dirHandle = h;
          updateDirUI();
        }
      }).catch(function () { /* 忽略 */ });
    }).catch(function () { /* 忽略 */ });
  }
  onOptsChange();
  updateRunState();
  renderPreview();
})();
