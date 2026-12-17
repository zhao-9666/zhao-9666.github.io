/* ============================================================
   game.js —— 横版小游戏「音控跳跳乐」
   控制方式：① 按钮蓄力（按住越久跳越高）② 声音音量（越大跳越高）
   玩法：人物自动向前跑，柱子从右向左掠过（镜头跟随）；
         跳到柱子上得分，难度随分数渐进并在临界点封顶。
   ============================================================ */
(function () {
  "use strict";

  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var KEY = "aiSingerJumpBest_v1";
  var W = 960, H = 360;
  var GROUND = 332;
  var HERO_X = 170;   // 角色固定在屏幕的 x（镜头跟随）
  var VX = 198;       // 角色世界水平速度
  var G = 1500;

  var canvas = $("#gameCanvas");
  if (!canvas) return;
  var g = canvas.getContext("2d");

  /* ---------------- 状态 ---------------- */
  var state = "idle";          // idle | playing | over
  var mode = "button";         // button | voice
  var char = "singer";         // singer | cat | bot
  var hero = { x: 0, foot: 250, vy: 0, grounded: true };
  var cameraX = -HERO_X;
  var pillars = [];
  var pid = 0;
  var score = 0, landed = 0, combo = 0;
  var best = +(localStorage.getItem(KEY) || 0);
  var lastT = 0, raf = 0;
  var coyote = 0;              // 土狼时间：离开柱子后的起跳宽限
  var gapFactor = 1;           // 当前间距波动系数（让柱子间距忽近忽远）

  // 蓄力
  var charging = false, chargeT = 0, charge = 0;
  // 声音
  var audioCtx = null, analyser = null, micStream = null, dataArr = null, voiceArmed = true;

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function lerp(a, b, t) { return a + (b - a) * t; }

  /* ---------------- 难度曲线（临界封顶） ---------------- */
  function diff() {
    var t = clamp(landed / 60, 0, 1); // 60 根柱子后到达临界
    return {
      w: lerp(140, 72, t),          // 落脚面积：大 → 小（下限 72）
      gap: lerp(62, 118, t),        // 柱子间距：小 → 大（上限 118）
      dh: lerp(8, 48, t),           // 高低差：小 → 大（上限 48）
      gain: Math.min(10 + Math.floor(landed / 5) * 2, 40) // 分数随进程增加，封顶 40
    };
  }

  // 间距节奏化：相邻柱子一大一小交替 + 轻微抖动，让"忽远忽近"一眼可见；振幅封顶保证跳得过
  function nextGap(d) {
    var wave = (pid % 2 === 0) ? 1.16 : 0.84;             // 大 / 小交替
    var jitter = 1 + (Math.random() * 2 - 1) * 0.08;      // ±8% 抖动，避免呆板
    return d.gap * wave * jitter;
  }

  function makePillar(x, top, w) {
    return { id: ++pid, x: x, w: w, top: clamp(top, 165, 285), scored: false };
  }

  function reset() {
    score = 0; landed = 0; combo = 0; pid = 0;
    pillars = [];
    var d = diff();
    var firstW = d.w + 90;               // 第一根特别宽，起跳从容
    pillars.push(makePillar(-firstW / 2, 250, firstW));
    var x = -firstW / 2 + firstW + nextGap(d);
    pillars.push(makePillar(x, 250, d.w));
    x += d.w + nextGap(d);
    pillars.push(makePillar(x, 250, d.w));
    hero.x = 0; hero.foot = 250; hero.vy = 0; hero.grounded = true;
    cameraX = hero.x - HERO_X;
    charging = false; charge = 0; chargeT = 0;
    coyote = 0;
    $("#curScore").textContent = "0";
    draw();
  }

  function start() {
    reset();
    state = "playing";
    $("#overlay").hidden = true;
    $("#overOverlay").hidden = true;
    $("#startBtn").disabled = false;
    $("#jumpBtn").disabled = false;
    lastT = performance.now();
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(loop);
  }

  function gameOver() {
    state = "over";
    charging = false;
    if (score > best) {
      best = score;
      localStorage.setItem(KEY, String(best));
    }
    $("#finalScore").textContent = score;
    $("#finalBest").textContent = best;
    $("#bestLabel").textContent = "最高 " + best;
    $("#overOverlay").hidden = false;
    draw();
  }

  /* ---------------- 跳跃 ---------------- */
  function jump(power) {
    if (state !== "playing" || (!hero.grounded && coyote <= 0)) return;
    var p = clamp(power, 0, 1);
    hero.vy = -lerp(680, 920, p);
    hero.grounded = false;
    coyote = 0;
    combo = 0;
    beep(520 + p * 260, 0.07);
  }

  function beep(freq, dur) {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      var ac = audioCtx || new AC();
      if (ac.state === "suspended") ac.resume();
      var o = ac.createOscillator(), gn = ac.createGain();
      o.type = "sine"; o.frequency.value = freq;
      gn.gain.setValueAtTime(0.08, ac.currentTime);
      gn.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + dur);
      o.connect(gn); gn.connect(ac.destination);
      o.start(); o.stop(ac.currentTime + dur + 0.01);
    } catch (e) { /* 音效失败不影响游戏 */ }
  }

  /* ---------------- 主循环 ---------------- */
  function loop(now) {
    if (state !== "playing") return;
    var dt = Math.min((now - lastT) / 1000, 0.033);
    lastT = now;
    update(dt);
    draw();
    raf = requestAnimationFrame(loop);
  }

  function gainScore(p) {
    if (p.scored) return;
    p.scored = true;
    landed++;
    combo++;
    score += diff().gain;
    $("#curScore").textContent = score;
    beep(760 + Math.min(combo, 8) * 40, 0.05);
  }

  function update(dt) {
    var d = diff();

    // 站在柱子上时完全静止；只有起跳后（空中）才向前飞
    if (!hero.grounded) hero.x += VX * dt;
    cameraX = hero.x - HERO_X;

    // 补充柱子（世界坐标固定在角色前方）
    var last = pillars[pillars.length - 1];
    if (last.x + last.w < cameraX + W + 120) {
      var top = last.top + (Math.random() * 2 - 1) * d.dh;
      pillars.push(makePillar(last.x + last.w + nextGap(d), top, d.w));
    }
    // 回收离开镜头的柱子
    while (pillars.length > 3 && pillars[0].x + pillars[0].w < cameraX - 60) pillars.shift();

    // 蓄力（按钮模式）
    if (charging) {
      chargeT += dt;
      charge = clamp(chargeT / 0.9, 0, 1);
      $("#powerFill").style.width = Math.round(charge * 100) + "%";
    }

    // 站立判定
    if (hero.grounded) {
      var stand = null;
      for (var i = 0; i < pillars.length; i++) {
        var p = pillars[i];
        if (hero.x >= p.x - 3 && hero.x <= p.x + p.w + 3) { stand = p; break; }
      }
      if (!stand) {
        hero.grounded = false;
        hero.vy = 0;
        coyote = 0.13; // 130ms 宽限
      } else {
        coyote = 0.13;
        hero.foot = stand.top;
        gainScore(stand);
      }
    }

    if (!hero.grounded) {
      if (coyote > 0) coyote -= dt;
      var prev = hero.foot;
      hero.vy += G * dt;
      hero.foot += hero.vy * dt;

      // 下落时着陆检测
      if (hero.vy > 0) {
        for (var i = 0; i < pillars.length; i++) {
          var p = pillars[i];
          if (prev <= p.top + 2 && hero.foot >= p.top &&
              hero.x >= p.x - 2 && hero.x <= p.x + p.w + 2) {
            hero.foot = p.top;
            hero.vy = 0;
            hero.grounded = true;
            gainScore(p);
            break;
          }
        }
      }
      if (hero.foot > GROUND + 60) { gameOver(); return; }
    }
  }

  /* ---------------- 绘制 ---------------- */
  function roundRect(x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }

  function drawHero(x, foot, type) {
    g.save();
    g.translate(x, foot);
    g.save(); g.scale(1, 0.24);
    g.beginPath(); g.arc(0, 10 / 0.24, 20, 0, Math.PI * 2);
    g.fillStyle = "rgba(92,62,180,.16)"; g.fill(); g.restore();

    if (type === "cat") {
      g.fillStyle = "#6b4ee6";
      g.beginPath(); g.moveTo(-15, -40); g.lineTo(-21, -58); g.lineTo(-4, -46); g.fill();
      g.beginPath(); g.moveTo(15, -40); g.lineTo(21, -58); g.lineTo(4, -46); g.fill();
      g.fillStyle = "#fff"; g.strokeStyle = "#6b4ee6"; g.lineWidth = 2.5;
      g.beginPath(); g.arc(0, -33, 19, 0, Math.PI * 2); g.fill(); g.stroke();
      g.fillStyle = "#33255e";
      g.beginPath(); g.arc(-7, -35, 3, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.arc(7, -35, 3, 0, Math.PI * 2); g.fill();
      g.strokeStyle = "#33255e"; g.lineWidth = 2;
      g.beginPath(); g.arc(0, -28, 5, 0.15, Math.PI - 0.15); g.stroke();
      g.fillStyle = "#8f72ff";
      roundRect(-13, -16, 26, 16, 8); g.fill();
    } else if (type === "bot") {
      g.strokeStyle = "#5a3fd6"; g.lineWidth = 2.5;
      g.beginPath(); g.moveTo(0, -58); g.lineTo(0, -50); g.stroke();
      g.fillStyle = "#ffd76e"; g.beginPath(); g.arc(0, -61, 4, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#8f72ff"; roundRect(-22, -51, 44, 34, 12); g.fill();
      g.fillStyle = "#1f1740"; roundRect(-17, -46, 34, 24, 9); g.fill();
      g.fillStyle = "#7ee0ff";
      g.beginPath(); g.arc(-8, -34, 5, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.arc(8, -34, 5, 0, Math.PI * 2); g.fill();
      g.fillRect(-6, -24, 12, 3);
      g.fillStyle = "#6b4ee6"; roundRect(-15, -18, 30, 18, 8); g.fill();
    } else {
      g.fillStyle = "#7c5cff";
      roundRect(-12, -17, 24, 17, 8); g.fill();
      g.fillStyle = "#ffe3d2";
      g.beginPath(); g.arc(0, -35, 17, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#5a3fd6";
      g.beginPath(); g.ellipse(0, -49, 24, 7, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#8f72ff";
      g.beginPath(); g.ellipse(0, -52, 22, 8, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#ffd76e";
      g.beginPath(); g.arc(0, -61, 4, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#33255e";
      g.beginPath(); g.arc(-6, -35, 3, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.arc(6, -35, 3, 0, Math.PI * 2); g.fill();
      g.strokeStyle = "#33255e"; g.lineWidth = 2;
      g.beginPath(); g.arc(0, -29, 4, 0.15, Math.PI - 0.15); g.stroke();
      g.strokeStyle = "#33255e"; g.lineWidth = 3;
      g.beginPath(); g.moveTo(14, -26); g.lineTo(19, -42); g.stroke();
      g.fillStyle = "#33255e"; g.beginPath(); g.arc(20, -45, 5, 0, Math.PI * 2); g.fill();
    }
    g.restore();
  }

  function draw() {
    var sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, "#efe6ff");
    sky.addColorStop(0.65, "#e2d4ff");
    sky.addColorStop(1, "#d3dcff");
    g.fillStyle = sky; g.fillRect(0, 0, W, H);

    // 背景流光
    var t = performance.now() / 1000;
    for (var i = 0; i < 3; i++) {
      var bx = ((t * 22 + i * 380) % (W + 400)) - 200;
      var lg = g.createLinearGradient(bx, 0, bx + 180, H);
      lg.addColorStop(0, "rgba(255,255,255,0)");
      lg.addColorStop(0.5, "rgba(255,255,255,.22)");
      lg.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = lg;
      g.save(); g.translate(bx, 0); g.transform(1, 0, -0.5, 1, 0, 0);
      g.fillRect(0, 0, 180, H); g.restore();
    }

    g.fillStyle = "rgba(124,92,255,.08)"; g.fillRect(0, GROUND, W, H - GROUND);
    g.strokeStyle = "rgba(124,92,255,.35)"; g.lineWidth = 2;
    g.beginPath(); g.moveTo(0, GROUND); g.lineTo(W, GROUND); g.stroke();

    pillars.forEach(function (p) {
      var sx = p.x - cameraX;
      if (sx > W + 20 || sx + p.w < -20) return;
      var grad = g.createLinearGradient(0, p.top, 0, GROUND);
      grad.addColorStop(0, "#9a7dff");
      grad.addColorStop(1, "#6b4ee6");
      g.fillStyle = grad;
      roundRect(sx, p.top, p.w, GROUND - p.top, 7); g.fill();
      g.fillStyle = "rgba(255,255,255,.5)";
      roundRect(sx + 3, p.top + 2, p.w - 6, 6, 3); g.fill();
    });

    drawHero(HERO_X, hero.foot, char);

    g.fillStyle = "#4a3aa0";
    g.font = "600 22px 'PingFang SC','Microsoft YaHei',sans-serif";
    g.fillText("分数 " + score, 20, 36);
    g.font = "14px 'PingFang SC','Microsoft YaHei',sans-serif";
    g.fillStyle = "#7a6fae";
    g.fillText("最高 " + best + (mode === "voice" ? " · 声音模式" : " · 按钮模式"), 20, 58);
  }

  /* ---------------- 控制 ---------------- */
  function chargeStart() {
    if (state !== "playing" || mode !== "button") return;
    if (!hero.grounded && coyote <= 0) return;
    charging = true; chargeT = 0; charge = 0;
  }
  function chargeEnd() {
    if (!charging) return;
    charging = false;
    jump(charge);
    $("#powerFill").style.width = "0%";
  }

  function bindUI() {
    $("#startBtn").addEventListener("click", start);
    $("#retryBtn").addEventListener("click", start);

    var jb = $("#jumpBtn");
    jb.addEventListener("pointerdown", function (e) { e.preventDefault(); chargeStart(); });
    jb.addEventListener("pointerup", chargeEnd);
    jb.addEventListener("pointercancel", chargeEnd);
    jb.addEventListener("pointerleave", function () { if (charging) chargeEnd(); });

    document.addEventListener("keydown", function (e) {
      if (e.code === "Space" && state === "playing" && mode === "button") {
        e.preventDefault();
        if (!e.repeat) chargeStart();
      }
    });
    document.addEventListener("keyup", function (e) {
      if (e.code === "Space" && mode === "button") { e.preventDefault(); chargeEnd(); }
    });

    $$(".seg-btn").forEach(function (b) {
      b.addEventListener("click", function () {
        mode = b.getAttribute("data-mode");
        $$(".seg-btn").forEach(function (x) { x.classList.remove("on"); });
        b.classList.add("on");
        $("#jumpBtn").hidden = mode === "voice";
        $("#voiceBox").hidden = mode !== "voice";
        $("#mouseHint").textContent = mode === "voice"
          ? "声音模式：张嘴发声或拍手，声音越响跳得越高（需允许麦克风）"
          : "按钮模式：按住蓄力，松开起跳；也可以按空格键";
        draw();
      });
    });

    $$(".char-btn").forEach(function (b) {
      b.addEventListener("click", function () {
        char = b.getAttribute("data-char");
        $$(".char-btn").forEach(function (x) { x.classList.remove("on"); });
        b.classList.add("on");
        draw();
      });
    });

    $("#micBtn").addEventListener("click", async function () {
      if (micStream) {
        micStream.getTracks().forEach(function (t) { t.stop(); });
        micStream = null; analyser = null;
        $("#micBtn").textContent = "启用麦克风";
        $("#micBtn").classList.remove("on");
        return;
      }
      try {
        micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        var AC = window.AudioContext || window.webkitAudioContext;
        audioCtx = new AC();
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 1024;
        audioCtx.createMediaStreamSource(micStream).connect(analyser);
        dataArr = new Uint8Array(analyser.fftSize);
        $("#micBtn").textContent = "关闭麦克风";
        $("#micBtn").classList.add("on");
        watchVoice();
      } catch (e) {
        $("#voiceStatus").textContent = "麦克风不可用：" + e.message;
      }
    });
  }

  function watchVoice() {
    if (!analyser) return;
    analyser.getByteTimeDomainData(dataArr);
    var sum = 0;
    for (var i = 0; i < dataArr.length; i++) {
      var v = (dataArr[i] - 128) / 128;
      sum += v * v;
    }
    var rms = Math.sqrt(sum / dataArr.length);
    var lv = clamp(rms / 0.32, 0, 1);
    $("#voiceFill").style.width = Math.round(lv * 100) + "%";
    $("#voiceStatus").textContent = rms < 0.02 ? "安静中…" : "音量 " + Math.round(lv * 100) + "%";

    if (state === "playing") {
      if (rms < 0.028) voiceArmed = true;
      if (voiceArmed && rms > 0.075 && (hero.grounded || coyote > 0)) {
        voiceArmed = false;
        jump(lv);
      }
    }
    requestAnimationFrame(watchVoice);
  }

  document.addEventListener("DOMContentLoaded", function () {
    bindUI();
    $("#bestLabel").textContent = "最高 " + best;
    reset();
  });
})();
