(function (global) {
    "use strict";

    var MATRIX_STORAGE_KEY = "allcases_external_download_matrix_v2";
    var STYLE_TAG_ID = "lf-ext-reports-styles";

    function ensureExternalReportsStyles() {
        var existing = document.getElementById(STYLE_TAG_ID);
        if (existing) return;
        var style = document.createElement("style");
        style.id = STYLE_TAG_ID;
        style.textContent = [
            "/* External Reports Global Modal, Lightbox, Floating Upload Dock & Row Dropzone */",
            ".ext-attach-pill { position: relative; gap: 4px; width: auto !important; min-width: 30px; padding: 0 7px !important; cursor: pointer !important; }",
            ".ext-attach-pill.has-files { background: #eff6ff !important; border-color: #93c5fd !important; color: #1d4ed8 !important; }",
            ".ext-pill-count { font-size: 11px; font-weight: 700; line-height: 1; }",
            ".ext-pill-dot { position: absolute; top: -3px; right: -3px; width: 8px; height: 8px; border-radius: 999px; border: 1.5px solid #ffffff; background: #f59e0b; }",
            ".ext-attach-pill.has-critical .ext-pill-dot { background: #dc2626; }",
            ".ext-merge-toggle { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 10px; border-radius: 8px; border: 1px solid #cbd5e1; background: #f8fafc; color: #334155; font-size: 12px; font-weight: 600; cursor: pointer; user-select: none; }",
            ".ext-merge-toggle input { accent-color: #2563eb; cursor: pointer; }",
            "tr.ext-row-drop-active { outline: 2px dashed #2563eb !important; outline-offset: -2px; background: #eff6ff !important; transition: background 0.12s ease; }",
            "tr.ext-row-drop-active td { background: rgba(219, 234, 254, 0.55) !important; }",
            ".ext-row-drop-hint { position: fixed; z-index: 2147483645; pointer-events: none; padding: 7px 14px; border-radius: 999px; background: #1d4ed8; color: #ffffff; font-size: 12.5px; font-weight: 700; box-shadow: 0 8px 24px rgba(29, 78, 216, 0.35); display: inline-flex; align-items: center; gap: 7px; white-space: nowrap; }",
            ".ext-floating-dock { position: fixed; right: 18px; bottom: 18px; z-index: 2147483642; width: min(380px, calc(100vw - 28px)); display: flex; flex-direction: column; gap: 8px; pointer-events: none; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; }",
            ".ext-dock-item { pointer-events: auto; background: #ffffff; color: #0f172a; border: 1px solid #cbd5e1; border-radius: 12px; padding: 11px 13px; box-shadow: 0 14px 36px rgba(15, 23, 42, 0.22); display: flex; flex-direction: column; gap: 7px; font-size: 12.5px; }",
            ".ext-dock-item.is-done { border-color: #86efac; background: #f0fdf4; }",
            ".ext-dock-item.is-error { border-color: #fca5a5; background: #fef2f2; color: #991b1b; }",
            ".ext-dock-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-weight: 700; }",
            ".ext-dock-sub { font-size: 11.5px; color: #475569; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
            ".ext-dock-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }",
            ".ext-modal-overlay { position: fixed; inset: 0; z-index: 2147483640; background: rgba(15, 23, 42, 0.72); backdrop-filter: blur(5px); -webkit-backdrop-filter: blur(5px); display: none; align-items: center; justify-content: center; padding: 16px; box-sizing: border-box; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; }",
            ".ext-modal-overlay.is-open { display: flex; }",
            ".ext-modal-shell { width: 100%; max-width: 1180px; max-height: 92vh; background: #ffffff; color: #0f172a; border: 1px solid #cbd5e1; border-radius: 14px; box-shadow: 0 24px 64px rgba(15, 23, 42, 0.42); display: flex; flex-direction: column; overflow: hidden; }",
            ".ext-modal-shell :focus-visible, .ext-lightbox-overlay :focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }",
            ".ext-modal-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 20px; background: #f8fafc; border-bottom: 1px solid #e2e8f0; }",
            ".ext-header-left { display: flex; align-items: center; gap: 12px; min-width: 0; }",
            ".ext-header-icon { width: 38px; height: 38px; border-radius: 10px; background: #eff6ff; border: 1px solid #bfdbfe; color: #2563eb; display: flex; align-items: center; justify-content: center; font-size: 16px; flex-shrink: 0; }",
            ".ext-modal-title { margin: 0; font-size: 16px; font-weight: 700; color: #0f172a; }",
            ".ext-modal-subtitle { margin: 2px 0 0; font-size: 12.5px; color: #475569; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }",
            ".ext-header-right { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }",
            ".ext-storage-pill { padding: 4px 10px; border-radius: 999px; background: #f1f5f9; border: 1px solid #cbd5e1; font-size: 11.5px; font-weight: 600; color: #334155; white-space: nowrap; }",
            ".ext-close-btn { width: 34px; height: 34px; border-radius: 8px; border: 1px solid #e2e8f0; background: #ffffff; color: #475569; cursor: pointer; display: flex; align-items: center; justify-content: center; font-size: 16px; }",
            ".ext-close-btn:hover { background: #fee2e2; color: #dc2626; border-color: #fecaca; }",
            ".ext-retention-notice { display: flex; align-items: center; gap: 8px; padding: 8px 20px; background: #fffbeb; border-bottom: 1px solid #fde68a; color: #92400e; font-size: 12px; }",
            ".ext-modal-body { flex: 1 1 auto; overflow-y: auto; padding: 14px 20px; display: flex; flex-direction: column; gap: 14px; }",
            ".ext-dropzone { border: 2px dashed #93c5fd; border-radius: 12px; background: #f8fafc; padding: 14px 18px; cursor: pointer; transition: border-color 0.15s, background 0.15s; }",
            ".ext-dropzone:hover, .ext-dropzone.is-dragover { border-color: #2563eb; background: #eff6ff; }",
            ".ext-dropzone-content { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; }",
            ".ext-drop-icon { width: 40px; height: 40px; border-radius: 10px; background: #dbeafe; color: #1d4ed8; display: flex; align-items: center; justify-content: center; font-size: 18px; flex-shrink: 0; }",
            ".ext-drop-text { flex: 1 1 260px; min-width: 0; display: flex; flex-direction: column; gap: 2px; }",
            ".ext-drop-text strong { font-size: 13.5px; color: #0f172a; }",
            ".ext-drop-text span { font-size: 12px; color: #475569; }",
            ".ext-drop-text kbd { padding: 1px 5px; border: 1px solid #cbd5e1; border-radius: 4px; background: #ffffff; font-size: 11px; color: #0f172a; }",
            ".ext-upload-meta-inputs { display: flex; align-items: flex-end; gap: 10px; flex-wrap: wrap; }",
            ".ext-inline-field { display: flex; flex-direction: column; gap: 3px; }",
            ".ext-inline-field label { font-size: 11px; font-weight: 600; color: #475569; }",
            ".ext-inline-field input { height: 34px; padding: 0 10px; border-radius: 8px; border: 1px solid #cbd5e1; font-size: 12.5px; width: 170px; box-sizing: border-box; background: #ffffff; color: #0f172a; }",
            ".ext-readonly-note { padding: 10px 14px; border-radius: 8px; background: #f1f5f9; border: 1px solid #cbd5e1; color: #334155; font-size: 12.5px; }",
            ".ext-upload-queue { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }",
            ".ext-upload-item { display: grid; grid-template-columns: 1fr 140px auto; align-items: center; gap: 10px; padding: 8px 12px; border-radius: 8px; background: #f8fafc; border: 1px solid #e2e8f0; font-size: 12px; }",
            ".ext-upload-item.is-error { background: #fef2f2; border-color: #fecaca; color: #991b1b; }",
            ".ext-upload-item.is-done { background: #f0fdf4; border-color: #bbf7d0; color: #166534; }",
            ".ext-upload-item-info { display: flex; flex-direction: column; min-width: 0; }",
            ".ext-upload-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
            ".ext-upload-msg { font-size: 11px; opacity: 0.9; }",
            ".ext-upload-bar-wrap { height: 6px; border-radius: 999px; background: #e2e8f0; overflow: hidden; }",
            ".ext-upload-bar { height: 100%; background: #2563eb; transition: width 0.2s; }",
            ".ext-upload-cancel, .ext-upload-dismiss { padding: 3px 8px; border-radius: 6px; border: 1px solid #cbd5e1; background: #ffffff; color: #334155; cursor: pointer; font-size: 11.5px; }",
            ".ext-workspace-grid { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 0.9fr); gap: 16px; min-height: 390px; }",
            ".ext-list-pane, .ext-studio-pane { border: 1px solid #e2e8f0; border-radius: 12px; padding: 12px; background: #ffffff; display: flex; flex-direction: column; gap: 10px; min-width: 0; }",
            ".ext-pane-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-bottom: 6px; border-bottom: 1px solid #f1f5f9; flex-wrap: wrap; }",
            ".ext-pane-head h3 { margin: 0; font-size: 13.5px; font-weight: 700; color: #0f172a; }",
            ".ext-pane-hint, .ext-preview-status { font-size: 11.5px; color: #64748b; }",
            ".ext-cards-container { display: flex; flex-direction: column; gap: 10px; max-height: 490px; overflow-y: auto; padding-right: 2px; }",
            ".ext-empty-cards, .ext-loading-state, .ext-studio-empty { padding: 28px 16px; text-align: center; color: #64748b; font-size: 13px; }",
            ".ext-empty-cards i { font-size: 26px; color: #94a3b8; margin-bottom: 6px; display: block; }",
            ".ext-card { border: 1px solid #cbd5e1; border-radius: 10px; padding: 10px; background: #ffffff; transition: border-color 0.15s, box-shadow 0.15s; }",
            ".ext-card.is-selected { border-color: #2563eb; box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.12); }",
            ".ext-card.is-dragging { opacity: 0.5; }",
            ".ext-card-top { display: flex; gap: 10px; align-items: flex-start; }",
            ".ext-card-select-wrap { display: flex; flex-direction: column; align-items: center; gap: 6px; flex-shrink: 0; }",
            ".ext-include-combine { width: 16px; height: 16px; accent-color: #2563eb; cursor: pointer; }",
            ".ext-thumb-slot { position: relative; width: 72px; height: 96px; border-radius: 6px; border: 1px solid #cbd5e1; background: #f8fafc; overflow: hidden; padding: 0; cursor: pointer; display: flex; align-items: center; justify-content: center; }",
            ".ext-thumb-slot:hover { border-color: #2563eb; }",
            ".ext-thumb-overlay { position: absolute; inset: auto 0 0 0; padding: 2px 4px; background: rgba(15, 23, 42, 0.78); color: #ffffff; font-size: 10px; font-weight: 600; text-align: center; opacity: 0.92; }",
            ".ext-thumb-img { width: 100%; height: 100%; object-fit: cover; object-position: top center; display: block; background: #ffffff; }",
            ".ext-thumb-iframe { width: 100%; height: 100%; border: none; pointer-events: none; }",
            ".ext-thumb-fallback { display: flex; flex-direction: column; align-items: center; gap: 4px; font-size: 10.5px; color: #475569; padding: 6px; text-align: center; }",
            ".ext-card-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 6px; }",
            ".ext-card-title-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }",
            ".ext-inline-title { flex: 1 1 170px; min-width: 0; height: 30px; padding: 0 8px; border-radius: 6px; border: 1px solid #cbd5e1; font-size: 13px; font-weight: 600; color: #0f172a; background: #ffffff; }",
            ".ext-static-title { font-size: 13px; font-weight: 700; color: #0f172a; }",
            ".ext-expiry-chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; white-space: nowrap; }",
            ".ext-expiry-chip.is-normal { background: #f1f5f9; color: #334155; }",
            ".ext-expiry-chip.is-warning { background: #fef3c7; color: #92400e; }",
            ".ext-expiry-chip.is-critical { background: #fee2e2; color: #b91c1c; }",
            ".ext-card-lab-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }",
            ".ext-mini-label { font-size: 11.5px; color: #475569; font-weight: 600; }",
            ".ext-inline-lab { flex: 1 1 110px; height: 26px; padding: 0 8px; border-radius: 6px; border: 1px solid #e2e8f0; font-size: 12px; background: #ffffff; color: #0f172a; }",
            ".ext-save-inline-btn { height: 26px; padding: 0 9px; border-radius: 6px; border: 1px solid #bfdbfe; background: #eff6ff; color: #1d4ed8; font-size: 11.5px; font-weight: 600; cursor: pointer; }",
            ".ext-card-meta { display: flex; flex-wrap: wrap; gap: 8px 12px; font-size: 11.5px; color: #475569; }",
            ".ext-card-controls { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; padding-top: 4px; }",
            ".ext-default-chk { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; font-weight: 600; color: #334155; cursor: pointer; }",
            ".ext-card-btns { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }",
            ".ext-icon-btn { height: 28px; min-width: 28px; padding: 0 8px; border-radius: 6px; border: 1px solid #e2e8f0; background: #f8fafc; color: #334155; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 4px; font-size: 12px; font-weight: 600; }",
            ".ext-icon-btn:hover:not(:disabled), .ext-icon-btn.is-active { background: #eff6ff; border-color: #93c5fd; color: #1d4ed8; }",
            ".ext-icon-btn.is-danger { color: #dc2626; border-color: #fecaca; background: #fef2f2; }",
            ".ext-icon-btn.is-danger:hover { background: #fee2e2; border-color: #f87171; color: #b91c1c; }",
            ".ext-icon-btn:disabled { opacity: 0.4; cursor: not-allowed; }",
            ".ext-confirm-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 7px 10px; border-radius: 8px; background: #fef2f2; border: 1px solid #fecaca; font-size: 12px; color: #991b1b; }",
            ".ext-btn-danger-sm { padding: 4px 10px; border-radius: 6px; border: none; background: #dc2626; color: #ffffff; font-size: 11.5px; font-weight: 600; cursor: pointer; }",
            ".ext-btn-secondary-sm { padding: 4px 10px; border-radius: 6px; border: 1px solid #cbd5e1; background: #ffffff; color: #334155; font-size: 11.5px; cursor: pointer; }",
            ".ext-studio-controls { display: flex; flex-direction: column; gap: 10px; }",
            ".ext-control-row { display: flex; flex-direction: column; gap: 4px; }",
            ".ext-control-row label { font-size: 12px; font-weight: 600; color: #334155; }",
            ".ext-toggle-row { flex-direction: row; align-items: center; justify-content: space-between; padding: 6px 10px; border-radius: 8px; background: #f8fafc; border: 1px solid #e2e8f0; }",
            ".ext-switch { width: 18px; height: 18px; accent-color: #2563eb; cursor: pointer; }",
            ".ext-range-label { display: flex; justify-content: space-between; align-items: center; }",
            ".ext-mm-val { font-size: 12px; color: #1d4ed8; font-variant-numeric: tabular-nums; }",
            ".ext-control-row input[type='range'] { width: 100%; accent-color: #2563eb; }",
            ".ext-control-row select { height: 34px; padding: 0 8px; border-radius: 8px; border: 1px solid #cbd5e1; font-size: 12.5px; background: #ffffff; color: #0f172a; }",
            ".ext-studio-btn-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }",
            ".ext-btn-primary { height: 32px; padding: 0 13px; border-radius: 8px; border: none; background: #2563eb; color: #ffffff; font-size: 12.5px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }",
            ".ext-btn-primary:hover { background: #1d4ed8; }",
            ".ext-btn-secondary { height: 32px; padding: 0 11px; border-radius: 8px; border: 1px solid #cbd5e1; background: #ffffff; color: #334155; font-size: 12.5px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }",
            ".ext-preview-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }",
            ".ext-preview-frame-wrap { height: 330px; min-height: 240px; border: 1px solid #cbd5e1; border-radius: 8px; overflow: hidden; background: #f1f5f9; position: relative; }",
            "#extLivePreviewFrame { width: 100%; height: 100%; border: none; background: #ffffff; }",
            ".ext-modal-footer { padding: 12px 20px; background: #f8fafc; border-top: 1px solid #e2e8f0; display: flex; flex-direction: column; gap: 10px; }",
            ".ext-matrix-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)) auto; gap: 10px; align-items: end; }",
            ".ext-matrix-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }",
            ".ext-matrix-field label { font-size: 11px; font-weight: 700; color: #475569; text-transform: uppercase; letter-spacing: 0.03em; }",
            ".ext-matrix-field select { height: 36px; padding: 0 8px; border-radius: 8px; border: 1px solid #cbd5e1; background: #ffffff; font-size: 12.5px; color: #0f172a; }",
            ".ext-btn-download { height: 36px; padding: 0 18px; border-radius: 8px; border: none; background: #1d4ed8; color: #ffffff; font-size: 13px; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 8px; white-space: nowrap; }",
            ".ext-btn-download:hover { background: #1e40af; }",
            ".ext-custom-order-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 8px 10px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; }",
            ".ext-custom-order-title { font-size: 11.5px; font-weight: 700; color: #334155; }",
            ".ext-custom-order-chips { display: flex; flex-wrap: wrap; gap: 6px; }",
            ".ext-order-chip { display: inline-flex; align-items: center; gap: 5px; padding: 3px 8px; border-radius: 999px; background: #eff6ff; border: 1px solid #bfdbfe; font-size: 11.5px; color: #1e3a8a; }",
            ".ext-mini-move { border: none; background: transparent; cursor: pointer; color: #1d4ed8; padding: 2px 4px; font-size: 10px; }",
            ".ext-mini-move:disabled { opacity: 0.3; cursor: not-allowed; }",
            "/* Lightbox Full Viewer Overlay */",
            ".ext-lightbox-overlay { position: fixed; inset: 0; z-index: 2147483646; background: rgba(15, 23, 42, 0.85); backdrop-filter: blur(4px); display: none; align-items: center; justify-content: center; padding: 18px; box-sizing: border-box; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; }",
            ".ext-lightbox-overlay.is-open { display: flex; }",
            ".ext-lightbox-shell { width: min(1040px, 100%); height: min(90vh, 860px); background: #0f172a; border: 1px solid #334155; border-radius: 14px; overflow: hidden; display: flex; flex-direction: column; box-shadow: 0 25px 65px rgba(0, 0, 0, 0.6); }",
            ".ext-lightbox-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 16px; background: #1e293b; color: #f8fafc; border-bottom: 1px solid #334155; flex-wrap: wrap; }",
            ".ext-lightbox-title { font-size: 14px; font-weight: 700; color: #f8fafc; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
            ".ext-lightbox-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }",
            ".ext-lightbox-stage { flex: 1 1 auto; overflow-y: auto; background: #0f172a; padding: 16px; display: flex; flex-direction: column; align-items: center; gap: 14px; }",
            ".ext-lightbox-page { max-width: 100%; background: #ffffff; border-radius: 6px; box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45); display: block; }",
            ".ext-lightbox-frame { flex: 1 1 auto; width: 100%; border: none; background: #1e293b; }",
            "/* Dark Theme Support */",
            "html[data-theme='dark'] .ext-modal-shell, html[data-theme='dark'] .ext-list-pane, html[data-theme='dark'] .ext-studio-pane, html[data-theme='dark'] .ext-card, html[data-theme='dark'] .ext-dock-item { background: #111827; border-color: #334155; color: #f1f5f9; }",
            "html[data-theme='dark'] .ext-modal-header, html[data-theme='dark'] .ext-modal-footer, html[data-theme='dark'] .ext-dropzone, html[data-theme='dark'] .ext-toggle-row { background: #1e293b; border-color: #334155; }",
            "html[data-theme='dark'] .ext-modal-title, html[data-theme='dark'] .ext-pane-head h3, html[data-theme='dark'] .ext-drop-text strong, html[data-theme='dark'] .ext-static-title { color: #f8fafc; }",
            "html[data-theme='dark'] .ext-modal-subtitle, html[data-theme='dark'] .ext-drop-text span, html[data-theme='dark'] .ext-card-meta, html[data-theme='dark'] .ext-control-row label, html[data-theme='dark'] .ext-matrix-field label, html[data-theme='dark'] .ext-inline-field label, html[data-theme='dark'] .ext-default-chk, html[data-theme='dark'] .ext-dock-sub { color: #cbd5e1; }",
            "html[data-theme='dark'] .ext-inline-title, html[data-theme='dark'] .ext-inline-lab, html[data-theme='dark'] .ext-inline-field input, html[data-theme='dark'] .ext-control-row select, html[data-theme='dark'] .ext-matrix-field select, html[data-theme='dark'] .ext-btn-secondary, html[data-theme='dark'] .ext-icon-btn, html[data-theme='dark'] .ext-close-btn { background: #0f172a; border-color: #475569; color: #f1f5f9; }",
            "html[data-theme='dark'] .ext-retention-notice { background: #422006; border-color: #854d0e; color: #fef3c7; }",
            "html[data-theme='dark'] .ext-merge-toggle { background: #1e293b; border-color: #475569; color: #e2e8f0; }",
            "html[data-theme='dark'] tr.ext-row-drop-active td { background: rgba(37, 99, 235, 0.25) !important; }",
            "@media (max-width: 960px) { .ext-workspace-grid { grid-template-columns: 1fr; } .ext-matrix-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } .ext-matrix-cta { grid-column: 1 / -1; } }",
            "@media (max-width: 560px) { .ext-matrix-grid { grid-template-columns: 1fr; } .ext-modal-header { flex-wrap: wrap; } }"
        ].join("\n");
        document.head.appendChild(style);
    }

    var previewHelperPromise = null;
    function ensureTemplatePreviewHelper() {
        if (global.TemplatePreviewHelper?.renderPdfBytesToDataUrl) {
            return Promise.resolve(global.TemplatePreviewHelper);
        }
        if (previewHelperPromise) return previewHelperPromise;
        previewHelperPromise = new Promise(function (resolve, reject) {
            var existing = document.querySelector('script[data-lf-tph="true"]');
            if (existing) {
                existing.addEventListener("load", function () { resolve(global.TemplatePreviewHelper); }, { once: true });
                existing.addEventListener("error", function () { previewHelperPromise = null; reject(new Error("Preview helper unavailable")); }, { once: true });
                setTimeout(function () { if (global.TemplatePreviewHelper) resolve(global.TemplatePreviewHelper); }, 80);
                return;
            }
            var s = document.createElement("script");
            s.src = "/js/templatePreviewHelper.js";
            s.async = true;
            s.dataset.lfTph = "true";
            s.onload = function () { resolve(global.TemplatePreviewHelper); };
            s.onerror = function () { previewHelperPromise = null; reject(new Error("Preview helper unavailable")); };
            document.head.appendChild(s);
        });
        return previewHelperPromise;
    }

    function escapeHtml(value) {
        return String(value ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function formatBytes(bytes) {
        var b = Number(bytes) || 0;
        if (b < 1024) return b + " B";
        if (b < 1024 * 1024) return (b / 1024).toFixed(1).replace(/\.0$/, "") + " KB";
        return (b / (1024 * 1024)).toFixed(2).replace(/\.00$/, "") + " MB";
    }

    function formatDateShort(dateVal) {
        var d = new Date(dateVal);
        if (Number.isNaN(d.getTime())) return "--";
        return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
    }

    function loadMatrixPrefs() {
        try {
            var raw = localStorage.getItem(MATRIX_STORAGE_KEY);
            return raw ? JSON.parse(raw) : null;
        } catch (e) {
            return null;
        }
    }

    function saveMatrixPrefs(prefs) {
        try {
            localStorage.setItem(MATRIX_STORAGE_KEY, JSON.stringify(prefs));
        } catch (e) { /* ignore quota errors */ }
    }

    function parseFilenameFromHeaders(response, fallbackName) {
        var directHeader = response.headers.get("X-Download-Filename");
        if (directHeader) return directHeader;
        var disp = response.headers.get("Content-Disposition") || "";
        var match = /filename="?([^";\r\n]+)"?/i.exec(disp);
        return (match && match[1]) ? match[1] : fallbackName;
    }

    function triggerBlobDownload(blob, filename) {
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = filename || "report.pdf";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1200);
    }

    function createController(deps) {
        if (global.__lfActiveExtReportsCtrl && typeof global.__lfActiveExtReportsCtrl.destroy === "function") {
            try { global.__lfActiveExtReportsCtrl.destroy(); } catch (e) {}
        }
        ensureExternalReportsStyles();

        var baseUrl = (deps && deps.baseUrl) || window.location.origin;
        var showToast = (deps && deps.showToast) || function (msg) { alert(msg); };
        var getLetterheadPref = (deps && deps.getLetterheadPreference) || function () { return "without"; };
        var onCountsChanged = (deps && deps.onCountsChanged) || function () {};
        var progressOverlay = (deps && deps.ReportDownloadBuffer) || null;
        var canWrite = typeof (deps && deps.canWrite) === "boolean" ? deps.canWrite : true;

        var state = {
            isOpen: false,
            bookingId: "",
            patientName: "",
            bookingStatus: "",
            attachments: [],
            storageSummary: null,
            activeAttachmentId: "",
            selectedIds: new Set(),
            customOrder: [],
            confirmDeleteId: "",
            uploadingQueue: [],
            dockTasks: [],
            previewBlobUrl: "",
            lightboxBlobUrl: "",
            lightboxAttId: "",
            lightboxOpen: false,
            cardThumbUrls: new Map(),
            previewTimer: null,
            previewAbort: null,
            previouslyFocused: null,
            matrix: Object.assign(
                {
                    content: "combined",
                    letterheadOverride: "allcases",
                    order: "ours-first",
                    output: "pdf",
                },
                loadMatrixPrefs() || {}
            ),
        };

        function resolveEffectiveLetterheadMode(overrideMode) {
            var mode = overrideMode || state.matrix.letterheadOverride || "allcases";
            if (mode === "allcases") {
                return getLetterheadPref() === "with" ? "with" : "without";
            }
            return mode;
        }

        function buildAttachmentFileUrl(attId, opts) {
            var options = opts || {};
            var params = [];
            if (options.inline) params.push("inline=1");
            if (options.preview) params.push("preview=1");
            if (options.explicitLetterhead === "1" || options.explicitLetterhead === "0") {
                params.push("letterhead=" + options.explicitLetterhead);
            } else if (!options.useAttachmentSettings) {
                var effMode = resolveEffectiveLetterheadMode();
                if (effMode === "with") params.push("letterhead=1");
                else if (effMode === "without") params.push("letterhead=0");
            }
            return baseUrl + "/api/v1/user/external-reports/" + encodeURIComponent(attId) + "/file" +
                (params.length ? "?" + params.join("&") : "");
        }

        var modalEl = null;
        var lightboxEl = null;
        var dockEl = null;

        function ensureDockMounted() {
            if (dockEl && dockEl.isConnected) return dockEl;
            var existing = document.getElementById("extRowUploadDock");
            if (existing) {
                dockEl = existing;
                return dockEl;
            }
            dockEl = document.createElement("div");
            dockEl.id = "extRowUploadDock";
            dockEl.className = "ext-floating-dock";
            dockEl.setAttribute("aria-live", "polite");
            document.body.appendChild(dockEl);
            dockEl.addEventListener("click", function (e) {
                var cancelId = e.target.closest("[data-dock-cancel]")?.getAttribute("data-dock-cancel");
                if (cancelId) {
                    var task = state.dockTasks.find(function (t) { return t.id === cancelId; });
                    if (task && task.xhr) task.xhr.abort();
                    return;
                }
                var dismissId = e.target.closest("[data-dock-dismiss]")?.getAttribute("data-dock-dismiss");
                if (dismissId) {
                    state.dockTasks = state.dockTasks.filter(function (t) { return t.id !== dismissId; });
                    renderDock();
                    return;
                }
                var viewBtn = e.target.closest("[data-dock-view]");
                if (viewBtn) {
                    var bId = viewBtn.getAttribute("data-booking-id") || "";
                    var pName = viewBtn.getAttribute("data-patient-name") || "";
                    var aId = viewBtn.getAttribute("data-att-id") || "";
                    var dockId = viewBtn.getAttribute("data-dock-view") || "";
                    state.dockTasks = state.dockTasks.filter(function (t) { return t.id !== dockId; });
                    renderDock();
                    open({ bookingId: bId, patientName: pName, focusAttachmentId: aId, openLightboxAfterLoad: Boolean(aId) });
                }
            });
            return dockEl;
        }

        function renderDock() {
            var dock = ensureDockMounted();
            if (state.dockTasks.length === 0) {
                dock.innerHTML = "";
                return;
            }
            dock.innerHTML = state.dockTasks.map(function (t) {
                var cls = t.status === "done" ? "is-done" : t.status === "error" ? "is-error" : "";
                return [
                    '<div class="ext-dock-item ' + cls + '">',
                    '  <div class="ext-dock-head">',
                    '    <span>' + escapeHtml(t.status === "done" ? "Attached cleanly" : t.status === "error" ? "Upload failed" : "Attaching to #" + t.bookingId) + "</span>",
                    t.status === "uploading"
                        ? '<button type="button" class="ext-upload-cancel" data-dock-cancel="' + escapeHtml(t.id) + '">Cancel</button>'
                        : '<button type="button" class="ext-upload-dismiss" data-dock-dismiss="' + escapeHtml(t.id) + '" aria-label="Dismiss">&times;</button>',
                    "  </div>",
                    '  <div class="ext-dock-sub">' + escapeHtml(t.label) + (t.patientName ? " • " + escapeHtml(t.patientName) : "") + "</div>",
                    t.status === "uploading"
                        ? '<div class="ext-upload-bar-wrap"><div class="ext-upload-bar" style="width:' + Math.min(100, t.percent) + '%"></div></div><div class="ext-dock-sub">' + escapeHtml(t.message) + "</div>"
                        : '<div class="ext-dock-sub">' + escapeHtml(t.message) + "</div>",
                    t.status === "done"
                        ? '<div class="ext-dock-actions"><button type="button" class="ext-btn-primary" data-dock-view="' + escapeHtml(t.id) + '" data-booking-id="' + escapeHtml(t.bookingId) + '" data-patient-name="' + escapeHtml(t.patientName) + '" data-att-id="' + escapeHtml(t.createdAttachmentId || "") + '"><i class="fa-solid fa-eye"></i> Preview &amp; Open</button></div>'
                        : "",
                    "</div>",
                ].join("");
            }).join("");
        }

        function refreshBookingCountsQuietly(bookingId) {
            return fetch(
                baseUrl + "/api/v1/user/bookings/" + encodeURIComponent(bookingId) + "/external-reports",
                { method: "GET", credentials: "include" }
            )
                .then(function (r) { return r.ok ? r.json() : null; })
                .then(function (data) {
                    if (!data || !Array.isArray(data.attachments)) return;
                    var list = data.attachments;
                    onCountsChanged(bookingId, {
                        count: list.length,
                        expiringSoonCount: list.filter(function (a) { return Number(a.daysLeft) <= 7; }).length,
                        criticalExpiringCount: list.filter(function (a) { return Number(a.daysLeft) <= 2; }).length,
                        defaultCount: list.filter(function (a) { return a.includeByDefault !== false; }).length,
                    });
                })
                .catch(function () {});
        }

        /**
         * Direct drag-and-drop upload from ANY booking row in All Cases table.
         */
        function uploadFilesDirectly(opts) {
            if (!canWrite) {
                showToast("View-only access: booking or test permission required to upload.", "error");
                return;
            }
            var bookingId = String((opts && opts.bookingId) || "").trim();
            var patientName = String((opts && opts.patientName) || "").trim();
            var files = Array.from((opts && opts.files) || []).filter(Boolean);
            if (!bookingId || files.length === 0) return;

            var label = files.length === 1 ? (files[0].name || "file") : files.length + " files";
            var taskId = "dock_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6);
            var task = {
                id: taskId,
                bookingId: bookingId,
                patientName: patientName,
                label: label,
                percent: 5,
                status: "uploading",
                message: "Uploading 0%...",
                createdAttachmentId: "",
                xhr: null,
            };
            state.dockTasks.push(task);
            renderDock();

            var formData = new FormData();
            files.forEach(function (file) {
                formData.append("files", file, file.name || "pasted-report.png");
            });
            formData.append("sourceLabName", "Reference lab");
            formData.append("applyLetterhead", "true");
            formData.append("fitMode", "fit-inside-safe-area");

            var xhr = new XMLHttpRequest();
            task.xhr = xhr;
            xhr.open(
                "POST",
                baseUrl + "/api/v1/user/bookings/" + encodeURIComponent(bookingId) + "/external-reports",
                true
            );
            xhr.withCredentials = true;

            xhr.upload.onprogress = function (ev) {
                if (ev.lengthComputable && ev.total > 0) {
                    var pct = Math.round((ev.loaded / ev.total) * 90);
                    task.percent = pct;
                    task.message = pct >= 90 ? "Validating & processing PDF..." : "Uploading " + pct + "%";
                    renderDock();
                }
            };

            xhr.onload = function () {
                var body = {};
                try { body = JSON.parse(xhr.responseText || "{}"); } catch (e) {}
                if (xhr.status >= 200 && xhr.status < 300) {
                    var uploaded = Array.isArray(body.attachments) ? body.attachments : [];
                    task.percent = 100;
                    task.status = "done";
                    task.createdAttachmentId = uploaded[0] ? String(uploaded[0]._id) : "";
                    task.message = body.message || "Attached cleanly to #" + bookingId;
                    renderDock();
                    showToast(task.message, "success");
                    refreshBookingCountsQuietly(bookingId);
                    if (state.isOpen && state.bookingId === bookingId) {
                        if (task.createdAttachmentId) state.activeAttachmentId = task.createdAttachmentId;
                        fetchBookingAttachments().catch(function () {});
                    }
                    setTimeout(function () {
                        state.dockTasks = state.dockTasks.filter(function (x) { return x.id !== taskId; });
                        renderDock();
                    }, 9000);
                } else {
                    task.percent = 100;
                    task.status = "error";
                    task.message = body.message || "Upload failed (HTTP " + xhr.status + ")";
                    renderDock();
                    showToast(task.message, "error");
                }
            };

            xhr.onerror = function () {
                task.status = "error";
                task.message = "Network error during upload.";
                renderDock();
                showToast("Network error during upload.", "error");
            };

            xhr.onabort = function () {
                task.status = "error";
                task.message = "Upload cancelled.";
                renderDock();
            };

            xhr.send(formData);
        }

        function ensureLightboxMounted() {
            var existing = document.getElementById("extLightboxModal");
            if (existing) {
                lightboxEl = existing;
                return lightboxEl;
            }
            lightboxEl = document.createElement("div");
            lightboxEl.id = "extLightboxModal";
            lightboxEl.className = "ext-lightbox-overlay";
            lightboxEl.setAttribute("role", "dialog");
            lightboxEl.setAttribute("aria-modal", "true");
            lightboxEl.setAttribute("aria-labelledby", "extLightboxTitle");
            lightboxEl.hidden = true;
            lightboxEl.innerHTML = [
                '<div class="ext-lightbox-shell">',
                '  <div class="ext-lightbox-bar">',
                '    <span class="ext-lightbox-title" id="extLightboxTitle">File Preview</span>',
                '    <div class="ext-lightbox-actions">',
                '      <button type="button" class="ext-btn-secondary" id="extLbNewTabBtn"><i class="fa-solid fa-up-right-from-square"></i> Open in New Tab</button>',
                '      <button type="button" class="ext-btn-primary" id="extLbDownloadBtn"><i class="fa-solid fa-download"></i> Download</button>',
                '      <button type="button" class="ext-btn-danger-sm" id="extLbDeleteBtn" style="height:32px;padding:0 12px;"><i class="fa-solid fa-trash-can"></i> Delete</button>',
                '      <button type="button" class="ext-close-btn" id="extLbCloseBtn" aria-label="Close full preview">&times;</button>',
                "    </div>",
                "  </div>",
                '  <div class="ext-lightbox-stage" id="extLightboxStage">',
                '    <div class="ext-thumb-loading" style="color:#cbd5e1;padding:40px;"><i class="fa-solid fa-spinner fa-spin"></i> Rendering file preview...</div>',
                "  </div>",
                '  <iframe id="extLightboxFrame" class="ext-lightbox-frame" title="Full report file preview" hidden></iframe>',
                "</div>",
            ].join("");
            document.body.appendChild(lightboxEl);

            lightboxEl.addEventListener("click", function (e) {
                if (e.target === lightboxEl) closeLightbox();
            });
            document.getElementById("extLbCloseBtn").addEventListener("click", closeLightbox);
            document.getElementById("extLbNewTabBtn").addEventListener("click", function () {
                if (state.lightboxBlobUrl) {
                    var w = window.open(state.lightboxBlobUrl, "_blank");
                    if (w) w.opener = null;
                }
            });
            document.getElementById("extLbDownloadBtn").addEventListener("click", function () {
                var att = state.attachments.find(function (a) { return String(a._id) === String(state.lightboxAttId); });
                if (att) handleDownloadSingle(att);
            });
            document.getElementById("extLbDeleteBtn").addEventListener("click", function () {
                if (!state.lightboxAttId || !canWrite) return;
                var targetId = state.lightboxAttId;
                closeLightbox();
                state.confirmDeleteId = targetId;
                renderAttachmentList();
                var cardEl = modalEl && modalEl.querySelector('.ext-card[data-att-id="' + targetId + '"]');
                if (cardEl && typeof cardEl.scrollIntoView === "function") {
                    cardEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
                }
            });

            return lightboxEl;
        }

        async function openLightboxForAttachment(att, opts) {
            if (!att) return;
            ensureLightboxMounted();
            state.lightboxAttId = String(att._id);
            state.lightboxOpen = true;
            var titleEl = document.getElementById("extLightboxTitle");
            var delBtn = document.getElementById("extLbDeleteBtn");
            var stage = document.getElementById("extLightboxStage");
            var frame = document.getElementById("extLightboxFrame");
            if (titleEl) {
                titleEl.textContent = (att.displayLabel || att.originalFileName || "External Report") +
                    " (" + att.pageCount + (att.pageCount === 1 ? " page" : " pages") + ")";
            }
            if (delBtn) delBtn.style.display = canWrite ? "inline-flex" : "none";
            if (frame) { frame.hidden = true; frame.removeAttribute("src"); }
            if (stage) {
                stage.hidden = false;
                stage.innerHTML = '<div style="color:#cbd5e1;padding:40px;font-size:13px;"><i class="fa-solid fa-spinner fa-spin"></i> Loading preview...</div>';
            }
            lightboxEl.hidden = false;
            lightboxEl.classList.add("is-open");

            try {
                var fileUrl = buildAttachmentFileUrl(att._id, Object.assign({ inline: true }, opts || {}));
                var resp = await fetch(
                    fileUrl,
                    { method: "GET", credentials: "include" }
                );
                if (!resp.ok) {
                    var err = await resp.json().catch(function () { return {}; });
                    throw new Error(err.message || "Could not load file preview.");
                }
                var blob = await resp.blob();
                if (state.lightboxBlobUrl) {
                    try { URL.revokeObjectURL(state.lightboxBlobUrl); } catch (e) {}
                }
                state.lightboxBlobUrl = URL.createObjectURL(blob);
                if (!state.lightboxOpen) return;

                try {
                    var helper = await ensureTemplatePreviewHelper();
                    var pdfjsLib = await helper.ensurePdfJsLoaded();
                    var bytes = new Uint8Array(await blob.arrayBuffer());
                    var docTask = pdfjsLib.getDocument({ data: bytes, disableWorker: false, verbosity: 0 });
                    var pdfDoc = await docTask.promise;
                    if (!state.lightboxOpen) { pdfDoc.destroy?.(); return; }
                    if (stage) stage.innerHTML = "";
                    var maxRender = Math.min(pdfDoc.numPages || 1, 50);
                    for (var pIdx = 1; pIdx <= maxRender; pIdx++) {
                        var page = await pdfDoc.getPage(pIdx);
                        var baseVp = page.getViewport({ scale: 1 });
                        var scale = Math.max(0.5, Math.min(2.2, 880 / Math.max(1, baseVp.width)));
                        var vp = page.getViewport({ scale: scale });
                        var canvas = document.createElement("canvas");
                        canvas.className = "ext-lightbox-page";
                        canvas.width = Math.round(vp.width);
                        canvas.height = Math.round(vp.height);
                        var ctx = canvas.getContext("2d");
                        if (ctx) {
                            ctx.fillStyle = "#ffffff";
                            ctx.fillRect(0, 0, canvas.width, canvas.height);
                            await page.render({ canvasContext: ctx, viewport: vp }).promise;
                        }
                        if (stage && state.lightboxOpen) stage.appendChild(canvas);
                    }
                    pdfDoc.destroy?.();
                } catch (pdfRenderErr) {
                    if (stage) stage.hidden = true;
                    if (frame && state.lightboxOpen) {
                        frame.hidden = false;
                        frame.src = state.lightboxBlobUrl;
                    }
                }
            } catch (err) {
                showToast(err.message || "Failed to open preview.", "error");
                closeLightbox();
            }
        }

        function closeLightbox() {
            if (!lightboxEl) return;
            state.lightboxOpen = false;
            state.lightboxAttId = "";
            var frame = document.getElementById("extLightboxFrame");
            var stage = document.getElementById("extLightboxStage");
            if (frame) { frame.hidden = true; frame.removeAttribute("src"); }
            if (stage) { stage.innerHTML = ""; }
            if (state.lightboxBlobUrl) {
                try { URL.revokeObjectURL(state.lightboxBlobUrl); } catch (e) {}
                state.lightboxBlobUrl = "";
            }
            lightboxEl.classList.remove("is-open");
            lightboxEl.hidden = true;
        }

        function ensureModalMounted() {
            var existing = document.getElementById("externalReportsModal");
            if (existing) {
                modalEl = existing;
                if (existing.parentElement !== document.body) {
                    document.body.appendChild(existing);
                }
                return modalEl;
            }

            modalEl = document.createElement("div");
            modalEl.id = "externalReportsModal";
            modalEl.className = "ext-modal-overlay";
            modalEl.setAttribute("role", "dialog");
            modalEl.setAttribute("aria-modal", "true");
            modalEl.setAttribute("aria-labelledby", "extModalTitle");
            modalEl.hidden = true;

            modalEl.innerHTML = [
                '<div class="ext-modal-shell" tabindex="-1">',
                '  <header class="ext-modal-header">',
                '    <div class="ext-header-left">',
                '      <div class="ext-header-icon" aria-hidden="true"><i class="fa-solid fa-paperclip"></i></div>',
                '      <div>',
                '        <h2 class="ext-modal-title" id="extModalTitle">External Reports</h2>',
                '        <p class="ext-modal-subtitle" id="extModalSubtitle">Booking —</p>',
                "      </div>",
                "    </div>",
                '    <div class="ext-header-right">',
                '      <div class="ext-storage-pill" id="extStoragePill" aria-live="polite" title="Active external attachment storage used by your lab"></div>',
                '      <button type="button" class="ext-close-btn" id="extModalCloseBtn" aria-label="Close external reports dialog">',
                '        <i class="fa-solid fa-xmark"></i>',
                "      </button>",
                "    </div>",
                "  </header>",

                '  <div class="ext-retention-notice" role="note">',
                '    <i class="fa-solid fa-clock-rotate-left" aria-hidden="true"></i>',
                "    <span><strong>60-Day Retention Policy:</strong> External reports are automatically and permanently deleted 60 days after upload. Download a copy if you need it longer.</span>",
                "  </div>",

                '  <div class="ext-modal-body">',
                '    <section class="ext-upload-section" aria-label="Upload external reports">',
                '      <div class="ext-dropzone" id="extDropZone" tabindex="0" role="button" aria-label="Drop PDF, JPG, or PNG files here, click to browse, or paste from clipboard">',
                '        <input type="file" id="extFileInput" accept=".pdf,application/pdf,image/jpeg,image/png,.jpg,.jpeg" multiple hidden>',
                '        <div class="ext-dropzone-content">',
                '          <span class="ext-drop-icon" aria-hidden="true"><i class="fa-solid fa-cloud-arrow-up"></i></span>',
                '          <div class="ext-drop-text">',
                "            <strong>Drop outsourced lab PDFs or images here</strong>",
                "            <span>Supports PDF, JPG, PNG (max 15 MB &amp; 50 pages each, up to 10/booking) — click to browse, press <kbd>Ctrl+V</kbd> to paste, or drop straight onto any row!</span>",
                "          </div>",
                '          <div class="ext-upload-meta-inputs">',
                '            <div class="ext-inline-field">',
                '              <label for="extUploadSourceLab">Source Lab</label>',
                '              <input type="text" id="extUploadSourceLab" value="Reference lab" maxlength="120" placeholder="Reference lab">',
                "            </div>",
                '            <button type="button" class="ext-btn-primary" id="extBrowseBtn">',
                '              <i class="fa-solid fa-plus"></i> Choose Files',
                "            </button>",
                "          </div>",
                "        </div>",
                "      </div>",
                '      <div class="ext-readonly-note" id="extReadonlyBanner" hidden>',
                '        <i class="fa-solid fa-lock"></i> View &amp; download access only. Upload, crop edit, reorder, and delete require Booking or Test management permission.',
                "      </div>",
                '      <div class="ext-upload-queue" id="extUploadQueue" aria-live="polite"></div>',
                "    </section>",

                '    <div class="ext-workspace-grid">',
                '      <section class="ext-list-pane" aria-label="Attached external reports">',
                '        <div class="ext-pane-head">',
                '          <h3>Attached Files (<span id="extAttachCount">0</span>)</h3>',
                '          <span class="ext-pane-hint">Click thumbnail to open preview • Drag or ↑/↓ to reorder</span>',
                "        </div>",
                '        <div class="ext-cards-container" id="extCardsContainer"></div>',
                "      </section>",

                '      <section class="ext-studio-pane" aria-label="Letterhead &amp; Live First-Page Preview">',
                '        <div class="ext-pane-head">',
                '          <h3 id="extStudioHeading">Letterhead &amp; Crop Studio</h3>',
                '          <span class="ext-preview-status" id="extPreviewStatus" aria-live="polite"></span>',
                "        </div>",
                '        <div id="extStudioEmpty" class="ext-studio-empty">Select or upload a file on the left to preview, crop, stamp your letterhead, or open full view.</div>',
                '        <div id="extStudioControls" class="ext-studio-controls" hidden>',
                '          <div class="ext-control-row ext-toggle-row">',
                '            <label for="extApplyLetterheadToggle">Apply Our Letterhead</label>',
                '            <input type="checkbox" id="extApplyLetterheadToggle" class="ext-switch">',
                "          </div>",
                '          <div class="ext-control-row">',
                '            <div class="ext-range-label">',
                '              <label for="extCropTopRange">Crop Other Lab Header (Top)</label>',
                '              <span class="ext-mm-val"><strong id="extCropTopVal">0</strong> mm</span>',
                "            </div>",
                '            <input type="range" id="extCropTopRange" min="0" max="60" step="0.5" value="0">',
                "          </div>",
                '          <div class="ext-control-row">',
                '            <div class="ext-range-label">',
                '              <label for="extCropBottomRange">Crop Other Lab Footer (Bottom)</label>',
                '              <span class="ext-mm-val"><strong id="extCropBottomVal">0</strong> mm</span>',
                "            </div>",
                '            <input type="range" id="extCropBottomRange" min="0" max="60" step="0.5" value="0">',
                "          </div>",
                '          <div class="ext-control-row">',
                '            <label for="extFitModeSelect">Letterhead Fit Mode</label>',
                '            <select id="extFitModeSelect">',
                '              <option value="overlay">Overlay on letterhead as-is</option>',
                '              <option value="fit-inside-safe-area">Fit inside letterhead safe area (no overlap)</option>',
                "            </select>",
                "          </div>",
                '          <div class="ext-preview-toolbar">',
                '            <div class="ext-studio-btn-row" id="extStudioActionBtns">',
                '              <button type="button" class="ext-btn-primary" id="extSaveSettingsBtn"><i class="fa-solid fa-check"></i> Save Settings</button>',
                '              <button type="button" class="ext-btn-secondary" id="extApplyAllSettingsBtn" title="Apply these settings to every attachment"><i class="fa-solid fa-copy"></i> Apply to All</button>',
                "            </div>",
                '            <div class="ext-studio-btn-row">',
                '              <button type="button" class="ext-btn-secondary" id="extOpenFullscreenBtn" title="Open large preview popup"><i class="fa-solid fa-expand"></i> Large View</button>',
                '              <button type="button" class="ext-btn-secondary" id="extOpenNewTabBtn" title="Open in browser tab"><i class="fa-solid fa-up-right-from-square"></i> New Tab</button>',
                "            </div>",
                "          </div>",
                '          <div class="ext-preview-frame-wrap">',
                '            <iframe id="extLivePreviewFrame" title="First-page letterhead live preview"></iframe>',
                "          </div>",
                "        </div>",
                "      </section>",
                "    </div>",
                "  </div>",

                '  <footer class="ext-modal-footer">',
                '    <div class="ext-matrix-grid">',
                '      <div class="ext-matrix-field">',
                '        <label for="extMatrixContent">Content</label>',
                '        <select id="extMatrixContent">',
                '          <option value="combined">Combined (Our report + selected externals)</option>',
                '          <option value="ours">Our report only</option>',
                '          <option value="external">External report(s) only</option>',
                "        </select>",
                "      </div>",
                '      <div class="ext-matrix-field">',
                '        <label for="extMatrixLetterhead">Letterhead</label>',
                '        <select id="extMatrixLetterhead">',
                '          <option value="allcases">Match All Cases toggle (With / Without)</option>',
                '          <option value="per-attachment">Per-attachment (Studio setting)</option>',
                '          <option value="with">With Letterhead (apply to all)</option>',
                '          <option value="without">Without Letterhead (strip all)</option>',
                "        </select>",
                "      </div>",
                '      <div class="ext-matrix-field">',
                '        <label for="extMatrixOrder">Order</label>',
                '        <select id="extMatrixOrder">',
                '          <option value="ours-first">Our report first</option>',
                '          <option value="externals-first">External reports first</option>',
                '          <option value="custom">Custom order (reorder below)</option>',
                "        </select>",
                "      </div>",
                '      <div class="ext-matrix-field">',
                '        <label for="extMatrixOutput">Output</label>',
                '        <select id="extMatrixOutput">',
                '          <option value="pdf">One merged PDF</option>',
                '          <option value="zip">ZIP of separate PDFs</option>',
                "        </select>",
                "      </div>",
                '      <div class="ext-matrix-cta">',
                '        <button type="button" class="ext-btn-download" id="extDownloadCombinedBtn">',
                '          <i class="fa-solid fa-file-arrow-down"></i>',
                '          <span id="extDownloadCombinedLabel">Download Combined PDF</span>',
                "        </button>",
                "      </div>",
                "    </div>",
                '    <div class="ext-custom-order-bar" id="extCustomOrderBar" hidden>',
                '      <span class="ext-custom-order-title"><i class="fa-solid fa-arrow-up-arrow-down"></i> Custom Merge Sequence:</span>',
                '      <div class="ext-custom-order-chips" id="extCustomOrderChips"></div>',
                "    </div>",
                "  </footer>",
                "</div>",
            ].join("\n");

            document.body.appendChild(modalEl);
            bindModalStaticEvents();
            return modalEl;
        }

        function revokeCardThumbUrls() {
            state.cardThumbUrls.forEach(function (entry) {
                if (entry && !entry.isDataUrl && entry.url) {
                    try { URL.revokeObjectURL(entry.url); } catch (e) {}
                } else if (typeof entry === "string") {
                    try { URL.revokeObjectURL(entry); } catch (e) {}
                }
            });
            state.cardThumbUrls.clear();
        }

        function revokePreviewUrl() {
            if (state.previewBlobUrl) {
                try { URL.revokeObjectURL(state.previewBlobUrl); } catch (e) {}
                state.previewBlobUrl = "";
            }
        }

        function handleKeyboardTrap(e) {
            if (state.lightboxOpen) {
                if (e.key === "Escape") {
                    e.preventDefault();
                    closeLightbox();
                }
                return;
            }
            if (!state.isOpen || !modalEl) return;
            if (e.key === "Escape") {
                e.preventDefault();
                close();
                return;
            }
            if (e.key !== "Tab") return;

            var focusables = Array.from(
                modalEl.querySelectorAll(
                    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
                )
            ).filter(function (el) {
                return el.offsetParent !== null || el.getClientRects().length > 0;
            });

            if (focusables.length === 0) return;
            var first = focusables[0];
            var last = focusables[focusables.length - 1];
            if (e.shiftKey && document.activeElement === first) {
                e.preventDefault();
                last.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first.focus();
            }
        }

        function handlePaste(e) {
            if (!state.isOpen || !canWrite) return;
            var tag = (e.target && e.target.tagName) || "";
            if (tag === "INPUT" || tag === "TEXTAREA") return;
            var clipboard = e.clipboardData || window.clipboardData;
            if (!clipboard || !clipboard.items) return;

            var files = [];
            for (var i = 0; i < clipboard.items.length; i++) {
                var item = clipboard.items[i];
                if (item.kind === "file") {
                    var f = item.getAsFile();
                    if (f) files.push(f);
                }
            }
            if (files.length > 0) {
                e.preventDefault();
                queueAndUploadFiles(files);
            }
        }

        function syncMatrixControls() {
            if (!modalEl) return;
            var contentSel = document.getElementById("extMatrixContent");
            var lhSel = document.getElementById("extMatrixLetterhead");
            var orderSel = document.getElementById("extMatrixOrder");
            var outSel = document.getElementById("extMatrixOutput");
            var btnLabel = document.getElementById("extDownloadCombinedLabel");

            if (contentSel) contentSel.value = state.matrix.content;
            if (lhSel) lhSel.value = state.matrix.letterheadOverride;
            if (orderSel) orderSel.value = state.matrix.order;
            if (outSel) outSel.value = state.matrix.output;

            if (btnLabel) {
                var map = {
                    combined: state.matrix.output === "zip" ? "Download Combined ZIP" : "Download Combined PDF",
                    ours: state.matrix.output === "zip" ? "Download Our Report ZIP" : "Download Our Report",
                    external: state.matrix.output === "zip" ? "Download External ZIP" : "Download External PDF",
                };
                btnLabel.textContent = map[state.matrix.content] || "Download Report";
            }

            renderCustomOrderBar();
        }

        function rebuildCustomOrderSequence() {
            var activeIds = state.attachments.map(function (a) { return String(a._id); });
            var next = [];
            if (state.customOrder.length > 0) {
                state.customOrder.forEach(function (item) {
                    if (item === "__OURS__" || activeIds.indexOf(item) !== -1) {
                        if (next.indexOf(item) === -1) next.push(item);
                    }
                });
            }
            if (next.indexOf("__OURS__") === -1) next.unshift("__OURS__");
            activeIds.forEach(function (id) {
                if (next.indexOf(id) === -1) next.push(id);
            });
            state.customOrder = next;
        }

        function renderCustomOrderBar() {
            var bar = document.getElementById("extCustomOrderBar");
            var chips = document.getElementById("extCustomOrderChips");
            if (!bar || !chips) return;

            if (state.matrix.order !== "custom" || state.matrix.content === "ours") {
                bar.hidden = true;
                return;
            }
            bar.hidden = false;
            rebuildCustomOrderSequence();

            var byId = new Map(state.attachments.map(function (a) { return [String(a._id), a]; }));
            var visibleItems = state.customOrder.filter(function (key) {
                if (key === "__OURS__") return state.matrix.content === "combined";
                return state.selectedIds.has(key) && byId.has(key);
            });

            chips.innerHTML = visibleItems
                .map(function (key, idx) {
                    var label = key === "__OURS__" ? "Our Lab Report" : (byId.get(key)?.displayLabel || "External");
                    return [
                        '<span class="ext-order-chip" data-order-key="' + escapeHtml(key) + '">',
                        '  <span class="ext-order-num">' + (idx + 1) + ".</span>",
                        '  <span class="ext-order-name">' + escapeHtml(label) + "</span>",
                        '  <button type="button" class="ext-mini-move" data-move="left" aria-label="Move earlier in merge" ' + (idx === 0 ? "disabled" : "") + '><i class="fa-solid fa-chevron-left"></i></button>',
                        '  <button type="button" class="ext-mini-move" data-move="right" aria-label="Move later in merge" ' + (idx === visibleItems.length - 1 ? "disabled" : "") + '><i class="fa-solid fa-chevron-right"></i></button>',
                        "</span>",
                    ].join("");
                })
                .join("");
        }

        function renderStorageSummary() {
            var pill = document.getElementById("extStoragePill");
            if (!pill) return;
            var s = state.storageSummary;
            if (!s) { pill.textContent = ""; return; }
            var used = formatBytes(s.totalBytes);
            var cap = formatBytes(s.quotaBytes);
            var soonText = s.expiringSoonCount > 0 ? " • " + s.expiringSoonCount + " expiring ≤7d" : "";
            pill.textContent = "Storage: " + used + " / " + cap + soonText;
        }

        function updateTableRowBadgeFromCurrentAttachments() {
            var total = state.attachments.length;
            var soon = state.attachments.filter(function (a) { return Number(a.daysLeft) <= 7; }).length;
            var crit = state.attachments.filter(function (a) { return Number(a.daysLeft) <= 2; }).length;
            var def = state.attachments.filter(function (a) { return a.includeByDefault !== false; }).length;
            onCountsChanged(state.bookingId, {
                count: total,
                expiringSoonCount: soon,
                criticalExpiringCount: crit,
                defaultCount: def,
            });
        }

        function renderThumbPreview(container, srcUrl, title, isImageDataUrl) {
            if (isImageDataUrl) {
                container.innerHTML =
                    '<img class="ext-thumb-img" src="' +
                    srcUrl +
                    '" alt="Preview of ' +
                    escapeHtml(title || "External report") +
                    '"><span class="ext-thumb-overlay"><i class="fa-solid fa-eye"></i> View</span>';
                return;
            }
            container.innerHTML =
                '<iframe class="ext-thumb-iframe" src="' +
                srcUrl +
                '" title="Page 1 thumbnail for ' +
                escapeHtml(title || "External report") +
                '"></iframe><span class="ext-thumb-overlay"><i class="fa-solid fa-eye"></i> View</span>';
        }

        function loadCardThumbnail(att) {
            var container = modalEl && modalEl.querySelector('.ext-thumb-slot[data-att-id="' + att._id + '"]');
            if (!container) return;
            if (state.cardThumbUrls.has(att._id)) {
                var cached = state.cardThumbUrls.get(att._id);
                renderThumbPreview(container, cached.url, att.displayLabel, cached.isDataUrl);
                return;
            }

            fetch(baseUrl + "/api/v1/user/external-reports/" + encodeURIComponent(att._id) + "/file?preview=1&inline=1", {
                method: "GET",
                credentials: "include",
            })
                .then(function (resp) {
                    if (!resp.ok) throw new Error("HTTP " + resp.status);
                    return resp.blob();
                })
                .then(async function (blob) {
                    if (!state.isOpen) return;
                    try {
                        var helper = await ensureTemplatePreviewHelper();
                        var bytes = new Uint8Array(await blob.arrayBuffer());
                        var rendered = await helper.renderPdfBytesToDataUrl(bytes, { targetWidth: 220 });
                        if (rendered?.dataUrl && state.isOpen) {
                            state.cardThumbUrls.set(att._id, { url: rendered.dataUrl, isDataUrl: true });
                            var imgTarget = modalEl && modalEl.querySelector('.ext-thumb-slot[data-att-id="' + att._id + '"]');
                            if (imgTarget) renderThumbPreview(imgTarget, rendered.dataUrl, att.displayLabel, true);
                            return;
                        }
                    } catch (e) { /* fall back to blob iframe */ }
                    var blobUrl = URL.createObjectURL(blob);
                    state.cardThumbUrls.set(att._id, { url: blobUrl, isDataUrl: false });
                    var target = modalEl && modalEl.querySelector('.ext-thumb-slot[data-att-id="' + att._id + '"]');
                    if (target) renderThumbPreview(target, blobUrl, att.displayLabel, false);
                })
                .catch(function () {
                    var target = modalEl && modalEl.querySelector('.ext-thumb-slot[data-att-id="' + att._id + '"]');
                    if (target) {
                        target.innerHTML = '<div class="ext-thumb-fallback"><i class="fa-regular fa-file-pdf"></i><span>Open File</span></div>';
                    }
                });
        }

        function renderAttachmentList() {
            var container = document.getElementById("extCardsContainer");
            var countEl = document.getElementById("extAttachCount");
            if (!container) return;
            if (countEl) countEl.textContent = String(state.attachments.length);

            if (state.attachments.length === 0) {
                container.innerHTML = [
                    '<div class="ext-empty-cards">',
                    '  <i class="fa-regular fa-folder-open" aria-hidden="true"></i>',
                    "  <p>No external reports attached to this booking yet.</p>",
                    "  <span>Upload an outsourced PDF or image above, or drag &amp; drop onto any booking row.</span>",
                    "</div>",
                ].join("");
                return;
            }

            container.innerHTML = state.attachments
                .map(function (att, index) {
                    var isActive = String(att._id) === String(state.activeAttachmentId);
                    var isChecked = state.selectedIds.has(String(att._id));
                    var isConfirmingDelete = String(att._id) === String(state.confirmDeleteId);
                    var daysLeft = Number(att.daysLeft || 0);
                    var chipCls = daysLeft <= 2 ? "is-critical" : daysLeft <= 7 ? "is-warning" : "is-normal";
                    var countdownText =
                        daysLeft <= 0
                            ? "Expiring today"
                            : "Auto-deletes in " + daysLeft + (daysLeft === 1 ? " day" : " days");

                    return [
                        '<article class="ext-card ' + (isActive ? "is-selected" : "") + '" data-att-id="' + escapeHtml(att._id) + '" draggable="' + (canWrite ? "true" : "false") + '">',
                        '  <div class="ext-card-top">',
                        '    <div class="ext-card-select-wrap">',
                        '      <input type="checkbox" class="ext-include-combine" id="extComb_' + escapeHtml(att._id) + '" data-att-id="' + escapeHtml(att._id) + '" ' + (isChecked ? "checked" : "") + ' aria-label="Include ' + escapeHtml(att.displayLabel) + ' in download">',
                        '      <button type="button" class="ext-thumb-slot" data-action="view-fullscreen" data-att-id="' + escapeHtml(att._id) + '" title="Click to open large preview" aria-label="Open full preview of ' + escapeHtml(att.displayLabel) + '">',
                        '        <div class="ext-thumb-loading"><i class="fa-solid fa-spinner fa-spin"></i></div>',
                        "      </button>",
                        "    </div>",
                        '    <div class="ext-card-main">',
                        '      <div class="ext-card-title-row">',
                        canWrite
                            ? '        <input type="text" class="ext-inline-title" value="' + escapeHtml(att.displayLabel) + '" data-field="displayLabel" maxlength="160" aria-label="Report display label">'
                            : '        <span class="ext-static-title">' + escapeHtml(att.displayLabel) + "</span>",
                        '        <span class="ext-expiry-chip ' + chipCls + '" aria-live="polite"><i class="fa-regular fa-hourglass-half"></i> ' + escapeHtml(countdownText) + "</span>",
                        "      </div>",
                        '      <div class="ext-card-lab-row">',
                        '        <label class="ext-mini-label" for="extLab_' + escapeHtml(att._id) + '">Lab:</label>',
                        canWrite
                            ? '        <input type="text" class="ext-inline-lab" id="extLab_' + escapeHtml(att._id) + '" value="' + escapeHtml(att.sourceLabName || "Reference lab") + '" data-field="sourceLabName" maxlength="120">'
                            : '        <span class="ext-static-lab">' + escapeHtml(att.sourceLabName || "Reference lab") + "</span>",
                        canWrite
                            ? '        <button type="button" class="ext-save-inline-btn" data-action="save-meta" title="Save label and source lab name"><i class="fa-solid fa-floppy-disk"></i> Save</button>'
                            : "",
                        "      </div>",
                        '      <div class="ext-card-meta">',
                        '        <span><i class="fa-regular fa-file-lines"></i> ' + att.pageCount + (att.pageCount === 1 ? " pg" : " pgs") + "</span>",
                        "        <span>" + escapeHtml(formatBytes(att.bytes)) + "</span>",
                        "        <span>By " + escapeHtml(att.uploadedBy?.name || att.uploadedBy?.role || "Staff") + "</span>",
                        "        <span>" + escapeHtml(formatDateShort(att.uploadedAt)) + "</span>",
                        "      </div>",
                        '      <div class="ext-card-controls">',
                        '        <label class="ext-default-chk">',
                        '          <input type="checkbox" class="ext-default-toggle" ' + (att.includeByDefault ? "checked" : "") + " " + (canWrite ? "" : "disabled") + ">",
                        "          <span>Include by default</span>",
                        "        </label>",
                        '        <div class="ext-card-btns">',
                        '          <button type="button" class="ext-icon-btn" data-action="view-fullscreen" title="Open preview popup"><i class="fa-solid fa-eye"></i> Open</button>',
                        '          <button type="button" class="ext-icon-btn" data-action="move-up" title="Move up" aria-label="Move up" ' + (!canWrite || index === 0 ? "disabled" : "") + '><i class="fa-solid fa-arrow-up"></i></button>',
                        '          <button type="button" class="ext-icon-btn" data-action="move-down" title="Move down" aria-label="Move down" ' + (!canWrite || index === state.attachments.length - 1 ? "disabled" : "") + '><i class="fa-solid fa-arrow-down"></i></button>',
                        '          <button type="button" class="ext-icon-btn ' + (isActive ? "is-active" : "") + '" data-action="inspect" title="Letterhead &amp; Crop Studio"><i class="fa-solid fa-sliders"></i></button>',
                        '          <button type="button" class="ext-icon-btn" data-action="download-single" title="Download this file" aria-label="Download single file"><i class="fa-solid fa-download"></i></button>',
                        canWrite
                            ? '          <button type="button" class="ext-icon-btn is-danger" data-action="ask-delete" title="Delete permanently" aria-label="Delete attachment"><i class="fa-solid fa-trash-can"></i> Delete</button>'
                            : "",
                        "        </div>",
                        "      </div>",
                        isConfirmingDelete
                            ? [
                                '<div class="ext-confirm-bar" role="alert">',
                                "  <span>Delete permanently from storage?</span>",
                                '  <button type="button" class="ext-btn-danger-sm" data-action="confirm-delete">Yes, Delete</button>',
                                '  <button type="button" class="ext-btn-secondary-sm" data-action="cancel-delete">Cancel</button>',
                                "</div>",
                              ].join("")
                            : "",
                        "    </div>",
                        "  </div>",
                        "</article>",
                    ].join("\n");
                })
                .join("\n");

            state.attachments.forEach(function (att) {
                loadCardThumbnail(att);
            });
        }

        function getCurrentStudioSettings() {
            var applyEl = document.getElementById("extApplyLetterheadToggle");
            var topEl = document.getElementById("extCropTopRange");
            var botEl = document.getElementById("extCropBottomRange");
            var fitEl = document.getElementById("extFitModeSelect");
            return {
                applyLetterhead: applyEl ? Boolean(applyEl.checked) : true,
                cropTopMm: topEl ? Number(topEl.value) : 0,
                cropBottomMm: botEl ? Number(botEl.value) : 0,
                fitMode: fitEl ? fitEl.value : "overlay",
            };
        }

        function renderStudio() {
            var emptyEl = document.getElementById("extStudioEmpty");
            var ctrlEl = document.getElementById("extStudioControls");
            var headingEl = document.getElementById("extStudioHeading");
            var actionBtns = document.getElementById("extStudioActionBtns");
            if (!emptyEl || !ctrlEl) return;

            var active = state.attachments.find(function (a) {
                return String(a._id) === String(state.activeAttachmentId);
            });

            if (!active) {
                emptyEl.hidden = false;
                ctrlEl.hidden = true;
                if (headingEl) headingEl.textContent = "Letterhead & Crop Studio";
                return;
            }

            emptyEl.hidden = true;
            ctrlEl.hidden = false;
            if (headingEl) headingEl.textContent = "Studio: " + (active.displayLabel || "External Report");

            var lh = active.letterhead || {};
            var applyEl = document.getElementById("extApplyLetterheadToggle");
            var topEl = document.getElementById("extCropTopRange");
            var topVal = document.getElementById("extCropTopVal");
            var botEl = document.getElementById("extCropBottomRange");
            var botVal = document.getElementById("extCropBottomVal");
            var fitEl = document.getElementById("extFitModeSelect");

            if (applyEl) { applyEl.checked = lh.applyLetterhead !== false; applyEl.disabled = !canWrite; }
            if (topEl) { topEl.value = String(lh.cropTopMm || 0); topEl.disabled = !canWrite; }
            if (topVal) topVal.textContent = String(lh.cropTopMm || 0);
            if (botEl) { botEl.value = String(lh.cropBottomMm || 0); botEl.disabled = !canWrite; }
            if (botVal) botVal.textContent = String(lh.cropBottomMm || 0);
            if (fitEl) { fitEl.value = lh.fitMode || "fit-inside-safe-area"; fitEl.disabled = !canWrite; }
            if (actionBtns) actionBtns.style.display = canWrite ? "flex" : "none";

            scheduleLivePreview(10);
        }

        function scheduleLivePreview(delayMs) {
            if (state.previewTimer) clearTimeout(state.previewTimer);
            var attId = state.activeAttachmentId;
            if (!attId) return;

            var statusEl = document.getElementById("extPreviewStatus");
            if (statusEl) statusEl.textContent = "Updating preview...";

            state.previewTimer = setTimeout(function () {
                if (state.previewAbort) {
                    try { state.previewAbort.abort(); } catch (e) {}
                }
                state.previewAbort = new AbortController();
                var settings = getCurrentStudioSettings();

                fetch(baseUrl + "/api/v1/user/external-reports/" + encodeURIComponent(attId) + "/preview", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    credentials: "include",
                    signal: state.previewAbort.signal,
                    body: JSON.stringify(settings),
                })
                    .then(function (resp) {
                        if (!resp.ok) {
                            return resp.json().catch(function () { return {}; }).then(function (errBody) {
                                throw new Error(errBody.message || "Preview failed");
                            });
                        }
                        return resp.blob();
                    })
                    .then(function (blob) {
                        revokePreviewUrl();
                        state.previewBlobUrl = URL.createObjectURL(blob);
                        var frame = document.getElementById("extLivePreviewFrame");
                        if (frame) frame.src = state.previewBlobUrl;
                        if (statusEl) statusEl.textContent = "Live page 1 ready";
                    })
                    .catch(function (err) {
                        if (err && err.name === "AbortError") return;
                        if (statusEl) statusEl.textContent = (err && err.message) || "Preview unavailable";
                    });
            }, typeof delayMs === "number" ? delayMs : 280);
        }

        async function fetchBookingAttachments(opts) {
            var container = document.getElementById("extCardsContainer");
            if (container) {
                container.innerHTML = '<div class="ext-loading-state"><i class="fa-solid fa-spinner fa-spin"></i> Loading external reports...</div>';
            }
            var resp = await fetch(
                baseUrl + "/api/v1/user/bookings/" + encodeURIComponent(state.bookingId) + "/external-reports",
                { method: "GET", credentials: "include" }
            );
            var data = await resp.json().catch(function () { return {}; });
            if (!resp.ok) throw new Error(data.message || "Failed to load external reports.");

            state.attachments = Array.isArray(data.attachments) ? data.attachments : [];
            state.storageSummary = data.storage || null;

            state.selectedIds = new Set(
                state.attachments
                    .filter(function (a) { return a.includeByDefault !== false; })
                    .map(function (a) { return String(a._id); })
            );

            if (opts && opts.focusAttachmentId && state.attachments.some(function (a) { return String(a._id) === String(opts.focusAttachmentId); })) {
                state.activeAttachmentId = String(opts.focusAttachmentId);
            } else if (!state.attachments.some(function (a) { return String(a._id) === String(state.activeAttachmentId); })) {
                state.activeAttachmentId = state.attachments[0] ? String(state.attachments[0]._id) : "";
            }

            renderStorageSummary();
            renderAttachmentList();
            renderStudio();
            renderCustomOrderBar();
            updateTableRowBadgeFromCurrentAttachments();

            if (opts && opts.openLightboxAfterLoad && state.activeAttachmentId) {
                var targetAtt = state.attachments.find(function (a) { return String(a._id) === String(state.activeAttachmentId); });
                if (targetAtt) openLightboxForAttachment(targetAtt);
            }
        }

        function renderUploadQueue() {
            var queueEl = document.getElementById("extUploadQueue");
            if (!queueEl) return;
            if (state.uploadingQueue.length === 0) { queueEl.innerHTML = ""; return; }
            queueEl.innerHTML = state.uploadingQueue
                .map(function (item) {
                    var cls = item.status === "error" ? "is-error" : item.status === "done" ? "is-done" : "";
                    return [
                        '<div class="ext-upload-item ' + cls + '" data-q-id="' + escapeHtml(item.id) + '">',
                        '  <div class="ext-upload-item-info">',
                        '    <span class="ext-upload-name">' + escapeHtml(item.label) + "</span>",
                        '    <span class="ext-upload-msg">' + escapeHtml(item.message) + "</span>",
                        "  </div>",
                        '  <div class="ext-upload-bar-wrap"><div class="ext-upload-bar" style="width:' + Math.min(100, item.percent) + '%"></div></div>',
                        item.status === "uploading"
                            ? '<button type="button" class="ext-upload-cancel" data-cancel-q="' + escapeHtml(item.id) + '">Cancel</button>'
                            : '<button type="button" class="ext-upload-dismiss" data-dismiss-q="' + escapeHtml(item.id) + '" aria-label="Dismiss">&times;</button>',
                        "</div>",
                    ].join("");
                })
                .join("");
        }

        function queueAndUploadFiles(fileList) {
            if (!canWrite) {
                showToast("You do not have permission to upload external reports.", "error");
                return;
            }
            var files = Array.from(fileList || []).filter(Boolean);
            if (files.length === 0) return;

            var sourceLabInput = document.getElementById("extUploadSourceLab");
            var sourceLabName = (sourceLabInput && sourceLabInput.value.trim()) || "Reference lab";

            files.forEach(function (file) {
                var qId = "q_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7);
                var qItem = {
                    id: qId,
                    label: file.name || "Clipboard upload",
                    percent: 5,
                    status: "uploading",
                    message: "Uploading 0%",
                    xhr: null,
                };
                state.uploadingQueue.push(qItem);
                renderUploadQueue();

                var formData = new FormData();
                formData.append("files", file, file.name || "pasted-report.png");
                formData.append("sourceLabName", sourceLabName);
                formData.append("applyLetterhead", "true");
                formData.append("fitMode", "fit-inside-safe-area");

                var xhr = new XMLHttpRequest();
                qItem.xhr = xhr;
                xhr.open(
                    "POST",
                    baseUrl + "/api/v1/user/bookings/" + encodeURIComponent(state.bookingId) + "/external-reports",
                    true
                );
                xhr.withCredentials = true;

                xhr.upload.onprogress = function (ev) {
                    if (ev.lengthComputable && ev.total > 0) {
                        var pct = Math.round((ev.loaded / ev.total) * 90);
                        qItem.percent = pct;
                        qItem.message = pct >= 90 ? "Validating & storing..." : "Uploading " + pct + "%";
                        renderUploadQueue();
                    }
                };

                xhr.onload = function () {
                    var body = {};
                    try { body = JSON.parse(xhr.responseText || "{}"); } catch (e) {}
                    if (xhr.status >= 200 && xhr.status < 300) {
                        qItem.percent = 100;
                        qItem.status = "done";
                        qItem.message = "Attached (" + (body.attachments?.[0]?.pageCount || 1) + " pg)";
                        renderUploadQueue();
                        if (body.attachments && body.attachments[0]) {
                            state.activeAttachmentId = String(body.attachments[0]._id);
                        }
                        fetchBookingAttachments().catch(function () {});
                        setTimeout(function () {
                            state.uploadingQueue = state.uploadingQueue.filter(function (x) { return x.id !== qId; });
                            renderUploadQueue();
                        }, 2500);
                    } else {
                        qItem.percent = 100;
                        qItem.status = "error";
                        qItem.message = body.message || "Upload failed (HTTP " + xhr.status + ")";
                        renderUploadQueue();
                        showToast(qItem.message, "error");
                    }
                };

                xhr.onerror = function () {
                    qItem.status = "error";
                    qItem.message = "Network error during upload.";
                    renderUploadQueue();
                };

                xhr.onabort = function () {
                    qItem.status = "error";
                    qItem.message = "Cancelled";
                    renderUploadQueue();
                };

                xhr.send(formData);
            });
        }

        async function patchAttachment(id, payload) {
            var resp = await fetch(baseUrl + "/api/v1/user/external-reports/" + encodeURIComponent(id), {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                credentials: "include",
                body: JSON.stringify(payload),
            });
            var data = await resp.json().catch(function () { return {}; });
            if (!resp.ok) {
                if (resp.status === 410) await fetchBookingAttachments().catch(function () {});
                throw new Error(data.message || "Failed to update attachment.");
            }
            return data.attachment;
        }

        async function persistReorder(newIds) {
            var resp = await fetch(
                baseUrl + "/api/v1/user/bookings/" + encodeURIComponent(state.bookingId) + "/external-reports/reorder",
                {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    credentials: "include",
                    body: JSON.stringify({ attachmentIds: newIds }),
                }
            );
            var data = await resp.json().catch(function () { return {}; });
            if (!resp.ok) throw new Error(data.message || "Reorder failed");
            state.attachments = data.attachments || state.attachments;
            renderAttachmentList();
            renderCustomOrderBar();
        }

        async function moveAttachment(attId, delta) {
            var idx = state.attachments.findIndex(function (a) { return String(a._id) === String(attId); });
            var targetIdx = idx + delta;
            if (idx < 0 || targetIdx < 0 || targetIdx >= state.attachments.length) return;
            var reordered = state.attachments.slice();
            var tmp = reordered[idx];
            reordered[idx] = reordered[targetIdx];
            reordered[targetIdx] = tmp;
            state.attachments = reordered;
            renderAttachmentList();
            try {
                await persistReorder(reordered.map(function (a) { return a._id; }));
            } catch (err) {
                showToast(err.message || "Failed to save new order", "error");
                fetchBookingAttachments().catch(function () {});
            }
        }

        async function handleDeleteAttachment(attId) {
            var resp = await fetch(baseUrl + "/api/v1/user/external-reports/" + encodeURIComponent(attId), {
                method: "DELETE",
                credentials: "include",
            });
            var data = await resp.json().catch(function () { return {}; });
            if (!resp.ok && resp.status !== 410) {
                throw new Error(data.message || "Delete failed");
            }
            state.confirmDeleteId = "";
            state.cardThumbUrls.delete(attId);
            showToast("External report deleted.", "success");
            await fetchBookingAttachments();
        }

        async function handleDownloadSingle(att) {
            var resp = await fetch(buildAttachmentFileUrl(att._id), {
                method: "GET",
                credentials: "include",
            });
            if (!resp.ok) {
                var err = await resp.json().catch(function () { return {}; });
                if (err.code === "WALLET_NEGATIVE") window.LabFlowReportHold?.show(err);
                showToast(err.message || "Download failed.", "error");
                if (resp.status === 410) await fetchBookingAttachments().catch(function () {});
                return;
            }
            var blob = await resp.blob();
            var filename = parseFilenameFromHeaders(resp, (att.displayLabel || "ExternalReport") + ".pdf");
            triggerBlobDownload(blob, filename);
        }

        async function downloadCombined(overrideOpts) {
            var opts = overrideOpts || {};
            var content = opts.content || state.matrix.content;
            var toolbarPref = getLetterheadPref() === "with" ? "with" : "without";
            var extLhMode = opts.externalLetterheadMode || resolveEffectiveLetterheadMode(state.matrix.letterheadOverride);
            var letterhead = opts.letterhead || (
                extLhMode === "with" ? "with" : extLhMode === "without" ? "without" : toolbarPref
            );

            var order = opts.order || state.matrix.order;
            var output = opts.output || state.matrix.output;
            var attachmentIds = opts.attachmentIds !== undefined ? opts.attachmentIds : Array.from(state.selectedIds);
            var targetBookingId = opts.bookingId || state.bookingId;
            var targetPatient = opts.patientName || state.patientName || "Patient";

            if (content === "external" && attachmentIds && attachmentIds.length === 0) {
                if (!opts.quietToast) showToast("Select at least one external attachment first.", "error");
                return { ok: false, message: "Select at least one external attachment first." };
            }

            if (progressOverlay && !opts.skipOverlay) {
                progressOverlay.show({
                    title: output === "zip" ? "Packaging External Report ZIP" : "Generating Report Package",
                    bookingId: targetBookingId,
                    patientName: targetPatient,
                    status: "Merging & applying letterhead...",
                    percent: 55,
                });
            }

            try {
                var resp = await fetch(
                    baseUrl + "/api/v1/user/bookings/" + encodeURIComponent(targetBookingId) + "/combined-report",
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        credentials: "include",
                        body: JSON.stringify({
                            content: content,
                            letterhead: letterhead,
                            externalLetterheadMode: extLhMode,
                            order: order,
                            attachmentIds: attachmentIds,
                            customOrderIds: order === "custom" ? state.customOrder : undefined,
                            includeDefaultOnly: Boolean(opts.includeDefaultOnly),
                            fallbackToExternalIfMissing: Boolean(opts.fallbackToExternalIfMissing),
                            output: output,
                        }),
                    }
                );

                if (!resp.ok) {
                    var fail = await resp.json().catch(function () { return {}; });
                    if (fail.code === "WALLET_NEGATIVE") {
                        if (!opts.skipWalletModal) window.LabFlowReportHold?.show(fail);
                        if (progressOverlay && !opts.skipOverlay) progressOverlay.hide(100);
                        if (!opts.quietToast) showToast(fail.message || "Report on hold.", "error");
                        return { ok: false, walletHold: fail, message: fail.message || "" };
                    }
                    throw new Error(fail.message || "Could not generate combined report.");
                }

                if (progressOverlay && !opts.skipOverlay) {
                    progressOverlay.update({ status: "Downloading file...", percent: 95 });
                    progressOverlay.hide(500);
                }

                var blob = await resp.blob();
                var filename = parseFilenameFromHeaders(
                    resp,
                    targetBookingId + (output === "zip" ? "_Reports.zip" : "_Combined.pdf")
                );
                triggerBlobDownload(blob, filename);
                var skippedCount = parseInt(resp.headers.get("X-External-Skipped-Count") || "0", 10) || 0;
                if (!opts.quietToast) {
                    if (skippedCount > 0) {
                        showToast(
                            "Downloaded " + filename + ". " + skippedCount +
                            (skippedCount === 1 ? " external report could not be read and was" : " external reports could not be read and were") +
                            " left out. Please re-upload " + (skippedCount === 1 ? "it." : "them."),
                            "info"
                        );
                    } else {
                        showToast("Downloaded " + filename, "success");
                    }
                }
                return { ok: true, filename: filename, skippedCount: skippedCount };
            } catch (err) {
                if (progressOverlay && !opts.skipOverlay) progressOverlay.hide(100);
                if (!opts.quietToast) showToast(err.message || "Download failed.", "error");
                return { ok: false, message: err.message || "Download failed." };
            }
        }

        var dragSrcId = null;

        function bindModalStaticEvents() {
            var closeBtn = document.getElementById("extModalCloseBtn");
            if (closeBtn) closeBtn.addEventListener("click", close);

            modalEl.addEventListener("click", function (e) {
                if (e.target === modalEl) close();
            });

            var browseBtn = document.getElementById("extBrowseBtn");
            var fileInput = document.getElementById("extFileInput");
            var dropZone = document.getElementById("extDropZone");

            if (browseBtn && fileInput) {
                browseBtn.addEventListener("click", function (e) {
                    e.stopPropagation();
                    fileInput.click();
                });
            }
            if (fileInput) {
                fileInput.addEventListener("change", function () {
                    if (fileInput.files && fileInput.files.length > 0) {
                        queueAndUploadFiles(fileInput.files);
                        fileInput.value = "";
                    }
                });
            }
            if (dropZone && fileInput) {
                dropZone.addEventListener("click", function (e) {
                    if (e.target.closest("#extUploadSourceLab") || e.target.closest("label")) return;
                    fileInput.click();
                });
                dropZone.addEventListener("keydown", function (e) {
                    if ((e.key === "Enter" || e.key === " ") && document.activeElement === dropZone) {
                        e.preventDefault();
                        fileInput.click();
                    }
                });
                ["dragenter", "dragover"].forEach(function (evName) {
                    dropZone.addEventListener(evName, function (e) {
                        e.preventDefault();
                        dropZone.classList.add("is-dragover");
                    });
                });
                ["dragleave", "drop"].forEach(function (evName) {
                    dropZone.addEventListener(evName, function (e) {
                        e.preventDefault();
                        dropZone.classList.remove("is-dragover");
                    });
                });
                dropZone.addEventListener("drop", function (e) {
                    if (e.dataTransfer && e.dataTransfer.files) queueAndUploadFiles(e.dataTransfer.files);
                });
            }

            var queueEl = document.getElementById("extUploadQueue");
            if (queueEl) {
                queueEl.addEventListener("click", function (e) {
                    var cancelId = e.target.getAttribute("data-cancel-q");
                    if (cancelId) {
                        var item = state.uploadingQueue.find(function (q) { return q.id === cancelId; });
                        if (item && item.xhr) item.xhr.abort();
                    }
                    var dismissId = e.target.getAttribute("data-dismiss-q");
                    if (dismissId) {
                        state.uploadingQueue = state.uploadingQueue.filter(function (q) { return q.id !== dismissId; });
                        renderUploadQueue();
                    }
                });
            }

            var cardsContainer = document.getElementById("extCardsContainer");
            if (cardsContainer) {
                cardsContainer.addEventListener("click", async function (e) {
                    var card = e.target.closest(".ext-card");
                    if (!card) return;
                    var attId = card.getAttribute("data-att-id");
                    var att = state.attachments.find(function (a) { return String(a._id) === String(attId); });
                    if (!att) return;

                    var actionEl = e.target.closest("[data-action]");
                    if (!actionEl) {
                        // Clicking card body selects it cleanly in the preview studio
                        if (!e.target.closest("input, button, label")) {
                            state.activeAttachmentId = attId;
                            renderAttachmentList();
                            renderStudio();
                        }
                        return;
                    }
                    var action = actionEl.getAttribute("data-action");

                    if (action === "inspect") {
                        state.activeAttachmentId = attId;
                        renderAttachmentList();
                        renderStudio();
                    } else if (action === "view-fullscreen") {
                        state.activeAttachmentId = attId;
                        renderAttachmentList();
                        renderStudio();
                        await openLightboxForAttachment(att);
                    } else if (action === "move-up") {
                        await moveAttachment(attId, -1);
                    } else if (action === "move-down") {
                        await moveAttachment(attId, 1);
                    } else if (action === "download-single") {
                        await handleDownloadSingle(att);
                    } else if (action === "ask-delete") {
                        state.confirmDeleteId = attId;
                        renderAttachmentList();
                    } else if (action === "cancel-delete") {
                        state.confirmDeleteId = "";
                        renderAttachmentList();
                    } else if (action === "confirm-delete") {
                        try {
                            await handleDeleteAttachment(attId);
                        } catch (err) {
                            showToast(err.message || "Delete failed", "error");
                        }
                    } else if (action === "save-meta") {
                        var titleIn = card.querySelector(".ext-inline-title");
                        var labIn = card.querySelector(".ext-inline-lab");
                        try {
                            var updated = await patchAttachment(attId, {
                                displayLabel: titleIn ? titleIn.value.trim() : att.displayLabel,
                                sourceLabName: labIn ? labIn.value.trim() : att.sourceLabName,
                            });
                            Object.assign(att, updated);
                            showToast("Attachment details saved.", "success");
                            renderStudio();
                            renderCustomOrderBar();
                        } catch (err) {
                            showToast(err.message || "Could not save details.", "error");
                        }
                    }
                });

                cardsContainer.addEventListener("change", async function (e) {
                    var card = e.target.closest(".ext-card");
                    if (!card) return;
                    var attId = card.getAttribute("data-att-id");
                    var att = state.attachments.find(function (a) { return String(a._id) === String(attId); });
                    if (!att) return;

                    if (e.target.classList.contains("ext-include-combine")) {
                        if (e.target.checked) state.selectedIds.add(attId);
                        else state.selectedIds.delete(attId);
                        renderCustomOrderBar();
                    } else if (e.target.classList.contains("ext-default-toggle")) {
                        try {
                            var updated = await patchAttachment(attId, { includeByDefault: e.target.checked });
                            att.includeByDefault = updated.includeByDefault;
                            updateTableRowBadgeFromCurrentAttachments();
                        } catch (err) {
                            e.target.checked = !e.target.checked;
                            showToast(err.message || "Failed to update default toggle.", "error");
                        }
                    }
                });

                cardsContainer.addEventListener("dragstart", function (e) {
                    if (!canWrite) return;
                    var card = e.target.closest(".ext-card");
                    if (!card) return;
                    dragSrcId = card.getAttribute("data-att-id");
                    card.classList.add("is-dragging");
                });
                cardsContainer.addEventListener("dragend", function (e) {
                    var card = e.target.closest(".ext-card");
                    if (card) card.classList.remove("is-dragging");
                    dragSrcId = null;
                });
                cardsContainer.addEventListener("dragover", function (e) {
                    if (dragSrcId) e.preventDefault();
                });
                cardsContainer.addEventListener("drop", async function (e) {
                    if (!dragSrcId || !canWrite) return;
                    e.preventDefault();
                    var targetCard = e.target.closest(".ext-card");
                    var targetId = targetCard && targetCard.getAttribute("data-att-id");
                    if (!targetId || targetId === dragSrcId) return;
                    var fromIdx = state.attachments.findIndex(function (a) { return String(a._id) === dragSrcId; });
                    var toIdx = state.attachments.findIndex(function (a) { return String(a._id) === targetId; });
                    if (fromIdx < 0 || toIdx < 0) return;
                    var next = state.attachments.slice();
                    var moved = next.splice(fromIdx, 1)[0];
                    next.splice(toIdx, 0, moved);
                    state.attachments = next;
                    renderAttachmentList();
                    try {
                        await persistReorder(next.map(function (a) { return a._id; }));
                    } catch (err) {
                        showToast(err.message || "Reorder failed", "error");
                        fetchBookingAttachments().catch(function () {});
                    }
                });
            }

            var applyEl = document.getElementById("extApplyLetterheadToggle");
            var topEl = document.getElementById("extCropTopRange");
            var botEl = document.getElementById("extCropBottomRange");
            var fitEl = document.getElementById("extFitModeSelect");

            if (applyEl) applyEl.addEventListener("change", function () { scheduleLivePreview(80); });
            if (fitEl) fitEl.addEventListener("change", function () { scheduleLivePreview(80); });
            if (topEl) {
                topEl.addEventListener("input", function () {
                    var v = document.getElementById("extCropTopVal");
                    if (v) v.textContent = topEl.value;
                    scheduleLivePreview(280);
                });
            }
            if (botEl) {
                botEl.addEventListener("input", function () {
                    var v = document.getElementById("extCropBottomVal");
                    if (v) v.textContent = botEl.value;
                    scheduleLivePreview(280);
                });
            }

            var fullBtn = document.getElementById("extOpenFullscreenBtn");
            if (fullBtn) {
                fullBtn.addEventListener("click", function () {
                    var att = state.attachments.find(function (a) { return String(a._id) === String(state.activeAttachmentId); });
                    if (att) {
                        var studioLh = getCurrentStudioSettings().applyLetterhead ? "1" : "0";
                        openLightboxForAttachment(att, { explicitLetterhead: studioLh });
                    }
                });
            }
            var tabBtn = document.getElementById("extOpenNewTabBtn");
            if (tabBtn) {
                tabBtn.addEventListener("click", async function () {
                    var att = state.attachments.find(function (a) { return String(a._id) === String(state.activeAttachmentId); });
                    if (!att) return;
                    try {
                        var studioLh = getCurrentStudioSettings().applyLetterhead ? "1" : "0";
                        var resp = await fetch(buildAttachmentFileUrl(att._id, { inline: true, explicitLetterhead: studioLh }), { credentials: "include" });
                        if (!resp.ok) throw new Error("Failed to open PDF");
                        var blob = await resp.blob();
                        var url = URL.createObjectURL(blob);
                        var win = window.open(url, "_blank");
                        if (win) win.opener = null;
                        else showToast("Pop-up blocked — allow pop-ups or click Large View.", "error");
                    } catch (err) {
                        showToast(err.message || "Could not open file.", "error");
                    }
                });
            }

            var saveBtn = document.getElementById("extSaveSettingsBtn");
            var applyAllBtn = document.getElementById("extApplyAllSettingsBtn");
            if (saveBtn) {
                saveBtn.addEventListener("click", async function () {
                    if (!state.activeAttachmentId) return;
                    try {
                        var updated = await patchAttachment(state.activeAttachmentId, getCurrentStudioSettings());
                        var idx = state.attachments.findIndex(function (a) { return String(a._id) === String(updated._id); });
                        if (idx >= 0) state.attachments[idx] = updated;
                        state.cardThumbUrls.delete(String(updated._id));
                        if (state.matrix.letterheadOverride === "allcases") {
                            state.matrix.letterheadOverride = "per-attachment";
                            saveMatrixPrefs(state.matrix);
                            syncMatrixControls();
                        }
                        renderAttachmentList();
                        showToast("Letterhead settings saved.", "success");
                    } catch (err) {
                        showToast(err.message || "Failed to save settings.", "error");
                    }
                });
            }
            if (applyAllBtn) {
                applyAllBtn.addEventListener("click", async function () {
                    if (!state.activeAttachmentId) return;
                    try {
                        await patchAttachment(
                            state.activeAttachmentId,
                            Object.assign({ applyLetterheadToAll: true }, getCurrentStudioSettings())
                        );
                        state.cardThumbUrls.clear();
                        if (state.matrix.letterheadOverride === "allcases") {
                            state.matrix.letterheadOverride = "per-attachment";
                            saveMatrixPrefs(state.matrix);
                            syncMatrixControls();
                        }
                        await fetchBookingAttachments();
                        showToast("Letterhead settings applied to all attachments.", "success");
                    } catch (err) {
                        showToast(err.message || "Failed to apply settings to all.", "error");
                    }
                });
            }

            ["extMatrixContent", "extMatrixLetterhead", "extMatrixOrder", "extMatrixOutput"].forEach(function (id) {
                var el = document.getElementById(id);
                if (!el) return;
                el.addEventListener("change", function () {
                    state.matrix.content = document.getElementById("extMatrixContent").value;
                    state.matrix.letterheadOverride = document.getElementById("extMatrixLetterhead").value;
                    state.matrix.order = document.getElementById("extMatrixOrder").value;
                    state.matrix.output = document.getElementById("extMatrixOutput").value;
                    saveMatrixPrefs(state.matrix);
                    syncMatrixControls();
                });
            });

            var customChips = document.getElementById("extCustomOrderChips");
            if (customChips) {
                customChips.addEventListener("click", function (e) {
                    var btn = e.target.closest(".ext-mini-move");
                    var chip = e.target.closest(".ext-order-chip");
                    if (!btn || !chip) return;
                    var key = chip.getAttribute("data-order-key");
                    var dir = btn.getAttribute("data-move") === "left" ? -1 : 1;
                    var curIdx = state.customOrder.indexOf(key);
                    var nextIdx = curIdx + dir;
                    if (curIdx >= 0 && nextIdx >= 0 && nextIdx < state.customOrder.length) {
                        var tmp = state.customOrder[curIdx];
                        state.customOrder[curIdx] = state.customOrder[nextIdx];
                        state.customOrder[nextIdx] = tmp;
                        renderCustomOrderBar();
                    }
                });
            }

            var downloadBtn = document.getElementById("extDownloadCombinedBtn");
            if (downloadBtn) {
                downloadBtn.addEventListener("click", function () { downloadCombined(); });
            }

            document.addEventListener("keydown", handleKeyboardTrap, true);
            document.addEventListener("paste", handlePaste);
        }

        function open(opts) {
            ensureExternalReportsStyles();
            ensureModalMounted();
            state.previouslyFocused = document.activeElement;
            state.bookingId = String((opts && opts.bookingId) || "");
            state.patientName = String((opts && opts.patientName) || "");
            state.bookingStatus = String((opts && opts.status) || "");
            state.confirmDeleteId = "";
            state.isOpen = true;

            var subtitleEl = document.getElementById("extModalSubtitle");
            if (subtitleEl) {
                subtitleEl.textContent = "Booking #" + state.bookingId + (state.patientName ? " — " + state.patientName : "");
            }

            var dropZone = document.getElementById("extDropZone");
            var readonlyEl = document.getElementById("extReadonlyBanner");
            if (dropZone) dropZone.hidden = !canWrite;
            if (readonlyEl) readonlyEl.hidden = canWrite;

            modalEl.hidden = false;
            modalEl.classList.add("is-open");
            syncMatrixControls();

            fetchBookingAttachments(opts).catch(function (err) {
                showToast(err.message || "Failed to load external reports.", "error");
            });

            var closeBtn = document.getElementById("extModalCloseBtn");
            if (closeBtn) closeBtn.focus();
        }

        function close() {
            closeLightbox();
            if (!modalEl) return;
            state.isOpen = false;
            if (state.previewTimer) clearTimeout(state.previewTimer);
            if (state.previewAbort) {
                try { state.previewAbort.abort(); } catch (e) {}
            }
            revokePreviewUrl();
            revokeCardThumbUrls();
            var frame = document.getElementById("extLivePreviewFrame");
            if (frame) frame.removeAttribute("src");
            modalEl.classList.remove("is-open");
            modalEl.hidden = true;
            if (state.previouslyFocused && typeof state.previouslyFocused.focus === "function") {
                try { state.previouslyFocused.focus(); } catch (e) {}
            }
        }

        function destroy() {
            close();
            document.removeEventListener("keydown", handleKeyboardTrap, true);
            document.removeEventListener("paste", handlePaste);
            var existing = document.getElementById("externalReportsModal");
            if (existing) existing.remove();
            var lb = document.getElementById("extLightboxModal");
            if (lb) lb.remove();
            var dock = document.getElementById("extRowUploadDock");
            if (dock) dock.remove();
            var hint = document.getElementById("extRowDropHint");
            if (hint) hint.remove();
            modalEl = null;
            lightboxEl = null;
            dockEl = null;
        }

        var controllerApi = {
            open: open,
            close: close,
            destroy: destroy,
            uploadFilesDirectly: uploadFilesDirectly,
            quickDownloadCombined: function (bookingId, patientName, extraOpts) {
                var lhPref = getLetterheadPref() === "with" ? "with" : "without";
                return downloadCombined(Object.assign({
                    bookingId: bookingId,
                    patientName: patientName,
                    content: "combined",
                    letterhead: lhPref,
                    externalLetterheadMode: lhPref,
                    order: "ours-first",
                    includeDefaultOnly: true,
                    fallbackToExternalIfMissing: true,
                    output: "pdf",
                    attachmentIds: null,
                }, extraOpts || {}));
            },
            quickDownloadAttachmentsOnly: function (bookingId, patientName, extraOpts) {
                var lhPref = getLetterheadPref() === "with" ? "with" : "without";
                return downloadCombined(Object.assign({
                    bookingId: bookingId,
                    patientName: patientName,
                    content: "external",
                    letterhead: lhPref,
                    externalLetterheadMode: lhPref,
                    order: "ours-first",
                    includeDefaultOnly: false,
                    output: "pdf",
                    attachmentIds: null,
                }, extraOpts || {}));
            },
        };
        global.__lfActiveExtReportsCtrl = controllerApi;
        return controllerApi;
    }

    global.LabFlowExternalReports = { createController: createController };
})(window);
