/* ==========================================================================
   LabFlow image tools: shrink radiology images in the browser before upload.
   No library. Loaded only when the user adds images.

     LabFlowImageTools.compress(file, { maxSide = 1600, quality = 0.82, keepBelowBytes = 400 * 1024 })
       -> Promise<{ blob, name, width, height, type, changed }>

   Images already small enough are sent unchanged. Others are scaled so the
   longest side is at most maxSide and saved as JPEG on a black background
   (ultrasound / X-ray frames are dark; transparent PNG areas stay dark).
   ========================================================================== */
(function (global) {
    "use strict";
    if (global.LabFlowImageTools) return;

    async function decode(file) {
        if (typeof createImageBitmap === "function") {
            try {
                return await createImageBitmap(file, { imageOrientation: "from-image" });
            } catch {
                /* fall back to <img> below */
            }
        }
        const url = URL.createObjectURL(file);
        try {
            const img = new Image();
            img.decoding = "async";
            img.src = url;
            await img.decode();
            return img;
        } finally {
            URL.revokeObjectURL(url);
        }
    }

    const sizeOf = (src) => ({ width: src.width || src.naturalWidth || 0, height: src.height || src.naturalHeight || 0 });
    const baseName = (name) => String(name || "image").replace(/\.[^.]+$/, "").replace(/[^\w.-]+/g, "_").slice(0, 60) || "image";

    function toBlob(canvas, type, quality) {
        return new Promise((resolve, reject) => {
            canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The image could not be converted."))), type, quality);
        });
    }

    async function compress(file, { maxSide = 1600, quality = 0.82, keepBelowBytes = 400 * 1024 } = {}) {
        if (!file || !/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error("Only JPG, PNG or WEBP images can be added.");
        const src = await decode(file);
        const { width, height } = sizeOf(src);
        if (!width || !height) throw new Error("The image could not be read.");
        const longest = Math.max(width, height);
        if (file.size <= keepBelowBytes && longest <= maxSide) {
            if (typeof src.close === "function") src.close();
            return { blob: file, name: file.name || `${baseName()}.jpg`, width, height, type: file.type, changed: false };
        }
        const scale = Math.min(1, maxSide / longest);
        const w = Math.max(1, Math.round(width * scale));
        const h = Math.max(1, Math.round(height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const g = canvas.getContext("2d");
        g.fillStyle = "#000";
        g.fillRect(0, 0, w, h);
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = "high";
        g.drawImage(src, 0, 0, w, h);
        if (typeof src.close === "function") src.close();
        let blob = await toBlob(canvas, "image/jpeg", quality);
        // still too big for the 4 MB server limit: one more, lower-quality pass
        if (blob.size > 3.5 * 1024 * 1024) blob = await toBlob(canvas, "image/jpeg", 0.68);
        canvas.width = 0;
        canvas.height = 0;
        if (blob.size >= file.size && longest <= maxSide && file.size < 4 * 1024 * 1024) {
            return { blob: file, name: file.name, width, height, type: file.type, changed: false };
        }
        return { blob, name: `${baseName(file.name)}.jpg`, width: w, height: h, type: "image/jpeg", changed: true };
    }

    global.LabFlowImageTools = { compress, __version: 1 };
})(window);
