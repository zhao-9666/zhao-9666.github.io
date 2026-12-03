/* ============================================================
   app.js —— AI 歌手 · 声音实验室
   模块：音色指纹提取 / 麦克风录音 / 歌曲合成(Web Audio 离线渲染)
         作品评价(星级+评论) / 可拖拽卡通角色
   所有数据保存在浏览器 localStorage，不上传任何服务器。
   ============================================================ */
(function () {
  "use strict";

  /* ---------------- 基础 ---------------- */
  var VKEY = "aiSingerVoices_v1";
  var WKEY = "aiSingerWorks_v1";
  var MAXV = 6;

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
  // 有限数守卫：任何 NaN / Infinity / null / 非数字都回退到安全值
  function finite(v, fallback) {
    return typeof v === "number" && isFinite(v) ? v : fallback;
  }
  // 音色特征清洗：所有字段必须是有限数，否则视为无效音色
  function sanitizeFeatures(fp) {
    if (!fp) return null;
    var pitch = finite(fp.pitch, 0);
    var bright = finite(fp.bright, NaN);
    var dyn = finite(fp.dyn, NaN);
    var voiced = finite(fp.voiced, NaN);
    var pitchStd = finite(fp.pitchStd, NaN);
    if (!(pitch > 60 && pitch < 2000) || !isFinite(bright) || !isFinite(dyn) ||
        !isFinite(voiced) || !isFinite(pitchStd)) return null;
    return {
      pitch: pitch,
      pitchStd: clamp(pitchStd, 0, 500),
      bright: clamp(bright, 0, 1),
      dyn: clamp(dyn, 0, 1),
      voiced: clamp(voiced, 0, 1),
      seconds: finite(fp.seconds, 0)
    };
  }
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
  function strHash(s) {
    var h = 0, c = String(s || "x");
    for (var i = 0; i < c.length; i++) h = (h * 31 + c.charCodeAt(i)) >>> 0;
    return h;
  }

  var toastTimer = null;
  function toast(msg, type) {
    var el = $("#toast");
    el.textContent = msg;
    el.className = "show" + (type ? " " + type : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = ""; }, 2800);
  }

  // 旧版本可能存进了 NaN 特征（JSON 里变成 null），加载时剔除坏音色，避免合成时报错
  var rawVoices = load(VKEY, []);
  var droppedVoices = 0;
  var voices = (Array.isArray(rawVoices) ? rawVoices : []).filter(function (v) {
    if (!v) { droppedVoices++; return false; }
    var f = sanitizeFeatures(v);
    if (!f) { droppedVoices++; return false; }
    v.pitch = f.pitch; v.pitchStd = f.pitchStd; v.bright = f.bright;
    v.dyn = f.dyn; v.voiced = f.voiced; v.seconds = f.seconds;
    return true;
  });
  var rawWorks = load(WKEY, []);
  var works = Array.isArray(rawWorks) ? rawWorks : [];
  // 把清洗结果写回本地，坏音色不再反复出现
  if (Array.isArray(rawVoices) && voices.length !== rawVoices.length) save(VKEY, voices);

  /* ---------------- 音频上下文 ---------------- */
  var AC = window.AudioContext || window.webkitAudioContext;
  var shared = null;
  function ctx() {
    if (!shared) shared = new AC();
    if (shared.state === "suspended") shared.resume().catch(function () {});
    return shared;
  }

  /* ---------------- 手机兼容：文件读取 & 音频解码 ---------------- */
  // 老版 Safari（iOS 13-）没有 Blob/File.arrayBuffer()，用 FileReader 兜底
  function readAB(blob) {
    return new Promise(function (resolve, reject) {
      try {
        if (typeof blob.arrayBuffer === "function") {
          blob.arrayBuffer().then(resolve, reject);
        } else {
          var fr = new FileReader();
          fr.onload = function () { resolve(fr.result); };
          fr.onerror = function () { reject(new Error("读取文件失败")); };
          fr.readAsArrayBuffer(blob);
        }
      } catch (e) { reject(e); }
    });
  }

  // 解码兼容：老 Safari 只接受回调形式，新浏览器返回 Promise；解码前先等 AudioContext 恢复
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
      } else {
        run();
      }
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
     一、音色指纹提取
     输入 AudioBuffer → 统计特征：基频 / 音高波动 / 明亮度(ZCR)
     气息动态(RMS 起伏) / 浊音占比
     ============================================================ */
  function analyzeBuffer(buf) {
    var sr = buf.sampleRate;
    var n = buf.length;
    var chN = buf.numberOfChannels;

    // 只分析前 40 秒：先算好降采样范围，避免为整首歌（手机内存吃紧）建大数组
    var dec = Math.max(1, Math.round(sr / 16000));
    var sr2 = sr / dec;
    var m = Math.min(Math.floor(n / dec), Math.floor(sr2 * 40)); // 最多分析 40 秒
    var need = Math.min(n, m * dec); // 只需读取这么长的原始样本

    // 边混合边降采样，直接生成 ~16kHz 单声道 x，不额外创建全长 mono（省手机内存）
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
      // 解码出的采样可能是 NaN（某些手机解码器异常），直接清零，避免污染后续所有特征
      x[i] = isFinite(s) ? s / dec : 0;
    }

    var N = 1024, H = 512;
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
    if (rmss.length < 6) return null;

    var maxRms = 0;
    for (var i = 0; i < rmss.length; i++) if (rmss[i] > maxRms) maxRms = rmss[i];
    var th = Math.max(0.006, maxRms * 0.16);

    // 自相关基频检测（仅对能量足够的帧，最多 240 帧）
    var lo = Math.floor(sr2 / 500), hi = Math.floor(sr2 / 65);
    var pitches = [], voicedRms = [], voicedZcr = [], frameCount = 0;
    for (var f = 0; f + N < m && pitches.length < 240; f += H * 2) {
      frameCount++;
      var e0 = 0;
      for (var i = 0; i < N; i++) e0 += x[f + i] * x[f + i];
      var rms = Math.sqrt(e0 / N);
      if (rms < th) continue;
      voicedRms.push(rms);
      voicedZcr.push(zcrs[Math.min(zcrs.length - 1, Math.floor(f / H))]);

      var best = 0, bestLag = 0;
      for (var lag = lo; lag <= hi && lag < N - lo; lag++) {
        var s2 = 0;
        for (var i = 0; i < N - lag; i++) s2 += x[f + i] * x[f + i + lag];
        var norm = s2 / e0;
        // 只接受局部峰值，避免倍频误差
        if (norm > 0.3 && norm > best) {
          var at = lag;
          var left = s2, right = s2;
          best = norm; bestLag = lag;
        }
      }
      if (bestLag > 0 && best > 0.32) pitches.push(sr2 / bestLag);
    }
    if (pitches.length < 8) return null;

    var pitch = median(pitches);
    if (!isFinite(pitch) || pitch <= 0) return null; // 基频异常，整段作废
    var pv = pitches.map(function (p) { return Math.abs(p - pitch); });
    var pitchStd = median(pv);

    var z = median(voicedZcr);
    var bright = clamp((z - 0.015) / 0.11, 0.05, 1);
    var meanR = voicedRms.reduce(function (a, b) { return a + b; }, 0) / voicedRms.length;
    // 全静音或解码异常时 meanR 可能为 0 / NaN，此时动态值给安全下限，绝不让 NaN 流出去
    var dyn = meanR > 1e-9 && isFinite(meanR)
      ? clamp(Math.sqrt(voicedRms.reduce(function (a, b) { a += (b - meanR) * (b - meanR); }, 0) / voicedRms.length) / meanR / 0.7, 0.05, 1)
      : 0.05;
    var voiced = clamp(frameCount ? pitches.length / frameCount : 0, 0.05, 1);

    var result = {
      pitch: Math.round(pitch * 10) / 10,
      pitchStd: Math.round(pitchStd * 10) / 10,
      bright: Math.round(bright * 100) / 100,
      dyn: Math.round(dyn * 100) / 100,
      voiced: Math.round(voiced * 100) / 100,
      seconds: finite(Math.round(buf.duration), 0)
    };
    return sanitizeFeatures(result); // 最后一道闸：任何一个字段非有限就返回 null
  }

  function midiName(hz) {
    if (!hz) return "—";
    var midi = Math.round(69 + 12 * Math.log2(hz / 440));
    var names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
    return names[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
  }

  function fingerBars(fp) {
    function row(label, pct) {
      return '<div class="brow"><em>' + label + '</em><span class="t"><i style="width:' +
        Math.round(pct * 100) + '%"></i></span></div>';
    }
    return row("音高", clamp((fp.pitch - 60) / 320, 0.05, 1)) +
      row("稳定", clamp(1 - fp.pitchStd / (fp.pitch * 0.5), 0.05, 1)) +
      row("明亮", fp.bright) +
      row("气息", fp.dyn);
  }

  /* ---------------- 音色库 UI ---------------- */
  function renderVoices() {
    var grid = $("#voiceGrid");
    var sel = $("#voiceSel");
    $("#voiceCount").textContent = voices.length + " / " + MAXV;

    if (!voices.length) {
      grid.innerHTML = '<div class="vempty">音色库还是空的 —— 导入一段免费歌曲，或录下你自己的声音</div>';
    } else {
      grid.innerHTML = voices.map(function (v, i) {
        var src = v.source === "mic" ? "🎤 我的录音" : "🎵 歌曲采样";
        return '<div class="vcard">' +
          '<button class="vdel" data-del="' + i + '" title="删除这个音色">✕</button>' +
          '<h4>' + esc(v.name) + '</h4>' +
          '<div class="vmeta">' + src + ' · ' + esc(midiName(v.pitch)) + ' · ' + v.seconds + 's</div>' +
          '<div class="bars">' + fingerBars(v) + '</div>' +
          '</div>';
      }).join("");
    }

    sel.innerHTML = voices.length
      ? voices.map(function (v, i) {
          return '<option value="' + i + '">' + esc(v.name) + "（" + esc(midiName(v.pitch)) + "）</option>";
        }).join("")
      : '<option value="">（先去 ① 收录音色）</option>';

    renderLevel();
  }

  var UNLOCKS = [
    [1, "基础声源建模：单旋律合成"],
    [2, "高八度气声和声层"],
    [3, "三度和声 · 歌曲更有厚度"],
    [4, "颤音与咬字细节增强"],
    [5, "低八度铺底 · 空间感提升"],
    [6, "满级：全部和声层次解锁"]
  ];
  function renderLevel() {
    var n = voices.length;
    var names = ["尚未学习", "初学乍练", "渐入佳境", "声入人心", "气息沉稳", "融会贯通", "炉火纯青"];
    $("#levelName").textContent = names[n] || "尚未学习";
    $("#levelBar").style.width = Math.round(n / MAXV * 100) + "%";
    $("#unlockList").innerHTML = UNLOCKS.map(function (u) {
      return '<li class="' + (n >= u[0] ? "on" : "") + '">' + esc(u[1]) + "</li>";
    }).join("");
  }

  function addVoice(name, source, buf) {
    if (voices.length >= MAXV) {
      toast("音色库已满（6 个），先删除一个再添加", "err");
      return;
    }
    var fp = analyzeBuffer(buf);
    if (!fp) {
      toast("没能从这段音频里提取到清晰的人声/旋律特征，换一段试试", "err");
      return;
    }
    fp.id = uid();
    fp.name = name;
    fp.source = source;
    fp.date = new Date().toLocaleDateString("zh-CN");
    voices.push(fp);
    save(VKEY, voices);
    renderVoices();
    toast("音色「" + name + "」已收录！生成能力提升到 " + voices.length + " 级", "ok");
  }

  async function importFiles(files) {
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      if (voices.length >= MAXV) { toast("已达 6 个上限，剩余文件未导入", "err"); break; }
      try {
        var ab = await readAB(f);
        var buf = await decodeAB(ab);
        addVoice(f.name.replace(/\.[^.]+$/, "").slice(0, 20), "song", buf);
      } catch (e) {
        toast("「" + f.name + "」导入失败：" + decodeErrMsg(e), "err");
      }
    }
  }

  /* ---------------- 麦克风录音 ---------------- */
  var rec = { stream: null, mr: null, chunks: [], t0: 0, timer: null };
  async function toggleRec() {
    if (rec.mr && rec.mr.state === "recording") { rec.mr.stop(); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast("当前环境不支持录音（需 https 或 localhost）", "err");
      return;
    }
    try {
      rec.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      toast("无法访问麦克风：" + e.message, "err");
      return;
    }
    rec.chunks = [];
    // iOS Safari 只认 audio/mp4，Chrome/安卓多用 audio/webm；挑一个浏览器真正支持的
    var mime = "";
    var cand = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
    if (window.MediaRecorder && MediaRecorder.isTypeSupported) {
      for (var ci = 0; ci < cand.length; ci++) {
        if (MediaRecorder.isTypeSupported(cand[ci])) { mime = cand[ci]; break; }
      }
    }
    try {
      rec.mr = mime ? new MediaRecorder(rec.stream, { mimeType: mime }) : new MediaRecorder(rec.stream);
    } catch (e) {
      rec.mr = new MediaRecorder(rec.stream); // 兜底：用默认配置
    }
    rec.t0 = Date.now();
    rec.mr.ondataavailable = function (e) { if (e.data.size) rec.chunks.push(e.data); };
    rec.mr.onstop = function () {
      clearInterval(rec.timer);
      $("#recTime").textContent = "";
      $("#recBtn").textContent = "● 录入我的音色";
      rec.stream.getTracks().forEach(function (t) { t.stop(); });
      var dur = (Date.now() - rec.t0) / 1000;
      var blob = new Blob(rec.chunks, { type: rec.mr.mimeType || "audio/webm" });
      readAB(blob).then(function (ab) {
        return decodeAB(ab);
      }).then(function (buf) {
        var name = "我的音色 " + (voices.filter(function (v) { return v.source === "mic"; }).length + 1);
        addVoice(name, "mic", buf);
      }).catch(function (e) {
        toast("录音解析失败：" + decodeErrMsg(e), "err");
      });
      rec.mr = null;
    };
    rec.mr.start();
    $("#recBtn").textContent = "■ 停止录音";
    rec.timer = setInterval(function () {
      $("#recTime").textContent = "REC " + ((Date.now() - rec.t0) / 1000).toFixed(1) + "s（建议 ≥3 秒）";
    }, 200);
    if (voices.length >= MAXV) toast("音色库已满，这段录音将无法保存", "err");
  }

  /* ============================================================
     二、歌曲合成
     歌词 → 音节 → 五声音阶旋律（种子随机）→ 参数化声源
     （谐波源 + 共振峰滤波 + 颤音 + 咬字噪声 + 铺底和声 + 混响）
     ============================================================ */
  var VOWELS = ["a", "e", "i", "o", "u"];
  var FORMANTS = {
    a: [800, 1150, 2900],
    e: [400, 2000, 2800],
    i: [300, 2300, 3000],
    o: [450, 800, 2830],
    u: [325, 700, 2530]
  };
  var SCALE = [0, 2, 4, 7, 9]; // 大调五声音阶

  function midiF(m) { return 440 * Math.pow(2, (m - 69) / 12); }

  function syllabify(text) {
    var lines = String(text || "").split(/\n+/);
    var out = [];
    lines.forEach(function (l) {
      l.split(/[，。！？；：、,.!?;:\s]+/).forEach(function (seg) {
        seg = seg.trim();
        if (!seg) return;
        var syls = [], cur = "";
        for (var i = 0; i < seg.length; i++) {
          var ch = seg[i];
          if (/[\u4e00-\u9fff]/.test(ch)) {
            if (cur) { syls.push(cur); cur = ""; }
            syls.push(ch);
          } else if (/[a-zA-Z]/.test(ch)) {
            cur += ch.toLowerCase();
          } else if (cur) { syls.push(cur); cur = ""; }
        }
        if (cur) syls.push(cur);
        if (syls.length) out.push(syls);
      });
    });
    return out;
  }

  function makeMelody(lines, durTarget, fp, rand) {
    var syllTotal = 0;
    lines.forEach(function (l) { syllTotal += l.length; });
    if (!syllTotal) return null;

    var lineGap = 0.32;
    var avail = durTarget * 0.9 - lineGap * (lines.length - 1);
    var nd = clamp(avail / syllTotal, 0.24, 0.62);

    var center = clamp(Math.round(69 + 12 * Math.log2(fp.pitch / 440)), 55, 74);
    var idx = 2;
    var t = 0.15;
    var events = [];

    lines.forEach(function (syls) {
      for (var si = 0; si < syls.length; si++) {
        var last = si === syls.length - 1;
        var move = Math.floor(rand() * 5) - 2;
        idx = clamp(idx + move, -3, 7);
        if (last) idx = idx > 2 ? 2 : idx; // 句尾落到稳定音
        var oct = Math.floor(idx / 5);
        var midi = center + oct * 12 + SCALE[((idx % 5) + 5) % 5];
        var dur = nd * (last ? 1.9 : 1) * (rand() < 0.12 ? 1.5 : 1);
        dur = Math.min(dur, 1.4);
        var syl = syls[si];
        events.push({
          t: t, midi: midi, dur: dur,
          vowel: VOWELS[strHash(syl) % 5],
          first: si === 0
        });
        t += last ? nd * 1.9 : nd;
      }
      t += lineGap;
    });

    // 超时裁剪
    events = events.filter(function (ev) { return ev.t + ev.dur < durTarget; });
    return { events: events, total: Math.min(t, durTarget + 0.4) };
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

  // 所有 AudioParam 写入都过这道闸：非有限值直接给可读错误，而不是浏览器抛难懂的异常
  function setParam(param, value, label) {
    if (typeof value !== "number" || !isFinite(value)) {
      throw new Error("音频参数异常（" + label + "），请重新导入音色");
    }
    param.value = value;
  }

  async function renderSong(fpRaw, lyrics, durTarget, seed, lvl, onStep) {
    var lines = syllabify(lyrics);
    if (!lines.length) throw new Error("歌词里没有可唱的字");
    if (!AC) throw new Error("浏览器不支持 Web Audio");
    // 合成前再次校验音色特征：即使外部传入坏数据也不会写成 NaN 音频参数
    var fp = sanitizeFeatures(fpRaw);
    if (!fp) throw new Error("音色特征异常，请删除该音色后重新导入音频");
    durTarget = clamp(finite(durTarget, 30), 5, 60);
    lvl = clamp(Math.floor(finite(lvl, 1)), 1, 6);
    seed = finite(seed, 1) >>> 0;

    var rand = mulberry32(seed);
    var mel = makeMelody(lines, durTarget, fp, rand);
    if (!mel || !mel.events.length) throw new Error("歌词太长，无法压缩到时限内，请删减几句");

    if (onStep) onStep("正在渲染 " + mel.events.length + " 个音符…");
    var sr = 44100;
    var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    var oc = new OAC(2, Math.ceil(sr * (mel.total + 1.3)), sr);

    // 主链：master → 压缩 → 干声出口；并联混响
    var master = oc.createGain(); setParam(master.gain, 0.85, "总音量");
    var comp = oc.createDynamicsCompressor();
    setParam(comp.threshold, -18, "压缩阈值"); setParam(comp.ratio, 4, "压缩比");
    master.connect(comp);
    comp.connect(oc.destination);
    var conv = oc.createConvolver();
    conv.buffer = impulse(oc, 1.7, 2.6);
    var wet = oc.createGain(); setParam(wet.gain, 0.22, "混响量");
    comp.connect(conv); conv.connect(wet); wet.connect(oc.destination);

    var k = 1.3 + 2.1 * (1 - fp.bright);
    var wave = voiceWave(oc, k, rand);
    var fScale = 0.92 + 0.22 * fp.bright;

    mel.events.forEach(function (ev) {
      var t0 = ev.t, dur = ev.dur;
      var f0 = midiF(ev.midi);
      var parts = [{ m: ev.midi, g: 0.42, det: 0 }];
      if (lvl >= 2) parts.push({ m: ev.midi + 12, g: 0.12, det: 7 });
      if (lvl >= 3) parts.push({ m: ev.midi + (rand() < 0.5 ? 4 : 3), g: 0.1, det: -5 });
      if (lvl >= 4) parts.push({ m: ev.midi, g: 0.1, det: 10 });
      if (lvl >= 5) parts.push({ m: ev.midi - 12, g: 0.08, det: 0 });

      parts.forEach(function (p) {
        var osc = oc.createOscillator();
        osc.setPeriodicWave(wave);
        setParam(osc.frequency, midiF(p.m), "音高");
        setParam(osc.detune, p.det, "音分偏移");

        // 颤音
        var vib = oc.createOscillator();
        setParam(vib.frequency, 5 + fp.dyn * 1.8, "颤音频率");
        var vibG = oc.createGain();
        setParam(vibG.gain, f0 * (0.006 + 0.02 * fp.dyn) * (lvl >= 4 ? 1.4 : 1), "颤音深度");
        vib.connect(vibG); vibG.connect(osc.frequency);

        // 共振峰滤波（模拟元音口型）
        var env = oc.createGain();
        osc.connect(env);
        FORMANTS[ev.vowel].forEach(function (F, fi) {
          var bp = oc.createBiquadFilter();
          bp.type = "bandpass";
          setParam(bp.frequency, F * fScale, "共振峰频率");
          setParam(bp.Q, 8 + fi * 3, "滤波Q值");
          var fg = oc.createGain();
          setParam(fg.gain, [1, 0.55, 0.28][fi], "共振峰增益");
          env.connect(bp); bp.connect(fg); fg.connect(master);
        });

        var a = 0.03 + 0.05 * (1 - fp.dyn);
        var r = Math.min(0.28, dur * 0.4);
        env.gain.setValueAtTime(0.0001, t0);
        env.gain.linearRampToValueAtTime(p.g, t0 + a);
        env.gain.setValueAtTime(p.g * 0.92, t0 + dur * 0.72);
        env.gain.linearRampToValueAtTime(0.0001, t0 + dur + r);
        osc.start(t0); osc.stop(t0 + dur + r + 0.05);
        vib.start(t0); vib.stop(t0 + dur + r + 0.05);
      });

      // 咬字：辅音噪声瞬态
      if (!ev.first && rand() < 0.55) {
        var ns = oc.createBufferSource();
        ns.buffer = noiseBuf(oc, 0.04);
        var nb = oc.createBiquadFilter();
        nb.type = "bandpass"; setParam(nb.frequency, 3200, "咬字频率"); setParam(nb.Q, 1.2, "咬字Q值");
        var ng = oc.createGain();
        ng.gain.setValueAtTime(0.09, t0);
        ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.06);
        ns.connect(nb); nb.connect(ng); ng.connect(master);
        ns.start(t0);
      }
    });

    // 铺底和弦（淡紫夜曲风格，音量极低）
    var tonic = clamp(Math.round(mel.events[0].midi) - 24, 36, 52);
    var roots = [0, -3, 5, 7];
    var chordT = 2.2;
    for (var ct = 0, ci = 0; ct < mel.total + 1; ct += chordT, ci++) {
      var rootM = tonic + roots[ci % 4];
      [0, 7].forEach(function (iv) {
        var p = oc.createOscillator();
        p.type = "triangle";
        setParam(p.frequency, midiF(rootM + iv), "和弦音高");
        var lp = oc.createBiquadFilter();
        lp.type = "lowpass"; setParam(lp.frequency, 700, "和弦滤波");
        var g = oc.createGain();
        var gv = 0.045 * (lvl >= 5 ? 1.5 : 1);
        g.gain.setValueAtTime(0.0001, ct);
        g.gain.linearRampToValueAtTime(gv, ct + 0.6);
        g.gain.linearRampToValueAtTime(0.0001, Math.min(ct + chordT, mel.total + 1));
        p.connect(lp); lp.connect(g); g.connect(master);
        p.start(ct); p.stop(ct + chordT + 0.1);
      });
    }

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
    var bytes = 44 + n * 2;
    var ab = new ArrayBuffer(bytes);
    var v = new DataView(ab);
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
  async function generate() {
    var vi = $("#voiceSel").value;
    if (vi === "") { toast("请先在 ① 里收录至少一个音色", "err"); return; }
    var v = voices[+vi];
    var lyrics = $("#lyrics").value.trim() ||
      "晚风轻轻吹过屋檐\n星子落进我的琴弦\n唱一句给你的夏天\n让梦停在音符上面";
    var dur = clamp(finite(+$("#dur").value, 30), 15, 60);
    var name = $("#workName").value.trim() || ("作品 " + (works.length + 1) + " · " + v.name);

    var st = $("#genStatus");
    st.className = "genstatus";
    st.textContent = "准备合成…";
    var btn = $("#genBtn");
    btn.disabled = true;

    try {
      var seed = (Date.now() % 2147483647) ^ Math.floor(Math.random() * 65535);
      var r = await renderSong(v, lyrics, dur, seed, voices.length, function (s) {
        st.textContent = s;
      });
      if (lastBlobURL) URL.revokeObjectURL(lastBlobURL);
      lastBlobURL = URL.createObjectURL(r.wav);
      $("#player").src = lastBlobURL;
      $("#dl").href = lastBlobURL;
      $("#dl").download = name.replace(/[\\/:*?"<>|]/g, "_") + ".wav";
      $("#playerBox").hidden = false;

      works.unshift({
        id: uid(), name: name,
        voice: { name: v.name, pitch: v.pitch, pitchStd: v.pitchStd, bright: v.bright, dyn: v.dyn, voiced: v.voiced },
        lyrics: lyrics, dur: dur, seed: seed, realDur: r.duration, lvl: voices.length,
        date: new Date().toLocaleDateString("zh-CN"), ratings: []
      });
      save(WKEY, works);
      renderWorks();

      st.className = "genstatus ok";
      st.textContent = "生成完成！时长 " + r.duration + " 秒，已自动加入 ③ 作品与评价";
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
    $("#workCount").textContent = works.length + " 首";
    if (!works.length) {
      el.innerHTML = '<div class="wempty">还没有作品 —— 去 ② 生成你的第一首歌吧</div>';
      return;
    }
    el.innerHTML = works.map(function (w, wi) {
      var avg = avgStars(w);
      var avgTxt = w.ratings.length
        ? '<span class="num">' + avg.toFixed(1) + "</span> / 5（" + w.ratings.length + " 人评价）"
        : "暂无评价";
      var cmts = w.ratings.slice(0, 6).map(function (r) {
        return '<div class="cmt"><b>' + starsHTML(r.stars) + "</b>" +
          (r.text ? esc(r.text) : "") +
          '<span class="cdate">' + esc(r.date || "") + "</span></div>";
      }).join("");
      var rateRows = '<div class="ratebox" data-ratebox="' + wi + '" hidden>' +
        '<div class="rstars" data-stars="' + wi + '">' + starsHTML(0).replace(/on/g, "") + "</div>" +
        '<textarea rows="2" placeholder="写一句评价（可留空）" data-ctext="' + wi + '"></textarea>' +
        '<div><button class="btn primary" data-submit="' + wi + '" type="button">提交评价</button></div>' +
        "</div>";
      return '<div class="work">' +
        '<div class="w-head"><b>' + esc(w.name) + "</b>" +
        '<span class="w-meta">' + esc(w.voice.name) + " · " + w.realDur + "s · " + esc(w.date) + "</span></div>" +
        '<div class="w-stars">' + avgTxt + "</div>" +
        '<div class="w-lyrics">' + esc(w.lyrics) + "</div>" +
        '<div class="w-actions">' +
        '<button class="btn ghost" data-play="' + wi + '" type="button">▶ 重放</button>' +
        '<button class="btn ghost" data-rate="' + wi + '" type="button">✎ 评价</button>' +
        "</div>" + rateRows +
        (cmts ? '<div class="comments">' + cmts + "</div>" : "") +
        "</div>";
    }).join("");
  }

  var ratingPick = {};
  function bindWorks() {
    $("#workList").addEventListener("click", async function (e) {
      var playBtn = e.target.closest("[data-play]");
      if (playBtn) {
        var wi = +playBtn.getAttribute("data-play");
        var w = works[wi];
        playBtn.disabled = true;
        playBtn.textContent = "… 合成中";
        try {
          var r = await renderSong(w.voice, w.lyrics, w.dur, w.seed, w.lvl || voices.length);
          if (lastBlobURL) URL.revokeObjectURL(lastBlobURL);
          lastBlobURL = URL.createObjectURL(r.wav);
          $("#player").src = lastBlobURL;
          $("#dl").href = lastBlobURL;
          $("#dl").download = w.name.replace(/[\\/:*?"<>|]/g, "_") + ".wav";
          $("#playerBox").hidden = false;
          $("#playerBox").scrollIntoView({ behavior: "smooth", block: "center" });
          $("#player").play().catch(function () {});
        } catch (err) {
          toast("重放失败：" + err.message, "err");
        }
        playBtn.disabled = false;
        playBtn.textContent = "▶ 重放";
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
        var wi3 = +submitBtn.getAttribute("data-submit");
        var stars = ratingPick[wi3] || 0;
        if (!stars) { toast("先点星星选择评分", "err"); return; }
        var textEl = document.querySelector('[data-ctext="' + wi3 + '"]');
        works[wi3].ratings.push({
          stars: stars,
          text: (textEl && textEl.value.trim().slice(0, 120)) || "",
          date: new Date().toLocaleDateString("zh-CN")
        });
        save(WKEY, works);
        renderWorks();
        toast("评价已提交，感谢你的耳朵 ✦", "ok");
      }
    });
  }

  /* ---------------- 可拖拽卡通角色 ---------------- */
  function bindDrag() {
    $$(".buddy").forEach(function (el) {
      var sx, sy, ox, oy, dragging = false;
      el.addEventListener("pointerdown", function (e) {
        dragging = true;
        el.setPointerCapture(e.pointerId);
        sx = e.clientX; sy = e.clientY;
        var r = el.getBoundingClientRect();
        var pr = el.parentElement.getBoundingClientRect();
        ox = r.left - pr.left;
        oy = r.top - pr.top;
        e.preventDefault();
      });
      el.addEventListener("pointermove", function (e) {
        if (!dragging) return;
        var nx = clamp(ox + e.clientX - sx, -10, el.parentElement.clientWidth - el.offsetWidth + 10);
        var ny = clamp(oy + e.clientY - sy, -10, el.parentElement.clientHeight - el.offsetHeight + 10);
        el.style.left = nx + "px";
        el.style.top = ny + "px";
        el.style.right = "auto";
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
    $("#recBtn").addEventListener("click", toggleRec);
    $("#genBtn").addEventListener("click", generate);
    $("#dur").addEventListener("input", function () {
      $("#durVal").textContent = this.value;
    });
    bindWorks();
    bindDrag();
  }

  document.addEventListener("DOMContentLoaded", function () {
    bindUI();
    renderVoices();
    renderWorks();
    if (droppedVoices) {
      toast("已自动清理 " + droppedVoices + " 个异常音色，请重新导入这些音频", "err");
    }
  });
})();
