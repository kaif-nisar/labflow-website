/* ==========================================================================
   LabFlow — booking cancel / delete / restore dialogs (shared UI)
   Used by All Cases (⋮ menu) and Cancelled Bookings.

   window.LabflowBookingCancel.open({ bookingId, mode?: "cancel"|"delete", onDone })
   window.LabflowBookingCancel.deleteCancelled({ bookings: [{bookingId, patientName}], onDone })
   window.LabflowBookingCancel.restore({ bookings: [{bookingId, patientName, refundAmount, previousStatus}], onDone })
   window.LabflowBookingCancel.toast(message, { type, actionLabel, onAction, duration })

   Safety: two steps (review → confirm), the confirm button arms after a short
   delay, and permanent delete needs the booking number typed + a checkbox.
   ========================================================================== */
(function () {
    "use strict";
    if (window.LabflowBookingCancel) return;

    const API = `${window.BASE_URL || window.location.origin}/api/v1/user`;
    const REASONS = ["Patient request", "Duplicate booking", "Wrong tests selected", "Sample rejected", "Payment issue"];
    const ARM_CANCEL_MS = 1500;
    const ARM_DELETE_MS = 3000;
    const UNDO_MS = 10000;

    /* ---------------- styles ---------------- */
    const CSS = `
.lbc-overlay{position:fixed;inset:0;z-index:2147483600;display:flex;align-items:flex-start;justify-content:center;padding:6vh 16px 24px;background:rgba(15,23,42,.55);-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px);overflow-y:auto;animation:lbcFade .15s ease-out;font-family:"Segoe UI",Tahoma,Geneva,Verdana,sans-serif}
@keyframes lbcFade{from{opacity:0}to{opacity:1}}
@keyframes lbcRise{from{opacity:0;transform:translateY(10px) scale(.985)}to{opacity:1;transform:none}}
.lbc-modal{width:100%;max-width:620px;background:#fff;color:#0f172a;border-radius:16px;box-shadow:0 30px 70px -15px rgba(15,23,42,.45);border:1px solid #e2e8f0;overflow:hidden;animation:lbcRise .2s ease-out}
.lbc-head{display:flex;align-items:center;gap:12px;padding:16px 20px;border-bottom:1px solid #eef2f6}
.lbc-head-icon{width:38px;height:38px;border-radius:11px;display:flex;align-items:center;justify-content:center;font-size:16px;flex-shrink:0;background:#fff7ed;color:#ea580c}
.lbc-modal.is-danger .lbc-head-icon{background:#fef2f2;color:#dc2626}
.lbc-modal.is-restore .lbc-head-icon{background:#ecfdf5;color:#059669}
.lbc-title{margin:0;font-size:16.5px;font-weight:800;letter-spacing:-.01em}
.lbc-sub{margin:2px 0 0;font-size:12.5px;color:#64748b}
.lbc-close{margin-left:auto;width:32px;height:32px;border:0;border-radius:8px;background:transparent;color:#94a3b8;font-size:18px;cursor:pointer}
.lbc-close:hover{background:#f1f5f9;color:#334155}
.lbc-body{padding:16px 20px;max-height:calc(88vh - 140px);overflow-y:auto}
.lbc-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 20px;border-top:1px solid #eef2f6;background:#f8fafc;flex-wrap:wrap}
.lbc-foot-right{display:flex;gap:8px;margin-left:auto}
.lbc-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:38px;padding:0 16px;border-radius:10px;border:1px solid transparent;font-size:13.5px;font-weight:700;cursor:pointer;font-family:inherit;transition:background .15s,box-shadow .15s,opacity .15s}
.lbc-btn:disabled{opacity:.55;cursor:not-allowed}
.lbc-btn-ghost{background:#fff;border-color:#cbd5e1;color:#334155}
.lbc-btn-ghost:hover:not(:disabled){background:#f1f5f9}
.lbc-btn-warn{background:#ea580c;color:#fff;box-shadow:0 4px 12px rgba(234,88,12,.25)}
.lbc-btn-warn:hover:not(:disabled){background:#c2410c}
.lbc-btn-danger{background:#dc2626;color:#fff;box-shadow:0 4px 12px rgba(220,38,38,.25)}
.lbc-btn-danger:hover:not(:disabled){background:#b91c1c}
.lbc-btn-ok{background:#059669;color:#fff;box-shadow:0 4px 12px rgba(5,150,105,.25)}
.lbc-btn-ok:hover:not(:disabled){background:#047857}
.lbc-loading{display:flex;align-items:center;justify-content:center;gap:10px;padding:40px 0;color:#64748b;font-size:13.5px;font-weight:600}
.lbc-spin{width:18px;height:18px;border:2.5px solid #e2e8f0;border-top-color:#2563eb;border-radius:50%;animation:lbcSpin .7s linear infinite}
@keyframes lbcSpin{to{transform:rotate(360deg)}}
.lbc-patient{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:12px 14px;border:1px solid #e2e8f0;border-radius:12px;background:#f8fafc;margin-bottom:12px}
.lbc-patient-name{font-size:15px;font-weight:800}
.lbc-patient-meta{font-size:12px;color:#64748b;margin-top:2px}
.lbc-amount{font-size:17px;font-weight:800;color:#0f172a;white-space:nowrap;text-align:right}
.lbc-amount small{display:block;font-size:11px;font-weight:600;color:#64748b}
.lbc-chips{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}
.lbc-chip{padding:2px 8px;border-radius:999px;background:#fff;border:1px solid #e2e8f0;font-size:11.5px;font-weight:600;color:#334155}
.lbc-pill{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;text-transform:capitalize;background:#eef2ff;color:#4338ca}
.lbc-pill.is-ready{background:#ecfdf5;color:#047857}
.lbc-section-label{font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:#64748b;margin:14px 0 8px}
.lbc-options{display:grid;gap:10px}
.lbc-option{display:flex;gap:12px;align-items:flex-start;padding:12px 14px;border:2px solid #e2e8f0;border-radius:12px;cursor:pointer;transition:border-color .15s,background .15s;background:#fff}
.lbc-option input{margin-top:3px;width:16px;height:16px;flex-shrink:0;accent-color:#ea580c}
.lbc-option strong{display:flex;align-items:center;gap:7px;font-size:14px}
.lbc-option p{margin:3px 0 0;font-size:12.5px;color:#475569;line-height:1.45}
.lbc-option.is-selected{border-color:#ea580c;background:#fff7ed}
.lbc-option.is-delete input{accent-color:#dc2626}
.lbc-option.is-delete.is-selected{border-color:#dc2626;background:#fef2f2}
.lbc-option.is-disabled{opacity:.5;cursor:not-allowed}
.lbc-retention{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
.lbc-ret{padding:5px 11px;border-radius:999px;border:1px solid #fed7aa;background:#fff;color:#9a3412;font-size:12px;font-weight:700;cursor:pointer;font-family:inherit}
.lbc-ret.is-active{background:#ea580c;border-color:#ea580c;color:#fff}
.lbc-until{margin-top:8px;font-size:12.5px;color:#9a3412;font-weight:600;display:flex;gap:6px;align-items:center}
.lbc-impact{border-radius:12px;padding:11px 14px;font-size:12.8px;line-height:1.55;margin-top:12px;border:1px solid #fde68a;background:#fffbeb;color:#78350f}
.lbc-impact.is-danger{border-color:#fecaca;background:#fef2f2;color:#7f1d1d}
.lbc-impact ul{margin:4px 0 0;padding-left:18px}
.lbc-impact li{margin:2px 0}
.lbc-impact b{font-weight:800}
.lbc-records{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:4px 14px;margin-top:6px}
.lbc-records span{display:flex;justify-content:space-between;gap:8px;font-size:12.3px}
.lbc-reasons{display:flex;flex-wrap:wrap;gap:6px}
.lbc-reason{padding:5px 10px;border-radius:8px;border:1px solid #e2e8f0;background:#fff;font-size:12px;font-weight:600;color:#334155;cursor:pointer;font-family:inherit}
.lbc-reason.is-active{border-color:#2563eb;background:#eff6ff;color:#1d4ed8}
.lbc-textarea,.lbc-input{width:100%;box-sizing:border-box;margin-top:8px;padding:9px 11px;border:1px solid #cbd5e1;border-radius:10px;font-size:13.5px;font-family:inherit;color:#0f172a;background:#fff;resize:vertical}
.lbc-textarea:focus,.lbc-input:focus{outline:none;border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.12)}
.lbc-input.is-valid{border-color:#16a34a;box-shadow:0 0 0 3px rgba(22,163,74,.12)}
.lbc-confirm-hero{text-align:center;padding:6px 4px 2px}
.lbc-confirm-hero .lbc-big-icon{width:56px;height:56px;margin:0 auto 10px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:24px;background:#fff7ed;color:#ea580c}
.lbc-modal.is-danger .lbc-confirm-hero .lbc-big-icon{background:#fef2f2;color:#dc2626}
.lbc-modal.is-restore .lbc-confirm-hero .lbc-big-icon{background:#ecfdf5;color:#059669}
.lbc-confirm-hero h3{margin:0 0 4px;font-size:17px;font-weight:800}
.lbc-confirm-hero p{margin:0;font-size:13px;color:#475569}
.lbc-check{display:flex;gap:9px;align-items:flex-start;margin-top:12px;font-size:12.8px;color:#7f1d1d;font-weight:600;cursor:pointer}
.lbc-check input{margin-top:2px;width:16px;height:16px;accent-color:#dc2626;flex-shrink:0}
.lbc-error{margin-top:12px;padding:10px 12px;border-radius:10px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-size:13px;font-weight:600;display:flex;gap:8px}
.lbc-error[hidden]{display:none}
.lbc-hint{font-size:12px;color:#64748b}
.lbc-bulk-list{max-height:150px;overflow:auto;border:1px solid #e2e8f0;border-radius:10px;margin-top:8px;font-size:12.5px}
.lbc-bulk-list div{display:flex;justify-content:space-between;gap:10px;padding:6px 10px;border-bottom:1px solid #f1f5f9}
.lbc-bulk-list div:last-child{border-bottom:0}
.lbc-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483646;display:flex;align-items:center;gap:12px;min-width:300px;max-width:calc(100vw - 32px);padding:12px 14px 14px;border-radius:12px;background:#0f172a;color:#f8fafc;box-shadow:0 18px 40px rgba(15,23,42,.35);font-family:"Segoe UI",Tahoma,sans-serif;font-size:13.5px;animation:lbcRise .2s ease-out;overflow:hidden}
.lbc-toast i.lbc-toast-icon{color:#34d399}
.lbc-toast.is-error i.lbc-toast-icon{color:#f87171}
.lbc-toast-msg{flex:1;line-height:1.4}
.lbc-toast-action{border:0;border-radius:8px;padding:6px 12px;background:#fbbf24;color:#111827;font-weight:800;cursor:pointer;font-family:inherit;white-space:nowrap}
.lbc-toast-action:disabled{opacity:.6;cursor:wait}
.lbc-toast-x{border:0;background:transparent;color:#94a3b8;font-size:16px;cursor:pointer}
.lbc-toast-bar{position:absolute;left:0;bottom:0;height:3px;background:#fbbf24;width:100%;transform-origin:left;animation:lbcBar linear forwards}
@keyframes lbcBar{from{transform:scaleX(1)}to{transform:scaleX(0)}}
html[data-theme="dark"] .lbc-modal{background:#0f172a;color:#e2e8f0;border-color:#1e293b}
html[data-theme="dark"] .lbc-head,html[data-theme="dark"] .lbc-foot{border-color:#1e293b}
html[data-theme="dark"] .lbc-foot{background:#0b1220}
html[data-theme="dark"] .lbc-patient,html[data-theme="dark"] .lbc-option,html[data-theme="dark"] .lbc-chip,html[data-theme="dark"] .lbc-reason,html[data-theme="dark"] .lbc-btn-ghost,html[data-theme="dark"] .lbc-textarea,html[data-theme="dark"] .lbc-input,html[data-theme="dark"] .lbc-ret{background:#111c2e;border-color:#243147;color:#e2e8f0}
html[data-theme="dark"] .lbc-amount,html[data-theme="dark"] .lbc-patient-name{color:#f1f5f9}
html[data-theme="dark"] .lbc-option.is-selected{background:#2a1708}
html[data-theme="dark"] .lbc-option.is-delete.is-selected{background:#2a0f12}
html[data-theme="dark"] .lbc-impact{background:#2a1f05;border-color:#4d3a0a;color:#fde68a}
html[data-theme="dark"] .lbc-impact.is-danger{background:#2a0f12;border-color:#5b1a20;color:#fecaca}
html[data-theme="dark"] .lbc-confirm-hero p,html[data-theme="dark"] .lbc-option p{color:#94a3b8}
@media (max-width:560px){.lbc-overlay{padding:0;align-items:flex-end}.lbc-modal{border-radius:16px 16px 0 0}.lbc-foot{flex-direction:column-reverse;align-items:stretch}.lbc-foot-right{flex-direction:column-reverse;margin-left:0}.lbc-btn{width:100%}}
`;
    function injectStyles() {
        if (document.getElementById("lbc-styles")) return;
        const style = document.createElement("style");
        style.id = "lbc-styles";
        style.textContent = CSS;
        document.head.appendChild(style);
    }

    /* ---------------- utils ---------------- */
    const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const inr = (n) => `₹${(Number(n) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
    const fmtDate = (d) => new Date(d).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
    const fmtDay = (d) => new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

    async function post(path, body) {
        const response = await fetch(`${API}${path}`, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body || {}),
        });
        let data = {};
        try { data = await response.json(); } catch { data = {}; }
        if (!response.ok || data.success === false) {
            const error = new Error(data.message || (response.status === 403 ? "You don't have permission for this action." : `Request failed (${response.status}).`));
            error.status = response.status;
            error.body = data;
            throw error;
        }
        return data;
    }

    /* ---------------- modal shell ---------------- */
    function createModal({ variant = "warn", icon, title, subtitle }) {
        injectStyles();
        const overlay = document.createElement("div");
        overlay.className = "lbc-overlay";
        overlay.innerHTML = `
            <div class="lbc-modal ${variant === "danger" ? "is-danger" : variant === "restore" ? "is-restore" : ""}" role="dialog" aria-modal="true" aria-labelledby="lbcTitle">
                <div class="lbc-head">
                    <div class="lbc-head-icon"><i class="fa-solid ${icon}"></i></div>
                    <div><h2 class="lbc-title" id="lbcTitle">${esc(title)}</h2><p class="lbc-sub">${subtitle || ""}</p></div>
                    <button type="button" class="lbc-close" aria-label="Close"><i class="fa-solid fa-xmark"></i></button>
                </div>
                <div class="lbc-body"><div class="lbc-loading"><span class="lbc-spin"></span> Loading booking details…</div></div>
                <div class="lbc-foot"></div>
            </div>`;
        document.body.appendChild(overlay);
        const modal = overlay.querySelector(".lbc-modal");
        const state = { busy: false, closed: false, timers: new Set() };

        const close = () => {
            if (state.busy || state.closed) return;
            state.closed = true;
            state.timers.forEach((t) => clearInterval(t));
            document.removeEventListener("keydown", onKey, true);
            overlay.remove();
        };
        const onKey = (event) => {
            if (event.key === "Escape") {
                event.stopPropagation();
                close();
            } else if (event.key === "Tab") {
                const focusables = [...modal.querySelectorAll("button:not(:disabled), input:not(:disabled), textarea, [tabindex='0']")];
                if (!focusables.length) return;
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
            }
        };
        document.addEventListener("keydown", onKey, true);
        overlay.addEventListener("mousedown", (event) => { if (event.target === overlay) close(); });
        modal.querySelector(".lbc-close").addEventListener("click", close);

        return {
            overlay,
            modal,
            body: modal.querySelector(".lbc-body"),
            foot: modal.querySelector(".lbc-foot"),
            setVariant(v) {
                modal.classList.toggle("is-danger", v === "danger");
                modal.classList.toggle("is-restore", v === "restore");
                modal.querySelector(".lbc-head-icon i").className = `fa-solid ${v === "danger" ? "fa-trash-can" : v === "restore" ? "fa-rotate-left" : "fa-ban"}`;
            },
            setTitle(t, sub) {
                modal.querySelector(".lbc-title").textContent = t;
                if (sub !== undefined) modal.querySelector(".lbc-sub").innerHTML = sub;
            },
            setBusy(busy) {
                state.busy = busy;
                modal.querySelectorAll("button, input, textarea").forEach((el) => {
                    if (busy) { el.dataset.lbcWasDisabled = el.disabled ? "1" : ""; el.disabled = true; }
                    else if (el.dataset.lbcWasDisabled !== undefined) { el.disabled = el.dataset.lbcWasDisabled === "1"; delete el.dataset.lbcWasDisabled; }
                });
            },
            showError(message) {
                let box = modal.querySelector(".lbc-error");
                if (!box) {
                    box = document.createElement("div");
                    box.className = "lbc-error";
                    modal.querySelector(".lbc-body").appendChild(box);
                }
                box.hidden = !message;
                box.innerHTML = message ? `<i class="fa-solid fa-circle-exclamation"></i><span>${esc(message)}</span>` : "";
                if (message) box.scrollIntoView({ block: "nearest", behavior: "smooth" });
            },
            /** Disables `button` and counts down before it can be pressed. */
            arm(button, ms, label) {
                const until = Date.now() + ms;
                button.disabled = true;
                const tick = () => {
                    const left = Math.ceil((until - Date.now()) / 1000);
                    if (left <= 0) {
                        clearInterval(timer);
                        state.timers.delete(timer);
                        button.disabled = false;
                        button.innerHTML = label;
                        return;
                    }
                    button.innerHTML = `${label} <span style="opacity:.75;font-weight:600">(${left})</span>`;
                };
                const timer = setInterval(tick, 200);
                state.timers.add(timer);
                tick();
                return () => { clearInterval(timer); state.timers.delete(timer); };
            },
            close,
            forceClose() { state.busy = false; close(); },
        };
    }

    /* ---------------- toast with Undo ---------------- */
    function toast(message, { type = "success", actionLabel = "", onAction = null, duration = 4500 } = {}) {
        injectStyles();
        document.querySelectorAll(".lbc-toast").forEach((t) => t.remove());
        const el = document.createElement("div");
        el.className = `lbc-toast${type === "error" ? " is-error" : ""}`;
        el.setAttribute("role", "status");
        el.innerHTML = `
            <i class="fa-solid ${type === "error" ? "fa-circle-exclamation" : "fa-circle-check"} lbc-toast-icon"></i>
            <span class="lbc-toast-msg">${esc(message)}</span>
            ${actionLabel ? `<button type="button" class="lbc-toast-action">${esc(actionLabel)}</button>` : ""}
            <button type="button" class="lbc-toast-x" aria-label="Dismiss"><i class="fa-solid fa-xmark"></i></button>
            <span class="lbc-toast-bar" style="animation-duration:${duration}ms"></span>`;
        document.body.appendChild(el);
        const remove = () => el.remove();
        const timer = setTimeout(remove, duration);
        el.querySelector(".lbc-toast-x").addEventListener("click", () => { clearTimeout(timer); remove(); });
        const actionBtn = el.querySelector(".lbc-toast-action");
        if (actionBtn && onAction) {
            actionBtn.addEventListener("click", async () => {
                clearTimeout(timer);
                actionBtn.disabled = true;
                actionBtn.textContent = "Working…";
                try { await onAction(); } finally { remove(); }
            });
        }
        return el;
    }

    /* ---------------- cancel / instant delete ---------------- */
    function open({ bookingId, mode = "cancel", onDone = null } = {}) {
        if (!bookingId) return;
        const ui = createModal({ icon: "fa-ban", title: "Cancel booking", subtitle: `Booking <b>#${esc(bookingId)}</b>` });
        const state = { mode, retention: 30, reason: "", reasonChip: "", reasonNote: "", preview: null, step: "choose" };

        post("/bookings/cancel-preview", { bookingId })
            .then((res) => {
                state.preview = res.data;
                state.retention = res.data.retention?.defaultDays || 30;
                if (state.mode === "delete" && !res.data.permissions.delete.allowed) state.mode = "cancel";
                if (state.mode === "cancel" && !res.data.permissions.cancel.allowed && res.data.permissions.delete.allowed) state.mode = "delete";
                renderChoose();
            })
            .catch((error) => {
                ui.body.innerHTML = "";
                ui.showError(error.message);
                ui.foot.innerHTML = `<div class="lbc-foot-right"><button type="button" class="lbc-btn lbc-btn-ghost" data-act="close">Close</button></div>`;
                ui.foot.querySelector("[data-act=close]").onclick = ui.close;
            });

        function purgeDate() {
            return new Date(Date.now() + state.retention * 24 * 3600 * 1000);
        }

        function patientCard(p) {
            const b = p.booking;
            const tests = b.tests || [];
            return `
                <div class="lbc-patient">
                    <div>
                        <div class="lbc-patient-name">${esc(b.patientName || "Patient")}</div>
                        <div class="lbc-patient-meta">${esc([b.age && `${b.age} yrs`, b.gender].filter(Boolean).join(" · "))}${b.createdAt ? ` · Booked ${esc(fmtDay(b.createdAt))}` : ""}</div>
                        <div class="lbc-chips">
                            <span class="lbc-pill">${esc(b.status || "pending")}</span>
                            ${b.reportReady ? '<span class="lbc-pill is-ready"><i class="fa-solid fa-file-circle-check"></i> Report ready</span>' : ""}
                            ${tests.slice(0, 5).map((t) => `<span class="lbc-chip">${esc(t)}</span>`).join("")}
                            ${tests.length > 5 ? `<span class="lbc-chip">+${tests.length - 5} more</span>` : ""}
                        </div>
                    </div>
                    <div class="lbc-amount">${inr(b.total)}<small>Booking total</small></div>
                </div>`;
        }

        function moneyBullets(p) {
            const f = p.financial || {};
            const items = [];
            if (f.walletBooking && f.walletRefund > 0) items.push(`<b>${inr(f.walletRefund)}</b> refunded to ${esc(f.bookedBy?.name || "the booking")}'s wallet`);
            if (f.walletBooking && f.commissionReversal > 0) items.push(`<b>${inr(f.commissionReversal)}</b> commission taken back from upline accounts`);
            if ((p.booking.barcodes || []).length) items.push(`${p.booking.barcodes.length} sample barcode${p.booking.barcodes.length === 1 ? "" : "s"} freed for reuse`);
            if (f.patientPaid > 0) items.push(`Patient paid <b>${inr(f.patientPaid)}</b> at the counter — refund the patient yourself if needed`);
            if (p.booking.reportReady) items.push(`<b>The report is already generated</b> — it will no longer be available after deletion`);
            return items;
        }

        function renderChoose() {
            const p = state.preview;
            const perm = p.permissions;
            state.step = "choose";
            ui.setVariant(state.mode === "delete" ? "danger" : "warn");
            ui.setTitle(state.mode === "delete" ? "Delete booking" : "Cancel booking", `Booking <b>#${esc(p.booking.bookingId)}</b> · review what will happen`);
            const records = (p.purge || []).filter((r) => r.count > 0);
            const bullets = moneyBullets(p);

            ui.body.innerHTML = `
                ${patientCard(p)}
                <div class="lbc-section-label">What do you want to do?</div>
                <div class="lbc-options">
                    <label class="lbc-option ${state.mode === "cancel" ? "is-selected" : ""} ${perm.cancel.allowed ? "" : "is-disabled"}">
                        <input type="radio" name="lbcMode" value="cancel" ${state.mode === "cancel" ? "checked" : ""} ${perm.cancel.allowed ? "" : "disabled"}>
                        <div style="flex:1">
                            <strong><i class="fa-solid fa-box-archive" style="color:#ea580c"></i> Cancel booking <span class="lbc-hint" style="font-weight:600">(recoverable)</span></strong>
                            <p>${perm.cancel.allowed ? "Moves it to <b>Cancelled Bookings</b>. You can restore it any time until it is deleted automatically." : esc(perm.cancel.reason)}</p>
                            ${state.mode === "cancel" ? `
                                <div class="lbc-retention" role="group" aria-label="Delete automatically after">
                                    ${(p.retention?.options || [7, 15, 30, 60, 90]).map((d) => `<button type="button" class="lbc-ret ${d === state.retention ? "is-active" : ""}" data-days="${d}">${d} days</button>`).join("")}
                                </div>
                                <div class="lbc-until"><i class="fa-regular fa-clock"></i><span>Restorable until <b data-until>${esc(fmtDate(purgeDate()))}</b>, then deleted automatically</span></div>` : ""}
                        </div>
                    </label>
                    <label class="lbc-option is-delete ${state.mode === "delete" ? "is-selected" : ""} ${perm.delete.allowed ? "" : "is-disabled"}">
                        <input type="radio" name="lbcMode" value="delete" ${state.mode === "delete" ? "checked" : ""} ${perm.delete.allowed ? "" : "disabled"}>
                        <div>
                            <strong><i class="fa-solid fa-trash-can" style="color:#dc2626"></i> Delete instantly <span class="lbc-hint" style="font-weight:600">(permanent)</span></strong>
                            <p>${perm.delete.allowed ? "Deletes the booking and <b>all its data</b> right now. This can't be undone." : esc(perm.delete.reason)}</p>
                        </div>
                    </label>
                </div>

                ${state.mode === "delete" ? `
                    <div class="lbc-impact is-danger">
                        <b><i class="fa-solid fa-triangle-exclamation"></i> These records will be deleted for good:</b>
                        <div class="lbc-records">${records.map((r) => `<span>${esc(r.label)} <b>${r.count}</b></span>`).join("")}</div>
                        ${bullets.length ? `<ul>${bullets.map((b) => `<li>${b}</li>`).join("")}</ul>` : ""}
                        <div class="lbc-hint" style="margin-top:6px;color:inherit;opacity:.85">Account (ledger) entries are kept so wallet history stays correct.</div>
                    </div>` : bullets.length ? `
                    <div class="lbc-impact">
                        <b><i class="fa-solid fa-circle-info"></i> On cancel:</b>
                        <ul>${bullets.map((b) => `<li>${b}</li>`).join("")}</ul>
                    </div>` : ""}

                <div class="lbc-section-label">Reason <span style="text-transform:none;letter-spacing:0;font-weight:600">(optional, shown in Cancelled Bookings)</span></div>
                <div class="lbc-reasons">${REASONS.map((r) => `<button type="button" class="lbc-reason ${state.reasonChip === r ? "is-active" : ""}" data-reason="${esc(r)}">${esc(r)}</button>`).join("")}</div>
                <textarea class="lbc-textarea" rows="2" maxlength="500" placeholder="Add a note…">${esc(state.reasonNote)}</textarea>`;

            ui.foot.innerHTML = `
                <span class="lbc-hint"><i class="fa-solid fa-shield-halved"></i> You'll confirm on the next step</span>
                <div class="lbc-foot-right">
                    <button type="button" class="lbc-btn lbc-btn-ghost" data-act="close">Keep booking</button>
                    <button type="button" class="lbc-btn ${state.mode === "delete" ? "lbc-btn-danger" : "lbc-btn-warn"}" data-act="next" ${perm.cancel.allowed || perm.delete.allowed ? "" : "disabled"}>Continue <i class="fa-solid fa-arrow-right"></i></button>
                </div>`;

            ui.body.querySelectorAll("input[name=lbcMode]").forEach((radio) => radio.addEventListener("change", () => {
                state.mode = radio.value;
                captureReason();
                renderChoose();
            }));
            ui.body.querySelectorAll(".lbc-ret").forEach((btn) => btn.addEventListener("click", () => {
                state.retention = Number(btn.dataset.days);
                ui.body.querySelectorAll(".lbc-ret").forEach((b) => b.classList.toggle("is-active", b === btn));
                ui.body.querySelector("[data-until]").textContent = fmtDate(purgeDate());
            }));
            ui.body.querySelectorAll(".lbc-reason").forEach((btn) => btn.addEventListener("click", () => {
                const active = !btn.classList.contains("is-active");
                ui.body.querySelectorAll(".lbc-reason").forEach((b) => b.classList.remove("is-active"));
                btn.classList.toggle("is-active", active);
            }));
            ui.foot.querySelector("[data-act=close]").onclick = ui.close;
            ui.foot.querySelector("[data-act=next]").onclick = () => { captureReason(); renderConfirm(); };
            ui.foot.querySelector("[data-act=next]").focus();
        }

        function captureReason() {
            state.reasonChip = ui.body.querySelector(".lbc-reason.is-active")?.dataset.reason || "";
            state.reasonNote = ui.body.querySelector(".lbc-textarea")?.value.trim() || "";
            state.reason = [state.reasonChip, state.reasonNote].filter(Boolean).join(" — ");
        }

        function renderConfirm() {
            const p = state.preview;
            const b = p.booking;
            state.step = "confirm";
            const isDelete = state.mode === "delete";
            const total = (p.purge || []).reduce((s, r) => s + r.count, 0);
            ui.setTitle(isDelete ? "Confirm permanent delete" : "Confirm cancellation", `Booking <b>#${esc(b.bookingId)}</b> · ${esc(b.patientName || "")}`);

            ui.body.innerHTML = isDelete ? `
                <div class="lbc-confirm-hero">
                    <div class="lbc-big-icon"><i class="fa-solid fa-trash-can"></i></div>
                    <h3>Delete booking #${esc(b.bookingId)} forever?</h3>
                    <p>${esc(b.patientName || "")} · ${total} record${total === 1 ? "" : "s"} will be erased. There is no restore.</p>
                </div>
                <div class="lbc-section-label">Type the booking number to confirm</div>
                <input class="lbc-input" type="text" autocomplete="off" spellcheck="false" placeholder="${esc(b.bookingId)}" aria-label="Type booking number ${esc(b.bookingId)}">
                <label class="lbc-check"><input type="checkbox"> I understand this permanently deletes the booking and all its data, and it can't be undone.</label>
                ${state.reason ? `<p class="lbc-hint" style="margin-top:10px">Reason: ${esc(state.reason)}</p>` : ""}` : `
                <div class="lbc-confirm-hero">
                    <div class="lbc-big-icon"><i class="fa-solid fa-box-archive"></i></div>
                    <h3>Cancel booking #${esc(b.bookingId)}?</h3>
                    <p>${esc(b.patientName || "")} moves to <b>Cancelled Bookings</b>.</p>
                </div>
                <div class="lbc-impact">
                    <ul>
                        <li>Restorable until <b>${esc(fmtDate(purgeDate()))}</b> (${state.retention} days)</li>
                        <li>After that it is <b>deleted automatically</b> with all its data</li>
                        ${moneyBullets(p).map((x) => `<li>${x}</li>`).join("")}
                        ${state.reason ? `<li>Reason: ${esc(state.reason)}</li>` : ""}
                    </ul>
                </div>`;

            const confirmLabel = isDelete ? '<i class="fa-solid fa-trash-can"></i> Delete permanently' : '<i class="fa-solid fa-ban"></i> Yes, cancel booking';
            ui.foot.innerHTML = `
                <button type="button" class="lbc-btn lbc-btn-ghost" data-act="back"><i class="fa-solid fa-arrow-left"></i> Back</button>
                <div class="lbc-foot-right">
                    <button type="button" class="lbc-btn lbc-btn-ghost" data-act="close">Keep booking</button>
                    <button type="button" class="lbc-btn ${isDelete ? "lbc-btn-danger" : "lbc-btn-warn"}" data-act="confirm" disabled>${confirmLabel}</button>
                </div>`;
            const confirmBtn = ui.foot.querySelector("[data-act=confirm]");
            ui.foot.querySelector("[data-act=back]").onclick = () => renderChoose();
            ui.foot.querySelector("[data-act=close]").onclick = ui.close;

            if (isDelete) {
                const input = ui.body.querySelector(".lbc-input");
                const check = ui.body.querySelector(".lbc-check input");
                let disarm = null;
                const sync = () => {
                    const typed = input.value.trim().toUpperCase() === String(b.bookingId).toUpperCase();
                    input.classList.toggle("is-valid", typed);
                    if (disarm) { disarm(); disarm = null; }
                    if (typed && check.checked) disarm = ui.arm(confirmBtn, ARM_DELETE_MS, confirmLabel);
                    else { confirmBtn.disabled = true; confirmBtn.innerHTML = confirmLabel; }
                };
                input.addEventListener("input", sync);
                input.addEventListener("paste", (e) => e.preventDefault()); // type it, don't paste it
                check.addEventListener("change", sync);
                input.focus();
            } else {
                ui.arm(confirmBtn, ARM_CANCEL_MS, confirmLabel);
                ui.foot.querySelector("[data-act=close]").focus();
            }
            confirmBtn.onclick = submit;
        }

        async function submit() {
            const p = state.preview;
            const isDelete = state.mode === "delete";
            ui.showError("");
            ui.setBusy(true);
            const confirmBtn = ui.foot.querySelector("[data-act=confirm]");
            confirmBtn.innerHTML = `<span class="lbc-spin" style="border-top-color:#fff"></span> ${isDelete ? "Deleting…" : "Cancelling…"}`;
            try {
                const res = await post("/bookings/cancel", {
                    bookingId: p.booking.bookingId,
                    mode: isDelete ? "delete" : "cancel",
                    reason: state.reason,
                    retentionDays: state.retention,
                    confirmText: isDelete ? ui.body.querySelector(".lbc-input")?.value.trim() : undefined,
                });
                const result = res.results?.[0] || {};
                ui.forceClose();
                if (isDelete) {
                    toast(`Booking #${p.booking.bookingId} deleted permanently (${result.total || 1} record${(result.total || 1) === 1 ? "" : "s"}).`);
                } else {
                    toast(`Booking #${p.booking.bookingId} cancelled · restorable until ${fmtDay(result.purgeAt || purgeDate())}`, {
                        actionLabel: "Undo",
                        duration: UNDO_MS,
                        onAction: async () => {
                            try {
                                await post("/bookings/restore", { bookingId: p.booking.bookingId });
                                toast(`Booking #${p.booking.bookingId} restored.`);
                                if (typeof onDone === "function") onDone({ action: "restored", bookingId: p.booking.bookingId });
                            } catch (error) {
                                toast(error.message, { type: "error", duration: 7000 });
                            }
                        },
                    });
                }
                if (typeof onDone === "function") onDone({ action: isDelete ? "deleted" : "cancelled", bookingId: p.booking.bookingId, result });
            } catch (error) {
                ui.setBusy(false);
                confirmBtn.innerHTML = isDelete ? '<i class="fa-solid fa-trash-can"></i> Delete permanently' : '<i class="fa-solid fa-ban"></i> Yes, cancel booking';
                ui.showError(error.message);
            }
        }
    }

    /* ---------------- delete already-cancelled bookings ---------------- */
    function deleteCancelled({ bookings = [], onDone = null } = {}) {
        if (!bookings.length) return;
        const single = bookings.length === 1;
        const expected = single ? String(bookings[0].bookingId) : "DELETE";
        const ui = createModal({ variant: "danger", icon: "fa-trash-can", title: "Delete permanently", subtitle: single ? `Booking <b>#${esc(expected)}</b>` : `${bookings.length} cancelled bookings` });

        const render = (records) => {
            const total = records ? records.reduce((s, r) => s + r.count, 0) : null;
            ui.body.innerHTML = `
                <div class="lbc-confirm-hero">
                    <div class="lbc-big-icon"><i class="fa-solid fa-trash-can"></i></div>
                    <h3>${single ? `Delete booking #${esc(expected)} forever?` : `Delete ${bookings.length} bookings forever?`}</h3>
                    <p>${single ? esc(bookings[0].patientName || "") + " · " : ""}They won't wait for the timer and can't be restored.</p>
                </div>
                ${records ? `<div class="lbc-impact is-danger"><b>These records will be erased:</b><div class="lbc-records">${records.map((r) => `<span>${esc(r.label)} <b>${r.count}</b></span>`).join("")}</div><div class="lbc-hint" style="margin-top:6px;color:inherit;opacity:.85">${total} record${total === 1 ? "" : "s"} in total. Ledger entries are kept.</div></div>` : ""}
                ${!single ? `<div class="lbc-bulk-list">${bookings.map((x) => `<div><b>#${esc(x.bookingId)}</b><span>${esc(x.patientName || "")}</span></div>`).join("")}</div>` : ""}
                <div class="lbc-section-label">Type ${single ? "the booking number" : "<b>DELETE</b>"} to confirm</div>
                <input class="lbc-input" type="text" autocomplete="off" spellcheck="false" placeholder="${esc(expected)}">
                <label class="lbc-check"><input type="checkbox"> I understand this can't be undone.</label>`;
            const label = '<i class="fa-solid fa-trash-can"></i> Delete permanently';
            ui.foot.innerHTML = `<div class="lbc-foot-right"><button type="button" class="lbc-btn lbc-btn-ghost" data-act="close">Cancel</button><button type="button" class="lbc-btn lbc-btn-danger" data-act="confirm" disabled>${label}</button></div>`;
            const input = ui.body.querySelector(".lbc-input");
            const check = ui.body.querySelector(".lbc-check input");
            const btn = ui.foot.querySelector("[data-act=confirm]");
            let disarm = null;
            const sync = () => {
                const typed = input.value.trim().toUpperCase() === expected.toUpperCase();
                input.classList.toggle("is-valid", typed);
                if (disarm) { disarm(); disarm = null; }
                if (typed && check.checked) disarm = ui.arm(btn, ARM_DELETE_MS, label);
                else { btn.disabled = true; btn.innerHTML = label; }
            };
            input.addEventListener("input", sync);
            input.addEventListener("paste", (e) => e.preventDefault());
            check.addEventListener("change", sync);
            ui.foot.querySelector("[data-act=close]").onclick = ui.close;
            btn.onclick = async () => {
                ui.showError("");
                ui.setBusy(true);
                btn.innerHTML = '<span class="lbc-spin" style="border-top-color:#fff"></span> Deleting…';
                try {
                    const res = await post("/bookings/delete-permanently", { bookingIds: bookings.map((x) => x.bookingId), confirmText: input.value.trim() });
                    ui.forceClose();
                    toast(res.message || "Deleted.");
                    if (typeof onDone === "function") onDone({ action: "deleted", results: res.results || [] });
                } catch (error) {
                    ui.setBusy(false);
                    btn.innerHTML = label;
                    ui.showError(error.message);
                }
            };
            input.focus();
        };

        if (single) {
            post("/bookings/cancel-preview", { bookingId: expected })
                .then((res) => render(res.data.purge || null))
                .catch(() => render(null));
        } else {
            render(null);
        }
    }

    /* ---------------- restore ---------------- */
    function restore({ bookings = [], onDone = null } = {}) {
        if (!bookings.length) return;
        const single = bookings.length === 1;
        const ui = createModal({ variant: "restore", icon: "fa-rotate-left", title: "Restore booking", subtitle: single ? `Booking <b>#${esc(bookings[0].bookingId)}</b>` : `${bookings.length} bookings` });
        const recharge = bookings.reduce((s, x) => s + (Number(x.refundAmount) || 0), 0);
        ui.body.innerHTML = `
            <div class="lbc-confirm-hero">
                <div class="lbc-big-icon"><i class="fa-solid fa-rotate-left"></i></div>
                <h3>${single ? `Restore booking #${esc(bookings[0].bookingId)}?` : `Restore ${bookings.length} bookings?`}</h3>
                <p>${single ? `${esc(bookings[0].patientName || "")} goes back to <b>All Cases</b>${bookings[0].previousStatus ? ` as <b>${esc(bookings[0].previousStatus)}</b>` : ""}.` : "They go back to <b>All Cases</b> with their previous status."}</p>
            </div>
            <div class="lbc-impact" style="border-color:#a7f3d0;background:#ecfdf5;color:#065f46">
                <ul>
                    <li>Sample barcodes are claimed again (restore stops if another booking took one)</li>
                    ${recharge > 0 ? `<li><b>${inr(recharge)}</b> is charged to the booking wallet again and commissions are re-credited</li>` : ""}
                    <li>The auto-delete timer is removed</li>
                </ul>
            </div>
            ${!single ? `<div class="lbc-bulk-list">${bookings.map((x) => `<div><b>#${esc(x.bookingId)}</b><span>${esc(x.patientName || "")}</span></div>`).join("")}</div>` : ""}`;
        ui.foot.innerHTML = `<div class="lbc-foot-right"><button type="button" class="lbc-btn lbc-btn-ghost" data-act="close">Not now</button><button type="button" class="lbc-btn lbc-btn-ok" data-act="confirm"><i class="fa-solid fa-rotate-left"></i> Restore</button></div>`;
        const btn = ui.foot.querySelector("[data-act=confirm]");
        ui.foot.querySelector("[data-act=close]").onclick = ui.close;
        btn.focus();
        btn.onclick = async () => {
            ui.showError("");
            ui.setBusy(true);
            btn.innerHTML = '<span class="lbc-spin" style="border-top-color:#fff"></span> Restoring…';
            try {
                const res = await post("/bookings/restore", { bookingIds: bookings.map((x) => x.bookingId) });
                const failed = (res.results || []).filter((r) => !r.ok);
                if (failed.length && single === false) {
                    ui.setBusy(false);
                    btn.innerHTML = '<i class="fa-solid fa-rotate-left"></i> Restore';
                    ui.showError(`${res.message} ${failed.slice(0, 3).map((f) => f.message).join(" ")}`);
                    if (typeof onDone === "function") onDone({ action: "restored", results: res.results || [] });
                    return;
                }
                ui.forceClose();
                toast(res.message || "Restored.");
                if (typeof onDone === "function") onDone({ action: "restored", results: res.results || [] });
            } catch (error) {
                ui.setBusy(false);
                btn.innerHTML = '<i class="fa-solid fa-rotate-left"></i> Restore';
                ui.showError(error.message);
            }
        };
    }

    window.LabflowBookingCancel = { open, deleteCancelled, restore, toast };
})();
