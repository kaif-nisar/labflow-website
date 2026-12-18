(function () {
    // Progressive page: the shell shows the layout as soon as every read has
    // started (window.subpageReady below) instead of waiting for the data.
    // Each block (catalog, doctors, labs, ...) then fills in with its own
    // loader. Set synchronously, during the shell's script run.
    window.__lfProgressivePage = true;

    // One region scope per visit; the shell's teardown aborts its requests.
    let regionScope = window.LFRegion ? window.LFRegion.scope() : null;
    window.cleanupCurrentPage = function cleanupNewBookingPage() {
        if (regionScope) regionScope.dispose();
    };

    let markShellReady;
    window.subpageReady = new Promise((resolve) => {
        markShellReady = resolve;
    });

    function loadFallbackScript(url) {
        if (typeof window.loadScript === 'function') {
            return window.loadScript(url);
        }
        return new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = url;
            script.async = false;
            script.onload = resolve;
            script.onerror = () => reject(new Error(`Failed to load script: ${url}`));
            document.head.appendChild(script);
        });
    }

    (async function () {
        try {
            // Shared helpers; the shells usually have them already.
            const helpers = [];
            if (!window.LFRegion) helpers.push(loadFallbackScript('/js/lfRegionLoader.js').catch(() => {}));
            if (!window.LFBookingCatalogCache) helpers.push(loadFallbackScript('/js/lfBookingCatalogCache.js').catch(() => {}));
            // smart test search (xray / x-ray, usg = ultrasound, other names, typos)
            if (!window.LFTestSearch) helpers.push(loadFallbackScript('/js/lfTestSearch.js').catch(() => {}));
            if (!window.LabflowBookingHelpers) helpers.push(loadFallbackScript('/js/bookingPatientHelpers.js'));
            if (typeof window.initLabflowBookingPage !== 'function') helpers.push(loadFallbackScript('pages/pages/bookingPage.shared.js'));
            await Promise.all(helpers);
            if (!regionScope && window.LFRegion) regionScope = window.LFRegion.scope();

            await window.initLabflowBookingPage({
                mode: 'new',
                regionScope,
                onShellReady: markShellReady,
            });
        } catch (error) {
            console.error('New booking page failed to load:', error);
            const loader = document.querySelector('.loader');
            if (loader) {
                loader.style.display = 'none';
            }
        } finally {
            markShellReady();
        }
    })();
})();
