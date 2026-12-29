/* ==========================================================================
   Camera barcode scanner (phone / webcam)
   --------------------------------------------------------------------------
     LFBarcodeScanner.preload();                    // page opened: warm up when idle
     LFBarcodeScanner.open({ onResult: fn });       // call it inside the tap handler
     LFBarcodeScanner.close();                      // page left

   It only reads a number and hands it to onResult(code); it never calls an API.

   Decoder: the browser's own BarcodeDetector when it can read the formats
   (Chrome on Android), otherwise zxing-wasm 3.1.9 (MIT) from
   /vendor/zxing-wasm, never from a CDN. If the native one keeps failing, the
   scanner moves to zxing-wasm by itself.

   A number is accepted only when two reads in a row agree and the box on the
   screen holds a single barcode. Every way out (read, close button, Escape,
   hidden tab, page change, closed while the camera is still opening) stops
   all camera tracks.
   ========================================================================== */
(function () {
  "use strict";
  if (window.LFBarcodeScanner) return;

  var ZXING_VERSION = "3.1.9";
  var ZXING_SCRIPT = "/vendor/zxing-wasm/zxing_reader.js?v=" + ZXING_VERSION;
  var ZXING_WASM = "/vendor/zxing-wasm/zxing_reader.wasm?v=" + ZXING_VERSION;
  // LabFlow prints CODE128 only (barcodePrintEngine.js, /generate-barcode).
  var NATIVE_FORMATS = ["code_128"];
  var ZXING_FORMATS = ["Code128"];
  var READS_NEEDED = 2;
  var NATIVE_FAILURES_ALLOWED = 3;
  var MIN_FRAME_GAP_MS = 60;

  var TEXT = {
    title: "बारकोड स्कैन करें",
    opening: "कैमरा खुल रहा है…",
    aim: "ट्यूब का बारकोड बॉक्स के अंदर रखें",
    many: "बॉक्स में सिर्फ़ एक बारकोड रखें",
    close: "बंद करें",
    torch: "टॉर्च",
    retry: "फिर से कोशिश करें",
    denied: "कैमरे की अनुमति नहीं मिली। ब्राउज़र की सेटिंग में इस साइट के लिए कैमरा चालू करें, फिर दोबारा कोशिश करें।",
    missing: "इस डिवाइस में कैमरा नहीं मिला। नंबर हाथ से लिखें।",
    busy: "कैमरा किसी दूसरे ऐप में चल रहा है। उसे बंद करके दोबारा कोशिश करें।",
    insecure: "कैमरा सिर्फ़ सुरक्षित (https) लिंक पर चलता है। साइट को https से खोलें।",
    unsupported: "यह ब्राउज़र कैमरा नहीं खोल सकता। Chrome या Safari में खोलें, या नंबर हाथ से लिखें।",
    decoder: "स्कैनर लोड नहीं हुआ। इंटरनेट देखें और दोबारा कोशिश करें।",
    stopped: "कैमरा बंद हो गया। दोबारा कोशिश करें।",
    failed: "कैमरा नहीं खुला। दोबारा कोशिश करें, या नंबर हाथ से लिखें।"
  };

  var session = null;
  var nativePromise = null;
  var zxingPromise = null;

  /* ------------------------------------------------------------ decoders */

  function loadNative() {
    if (!nativePromise) {
      nativePromise = (async function () {
        try {
          if (typeof window.BarcodeDetector !== "function") return null;
          var supported = await window.BarcodeDetector.getSupportedFormats();
          var all = NATIVE_FORMATS.every(function (format) { return supported.indexOf(format) !== -1; });
          if (!all) return null;
          var detector = new window.BarcodeDetector({ formats: NATIVE_FORMATS });
          return async function (canvas) {
            return (await detector.detect(canvas)).map(function (item) { return item.rawValue; });
          };
        } catch (error) {
          return null;
        }
      })();
    }
    return nativePromise;
  }

  function loadScriptOnce(src) {
    return new Promise(function (resolve, reject) {
      if (window.ZXingWASM) return resolve();
      var script = document.createElement("script");
      script.src = src;
      script.onload = function () { resolve(); };
      script.onerror = function () {
        script.remove();
        reject(new Error("Could not load " + src));
      };
      document.head.appendChild(script);
    });
  }

  function loadZxing() {
    if (!zxingPromise) {
      zxingPromise = (async function () {
        // __topLoaderSilent: a background download, not page data to wait for.
        var results = await Promise.all([
          loadScriptOnce(ZXING_SCRIPT),
          fetch(ZXING_WASM, { __topLoaderSilent: true }).then(function (response) {
            if (!response.ok) throw new Error("zxing wasm: HTTP " + response.status);
            return response.arrayBuffer();
          })
        ]);
        await window.ZXingWASM.prepareZXingModule({
          overrides: { wasmBinary: results[1] },
          fireImmediately: true
        });
        return async function (canvas, context) {
          var image = context.getImageData(0, 0, canvas.width, canvas.height);
          var found = await window.ZXingWASM.readBarcodes(image, {
            formats: ZXING_FORMATS,
            tryHarder: true,
            tryRotate: true,
            tryInvert: false,
            textMode: "Plain",
            maxNumberOfSymbols: 4
          });
          return found
            .filter(function (item) { return item.isValid; })
            .map(function (item) { return item.text; });
        };
      })();
      // A failed download may be tried again on the next open.
      zxingPromise.catch(function () { zxingPromise = null; });
    }
    return zxingPromise;
  }

  async function pickDecoder(current) {
    var native = current.nativeBroken ? null : await loadNative();
    if (native) {
      current.usingNative = true;
      return native;
    }
    current.usingNative = false;
    return loadZxing();
  }

  function preload() {
    var run = function () {
      loadNative().then(function (native) {
        if (!native) loadZxing().catch(function () { /* shown when the scanner is opened */ });
      });
    };
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(run, { timeout: 3000 });
    } else {
      window.setTimeout(run, 300);
    }
  }

  /* ------------------------------------------------------------------ ui */

  function ensureStyles() {
    if (document.getElementById("lfScanStyles")) return;
    var style = document.createElement("style");
    style.id = "lfScanStyles";
    style.textContent = [
      ".lf-scan{position:fixed;inset:0;z-index:2147483000;background:#000;color:#fff;overflow:hidden;font-family:Inter,'Segoe UI','Noto Sans Devanagari',Arial,sans-serif;}",
      ".lf-scan video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;}",
      ".lf-scan-box{position:absolute;left:50%;top:45%;transform:translate(-50%,-50%);width:min(88vw,520px);height:min(38vh,200px);border:3px solid #fff;border-radius:14px;box-shadow:0 0 0 100vmax rgba(0,0,0,.45);pointer-events:none;}",
      ".lf-scan-bar{position:absolute;left:0;right:0;top:0;display:flex;align-items:center;gap:8px;padding:calc(10px + env(safe-area-inset-top)) 12px 10px;}",
      ".lf-scan-title{flex:1;margin:0;font-size:17px;font-weight:700;color:#fff;}",
      ".lf-scan button{min-width:44px;min-height:44px;padding:0 14px;border:0;border-radius:10px;background:rgba(255,255,255,.2);color:#fff;font:600 15px/1.2 inherit;font-family:inherit;cursor:pointer;}",
      ".lf-scan button:focus-visible{outline:3px solid #60a5fa;outline-offset:2px;}",
      ".lf-scan button[aria-pressed='true']{background:#facc15;color:#111827;}",
      ".lf-scan button[hidden]{display:none;}",
      ".lf-scan-foot{position:absolute;left:16px;right:16px;bottom:calc(28px + env(safe-area-inset-bottom));text-align:center;}",
      ".lf-scan-text{margin:0 auto 12px;max-width:460px;font-size:16px;line-height:1.5;color:#fff;}",
      ".lf-scan-error .lf-scan-box,.lf-scan-error video{display:none;}",
      ".lf-scan-error .lf-scan-foot{bottom:auto;top:38%;}",
      ".lf-scan-error .lf-scan-retry{background:#2563eb;}"
    ].join("\n");
    document.head.appendChild(style);
  }

  function buildOverlay() {
    ensureStyles();
    var root = document.createElement("div");
    root.className = "lf-scan";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", TEXT.title);
    root.lang = "hi";
    root.innerHTML =
      '<video playsinline muted autoplay></video>' +
      '<div class="lf-scan-box"></div>' +
      '<div class="lf-scan-bar"><p class="lf-scan-title"></p>' +
      '<button type="button" class="lf-scan-torch" aria-pressed="false" hidden></button>' +
      '<button type="button" class="lf-scan-close"></button></div>' +
      '<div class="lf-scan-foot"><p class="lf-scan-text" role="status" aria-live="polite"></p>' +
      '<button type="button" class="lf-scan-retry" hidden></button></div>';
    var part = function (name) { return root.querySelector(".lf-scan-" + name); };
    var ui = {
      root: root, video: root.querySelector("video"), box: part("box"), text: part("text"),
      torch: part("torch"), close: part("close"), retry: part("retry")
    };
    ui.video.muted = true;
    part("title").textContent = TEXT.title;
    ui.torch.textContent = TEXT.torch;
    ui.close.textContent = TEXT.close;
    ui.retry.textContent = TEXT.retry;
    return ui;
  }

  function say(current, message) {
    if (current.ui.text.textContent !== message) current.ui.text.textContent = message;
  }

  function stopCamera(current) {
    if (current.stream) {
      current.stream.getTracks().forEach(function (track) {
        track.onended = null;
        track.stop();
      });
      current.stream = null;
    }
    current.ui.video.srcObject = null;
    current.ui.torch.hidden = true;
    current.ui.torch.setAttribute("aria-pressed", "false");
  }

  function showError(current, message) {
    if (session !== current) return;
    current.attempt += 1; // ends the running scan loop
    stopCamera(current);
    current.ui.root.classList.add("lf-scan-error");
    say(current, message);
    current.ui.retry.hidden = false;
    current.ui.retry.focus();
  }

  function cameraErrorText(error) {
    switch (error && error.name) {
      case "NotAllowedError":
      case "SecurityError":
        return TEXT.denied;
      case "NotFoundError":
      case "OverconstrainedError":
        return TEXT.missing;
      case "NotReadableError":
      case "AbortError":
        return TEXT.busy;
      default:
        return TEXT.failed;
    }
  }

  /* -------------------------------------------------------------- camera */

  function requestCamera() {
    return navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }
    });
  }

  function tuneCamera(current) {
    var track = current.stream.getVideoTracks()[0];
    if (!track) return;
    track.onended = function () { showError(current, TEXT.stopped); };
    var can = typeof track.getCapabilities === "function" ? track.getCapabilities() : {};
    if (Array.isArray(can.focusMode) && can.focusMode.indexOf("continuous") !== -1) {
      track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(function () {});
    }
    if (can.torch) {
      current.ui.torch.hidden = false;
      current.ui.torch.onclick = function () {
        var on = current.ui.torch.getAttribute("aria-pressed") !== "true";
        track.applyConstraints({ advanced: [{ torch: on }] }).then(function () {
          current.ui.torch.setAttribute("aria-pressed", String(on));
        }).catch(function () { current.ui.torch.hidden = true; });
      };
    }
  }

  // Runs synchronously up to getUserMedia, so the tap opens the camera at once.
  async function start(current) {
    var attempt = ++current.attempt;
    var alive = function () { return session === current && current.attempt === attempt; };
    current.ui.root.classList.remove("lf-scan-error");
    current.ui.retry.hidden = true;
    current.last = null;
    current.count = 0;
    say(current, TEXT.opening);

    if (window.isSecureContext === false) return showError(current, TEXT.insecure);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return showError(current, TEXT.unsupported);

    var cameraRequest = requestCamera();
    var decoderRequest = pickDecoder(current);
    decoderRequest.catch(function () {}); // handled below, once the camera is open

    var stream;
    try {
      stream = await cameraRequest;
    } catch (error) {
      if (alive()) showError(current, cameraErrorText(error));
      return;
    }
    if (!alive()) {
      // Closed while the camera was still opening.
      stream.getTracks().forEach(function (track) { track.stop(); });
      return;
    }
    current.stream = stream;
    current.ui.video.srcObject = stream;
    tuneCamera(current);
    // play() is interrupted when the scanner closes; autoplay covers the rest.
    Promise.resolve(current.ui.video.play()).catch(function () {});

    var decode;
    try {
      decode = await decoderRequest;
    } catch (error) {
      console.error("Barcode decoder failed to load:", error);
      if (alive()) showError(current, TEXT.decoder);
      return;
    }
    if (!alive()) return;
    say(current, TEXT.aim);
    scan(current, decode, alive);
  }

  /* ---------------------------------------------------------------- scan */

  // The part of the video frame under the box (the video is object-fit: cover).
  function boxInVideo(video, box) {
    var view = video.getBoundingClientRect();
    var frame = box.getBoundingClientRect();
    var scale = Math.max(view.width / video.videoWidth, view.height / video.videoHeight);
    var left = (video.videoWidth - view.width / scale) / 2;
    var top = (video.videoHeight - view.height / scale) / 2;
    var x = Math.max(0, Math.round(left + (frame.left - view.left) / scale));
    var y = Math.max(0, Math.round(top + (frame.top - view.top) / scale));
    return {
      x: x,
      y: y,
      width: Math.min(video.videoWidth - x, Math.round(frame.width / scale)),
      height: Math.min(video.videoHeight - y, Math.round(frame.height / scale))
    };
  }

  function nextFrame(video) {
    return new Promise(function (resolve) {
      window.setTimeout(function () {
        if (typeof video.requestVideoFrameCallback !== "function") return resolve();
        // The timer covers a video that stops delivering frames.
        var timer = window.setTimeout(resolve, 500);
        video.requestVideoFrameCallback(function () {
          window.clearTimeout(timer);
          resolve();
        });
      }, MIN_FRAME_GAP_MS);
    });
  }

  async function scan(current, decode, alive) {
    var video = current.ui.video;
    var canvas = document.createElement("canvas");
    var context = canvas.getContext("2d", { willReadFrequently: true });
    var failures = 0;

    while (alive()) {
      await nextFrame(video);
      if (!alive()) return;
      if (video.readyState < 2 || !video.videoWidth) continue;

      var area = boxInVideo(video, current.ui.box);
      if (area.width < 20 || area.height < 20) continue;
      canvas.width = area.width;
      canvas.height = area.height;
      context.drawImage(video, area.x, area.y, area.width, area.height, 0, 0, area.width, area.height);

      var values;
      try {
        values = await decode(canvas, context);
        failures = 0;
      } catch (error) {
        failures += 1;
        if (failures < NATIVE_FAILURES_ALLOWED) continue;
        if (!alive()) return;
        if (!current.usingNative) return showError(current, TEXT.decoder);
        console.warn("BarcodeDetector keeps failing, using zxing-wasm:", error);
        current.nativeBroken = true;
        nativePromise = Promise.resolve(null);
        failures = 0;
        try {
          decode = await pickDecoder(current);
        } catch (loadError) {
          console.error("Barcode decoder failed to load:", loadError);
          return showError(current, TEXT.decoder);
        }
        continue;
      }
      if (!alive()) return;
      accept(current, values);
    }
  }

  function accept(current, values) {
    var codes = values
      .map(function (value) { return String(value || "").trim(); })
      .filter(function (value, index, all) {
        return value && all.indexOf(value) === index && (!current.pattern || current.pattern.test(value));
      });
    if (codes.length > 1) {
      current.last = null;
      current.count = 0;
      return say(current, TEXT.many);
    }
    say(current, TEXT.aim);
    if (!codes.length) return;

    current.count = codes[0] === current.last ? current.count + 1 : 1;
    current.last = codes[0];
    if (current.count < READS_NEEDED) return;

    signal(current);
    var onResult = current.onResult;
    close({ keepFocus: true });
    if (typeof onResult === "function") onResult(codes[0]);
  }

  // Short beep + vibration. The audio context is made in the tap (iOS needs that).
  function signal(current) {
    try { if (navigator.vibrate) navigator.vibrate(80); } catch (error) { /* optional */ }
    var audio = current.audio;
    if (!audio) return;
    current.audio = null;
    try {
      var tone = audio.createOscillator();
      var volume = audio.createGain();
      tone.frequency.value = 1100;
      volume.gain.value = 0.15;
      tone.connect(volume);
      volume.connect(audio.destination);
      tone.onended = function () { audio.close().catch(function () {}); };
      tone.start();
      tone.stop(audio.currentTime + 0.12);
    } catch (error) { /* optional */ }
  }

  /* -------------------------------------------------------- open / close */

  function onKeydown(event) {
    if (!session) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== "Tab") return;
    var buttons = Array.from(session.ui.root.querySelectorAll("button:not([hidden])"));
    var step = event.shiftKey ? -1 : 1;
    var next = (buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length;
    event.preventDefault();
    buttons[next].focus();
  }

  function onHidden() {
    if (document.visibilityState === "hidden") close();
  }

  function onPageHide() {
    close();
  }

  // options: onResult(code), pattern (RegExp a code must match, optional)
  function open(options) {
    if (session) return;
    var settings = options || {};
    var current = {
      onResult: settings.onResult,
      pattern: settings.pattern || null,
      returnFocus: document.activeElement,
      ui: buildOverlay(),
      stream: null, audio: null, attempt: 0, last: null, count: 0,
      usingNative: false, nativeBroken: false
    };
    session = current;
    document.body.appendChild(current.ui.root);
    current.ui.close.onclick = function () { close(); };
    current.ui.retry.onclick = function () { start(current); };
    current.ui.close.focus();
    document.addEventListener("keydown", onKeydown, true);
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", onPageHide);

    start(current);

    try {
      var Audio = window.AudioContext || window.webkitAudioContext;
      if (Audio) current.audio = new Audio();
    } catch (error) { /* the beep is optional */ }
  }

  function close(options) {
    var current = session;
    if (!current) return;
    session = null;
    stopCamera(current);
    current.ui.root.remove();
    document.removeEventListener("keydown", onKeydown, true);
    document.removeEventListener("visibilitychange", onHidden);
    window.removeEventListener("pagehide", onPageHide);
    if (current.audio) current.audio.close().catch(function () {});
    if (!(options && options.keepFocus) && current.returnFocus && current.returnFocus.isConnected) {
      current.returnFocus.focus();
    }
  }

  window.LFBarcodeScanner = { open: open, close: close, preload: preload };
})();
