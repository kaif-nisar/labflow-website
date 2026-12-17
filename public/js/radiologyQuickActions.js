/* ==========================================================================
   LabFlow radiology quick actions for booking lists (franchise portals)
   --------------------------------------------------------------------------
   Adds an "X-Ray / USG" chip to the rows of bookings that include radiology
   studies. The chip opens a small list of the studies: signed ones can be
   viewed as PDF or sent (shared Send Report dialog); the others show their
   status. Report writing and signing stay with the lab.

     LabFlowRadiologyQuick.decorate(items, { cellIndex })
       items: [{ row, bookingId, patientName }]
       cellIndex: the row cell that gets the chip (default: last cell)
       -> Promise<{ [bookingId]: summary }>

     LabFlowRadiologyQuick.open(bookingId, { patientName })

   Server: POST /api/v1/radiology/bookings/status (only bookings the user may
   see), GET /reports/:id/pdf (last signed version; payment / wallet holds
   apply), /share-link, /email, /track.
   ========================================================================== */
(function (global) {
    "use strict";
    if (global.LabFlowRadiologyQuick) return;

    const BASE = (typeof global.BASE_URL === "string" && global.BASE_URL) || global.location.origin;
    const API = `${BASE}/api/v1/radiology`;
    const SIGNED = new Set(["final", "amended", "amending"]); // amending: the last signed version is served
    const LABEL = { pending: "Not reported yet", draft: "Being reported", amending: "Signed (being amended)", final: "Signed", amended: "Signed (amended)" };
    const summaries = new Map();

    const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

    function ensureStyles() {
        if (document.getElementById("lfrq-styles")) return;
        const style = document.createElement("style");
        style.id = "lfrq-styles";
        style.textContent = `
.lfrq-chip{display:inline-flex;align-items:center;gap:5px;margin-top:5px;padding:3px 9px;border-radius:999px;border:1px solid #c7d2fe;background:#eef2ff;color:#3730a3;font:700 11.5px/1.3 system-ui,sans-serif;cursor:pointer;white-space:nowrap}
.lfrq-chip.is-done{border-color:#a7f3d0;background:#ecfdf5;color:#047857}
.lfrq-chip.is-wait{border-color:#fcd34d;background:#fffbeb;color:#92400e}
.lfrq-chip:focus-visible{outline:2px solid #4f46e5;outline-offset:1px}
.lfrq-overlay{position:fixed;inset:0;z-index:1400;background:rgba(15,23,42,.5);display:flex;align-items:center;justify-content:center;padding:16px;font:13px/1.45 system-ui,"Segoe UI",sans-serif;color:#0f172a}
.lfrq-dialog{background:#fff;border-radius:14px;width:min(520px,100%);max-height:calc(100vh - 32px);overflow:auto;padding:16px 18px;box-shadow:0 24px 60px rgba(15,23,42,.35)}
.lfrq-dialog h2{margin:0 0 2px;font-size:16px}
.lfrq-dialog p{margin:0 0 12px;color:#475569}
.lfrq-item{display:flex;gap:8px;align-items:center;flex-wrap:wrap;border:1px solid #e2e8f0;border-radius:10px;padding:9px 10px;margin-bottom:8px}
.lfrq-item b{flex:1 1 200px}
.lfrq-item small{display:block;font-weight:600;color:#64748b}
.lfrq-btn{display:inline-flex;align-items:center;gap:6px;border:1px solid #e2e8f0;background:#fff;color:#0f172a;border-radius:8px;padding:6px 10px;font:600 12.5px system-ui,sans-serif;cursor:pointer}
.lfrq-btn:hover{background:#f8fafc}
.lfrq-btn.is-primary{background:#2563eb;border-color:#2563eb;color:#fff}
.lfrq-btn:disabled{opacity:.55;cursor:wait}
.lfrq-foot{display:flex;justify-content:flex-end;margin-top:6px}
.lfrq-msg{color:#b91c1c;font-weight:600;margin:6px 0 0}`;
        document.head.appendChild(style);
    }

    async function readJson(res) {
        try {
            return await res.json();
        } catch {
            return null;
        }
    }

    function showHold(payload) {
        if (payload?.code === "WALLET_NEGATIVE" && global.LabFlowReportHold?.show) {
            global.LabFlowReportHold.show(payload);
            return;
        }
        global.alert(payload?.message || "This report cannot be opened right now.");
    }

    async function pdfBlob(reportId) {
        const res = await fetch(`${API}/reports/${encodeURIComponent(reportId)}/pdf?letterhead=1`, { credentials: "include", cache: "no-store" });
        const type = res.headers.get("content-type") || "";
        if (!res.ok || type.includes("application/json")) {
            const data = await readJson(res);
            const error = new Error(data?.message || "The report could not be opened.");
            error.payload = data;
            error.status = res.status;
            throw error;
        }
        return res.blob();
    }

    const track = (reportId, action) =>
        fetch(`${API}/reports/${encodeURIComponent(reportId)}/track`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) }).catch(() => {});

    async function viewPdf(reportId) {
        // open the tab inside the click so pop-up blockers allow it
        const tab = global.open("", "_blank");
        try {
            const blob = await pdfBlob(reportId);
            const url = URL.createObjectURL(blob);
            if (tab && !tab.closed) tab.location.href = url;
            else global.location.assign(url);
            setTimeout(() => URL.revokeObjectURL(url), 120000);
            track(reportId, "viewPdf");
        } catch (error) {
            if (tab && !tab.closed) tab.close();
            if (error.status === 402) showHold(error.payload);
            else global.alert(error.message);
        }
    }

    let sharePromise = null;
    function loadShare() {
        if (global.LabFlowReportShare?.open) return Promise.resolve(global.LabFlowReportShare);
        if (!sharePromise) {
            sharePromise = new Promise((resolve, reject) => {
                const s = document.createElement("script");
                s.src = `${global.location.origin}/js/reportShareDialog.js?v=1`;
                s.onload = () => (global.LabFlowReportShare?.open ? resolve(global.LabFlowReportShare) : reject(new Error("Send dialog failed to start.")));
                s.onerror = () => { sharePromise = null; reject(new Error("Send dialog could not be loaded.")); };
                document.head.appendChild(s);
            });
        }
        return sharePromise;
    }

    async function send(study, bookingId, patientName) {
        const share = await loadShare();
        return share.open({
            kind: "radiology",
            title: "Send Report",
            bookingId,
            report: { patientName, bookingId, studyName: study.name },
            subtitle: study.name,
            publicUrl: async () => {
                const res = await fetch(`${API}/reports/${encodeURIComponent(study.reportId)}/share-link`, { credentials: "include", cache: "no-store" });
                const data = await readJson(res);
                return data?.data?.url ? `${global.location.origin}${data.data.url}` : "";
            },
            getPdfBlob: () => pdfBlob(study.reportId),
            sendEmail: async ({ email }) => {
                const res = await fetch(`${API}/reports/${encodeURIComponent(study.reportId)}/email`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) });
                const data = await readJson(res);
                if (!res.ok) throw new Error(data?.message || "Email could not be sent.");
                return { message: data?.message || `Report emailed to ${email}.` };
            },
            onWhatsappOpened: () => track(study.reportId, "whatsappOpen"),
        });
    }

    function close() {
        document.querySelector(".lfrq-overlay")?.remove();
        document.removeEventListener("keydown", onKey, true);
    }
    function onKey(e) {
        if (e.key === "Escape") { e.preventDefault(); close(); }
    }

    function open(bookingId, { patientName = "" } = {}) {
        const summary = summaries.get(String(bookingId));
        if (!summary) return;
        patientName = patientName || summary.patientName || "";
        ensureStyles();
        close();
        const overlay = document.createElement("div");
        overlay.className = "lfrq-overlay";
        overlay.setAttribute("data-portal-ui", "native");
        overlay.innerHTML = `<div class="lfrq-dialog" role="dialog" aria-modal="true" aria-labelledby="lfrqTitle">
            <h2 id="lfrqTitle">X-Ray / Ultrasound reports</h2>
            <p>${esc(patientName)}${patientName ? " · " : ""}Booking ${esc(bookingId)}</p>
            ${summary.studies.map((s, i) => `<div class="lfrq-item"><b>${esc(s.name)}<small>${esc(LABEL[s.status] || s.status)}</small></b>
                ${SIGNED.has(s.status) && s.reportId ? `<button type="button" class="lfrq-btn" data-view="${i}"><i class="fa-solid fa-file-pdf"></i> View PDF</button><button type="button" class="lfrq-btn is-primary" data-send="${i}"><i class="fa-brands fa-whatsapp"></i> Send</button>` : ""}
            </div>`).join("")}
            <div class="lfrq-foot"><button type="button" class="lfrq-btn" data-close>Close</button></div>
        </div>`;
        overlay.addEventListener("click", (e) => {
            if (e.target === overlay || e.target.closest("[data-close]")) return close();
            const v = e.target.closest("[data-view]");
            if (v) return void viewPdf(summary.studies[Number(v.dataset.view)].reportId);
            const sBtn = e.target.closest("[data-send]");
            if (sBtn) {
                const study = summary.studies[Number(sBtn.dataset.send)];
                close();
                send(study, bookingId, patientName).catch((error) => global.alert(error.message || "Send dialog failed."));
            }
        });
        document.body.appendChild(overlay);
        document.addEventListener("keydown", onKey, true);
        overlay.querySelector("button")?.focus();
    }

    async function decorate(items, { cellIndex = -1 } = {}) {
        const list = (Array.isArray(items) ? items : []).filter((x) => x && x.row && x.bookingId);
        if (!list.length) return {};
        ensureStyles();
        let data = {};
        try {
            const res = await fetch(`${API}/bookings/status`, {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ bookingIds: list.map((x) => x.bookingId).slice(0, 200) }),
            });
            if (!res.ok) return {};
            data = (await readJson(res))?.data || {};
        } catch {
            return {};
        }
        for (const item of list) {
            const summary = data[item.bookingId];
            if (!summary || !summary.studies?.length) continue;
            summaries.set(String(item.bookingId), { ...summary, patientName: item.patientName || "" });
            const row = item.row;
            if (!row.isConnected || row.querySelector(".lfrq-chip")) continue;
            row.setAttribute("data-radiology", "1");
            if (summary.radiologyOnly) row.setAttribute("data-radiology-only", "1");
            const cells = row.cells || [];
            const cell = cells[cellIndex < 0 ? cells.length - 1 : cellIndex] || cells[cells.length - 1];
            if (!cell) continue;
            const signed = summary.studies.filter((s) => SIGNED.has(s.status)).length;
            const tone = signed === summary.studies.length ? "is-done" : signed ? "" : "is-wait";
            const text = signed ? `X-Ray / USG: ${signed} of ${summary.studies.length} ready` : "X-Ray / USG: not ready";
            const chip = document.createElement("button");
            chip.type = "button";
            chip.className = `lfrq-chip ${tone}`;
            chip.innerHTML = `<i class="fa-solid fa-x-ray"></i> ${esc(text)}`;
            chip.addEventListener("click", (e) => {
                e.preventDefault();
                e.stopPropagation();
                open(item.bookingId, { patientName: item.patientName || "" });
            });
            const wrap = document.createElement("div");
            wrap.appendChild(chip);
            cell.appendChild(wrap);
        }
        return data;
    }

    global.LabFlowRadiologyQuick = { decorate, open, has: (bookingId) => summaries.has(String(bookingId)), __version: 1 };
})(window);
