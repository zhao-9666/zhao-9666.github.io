/* ============================================================
   app.js —— 历程页交互
   手风琴：同一章节内一次只展开一个面板（纯增强，无 JS 也能用）
   ============================================================ */
(function () {
  "use strict";

  var toastTimer = null;
  function toast(msg) {
    var el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, 2000);
  }

  document.addEventListener("DOMContentLoaded", function () {
    var chapters = document.querySelectorAll(".chapter");
    chapters.forEach(function (ch) {
      var folds = ch.querySelectorAll("details.fold");
      folds.forEach(function (f) {
        f.addEventListener("toggle", function () {
          if (!f.open) return;
          folds.forEach(function (other) {
            if (other !== f) other.open = false;
          });
        });
      });
    });

    // 首次进入给个轻提示（只在可交互展开面板时）
    if (document.querySelectorAll("details.fold").length) {
      setTimeout(function () { toast("🍁 点击任意面板，展开看我的制作经历"); }, 700);
    }
  });
})();
