/* ============================================================
   speech.js —— 语音实验室
   模块一：文字转语音（SpeechSynthesis）
   模块二：语音转文字（SpeechRecognition / webkitSpeechRecognition）
   全部调用浏览器原生 Web Speech API，不上传任何文字/录音到本服务器。
   ============================================================ */
(function () {
  "use strict";

  var $ = function (s) { return document.querySelector(s); };
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  /* ============================================================
     一、文字转语音
     ============================================================ */
  var synth = window.speechSynthesis;
  var voices = [];
  var utter = null;

  function pickVoices() {
    if (!synth) return [];
    return synth.getVoices().filter(function (v) { return /^zh/i.test(v.lang); });
  }
  function loadVoices() {
    if (!synth) {
      $("#voiceSel").innerHTML = '<option value="">（此浏览器不支持朗读）</option>';
      $("#speakBtn").disabled = true;
      $("#ttsState").textContent = "不支持";
      $("#ttsNote").textContent = "当前浏览器没有语音合成功能，建议用 Edge 或 Chrome 打开。";
      return;
    }
    voices = pickVoices();
    var sel = $("#voiceSel");
    if (!voices.length) {
      sel.innerHTML = '<option value="">（系统默认语音）</option>';
      return;
    }
    sel.innerHTML = voices.map(function (v, i) {
      return '<option value="' + i + '">' + esc(v.name) + '（' + esc(v.lang) + '）</option>';
    }).join("");
  }

  function doSpeak() {
    if (!synth) return;
    var text = $("#ttsText").value.trim();
    if (!text) { $("#ttsNote").textContent = "先输入要朗读的文字"; return; }
    window.speechSynthesis.cancel();

    utter = new SpeechSynthesisUtterance(text);
    var vi = $("#voiceSel").value;
    if (vi !== "" && voices[+vi]) utter.voice = voices[+vi];
    utter.lang = (utter.voice && utter.voice.lang) || "zh-CN";
    utter.rate = clampNum($("#rate").value, 0.5, 2, 1);
    utter.pitch = clampNum($("#pitch").value, 0.5, 2, 1);
    utter.volume = clampNum($("#vol").value, 0, 1, 1);

    utter.onstart = function () {
      $("#ttsState").textContent = "朗读中";
      $("#speakBtn").disabled = true;
      $("#stopBtn").disabled = false;
      $("#ttsNote").textContent = "";
    };
    utter.onend = function () { resetTts(); };
    utter.onerror = function (e) {
      resetTts();
      if (e && e.error === "interrupted") return;
      $("#ttsNote").textContent = "朗读失败：" + ((e && e.error) || "未知错误") + "，可换一个语音再试";
    };
    try {
      window.speechSynthesis.speak(utter);
    } catch (e) {
      $("#ttsNote").textContent = "朗读启动失败：" + e.message;
    }
  }

  function stopSpeak() {
    if (!synth) return;
    window.speechSynthesis.cancel();
    resetTts();
  }
  function resetTts() {
    $("#ttsState").textContent = "就绪";
    $("#speakBtn").disabled = false;
    $("#stopBtn").disabled = true;
  }

  function clampNum(v, a, b, d) {
    var n = parseFloat(v);
    return isFinite(n) ? Math.max(a, Math.min(b, n)) : d;
  }

  function bindTts() {
    if (!synth) return;
    loadVoices();
    // Chrome 首次 getVoices 可能为空，语音列表加载完成后再填一次
    if (synth.addEventListener) synth.addEventListener("voiceschanged", loadVoices);
    else if (synth.onvoiceschanged !== undefined) synth.onvoiceschanged = loadVoices;
    setTimeout(loadVoices, 400);

    $("#speakBtn").addEventListener("click", doSpeak);
    $("#stopBtn").addEventListener("click", stopSpeak);
    ["rate", "pitch", "vol"].forEach(function (id) {
      var el = $("#" + id), lab = $("#" + id + "Val");
      el.addEventListener("input", function () { lab.textContent = (+el.value).toFixed(1); });
    });
    // 离开页面时停止朗读，避免声音残留
    window.addEventListener("beforeunload", function () {
      if (synth) try { window.speechSynthesis.cancel(); } catch (e) {}
    });
  }

  /* ============================================================
     三、朗读风格：预设 + 从导入音频提取
     说明：浏览器原生朗读无法真正克隆音色；预设通过"选系统语音 + 调
     rate/pitch/volume"改变风格；导入音频则提取音高/节奏/明暗，映射到
     这些参数，让朗读的调子与节奏接近样本（神似，非克隆）。
     ============================================================ */
  var SKEY = "speechStyles_v1";

  // 预设：genderPref 用于在可用中文语音里优先挑男声/女声
  var PRESETS = {
    default: { label: "默认",     rate: 1.0,  pitch: 1.0,  vol: 1.0, genderPref: 0 },
    news:    { label: "新闻播报", rate: 1.12, pitch: 1.0,  vol: 1.0, genderPref: 0 },
    gentle:  { label: "温柔讲述", rate: 0.85, pitch: 1.15, vol: 0.9, genderPref: 1 },
    lively:  { label: "活泼可爱", rate: 1.25, pitch: 1.4,  vol: 1.0, genderPref: 1 },
    steady:  { label: "沉稳男声", rate: 0.9,  pitch: 0.75, vol: 1.0, genderPref: 2 },
    robot:   { label: "机器人",   rate: 0.95, pitch: 0.6,  vol: 0.9, genderPref: 2 }
  };
  var curStyleKey = "default"; // 当前选中的预设 key，或自定义风格的 id

  function loadStyles() {
    try { var r = localStorage.getItem(SKEY); var a = r ? JSON.parse(r) : []; return Array.isArray(a) ? a : []; }
    catch (e) { return []; }
  }
  function saveStyles(a) {
    try { localStorage.setItem(SKEY, JSON.stringify(a)); }
    catch (e) { $("#ttsNote").textContent = "风格保存失败：" + e.message; }
  }
  var customStyles = loadStyles();

  function setSlider(id, val) {
    var el = $("#" + id), lab = $("#" + id + "Val");
    el.value = val;
    lab.textContent = (+val).toFixed(1);
  }

  // 依据偏好在中文语音里挑一个（女声/男声关键词匹配，挑不到就用第一个）
  function pickVoiceByGender(pref) {
    if (!voices.length) return -1;
    if (!pref) return 0;
    var femaleRe = /xiaoxiao|huihui|yaoyao|female|女|xiaoyi|tingting/i;
    var maleRe = /yunxi|kangkang|male|男|yunyang|david/i;
    var re = pref === 1 ? femaleRe : maleRe;
    for (var i = 0; i < voices.length; i++) if (re.test(voices[i].name)) return i;
    return 0;
  }

  // 应用一个风格对象到控件
  function applyStyle(st, key) {
    curStyleKey = key;
    setSlider("rate", clampNum(st.rate, 0.5, 2, 1).toFixed(1));
    setSlider("pitch", clampNum(st.pitch, 0.5, 2, 1).toFixed(1));
    setSlider("vol", clampNum(st.vol, 0, 1, 1).toFixed(1));
    var vi = pickVoiceByGender(st.genderPref || 0);
    if (vi >= 0 && $("#voiceSel").options.length) $("#voiceSel").value = String(vi);
    $("#styleNow").textContent = st.label || "自定义";
    // 高亮预设按钮
    $$preset().forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-preset") === key);
    });
    // 高亮导入的风格 chip
    $$chip().forEach(function (c) {
      c.classList.toggle("active", c.getAttribute("data-sid") === key);
    });
    $("#ttsNote").textContent = "风格已切换为「" + (st.label || "自定义") + "」，点开始朗读试试";
  }
  function $$preset() { return Array.prototype.slice.call($("#presetRow").querySelectorAll(".preset")); }
  function $$chip() { return Array.prototype.slice.call($("#styleChips").querySelectorAll(".style-chip")); }

  function renderChips() {
    var box = $("#styleChips");
    if (!customStyles.length) { box.innerHTML = ""; return; }
    box.innerHTML = customStyles.map(function (s) {
      return '<span class="style-chip' + (s.id === curStyleKey ? " active" : "") + '" data-sid="' + esc(s.id) + '">' +
        '🎧 ' + esc(s.label) +
        '<span class="del" data-delsid="' + esc(s.id) + '" title="删除">✕</span></span>';
    }).join("");
  }

  // 文件读取 + 解码（手机兼容）
  function readAB(blob) {
    return new Promise(function (resolve, reject) {
      try {
        if (typeof blob.arrayBuffer === "function") blob.arrayBuffer().then(resolve, reject);
        else {
          var fr = new FileReader();
          fr.onload = function () { resolve(fr.result); };
          fr.onerror = function () { reject(new Error("读取失败")); };
          fr.readAsArrayBuffer(blob);
        }
      } catch (e) { reject(e); }
    });
  }
  function decodeAB(ab) {
    return new Promise(function (resolve, reject) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) { reject(new Error("不支持音频解码")); return; }
      var c = new AC();
      function run() {
        var done = false;
        var ok = function (b) { if (!done) { done = true; resolve(b); c.close && c.close(); } };
        var bad = function (e) { if (!done) { done = true; reject(e || new Error("解码失败")); c.close && c.close(); } };
        try {
          var p = c.decodeAudioData(ab, ok, bad);
          if (p && typeof p.then === "function") p.then(ok, bad);
        } catch (e) { bad(e); }
      }
      if (c.state === "suspended" && c.resume) { try { c.resume().then(run, run); } catch (e) { run(); } }
      else run();
    });
  }

  // 从音频提取"朗读风格"：音高→pitch，能量起伏/节奏→rate，过零率明暗→微调
  function extractStyle(buf) {
    var sr = buf.sampleRate, chN = buf.numberOfChannels;
    var d = buf.getChannelData(0);
    // 降采样到 ~16k，最长取 30 秒
    var dec = Math.max(1, Math.round(sr / 16000));
    var sr2 = sr / dec;
    var n = Math.min(Math.floor(d.length / dec), Math.floor(sr2 * 30));
    var x = new Float32Array(n);
    for (var i = 0; i < n; i++) x[i] = d[i * dec] || 0;

    var N = 1024, H = 256, rmss = [], zcrs = [];
    for (var f = 0; f + N < n; f += H) {
      var e = 0, z = 0;
      for (var i = 0; i < N; i++) {
        var v = x[f + i]; e += v * v;
        if (i > 0 && ((x[f + i - 1] < 0) !== (v < 0))) z++;
      }
      rmss.push(Math.sqrt(e / N)); zcrs.push(z / (N / 2));
    }
    if (rmss.length < 6) return null;
    var maxR = 0, meanR = 0;
    for (var i = 0; i < rmss.length; i++) { if (rmss[i] > maxR) maxR = rmss[i]; meanR += rmss[i]; }
    meanR /= rmss.length;
    if (maxR < 0.004) return null; // 近似静音

    // 逐帧自相关基频（仅对有声帧）
    var lo = Math.floor(sr2 / 500), hi = Math.floor(sr2 / 70), pitches = [];
    var th = Math.max(0.004, maxR * 0.12);
    for (var f = 0; f + N < n; f += H) {
      if (rmss[f] < th) continue;
      var e0 = 0;
      for (var i = 0; i < N; i++) e0 += x[f + i] * x[f + i];
      if (e0 < 1e-9) continue;
      var best = 0, bestLag = 0;
      for (var lag = lo; lag <= hi && lag < N - lo; lag++) {
        var s = 0;
        for (var i = 0; i < N - lag; i++) s += x[f + i] * x[f + i + lag];
        var norm = s / e0;
        if (norm > 0.3 && norm > best) { best = norm; bestLag = lag; }
      }
      if (bestLag > 0) pitches.push(sr2 / bestLag);
    }

    // 有效基频取中位数（抗离群）
    var validP = pitches.filter(function (p) { return p >= 70 && p <= 500; }).sort(function (a, b) { return a - b; });
    var medP = validP.length ? validP[Math.floor(validP.length / 2)] : 0;

    // 明暗：有声帧平均过零率
    var vz = [];
    for (var i = 0; i < rmss.length; i++) if (rmss[i] >= th) vz.push(zcrs[i]);
    var meanZ = vz.length ? vz.reduce(function (a, b) { return a + b; }, 0) / vz.length : 0.1;
    var bright = Math.max(0, Math.min(1, (meanZ - 0.01) / 0.14));

    // 节奏活跃度：RMS 帧间变化量（起伏越大越"活泼"）
    var flux = 0, cnt = 0;
    for (var i = 1; i < rmss.length; i++) { flux += Math.abs(rmss[i] - rmss[i - 1]); cnt++; }
    var activity = cnt ? Math.min(1, flux / cnt / (maxR * 0.12 + 1e-6)) : 0.3;

    // 映射到朗读参数
    // 音高：130Hz→0.8, 220Hz→1.1, 330Hz→1.5（ clamping 0.5~2）
    var pitch = medP ? clampNum(0.6 + (medP - 90) / 300, 0.5, 2, 1) : 1.0;
    // 语速：越活跃/明亮越快
    var rate = clampNum(0.9 + activity * 0.35 + bright * 0.1, 0.6, 1.8, 1.0);
    var vol = clampNum(0.85 + Math.min(0.15, meanR * 2), 0.5, 1, 0.95);
    // 男女声偏好：中位音高偏高且偏明亮→女声
    var genderPref = medP ? (medP > 210 || bright > 0.55 ? 1 : 2) : 0;
    return {
      pitch: +pitch.toFixed(2), rate: +rate.toFixed(2), vol: +vol.toFixed(2),
      genderPref: genderPref, medP: Math.round(medP), bright: +bright.toFixed(2)
    };
  }

  function bindStyle() {
    if (!synth) return;
    // 预设点击
    $("#presetRow").addEventListener("click", function (e) {
      var b = e.target.closest("[data-preset]");
      if (!b) return;
      var key = b.getAttribute("data-preset"), p = PRESETS[key];
      if (!p) return;
      applyStyle(p, key);
    });
    // 导入音频 → 提取风格
    $("#styleFile").addEventListener("change", async function (e) {
      var f = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!f) return;
      $("#ttsNote").textContent = "正在分析「" + f.name + "」的声音特征…";
      try {
        var ab = await readAB(f);
        var buf = await decodeAB(ab);
        var st = extractStyle(buf);
        if (!st) { $("#ttsNote").textContent = "这段音频太安静或太短，换一段声音清楚（≥3 秒）的试试"; return; }
        var id = "s" + Date.now().toString(36);
        var label = f.name.replace(/\.[^.]+$/, "").slice(0, 10) || "我的风格";
        customStyles.unshift({ id: id, label: label, rate: st.rate, pitch: st.pitch, vol: st.vol, genderPref: st.genderPref });
        if (customStyles.length > 8) customStyles.length = 8;
        saveStyles(customStyles);
        renderChips();
        applyStyle(customStyles[0], id);
        $("#ttsNote").textContent = "已从「" + label + "」学到风格（音高≈" + st.medP + "Hz），朗读参数已调整";
      } catch (err) {
        $("#ttsNote").textContent = "分析失败：" + ((err && err.message) || "格式不支持，请用 mp3 / wav") ;
      }
    });
    // 风格 chip：点主体应用，点 ✕ 删除
    $("#styleChips").addEventListener("click", function (e) {
      var del = e.target.closest("[data-delsid]");
      if (del) {
        var did = del.getAttribute("data-delsid");
        customStyles = customStyles.filter(function (s) { return s.id !== did; });
        saveStyles(customStyles);
        if (curStyleKey === did) { curStyleKey = "default"; applyStyle(PRESETS.default, "default"); }
        renderChips();
        return;
      }
      var chip = e.target.closest("[data-sid]");
      if (chip) {
        var sid = chip.getAttribute("data-sid");
        for (var i = 0; i < customStyles.length; i++) {
          if (customStyles[i].id === sid) { applyStyle(customStyles[i], sid); break; }
        }
      }
    });
    renderChips();
    // 默认高亮"默认"预设，但不主动改滑块（保留页面初始值）
    var dp = $("#presetRow").querySelector('[data-preset="default"]');
    if (dp) dp.classList.add("active");
  }

  /* ============================================================
     四、语音转文字
     ============================================================ */
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var recog = null;
  var asrText = "";
  var asrRunning = false;

  function bindAsr() {
    var btn = $("#asrBtn"), live = $("#asrLive"), state = $("#asrState");
    if (!SR) {
      btn.disabled = true;
      state.textContent = "不支持";
      $("#asrWarn").textContent = "当前浏览器不支持语音识别，请用电脑版 Edge 或 Chrome 打开（手机浏览器多数不支持）。";
      live.textContent = "语音识别不可用";
      live.classList.add("placeholder");
      return;
    }
    // 没有麦克风权限时也能点，点击时由浏览器弹出授权
    btn.addEventListener("click", function () {
      if (asrRunning) { stopAsr(); return; }
      startAsr();
    });
    $("#asrClear").addEventListener("click", function () {
      asrText = "";
      live.textContent = "点击开始识别后，你说的话会显示在这里…";
      live.classList.add("placeholder");
      $("#asrToTts").disabled = true;
    });
    $("#asrToTts").addEventListener("click", function () {
      if (!asrText.trim()) return;
      $("#ttsText").value = asrText;
      $("#ttsText").scrollIntoView({ behavior: "smooth", block: "center" });
      $("#ttsNote").textContent = "已把识别的文字送到朗读框，点「开始朗读」即可听";
    });
  }

  function startAsr() {
    var live = $("#asrLive"), state = $("#asrState"), warn = $("#asrWarn");
    warn.textContent = "";
    try {
      recog = new SR();
    } catch (e) {
      warn.textContent = "无法启动识别：" + e.message;
      return;
    }
    recog.lang = "zh-CN";
    recog.continuous = true;      // 连续识别，说多句不中断
    recog.interimResults = true;  // 实时显示未确定的字

    recog.onstart = function () {
      asrRunning = true;
      state.textContent = "聆听中…";
      $("#asrBtn").textContent = "■ 停止识别";
      $("#asrMic").classList.add("listening");
      live.classList.remove("placeholder");
      if (!asrText) live.textContent = "";
    };
    recog.onresult = function (event) {
      var finalTxt = "", interimTxt = "";
      for (var i = event.resultIndex; i < event.results.length; i++) {
        var r = event.results[i], seg = r[0].transcript;
        if (r.isFinal) finalTxt += seg;
        else interimTxt += seg;
      }
      if (finalTxt) asrText += finalTxt;
      live.textContent = asrText + interimTxt;
      if (asrText.trim()) $("#asrToTts").disabled = false;
    };
    recog.onerror = function (e) {
      var msg = "";
      switch (e.error) {
        case "not-allowed": msg = "麦克风权限被拒绝，请在浏览器地址栏允许麦克风后重试"; break;
        case "no-speech": msg = "没有听到说话，再靠近麦克风试试"; break;
        case "network": msg = "识别服务需要联网，当前网络可能连不上（国内网络偶发），请检查网络后重试"; break;
        case "audio-capture": msg = "找不到麦克风设备"; break;
        case "aborted": msg = ""; break;
        default: msg = "识别出错：" + e.error;
      }
      if (msg) warn.textContent = msg;
    };
    recog.onend = function () {
      // continuous 模式被浏览器自动结束后，若仍在运行态则重启，保持"一直在听"
      if (asrRunning) {
        try { recog.start(); } catch (e) { stopAsr(); }
      }
    };
    try {
      recog.start();
    } catch (e) {
      warn.textContent = "启动识别失败：" + e.message;
      asrRunning = false;
    }
  }

  function stopAsr() {
    asrRunning = false;
    if (recog) { try { recog.stop(); } catch (e) {} }
    $("#asrState").textContent = asrText.trim() ? "已完成" : "未开始";
    $("#asrBtn").textContent = "🎙 开始识别";
    $("#asrMic").classList.remove("listening");
  }

  /* ============================================================
     启动
     ============================================================ */
  document.addEventListener("DOMContentLoaded", function () {
    bindTts();
    bindStyle();
    bindAsr();
  });
})();
