/* ==========================================================================
   AI Copilot — Result Values (qualitative text results in the Enter Result
   value picker, managed on the Result Values page).

   Flow:
     1. chat:    detectResultValuesIntent() → buildResultValuesContext() gives
                 Gemini the lab's real list.
     2. chat:    Gemini returns MANAGE_RESULT_VALUES with create / update /
                 delete / bulkUpdate / bulkDelete / restoreDefaults.
                 planResultValueChanges() checks every item against the
                 database and returns a concrete plan (ids, before → after,
                 skipped items with reasons). Only this plan reaches the card.
     3. execute: executeResultValuesPlan() applies the items the user kept
                 ticked and returns an undo snapshot.
     4. undo:    undoResultValuesChanges() reverts that snapshot.
   ========================================================================== */
import mongoose from "mongoose";
import { TestReferenceValue } from "../models/testReferenceValue.model.js";
import {
  DEFAULT_TEXT_VALUE_GROUPS,
  getDefaultTextValues,
} from "../utils/defaultTextReferenceValues.js";
import { getExtendedTextValues } from "../utils/extendedTextReferenceValues.js";
import {
  ensureDefaultTextValues,
  resolveTenantId,
  VALUE_NAME_MAX,
} from "../controllers/testReferenceValue.controller.js";

export const RESULT_VALUES_ACTION = "MANAGE_RESULT_VALUES";
export const RESULT_VALUES_UNDO_ACTION = "UNDO_RESULT_VALUES";
export { resolveTenantId as resolveResultValuesTenantId };

// Names Gemini sometimes uses for the same action.
const ACTION_ALIASES = new Set([
  RESULT_VALUES_ACTION,
  "RESULT_VALUES",
  "BULK_RESULT_VALUES",
  "BATCH_RESULT_VALUES",
  "CREATE_RESULT_VALUE",
  "CREATE_RESULT_VALUES",
  "ADD_RESULT_VALUE",
  "ADD_RESULT_VALUES",
  "UPDATE_RESULT_VALUE",
  "UPDATE_RESULT_VALUES",
  "EDIT_RESULT_VALUE",
  "EDIT_RESULT_VALUES",
  "DELETE_RESULT_VALUE",
  "DELETE_RESULT_VALUES",
  "REMOVE_RESULT_VALUES",
]);

export const isResultValuesActionType = (type) =>
  ACTION_ALIASES.has(String(type || "").trim().toUpperCase());

const GROUP_MAX = 60;
const MAX_CHANGES = 2000; // same ceiling as the Result Values bulk endpoint
const NO_GROUP_LABEL = "No group";

const LIBRARY_GROUPS = DEFAULT_TEXT_VALUE_GROUPS.map((g) => g.group);
// Display labels used on the Result Values page → stored group name.
const GROUP_ALIASES = {
  "crystals, casts & other elements": "Crystals & casts",
  "crystals and casts": "Crystals & casts",
  "smear / morphology": "Smear",
  "morphology": "Smear",
  "csf, body fluid & sputum": "Body fluid",
  "body fluids": "Body fluid",
  "microscopy count (per hpf / lpf)": "Microscopy count",
  "antibiotic sensitivity": "Sensitivity",
  "color": "Colour",
  "colours": "Colour",
  "colors": "Colour",
  "widal": "Widal titre",
  "widal titer": "Widal titre",
};
const NO_GROUP_WORDS = new Set([
  "none", "no group", "nogroup", "ungrouped", "your values (no group)", "null", "-", "",
]);

/* ---------------- small helpers ---------------- */
const toArray = (value) => (Array.isArray(value) ? value : value == null ? [] : [value]);
const cleanText = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const nameKey = (value) => cleanText(value).toLowerCase();
// "Non Reactive" ≈ "Non-Reactive"; keeps + and : so "++" and "1:160" stay distinct,
// and "-" / "." between digits so "1-2" ≠ "12" and "2.5" ≠ "25".
const looseKey = (value) =>
  nameKey(value)
    .replace(/(\d)-(?=\d)/g, "$1~")
    .replace(/(\d)\.(?=\d)/g, "$1·")
    .replace(/[\s\-_.'"`()[\]{}]/g, "");
const groupLabel = (group) => (group ? group : NO_GROUP_LABEL);
const statusLabel = (isAbnormal) => (isAbnormal ? "Abnormal" : "Normal");
const groupRank = (group) => {
  if (!group) return 100000;
  const index = LIBRARY_GROUPS.indexOf(group);
  return index >= 0 ? index : 50000;
};
const byGroupThenOrder = (a, b) =>
  groupRank(a.group) - groupRank(b.group) ||
  String(a.group || "").localeCompare(String(b.group || "")) ||
  (Number(a.sortOrder) || 1e9) - (Number(b.sortOrder) || 1e9) ||
  String(a.valueName || "").localeCompare(String(b.valueName || ""));

const LIBRARY_BY_NAME = new Map(getDefaultTextValues().map((item) => [nameKey(item.valueName), item]));
const EXTENDED_VALUES = getExtendedTextValues();
const EXTENDED_BY_NAME = new Map(EXTENDED_VALUES.map((item) => [nameKey(item.valueName), item]));
// Every value LabFlow knows clinically (built-in first), by exact and loose name.
const KNOWN_VALUES = [...getDefaultTextValues(), ...EXTENDED_VALUES];
const KNOWN_BY_NAME = new Map();
const KNOWN_BY_LOOSE = new Map();
KNOWN_VALUES.forEach((item) => {
  if (!KNOWN_BY_NAME.has(nameKey(item.valueName))) KNOWN_BY_NAME.set(nameKey(item.valueName), item);
  const loose = looseKey(item.valueName);
  if (loose && !KNOWN_BY_LOOSE.has(loose)) KNOWN_BY_LOOSE.set(loose, item);
});
const findKnown = (name) => KNOWN_BY_NAME.get(nameKey(name)) || KNOWN_BY_LOOSE.get(looseKey(name)) || null;

/** true / false from isAbnormal, abnormal, status or flag; undefined when not given. */
function parseAbnormal(source) {
  if (!source || typeof source !== "object") return undefined;
  const raw = source.isAbnormal ?? source.abnormal ?? source.status ?? source.flag;
  if (typeof raw === "boolean") return raw;
  const text = String(raw ?? "").trim().toLowerCase();
  if (["true", "abnormal", "yes", "1", "a"].includes(text)) return true;
  if (["false", "normal", "no", "0", "n"].includes(text)) return false;
  return undefined;
}

/** Maps a group the AI wrote to the lab's stored group name ("" = no group, undefined = not given). */
function makeGroupResolver(values) {
  const known = new Map();
  LIBRARY_GROUPS.forEach((group) => known.set(group.toLowerCase(), group));
  values.forEach((value) => {
    if (value.group) known.set(String(value.group).toLowerCase(), value.group);
  });
  return (raw) => {
    if (raw === undefined || raw === null) return undefined;
    const text = cleanText(raw).slice(0, GROUP_MAX);
    const key = text.toLowerCase();
    if (NO_GROUP_WORDS.has(key)) return "";
    const alias = GROUP_ALIASES[key];
    return known.get(key) || (alias && known.get(alias.toLowerCase())) || alias || text;
  };
}

function indexValues(values) {
  const byId = new Map();
  const byName = new Map();
  const byLoose = new Map();
  values.forEach((value) => {
    byId.set(String(value._id), value);
    byName.set(nameKey(value.valueName), value);
    const loose = looseKey(value.valueName);
    if (loose && !byLoose.has(loose)) byLoose.set(loose, value);
  });
  return { byId, byName, byLoose };
}

function findByName(index, name) {
  const key = nameKey(name);
  if (!key) return null;
  return index.byName.get(key) || index.byLoose.get(looseKey(name)) || null;
}

/** ref = "Trace" | { id } | { valueName } | { currentName } */
function findValue(index, ref) {
  if (ref && typeof ref === "object") {
    const id = String(ref.id || ref._id || "");
    if (id && index.byId.has(id)) return index.byId.get(id);
    return findByName(index, ref.currentName ?? ref.oldName ?? ref.valueName ?? ref.name ?? ref.value);
  }
  return findByName(index, ref);
}

function refName(ref) {
  if (ref && typeof ref === "object") {
    return cleanText(ref.currentName ?? ref.oldName ?? ref.valueName ?? ref.name ?? ref.value ?? "");
  }
  return cleanText(ref);
}

/** Up to three existing names that look like what the AI asked for. */
function suggestNames(values, name) {
  const key = nameKey(name);
  const loose = looseKey(name);
  if (!key) return [];
  return values
    .filter((value) => {
      const candidate = nameKey(value.valueName);
      const candidateLoose = looseKey(value.valueName);
      return (
        (candidate.length > 1 && (candidate.includes(key) || key.includes(candidate))) ||
        (loose.length > 2 && candidateLoose.includes(loose))
      );
    })
    .slice(0, 3)
    .map((value) => value.valueName);
}

function notFoundReason(values, name) {
  const suggestions = suggestNames(values, name);
  return suggestions.length
    ? `not in your list — did you mean ${suggestions.map((s) => `"${s}"`).join(", ")}?`
    : "not in your list";
}

const snapshot = (doc) => ({
  valueName: doc.valueName,
  isAbnormal: Boolean(doc.isAbnormal),
  group: doc.group || "",
});

/**
 * Values matched by a bulk "where" filter (all conditions must hold).
 * where: { group | groups, isAbnormal | status, source: "custom" | "builtin",
 *          nameContains, names: [...], all: true }
 */
function selectValues(values, where, resolveGroup, index) {
  if (!where || typeof where !== "object") {
    return { error: "no filter given" };
  }
  const tests = [];

  const rawGroups = where.groups ?? where.group;
  if (rawGroups !== undefined) {
    const groups = new Set(
      toArray(rawGroups)
        .map((g) => resolveGroup(g))
        .filter((g) => g !== undefined)
        .map((g) => g.toLowerCase())
    );
    tests.push((value) => groups.has(String(value.group || "").toLowerCase()));
  }

  const abnormal = parseAbnormal(where);
  if (abnormal !== undefined) tests.push((value) => Boolean(value.isAbnormal) === abnormal);

  const source = String(where.source || "").trim().toLowerCase();
  if (["custom", "lab", "user", "own", "mine"].includes(source)) {
    tests.push((value) => !value.isSystem);
  } else if (["builtin", "built-in", "system", "default", "library"].includes(source)) {
    tests.push((value) => Boolean(value.isSystem));
  }

  const contains = nameKey(where.nameContains ?? where.contains);
  if (contains) tests.push((value) => nameKey(value.valueName).includes(contains));

  const startsWith = nameKey(where.nameStartsWith ?? where.startsWith);
  if (startsWith) tests.push((value) => nameKey(value.valueName).startsWith(startsWith));

  if (Array.isArray(where.names)) {
    const ids = new Set(
      where.names.map((name) => findByName(index, name)).filter(Boolean).map((doc) => String(doc._id))
    );
    tests.push((value) => ids.has(String(value._id)));
  }

  const everything = where.all === true || String(where.all).toLowerCase() === "true";
  if (!tests.length && !everything) {
    return { error: "the filter is empty — say which values (group, Normal/Abnormal, lab-added or name), or all: true" };
  }
  return { matches: values.filter((value) => tests.every((test) => test(value))) };
}

function describeWhere(where = {}) {
  const parts = [];
  if (where.all === true) parts.push("all values");
  const groups = where.groups ?? where.group;
  if (groups !== undefined) parts.push(`group ${toArray(groups).map((g) => `"${groupLabel(cleanText(g))}"`).join(" / ")}`);
  const abnormal = parseAbnormal(where);
  if (abnormal !== undefined) parts.push(statusLabel(abnormal));
  if (where.source) parts.push(`${where.source} values`);
  if (where.nameContains ?? where.contains) parts.push(`name contains "${cleanText(where.nameContains ?? where.contains)}"`);
  if (where.nameStartsWith ?? where.startsWith) parts.push(`name starts with "${cleanText(where.nameStartsWith ?? where.startsWith)}"`);
  if (Array.isArray(where.names)) parts.push(`${where.names.length} named values`);
  return parts.join(", ") || "filter";
}

/** Accepts the AI's raw format, alias keys, and items copied from an earlier plan. */
function normalizeInput(data = {}, actionType = RESULT_VALUES_ACTION) {
  const type = String(actionType || "").toUpperCase();
  const source = data && typeof data === "object" ? data : {};
  const looseValues = toArray(source.values ?? source.items);

  const input = {
    create: toArray(source.create ?? source.add ?? source.creates ?? source.new),
    update: toArray(source.update ?? source.edit ?? source.updates ?? source.modify),
    delete: toArray(source.delete ?? source.remove ?? source.deletes),
    bulkUpdate: toArray(source.bulkUpdate ?? source.bulk_update ?? source.updateWhere),
    bulkDelete: toArray(source.bulkDelete ?? source.bulk_delete ?? source.deleteWhere),
    restoreDefaults: source.restoreDefaults === true || String(source.restoreDefaults).toLowerCase() === "true",
    // "add all possible values": missing built-ins + the extended clinical library
    fillLibrary:
      source.fillLibrary === true ||
      String(source.fillLibrary).toLowerCase() === "true" ||
      (source.fillLibrary && typeof source.fillLibrary === "object"),
    fillGroups: toArray(source.fillLibrary?.groups ?? source.fillGroups).map(cleanText).filter(Boolean),
    // "theek karo": correct flags / empty groups / spelling against the clinical library
    fixLibrary: source.fixLibrary === true || String(source.fixLibrary).toLowerCase() === "true",
  };

  // e.g. { type: "DELETE_RESULT_VALUES", data: { values: ["Trace"] } }
  if (looseValues.length) {
    if (/DELETE|REMOVE/.test(type)) input.delete.push(...looseValues);
    else if (/UPDATE|EDIT/.test(type)) input.update.push(...looseValues);
    else input.create.push(...looseValues);
  }
  return input;
}

/* ---------------- intent + context ---------------- */
const STRONG_INTENT = new RegExp(
  [
    "result\\s*-?\\s*values?",
    "text\\s*-?\\s*values?",
    "qualitative\\s*(?:values?|results?)",
    "values?\\s*(?:list|library|picker|dropdown)",
    "(?:picker|dropdown)\\s*(?:values?|list|me|mein)",
    "enter\\s*result\\s*(?:picker|dropdown|list)",
    "(?:abnormal|normal)\\s*(?:mark|flag)",
    "(?:mark|flag)\\s*(?:as\\s*|kar\\w*\\s*)?(?:abnormal|normal)",
    "रि(?:ज़|ज़|ज)ल्ट\\s*(?:की\\s*|के\\s*)?वैल्यू",
    "वैल्यू(?:ज़|ज़|ज)?\\s*(?:लिस्ट|लाइब्रेरी|पिकर)",
    "(?:एब)?नॉर्मल\\s*मार्क",
  ].join("|"),
  "i"
);
const VALUE_NOUN = /\bvalues?\b|वैल्यू/i;
const VALUE_VERB = /(add|jod|daal|dal|delete|remove|hata|mita|edit|rename|badal|change|update|modify|abnormal|normal|group|bulk|sab|sabhi|saari|sari|list|dikhao|show|kitni|kitne|जोड़|हटा|मिटा|बदल|एडिट|डिलीट|ऐड|अपडेट|मॉडिफाई|सभी|सारी|लिस्ट|दिखा)/i;
// Test-parameter words: "reference values / normal range" of a test is UPDATE_TEST, not this.
const PARAMETER_WORDS = /(range|रेंज|reference\s*(?:interval|values?)|रेफरेंस|price|प्राइस|formula|फ़ॉर्मूला|फॉर्मूला|\bunit\b|यूनिट|parameter|पैरामीटर|lower|upper)/i;

/**
 * strong:  the current message is about result values (other audits are skipped).
 * context: also follow-ups of an active result-values proposal or the previous turn.
 */
export function detectResultValuesIntent({ message, history = [], currentProposal = null }) {
  const text = String(message || "");
  const strong =
    STRONG_INTENT.test(text) ||
    (VALUE_NOUN.test(text) && VALUE_VERB.test(text) && !PARAMETER_WORDS.test(text));

  let followUp = isResultValuesActionType(currentProposal?.type);
  if (!followUp && Array.isArray(history)) {
    // The frontend already appended the current message; look at the turns before it.
    const previous = history.slice(-4, -1).map((item) => String(item?.content || ""));
    followUp = previous.some((content) => STRONG_INTENT.test(content));
  }
  return { strong, context: strong || followUp };
}

const quoteName = (name) => (/[,|]/.test(name) ? `"${name}"` : name);

/** Compact text block with the lab's whole list, for the Gemini prompt. */
export async function buildResultValuesContext({ tenantId, userId }) {
  if (!tenantId) return null;
  try {
    await ensureDefaultTextValues(tenantId, userId);
  } catch (error) {
    console.warn("[Copilot] result value seed skipped:", error?.message || error);
  }
  const values = await TestReferenceValue.find({ tenantId })
    .select("valueName isAbnormal group isSystem sortOrder")
    .lean();
  values.sort(byGroupThenOrder);

  const abnormal = values.filter((v) => v.isAbnormal).length;
  const custom = values.filter((v) => !v.isSystem).length;
  const groups = new Map();
  values.forEach((value) => {
    const key = value.group || "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(value);
  });

  const lines = [...groups.entries()].map(([group, list]) => {
    const names = list
      .map((v) => `${quoteName(v.valueName)}${v.isAbnormal ? "*" : ""}${v.isSystem ? "" : "†"}`)
      .join(", ");
    return `- ${group || "(no group)"} [${list.length}]: ${names}`;
  });

  return `[LAB RESULT VALUES LIBRARY — Enter Result value picker / Result Values page]:
Total ${values.length} values · Normal ${values.length - abnormal} · Abnormal ${abnormal} · Added by this lab ${custom}.
Legend: "*" = Abnormal (no "*" = Normal), "†" = added by this lab (others are built-in).
Built-in group names: ${LIBRARY_GROUPS.join(", ")}.
${lines.join("\n") || "- (the list is empty)"}

INSTRUCTION: For ANY add / edit / rename / delete / Normal-Abnormal / group change of these values (single or bulk), return a MANAGE_RESULT_VALUES action. Use the exact names above for update/delete; never invent names. For "all / sabhi" style edits or deletes over many values use bulkUpdate / bulkDelete with a "where" filter. For "add all possible / sabhi / jo nahi hain / complete values" set "fillLibrary": true (the server adds every missing built-in + extended clinical value) — never reply that everything already exists. For "theek karo / fix" set "fixLibrary": true plus update items for wrong † values. Do not state the save status yourself (no "added / saved / done / Apply dabayein"): the server saves adds and edits immediately, keeps deletes for one confirmation, and appends the real status line. For questions about the list (counts, what is in a group, which are abnormal, duplicates) answer from this data with action NONE.`;
}

/* ---------------- planning ---------------- */

/**
 * Turns the AI's request into a concrete, verified plan:
 * { create: [...], update: [...], delete: [...], skipped: [...], stats }
 * Every item carries a `key` so the card can untick it.
 */
export async function planResultValueChanges({ tenantId, userId, data, actionType }) {
  if (!tenantId) throw new Error("Lab account could not be resolved.");
  try {
    await ensureDefaultTextValues(tenantId, userId);
  } catch (error) {
    console.warn("[Copilot] result value seed skipped:", error?.message || error);
  }

  const values = await TestReferenceValue.find({ tenantId })
    .select("_id valueName isAbnormal group isSystem sortOrder")
    .lean();
  const index = indexValues(values);
  const resolveGroup = makeGroupResolver(values);
  const input = normalizeInput(data, actionType);
  const skipped = [];
  const skip = (op, valueName, reason) => skipped.push({ op, valueName: cleanText(valueName) || "—", reason });

  const deletes = new Map(); // id → doc
  const updates = new Map(); // id → { doc, after }
  const creates = new Map(); // nameKey → item
  const currentState = (id, doc) => updates.get(id)?.after || snapshot(doc);

  // 1. explicit deletes
  input.delete.forEach((ref) => {
    const doc = findValue(index, ref);
    if (!doc) return skip("delete", refName(ref), notFoundReason(values, refName(ref)));
    deletes.set(String(doc._id), doc);
  });

  // 2. bulk deletes
  input.bulkDelete.forEach((rule) => {
    const where = rule?.where ?? rule;
    const { matches, error } = selectValues(values, where, resolveGroup, index);
    if (error) return skip("delete", describeWhere(where), error);
    if (!matches.length) return skip("delete", describeWhere(where), "no values matched");
    matches.forEach((doc) => deletes.set(String(doc._id), doc));
  });

  // 2b. library fix: duplicates (deleted only after confirmation), then flag /
  //     empty group / spelling of every value LabFlow knows clinically.
  //     Runs before the AI's own updates so those win on conflicts.
  const fixIds = new Set();
  const duplicateIds = new Set();
  if (input.fixLibrary) {
    const byLoose = new Map();
    values.forEach((doc) => {
      const loose = looseKey(doc.valueName);
      if (!loose) return;
      if (!byLoose.has(loose)) byLoose.set(loose, []);
      byLoose.get(loose).push(doc);
    });
    byLoose.forEach((docs) => {
      if (docs.length < 2) return;
      const known = findKnown(docs[0].valueName);
      const keep =
        docs.find((d) => known && d.valueName === known.valueName) ||
        docs.find((d) => d.isSystem) ||
        docs[0];
      docs.forEach((doc) => {
        if (doc === keep || deletes.has(String(doc._id))) return;
        deletes.set(String(doc._id), doc);
        duplicateIds.add(String(doc._id));
      });
    });

    values.forEach((doc) => {
      const id = String(doc._id);
      if (deletes.has(id)) return;
      const known = findKnown(doc.valueName);
      const after = { ...currentState(id, doc) };
      const tidyName = cleanText(doc.valueName);
      if (known && known.valueName !== doc.valueName) {
        // "pale yellow" → "Pale Yellow", "Non Reactive" → "Non-Reactive" (clashes are dropped in step 7)
        after.valueName = known.valueName;
      } else if (tidyName !== doc.valueName) {
        after.valueName = tidyName;
      }
      if (known && Boolean(after.isAbnormal) !== known.isAbnormal) after.isAbnormal = known.isAbnormal;
      if (known && !after.group && known.group) after.group = known.group;
      if (after.valueName !== doc.valueName || after.isAbnormal !== Boolean(doc.isAbnormal) || after.group !== (doc.group || "")) {
        updates.set(id, { doc, after });
        fixIds.add(id);
      }
    });
  }

  // 3. explicit updates
  input.update.forEach((item) => {
    const ref = typeof item === "object" && item ? item : { valueName: item };
    const doc = findValue(index, ref);
    const name = refName(ref);
    if (!doc) return skip("update", name, notFoundReason(values, name));
    const id = String(doc._id);
    if (deletes.has(id)) return skip("update", doc.valueName, "also being deleted");

    // Items copied from an earlier plan carry the final state in `after`.
    const changes = ref.after && typeof ref.after === "object" ? ref.after : ref;
    const renamedFromCurrentName = (ref.currentName || ref.oldName) && !ref.after ? ref.valueName : undefined;
    const newName = ref.newName ?? ref.renameTo ?? (ref.after ? ref.after.valueName : renamedFromCurrentName);
    const after = { ...currentState(id, doc) };
    if (newName !== undefined && cleanText(newName)) after.valueName = cleanText(newName);
    const abnormal = parseAbnormal(changes);
    if (abnormal !== undefined) after.isAbnormal = abnormal;
    const group = resolveGroup(changes.group);
    if (group !== undefined) after.group = group;
    updates.set(id, { doc, after });
  });

  // 4. bulk updates
  input.bulkUpdate.forEach((rule) => {
    const where = rule?.where ?? rule?.filter;
    const set = rule?.set ?? rule?.changes ?? rule?.update ?? {};
    const abnormal = parseAbnormal(set);
    const group = resolveGroup(set.group);
    if (abnormal === undefined && group === undefined) {
      return skip("update", describeWhere(where || {}), "nothing to change (set isAbnormal and/or group)");
    }
    const { matches, error } = selectValues(values, where, resolveGroup, index);
    if (error) return skip("update", describeWhere(where || {}), error);
    if (!matches.length) return skip("update", describeWhere(where), "no values matched");
    let changing = 0;
    matches.forEach((doc) => {
      const id = String(doc._id);
      if (deletes.has(id)) return;
      const before = currentState(id, doc);
      const after = { ...before };
      if (abnormal !== undefined) after.isAbnormal = abnormal;
      if (group !== undefined) after.group = group;
      if (after.isAbnormal === before.isAbnormal && after.group === before.group) return;
      changing += 1;
      updates.set(id, { doc, after });
    });
    if (!changing) {
      skip("update", describeWhere(where), `all ${matches.length} matching values are already set that way`);
    }
  });

  // 5. creates (an existing name turns into an update of that value)
  const addCreate = (raw) => {
    const item = typeof raw === "object" && raw ? raw : { valueName: raw };
    const name = cleanText(item.valueName ?? item.name ?? item.value);
    if (!name) return skip("create", "(empty)", "value name is empty");
    if (name.length > VALUE_NAME_MAX) return skip("create", name.slice(0, 40) + "…", `longer than ${VALUE_NAME_MAX} characters`);
    const abnormal = parseAbnormal(item);
    const group = resolveGroup(item.group);
    const existing = findByName(index, name);

    if (existing) {
      const id = String(existing._id);
      if (deletes.has(id)) return skip("create", name, `"${existing.valueName}" is being deleted in the same request`);
      const before = currentState(id, existing);
      const after = { ...before };
      if (abnormal !== undefined) after.isAbnormal = abnormal;
      if (group) after.group = group; // never move to "no group" implicitly
      if (after.isAbnormal !== before.isAbnormal || after.group !== before.group) {
        updates.set(id, { doc: existing, after });
      } else {
        skip("create", name, `already in your list as "${existing.valueName}" (${groupLabel(existing.group)}, ${statusLabel(existing.isAbnormal)})`);
      }
      return;
    }

    const key = nameKey(name);
    if (creates.has(key)) return;
    const library = LIBRARY_BY_NAME.get(key);
    const known = library || EXTENDED_BY_NAME.get(key);
    creates.set(key, {
      valueName: known ? known.valueName : name,
      isAbnormal: abnormal ?? known?.isAbnormal ?? false,
      group: group || (group === "" ? "" : known?.group || ""),
      isSystem: Boolean(library),
      sortOrder: library?.sortOrder ?? null,
      origin: library ? "builtin" : known ? "library" : "ai",
    });
  };
  input.create.forEach(addCreate);

  // 6. restore built-in values the lab no longer has, and for "add all
  //    possible values" also the extended clinical library.
  const fill = { builtin: 0, library: 0, groups: [] };
  const wantGroup = (() => {
    if (!input.fillGroups.length) return () => true;
    const groups = new Set(input.fillGroups.map((g) => String(resolveGroup(g) || "").toLowerCase()));
    fill.groups = [...groups];
    return (group) => groups.has(String(group || "").toLowerCase());
  })();
  const addKnown = (item, origin) => {
    const key = nameKey(item.valueName);
    if (findByName(index, item.valueName) || creates.has(key)) return false;
    creates.set(key, {
      valueName: item.valueName,
      isAbnormal: item.isAbnormal,
      group: item.group,
      isSystem: origin === "builtin",
      sortOrder: origin === "builtin" ? item.sortOrder : null,
      origin,
    });
    return true;
  };
  if (input.restoreDefaults || input.fillLibrary) {
    getDefaultTextValues().forEach((item) => {
      if (wantGroup(item.group) && addKnown(item, "builtin")) fill.builtin += 1;
    });
  }
  if (input.fillLibrary) {
    EXTENDED_VALUES.forEach((item) => {
      if (wantGroup(item.group) && addKnown(item, "library")) fill.library += 1;
    });
  }
  if (input.restoreDefaults && !input.fillLibrary && !fill.builtin) {
    skip("create", "Built-in values", "all built-in values are already in your list");
  }

  // 7. finalize: drop no-ops, check renames against the names left after deletes
  const nameOwner = new Map();
  values.forEach((value) => {
    if (!deletes.has(String(value._id))) nameOwner.set(nameKey(value.valueName), String(value._id));
  });

  const updateItems = [];
  updates.forEach(({ doc, after }, id) => {
    const before = snapshot(doc);
    const final = { ...after };
    if (final.valueName !== before.valueName) {
      if (final.valueName.length > VALUE_NAME_MAX) {
        skip("update", before.valueName, `new name is longer than ${VALUE_NAME_MAX} characters`);
        final.valueName = before.valueName;
      } else {
        const owner = nameOwner.get(nameKey(final.valueName));
        if (owner && owner !== id) {
          skip("update", before.valueName, `cannot rename — "${final.valueName}" already exists`);
          final.valueName = before.valueName;
        } else {
          nameOwner.delete(nameKey(before.valueName));
          nameOwner.set(nameKey(final.valueName), id);
        }
      }
    }
    const changes = ["valueName", "isAbnormal", "group"].filter((field) => final[field] !== before[field]);
    if (!changes.length) {
      if (!skipped.some((s) => s.valueName === before.valueName)) {
        skip("update", before.valueName, "already set that way — nothing to change");
      }
      return;
    }
    updateItems.push({ id, valueName: before.valueName, group: before.group, sortOrder: doc.sortOrder, before, after: final, changes });
  });

  const createItems = [];
  creates.forEach((item, key) => {
    if (nameOwner.has(key)) return skip("create", item.valueName, "another change in this request already uses this name");
    nameOwner.set(key, "new");
    createItems.push(item);
  });

  const deleteItems = [...deletes.values()].map((doc) => ({
    id: String(doc._id),
    valueName: doc.valueName,
    isAbnormal: Boolean(doc.isAbnormal),
    group: doc.group || "",
    isSystem: Boolean(doc.isSystem),
    sortOrder: doc.sortOrder,
  }));

  createItems.sort(byGroupThenOrder);
  updateItems.sort(byGroupThenOrder);
  deleteItems.sort(byGroupThenOrder);

  const total = createItems.length + updateItems.length + deleteItems.length;
  if (total > MAX_CHANGES) {
    throw new Error(`That is ${total} changes — please split it into requests of at most ${MAX_CHANGES}.`);
  }

  return {
    create: createItems.map((item, i) => ({ key: `c${i}`, ...item })),
    update: updateItems.map(({ sortOrder, group, ...item }, i) => ({ key: `u${i}`, ...item })),
    delete: deleteItems.map(({ sortOrder, ...item }, i) => ({ key: `d${i}`, ...item })),
    skipped: skipped.slice(0, 50),
    stats: {
      totalValues: values.length,
      create: createItems.length,
      update: updateItems.length,
      delete: deleteItems.length,
    },
    fill: input.fillLibrary
      ? {
          builtin: createItems.filter((c) => c.origin === "builtin").length,
          library: createItems.filter((c) => c.origin === "library").length,
          ai: createItems.filter((c) => c.origin === "ai").length,
          groups: fill.groups,
          libraryTotal: LIBRARY_BY_NAME.size + EXTENDED_VALUES.length,
        }
      : null,
    fix: input.fixLibrary
      ? {
          checked: values.length,
          flag: updateItems.filter((u) => fixIds.has(u.id) && u.changes.includes("isAbnormal")).length,
          group: updateItems.filter((u) => fixIds.has(u.id) && u.changes.includes("group")).length,
          rename: updateItems.filter((u) => fixIds.has(u.id) && u.changes.includes("valueName")).length,
          duplicates: deleteItems.filter((d) => duplicateIds.has(d.id)).length,
          ai: updateItems.filter((u) => !fixIds.has(u.id)).length,
        }
      : null,
  };
}

/* ---------------- honest messages ---------------- */

const DEVANAGARI = /[ऀ-ॿ]/;
const HINGLISH_WORDS = /\b(karo|kar|kardo|do|hai|hain|ki|ke|ko|me|mein|sabhi|sab|wala|wali|jo|aur|bhi|nahi|kya|mera|meri|mere|apni|hata|daal|jod)\b/i;

/** "hi" (Devanagari), "hinglish" or "en" — used for the server's own notes. */
export function messageLanguage(message) {
  const text = String(message || "");
  if (DEVANAGARI.test(text)) return "hi";
  return HINGLISH_WORDS.test(text) ? "hinglish" : "en";
}

const FILL_ADD_VERB = /(\badd\b|\bjod|\bdaal|\bdal\s*do|\binsert|\bload|\bbhar|ऐड|जोड़|जोड|डाल|भर\s*दो|लोड)/i;
const FILL_STRONG = new RegExp(
  [
    "possible|complete|comprehensive|jitni\\s*bhi|jitne\\s*bhi|har\\s*tarah|all\\s*types|missing|remaining|baa?ki",
    "पॉसिबल|संभव|कंप्लीट|जितनी\\s*भी|जितने\\s*भी|हर\\s*तरह|मिसिंग|बाकी|बची",
    "(?:puri|poori|full|entire|whole)\\s*(?:list|library)|पूरी\\s*(?:लिस्ट|लाइब्रेरी)",
    // "jo values database me nahi hain wo add karo"
    "\\bjo\\s+(?:\\S+\\s+){0,6}?n(?:a|ah)i\\s*h(?:ai|ain|e)\\b|जो\\s+(?:\\S+\\s+){0,6}?नहीं\\s*(?:है|हैं)",
  ].join("|"),
  "i"
);
const FILL_ALL_VALUES = /(?:sabhi|saari|sari|saare|sare|\ball\b|every|सभी|सारी|सारे)\s+(?:\S+\s+){0,5}?(?:values?|वैल्यू)/i;
const REMOVE_VERB = /(delete|remove|hata|mita|डिलीट|हटा|मिटा)/i;
const HINDI_GROUP_WORDS = [
  [/(कलर|रंग)/, "Colour"], [/ग्रेड/, "Grade"], [/कल्चर/, "Culture"], [/(पैरासाइट|परजीवी)/, "Parasites"],
  [/सीमेन/, "Semen"], [/स्मीयर/, "Smear"], [/ब्लड\s*ग्रुप/, "Blood group"], [/विडाल/, "Widal titre"],
  [/(क्रिस्टल|कास्ट)/, "Crystals & casts"], [/सेंसिटिविटी/, "Sensitivity"], [/स्टूल/, "Stool"],
];

/**
 * "add all possible result values" → { groups: [...] } (empty = every group);
 * null when the message is not such a request.
 */
export function detectFillLibraryIntent(message) {
  const text = String(message || "");
  if (!FILL_ADD_VERB.test(text) || REMOVE_VERB.test(text)) return null;
  if (!FILL_STRONG.test(text) && !FILL_ALL_VALUES.test(text)) return null;
  const lower = text.toLowerCase();
  const groups = new Set();
  LIBRARY_GROUPS.forEach((group) => {
    if (new RegExp(`\\b${group.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(lower)) groups.add(group);
  });
  if (/\bcolor\b/.test(lower)) groups.add("Colour");
  if (/\bwidal\b/.test(lower)) groups.add("Widal titre");
  HINDI_GROUP_WORDS.forEach(([pattern, group]) => { if (pattern.test(text)) groups.add(group); });
  // "Result" is also the generic word in "result values" — never treat it as a group filter.
  groups.delete("Result");
  return { groups: [...groups] };
}

// Imperative "fix" only — "kya values theek hain?" is a question, not a request.
const FIX_VERB = /((?:theek|thik|sahi|ठीक|सही)\s*(?:kar|kr|करो|कर|कीजिए|करिए)|\bfix|sudhar|सुधार|\bcorrect|करेक्ट|फिक्स|clean\s*up|saaf\s*kar|साफ़?\s*कर)/i;

/** "result values theek karo / fix karo / sudhar do" → true */
export const detectFixIntent = (message) => FIX_VERB.test(String(message || ""));

const WRITE_VERB = /(\badd\b|\bjod|\bdaal|\binsert|\bload|\bbhar|delete|remove|hata|mita|\bedit|rename|badal|change|update|modify|\bmark|\bflag|restore|wapas|(?:ab)?normal\s*(?:kar|bana|set)|ऐड|जोड़|जोड|डाल|भर|डिलीट|हटा|मिटा|बदल|एडिट|अपडेट|मार्क|वापस)/i;
/** The user asked for a change (not only a question) — adds/edits are then saved right away. */
export const isResultValuesWriteRequest = (message) =>
  WRITE_VERB.test(String(message || "")) || FIX_VERB.test(String(message || ""));

/**
 * Saves the add + edit part of a plan immediately (the user asked for it and
 * it can be undone). Deletes stay in the plan for one confirmation click.
 */
export async function autoApplyPlan({ plan, tenantId, userId }) {
  if (!plan.create.length && !plan.update.length) return plan;
  const result = await executeResultValuesPlan({
    plan: { create: plan.create, update: plan.update, delete: [] },
    tenantId,
    userId,
  });
  const failedNames = new Set((result.summary?.failed || []).map((f) => nameKey(f.valueName)));
  return {
    ...plan,
    create: [],
    update: [],
    stats: { ...plan.stats, create: 0, update: 0 },
    applied: {
      create: plan.create.filter((c) => !failedNames.has(nameKey(c.valueName))),
      update: plan.update.filter((u) => !failedNames.has(nameKey(u.valueName))),
      summary: result.summary || { created: 0, updated: 0, deleted: 0, failed: [] },
      undo: result.undo || null,
    },
  };
}

function appliedNote(language, summary = {}) {
  const created = summary.created || 0;
  const updated = summary.updated || 0;
  const failed = (summary.failed || []).length;
  if (!created && !updated) {
    return {
      hi: "ℹ️ **कोई नई वैल्यू सेव नहीं हुई** — ये पहले से आपकी लिस्ट में थीं।",
      hinglish: "ℹ️ **Koi nayi value save nahi hui** — ye pehle se aapki list me thi.",
      en: "ℹ️ **Nothing new was saved** — these were already in your list.",
    }[language];
  }
  const parts = {
    hi: [created && `${created} नई वैल्यूज़ जोड़ी गईं`, updated && `${updated} वैल्यूज़ अपडेट हुईं`],
    hinglish: [created && `${created} nayi values jodi gayi`, updated && `${updated} values update hui`],
    en: [created && `${created} values added`, updated && `${updated} values updated`],
  }[language].filter(Boolean).join(", ");
  const failText = failed
    ? { hi: ` (${failed} बदलाव सेव नहीं हो पाए — कार्ड में देखें)`, hinglish: ` (${failed} changes save nahi ho paye — card me dekhein)`, en: ` (${failed} change(s) could not be saved — see the card)` }[language]
    : "";
  return {
    hi: `✅ **डेटाबेस में सेव हो गया:** ${parts}${failText}। Enter Result पेज के पिकर में अब ये दिखेंगी। गलती हो तो कार्ड में **Undo** दबाएँ।`,
    hinglish: `✅ **Database me save ho gaya:** ${parts}${failText}. Enter Result page ke picker me ab ye dikhengi. Galti ho to card me **Undo** dabayein.`,
    en: `✅ **Saved to the database:** ${parts}${failText}. The Enter Result picker shows them now. Click **Undo** in the card if anything is wrong.`,
  }[language];
}

function pendingDeleteNote(language, count) {
  return {
    hi: `🗑️ **${count} वैल्यूज़ हटाने से पहले आपकी पुष्टि चाहिए।** नीचे कार्ड में देखें और **Apply** दबाएँ (या चैट में "हाँ, हटा दो" बोलें)। जो नहीं हटानी उसे untick कर दें।`,
    hinglish: `🗑️ **${count} values hatane se pehle aapki confirmation chahiye.** Neeche card me dekhein aur **Apply** dabayein (ya chat me "haan, hata do" bolein). Jo nahi hatani use untick kar dein.`,
    en: `🗑️ **Deleting ${count} value(s) needs your confirmation.** Review them in the card and click **Apply** (or reply "yes, delete them"). Untick any you want to keep.`,
  }[language];
}

export function permissionNote(language) {
  return {
    hi: "🔒 **आपके अकाउंट में 'Manage Tests' permission नहीं है**, इसलिए रिज़ल्ट वैल्यूज़ नहीं बदली जा सकतीं। अपने admin से permission लें या उनसे यह करवाएँ।",
    hinglish: "🔒 **Aapke account me 'Manage Tests' permission nahi hai**, isliye result values nahi badli ja sakti. Apne admin se permission lein ya unse ye karwayein.",
    en: "🔒 **Your account does not have the 'Manage Tests' permission**, so result values cannot be changed. Ask your admin for the permission or to make this change.",
  }[language];
}

/** Server-written report for "result values theek karo". */
export function buildFixMessage(plan, language) {
  const fix = plan.fix || {};
  const rows = {
    hi: [
      fix.flag && `• **${fix.flag}** वैल्यूज़ का Normal/Abnormal flag क्लिनिकल स्टैंडर्ड से अलग था`,
      fix.group && `• **${fix.group}** वैल्यूज़ का group खाली था (पिकर में सही जगह नहीं दिखती थीं)`,
      fix.rename && `• **${fix.rename}** वैल्यूज़ की spelling / capital letters स्टैंडर्ड नहीं थे`,
      fix.ai && `• **${fix.ai}** लैब की अपनी वैल्यूज़ AI ने क्लिनिकल आधार पर सुधारीं`,
      fix.duplicates && `• **${fix.duplicates}** डुप्लिकेट जैसी वैल्यूज़ मिलीं (जैसे "Non Reactive" और "Non-Reactive")`,
    ],
    hinglish: [
      fix.flag && `• **${fix.flag}** values ka Normal/Abnormal flag clinical standard se alag tha`,
      fix.group && `• **${fix.group}** values ka group khaali tha (picker me sahi jagah nahi dikhti thi)`,
      fix.rename && `• **${fix.rename}** values ki spelling / capital letters standard nahi the`,
      fix.ai && `• **${fix.ai}** lab ki apni values AI ne clinical aadhar par sudhaari`,
      fix.duplicates && `• **${fix.duplicates}** duplicate jaisi values mili (jaise "Non Reactive" aur "Non-Reactive")`,
    ],
    en: [
      fix.flag && `• **${fix.flag}** values had a Normal/Abnormal flag that differs from the clinical standard`,
      fix.group && `• **${fix.group}** values had no group (so the picker could not suggest them in the right place)`,
      fix.rename && `• **${fix.rename}** values had non-standard spelling / capital letters`,
      fix.ai && `• **${fix.ai}** of your lab's own values were corrected by the AI on clinical grounds`,
      fix.duplicates && `• **${fix.duplicates}** near-duplicate values (e.g. "Non Reactive" and "Non-Reactive")`,
    ],
  }[language].filter(Boolean);
  const head = {
    hi: `मैंने आपकी **${fix.checked || plan.stats.totalValues}** रिज़ल्ट वैल्यूज़ को LabFlow की क्लिनिकल लाइब्रेरी से मिलाकर जाँचा:`,
    hinglish: `Maine aapki **${fix.checked || plan.stats.totalValues}** result values ko LabFlow ki clinical library se milaakar jaancha:`,
    en: `I checked your **${fix.checked || plan.stats.totalValues}** result values against LabFlow's clinical library:`,
  }[language];
  return [head, ...rows].join("\n");
}

export function allCorrectMessage(plan, language) {
  const total = plan.stats.totalValues;
  return {
    hi: `मैंने आपकी **${total}** रिज़ल्ट वैल्यूज़ जाँचीं — सबका Normal/Abnormal flag, group और spelling पहले से सही है, कोई डुप्लिकेट भी नहीं मिला। 👍`,
    hinglish: `Maine aapki **${total}** result values jaanchi — sabka Normal/Abnormal flag, group aur spelling pehle se sahi hai, koi duplicate bhi nahi mila. 👍`,
    en: `I checked your **${total}** result values — every Normal/Abnormal flag, group and spelling is already correct, and there are no duplicates. 👍`,
  }[language];
}

/** Final chat text: body (server report or the AI's explanation) + the verified status. */
export function composeResultValuesMessage({ plan, language, aiMessage, fillIntent, fixIntent }) {
  const sections = [];
  if (fillIntent) sections.push(buildFillMessage({ ...plan, create: [...(plan.applied?.create || []), ...plan.create] }, language));
  if (fixIntent && plan.fix) sections.push(buildFixMessage(plan, language));
  if (!fillIntent && !fixIntent && aiMessage) sections.push(aiMessage);
  if (plan.applied) sections.push(appliedNote(language, plan.applied.summary));
  const pending = countPlanChanges(plan);
  if (pending) {
    sections.push(plan.applied || (!plan.create.length && !plan.update.length)
      ? pendingDeleteNote(language, plan.delete.length)
      : pendingApplyNote(language, pending));
  }
  return sections.filter(Boolean).join("\n\n");
}

/** Shown under every result-values card: nothing is saved until Apply. */
export function pendingApplyNote(language, count) {
  if (language === "hi") {
    return `📝 **ध्यान दें: अभी डेटाबेस में कुछ भी सेव नहीं हुआ है।** नीचे कार्ड में ${count} बदलाव देखें और **Apply** बटन दबाएँ (या चैट में "हाँ, सेव कर दो" लिखें/बोलें) — तभी ये सेव होंगे।`;
  }
  if (language === "hinglish") {
    return `📝 **Dhyan dein: abhi database me kuch bhi save nahi hua hai.** Neeche card me ${count} changes check karein aur **Apply** button dabayein (ya chat me "haan, save kar do" likhein/bolein) — tabhi ye save honge.`;
  }
  return `📝 **Note: nothing has been saved yet.** Review the ${count} change(s) in the card below and click **Apply** (or reply "yes, save it") — only then are they saved.`;
}

/** Shown when a change was asked for but nothing will be changed. */
export function noChangeNote(language, reasons = "") {
  const base = {
    hi: "ℹ️ **डेटाबेस में कोई बदलाव नहीं किया गया।**",
    hinglish: "ℹ️ **Database me koi badlav nahi kiya gaya.**",
    en: "ℹ️ **No change was made to the database.**",
  }[language] || "ℹ️ **No change was made to the database.**";
  return reasons ? `${base}\n${reasons}` : base;
}

/** Server-written message for "add all possible values" — never the AI's guess. */
export function buildFillMessage(plan, language) {
  const fill = plan.fill || { builtin: 0, library: 0, ai: 0, groups: [] };
  const total = plan.stats.totalValues;
  const count = plan.create.length;
  const scope = fill.groups.length ? fill.groups.map((g) => `"${g}"`).join(", ") : "";
  const lines = [];
  if (language === "hi") {
    lines.push(`आपकी Result Values लिस्ट में **${total}** वैल्यूज़ थीं। मैंने पूरी क्लिनिकल लाइब्रेरी${scope ? ` (${scope} ग्रुप)` : ""} से मिलान किया — **${count} वैल्यूज़** आपकी लिस्ट में नहीं थीं:`);
    if (fill.builtin) lines.push(`• **${fill.builtin}** LabFlow built-in वैल्यूज़ (जो आपकी लिस्ट में नहीं थीं)`);
    if (fill.library) lines.push(`• **${fill.library}** अतिरिक्त क्लिनिकल वैल्यूज़ — culture organisms, AFB/CBNAAT, Gram stain, dipstick 1+/2+, smear morphology आदि`);
    if (fill.ai) lines.push(`• **${fill.ai}** AI द्वारा सुझाई गई वैल्यूज़`);
    lines.push("हर वैल्यू का Normal/Abnormal flag और group क्लिनिकल स्टैंडर्ड के हिसाब से सेट है।");
  } else if (language === "hinglish") {
    lines.push(`Aapki Result Values list me **${total}** values thi. Maine poori clinical library${scope ? ` (${scope} group)` : ""} se milaan kiya — **${count} values** aapki list me nahi thi:`);
    if (fill.builtin) lines.push(`• **${fill.builtin}** LabFlow built-in values (jo aapki list me nahi thi)`);
    if (fill.library) lines.push(`• **${fill.library}** extra clinical values — culture organisms, AFB/CBNAAT, Gram stain, dipstick 1+/2+, smear morphology aadi`);
    if (fill.ai) lines.push(`• **${fill.ai}** AI dwara suggest ki gayi values`);
    lines.push("Har value ka Normal/Abnormal flag aur group clinical standard ke hisaab se set hai.");
  } else {
    lines.push(`Your Result Values list had **${total}** values. I matched it against the full clinical library${scope ? ` (${scope})` : ""} — **${count} values** were missing:`);
    if (fill.builtin) lines.push(`• **${fill.builtin}** LabFlow built-in values missing from your list`);
    if (fill.library) lines.push(`• **${fill.library}** extra clinical values — culture organisms, AFB/CBNAAT, Gram stain, dipstick 1+/2+, smear morphology and more`);
    if (fill.ai) lines.push(`• **${fill.ai}** values suggested by the AI`);
    lines.push("Each value has its Normal/Abnormal flag and group set to the clinical standard.");
  }
  return lines.join("\n");
}

/** Server-written message when the lab already has every library value. */
export function libraryCompleteMessage(plan, language) {
  const total = plan.stats.totalValues;
  if (language === "hi") {
    return `आपकी Result Values लिस्ट में पहले से **${total}** वैल्यूज़ हैं और LabFlow की पूरी क्लिनिकल लाइब्रेरी (built-in + extended) की हर वैल्यू इसमें मौजूद है। कोई नई वैल्यू जोड़ने लायक नहीं मिली। कोई खास वैल्यू चाहिए तो उसका नाम बताइए, जैसे "Brick Red Tinge add करो"।`;
  }
  if (language === "hinglish") {
    return `Aapki Result Values list me pehle se **${total}** values hain aur LabFlow ki poori clinical library (built-in + extended) ki har value isme maujood hai. Koi nayi value add karne layak nahi mili. Koi khaas value chahiye to uska naam batayein, jaise "Brick Red Tinge add karo".`;
  }
  return `Your Result Values list already has **${total}** values, including every value in LabFlow's full clinical library (built-in + extended). There is nothing new to add. Name any specific value you need, e.g. "add Brick Red Tinge".`;
}

/* ---------------- "haan, save kar do" while a card is open ---------------- */

const CONFIRM_TRIGGERS = new Set([
  "haan", "han", "ha", "haa", "haanji", "yes", "yep", "ok", "okay", "okk", "theek", "thik", "sahi", "done",
  "apply", "save", "confirm", "submit", "go", "proceed",
  "हाँ", "हां", "हा", "ओके", "ठीक", "सही", "अप्लाई", "सेव", "कन्फर्म", "लागू",
]);
const CONFIRM_ADD = new Set(["add", "ऐड", "jod", "jodo", "जोड़", "जोड़ो", "जोड"]);
const CONFIRM_DELETE = new Set(["delete", "remove", "hata", "hatao", "mita", "mitao", "डिलीट", "हटा", "हटाओ", "मिटा", "मिटाओ"]);
const CONFIRM_FILLER = new Set([
  "hai", "ji", "please", "plz", "pls", "kar", "karo", "kardo", "karde", "kariye", "kijiye", "dijiye", "do", "de", "dena",
  "ab", "abhi", "ise", "isko", "inhe", "inko", "ye", "yeh", "sab", "sabhi", "saare", "sare", "bhai", "jaldi", "changes",
  "change", "card", "wale", "wala", "ko", "it", "them", "these", "all", "now", "ahead", "the", "bhi",
  "है", "जी", "कर", "करो", "कर्दो", "दो", "दीजिए", "कीजिए", "करिए", "अब", "अभी", "इसे", "इन्हें", "इनको", "ये", "सब", "सभी", "भाई",
  "बदलाव", "को", "भी",
]);

/**
 * true when the message only confirms the open result-values card
 * ("haan", "save kar do", "हाँ सेव कर दो", "ok apply"), so the card is applied
 * instead of asking the AI (which cannot save anything itself).
 */
export function isApplyCommand(message, plan) {
  const tokens = String(message || "")
    .toLowerCase()
    .replace(/[.,!?।"'()]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (!tokens.length || tokens.length > 8) return false;
  const hasCreates = toArray(plan?.create).length > 0;
  const hasDeletes = toArray(plan?.delete).length > 0;
  let trigger = false;
  for (const token of tokens) {
    if (CONFIRM_TRIGGERS.has(token)) trigger = true;
    else if (CONFIRM_ADD.has(token)) { if (!hasCreates) return false; trigger = true; }
    else if (CONFIRM_DELETE.has(token)) { if (!hasDeletes) return false; trigger = true; }
    else if (!CONFIRM_FILLER.has(token)) return false;
  }
  return trigger;
}

export const APPLY_PROPOSAL_ACTION = "APPLY_RESULT_VALUES";
const APPLY_ALIASES = new Set(["APPLY_RESULT_VALUES", "APPLY_PENDING", "APPLY_PROPOSAL", "CONFIRM_PROPOSAL", "CONFIRM", "APPLY"]);
export const isApplyActionType = (type) => APPLY_ALIASES.has(String(type || "").trim().toUpperCase());

export function applyingMessage(language, count) {
  if (language === "hi") return `ठीक है — कार्ड के ${count} बदलाव अभी सेव कर रहा हूँ…`;
  if (language === "hinglish") return `Theek hai — card ke ${count} changes abhi save kar raha hoon…`;
  return `Okay — saving the ${count} change(s) from the card now…`;
}

export const countPlanChanges = (plan) =>
  toArray(plan?.create).length + toArray(plan?.update).length + toArray(plan?.delete).length;

export function summarizePlan(plan) {
  const parts = [];
  const saved = plan.applied?.summary;
  if (saved?.created) parts.push(`Added ${saved.created}`);
  if (saved?.updated) parts.push(`Updated ${saved.updated}`);
  if (plan.create.length) parts.push(`Add ${plan.create.length}`);
  if (plan.update.length) parts.push(`Edit ${plan.update.length}`);
  if (plan.delete.length) parts.push(`Delete ${plan.delete.length}`);
  return `Result Values: ${parts.join(" · ") || "no changes"}`;
}

export function describeSkipped(skipped = []) {
  return skipped
    .slice(0, 8)
    .map((item) => `• **${item.valueName}** — ${item.reason}`)
    .join("\n");
}

/* ---------------- execution ---------------- */

const restoreSnapshot = (doc) => ({
  valueName: doc.valueName,
  isAbnormal: Boolean(doc.isAbnormal),
  group: doc.group || "",
  sortOrder: doc.sortOrder ?? null,
  isSystem: Boolean(doc.isSystem),
  testId: doc.testId || null,
  parameterId: doc.parameterId || null,
});

const writeErrorIndexes = (error) => {
  const list = toArray(error?.writeErrors ?? error?.result?.getWriteErrors?.());
  return new Set(list.map((entry) => entry?.index ?? entry?.err?.index).filter((i) => Number.isInteger(i)));
};

async function runUpdates(ops) {
  if (!ops.length) return new Set();
  try {
    await TestReferenceValue.bulkWrite(ops, { ordered: false });
    return new Set();
  } catch (error) {
    const failed = writeErrorIndexes(error);
    if (!failed.size) throw error;
    return failed;
  }
}

async function runInserts(docs) {
  if (!docs.length) return [];
  try {
    return await TestReferenceValue.insertMany(docs, { ordered: false });
  } catch (error) {
    if (error?.code !== 11000 && !error?.writeErrors) throw error;
    return error?.insertedDocs || [];
  }
}

function pluralize(count, word) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/**
 * Applies the items of a plan the user kept ticked. Every item is checked
 * again against the current list; all writes are scoped to the lab.
 */
export async function executeResultValuesPlan({ plan, tenantId, userId }) {
  if (!tenantId) return { success: false, message: "Lab account could not be resolved." };

  const createIn = toArray(plan?.create);
  const updateIn = toArray(plan?.update);
  const deleteIn = toArray(plan?.delete);
  const requested = createIn.length + updateIn.length + deleteIn.length;
  if (!requested) return { success: false, message: "Select at least one change to apply." };
  if (requested > MAX_CHANGES) return { success: false, message: `Too many changes in one go (max ${MAX_CHANGES}).` };

  const values = await TestReferenceValue.find({ tenantId }).lean();
  const byId = new Map(values.map((value) => [String(value._id), value]));
  const byName = new Map(values.map((value) => [nameKey(value.valueName), value]));
  // By id; by current name when the id is stale (e.g. the value was restored by an undo).
  const locate = (item) =>
    byId.get(String(item?.id || item?._id || "")) ||
    (item && typeof item === "object" ? byName.get(nameKey(item.valueName)) : byName.get(nameKey(item))) ||
    null;
  const resolveGroup = makeGroupResolver(values);
  const failed = [];
  const undo = { createdIds: [], updated: [], deleted: [] };
  const actor = userId || null;

  // 1. delete
  const deleteDocs = new Map();
  deleteIn.forEach((item) => {
    const doc = locate(item);
    if (doc) deleteDocs.set(String(doc._id), doc);
  });
  const missingDeletes = deleteIn.length - deleteDocs.size;
  if (missingDeletes > 0) failed.push({ valueName: `${missingDeletes} value(s)`, reason: "already removed" });
  let deleted = 0;
  if (deleteDocs.size) {
    const docs = [...deleteDocs.values()];
    const result = await TestReferenceValue.deleteMany({ tenantId, _id: { $in: docs.map((d) => d._id) } });
    deleted = result?.deletedCount || 0;
    undo.deleted = docs.map(restoreSnapshot);
    docs.forEach((doc) => byId.delete(String(doc._id)));
  }

  const nameOwner = new Map([...byId.values()].map((value) => [nameKey(value.valueName), String(value._id)]));
  const ops = [];
  const opMeta = [];
  const queueUpdate = (doc, set) => {
    const id = String(doc._id);
    if (set.valueName) {
      nameOwner.delete(nameKey(doc.valueName));
      nameOwner.set(nameKey(set.valueName), id);
    }
    ops.push({
      updateOne: {
        filter: { _id: doc._id, tenantId },
        update: { $set: { ...set, updatedBy: actor } },
      },
    });
    opMeta.push({ id, valueName: set.valueName || doc.valueName, before: snapshot(doc) });
  };

  // 2. update
  updateIn.forEach((item) => {
    const found = locate(item);
    const doc = found && byId.get(String(found._id)); // not one of the values just deleted
    if (!doc) return failed.push({ valueName: item?.valueName || "—", reason: "no longer in your list" });
    const id = String(doc._id);
    const after = item.after && typeof item.after === "object" ? item.after : item;
    const set = {};
    if (after.valueName !== undefined) {
      const newName = cleanText(after.valueName);
      if (!newName || newName.length > VALUE_NAME_MAX) {
        return failed.push({ valueName: doc.valueName, reason: "invalid new name" });
      }
      if (newName !== doc.valueName) {
        const owner = nameOwner.get(nameKey(newName));
        if (owner && owner !== id) return failed.push({ valueName: doc.valueName, reason: `"${newName}" already exists` });
        set.valueName = newName;
      }
    }
    const abnormal = parseAbnormal(after);
    if (abnormal !== undefined && abnormal !== Boolean(doc.isAbnormal)) set.isAbnormal = abnormal;
    const group = resolveGroup(after.group);
    if (group !== undefined && group !== (doc.group || "")) set.group = group;
    if (Object.keys(set).length) queueUpdate(doc, set);
  });

  // 3. create (a name that exists by now updates that value, like the picker does)
  const inserts = [];
  createIn.forEach((item) => {
    const name = cleanText(item && typeof item === "object" ? item.valueName ?? item.name : item);
    if (!name || name.length > VALUE_NAME_MAX) return failed.push({ valueName: name || "—", reason: "invalid name" });
    const abnormal = parseAbnormal(item);
    const group = resolveGroup(item?.group);
    const owner = nameOwner.get(nameKey(name));
    if (owner === "new") return;
    if (owner) {
      const doc = byId.get(owner);
      if (!doc) return;
      const set = {};
      if (abnormal !== undefined && abnormal !== Boolean(doc.isAbnormal)) set.isAbnormal = abnormal;
      if (group && group !== (doc.group || "")) set.group = group;
      if (Object.keys(set).length) queueUpdate(doc, set);
      return;
    }
    const library = LIBRARY_BY_NAME.get(nameKey(name));
    nameOwner.set(nameKey(name), "new");
    inserts.push({
      tenantId,
      valueName: name,
      isAbnormal: abnormal ?? library?.isAbnormal ?? false,
      group: group ?? library?.group ?? "",
      sortOrder: library?.sortOrder ?? null,
      isSystem: Boolean(library),
      createdBy: actor,
      updatedBy: actor,
    });
  });

  const failedOps = await runUpdates(ops);
  let updated = 0;
  opMeta.forEach((meta, i) => {
    if (failedOps.has(i)) {
      failed.push({ valueName: meta.valueName, reason: "could not be saved (name already used)" });
    } else {
      updated += 1;
      undo.updated.push({ id: meta.id, before: meta.before });
    }
  });

  const insertedDocs = await runInserts(inserts);
  undo.createdIds = insertedDocs.map((doc) => String(doc._id));
  const insertedNames = new Set(insertedDocs.map((doc) => nameKey(doc.valueName)));
  inserts
    .filter((doc) => !insertedNames.has(nameKey(doc.valueName)))
    .forEach((doc) => failed.push({ valueName: doc.valueName, reason: "already exists" }));
  const created = insertedDocs.length;

  const applied = created + updated + deleted;
  const parts = [];
  if (created) parts.push(`${created} added`);
  if (updated) parts.push(`${updated} updated`);
  if (deleted) parts.push(`${deleted} deleted`);
  let message = applied
    ? `Result values saved — ${parts.join(", ")}. The Enter Result picker now shows the new list.`
    : "Nothing needed to change — your result values already match.";
  if (failed.length) message += ` ${pluralize(failed.length, "change")} could not be applied.`;

  return {
    success: applied > 0 || failed.length === 0,
    message,
    summary: { created, updated, deleted, failed: failed.slice(0, 50) },
    undo: applied ? undo : null,
  };
}

/** Reverts what executeResultValuesPlan() returned in `undo`. */
export async function undoResultValuesChanges({ undo, tenantId, userId }) {
  if (!tenantId) return { success: false, message: "Lab account could not be resolved." };

  const createdIds = toArray(undo?.createdIds)
    .map(String)
    .filter((id) => mongoose.isValidObjectId(id))
    .slice(0, MAX_CHANGES);
  const updatedIn = toArray(undo?.updated).slice(0, MAX_CHANGES);
  const deletedIn = toArray(undo?.deleted).slice(0, MAX_CHANGES);
  if (!createdIds.length && !updatedIn.length && !deletedIn.length) {
    return { success: false, message: "Nothing to undo." };
  }

  const actor = userId || null;
  const failed = [];

  // 1. remove values that were added
  let removed = 0;
  if (createdIds.length) {
    const result = await TestReferenceValue.deleteMany({ tenantId, _id: { $in: createdIds } });
    removed = result?.deletedCount || 0;
  }

  const values = await TestReferenceValue.find({ tenantId }).lean();
  const byId = new Map(values.map((value) => [String(value._id), value]));
  const nameOwner = new Map(values.map((value) => [nameKey(value.valueName), String(value._id)]));

  // 2. put edited values back
  const ops = [];
  const opNames = [];
  updatedIn.forEach((item) => {
    const id = String(item?.id || "");
    const doc = byId.get(id);
    const before = item?.before || {};
    if (!doc) return failed.push({ valueName: before.valueName || "—", reason: "no longer in your list" });
    const set = {};
    const previousName = cleanText(before.valueName);
    if (previousName && previousName !== doc.valueName && previousName.length <= VALUE_NAME_MAX) {
      const owner = nameOwner.get(nameKey(previousName));
      if (owner && owner !== id) {
        failed.push({ valueName: doc.valueName, reason: `"${previousName}" already exists` });
      } else {
        nameOwner.delete(nameKey(doc.valueName));
        nameOwner.set(nameKey(previousName), id);
        set.valueName = previousName;
      }
    }
    if (typeof before.isAbnormal === "boolean" && before.isAbnormal !== Boolean(doc.isAbnormal)) set.isAbnormal = before.isAbnormal;
    if (typeof before.group === "string" && cleanText(before.group).slice(0, GROUP_MAX) !== (doc.group || "")) {
      set.group = cleanText(before.group).slice(0, GROUP_MAX);
    }
    if (!Object.keys(set).length) return;
    ops.push({ updateOne: { filter: { _id: doc._id, tenantId }, update: { $set: { ...set, updatedBy: actor } } } });
    opNames.push(set.valueName || doc.valueName);
  });
  const failedOps = await runUpdates(ops);
  failedOps.forEach((i) => failed.push({ valueName: opNames[i], reason: "could not be restored" }));
  const reverted = ops.length - failedOps.size;

  // 3. bring deleted values back
  const inserts = [];
  deletedIn.forEach((item) => {
    const name = cleanText(item?.valueName);
    if (!name || name.length > VALUE_NAME_MAX) return;
    if (nameOwner.has(nameKey(name))) return failed.push({ valueName: name, reason: "already exists again" });
    nameOwner.set(nameKey(name), "restored");
    inserts.push({
      tenantId,
      valueName: name,
      isAbnormal: Boolean(item.isAbnormal),
      group: cleanText(item.group).slice(0, GROUP_MAX),
      sortOrder: Number.isFinite(Number(item.sortOrder)) && item.sortOrder !== null ? Number(item.sortOrder) : null,
      isSystem: Boolean(item.isSystem),
      testId: mongoose.isValidObjectId(String(item.testId || "")) ? item.testId : null,
      parameterId: mongoose.isValidObjectId(String(item.parameterId || "")) ? item.parameterId : null,
      createdBy: actor,
      updatedBy: actor,
    });
  });
  const restored = (await runInserts(inserts)).length;

  const parts = [];
  if (removed) parts.push(`${removed} added value${removed === 1 ? "" : "s"} removed`);
  if (reverted) parts.push(`${reverted} edit${reverted === 1 ? "" : "s"} reverted`);
  if (restored) parts.push(`${restored} deleted value${restored === 1 ? "" : "s"} brought back`);
  let message = parts.length ? `Undo complete — ${parts.join(", ")}.` : "Nothing was undone — the list had already changed.";
  if (failed.length) message += ` ${pluralize(failed.length, "item")} could not be restored.`;

  return {
    success: parts.length > 0,
    message,
    summary: { removed, reverted, restored, failed: failed.slice(0, 50) },
  };
}
