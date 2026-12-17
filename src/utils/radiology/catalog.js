/* ==========================================================================
   Radiology starter catalogue
   --------------------------------------------------------------------------
   Studies (bookable tests), report templates and a phrase library that an
   admin can install into their own lab from Radiology > Setup. Nothing here
   is written to any database on its own: installRadiologyCatalog() runs only
   when an admin asks, inside that admin's tenant, and is idempotent (entries
   already installed are skipped by catalogKey / name).

   Prices are suggestions only: the install screen shows them editable and
   every study can be re-priced later like any other test.

   Reference values printed next to measurements are common adult reference
   limits used in Indian and international practice; they only mark a value
   as outside the range on screen. The radiologist writes the impression.
   ========================================================================== */

export const CATALOG_VERSION = 1;

const p = (...lines) => lines.map((l) => `<p>${l}</p>`).join("");
const ul = (...items) => `<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>`;

/* ------------------------------------------------------------ section kit */

const history = () => ({
    key: "history",
    title: "Clinical history / Indication",
    role: "history",
    kind: "text",
    printTitle: true,
    hideIfEmpty: true,
});

const technique = (text, title = "Technique") => ({
    key: "technique",
    title,
    role: "technique",
    kind: "text",
    normalText: p(text),
    defaultText: p(text),
    hideIfEmpty: true,
});

const comparison = () => ({
    key: "comparison",
    title: "Comparison",
    role: "comparison",
    kind: "text",
    normalText: p("No prior imaging available for comparison."),
    hideIfEmpty: true,
});

const finding = (key, title, normal, extra = {}) => ({
    key,
    title,
    role: "findings",
    kind: "text",
    normalText: normal ? p(normal) : "",
    hideIfEmpty: true,
    ...extra,
});

const impression = (normal) => ({
    key: "impression",
    title: "Impression",
    role: "impression",
    kind: "text",
    normalText: p(normal),
    required: true,
    hideIfEmpty: false,
});

const advice = () => ({
    key: "advice",
    title: "Advice",
    role: "advice",
    kind: "text",
    normalText: "",
    hideIfEmpty: true,
});

const m = (key, label, unit, opts = {}) => ({
    key,
    label,
    unit,
    group: opts.group || "",
    min: opts.min ?? null,
    max: opts.max ?? null,
    normalText: opts.normal || "",
    decimals: opts.decimals ?? 1,
    ...(opts.calc ? { calc: opts.calc } : {}),
});

const vol = (key, label, inputs, opts = {}) =>
    m(key, label, opts.unit || "ml", {
        ...opts,
        calc: { type: "ellipsoid", inputs, coef: opts.coef ?? 0.52 },
    });

/* ======================================================== X-RAY templates */

const XR_IMPRESSION_NORMAL = "No significant abnormality is seen in the radiograph.";

const xrJoint = (key, name, extra = {}) => ({
    key,
    name,
    modality: "XRAY",
    laterality: true,
    sections: [
        history(),
        technique("Radiographs of the region were obtained in the requested views.", "View(s)"),
        comparison(),
        finding("bones", "Bones", "Visualised bones are normal in density and outline. No fracture, dislocation or destructive lesion is seen.", extra.bones),
        finding("joints", "Joint(s)", "Joint spaces are maintained. Articular surfaces are smooth. No periarticular erosion or loose body.", extra.joints),
        finding("alignment", "Alignment", "Normal alignment."),
        finding("soft", "Soft tissues", "No soft-tissue swelling, calcification or radio-opaque foreign body."),
        impression(XR_IMPRESSION_NORMAL),
        advice(),
    ],
});

const XRAY_TEMPLATES = [
    {
        key: "xr-chest",
        name: "X-Ray Chest",
        modality: "XRAY",
        viewOptions: ["PA", "AP", "Lateral", "PA + Lateral", "AP supine", "Lordotic"],
        sections: [
            history(),
            technique("Frontal radiograph of the chest.", "View(s)"),
            comparison(),
            finding("lungs", "Lungs", "Both lung fields are clear. No focal consolidation, mass, cavity or nodule is seen. Bronchovascular markings are within normal limits."),
            finding("pleura", "Pleura", "No pleural effusion or pneumothorax. Both costophrenic angles are clear."),
            finding("heart", "Heart & mediastinum", "Cardiac silhouette is normal in size and configuration (CT ratio within normal limits). Mediastinum is central and not widened. Trachea is central."),
            finding("hila", "Hila", "Both hila are normal in position, size and density."),
            finding("diaphragm", "Diaphragm", "Both domes of the diaphragm are normal in position and contour. No free gas under the diaphragm."),
            finding("bones", "Bones & soft tissues", "Visualised bony thorax and chest-wall soft tissues are unremarkable."),
            impression("No significant abnormality is seen in the chest radiograph."),
            advice(),
        ],
    },
    {
        key: "xr-skull",
        name: "X-Ray Skull",
        modality: "XRAY",
        viewOptions: ["AP", "Lateral", "AP + Lateral", "Towne's"],
        sections: [
            history(),
            technique("Radiographs of the skull.", "View(s)"),
            finding("vault", "Skull vault", "Skull vault is normal in size, shape and density. No fracture line or lytic / sclerotic lesion is seen."),
            finding("sutures", "Sutures", "Sutures are normal for age."),
            finding("sella", "Sella turcica", "Sella turcica is normal in size and outline."),
            finding("base", "Skull base & others", "Visualised skull base and paranasal regions are unremarkable."),
            impression("No significant abnormality is seen in the radiograph of the skull."),
            advice(),
        ],
    },
    {
        key: "xr-pns",
        name: "X-Ray PNS",
        modality: "XRAY",
        viewOptions: ["Waters (OM)", "Caldwell (OF)", "Lateral", "Waters + Caldwell"],
        sections: [
            history(),
            technique("Occipitomental (Waters) view of the paranasal sinuses.", "View(s)"),
            finding("maxillary", "Maxillary sinuses", "Both maxillary sinuses are clear and well aerated."),
            finding("frontal", "Frontal sinuses", "Frontal sinuses are clear."),
            finding("ethmoid", "Ethmoid sinuses", "Ethmoid air cells are clear."),
            finding("septum", "Nasal septum & cavity", "Nasal septum is central. Nasal cavity is unremarkable."),
            finding("bones", "Bones", "Visualised facial bones are normal."),
            impression("Paranasal sinuses are clear. No radiological evidence of sinusitis."),
            advice(),
        ],
    },
    {
        key: "xr-neck-soft",
        name: "X-Ray Soft Tissue Neck",
        modality: "XRAY",
        viewOptions: ["Lateral", "AP", "AP + Lateral"],
        sections: [
            history(),
            technique("Lateral radiograph of the soft tissues of the neck.", "View(s)"),
            finding("nasopharynx", "Nasopharynx / adenoids", "Nasopharyngeal airway is adequate. No significant adenoid enlargement."),
            finding("prevertebral", "Prevertebral soft tissue", "Prevertebral soft-tissue thickness is within normal limits."),
            finding("airway", "Airway", "Oropharyngeal, laryngeal and tracheal air column is normal. Epiglottis appears normal."),
            finding("foreign", "Radio-opaque foreign body", "No radio-opaque foreign body is seen."),
            finding("bones", "Cervical spine", "Visualised cervical vertebrae are normal."),
            impression("No significant abnormality is seen in the soft tissues of the neck."),
            advice(),
        ],
    },
    {
        key: "xr-cspine",
        name: "X-Ray Cervical Spine",
        modality: "XRAY",
        viewOptions: ["AP", "Lateral", "AP + Lateral", "Oblique", "Flexion + Extension", "Open-mouth (odontoid)"],
        sections: [
            history(),
            technique("Radiographs of the cervical spine.", "View(s)"),
            finding("alignment", "Alignment", "Cervical lordosis is maintained. Normal vertebral alignment."),
            finding("bodies", "Vertebral bodies", "Vertebral bodies are normal in height and density. No fracture or destructive lesion."),
            finding("discs", "Disc spaces", "Intervertebral disc spaces are maintained. No significant osteophytes."),
            finding("posterior", "Posterior elements", "Pedicles, facet joints and spinous processes are normal."),
            finding("soft", "Prevertebral soft tissue", "Prevertebral soft tissue is normal."),
            impression("No significant abnormality is seen in the radiograph of the cervical spine."),
            advice(),
        ],
    },
    {
        key: "xr-dspine",
        name: "X-Ray Dorsal Spine",
        modality: "XRAY",
        viewOptions: ["AP", "Lateral", "AP + Lateral"],
        sections: [
            history(),
            technique("Radiographs of the dorsal spine.", "View(s)"),
            finding("alignment", "Alignment", "Dorsal kyphosis is maintained. No scoliosis."),
            finding("bodies", "Vertebral bodies", "Vertebral bodies are normal in height and density. No wedging, fracture or destructive lesion."),
            finding("discs", "Disc spaces", "Intervertebral disc spaces are maintained."),
            finding("paraspinal", "Paraspinal shadow", "Paravertebral soft-tissue shadows are normal."),
            impression("No significant abnormality is seen in the radiograph of the dorsal spine."),
            advice(),
        ],
    },
    {
        key: "xr-lspine",
        name: "X-Ray Lumbosacral Spine",
        modality: "XRAY",
        viewOptions: ["AP", "Lateral", "AP + Lateral", "Oblique", "Flexion + Extension"],
        sections: [
            history(),
            technique("Radiographs of the lumbosacral spine.", "View(s)"),
            finding("alignment", "Alignment", "Lumbar lordosis is maintained. No listhesis. No scoliosis."),
            finding("bodies", "Vertebral bodies", "Vertebral bodies are normal in height and density. No fracture or destructive lesion."),
            finding("discs", "Disc spaces", "Intervertebral disc spaces are maintained. No significant osteophytes."),
            finding("posterior", "Posterior elements", "Pedicles and pars interarticularis appear intact."),
            finding("si", "Sacroiliac joints", "Visualised sacroiliac joints are normal."),
            impression("No significant abnormality is seen in the radiograph of the lumbosacral spine."),
            advice(),
        ],
    },
    {
        key: "xr-pelvis",
        name: "X-Ray Pelvis / Hip",
        modality: "XRAY",
        viewOptions: ["AP Pelvis", "AP both hips", "Frog-leg lateral", "Lateral hip"],
        laterality: true,
        sections: [
            history(),
            technique("Radiograph of the pelvis.", "View(s)"),
            finding("bones", "Pelvic bones", "Pelvic bones are normal in density and outline. No fracture or destructive lesion."),
            finding("hips", "Hip joints", "Both hip joint spaces are maintained. Femoral heads are normal in contour and density. Shenton's line is intact."),
            finding("si", "Sacroiliac joints & symphysis", "Sacroiliac joints and pubic symphysis are normal."),
            finding("soft", "Soft tissues", "No abnormal soft-tissue calcification."),
            impression("No significant abnormality is seen in the radiograph of the pelvis."),
            advice(),
        ],
    },
    xrJoint("xr-knee", "X-Ray Knee", {
        joints: { normalText: p("Medial and lateral tibiofemoral and patellofemoral joint spaces are maintained. No osteophytes. No effusion.") },
    }),
    xrJoint("xr-joint", "X-Ray Bone / Joint (limbs)"),
    {
        key: "xr-kub",
        name: "X-Ray KUB",
        modality: "XRAY",
        viewOptions: ["AP supine"],
        sections: [
            history(),
            technique("Plain radiograph of the kidneys, ureters and bladder (KUB).", "View(s)"),
            finding("renal", "Renal shadows", "Both renal outlines are normal in size, position and shape where visualised."),
            finding("calculi", "Calculi", "No radio-opaque calculus is seen along the expected course of the kidneys, ureters or urinary bladder."),
            finding("psoas", "Psoas shadows", "Both psoas shadows are normal."),
            finding("bowel", "Bowel gas", "Bowel gas pattern is unremarkable."),
            finding("bones", "Bones", "Visualised lumbar spine and pelvic bones are normal."),
            impression("No radio-opaque calculus is seen in the KUB region."),
            advice(),
        ],
    },
    {
        key: "xr-abdomen",
        name: "X-Ray Abdomen",
        modality: "XRAY",
        viewOptions: ["Erect", "Supine", "Erect + Supine", "Left lateral decubitus"],
        sections: [
            history(),
            technique("Plain radiograph of the abdomen.", "View(s)"),
            finding("bowel", "Bowel gas pattern", "Bowel gas pattern is normal. No dilated small or large bowel loops."),
            finding("fluid", "Air-fluid levels", "No abnormal air-fluid levels."),
            finding("freegas", "Free gas", "No free gas under the domes of the diaphragm."),
            finding("calc", "Calcification / opacities", "No abnormal calcification or radio-opaque shadow."),
            finding("bones", "Bones & soft tissues", "Visualised bones and properitoneal fat lines are normal."),
            impression("No radiological evidence of intestinal obstruction or perforation."),
            advice(),
        ],
    },
    {
        key: "xr-generic",
        name: "X-Ray (general)",
        modality: "XRAY",
        viewOptions: ["AP", "PA", "Lateral", "AP + Lateral", "Oblique"],
        laterality: true,
        sections: [
            history(),
            technique("Radiograph(s) of the requested region.", "View(s)"),
            comparison(),
            finding("findings", "Findings", "No significant abnormality is seen."),
            impression(XR_IMPRESSION_NORMAL),
            advice(),
        ],
    },
];

/* ========================================================== USG templates */

const usgTech = (text) => technique(text);

const liverSection = () =>
    finding("liver", "Liver", "Liver is normal in size, shape and echotexture. No focal lesion is seen. Intrahepatic biliary radicles are not dilated. Hepatic veins are normal.", {
        measurements: [m("liverSpan", "Liver span (MCL)", "cm", { group: "Liver", max: 15.5, normal: "< 15.5 cm" })],
    });

const gbSection = () =>
    finding("gb", "Gall bladder", "Gall bladder is well distended. Wall thickness is normal. No calculus, sludge or polyp is seen. No pericholecystic fluid.", {
        measurements: [m("gbWall", "GB wall thickness", "mm", { group: "Gall bladder", max: 3, normal: "<= 3 mm" })],
    });

const biliarySection = () =>
    finding("biliary", "CBD & portal vein", "Common bile duct is normal in calibre with no intraluminal calculus. Portal vein is normal in calibre with hepatopetal flow.", {
        measurements: [
            m("cbd", "CBD diameter", "mm", { group: "CBD", max: 6, normal: "<= 6 mm (more after 60 y / cholecystectomy)" }),
            m("pv", "Portal vein diameter", "mm", { group: "Portal vein", max: 13, normal: "<= 13 mm" }),
        ],
    });

const pancreasSection = () =>
    finding("pancreas", "Pancreas", "Pancreas is normal in size and echotexture. Pancreatic duct is not dilated. No peripancreatic collection.");

const spleenSection = () =>
    finding("spleen", "Spleen", "Spleen is normal in size and echotexture. No focal lesion.", {
        measurements: [m("spleen", "Spleen length", "cm", { group: "Spleen", max: 12, normal: "<= 12 cm" })],
    });

const kidneysSection = () =>
    finding("kidneys", "Kidneys", "Both kidneys are normal in size, shape, position and echotexture. Corticomedullary differentiation is maintained. No calculus, hydronephrosis or focal lesion is seen.", {
        measurements: [
            m("rkL", "Right kidney length", "cm", { group: "Right kidney", min: 9, max: 12.5, normal: "9 - 12.5 cm" }),
            m("rkW", "Right kidney width", "cm", { group: "Right kidney", normal: "4 - 6 cm" }),
            m("rkP", "Right parenchymal thickness", "mm", { group: "Right kidney", min: 12, normal: ">= 12 mm" }),
            m("lkL", "Left kidney length", "cm", { group: "Left kidney", min: 9, max: 12.5, normal: "9 - 12.5 cm" }),
            m("lkW", "Left kidney width", "cm", { group: "Left kidney", normal: "4 - 6 cm" }),
            m("lkP", "Left parenchymal thickness", "mm", { group: "Left kidney", min: 12, normal: ">= 12 mm" }),
        ],
    });

const uretersSection = () => finding("ureters", "Ureters", "Ureters are not dilated.");

const bladderSection = (withPvr = true) =>
    finding("bladder", "Urinary bladder", "Urinary bladder is well distended with normal wall thickness. No intraluminal calculus or mass.", {
        measurements: withPvr
            ? [
                m("bvL", "Pre-void length", "cm", { group: "Pre-void" }),
                m("bvW", "Pre-void width", "cm", { group: "Pre-void" }),
                m("bvH", "Pre-void height", "cm", { group: "Pre-void" }),
                vol("bvVol", "Pre-void volume", ["bvL", "bvW", "bvH"], { group: "Pre-void", decimals: 0 }),
                m("pvL", "Post-void length", "cm", { group: "Post-void" }),
                m("pvW", "Post-void width", "cm", { group: "Post-void" }),
                m("pvH", "Post-void height", "cm", { group: "Post-void" }),
                vol("pvr", "Post-void residue (PVR)", ["pvL", "pvW", "pvH"], { group: "Post-void", max: 50, normal: "< 50 ml", decimals: 0 }),
            ]
            : [],
    });

const prostateSection = () =>
    finding("prostate", "Prostate", "Prostate is normal in size and echotexture. No focal lesion.", {
        gender: "M",
        measurements: [
            m("prL", "Prostate length", "cm", { group: "Prostate" }),
            m("prW", "Prostate width", "cm", { group: "Prostate" }),
            m("prH", "Prostate height (AP)", "cm", { group: "Prostate" }),
            vol("prVol", "Prostate volume", ["prL", "prW", "prH"], { group: "Prostate", unit: "cc", max: 25, normal: "<= 25 cc" }),
        ],
    });

const uterusSection = (normal) =>
    finding("uterus", "Uterus", normal || "Uterus is anteverted, normal in size, shape and echotexture. Endometrium is normal in thickness. No focal myometrial lesion.", {
        gender: "F",
        measurements: [
            m("utL", "Uterus length", "cm", { group: "Uterus", normal: "6 - 9 cm (premenopausal)" }),
            m("utAP", "Uterus AP", "cm", { group: "Uterus", normal: "3 - 5 cm" }),
            m("utW", "Uterus width", "cm", { group: "Uterus", normal: "4 - 6 cm" }),
            m("et", "Endometrial thickness", "mm", { group: "Endometrium", normal: "Varies with cycle; postmenopausal <= 4 mm" }),
        ],
    });

const ovariesSection = () =>
    finding("ovaries", "Ovaries & adnexa", "Both ovaries are normal in size and echotexture. No adnexal mass or cyst.", {
        gender: "F",
        measurements: [
            m("roL", "Right ovary length", "cm", { group: "Right ovary" }),
            m("roW", "Right ovary width", "cm", { group: "Right ovary" }),
            m("roH", "Right ovary height", "cm", { group: "Right ovary" }),
            vol("roVol", "Right ovary volume", ["roL", "roW", "roH"], { group: "Right ovary", max: 10, normal: "< 10 ml" }),
            m("loL", "Left ovary length", "cm", { group: "Left ovary" }),
            m("loW", "Left ovary width", "cm", { group: "Left ovary" }),
            m("loH", "Left ovary height", "cm", { group: "Left ovary" }),
            vol("loVol", "Left ovary volume", ["loL", "loW", "loH"], { group: "Left ovary", max: 10, normal: "< 10 ml" }),
        ],
    });

const freeFluid = () => finding("fluid", "Peritoneum", "No free fluid in the peritoneal cavity. No significant lymphadenopathy.");

const obSection = (groups, title = "Obstetric findings") => ({
    key: "obstetric",
    title,
    role: "findings",
    kind: "obstetric",
    obGroups: groups,
    hideIfEmpty: true,
});

const USG_TEMPLATES = [
    {
        key: "usg-abdomen",
        name: "USG Whole Abdomen",
        modality: "USG",
        sections: [
            history(),
            usgTech("Real-time B-mode ultrasonography of the whole abdomen and pelvis was performed."),
            liverSection(),
            gbSection(),
            biliarySection(),
            pancreasSection(),
            spleenSection(),
            kidneysSection(),
            uretersSection(),
            bladderSection(),
            prostateSection(),
            uterusSection(),
            ovariesSection(),
            freeFluid(),
            impression("No significant abnormality is detected on ultrasound of the abdomen and pelvis."),
            advice(),
        ],
    },
    {
        key: "usg-upper-abdomen",
        name: "USG Upper Abdomen",
        modality: "USG",
        sections: [
            history(),
            usgTech("Real-time B-mode ultrasonography of the upper abdomen was performed."),
            liverSection(),
            gbSection(),
            biliarySection(),
            pancreasSection(),
            spleenSection(),
            finding("fluid", "Others", "No free fluid. Visualised aorta and IVC are normal."),
            impression("No significant abnormality is detected on ultrasound of the upper abdomen."),
            advice(),
        ],
    },
    {
        key: "usg-kub",
        name: "USG KUB",
        modality: "USG",
        sections: [
            history(),
            usgTech("Ultrasonography of the kidneys, ureters and urinary bladder was performed."),
            kidneysSection(),
            uretersSection(),
            bladderSection(),
            prostateSection(),
            impression("No significant abnormality is detected in the kidneys, ureters and urinary bladder."),
            advice(),
        ],
    },
    {
        key: "usg-pelvis-male",
        name: "USG Pelvis (Male) / Prostate",
        modality: "USG",
        sections: [
            history(),
            usgTech("Transabdominal ultrasonography of the pelvis was performed."),
            bladderSection(),
            prostateSection(),
            finding("sv", "Seminal vesicles", "Seminal vesicles are normal."),
            impression("No significant abnormality is detected in the pelvis."),
            advice(),
        ],
    },
    {
        key: "usg-pelvis-female",
        name: "USG Pelvis (Female)",
        modality: "USG",
        pcpndt: true,
        sections: [
            history(),
            usgTech("Transabdominal ultrasonography of the pelvis was performed with a full bladder."),
            bladderSection(false),
            uterusSection(),
            finding("cervix", "Cervix", "Cervix is normal.", { gender: "F" }),
            ovariesSection(),
            finding("pod", "Pouch of Douglas", "No free fluid in the pouch of Douglas."),
            impression("No significant abnormality is detected in the pelvis."),
            advice(),
        ],
    },
    {
        key: "usg-tvs",
        name: "USG Transvaginal (TVS)",
        modality: "USG",
        pcpndt: true,
        sections: [
            history(),
            usgTech("Transvaginal ultrasonography was performed after informed consent."),
            uterusSection(),
            finding("cervix", "Cervix", "Cervix is normal.", { gender: "F" }),
            ovariesSection(),
            finding("pod", "Pouch of Douglas", "No free fluid in the pouch of Douglas."),
            { key: "orads", title: "O-RADS assessment", role: "findings", kind: "scoring", scoring: "orads", hideIfEmpty: true },
            impression("No significant abnormality is detected on transvaginal ultrasound."),
            advice(),
        ],
    },
    {
        key: "usg-ob-early",
        name: "USG Obstetric - Early Pregnancy / Dating",
        modality: "USG",
        pcpndt: true,
        formFRequired: true,
        sections: [
            history(),
            usgTech("Transabdominal / transvaginal ultrasonography of the gravid uterus was performed."),
            obSection(["dating", "early", "fetal"]),
            finding("uterus", "Uterus & gestational sac", "Single intrauterine gestational sac is seen with a regular outline. Yolk sac is seen."),
            finding("adnexa", "Adnexa", "Both adnexa are unremarkable. No free fluid in the pouch of Douglas."),
            impression("Single live intrauterine pregnancy."),
            advice(),
        ],
    },
    {
        key: "usg-ob-nt",
        name: "USG Obstetric - NT Scan (11-13+6 weeks)",
        modality: "USG",
        pcpndt: true,
        formFRequired: true,
        sections: [
            history(),
            usgTech("Transabdominal ultrasonography of the gravid uterus was performed for nuchal translucency assessment (FMF protocol)."),
            obSection(["dating", "early", "nt", "fetal", "placenta"]),
            finding("anatomy", "Early anatomy", "Skull ossification is seen. Midline falx and choroid plexus are seen. Stomach bubble is seen on the left. Bladder is seen. Anterior abdominal wall is intact. All four limbs are seen."),
            impression("Single live intrauterine pregnancy. Nuchal translucency is within normal limits for the crown-rump length."),
            finding("note", "Note", "Nuchal translucency is a screening measurement. Combined risk assessment with maternal serum markers is advised.", { role: "advice" }),
            advice(),
        ],
    },
    {
        key: "usg-ob-anomaly",
        name: "USG Obstetric - Anomaly Scan (Level II)",
        modality: "USG",
        pcpndt: true,
        formFRequired: true,
        sections: [
            history(),
            usgTech("Detailed transabdominal ultrasonography of the gravid uterus was performed for fetal anatomy survey."),
            obSection(["dating", "biometry", "fetal", "liquor", "placenta", "cervix"]),
            finding("head", "Head & brain", "Skull shape is normal. Midline falx, cavum septi pellucidi, lateral ventricles (atrium < 10 mm), choroid plexus, thalami, cerebellum and cisterna magna appear normal."),
            finding("face", "Face", "Orbits are seen. Upper lip appears intact. Nasal bone is seen."),
            finding("spine", "Spine", "Spine appears normal in longitudinal and transverse sections with intact skin covering."),
            finding("heart", "Heart & thorax", "Four-chamber view is normal. Outflow tracts appear normal. Cardiac situs is normal. Lungs appear normal. No pleural effusion."),
            finding("abdomen", "Abdomen", "Stomach bubble is seen on the left. Abdominal wall and cord insertion appear normal. Bowel appears normal."),
            finding("renal", "Kidneys & bladder", "Both kidneys and urinary bladder are seen and appear normal."),
            finding("limbs", "Limbs", "All four limbs with long bones are seen and appear normal for gestation."),
            finding("cord", "Umbilical cord", "Three-vessel cord."),
            impression("Single live intrauterine pregnancy. No gross fetal structural anomaly is detected at this gestation."),
            finding("limitation", "Limitations", "Ultrasound cannot detect all fetal anomalies; detection depends on gestational age, fetal position, liquor and maternal habitus.", { role: "advice" }),
            advice(),
        ],
    },
    {
        key: "usg-ob-growth",
        name: "USG Obstetric - Growth & Wellbeing",
        modality: "USG",
        pcpndt: true,
        formFRequired: true,
        sections: [
            history(),
            usgTech("Transabdominal ultrasonography of the gravid uterus was performed."),
            obSection(["dating", "biometry", "fetal", "liquor", "placenta"]),
            finding("other", "Other findings", "Fetal cardiac activity and movements are seen. Cord around the neck is not seen."),
            impression("Single live intrauterine pregnancy. Fetal growth corresponds to the gestational age. Liquor is adequate."),
            advice(),
        ],
    },
    {
        key: "usg-ob-doppler",
        name: "USG Obstetric Doppler",
        modality: "USG",
        pcpndt: true,
        formFRequired: true,
        sections: [
            history(),
            usgTech("Transabdominal ultrasonography with colour and spectral Doppler of the fetal and uteroplacental circulation was performed."),
            obSection(["dating", "biometry", "fetal", "liquor", "placenta", "doppler"]),
            finding("doppler", "Doppler findings", "Umbilical artery shows normal diastolic flow. Middle cerebral artery waveform is normal. Uterine arteries show normal flow without diastolic notch."),
            impression("Single live intrauterine pregnancy with normal fetoplacental and uteroplacental Doppler indices."),
            advice(),
        ],
    },
    {
        key: "usg-follicular",
        name: "USG Follicular Study",
        modality: "USG",
        pcpndt: true,
        sections: [
            history(),
            usgTech("Serial transvaginal ultrasonography was performed for follicular monitoring."),
            finding("serial", "Serial follicle monitoring", "", {
                defaultText:
                    "<table><thead><tr><th>Date</th><th>Day of cycle</th><th>Endometrium (mm)</th><th>Right ovary follicles (mm)</th><th>Left ovary follicles (mm)</th><th>Free fluid</th></tr></thead>" +
                    "<tbody>" + "<tr><td></td><td></td><td></td><td></td><td></td><td></td></tr>".repeat(4) + "</tbody></table>",
                hideIfEmpty: false,
            }),
            uterusSection("Uterus is normal in size. Endometrium is trilaminar."),
            impression("Dominant follicle(s) noted as above. Endometrium is appropriate for the phase of the cycle."),
            advice(),
        ],
    },
    {
        key: "usg-thyroid",
        name: "USG Thyroid / Neck",
        modality: "USG",
        sections: [
            history(),
            usgTech("High-resolution ultrasonography of the thyroid and neck was performed with a linear probe."),
            finding("rlobe", "Right lobe", "Right lobe is normal in size and echotexture. No nodule.", {
                measurements: [
                    m("rtL", "Right lobe length", "cm", { group: "Right lobe", normal: "4 - 6 cm" }),
                    m("rtW", "Right lobe width", "cm", { group: "Right lobe", normal: "1.5 - 2 cm" }),
                    m("rtAP", "Right lobe AP", "cm", { group: "Right lobe", normal: "1.3 - 1.8 cm" }),
                    vol("rtVol", "Right lobe volume", ["rtL", "rtW", "rtAP"], { group: "Right lobe" }),
                ],
            }),
            finding("llobe", "Left lobe", "Left lobe is normal in size and echotexture. No nodule.", {
                measurements: [
                    m("ltL", "Left lobe length", "cm", { group: "Left lobe", normal: "4 - 6 cm" }),
                    m("ltW", "Left lobe width", "cm", { group: "Left lobe", normal: "1.5 - 2 cm" }),
                    m("ltAP", "Left lobe AP", "cm", { group: "Left lobe", normal: "1.3 - 1.8 cm" }),
                    vol("ltVol", "Left lobe volume", ["ltL", "ltW", "ltAP"], { group: "Left lobe" }),
                    m("thyVol", "Total thyroid volume", "ml", {
                        group: "Total",
                        normal: "Women <= 18 ml, men <= 25 ml",
                        calc: { type: "sum", inputs: ["rtVol", "ltVol"] },
                    }),
                ],
            }),
            finding("isthmus", "Isthmus", "Isthmus is normal in thickness.", {
                measurements: [m("isth", "Isthmus thickness", "mm", { group: "Isthmus", max: 5, normal: "<= 5 mm" })],
            }),
            finding("vascularity", "Vascularity", "Normal vascularity on colour Doppler."),
            { key: "tirads", title: "Nodule assessment (ACR TI-RADS)", role: "findings", kind: "scoring", scoring: "tirads", hideIfEmpty: true },
            finding("nodes", "Neck", "No significant cervical lymphadenopathy. Salivary glands and visualised neck vessels are normal."),
            impression("Thyroid gland is normal in size and echotexture. No focal nodule."),
            advice(),
        ],
    },
    {
        key: "usg-breast",
        name: "USG Breast (Bilateral)",
        modality: "USG",
        laterality: true,
        sections: [
            history(),
            usgTech("High-resolution ultrasonography of both breasts and axillae was performed with a linear probe."),
            finding("right", "Right breast", "Normal fibroglandular tissue. No focal solid or cystic lesion. Nipple-areolar complex is normal."),
            finding("left", "Left breast", "Normal fibroglandular tissue. No focal solid or cystic lesion. Nipple-areolar complex is normal."),
            finding("axilla", "Axillae", "No significant axillary lymphadenopathy."),
            { key: "birads", title: "BI-RADS assessment", role: "findings", kind: "scoring", scoring: "birads", hideIfEmpty: true },
            impression("No sonographic abnormality in either breast. BI-RADS 1: Negative."),
            advice(),
        ],
    },
    {
        key: "usg-scrotum",
        name: "USG Scrotum",
        modality: "USG",
        sections: [
            history(),
            usgTech("High-resolution ultrasonography of the scrotum with colour Doppler was performed."),
            finding("rtestis", "Right testis", "Right testis is normal in size and echotexture with normal vascularity.", {
                measurements: [
                    m("rtsL", "Right testis length", "cm", { group: "Right testis" }),
                    m("rtsW", "Right testis width", "cm", { group: "Right testis" }),
                    m("rtsH", "Right testis height", "cm", { group: "Right testis" }),
                    // Lambert formula (0.71) estimates testicular volume better than 0.52 (Sakamoto H et al., Urology 2007;69:152-7)
                    vol("rtsVol", "Right testis volume", ["rtsL", "rtsW", "rtsH"], { group: "Right testis", coef: 0.71, min: 12, normal: "12 - 30 ml (Lambert, x0.71)" }),
                ],
            }),
            finding("ltestis", "Left testis", "Left testis is normal in size and echotexture with normal vascularity.", {
                measurements: [
                    m("ltsL", "Left testis length", "cm", { group: "Left testis" }),
                    m("ltsW", "Left testis width", "cm", { group: "Left testis" }),
                    m("ltsH", "Left testis height", "cm", { group: "Left testis" }),
                    vol("ltsVol", "Left testis volume", ["ltsL", "ltsW", "ltsH"], { group: "Left testis", coef: 0.71, min: 12, normal: "12 - 30 ml (Lambert, x0.71)" }),
                ],
            }),
            finding("epididymis", "Epididymis", "Both epididymides are normal."),
            finding("cord", "Spermatic cord / pampiniform plexus", "No dilated veins. No reflux on Valsalva.", {
                measurements: [
                    m("rVein", "Right max. vein diameter", "mm", { group: "Veins", max: 3, normal: "< 3 mm" }),
                    m("lVein", "Left max. vein diameter", "mm", { group: "Veins", max: 3, normal: "< 3 mm" }),
                ],
            }),
            finding("sac", "Scrotal sac", "No hydrocele. Scrotal wall is normal."),
            impression("No significant abnormality is detected in the scrotum."),
            advice(),
        ],
    },
    {
        key: "usg-soft-tissue",
        name: "USG Soft Tissue / Local Part",
        modality: "USG",
        laterality: true,
        sections: [
            history(),
            usgTech("High-resolution ultrasonography of the region of interest was performed with a linear probe."),
            finding("findings", "Findings", "Skin and subcutaneous tissue are normal. No focal solid or cystic lesion. No collection. Underlying muscles are normal.", {
                measurements: [
                    m("lesL", "Lesion length", "cm", { group: "Lesion" }),
                    m("lesW", "Lesion width", "cm", { group: "Lesion" }),
                    m("lesD", "Lesion depth", "cm", { group: "Lesion" }),
                    vol("lesVol", "Lesion volume", ["lesL", "lesW", "lesD"], { group: "Lesion" }),
                ],
            }),
            impression("No significant sonographic abnormality in the region examined."),
            advice(),
        ],
    },
    {
        key: "usg-doppler-carotid",
        name: "Carotid Doppler",
        modality: "USG",
        sections: [
            history(),
            usgTech("B-mode, colour and spectral Doppler of both carotid and vertebral arteries was performed."),
            finding("right", "Right side", "CCA, ICA and ECA are normal in calibre with normal intima-media thickness. No plaque. Normal spectral waveforms.", {
                measurements: [
                    m("rImt", "Right CCA IMT", "mm", { group: "Right", max: 0.9, normal: "< 0.9 mm", decimals: 2 }),
                    m("rIcaPsv", "Right ICA PSV", "cm/s", { group: "Right", max: 125, normal: "< 125 cm/s", decimals: 0 }),
                    m("rIcaEdv", "Right ICA EDV", "cm/s", { group: "Right", max: 40, normal: "< 40 cm/s", decimals: 0 }),
                    m("rCcaPsv", "Right CCA PSV", "cm/s", { group: "Right", decimals: 0 }),
                    m("rRatio", "Right ICA/CCA PSV ratio", "", { group: "Right", max: 2, normal: "< 2.0", decimals: 2, calc: { type: "ratio", inputs: ["rIcaPsv", "rCcaPsv"] } }),
                ],
            }),
            finding("left", "Left side", "CCA, ICA and ECA are normal in calibre with normal intima-media thickness. No plaque. Normal spectral waveforms.", {
                measurements: [
                    m("lImt", "Left CCA IMT", "mm", { group: "Left", max: 0.9, normal: "< 0.9 mm", decimals: 2 }),
                    m("lIcaPsv", "Left ICA PSV", "cm/s", { group: "Left", max: 125, normal: "< 125 cm/s", decimals: 0 }),
                    m("lIcaEdv", "Left ICA EDV", "cm/s", { group: "Left", max: 40, normal: "< 40 cm/s", decimals: 0 }),
                    m("lCcaPsv", "Left CCA PSV", "cm/s", { group: "Left", decimals: 0 }),
                    m("lRatio", "Left ICA/CCA PSV ratio", "", { group: "Left", max: 2, normal: "< 2.0", decimals: 2, calc: { type: "ratio", inputs: ["lIcaPsv", "lCcaPsv"] } }),
                ],
            }),
            finding("vertebral", "Vertebral arteries", "Both vertebral arteries show antegrade flow."),
            impression("Normal carotid and vertebral Doppler study. No haemodynamically significant stenosis."),
            finding("criteria", "Criteria", "ICA stenosis graded by SRU consensus criteria (Grant EG et al., Radiology 2003;229:340-6).", { role: "advice" }),
            advice(),
        ],
    },
    {
        key: "usg-doppler-venous",
        name: "Venous Doppler Lower Limb",
        modality: "USG",
        laterality: true,
        sections: [
            history(),
            usgTech("B-mode compression, colour and spectral Doppler of the deep and superficial veins of the lower limb was performed."),
            finding("deep", "Deep veins", "Common femoral, femoral, popliteal and calf veins are fully compressible with normal phasic flow and augmentation. No intraluminal thrombus."),
            finding("superficial", "Superficial veins", "Great and small saphenous veins are normal in calibre. Saphenofemoral and saphenopopliteal junctions are competent. No significant reflux.", {
                measurements: [
                    m("sfjReflux", "SFJ reflux duration", "s", { group: "Reflux", max: 0.5, normal: "< 0.5 s", decimals: 1 }),
                    m("gsvDia", "GSV diameter (thigh)", "mm", { group: "Calibre" }),
                ],
            }),
            finding("perforators", "Perforators", "No incompetent perforator is seen."),
            impression("No sonographic evidence of deep vein thrombosis or venous insufficiency."),
            advice(),
        ],
    },
    {
        key: "usg-doppler-arterial",
        name: "Arterial Doppler Lower Limb",
        modality: "USG",
        laterality: true,
        sections: [
            history(),
            usgTech("B-mode, colour and spectral Doppler of the arteries of the lower limb was performed."),
            finding("arteries", "Arteries", "Common femoral, superficial femoral, popliteal, anterior tibial, posterior tibial and dorsalis pedis arteries are normal in calibre with triphasic waveforms. No plaque or stenosis."),
            finding("abi", "Ankle-brachial index", "", {
                measurements: [m("abi", "ABI", "", { group: "ABI", min: 0.91, max: 1.4, normal: "0.91 - 1.40", decimals: 2 })],
            }),
            impression("Normal arterial Doppler study of the lower limb."),
            advice(),
        ],
    },
    {
        key: "usg-generic",
        name: "USG (general)",
        modality: "USG",
        laterality: true,
        sections: [
            history(),
            usgTech("Ultrasonography of the region of interest was performed."),
            finding("findings", "Findings", "No significant sonographic abnormality is detected."),
            impression("No significant sonographic abnormality is detected."),
            advice(),
        ],
    },
];

export const STARTER_TEMPLATES = [...XRAY_TEMPLATES, ...USG_TEMPLATES].map((t, i) => ({
    viewOptions: [],
    laterality: false,
    pcpndt: false,
    formFRequired: false,
    description: "",
    ...t,
    order: i + 1,
}));

/* =============================================================== studies */
/*
 * key, name, short name, template, views, body part, suggested price (INR)
 * and laterality. Prices are a mid-range guide for Indian diagnostic centres
 * (single view ~ 250-350, two views ~ 400-600, routine USG ~ 800-1500,
 * anomaly / Doppler 1800-3500). Edit them before or after installing.
 */
const xr = (key, name, short, template, views, bodyPart, price) => ({ key, name, short, template, modality: "XRAY", views, bodyPart, price });
const us = (key, name, short, template, bodyPart, price, extra = {}) => ({ key, name, short, template, modality: "USG", views: [], bodyPart, price, ...extra });

export const STARTER_STUDIES = [
    xr("xr-chest-pa", "X-Ray Chest PA View", "CXR PA", "xr-chest", ["PA"], "Chest", 300),
    xr("xr-chest-ap", "X-Ray Chest AP View", "CXR AP", "xr-chest", ["AP"], "Chest", 300),
    xr("xr-chest-lat", "X-Ray Chest Lateral View", "CXR LAT", "xr-chest", ["Lateral"], "Chest", 300),
    xr("xr-chest-pa-lat", "X-Ray Chest PA & Lateral", "CXR PA+LAT", "xr-chest", ["PA", "Lateral"], "Chest", 500),
    xr("xr-skull", "X-Ray Skull AP & Lateral", "XR SKULL", "xr-skull", ["AP", "Lateral"], "Skull", 500),
    xr("xr-pns", "X-Ray PNS (Waters View)", "XR PNS", "xr-pns", ["Waters (OM)"], "Paranasal sinuses", 300),
    xr("xr-neck-soft", "X-Ray Soft Tissue Neck Lateral", "XR STN", "xr-neck-soft", ["Lateral"], "Neck", 300),
    xr("xr-nasopharynx", "X-Ray Nasopharynx Lateral (Adenoids)", "XR ADENOID", "xr-neck-soft", ["Lateral"], "Nasopharynx", 300),
    xr("xr-cspine", "X-Ray Cervical Spine AP & Lateral", "XR C-SPINE", "xr-cspine", ["AP", "Lateral"], "Cervical spine", 500),
    xr("xr-dspine", "X-Ray Dorsal Spine AP & Lateral", "XR D-SPINE", "xr-dspine", ["AP", "Lateral"], "Dorsal spine", 500),
    xr("xr-lspine", "X-Ray Lumbosacral Spine AP & Lateral", "XR LS-SPINE", "xr-lspine", ["AP", "Lateral"], "Lumbosacral spine", 500),
    xr("xr-sacrum", "X-Ray Sacrum & Coccyx AP & Lateral", "XR SACRUM", "xr-lspine", ["AP", "Lateral"], "Sacrum / coccyx", 500),
    xr("xr-pelvis", "X-Ray Pelvis AP", "XR PELVIS", "xr-pelvis", ["AP Pelvis"], "Pelvis", 350),
    xr("xr-hip", "X-Ray Hip AP & Lateral", "XR HIP", "xr-pelvis", ["AP", "Lateral"], "Hip", 450),
    xr("xr-knee", "X-Ray Knee AP & Lateral", "XR KNEE", "xr-knee", ["AP", "Lateral"], "Knee", 450),
    xr("xr-knee-bilat", "X-Ray Both Knees Standing AP", "XR B/L KNEE", "xr-knee", ["AP standing"], "Both knees", 500),
    xr("xr-ankle", "X-Ray Ankle AP & Lateral", "XR ANKLE", "xr-joint", ["AP", "Lateral"], "Ankle", 450),
    xr("xr-foot", "X-Ray Foot AP & Oblique", "XR FOOT", "xr-joint", ["AP", "Oblique"], "Foot", 450),
    xr("xr-heel", "X-Ray Calcaneum Axial & Lateral", "XR HEEL", "xr-joint", ["Axial", "Lateral"], "Calcaneum", 450),
    xr("xr-leg", "X-Ray Leg (Tibia-Fibula) AP & Lateral", "XR LEG", "xr-joint", ["AP", "Lateral"], "Leg", 450),
    xr("xr-thigh", "X-Ray Thigh (Femur) AP & Lateral", "XR FEMUR", "xr-joint", ["AP", "Lateral"], "Thigh", 500),
    xr("xr-shoulder", "X-Ray Shoulder AP", "XR SHOULDER", "xr-joint", ["AP"], "Shoulder", 350),
    xr("xr-clavicle", "X-Ray Clavicle AP", "XR CLAVICLE", "xr-joint", ["AP"], "Clavicle", 350),
    xr("xr-arm", "X-Ray Arm (Humerus) AP & Lateral", "XR HUMERUS", "xr-joint", ["AP", "Lateral"], "Arm", 450),
    xr("xr-elbow", "X-Ray Elbow AP & Lateral", "XR ELBOW", "xr-joint", ["AP", "Lateral"], "Elbow", 450),
    xr("xr-forearm", "X-Ray Forearm AP & Lateral", "XR FOREARM", "xr-joint", ["AP", "Lateral"], "Forearm", 450),
    xr("xr-wrist", "X-Ray Wrist AP & Lateral", "XR WRIST", "xr-joint", ["AP", "Lateral"], "Wrist", 450),
    xr("xr-hand", "X-Ray Hand AP & Oblique", "XR HAND", "xr-joint", ["AP", "Oblique"], "Hand", 450),
    xr("xr-kub", "X-Ray KUB", "XR KUB", "xr-kub", ["AP supine"], "KUB", 350),
    xr("xr-abd-erect", "X-Ray Abdomen Erect", "XR ABD ERECT", "xr-abdomen", ["Erect"], "Abdomen", 350),
    xr("xr-abd-supine", "X-Ray Abdomen Supine", "XR ABD SUPINE", "xr-abdomen", ["Supine"], "Abdomen", 350),
    xr("xr-abd-both", "X-Ray Abdomen Erect & Supine", "XR ABD E+S", "xr-abdomen", ["Erect", "Supine"], "Abdomen", 600),
    xr("xr-other", "X-Ray (Other Part)", "XR OTHER", "xr-generic", [], "", 350),

    us("usg-abdomen", "USG Whole Abdomen", "USG W/A", "usg-abdomen", "Abdomen & pelvis", 1000),
    us("usg-upper-abdomen", "USG Upper Abdomen", "USG U/A", "usg-upper-abdomen", "Upper abdomen", 800),
    us("usg-kub", "USG KUB", "USG KUB", "usg-kub", "Kidneys, ureters, bladder", 800),
    us("usg-kub-pvr", "USG KUB with PVR", "USG KUB+PVR", "usg-kub", "Kidneys, ureters, bladder", 900),
    us("usg-pelvis-male", "USG Pelvis (Male) / Prostate", "USG PELVIS M", "usg-pelvis-male", "Pelvis / prostate", 800),
    us("usg-pelvis-female", "USG Pelvis (Female)", "USG PELVIS F", "usg-pelvis-female", "Pelvis", 800, { pcpndt: true }),
    us("usg-tvs", "USG Transvaginal (TVS)", "USG TVS", "usg-tvs", "Pelvis (transvaginal)", 1200, { pcpndt: true }),
    us("usg-ob-early", "USG Obstetric Early Pregnancy (Dating / Viability)", "USG OBS EARLY", "usg-ob-early", "Gravid uterus", 900, { pcpndt: true }),
    us("usg-ob-nt", "USG NT Scan (11-13+6 weeks)", "USG NT", "usg-ob-nt", "Gravid uterus", 1800, { pcpndt: true }),
    us("usg-ob-anomaly", "USG Anomaly Scan (Level II, 18-22 weeks)", "USG ANOMALY", "usg-ob-anomaly", "Gravid uterus", 2500, { pcpndt: true }),
    us("usg-ob-growth", "USG Obstetric Growth & Wellbeing", "USG OBS GROWTH", "usg-ob-growth", "Gravid uterus", 1000, { pcpndt: true }),
    us("usg-ob-doppler", "USG Obstetric Doppler", "USG OBS DOPPLER", "usg-ob-doppler", "Gravid uterus", 2000, { pcpndt: true }),
    us("usg-follicular", "USG Follicular Study (Serial)", "USG FOLLICULAR", "usg-follicular", "Ovaries", 2000, { pcpndt: true }),
    us("usg-thyroid", "USG Thyroid / Neck", "USG THYROID", "usg-thyroid", "Thyroid & neck", 1000),
    us("usg-breast", "USG Breast (Bilateral)", "USG BREAST", "usg-breast", "Both breasts & axillae", 1200),
    us("usg-scrotum", "USG Scrotum with Doppler", "USG SCROTUM", "usg-scrotum", "Scrotum", 1200),
    us("usg-soft-tissue", "USG Soft Tissue / Local Part", "USG SOFT TISSUE", "usg-soft-tissue", "", 900),
    us("usg-doppler-carotid", "Carotid Doppler", "DOPPLER CAROTID", "usg-doppler-carotid", "Carotid & vertebral arteries", 2500),
    us("usg-doppler-venous", "Venous Doppler Lower Limb (Single Limb)", "DOPPLER VENOUS LL", "usg-doppler-venous", "Lower limb veins", 2500),
    us("usg-doppler-arterial", "Arterial Doppler Lower Limb (Single Limb)", "DOPPLER ARTERIAL LL", "usg-doppler-arterial", "Lower limb arteries", 2500),
    us("usg-other", "USG (Other Part)", "USG OTHER", "usg-generic", "", 900),
].map((s, i) => ({ pcpndt: false, ...s, order: i + 1 }));

/* =============================================================== phrases */
/*
 * Typed as ;shortcut inside any section (or picked from the phrase list).
 * Placeholders like ___ are left for the radiologist to complete.
 */
const ph = (shortcut, title, modality, tag, html) => ({ shortcut, title, modality, tag, html });

export const STARTER_PHRASES = [
    // general
    ph("nad", "No abnormality detected", "ANY", "impression", p("No significant abnormality is detected.")),
    ph("cc", "Clinical correlation", "ANY", "advice", p("Kindly correlate clinically and with other investigations.")),
    ph("fu", "Follow-up suggested", "ANY", "advice", p("Follow-up imaging after ___ weeks is suggested.")),
    ph("ct", "Further evaluation - CT", "ANY", "advice", p("Further evaluation with contrast-enhanced CT is suggested.")),
    ph("mri", "Further evaluation - MRI", "ANY", "advice", p("Further evaluation with MRI is suggested.")),

    // X-ray chest
    ph("cons", "Consolidation", "XRAY", "lungs", p("Homogeneous opacity with air bronchogram is seen in the ___ zone of the ___ lung, suggestive of consolidation.")),
    ph("eff", "Pleural effusion", "XRAY", "pleura", p("Homogeneous opacity with a meniscus sign obliterating the ___ costophrenic angle, suggestive of ___ pleural effusion.")),
    ph("ptx", "Pneumothorax", "XRAY", "pleura", p("Hyperlucent ___ hemithorax with absent lung markings beyond a visible pleural line, suggestive of pneumothorax.")),
    ph("cm", "Cardiomegaly", "XRAY", "heart", p("Cardiac silhouette is enlarged (CT ratio ___), suggestive of cardiomegaly.")),
    ph("bm", "Prominent bronchovascular markings", "XRAY", "lungs", p("Prominent bronchovascular markings are seen in both lung fields, which may be seen with bronchitis.")),
    ph("fib", "Fibrocavitary / Koch's", "XRAY", "lungs", p("Fibrocavitary / fibrotic opacities are seen in the ___ upper zone with volume loss. Possibility of pulmonary Koch's (active / sequelae) is to be considered. Sputum examination is suggested.")),
    ph("cop", "COPD changes", "XRAY", "lungs", p("Both lung fields are hyperinflated with flattened domes of the diaphragm and a tubular heart, suggestive of COPD changes.")),

    // X-ray musculoskeletal
    ph("fx", "Fracture", "XRAY", "bones", p("A ___ fracture is seen involving the ___ of the ___, with ___ displacement / angulation.")),
    ph("oa", "Osteoarthritis knee", "XRAY", "joints", p("Reduced medial tibiofemoral joint space with marginal osteophytes and subchondral sclerosis, suggestive of osteoarthritis (Kellgren-Lawrence grade ___).")),
    ph("sp", "Spondylosis", "XRAY", "discs", p("Marginal osteophytes are seen at ___ with reduced disc space at ___, suggestive of spondylosis.")),
    ph("cerv", "Cervical spondylosis with loss of lordosis", "XRAY", "alignment", p("Straightening of the cervical lordosis, likely due to muscle spasm.")),
    ph("lis", "Listhesis", "XRAY", "alignment", p("Grade ___ anterolisthesis of ___ over ___ is seen.")),
    ph("osteop", "Osteopenia", "XRAY", "bones", p("Generalised reduction in bone density, suggestive of osteopenia.")),

    // X-ray PNS / neck / abdomen
    ph("sin", "Maxillary sinusitis", "XRAY", "maxillary", p("Haziness / mucosal thickening of the ___ maxillary sinus, suggestive of sinusitis.")),
    ph("dns", "Deviated nasal septum", "XRAY", "septum", p("Nasal septum is deviated to the ___.")),
    ph("adn", "Adenoid hypertrophy", "XRAY", "nasopharynx", p("Soft-tissue thickening in the posterior nasopharynx narrowing the airway (adenoid-nasopharyngeal ratio ___), suggestive of adenoid hypertrophy.")),
    ph("obs", "Intestinal obstruction", "XRAY", "bowel", p("Multiple dilated bowel loops with air-fluid levels are seen, suggestive of intestinal obstruction.")),
    ph("pneumo", "Pneumoperitoneum", "XRAY", "freegas", p("Free gas is seen under the ___ dome of the diaphragm, suggestive of pneumoperitoneum (hollow viscus perforation).")),
    ph("stone", "Radio-opaque calculus", "XRAY", "calculi", p("A radio-opaque shadow measuring ___ mm is seen in the ___ region, likely a calculus.")),

    // USG abdomen
    ph("fl1", "Fatty liver grade I", "USG", "liver", p("Liver shows a mild diffuse increase in echogenicity with normal visualisation of the diaphragm and intrahepatic vessel walls - Grade I fatty infiltration.")),
    ph("fl2", "Fatty liver grade II", "USG", "liver", p("Liver shows a moderate diffuse increase in echogenicity with slightly impaired visualisation of the intrahepatic vessels and diaphragm - Grade II fatty infiltration.")),
    ph("fl3", "Fatty liver grade III", "USG", "liver", p("Liver shows a marked increase in echogenicity with poor visualisation of the intrahepatic vessel walls, diaphragm and posterior right lobe - Grade III fatty infiltration.")),
    ph("hm", "Hepatomegaly", "USG", "liver", p("Liver is enlarged in size (span ___ cm) with normal echotexture.")),
    ph("gs", "Cholelithiasis", "USG", "gb", p("Gall bladder shows a mobile echogenic focus with posterior acoustic shadowing measuring ___ mm, suggestive of cholelithiasis. Wall thickness is normal.")),
    ph("sludge", "GB sludge", "USG", "gb", p("Dependent echogenic sludge is seen in the gall bladder.")),
    ph("chole", "Cholecystitis", "USG", "gb", p("Gall bladder wall is thickened (___ mm) with pericholecystic fluid and a positive sonographic Murphy's sign, suggestive of acute cholecystitis.")),
    ph("splm", "Splenomegaly", "USG", "spleen", p("Spleen is enlarged in size (___ cm) with normal echotexture - splenomegaly.")),
    ph("rc", "Renal calculus", "USG", "kidneys", p("An echogenic focus with posterior acoustic shadowing measuring ___ mm is seen in the ___ calyx of the ___ kidney, suggestive of renal calculus. No hydronephrosis.")),
    ph("hn", "Hydronephrosis", "USG", "kidneys", p("___ kidney shows mild / moderate / severe dilatation of the pelvicalyceal system - hydronephrosis, with ___ hydroureter.")),
    ph("uvj", "VUJ calculus", "USG", "ureters", p("A calculus measuring ___ mm is seen at the ___ vesicoureteric junction with proximal hydroureteronephrosis.")),
    ph("rcy", "Simple renal cyst", "USG", "kidneys", p("A well-defined anechoic cyst with posterior acoustic enhancement measuring ___ cm is seen in the ___ pole of the ___ kidney - simple cortical cyst (Bosniak I).")),
    ph("mrd", "Medical renal disease", "USG", "kidneys", p("Both kidneys show increased cortical echogenicity with poor corticomedullary differentiation, suggestive of medical renal disease. Kindly correlate with renal function tests.")),
    ph("bph", "Prostatomegaly", "USG", "prostate", p("Prostate is enlarged in size (volume ___ cc) with homogeneous echotexture - prostatomegaly. Post-void residue is ___ ml.")),
    ph("cyst", "Cystitis", "USG", "bladder", p("Urinary bladder wall is diffusely thickened with internal echoes, which may represent cystitis. Urine examination is suggested.")),
    ph("app", "Appendicitis", "USG", "fluid", p("A non-compressible, blind-ending tubular structure measuring ___ mm in diameter is seen in the right iliac fossa with surrounding inflammation, suggestive of acute appendicitis.")),
    ph("ascites", "Ascites", "USG", "fluid", p("Mild / moderate / gross free fluid is seen in the peritoneal cavity - ascites.")),

    // USG gynaecology
    ph("fibroid", "Fibroid", "USG", "uterus", p("A well-defined hypoechoic lesion measuring ___ cm is seen in the ___ wall of the uterus (FIGO type ___), suggestive of a fibroid.")),
    ph("adeno", "Adenomyosis", "USG", "uterus", p("Uterus is bulky with heterogeneous myometrial echotexture, asymmetric wall thickening and an ill-defined junctional zone, suggestive of adenomyosis.")),
    ph("pcom", "Polycystic ovarian morphology", "USG", "ovaries", p("Both ovaries are bulky (volume ___ ml right, ___ ml left) with multiple peripherally arranged follicles and echogenic stroma - polycystic ovarian morphology. Kindly correlate clinically and hormonally (Rotterdam / 2023 International PCOS guideline).")),
    ph("hcyst", "Haemorrhagic cyst", "USG", "ovaries", p("A cyst with reticular internal echoes and no internal vascularity measuring ___ cm is seen in the ___ ovary, likely a haemorrhagic cyst. Follow-up after the next menstrual cycle is suggested.")),
    ph("endo", "Endometrioma", "USG", "ovaries", p("A unilocular cyst with homogeneous low-level (ground-glass) echoes measuring ___ cm is seen in the ___ ovary, suggestive of an endometrioma.")),
    ph("ett", "Thickened endometrium", "USG", "uterus", p("Endometrium is thickened (___ mm). Kindly correlate with the phase of the menstrual cycle / clinical history.")),

    // USG obstetric (no fetal sex anywhere)
    ph("slip", "Single live intrauterine pregnancy", "USG", "impression", p("Single live intrauterine pregnancy of ___ weeks ___ days by ___.")),
    ph("twin", "Twin pregnancy", "USG", "impression", p("Twin live intrauterine pregnancy (___chorionic, ___amniotic) of ___ weeks ___ days.")),
    ph("oligo", "Oligohydramnios", "USG", "liquor", p("Liquor is reduced (AFI ___ cm) - oligohydramnios.")),
    ph("poly", "Polyhydramnios", "USG", "liquor", p("Liquor is increased (AFI ___ cm) - polyhydramnios.")),
    ph("lyp", "Low-lying placenta", "USG", "placenta", p("Placenta is low-lying, its lower edge ___ mm from the internal os. Follow-up scan at 32 weeks is suggested.")),
    ph("fgr", "Growth lag", "USG", "impression", p("Fetal biometry lags behind the gestational age by ___ weeks (EFW below the ___ centile). Doppler and serial growth assessment are suggested.")),
    ph("cord", "Cord around neck", "USG", "other", p("Single / double loop of umbilical cord is seen around the fetal neck.")),
    ph("mis", "Missed miscarriage", "USG", "impression", p("Intrauterine gestational sac with an embryo of CRL ___ mm without cardiac activity - suggestive of missed miscarriage. Kindly correlate clinically.")),

    // USG small parts
    ph("goitre", "Diffuse goitre", "USG", "rlobe", p("Both lobes of the thyroid are diffusely enlarged with heterogeneous echotexture.")),
    ph("thyr", "Thyroiditis", "USG", "vascularity", p("Thyroid shows diffusely heterogeneous, coarse echotexture with increased vascularity, which may be seen in thyroiditis. Kindly correlate with thyroid function and antibody tests.")),
    ph("fa", "Fibroadenoma", "USG", "right", p("A well-circumscribed, oval, parallel, hypoechoic lesion measuring ___ cm is seen at the ___ o'clock position of the ___ breast, ___ cm from the nipple, likely a fibroadenoma.")),
    ph("hyd", "Hydrocele", "USG", "sac", p("Anechoic fluid collection is seen around the ___ testis - hydrocele.")),
    ph("vari", "Varicocele", "USG", "cord", p("Dilated veins of the ___ pampiniform plexus (max. ___ mm) with reflux on Valsalva - varicocele (grade ___).")),
    ph("lipoma", "Lipoma", "USG", "findings", p("A well-defined, compressible, iso- to hyperechoic lesion with internal echogenic striations and no significant vascularity measuring ___ cm is seen in the subcutaneous plane, likely a lipoma.")),
    ph("dvt", "Deep vein thrombosis", "USG", "deep", p("___ vein is non-compressible and distended with echogenic intraluminal thrombus and absent colour flow - deep vein thrombosis.")),
    ph("vv", "Varicose veins", "USG", "superficial", p("Saphenofemoral junction is incompetent with reflux of ___ s on Valsalva. GSV is dilated (___ mm) with tortuous varicosities.")),
].map((x, i) => ({ ...x, order: i + 1 }));

/* ------------------------------------------------------------ helpers */

export const getStarterTemplate = (key) => STARTER_TEMPLATES.find((t) => t.key === key) || null;
export const getStarterStudy = (key) => STARTER_STUDIES.find((s) => s.key === key) || null;
