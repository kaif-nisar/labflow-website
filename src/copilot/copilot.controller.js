import { asyncHandler } from "../utils/asyncHandler.js";
import { queryGeminiCopilot } from "./gemini.service.js";
import {
  getScopeContext,
  executeCreateTest,
  executeCreatePanel,
  executeCreatePackage,
  executeCreateBooking,
  executeUpdateTest,
  executeUpdatePanel,
  executeUpdatePackage,
  repairPreviousCopilotBookings,
  auditTestsInDatabase,
  auditPanelsInDatabase,
  executeBatchUpdatePanels,
  findMissingStandardTests,
  executeFixTest,
  executeBatchFixTests,
  searchLabCatalog,
  prepareFormulaContextForCopilot,
  executeCreateFormula,
  executeBatchCreateFormulas,
  buildEnhancedCatalogEntries,
  resolveCatalogParameter,
  transformFormulaExpression,
  getTenantTestsForFormulas
} from "./copilot.tools.js";
import {
  RESULT_VALUES_ACTION,
  RESULT_VALUES_UNDO_ACTION,
  isResultValuesActionType,
  detectResultValuesIntent,
  buildResultValuesContext,
  planResultValueChanges,
  countPlanChanges,
  summarizePlan,
  describeSkipped,
  executeResultValuesPlan,
  undoResultValuesChanges,
  resolveResultValuesTenantId,
  messageLanguage,
  detectFillLibraryIntent,
  isResultValuesWriteRequest,
  noChangeNote,
  libraryCompleteMessage,
  detectFixIntent,
  allCorrectMessage,
  permissionNote,
  autoApplyPlan,
  composeResultValuesMessage,
  isApplyCommand,
  isApplyActionType,
  applyingMessage,
  APPLY_PROPOSAL_ACTION
} from "./copilot.resultValues.js";
import { categorydb } from "../models/category.model.js";
import { testSchema } from "../models/newTest.model.js";
import { addPannel } from "../models/AddPannel.model.js";

/**
 * Chat with LabFlow AI Copilot
 */
export const chatWithCopilot = asyncHandler(async (req, res) => {
  const { message, history = [], currentProposal = null, images = [] } = req.body;

  if ((!message || typeof message !== "string") && (!Array.isArray(images) || images.length === 0)) {
    return res.status(400).json({
      success: false,
      message: "Please enter a message or attach an image for AI Copilot."
    });
  }

  const { tenantId, userId, role } = getScopeContext(req);
  const replyLanguage = messageLanguage(message);

  // "haan / save kar do" while a result-values card is open: apply that card.
  // The AI cannot save anything itself, so asking it would only produce a
  // "done!" reply with nothing saved.
  const hasImages = Array.isArray(images) && images.length > 0;
  if (!hasImages && isResultValuesActionType(currentProposal?.type) && isApplyCommand(message, currentProposal?.data)) {
    return res.status(200).json({
      success: true,
      message: applyingMessage(replyLanguage, countPlanChanges(currentProposal.data)),
      action: { type: APPLY_PROPOSAL_ACTION },
      modelUsed: "none"
    });
  }

  // Quick context preparation (sample existing categories, tests & panels)
  let contextCategories = [];
  let contextTests = [];
  let contextPanels = [];
  let databaseAudit = null;
  let panelAudit = null;
  let missingCatalogTests = null;

  // Identify user query intents
  const isMissingTestsIntent = /(kaun sa test|missing test|nahi hai|kya hona chahiye|suggest test|gap analysis|missing in database|kya kami hai|add karna chahiye|tests chahiye|kaun se test)/i.test(message || "");
  const isMethodInstrumentIntent = /(method|instrument|machine|tarika|equip|analyzer|उपकरण|विधि|inst|खाली|empty)/i.test(message || "");
  const isPanelShortNameIntent = /(short\s*name|short_name|shortcode|short\s*code|शॉर्ट\s*नेम|शॉर्ट\s*कोड|शार्ट\s*नाम|शॉर्ट\s*नाम|शार्ट\s*कोड|छोटा\s*नाम)/i.test(message || "") && /(panel|pannel|पैनल|all|sab|sabhi|सभी|unke|unka|inme|inhe|इन्हे|उनका|इनके)/i.test(message || "");
  const isFormulaIntent = /(formula|formulas|kalkulet|calculate|calculation|फॉर्मूला|फार्मूला|सूत्र|गणित|mcv|mch|mchc|pcv|hematocrit|vldl|a\/g ratio|anion gap|mentzer|absolute neutrophil|anc|alc|aec|formula builder)/i.test(message || "");
  const isAuditIntent = isMethodInstrumentIntent || /(audit|check|review|kami|chuti|missing|galat|fix|database|sudhar|sahi|error|inspect)/i.test(message || "");
  // Result Values library (text results in the Enter Result picker)
  const resultValuesIntent = detectResultValuesIntent({ message, history, currentProposal });
  const isResultValuesIntent = resultValuesIntent.strong;
  const resultValuesTenantId = resolveResultValuesTenantId(req.user);
  let resultValuesContext = null;
  let formulaContext = null;

  try {
    const catDocs = await categorydb
      .find(tenantId ? { $or: [{ tenantId }, { tenantId: null }] } : { createdBy: userId })
      .select("category")
      .limit(20)
      .lean();
    contextCategories = catDocs.map(c => c.category).filter(Boolean);

    const testDocs = await testSchema
      .find(tenantId ? { tenantId } : { createdBy: userId })
      .select("Name Short_name")
      .sort({ createdAt: -1 })
      .limit(40)
      .lean();
    contextTests = testDocs.map(t => t.Short_name ? `${t.Name} (Short: ${t.Short_name})` : t.Name).filter(Boolean);

    const panelDocs = await addPannel
      .find(tenantId ? { $or: [{ tenantId }, { createdBy: userId }] } : { createdBy: userId })
      .select("name Short_name")
      .sort({ createdAt: -1 })
      .limit(30)
      .lean();
    contextPanels = panelDocs.map(p => p.Short_name ? `${p.name} (Short: ${p.Short_name})` : p.name).filter(Boolean);

    // If user is asking which tests are missing, run catalog gap analysis
    // (its context tells the AI to return NONE — never for result-value requests)
    if (isMissingTestsIntent && !isResultValuesIntent) {
      missingCatalogTests = await findMissingStandardTests({ tenantId, userId });
    }

    // If user is asking to audit/check/fix the database or methods/instruments, run actual audit
    // ("result values check karo" is about the value library, not the test catalog)
    if (isAuditIntent && !isMissingTestsIntent && !isResultValuesIntent) {
      databaseAudit = await auditTestsInDatabase({ tenantId, userId, role });
    }

    // If user is asking to add/fix short names on panels, run panel audit
    if (isPanelShortNameIntent && !isResultValuesIntent) {
      panelAudit = await auditPanelsInDatabase({ tenantId, userId, role });
    }

    // Give the AI the lab's real result value list so it edits/deletes exact names
    if (resultValuesIntent.context) {
      resultValuesContext = await buildResultValuesContext({ tenantId: resultValuesTenantId, userId: req.user?._id });
    }

    // If user is asking about or building formulas, prepare formula context
    if (isFormulaIntent) {
      formulaContext = await prepareFormulaContextForCopilot({ message, tenantId, userId });
    }
  } catch (err) {
    console.warn("Context fetch warning:", err.message);
  }

  const response = await queryGeminiCopilot({
    userPrompt: message || "Analyze this attached lab report / image and formulate the test / panel.",
    history,
    currentProposal,
    contextData: {
      categories: contextCategories,
      existingTests: contextTests,
      existingPanels: contextPanels,
      databaseAudit,
      panelAudit,
      missingCatalogTests,
      formulaContext,
      resultValuesContext
    },
    images
  });

  // AI recognised a confirmation of the open result-values card → apply it in the browser.
  if (isApplyActionType(response.action?.type)) {
    const pendingCount = isResultValuesActionType(currentProposal?.type) ? countPlanChanges(currentProposal.data) : 0;
    response.action = pendingCount > 0 ? { type: APPLY_PROPOSAL_ACTION } : { type: "NONE" };
    if (pendingCount > 0) response.message = applyingMessage(replyLanguage, pendingCount);
  }

  // "Add all possible result values" / "result values theek karo" always run the
  // server's library fill / fix — never only the AI's "already there" answer.
  const fillIntent = isResultValuesIntent ? detectFillLibraryIntent(message) : null;
  const fixIntent = isResultValuesIntent && !fillIntent && detectFixIntent(message);
  if ((fillIntent || fixIntent) && !isResultValuesActionType(response.action?.type)) {
    response.action = { type: RESULT_VALUES_ACTION, data: {} };
  }

  // Result Values: verify the AI's request against the database. When the user
  // asked for a change, adds + edits are saved right away (undo available);
  // deletes wait for one confirmation click. The server writes the status line
  // itself, so the chat never claims a save that did not happen.
  if (isResultValuesActionType(response.action?.type)) {
    try {
      const planInput = { ...(response.action.data || {}) };
      if (fillIntent) planInput.fillLibrary = { groups: fillIntent.groups };
      if (fixIntent) planInput.fixLibrary = true;
      let plan = await planResultValueChanges({
        tenantId: resultValuesTenantId,
        userId: req.user?._id,
        data: planInput,
        actionType: response.action.type
      });
      const canManage = !(req.user?.role === "staff" && !req.user?.permissions?.canManageTest);

      if (countPlanChanges(plan) === 0) {
        response.action = { type: "NONE" };
        response.message = fillIntent
          ? `${libraryCompleteMessage(plan, replyLanguage)}\n\n${noChangeNote(replyLanguage)}`
          : fixIntent
            ? `${allCorrectMessage(plan, replyLanguage)}\n\n${noChangeNote(replyLanguage)}`
            : `${response.message || ""}\n\n${noChangeNote(replyLanguage, describeSkipped(plan.skipped))}`.trim();
      } else if (!canManage) {
        response.action = { type: "NONE" };
        response.message = `${permissionNote(replyLanguage)}\n\n${noChangeNote(replyLanguage)}`;
      } else {
        const autoApply = Boolean(fillIntent || fixIntent || isResultValuesWriteRequest(message));
        if (autoApply) {
          plan = await autoApplyPlan({ plan, tenantId: resultValuesTenantId, userId: req.user?._id });
        }
        const aiMessage = response.message || "";
        response.action = { type: RESULT_VALUES_ACTION, summary: summarizePlan(plan), data: plan };
        response.message = composeResultValuesMessage({ plan, language: replyLanguage, aiMessage, fillIntent, fixIntent });
      }
    } catch (err) {
      console.warn("Result values plan error:", err.message);
      response.action = { type: "NONE" };
      response.message = `${response.message || ""}\n\n⚠️ ${err.message}\n${noChangeNote(replyLanguage)}`.trim();
    }
  } else if (isResultValuesIntent && isResultValuesWriteRequest(message) && (!response.action || response.action.type === "NONE")) {
    // The AI answered a change request without proposing anything: say so plainly.
    response.message = `${response.message || ""}\n\n${noChangeNote(replyLanguage)}`.trim();
  }

  // Action Sanitizer: Never let dummy, placeholder, or invalid actions reach the frontend
  if (response.action && response.action.type && response.action.type !== "NONE") {
    const act = response.action;
    act.data = act.data || {};

    if (act.type === "CREATE_TEST") {
      const tName = String(act.data.Name || act.data.name || "").trim().toLowerCase();
      const pCount = Array.isArray(act.data.parameters) ? act.data.parameters.length : 0;
      if (!tName || tName === "test" || tName.length < 2 || pCount === 0 || isMissingTestsIntent) {
        response.action = { type: "NONE" };
      }
    } else if (act.type === "CREATE_PANEL") {
      const pName = String(act.data.name || act.data.panelName || "").trim().toLowerCase();
      const tCount = Array.isArray(act.data.testNames) ? act.data.testNames.length : 0;
      if (!pName || pName === "panel" || pName.length < 2 || tCount === 0 || isMissingTestsIntent) {
        response.action = { type: "NONE" };
      }
    } else if (act.type === "CREATE_PACKAGE") {
      const pkgName = String(act.data.packageName || act.data.name || "").trim().toLowerCase();
      if (!pkgName || pkgName === "package" || pkgName.length < 2 || isMissingTestsIntent) {
        response.action = { type: "NONE" };
      }
    } else if (act.type === "CREATE_FORMULA" || act.type === "SAVE_FORMULA") {
      if (!act.data?.expression && !act.data?.displayExpression) {
        response.action = { type: "NONE" };
      }
    } else if (act.type === "BATCH_CREATE_FORMULAS" || act.type === "SAVE_FORMULAS") {
      const fList = Array.isArray(act.data?.formulas) ? act.data.formulas : [];
      if (fList.length === 0) {
        response.action = { type: "NONE" };
      }
    }
  }

  // Panel Short Name Batch Fix Guarantee:
  // If user asked to add short names to panels and we found panels needing short names
  if (response.action?.type === RESULT_VALUES_ACTION) {
    // A verified result-values plan is never replaced by the catalog audits below.
  } else if (panelAudit && panelAudit.fixes && panelAudit.fixes.length > 0 && isPanelShortNameIntent) {
    response.action = {
      type: "BATCH_FIX_PANELS",
      summary: "Add Short Names to All Pathology Panels",
      data: {
        totalPanels: panelAudit.totalPanels,
        issuesFound: panelAudit.totalIssuesFound,
        fixes: panelAudit.fixes
      }
    };
    response.message = `Mainne aapke catalog ke **${panelAudit.fixes.length} panels** pehchan liye hain jinke Short Names missing the (jaise LFT, KFT, LIPID, CBC, TFT aadi). Maine in sabhi ke clinical standard short names generate kar diye hain.\n\nNeeche diye gaye **"Auto-Fix All Panels with Short Names"** button par click karke aap inhein ek sath database me save kar sakte hain, jisse patient booking page par ye short name se turant search ho sakein!`;
  } else if (panelAudit && panelAudit.totalIssuesFound === 0 && isPanelShortNameIntent) {
    response.action = {
      type: "BATCH_FIX_PANELS",
      summary: "All Panels Already Have Short Names",
      data: {
        totalPanels: panelAudit.totalPanels,
        issuesFound: 0,
        fixes: []
      }
    };
    response.message = `Aapke sabhi panels me pehle se hi Short Names maujood hain! Kisi bhi panel me short name missing nahi hai.`;
  }

  // Database Method / Instrument Audit Guarantee
  if (databaseAudit && !isPanelShortNameIntent && response.action?.type !== RESULT_VALUES_ACTION) {
    if (
      databaseAudit.fixes &&
      databaseAudit.fixes.length > 0 &&
      (response.action?.type === "BATCH_FIX_TESTS" || response.action?.type === "AUDIT_TESTS" || isMethodInstrumentIntent || (isAuditIntent && (!response.action || response.action.type === "NONE")))
    ) {
      response.action = {
        type: "BATCH_FIX_TESTS",
        summary: "Database Method & Instrument Auto-Fix",
        data: {
          totalAudited: databaseAudit.totalTests,
          issuesFound: databaseAudit.totalIssuesFound,
          fixes: databaseAudit.fixes
        }
      };
    } else if (databaseAudit.totalIssuesFound === 0 && (isMethodInstrumentIntent || isAuditIntent)) {
      response.action = {
        type: "BATCH_FIX_TESTS",
        summary: "Database Quality Check - All Tests Verified",
        data: {
          totalAudited: databaseAudit.totalTests,
          issuesFound: 0,
          fixes: []
        }
      };
    }
  }

  // Formula Batch Creation & Normalization Guarantee:
  const isBuildFormulaRequest = /(banao|create|build|set karo|add karo|calculate karo|लगाओ|बनाओ|बना दो|बनाएं|formula build|formula lagao)/i.test(message || "");
  if (response.action && (response.action.type === "BATCH_CREATE_FORMULAS" || response.action.type === "SAVE_FORMULAS")) {
    const rawList = Array.isArray(response.action.data?.formulas)
      ? response.action.data.formulas
      : (Array.isArray(response.action.data) ? response.action.data : []);

    const allTests = await getTenantTestsForFormulas(tenantId, userId);
    const catalog = buildEnhancedCatalogEntries(allTests);
    const normalized = [];

    for (const f of rawList) {
      const target = resolveCatalogParameter({
        entries: catalog.entries,
        byMasterKey: catalog.byMasterKey,
        byParamId: catalog.byParamId,
        query: f.targetParameterName || f.targetMasterKey || f.targetLabel,
        preferredTestName: response.action.data?.panelOrTestName || f.targetTestName
      });
      if (target) {
        const transformedExpr = transformFormulaExpression(f.expression || f.displayExpression, catalog, target.testName);
        normalized.push({
          ...f,
          targetTestId: target.testId,
          targetTestName: target.testName,
          targetParameterId: target.parameterId,
          targetParameterName: target.parameterName,
          targetMasterKey: target.masterParameterKey,
          targetLabel: target.label,
          expression: transformedExpr,
          displayExpression: f.displayExpression || transformedExpr
        });
      }
    }

    if (normalized.length > 0) {
      response.action.data.formulas = normalized;
    } else if (formulaContext && formulaContext.recommendedFormulas?.length > 0) {
      response.action.data.formulas = formulaContext.recommendedFormulas;
    }
  } else if (response.action && (response.action.type === "CREATE_FORMULA" || response.action.type === "SAVE_FORMULA")) {
    const f = response.action.data;
    if (f) {
      const allTests = await getTenantTestsForFormulas(tenantId, userId);
      const catalog = buildEnhancedCatalogEntries(allTests);
      const target = resolveCatalogParameter({
        entries: catalog.entries,
        byMasterKey: catalog.byMasterKey,
        byParamId: catalog.byParamId,
        query: f.targetParameterName || f.targetMasterKey || f.targetLabel,
        preferredTestName: f.targetTestName || f.panelOrTestName
      });
      if (target) {
        const transformedExpr = transformFormulaExpression(f.expression || f.displayExpression, catalog, target.testName);
        response.action.data = {
          ...f,
          targetTestId: target.testId,
          targetTestName: target.testName,
          targetParameterId: target.parameterId,
          targetParameterName: target.parameterName,
          targetMasterKey: target.masterParameterKey,
          targetLabel: target.label,
          expression: transformedExpr,
          displayExpression: f.displayExpression || transformedExpr
        };
      }
    }
  } else if (
    formulaContext &&
    formulaContext.recommendedFormulas &&
    formulaContext.recommendedFormulas.length > 0 &&
    isFormulaIntent &&
    isBuildFormulaRequest &&
    (!response.action || response.action.type === "NONE")
  ) {
    const targetName = formulaContext.matchedTests[0]?.testName || "Clinical Panel";
    response.action = {
      type: "BATCH_CREATE_FORMULAS",
      summary: `${targetName} Formulas (${formulaContext.recommendedFormulas.length} Clinical Formulas Ready)`,
      data: {
        panelOrTestName: targetName,
        formulas: formulaContext.recommendedFormulas
      }
    };
    if (!response.message || response.message.length < 30) {
      response.message = `Mainne aapke **${targetName}** ke sabhi standard clinical formulas formulate kar diye hain (jaise PCV/Hematocrit, MCV, MCH, MCHC, Absolute Counts, NLR aadi).\n\nNeeche दिए गए **"Confirm & Save Formulas to Database"** button par click karke aap inhein ek sath database me save kar sakte hain, jisse ye Result Entry page par apne-aap calculate hone lagenge!`;
    }
  }

  // Target Name Auto-Resolution Safety Net:
  // If Gemini produced an update action without target name, infer it safely
  if (response.action && response.action.type && response.action.type !== "NONE") {
    const act = response.action;
    act.data = act.data || {};

    if (act.type === "UPDATE_PANEL" || act.type === "EDIT_PANEL") {
      if (!act.data.panelName && !act.data.name && !act.data.panel) {
        if (currentProposal?.data?.panelName || currentProposal?.data?.name) {
          act.data.panelName = currentProposal.data.panelName || currentProposal.data.name;
        } else if (act.summary) {
          const pMatch = contextPanels.find(p => act.summary.toLowerCase().includes(p.toLowerCase()));
          if (pMatch) act.data.panelName = pMatch;
        }
        if (!act.data.panelName && message) {
          const pMatch = contextPanels.find(p => message.toLowerCase().includes(p.toLowerCase()));
          if (pMatch) act.data.panelName = pMatch;
        }
        if (!act.data.panelName && response.message) {
          const pMatch = contextPanels.find(p => response.message.toLowerCase().includes(p.toLowerCase()));
          if (pMatch) act.data.panelName = pMatch;
        }
      }
    } else if (act.type === "UPDATE_TEST" || act.type === "EDIT_TEST") {
      if (!act.data.testName && !act.data.Name && !act.data.name) {
        if (currentProposal?.data?.testName || currentProposal?.data?.Name) {
          act.data.testName = currentProposal.data.testName || currentProposal.data.Name;
        } else if (act.summary) {
          const tMatch = contextTests.find(t => act.summary.toLowerCase().includes(t.toLowerCase()));
          if (tMatch) act.data.testName = tMatch;
        }
        if (!act.data.testName && message) {
          const tMatch = contextTests.find(t => message.toLowerCase().includes(t.toLowerCase()));
          if (tMatch) act.data.testName = tMatch;
        }
        if (!act.data.testName && response.message) {
          const tMatch = contextTests.find(t => response.message.toLowerCase().includes(t.toLowerCase()));
          if (tMatch) act.data.testName = tMatch;
        }
      }
    }
  }

  return res.status(200).json({
    success: true,
    message: response.message,
    action: response.action || { type: "NONE" },
    modelUsed: response.modelUsed || "gemini"
  });
});

/**
 * Execute confirmed action (Save Test / Panel / Package / Booking / Fix to MongoDB)
 */
export const executeCopilotAction = asyncHandler(async (req, res) => {
  const { actionType, data } = req.body;

  if (!actionType || !data) {
    return res.status(400).json({
      success: false,
      message: "Action type and data are required."
    });
  }

  const { tenantId, userId, role } = getScopeContext(req);

  // Result Values: same tenant + permission rules as the Result Values page.
  if (isResultValuesActionType(actionType) || actionType === RESULT_VALUES_UNDO_ACTION) {
    if (req.user?.role === "staff" && !req.user?.permissions?.canManageTest) {
      return res.status(403).json({
        success: false,
        message: "You don't have permission to manage result values (needs 'Manage Tests' permission)."
      });
    }
    const rvTenantId = resolveResultValuesTenantId(req.user);
    const rvResult = actionType === RESULT_VALUES_UNDO_ACTION
      ? await undoResultValuesChanges({ undo: data, tenantId: rvTenantId, userId: req.user?._id })
      : await executeResultValuesPlan({ plan: data, tenantId: rvTenantId, userId: req.user?._id });
    return res.status(200).json({
      success: rvResult.success !== false,
      message: rvResult.message,
      data: { summary: rvResult.summary || null, undo: rvResult.undo || null }
    });
  }

  let result;
  switch (actionType) {
    case "CREATE_TEST":
      result = await executeCreateTest({ testData: data, tenantId, userId, role });
      break;

    case "UPDATE_TEST":
    case "EDIT_TEST":
      result = await executeUpdateTest({ updateData: data, tenantId, userId, role });
      break;

    case "CREATE_PANEL":
      result = await executeCreatePanel({ panelData: data, tenantId, userId, role });
      break;

    case "UPDATE_PANEL":
    case "EDIT_PANEL":
      result = await executeUpdatePanel({ updateData: data, tenantId, userId, role });
      break;

    case "CREATE_PACKAGE":
      result = await executeCreatePackage({ packageData: data, tenantId, userId, role });
      break;

    case "UPDATE_PACKAGE":
    case "EDIT_PACKAGE":
      result = await executeUpdatePackage({ updateData: data, tenantId, userId, role });
      break;

    case "CREATE_BOOKING":
      result = await executeCreateBooking({
        bookingData: data,
        tenantId,
        userId,
        role,
        currentUser: req.user
      });
      break;

    case "FIX_TEST":
      result = await executeFixTest({
        testId: data.testId,
        currentName: data.currentName,
        testName: data.testName || data.Name,
        updates: data.updates,
        tenantId,
        userId,
        role
      });
      break;

    case "BATCH_FIX_TESTS":
      result = await executeBatchFixTests({ fixes: data.fixes, tenantId, userId, role });
      break;

    case "BATCH_FIX_PANELS":
    case "BATCH_UPDATE_PANELS":
      result = await executeBatchUpdatePanels({ fixes: data.fixes, tenantId, userId, role });
      break;

    case "CREATE_FORMULA":
    case "SAVE_FORMULA":
      result = await executeCreateFormula({ formulaData: data, tenantId, userId, role });
      break;

    case "BATCH_CREATE_FORMULAS":
    case "SAVE_FORMULAS":
      result = await executeBatchCreateFormulas({ formulasData: data, tenantId, userId, role });
      break;

    default:
      return res.status(400).json({
        success: false,
        message: `Unknown action type: ${actionType}`
      });
  }

  return res.status(200).json({
    success: result.success !== false,
    message: result.message || "Action successfully executed.",
    data: result.createdItem || result.updatedItem || result.panel || result.test || result.package || result.booking || result
  });
});

/**
 * Check Gemini API setup status
 */
export const getCopilotStatus = asyncHandler(async (req, res) => {
  const isConfigured = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 5);
  const { tenantId, userId, role } = getScopeContext(req);
  if (tenantId) {
    repairPreviousCopilotBookings({
      tenantId,
      userId,
      username: req.user?.username,
      role
    }).catch(() => {});
  }
  return res.status(200).json({
    success: true,
    configured: isConfigured,
    model: "gemini-2.5-flash / gemini-flash-latest"
  });
});

/**
 * Search lab catalog (Tests, Panels, Packages)
 */
export const searchCatalog = asyncHandler(async (req, res) => {
  const { q } = req.query;
  const { tenantId, userId } = getScopeContext(req);
  const results = await searchLabCatalog({ query: q, tenantId, userId });
  return res.status(200).json({ success: true, results });
});
