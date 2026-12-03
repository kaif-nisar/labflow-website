/**
 * Extended clinical library of qualitative result values — values that are
 * NOT in the built-in default library (defaultTextReferenceValues.js) but are
 * commonly printed on Indian pathology reports.
 *
 * Unlike the built-in library this list is never seeded automatically. The AI
 * Copilot offers it when a lab asks to "add all possible result values", and the
 * lab reviews it on a preview card before anything is saved.
 *
 * Each entry: [valueName, abnormal]   N = normal, A = abnormal
 * Values whose text already says what the parameter is ("Occult Blood
 * Positive") are left out: the parameter name prints next to the value, so the
 * plain "Positive" / "Absent" values already cover them.
 */
import { DEFAULT_TEXT_VALUE_GROUPS } from "./defaultTextReferenceValues.js";

const N = false; // normal
const A = true;  // abnormal

export const EXTENDED_TEXT_VALUE_GROUPS = [
    {
        group: "Result",
        values: [
            ["No Abnormality Detected", N],
            ["Moderately Positive", A], ["Faintly Positive", A],
            ["Strongly Reactive", A], ["Moderately Reactive", A],
            ["Sample Icteric", A], ["Insufficient Sample", A], ["Sample Not Received", A],
            ["Repeat Sample Advised", A],
        ],
    },
    {
        // Dipstick / strip grading as printed by urine analysers.
        group: "Grade",
        values: [
            ["1+", A], ["2+", A], ["3+", A], ["4+", A],
            ["Small", A], ["Large", A], ["Abundant", A],
        ],
    },
    {
        group: "Colour",
        values: [
            ["Straw Yellow", N], ["Light Brown", N],
            ["Deep Yellow", A], ["Whitish", A], ["Bloody", A], ["Port Wine", A],
        ],
    },
    {
        // Includes stool consistency.
        group: "Appearance",
        values: [
            ["Slightly Cloudy", A], ["Very Turbid", A],
            ["Soft", N], ["Semi-liquid", A], ["Liquid", A], ["Bulky", A], ["Greasy", A],
        ],
    },
    {
        group: "Odour",
        values: [
            ["Pungent", A], ["Musty", A],
        ],
    },
    {
        group: "Microscopy count",
        values: [
            ["0-3", N], ["0-4", N], ["0-5", N],
            ["3-6", A], ["5-8", A], ["10-12", A], ["12-15", A], ["10-20", A], ["20-30", A],
            ["50-60", A], ["60-80", A], ["80-100", A], [">100", A],
            ["Too Numerous to Count", A],
        ],
    },
    {
        group: "Crystals & casts",
        values: [
            ["Squamous Epithelial Cells Seen", N], ["Transitional Epithelial Cells Seen", N],
            ["Renal Tubular Epithelial Cells Seen", A], ["Oval Fat Bodies Seen", A],
            ["Cellular Casts", A], ["Hippuric Acid Crystals", A],
        ],
    },
    {
        group: "Parasites",
        values: [
            ["Plasmodium ovale Seen", A], ["Plasmodium malariae Seen", A],
            ["Positive for P. falciparum", A], ["Positive for P. vivax", A],
            ["Positive for P. falciparum and P. vivax (Mixed)", A],
            ["Cysts of Entamoeba coli Seen", A], ["Cryptosporidium Oocysts Seen", A],
            ["Cyclospora Oocysts Seen", A], ["Isospora belli Oocysts Seen", A],
            ["Balantidium coli Seen", A], ["Trypanosomes Seen", A],
        ],
    },
    {
        group: "Culture",
        values: [
            ["No Growth after 24 hrs of Incubation", N], ["No Growth after 72 hrs of Incubation", N],
            ["No Growth after 5 Days of Incubation", N], ["No Growth after 7 Days of Incubation", N],
            ["No Pathogen Isolated", N], ["Pus Cells Not Seen", N],
            ["Contaminant Growth - Repeat Sample Advised", A],
            // Gram stain
            ["Gram Positive Cocci in Clusters Seen", A], ["Gram Positive Cocci in Chains Seen", A],
            ["Gram Positive Cocci in Pairs Seen", A], ["Gram Negative Coccobacilli Seen", A],
            ["Pseudohyphae Seen", A],
            // ZN stain grading (RNTCP / NTEP)
            ["AFB Seen (Scanty)", A], ["AFB Seen (1+)", A], ["AFB Seen (2+)", A], ["AFB Seen (3+)", A],
            // CBNAAT / TrueNat
            ["MTB Not Detected", N],
            ["MTB Detected - Rifampicin Resistance Not Detected", A],
            ["MTB Detected - Rifampicin Resistance Detected", A],
            ["MTB Detected - Rifampicin Resistance Indeterminate", A],
            // Organisms
            ["Klebsiella oxytoca Isolated", A], ["Serratia marcescens Isolated", A],
            ["Morganella morganii Isolated", A], ["Providencia species Isolated", A],
            ["Burkholderia cepacia Isolated", A], ["Stenotrophomonas maltophilia Isolated", A],
            ["Staphylococcus saprophyticus Isolated", A],
            ["Methicillin Resistant Staphylococcus aureus (MRSA) Isolated", A],
            ["Streptococcus agalactiae (Group B) Isolated", A], ["Viridans Streptococci Isolated", A],
            ["Enterococcus faecalis Isolated", A], ["Enterococcus faecium Isolated", A],
            ["Haemophilus influenzae Isolated", A], ["Neisseria gonorrhoeae Isolated", A],
            ["Neisseria meningitidis Isolated", A], ["Moraxella catarrhalis Isolated", A],
            ["Vibrio cholerae Isolated", A], ["Campylobacter species Isolated", A],
            ["Salmonella Paratyphi B Isolated", A], ["Salmonella species Isolated", A],
            ["Corynebacterium species Isolated", A],
            ["Candida tropicalis Isolated", A], ["Candida glabrata Isolated", A], ["Candida krusei Isolated", A],
            ["Cryptococcus neoformans Isolated", A], ["Aspergillus species Isolated", A],
        ],
    },
    {
        group: "Sensitivity",
        values: [
            ["Susceptible", N], ["Highly Sensitive", N], ["Not Tested", N],
            ["Susceptible Dose Dependent", A], ["Moderately Sensitive", A], ["Intrinsically Resistant", A],
            ["ESBL Producer", A], ["Carbapenemase Producer", A],
            ["Methicillin Sensitive (MSSA)", N], ["Methicillin Resistant (MRSA)", A],
            ["Vancomycin Resistant (VRE)", A], ["Inducible Clindamycin Resistance (D-test Positive)", A],
        ],
    },
    {
        // ABO subgroups are blood types, not disease findings.
        group: "Blood group",
        values: [
            ["A1 Positive", N], ["A1 Negative", N], ["A2 Positive", N], ["A2 Negative", N],
            ["A1B Positive", N], ["A1B Negative", N], ["A2B Positive", N], ["A2B Negative", N],
        ],
    },
    {
        group: "Blood bank",
        values: [
            ["Mixed Field Agglutination", A], ["Panagglutination", A],
        ],
    },
    {
        group: "Widal titre",
        values: [
            ["1:2560", A],
        ],
    },
    {
        group: "Smear",
        values: [
            ["Microcytic Normochromic", A],
            ["Elliptocytes Seen", A], ["Ovalocytes Seen", A], ["Pencil Cells Seen", A],
            ["Burr Cells Seen", A], ["Acanthocytes Seen", A], ["Stomatocytes Seen", A],
            ["Crenated RBCs Seen", A], ["Pappenheimer Bodies Seen", A], ["Cabot Rings Seen", A],
            ["Leucoerythroblastic Picture", A],
            ["Reactive Lymphocytes Seen", A], ["Band Forms Increased", A],
            ["Myelocytes Seen", A], ["Metamyelocytes Seen", A], ["Promyelocytes Seen", A],
            ["Auer Rods Seen", A], ["Smudge Cells Seen", A], ["Pelger-Huet Cells Seen", A],
            ["Hairy Cells Seen", A], ["Plasma Cells Seen", A], ["Basophilia", A], ["Eosinopenia", A],
            ["Platelets Reduced", A], ["Platelets Increased", A],
        ],
    },
    {
        group: "Semen",
        values: [
            ["Asthenoteratozoospermia", A], ["Oligoteratozoospermia", A], ["Globozoospermia", A],
            ["Leukocytospermia", A], ["Haemospermia", A],
        ],
    },
    {
        // CSF, pleural / ascitic fluid cytology and sputum.
        group: "Body fluid",
        values: [
            ["No Malignant Cells Seen", N], ["Mesothelial Cells Seen", N],
            ["Malignant Cells Seen", A], ["Atypical Cells Seen - Cytology Advised", A],
            ["Lymphocyte Predominant", A], ["Neutrophil Predominant", A],
            ["Blood Streaked", A], ["Rusty", A],
        ],
    },
];

const key = (value) => String(value).replace(/\s+/g, " ").trim().toLowerCase();

/** Flat list [{ valueName, isAbnormal, group }], minus anything the built-in library already has. */
export function getExtendedTextValues() {
    const seen = new Set();
    DEFAULT_TEXT_VALUE_GROUPS.forEach(({ values }) => values.forEach(([name]) => seen.add(key(name))));
    const out = [];
    EXTENDED_TEXT_VALUE_GROUPS.forEach(({ group, values }) => {
        values.forEach(([valueName, isAbnormal]) => {
            const k = key(valueName);
            if (seen.has(k)) return;
            seen.add(k);
            out.push({ valueName, isAbnormal, group });
        });
    });
    return out;
}
