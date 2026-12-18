/* ==========================================================================
   LabFlow — shared "Send Report" dialog (WhatsApp / Email / SMS)
   --------------------------------------------------------------------------
   One component for every report page (pathology formats 0/1/3/4/5 and the
   radiology report), so the WhatsApp number behaves the same everywhere:

   - prefilled from the booking's LIVE patient mobile (fetched when the dialog
     opens, so an edit on the booking page shows up), falling back to the
     report snapshot and to every legacy field name;
   - normalised (spaces, dashes, +91 / 91 / 0 prefixes) and validated
     (10-digit Indian mobile, or a full international number with +code);
   - always editable; empty with a clear placeholder when there is no number,
     never "undefined" / "null".

   Usage:
     await LabFlowReportShare.open({
       report: { patientName, bookingId, labName, reportedOn },
       bookingId,                  // live number + payment-due notice
       phoneSources: [report],     // fallbacks (report snapshot, stored booking)
       email,                      // default email
       publicUrl,                  // link sent in the WhatsApp message
       getPdfBlob: async () => blob,          // preview + email attachment
       sendEmail: async ({ email, pdfBlob }) => ({ message }),
       sendSms: async ({ phone, digits, pdfBlob }) => {},   // optional
       onWhatsappOpened: async ({ digits }) => {},          // tracking
       channels: ["whatsapp", "email"],
     });

   Everything is namespaced under .lfsd (the portal shells keep page class
   selectors global) and marked data-portal-ui="native" (the franchise
   portals' table wrapper must leave it alone).
   ========================================================================== */
(function (global) {
    "use strict";

    if (global.LabFlowReportShare && global.LabFlowReportShare.__version >= 1) return;

    const BASE = (typeof global.BASE_URL === "string" && global.BASE_URL) || global.location.origin;
    let phoneModulePromise = null;
    const loadPhoneModule = () => {
        if (!phoneModulePromise) {
            phoneModulePromise = import(`${BASE}/js/patientPhone.mjs`).catch((error) => {
                phoneModulePromise = null;
                throw error;
            });
        }
        return phoneModulePromise;
    };

    const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const clean = (v) => {
        const s = String(v ?? "").trim();
        return ["undefined", "null"].includes(s.toLowerCase()) ? "" : s;
    };
    const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i;

    const formatShareDate = (value) => {
        if (!value) return "";
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return "";
        return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric" }).format(date);
    };

    /** The message the patient receives (same wording on every report page). */
    function buildWhatsappMessage({ report = {}, publicUrl = "", kind = "lab" } = {}) {
        const name = clean(report.patientName);
        const lines = [
            `Hello${name ? ` ${name}` : ""},`,
            "",
            kind === "radiology" ? `Your ${clean(report.studyName) || "imaging"} report is ready.` : "Your lab report is ready.",
            name ? `Patient Name: ${name}` : "",
            clean(report.bookingId) ? `Booking ID: ${clean(report.bookingId)}` : "",
            formatShareDate(report.reportedOn) ? `Reported On: ${formatShareDate(report.reportedOn)}` : "",
            clean(report.labName) ? `Lab: ${clean(report.labName)}` : "",
            "",
            "Download your report securely using the link below:",
            publicUrl,
            "",
            "Please keep this message for future reference.",
            "",
            "Regards,",
            clean(report.labName) || "LabFlow",
        ];
        return lines.filter((line, i, all) => line !== "" || (all[i - 1] !== "" && i > 0)).join("\n").trim();
    }

    /** Live patient mobile of a booking (server resolves legacy field names). */
    async function fetchLiveContact(bookingId) {
        const id = clean(bookingId);
        if (!id) return null;
        try {
            const res = await fetch(`${BASE}/api/v1/user/bookings/${encodeURIComponent(id)}/contact`, {
                cache: "no-store",
                credentials: "include",
                __topLoaderSilent: true,
            });
            if (!res.ok) return null;
            return (await res.json())?.data || null;
        } catch {
            return null;
        }
    }

    /** Payment-due notice for the WhatsApp link (the public page stays locked while due). */
    async function fetchDueNotice(bookingId) {
        const id = clean(bookingId);
        if (!id) return "";
        try {
            const res = await fetch(`${BASE}/api/v1/user/bookings/${encodeURIComponent(id)}/payments`, {
                cache: "no-store",
                credentials: "include",
                __topLoaderSilent: true,
            });
            if (!res.ok) return "";
            const data = (await res.json())?.data || {};
            if (!data.reportAccess?.locked) return "";
            const due = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(Number(data.dueAmount) || 0);
            return `Payment of ${due} is due on this booking. Until it is paid, the patient will see a payment-due notice with your phone number instead of the report. To share it anyway, release the report from All Cases > Payment.`;
        } catch {
            return "";
        }
    }

    /* ------------------------------------------------------------- styles */
    const STYLE_ID = "lfsd-styles";
    function ensureStyles() {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement("style");
        style.id = STYLE_ID;
        style.textContent = `
.lfsd-overlay{position:fixed;inset:0;z-index:2147483000;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:16px;font-family:var(--lf-font-sans,"Manrope","Segoe UI",system-ui,-apple-system,Roboto,Arial,sans-serif);}
.lfsd-dialog{--lfsd-surface:var(--lf-surface,#fff);--lfsd-subtle:var(--lf-surface-subtle,#f8fafc);--lfsd-border:var(--lf-border,#e2e8f0);--lfsd-text:var(--lf-text-main,#0f172a);--lfsd-muted:var(--lf-text-muted,#64748b);--lfsd-accent:var(--lf-primary,#2563eb);
  background:var(--lfsd-surface);color:var(--lfsd-text);border-radius:14px;box-shadow:0 24px 60px rgba(15,23,42,.35);width:min(980px,100%);max-height:calc(100vh - 32px);display:flex;flex-direction:column;overflow:hidden;font-size:14px;line-height:1.45;}
.lfsd-dialog *,.lfsd-dialog *::before,.lfsd-dialog *::after{box-sizing:border-box;}
.lfsd-head{display:flex;align-items:flex-start;gap:12px;padding:14px 18px;border-bottom:1px solid var(--lfsd-border);}
.lfsd-head h2{margin:0;font-size:17px;font-weight:700;color:var(--lfsd-text);}
.lfsd-head p{margin:2px 0 0;color:var(--lfsd-muted);font-size:12.5px;}
.lfsd-close{margin-left:auto;border:0;background:transparent;color:var(--lfsd-muted);font-size:20px;line-height:1;cursor:pointer;padding:4px 8px;border-radius:8px;}
.lfsd-close:hover,.lfsd-close:focus-visible{background:var(--lfsd-subtle);color:var(--lfsd-text);outline:none;}
.lfsd-body{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(300px,1fr);min-height:0;flex:1;}
.lfsd-body.no-preview{grid-template-columns:1fr;}
.lfsd-preview{background:var(--lfsd-subtle);border-right:1px solid var(--lfsd-border);display:flex;flex-direction:column;min-height:420px;}
.lfsd-preview iframe{flex:1;width:100%;border:0;background:#fff;min-height:400px;}
.lfsd-preview-status{flex:1;display:flex;align-items:center;justify-content:center;gap:8px;color:var(--lfsd-muted);padding:24px;text-align:center;}
.lfsd-preview-status.is-error{color:#b91c1c;}
.lfsd-panel{padding:16px 18px;display:flex;flex-direction:column;gap:12px;overflow:auto;}
.lfsd-tabs{display:flex;gap:6px;background:var(--lfsd-subtle);border:1px solid var(--lfsd-border);border-radius:10px;padding:4px;}
.lfsd-tab{flex:1;border:0;background:transparent;color:var(--lfsd-muted);font-weight:600;font-size:13px;padding:8px 10px;border-radius:7px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;}
.lfsd-tab.is-active{background:var(--lfsd-surface);color:var(--lfsd-text);box-shadow:0 1px 2px rgba(15,23,42,.12);}
.lfsd-tab[data-channel="whatsapp"].is-active{color:#128c4b;}
.lfsd-tab:focus-visible{outline:2px solid var(--lfsd-accent);outline-offset:1px;}
.lfsd-label{font-weight:600;font-size:12.5px;color:var(--lfsd-text);margin:0;}
.lfsd-input{width:100%;border:1px solid var(--lfsd-border);border-radius:9px;padding:10px 12px;font-size:15px;background:var(--lfsd-surface);color:var(--lfsd-text);}
.lfsd-input:focus{outline:none;border-color:var(--lfsd-accent);box-shadow:0 0 0 3px rgba(37,99,235,.16);}
.lfsd-input.is-invalid{border-color:#dc2626;box-shadow:0 0 0 3px rgba(220,38,38,.12);}
.lfsd-hint{font-size:12.5px;color:var(--lfsd-muted);margin:0;}
.lfsd-hint.is-error{color:#b91c1c;}
.lfsd-hint.is-ok{color:#047857;}
.lfsd-notice{font-size:12.5px;background:#fffbeb;color:#92400e;border:1px solid #fde68a;border-radius:9px;padding:9px 11px;margin:0;}
.lfsd-ext-toggle{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;border:1px solid var(--lfsd-border);background:var(--lfsd-subtle);font-size:12.5px;font-weight:600;color:var(--lfsd-text);cursor:pointer;}
.lfsd-ext-toggle input{accent-color:var(--lfsd-accent);cursor:pointer;}
.lfsd-actions{display:flex;gap:8px;flex-wrap:wrap;}
.lfsd-btn{border:1px solid var(--lfsd-border);background:var(--lfsd-surface);color:var(--lfsd-text);font-weight:600;font-size:13.5px;padding:10px 14px;border-radius:9px;cursor:pointer;display:inline-flex;align-items:center;gap:8px;}
.lfsd-btn:hover{background:var(--lfsd-subtle);}
.lfsd-btn:disabled{opacity:.6;cursor:not-allowed;}
.lfsd-btn.is-primary{background:var(--lfsd-accent);border-color:var(--lfsd-accent);color:#fff;flex:1;justify-content:center;}
.lfsd-btn.is-primary:hover{filter:brightness(.95);}
.lfsd-btn.is-whatsapp{background:#16a34a;border-color:#16a34a;}
.lfsd-status{font-size:12.5px;margin:0;min-height:18px;}
.lfsd-status.is-error{color:#b91c1c;}.lfsd-status.is-ok{color:#047857;}.lfsd-status.is-info{color:var(--lfsd-muted);}
.lfsd-spin{width:16px;height:16px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;display:inline-block;animation:lfsd-spin .7s linear infinite;}
@keyframes lfsd-spin{to{transform:rotate(360deg);}}
@media (max-width:760px){
  .lfsd-overlay{padding:0;align-items:stretch;}
  .lfsd-dialog{max-height:100vh;height:100%;border-radius:0;}
  .lfsd-body{grid-template-columns:1fr;grid-template-rows:auto minmax(0,1fr);overflow:auto;}
  .lfsd-preview{border-right:0;border-bottom:1px solid var(--lfsd-border);min-height:260px;}
  .lfsd-preview iframe{min-height:260px;}
}
html[data-theme="dark"] .lfsd-notice{background:#422006;color:#fde68a;border-color:#92400e;}
`;
        document.head.appendChild(style);
    }

    /* ------------------------------------------------------------- dialog */
    let active = null;

    const CHANNELS = {
        whatsapp: {
            label: "WhatsApp",
            icon: "fa-brands fa-whatsapp",
            field: "Patient WhatsApp number",
            type: "tel",
            inputMode: "tel",
            autocomplete: "tel",
            button: "Open WhatsApp",
        },
        email: {
            label: "Email",
            icon: "fa-solid fa-envelope",
            field: "Recipient email",
            type: "email",
            inputMode: "email",
            autocomplete: "email",
            button: "Send Email",
            placeholder: "name@example.com",
        },
        sms: {
            label: "SMS",
            icon: "fa-solid fa-comment-sms",
            field: "Patient mobile number",
            type: "tel",
            inputMode: "tel",
            autocomplete: "tel",
            button: "Send SMS",
        },
    };

    function close() {
        if (!active) return;
        const { overlay, previousFocus, blobUrl, onKey, resolve } = active;
        document.removeEventListener("keydown", onKey, true);
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        overlay.remove();
        active = null;
        try { previousFocus?.focus?.(); } catch { /* element gone */ }
        resolve?.();
    }

    async function open(options = {}) {
        close();
        ensureStyles();
        const phoneModule = await loadPhoneModule();
        const { normalizePhone, resolvePatientPhone } = phoneModule;

        const report = options.report || {};
        const channels = (Array.isArray(options.channels) && options.channels.length ? options.channels : ["whatsapp", "email"])
            .filter((c) => CHANNELS[c]);
        const hasPreview = typeof options.getPdfBlob === "function" && options.preview !== false;
        const bookingId = clean(options.bookingId || report.bookingId);

        const state = {
            channel: channels.includes(options.initialChannel) ? options.initialChannel : channels[0],
            drafts: { whatsapp: "", email: clean(options.email), sms: "" },
            pdfBlob: null,
            pdfPromise: null,
            notice: "",
            busy: false,
        };

        const overlay = document.createElement("div");
        overlay.className = "lfsd-overlay";
        overlay.setAttribute("data-portal-ui", "native");
        const subtitle = [clean(report.patientName), bookingId ? `Booking ${bookingId}` : "", clean(options.subtitle)].filter(Boolean).join(" · ");
        overlay.innerHTML = `
<div class="lfsd-dialog" role="dialog" aria-modal="true" aria-labelledby="lfsdTitle">
  <div class="lfsd-head">
    <div><h2 id="lfsdTitle">${esc(options.title || "Send Report")}</h2>${subtitle ? `<p>${esc(subtitle)}</p>` : ""}</div>
    <button type="button" class="lfsd-close" data-lfsd="close" aria-label="Close">&times;</button>
  </div>
  <div class="lfsd-body ${hasPreview ? "" : "no-preview"}">
    ${hasPreview ? `<div class="lfsd-preview"><div class="lfsd-preview-status" data-lfsd="preview-status"><span class="lfsd-spin"></span> Preparing PDF preview…</div><iframe title="Report PDF preview" data-lfsd="frame" hidden></iframe></div>` : ""}
    <div class="lfsd-panel">
      <div class="lfsd-tabs" role="tablist">${channels.map((c) => `<button type="button" class="lfsd-tab" role="tab" data-channel="${c}"><i class="${CHANNELS[c].icon}"></i> ${CHANNELS[c].label}</button>`).join("")}</div>
      <p class="lfsd-notice" data-lfsd="notice" hidden></p>
      <label class="lfsd-label" for="lfsdContact" data-lfsd="field-label"></label>
      <input id="lfsdContact" class="lfsd-input" data-lfsd="input" spellcheck="false" />
      <p class="lfsd-hint" data-lfsd="hint" aria-live="polite"></p>
      <label class="lfsd-ext-toggle" data-lfsd="ext-wrap" hidden>
        <input type="checkbox" data-lfsd="ext-chk" checked />
        <span data-lfsd="ext-label">Include external attachments</span>
      </label>
      <div class="lfsd-actions">
        <button type="button" class="lfsd-btn is-primary" data-lfsd="send"></button>
        ${hasPreview || typeof options.openPdf === "function" ? `<button type="button" class="lfsd-btn" data-lfsd="open-pdf"><i class="fa-solid fa-up-right-from-square"></i> Open PDF</button>` : ""}
      </div>
      <p class="lfsd-status" data-lfsd="status" aria-live="polite"></p>
    </div>
  </div>
</div>`;
        document.body.appendChild(overlay);
        const q = (name) => overlay.querySelector(`[data-lfsd="${name}"]`);
        const input = q("input");
        const hint = q("hint");
        const sendBtn = q("send");
        const statusEl = q("status");
        const extWrap = q("ext-wrap");
        const extChk = q("ext-chk");
        const extLabel = q("ext-label");

        function applyExternalSummary(summary) {
            if (!extWrap || !extChk || !extLabel) return;
            const totalCnt = Number(summary?.count || 0);
            const defCnt = Number(summary?.defaultCount || 0);
            if (totalCnt > 0) {
                extWrap.hidden = false;
                extChk.checked = defCnt > 0;
                extLabel.textContent = defCnt > 0
                    ? `Include ${defCnt} default external attachment${defCnt === 1 ? "" : "s"}`
                    : `Include external attachments (${totalCnt} attached, none marked default)`;
            } else {
                extWrap.hidden = true;
            }
        }

        const initialExtSummary = options.externalAttachmentSummary || report?.externalAttachmentSummary || null;
        if (initialExtSummary) {
            applyExternalSummary(initialExtSummary);
        } else if (bookingId) {
            fetch(`/api/v1/user/bookings/external-report-counts?bookingIds=${encodeURIComponent(bookingId)}`, {
                credentials: "include",
                __topLoaderSilent: true,
            })
                .then((r) => (r.ok ? r.json() : null))
                .then((d) => {
                    const summary = d?.counts?.[bookingId];
                    if (summary && active?.overlay === overlay) applyExternalSummary(summary);
                })
                .catch(() => {});
        }

        let resolveClosed;
        const closed = new Promise((r) => { resolveClosed = r; });
        const onKey = (event) => {
            if (!active || active.overlay !== overlay) return;
            if (event.key === "Escape") { event.preventDefault(); close(); }
            if (event.key === "Tab") {
                const focusables = Array.from(overlay.querySelectorAll("button:not([disabled]), input, iframe")).filter((el) => !el.hidden && el.offsetParent !== null);
                if (!focusables.length) return;
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
            }
        };
        active = { overlay, previousFocus: document.activeElement, blobUrl: "", onKey, resolve: resolveClosed };
        document.addEventListener("keydown", onKey, true);
        overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) close(); });
        q("close").addEventListener("click", close);

        const setStatus = (text = "", tone = "info") => {
            statusEl.textContent = text;
            statusEl.className = `lfsd-status${text ? ` is-${tone}` : ""}`;
        };

        /* ---- phone prefill: live booking -> page sources -> empty ---- */
        const pageSources = (Array.isArray(options.phoneSources) ? options.phoneSources : [options.phoneSources])
            .filter((s) => s && typeof s === "object");
        if (options.phone) pageSources.unshift({ patientPhone: options.phone });
        const fromPage = resolvePatientPhone(...pageSources);
        state.drafts.whatsapp = fromPage.valid ? fromPage.display : fromPage.raw;
        state.drafts.sms = state.drafts.whatsapp;

        const validatePhone = (value) => normalizePhone(value);
        const renderHint = () => {
            const ch = state.channel;
            input.classList.remove("is-invalid");
            hint.className = "lfsd-hint";
            if (ch === "email") {
                const v = input.value.trim();
                if (v && !EMAIL_RE.test(v)) {
                    hint.textContent = "Enter a valid email address.";
                    hint.classList.add("is-error");
                    input.classList.add("is-invalid");
                } else {
                    hint.textContent = "The PDF is sent as an email attachment.";
                }
                return;
            }
            const result = validatePhone(input.value);
            if (!input.value.trim()) {
                hint.textContent = "No mobile number on this booking. Enter a 10-digit Indian mobile, or + country code for other countries.";
            } else if (result.valid) {
                hint.textContent = ch === "whatsapp"
                    ? `WhatsApp chat will open for ${result.display}.`
                    : `SMS will be sent to ${result.display}.`;
                hint.classList.add("is-ok");
            } else {
                hint.textContent = result.message || "Enter a valid mobile number.";
                hint.classList.add("is-error");
                input.classList.add("is-invalid");
            }
        };

        const renderNotice = () => {
            const el = q("notice");
            const show = state.channel === "whatsapp" && Boolean(state.notice);
            el.hidden = !show;
            el.textContent = show ? state.notice : "";
        };

        let inputReady = false;
        const applyChannel = (channel, { focus = false } = {}) => {
            // keep what was typed on the tab being left (not on the first call:
            // the input is still empty then and would wipe the prefilled number)
            if (inputReady) state.drafts[state.channel] = input.value;
            inputReady = true;
            state.channel = channel;
            const meta = CHANNELS[channel];
            overlay.querySelectorAll(".lfsd-tab").forEach((tab) => {
                const on = tab.dataset.channel === channel;
                tab.classList.toggle("is-active", on);
                tab.setAttribute("aria-selected", on ? "true" : "false");
            });
            q("field-label").textContent = meta.field;
            input.type = meta.type;
            input.inputMode = meta.inputMode;
            input.autocomplete = meta.autocomplete;
            input.placeholder = meta.placeholder || (channel === "email" ? "" : "e.g. 98765 43210 or +44 7700 900123");
            input.value = state.drafts[channel] || "";
            sendBtn.className = `lfsd-btn is-primary${channel === "whatsapp" ? " is-whatsapp" : ""}`;
            sendBtn.innerHTML = `<i class="${meta.icon}"></i> ${meta.button}`;
            setStatus("");
            renderHint();
            renderNotice();
            if (focus) { input.focus(); input.select?.(); }
        };

        overlay.querySelectorAll(".lfsd-tab").forEach((tab) => {
            tab.addEventListener("click", () => applyChannel(tab.dataset.channel, { focus: true }));
        });
        input.addEventListener("input", () => { state.drafts[state.channel] = input.value; renderHint(); setStatus(""); });
        input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); sendBtn.click(); } });

        /* ---- PDF preview (also the email attachment) ---- */
        const ensurePdf = () => {
            if (state.pdfBlob) return Promise.resolve(state.pdfBlob);
            if (!state.pdfPromise && typeof options.getPdfBlob === "function") {
                state.pdfPromise = Promise.resolve(options.getPdfBlob()).then((blob) => {
                    if (!blob || !blob.size) throw new Error("The PDF came back empty.");
                    const pdf = blob.type === "application/pdf" ? blob : new Blob([blob], { type: "application/pdf" });
                    state.pdfBlob = pdf;
                    return pdf;
                }).catch((error) => { state.pdfPromise = null; throw error; });
            }
            return state.pdfPromise || Promise.reject(new Error("No PDF for this report."));
        };
        if (hasPreview) {
            ensurePdf().then((blob) => {
                if (!active || active.overlay !== overlay) return;
                active.blobUrl = URL.createObjectURL(blob);
                const frame = q("frame");
                frame.src = active.blobUrl;
                frame.hidden = false;
                q("preview-status").remove();
            }).catch((error) => {
                const el = q("preview-status");
                if (el) {
                    el.classList.add("is-error");
                    el.textContent = error?.message || "Could not prepare the PDF preview.";
                }
            });
        }
        q("open-pdf")?.addEventListener("click", async () => {
            try {
                const blob = await ensurePdf();
                if (typeof options.openPdf === "function") { await options.openPdf(blob); return; }
                const url = active?.blobUrl || URL.createObjectURL(blob);
                const w = global.open(url, "_blank");
                if (w) w.opener = null;
            } catch (error) {
                setStatus(error?.message || "The PDF is not ready yet.", "error");
            }
        });

        /* ---- send ---- */
        let publicUrl = typeof options.publicUrl === "string" ? options.publicUrl : "";
        if (typeof options.publicUrl === "function") {
            Promise.resolve(options.publicUrl()).then((url) => { publicUrl = clean(url); }).catch(() => {});
        }

        sendBtn.addEventListener("click", async () => {
            if (state.busy) return;
            const channel = state.channel;
            if (channel === "whatsapp") {
                const result = validatePhone(input.value);
                if (!result.valid) {
                    renderHint();
                    if (!input.value.trim()) {
                        hint.textContent = "Enter the patient's WhatsApp number first.";
                        hint.className = "lfsd-hint is-error";
                        input.classList.add("is-invalid");
                    }
                    input.focus();
                    return;
                }
                if (!publicUrl) {
                    setStatus("The report link is not ready yet. Please try again in a moment.", "error");
                    return;
                }
                let finalPublicUrl = publicUrl;
                if (extWrap && !extWrap.hidden && extChk) {
                    try {
                        const u = new URL(publicUrl, window.location.origin);
                        u.searchParams.set("includeExternal", extChk.checked ? "1" : "0");
                        finalPublicUrl = u.toString();
                    } catch { /* keep raw publicUrl */ }
                }
                const message = typeof options.messageBuilder === "function"
                    ? options.messageBuilder({ report, publicUrl: finalPublicUrl })
                    : buildWhatsappMessage({ report, publicUrl: finalPublicUrl, kind: options.kind });
                // Opened synchronously inside the click (popup blockers), and
                // without the "noopener" feature: with it window.open() always
                // returns null, which used to be reported as a failure.
                const win = global.open(`https://wa.me/${result.digits}?text=${encodeURIComponent(message)}`, "_blank");
                if (!win) {
                    setStatus("The browser blocked the WhatsApp window. Allow pop-ups for this site and try again.", "error");
                    return;
                }
                try { win.opener = null; } catch { /* cross-origin already */ }
                input.value = result.display;
                state.drafts.whatsapp = result.display;
                renderHint();
                setStatus("WhatsApp chat opened. Review the message and press send in WhatsApp.", "ok");
                Promise.resolve(options.onWhatsappOpened?.({ digits: result.digits, display: result.display })).catch(() => {});
                return;
            }

            if (channel === "email") {
                const email = input.value.trim().toLowerCase();
                if (!EMAIL_RE.test(email)) { renderHint(); input.focus(); setStatus("Enter a valid email address.", "error"); return; }
                if (typeof options.sendEmail !== "function") { setStatus("Email is not available here.", "error"); return; }
                state.busy = true;
                sendBtn.disabled = true;
                setStatus("Sending email…", "info");
                try {
                    const pdfBlob = typeof options.getPdfBlob === "function" ? await ensurePdf() : null;
                    const includeExternal = extWrap && !extWrap.hidden && extChk ? Boolean(extChk.checked) : true;
                    global.__labflowShareIncludeExternal = includeExternal;
                    const payload = await options.sendEmail({ email, pdfBlob, includeExternal });
                    setStatus(payload?.message || `Report emailed to ${email}.`, "ok");
                } catch (error) {
                    setStatus(error?.message || "Email could not be sent. Please try again.", "error");
                } finally {
                    delete global.__labflowShareIncludeExternal;
                    state.busy = false;
                    sendBtn.disabled = false;
                }
                return;
            }

            if (channel === "sms") {
                const result = validatePhone(input.value);
                if (!result.valid) { renderHint(); input.focus(); return; }
                state.busy = true;
                sendBtn.disabled = true;
                setStatus("Sending SMS…", "info");
                try {
                    const pdfBlob = typeof options.getPdfBlob === "function" ? await ensurePdf() : null;
                    await options.sendSms?.({ phone: result.display, digits: result.digits, pdfBlob });
                    setStatus("SMS sent.", "ok");
                } catch (error) {
                    setStatus(error?.message || "SMS could not be sent.", "error");
                } finally {
                    state.busy = false;
                    sendBtn.disabled = false;
                }
            }
        });

        applyChannel(state.channel, { focus: true });

        /* ---- refresh from the live booking (edited numbers) + due notice ---- */
        const [live, notice] = await Promise.all([
            options.liveContact === false ? null : fetchLiveContact(bookingId),
            typeof options.notice === "string" ? options.notice : (options.dueCheck === false ? "" : fetchDueNotice(bookingId)),
        ]);
        if (!active || active.overlay !== overlay) return closed;
        state.notice = clean(notice);
        if (live) {
            const liveResult = resolvePatientPhone(live, ...pageSources);
            const liveValue = liveResult.valid ? liveResult.display : liveResult.raw;
            // Replace the prefill only while the user has not typed something else.
            const untouched = input.value === (fromPage.valid ? fromPage.display : fromPage.raw) || state.channel !== "whatsapp";
            if (untouched) {
                state.drafts.whatsapp = liveValue;
                state.drafts.sms = liveValue;
                if (state.channel !== "email") input.value = liveValue;
            }
            if (!state.drafts.email && clean(live.email)) {
                state.drafts.email = clean(live.email);
                if (state.channel === "email") input.value = state.drafts.email;
            }
        }
        renderHint();
        renderNotice();
        return closed;
    }

    global.LabFlowReportShare = {
        __version: 1,
        open,
        close,
        buildWhatsappMessage,
        fetchLiveContact,
        loadPhoneModule,
    };
})(window);
