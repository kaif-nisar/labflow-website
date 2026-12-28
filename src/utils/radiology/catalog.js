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

import { buildExtraTemplates } from "./catalogTemplatesExtra.js";
import { buildStudyTemplates } from "./catalogTemplatesStudy.js";

// 1: X-Ray and ultrasound studies.
// 2: + CT, MRI, mammography, DEXA, nuclear medicine, contrast X-ray studies,
//    more ultrasound / Doppler, and other names (aliases) on every study.
// 3: one template per examination, separate right / left kidney, CBD and
//    portal vein sections; templates open with their normal text filled in.
export const CATALOG_VERSION = 3;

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
    finding("liver", "Liver", "Liver is normal in size, outline and echotexture. No focal solid or cystic lesion is seen. Intrahepatic biliary radicles are not dilated. Intrahepatic portal radicles and hepatic veins are normal.", {
        measurements: [m("liverSpan", "Liver span (MCL)", "cm", { group: "Liver", max: 15.5, normal: "< 15.5 cm" })],
    });

const gbSection = () =>
    finding("gb", "Gall bladder", "Gall bladder is well distended. Wall thickness is normal. No calculus, sludge or polyp is seen. No pericholecystic fluid.", {
        measurements: [m("gbWall", "GB wall thickness", "mm", { group: "Gall bladder", max: 3, normal: "<= 3 mm" })],
    });

const biliarySections = () => [
    finding("cbd", "Common bile duct", "Common bile duct is normal in calibre. No intraluminal calculus is seen in the visualised part.", {
        measurements: [m("cbd", "CBD diameter", "mm", { group: "CBD", max: 6, normal: "<= 6 mm (more after 60 y / cholecystectomy)" })],
    }),
    finding("pv", "Portal vein", "Portal vein is normal in calibre.", {
        measurements: [m("pv", "Portal vein diameter", "mm", { group: "Portal vein", max: 13, normal: "<= 13 mm" })],
    }),
];

const pancreasSection = () =>
    finding("pancreas", "Pancreas", "Visualised pancreas is normal in size and echotexture. No focal lesion is seen. Pancreatic duct is not dilated. No peripancreatic collection.");

const spleenSection = () =>
    finding("spleen", "Spleen", "Spleen is normal in size and echotexture. No focal lesion.", {
        measurements: [m("spleen", "Spleen length", "cm", { group: "Spleen", max: 12, normal: "<= 12 cm" })],
    });

const kidneySide = (side, k) =>
    finding(`${k}kidney`, `${side} kidney`, `${side} kidney is normal in size, shape and position. Cortical echogenicity is normal and corticomedullary differentiation is maintained. No calculus or hydronephrosis is seen. No focal lesion or perinephric collection.`, {
        measurements: [
            m(`${k}kL`, `${side} kidney length`, "cm", { group: `${side} kidney`, min: 9, max: 12.5, normal: "9 - 12.5 cm" }),
            m(`${k}kW`, `${side} kidney width`, "cm", { group: `${side} kidney`, normal: "4 - 6 cm" }),
            m(`${k}kP`, `${side} parenchymal thickness`, "mm", { group: `${side} kidney`, min: 12, normal: ">= 12 mm" }),
        ],
    });
const kidneySections = () => [kidneySide("Right", "r"), kidneySide("Left", "l")];

const uretersSection = () => finding("ureters", "Ureters", "Ureters are not dilated.");

const bladderSection = (withPvr = true) =>
    finding("bladder", "Urinary bladder", "Urinary bladder is well distended with smooth margins and normal wall thickness. No calculus or mass is seen.", {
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
            ...biliarySections(),
            pancreasSection(),
            spleenSection(),
            ...kidneySections(),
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
            ...biliarySections(),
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
            ...kidneySections(),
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

const EXTRA_TEMPLATES = buildExtraTemplates({
    p, history, technique, comparison, finding, impression, advice, m, vol, obSection,
    kidneySections, uretersSection, bladderSection, prostateSection, uterusSection, ovariesSection, freeFluid,
});

const STUDY_TEMPLATES = buildStudyTemplates({
    p, history, technique, comparison, finding, impression, advice, m,
    kidneySections, uretersSection, bladderSection, prostateSection,
});

// catalogue version 1 templates first, so their order numbers never change
export const STARTER_TEMPLATES = [
    ...XRAY_TEMPLATES,
    ...USG_TEMPLATES,
    ...EXTRA_TEMPLATES.XRAY,
    ...EXTRA_TEMPLATES.USG,
    ...EXTRA_TEMPLATES.CT,
    ...EXTRA_TEMPLATES.MRI,
    ...EXTRA_TEMPLATES.MAMMO,
    ...EXTRA_TEMPLATES.DEXA,
    ...EXTRA_TEMPLATES.OTHER,
    ...STUDY_TEMPLATES.XRAY,
    ...STUDY_TEMPLATES.USG,
    ...STUDY_TEMPLATES.CT,
    ...STUDY_TEMPLATES.MRI,
    ...STUDY_TEMPLATES.MAMMO,
    ...STUDY_TEMPLATES.OTHER,
].map((t, i) => ({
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
 * and other names. Prices are a mid-range guide for Indian diagnostic
 * centres (single X-ray view ~ 250-350, two views ~ 400-600, routine USG
 * ~ 800-1500, anomaly / Doppler 1800-3500, CT 2000-9000, MRI 5000-12000).
 * Edit them before or after installing.
 *
 * "aliases" are the other names a study is asked for at the counter. They
 * are saved on the test ("Other names") and the booking search finds the
 * study by any of them. Keys never change: installed tests are matched by key.
 */
const xr = (key, name, short, template, views, bodyPart, price, aliases = [], extra = {}) => ({ key, name, short, template, modality: "XRAY", views, bodyPart, price, aliases, ...extra });
const us = (key, name, short, template, bodyPart, price, aliases = [], extra = {}) => ({ key, name, short, template, modality: "USG", views: [], bodyPart, price, aliases, ...extra });
const ct = (key, name, short, template, views, bodyPart, price, aliases = [], extra = {}) => ({ key, name, short, template, modality: "CT", views, bodyPart, price, aliases, ...extra });
const mr = (key, name, short, template, views, bodyPart, price, aliases = [], extra = {}) => ({ key, name, short, template, modality: "MRI", views, bodyPart, price, aliases, ...extra });
const mg = (key, name, short, views, price, aliases = [], template = "mammo") => ({ key, name, short, template, modality: "MAMMO", views, bodyPart: "Breasts", price, aliases });
const dx = (key, name, short, template, views, bodyPart, price, aliases = []) => ({ key, name, short, template, modality: "DEXA", views, bodyPart, price, aliases });
const nm = (key, name, short, bodyPart, price, aliases = []) => ({ key, name, short, template: key, modality: "OTHER", views: [], bodyPart, price, aliases });

const PLAIN = ["Plain"];
const PLAIN_CONTRAST = ["Plain", "Contrast"];

export const STARTER_STUDIES = [
    /* ------------------------------------------------------------ X-Ray */
    // chest
    xr("xr-chest-pa", "X-Ray Chest PA View", "CXR PA", "xr-chest", ["PA"], "Chest", 300, ["Chest X-Ray", "CXR", "Chest radiograph", "Chest PA view"]),
    xr("xr-chest-ap", "X-Ray Chest AP View", "CXR AP", "xr-chest", ["AP"], "Chest", 300, ["Chest X-Ray AP", "Portable chest X-Ray", "Bedside chest X-Ray"]),
    xr("xr-chest-lat", "X-Ray Chest Lateral View", "CXR LAT", "xr-chest", ["Lateral"], "Chest", 300, ["Chest lateral X-Ray"]),
    xr("xr-chest-pa-lat", "X-Ray Chest PA & Lateral", "CXR PA+LAT", "xr-chest", ["PA", "Lateral"], "Chest", 500, ["Chest X-Ray two views", "Chest PA and lateral"]),
    xr("xr-chest-lordotic", "X-Ray Chest Lordotic View", "CXR LORDOTIC", "xr-chest", ["Lordotic"], "Chest", 350, ["Apical lordotic view", "Apical view chest"]),
    xr("xr-chest-decubitus", "X-Ray Chest Lateral Decubitus View", "CXR DECUB", "xr-chest", ["Lateral decubitus"], "Chest", 350, ["Decubitus view", "Pleural effusion view"]),
    xr("xr-ribs", "X-Ray Ribs (AP & Oblique)", "XR RIBS", "xr-ribs", ["AP", "Oblique"], "Ribs", 450, ["Rib cage X-Ray", "Chest wall X-Ray", "Rib fracture X-Ray"]),
    xr("xr-sternum", "X-Ray Sternum Lateral", "XR STERNUM", "xr-sternum", ["Lateral", "Oblique"], "Sternum", 350, ["Sternum X-Ray"]),
    // head & neck
    xr("xr-skull", "X-Ray Skull AP & Lateral", "XR SKULL", "xr-skull", ["AP", "Lateral"], "Skull", 500, ["Skull X-Ray", "Head X-Ray"]),
    xr("xr-skull-townes", "X-Ray Skull Towne's View", "XR SKULL TOWNE", "xr-skull", ["Towne's"], "Skull", 350, ["Towne view", "Occipital view"]),
    xr("xr-pns", "X-Ray PNS (Waters View)", "XR PNS", "xr-pns", ["Waters (OM)"], "Paranasal sinuses", 300, ["Sinus X-Ray", "PNS OM view", "Waters view", "Paranasal sinus X-Ray"]),
    xr("xr-pns-caldwell", "X-Ray PNS Caldwell (OF) View", "XR PNS OF", "xr-pns", ["Caldwell (OF)"], "Paranasal sinuses", 300, ["Caldwell view", "Frontal sinus view"]),
    xr("xr-pns-2v", "X-Ray PNS Waters & Caldwell Views", "XR PNS 2V", "xr-pns", ["Waters + Caldwell"], "Paranasal sinuses", 500, ["PNS two views", "Sinus series"]),
    xr("xr-nasal", "X-Ray Nasal Bones Lateral", "XR NASAL", "xr-nasal", ["Lateral"], "Nasal bones", 300, ["Nose X-Ray", "Nasal bone fracture X-Ray"]),
    xr("xr-face", "X-Ray Facial Bones (OM Views)", "XR FACE", "xr-facial", ["OM 15°", "OM 30°"], "Facial bones", 450, ["Face X-Ray", "Zygoma X-Ray", "Maxilla X-Ray"]),
    xr("xr-mandible", "X-Ray Mandible PA & Oblique", "XR MANDIBLE", "xr-mandible", ["PA", "Lateral oblique"], "Mandible", 450, ["Jaw X-Ray", "Lower jaw X-Ray"]),
    xr("xr-tmj", "X-Ray TM Joints (Open & Closed Mouth)", "XR TMJ", "xr-tmj", ["Open + Closed mouth"], "TM joints", 500, ["TMJ X-Ray", "Jaw joint X-Ray"]),
    xr("xr-mastoid", "X-Ray Mastoids (Schuller's View)", "XR MASTOID", "xr-mastoid", ["Schuller's"], "Mastoids", 450, ["Mastoid X-Ray", "Ear X-Ray", "Schuller view", "Law's view"]),
    xr("xr-orbit", "X-Ray Orbits PA", "XR ORBIT", "xr-orbit", ["PA"], "Orbits", 350, ["Orbit X-Ray", "Eye X-Ray", "Foreign body eye X-Ray"]),
    xr("xr-neck-soft", "X-Ray Soft Tissue Neck Lateral", "XR STN", "xr-neck-soft", ["Lateral"], "Neck", 300, ["Neck X-Ray", "STN lateral", "Neck soft tissue X-Ray", "Foreign body neck X-Ray"]),
    xr("xr-nasopharynx", "X-Ray Nasopharynx Lateral (Adenoids)", "XR ADENOID", "xr-neck-soft", ["Lateral"], "Nasopharynx", 300, ["Adenoid X-Ray", "Adenoids lateral view", "Nasopharynx X-Ray"]),
    // dental
    xr("xr-opg", "OPG (Orthopantomogram)", "OPG", "xr-opg", ["Panoramic (OPG)"], "Teeth & jaws", 400, ["Orthopantomogram", "Dental panoramic X-Ray", "Full mouth X-Ray", "Panoramic X-Ray", "Teeth X-Ray"]),
    xr("xr-ceph", "X-Ray Lateral Cephalogram", "CEPH", "xr-ceph", ["Lateral cephalogram"], "Skull (dental)", 450, ["Lateral ceph", "Cephalometric X-Ray", "Orthodontic X-Ray"]),
    xr("xr-iopa", "IOPA Dental X-Ray (per film)", "IOPA", "xr-iopa", ["IOPA"], "Tooth", 150, ["Intraoral periapical X-Ray", "Dental X-Ray", "RVG", "Tooth X-Ray"]),
    // spine
    xr("xr-cspine", "X-Ray Cervical Spine AP & Lateral", "XR C-SPINE", "xr-cspine", ["AP", "Lateral"], "Cervical spine", 500, ["C-spine X-Ray", "Neck spine X-Ray", "Cervical X-Ray", "Gardan X-Ray"]),
    xr("xr-cspine-oblique", "X-Ray Cervical Spine Oblique Views", "XR C-SPINE OBL", "xr-cspine", ["Oblique"], "Cervical spine", 500, ["Cervical foramina view", "C-spine oblique"]),
    xr("xr-cspine-flex", "X-Ray Cervical Spine Flexion & Extension", "XR C-SPINE F/E", "xr-cspine", ["Flexion + Extension"], "Cervical spine", 600, ["Cervical dynamic views", "C-spine instability views"]),
    xr("xr-dspine", "X-Ray Dorsal Spine AP & Lateral", "XR D-SPINE", "xr-dspine", ["AP", "Lateral"], "Dorsal spine", 500, ["Thoracic spine X-Ray", "D-spine X-Ray", "Upper back X-Ray"]),
    xr("xr-dlspine", "X-Ray Dorsolumbar Spine AP & Lateral", "XR DL-SPINE", "xr-dlspine", ["AP", "Lateral"], "Dorsolumbar spine", 600, ["DL spine X-Ray", "Thoracolumbar spine X-Ray"]),
    xr("xr-lspine", "X-Ray Lumbosacral Spine AP & Lateral", "XR LS-SPINE", "xr-lspine", ["AP", "Lateral"], "Lumbosacral spine", 500, ["LS spine X-Ray", "Lumbar spine X-Ray", "Lower back X-Ray", "Kamar X-Ray", "Back X-Ray"]),
    xr("xr-lspine-flex", "X-Ray LS Spine Flexion & Extension", "XR LS-SPINE F/E", "xr-lspine", ["Flexion + Extension"], "Lumbosacral spine", 600, ["Lumbar dynamic views", "LS spine instability views"]),
    xr("xr-lspine-oblique", "X-Ray LS Spine Oblique Views", "XR LS-SPINE OBL", "xr-lspine", ["Oblique"], "Lumbosacral spine", 500, ["Pars view", "Scotty dog view", "Lumbar oblique"]),
    xr("xr-sacrum", "X-Ray Sacrum & Coccyx AP & Lateral", "XR SACRUM", "xr-sacrum", ["AP", "Lateral"], "Sacrum / coccyx", 500, ["Coccyx X-Ray", "Tailbone X-Ray", "Sacrum X-Ray"]),
    xr("xr-si", "X-Ray SI Joints AP", "XR SI JOINTS", "xr-si", ["AP Pelvis"], "Sacroiliac joints", 350, ["Sacroiliac joints X-Ray", "SI joint X-Ray", "Sacroiliitis X-Ray"]),
    xr("xr-whole-spine", "X-Ray Whole Spine Standing AP & Lateral (Scoliosis)", "XR WHOLE SPINE", "xr-whole-spine", ["Standing AP + Lateral"], "Whole spine", 1200, ["Scoliosis X-Ray", "Full spine X-Ray", "Whole spine X-Ray", "Scanogram spine"]),
    // pelvis & lower limb
    xr("xr-pelvis", "X-Ray Pelvis AP", "XR PELVIS", "xr-pelvis", ["AP Pelvis"], "Pelvis", 350, ["Pelvis X-Ray", "Pelvic bones X-Ray", "Hip bones X-Ray"]),
    xr("xr-hip", "X-Ray Hip AP & Lateral", "XR HIP", "xr-hip", ["AP", "Lateral"], "Hip", 450, ["Hip joint X-Ray", "Kulha X-Ray"]),
    xr("xr-hips-both", "X-Ray Both Hips AP", "XR B/L HIPS", "xr-hip", ["AP both hips"], "Both hips", 400, ["Bilateral hips X-Ray", "B/L hip X-Ray"]),
    xr("xr-hip-frog", "X-Ray Hip Frog-leg Lateral", "XR HIP FROG", "xr-hip", ["Frog-leg lateral"], "Hip", 350, ["Frog leg view", "Hip lateral view"]),
    xr("xr-thigh", "X-Ray Thigh (Femur) AP & Lateral", "XR FEMUR", "xr-thigh", ["AP", "Lateral"], "Thigh", 500, ["Femur X-Ray", "Thigh bone X-Ray", "Jangh X-Ray"]),
    xr("xr-knee", "X-Ray Knee AP & Lateral", "XR KNEE", "xr-knee", ["AP", "Lateral"], "Knee", 450, ["Knee joint X-Ray", "Ghutna X-Ray", "Knee X-Ray"]),
    xr("xr-knee-bilat", "X-Ray Both Knees Standing AP", "XR B/L KNEE", "xr-knee", ["AP standing"], "Both knees", 500, ["Bilateral knee standing X-Ray", "B/L knee weight bearing", "Both knee X-Ray"]),
    xr("xr-knees-bilat-lat", "X-Ray Both Knees AP & Lateral", "XR B/L KNEE AP+LAT", "xr-knee", ["AP", "Lateral"], "Both knees", 800, ["Bilateral knee AP lateral", "Both knee two views"]),
    xr("xr-knee-skyline", "X-Ray Knee Skyline (Patella) View", "XR PATELLA", "xr-patella", ["Skyline"], "Patella", 350, ["Patella X-Ray", "Sunrise view", "Merchant view", "Kneecap X-Ray"]),
    xr("xr-leg", "X-Ray Leg (Tibia-Fibula) AP & Lateral", "XR LEG", "xr-leg", ["AP", "Lateral"], "Leg", 450, ["Tibia X-Ray", "Fibula X-Ray", "Shin X-Ray", "Lower leg X-Ray"]),
    xr("xr-ankle", "X-Ray Ankle AP & Lateral", "XR ANKLE", "xr-ankle", ["AP", "Lateral"], "Ankle", 450, ["Ankle joint X-Ray", "Takhna X-Ray"]),
    xr("xr-foot", "X-Ray Foot AP & Oblique", "XR FOOT", "xr-foot", ["AP", "Oblique"], "Foot", 450, ["Foot X-Ray", "Feet X-Ray"]),
    xr("xr-feet-both", "X-Ray Both Feet AP & Oblique", "XR B/L FEET", "xr-foot", ["AP", "Oblique"], "Both feet", 800, ["Bilateral feet X-Ray"]),
    xr("xr-heel", "X-Ray Calcaneum Axial & Lateral", "XR HEEL", "xr-heel", ["Axial", "Lateral"], "Calcaneum", 450, ["Heel X-Ray", "Calcaneus X-Ray", "Heel spur X-Ray", "Edi X-Ray"]),
    xr("xr-toes", "X-Ray Toes AP & Oblique", "XR TOES", "xr-toes", ["AP", "Oblique"], "Toes", 350, ["Toe X-Ray", "Great toe X-Ray"]),
    xr("xr-long-leg", "X-Ray Long Leg Standing (Scanogram)", "XR LONG LEG", "xr-long-leg", ["Standing AP"], "Both lower limbs", 1000, ["Scanogram", "Full leg length X-Ray", "Lower limb alignment X-Ray", "Hip to ankle X-Ray"]),
    // upper limb
    xr("xr-shoulder", "X-Ray Shoulder AP", "XR SHOULDER", "xr-shoulder", ["AP"], "Shoulder", 350, ["Shoulder joint X-Ray", "Kandha X-Ray"]),
    xr("xr-shoulder-2v", "X-Ray Shoulder AP & Axial", "XR SHOULDER 2V", "xr-shoulder", ["AP", "Axial"], "Shoulder", 450, ["Shoulder two views", "Shoulder axial view"]),
    xr("xr-clavicle", "X-Ray Clavicle AP", "XR CLAVICLE", "xr-clavicle", ["AP"], "Clavicle", 350, ["Collar bone X-Ray", "Clavicle X-Ray"]),
    xr("xr-scapula", "X-Ray Scapula AP & Lateral", "XR SCAPULA", "xr-scapula", ["AP", "Lateral"], "Scapula", 450, ["Shoulder blade X-Ray"]),
    xr("xr-arm", "X-Ray Arm (Humerus) AP & Lateral", "XR HUMERUS", "xr-arm", ["AP", "Lateral"], "Arm", 450, ["Humerus X-Ray", "Upper arm X-Ray"]),
    xr("xr-elbow", "X-Ray Elbow AP & Lateral", "XR ELBOW", "xr-elbow", ["AP", "Lateral"], "Elbow", 450, ["Elbow joint X-Ray", "Kohni X-Ray"]),
    xr("xr-forearm", "X-Ray Forearm AP & Lateral", "XR FOREARM", "xr-forearm", ["AP", "Lateral"], "Forearm", 450, ["Radius ulna X-Ray", "Forearm X-Ray"]),
    xr("xr-wrist", "X-Ray Wrist AP & Lateral", "XR WRIST", "xr-wrist", ["AP", "Lateral"], "Wrist", 450, ["Wrist joint X-Ray", "Kalai X-Ray"]),
    xr("xr-scaphoid", "X-Ray Scaphoid Views", "XR SCAPHOID", "xr-scaphoid", ["PA ulnar deviation", "Oblique", "Lateral"], "Scaphoid", 500, ["Scaphoid series", "Wrist scaphoid X-Ray"]),
    xr("xr-hand", "X-Ray Hand AP & Oblique", "XR HAND", "xr-hand", ["AP", "Oblique"], "Hand", 450, ["Hand X-Ray", "Haath X-Ray", "Palm X-Ray"]),
    xr("xr-hands-both", "X-Ray Both Hands AP", "XR B/L HANDS", "xr-hand", ["AP"], "Both hands", 500, ["Bilateral hands X-Ray", "Rheumatoid hands X-Ray"]),
    xr("xr-fingers", "X-Ray Finger / Thumb AP & Lateral", "XR FINGER", "xr-finger", ["AP", "Lateral"], "Finger", 300, ["Finger X-Ray", "Thumb X-Ray", "Ungli X-Ray"]),
    xr("xr-bone-age", "X-Ray Bone Age (Left Hand & Wrist)", "XR BONE AGE", "xr-bone-age", ["PA left hand & wrist"], "Left hand & wrist", 450, ["Bone age", "Skeletal age", "Greulich Pyle"]),
    // abdomen
    xr("xr-kub", "X-Ray KUB", "XR KUB", "xr-kub", ["AP supine"], "KUB", 350, ["KUB X-Ray", "Stone X-Ray", "Pathri X-Ray", "Plain X-Ray KUB", "Kidney X-Ray"]),
    xr("xr-abd-erect", "X-Ray Abdomen Erect", "XR ABD ERECT", "xr-abdomen", ["Erect"], "Abdomen", 350, ["Abdomen standing X-Ray", "Erect abdomen", "Plain abdomen X-Ray"]),
    xr("xr-abd-supine", "X-Ray Abdomen Supine", "XR ABD SUPINE", "xr-abdomen", ["Supine"], "Abdomen", 350, ["Abdomen lying X-Ray", "Plain abdomen supine"]),
    xr("xr-abd-both", "X-Ray Abdomen Erect & Supine", "XR ABD E+S", "xr-abdomen", ["Erect", "Supine"], "Abdomen", 600, ["Abdomen two views", "Acute abdomen series", "Obstruction series"]),
    xr("xr-babygram", "X-Ray Babygram (Infant Chest & Abdomen)", "XR BABYGRAM", "xr-babygram", ["AP"], "Chest & abdomen (infant)", 450, ["Babygram", "Infantogram", "Newborn X-Ray"]),
    xr("xr-skeletal-survey", "X-Ray Skeletal Survey", "XR SKELETAL SURVEY", "xr-skeletal-survey", [], "Whole skeleton", 2500, ["Bone survey", "Metastatic survey", "Myeloma survey"]),
    // contrast / fluoroscopy
    xr("xr-barium-swallow", "Barium Swallow", "BA SWALLOW", "xr-barium-swallow", [], "Oesophagus", 1500, ["Ba swallow", "Esophagogram", "Oesophagus contrast study", "Barium swallow X-Ray"]),
    xr("xr-barium-meal", "Barium Meal (Upper GI Series)", "BA MEAL", "xr-barium-meal", [], "Stomach & duodenum", 1800, ["Ba meal", "Upper GI series", "UGI contrast study"]),
    xr("xr-bmft", "Barium Meal Follow Through (BMFT)", "BMFT", "xr-bmft", [], "Small bowel", 2500, ["Small bowel follow through", "SBFT", "Barium follow through"]),
    xr("xr-barium-enema", "Barium Enema", "BA ENEMA", "xr-barium-enema", [], "Colon", 2500, ["Ba enema", "Lower GI series", "Double contrast barium enema", "DCBE"]),
    xr("xr-ivp", "IVP (Intravenous Pyelogram / IVU)", "IVP", "xr-ivp", [], "Kidneys, ureters, bladder", 2500, ["IVU", "Intravenous urography", "Excretory urogram", "IVP X-Ray"]),
    xr("xr-mcu", "MCU (Micturating Cystourethrogram)", "MCU", "xr-mcu", [], "Bladder & urethra", 2500, ["MCUG", "VCUG", "Voiding cystourethrogram", "Micturating cystogram"]),
    xr("xr-rgu", "RGU (Retrograde Urethrogram)", "RGU", "xr-rgu", [], "Urethra", 2500, ["Retrograde urethrography", "Ascending urethrogram", "Urethrogram"]),
    xr("xr-rgu-mcu", "RGU + MCU", "RGU+MCU", "xr-mcu-rgu", [], "Urethra & bladder", 3500, ["Urethrogram with MCU", "RGU MCU combined"]),
    xr("xr-hsg", "HSG (Hysterosalpingography)", "HSG", "xr-hsg", [], "Uterus & fallopian tubes", 2500, ["Hysterosalpingogram", "Tubal patency test", "Fallopian tube X-Ray", "Tube test"]),
    xr("xr-fistulogram", "Fistulogram / Sinogram", "FISTULOGRAM", "xr-fistulogram", [], "Sinus / fistula tract", 2000, ["Sinogram", "Fistulography", "Sinus tract study"]),
    xr("xr-sialogram", "Sialogram", "SIALOGRAM", "xr-sialogram", [], "Salivary gland", 2000, ["Sialography", "Salivary duct X-Ray"]),
    xr("xr-tube-cholangiogram", "T-Tube Cholangiogram", "T-TUBE CHOLANGIO", "xr-tube-cholangiogram", [], "Biliary tree", 2000, ["Tube cholangiogram", "Post-op cholangiogram"]),
    xr("xr-dcg", "Dacryocystogram (DCG)", "DCG", "xr-dcg", [], "Lacrimal drainage system", 2000, ["Dacryocystography", "Tear duct X-Ray"]),
    xr("xr-loopogram", "Loopogram / Distal Colostogram", "LOOPOGRAM", "xr-loopogram", [], "Stoma / bowel", 2000, ["Distal cologram", "Colostogram", "Stoma contrast study"]),
    xr("xr-contrast-other", "Contrast Study (Other)", "CONTRAST STUDY", "xr-contrast", [], "", 2000, ["Fluoroscopy study", "Dye study"]),
    xr("xr-other", "X-Ray (Other Part)", "XR OTHER", "xr-generic", [], "", 350, ["X-Ray any part", "Radiograph"]),

    /* ------------------------------------------------------- Ultrasound */
    us("usg-abdomen", "USG Whole Abdomen", "USG W/A", "usg-abdomen", "Abdomen & pelvis", 1000, ["Whole abdomen ultrasound", "Sonography whole abdomen", "Ultrasound abdomen and pelvis", "Pet ki sonography", "Full abdomen USG"]),
    us("usg-upper-abdomen", "USG Upper Abdomen", "USG U/A", "usg-upper-abdomen", "Upper abdomen", 800, ["Upper abdomen ultrasound", "Hepatobiliary ultrasound", "Liver GB pancreas spleen ultrasound"]),
    us("usg-lower-abdomen", "USG Lower Abdomen / Pelvis", "USG L/A", "usg-lower-abdomen", "Lower abdomen & pelvis", 800, ["Lower abdomen ultrasound", "Pelvis sonography", "Lower abdomen sonography"]),
    us("usg-kub", "USG KUB", "USG KUB", "usg-kub", "Kidneys, ureters, bladder", 800, ["Kidney ultrasound", "Renal ultrasound", "KUB sonography", "Stone sonography", "Pathri ki sonography"]),
    us("usg-kub-pvr", "USG KUB with PVR", "USG KUB+PVR", "usg-kub-pvr", "Kidneys, ureters, bladder", 900, ["KUB with post void residue", "Prostate and bladder with PVR"]),
    us("usg-pelvis-male", "USG Pelvis (Male) / Prostate", "USG PELVIS M", "usg-pelvis-male", "Pelvis / prostate", 800, ["Prostate ultrasound", "Prostate sonography", "TAS prostate"]),
    us("usg-trus", "USG TRUS (Transrectal Prostate)", "USG TRUS", "usg-trus", "Prostate (transrectal)", 2000, ["Transrectal ultrasound", "TRUS prostate", "Prostate volume TRUS"]),
    us("usg-pelvis-female", "USG Pelvis (Female)", "USG PELVIS F", "usg-pelvis-female", "Pelvis", 800, ["Pelvic ultrasound", "Uterus ovary ultrasound", "TAS pelvis", "Bachedani ki sonography"], { pcpndt: true }),
    us("usg-tvs", "USG Transvaginal (TVS)", "USG TVS", "usg-tvs", "Pelvis (transvaginal)", 1200, ["Transvaginal sonography", "TVS scan", "Endovaginal ultrasound", "Internal sonography"], { pcpndt: true }),
    us("usg-ob-early", "USG Obstetric Early Pregnancy (Dating / Viability)", "USG OBS EARLY", "usg-ob-early", "Gravid uterus", 900, ["Early pregnancy scan", "Dating scan", "Viability scan", "First trimester scan", "Pregnancy confirmation scan"], { pcpndt: true }),
    us("usg-ob-nt", "USG NT Scan (11-13+6 weeks)", "USG NT", "usg-ob-nt", "Gravid uterus", 1800, ["Nuchal translucency scan", "NT NB scan", "11-14 week scan"], { pcpndt: true }),
    us("usg-ob-anomaly", "USG Anomaly Scan (Level II, 18-22 weeks)", "USG ANOMALY", "usg-ob-anomaly", "Gravid uterus", 2500, ["Level 2 scan", "Level II scan", "TIFFA", "Anatomy scan", "Targeted anomaly scan"], { pcpndt: true }),
    us("usg-ob-growth", "USG Obstetric Growth & Wellbeing", "USG OBS GROWTH", "usg-ob-growth", "Gravid uterus", 1000, ["Growth scan", "Fetal wellbeing scan", "Third trimester scan", "Pregnancy sonography", "Obstetric USG"], { pcpndt: true }),
    us("usg-ob-twin", "USG Obstetric Twin / Multiple Pregnancy", "USG OBS TWIN", "usg-ob-growth", "Gravid uterus", 1500, ["Twin pregnancy scan", "Multiple pregnancy scan"], { pcpndt: true }),
    us("usg-ob-bpp", "USG Biophysical Profile (BPP)", "USG BPP", "usg-ob-bpp", "Gravid uterus", 1200, ["BPP", "Biophysical profile", "Fetal wellbeing BPP"], { pcpndt: true }),
    us("usg-ob-doppler", "USG Obstetric Doppler", "USG OBS DOPPLER", "usg-ob-doppler", "Gravid uterus", 2000, ["Fetal Doppler", "Umbilical artery Doppler", "Pregnancy Doppler", "Obstetric colour Doppler"], { pcpndt: true }),
    us("usg-fetal-echo", "Fetal Echocardiography", "FETAL ECHO", "usg-fetal-echo", "Fetal heart", 3000, ["Fetal echo", "Fetal heart scan"], { pcpndt: true }),
    us("usg-follicular", "USG Follicular Study (Serial)", "USG FOLLICULAR", "usg-follicular", "Ovaries", 2000, ["Follicle monitoring", "Ovulation study", "Folliculometry", "Follicular monitoring"], { pcpndt: true }),
    us("usg-thyroid", "USG Thyroid / Neck", "USG THYROID", "usg-thyroid", "Thyroid & neck", 1000, ["Thyroid ultrasound", "Thyroid sonography", "Thyroid nodule scan"]),
    us("usg-neck", "USG Neck (Lymph Nodes / Salivary Glands)", "USG NECK", "usg-neck", "Neck", 1000, ["Neck ultrasound", "Neck lymph node ultrasound", "Parotid ultrasound", "Salivary gland ultrasound"]),
    us("usg-breast", "USG Breast (Bilateral)", "USG BREAST", "usg-breast", "Both breasts & axillae", 1200, ["Sonomammography", "Breast ultrasound", "Breast sonography"]),
    us("usg-breast-single", "USG Breast (Single Side)", "USG BREAST UNI", "usg-breast-single", "Breast", 800, ["Unilateral breast ultrasound", "One breast sonography"]),
    us("usg-axilla", "USG Axilla", "USG AXILLA", "usg-axilla", "Axilla", 800, ["Axillary ultrasound", "Armpit ultrasound"]),
    us("usg-scrotum", "USG Scrotum with Doppler", "USG SCROTUM", "usg-scrotum", "Scrotum", 1200, ["Testis ultrasound", "Scrotal Doppler", "Testicular Doppler", "Varicocele scan", "Hydrocele scan"]),
    us("usg-penile-doppler", "Penile Doppler", "PENILE DOPPLER", "usg-penile-doppler", "Penis", 3500, ["Penile duplex", "Erectile dysfunction Doppler"]),
    us("usg-soft-tissue", "USG Soft Tissue / Local Part", "USG SOFT TISSUE", "usg-soft-tissue", "", 900, ["Local part ultrasound", "Lump ultrasound", "Swelling ultrasound", "Small parts ultrasound"]),
    us("usg-abd-wall", "USG Abdominal Wall / Hernia", "USG HERNIA", "usg-hernia", "Abdominal wall / inguinal region", 900, ["Hernia ultrasound", "Inguinal hernia scan", "Umbilical hernia scan", "Groin ultrasound"]),
    us("usg-appendix", "USG Right Iliac Fossa (Appendix)", "USG RIF", "usg-appendix", "Right iliac fossa", 900, ["Appendix ultrasound", "Appendicitis scan", "RIF scan"]),
    us("usg-chest", "USG Chest / Pleural Cavity", "USG CHEST", "usg-chest", "Pleural cavities", 900, ["Pleural effusion ultrasound", "Chest sonography", "Lung ultrasound"]),
    us("usg-cranial", "USG Cranial (Neurosonogram)", "USG NSG", "usg-cranial", "Brain (neonate)", 1200, ["Neurosonogram", "Neonatal head ultrasound", "Cranial sonography", "Baby brain ultrasound"]),
    us("usg-infant-hip", "USG Infant Hips (DDH)", "USG DDH", "usg-infant-hip", "Both hips (infant)", 1200, ["DDH scan", "Graf hip ultrasound", "Baby hip ultrasound"]),
    us("usg-eye", "USG B-Scan (Eye / Orbit)", "USG B-SCAN", "usg-eye", "Eye / orbit", 1000, ["B scan", "Ocular ultrasound", "Eye ultrasound", "Orbit ultrasound"]),
    us("usg-msk-shoulder", "USG Shoulder (Musculoskeletal)", "USG SHOULDER", "usg-msk-shoulder", "Shoulder", 1200, ["Shoulder ultrasound", "Rotator cuff ultrasound", "Shoulder sonography"]),
    us("usg-msk-knee", "USG Knee (Musculoskeletal)", "USG KNEE", "usg-msk-knee", "Knee", 1200, ["Knee ultrasound", "Knee sonography", "Baker's cyst scan"]),
    us("usg-msk-other", "USG Musculoskeletal (Other Joint / Tendon)", "USG MSK", "usg-msk", "", 1200, ["Tendon ultrasound", "Joint ultrasound", "Achilles tendon scan", "Plantar fascia scan", "Muscle ultrasound"]),
    us("usg-guided-fnac", "USG Guided FNAC / Biopsy", "USG GUIDED FNAC", "usg-guided", "", 2000, ["Ultrasound guided FNAC", "USG guided biopsy", "Guided FNAC"]),
    us("usg-guided-aspiration", "USG Guided Aspiration / Drainage", "USG GUIDED TAP", "usg-guided", "", 2500, ["Pleural tap", "Ascitic tap", "Abscess drainage", "Pigtail insertion", "Guided aspiration"]),
    us("usg-doppler-carotid", "Carotid Doppler", "DOPPLER CAROTID", "usg-doppler-carotid", "Carotid & vertebral arteries", 2500, ["Carotid duplex", "Neck vessels Doppler", "CIMT", "Carotid artery Doppler"]),
    us("usg-doppler-venous", "Venous Doppler Lower Limb (Single Limb)", "DOPPLER VENOUS LL", "usg-doppler-venous", "Lower limb veins", 2500, ["DVT scan", "Leg vein Doppler", "Varicose veins Doppler", "Venous duplex leg"]),
    us("usg-doppler-venous-bl", "Venous Doppler Both Lower Limbs", "DOPPLER VENOUS B/L LL", "usg-doppler-venous", "Both lower limb veins", 4500, ["Bilateral leg vein Doppler", "B/L DVT scan", "Both legs varicose veins"]),
    us("usg-doppler-arterial", "Arterial Doppler Lower Limb (Single Limb)", "DOPPLER ARTERIAL LL", "usg-doppler-arterial", "Lower limb arteries", 2500, ["Leg artery Doppler", "PVD Doppler", "Peripheral arterial Doppler"]),
    us("usg-doppler-arterial-bl", "Arterial Doppler Both Lower Limbs", "DOPPLER ARTERIAL B/L LL", "usg-doppler-arterial", "Both lower limb arteries", 4500, ["Bilateral leg artery Doppler", "B/L PVD Doppler"]),
    us("usg-doppler-venous-ul", "Venous Doppler Upper Limb (Single Limb)", "DOPPLER VENOUS UL", "usg-doppler-venous-ul", "Upper limb veins", 2500, ["Arm vein Doppler", "Upper limb DVT scan"]),
    us("usg-doppler-arterial-ul", "Arterial Doppler Upper Limb (Single Limb)", "DOPPLER ARTERIAL UL", "usg-doppler-arterial-ul", "Upper limb arteries", 2500, ["Arm artery Doppler"]),
    us("usg-doppler-renal", "Renal Artery Doppler", "DOPPLER RENAL", "usg-doppler-renal", "Renal arteries", 3000, ["Renal Doppler", "Kidney Doppler", "Renal artery stenosis Doppler"]),
    us("usg-doppler-portal", "Splenoportal / Portal Venous Doppler", "DOPPLER PORTAL", "usg-doppler-portal", "Portal venous system", 3000, ["Portal vein Doppler", "Liver Doppler", "Splenoportal axis Doppler"]),
    us("usg-doppler-avf", "AV Fistula Doppler", "DOPPLER AVF", "usg-doppler-avf", "AV fistula", 2500, ["AVF Doppler", "Dialysis fistula Doppler"]),
    us("usg-doppler-tcd", "Transcranial Doppler (TCD)", "TCD", "usg-doppler-tcd", "Intracranial arteries", 3000, ["Brain Doppler"]),
    us("usg-doppler-other", "Doppler Study (Other)", "DOPPLER OTHER", "usg-doppler-generic", "", 2500, ["Colour Doppler", "Duplex scan"]),
    us("usg-echo", "2D Echo with Colour Doppler", "2D ECHO", "usg-echo", "Heart", 1800, ["Echocardiography", "Echo test", "Heart echo", "Cardiac echo"]),
    us("usg-other", "USG (Other Part)", "USG OTHER", "usg-generic", "", 900, ["Ultrasound any part", "Sonography other"]),

    /* --------------------------------------------------------------- CT */
    ct("ct-brain-plain", "CT Brain (Head) Plain", "NCCT HEAD", "ct-brain", PLAIN, "Brain", 2000, ["NCCT Head", "NCCT Brain", "Plain CT head", "CT Head", "CT scan brain"]),
    ct("ct-brain-contrast", "CT Brain Plain & Contrast", "CECT HEAD", "ct-brain-contrast", PLAIN_CONTRAST, "Brain", 3000, ["CECT Head", "CECT Brain", "CT head with contrast"]),
    ct("ct-brain-angio", "CT Angiography Brain (CTA)", "CTA BRAIN", "ct-angio-brain", ["Arterial phase"], "Intracranial arteries", 6000, ["CT cerebral angiography", "CTA head", "Circle of Willis CT", "Brain angiography CT"]),
    ct("ct-venography", "CT Venography Brain (CTV)", "CTV BRAIN", "ct-venography", ["Venous phase"], "Dural venous sinuses", 6000, ["CTV brain", "Cerebral venography CT"]),
    ct("ct-pns", "CT PNS (Paranasal Sinuses)", "CT PNS", "ct-pns", ["Plain (coronal + axial)"], "Paranasal sinuses", 2500, ["CT sinus", "Sinus CT scan", "CT PNS coronal"]),
    ct("ct-temporal", "HRCT Temporal Bones", "HRCT TEMPORAL", "ct-temporal", PLAIN, "Temporal bones", 3500, ["CT mastoid", "CT ear", "HRCT mastoid", "Temporal bone CT"]),
    ct("ct-orbit", "CT Orbits", "CT ORBIT", "ct-orbit", PLAIN, "Orbits", 3000, ["CT eye", "Orbit CT scan"]),
    ct("ct-face", "CT Face / Facial Bones with 3D", "CT FACE 3D", "ct-face", ["Plain + 3D"], "Facial bones", 3500, ["CT maxillofacial", "3D CT face", "Facial bone CT"]),
    ct("ct-neck", "CT Neck Plain & Contrast", "CECT NECK", "ct-neck", PLAIN_CONTRAST, "Neck", 4000, ["CECT neck", "CT soft tissue neck", "Neck CT scan"]),
    ct("ct-chest-plain", "CT Chest Plain", "NCCT CHEST", "ct-chest", PLAIN, "Chest", 3000, ["NCCT Chest", "CT thorax plain", "Chest CT scan"]),
    ct("ct-chest-contrast", "CT Chest Plain & Contrast", "CECT CHEST", "ct-chest-contrast", PLAIN_CONTRAST, "Chest", 4500, ["CECT Chest", "CECT thorax", "Contrast CT chest"]),
    ct("ct-hrct", "HRCT Chest", "HRCT CHEST", "ct-hrct", ["Plain (inspiratory)"], "Lungs", 3000, ["High resolution CT chest", "HRCT lungs", "HRCT thorax", "CT severity score", "Lung CT"]),
    ct("ct-ldct", "Low-Dose CT Chest (Lung Screening)", "LDCT CHEST", "ct-ldct", ["Plain (inspiratory)"], "Lungs", 3000, ["LDCT", "Lung cancer screening CT"]),
    ct("ct-ctpa", "CT Pulmonary Angiography (CTPA)", "CTPA", "ct-ctpa", ["Contrast (pulmonary arterial phase)"], "Pulmonary arteries", 6000, ["Pulmonary embolism CT", "CT PE study", "CTPA chest"]),
    ct("ct-abdomen-plain", "CT Whole Abdomen Plain", "NCCT ABDOMEN", "ct-abdomen-plain", PLAIN, "Abdomen & pelvis", 4000, ["NCCT Abdomen", "Plain CT abdomen", "CT abdomen pelvis plain"]),
    ct("ct-abdomen-contrast", "CT Whole Abdomen Plain & Contrast (CECT)", "CECT ABDOMEN", "ct-abdomen-contrast", ["Plain + Contrast"], "Abdomen & pelvis", 6000, ["CECT Abdomen", "CECT whole abdomen", "Contrast CT abdomen", "CT abdomen pelvis contrast"]),
    ct("ct-abdomen-triple", "CT Abdomen Triple Phase (Liver)", "CT TRIPLE PHASE", "ct-abdomen-triple", ["Triple phase"], "Liver / upper abdomen", 7000, ["Triple phase CT", "Liver CT", "Multiphase CT liver"]),
    ct("ct-kub", "CT KUB (Plain, Stone Protocol)", "NCCT KUB", "ct-kub", ["Plain (low dose)"], "Kidneys, ureters, bladder", 3000, ["NCCT KUB", "CT stone protocol", "Stone CT", "Pathri CT", "Renal stone CT"]),
    ct("ct-urography", "CT Urography (CTU)", "CT UROGRAPHY", "ct-urography", ["Plain + Nephrographic + Excretory"], "Urinary tract", 7000, ["CTU", "CT IVP", "CT urogram"]),
    ct("ct-enterography", "CT Enterography", "CT ENTEROGRAPHY", "ct-enterography", ["Oral + IV contrast"], "Small bowel", 7000, ["CT enteroclysis", "Small bowel CT"]),
    ct("ct-colonography", "CT Virtual Colonoscopy", "CT COLONOGRAPHY", "ct-colonography", ["Plain"], "Colon", 8000, ["CT colonography", "Virtual colonoscopy"]),
    ct("ct-cspine", "CT Cervical Spine", "CT C-SPINE", "ct-cspine", PLAIN, "Cervical spine", 3500, ["CT neck spine", "CT C-spine"]),
    ct("ct-dspine", "CT Dorsal Spine", "CT D-SPINE", "ct-dspine", PLAIN, "Dorsal spine", 3500, ["CT thoracic spine"]),
    ct("ct-lspine", "CT Lumbosacral Spine", "CT LS-SPINE", "ct-lspine", PLAIN, "Lumbosacral spine", 3500, ["CT LS spine", "CT lumbar spine"]),
    ct("ct-joint", "CT Bone / Joint with 3D", "CT JOINT 3D", "ct-msk", ["Plain + 3D"], "", 3500, ["CT knee", "CT shoulder", "CT ankle", "CT wrist", "CT hip", "CT 3D reconstruction", "CT bone"]),
    ct("ct-pelvis", "CT Pelvis (Bony) with 3D", "CT PELVIS", "ct-pelvis", ["Plain + 3D"], "Pelvis", 3500, ["CT pelvic bones", "CT acetabulum"]),
    ct("ct-angio-peripheral", "CT Peripheral Angiography (Lower Limbs)", "CTA LL", "ct-angio-peripheral", ["Arterial phase"], "Lower limb arteries", 9000, ["Lower limb CT angiography", "CT angiography legs", "CT runoff"]),
    ct("ct-angio-renal", "CT Renal Angiography", "CTA RENAL", "ct-angio-renal", ["Arterial phase"], "Renal arteries", 7000, ["CT renal arteries", "Renal CTA"]),
    ct("ct-aortogram", "CT Aortogram (Thoracic / Abdominal)", "CT AORTOGRAM", "ct-aortogram", ["Arterial phase"], "Aorta", 8000, ["CT aorta", "Aortic angiography CT"]),
    ct("ct-coronary", "CT Coronary Angiography (CTCA)", "CTCA", "ct-coronary", ["CT coronary angiography"], "Coronary arteries", 9000, ["Coronary CT angiography", "CCTA", "Heart CT angiography", "Cardiac CT"]),
    ct("ct-calcium", "CT Calcium Score", "CT CAC SCORE", "ct-calcium", ["Calcium score (plain)"], "Coronary arteries", 3000, ["Coronary calcium scoring", "Agatston score", "CAC score"]),
    ct("ct-dental", "CBCT Dental", "CBCT", "ct-dental", PLAIN, "Jaws / teeth", 2500, ["Cone beam CT", "Dental CT", "Implant CT"]),
    ct("ct-guided-biopsy", "CT Guided Biopsy / FNAC", "CT GUIDED BIOPSY", "ct-guided", [], "", 6000, ["CT guided FNAC", "CT guided biopsy"]),
    ct("ct-whole-body", "CT Whole Body (Trauma / Staging)", "CT WHOLE BODY", "ct-whole-body", PLAIN_CONTRAST, "Whole body", 9000, ["Pan CT", "Trauma CT", "Staging CT"]),
    ct("ct-other", "CT Scan (Other Part)", "CT OTHER", "ct-generic", PLAIN, "", 3000, ["CT any part"]),

    /* -------------------------------------------------------------- MRI */
    mr("mri-brain-plain", "MRI Brain Plain", "MRI BRAIN", "mri-brain", PLAIN, "Brain", 5000, ["MRI Head", "MR Brain", "Brain MRI"]),
    mr("mri-brain-contrast", "MRI Brain Plain & Contrast", "CEMRI BRAIN", "mri-brain-contrast", ["Plain + Contrast"], "Brain", 7000, ["CEMRI Brain", "MRI brain with contrast", "Contrast MRI brain"]),
    mr("mri-brain-epilepsy", "MRI Brain Epilepsy Protocol", "MRI BRAIN EPILEPSY", "mri-brain-epilepsy", PLAIN, "Brain", 7000, ["Seizure protocol MRI", "Hippocampus MRI"]),
    mr("mri-brain-mra", "MRI Brain with MR Angiography (MRA)", "MRI+MRA BRAIN", "mri-mra", ["MRA (TOF)"], "Brain & intracranial arteries", 8000, ["MRA brain", "MR angiography head", "Circle of Willis MRI"]),
    mr("mri-brain-mrv", "MRI Brain with MR Venography (MRV)", "MRI+MRV BRAIN", "mri-mrv", ["MRV"], "Brain & venous sinuses", 8000, ["MRV brain", "Cortical venous thrombosis MRI"]),
    mr("mri-pituitary", "MRI Pituitary (Sella) with Dynamic Contrast", "MRI PITUITARY", "mri-pituitary", ["Plain + Dynamic contrast"], "Pituitary", 7000, ["MRI sella", "Pituitary MRI"]),
    mr("mri-orbit", "MRI Orbits", "MRI ORBIT", "mri-orbit", PLAIN_CONTRAST, "Orbits", 6000, ["MRI eye", "Optic nerve MRI"]),
    mr("mri-iam", "MRI IAM / CP Angle", "MRI IAM", "mri-iam", PLAIN_CONTRAST, "Internal auditory canals", 6000, ["MRI internal auditory canal", "Acoustic neuroma MRI", "CP angle MRI"]),
    mr("mri-neck", "MRI Neck (Soft Tissue)", "MRI NECK", "mri-neck", PLAIN_CONTRAST, "Neck", 7000, ["Neck MRI"]),
    mr("mri-cspine", "MRI Cervical Spine", "MRI C-SPINE", "mri-cspine", PLAIN, "Cervical spine", 5000, ["MRI neck spine", "MR C-spine", "Cervical MRI"]),
    mr("mri-dspine", "MRI Dorsal Spine", "MRI D-SPINE", "mri-dspine", PLAIN, "Dorsal spine", 5000, ["MRI thoracic spine", "D-spine MRI"]),
    mr("mri-lspine", "MRI Lumbosacral Spine", "MRI LS-SPINE", "mri-lspine", PLAIN, "Lumbosacral spine", 5000, ["MRI LS spine", "MRI lumbar spine", "MRI L-spine", "Disc bulge MRI", "Kamar ka MRI"]),
    mr("mri-whole-spine", "MRI Whole Spine Screening", "MRI WHOLE SPINE", "mri-whole-spine", PLAIN, "Whole spine", 8000, ["Whole spine MRI", "Screening spine MRI"]),
    mr("mri-si", "MRI SI Joints", "MRI SI JOINTS", "mri-si", PLAIN_CONTRAST, "Sacroiliac joints", 5000, ["Sacroiliac MRI", "Sacroiliitis MRI"]),
    mr("mri-knee", "MRI Knee", "MRI KNEE", "mri-knee", PLAIN, "Knee", 5000, ["Knee MRI", "ACL MRI", "Meniscus MRI", "Ghutne ka MRI"]),
    mr("mri-shoulder", "MRI Shoulder", "MRI SHOULDER", "mri-shoulder", PLAIN, "Shoulder", 5000, ["Shoulder MRI", "Rotator cuff MRI"]),
    mr("mri-hips", "MRI Both Hips", "MRI HIPS", "mri-hips", PLAIN, "Both hips", 5500, ["MRI hip", "AVN hip MRI", "Hip joint MRI"]),
    mr("mri-ankle", "MRI Ankle / Foot", "MRI ANKLE", "mri-ankle", PLAIN, "Ankle / foot", 5000, ["Ankle MRI", "Foot MRI"]),
    mr("mri-wrist", "MRI Wrist / Hand", "MRI WRIST", "mri-wrist", PLAIN, "Wrist / hand", 5000, ["Wrist MRI", "Hand MRI"]),
    mr("mri-elbow", "MRI Elbow", "MRI ELBOW", "mri-elbow", PLAIN, "Elbow", 5000, ["Elbow MRI"]),
    mr("mri-limb", "MRI Thigh / Leg / Arm (Soft Tissue)", "MRI LIMB", "mri-limb", PLAIN_CONTRAST, "", 5500, ["MRI thigh", "MRI leg", "MRI arm", "Soft tissue MRI", "Muscle MRI"]),
    mr("mri-pelvis", "MRI Pelvis (Female)", "MRI PELVIS", "mri-pelvis", PLAIN_CONTRAST, "Pelvis", 7000, ["MRI uterus ovaries", "Female pelvis MRI", "Uterus MRI"]),
    mr("mri-prostate", "MRI Prostate (Multiparametric)", "MRI PROSTATE", "mri-prostate", ["Multiparametric (with contrast)"], "Prostate", 9000, ["mpMRI prostate", "PI-RADS MRI", "Prostate MRI"]),
    mr("mri-abdomen", "MRI Abdomen Plain & Contrast", "MRI ABDOMEN", "mri-abdomen", ["Plain + Contrast"], "Upper abdomen", 8000, ["MRI liver", "Abdomen MRI"]),
    mr("mri-mrcp", "MRCP", "MRCP", "mri-mrcp", PLAIN, "Biliary tree & pancreatic duct", 6000, ["MR cholangiopancreatography", "Bile duct MRI", "MRCP scan"]),
    mr("mri-mru", "MR Urography", "MRU", "mri-mru", PLAIN_CONTRAST, "Urinary tract", 7000, ["MRI urography"]),
    mr("mri-enterography", "MR Enterography", "MR ENTEROGRAPHY", "mri-enterography", ["Plain + Contrast"], "Small bowel", 9000, ["MRI small bowel", "MRE"]),
    mr("mri-fistula", "MRI Fistulogram (Perianal)", "MRI FISTULOGRAM", "mri-fistula", PLAIN_CONTRAST, "Perianal region", 7000, ["Fistula in ano MRI", "Perianal MRI", "MRI fistula"]),
    mr("mri-breast", "MRI Breasts (Bilateral, Contrast)", "MRI BREAST", "mri-breast", ["Plain + Dynamic contrast"], "Both breasts", 9000, ["Breast MRI"]),
    mr("mri-cardiac", "Cardiac MRI", "CARDIAC MRI", "mri-cardiac", ["Plain + Contrast"], "Heart", 12000, ["CMR", "Heart MRI"]),
    mr("mri-whole-body", "MRI Whole Body (Screening)", "MRI WHOLE BODY", "mri-whole-body", PLAIN, "Whole body", 15000, ["Whole body MRI", "Full body MRI"]),
    mr("mri-other", "MRI (Other Part)", "MRI OTHER", "mri-generic", PLAIN, "", 5000, ["MRI any part"]),

    /* ------------------------------------------------------ Mammography */
    mg("mammo-bilateral", "Mammography Both Breasts (Screening)", "MAMMO B/L", ["CC + MLO (bilateral)"], 1500, ["Mammogram", "Screening mammogram", "Breast X-Ray", "Bilateral mammography"]),
    mg("mammo-diagnostic", "Mammography Both Breasts (Diagnostic with Spot Views)", "MAMMO DIAG", ["CC + MLO (bilateral)", "Spot compression"], 2000, ["Diagnostic mammogram", "Mammography with spot view"]),
    mg("mammo-unilateral", "Mammography Single Breast", "MAMMO UNI", ["CC + MLO (single side)"], 1000, ["Unilateral mammogram", "One side mammography"], "mammo-single"),
    mg("mammo-3d", "Digital Breast Tomosynthesis (3D Mammography)", "MAMMO 3D", ["Tomosynthesis (3D)"], 3000, ["3D mammogram", "DBT", "Tomosynthesis"]),

    /* ------------------------------------------------------------- DEXA */
    dx("dexa-spine-hip", "DEXA Scan (Spine & Hip)", "DEXA", "dexa", ["Lumbar spine + Hip"], "Lumbar spine & hip", 2000, ["BMD test", "Bone mineral density", "Bone density test", "DXA scan", "Osteoporosis test"]),
    dx("dexa-three-site", "DEXA Scan (Spine, Hip & Forearm)", "DEXA 3 SITE", "dexa", ["Lumbar spine + Hip + Forearm"], "Spine, hip & forearm", 2500, ["Three site BMD", "BMD with forearm"]),
    dx("dexa-forearm", "DEXA Forearm", "DEXA FOREARM", "dexa", ["Forearm"], "Forearm", 1500, ["Forearm BMD", "Radius BMD"]),
    dx("dexa-body-comp", "DEXA Whole Body Composition", "DEXA BODY COMP", "dexa-body", [], "Whole body", 3000, ["Body composition scan", "Body fat analysis", "Whole body DEXA", "Fat scan"]),

    /* ------------------------------------------------ Nuclear medicine */
    nm("nm-petct", "PET-CT Whole Body (FDG)", "PET-CT", "Whole body", 20000, ["PET scan", "PET CT", "FDG PET", "Cancer PET scan"]),
    nm("nm-bone", "Bone Scan (Whole Body)", "BONE SCAN", "Whole skeleton", 6000, ["Skeletal scintigraphy", "MDP bone scan", "Whole body bone scan"]),
    nm("nm-thyroid", "Thyroid Scan (Tc-99m)", "THYROID SCAN", "Thyroid", 2500, ["Thyroid scintigraphy", "Technetium thyroid scan", "Thyroid uptake scan"]),
    nm("nm-dtpa", "DTPA Renal Scan (GFR)", "DTPA SCAN", "Kidneys", 5000, ["Renogram", "Renal dynamic scan", "GFR scan", "DTPA"]),
    nm("nm-dmsa", "DMSA Renal Cortical Scan", "DMSA SCAN", "Kidneys", 5000, ["DMSA", "Renal scarring scan"]),
    nm("nm-hida", "HIDA Scan (Hepatobiliary)", "HIDA SCAN", "Hepatobiliary system", 5000, ["HIDA", "Hepatobiliary scintigraphy", "Gall bladder function scan"]),
].map((s, i) => ({ pcpndt: false, aliases: [], ...s, order: i + 1 }));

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
