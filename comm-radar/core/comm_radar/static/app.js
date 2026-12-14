// comm-radar: tăng cường tiến dần. Không có JS thì mọi form vẫn POST và chuyển trang như cũ.
(() => {
  "use strict";

  // ---------- service worker (chỉ chạy trên HTTPS hoặc localhost) ----------
  if ("serviceWorker" in navigator && window.isSecureContext) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  // ---------- thông báo nhỏ ----------
  let toastTimer;
  function toast(text, bad) {
    if (!text) return;
    document.querySelectorAll(".toast").forEach((t) => t.remove());
    const el = document.createElement("div");
    el.className = "toast" + (bad ? " bad" : "");
    el.setAttribute("role", "status");
    el.textContent = text;
    document.body.appendChild(el);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 300); }, 2600);
  }
  const flash = document.querySelector("[data-flash]");
  if (flash) {
    toast(flash.dataset.flash);
    const url = new URL(location.href);
    url.searchParams.delete("msg");
    history.replaceState(null, "", url.pathname + (url.search || "") + url.hash);
  }

  const buzz = () => { if (navigator.vibrate) navigator.vibrate(12); };

  function bumpBadge(name, delta) {
    document.querySelectorAll(`[data-badge="${name}"]`).forEach((b) => {
      const n = Math.max(0, (parseInt(b.textContent, 10) || 0) + delta);
      b.textContent = String(n);
      b.classList.toggle("hidden", n === 0);
    });
  }

  function removeCard(card) {
    const wrap = card.closest(".swipe-wrap") || card;
    wrap.style.height = wrap.offsetHeight + "px";   // CSSOM (không phải thuộc tính style inline) — CSP cho phép
    wrap.classList.add("leaving");
    setTimeout(() => {
      const list = wrap.parentElement;
      wrap.remove();
      if (list && list.querySelector("[data-empty]") && !list.querySelector(".card")) {
        list.querySelector("[data-empty]").classList.remove("hidden");
      }
    }, 300);
  }

  // ---------- gửi form bằng fetch ----------
  async function submit(form, submitter) {
    const data = new FormData(form);
    if (submitter && submitter.name) data.append(submitter.name, submitter.value);
    form.querySelectorAll("button").forEach((b) => (b.disabled = true));
    try {
      const r = await fetch(form.getAttribute("action") || location.pathname, {   // form.action bị <input name="action"> che
        method: "POST", body: new URLSearchParams(data), credentials: "same-origin",
        headers: { "x-requested-with": "fetch", accept: "application/json" },
      });
      if (r.status === 401) {   // phiên hết hạn / đã đăng xuất ở nơi khác → về form đăng nhập
        location.href = "/login?next=" + encodeURIComponent(location.pathname + location.search);
        return;
      }
      const res = r.headers.get("content-type")?.includes("json") ? await r.json() : { ok: false, msg: await r.text() };
      buzz();
      toast(res.msg || (r.ok ? "Xong" : "Lỗi"), !res.ok);
      if (res.ok && form.hasAttribute("data-toggle")) {   // công tắc nhanh: đổi trạng thái nút, không tải lại
        const b = form.querySelector("button"), on = !!res.value;
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", String(on));
        form.querySelector("[name=value]").value = on ? "0" : "1";
        return;
      }
      const card = form.closest("[data-card]");
      if (!res.ok && card) { card.style.transform = ""; card.style.opacity = ""; }
      if (res.ok && card) {
        if (card.dataset.removeOn && (card.dataset.removeOn === "*" || card.dataset.removeOn.split(" ").includes(res.status || ""))) {
          removeCard(card);
          if (card.dataset.badge) bumpBadge(card.dataset.badge, -1);
          setTimeout(updatePicks, 320);
          return;
        }
        location.reload(); return;
      }
      if (res.ok && form.dataset.after === "reload") location.reload();
    } catch (e) {
      toast("Mất kết nối — thử lại", true);
    } finally {
      form.querySelectorAll("button").forEach((b) => (b.disabled = false));
    }
  }
  document.addEventListener("submit", (ev) => {
    const form = ev.target;
    if (!(form instanceof HTMLFormElement) || form.method.toLowerCase() !== "post" || !form.hasAttribute("data-ajax")) return;
    ev.preventDefault();
    submit(form, ev.submitter);
  });

  // ---------- vuốt thẻ: phải = Nhận, trái = Bỏ ----------
  document.querySelectorAll(".swipe[data-card]").forEach((card) => {
    const bg = card.parentElement.querySelector(".swipe-bg");
    let x0 = 0, y0 = 0, dx = 0, active = false, locked = false, id = null;
    const width = () => card.offsetWidth || 1;
    card.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" || e.target.closest("button, input, select, summary, label")) return;
      x0 = e.clientX; y0 = e.clientY; dx = 0; active = true; locked = false; id = e.pointerId;
    });
    card.addEventListener("pointermove", (e) => {
      if (!active || e.pointerId !== id) return;
      const mx = e.clientX - x0, my = e.clientY - y0;
      if (!locked) {
        if (Math.abs(my) > 10 && Math.abs(my) > Math.abs(mx)) { active = false; return; }
        if (Math.abs(mx) < 10) return;
        locked = true; card.setPointerCapture(id); card.classList.add("dragging");
      }
      dx = mx;
      card.style.transform = `translateX(${dx}px) rotate(${dx / 40}deg)`;
      bg.classList.toggle("right", dx > 0);
      bg.classList.toggle("left", dx < 0);
    });
    const end = () => {
      if (!active) return;
      active = false; card.classList.remove("dragging");
      const ratio = dx / width();
      const menu = ratio < -0.35 && !card.querySelector("form[data-swipe=left]") ? card.querySelector("details[data-swipe=left]") : null;
      if (menu) {   // vuốt trái: mở menu chọn lý do bỏ (trích sai / không phải của tôi / trùng / không cần)
        card.style.transform = "";
        bg.classList.remove("left", "right");
        menu.open = true;
        menu.scrollIntoView({ block: "nearest", behavior: "smooth" });
        return;
      }
      const form = ratio > 0.35 ? card.querySelector("form[data-swipe=right]") : ratio < -0.35 ? card.querySelector("form[data-swipe=left]") : null;
      if (form) {
        card.style.transform = `translateX(${Math.sign(dx) * width() * 1.2}px)`;
        card.style.opacity = "0";
        submit(form, form.querySelector("button"));
      } else {
        card.style.transform = "";
        bg.classList.remove("left", "right");
      }
    };
    card.addEventListener("pointerup", end);
    card.addEventListener("pointercancel", end);
  });

  // ---------- quay lại app sau một lúc → tải lại cho tươi ----------
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (hiddenAt && Date.now() - hiddenAt > 60000 && document.body.dataset.autoreload === "1"
        && !document.activeElement?.matches("input, select, textarea")) location.reload();
  });

  // ---------- chọn nhiều (trang Chat) ----------
  const bar = document.querySelector("[data-bulkbar]");
  function updatePicks() {
    if (!bar) return;
    const n = document.querySelectorAll(".pick:checked").length;
    bar.querySelector("[data-pick-count]").textContent = String(n);
    bar.querySelectorAll("button[form]").forEach((b) => (b.disabled = n === 0));
    const all = document.querySelectorAll(".pick");
    bar.querySelector("[data-pick-all]").textContent = all.length && n === all.length ? "Bỏ chọn" : "Chọn tất cả";
  }
  if (bar) {
    document.addEventListener("change", (e) => { if (e.target.matches(".pick")) updatePicks(); });
    bar.querySelector("[data-pick-all]").addEventListener("click", () => {
      const all = [...document.querySelectorAll(".pick")];
      const on = !all.every((c) => c.checked);
      all.forEach((c) => (c.checked = on));
      updatePicks();
    });
    updatePicks();
  }

  // ---------- ô lọc danh sách trên trang (Người liên hệ, Thêm người / chat) ----------
  // Lọc ngay khi gõ, không dấu cũng khớp, mọi từ gõ vào đều phải có ("hai ha" khớp "Hải Hà").
  const fold = (s) => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[đĐ]/g, "d").toLowerCase();
  document.querySelectorAll("input[data-filter]").forEach((input) => {
    const box = document.getElementById(input.dataset.filter);
    if (!box) return;
    const items = [...box.querySelectorAll("[data-filter-item]")].map((el) => ({ el, text: fold(el.dataset.filterText || el.textContent) }));
    const empty = document.querySelector(`[data-filter-empty="${input.dataset.filter}"]`);
    input.closest("[data-filter-box]")?.classList.remove("hidden");
    const untilTyped = input.hasAttribute("data-filter-until-typed");
    const run = () => {
      const words = fold(input.value).split(/\s+/).filter(Boolean);
      let shown = 0;
      items.forEach(({ el, text }) => {
        const ok = (words.length || !untilTyped ? words.every((w) => text.includes(w)) : el.hasAttribute("data-filter-keep"))
          || (untilTyped && !!el.querySelector("input:checked")); // đã tick thì luôn hiện, để thấy mình sắp gộp ai
        el.classList.toggle("hidden", !ok);
        if (ok) shown++;
      });
      if (empty) empty.classList.toggle("hidden", shown > 0 || !words.length);
    };
    input.addEventListener("input", run);
    if (untilTyped) box.addEventListener("change", run);
    // Enter trong ô lọc không gửi form chứa nó (trang Nhắc tin: form Lưu)
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); input.blur(); } });
    if (input.value || untilTyped) run();
  });

  // nút làm mới trên thanh trên
  document.querySelectorAll("[data-refresh]").forEach((b) => b.addEventListener("click", () => location.reload()));
  // chip lọc tự gửi khi đổi select
  document.querySelectorAll("select[data-autosubmit]").forEach((s) => s.addEventListener("change", () => s.form.submit()));
})();
