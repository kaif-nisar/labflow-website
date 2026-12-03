/**
 * Built-in library of qualitative (text-type) result values offered in the
 * Enter Result value picker. Seeded into every lab by
 * testReferenceValue.controller, so labs never have to type these in.
 *
 * Each entry: [valueName, abnormal, sinceVersion?]
 *   abnormal      N = normal, A = abnormal (default interpretation)
 *   sinceVersion  library version the value was added in (default 1)
 *
 * At entry time the page refines the flag per row:
 *   1. a numeric reference range ("0 - 5") is compared numerically, so "2-4"
 *      is normal there and "10-15" is high, regardless of the flag below;
 *   2. a result identical to the printed reference (e.g. "Positive" where the
 *      reference reads "Positive") is normal;
 *   3. a negative-type reference ("Absent", "Nil") makes negative synonyms
 *      normal and positive-type results abnormal;
 *   4. otherwise this flag is used. Labs can change any flag from the picker.
 *
 * Adding values: append them with sinceVersion = the new version number and
 * bump DEFAULT_TEXT_VALUES_VERSION. Labs then receive only the new values, so
 * anything a lab deleted earlier is not brought back.
 */
export const DEFAULT_TEXT_VALUES_VERSION = 2;

const N = false; // normal
const A = true;  // abnormal
const V2 = 2;

export const DEFAULT_TEXT_VALUE_GROUPS = [
    {
        group: "Result",
        values: [
            ["Negative", N], ["Positive", A],
            ["Absent", N], ["Present", A],
            ["Nil", N], ["Not Seen", N], ["Seen", A, V2], ["Not Found", N, V2],
            ["Not Detected", N], ["Detected", A],
            ["Non-Reactive", N], ["Reactive", A], ["Weakly Reactive", A],
            ["Weakly Positive", A, V2], ["Strongly Positive", A, V2],
            ["Low Positive", A, V2], ["High Positive", A, V2],
            ["Positive for IgM", A, V2], ["Positive for IgG", A, V2], ["Negative for IgM and IgG", N, V2],
            ["Agglutination Seen", A, V2], ["No Agglutination", N, V2],
            ["Normal", N], ["Abnormal", A], ["Within Normal Limits", N], ["Physiological", N, V2],
            ["Satisfactory", N, V2], ["Unsatisfactory", A, V2],
            ["Equivocal", A], ["Borderline", A], ["Indeterminate", A], ["Inconclusive", A, V2],
            ["Invalid - Repeat Test Advised", A, V2],
            ["Trace", A], ["Occasional", N], ["Few", N],
            ["Adequate", N], ["Increased", A], ["Decreased", A], ["Reduced", A],
            ["Elevated", A, V2], ["High", A, V2], ["Low", A, V2],
            ["Not Done", N, V2], ["Not Applicable", N, V2],
            ["Sample Haemolysed", A, V2], ["Sample Lipaemic", A, V2], ["Sample Clotted", A, V2],
        ],
    },
    {
        group: "Grade",
        values: [
            ["+", A], ["++", A], ["+++", A], ["++++", A],
            ["Rare", N, V2], ["Very Few", N, V2], ["Scanty", A, V2],
            ["Mild", A], ["Moderate", A], ["Severe", A], ["Marked", A, V2],
            ["Many", A, V2], ["Heavy", A, V2],
            ["Plenty", A], ["Numerous", A], ["Packed Field", A], ["Full Field", A, V2],
        ],
    },
    {
        group: "Colour",
        values: [
            ["Pale Yellow", N], ["Light Yellow", N, V2], ["Straw", N], ["Yellow", N],
            ["Bright Yellow", N, V2], ["Yellowish", N, V2],
            ["Colourless", A], ["Dark Yellow", A], ["Amber", A], ["Orange", A],
            ["Red", A], ["Reddish", A], ["Dark Red", A, V2], ["Pink", A, V2], ["Smoky", A, V2],
            ["Reddish Brown", A, V2], ["Tea Coloured", A, V2], ["Cola Coloured", A, V2],
            ["Brown", N], ["Yellowish Brown", N, V2], ["Dark Brown", A],
            ["Black", A], ["Tarry Black", A, V2],
            ["Greenish", A], ["Greenish Yellow", A, V2], ["Blue Green", A, V2],
            ["Clay Coloured", A], ["Milky", A], ["Greyish White", N],
        ],
    },
    {
        group: "Appearance",
        values: [
            ["Clear", N], ["Crystal Clear", N, V2], ["Transparent", N, V2],
            ["Slightly Hazy", A, V2], ["Hazy", A], ["Slightly Turbid", A], ["Turbid", A],
            ["Cloudy", A], ["Opalescent", A, V2], ["Frothy", A, V2],
            ["Formed", N], ["Semi-formed", N], ["Semi-solid", N, V2],
            ["Loose", A], ["Watery", A], ["Hard", A], ["Tarry", A, V2],
            ["Mucoid", A], ["Blood Stained", A],
        ],
    },
    {
        group: "Odour",
        values: [
            ["Aromatic", N, V2], ["Characteristic", N, V2], ["Faecal", N, V2],
            ["Ammoniacal", A, V2], ["Fruity", A, V2], ["Foul Smelling", A, V2], ["Offensive", A, V2],
        ],
    },
    {
        group: "Reaction",
        values: [
            ["Acidic", N], ["Slightly Acidic", N, V2], ["Neutral", N],
            ["Slightly Alkaline", A, V2], ["Alkaline", A],
        ],
    },
    {
        // Per-field counts (HPF / LPF). Compared numerically when the reference is a range.
        group: "Microscopy count",
        values: [
            ["0-1", N], ["0-2", N, V2], ["1-2", N], ["1-3", N, V2], ["2-3", N], ["2-4", N],
            ["3-4", A, V2], ["3-5", A], ["4-6", A], ["5-10", A], ["6-8", A, V2], ["8-10", A, V2],
            ["10-15", A], ["15-20", A], ["20-25", A], ["25-30", A], ["30-40", A], ["40-50", A], [">50", A],
        ],
    },
    {
        // Urine / fluid microscopy: crystals, casts and other formed elements.
        group: "Crystals & casts",
        values: [
            ["Amorphous Phosphates", N], ["Amorphous Urates", N],
            ["Calcium Phosphate Crystals", N, V2], ["Calcium Carbonate Crystals", N, V2],
            ["Calcium Oxalate Crystals", A], ["Uric Acid Crystals", A], ["Triple Phosphate Crystals", A],
            ["Ammonium Biurate Crystals", A, V2], ["Cystine Crystals", A, V2], ["Bilirubin Crystals", A, V2],
            ["Tyrosine Crystals", A, V2], ["Leucine Crystals", A, V2], ["Cholesterol Crystals", A, V2],
            ["Sulphonamide Crystals", A, V2],
            ["Hyaline Casts", N], ["Granular Casts", A], ["RBC Casts", A], ["WBC Casts", A], ["Waxy Casts", A],
            ["Fatty Casts", A, V2], ["Epithelial Casts", A, V2], ["Broad Casts", A, V2],
            ["Mucus Threads Present", N, V2], ["Spermatozoa Seen", N, V2],
            ["Bacteria Seen", A, V2], ["Budding Yeast Cells", A], ["Fungal Hyphae Seen", A, V2],
            ["Trichomonas vaginalis Seen", A],
        ],
    },
    {
        group: "Parasites",
        values: [
            ["Malarial Parasite Not Seen", N],
            ["Plasmodium vivax Seen", A], ["Plasmodium falciparum Seen", A], ["Mixed Malarial Infection Seen", A],
            ["Ring Forms of P. falciparum Seen", A, V2], ["Gametocytes of P. falciparum Seen", A, V2],
            ["Trophozoites of P. vivax Seen", A, V2], ["Schizonts of P. vivax Seen", A, V2],
            ["No Haemoparasites Seen", N], ["Microfilaria Seen", A], ["Leishmania Donovan Bodies Seen", A, V2],
            ["Ova / Cysts Not Seen", N],
            ["Cysts of Entamoeba histolytica Seen", A], ["Trophozoites of Entamoeba histolytica Seen", A, V2],
            ["Cysts of Giardia lamblia Seen", A], ["Trophozoites of Giardia lamblia Seen", A, V2],
            ["Ova of Ascaris lumbricoides Seen", A], ["Ova of Hookworm Seen", A],
            ["Ova of Trichuris trichiura Seen", A, V2], ["Ova of Enterobius vermicularis Seen", A, V2],
            ["Ova of Hymenolepis nana Seen", A, V2], ["Ova of Taenia species Seen", A, V2],
            ["Larvae of Strongyloides stercoralis Seen", A, V2], ["Ova of Schistosoma haematobium Seen", A, V2],
        ],
    },
    {
        group: "Stool",
        values: [
            ["Vegetable Cells Seen", N, V2], ["Fat Globules Seen", A, V2], ["Starch Granules Seen", A, V2],
            ["Undigested Food Particles Seen", A, V2], ["Muscle Fibres Seen", A, V2],
            ["Charcot-Leyden Crystals Seen", A, V2], ["Macrophages Seen", A, V2],
        ],
    },
    {
        group: "Culture",
        values: [
            ["No Growth", N], ["No Growth after 48 hrs of Incubation", N], ["Sterile", N, V2],
            ["No Organisms Seen", N, V2], ["Normal Commensal Flora", N],
            ["Growth Present", A], ["Mixed Growth - Repeat Sample Advised", A],
            ["Significant Bacteriuria", A, V2], ["Insignificant Bacteriuria", N, V2],
            ["Colony Count More than 10^5 CFU/ml", A, V2], ["Colony Count Less than 10^4 CFU/ml", N, V2],
            ["Gram Positive Cocci Seen", A], ["Gram Positive Bacilli Seen", A, V2],
            ["Gram Negative Bacilli Seen", A], ["Gram Negative Cocci Seen", A, V2],
            ["Gram Negative Diplococci Seen", A, V2],
            ["Acid Fast Bacilli Seen", A], ["Acid Fast Bacilli Not Seen", N],
            ["Pus Cells Seen", A], ["Clue Cells Seen", A, V2],
            ["Escherichia coli Isolated", A, V2], ["Klebsiella pneumoniae Isolated", A, V2],
            ["Pseudomonas aeruginosa Isolated", A, V2], ["Proteus mirabilis Isolated", A, V2],
            ["Enterobacter species Isolated", A, V2], ["Citrobacter species Isolated", A, V2],
            ["Acinetobacter baumannii Isolated", A, V2],
            ["Staphylococcus aureus Isolated", A, V2], ["Coagulase Negative Staphylococcus Isolated", A, V2],
            ["Enterococcus species Isolated", A, V2], ["Streptococcus pyogenes Isolated", A, V2],
            ["Streptococcus pneumoniae Isolated", A, V2],
            ["Salmonella Typhi Isolated", A, V2], ["Salmonella Paratyphi A Isolated", A, V2],
            ["Shigella species Isolated", A, V2],
            ["Candida albicans Isolated", A, V2], ["Candida species (non-albicans) Isolated", A, V2],
        ],
    },
    {
        group: "Sensitivity",
        values: [
            ["Sensitive", N, V2], ["Intermediate", A, V2], ["Resistant", A, V2],
        ],
    },
    {
        group: "Blood group",
        values: [
            ["A Positive", N], ["A Negative", N], ["B Positive", N], ["B Negative", N],
            ["AB Positive", N], ["AB Negative", N], ["O Positive", N], ["O Negative", N],
            ["Rh Positive", N], ["Rh Negative", N],
            ["Weak D (Du) Positive", N, V2], ["Bombay Phenotype (Oh)", N, V2],
        ],
    },
    {
        group: "Blood bank",
        values: [
            ["Compatible", N, V2], ["Incompatible", A, V2],
            ["Antibody Screen Negative", N, V2], ["Antibody Screen Positive", A, V2],
            ["No Haemolysis", N, V2], ["Haemolysis Seen", A, V2],
        ],
    },
    {
        // Widal: titres of 1:160 and above are conventionally significant.
        group: "Widal titre",
        values: [
            ["1:20", N], ["1:40", N], ["1:80", N], ["1:160", A], ["1:320", A], ["1:640", A], ["1:1280", A, V2],
        ],
    },
    {
        group: "Smear",
        values: [
            ["Normocytic Normochromic", N], ["Normal Morphology", N, V2],
            ["Microcytic Hypochromic", A], ["Normocytic Hypochromic", A, V2], ["Macrocytic", A],
            ["Dimorphic Picture", A], ["Hypochromia", A, V2], ["Polychromasia", A, V2],
            ["Anisocytosis", A], ["Poikilocytosis", A],
            ["Target Cells Seen", A, V2], ["Spherocytes Seen", A, V2], ["Schistocytes Seen", A, V2],
            ["Sickle Cells Seen", A, V2], ["Tear Drop Cells Seen", A, V2], ["Nucleated RBCs Seen", A, V2],
            ["Rouleaux Formation Seen", A, V2], ["Basophilic Stippling Seen", A, V2],
            ["Howell-Jolly Bodies Seen", A, V2],
            ["Leucocytosis", A, V2], ["Leucopenia", A, V2], ["Neutrophilia", A, V2], ["Neutropenia", A, V2],
            ["Lymphocytosis", A, V2], ["Lymphopenia", A, V2], ["Eosinophilia", A, V2], ["Monocytosis", A, V2],
            ["Shift to Left", A, V2], ["Hypersegmented Neutrophils", A, V2], ["Toxic Granules Seen", A],
            ["Atypical Lymphocytes Seen", A], ["Immature Cells Seen", A, V2], ["No Immature Cells Seen", N, V2],
            ["Blast Cells Seen", A], ["No Abnormal Cells Seen", N],
            ["Platelets Adequate", N, V2], ["Thrombocytopenia", A, V2], ["Thrombocytosis", A, V2],
            ["Giant Platelets Seen", A, V2], ["Platelet Clumps Seen", A, V2], ["Pancytopenia", A, V2],
            ["LE Cells Seen", A, V2], ["LE Cells Not Seen", N, V2],
        ],
    },
    {
        group: "Semen",
        values: [
            ["Complete Liquefaction", N], ["Liquefied within 30 Minutes", N, V2], ["Incomplete Liquefaction", A],
            ["Normal Viscosity", N, V2], ["Increased Viscosity", A, V2],
            ["Normozoospermia", N], ["Oligozoospermia", A], ["Asthenozoospermia", A],
            ["Teratozoospermia", A, V2], ["Oligoasthenozoospermia", A, V2],
            ["Oligoasthenoteratozoospermia", A, V2], ["Necrozoospermia", A, V2],
            ["Cryptozoospermia", A, V2], ["Azoospermia", A], ["Aspermia", A, V2], ["Hypospermia", A, V2],
        ],
    },
    {
        // CSF, pleural / ascitic / synovial fluid and sputum.
        group: "Body fluid",
        values: [
            ["Serous", N, V2], ["Salivary", N, V2], ["Transudate", N, V2], ["No Clot Formed", N, V2],
            ["Exudate", A, V2], ["Purulent", A, V2], ["Mucopurulent", A, V2], ["Haemorrhagic", A, V2],
            ["Sero-sanguineous", A, V2], ["Xanthochromic", A, V2], ["Chylous", A, V2],
            ["Blood Tinged", A, V2], ["Cobweb Clot Formed", A, V2],
        ],
    },
];

/** Flat list with a stable global order: [{ valueName, isAbnormal, group, sortOrder, since }]. */
export function getDefaultTextValues() {
    const out = [];
    const seen = new Set();
    DEFAULT_TEXT_VALUE_GROUPS.forEach(({ group, values }) => {
        values.forEach(([valueName, isAbnormal, since = 1]) => {
            const key = valueName.trim().toLowerCase();
            if (seen.has(key)) return;
            seen.add(key);
            out.push({ valueName, isAbnormal, group, sortOrder: out.length + 1, since });
        });
    });
    return out;
}
