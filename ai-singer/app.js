/* ============================================================
   app.js —— AI 音乐 · 纯音实验室
   模块：旋律提取(音高序列) / 配乐音效库(内置+自定义) /
         纯音乐合成(Web Audio 离线渲染，基于学到的旋律变奏) /
         作品评价(星级+评论) / 可拖拽卡通角色
   所有数据保存在浏览器 localStorage，不上传任何服务器。
   ============================================================ */
(function () {
  "use strict";

  /* ---------------- 基础 ---------------- */
  var VKEY = "aiSingerVoices_v1";       // 兼容旧键名，内部存的是"旋律"
  var WKEY = "aiSingerWorks_v1";
  var EKEY = "aiSingerCustomFx_v1";     // 自定义音效
  var ONKEY = "aiSingerFxOn_v1";        // 音效勾选状态
  var MSELKEY = "aiSingerMelodySel_v1"; // 旋律参与创作的勾选状态（id -> bool）
  var MAXFX = 8;                        // 旋律库不再设上限（无限制提取）

  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  function load(k, d) {
    try { var r = localStorage.getItem(k); return r ? JSON.parse(r) : d; } catch (e) { return d; }
  }
  function save(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); }
    catch (e) { toast("本地保存失败：" + e.message, "err"); }
  }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function finite(v, fallback) { return typeof v === "number" && isFinite(v) ? v : fallback; }
  function median(arr) {
    if (!arr.length) return 0;
    var a = arr.slice().sort(function (x, y) { return x - y; });
    return a[Math.floor(a.length / 2)];
  }
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  var toastTimer = null;
  function toast(msg, type) {
    var el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.className = "show" + (type ? " " + type : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = ""; }, 2800);
  }

  // 旋律清洗：音高序列有效即可用，其余字段兜底
  function sanitizeMelody(m) {
    if (!m) return null;
    var notes = Array.isArray(m.notes) ? m.notes.filter(function (n) {
      return n && isFinite(n.m) && n.m >= 36 && n.m <= 96 && isFinite(n.d) && n.d > 0;
    }).slice(0, 200) : [];
    if (notes.length < 2) return null;
    return {
      notes: notes.map(function (n) {
        return { m: Math.round(n.m), d: clamp(finite(n.d, 0.5), 0.08, 3) };
      }),
      pitch: clamp(finite(m.pitch, 220), 30, 3000),
      pitchStd: clamp(finite(m.pitchStd, 12), 0, 500),
      bright: clamp(finite(m.bright, 0.3), 0, 1),
      dyn: clamp(finite(m.dyn, 0.3), 0, 1),
      seconds: finite(m.seconds, 0),
      source: m.source || "song"
    };
  }

  // 旧版本存的是纯音色特征（无 notes）：加载时按平均音高造一段占位旋律，兼容旧数据
  var rawVoices = load(VKEY, []);
  var droppedVoices = 0;
  var voices = (Array.isArray(rawVoices) ? rawVoices : []).map(function (v) {
    if (!v) { droppedVoices++; return null; }
    if (!Array.isArray(v.notes)) {
      var base = clamp(Math.round(69 + 12 * Math.log2(finite(v.pitch, 220) / 440)), 55, 72);
      v.notes = [
        { m: base, d: 0.6 }, { m: base + 2, d: 0.6 }, { m: base + 4, d: 0.6 },
        { m: base + 2, d: 0.6 }, { m: base, d: 1.0 }, { m: base - 3, d: 0.8 }
      ];
      v.legacy = true;
    }
    var f = sanitizeMelody(v);
    if (!f) { droppedVoices++; return null; }
    v.notes = f.notes; v.pitch = f.pitch; v.pitchStd = f.pitchStd;
    v.bright = f.bright; v.dyn = f.dyn; v.seconds = f.seconds; v.source = f.source;
    return v;
  }).filter(Boolean);
  // 旧数据可能没有 id，补齐以便按 id 记录勾选状态
  voices.forEach(function (v) { if (!v.id) v.id = uid(); });
  var rawWorks = load(WKEY, []);
  var works = Array.isArray(rawWorks) ? rawWorks : [];
  if (Array.isArray(rawVoices) && voices.length !== rawVoices.length) save(VKEY, voices);

  // 旋律参与创作的勾选状态：默认全部参与；删除的旋律清掉记录
  var mSel = (function () {
    var o = load(MSELKEY, {});
    var d = {};
    if (!o || typeof o !== "object") o = {};
    voices.forEach(function (v) { d[v.id] = (typeof o[v.id] === "boolean") ? o[v.id] : true; });
    return d;
  })();
  function persistSel() { save(MSELKEY, mSel); }
  function selectedVoices() {
    return voices.filter(function (v) { return mSel[v.id] !== false; });
  }

  /* ---------------- 音效库 ---------------- */
  // 内置音效：全部参数化合成（type 决定合成方式），on 默认开启
  var BUILTIN_FX = [
    { id: "kick",   name: "底鼓",     icon: "🥁", type: "kick",   desc: "每小节 1/3 拍的低频冲击" },
    { id: "snare",  name: "军鼓",     icon: "🥁", type: "snare",  desc: "2/4 拍的清脆军鼓" },
    { id: "hat",    name: "踩镲",     icon: "✨", type: "hat",    desc: "每八分音符的高频点缀" },
    { id: "bass",   name: "贝斯",     icon: "🎸", type: "bass",   desc: "每拍根音低八度铺底" },
    { id: "arp",    name: "分解和弦", icon: "🎹", type: "arp",    desc: "八分音符琶音流动" },
    { id: "bell",   name: "铃音",     icon: "🔔", type: "bell",   desc: "每两拍一次的空灵铃音" },
    { id: "sweep",  name: "扫频",     icon: "🌊", type: "sweep",  desc: "每小节一次的上行扫频" },
    { id: "rain",   name: "雨声",     icon: "🌧️", type: "rain",   desc: "柔和的高频噪声底噪" }
  ];
  var customFx = (function () {
    var a = load(EKEY, []);
    return Array.isArray(a) ? a.filter(function (f) {
      return f && isFinite(f.pitch) && isFinite(f.bright);
    }).slice(0, MAXFX) : [];
  })();
  var fxOn = (function () {
    var o = load(ONKEY, null);
    var d = {};
    BUILTIN_FX.forEach(function (f) { d[f.id] = f.id !== "bell" && f.id !== "sweep" && f.id !== "rain"; });
    customFx.forEach(function (f) { d[f.id] = true; });
    if (o && typeof o === "object") {
      Object.keys(d).forEach(function (k) { if (typeof o[k] === "boolean") d[k] = o[k]; });
    }
    return d;
  })();

  function allFx() { return BUILTIN_FX.concat(customFx); }
  function fxById(id) {
    var list = allFx();
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  /* ---------------- 音频上下文 ---------------- */
  var AC = window.AudioContext || window.webkitAudioContext;
  var shared = null;
  function ctx() {
    if (!shared) shared = new AC();
    if (shared.state === "suspended") shared.resume().catch(function () {});
    return shared;
  }

  /* ---------------- 手机兼容：文件读取 & 解码 ---------------- */
  function readAB(blob) {
    return new Promise(function (resolve, reject) {
      try {
        if (typeof blob.arrayBuffer === "function") blob.arrayBuffer().then(resolve, reject);
        else {
          var fr = new FileReader();
          fr.onload = function () { resolve(fr.result); };
          fr.onerror = function () { reject(new Error("读取文件失败")); };
          fr.readAsArrayBuffer(blob);
        }
      } catch (e) { reject(e); }
    });
  }
  function decodeAB(ab) {
    return new Promise(function (resolve, reject) {
      var c;
      try { c = ctx(); } catch (e) { reject(e); return; }
      function run() {
        var done = false;
        var ok = function (b) { if (!done) { done = true; resolve(b); } };
        var bad = function (e) { if (!done) { done = true; reject(e || new Error("解码失败")); } };
        try {
          var p = c.decodeAudioData(ab, ok, bad);
          if (p && typeof p.then === "function") p.then(ok, bad);
        } catch (e) { bad(e); }
      }
      if (c.state === "suspended" && c.resume) {
        try { c.resume().then(run, run); } catch (e) { run(); }
      } else run();
    });
  }
  function decodeErrMsg(e) {
    var m = (e && e.message) || String(e || "未知错误");
    if (/decod|format|support|encoding|source buffer|编码|格式/i.test(m)) {
      return "手机浏览器解不了这个格式，请换 mp3 或 wav 再试";
    }
    return m;
  }

  /* ============================================================
     一、旋律提取
     逐帧自相关基频 → 量化为音符 → 合并成旋律轮廓
     同时保留明亮度 / 动态等特征用于配器
     ============================================================ */
  function hzToMidi(hz) { return 69 + 12 * Math.log2(hz / 440); }
  function midiName(m) {
    var names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
    var n = Math.round(m);
    return names[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);
  }

  function extractMelody(buf) {
    var sr = buf.sampleRate, n = buf.length, chN = buf.numberOfChannels;
    var dec = Math.max(1, Math.round(sr / 16000));
    var sr2 = sr / dec;
    var m = Math.min(Math.floor(n / dec), Math.floor(sr2 * 40));
    var need = Math.min(n, m * dec);
    var chans = [];
    for (var c = 0; c < chN; c++) chans.push(buf.getChannelData(c));
    var x = new Float32Array(m);
    for (var i = 0; i < m; i++) {
      var s = 0;
      for (var ci = 0; ci < chN; ci++) {
        var d = chans[ci];
        for (var j = 0; j < dec; j++) {
          var idx = i * dec + j;
          if (idx < need) s += d[idx] / chN;
        }
      }
      x[i] = isFinite(s) ? s / dec : 0;
    }
    var N = 1024, H = 256;
    var rmss = [], zcrs = [];
    for (var f = 0; f + N < m; f += H) {
      var e = 0, zc = 0;
      for (var i = 0; i < N; i++) {
        var v = x[f + i];
        e += v * v;
        if (i > 0 && ((x[f + i - 1] < 0) !== (v < 0))) zc++;
      }
      rmss.push(Math.sqrt(e / N));
      zcrs.push(zc / (N / 2));
    }
    if (rmss.length < 4) return null;
    var maxRms = 0;
    for (var i = 0; i < rmss.length; i++) if (rmss[i] > maxRms) maxRms = rmss[i];
    if (maxRms < 0.004) return null;
    var th = Math.max(0.004, maxRms * 0.1);

    // 逐帧基频（自相关），有声帧才检测
    var lo = Math.floor(sr2 / 700), hi = Math.floor(sr2 / 65);
    var rawPitch = [];
    for (var f = 0; f + N < m; f += H) {
      if (rmss[f] < th) { rawPitch.push(0); continue; }
      var e0 = 0;
      for (var i = 0; i < N; i++) e0 += x[f + i] * x[f + i];
      var best = 0, bestLag = 0;
      for (var lag = lo; lag <= hi && lag < N - lo; lag++) {
        var s2 = 0;
        for (var i = 0; i < N - lag; i++) s2 += x[f + i] * x[f + i + lag];
        var norm = s2 / e0;
        if (norm > 0.3 && norm > best) { best = norm; bestLag = lag; }
      }
      rawPitch.push(bestLag > 0 && best > 0.3 ? sr2 / bestLag : 0);
    }

    // 量化为音符：连续相同 MIDI 合并成一个音符，忽略过短与离群
    var frameSec = H / sr2;
    var notes = [], curM = 0, curLen = 0;
    function flush() {
      if (curM && curLen >= 0.09) {
        notes.push({ m: curM, d: Math.round(curLen * 100) / 100 });
      }
      curM = 0; curLen = 0;
    }
    for (var i = 0; i < rawPitch.length; i++) {
      var hz = rawPitch[i];
      var midi = hz > 30 && hz < 3000 ? Math.round(hzToMidi(hz)) : 0;
      if (midi >= 36 && midi <= 96) {
        if (midi === curM) curLen += frameSec;
        else { flush(); curM = midi; curLen = frameSec; }
      } else flush();
    }
    flush();
    // 去掉孤立跳变：与前后都差 >7 半音的音符视为误检，合并到前一个
    var clean = [];
    for (var i = 0; i < notes.length; i++) {
      if (i > 0 && i < notes.length - 1 &&
          Math.abs(notes[i].m - notes[i - 1].m) > 7 &&
          Math.abs(notes[i].m - notes[i + 1].m) > 7) continue;
      clean.push(notes[i]);
    }
    if (clean.length < 3) return null;
    // 最多取前 48 个音符，避免 localStorage 过大
    clean = clean.slice(0, 48);

    var voicedZcr = [], voicedRms = [];
    for (var i = 0; i < rmss.length; i++) {
      if (rmss[i] >= th) { voicedZcr.push(zcrs[i]); voicedRms.push(rmss[i]); }
    }
    if (!voicedRms.length) return null;
    var z = median(voicedZcr);
    var bright = clamp((z - 0.01) / 0.12, 0.05, 1);
    var meanR = voicedRms.reduce(function (a, b) { return a + b; }, 0) / voicedRms.length;
    var dyn = meanR > 1e-9
      ? clamp(Math.sqrt(voicedRms.reduce(function (a, b) { return a + (b - meanR) * (b - meanR); }, 0) / voicedRms.length) / meanR / 0.7, 0.05, 1)
      : 0.15;
    var validP = clean.map(function (x) { return 440 * Math.pow(2, (x.m - 69) / 12); });
    var pitch = median(validP);
    var pitchStd = median(validP.map(function (p) { return Math.abs(p - pitch); }));
    return sanitizeMelody({
      notes: clean, pitch: pitch, pitchStd: pitchStd, bright: bright, dyn: dyn,
      seconds: Math.round(buf.duration), source: "song"
    });
  }

  // 旋律可视化：SVG 折线（音高随音符序变化）
  function melodySvg(notes) {
    if (!notes || notes.length < 2) return "";
    var w = 180, h = 46, pad = 4;
    var ms = notes.map(function (n) { return n.m; });
    var min = Math.min.apply(null, ms), max = Math.max.apply(null, ms);
    var span = Math.max(1, max - min);
    var pts = notes.map(function (n, i) {
      var x = pad + (w - 2 * pad) * i / (notes.length - 1);
      var y = h - pad - (h - 2 * pad) * (n.m - min) / span;
      return x.toFixed(1) + "," + y.toFixed(1);
    }).join(" ");
    return '<svg viewBox="0 0 ' + w + ' ' + h + '" width="100%" height="46" preserveAspectRatio="none">' +
      '<polyline points="' + pts + '" fill="none" stroke="#7c5cff" stroke-width="2.5" ' +
      'stroke-linejoin="round" stroke-linecap="round" opacity=".9"/></svg>';
  }
  function fingerBars(m) {
    function row(label, pct) {
      return '<div class="brow"><em>' + label + '</em><span class="t"><i style="width:' +
        Math.round(pct * 100) + '%"></i></span></div>';
    }
    return row("音高", clamp((m.pitch - 60) / 320, 0.05, 1)) +
      row("起伏", clamp(m.pitchStd / 200, 0.05, 1)) +
      row("明亮", m.bright) +
      row("动态", m.dyn);
  }

  /* ---------------- 旋律库 UI ---------------- */
  function renderVoices() {
    var grid = $("#voiceGrid");
    var picked = selectedVoices().length;
    $("#voiceCount").textContent = voices.length + " 段 · 已选 " + picked;
    if (!voices.length) {
      grid.innerHTML = '<div class="vempty">旋律库还是空的 —— 导入一段有旋律的音频，我来学习它的走向（提取数量无上限）</div>';
    } else {
      grid.innerHTML = voices.map(function (v, i) {
        var on = mSel[v.id] !== false;
        return '<div class="vcard' + (on ? " picked" : "") + '" data-vid="' + esc(v.id) + '">' +
          '<button class="vdel" data-del="' + esc(v.id) + '" title="删除这段旋律">✕</button>' +
          '<h4>' + esc(v.name) + '</h4>' +
          '<div class="vmeta">' + (v.legacy ? "♻️ 旧版兼容" : "🎵 旋律片段") + ' · ' +
            esc(midiName(v.notes[0].m)) + ' · ' + v.notes.length + ' 音 · ' + v.seconds + 's</div>' +
          '<div class="mcurve">' + melodySvg(v.notes) + '</div>' +
          '<div class="bars">' + fingerBars(v) + '</div>' +
          '<button class="vpick' + (on ? " on" : "") + '" data-pick="' + esc(v.id) +
          '" type="button">' + (on ? "✓ 参与创作" : "＋ 不参与") + '</button>' +
          '</div>';
      }).join("");
    }
    renderLevel();
    renderPickedInfo();
  }

  function renderPickedInfo() {
    var el = $("#pickedInfo");
    if (!el) return;
    var list = selectedVoices();
    if (!list.length) {
      el.innerHTML = '<b style="color:var(--err)">尚未勾选旋律</b> —— 去 ① 旋律库点「✓ 参与创作」勾选至少一段';
      return;
    }
    el.innerHTML = '<b>已勾选 ' + list.length + ' 段</b>参与融合：' +
      list.map(function (v) { return esc(v.name); }).join("、") + '（在 ① 里可增减）';
  }

  var UNLOCKS = [
    [1, "旋律轮廓学习：单声部变奏"],
    [2, "高八度轻音和声层"],
    [3, "三度和声 · 音乐更有厚度"],
    [4, "颤音与音色细节增强"],
    [5, "低八度铺底 · 空间感提升"],
    [6, "满级：多段旋律融合，全部和声层次解锁"]
  ];
  function renderLevel() {
    var n = voices.length;
    var names = ["尚未学习", "初学乍练", "渐入佳境", "声入人心", "气息沉稳", "融会贯通", "炉火纯青"];
    var capped = Math.min(n, 6);
    $("#levelName").textContent = n ? (names[capped] + (n > 6 ? "+" : "")) : "尚未学习";
    $("#levelBar").style.width = Math.round(capped / 6 * 100) + "%";
    $("#unlockList").innerHTML = UNLOCKS.map(function (u) {
      return '<li class="' + (n >= u[0] ? "on" : "") + '">' + esc(u[1]) + "</li>";
    }).join("");
  }

  function addMelody(name, buf) {
    var m = extractMelody(buf);
    if (!m) { toast("没能提取出旋律，换一段音高清晰、3 秒以上的纯音乐试试", "err"); return; }
    m.id = uid(); m.name = name; m.date = new Date().toLocaleDateString("zh-CN");
    voices.push(m);
    mSel[m.id] = true;
    save(VKEY, voices); persistSel();
    renderVoices();
    toast("旋律「" + name + "」已学会（" + m.notes.length + " 个音），已默认参与创作", "ok");
  }

  async function importFiles(files) {
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      try {
        var ab = await readAB(f);
        var buf = await decodeAB(ab);
        addMelody(f.name.replace(/\.[^.]+$/, "").slice(0, 20), buf);
      } catch (e) {
        toast("「" + f.name + "」导入失败：" + decodeErrMsg(e), "err");
      }
    }
  }

  /* ---------------- 配乐音效库 UI ---------------- */
  function renderFx() {
    var grid = $("#fxGrid");
    if (!grid) return;
    $("#fxCount").textContent = allFx().length + " 个";
    grid.innerHTML = allFx().map(function (f, i) {
      var on = !!fxOn[f.id];
      var del = f.custom
        ? '<button class="fxdel" data-fxdel="' + esc(f.id) + '" title="删除这个音效">✕</button>' : "";
      return '<div class="fxcard' + (on ? " on" : "") + '" data-fx="' + esc(f.id) + '">' + del +
        '<div class="fxicon">' + f.icon + '</div>' +
        '<div class="fxbody"><b>' + esc(f.name) + '</b><span>' + esc(f.desc || "自定义音效") + '</span></div>' +
        '<button class="fxswitch' + (on ? " on" : "") + '" data-fxid="' + esc(f.id) +
        '" type="button" aria-label="切换音效">' + (on ? "✓ 呈现" : "＋ 添加") + '</button>' +
        '</div>';
    }).join("");
  }

  async function importFx(files) {
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      if (customFx.length >= MAXFX) { toast("自定义音效已达 " + MAXFX + " 个上限", "err"); break; }
      try {
        var ab = await readAB(f);
        var buf = await decodeAB(ab);
        var fp = extractMelody(buf);
        if (!fp) { toast("「" + f.name + "」提取不到有效特征", "err"); continue; }
        var fx = {
          id: "c" + uid(), name: f.name.replace(/\.[^.]+$/, "").slice(0, 14),
          icon: "🎵", type: "custom", custom: true,
          desc: "自定义 · " + midiName(fp.notes[0].m),
          pitch: fp.pitch, bright: fp.bright, dyn: fp.dyn,
          notes: fp.notes.slice(0, 12)
        };
        customFx.push(fx);
        fxOn[fx.id] = true;
        save(EKEY, customFx); save(ONKEY, fxOn);
        renderFx();
        toast("音效「" + fx.name + "」已加入配乐库", "ok");
      } catch (e) {
        toast("「" + f.name + "」导入失败：" + decodeErrMsg(e), "err");
      }
    }
  }

  /* ============================================================
     二、纯音乐合成（基于学到的旋律变奏 + 选中的配乐音效）
     ============================================================ */
  var SCALE = [0, 2, 4, 7, 9];
  var STYLES = {
    ambient:  { name: "背景氛围", bpm: 68,  note: 1.15, wet: 0.38, bass: 0.08, arp: 0.045 },
    cheerful: { name: "轻快伴乐", bpm: 92,  note: 0.52, wet: 0.22, bass: 0.13, arp: 0.036 },
    groove:   { name: "律动伴乐", bpm: 104, note: 0.44, wet: 0.16, bass: 0.18, arp: 0.03 }
  };
  function styleOf(s) { return STYLES[s] || STYLES.cheerful; }
  function styleName(s) { return styleOf(s).name; }
  function midiF(m) { return 440 * Math.pow(2, (m - 69) / 12); }

  // 把学到的旋律映射成 0-7 的音阶索引（相对音高轮廓），生成时在此基础上变奏
  function learnedContour(notes) {
    var base = notes[0].m;
    return notes.map(function (n) {
      var iv = n.m - base;
      var oct = Math.floor(iv / 12);
      var pc = ((iv % 12) + 12) % 12;
      // 映射到五声音阶索引
      var best = 0, bestD = 99;
      for (var k = 0; k < SCALE.length; k++) {
        var d = Math.abs(pc - SCALE[k]);
        if (d < bestD) { bestD = d; best = k; }
      }
      return { step: best + oct * 5, d: n.d };
    });
  }

  // mlist：勾选参与创作的一段或多段旋律。按乐段轮流取各旋律的轮廓，
  // 共享一个调性中心，实现"多段旋律融合"而不是只学一段。
  function makeMelody(style, durTarget, mlist, rand) {
    var cfg = styleOf(style);
    var contours = mlist.map(function (m) { return learnedContour(m.notes); });
    var centers = mlist.map(function (m) {
      return clamp(Math.round(69 + 12 * Math.log2(m.pitch / 440)), 55, 74);
    });
    var NM = mlist.length;
    // 共享调性中心取中位数，避免多段旋律音区差异过大导致拼接突兀
    var center = Math.round(median(centers));
    var events = [], t = 0.15, si = 0, seg = 0, pos = 0;

    while (t < durTarget - 0.3) {
      // 每走完一段轮廓就切到下一段旋律，循环往复形成融合
      var mi = seg % NM;
      var contour = contours[mi];
      var c = contour[pos];
      var step = c.step;
      // 每次循环移调，让学到的轮廓在不同调上重现
      step += (seg % 3 === 1 ? 2 : seg % 3 === 2 ? -1 : 0);
      // 小幅变奏：偶尔上下一个音级
      if (rand() < 0.22) step += rand() < 0.5 ? 1 : -1;
      step = clamp(step, -4, 8);
      var oct = Math.floor(step / 5);
      var midi = center + oct * 12 + SCALE[((step % 5) + 5) % 5];

      // 节奏骨架来自学到的音符时值，按风格缩放
      var dur = clamp(c.d * (cfg.note / 0.52) * (0.85 + rand() * 0.3), 0.16, 1.6);
      if (pos === contour.length - 1) dur *= 1.2; // 乐句尾音稍长
      events.push({ t: t, midi: midi, dur: dur });
      t += dur * (cfg.note > 0.8 ? 0.9 : 1);
      pos++;
      if (pos >= contour.length) { pos = 0; seg++; }
      si++;
      if (si > 1200) break; // 防呆（3 分钟上限留足余量）
    }
    events = events.filter(function (ev) { return ev.t + ev.dur < durTarget; });
    if (!events.length) events.push({ t: 0.15, midi: center, dur: Math.min(durTarget - 0.4, 1) });
    return { events: events, total: Math.min(t + 0.3, durTarget) };
  }

  function impulse(oc, sec, decay) {
    var sr = oc.sampleRate, len = Math.floor(sr * sec);
    var b = oc.createBuffer(2, len, sr);
    for (var c = 0; c < 2; c++) {
      var d = b.getChannelData(c);
      for (var i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return b;
  }
  function noiseBuf(oc, sec) {
    var sr = oc.sampleRate, len = Math.max(1, Math.floor(sr * sec));
    var b = oc.createBuffer(1, len, sr);
    var d = b.getChannelData(0);
    for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return b;
  }
  function voiceWave(oc, k, rand) {
    var n = 26;
    var real = new Float32Array(n), imag = new Float32Array(n);
    for (var i = 1; i < n; i++) {
      var a = 1 / Math.pow(i, k);
      real[i] = a * (0.85 + 0.3 * rand());
      imag[i] = a * 0.6 * (0.75 + 0.5 * rand());
    }
    return oc.createPeriodicWave(real, imag);
  }
  function setParam(param, value, label) {
    if (typeof value !== "number" || !isFinite(value)) {
      throw new Error("音频参数异常（" + label + "），请重新提取旋律");
    }
    param.value = value;
  }

  async function renderSong(mListRaw, style, durTarget, seed, lvl, onStep, fxIds) {
    if (!AC) throw new Error("浏览器不支持 Web Audio");
    // 兼容旧作品：传入单个旋律对象时按单元素列表处理
    var mList = (Array.isArray(mListRaw) ? mListRaw : [mListRaw])
      .map(sanitizeMelody).filter(Boolean);
    if (!mList.length) throw new Error("旋律特征异常，请删除后重新导入音频");
    var cfg = styleOf(style);
    durTarget = clamp(finite(durTarget, 30), 5, 180);
    lvl = clamp(Math.floor(finite(lvl, 1)), 1, 6);
    seed = finite(seed, 1) >>> 0;

    // 融合多段旋律的音色/动态特征：取平均，音高取中位数
    var bright = mList.reduce(function (a, m) { return a + m.bright; }, 0) / mList.length;
    var dyn = mList.reduce(function (a, m) { return a + m.dyn; }, 0) / mList.length;
    var pitch = median(mList.map(function (m) { return m.pitch; }));

    var rand = mulberry32(seed);
    var mel = makeMelody(style, durTarget, mList, rand);
    if (!mel || !mel.events.length) throw new Error("无法生成旋律，请换一段旋律再试");

    if (onStep) onStep("正在融合 " + mList.length + " 段旋律，编排 " + mel.events.length + " 个音符…");
    var sr = 44100;
    var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    var oc = new OAC(2, Math.ceil(sr * (mel.total + 1.3)), sr);

    var master = oc.createGain(); setParam(master.gain, 0.85, "总音量");
    var comp = oc.createDynamicsCompressor();
    setParam(comp.threshold, -18, "压缩阈值"); setParam(comp.ratio, 4, "压缩比");
    master.connect(comp); comp.connect(oc.destination);
    var conv = oc.createConvolver();
    conv.buffer = impulse(oc, 1.7, 2.6);
    var wet = oc.createGain(); setParam(wet.gain, cfg.wet, "混响量");
    comp.connect(conv); conv.connect(wet); wet.connect(oc.destination);

    // 主旋律：器乐音源 + 低通滤波（音色取融合后的平均特征）
    var k = 1.3 + 2.1 * (1 - bright);
    var wave = voiceWave(oc, k, rand);
    var cutoff = 900 + 4200 * bright;
    mel.events.forEach(function (ev) {
      var t0 = ev.t, dur = ev.dur;
      var f0 = midiF(ev.midi);
      var parts = [{ m: ev.midi, g: 0.34, det: 0 }];
      if (lvl >= 2) parts.push({ m: ev.midi + 12, g: 0.1, det: 7 });
      if (lvl >= 3) parts.push({ m: ev.midi + (rand() < 0.5 ? 4 : 3), g: 0.09, det: -5 });
      if (lvl >= 4) parts.push({ m: ev.midi, g: 0.08, det: 10 });
      if (lvl >= 5) parts.push({ m: ev.midi - 12, g: 0.07, det: 0 });
      parts.forEach(function (p) {
        var osc = oc.createOscillator();
        osc.setPeriodicWave(wave);
        setParam(osc.frequency, midiF(p.m), "音高");
        setParam(osc.detune, p.det, "音分偏移");
        var vib = oc.createOscillator();
        setParam(vib.frequency, 4.5 + dyn * 1.5, "颤音频率");
        var vibG = oc.createGain();
        setParam(vibG.gain, f0 * (0.004 + 0.012 * dyn) * (lvl >= 4 ? 1.4 : 1), "颤音深度");
        vib.connect(vibG); vibG.connect(osc.frequency);
        var lp = oc.createBiquadFilter();
        lp.type = "lowpass"; setParam(lp.frequency, cutoff, "音色明暗"); setParam(lp.Q, 0.7, "滤波Q值");
        var env = oc.createGain();
        osc.connect(lp); lp.connect(env); env.connect(master);
        var a = 0.02 + 0.04 * (1 - dyn), r = Math.min(0.3, dur * 0.45);
        env.gain.setValueAtTime(0.0001, t0);
        env.gain.linearRampToValueAtTime(p.g, t0 + a);
        env.gain.setValueAtTime(p.g * 0.9, t0 + dur * 0.72);
        env.gain.linearRampToValueAtTime(0.0001, t0 + dur + r);
        osc.start(t0); osc.stop(t0 + dur + r + 0.05);
        vib.start(t0); vib.stop(t0 + dur + r + 0.05);
      });
    });

    // ---------- 配乐音效库 ----------
    var bus = oc.createGain(); setParam(bus.gain, 0.72, "伴奏音量"); bus.connect(master);
    var beat = 60 / cfg.bpm, barBeat = beat * 4;
    var total = mel.total + 1;
    var perc = noiseBuf(oc, 0.12);
    var on = {};
    (fxIds || []).forEach(function (id) { on[id] = true; });

    function kick(t) {
      var o = oc.createOscillator(), g = oc.createGain();
      o.type = "sine"; setParam(o.frequency, 150, "底鼓频率");
      o.frequency.exponentialRampToValueAtTime(45, t + 0.13);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.42, t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
      o.connect(g); g.connect(bus); o.start(t); o.stop(t + 0.26);
    }
    function snare(t) {
      var s = oc.createBufferSource(), bp = oc.createBiquadFilter(), g = oc.createGain();
      s.buffer = perc; bp.type = "bandpass";
      setParam(bp.frequency, 1900, "军鼓频率"); setParam(bp.Q, 0.8, "军鼓Q");
      g.gain.setValueAtTime(0.16, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
      s.connect(bp); bp.connect(g); g.connect(bus); s.start(t);
    }
    function hat(t) {
      var s = oc.createBufferSource(), hp = oc.createBiquadFilter(), g = oc.createGain();
      s.buffer = perc; hp.type = "highpass"; setParam(hp.frequency, 7500, "踩镲频率");
      g.gain.setValueAtTime(0.05, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
      s.connect(hp); hp.connect(g); g.connect(bus); s.start(t);
    }
    function bell(t, midi) {
      var o = oc.createOscillator(), g = oc.createGain();
      o.type = "sine"; setParam(o.frequency, midiF(midi + 24), "铃音音高");
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.1, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
      o.connect(g); g.connect(bus); o.start(t); o.stop(t + 0.95);
    }
    function sweep(t) {
      var o = oc.createOscillator(), g = oc.createGain(), bp = oc.createBiquadFilter();
      o.type = "sawtooth"; setParam(o.frequency, 220, "扫频起点");
      o.frequency.exponentialRampToValueAtTime(1760, t + 0.7);
      bp.type = "bandpass"; setParam(bp.frequency, 900, "扫频滤波"); setParam(bp.Q, 3, "扫频Q");
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.05, t + 0.1);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.75);
      o.connect(bp); bp.connect(g); g.connect(bus); o.start(t); o.stop(t + 0.8);
    }
    function rain() {
      var s = oc.createBufferSource(), lp = oc.createBiquadFilter(), g = oc.createGain();
      var len = Math.ceil(sr * total);
      var rb = oc.createBuffer(1, len, sr), rd = rb.getChannelData(0);
      for (var i = 0; i < len; i++) rd[i] = (Math.random() * 2 - 1) * 0.5;
      s.buffer = rb; s.loop = false;
      lp.type = "highpass"; setParam(lp.frequency, 4000, "雨声滤波");
      g.gain.setValueAtTime(0.0001, 0);
      g.gain.linearRampToValueAtTime(0.03, 1);
      g.gain.setValueAtTime(0.03, Math.max(1, total - 1));
      g.gain.linearRampToValueAtTime(0.0001, total);
      s.connect(lp); lp.connect(g); g.connect(bus); s.start(0); s.stop(total);
    }

    var tonic = clamp(Math.round(mel.events[0].midi) - 24, 36, 52);
    var prog = [0, -3, 5, 7];
    var chordTones = [[0, 4, 7], [-3, 0, 4], [5, 9, 12], [7, 11, 14]];
    for (var barI = 0, ct = 0; ct < total; ct += barBeat, barI++) {
      var root = tonic + prog[barI % 4];
      var tones = chordTones[barI % 4];

      // 贝斯（可勾选）
      if (on.bass) {
        for (var b = 0; b < 4; b++) {
          var bt = ct + b * beat;
          if (bt >= total) break;
          var bo = oc.createOscillator(), bg = oc.createGain();
          bo.type = "triangle"; setParam(bo.frequency, midiF(root - 12), "贝斯音高");
          bg.gain.setValueAtTime(0.0001, bt);
          bg.gain.linearRampToValueAtTime(cfg.bass, bt + 0.02);
          bg.gain.exponentialRampToValueAtTime(0.0001, Math.min(bt + beat * 0.9, total));
          bo.connect(bg); bg.connect(bus);
          bo.start(bt); bo.stop(Math.min(bt + beat, total) + 0.02);
        }
      }

      // 琶音（可勾选）
      if (on.arp) {
        for (var e = 0; e < 8; e++) {
          var et = ct + e * beat / 2;
          if (et >= total) break;
          var co = oc.createOscillator(), cg = oc.createGain();
          co.type = "sine";
          setParam(co.frequency, midiF(root + tones[e % tones.length] + (e >= 4 ? 12 : 0)), "琶音音高");
          cg.gain.setValueAtTime(0.0001, et);
          cg.gain.linearRampToValueAtTime(cfg.arp, et + 0.01);
          cg.gain.exponentialRampToValueAtTime(0.0001, Math.min(et + beat * 0.5, total));
          co.connect(cg); cg.connect(bus);
          co.start(et); co.stop(Math.min(et + beat * 0.5, total) + 0.02);
        }
      }

      // 鼓组（可勾选）
      for (var d = 0; d < 8; d++) {
        var dt = ct + d * beat / 2;
        if (dt >= total) break;
        if (on.kick && (d % 4 === 0 || d % 4 === 2)) kick(dt);
        if (on.snare && (d % 4 === 1 || d % 4 === 3)) snare(dt);
        if (on.hat) hat(dt);
      }

      // 铃音：每两拍一次（可勾选）
      if (on.bell) {
        var bt2 = ct + beat;
        if (bt2 < total) bell(bt2, root + 12);
      }
      // 扫频：每小节一次（可勾选）
      if (on.sweep) sweep(ct);
    }

    if (on.rain) rain();

    // 自定义音效：用学到的音高/明亮度参数化重现一段短音型，按小节穿插
    customFx.forEach(function (f) {
      if (!on[f.id]) return;
      var fstep = 0;
      for (var ct2 = 0; ct2 < total; ct2 += barBeat) {
        for (var q = 0; q < 4; q++) {
          var ft = ct2 + q * beat / 2;
          if (ft >= total) break;
          var baseM = clamp(Math.round(hzToMidi(f.pitch)), 48, 84);
          var n0 = f.notes && f.notes[fstep % f.notes.length];
          var mm = baseM + (n0 ? n0.m - f.notes[0].m : 0);
          var fo = oc.createOscillator(), fg = oc.createGain(), flp = oc.createBiquadFilter();
          fo.type = "triangle"; setParam(fo.frequency, midiF(mm), "自定义音效音高");
          flp.type = "lowpass"; setParam(flp.frequency, 900 + 4200 * f.bright, "自定义音效明暗");
          fg.gain.setValueAtTime(0.0001, ft);
          fg.gain.linearRampToValueAtTime(0.1, ft + 0.01);
          fg.gain.exponentialRampToValueAtTime(0.0001, Math.min(ft + beat * 0.6, total));
          fo.connect(flp); flp.connect(fg); fg.connect(bus);
          fo.start(ft); fo.stop(Math.min(ft + beat * 0.6, total) + 0.02);
          fstep++;
        }
      }
    });

    var buf = await oc.startRendering();
    return { wav: bufferToWav(buf), duration: Math.round(mel.total * 10) / 10 };
  }

  function bufferToWav(buf) {
    var n = buf.length, chN = buf.numberOfChannels;
    var mono = new Float32Array(n);
    for (var c = 0; c < chN; c++) {
      var d = buf.getChannelData(c);
      for (var i = 0; i < n; i++) mono[i] += d[i] / chN;
    }
    var bytes = 44 + n * 2, ab = new ArrayBuffer(bytes), v = new DataView(ab);
    function wstr(o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
    wstr(0, "RIFF"); v.setUint32(4, bytes - 8, true); wstr(8, "WAVE");
    wstr(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
    v.setUint16(22, 1, true); v.setUint32(24, buf.sampleRate, true);
    v.setUint32(28, buf.sampleRate * 2, true); v.setUint16(32, 2, true);
    v.setUint16(34, 16, true); wstr(36, "data"); v.setUint32(40, n * 2, true);
    for (var i = 0; i < n; i++) {
      var s = clamp(mono[i], -1, 1);
      v.setInt16(44 + i * 2, s < 0 ? s * 32768 : s * 32767, true);
    }
    return new Blob([ab], { type: "audio/wav" });
  }

  /* ---------------- 生成按钮 ---------------- */
  var lastBlobURL = null;
  function selectedFxIds() {
    return allFx().filter(function (f) { return !!fxOn[f.id]; }).map(function (f) { return f.id; });
  }
  function melodySnapshot(v) {
    return {
      name: v.name, pitch: v.pitch, pitchStd: v.pitchStd,
      bright: v.bright, dyn: v.dyn, voiced: v.dyn, notes: v.notes
    };
  }
  async function generate() {
    var chosen = selectedVoices();
    if (!chosen.length) { toast("请先在 ① 旋律库里勾选至少一段参与创作的旋律", "err"); return; }
    var style = $("#style").value || "cheerful";
    var dur = clamp(finite(+$("#dur").value, 30), 15, 180);
    var name = $("#workName").value.trim() ||
      ("作品 " + (works.length + 1) + (chosen.length > 1 ? " · " + chosen.length + " 段融合" : " · " + chosen[0].name));
    var fxIds = selectedFxIds();

    var st = $("#genStatus");
    st.className = "genstatus"; st.textContent = "准备合成…";
    var btn = $("#genBtn"); btn.disabled = true;
    try {
      var seed = (Date.now() % 2147483647) ^ Math.floor(Math.random() * 65535);
      var r = await renderSong(chosen, style, dur, seed, voices.length, function (s) {
        st.textContent = s;
      }, fxIds);
      if (lastBlobURL) URL.revokeObjectURL(lastBlobURL);
      lastBlobURL = URL.createObjectURL(r.wav);
      $("#player").src = lastBlobURL;
      $("#dl").href = lastBlobURL;
      $("#dl").download = name.replace(/[\\/:*?"<>|]/g, "_") + ".wav";
      $("#playerBox").hidden = false;

      works.unshift({
        id: uid(), name: name,
        melodies: chosen.map(melodySnapshot), // 本段作品融合了哪些旋律（快照）
        voice: melodySnapshot(chosen[0]),      // 兼容旧版重放
        style: style, dur: dur, seed: seed, realDur: r.duration, lvl: voices.length,
        fx: fxIds, date: new Date().toLocaleDateString("zh-CN"), ratings: []
      });
      save(WKEY, works);
      renderWorks();
      st.className = "genstatus ok";
      st.textContent = "生成完成！时长 " + r.duration + " 秒，已加入 ④ 作品与评价";
      $("#player").play().catch(function () {});
    } catch (e) {
      st.className = "genstatus err";
      st.textContent = "合成失败：" + e.message;
    }
    btn.disabled = false;
  }

  /* ---------------- 作品与评价 ---------------- */
  function starsHTML(n) {
    var s = "";
    for (var i = 1; i <= 5; i++) s += '<span class="' + (i <= n ? "on" : "") + '">★</span>';
    return s;
  }
  function avgStars(w) {
    if (!w.ratings.length) return 0;
    return w.ratings.reduce(function (a, r) { return a + r.stars; }, 0) / w.ratings.length;
  }
  function renderWorks() {
    var el = $("#workList");
    $("#workCount").textContent = works.length + " 段";
    if (!works.length) {
      el.innerHTML = '<div class="wempty">还没有作品 —— 去 ③ 生成你的第一段音乐吧</div>';
      return;
    }
    el.innerHTML = works.map(function (w, wi) {
      var avg = avgStars(w);
      var avgTxt = w.ratings.length
        ? '<span class="num">' + avg.toFixed(1) + "</span> / 5（" + w.ratings.length + " 人评价）"
        : "暂无评价";
      var cmts = w.ratings.slice(0, 6).map(function (r) {
        return '<div class="cmt"><b>' + starsHTML(r.stars) + "</b>" +
          (r.text ? esc(r.text) : "") + '<span class="cdate">' + esc(r.date || "") + "</span></div>";
      }).join("");
      var fxTxt = (w.fx && w.fx.length)
        ? w.fx.map(function (id) { var f = fxById(id); return f ? f.name : null; }).filter(Boolean).join("、")
        : "默认配乐";
      var rateRows = '<div class="ratebox" data-ratebox="' + wi + '" hidden>' +
        '<div class="rstars" data-stars="' + wi + '">' + starsHTML(0).replace(/on/g, "") + "</div>" +
        '<textarea rows="2" placeholder="写一句评价（可留空）" data-ctext="' + wi + '"></textarea>' +
        '<div><button class="btn primary" data-submit="' + wi + '" type="button">提交评价</button></div></div>';
      var melTxt = (w.melodies && w.melodies.length > 1)
        ? w.melodies.length + " 段旋律融合：" + w.melodies.map(function (m) { return esc(m.name); }).join(" + ")
        : esc(w.voice.name);
      return '<div class="work">' +
        '<div class="w-head"><b>' + esc(w.name) + "</b>" +
        '<span class="w-meta">' + melTxt + " · " + w.realDur + "s · " + esc(w.date) + "</span></div>" +
        '<div class="w-stars">' + avgTxt + "</div>" +
        '<div class="w-style">风格：' + esc(styleName(w.style)) + ' · 配乐：' + esc(fxTxt) + "</div>" +
        '<div class="w-actions">' +
        '<button class="btn ghost" data-play="' + wi + '" type="button">▶ 重放</button>' +
        '<button class="btn ghost" data-rate="' + wi + '" type="button">✎ 评价</button></div>' +
        rateRows + (cmts ? '<div class="comments">' + cmts + "</div>" : "") + "</div>";
    }).join("");
  }

  var ratingPick = {};
  function bindWorks() {
    $("#workList").addEventListener("click", async function (e) {
      var playBtn = e.target.closest("[data-play]");
      if (playBtn) {
        var wi = +playBtn.getAttribute("data-play"), w = works[wi];
        playBtn.disabled = true; playBtn.textContent = "… 合成中";
        try {
          var r = await renderSong(w.melodies || w.voice, w.style || "cheerful", w.dur, w.seed,
            w.lvl || voices.length, null, w.fx || selectedFxIds());
          if (lastBlobURL) URL.revokeObjectURL(lastBlobURL);
          lastBlobURL = URL.createObjectURL(r.wav);
          $("#player").src = lastBlobURL;
          $("#dl").href = lastBlobURL;
          $("#dl").download = w.name.replace(/[\\/:*?"<>|]/g, "_") + ".wav";
          $("#playerBox").hidden = false;
          $("#playerBox").scrollIntoView({ behavior: "smooth", block: "center" });
          $("#player").play().catch(function () {});
        } catch (err) { toast("重放失败：" + err.message, "err"); }
        playBtn.disabled = false; playBtn.textContent = "▶ 重放";
        return;
      }
      var rateBtn = e.target.closest("[data-rate]");
      if (rateBtn) {
        var box = document.querySelector('[data-ratebox="' + rateBtn.getAttribute("data-rate") + '"]');
        if (box) box.hidden = !box.hidden;
        return;
      }
      var star = e.target.closest(".rstars span");
      if (star && star.parentElement.hasAttribute("data-stars")) {
        var wi2 = +star.parentElement.getAttribute("data-stars");
        ratingPick[wi2] = Array.prototype.indexOf.call(star.parentElement.children, star) + 1;
        star.parentElement.innerHTML = starsHTML(ratingPick[wi2]);
        return;
      }
      var submitBtn = e.target.closest("[data-submit]");
      if (submitBtn) {
        var wi3 = +submitBtn.getAttribute("data-submit"), stars = ratingPick[wi3] || 0;
        if (!stars) { toast("先点星星选择评分", "err"); return; }
        var textEl = document.querySelector('[data-ctext="' + wi3 + '"]');
        works[wi3].ratings.push({
          stars: stars,
          text: (textEl && textEl.value.trim().slice(0, 120)) || "",
          date: new Date().toLocaleDateString("zh-CN")
        });
        save(WKEY, works); renderWorks();
        toast("评价已提交，感谢你的耳朵 ✦", "ok");
      }
    });
  }

  /* ---------------- 可拖拽卡通角色 ---------------- */
  function bindDrag() {
    $$(".buddy").forEach(function (el) {
      var sx, sy, ox, oy, dragging = false;
      el.addEventListener("pointerdown", function (e) {
        dragging = true; el.setPointerCapture(e.pointerId);
        sx = e.clientX; sy = e.clientY;
        var r = el.getBoundingClientRect(), pr = el.parentElement.getBoundingClientRect();
        ox = r.left - pr.left; oy = r.top - pr.top;
        e.preventDefault();
      });
      el.addEventListener("pointermove", function (e) {
        if (!dragging) return;
        var nx = clamp(ox + e.clientX - sx, -10, el.parentElement.clientWidth - el.offsetWidth + 10);
        var ny = clamp(oy + e.clientY - sy, -10, el.parentElement.clientHeight - el.offsetHeight + 10);
        el.style.left = nx + "px"; el.style.top = ny + "px"; el.style.right = "auto";
      });
      el.addEventListener("pointerup", function () { dragging = false; });
      el.addEventListener("pointercancel", function () { dragging = false; });
    });
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindUI() {
    $("#fileIn").addEventListener("change", function (e) {
      if (e.target.files.length) importFiles(e.target.files);
      e.target.value = "";
    });
    $("#voiceGrid").addEventListener("click", function (e) {
      var p = e.target.closest("[data-pick]");
      if (p) {
        var pid = p.getAttribute("data-pick");
        mSel[pid] = !(mSel[pid] !== false); // 默认参与，点一下切为不参与
        persistSel();
        renderVoices();
        return;
      }
      var d = e.target.closest("[data-del]");
      if (!d) return;
      var did = d.getAttribute("data-del");
      voices = voices.filter(function (v) { return v.id !== did; });
      delete mSel[did];
      save(VKEY, voices); persistSel();
      renderVoices();
      toast("已删除这段旋律", "ok");
    });
    if ($("#fxFileIn")) {
      $("#fxFileIn").addEventListener("change", function (e) {
        if (e.target.files.length) importFx(e.target.files);
        e.target.value = "";
      });
    }
    if ($("#fxGrid")) {
      $("#fxGrid").addEventListener("click", function (e) {
        var sw = e.target.closest("[data-fxid]");
        if (sw) {
          var id = sw.getAttribute("data-fxid");
          fxOn[id] = !fxOn[id];
          save(ONKEY, fxOn);
          renderFx();
          return;
        }
        var dl = e.target.closest("[data-fxdel]");
        if (dl) {
          var fid = dl.getAttribute("data-fxdel");
          customFx = customFx.filter(function (f) { return f.id !== fid; });
          delete fxOn[fid];
          save(EKEY, customFx); save(ONKEY, fxOn);
          renderFx();
          toast("已删除自定义音效", "ok");
        }
      });
    }
    $("#genBtn").addEventListener("click", generate);
    $("#dur").addEventListener("input", function () { $("#durVal").textContent = this.value; });
    bindWorks();
    bindDrag();
  }

  document.addEventListener("DOMContentLoaded", function () {
    bindUI();
    renderVoices();
    renderFx();
    renderWorks();
    if (droppedVoices) {
      toast("已自动清理 " + droppedVoices + " 段异常旋律，请重新导入", "err");
    }
  });
})();
