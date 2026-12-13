/* ============================================================
   machineConnector.js — LabFlowLIS Machine Connector
   Add analyzers (LAN / RS-232 / result files), download the
   ready-made bridge, watch live status, test data and check
   which values will fill Lab Report.
   ============================================================ */
(function () {
    "use strict";

    const BASE_URL = window.BASE_URL || "";
    const API = `${BASE_URL}/api/v1/user/machine-connectors`;
    const TESTS_API = `${BASE_URL}/api/v1/user/test-database-tenant`;
    const ONLINE_MS = 150 * 1000;

    const root = document.querySelector("#lf-staging-content-box #mcxApp") || document.getElementById("mcxApp");
    if (!root) return;

    /* ------------------------------------------------------------------ data */

    const TYPES = {
        hematology: { label: "Hematology (CBC)", icon: "fa-droplet", tone: "bad" },
        biochemistry: { label: "Biochemistry", icon: "fa-flask", tone: "info" },
        urine_analyzer: { label: "Urine analyzer", icon: "fa-vial", tone: "warn" },
        immunoassay: { label: "Immunoassay / CLIA / ELISA", icon: "fa-syringe", tone: "brand" },
        coagulation: { label: "Coagulation", icon: "fa-heart-pulse", tone: "bad" },
        microbiology: { label: "Microbiology", icon: "fa-bacterium", tone: "ok" },
        thyroid: { label: "Hormones / Thyroid", icon: "fa-dna", tone: "brand" },
        electrolyte: { label: "Electrolyte (ISE)", icon: "fa-bolt", tone: "info" },
        blood_gas: { label: "Blood gas (ABG)", icon: "fa-lungs", tone: "bad" },
        other: { label: "Other", icon: "fa-microchip", tone: "muted" },
    };

    const PROTOCOLS = [
        ["auto", "Auto-detect (recommended)"],
        ["astm_e1394", "ASTM (E1381 / E1394)"],
        ["hl7_v2", "HL7 v2.x"],
        ["csv_flat", "CSV / Excel export"],
        ["json_rest", "JSON"],
        ["custom", "Plain text / printer output"],
    ];
    const PROTOCOL_LABEL = Object.fromEntries(PROTOCOLS);
    const PARSED_FORMAT = { astm: "ASTM", hl7: "HL7", csv: "CSV", json: "JSON", text: "Plain text" };

    const SAMPLE_ID_SOURCES = [
        ["", "Automatic (recommended)"],
        ["O3", "ASTM order record, field 3 (Specimen ID)"],
        ["O4", "ASTM order record, field 4 (Instrument specimen ID)"],
        ["P3", "ASTM patient record, field 3"],
        ["P4", "ASTM patient record, field 4"],
        ["P5", "ASTM patient record, field 5"],
        ["OBR3", "HL7 OBR-3 (filler order number)"],
        ["OBR2", "HL7 OBR-2 (placer order number)"],
        ["PID3", "HL7 PID-3 (patient ID)"],
        ["PID2", "HL7 PID-2"],
    ];

    const BAUD_RATES = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200];
    const PARITY_LABEL = { none: "None", even: "Even", odd: "Odd", mark: "Mark", space: "Space" };

    // Typical settings only - every analyzer menu can differ; the user confirms.
    const CATALOG = [
        { id: "sysmex-xn", brand: "Sysmex", model: "XN-330 / XN-350 / XN-550 / XN-1000", name: "Sysmex XN", type: "hematology", conn: "tcpip", panel: "cbc5" },
        { id: "sysmex-xp", brand: "Sysmex", model: "XP-100 / XP-300 / XS-series", name: "Sysmex XP", type: "hematology", conn: "serial_rs232", panel: "cbc3" },
        { id: "mindray-bc5", brand: "Mindray", model: "BC-5000 / BC-5150 / BC-6000", name: "Mindray BC-5000", type: "hematology", conn: "tcpip", panel: "cbc5" },
        { id: "mindray-bc3", brand: "Mindray", model: "BC-20s / BC-30s / BC-2800 / BC-3000", name: "Mindray BC-30", type: "hematology", conn: "serial_rs232", panel: "cbc3" },
        { id: "mindray-bs", brand: "Mindray", model: "BS-120 / BS-240 / BS-380 / BS-480", name: "Mindray BS", type: "biochemistry", conn: "tcpip", panel: "biochem" },
        { id: "erba-h", brand: "Erba / Transasia", model: "H360 / H560 / Elite 3", name: "Erba H-series", type: "hematology", conn: "serial_rs232", panel: "cbc3" },
        { id: "erba-xl", brand: "Erba / Transasia", model: "XL-200 / XL-640 / EM-200", name: "Erba XL", type: "biochemistry", conn: "tcpip", panel: "biochem" },
        { id: "erba-chem", brand: "Erba / Transasia", model: "Chem-5 / Chem-7 (semi-auto)", name: "Erba Chem", type: "biochemistry", conn: "serial_rs232", panel: "biochem" },
        { id: "horiba", brand: "Horiba", model: "Yumizen H500 / Micros 60 / Pentra", name: "Horiba", type: "hematology", conn: "serial_rs232", panel: "cbc5" },
        { id: "roche", brand: "Roche", model: "cobas c111 / c311 / e411", name: "Roche cobas", type: "biochemistry", conn: "serial_rs232", panel: "biochem" },
        { id: "abbott", brand: "Abbott", model: "Architect / Alinity / Cell-Dyn", name: "Abbott", type: "immunoassay", conn: "tcpip", panel: "hormones" },
        { id: "beckman", brand: "Beckman Coulter", model: "AU480 / AU680 / DxH", name: "Beckman", type: "biochemistry", conn: "tcpip", panel: "biochem" },
        { id: "siemens", brand: "Siemens", model: "Atellica / Dimension / ADVIA", name: "Siemens", type: "biochemistry", conn: "tcpip", panel: "biochem" },
        { id: "snibe", brand: "Snibe", model: "Maglumi 800 / 2000 / X3", name: "Maglumi", type: "immunoassay", conn: "tcpip", panel: "hormones" },
        { id: "tosoh", brand: "Tosoh", model: "AIA-360 / HLC-723 G8", name: "Tosoh", type: "immunoassay", conn: "serial_rs232", panel: "hormones" },
        { id: "ise", brand: "Electrolyte analyzer", model: "Easylyte / Medica / Accurex / SmartLyte", name: "Electrolyte analyzer", type: "electrolyte", conn: "serial_rs232", panel: "electrolytes", generic: true },
        { id: "urine", brand: "Urine analyzer", model: "Dirui / Mindray UA / Clinitek / LabUMat", name: "Urine analyzer", type: "urine_analyzer", conn: "serial_rs232", panel: "urine", generic: true },
        { id: "coag", brand: "Coagulation analyzer", model: "Stago / Sysmex CA / Erba ECL", name: "Coagulation analyzer", type: "coagulation", conn: "serial_rs232", panel: "coag", generic: true },
        { id: "abg", brand: "Blood gas analyzer", model: "Radiometer ABL / RAPIDPoint / Medica", name: "Blood gas analyzer", type: "blood_gas", conn: "serial_rs232", panel: "", generic: true },
        { id: "other", brand: "Other analyzer", model: "Any brand - choose settings yourself", name: "", type: "other", conn: "", panel: "", generic: true },
    ];

    // Example values (also the code lists used for "Auto-map").
    const PANELS = {
        cbc5: { label: "CBC 5-part", rows: [["WBC", "7.4", "10^3/uL"], ["RBC", "4.82", "10^6/uL"], ["HGB", "14.2", "g/dL"], ["HCT", "42.5", "%"], ["MCV", "88.2", "fL"], ["MCH", "29.5", "pg"], ["MCHC", "33.4", "g/dL"], ["PLT", "245", "10^3/uL"], ["RDW-CV", "13.1", "%"], ["RDW-SD", "42.3", "fL"], ["MPV", "9.8", "fL"], ["PDW", "11.6", "fL"], ["NEUT%", "62.1", "%"], ["LYMPH%", "28.4", "%"], ["MONO%", "6.2", "%"], ["EO%", "2.8", "%"], ["BASO%", "0.5", "%"], ["NEUT#", "4.60", "10^3/uL"], ["LYMPH#", "2.10", "10^3/uL"], ["MONO#", "0.46", "10^3/uL"], ["EO#", "0.21", "10^3/uL"], ["BASO#", "0.04", "10^3/uL"]] },
        cbc3: { label: "CBC 3-part", rows: [["WBC", "6.8", "10^3/uL"], ["LYM%", "32.0", "%"], ["MID%", "7.5", "%"], ["GRAN%", "60.5", "%"], ["LYM#", "2.2", "10^3/uL"], ["MID#", "0.5", "10^3/uL"], ["GRAN#", "4.1", "10^3/uL"], ["RBC", "4.55", "10^6/uL"], ["HGB", "13.1", "g/dL"], ["HCT", "39.8", "%"], ["MCV", "87.5", "fL"], ["MCH", "28.8", "pg"], ["MCHC", "32.9", "g/dL"], ["RDW-CV", "13.4", "%"], ["PLT", "210", "10^3/uL"], ["MPV", "9.2", "fL"]] },
        biochem: { label: "Biochemistry", rows: [["GLU", "98", "mg/dL"], ["UREA", "26", "mg/dL"], ["CREA", "0.92", "mg/dL"], ["UA", "5.1", "mg/dL"], ["CHOL", "182", "mg/dL"], ["TG", "138", "mg/dL"], ["HDL", "46", "mg/dL"], ["LDL", "108", "mg/dL"], ["AST", "24", "U/L"], ["ALT", "29", "U/L"], ["ALP", "88", "U/L"], ["GGT", "31", "U/L"], ["TBIL", "0.8", "mg/dL"], ["DBIL", "0.2", "mg/dL"], ["TP", "7.1", "g/dL"], ["ALB", "4.3", "g/dL"], ["CA", "9.4", "mg/dL"]] },
        urine: { label: "Urine routine", rows: [["GLU", "Negative", ""], ["PRO", "Trace", ""], ["BIL", "Negative", ""], ["URO", "Normal", ""], ["KET", "Negative", ""], ["BLD", "Negative", ""], ["NIT", "Negative", ""], ["LEU", "Negative", ""], ["SG", "1.020", ""], ["PH", "6.0", ""]] },
        electrolytes: { label: "Electrolytes", rows: [["NA", "139.2", "mmol/L"], ["K", "4.12", "mmol/L"], ["CL", "101.5", "mmol/L"]] },
        hormones: { label: "Hormones / Thyroid", rows: [["TSH", "2.45", "uIU/mL"], ["T3", "1.21", "ng/mL"], ["T4", "8.4", "ug/dL"], ["FT3", "3.1", "pg/mL"], ["FT4", "1.25", "ng/dL"]] },
        coag: { label: "Coagulation", rows: [["PT", "13.2", "sec"], ["INR", "1.05", ""], ["APTT", "31.5", "sec"]] },
    };
    const PANEL_FOR_TYPE = { hematology: "cbc5", biochemistry: "biochem", urine_analyzer: "urine", electrolyte: "electrolytes", immunoassay: "hormones", thyroid: "hormones", coagulation: "coag" };
    const FORMAT_FOR_PROTOCOL = { auto: "astm", astm_e1394: "astm", hl7_v2: "hl7", csv_flat: "csv", json_rest: "json", custom: "text" };

    // Machine code -> analyte, used to suggest your own test / parameter names.
    const ANALYTES = {
        tlc: { rx: /\b(tlc|wbc)\b|total\s*(leu[ck]ocyte|wbc|white)|leu[ck]ocyte\s*count|white\s*(blood\s*)?cell/, not: /urin|differential|\bdlc\b|abs|absolute|morph|smear/ },
        rbc: { rx: /\brbc\b|red\s*(blood\s*)?cell|erythrocyte/, not: /urin|distribution|rdw|morph|smear|nucleated|indices|sediment/ },
        hb: { rx: /\b(hb|hgb|ha?emoglobin)\b/, not: /a1c|glyc|electro|mean|corpuscular|urin|plasma|free/ },
        hct: { rx: /\b(hct|pcv)\b|ha?ematocrit|packed\s*cell/, not: /platelet/ },
        mcv: { rx: /\bmcv\b|mean\s*corpuscular\s*volume/ },
        mch: { rx: /\bmch\b|mean\s*corpuscular\s*ha?emoglobin(?!\s*conc)/, not: /mchc|concentration/ },
        mchc: { rx: /\bmchc\b|mean\s*corpuscular\s*ha?emoglobin\s*conc/ },
        rdwcv: { rx: /\brdw\b/, not: /\bsd\b/ },
        rdwsd: { rx: /\brdw[\s\-_]*sd\b/ },
        plt: { rx: /\bplt\b|platelet/, not: /volume|distribution|mpv|pdw|\bpct\b|crit|large|lcr|ratio|aggreg|function/ },
        mpv: { rx: /\bmpv\b|mean\s*platelet\s*volume/ },
        pdw: { rx: /\bpdw\b|platelet\s*distribution/ },
        pct: { rx: /\bpct\b|plateletcrit|thrombocrit/, not: /procalcitonin/ },
        plcr: { rx: /\bp[\s\-_]*lcr\b|platelet\s*large\s*cell/ },
        neut: { rx: /neutrophil|polymorph|\bneut\b|granulocyte/, not: /abs|absolute|\banc\b|#|ratio|\bnlr\b|band|stab|toxic/ },
        lymph: { rx: /lymphocyte|\blymph\b/, not: /abs|absolute|\balc\b|#|atypical|reactive|ratio/ },
        mono: { rx: /monocyte|\bmono\b/, not: /abs|absolute|\bamc\b|#|mononucleosis|monospot/ },
        eos: { rx: /eosinophil|\beos\b/, not: /abs|absolute|\baec\b|#|nasal|sputum|smear/ },
        baso: { rx: /basophil|\bbaso\b/, not: /abs|absolute|#|stippl/ },
        neutAbs: { rx: /(abs|absolute).*(neutrophil|polymorph|granulocyte)|(neutrophil|polymorph|granulocyte).*(abs|absolute|#)|\banc\b/ },
        lymphAbs: { rx: /(abs|absolute).*lymph|lymph.*(abs|absolute|#)|\balc\b/ },
        monoAbs: { rx: /(abs|absolute).*mono|mono.*(abs|absolute|#)|\bamc\b/ },
        eosAbs: { rx: /(abs|absolute).*eosin|eosin.*(abs|absolute|#)|\baec\b/ },
        basoAbs: { rx: /(abs|absolute).*baso|baso.*(abs|absolute|#)/ },
        glucose: { rx: /glucose|sugar/, not: /urin|tolerance|\bgtt\b|curve|csf|fluid|challenge|glycated|hba1c/ },
        urea: { rx: /\burea\b/, not: /urin|nitrogen|\bbun\b|clearance|24/ },
        bun: { rx: /\bbun\b|urea\s*nitrogen/ },
        crea: { rx: /creatinine/, not: /urin|clearance|ratio|24|kinase|\bcpk\b|\bck\b/ },
        uric: { rx: /uric\s*acid/, not: /urin|24/ },
        chol: { rx: /cholesterol|\bchol\b/, not: /hdl|ldl|ratio|non[\s\-]*hdl|ester/ },
        tg: { rx: /triglyceride|\btg\b|\btrig/ },
        hdl: { rx: /\bhdl\b/, not: /ratio|non/ },
        ldl: { rx: /\bldl\b/, not: /ratio/ },
        vldl: { rx: /\bvldl\b/ },
        sgot: { rx: /\bsgot\b|\bast\b|aspartate/ },
        sgpt: { rx: /\bsgpt\b|\balt\b|alanine/ },
        alp: { rx: /\balp\b|alkaline\s*phosphatase/ },
        ggt: { rx: /\bggtp?\b|gamma[\s\-]*g/ },
        tbil: { rx: /bilirubin/, not: /direct|indirect|conjugated|urin|neonatal/ },
        dbil: { rx: /(direct|conjugated).*bilirubin|bilirubin.*(direct|conjugated)|\bdbil\b/, not: /indirect|unconjugated|urin/ },
        ibil: { rx: /(indirect|unconjugated).*bilirubin|bilirubin.*(indirect|unconjugated)/ },
        tp: { rx: /total\s*protein|protein\s*total|^\s*(serum\s*)?proteins?\s*$|\btp\b/, not: /urin|24|csf|ratio|reactive|electrophoresis/ },
        alb: { rx: /albumin/, not: /urin|micro|ratio|globulin|24|\bacr\b/ },
        ca: { rx: /calcium|^\s*ca\s*$/, not: /ionized|ionised|urin|24|ratio/ },
        phos: { rx: /phosph(orus|ate)|\bphos\b/, not: /alkaline|acid|urin|24/ },
        na: { rx: /sodium|^\s*na\+?\s*$/, not: /urin|24/ },
        k: { rx: /potassium|^\s*k\+?\s*$/, not: /urin|24/ },
        cl: { rx: /chloride|^\s*cl-?\s*$/, not: /urin|24/ },
        hba1c: { rx: /hba1c|\ba1c\b|glycated|glycosylated/ },
        tsh: { rx: /\btsh\b|thyroid\s*stimulating/ },
        t3: { rx: /\bt3\b|tri[\s\-]*iodothyronine/, not: /free|\bft3\b|reverse|uptake/ },
        t4: { rx: /\bt4\b|thyroxine/, not: /free|\bft4\b/ },
        ft3: { rx: /\bft3\b|free\s*t3|free\s*tri/ },
        ft4: { rx: /\bft4\b|free\s*t4|free\s*thyrox/ },
        crp: { rx: /\bcrp\b|c[\s\-]*reactive/, not: /\bhs\b|high\s*sens/ },
        pt: { rx: /prothrombin\s*time|^\s*pt\s*$/, not: /inr|ratio|control|index/ },
        inr: { rx: /\binr\b/ },
        aptt: { rx: /\ba?ptt\b|partial\s*thromboplastin/, not: /control|ratio/ },
        uglu: { urine: true, rx: /glucose|sugar/ },
        upro: { urine: true, rx: /protein|albumin/ },
        ubil: { urine: true, rx: /bilirubin|bile\s*pigment/ },
        uro: { urine: true, rx: /urobilinogen/ },
        uket: { urine: true, rx: /ketone|acetone/ },
        ubld: { urine: true, rx: /blood|ha?emoglobin|occult/, not: /cell|rbc|wbc|pus/ },
        unit: { urine: true, rx: /nitrite/ },
        uleu: { urine: true, rx: /leu[ck]ocyte|esterase/, not: /cell|count/ },
        usg: { urine: true, rx: /specific\s*gravity|\bsp\.?\s*gr|\bsg\b/ },
        uph: { urine: true, rx: /\bph\b|reaction/ },
    };
    const CODE_MAP = {
        WBC: "tlc", TLC: "tlc", "WBC#": "tlc", LEUKO: "tlc", RBC: "rbc", "RBC#": "rbc", HGB: "hb", HB: "hb", HBG: "hb", HCT: "hct", PCV: "hct",
        MCV: "mcv", MCH: "mch", MCHC: "mchc", "RDW-CV": "rdwcv", RDWCV: "rdwcv", RDW_CV: "rdwcv", RDW: "rdwcv", "RDW-SD": "rdwsd", RDWSD: "rdwsd", RDW_SD: "rdwsd",
        PLT: "plt", "PLT#": "plt", MPV: "mpv", PDW: "pdw", PCT: "pct", "P-LCR": "plcr", PLCR: "plcr",
        "NEUT%": "neut", "NEU%": "neut", "NE%": "neut", "GRAN%": "neut", "GRA%": "neut", "GR%": "neut",
        "LYMPH%": "lymph", "LYM%": "lymph", "LY%": "lymph", "MONO%": "mono", "MON%": "mono", "MO%": "mono",
        "EO%": "eos", "EOS%": "eos", "BASO%": "baso", "BAS%": "baso", "BA%": "baso",
        "NEUT#": "neutAbs", "NEU#": "neutAbs", "NE#": "neutAbs", "GRAN#": "neutAbs", "GRA#": "neutAbs",
        "LYMPH#": "lymphAbs", "LYM#": "lymphAbs", "LY#": "lymphAbs", "MONO#": "monoAbs", "MON#": "monoAbs", "MO#": "monoAbs",
        "EO#": "eosAbs", "EOS#": "eosAbs", "BASO#": "basoAbs", "BAS#": "basoAbs", "BA#": "basoAbs",
        GLU: "glucose", GLUC: "glucose", GLUCOSE: "glucose", "GLU-HK": "glucose", "GLU-G": "glucose", UREA: "urea", BUN: "bun",
        CREA: "crea", CREAT: "crea", CRE: "crea", CREJ: "crea", "CREA-J": "crea", "CREA-S": "crea", UA: "uric", URIC: "uric",
        CHOL: "chol", CHO: "chol", TC: "chol", TG: "tg", TRIG: "tg", TRIGL: "tg", HDL: "hdl", "HDL-C": "hdl", HDLC: "hdl",
        LDL: "ldl", "LDL-C": "ldl", LDLC: "ldl", VLDL: "vldl", AST: "sgot", SGOT: "sgot", GOT: "sgot", ALT: "sgpt", SGPT: "sgpt", GPT: "sgpt",
        ALP: "alp", ALKP: "alp", GGT: "ggt", GGTP: "ggt", TBIL: "tbil", BILT: "tbil", "T-BIL": "tbil", "BIL-T": "tbil", TBILI: "tbil",
        DBIL: "dbil", BILD: "dbil", "D-BIL": "dbil", "BIL-D": "dbil", IBIL: "ibil", TP: "tp", PROT: "tp", TPROT: "tp", ALB: "alb",
        CA: "ca", CALCIUM: "ca", PHOS: "phos", IP: "phos", NA: "na", "NA+": "na", K: "k", "K+": "k", CL: "cl", "CL-": "cl",
        HBA1C: "hba1c", A1C: "hba1c", TSH: "tsh", T3: "t3", T4: "t4", FT3: "ft3", FT4: "ft4", CRP: "crp", PT: "pt", INR: "inr", APTT: "aptt", PTT: "aptt",
    };
    const URINE_CODE_MAP = { GLU: "uglu", PRO: "upro", ALB: "upro", BIL: "ubil", URO: "uro", UBG: "uro", KET: "uket", BLD: "ubld", ERY: "ubld", NIT: "unit", LEU: "uleu", SG: "usg", PH: "uph" };

    const CTRL_NAMES = { NUL: 0, SOH: 1, STX: 2, ETX: 3, EOT: 4, ENQ: 5, ACK: 6, BEL: 7, BS: 8, TAB: 9, HT: 9, LF: 10, VT: 11, FF: 12, CR: 13, SO: 14, SI: 15, DLE: 16, NAK: 21, SYN: 22, ETB: 23, CAN: 24, EM: 25, SUB: 26, ESC: 27, FS: 28, GS: 29, RS: 30, US: 31 };

    /* ----------------------------------------------------------------- state */

    const state = {
        connectors: [],
        loaded: false,
        loadError: "",
        skew: 0,
        listBusy: false,
        lastListAt: 0,
        labNames: null,
        labNamesError: "",
        labNamesPromise: null,
        layer: null,
        modals: [],
        connect: null,
        destroyed: false,
        scrollLocked: false,
        prevOverflow: "",
        pollTimer: null,
        uid: 0,
    };

    /* --------------------------------------------------------------- helpers */

    const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const now = () => Date.now() + state.skew;
    const nextUid = () => `mcx${Date.now().toString(36)}${(state.uid += 1)}`;
    const num = (n) => Number(n || 0).toLocaleString("en-IN");
    const findConnector = (id) => state.connectors.find((c) => String(c._id) === String(id)) || null;
    const lower = (s) => String(s || "").toLowerCase();

    function ago(value) {
        const t = value ? new Date(value).getTime() : 0;
        if (!t || Number.isNaN(t)) return "never";
        const s = Math.max(0, Math.round((now() - t) / 1000));
        if (s < 10) return "just now";
        if (s < 60) return `${s} sec ago`;
        const m = Math.round(s / 60);
        if (m < 60) return `${m} min ago`;
        const h = Math.round(m / 60);
        if (h < 24) return `${h} hr ago`;
        const d = Math.round(h / 24);
        if (d < 30) return `${d} day${d === 1 ? "" : "s"} ago`;
        return new Date(t).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
    }

    function fmtTime(value) {
        const d = value ? new Date(value) : null;
        if (!d || Number.isNaN(d.getTime())) return "-";
        return d.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    }

    function cleanStr(s) {
        return String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    }

    // Same rules Lab Report uses when it fills values (labreport.js normalizeClinicalName)
    function normalizeClinicalName(name) {
        if (!name) return "";
        const clean = String(name).toLowerCase().replace(/[^a-z0-9]/g, " ");
        const s = ` ${clean} `;
        if (s.includes(" platelet ") || s.includes(" plt ") || s.includes(" pct ")) {
            if (s.includes(" haematocrit ") || s.includes(" hematocrit ") || s.includes(" pct ")) return "pct";
            if (s.includes(" distribution ") || s.includes(" pdw ")) return "pdw";
            if (s.includes(" volume ") || s.includes(" mpv ")) return "mpv";
            return "platelet";
        }
        if (s.includes(" rdw ") || s.includes(" distribution width ") || s.includes(" red cell distribution ")) return "rdw";
        if (s.includes(" mchc ") || s.includes(" mean corpuscular hemoglobin concentration ") || s.includes(" mean corpuscular haemoglobin concentration ")) return "mchc";
        if (s.includes(" mch ") || s.includes(" mean corpuscular hemoglobin ") || s.includes(" mean corpuscular haemoglobin ")) return "mch";
        if (s.includes(" mcv ") || s.includes(" mean corpuscular volume ")) return "mcv";
        if (s.includes(" hct ") || s.includes(" pcv ") || s.includes(" hematocrit ") || s.includes(" haematocrit ") || s.includes(" packed cell volume ")) return "hematocrit";
        if (s.includes(" hb ") || s.includes(" hemoglobin ") || s.includes(" haemoglobin ")) return "hemoglobin";
        if (s.includes(" rbc ") || s.includes(" red blood cell ") || s.includes(" red blood cells ") || s.includes(" red cell ") || s.includes(" erythrocyte ")) return "rbc";
        if (s.includes(" tlc ") || s.includes(" wbc ") || s.includes(" leukocyte ") || s.includes(" leucocyte ") || s.includes(" total count wbc ") || s.includes(" white blood cell ") || s.includes(" total count ")) return "tlc";
        const isAbs = s.includes(" abs ") || s.includes(" absolute ") || s.includes(" anc ") || s.includes(" alc ") || s.includes(" aec ") || s.includes(" amc ") || s.includes(" abc ");
        if (s.includes(" anc ") || (isAbs && (s.includes(" neutrophil ") || s.includes(" neutrophils ")))) return "neutrophilsabs";
        if (s.includes(" alc ") || (isAbs && (s.includes(" lymphocyte ") || s.includes(" lymphocytes ")))) return "lymphocytesabs";
        if (s.includes(" aec ") || (isAbs && (s.includes(" eosinophil ") || s.includes(" eosinophils ")))) return "eosinophilsabs";
        if (s.includes(" amc ") || (isAbs && (s.includes(" monocyte ") || s.includes(" monocytes ")))) return "monocytesabs";
        if (s.includes(" abc ") || (isAbs && (s.includes(" basophil ") || s.includes(" basophils ")))) return "basophilsabs";
        if (s.includes(" neutrophil ") || s.includes(" neutrophils ")) return "neutrophils";
        if (s.includes(" lymphocyte ") || s.includes(" lymphocytes ")) return "lymphocytes";
        if (s.includes(" eosinophil ") || s.includes(" eosinophils ")) return "eosinophils";
        if (s.includes(" monocyte ") || s.includes(" monocytes ")) return "monocytes";
        if (s.includes(" basophil ") || s.includes(" basophils ")) return "basophils";
        return clean.replace(/\s+/g, "");
    }

    /** "<STX>1H|...<CR><ETX>" or "<02>" notation (logs, unreadable preview) -> real control characters */
    function decodeControlNotation(text) {
        return String(text || "").replace(/<([A-Z]{2,3}|0[0-9a-fA-F]|1[0-9a-fA-F]|7[fF])>/g, (match, token) => {
            if (/^[0-9a-fA-F]{2}$/.test(token)) return String.fromCharCode(parseInt(token, 16));
            return Object.prototype.hasOwnProperty.call(CTRL_NAMES, token) ? String.fromCharCode(CTRL_NAMES[token]) : match;
        });
    }

    function authHeaders(extra = {}) {
        const headers = { ...extra };
        let token = "";
        try { token = localStorage.getItem("token") || localStorage.getItem("accessToken") || ""; } catch (_) { token = ""; }
        if (token && !headers.Authorization) headers.Authorization = `Bearer ${token}`;
        return headers;
    }

    class ApiError extends Error {
        constructor(message, status = 0, data = null) {
            super(message);
            this.status = status;
            this.data = data;
        }
    }

    function friendlyError(status, data) {
        const msg = (data && (data.message || data.error)) || "";
        if (status === 401) return "Your session has expired. Please log in again.";
        if (status === 403) return msg || "You do not have permission to manage machines. Ask the lab admin for the \"Manage tests\" permission.";
        if (status === 429) return "Too many requests at once. Please wait a minute and try again.";
        if (status === 413) return "This data is too large to send at once.";
        if (status >= 500) return msg || "The server had a problem. Please try again in a moment.";
        return msg || `Request failed (HTTP ${status}).`;
    }

    async function api(url, { method = "GET", body, timeout = 30000, allowFail = false } = {}) {
        const controller = typeof AbortController === "function" ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), timeout) : null;
        let res;
        let text = "";
        try {
            res = await fetch(url, {
                method,
                credentials: "include",
                headers: authHeaders(body !== undefined ? { "Content-Type": "application/json" } : {}),
                body: body !== undefined ? JSON.stringify(body) : undefined,
                signal: controller ? controller.signal : undefined,
            });
            text = await res.text();
        } catch (e) {
            throw new ApiError(e && e.name === "AbortError"
                ? "The server is taking too long to answer. Check the internet and try again."
                : "Cannot reach the server. Check the internet connection and try again.", 0);
        } finally {
            if (timer) clearTimeout(timer);
        }
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
        if (!res.ok) throw new ApiError(friendlyError(res.status, data), res.status, data);
        if (data && data.success === false && !allowFail) throw new ApiError(friendlyError(res.status, data), res.status, data);
        return data || {};
    }

    async function copyText(text) {
        try {
            if (navigator.clipboard && window.isSecureContext) {
                await navigator.clipboard.writeText(text);
                return true;
            }
        } catch (_) { /* fall back */ }
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.className = "mcx-offscreen";
        ta.style.position = "fixed";
        ta.style.top = "-1000px";
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
        ta.remove();
        return ok;
    }

    function setBusy(btn, busy, label) {
        if (!btn) return;
        if (busy) {
            if (!btn.dataset.idle) btn.dataset.idle = btn.innerHTML;
            btn.disabled = true;
            btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${esc(label || "Please wait...")}`;
        } else {
            btn.disabled = false;
            if (btn.dataset.idle) btn.innerHTML = btn.dataset.idle;
            delete btn.dataset.idle;
        }
    }

    /* ------------------------------------------------------- layer & dialogs */

    function ensureLayer() {
        if (state.layer && state.layer.isConnected) return state.layer;
        const layer = document.createElement("div");
        layer.className = "mcx-layer";
        layer.innerHTML = '<div class="mcx-toasts" aria-live="polite"></div>';
        document.body.appendChild(layer);
        state.layer = layer;
        return layer;
    }

    function toast(message, type = "info", ms = 4500) {
        if (state.destroyed) return;
        const host = ensureLayer().querySelector(".mcx-toasts");
        const icon = { success: "fa-circle-check", error: "fa-circle-exclamation", warning: "fa-triangle-exclamation", info: "fa-circle-info" }[type] || "fa-circle-info";
        const el = document.createElement("div");
        el.className = `mcx-toast is-${type}`;
        el.setAttribute("role", type === "error" ? "alert" : "status");
        el.innerHTML = `<i class="fa-solid ${icon}"></i><div>${esc(message)}</div>`;
        host.appendChild(el);
        while (host.children.length > 4) host.firstElementChild.remove();
        setTimeout(() => el.remove(), Math.max(2500, ms));
    }

    function lockScroll() {
        if (state.scrollLocked) return;
        state.prevOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        state.scrollLocked = true;
    }

    function unlockScroll() {
        if (!state.scrollLocked) return;
        document.body.style.overflow = state.prevOverflow || "";
        state.scrollLocked = false;
    }

    function focusFirst(el) {
        const target = el.querySelector("[data-autofocus]") || el.querySelector(".mcx-modal-body input:not([type=hidden]):not([readonly]), .mcx-modal-body select, .mcx-modal-body textarea") || el.querySelector("[data-close]");
        if (target) try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); }
    }

    function openModal({ title, icon = "fa-plug", size = "", body = "", foot = "", steps = "", onClose = null, isDirty = null, autofocus = true }) {
        const layer = ensureLayer();
        const overlay = document.createElement("div");
        overlay.className = "mcx-overlay";
        overlay.innerHTML = `
            <div class="mcx-modal${size ? ` is-${size}` : ""}" role="dialog" aria-modal="true">
                <div class="mcx-modal-head">
                    <h3 class="mcx-modal-title"><i class="fa-solid ${icon}"></i><span data-role="title">${title}</span></h3>
                    <button type="button" class="mcx-btn mcx-btn-ghost mcx-btn-icon mcx-close" data-close aria-label="Close"><i class="fa-solid fa-xmark"></i></button>
                </div>
                ${steps}
                <div class="mcx-modal-body">${body}</div>
                ${foot ? `<div class="mcx-modal-foot">${foot}</div>` : ""}
            </div>`;
        layer.insertBefore(overlay, layer.querySelector(".mcx-toasts"));
        const entry = { overlay, modal: overlay.firstElementChild, onClose, isDirty, downOnBackdrop: false };
        entry.body = entry.modal.querySelector(".mcx-modal-body");
        state.modals.push(entry);
        overlay.addEventListener("mousedown", (e) => { entry.downOnBackdrop = e.target === overlay; });
        overlay.addEventListener("click", (e) => {
            if (e.target.closest("[data-close]")) {
                requestClose(entry);
                return;
            }
            if (e.target === overlay && entry.downOnBackdrop) requestClose(entry);
        });
        lockScroll();
        if (autofocus) setTimeout(() => { if (entry.overlay.isConnected) focusFirst(entry.modal); }, 40);
        return entry;
    }

    async function requestClose(entry) {
        if (!state.modals.includes(entry)) return;
        if (typeof entry.isDirty === "function" && entry.isDirty()) {
            const ok = await confirmDialog({ title: "Discard changes?", message: "<p>Your changes are not saved yet.</p>", confirmText: "Discard changes", cancelText: "Keep editing", danger: true });
            if (!ok) return;
        }
        closeModal(entry);
    }

    function closeModal(entry) {
        const i = state.modals.indexOf(entry);
        if (i < 0) return;
        state.modals.splice(i, 1);
        entry.overlay.remove();
        if (typeof entry.onClose === "function") {
            try { entry.onClose(); } catch (_) { /* ignore */ }
        }
        if (!state.modals.length) unlockScroll();
    }

    function confirmDialog({ title, message, confirmText = "OK", cancelText = "Cancel", danger = false, icon = "" }) {
        return new Promise((resolve) => {
            let settled = false;
            const entry = openModal({
                title: esc(title),
                icon: icon || (danger ? "fa-triangle-exclamation" : "fa-circle-question"),
                size: "sm",
                body: `<div class="mcx-confirm">${message}</div>`,
                foot: `<span class="mcx-spacer"></span>
                       <button type="button" class="mcx-btn mcx-btn-ghost" data-close ${danger ? "data-autofocus" : ""}>${esc(cancelText)}</button>
                       <button type="button" class="mcx-btn ${danger ? "mcx-btn-danger" : "mcx-btn-primary"}" data-ok ${danger ? "" : "data-autofocus"}>${esc(confirmText)}</button>`,
                onClose: () => {
                    if (!settled) {
                        settled = true;
                        resolve(false);
                    }
                },
            });
            entry.modal.querySelector("[data-ok]").addEventListener("click", () => {
                settled = true;
                closeModal(entry);
                resolve(true);
            });
        });
    }

    /* ------------------------------------------------------- machine status */

    function bridgeOnline(c) {
        const seen = c?.bridge?.lastSeenAt ? new Date(c.bridge.lastSeenAt).getTime() : 0;
        return Boolean(seen && now() - seen < ONLINE_MS);
    }

    function connParts(c) {
        if (c.connectionType === "serial_rs232") {
            return { icon: "fa-plug", kind: "RS-232", text: `${c.serialPort || "COM?"} · ${c.baudRate || 9600} ${c.dataBits || 8}-${String(c.parity || "none")[0].toUpperCase()}-${c.stopBits || 1}` };
        }
        if (c.connectionType === "file_watch") {
            return { icon: "fa-folder-open", kind: "Files", text: `${c.watchDirectory || "folder"} (${c.filePattern || "*.txt"})` };
        }
        if (c.tcpMode === "client") return { icon: "fa-ethernet", kind: "LAN", text: `LabFlow connects to ${c.tcpHost || "?"}:${c.tcpPort || "?"}` };
        return { icon: "fa-ethernet", kind: "LAN", text: `analyzer sends to port ${c.tcpPort || "?"}` };
    }

    /** A bridge with an old key was refused after the last good heartbeat (in the last 24 h). */
    function oldKeySeen(c) {
        const rejected = c.keyRejectedAt ? new Date(c.keyRejectedAt).getTime() : 0;
        const seen = c.bridge && c.bridge.lastSeenAt ? new Date(c.bridge.lastSeenAt).getTime() : 0;
        return Boolean(rejected && rejected > seen && now() - rejected < 24 * 3600 * 1000);
    }

    function statusOf(c) {
        const b = c.bridge || {};
        const seen = b.lastSeenAt ? new Date(b.lastSeenAt).getTime() : 0;
        const online = bridgeOnline(c);
        const lastData = c.lastDataReceivedAt ? new Date(c.lastDataReceivedAt).getTime() : 0;
        if (!c.isActive) return { key: "off", tone: "muted", label: "Turned off", detail: "Results are not accepted now. The bridge keeps them safely until you turn this machine on." };
        if (!seen) {
            if (lastData && now() - lastData < 24 * 3600 * 1000) return { key: "direct", tone: "ok", label: "Receiving results", detail: `Last result ${ago(lastData)}` };
            return { key: "setup", tone: "warn", label: "Waiting for the bridge", detail: "Open Status & setup, download the bridge and start it on the lab computer." };
        }
        if (!online && oldKeySeen(c)) return { key: "oldkey", tone: "bad", label: "Bridge has an old key", detail: "The bridge was refused because it uses an old key. Download the bridge setup again, unzip it over the old folder and restart the bridge." };
        if (!online) return { key: "offline", tone: "bad", label: "Bridge offline", detail: `Last seen ${ago(seen)}${b.hostname ? ` on ${b.hostname}` : ""}. Check that the lab computer is on and the bridge window is open.` };
        if (!b.listening) {
            const label = c.connectionType === "serial_rs232" ? "COM port problem" : c.connectionType === "file_watch" ? "Folder problem" : c.tcpMode === "client" ? "Cannot reach the analyzer" : "Port problem";
            return { key: "problem", tone: "bad", label, detail: b.lastError || b.detail || "The bridge cannot open the connection." };
        }
        if (c.connectionType === "tcpip" && c.tcpMode === "client" && !b.machineConnected) {
            return { key: "problem", tone: "bad", label: "Cannot reach the analyzer", detail: b.lastError || `No answer from ${c.tcpHost}:${c.tcpPort}` };
        }
        let label = "Ready";
        if (lastData && now() - lastData < 10 * 60 * 1000) label = "Receiving results";
        else if (c.connectionType === "tcpip" && c.tcpMode !== "client" && b.machineConnected) label = "Analyzer connected";
        return { key: "ready", tone: "ok", live: true, label, detail: b.detail ? `Bridge ${b.detail}` : "Waiting for results" };
    }

    function attentionOf(c) {
        if (!c.isActive) return null;
        const st = statusOf(c);
        if (st.tone === "bad") return st.label;
        const unread = c.lastUnreadable && c.lastUnreadable.at ? new Date(c.lastUnreadable.at).getTime() : 0;
        if (unread && now() - unread < 24 * 3600 * 1000 && unread > (c.lastDataReceivedAt ? new Date(c.lastDataReceivedAt).getTime() : 0)) return "Unreadable message";
        if (c.bridge && Number(c.bridge.failed) > 0 && bridgeOnline(c)) return "Unreadable message";
        return null;
    }

    /* ------------------------------------------------------------ list view */

    /** Refresh the machine list. A call made while one is running queues one more run (never skipped). */
    function loadList(opts = {}) {
        if (state.destroyed) return Promise.resolve();
        if (state.listPromise) {
            state.listAgain = true;
            return state.listPromise;
        }
        state.listPromise = (async () => {
            do {
                state.listAgain = false;
                await fetchListOnce(opts);
            } while (state.listAgain && !state.destroyed);
        })().finally(() => { state.listPromise = null; });
        return state.listPromise;
    }

    async function fetchListOnce({ silent = false } = {}) {
        state.listBusy = true;
        try {
            const data = await api(API);
            state.connectors = Array.isArray(data.data) ? data.data : [];
            if (data.serverTime) {
                const t = new Date(data.serverTime).getTime();
                if (!Number.isNaN(t)) state.skew = t - Date.now();
            }
            state.loaded = true;
            state.loadError = "";
            state.lastListAt = Date.now();
        } catch (e) {
            state.loadError = e.message;
            if (!silent && state.loaded) toast(e.message, "error");
        } finally {
            state.listBusy = false;
            if (!state.destroyed) renderList();
        }
    }

    function renderList() {
        const list = root.querySelector('[data-role="list"]');
        const note = root.querySelector('[data-role="updated"]');
        const allBtn = root.querySelector('[data-act="download-all"]');
        const connectors = state.connectors;

        const active = connectors.filter((c) => c.isActive);
        const setStat = (key, value) => {
            const el = root.querySelector(`[data-stat="${key}"]`);
            if (el) el.textContent = state.loaded ? value : "–";
        };
        setStat("machines", num(connectors.length));
        setStat("online", num(active.filter((c) => bridgeOnline(c)).length));
        setStat("today", num(connectors.reduce((n, c) => n + (Number(c.todayCount) || 0), 0)));
        setStat("attention", num(connectors.filter((c) => attentionOf(c)).length));
        if (allBtn) allBtn.hidden = active.length < 2;

        if (note) {
            if (state.loadError && state.loaded) note.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> Could not refresh (${esc(state.loadError)}). Showing the last known status.`;
            else note.textContent = state.loaded ? "Status updates automatically" : "";
        }

        if (!list) return;
        if (!state.loaded) {
            if (state.loadError) {
                list.innerHTML = `<div class="mcx-empty mcx-load-error">
                    <div class="mcx-empty-icon mcx-tone-bad"><i class="fa-solid fa-plug-circle-xmark"></i></div>
                    <h3>Could not load your machines</h3>
                    <p>${esc(state.loadError)}</p>
                    <button type="button" class="mcx-btn mcx-btn-primary" data-act="retry"><i class="fa-solid fa-rotate"></i> Try again</button>
                </div>`;
            }
            return;
        }
        if (!connectors.length) {
            list.innerHTML = `<div class="mcx-empty">
                <div class="mcx-empty-icon"><i class="fa-solid fa-microscope"></i></div>
                <h3>Connect your first analyzer</h3>
                <p>Works with any analyzer that sends results by LAN cable, RS-232 serial cable or result files. It takes about 2 minutes: add the machine, download the bridge, run a sample.</p>
                <button type="button" class="mcx-btn mcx-btn-primary" data-act="add"><i class="fa-solid fa-plus"></i> Add machine</button>
            </div>`;
            return;
        }
        list.innerHTML = connectors.map(cardHtml).join("");
    }

    function cardHtml(c) {
        const id = esc(c._id);
        const type = TYPES[c.machineType] || TYPES.other;
        const conn = connParts(c);
        const st = statusOf(c);
        const b = c.bridge || {};
        const online = bridgeOnline(c);
        const alerts = [];
        const unreadAt = c.lastUnreadable && c.lastUnreadable.at ? new Date(c.lastUnreadable.at).getTime() : 0;
        const lastDataAt = c.lastDataReceivedAt ? new Date(c.lastDataReceivedAt).getTime() : 0;
        if (c.isActive && unreadAt && unreadAt > lastDataAt && now() - unreadAt < 7 * 24 * 3600 * 1000) {
            alerts.push(["bad", "fa-file-circle-exclamation", `A message could not be read ${ago(unreadAt)}. Open Status & setup to see it.`]);
        }
        if (c.isActive && online && Number(b.queued) > 0) alerts.push(["warn", "fa-cloud-arrow-up", `${num(b.queued)} result message(s) waiting on the lab computer to upload.`]);
        if (c.isActive && online && Number(b.failed) > 0) alerts.push(["warn", "fa-box-archive", `${num(b.failed)} message(s) kept in the bridge "failed" folder.`]);
        const lastSample = c.lastDataReceivedAt ? (c.lastSampleId ? c.lastSampleId : "(no barcode)") : "-";
        const maps = Array.isArray(c.paramMappings) ? c.paramMappings.length : 0;
        return `
        <article class="mcx-card${c.isActive ? "" : " is-off"}" data-id="${id}">
            <div class="mcx-card-top">
                <div class="mcx-type-icon mcx-tone-${type.tone}"><i class="fa-solid ${type.icon}"></i></div>
                <div class="mcx-card-text">
                    <h3 class="mcx-card-name">${esc(c.machineName)}</h3>
                    <div class="mcx-card-model">${esc([c.manufacturer, c.modelNumber].filter(Boolean).join(" · ") || type.label)}</div>
                </div>
                <label class="mcx-switch" title="${c.isActive ? "Turn off this machine" : "Turn on this machine"}">
                    <input type="checkbox" data-act="toggle" data-id="${id}" ${c.isActive ? "checked" : ""} aria-label="Machine on/off" />
                    <span class="mcx-switch-track"></span>
                </label>
            </div>
            <div class="mcx-card-conn">
                <span class="mcx-tag"><i class="fa-solid ${conn.icon}"></i> ${esc(conn.kind)} · ${esc(conn.text)}</span>
                <span class="mcx-tag"><i class="fa-solid fa-file-code"></i> ${esc(PROTOCOL_LABEL[c.protocol] ? PROTOCOL_LABEL[c.protocol].replace(" (recommended)", "") : c.protocol)}</span>
                ${maps ? `<span class="mcx-tag"><i class="fa-solid fa-arrows-left-right"></i> ${maps} mapping${maps === 1 ? "" : "s"}</span>` : ""}
            </div>
            <div class="mcx-status mcx-tone-${st.tone}${st.live ? " is-live" : ""}">
                <span class="mcx-status-dot"></span>
                <div>
                    <div class="mcx-status-label">${esc(st.label)}</div>
                    <div class="mcx-status-detail">${esc(st.detail)}</div>
                </div>
            </div>
            ${alerts.map(([tone, icon, text]) => `<div class="mcx-card-alert mcx-tone-${tone}"><i class="fa-solid ${icon}"></i><span>${esc(text)}</span></div>`).join("")}
            <div class="mcx-metrics">
                <div class="mcx-metric"><div class="mcx-metric-label">Today</div><div class="mcx-metric-value mcx-num">${num(c.todayCount)}</div></div>
                <div class="mcx-metric"><div class="mcx-metric-label">Total received</div><div class="mcx-metric-value mcx-num">${num(c.lastDataReceivedCount)}</div></div>
                <div class="mcx-metric" title="${esc(c.lastDataReceivedAt ? fmtTime(c.lastDataReceivedAt) : "")}"><div class="mcx-metric-label">Last result ${c.lastDataReceivedAt ? esc(ago(c.lastDataReceivedAt)) : ""}</div><div class="mcx-metric-value">${esc(lastSample)}</div></div>
            </div>
            <div class="mcx-card-actions">
                <button type="button" class="mcx-btn mcx-btn-primary mcx-btn-sm" data-act="status" data-id="${id}"><i class="fa-solid fa-satellite-dish"></i> Status &amp; setup</button>
                <button type="button" class="mcx-btn mcx-btn-ghost mcx-btn-sm" data-act="test" data-id="${id}"><i class="fa-solid fa-vial-circle-check"></i> Test data</button>
                <button type="button" class="mcx-btn mcx-btn-ghost mcx-btn-sm mcx-btn-icon" data-act="edit" data-id="${id}" title="Edit settings" aria-label="Edit settings"><i class="fa-solid fa-pen"></i></button>
                <span class="mcx-spacer"></span>
                <button type="button" class="mcx-btn mcx-btn-danger-ghost mcx-btn-sm mcx-btn-icon" data-act="delete" data-id="${id}" title="Delete machine" aria-label="Delete machine"><i class="fa-solid fa-trash"></i></button>
            </div>
        </article>`;
    }

    async function toggleMachine(id, checked, input) {
        input.disabled = true;
        try {
            const data = await api(`${API}/${id}/toggle`, { method: "PATCH", body: { isActive: checked } });
            toast(data.message || (checked ? "Machine turned on" : "Machine turned off"), checked ? "success" : "warning");
            const c = findConnector(id);
            if (c) c.isActive = data.data && typeof data.data.isActive === "boolean" ? data.data.isActive : checked;
            renderList();
            if (state.connect && state.connect.id === String(id)) refreshConnect(state.connect);
            await loadList({ silent: true });
        } catch (e) {
            input.checked = !checked;
            input.disabled = false;
            toast(e.message, "error", 7000);
        }
    }

    async function deleteMachine(id) {
        const c = findConnector(id);
        if (!c) return;
        const ok = await confirmDialog({
            title: `Delete ${c.machineName}?`,
            message: `<p>The bridge on the lab computer will no longer be accepted for this machine.</p>
                      <p><b>Results already received are kept</b> and still fill Lab Report.</p>`,
            confirmText: "Delete machine",
            danger: true,
        });
        if (!ok) return;
        try {
            const data = await api(`${API}/${id}`, { method: "DELETE" });
            toast(data.message || "Machine deleted", "success");
            if (state.connect && String(state.connect.id) === String(id)) closeModal(state.connect.entry);
            await loadList({ silent: true });
        } catch (e) {
            toast(e.message, "error", 7000);
        }
    }

    async function downloadPackage(id, btn) {
        setBusy(btn, true, "Preparing...");
        try {
            let res;
            try {
                res = await fetch(`${API}/${id}/bridge-package`, { credentials: "include", headers: authHeaders() });
            } catch (_) {
                throw new Error("Cannot reach the server. Check the internet connection and try again.");
            }
            if (!res.ok) {
                let data = null;
                try { data = await res.json(); } catch (_) { data = null; }
                throw new Error(friendlyError(res.status, data));
            }
            const blob = await res.blob();
            const cd = res.headers.get("Content-Disposition") || "";
            const name = (cd.match(/filename="?([^";]+)"?/) || [])[1] || "LabFlow-Bridge.zip";
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = name;
            a.rel = "noopener";
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 60000);
            toast(`Downloaded ${name}. Unzip it on the lab computer and double-click "Start LabFlow Bridge.bat".`, "success", 8000);
        } catch (e) {
            toast(e.message || "Download failed", "error", 7000);
        } finally {
            setBusy(btn, false);
        }
    }

    /* -------------------------------------------------- your test names */

    function loadLabNames() {
        if (state.labNames) return Promise.resolve(state.labNames);
        if (state.labNamesPromise) return state.labNamesPromise;
        state.labNamesPromise = (async () => {
            try {
                const data = await api(TESTS_API, { method: "POST", body: {}, timeout: 60000 });
                const tests = Array.isArray(data.tests) ? data.tests : Array.isArray(data.data) ? data.data : [];
                const out = [];
                const seen = new Set();
                const add = (name, testName) => {
                    const n = String(name || "").trim();
                    if (!n || n.length > 120) return;
                    const sig = `${n.toLowerCase()}|${lower(testName)}`;
                    if (seen.has(sig)) return;
                    seen.add(sig);
                    out.push({ name: n, test: String(testName || ""), lower: n.toLowerCase(), clean: cleanStr(n), clin: normalizeClinicalName(n), urine: /urin/i.test(`${testName} ${n}`) });
                };
                tests.forEach((t) => {
                    if (!t) return;
                    const params = Array.isArray(t.parameters) ? t.parameters.filter((p) => p && p.Para_name) : [];
                    if (params.length <= 1) {
                        add(t.Short_name, t.Name);
                        add(params[0] ? params[0].Para_name : t.Name, t.Name);
                    } else {
                        params.forEach((p) => add(p.Para_name, t.Name));
                    }
                });
                state.labNames = out;
                state.labNamesError = "";
            } catch (e) {
                state.labNames = null;
                state.labNamesError = e.message;
            }
            state.labNamesPromise = null;
            return state.labNames;
        })();
        return state.labNamesPromise;
    }

    function uniqueNames(entries) {
        const seen = new Set();
        const out = [];
        entries.forEach((e) => {
            const k = e.lower;
            if (!seen.has(k)) {
                seen.add(k);
                out.push(e.name);
            }
        });
        return out;
    }

    /** Which of your test / parameter names Lab Report fills from this key (same rules as Get LIS). */
    function labMatches(key) {
        const labs = state.labNames || [];
        const k = String(key || "");
        const kc = cleanStr(k);
        const kClin = normalizeClinicalName(k);
        const exact = [];
        const similar = [];
        labs.forEach((l) => {
            if (l.name === k || (kc && l.clean === kc)) exact.push(l);
            else if (kClin && l.clin === kClin) similar.push(l);
        });
        return { exact: uniqueNames(exact), similar: uniqueNames(similar) };
    }

    function analyteFor(code, machineType) {
        const k = String(code || "").toUpperCase().replace(/\s+/g, "");
        if (machineType === "urine_analyzer" && URINE_CODE_MAP[k]) return ANALYTES[URINE_CODE_MAP[k]];
        if (k === "PCT" && machineType && machineType !== "hematology") return null;
        return CODE_MAP[k] ? ANALYTES[CODE_MAP[k]] : null;
    }

    function suggestFor(code, machineType) {
        const labs = state.labNames || [];
        const analyte = analyteFor(code, machineType);
        if (!analyte) return [];
        const hits = labs.filter((l) => {
            if (analyte.urine ? !l.urine : l.urine) return false;
            return analyte.rx.test(l.lower) && !(analyte.not && analyte.not.test(l.lower));
        });
        return uniqueNames(hits);
    }

    function mappingTargets(connector, key) {
        const k = lower(key);
        return (connector.paramMappings || []).filter((m) => lower(m.machineKey) === k).map((m) => m.testShortName);
    }

    function predict(connector, key) {
        const labsReady = Array.isArray(state.labNames);
        const targets = mappingTargets(connector, key);
        if (targets.length) {
            if (!labsReady) return { kind: "mapped", names: targets };
            const found = targets.filter((t) => labMatches(t).exact.length);
            return found.length ? { kind: "ok-map", names: found } : { kind: "map-missing", names: targets };
        }
        if (!labsReady) return { kind: "unknown", names: [] };
        const m = labMatches(key);
        if (m.exact.length) return { kind: "ok-auto", names: m.exact };
        const suggestions = suggestFor(key, connector.machineType);
        if (m.similar.length) return { kind: "similar", names: m.similar, suggestions: suggestions.length ? suggestions : m.similar };
        return { kind: "none", names: [], suggestions };
    }

    function predictCell(p) {
        const list = (names) => names.slice(0, 3).map(esc).join(", ") + (names.length > 3 ? ` +${names.length - 3}` : "");
        switch (p.kind) {
            case "ok-map": return `<span class="mcx-fill-ok"><i class="fa-solid fa-circle-check"></i> ${list(p.names)}</span> <span class="mcx-muted mcx-small">(your mapping)</span>`;
            case "mapped": return `<span class="mcx-fill-ok"><i class="fa-solid fa-arrow-right"></i> ${list(p.names)}</span> <span class="mcx-muted mcx-small">(your mapping)</span>`;
            case "map-missing": return `<span class="mcx-fill-maybe"><i class="fa-solid fa-triangle-exclamation"></i> ${list(p.names)}</span> <span class="mcx-muted mcx-small">(name not found in your tests)</span>`;
            case "ok-auto": return `<span class="mcx-fill-ok"><i class="fa-solid fa-circle-check"></i> ${list(p.names)}</span> <span class="mcx-muted mcx-small">(automatic)</span>`;
            case "similar": return `<span class="mcx-fill-maybe"><i class="fa-solid fa-circle-question"></i> ${list(p.names)}</span> <span class="mcx-muted mcx-small">(similar name - please confirm)</span>`;
            case "unknown": return '<span class="mcx-muted">-</span>';
            default: return '<span class="mcx-fill-no"><i class="fa-solid fa-circle-minus"></i> Not matched</span>';
        }
    }

    function datalistHtml(id) {
        const names = uniqueNames(state.labNames || []);
        return `<datalist id="${id}">${names.map((n) => `<option value="${esc(n)}"></option>`).join("")}</datalist>`;
    }

    async function saveMapping(connectorId, machineKey, target) {
        const c = findConnector(connectorId);
        if (!c) throw new Error("This machine no longer exists. Refresh the page.");
        const k = lower(machineKey);
        const list = (c.paramMappings || []).filter((m) => lower(m.machineKey) !== k).map((m) => ({ machineKey: m.machineKey, testShortName: m.testShortName, unit: m.unit || "", notes: m.notes || "" }));
        list.push({ machineKey, testShortName: target, unit: "" });
        const data = await api(`${API}/${connectorId}`, { method: "PUT", body: { paramMappings: list } });
        if (data.data) Object.assign(c, data.data);
        renderList();
        return c;
    }

    /* ---------------------------------------------------- result tables */

    function sampleTableHtml(connector, sample, { allowMap = true } = {}) {
        const keys = sample.keys || [];
        if (!keys.length) return '<div class="mcx-table-empty">No values in this result.</div>';
        const rows = keys.map((key) => {
            const value = sample.values ? sample.values[key] : "";
            const unit = sample.units ? sample.units[key] || "" : "";
            const flag = sample.flags ? sample.flags[key] || "" : "";
            const p = predict(connector, key);
            const needsMap = ["none", "similar", "map-missing", "unknown"].includes(p.kind);
            return `<tr data-key="${esc(key)}">
                <td class="mcx-strong">${esc(key)}</td>
                <td class="mcx-num">${esc(value)}</td>
                <td class="mcx-muted">${esc(unit)}</td>
                <td>${flag ? `<span class="mcx-tag">${esc(flag)}</span>` : ""}</td>
                <td data-role="fill">${predictCell(p)}</td>
                <td data-role="act">${allowMap ? `<button type="button" class="mcx-btn ${needsMap && p.kind !== "unknown" ? "mcx-btn-soft" : "mcx-btn-ghost"} mcx-btn-xs" data-map="${esc(key)}">${p.kind === "ok-map" || p.kind === "mapped" ? "Change" : "Map"}</button>` : ""}</td>
            </tr>`;
        }).join("");
        return `<div class="mcx-table-wrap"><table class="mcx-table">
            <thead><tr><th>Machine code</th><th>Value</th><th>Unit</th><th>Flag</th><th>Fills in Lab Report</th><th></th></tr></thead>
            <tbody>${rows}</tbody></table></div>`;
    }

    /** Inline "Map code -> my test name" editor inside a result table (event delegation on `container`). */
    function wireMapEditor(container, getConnector, datalistId, rerender) {
        container.addEventListener("click", async (e) => {
            const mapBtn = e.target.closest("[data-map]");
            if (mapBtn) {
                const tr = mapBtn.closest("tr");
                const key = mapBtn.dataset.map;
                const connector = getConnector();
                if (!tr || !connector) return;
                const p = predict(connector, key);
                const suggestions = p.suggestions || [];
                const current = mappingTargets(connector, key)[0] || (suggestions.length === 1 ? suggestions[0] : "");
                const cell = tr.querySelector('[data-role="act"]');
                tr.querySelector('[data-role="fill"]').innerHTML = `
                    <div class="mcx-copy">
                        <input class="mcx-input" list="${datalistId}" value="${esc(current)}" placeholder="Your test / parameter name" data-map-input aria-label="Your test or parameter name for ${esc(key)}" />
                    </div>
                    ${suggestions.length ? `<div class="mcx-chips mcx-mt">${suggestions.slice(0, 6).map((s) => `<button type="button" class="mcx-chip" data-pick-name="${esc(s)}">${esc(s)}</button>`).join("")}</div>` : ""}
                    <div class="mcx-hint">New results from this machine will fill this name.</div>`;
                cell.innerHTML = `<div class="mcx-row"><button type="button" class="mcx-btn mcx-btn-primary mcx-btn-xs" data-map-save="${esc(key)}">Save</button><button type="button" class="mcx-btn mcx-btn-ghost mcx-btn-xs" data-map-cancel>Cancel</button></div>`;
                const input = tr.querySelector("[data-map-input]");
                if (input) input.focus();
                return;
            }
            const pick = e.target.closest("[data-pick-name]");
            if (pick) {
                const input = pick.closest("tr").querySelector("[data-map-input]");
                if (input) input.value = pick.dataset.pickName;
                return;
            }
            if (e.target.closest("[data-map-cancel]")) {
                rerender();
                return;
            }
            const save = e.target.closest("[data-map-save]");
            if (save) {
                const tr = save.closest("tr");
                const input = tr.querySelector("[data-map-input]");
                const target = String(input ? input.value : "").trim();
                if (!target) {
                    if (input) {
                        input.classList.add("is-invalid");
                        input.focus();
                    }
                    toast("Type or choose your test / parameter name first.", "warning");
                    return;
                }
                const connector = getConnector();
                setBusy(save, true, "Saving");
                try {
                    await saveMapping(connector._id, save.dataset.mapSave, target);
                    toast(`Saved: ${save.dataset.mapSave} → ${target}. New results fill this automatically (results received earlier stay as they are).`, "success", 6500);
                    rerender();
                } catch (err) {
                    setBusy(save, false);
                    toast(err.message, "error", 7000);
                }
            }
        });
        container.addEventListener("keydown", (e) => {
            if (e.key === "Enter" && e.target.matches("[data-map-input]")) {
                e.preventDefault();
                const save = e.target.closest("tr").querySelector("[data-map-save]");
                if (save) save.click();
            }
        });
    }

    /* ---------------------------------------------------------------- wizard */

    function blankDraft() {
        return {
            catalogId: "", machineName: "", machineType: "", manufacturer: "", modelNumber: "",
            connectionType: "", tcpMode: "server", tcpHost: "", tcpPort: "",
            serialPort: "", baudRate: 9600, dataBits: 8, parity: "none", stopBits: 1,
            watchDirectory: "", filePattern: "*.txt",
            protocol: "auto", sampleIdSource: "", sampleIdField: "sample_id",
            paramMappings: [], notes: "",
        };
    }

    function draftFrom(c) {
        return {
            catalogId: "",
            machineName: c.machineName || "",
            machineType: c.machineType || "other",
            manufacturer: c.manufacturer || "",
            modelNumber: c.modelNumber || "",
            connectionType: c.connectionType || "tcpip",
            tcpMode: c.tcpMode === "client" ? "client" : "server",
            tcpHost: c.tcpHost || "",
            tcpPort: c.tcpPort ? String(c.tcpPort) : "",
            serialPort: c.serialPort || "",
            baudRate: Number(c.baudRate) || 9600,
            dataBits: Number(c.dataBits) || 8,
            parity: c.parity || "none",
            stopBits: Number(c.stopBits) || 1,
            watchDirectory: c.watchDirectory || "",
            filePattern: c.filePattern || "*.txt",
            protocol: c.protocol || "auto",
            sampleIdSource: c.sampleIdSource || "",
            sampleIdField: c.sampleIdField || "sample_id",
            paramMappings: (c.paramMappings || []).map((m) => ({ machineKey: m.machineKey || "", testShortName: m.testShortName || "", unit: m.unit || "" })),
            notes: c.notes || "",
        };
    }

    function usedServerPorts(excludeId) {
        return state.connectors
            .filter((c) => String(c._id) !== String(excludeId || "") && c.connectionType === "tcpip" && c.tcpMode !== "client" && c.tcpPort)
            .map((c) => ({ port: Number(c.tcpPort), name: c.machineName, active: c.isActive }));
    }

    function freePort(excludeId, start = 5000) {
        const used = new Set(usedServerPorts(excludeId).map((u) => u.port));
        let p = start;
        while (used.has(p) && p < 65535) p += 1;
        return p;
    }

    function selectHtml(key, options, value, invalid = false) {
        return `<select class="mcx-select${invalid ? " is-invalid" : ""}" data-f="${key}">${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value) ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
    }

    function openWizard(existing) {
        const isEdit = Boolean(existing);
        const draft = isEdit ? draftFrom(existing) : blankDraft();
        const initial = JSON.stringify(draft);
        const uid = nextUid();
        const dlId = `${uid}-names`;
        const ui = { step: 0, errors: {}, serverError: "", saving: false, filter: "", autoName: "", mapChoices: {}, mapNote: "", visited: new Set([0]) };
        const STEPS = ["Machine", "Connection", "Results"];

        const entry = openModal({
            title: isEdit ? `Edit ${esc(existing.machineName)}` : "Add a machine",
            icon: isEdit ? "fa-pen" : "fa-plus",
            size: "lg",
            steps: '<div class="mcx-steps" data-role="steps" role="tablist"></div>',
            foot: `<span class="mcx-foot-note" data-role="foot-note"></span>
                   <span class="mcx-spacer"></span>
                   <button type="button" class="mcx-btn mcx-btn-ghost" data-w="back"><i class="fa-solid fa-arrow-left"></i> Back</button>
                   <button type="button" class="mcx-btn mcx-btn-primary" data-w="next">Next <i class="fa-solid fa-arrow-right"></i></button>
                   <button type="button" class="mcx-btn mcx-btn-primary" data-w="save"><i class="fa-solid fa-floppy-disk"></i> ${isEdit ? "Save changes" : "Save machine"}</button>`,
            isDirty: () => !ui.saving && JSON.stringify(draft) !== initial,
            autofocus: false,
        });
        const modal = entry.modal;
        const body = entry.body;

        function field(key, label, control, { required = false, hint = "", span = false } = {}) {
            const err = ui.errors[key];
            return `<div class="mcx-field${span ? " mcx-span-all" : ""}" data-field="${key}">
                <label class="mcx-label" for="${uid}-${key}">${label}${required ? ' <span class="mcx-req">*</span>' : ""}</label>
                ${control.replace("data-f=", `id="${uid}-${key}" data-f=`)}
                <div class="mcx-error" data-err="${key}"${err ? "" : " hidden"}>${esc(err || "")}</div>
                ${hint ? `<div class="mcx-hint">${hint}</div>` : ""}
            </div>`;
        }
        const input = (key, attrs = "") => `<input class="mcx-input${ui.errors[key] ? " is-invalid" : ""}" data-f="${key}" value="${esc(draft[key])}" ${attrs} />`;

        function renderSteps() {
            const errSteps = new Set(Object.keys(ui.errors).map(stepOfField));
            modal.querySelector('[data-role="steps"]').innerHTML = STEPS.map((label, i) => {
                const cls = i === ui.step ? " is-active" : errSteps.has(i) ? " has-error" : ui.visited.has(i) && i < ui.step ? " is-done" : "";
                const icon = errSteps.has(i) && i !== ui.step ? "!" : (cls === " is-done" ? '<i class="fa-solid fa-check"></i>' : String(i + 1));
                return `<button type="button" class="mcx-step${cls}" data-goto="${i}" role="tab" aria-selected="${i === ui.step}"><span class="mcx-step-num">${icon}</span><span class="mcx-step-label">${label}</span></button>`;
            }).join("");
        }

        function renderFoot() {
            modal.querySelector('[data-w="back"]').hidden = ui.step === 0;
            modal.querySelector('[data-w="next"]').hidden = ui.step === STEPS.length - 1;
            const save = modal.querySelector('[data-w="save"]');
            save.hidden = !isEdit && ui.step !== STEPS.length - 1;
            if (ui.saving) setBusy(save, true, "Saving...");
            const note = modal.querySelector('[data-role="foot-note"]');
            note.textContent = `Step ${ui.step + 1} of ${STEPS.length}`;
        }

        function catalogHtml() {
            const q = lower(ui.filter).trim();
            const items = CATALOG.filter((c) => !q || lower(`${c.brand} ${c.model} ${TYPES[c.type] ? TYPES[c.type].label : ""}`).includes(q));
            if (!items.length) return `<div class="mcx-table-empty mcx-span-all">No match. Choose <b>Other analyzer</b> - every analyzer works with the settings below.</div>`;
            return items.map((c) => {
                const t = TYPES[c.type] || TYPES.other;
                return `<button type="button" class="mcx-cat-item${draft.catalogId === c.id ? " is-selected" : ""}" data-cat="${c.id}">
                    <span class="mcx-cat-icon mcx-tone-${t.tone}"><i class="fa-solid ${t.icon}"></i></span>
                    <span class="mcx-cat-text"><span class="mcx-cat-brand">${esc(c.brand)}</span><span class="mcx-cat-model" title="${esc(c.model)}">${esc(c.model)}</span></span>
                </button>`;
            }).join("");
        }

        function stepMachine() {
            return `
                ${isEdit ? "" : `<div class="mcx-sub-title"><i class="fa-solid fa-magnifying-glass"></i> Which analyzer is it? <span class="mcx-muted mcx-small">Fills typical settings - you can change everything.</span></div>
                <div class="mcx-catalog-tools"><input class="mcx-input" data-filter placeholder="Search brand or model, e.g. Sysmex, BC-5150, Erba" value="${esc(ui.filter)}" aria-label="Search analyzer" /></div>
                <div class="mcx-catalog" data-role="catalog">${catalogHtml()}</div>`}
                <div class="mcx-sub-title"><i class="fa-solid fa-tag"></i> Machine details</div>
                <div class="mcx-form-grid">
                    ${field("machineName", "Machine name", input("machineName", 'maxlength="80" placeholder="e.g. Sysmex XN-550 (Main lab)" data-autofocus'), { required: true, hint: "Any name your staff will recognise." })}
                    ${field("machineType", "Machine type", selectHtml("machineType", [["", "Choose type..."], ...Object.entries(TYPES).map(([k, v]) => [k, v.label])], draft.machineType, Boolean(ui.errors.machineType)), { required: true })}
                    ${field("manufacturer", "Manufacturer", input("manufacturer", 'maxlength="80" placeholder="e.g. Sysmex, Mindray, Erba"'))}
                    ${field("modelNumber", "Model", input("modelNumber", 'maxlength="80" placeholder="e.g. XN-550, BC-5150, Chem-7"'))}
                </div>`;
        }

        function choice(group, value, icon, title, text, extra = "") {
            const selected = String(draft[group]) === String(value);
            return `<button type="button" class="mcx-choice${selected ? " is-selected" : ""}" data-pick="${group}" data-value="${value}" aria-pressed="${selected}">
                <i class="fa-solid fa-circle-check mcx-choice-check"></i>
                ${icon ? `<i class="fa-solid ${icon} mcx-choice-icon"></i>` : ""}
                <span class="mcx-choice-title">${title}${extra}</span>
                <span class="mcx-choice-text">${text}</span>
            </button>`;
        }

        function connPanel() {
            if (draft.connectionType === "tcpip") {
                const used = usedServerPorts(isEdit ? existing._id : null);
                const suggested = freePort(isEdit ? existing._id : null);
                const portChips = [suggested, freePort(isEdit ? existing._id : null, suggested + 1)].filter((p, i, a) => a.indexOf(p) === i);
                return `
                    <div class="mcx-sub-title"><i class="fa-solid fa-right-left"></i> Who starts the connection?</div>
                    <div class="mcx-choices is-2">
                        ${choice("tcpMode", "server", "fa-arrow-right-to-bracket", "Analyzer sends to LabFlow", "You enter the bridge computer's IP and a port on the analyzer.", '<span class="mcx-badge-rec">MOST ANALYZERS</span>')}
                        ${choice("tcpMode", "client", "fa-arrow-right-from-bracket", "LabFlow connects to the analyzer", "Only if the analyzer manual says the LIS must connect to it (analyzer is the 'server').")}
                    </div>
                    <div class="mcx-form-grid mcx-mt">
                        ${draft.tcpMode === "client"
                            ? `${field("tcpHost", "Analyzer IP address", input("tcpHost", 'maxlength="120" placeholder="e.g. 192.168.1.50" inputmode="decimal"'), { required: true, hint: "Shown in the analyzer's network settings." })}
                               ${field("tcpPort", "Analyzer port", input("tcpPort", 'inputmode="numeric" placeholder="e.g. 5100"'), { required: true })}`
                            : `${field("tcpPort", "Port number", input("tcpPort", `inputmode="numeric" placeholder="e.g. ${suggested}"`), { required: true, hint: `Use the same number on the analyzer. Free: ${portChips.map((p) => `<button type="button" class="mcx-chip" data-port="${p}">${p}</button>`).join(" ")}${used.length ? ` · In use: ${used.map((u) => `${u.port} (${esc(u.name)})`).join(", ")}` : ""}` })}`}
                    </div>
                    <div class="mcx-alert is-info"><i class="fa-solid fa-circle-info"></i><div>${draft.tcpMode === "client"
                        ? "The bridge connects to the analyzer and reconnects by itself if the analyzer restarts."
                        : `On the analyzer's LIS / Host settings enter the <b>IP address of the computer running the bridge</b> (the bridge window shows it) and port <b>${esc(draft.tcpPort || suggested)}</b>.`}</div></div>`;
            }
            if (draft.connectionType === "serial_rs232") {
                const comList = Array.from({ length: 20 }, (_, i) => `<option value="COM${i + 1}"></option>`).join("");
                return `
                    <div class="mcx-form-grid is-4 mcx-mt">
                        ${field("serialPort", "COM port", `<input class="mcx-input${ui.errors.serialPort ? " is-invalid" : ""}" data-f="serialPort" list="${uid}-com" value="${esc(draft.serialPort)}" maxlength="60" placeholder="e.g. COM3" autocapitalize="characters" /><datalist id="${uid}-com">${comList}</datalist>`, { required: true })}
                        ${field("baudRate", "Baud rate", selectHtml("baudRate", BAUD_RATES.map((b) => [b, b === 9600 ? "9600 (most common)" : String(b)]), draft.baudRate))}
                        ${field("dataBits", "Data bits", selectHtml("dataBits", [[8, "8"], [7, "7"], [6, "6"], [5, "5"]], draft.dataBits))}
                        ${field("parity", "Parity", selectHtml("parity", Object.entries(PARITY_LABEL), draft.parity))}
                        ${field("stopBits", "Stop bits", selectHtml("stopBits", [[1, "1"], [1.5, "1.5"], [2, "2"]], draft.stopBits))}
                    </div>
                    <div class="mcx-row mcx-mt"><span class="mcx-small mcx-muted">Quick set:</span>
                        <div class="mcx-chips">
                            <button type="button" class="mcx-chip" data-serial="9600,8,none,1">9600 · 8-N-1</button>
                            <button type="button" class="mcx-chip" data-serial="19200,8,none,1">19200 · 8-N-1</button>
                            <button type="button" class="mcx-chip" data-serial="38400,8,none,1">38400 · 8-N-1</button>
                            <button type="button" class="mcx-chip" data-serial="115200,8,none,1">115200 · 8-N-1</button>
                            <button type="button" class="mcx-chip" data-serial="9600,7,even,1">9600 · 7-E-1</button>
                        </div>
                    </div>
                    <div class="mcx-alert is-info"><i class="fa-solid fa-circle-info"></i><div>
                        <b>Must be exactly the same as on the analyzer</b> (its Host / LIS / Communication menu).
                        Not sure about the COM number? The bridge setup has <b>List COM ports.bat</b>, or see Windows Device Manager → Ports (COM &amp; LPT).
                        Most analyzers need a <b>null-modem (crossed)</b> RS-232 cable; USB-to-RS232 adapters work fine.
                    </div></div>`;
            }
            if (draft.connectionType === "file_watch") {
                return `
                    <div class="mcx-form-grid mcx-mt">
                        ${field("watchDirectory", "Folder where the analyzer saves results", input("watchDirectory", 'maxlength="300" placeholder="e.g. C:\\LabData\\Results"'), { required: true, hint: "A shared network folder also works, e.g. \\\\ANALYZER-PC\\Results" })}
                        ${field("filePattern", "Which files", input("filePattern", 'maxlength="80" placeholder="*.txt"'), { hint: "Separate several with commas: *.txt,*.csv" })}
                    </div>
                    <div class="mcx-alert is-info"><i class="fa-solid fa-circle-info"></i><div>Every new or changed file is read once and sent. When the bridge starts for the first time, files older than 24 hours are skipped so old results are not sent again.</div></div>`;
            }
            return '<div class="mcx-alert is-info"><i class="fa-solid fa-hand-pointer"></i><div>Choose how the analyzer is connected. Not sure? Look at the back of the analyzer: a network socket means <b>LAN</b>, a 9-pin socket means <b>RS-232</b>.</div></div>';
        }

        function stepConnection() {
            return `
                <div class="mcx-sub-title"><i class="fa-solid fa-network-wired"></i> How is the analyzer connected to the computer? <span class="mcx-req">*</span></div>
                <div class="mcx-choices">
                    ${choice("connectionType", "tcpip", "fa-ethernet", "LAN cable (TCP/IP)", "Network cable or Wi-Fi. Analyzer has an Ethernet port.")}
                    ${choice("connectionType", "serial_rs232", "fa-plug", "RS-232 serial cable", "9-pin COM port or USB-to-serial cable. For analyzers without LAN.")}
                    ${choice("connectionType", "file_watch", "fa-folder-open", "Result files", "Analyzer or its PC software saves results as files in a folder.")}
                </div>
                <div class="mcx-error" data-err="connectionType"${ui.errors.connectionType ? "" : " hidden"}>${esc(ui.errors.connectionType || "")}</div>
                <div data-role="conn-panel">${connPanel()}</div>`;
        }

        function mappingRowsHtml() {
            if (!draft.paramMappings.length) {
                return '<tr><td colspan="4" class="mcx-table-empty">No mappings. That is fine - most codes fill automatically. Use <b>Auto-map</b> or <b>Add row</b> when a code has a different name in your tests.</td></tr>';
            }
            return draft.paramMappings.map((m, i) => {
                const incomplete = ui.errors.mappings && (!m.machineKey.trim() !== !m.testShortName.trim());
                const choices = ui.mapChoices[i] || [];
                const known = Array.isArray(state.labNames) && m.testShortName.trim() ? labMatches(m.testShortName.trim()).exact.length > 0 : true;
                return `<tr data-row="${i}">
                    <td><input class="mcx-input${incomplete && !m.machineKey.trim() ? " is-invalid" : ""}" data-m="machineKey" value="${esc(m.machineKey)}" maxlength="80" placeholder="e.g. NEUT%" aria-label="Machine code" /></td>
                    <td><input class="mcx-input${incomplete && !m.testShortName.trim() ? " is-invalid" : ""}" data-m="testShortName" list="${dlId}" value="${esc(m.testShortName)}" maxlength="120" placeholder="Choose your test / parameter" aria-label="Your test or parameter name" />
                        ${choices.length ? `<div class="mcx-chips mcx-mt">${choices.slice(0, 6).map((s) => `<button type="button" class="mcx-chip" data-choose="${i}" data-name="${esc(s)}">${esc(s)}</button>`).join("")}</div>` : ""}
                        ${!known ? '<div class="mcx-hint"><i class="fa-solid fa-triangle-exclamation"></i> Not found in your tests - check the spelling.</div>' : ""}</td>
                    <td><input class="mcx-input" data-m="unit" value="${esc(m.unit)}" maxlength="40" placeholder="optional" aria-label="Unit" /></td>
                    <td><button type="button" class="mcx-btn mcx-btn-ghost mcx-btn-icon mcx-btn-sm" data-remove="${i}" title="Remove row" aria-label="Remove row"><i class="fa-solid fa-xmark"></i></button></td>
                </tr>`;
            }).join("");
        }

        function stepResults() {
            const panelKey = (CATALOG.find((c) => c.id === draft.catalogId) || {}).panel || PANEL_FOR_TYPE[draft.machineType] || "cbc5";
            return `
                <div class="mcx-form-grid">
                    ${field("protocol", "Data format", selectHtml("protocol", PROTOCOLS, draft.protocol), { hint: "Auto-detect reads ASTM, HL7, CSV, JSON and printer text by itself." })}
                    ${field("sampleIdSource", "Barcode position", selectHtml("sampleIdSource", SAMPLE_ID_SOURCES, draft.sampleIdSource), { hint: "Where the sample barcode is in the message. Keep Automatic unless barcodes come out wrong." })}
                </div>
                <details class="mcx-collapse"${draft.sampleIdField && draft.sampleIdField !== "sample_id" ? " open" : ""}>
                    <summary><i class="fa-solid fa-sliders"></i> Advanced</summary>
                    <div class="mcx-collapse-body">
                        <div class="mcx-form-grid">
                            ${field("sampleIdField", "Barcode column / key (CSV & JSON only)", input("sampleIdField", 'maxlength="60" placeholder="sample_id"'), { hint: "Leave <code>sample_id</code> unless your files use another column name for the barcode, e.g. <code>SampleNo</code>." })}
                        </div>
                    </div>
                </details>
                <div class="mcx-sub-title"><i class="fa-solid fa-arrows-left-right"></i> Code mapping <span class="mcx-muted mcx-small">(optional)</span></div>
                <p class="mcx-small mcx-muted">Lab Report matches most machine codes by itself (WBC, HGB, PLT ...). Add a row only when a code has a different name in your tests - for example <b>NEUT%</b> → <b>Neutrophils</b>.</p>
                <div class="mcx-map-tools">
                    <select class="mcx-select" data-panel-select aria-label="Code list">${Object.entries(PANELS).map(([k, p]) => `<option value="${k}" ${k === panelKey ? "selected" : ""}>${esc(p.label)} codes</option>`).join("")}</select>
                    <button type="button" class="mcx-btn mcx-btn-soft mcx-btn-sm" data-automap><i class="fa-solid fa-wand-magic-sparkles"></i> Auto-map to my tests</button>
                    <button type="button" class="mcx-btn mcx-btn-ghost mcx-btn-sm" data-addrow><i class="fa-solid fa-plus"></i> Add row</button>
                    <span class="mcx-small mcx-muted" data-role="map-note">${esc(ui.mapNote)}</span>
                </div>
                <div class="mcx-error" data-err="mappings"${ui.errors.mappings ? "" : " hidden"}>${esc(ui.errors.mappings || "")}</div>
                <div class="mcx-table-wrap">
                    <table class="mcx-table">
                        <thead><tr><th>Machine code</th><th>Your test / parameter name</th><th>Unit</th><th></th></tr></thead>
                        <tbody data-role="map-rows">${mappingRowsHtml()}</tbody>
                    </table>
                </div>
                <span data-role="datalist">${datalistHtml(dlId)}</span>
                <div class="mcx-form-grid mcx-mt">
                    ${field("notes", "Notes", `<textarea class="mcx-textarea" data-f="notes" maxlength="1000" placeholder="Anything your team should know about this machine">${esc(draft.notes)}</textarea>`, { span: true })}
                </div>`;
        }

        function renderBody() {
            const scroll = body.scrollTop;
            body.innerHTML = `${ui.serverError ? `<div class="mcx-alert is-bad"><i class="fa-solid fa-circle-exclamation"></i><div>${esc(ui.serverError)}</div></div>` : ""}
                ${ui.step === 0 ? stepMachine() : ui.step === 1 ? stepConnection() : stepResults()}`;
            body.scrollTop = scroll;
            if (ui.step === 2) ensureNames();
        }

        function render({ keepScroll = false } = {}) {
            renderSteps();
            renderBody();
            renderFoot();
            if (!keepScroll) body.scrollTop = 0;
        }

        function ensureNames() {
            if (Array.isArray(state.labNames)) return;
            const note = body.querySelector('[data-role="map-note"]');
            if (note && !ui.mapNote) note.textContent = "Loading your tests...";
            loadLabNames().then(() => {
                if (!entry.overlay.isConnected || ui.step !== 2) return;
                const holder = body.querySelector('[data-role="datalist"]');
                if (holder) holder.innerHTML = datalistHtml(dlId);
                const n = body.querySelector('[data-role="map-note"]');
                if (n && !ui.mapNote) n.textContent = state.labNames ? `${uniqueNames(state.labNames).length} test / parameter names loaded` : "Could not load your tests - you can still type names.";
                const rows = body.querySelector('[data-role="map-rows"]');
                if (rows) rows.innerHTML = mappingRowsHtml();
            });
        }

        function stepOfField(key) {
            return ({ machineName: 0, machineType: 0, connectionType: 1, tcpPort: 1, tcpHost: 1, serialPort: 1, watchDirectory: 1, mappings: 2 })[key] ?? 0;
        }

        function validate(step) {
            const e = {};
            const all = step === "all";
            if (all || step === 0) {
                if (!draft.machineName.trim()) e.machineName = "Enter a name, e.g. Sysmex XN-550 (Main lab)";
                if (!draft.machineType) e.machineType = "Choose the machine type (or Other)";
            }
            if (all || step === 1) {
                if (!draft.connectionType) e.connectionType = "Choose how the analyzer is connected";
                else if (draft.connectionType === "tcpip") {
                    const port = String(draft.tcpPort).trim();
                    const p = Number(port);
                    if (!port) e.tcpPort = draft.tcpMode === "client" ? "Enter the analyzer's port number" : "Enter the port number (e.g. 5000)";
                    else if (!/^\d+$/.test(port) || p < 1 || p > 65535) e.tcpPort = "Port must be a whole number from 1 to 65535";
                    else if (draft.tcpMode !== "client") {
                        const clash = usedServerPorts(isEdit ? existing._id : null).find((u) => u.port === p && u.active);
                        if (clash) e.tcpPort = `Port ${p} is already used by "${clash.name}". Use ${freePort(isEdit ? existing._id : null)} instead.`;
                    }
                    if (draft.tcpMode === "client") {
                        const host = draft.tcpHost.trim();
                        if (!host) e.tcpHost = "Enter the analyzer's IP address";
                        else if (!/^[A-Za-z0-9.\-:]+$/.test(host)) e.tcpHost = "This IP address looks wrong (example: 192.168.1.50)";
                    }
                } else if (draft.connectionType === "serial_rs232") {
                    const sp = draft.serialPort.trim();
                    if (!sp) e.serialPort = "Enter the COM port, e.g. COM3";
                    else if (!/^COM\d{1,3}$/i.test(sp) && !/^\/dev\/[\w.\-/]+$/.test(sp)) e.serialPort = "Write it like COM3 (Windows) or /dev/ttyUSB0 (Linux)";
                } else if (draft.connectionType === "file_watch") {
                    if (!draft.watchDirectory.trim()) e.watchDirectory = "Enter the folder where result files are saved";
                }
            }
            if (all || step === 2) {
                const bad = draft.paramMappings.some((m) => !m.machineKey.trim() !== !m.testShortName.trim());
                if (bad) e.mappings = "Complete or remove the highlighted mapping rows.";
            }
            return e;
        }

        function showErrors(errors) {
            ui.errors = errors;
            render({ keepScroll: true });
            const first = Object.keys(errors)[0];
            if (first) {
                const el = body.querySelector(`[data-field="${first}"] .mcx-input, [data-field="${first}"] .mcx-select, [data-err="${first}"]`);
                if (el) {
                    el.scrollIntoView({ block: "center", behavior: "smooth" });
                    if (el.focus && el.matches("input,select")) el.focus({ preventScroll: true });
                }
            }
        }

        function goto(step) {
            ui.step = Math.max(0, Math.min(STEPS.length - 1, step));
            ui.visited.add(ui.step);
            render();
        }

        function tryAdvance(target) {
            if (target <= ui.step || isEdit) {
                goto(target);
                return;
            }
            for (let s = ui.step; s < target; s += 1) {
                const errs = validate(s);
                if (Object.keys(errs).length) {
                    ui.step = s;
                    showErrors(errs);
                    return;
                }
            }
            ui.errors = {};
            goto(target);
        }

        function applyCatalog(id) {
            const item = CATALOG.find((c) => c.id === id);
            if (!item) return;
            draft.catalogId = id;
            draft.machineType = item.type;
            if (!item.generic) draft.manufacturer = item.brand.split(" / ")[0];
            else if (lower(draft.manufacturer) === lower(item.brand)) draft.manufacturer = "";
            if (!draft.machineName.trim() || draft.machineName === ui.autoName) {
                draft.machineName = item.name;
                ui.autoName = item.name;
            }
            if (item.conn && !ui.connTouched) {
                draft.connectionType = item.conn;
                if (item.conn === "tcpip") {
                    draft.tcpMode = "server";
                    if (!draft.tcpPort) draft.tcpPort = String(freePort(null));
                }
                if (item.conn === "serial_rs232") {
                    draft.baudRate = 9600;
                    draft.dataBits = 8;
                    draft.parity = "none";
                    draft.stopBits = 1;
                }
            }
            delete ui.errors.machineName;
            delete ui.errors.machineType;
            render({ keepScroll: true });
            toast(`${item.brand} selected - typical settings filled in. Check them against the analyzer's LIS menu.`, "info", 4500);
        }

        async function autoMap() {
            const select = body.querySelector("[data-panel-select]");
            const panel = PANELS[select ? select.value : "cbc5"];
            const btn = body.querySelector("[data-automap]");
            setBusy(btn, true, "Matching...");
            await loadLabNames();
            setBusy(btn, false);
            if (!entry.overlay.isConnected) return;
            if (!Array.isArray(state.labNames)) {
                toast(`Could not load your tests (${state.labNamesError || "unknown error"}). Add rows by hand instead.`, "error", 7000);
                return;
            }
            const fake = { machineType: draft.machineType, paramMappings: [] };
            let added = 0;
            let choose = 0;
            let automatic = 0;
            let missing = 0;
            panel.rows.forEach(([code]) => {
                if (draft.paramMappings.some((m) => lower(m.machineKey) === lower(code))) return;
                const m = labMatches(code);
                if (m.exact.length) {
                    automatic += 1;
                    return;
                }
                const suggestions = suggestFor(code, fake.machineType);
                if (suggestions.length === 1) {
                    draft.paramMappings.push({ machineKey: code, testShortName: suggestions[0], unit: "" });
                    added += 1;
                } else if (suggestions.length > 1) {
                    draft.paramMappings.push({ machineKey: code, testShortName: "", unit: "" });
                    ui.mapChoices[draft.paramMappings.length - 1] = suggestions;
                    choose += 1;
                } else if (m.similar.length) {
                    automatic += 1;
                } else {
                    missing += 1;
                }
            });
            const parts = [];
            if (added) parts.push(`${added} mapped`);
            if (choose) parts.push(`${choose} need your choice (click a name under the row)`);
            if (automatic) parts.push(`${automatic} fill automatically`);
            if (missing) parts.push(`${missing} not in your tests`);
            ui.mapNote = parts.join(" · ") || "Nothing to add.";
            const rows = body.querySelector('[data-role="map-rows"]');
            if (rows) rows.innerHTML = mappingRowsHtml();
            const note = body.querySelector('[data-role="map-note"]');
            if (note) note.textContent = ui.mapNote;
            toast(ui.mapNote, choose ? "warning" : "success", 6000);
        }

        async function save() {
            const errors = validate("all");
            if (Object.keys(errors).length) {
                ui.step = stepOfField(Object.keys(errors)[0]);
                ui.visited.add(ui.step);
                showErrors(errors);
                toast(Object.values(errors)[0], "error");
                return;
            }
            ui.errors = {};
            ui.serverError = "";
            ui.saving = true;
            renderFoot();
            const payload = {
                machineName: draft.machineName.trim(),
                machineType: draft.machineType || "other",
                manufacturer: draft.manufacturer.trim(),
                modelNumber: draft.modelNumber.trim(),
                connectionType: draft.connectionType,
                protocol: draft.protocol || "auto",
                tcpMode: draft.tcpMode,
                tcpHost: draft.connectionType === "tcpip" && draft.tcpMode === "client" ? draft.tcpHost.trim() : "",
                tcpPort: draft.connectionType === "tcpip" && String(draft.tcpPort).trim() ? Number(draft.tcpPort) : null,
                serialPort: draft.serialPort.trim(),
                baudRate: Number(draft.baudRate) || 9600,
                dataBits: Number(draft.dataBits) || 8,
                parity: draft.parity || "none",
                stopBits: Number(draft.stopBits) || 1,
                watchDirectory: draft.watchDirectory.trim(),
                filePattern: draft.filePattern.trim() || "*.txt",
                sampleIdSource: draft.sampleIdSource || "",
                sampleIdField: draft.sampleIdField.trim() || "sample_id",
                paramMappings: draft.paramMappings.filter((m) => m.machineKey.trim() && m.testShortName.trim()).map((m) => ({ machineKey: m.machineKey.trim(), testShortName: m.testShortName.trim(), unit: m.unit.trim() })),
                notes: draft.notes.trim(),
            };
            try {
                const data = await api(isEdit ? `${API}/${existing._id}` : API, { method: isEdit ? "PUT" : "POST", body: payload });
                closeModal(entry);
                toast(isEdit ? (data.message || "Saved") : "Machine saved. Follow the 3 steps to connect it.", "success", 5000);
                if (data.data && data.data._id) {
                    const known = findConnector(data.data._id);
                    if (known) Object.assign(known, data.data);
                    else state.connectors.unshift({ todayCount: 0, ...data.data });
                    renderList();
                }
                await loadList({ silent: true });
                const savedId = data.data && data.data._id;
                if (!isEdit && savedId) openConnect(savedId, { fresh: true });
                else if (isEdit && state.connect && String(state.connect.id) === String(existing._id)) refreshConnect(state.connect, { rebuild: true });
            } catch (err) {
                ui.saving = false;
                const save = modal.querySelector('[data-w="save"]');
                setBusy(save, false);
                if (err.status === 409) {
                    ui.step = 1;
                    ui.errors = { tcpPort: err.message };
                } else if (err.status === 400) {
                    const msg = lower(err.message);
                    const fieldKey = /name/.test(msg) ? "machineName" : /port number|port must|analyzer's port/.test(msg) ? "tcpPort" : /ip address/.test(msg) ? "tcpHost" : /com port/.test(msg) ? "serialPort" : /folder/.test(msg) ? "watchDirectory" : "";
                    if (fieldKey) {
                        ui.step = stepOfField(fieldKey);
                        ui.errors = { [fieldKey]: err.message };
                    } else ui.serverError = err.message;
                } else {
                    ui.serverError = err.message;
                }
                render({ keepScroll: true });
                toast(err.message, "error", 7000);
            }
        }

        // ---- events
        modal.addEventListener("input", (e) => {
            const t = e.target;
            if (t.matches("[data-filter]")) {
                ui.filter = t.value;
                const cat = body.querySelector('[data-role="catalog"]');
                if (cat) cat.innerHTML = catalogHtml();
                return;
            }
            if (t.matches("[data-f]")) {
                const key = t.dataset.f;
                let value = t.value;
                if (["baudRate", "dataBits", "stopBits"].includes(key)) value = Number(value);
                draft[key] = value;
                if (key === "machineName") ui.autoName = "";
                if (ui.errors[key]) {
                    delete ui.errors[key];
                    t.classList.remove("is-invalid");
                    const errEl = body.querySelector(`[data-err="${key}"]`);
                    if (errEl) errEl.hidden = true;
                    renderSteps();
                }
                if (key === "tcpPort" && draft.tcpMode !== "client" && draft.connectionType === "tcpip") {
                    const info = body.querySelector('[data-role="conn-panel"] .mcx-alert b:last-of-type');
                    if (info) info.textContent = draft.tcpPort || "";
                }
                return;
            }
            if (t.matches("[data-m]")) {
                const tr = t.closest("tr");
                const i = Number(tr.dataset.row);
                if (draft.paramMappings[i]) draft.paramMappings[i][t.dataset.m] = t.value;
                t.classList.remove("is-invalid");
            }
        });
        modal.addEventListener("change", (e) => {
            const t = e.target;
            if (t.matches("select[data-f]")) {
                const key = t.dataset.f;
                draft[key] = ["baudRate", "dataBits", "stopBits"].includes(key) ? Number(t.value) : t.value;
                if (ui.errors[key]) {
                    delete ui.errors[key];
                    renderSteps();
                    t.classList.remove("is-invalid");
                    const errEl = body.querySelector(`[data-err="${key}"]`);
                    if (errEl) errEl.hidden = true;
                }
            }
            if (t.matches("[data-f=serialPort]")) {
                const v = t.value.trim();
                if (/^com\d+$/i.test(v)) {
                    draft.serialPort = v.toUpperCase();
                    t.value = draft.serialPort;
                }
            }
            if (t.matches("[data-m=testShortName]")) {
                const rows = body.querySelector('[data-role="map-rows"]');
                const i = Number(t.closest("tr").dataset.row);
                delete ui.mapChoices[i];
                if (rows && document.activeElement !== t) rows.innerHTML = mappingRowsHtml();
            }
        });
        modal.addEventListener("click", (e) => {
            const t = e.target;
            const w = t.closest("[data-w]");
            if (w) {
                if (w.dataset.w === "back") goto(ui.step - 1);
                else if (w.dataset.w === "next") tryAdvance(ui.step + 1);
                else if (w.dataset.w === "save") save();
                return;
            }
            const go = t.closest("[data-goto]");
            if (go) {
                tryAdvance(Number(go.dataset.goto));
                return;
            }
            const cat = t.closest("[data-cat]");
            if (cat) {
                applyCatalog(cat.dataset.cat);
                return;
            }
            const pick = t.closest("[data-pick]");
            if (pick) {
                const group = pick.dataset.pick;
                draft[group] = pick.dataset.value;
                if (group === "connectionType") {
                    ui.connTouched = true;
                    delete ui.errors.connectionType;
                    if (draft.connectionType === "tcpip" && !draft.tcpPort && draft.tcpMode !== "client") draft.tcpPort = String(freePort(isEdit ? existing._id : null));
                }
                if (group === "tcpMode") {
                    delete ui.errors.tcpPort;
                    delete ui.errors.tcpHost;
                    if (draft.tcpMode !== "client" && !draft.tcpPort) draft.tcpPort = String(freePort(isEdit ? existing._id : null));
                }
                render({ keepScroll: true });
                return;
            }
            const port = t.closest("[data-port]");
            if (port) {
                draft.tcpPort = port.dataset.port;
                delete ui.errors.tcpPort;
                render({ keepScroll: true });
                return;
            }
            const serial = t.closest("[data-serial]");
            if (serial) {
                const [baud, bits, parity, stop] = serial.dataset.serial.split(",");
                Object.assign(draft, { baudRate: Number(baud), dataBits: Number(bits), parity, stopBits: Number(stop) });
                render({ keepScroll: true });
                return;
            }
            if (t.closest("[data-addrow]")) {
                draft.paramMappings.push({ machineKey: "", testShortName: "", unit: "" });
                const rows = body.querySelector('[data-role="map-rows"]');
                if (rows) {
                    rows.innerHTML = mappingRowsHtml();
                    const last = rows.querySelector("tr:last-child [data-m=machineKey]");
                    if (last) last.focus();
                }
                return;
            }
            if (t.closest("[data-automap]")) {
                autoMap();
                return;
            }
            const rm = t.closest("[data-remove]");
            if (rm) {
                const i = Number(rm.dataset.remove);
                draft.paramMappings.splice(i, 1);
                const shifted = {};
                Object.entries(ui.mapChoices).forEach(([k, v]) => {
                    const n = Number(k);
                    if (n < i) shifted[n] = v;
                    else if (n > i) shifted[n - 1] = v;
                });
                ui.mapChoices = shifted;
                if (ui.errors.mappings && !validate(2).mappings) delete ui.errors.mappings;
                const rows = body.querySelector('[data-role="map-rows"]');
                if (rows) rows.innerHTML = mappingRowsHtml();
                const errEl = body.querySelector('[data-err="mappings"]');
                if (errEl) errEl.hidden = !ui.errors.mappings;
                return;
            }
            const chooseBtn = t.closest("[data-choose]");
            if (chooseBtn) {
                const i = Number(chooseBtn.dataset.choose);
                if (draft.paramMappings[i]) draft.paramMappings[i].testShortName = chooseBtn.dataset.name;
                delete ui.mapChoices[i];
                const rows = body.querySelector('[data-role="map-rows"]');
                if (rows) rows.innerHTML = mappingRowsHtml();
            }
        });
        modal.addEventListener("keydown", (e) => {
            if (e.key === "Enter" && e.target.matches("[data-filter]")) {
                e.preventDefault();
                const first = body.querySelector("[data-cat]");
                if (first) applyCatalog(first.dataset.cat);
                return;
            }
            if (e.key === "Enter" && e.target.matches("input.mcx-input") && !e.target.matches("[data-m]")) {
                e.preventDefault();
                if (ui.step < STEPS.length - 1) tryAdvance(ui.step + 1);
                else save();
            }
        });

        render();
        setTimeout(() => {
            if (!entry.overlay.isConnected) return;
            const first = isEdit ? body.querySelector("[data-f=machineName]") : body.querySelector("[data-filter]");
            if (first) first.focus({ preventScroll: true });
        }, 60);
    }

    /* ---------------------------------------------------------- connect view */

    function analyzerSettingsHtml(c) {
        const parity = PARITY_LABEL[c.parity] || "None";
        if (c.connectionType === "serial_rs232") {
            return `<p>Connect the RS-232 cable from the analyzer to the bridge computer (a USB-to-RS232 adapter is fine). In the analyzer's host / LIS settings use exactly:</p>
                <dl class="mcx-kv">
                    <dt>COM port (computer)</dt><dd>${esc(c.serialPort)}</dd>
                    <dt>Baud rate</dt><dd>${esc(c.baudRate)}</dd>
                    <dt>Data bits</dt><dd>${esc(c.dataBits)}</dd>
                    <dt>Parity</dt><dd>${esc(parity)}</dd>
                    <dt>Stop bits</dt><dd>${esc(c.stopBits)}</dd>
                    <dt>Flow control</dt><dd>None</dd>
                    <dt>Send results</dt><dd>Automatic / online ON</dd>
                </dl>
                <p class="mcx-hint">Not sure about the COM number? Double-click <b>List COM ports.bat</b> in the bridge folder. If the port opens but nothing arrives, use a null-modem (crossed) cable or adapter.</p>`;
        }
        if (c.connectionType === "file_watch") {
            return `<dl class="mcx-kv"><dt>Export folder</dt><dd>${esc(c.watchDirectory)}</dd><dt>Files</dt><dd>${esc(c.filePattern || "*.txt")}</dd></dl>
                <p>Set the analyzer (or its PC software) to save every result into this folder. The bridge computer must be able to open the folder.</p>`;
        }
        if (c.tcpMode === "client") {
            return `<dl class="mcx-kv"><dt>Analyzer IP</dt><dd>${esc(c.tcpHost)}</dd><dt>Analyzer port</dt><dd>${esc(c.tcpPort)}</dd></dl>
                <p>The analyzer must wait for the LIS on this port (server / listen mode). The bridge connects to it and reconnects by itself.</p>`;
        }
        return `<p>In the analyzer's <b>LIS / Host / Communication</b> settings:</p>
            <dl class="mcx-kv">
                <dt>LIS / Host IP</dt><dd>IP address of the bridge computer <span class="mcx-muted">(the bridge window and the checklist above show it)</span></dd>
                <dt>Port</dt><dd>${esc(c.tcpPort)}</dd>
                <dt>Protocol</dt><dd>${c.protocol === "auto" ? "ASTM or HL7 - both work" : esc(PROTOCOL_LABEL[c.protocol] || c.protocol)}</dd>
                <dt>Send results</dt><dd>Automatic / real-time ON</dd>
            </dl>`;
    }

    function checklistHtml(c) {
        const b = c.bridge || {};
        const online = bridgeOnline(c);
        const seen = b.lastSeenAt;
        const item = (tone, icon, title, text) => `<div class="mcx-check"><div class="mcx-check-icon mcx-tone-${tone}"><i class="fa-solid ${icon}"></i></div><div><div class="mcx-check-title">${title}</div><div class="mcx-check-text">${text}</div></div></div>`;
        const conn = connParts(c);
        const out = [item("ok", "fa-check", "Machine saved", `${esc(conn.kind)} · ${esc(conn.text)}`)];
        if (!c.isActive) out.push(item("muted", "fa-power-off", "Machine turned off", "Turn it on to accept results."));
        else if (online) out.push(item("ok", "fa-check", "Bridge running", `${esc(b.hostname || "lab computer")}${b.version ? ` · v${esc(b.version)}` : ""} · seen ${esc(ago(seen))}`));
        else if (oldKeySeen(c)) out.push(item("bad", "fa-key", "Bridge has an old key", `Refused ${esc(ago(c.keyRejectedAt))}. Download the setup again (step 1) and restart the bridge.`));
        else if (seen) out.push(item("bad", "fa-xmark", "Bridge offline", `Last seen ${esc(ago(seen))}${b.hostname ? ` on ${esc(b.hostname)}` : ""}. Start it again on the lab computer.`));
        else out.push(item("warn", "fa-hourglass-half", "Bridge not started", "Download it below and start it on the lab computer."));

        let link;
        if (!online) link = item("muted", "fa-link", "Analyzer link", "Shows after the bridge starts.");
        else if (!b.listening || (c.connectionType === "tcpip" && c.tcpMode === "client" && !b.machineConnected)) link = item("bad", "fa-xmark", "Analyzer link problem", esc(b.lastError || b.detail || "The bridge cannot open the connection."));
        else if (c.connectionType === "serial_rs232") link = item("ok", "fa-check", `${esc(c.serialPort)} open`, "Waiting for results from the analyzer.");
        else if (c.connectionType === "file_watch") link = item("ok", "fa-check", "Watching the folder", esc(b.detail || c.watchDirectory));
        else if (c.tcpMode === "client") link = item("ok", "fa-check", "Connected to the analyzer", `${esc(c.tcpHost)}:${esc(c.tcpPort)}`);
        else link = item("ok", "fa-check", b.machineConnected ? "Analyzer connected" : `Listening on port ${esc(c.tcpPort)}`, esc(b.detail ? `Bridge ${b.detail}` : "Waiting for the analyzer"));
        out.push(link);

        if (c.lastDataReceivedAt) out.push(item("ok", "fa-check", "Results received", `Last: ${esc(c.lastSampleId || "(no barcode)")} · ${esc(ago(c.lastDataReceivedAt))}${c.lastParameters ? ` · ${num(c.lastParameters)} values` : ""}`));
        else out.push(item("muted", "fa-vial", "Results received", "Run a sample on the analyzer."));
        return out.join("");
    }

    /** Plain steps for the errors the bridge reports, so nobody is left with only an error text. */
    function fixStepsFor(c, error) {
        const e = String(error || "");
        if (/key .*not accepted|invalid.*key|401/i.test(e)) {
            return ["The key in the bridge setup is old (a new key was made). Press <b>Download bridge setup</b> above, unzip it over the old folder and restart the bridge."];
        }
        if (c.connectionType === "serial_rs232") {
            const port = `<b>${esc(c.serialPort || "the COM port")}</b>`;
            if (/does not exist|not exist|cannot find|ENOENT|not a COM port|no such/i.test(e)) {
                return [
                    "Check that the RS-232 cable / USB-to-RS232 adapter is plugged into the bridge computer.",
                    "Double-click <b>List COM ports.bat</b> in the bridge folder (or Device Manager → Ports) to see the right COM number.",
                    `If it is not ${port}: press <b>Edit</b>, change the COM port, save, then download the bridge setup again and restart the bridge.`,
                ];
            }
            if (/denied|in use|busy|EBUSY|EACCES|permission/i.test(e)) {
                return [
                    `${port} is open in another program: close the old LIS / the analyzer's PC software, or a second bridge window.`,
                    "If nothing else is open, restart the computer. The bridge tries again by itself every 5 seconds.",
                ];
            }
            return [`Check the cable, and that the settings of ${port} (baud, data bits, parity, stop bits) are the same as on the analyzer.`, "The bridge tries again by itself every 5 seconds."];
        }
        if (c.connectionType === "tcpip" && c.tcpMode === "client") {
            return [
                "Check that the analyzer is switched on and its LAN cable is connected.",
                `Check the analyzer IP <b>${esc(c.tcpHost || "")}</b> and port <b>${esc(c.tcpPort || "")}</b> in its LIS / Host settings (the analyzer must wait for the LIS to connect).`,
                `From the bridge computer, try <code>ping ${esc(c.tcpHost || "")}</code>. The bridge reconnects by itself.`,
            ];
        }
        if (c.connectionType === "tcpip") {
            if (/already used|EADDRINUSE/i.test(e)) {
                return [
                    `Another program on the bridge computer uses port <b>${esc(c.tcpPort || "")}</b> (often an old LIS, or a second bridge window). Close it.`,
                    "Or press <b>Edit</b>, pick a free port, set the same port on the analyzer, then download the bridge setup again.",
                ];
            }
            return ["Restart the bridge. If it keeps happening, allow Node.js in Windows Firewall for Private networks."];
        }
        if (c.connectionType === "file_watch") {
            return [
                `Check that the folder <b>${esc(c.watchDirectory || "")}</b> exists on the bridge computer, or that the network share can be opened.`,
                "Open the folder once in File Explorer on the bridge computer. The bridge picks it up by itself.",
            ];
        }
        return [];
    }

    function problemsHtml(c) {
        const b = c.bridge || {};
        const parts = [];
        if (oldKeySeen(c)) {
            parts.push(`<div class="mcx-alert is-bad"><i class="fa-solid fa-key"></i><div>
                <b>A bridge with an old key tried to send</b> (${esc(ago(c.keyRejectedAt))}) and was refused. Its results are kept safely on that computer.
                <ol class="mcx-fix-steps"><li>Press <b>Download bridge setup</b> below.</li><li>Unzip it <b>over the old bridge folder</b> (replace the files) and start the bridge again.</li><li>The waiting results are then sent by themselves.</li></ol>
            </div></div>`);
        }
        if (bridgeOnline(c) && b.lastError && !b.listening) {
            const steps = fixStepsFor(c, b.lastError);
            const what = c.connectionType === "serial_rs232" ? "COM port problem" : c.connectionType === "file_watch" ? "Folder problem" : "Analyzer link problem";
            parts.push(`<div class="mcx-alert is-bad"><i class="fa-solid fa-plug-circle-xmark"></i><div>
                <b>${what}:</b> ${esc(b.lastError)}
                ${steps.length ? `<div class="mcx-small mcx-mt"><b>How to fix</b></div><ol class="mcx-fix-steps">${steps.map((s) => `<li>${s}</li>`).join("")}</ol>` : ""}
            </div></div>`);
        }
        const unreadAt = c.lastUnreadable && c.lastUnreadable.at ? new Date(c.lastUnreadable.at).getTime() : 0;
        const lastData = c.lastDataReceivedAt ? new Date(c.lastDataReceivedAt).getTime() : 0;
        if (unreadAt && now() - unreadAt < 7 * 24 * 3600 * 1000) {
            parts.push(`<div class="mcx-alert ${unreadAt > lastData ? "is-bad" : "is-warn"}"><i class="fa-solid fa-file-circle-exclamation"></i><div>
                <b>A message could not be read</b> (${esc(ago(unreadAt))}): ${esc(c.lastUnreadable.reason || "")}
                <details class="mcx-collapse"><summary><i class="fa-solid fa-eye"></i> Show the message</summary><div class="mcx-collapse-body"><pre class="mcx-code">${esc(c.lastUnreadable.preview || "")}</pre>
                <button type="button" class="mcx-btn mcx-btn-soft mcx-btn-sm mcx-mt" data-c="test-unreadable"><i class="fa-solid fa-vial-circle-check"></i> Open it in the test tool</button></div></details>
                <div class="mcx-small mcx-mt">Usually the analyzer sent a status / QC message without results. If patient results stay missing, set <b>Data format</b> to the analyzer's protocol in Edit, or send this message to LabFlow support.</div>
            </div></div>`);
        }
        if (bridgeOnline(c) && b.lastError && b.listening) {
            const steps = /key .*not accepted|invalid.*key|401/i.test(b.lastError) ? fixStepsFor(c, b.lastError) : [];
            parts.push(`<div class="mcx-alert is-warn"><i class="fa-solid fa-triangle-exclamation"></i><div><b>Bridge reports:</b> ${esc(b.lastError)}${steps.length ? `<ol class="mcx-fix-steps">${steps.map((s) => `<li>${s}</li>`).join("")}</ol>` : ""}</div></div>`);
        }
        if (bridgeOnline(c) && Number(b.queued) > 0) parts.push(`<div class="mcx-alert is-info"><i class="fa-solid fa-cloud-arrow-up"></i><div><b>${num(b.queued)}</b> message(s) are saved on the lab computer and waiting to upload. They are sent automatically.</div></div>`);
        if (bridgeOnline(c) && Number(b.failed) > 0) parts.push(`<div class="mcx-alert is-warn"><i class="fa-solid fa-box-archive"></i><div><b>${num(b.failed)}</b> message(s) LabFlow could not read are kept on the lab computer in <code>labflow-bridge-data\\failed</code>.</div></div>`);
        return parts.join("");
    }

    function recentHtml(view) {
        const c = view.details;
        const recent = view.recent || [];
        if (!recent.length) {
            return `<div class="mcx-table-wrap"><div class="mcx-table-empty"><i class="fa-solid fa-hourglass-half"></i> No results yet. They appear here within seconds after the analyzer sends them.</div></div>`;
        }
        const targets = new Set((c.paramMappings || []).map((m) => lower(m.testShortName)));
        const rows = recent.map((doc, i) => {
            const d = doc.lisData || {};
            const keys = Object.keys(d).filter((k) => !k.startsWith("_") && k !== "sample_id" && !targets.has(lower(k)));
            const units = d._units || {};
            const flags = d._flags || {};
            const open = view.expanded.has(String(doc._id));
            const source = d._source === "test" ? "Test tool" : d._source === "bridge" ? "Bridge" : d._source ? String(d._source) : "API";
            return `<tr class="mcx-results-row" data-toggle-row="${esc(doc._id)}">
                    <td>${esc(fmtTime(doc.createdAt))}</td>
                    <td class="mcx-strong">${d.sample_id ? esc(d.sample_id) : '<span class="mcx-fill-maybe">(no barcode)</span>'}</td>
                    <td class="mcx-num">${num(d._parameters || keys.length)}</td>
                    <td>${esc(source)}${d._protocol ? ` · ${esc(PARSED_FORMAT[d._protocol] || d._protocol)}` : ""}</td>
                    <td><i class="fa-solid fa-chevron-${open ? "up" : "down"} mcx-muted"></i></td>
                </tr>
                ${open ? `<tr><td colspan="5">
                    <div class="mcx-values">${keys.map((k) => `<span class="mcx-value${flags[k] ? " is-flag" : ""}"><b>${esc(k)}</b>${esc(d[k])}${units[k] ? ` ${esc(units[k])}` : ""}${flags[k] ? ` (${esc(flags[k])})` : ""}</span>`).join("")}</div>
                    <button type="button" class="mcx-btn mcx-btn-soft mcx-btn-xs mcx-mt" data-c="fill-check" data-idx="${i}"><i class="fa-solid fa-list-check"></i> Check what fills Lab Report</button>
                </td></tr>` : ""}`;
        }).join("");
        return `<div class="mcx-table-wrap"><table class="mcx-table">
            <thead><tr><th>Received</th><th>Barcode</th><th>Values</th><th>From</th><th></th></tr></thead>
            <tbody>${rows}</tbody></table></div>`;
    }

    function advancedHtml(view) {
        const d = view.details;
        const url = d.ingestUrl || "";
        const key = d.ingestKey || "";
        return `
            <p class="mcx-small mcx-muted">The bridge already does this for you. Use these only if your analyzer software or middleware can send results over HTTP by itself.</p>
            <div class="mcx-field"><label class="mcx-label">Result URL (HTTP POST)</label>
                <div class="mcx-copy"><input class="mcx-input" readonly value="${esc(url)}" aria-label="Result URL" /><button type="button" class="mcx-btn mcx-btn-ghost" data-c="copy" data-value="${esc(url)}"><i class="fa-regular fa-copy"></i> Copy</button></div>
            </div>
            ${key ? `<div class="mcx-field mcx-mt"><label class="mcx-label">Key (header <code>x-labflow-key</code>)</label>
                <div class="mcx-copy"><input class="mcx-input" type="password" readonly value="${esc(key)}" data-role="key" aria-label="Connector key" />
                <button type="button" class="mcx-btn mcx-btn-ghost" data-c="show-key" title="Show / hide"><i class="fa-regular fa-eye"></i></button>
                <button type="button" class="mcx-btn mcx-btn-ghost" data-c="copy" data-value="${esc(key)}"><i class="fa-regular fa-copy"></i> Copy</button></div>
                <div class="mcx-hint">Keep it private - anyone with the URL and key can send results for this machine.</div></div>`
                : `<div class="mcx-alert is-warn"><i class="fa-solid fa-unlock"></i><div><b>This machine has no key yet</b> (older setup), so anyone who knows the URL could send results. Press <b>Secure this connection</b>, then download the bridge setup again and replace the old one.</div></div>`}
            <div class="mcx-small mcx-mt">Send the analyzer's raw text (ASTM, HL7, CSV ...) or JSON like <code>{"sample_id":"12345","WBC":"7.4"}</code>.</div>
            <pre class="mcx-code">curl -X POST "${esc(url)}" \\
  -H "x-labflow-key: &lt;key&gt;" \\
  -H "Content-Type: text/plain" \\
  --data-binary @result.txt</pre>
            <div class="mcx-row mcx-mt"><button type="button" class="mcx-btn ${key ? "mcx-btn-danger-ghost" : "mcx-btn-primary"} mcx-btn-sm" data-c="regen"><i class="fa-solid fa-key"></i> ${key ? "Create a new key" : "Secure this connection"}</button></div>`;
    }

    function connectSkeleton(view) {
        const c = view.details;
        const where = c.connectionType === "serial_rs232" ? "that has the RS-232 cable from the analyzer" : c.connectionType === "file_watch" ? "that can open the results folder" : "on the same network as the analyzer";
        return `
            ${view.fresh ? '<div class="mcx-alert is-ok"><i class="fa-solid fa-circle-check"></i><div><b>Machine saved.</b> Follow the 3 steps below - this screen updates by itself as each part connects.</div></div>' : ""}
            <div data-role="error"></div>
            <div class="mcx-checklist" data-role="checklist"></div>
            <div data-role="problems"></div>
            <div class="mcx-sub-title"><i class="fa-solid fa-list-ol"></i> Set up in 3 steps</div>
            <div class="mcx-step-cards">
                <div class="mcx-step-card"><div class="mcx-flow-num">1</div><div>
                    <h4>Start the LabFlow Bridge on the lab computer</h4>
                    <p>Use the computer ${where}.</p>
                    <div class="mcx-row">
                        <button type="button" class="mcx-btn mcx-btn-primary" data-c="download"><i class="fa-solid fa-download"></i> Download bridge setup (.zip)</button>
                        <a class="mcx-btn mcx-btn-ghost mcx-btn-sm" href="https://nodejs.org/en/download" target="_blank" rel="noopener noreferrer"><i class="fa-brands fa-node-js"></i> Node.js download</a>
                    </div>
                    <ol class="mcx-mt">
                        <li>Unzip the file (right-click → <b>Extract All</b>).</li>
                        <li>Double-click <b>Start LabFlow Bridge.bat</b>. Keep its black window open - minimising is fine.</li>
                        <li>First time only: if Node.js is missing, its download page opens. Install the <b>LTS</b> version, then double-click again.</li>
                        <li>Optional: <b>Install auto-start.bat</b> starts the bridge whenever Windows starts. (Linux / Mac: <code>sh start-bridge.sh</code>)</li>
                    </ol>
                </div></div>
                <div class="mcx-step-card"><div class="mcx-flow-num">2</div><div>
                    <h4>Set the analyzer</h4>
                    <div data-role="analyzer">${analyzerSettingsHtml(c)}</div>
                </div></div>
                <div class="mcx-step-card"><div class="mcx-flow-num">3</div><div>
                    <h4>Run a sample</h4>
                    <p>Run a sample, or re-send a stored result from the analyzer's memory. It appears under <b>Latest results</b> within seconds. Then open the booking in Lab Report and press <b>Get LIS</b>.</p>
                    <button type="button" class="mcx-btn mcx-btn-soft mcx-btn-sm" data-c="test"><i class="fa-solid fa-vial-circle-check"></i> No analyzer nearby? Try the test tool</button>
                </div></div>
            </div>
            <div class="mcx-sub-title"><i class="fa-solid fa-vials"></i> Latest results <span class="mcx-muted mcx-small" data-role="recent-note"></span></div>
            <div data-role="recent"></div>
            <details class="mcx-collapse" data-role="advanced-wrap"><summary><i class="fa-solid fa-code"></i> Direct connection (middleware / developers)</summary><div class="mcx-collapse-body" data-role="advanced"></div></details>`;
    }

    function openConnect(id, opts = {}) {
        if (state.connect) closeModal(state.connect.entry);
        const c = findConnector(id);
        const view = { id: String(id), entry: null, details: null, recent: [], recentSig: "", busy: false, built: false, fresh: Boolean(opts.fresh), expanded: new Set(), error: "", keySig: "" };
        view.entry = openModal({
            title: esc(c ? c.machineName : "Machine"),
            icon: "fa-satellite-dish",
            size: "lg",
            body: '<div class="mcx-loading"><i class="fa-solid fa-spinner fa-spin"></i> Loading...</div>',
            foot: `<button type="button" class="mcx-btn mcx-btn-ghost" data-c="test"><i class="fa-solid fa-vial-circle-check"></i> Test data</button>
                   <button type="button" class="mcx-btn mcx-btn-ghost" data-c="edit"><i class="fa-solid fa-pen"></i> Edit</button>
                   <span class="mcx-spacer"></span>
                   <button type="button" class="mcx-btn mcx-btn-primary" data-close>Done</button>`,
            onClose: () => {
                if (state.connect === view) state.connect = null;
            },
            autofocus: false,
        });
        state.connect = view;
        view.entry.modal.addEventListener("click", (e) => onConnectClick(view, e));
        refreshConnect(view, { recent: true });
    }

    async function refreshConnect(view, { recent = false, rebuild = false } = {}) {
        if (view.busy || state.connect !== view) return;
        view.busy = true;
        try {
            const res = await api(`${API}/${view.id}/test-connection`, { method: "POST" });
            view.details = res.data;
            const sig = `${res.data.lastDataReceivedCount}|${res.data.lastDataReceivedAt}`;
            if (recent || sig !== view.recentSig) {
                const r = await api(`${API}/${view.id}/recent-data?limit=10`);
                view.recent = Array.isArray(r.data) ? r.data : [];
                view.recentSig = sig;
            }
            view.error = "";
            const listItem = findConnector(view.id);
            if (listItem) {
                ["bridge", "isActive", "lastDataReceivedAt", "lastDataReceivedCount", "lastSampleId", "lastParameters", "lastUnreadable", "connectionStatus"].forEach((k) => { listItem[k] = res.data[k]; });
            }
        } catch (e) {
            view.error = e.message;
            if (e.status === 404) {
                view.busy = false;
                closeModal(view.entry);
                toast("This machine was deleted.", "warning");
                loadList({ silent: true });
                return;
            }
        } finally {
            view.busy = false;
        }
        if (state.connect !== view) return;
        renderConnect(view, rebuild);
    }

    function renderConnect(view, rebuild = false) {
        const body = view.entry.body;
        if (!view.details) {
            body.innerHTML = `<div class="mcx-alert is-bad"><i class="fa-solid fa-circle-exclamation"></i><div>${esc(view.error || "Could not load this machine.")} <button type="button" class="mcx-btn mcx-btn-ghost mcx-btn-xs" data-c="retry">Try again</button></div></div>`;
            return;
        }
        const d = view.details;
        if (!view.built || rebuild) {
            body.innerHTML = connectSkeleton(view);
            view.built = true;
            view.keySig = "";
        }
        const title = view.entry.modal.querySelector('[data-role="title"]');
        if (title) title.textContent = d.machineName;
        const st = statusOf(d);
        const set = (role, html) => {
            const el = body.querySelector(`[data-role="${role}"]`);
            if (el) el.innerHTML = html;
        };
        set("error", view.error ? `<div class="mcx-alert is-warn"><i class="fa-solid fa-wifi"></i><div>Could not refresh: ${esc(view.error)}. Retrying automatically.</div></div>` : "");
        set("checklist", checklistHtml(d));
        set("problems", `${!d.isActive ? '<div class="mcx-alert is-warn"><i class="fa-solid fa-power-off"></i><div><b>This machine is turned off.</b> The bridge keeps new results until you turn it on (switch on the machine card).</div></div>' : ""}${problemsHtml(d)}`);
        set("recent", recentHtml(view));
        set("recent-note", `· ${num(d.lastDataReceivedCount)} total · status: ${esc(st.label)}`);
        const keySig = `${d.ingestKey || ""}|${d.ingestUrl}`;
        if (keySig !== view.keySig) {
            set("advanced", advancedHtml(view));
            view.keySig = keySig;
        }
    }

    async function onConnectClick(view, e) {
        const btn = e.target.closest("[data-c]");
        if (!btn) {
            const row = e.target.closest("[data-toggle-row]");
            if (row) {
                const rid = row.dataset.toggleRow;
                if (view.expanded.has(rid)) view.expanded.delete(rid);
                else view.expanded.add(rid);
                const holder = view.entry.body.querySelector('[data-role="recent"]');
                if (holder) holder.innerHTML = recentHtml(view);
            }
            return;
        }
        const act = btn.dataset.c;
        if (act === "retry") refreshConnect(view, { recent: true });
        else if (act === "download") downloadPackage(view.id, btn);
        else if (act === "copy") {
            const ok = await copyText(btn.dataset.value || "");
            toast(ok ? "Copied" : "Could not copy - select the text and press Ctrl+C", ok ? "success" : "warning", 2500);
        } else if (act === "show-key") {
            const input = view.entry.body.querySelector('[data-role="key"]');
            if (input) input.type = input.type === "password" ? "text" : "password";
        } else if (act === "regen") {
            const has = Boolean(view.details && view.details.ingestKey);
            const ok = await confirmDialog({
                title: has ? "Create a new key?" : "Secure this connection?",
                message: `<p>${has ? "The bridge that is running now will be refused" : "Bridges set up before this will be refused"} until you <b>download the bridge setup again</b> and replace the old folder on the lab computer.</p><p>No results are lost: the bridge keeps them and sends them after the update.</p>`,
                confirmText: has ? "Create new key" : "Secure now",
                danger: has,
            });
            if (!ok) return;
            setBusy(btn, true, "Working...");
            try {
                const res = await api(`${API}/${view.id}/regenerate-key`, { method: "POST" });
                toast(res.message || "New key created", "success", 8000);
                const listItem = findConnector(view.id);
                if (listItem) listItem.secured = true;
                await refreshConnect(view);
            } catch (err) {
                setBusy(btn, false);
                toast(err.message, "error", 7000);
            }
        } else if (act === "test") {
            openTest(view.id);
        } else if (act === "test-unreadable") {
            const prev = view.details && view.details.lastUnreadable ? view.details.lastUnreadable.preview : "";
            openTest(view.id, { raw: prev || "" });
        } else if (act === "edit") {
            const c = findConnector(view.id) || view.details;
            if (c) openWizard(c);
        } else if (act === "fill-check") {
            const doc = view.recent[Number(btn.dataset.idx)];
            if (doc) openFillCheck(view.id, doc);
        }
    }

    /* ------------------------------------------------------------- fill check */

    function openFillCheck(connectorId, doc) {
        const d = doc.lisData || {};
        const connector = findConnector(connectorId);
        if (!connector) return;
        const targets = new Set((connector.paramMappings || []).map((m) => lower(m.testShortName)));
        const keys = Object.keys(d).filter((k) => !k.startsWith("_") && k !== "sample_id" && !targets.has(lower(k)));
        const sample = { sample_id: d.sample_id, keys, values: d, units: d._units || {}, flags: d._flags || {} };
        const dlId = `${nextUid()}-names`;
        const entry = openModal({
            title: `Lab Report check · ${esc(d.sample_id || "(no barcode)")}`,
            icon: "fa-list-check",
            size: "lg",
            body: '<div class="mcx-loading"><i class="fa-solid fa-spinner fa-spin"></i> Loading your tests...</div>',
            foot: '<span class="mcx-foot-note">Mappings apply to new results from this machine.</span><span class="mcx-spacer"></span><button type="button" class="mcx-btn mcx-btn-primary" data-close>Done</button>',
        });
        const render = () => {
            const c = findConnector(connectorId) || connector;
            entry.body.innerHTML = `${!Array.isArray(state.labNames) ? `<div class="mcx-alert is-warn"><i class="fa-solid fa-triangle-exclamation"></i><div>Could not load your tests (${esc(state.labNamesError || "unknown error")}). You can still add mappings by typing the name.</div></div>` : ""}
                <p class="mcx-small mcx-muted">Lab Report fills a value when the machine code matches one of your test / parameter names. For codes marked <b>Not matched</b> or <b>please confirm</b>, click <b>Map</b> and choose your name.</p>
                ${!d.sample_id ? '<div class="mcx-alert is-bad"><i class="fa-solid fa-barcode"></i><div><b>This result has no barcode</b>, so Get LIS cannot find it. Scan the tube barcode on the analyzer, or change <b>Barcode position</b> in Edit.</div></div>' : ""}
                <div data-role="table">${sampleTableHtml(c, sample)}</div>${datalistHtml(dlId)}`;
        };
        wireMapEditor(entry.body, () => findConnector(connectorId), dlId, render);
        loadLabNames().then(() => { if (entry.overlay.isConnected) render(); });
    }

    /* -------------------------------------------------------------- test tool */

    function stamp() {
        const d = new Date();
        const p = (n) => String(n).padStart(2, "0");
        return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    }

    function makeExample(format, panelKey, barcode) {
        const rows = (PANELS[panelKey] || PANELS.cbc5).rows;
        const b = String(barcode || "TEST1001").replace(/[|^\\&~\r\n,]/g, "");
        const ts = stamp();
        const hl7Unit = (u) => u.replace(/\^/g, "*");
        if (format === "astm") {
            const lines = [`H|\\^&|||LabFlow Simulator^1.0|||||||P|1394-97|${ts}`, "P|1", `O|1|${b}||^^^ALL|R|${ts}|||||N||||||||||||||F`];
            rows.forEach(([code, val, unit], i) => lines.push(`R|${i + 1}|^^^${code}|${val}|${hl7Unit(unit)}||N||F||||${ts}`));
            lines.push("L|1|N");
            return lines.join("\n");
        }
        if (format === "hl7") {
            const lines = [`MSH|^~\\&|Analyzer|Lab|LabFlowLIS|Lab|${ts}||ORU^R01|MSG${ts.slice(-8)}|P|2.3.1`, `PID|1||PAT-${b}`, `OBR|1|${b}|${b}|^^^ALL|||${ts}`];
            rows.forEach(([code, val, unit], i) => lines.push(`OBX|${i + 1}|${/^-?\d+(\.\d+)?$/.test(val) ? "NM" : "ST"}|${code}^${code}||${val}|${hl7Unit(unit)}||N|||F`));
            return lines.join("\n");
        }
        if (format === "csv") return [["Sample ID", ...rows.map((r) => r[0])].join(","), [b, ...rows.map((r) => r[1])].join(",")].join("\n");
        if (format === "json") {
            const obj = { sample_id: b };
            rows.forEach(([code, val]) => { obj[code] = val; });
            return JSON.stringify(obj, null, 2);
        }
        const lines = [`Sample ID: ${b}`, ""];
        rows.forEach(([code, val, unit]) => lines.push(`${code.padEnd(8)}: ${val}${unit ? ` ${unit}` : ""}`));
        return lines.join("\n");
    }

    function openTest(id, { raw = "" } = {}) {
        const c = findConnector(id);
        if (!c) {
            toast("This machine no longer exists. Refresh the page.", "error");
            return;
        }
        const uid = nextUid();
        const dlId = `${uid}-names`;
        const ui = {
            barcode: `TEST${String(Math.floor(1000 + Math.random() * 9000))}`,
            panel: PANEL_FOR_TYPE[c.machineType] || "cbc5",
            format: FORMAT_FOR_PROTOCOL[c.protocol] || "astm",
            result: null,
            checkedRaw: null,
            busy: false,
        };
        const entry = openModal({
            title: `Test data · ${esc(c.machineName)}`,
            icon: "fa-vial-circle-check",
            size: "lg",
            body: `
                <div class="mcx-alert is-info"><i class="fa-solid fa-circle-info"></i><div>Paste what the analyzer sends (or a result file), or insert an example. <b>Check</b> shows exactly what LabFlow saves and which values fill Lab Report. Nothing is saved until you press <b>Save as result</b>.</div></div>
                <div class="mcx-form-grid is-4">
                    <div class="mcx-field"><label class="mcx-label" for="${uid}-bc">Barcode for the example</label><input class="mcx-input" id="${uid}-bc" data-t="barcode" value="${esc(ui.barcode)}" maxlength="40" /></div>
                    <div class="mcx-field"><label class="mcx-label" for="${uid}-panel">Tests</label><select class="mcx-select" id="${uid}-panel" data-t="panel">${Object.entries(PANELS).map(([k, p]) => `<option value="${k}" ${k === ui.panel ? "selected" : ""}>${esc(p.label)}</option>`).join("")}</select></div>
                    <div class="mcx-field"><label class="mcx-label" for="${uid}-fmt">Format</label><select class="mcx-select" id="${uid}-fmt" data-t="format">${[["astm", "ASTM"], ["hl7", "HL7"], ["csv", "CSV"], ["json", "JSON"], ["text", "Printer text"]].map(([k, l]) => `<option value="${k}" ${k === ui.format ? "selected" : ""}>${l}</option>`).join("")}</select></div>
                    <div class="mcx-field"><span class="mcx-label">&nbsp;</span><button type="button" class="mcx-btn mcx-btn-ghost" data-t-act="example"><i class="fa-solid fa-file-import"></i> Insert example</button></div>
                </div>
                <div class="mcx-field mcx-mt">
                    <label class="mcx-label" for="${uid}-raw">Machine data</label>
                    <textarea class="mcx-textarea mcx-mono" id="${uid}-raw" data-t="raw" rows="10" spellcheck="false" placeholder="Paste the analyzer's message or a result file here">${esc(raw)}</textarea>
                    <div class="mcx-hint">Control codes written as &lt;STX&gt;, &lt;CR&gt;, &lt;ETX&gt; or &lt;0D&gt; are understood.</div>
                </div>
                <div data-role="result"></div>${datalistHtml(dlId)}`,
            foot: `<span class="mcx-foot-note">Saved results fill Lab Report like real ones.</span>
                   <span class="mcx-spacer"></span>
                   <button type="button" class="mcx-btn mcx-btn-ghost" data-close>Close</button>
                   <button type="button" class="mcx-btn mcx-btn-soft" data-t-act="check"><i class="fa-solid fa-magnifying-glass"></i> Check</button>
                   <button type="button" class="mcx-btn mcx-btn-primary" data-t-act="save" disabled title="Press Check first"><i class="fa-solid fa-floppy-disk"></i> Save as result</button>`,
        });
        const modal = entry.modal;
        const rawEl = modal.querySelector('[data-t="raw"]');
        const resultEl = modal.querySelector('[data-role="result"]');
        const saveBtn = modal.querySelector('[data-t-act="save"]');

        const updateSaveState = () => {
            const usable = ui.result && ui.result.success && rawEl.value === ui.checkedRaw;
            saveBtn.disabled = !usable || ui.busy;
            saveBtn.title = usable ? "" : "Press Check first";
        };

        function renderResult() {
            const r = ui.result;
            if (!r) {
                resultEl.innerHTML = "";
                return;
            }
            const built = r.data || {};
            const samples = Array.isArray(built.samples) ? built.samples.filter((s) => s.parameters > 0) : [];
            const warnings = Array.isArray(built.warnings) ? built.warnings : [];
            const conn = findConnector(id) || c;
            resultEl.innerHTML = `
                <div class="mcx-alert ${r.success ? "is-ok" : "is-bad"} mcx-mt"><i class="fa-solid ${r.success ? "fa-circle-check" : "fa-circle-xmark"}"></i><div><b>${esc(r.message || (r.success ? "Read OK" : "Nothing could be read"))}</b>${built.protocol ? ` · Format found: ${esc(PARSED_FORMAT[built.protocol] || built.protocol)}` : ""}</div></div>
                ${warnings.map((w) => `<div class="mcx-alert is-warn"><i class="fa-solid fa-triangle-exclamation"></i><div>${esc(w)}</div></div>`).join("")}
                ${!r.success ? '<div class="mcx-small mcx-muted">Check that you pasted the whole message (from the first H / MSH line to the end). If the analyzer really sends this, choose its <b>Data format</b> in Edit or contact LabFlow support with this text.</div>' : ""}
                ${samples.map((s) => `<div class="mcx-sample">
                    <div class="mcx-sample-head"><i class="fa-solid fa-barcode"></i> ${s.sample_id ? `<b>${esc(s.sample_id)}</b>` : '<b class="mcx-fill-maybe">No barcode found</b>'} <span class="mcx-tag">${num(s.parameters)} values</span>
                        ${!s.sample_id ? '<span class="mcx-small mcx-muted">Get LIS cannot find results without a barcode. Try another Barcode position in Edit.</span>' : ""}</div>
                    ${sampleTableHtml(conn, s)}
                </div>`).join("")}`;
        }

        async function check({ quiet = false } = {}) {
            const text = rawEl.value;
            if (!text.trim()) {
                toast("Paste machine data or press Insert example first.", "warning");
                rawEl.focus();
                return null;
            }
            const btn = modal.querySelector('[data-t-act="check"]');
            ui.busy = true;
            updateSaveState();
            setBusy(btn, true, "Checking...");
            try {
                const [res] = await Promise.all([
                    api(`${API}/${id}/test`, { method: "POST", body: { rawData: decodeControlNotation(text) }, allowFail: true }),
                    loadLabNames(),
                ]);
                ui.result = res;
                ui.checkedRaw = text;
                renderResult();
                if (!quiet) resultEl.scrollIntoView({ block: "start", behavior: "smooth" });
                return res;
            } catch (err) {
                ui.result = null;
                resultEl.innerHTML = `<div class="mcx-alert is-bad mcx-mt"><i class="fa-solid fa-circle-exclamation"></i><div>${esc(err.message)}</div></div>`;
                return null;
            } finally {
                ui.busy = false;
                setBusy(btn, false);
                updateSaveState();
            }
        }

        async function saveResult() {
            if (!ui.result || !ui.result.success || rawEl.value !== ui.checkedRaw) {
                toast("Press Check first.", "warning");
                return;
            }
            const samples = ((ui.result.data || {}).samples || []).filter((s) => s.parameters > 0);
            const barcodes = samples.map((s) => s.sample_id || "(no barcode)");
            const ok = await confirmDialog({
                title: "Save as a real result?",
                message: `<p>Barcode${barcodes.length > 1 ? "s" : ""}: <b>${barcodes.map(esc).join(", ")}</b></p>
                          <p>These values will fill Lab Report when someone presses <b>Get LIS</b> for this barcode. <b>Never use a real patient's barcode for test data.</b></p>`,
                confirmText: "Save result",
            });
            if (!ok) return;
            ui.busy = true;
            setBusy(saveBtn, true, "Saving...");
            try {
                const res = await api(`${API}/${id}/test`, { method: "POST", body: { rawData: decodeControlNotation(ui.checkedRaw), save: true } });
                toast(res.message || "Saved", "success", 9000);
                ui.result = null;
                ui.checkedRaw = null;
                renderResult();
                loadList({ silent: true });
                if (state.connect && state.connect.id === String(id)) refreshConnect(state.connect, { recent: true });
            } catch (err) {
                toast(err.message, "error", 7000);
            } finally {
                ui.busy = false;
                setBusy(saveBtn, false);
                updateSaveState();
            }
        }

        modal.addEventListener("click", (e) => {
            const act = e.target.closest("[data-t-act]");
            if (!act) return;
            if (act.dataset.tAct === "example") {
                ui.barcode = modal.querySelector('[data-t="barcode"]').value.trim() || ui.barcode;
                ui.panel = modal.querySelector('[data-t="panel"]').value;
                ui.format = modal.querySelector('[data-t="format"]').value;
                rawEl.value = makeExample(ui.format, ui.panel, ui.barcode);
                ui.result = null;
                renderResult();
                updateSaveState();
                check({ quiet: true });
            } else if (act.dataset.tAct === "check") check();
            else if (act.dataset.tAct === "save") saveResult();
        });
        rawEl.addEventListener("input", updateSaveState);
        wireMapEditor(resultEl, () => findConnector(id), dlId, renderResult);
        loadLabNames().then(() => {
            const holder = modal.querySelector(`#${dlId}`);
            if (holder && state.labNames) holder.outerHTML = datalistHtml(dlId);
        });
        setTimeout(() => {
            if (!entry.overlay.isConnected) return;
            if (raw) check({ quiet: true });
            else modal.querySelector('[data-t-act="example"]').focus({ preventScroll: true });
        }, 60);
    }

    /* ----------------------------------------------------------------- wiring */

    root.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-act]");
        if (!btn || !root.contains(btn) || btn.matches("input")) return;
        const id = btn.dataset.id;
        switch (btn.dataset.act) {
            case "add": openWizard(null); break;
            case "refresh":
                setBusy(btn, true, "Refreshing");
                loadList().finally(() => setBusy(btn, false));
                break;
            case "download-all": downloadPackage("all", btn); break;
            case "status": openConnect(id); break;
            case "test": openTest(id); break;
            case "edit": {
                const c = findConnector(id);
                if (c) openWizard(c);
                break;
            }
            case "delete": deleteMachine(id); break;
            case "retry": loadList(); break;
            default: break;
        }
    });

    root.addEventListener("change", (e) => {
        const t = e.target;
        if (t.matches('input[data-act="toggle"]')) toggleMachine(t.dataset.id, t.checked, t);
    });

    // Registered while the page boots, so the admin shell removes them on navigation.
    document.addEventListener("keydown", (e) => {
        if (e.key !== "Escape" || !state.modals.length) return;
        e.preventDefault();
        requestClose(state.modals[state.modals.length - 1]);
    });
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden && !state.destroyed && Date.now() - state.lastListAt > 10000) {
            loadList({ silent: true });
            if (state.connect) refreshConnect(state.connect);
        }
    });

    let ticks = 0;
    state.pollTimer = setInterval(() => {
        if (state.destroyed || document.hidden) return;
        ticks += 1;
        if (state.connect) refreshConnect(state.connect);
        if (ticks % 3 === 0) loadList({ silent: true });
    }, 5000);

    window.cleanupCurrentPage = function () {
        state.destroyed = true;
        clearInterval(state.pollTimer);
        state.modals.slice().forEach((m) => m.overlay.remove());
        state.modals = [];
        state.connect = null;
        if (state.layer) state.layer.remove();
        state.layer = null;
        unlockScroll();
    };

    const firstLoad = loadList();
    window.subpageReady = Promise.race([firstLoad, new Promise((resolve) => setTimeout(resolve, 8000))]).catch(() => {});
})();
