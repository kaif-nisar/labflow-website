/*
 * LFTestSearch: one search box for tests, panels and packages.
 *
 * Finds an item by any of its names, the way people at a lab counter type:
 *   - any word order and partial words      "chest xr"      -> X-Ray Chest PA View
 *   - spelling variants                     "xray", "x ray", "x-ray"; haemoglobin / hemoglobin
 *   - abbreviations and other names         "usg" = "ultrasound" = "sonography",
 *                                            "cbc" = "hemogram", "lft", "kft", "hba1c" ...
 *   - the lab's own "other names" of a test (aliases saved on the test)
 *   - booking code                          "105"
 *   - a typo                                "ultrasund", "hemoglbin" (only when nothing matches exactly)
 *   - common Hindi words                    "ghutna", "pathri", "sugar"
 *
 * Usage
 *   const index = LFTestSearch.createIndex(items, (item) => ({
 *     name, shortName, code, aliases: [], tags: [],     // tags: category, sample type ...
 *     rank,                                             // optional: lab's test order; breaks near-ties
 *   }));
 *   index.search("usg abdomen")   -> [{ item, score, via, fuzzy }]  best first
 *   LFTestSearch.filterList(items, query, getFields)    -> items (small lists, no index kept)
 *   LFTestSearch.highlight(text, query, { open, close }) -> HTML (escaped) with matches wrapped
 *
 * Works as a classic <script> (window.LFTestSearch) and under Node (globalThis).
 */
(function (root) {
  "use strict";

  if (root.LFTestSearch) return;

  /* ------------------------------------------------------------------ text */

  // Both sides of every comparison go through fold(): British and American
  // spellings meet (haem/hem, oes/es, sulph/sulf, colour/color).
  function fold(text) {
    let s = String(text == null ? "" : text).toLowerCase();
    if (typeof s.normalize === "function") s = s.normalize("NFKD").replace(/[̀-ͯ]/g, "");
    return s
      .replace(/ae/g, "e")
      .replace(/oe/g, "e")
      .replace(/sulph/g, "sulf")
      .replace(/colour/g, "color")
      .replace(/tumour/g, "tumor")
      .replace(/is(e|ed|es|ing)\b/g, "iz$1")
      .replace(/isation/g, "ization");
  }

  function tokenize(text) {
    return fold(text).split(/[^a-z0-9]+/).filter(Boolean);
  }

  const compact = (text) => tokenize(text).join("");

  /* ------------------------------------------------------------ dictionary */
  /*
   * Each line is one group of names for the same thing. An item whose name
   * (or other names, tags) contains one of them can be found by all of them.
   * A name starting with "~" only finds, it never triggers: "ct" alone could
   * be "clotting time", so only "ct scan" / "computed tomography" add the
   * CT words to an item.
   */
  const GROUPS = [
    // ---------------------------------------------------------- radiology
    ["xray", "x ray", "radiograph", "radiography", "skiagram", "xr", "plain film", "digital xray"],
    ["cxr", "chest xray", "chest x ray", "chest radiograph", "chest film"],
    ["usg", "ultrasound", "ultra sound", "ultrasonography", "sonography", "sonogram", "sono", "sonology"],
    ["doppler", "color doppler", "colour doppler", "duplex", "duplex scan", "cdus"],
    ["ct scan", "cat scan", "computed tomography", "computerized tomography", "mdct", "~ct"],
    ["cect", "contrast enhanced ct", "ct with contrast", "ct contrast", "contrast ct"],
    ["ncct", "non contrast ct", "plain ct", "ct plain", "nect", "non contrast"],
    ["hrct", "high resolution ct", "high resolution computed tomography"],
    ["ctpa", "ct pulmonary angiography", "ct pulmonary angiogram", "pulmonary angiography"],
    ["cta", "ct angiography", "ct angiogram", "ct angio"],
    ["mri", "magnetic resonance", "magnetic resonance imaging", "mr imaging", "nmr", "~mr"],
    ["mra", "mr angiography", "mr angiogram", "mri angiography", "mr angio"],
    ["mrv", "mr venography", "mr venogram", "mri venography"],
    ["mrcp", "magnetic resonance cholangiopancreatography", "mr cholangiography", "mr cholangiopancreatography"],
    ["angiography", "angiogram", "angio"],
    ["venography", "venogram"],
    ["contrast", "with contrast", "enhanced", "iv contrast"],
    ["plain", "without contrast", "non contrast"],
    ["mammography", "mammogram", "mammo", "breast xray", "breast x ray"],
    ["tomosynthesis", "3d mammography", "dbt"],
    ["dexa", "dxa", "bmd", "bone mineral density", "bone density", "bone densitometry", "densitometry", "osteoporosis scan"],
    ["body composition", "body fat analysis", "body fat"],
    ["opg", "orthopantomogram", "orthopantomography", "panoramic", "dental panoramic", "panorex"],
    ["cbct", "cone beam ct", "cone beam computed tomography", "dental ct"],
    ["iopa", "intraoral periapical", "dental xray", "dental x ray"],
    ["cephalogram", "lateral ceph", "cephalometric", "ceph"],
    ["ivp", "ivu", "intravenous pyelogram", "intravenous pyelography", "intravenous urogram", "intravenous urography", "excretory urography"],
    ["mcu", "mcug", "vcug", "micturating cystourethrogram", "micturating cystourethrography", "voiding cystourethrogram"],
    ["rgu", "retrograde urethrogram", "retrograde urethrography", "ascending urethrogram"],
    ["hsg", "hysterosalpingogram", "hysterosalpingography", "tubal patency test"],
    ["barium swallow", "ba swallow", "esophagogram", "oesophagogram"],
    ["barium meal", "ba meal", "upper gi series", "ugi series"],
    ["barium meal follow through", "bmft", "barium follow through", "small bowel follow through", "sbft"],
    ["barium enema", "ba enema", "lower gi series"],
    ["fistulogram", "fistulography", "sinogram", "sinography"],
    ["sialogram", "sialography"],
    ["myelogram", "myelography"],
    ["dacryocystogram", "dacryocystography"],
    ["t tube cholangiogram", "tube cholangiogram", "t tube cholangiography"],
    ["tvs", "transvaginal", "trans vaginal", "tvus", "endovaginal", "tv scan"],
    ["tas", "transabdominal", "trans abdominal"],
    ["trus", "transrectal", "trans rectal"],
    ["nt scan", "nuchal translucency", "nt nb scan", "nt nb", "nuchal scan", "~nt"],
    ["anomaly scan", "anomaly", "level 2", "level ii", "level two", "tiffa", "targeted imaging for fetal anomalies", "anatomy scan", "fetal anomaly", "detailed anomaly"],
    ["growth scan", "fetal growth", "fetal wellbeing", "fetal well being", "wellbeing scan", "third trimester scan"],
    ["bpp", "biophysical profile"],
    ["obstetric", "obstetrics", "obs", "antenatal", "anc scan", "pregnancy scan", "garbh", "~pregnancy", "~ob"],
    ["early pregnancy", "dating scan", "viability scan", "first trimester", "early obs"],
    ["follicular study", "follicular monitoring", "follicle monitoring", "follicle study", "folliculometry", "ovulation study", "ovulation scan"],
    ["twin", "twins", "multiple pregnancy"],
    ["fetal echo", "fetal echocardiography", "fetal heart"],
    ["echo", "2d echo", "echocardiography", "echocardiogram", "cardiac echo", "heart echo"],
    ["whole abdomen", "wa", "abdomen pelvis", "abdomen and pelvis", "full abdomen", "complete abdomen", "entire abdomen"],
    ["upper abdomen", "hepatobiliary"],
    ["abdomen", "abdominal", "abd"],
    ["pelvis", "pelvic"],
    ["kub", "kidney ureter bladder", "kidneys ureters bladder", "kidney ureter and bladder", "urinary tract", "renal tract", "~stone", "~calculus", "~pathri"],
    ["kidney", "kidneys", "renal", "gurda", "gurde"],
    ["pvr", "post void residue", "post void residual", "post micturition", "residual urine"],
    ["prostate", "prostatic"],
    ["thyroid", "thyroid gland"],
    ["neck", "gardan"],
    ["breast", "breasts"],
    ["scrotum", "scrotal", "testis", "testes", "testicular"],
    ["penile", "penis"],
    ["carotid", "carotids", "neck vessels"],
    ["venous", "vein", "veins", "dvt", "deep vein thrombosis", "varicose", "varicose veins"],
    ["arterial", "artery", "arteries", "pvd", "peripheral arterial"],
    ["lower limb", "lower limbs", "leg", "legs", "lower extremity"],
    ["upper limb", "upper limbs", "arm", "arms", "upper extremity"],
    ["brain", "head", "cranial", "dimag"],
    ["skull", "cranium"],
    ["pns", "paranasal sinus", "paranasal sinuses", "sinus", "sinuses"],
    ["waters view", "waters", "om view", "occipitomental"],
    ["orbit", "orbits", "eye", "eyes", "aankh"],
    ["temporal bone", "mastoid", "mastoids", "ear", "kaan"],
    ["face", "facial bones", "facial", "maxillofacial"],
    ["nasal bone", "nasal bones", "nose", "naak"],
    ["mandible", "jaw", "jabda"],
    ["tmj", "temporomandibular joint", "tm joint"],
    ["nasopharynx", "adenoid", "adenoids"],
    ["cervical spine", "c spine", "cervical vertebrae"],
    ["dorsal spine", "thoracic spine", "d spine", "t spine"],
    ["lumbar spine", "lumbosacral spine", "ls spine", "l spine", "lumbar", "lumbosacral", "lower back", "kamar"],
    ["dorsolumbar spine", "dl spine", "thoracolumbar spine"],
    ["whole spine", "full spine", "entire spine", "spine screening", "scoliosis"],
    ["sacrum", "coccyx", "tailbone"],
    ["si joint", "si joints", "sacroiliac", "sacroiliac joint", "sacroiliac joints"],
    ["chest", "thorax", "chhati", "chati", "seena"],
    ["lung", "lungs", "pulmonary"],
    ["ribs", "rib", "rib cage", "pasli"],
    ["sternum", "sternal"],
    ["clavicle", "collar bone", "collarbone"],
    ["scapula", "shoulder blade"],
    ["shoulder", "kandha"],
    ["humerus", "arm", "upper arm"],
    ["elbow", "kohni"],
    ["forearm", "radius ulna", "radius", "ulna"],
    ["wrist", "kalai"],
    ["hand", "hands", "haath", "hath", "palm"],
    ["finger", "fingers", "thumb", "ungli"],
    ["hip", "hips", "kulha"],
    ["femur", "thigh", "jangh"],
    ["knee", "knees", "ghutna", "ghutne"],
    ["patella", "kneecap", "knee cap"],
    ["leg", "tibia", "fibula", "tibia fibula", "shin"],
    ["ankle", "takhna", "takhne"],
    ["foot", "feet"],
    ["heel", "calcaneum", "calcaneus", "heel bone"],
    ["toe", "toes"],
    ["bone age", "skeletal age"],
    ["skeletal survey", "bone survey", "whole body xray"],
    ["long leg", "scanogram", "full leg length", "long leg standing", "lower limb alignment"],
    ["bilateral", "both", "bl", "bilat", "both sides"],
    ["lateral", "lat"],
    ["ap", "anteroposterior", "antero posterior"],
    ["pa", "posteroanterior", "postero anterior"],
    ["oblique", "obl"],
    ["erect", "standing", "upright"],
    ["supine", "lying"],
    ["usg guided", "ultrasound guided", "us guided", "sonography guided"],
    ["ct guided", "ct guidance"],
    ["fnac", "fine needle aspiration cytology", "fna", "fine needle aspiration"],
    ["biopsy", "histopathology", "hpe", "histopathological examination", "tissue biopsy", "core biopsy", "trucut", "tru cut"],
    ["pet ct", "petct", "pet scan", "positron emission tomography"],
    ["bone scan", "skeletal scintigraphy", "whole body bone scan", "mdp scan"],
    ["thyroid scan", "thyroid scintigraphy", "technetium thyroid scan"],
    ["dtpa", "dtpa scan", "renal scan", "renogram", "gfr scan"],
    ["dmsa", "dmsa scan", "renal cortical scan"],
    ["muga", "muga scan"],
    ["hida", "hida scan", "hepatobiliary scan"],
    ["neurosonogram", "neurosonography", "cranial ultrasound", "cranial usg", "head ultrasound"],
    ["ddh", "infant hip", "baby hip", "graf"],
    ["b scan", "bscan", "ocular ultrasound", "eye ultrasound", "orbit ultrasound"],
    ["msk", "musculoskeletal"],
    ["hernia", "hernial"],
    ["inguinal", "groin"],
    ["appendix", "appendicitis", "rif", "right iliac fossa"],
    ["lymph node", "lymph nodes", "lymphadenopathy", "nodes"],
    ["salivary", "parotid", "submandibular"],
    ["pleural", "pleura"],
    ["liver", "hepatic", "jigar"],
    ["gall bladder", "gallbladder", "gb", "gallstone", "gall stone"],
    ["pancreas", "pancreatic"],
    ["spleen", "splenic", "tilli"],
    ["stone", "stones", "calculus", "calculi", "pathri", "pathari"],
    ["uterus", "uterine", "bachedani"],
    ["ovary", "ovaries", "ovarian", "adnexa"],
    ["pcod", "pcos", "polycystic ovary", "polycystic ovaries"],
    ["fibroid", "fibroids", "myoma", "leiomyoma"],
    ["portal", "splenoportal", "portal vein"],
    ["av fistula", "avf", "arteriovenous fistula", "dialysis access"],
    ["transcranial doppler", "tcd"],
    ["coronary", "cardiac", "heart"],
    ["calcium score", "calcium scoring", "cac score", "agatston"],
    ["virtual colonoscopy", "ct colonography"],
    ["enterography", "enteroclysis"],
    ["urography", "urogram"],
    ["cholangiography", "cholangiogram"],
    ["pituitary", "sella", "sella turcica"],
    ["iam", "internal auditory canal", "internal acoustic meatus", "cp angle"],
    ["perianal fistula", "fistula in ano", "perianal"],
    ["multiparametric", "mp mri", "mpmri", "pi rads", "pirads"],
    ["spectroscopy", "mrs"],
    ["diffusion", "dwi"],
    ["whole body", "full body", "entire body"],

    // ---------------------------------------------------------- pathology
    ["cbc", "complete blood count", "complete blood picture", "cbp", "hemogram", "full blood count", "fbc", "complete hemogram", "blood count"],
    ["hemoglobin", "hb", "hgb"],
    ["esr", "erythrocyte sedimentation rate", "sed rate", "sedimentation rate"],
    ["tlc", "total leucocyte count", "total leukocyte count", "wbc count", "white blood cell count", "total wbc", "total count", "~tc"],
    ["dlc", "differential leucocyte count", "differential leukocyte count", "differential count", "~dc"],
    ["platelet", "platelets", "platelet count", "plt", "thrombocyte"],
    ["pcv", "hematocrit", "hct", "packed cell volume"],
    ["rbc count", "red blood cell count", "erythrocyte count", "red cell count"],
    ["reticulocyte", "retic", "reticulocyte count"],
    ["peripheral smear", "peripheral blood smear", "pbs", "gbp", "general blood picture", "blood smear"],
    ["mp", "malaria parasite", "malaria", "malarial parasite"],
    ["malaria antigen", "malaria card", "rapid malaria", "mp card", "pf pv", "pfpv"],
    ["widal", "typhoid", "enteric fever", "salmonella"],
    ["typhidot", "typhoid igm", "typhoid antibody"],
    ["dengue", "ns1", "dengue ns1"],
    ["chikungunya", "chikungunia"],
    ["crp", "c reactive protein", "creactive protein"],
    ["hs crp", "hscrp", "high sensitivity crp"],
    ["ra factor", "rheumatoid factor", "raf", "~rf"],
    ["aso", "asot", "anti streptolysin o", "antistreptolysin"],
    ["vdrl", "rpr", "syphilis", "tpha"],
    ["hiv", "hiv 1 2", "aids", "hiv antibody"],
    ["hbsag", "hepatitis b", "hep b", "australia antigen", "hbs ag"],
    ["hcv", "hepatitis c", "hep c", "anti hcv"],
    ["hav", "hepatitis a", "hep a"],
    ["hev", "hepatitis e", "hep e"],
    ["lft", "liver function test", "liver function tests", "liver profile", "liver panel", "hepatic function"],
    ["kft", "rft", "renal function test", "kidney function test", "renal profile", "kidney profile", "renal panel"],
    ["lipid profile", "lipid panel", "lipid", "lipids", "cholesterol test", "lipogram"],
    ["cholesterol", "chol", "total cholesterol"],
    ["triglycerides", "triglyceride", "tg", "tgl"],
    ["hdl", "hdl cholesterol", "good cholesterol"],
    ["ldl", "ldl cholesterol", "bad cholesterol"],
    ["tft", "thyroid profile", "thyroid function test", "thyroid panel", "t3 t4 tsh", "thyroid test"],
    ["tsh", "thyroid stimulating hormone", "thyrotropin"],
    ["t3", "triiodothyronine", "tri iodothyronine"],
    ["t4", "thyroxine"],
    ["ft3", "free t3", "free triiodothyronine"],
    ["ft4", "free t4", "free thyroxine"],
    ["hba1c", "glycated hemoglobin", "glycosylated hemoglobin", "a1c", "glycohemoglobin", "hb a1c"],
    ["glucose", "sugar", "blood sugar", "bsl", "blood glucose", "glu"],
    ["fbs", "fasting blood sugar", "fasting sugar", "glucose fasting", "fasting glucose", "fbg", "fpg", "fasting plasma glucose", "bsf"],
    ["ppbs", "post prandial", "postprandial", "pp sugar", "glucose pp", "pp blood sugar", "ppbg", "bspp"],
    ["rbs", "random blood sugar", "random sugar", "glucose random", "random glucose", "rbg"],
    ["gtt", "ogtt", "glucose tolerance test", "glucose tolerance", "gct", "glucose challenge"],
    ["diabetes", "diabetic", "madhumeh"],
    ["urine routine", "urine rm", "urine r m", "urine re", "urine r e", "urine analysis", "urinalysis", "cue", "complete urine examination", "urine examination", "urine complete"],
    ["urine", "peshab", "pesab"],
    ["stool routine", "stool rm", "stool r m", "stool re", "stool r e", "stool examination"],
    ["stool", "feces", "motion"],
    ["occult blood", "fobt", "stool occult blood"],
    ["culture", "c s", "culture sensitivity", "culture and sensitivity"],
    ["blood culture", "bactec", "bact alert"],
    ["urine culture", "urine c s"],
    ["afb", "acid fast bacilli", "zn stain", "sputum afb", "ziehl neelsen"],
    ["genexpert", "gene xpert", "cbnaat", "truenat", "xpert mtb"],
    ["mantoux", "tuberculin", "ppd", "tst", "tb skin test"],
    ["tb", "tuberculosis", "koch", "kochs"],
    ["covid", "covid 19", "corona", "sars cov 2", "coronavirus"],
    ["rt pcr", "rtpcr", "pcr"],
    ["vitamin d", "vit d", "vitamin d3", "vit d3", "25 oh vitamin d", "25 hydroxy vitamin d", "cholecalciferol", "25oh d", "vitamin d total"],
    ["vitamin b12", "vit b12", "b12", "cobalamin", "cyanocobalamin"],
    ["vitamin", "vit"],
    ["folic acid", "folate", "vitamin b9"],
    ["iron", "serum iron", "fe"],
    ["iron studies", "iron profile", "iron panel"],
    ["tibc", "total iron binding capacity"],
    ["ferritin", "serum ferritin"],
    ["uric acid", "urate", "~ua"],
    ["creatinine", "creat", "s creatinine", "serum creatinine", "cr", "scr"],
    ["urea", "blood urea", "bun", "blood urea nitrogen"],
    ["electrolytes", "serum electrolytes", "na k cl", "sodium potassium chloride", "lytes"],
    ["sodium", "na"],
    ["potassium", "~k"],
    ["chloride", "cl"],
    ["calcium", "serum calcium", "~ca"],
    ["ionized calcium", "ionic calcium", "ica"],
    ["phosphorus", "phosphate", "inorganic phosphorus", "po4"],
    ["magnesium", "~mg"],
    ["pt", "prothrombin time", "pt inr", "inr", "prothrombin"],
    ["aptt", "ptt", "activated partial thromboplastin time", "partial thromboplastin time", "kptt"],
    ["bt", "bleeding time"],
    ["clotting time", "coagulation time", "~ct"],
    ["bt ct", "btct", "bleeding and clotting time", "bleeding clotting time", "bleeding time clotting time"],
    ["d dimer", "ddimer", "fibrin degradation"],
    ["blood group", "blood grouping", "abo rh", "abo", "rh typing", "rh factor", "abo grouping", "grouping", "bg"],
    ["coombs", "dct", "ict", "direct coombs", "indirect coombs", "antiglobulin"],
    ["upt", "urine pregnancy test", "pregnancy test", "pregnancy card", "card test"],
    ["beta hcg", "bhcg", "b hcg", "hcg", "serum hcg", "beta human chorionic gonadotropin"],
    ["psa", "prostate specific antigen", "total psa", "tpsa"],
    ["ca 125", "ca125", "cancer antigen 125"],
    ["ca 19 9", "ca19 9", "ca199"],
    ["ca 15 3", "ca153"],
    ["cea", "carcinoembryonic antigen"],
    ["afp", "alpha fetoprotein", "alpha feto protein"],
    ["tumor marker", "tumor markers", "cancer marker", "cancer markers"],
    ["amylase", "serum amylase"],
    ["lipase", "serum lipase"],
    ["sgot", "ast", "aspartate aminotransferase", "aspartate transaminase"],
    ["sgpt", "alt", "alanine aminotransferase", "alanine transaminase"],
    ["alp", "alkaline phosphatase", "alk phos"],
    ["ggt", "gamma gt", "ggtp", "gamma glutamyl transferase"],
    ["bilirubin", "bili", "serum bilirubin", "piliya", "jaundice"],
    ["albumin", "alb", "serum albumin"],
    ["total protein", "serum protein", "proteins"],
    ["ag ratio", "a g ratio", "albumin globulin ratio"],
    ["troponin", "trop", "trop i", "trop t", "troponin i", "troponin t", "hs troponin"],
    ["ck mb", "ckmb", "cpk mb"],
    ["cpk", "ck", "creatine kinase", "creatine phosphokinase"],
    ["ldh", "lactate dehydrogenase"],
    ["bnp", "nt probnp", "pro bnp", "ntprobnp"],
    ["procalcitonin", "pct"],
    ["prolactin", "prl"],
    ["fsh", "follicle stimulating hormone"],
    ["lh", "luteinizing hormone"],
    ["testosterone", "total testosterone"],
    ["estradiol", "e2", "estrogen"],
    ["progesterone", "p4"],
    ["amh", "anti mullerian hormone", "antimullerian hormone", "mullerian"],
    ["cortisol", "serum cortisol"],
    ["insulin", "fasting insulin", "serum insulin"],
    ["c peptide", "cpeptide"],
    ["homa ir", "homa", "insulin resistance"],
    ["pth", "parathyroid hormone", "parathormone", "intact pth"],
    ["acth", "adrenocorticotropic hormone"],
    ["growth hormone", "gh", "hgh"],
    ["semen analysis", "semen examination", "seminogram", "sperm count", "semen test", "seminal fluid analysis"],
    ["pap smear", "pap", "pap test", "cervical smear", "cervical cytology", "lbc"],
    ["ihc", "immunohistochemistry"],
    ["cytology", "fluid cytology"],
    ["csf", "cerebrospinal fluid"],
    ["pleural fluid", "pleural tap"],
    ["ascitic fluid", "peritoneal fluid", "ascitic tap"],
    ["synovial fluid", "joint fluid"],
    ["ana", "antinuclear antibody", "anti nuclear antibody"],
    ["anti ccp", "anticcp", "ccp", "cyclic citrullinated peptide"],
    ["hla b27", "hlab27", "b27"],
    ["dsdna", "ds dna", "anti dsdna", "double stranded dna"],
    ["ige", "total ige", "immunoglobulin e"],
    ["allergy", "allergy panel", "allergy test"],
    ["g6pd", "g6 pd", "glucose 6 phosphate dehydrogenase"],
    ["hb electrophoresis", "hemoglobin electrophoresis", "hplc", "hb hplc", "thalassemia", "thalassaemia", "thal screen"],
    ["sickling", "sickle cell", "sickling test", "sickle"],
    ["microalbumin", "urine microalbumin", "acr", "albumin creatinine ratio", "uacr"],
    ["urine protein", "proteinuria", "24 hour urine protein", "upcr"],
    ["egfr", "gfr", "estimated gfr"],
    ["ammonia", "serum ammonia", "nh3"],
    ["lactate", "lactic acid"],
    ["abg", "arterial blood gas", "blood gas"],
    ["ketone", "ketones", "urine ketone", "acetone", "ketone bodies"],
    ["urine sugar", "urine glucose"],
    ["h pylori", "hpylori", "helicobacter pylori"],
    ["torch", "torch panel", "torch test"],
    ["cmv", "cytomegalovirus"],
    ["hsv", "herpes simplex", "herpes"],
    ["leptospira", "lepto", "leptospirosis"],
    ["scrub typhus", "orientia", "weil felix"],
    ["brucella", "brucellosis"],
    ["kala azar", "rk39", "leishmania"],
    ["filaria", "microfilaria"],
    ["viral load", "rna pcr", "dna pcr"],
    ["karyotype", "karyotyping", "chromosome analysis", "cytogenetics"],
    ["double marker", "dual marker", "first trimester screen"],
    ["triple marker", "triple test"],
    ["quadruple marker", "quad marker", "quad test"],
    ["nipt", "non invasive prenatal test", "cell free dna"],
    ["ecg", "ekg", "electrocardiogram", "electrocardiography"],
    ["tmt", "treadmill test", "stress test", "exercise stress test"],
    ["pft", "pulmonary function test", "spirometry", "lung function test"],
    ["eeg", "electroencephalogram", "electroencephalography"],
    ["ncv", "nerve conduction", "nerve conduction velocity", "ncs"],
    ["emg", "electromyography", "electromyogram"],
    ["holter", "holter monitoring", "24 hour ecg"],
    ["audiometry", "pta", "hearing test"],
    ["profile", "panel"],
    ["health checkup", "health check up", "full body checkup", "full body check up", "master health checkup", "wellness package", "body checkup"],
    ["hormone", "hormonal", "hormones"],
    ["24 hour", "24 hr", "24 hrs", "24hrs", "24h"],
  ];

  // Optional words: they add to the score when found but never hide an item
  // ("ct scan brain" still finds "CT Brain Plain").
  const STOP = new Set([
    "test", "tests", "scan", "scans", "study", "studies", "report", "exam", "examination",
    "investigation", "ka", "ki", "ke", "ko", "of", "the", "and", "with", "for", "in", "on",
    "serum", "please", "karna", "hai", "view", "views",
  ]);

  // trigger (compacted name) -> [group index]; group index -> [{ text, tokens, key }]
  const TRIGGERS = new Map();
  const GROUP_TERMS = GROUPS.map((members, groupIndex) => {
    const terms = [];
    members.forEach((raw) => {
      const expandOnly = raw.charAt(0) === "~";
      const text = expandOnly ? raw.slice(1) : raw;
      const tokens = tokenize(text);
      const key = tokens.join("");
      if (!key) return;
      terms.push({ text, tokens, key });
      if (!expandOnly) {
        const list = TRIGGERS.get(key) || [];
        if (!list.includes(groupIndex)) list.push(groupIndex);
        TRIGGERS.set(key, list);
      }
    });
    return terms;
  });

  /* ----------------------------------------------------------------- index */

  const WEIGHT = { name: 1, short: 1, code: 1, alias: 0.85, syn: 0.62, tag: 0.5 };
  const MAX_JOIN = 4;

  function addTerm(map, term, kind, src) {
    if (!term) return;
    const w = WEIGHT[kind];
    const prev = map.get(term);
    if (!prev || prev.w < w) map.set(term, { w, kind, src });
  }

  // tokens + every run of 2..MAX_JOIN neighbouring tokens glued together, so
  // "x ray" also holds "xray" and "hb a1c" also holds "hba1c"
  function tokenRuns(tokens) {
    const out = tokens.slice();
    for (let size = 2; size <= MAX_JOIN; size += 1) {
      for (let i = 0; i + size <= tokens.length; i += 1) out.push(tokens.slice(i, i + size).join(""));
    }
    return out;
  }

  function toList(value) {
    if (value == null) return [];
    if (Array.isArray(value)) return value;
    return [value];
  }

  // offsets where each word begins once the words are glued together
  function wordStarts(tokens) {
    const starts = new Set();
    let at = 0;
    tokens.forEach((t) => {
      starts.add(at);
      at += t.length;
    });
    return starts;
  }

  // glued query inside a glued name, but only from the start of a word:
  // "echo" must not match "tub(e cho)langiogram"
  function innerWordHit(glued, starts, c) {
    let i = glued.indexOf(c, 1);
    while (i > 0) {
      if (starts.has(i)) return true;
      i = glued.indexOf(c, i + 1);
    }
    return false;
  }

  function buildEntry(item, fields, position) {
    const terms = new Map();
    const name = String(fields.name || "");
    const shortName = String(fields.shortName || "");
    const aliases = toList(fields.aliases).map((a) => String(a || "").trim()).filter(Boolean);
    const tags = toList(fields.tags).map((t) => String(t || "").trim()).filter(Boolean);
    const code = fields.code == null || fields.code === "" ? "" : String(fields.code).trim().toLowerCase();
    const rankValue = fields.rank == null || fields.rank === "" ? NaN : Number(fields.rank);
    const rank = Number.isFinite(rankValue) ? rankValue : Infinity;

    const nameTokens = tokenize(name);
    const shortTokens = tokenize(shortName);
    const triggerKeys = [];
    const scan = (tokens, kind, src) => {
      tokenRuns(tokens).forEach((term) => {
        addTerm(terms, term, kind, src);
        triggerKeys.push(term);
      });
    };
    scan(nameTokens, "name", -1);
    scan(shortTokens, "short", -1);
    aliases.forEach((alias, i) => scan(tokenize(alias), "alias", i));
    tags.forEach((tag) => scan(tokenize(tag), "tag", -1));

    // one level of synonyms: never synonyms of synonyms
    const groups = new Set();
    triggerKeys.forEach((key) => {
      const hit = TRIGGERS.get(key);
      if (hit) hit.forEach((g) => groups.add(g));
    });
    groups.forEach((g) => {
      GROUP_TERMS[g].forEach((t) => {
        t.tokens.forEach((tok) => addTerm(terms, tok, "syn", -1));
        addTerm(terms, t.key, "syn", -1);
      });
    });

    return {
      item,
      position,
      rank,
      name,
      aliases,
      code,
      nameTokens,
      shortTokens,
      nameCompact: nameTokens.join(""),
      shortCompact: shortTokens.join(""),
      aliasCompacts: aliases.map(compact),
      nameStarts: wordStarts(nameTokens),
      aliasStarts: aliases.map((a) => wordStarts(tokenize(a))),
      terms,
      termList: Array.from(terms.entries()),
    };
  }

  /* --------------------------------------------------------------- matching */

  // Optimal string alignment distance (Damerau-Levenshtein without repeats),
  // stopped early once it is above max.
  function editDistance(a, b, max) {
    const la = a.length;
    const lb = b.length;
    if (Math.abs(la - lb) > max) return max + 1;
    let prevPrev = null;
    let prev = new Array(lb + 1);
    for (let j = 0; j <= lb; j += 1) prev[j] = j;
    for (let i = 1; i <= la; i += 1) {
      const cur = new Array(lb + 1);
      cur[0] = i;
      let rowMin = cur[0];
      for (let j = 1; j <= lb; j += 1) {
        const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
        let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        if (prevPrev && i > 1 && j > 1 && a.charCodeAt(i - 1) === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === b.charCodeAt(j - 1)) {
          v = Math.min(v, prevPrev[j - 2] + 1);
        }
        cur[j] = v;
        if (v < rowMin) rowMin = v;
      }
      if (rowMin > max) return max + 1;
      prevPrev = prev;
      prev = cur;
    }
    return prev[lb];
  }

  const fuzzyBudget = (len) => (len >= 7 ? 2 : len >= 4 ? 1 : 0);

  // Best way one query word matches an entry: exact > prefix > typo.
  function matchToken(entry, qt, allowFuzzy) {
    const exact = entry.terms.get(qt);
    let best = exact ? { score: 100 * exact.w, kind: exact.kind, src: exact.src, fuzzy: false } : null;
    if (best && best.kind !== "syn" && best.kind !== "tag") return best;

    for (let i = 0; i < entry.termList.length; i += 1) {
      const term = entry.termList[i][0];
      if (term.length <= qt.length || term.charCodeAt(0) !== qt.charCodeAt(0) || term.indexOf(qt) !== 0) continue;
      const info = entry.termList[i][1];
      const score = (55 + 30 * (qt.length / term.length)) * info.w;
      if (!best || score > best.score) best = { score, kind: info.kind, src: info.src, fuzzy: false };
    }
    if (best || !allowFuzzy) return best;

    const budget = fuzzyBudget(qt.length);
    if (!budget) return null;
    for (let i = 0; i < entry.termList.length; i += 1) {
      const term = entry.termList[i][0];
      if (term.length < 3 || term.charCodeAt(0) !== qt.charCodeAt(0)) continue;
      const info = entry.termList[i][1];
      let d = editDistance(qt, term, budget);
      if (d > budget && term.length > qt.length) d = editDistance(qt, term.slice(0, qt.length), budget);
      if (d <= budget) {
        const score = (30 - 6 * d) * info.w;
        if (!best || score > best.score) best = { score, kind: info.kind, src: info.src, fuzzy: true };
      }
    }
    return best;
  }

  function parseQuery(query) {
    const raw = String(query == null ? "" : query).trim();
    const tokens = tokenize(raw);
    let required = tokens.filter((t) => !STOP.has(t));
    let optional = tokens.filter((t) => STOP.has(t));
    if (!required.length) {
      required = optional;
      optional = [];
    }
    return { raw: raw.toLowerCase(), tokens, required, optional, compact: tokens.join("") };
  }

  // Each required word must match. A word that does not match alone may
  // match glued to its neighbour ("hba 1c" -> "hba1c").
  function matchRequired(entry, words, allowFuzzy) {
    const out = [];
    for (let i = 0; i < words.length; i += 1) {
      let m = matchToken(entry, words[i], false);
      if (!m && i + 1 < words.length) {
        const glued = matchToken(entry, words[i] + words[i + 1], false);
        if (glued) {
          out.push(glued, glued);
          i += 1;
          continue;
        }
      }
      if (!m && out.length) {
        const glued = matchToken(entry, words[i - 1] + words[i], false);
        if (glued) {
          out[out.length - 1] = glued;
          out.push(glued);
          continue;
        }
      }
      if (!m && allowFuzzy) m = matchToken(entry, words[i], true);
      if (!m) return null;
      out.push(m);
    }
    return out;
  }

  function scoreEntry(entry, q, allowFuzzy) {
    let score = 0;
    let via = null;
    let fuzzy = false;

    const codeHit = entry.code && q.raw === entry.code;
    const matches = matchRequired(entry, q.required, allowFuzzy);

    // the whole query, spaces removed, inside a name ("usgwa", "hba1c", "xraych")
    let compactScore = 0;
    let compactVia = null;
    if (q.compact.length >= 2) {
      const c = q.compact;
      if (entry.shortCompact === c) compactScore = 1300;
      else if (entry.nameCompact === c) compactScore = Math.max(compactScore, 1200);
      if (entry.shortCompact && entry.shortCompact.indexOf(c) === 0) compactScore = Math.max(compactScore, 420);
      if (entry.nameCompact.indexOf(c) === 0) compactScore = Math.max(compactScore, 360);
      else if (c.length >= 3 && innerWordHit(entry.nameCompact, entry.nameStarts, c)) compactScore = Math.max(compactScore, 140);
      entry.aliasCompacts.forEach((ac, i) => {
        let s = 0;
        if (ac === c) s = 900;
        else if (ac.indexOf(c) === 0) s = 220;
        else if (c.length >= 3 && innerWordHit(ac, entry.aliasStarts[i], c)) s = 100;
        if (s > compactScore) {
          compactScore = s;
          compactVia = entry.aliases[i];
        }
      });
    }

    if (!matches) {
      if (codeHit) return { score: 5000, via: null, fuzzy: false };
      if (compactScore >= 100 && q.compact.length >= 3) return { score: 250 + compactScore, via: compactVia, fuzzy: false };
      return null;
    }

    let inName = 0;
    let aliasSrc = -1;
    matches.forEach((m) => {
      score += m.score;
      if (m.fuzzy) fuzzy = true;
      if (m.kind === "name" || m.kind === "short") inName += 1;
      if (m.kind === "alias" && aliasSrc === -1) aliasSrc = m.src;
    });
    q.optional.forEach((t) => {
      const m = matchToken(entry, t, false);
      if (m) score += m.score * 0.2;
    });

    if (codeHit) score += 5000;
    score += compactScore;
    if (inName === matches.length) score += 150;
    const firstWord = q.required[0];
    const lead = entry.shortTokens[0] && entry.shortTokens[0].indexOf(firstWord) === 0
      ? true
      : entry.nameTokens[0] && entry.nameTokens[0].indexOf(firstWord) === 0;
    if (lead) score += 60;
    score -= Math.min(60, entry.name.length * 0.35);

    if (inName < matches.length) {
      if (aliasSrc >= 0) via = entry.aliases[aliasSrc];
      else if (compactVia) via = compactVia;
    }
    return { score, via, fuzzy };
  }

  const SCORE_BAND = 20;

  function byRank(a, b) {
    if (a === b) return 0;
    return a < b ? -1 : 1;
  }

  function createIndex(items, getFields) {
    const read = typeof getFields === "function" ? getFields : (it) => it;
    const entries = [];
    toList(items).forEach((item, position) => {
      if (!item) return;
      entries.push(buildEntry(item, read(item) || {}, position));
    });

    function search(query, options) {
      const opts = options || {};
      const q = parseQuery(query);
      if (!q.tokens.length) return [];
      const accept = typeof opts.filter === "function" ? opts.filter : null;
      const limit = Number(opts.limit) > 0 ? Number(opts.limit) : Infinity;

      const found = [];
      const seen = new Set();
      entries.forEach((entry) => {
        if (accept && !accept(entry.item)) return;
        const r = scoreEntry(entry, q, false);
        if (r) {
          found.push({ entry, score: r.score, via: r.via, fuzzy: false });
          seen.add(entry);
        }
      });
      // typo pass only when nothing matched as typed (else it adds noise)
      if (found.length === 0 && opts.fuzzy !== false) {
        entries.forEach((entry) => {
          if (seen.has(entry) || (accept && !accept(entry.item))) return;
          const r = scoreEntry(entry, q, true);
          if (r) found.push({ entry, score: r.score - 40, via: r.via, fuzzy: true });
        });
      }

      // Near-equal scores (a few points of name-length difference) follow the
      // lab's own test order when a rank is given, so common studies stay
      // first; without one, the exact score decides (shorter names first).
      const band = (r) => Math.floor(r.score / SCORE_BAND);
      found.sort((a, b) => (band(b) - band(a))
        || byRank(a.entry.rank, b.entry.rank)
        || (b.score - a.score)
        || a.entry.name.localeCompare(b.entry.name)
        || (a.entry.position - b.entry.position));
      const out = [];
      for (let i = 0; i < found.length && out.length < limit; i += 1) {
        out.push({ item: found[i].entry.item, score: Math.round(found[i].score), via: found[i].via, fuzzy: found[i].fuzzy });
      }
      return out;
    }

    return { search, size: entries.length };
  }

  function filterList(items, query, getFields) {
    if (!String(query || "").trim()) return toList(items).slice();
    return createIndex(items, getFields).search(query).map((r) => r.item);
  }

  /* -------------------------------------------------------------- display */

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // Escapes text and wraps every word that a query word starts.
  function highlight(text, query, options) {
    const opts = options || {};
    const open = opts.open || "<mark>";
    const close = opts.close || "</mark>";
    const source = String(text == null ? "" : text);
    const words = tokenize(query).filter((t) => !STOP.has(t));
    if (!words.length) return escapeHtml(source);
    const re = /[A-Za-z0-9À-ɏ]+/g;
    const parts = [];
    let m;
    while ((m = re.exec(source))) parts.push({ start: m.index, end: m.index + m[0].length, word: fold(m[0]).replace(/[^a-z0-9]/g, "") });

    const marked = parts.map(() => false);
    words.forEach((w) => {
      for (let i = 0; i < parts.length; i += 1) {
        const pw = parts[i].word;
        if (!pw) continue;
        if (pw.indexOf(w) === 0) {
          marked[i] = true;
          continue;
        }
        // typed without the separator: "xray" over "X-Ray", "hba1c" over "Hb A1c"
        if (w.indexOf(pw) !== 0) continue;
        let acc = pw;
        let j = i;
        while (acc.length < w.length && j + 1 < parts.length) {
          j += 1;
          acc += parts[j].word;
        }
        if (acc.indexOf(w) === 0) for (let k = i; k <= j; k += 1) marked[k] = true;
      }
    });

    let html = "";
    let last = 0;
    parts.forEach((p, i) => {
      if (!marked[i]) return;
      html += escapeHtml(source.slice(last, p.start)) + open + escapeHtml(source.slice(p.start, p.end)) + close;
      last = p.end;
    });
    return html + escapeHtml(source.slice(last));
  }

  root.LFTestSearch = {
    createIndex,
    filterList,
    highlight,
    tokenize,
    fold,
    compact,
    parseQuery,
    editDistance,
    groups: GROUPS,
  };
})(typeof window !== "undefined" ? window : globalThis);
