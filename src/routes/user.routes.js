// superAdminRoutes.js
import express, { Router } from "express";
import { verifyJWT } from "../../middlewares/auth.middleware.js";
import { verifySuperAdmin } from "../../middlewares/superAdminMiddleware.js";
import { checkSubscriptionStatus } from "../../middlewares/cheakSubsription.middleware.js";
import { setTenantContext } from "../../middlewares/tenantContextMiddleware.js";
import { upload } from "../../middlewares/multer_middlewares.js";
import { authorizeRoles, checkStaffPermission, adminOnly } from "../../middlewares/role.middleware.js";
import { User } from "../models/user.model.js";
import { storeLocalFile } from "../utils/localStorage.js";

import {
  registerSuperAdmin,
  loginSuperAdmin,
  logOutSuperAdmin,
  createTenant,
  addSuperStaff,
  getAllTenants,
  updateAdminById,
  getTenantById,
  getUserMonitoringDashboard,
  getUserManagementDirectory,
  // updateTenantStatus,
  // deleteTenant,
  // createAdminForTenant,
  // getTenantStatistics,
  // getDashboardStats
} from "../controllers/superAdmin.controller.js";
import {
  addpannelcontroller,
  allPannelcontroller,
  onePannelcontroller,
  editPannelController,
  updatePannelOrder,
  updatePannelOrdersuper,
  tenantAllPanel,
  addpannelcontrollerforadmin,
  adminEditPannelController,
  deletePanelsController
} from "../controllers/addpannel.controller.js";
import {
  addPackagecontroller,
  allPackagecontroller,
  onePackagecontroller,
  editPackageController,
  tenantAllPackage,
  addPackagecontrollerforadmin,
  adminEditPackageController,
  deletePackagesController,
  updatePackageOrder,
  updatePackageOrdersuper
} from "../controllers/Package.controller.js";
import {
  getOneTest,
  addingTest,
  editTest,
  allTest,
  testCate,
  editTestCate,
  editdefaultresult,
  getAllTestCate,
  getOneTestCate,
  updateTestCate,
  findTestcontroller,
  updateTestcontroller,
  updateTestOrder,
  reorderTestsFromReport,
  reorderTestParametersFromReport,
  listReportCategories,
  renameTestFromReport,
  renamePanelFromReport,
  changeCategoryFromReport,
  updateTestInterpretation,
  addUnit,
  getUnits,
  tenantTest,
  addsample,
  fetchsample,
  getAllModels,
  assignModelsToFranchisee,
  updateTestCateadmin,
  getAllTestCateadmin,
  fetchsampleadmin,
  addUnitadmin,
  addsampleadmin,
  addingTesttenant,
  editTesttenant,
  updateTestOrdersuper,
  adminAssign,
  getAllAddOns,
  deleteTestsController
} from "../controllers/addtest.controller.js";
import {
  addCategory,
  fetchCategories,
  updatecategoryOrder,
  categoryById,
  fetchCategoriesadmin,
  addCategoryadmin,
  updatecategoryOrdersuper,
  deleteCategoriesController
} from "../controllers/categoryController.js";
import {
  registerUser,
  loginUser,
  logOutUser,
  getCurrentUser,
  refreshAccessToken,
  superFranchiseeCreate,
  moneySendToFranchisee,
  moneySendToSubFranchisee,
  moneySendToSuperFranchisee,
  amountUpdate,
  getMyFranchisees,
  fetchAllFranchisee,
  setOverdraft,
  moneyDebitFromSuperFranchisee,
  moneyDebitFromFranchisee,
  moneyDebitFromSubFranchisee,
  moneyTransferToMyFranchisee,
  superFranchiseeUpdate,
  deleteAdminAndTenant,
  addBookingWalletAmount,
  franchisee,
  getThemePreference,
  updateThemePreference
} from "../controllers/user.controller.js";
import { sendOtp, verifyOtp } from "../controllers/otp.controller.js";
import {
 createStaff,
  loginStaff,
  logoutStaff,
  getAllStaff,
  getStaffById,
  updateStaff,
  deleteStaff,
  getStaffActivities,
  changeStaffPassword,
  staffActivity,
  oneStaffActivity,
  staffDashboard,
  allStaff,
  getAllStaffWithActivities,
  getTenantStaffActivities,
  getStaffByIdTenant,
  updateStaffTenant,
  deleteStaffTenant,
} from "../controllers/staff.controller.js";

import {
  assignTestPrice,
  getAssignedTests,
  getAssignedPanels,
  getAssignedPackages,
  listCommission,
  getLedger,
  getLedgerSummary,
  totalCommission,
  accountSummary,
  getLedgerEntries,
  assignSingleTestPrice,
  getFranchisePricingSheet,
  getPricingAccounts,
  getBusinessAnalytics,
} from "../controllers/commission.controller.js";
import { getStatementAccounts, getLedgerStatement } from "../controllers/ledgerStatement.controller.js";
import { getCreditHistory } from "../controllers/creditHistory.controller.js";
import { getTransferAccounts, postWalletTransfer, postLabTopUp, getRecentTransfers } from "../controllers/walletTransfer.controller.js";
import {
  barcodegeneratecontroller,
  getBarcodeSettingsController,
  updateBarcodeSettingsController,
  generatePrePrintedBatchController,
  generateAutoBookingBarcodesController,
  pickUnusedPreBarcodesController,
  validateBarcodeLiveController,
  getBarcodeBatchesController,
  getBatchBarcodesController,
  getBarcodePoolController,
  toggleVoidBarcodesController,
  getBookingLabelsDataController,
} from "../controllers/barcode.controller.js";
import { generateTrfSlipController } from "../controllers/trf.controller.js";
import {
  deleteFormula,
  getFormulaCatalog,
  listActiveFormulas,
  listFormulas,
  previewFormula,
  saveFormula,
  updateFormula,
} from "../controllers/formula.controller.js";
import {
  addLabController,
  allLabController,
  updateLabController,
  deleteLabController,
  getLabById,
} from "../controllers/bookingAddLab.controller.js";
import { getDashboardData } from "../controllers/user.controller.js";
import {
  getDashboardStats,
  getRecentClients,
  getTopFranchiseesByRevenue,
  getRevenueData,
  getModelUsageData,
  getNotifications,
  markNotificationsAsRead
} from "../controllers/analytics.controller.js";
import {
  loadAllBooking,
  loadBooking,
  NewBookingcontroller,
  allBookingsController,
  getAllBookingsController,
  exportCasesDataController,
  getAllCancelledBookingsController,
  updatebookingstatus,
  getbarcodebooking,
  bookingreportgenOrnot,
  getthirtydayspreviousBookingsController,
  getbarcodetestsandpannels,
  rejectBookingcontroller,
  deleteBarcode,
  getTestNameController,
  getBookingcontroller,
  editBookingController,
  CompleteBookingcontroller,
  statusBookingcontroller,
  searchit,
  findbookingId,
  getallbarcodesController,
  updategeneratedbillvariable,
  countBookingsForAllTenants,
  HoldBookings, canceledBookings,
  editbookingbookedtests, editBookingBarcodes, getBookingEditContextController,
  getDashboardDataController,
  DeleteBookingByParamsController,
  SearchBookingController,
  getBookingPaymentsController,
  addBookingPaymentController,
  setReportReleaseController,
  patientLookupController
} from "../controllers/NewBooking.controller.js";
import {
  cancelBookingsController,
  restoreBookingsController,
  deleteCancelledBookingsController,
  cancelPreviewController,
  cancelledBookingsListController
} from "../controllers/bookingCancellation.controller.js";
import {
  addDoctorsController, allDoctorsController,
  updateDoctorController, deleteDoctorController,
  getDoctorById
} from "../controllers/doctors.controllers.js";
import {
  copyDoctorRateCardController,
  createBookingQuickGroupController,
  deleteBookingQuickGroupController,
  getBookingQuickGroupsController,
  getDoctorBookingCatalogController,
  getDoctorRateCardController,
  saveDoctorRateCardController,
  updateBookingQuickGroupController,
} from "../controllers/doctorPricing.controller.js";
import {
  createSubscriptionOrder,
  verifySubscriptionPayment,
  renewWithCommission,
  getSubscriptionStatus,
  requestWithdrawal,
  getWithdrawalHistory,
  getReferralDashboard,
  registerWithReferral,
  processWithdrawalRequest,
  getAllWithdrawalRequests,
  getRefferalDashboardStats,
  getReferralStats,
  getReferralHistory,
  getSubscriptionAnalytics,
  checkTenantSubscription,
  getTenantDetails,
  getRechargeOptions
} from "../controllers/subscription.controller.js";
import { updatePassword, sfUpdate } from "../controllers/superFranchise.cantroller.js";
import {
  SaveReportController,
  getReportController,
  getReportByBookingId,
  editReportController,
  editReportsignofffieldController,
  getReportControlleruser,
  reportDownloadCheckController,
  getBookingContactController,
  getReportActionStatsController,
  trackReportActionController,
} from "../controllers/reportData.controller.js";
// kaif new routes 













import { forgotPassword, resetPassword } from "../controllers/forgotpassword.controller.js";
import {
  getConversationByBookingId, saveConversation, getnewnotificationforadmin
  , getnewnotificationforfranshisee, changewatchedstatus
} from "../controllers/messages.controller.js";
import {
  getDoctorsSign, uploadDoctorsSign,
  deleteLabInchargeSign, editdoctorsvisibility
} from "../controllers/labinchargesign.controller.js"
import {
  createProduct, getAllProducts
  , updateProduct, getLatestProduct
  , getProductById
} from "../controllers/product.controller.js";
import { saveAddress, getAllAddresses } from "../controllers/address.controller.js";
import {
  saveInvoiceOrder, fetchAllOrders, cancelOrder, fetchUserOrders
} from "../controllers/order.controller.js";
import {
  addNewCategory,
  getAllCategories,
  updateCategory,
  deleteCategory,
  searchCategories,
  getCategoryStats,
  getCategoryById
} from '../controllers/budgetCategory.controller.js';
import {
  addNewExpense, fetchUserExpenses,
  editExpense
} from "../controllers/expense.controller.js";
import {
  savingPdfDatacontroller, getpdfcontroller,
  getCustomizationByReportId, invoicepdfgenerator,
  getAllInvoices, getpdfcontrolleruser, mergePdfsController, certificatepdfgenerator
} from "../controllers/pdfgenerator.controller.js";
import { getAllTemplates, uploadImage, deleteImage } from "../controllers/template.controller.js"
import { saveOfflineReport } from "../controllers/offlineReport.controller.js";
import { qrcodecontroller } from "../controllers/qrcode.controller.js"
import { sendSMS, sendEmail, handleRequest } from "../controllers/sendingReport.controller.js";
import {
  getBookedTestById, saveOrUpdateBookedTest
} from "../controllers/testsValuesEntered.controller.js"
import { allTestdetails, defaultResultsGet } from "../controllers/fetchtests.controller.js"
import { getresult, getbarcoderesult } from "../controllers/lisresult.controller.js"
import {
    createMachineConnector,
    listMachineConnectors,
    getMachineConnectorById,
    updateMachineConnector,
    deleteMachineConnector,
    toggleMachineConnector,
    ingestMachineData,
    bridgeHeartbeat,
    testMachineConnection,
    regenerateIngestKey,
    downloadBridgePackage,
    testMachineData,
    getRecentMachineData,
    requireMachineConnectorAccess,
    getMachineConnectorAccessState,
    startMachineConnectorTrialHandler,
    requestPremiumUpgrade
} from "../controllers/machineConnector.controller.js"
import { addvideo, getAllVideos, deletevideo } from "../controllers/videos.controller.js";
import { subscribe } from "../controllers/sunscribe.controller.js";
import { createDemoRequest } from "../controllers/demoRequest.controller.js";
import rateLimit from "express-rate-limit";
import {saveTestTemplate, getTemplatesByTestId, deleteTemplateByName} from "../controllers/testTemplate.controller.js"
import {
  listReferenceValues,
  createReferenceValue,
  updateReferenceValue,
  deleteReferenceValue,
  bulkUpdateReferenceValues,
  restoreDefaultReferenceValues,
  listReferenceValueGroups
} from "../controllers/testReferenceValue.controller.js";
import { verify } from "crypto";
import { updateOrder } from "../controllers/order2.controller.js";

const router = Router();

// Auth routes
router.post("/register", registerSuperAdmin);
router.post("/login", loginSuperAdmin);
router.post("/logOut/superAdmin", verifySuperAdmin, logOutSuperAdmin);
router.get("/get-current-user", verifyJWT, getCurrentUser);
// OTP for public signup/verification
router.post('/send-otp', sendOtp);
router.post('/verify-otp', verifyOtp);

// Tenant management
router.post("/tenants", verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageUsers"), createTenant);
router.get("/get-tenants", verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageUsers"), getAllTenants);
router.get("/models", verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageUsers"), getAllTenants);
router.get("/tenants-model/:tenantId", verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageUsers"), getTenantById);
// router.patch("/tenants/:tenantId/status", verifySuperAdmin, setTenantContext, updateTenantStatus);
// router.delete("/tenants/:tenantId", verifySuperAdmin, setTenantContext, deleteTenant);
router.put("/update-model/:tenantId", verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageUsers"), updateAdminById);

// // Tenant admin creation
// router.post("/tenants/:tenantId/admin", verifySuperAdmin, setTenantContext, createAdminForTenant);

// // Statistics
// router.get("/tenants/:tenantId/stats", verifySuperAdmin, setTenantContext, getTenantStatistics);
// router.get("/dashboard", verifySuperAdmin, getDashboardStats);
router.get("/get-all-models", verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageUsers"), getAllModels);
router.get("/user-monitoring", verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageUsers"), getUserMonitoringDashboard);
router.get("/user-directory", verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageUsers"), getUserManagementDirectory);
router.post("/assign-models", verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), assignModelsToFranchisee);
router.get("/staff", verifySuperAdmin, allStaff);
router.get("/staff/activities", verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageUsers"), staffActivity);

router.get("/tenant-staff", verifyJWT, authorizeRoles(["admin", "franchisee","superFranchisee","subFranchisee"]), checkStaffPermission("canManageUsers"), getAllStaffWithActivities);
router.get("/tenant-staff/activities", verifyJWT,authorizeRoles(["admin", "franchisee","superFranchisee","subFranchisee"]), checkStaffPermission("canManageUsers"), getAllStaffWithActivities);
router.get("/dashboard/stats", verifySuperAdmin, getDashboardStats);
router.get("/dashboard/recent-clients", verifySuperAdmin, getRecentClients);
router.get("/dashboard/top-franchisees", verifySuperAdmin, getTopFranchiseesByRevenue);
router.get("/dashboard/notifications", verifySuperAdmin, getNotifications);
router.post("/dashboard/notifications/mark-read", verifySuperAdmin, markNotificationsAsRead);
router.get("/dashboard/revenue-data", verifySuperAdmin, getRevenueData);
router.get("/dashboard/model-usage", verifySuperAdmin, getModelUsageData);

// subscription routes
router.get("/recharge-options", verifyJWT, authorizeRoles(["superAdmin", "admin", "superFranchisee", "franchisee", "subFranchisee", "staff"]), getRechargeOptions);
router.post("/create-order", verifyJWT, authorizeRoles(["superAdmin", "admin", "superFranchisee", "franchisee", "subFranchisee", "staff"]),  createSubscriptionOrder);
router.post("/verify-payment", verifyJWT, authorizeRoles(["superAdmin", "admin", "superFranchisee", "franchisee", "subFranchisee", "staff"]),  verifySubscriptionPayment);
router.post("/renew-with-commission", verifyJWT, authorizeRoles(["superAdmin", "admin"]), renewWithCommission);
router.get("/status", verifyJWT,authorizeRoles(["superAdmin", "admin"]), getSubscriptionStatus);

// Referral routes
router.get("/referral-dashboard", verifyJWT, getReferralDashboard);
router.post("/register-with-referral", registerWithReferral);

// Withdrawal routes
router.post("/request-withdrawal", verifyJWT,authorizeRoles(["superAdmin", "admin"]), requestWithdrawal);
router.get("/withdrawals/history", verifyJWT,authorizeRoles(["superAdmin", "admin"]), checkStaffPermission("canManagePayments"), getWithdrawalHistory);

// Super Admin routes
router.post("/process-withdrawal", verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManagePayments"), processWithdrawalRequest);
router.get("/all-withdrawals", verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManagePayments"), getAllWithdrawalRequests);
router.get("/dashboard-stats", verifyJWT, checkStaffPermission("canManagePayments"), getRefferalDashboardStats);
router.get("/referrals/stats", verifyJWT, checkStaffPermission("canManagePayments"), getReferralStats);
router.get("/referrals/history", verifyJWT, checkStaffPermission("canManagePayments"), getReferralHistory);
router.get("/subscription/analytics", verifySuperAdmin, getSubscriptionAnalytics);
// router.get("/get",verifySuperAdmin,getStaffById)

// import routes from other database files

// router.route("/register").post(
//     upload.fields([
//         {
//             name: "avtar",
//             maxCount: 1
//         }, {
//             name: "coverImage",
//             maxCount: 1
//         }
//     ]), registerUser)

router.route("/login-admin").post(loginUser);

router.route("/franchisee-create").post(verifyJWT, authorizeRoles(["admin", "franchisee","superFranchisee","subFranchisee","staff"]), checkStaffPermission("canManageUsers"), superFranchiseeCreate);

router.route("/get-super-franchisee").get(verifyJWT,authorizeRoles(["admin", "franchisee","superFranchisee","subFranchisee","staff"]), checkStaffPermission("canManageUsers"), getMyFranchisees);
// // single franchisee data
router.route('/franchisee-data').get(verifyJWT,authorizeRoles(["admin", "franchisee","superFranchisee","subFranchisee","staff"]),checkStaffPermission("canManageUsers"), franchisee)
// // secured routes
// router.route("/logout-user").post(verifyJWT, logOutUser);
router.route("/logout").post(verifyJWT, logOutUser);
// router.route("/refresh-token").post(refreshAccessToken)

// //superFranchisee fetch and update
router.route("/superFranchisee-fetch").get(verifyJWT,authorizeRoles(["admin", "franchisee","superFranchisee","subFranchisee","staff"]),checkStaffPermission("canManageUsers"), superFranchiseeUpdate);
router.route("/superfranchisee-fetch").get(verifyJWT,authorizeRoles(["admin", "franchisee","superFranchisee","subFranchisee","staff"]),checkStaffPermission("canManageUsers"), superFranchiseeUpdate);

// // superFranchisee update
router.route("/superFranchisee-update").post(
  verifyJWT,authorizeRoles(["admin", "franchisee","superFranchisee","subFranchisee","staff"]),checkStaffPermission("canManageUsers"),
  upload.fields([
    { name: "logo", maxCount: 1 },
    { name: "profileImage", maxCount: 1 },
    { name: "nablLogo", maxCount: 1 }
  ]),
  sfUpdate
);
router.route("/superfranchisee-update").post(
  verifyJWT,authorizeRoles(["admin", "franchisee","superFranchisee","subFranchisee","staff"]),checkStaffPermission("canManageUsers"),
  upload.fields([
    { name: "logo", maxCount: 1 },
    { name: "profileImage", maxCount: 1 },
    { name: "nablLogo", maxCount: 1 }
  ]),
  sfUpdate
);

// // superFranchisee log out
// router.route("/superFranchiseeLogout").post(  superFranchiseeLogout)

//fetchFranchisee
router.route("/fetchFranchisee").get(verifyJWT, authorizeRoles(["admin", "franchisee","superFranchisee","subFranchisee","staff"]),checkStaffPermission("canManageUsers"), fetchAllFranchisee)

// Set overdraft permission & limit for a franchisee/user
router.post("/set-overdraft", verifyJWT, authorizeRoles(["admin", "franchisee","superFranchisee","subFranchisee","staff"]),checkStaffPermission("canManageUsers"), setOverdraft);

// // franchisee logout
// router.route("/franchisee-logOut").post(
//      franchiseeLogOut)
// // subFranchisee created
// router.route("/subFranchise-create").post( franchiseOnly, subFranchiseeCreate)

// //superfranchisee update
// router.route("/superFranchisee-update").put(sfUpdate)

// // update password
router.route("/change-password").put(verifyJWT, updatePassword)
//subFranchisee log in
// router.route("/subFranchisee-logIn").post( subFranchiseeLogIn)
//subFranchisee log out

// router.route("/subFranchisee-logOut").post(subFranchiseeLogOut)

// wallet system routes
// Wallet Transfer page (admin Assign Credit): one account picker, send / take back, lab top-up.
// The paying side is always the signed-in account; the server checks the network.
const walletRoles = authorizeRoles(["admin", "superFranchisee", "franchisee", "staff"]);
router.route("/wallet-transfer/accounts").get(verifyJWT, walletRoles, checkStaffPermission("canManagePayments"), getTransferAccounts)
router.route("/wallet-transfer/recent").get(verifyJWT, walletRoles, checkStaffPermission("canManagePayments"), getRecentTransfers)
router.route("/wallet-transfer/top-up").post(verifyJWT, authorizeRoles(["admin", "staff"]), checkStaffPermission("canManagePayments"), postLabTopUp)
router.route("/wallet-transfer").post(verifyJWT, walletRoles, checkStaffPermission("canManagePayments"), postWalletTransfer)
// admin can send
router.route("/admin-send-to-super").post(verifyJWT,authorizeRoles(["admin", "franchisee","superFranchisee","staff"]),checkStaffPermission("canManagePayments"), moneySendToSuperFranchisee)
router.route("/admin-send-to-franchisee").post(verifyJWT, authorizeRoles(["admin", "franchisee","superFranchisee","staff"]),checkStaffPermission("canManagePayments"), moneySendToFranchisee)
router.route("/admin-send-to-sub-franchisee").post(verifyJWT, authorizeRoles(["admin", "franchisee","superFranchisee","staff"]),checkStaffPermission("canManagePayments"), moneySendToSubFranchisee)

// admin can credit
router.route("/admin-debit-from-super").post(verifyJWT, authorizeRoles(["admin", "franchisee","superFranchisee","staff"]),checkStaffPermission("canManagePayments"), moneyDebitFromSuperFranchisee)
router.route("/admin-debit-from-franchisee").post(verifyJWT, authorizeRoles(["admin", "franchisee","superFranchisee","staff"]),checkStaffPermission("canManagePayments"), moneyDebitFromFranchisee)
router.route("/admin-debit-from-sub-franchisee").post(verifyJWT, authorizeRoles(["admin", "franchisee","superFranchisee","staff"]),checkStaffPermission("canManagePayments"), moneyDebitFromSubFranchisee)

// one to one conection
router.route("/super-send-to-franchisee").post(verifyJWT, authorizeRoles(["admin", "franchisee","superFranchisee","staff"]),checkStaffPermission("canManagePayments"), moneyTransferToMyFranchisee)
router.route("/franchisee-send-to-sub-franchisee").post(verifyJWT, authorizeRoles(["admin", "franchisee","superFranchisee","staff"]),checkStaffPermission("canManagePayments"), moneySendToSubFranchisee)
//franchisee send money to subFranchisee

// // get assigned pannels
router.route("/get-all-pannels").post(verifyJWT, getAssignedPanels);

// get test
router.route("/get-test").post(verifyJWT, getAssignedTests);

// get assigned package
router.route("/get-all-packages").post(verifyJWT, getAssignedPackages);

// //assing test price
router.route("/assign-prices").put(verifyJWT, checkStaffPermission("canManageUsers"), assignTestPrice);

// Assign Pricing page: one franchise account's whole price sheet in one request
router.route("/franchise-pricing").get(verifyJWT, authorizeRoles(["admin", "superFranchisee", "franchisee", "subFranchisee", "staff"]), checkStaffPermission("canManageUsers"), getFranchisePricingSheet);
router.route("/franchise-pricing-accounts").get(verifyJWT, authorizeRoles(["admin", "superFranchisee", "franchisee", "subFranchisee", "staff"]), checkStaffPermission("canManageUsers"), getPricingAccounts);

// router.route('/franchisee-send-to-sub').post(sendMoneyToSubFranchisee)
router.route("/get-model").get(verifySuperAdmin);
// fetch wallet amount
router.route("/wallet-amount/:userId").get(verifyJWT, amountUpdate);
// Credit History page: wallet transfers of the signed-in account or one of its network
router.route("/transaction-history").get(verifyJWT, checkStaffPermission("canManagePayments"), getCreditHistory);
// All get request here for fetch  data from database

// admin amount assign to super franchisee
router.route('/assignPrice').post(verifyJWT,authorizeRoles(["admin", "superFranchisee","franchisee","subFranchisee", "staff"]), checkStaffPermission("canManageUsers"),assignSingleTestPrice)

// // add staff and list staff

// // add staff and list staff
router.route("/add-staff").post(verifyJWT,authorizeRoles(["admin", "superFranchisee","franchisee","subFranchisee", "staff"]), checkStaffPermission("canManageUsers"), createStaff);
router.route("/list-staff").get(verifyJWT,authorizeRoles(["admin", "superFranchisee","franchisee","subFranchisee", "staff"]), checkStaffPermission("canManageUsers"), getAllStaff);
router.route("/get-staff").get(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageUsers"), getStaffById);
router.route("/update-staff/:staffId").put(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageUsers"), updateStaff);
router.route("/update-staff-tenant/:staffId").put(verifyJWT, authorizeRoles(["admin", "superFranchisee","franchisee","subFranchisee", "staff"]), checkStaffPermission("canManageUsers"), updateStaffTenant);
router.route("/delete-staff/:staffId").delete(verifySuperAdmin, deleteStaffTenant);
router.route("/delete-staff-tenant/:staffId").delete(verifyJWT, authorizeRoles(["admin", "superFranchisee","franchisee","subFranchisee", "staff"]), checkStaffPermission("canManageUsers"), deleteStaff);
router.route("/staff-activities/:id").get(verifyJWT, getStaffActivities);
router.route('/get-staff-tenant').get(verifyJWT,getStaffByIdTenant)
router.route("/add-super-staff").post(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageUsers"), addSuperStaff);


router.route('/add-unit').post(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), addUnit);
router.route('/add-unit-tenant').post(verifyJWT, checkStaffPermission('canManageTest'), addUnitadmin);
router.route('/get-units').get(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), getUnits)
router.route('/get-units-tenant').get(verifyJWT, getUnits)
router.route('/category-add').post(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), addCategory)
router.route('/category-add-tenant').post(verifyJWT, checkStaffPermission("canManageTest"), addCategoryadmin)
router.route('/category-list').get(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), getAllTestCate);
router.route('/category-list-tenant').get(verifyJWT, getAllTestCateadmin);
router.route('/category-found').get(getOneTestCate)
router.route('/category-edit').post(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), updateTestCate)
router.route('/category-edit-tenant').post(verifyJWT, checkStaffPermission('canManageTest'), updateTestCateadmin)

router.route('/bookings').get(verifyJWT, loadBooking)
router.route('/all-bookings').get(verifyJWT, loadAllBooking)
// // commission ledger
// router.route('/commission-ledger').get(listCommission)
router.route("/test").post(checkStaffPermission("canManageTest"), allTest);
router.route("/make-test").post(
  verifySuperAdmin,
  authorizeRoles(["superAdmin", "staff"]),
  checkStaffPermission("canManageTest"), // staff के लिए permission check
  addingTest
);
router.route("/make-test-tenant").post(verifyJWT, checkStaffPermission('canManageTest'), addingTesttenant);
router.route("/test-found").get(getOneTest);
router.route("/test-edit").post(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), editTest);
router.route("/test-edit-tenant").post(verifyJWT, checkStaffPermission('canManageTest'), editTesttenant);
router.route("/ledger").post(verifyJWT, getLedger)
router.route("/ledger-summary").get(verifyJWT, getLedgerSummary)
router.route("/total-commission").get(verifyJWT, totalCommission)
router.route("/account-summary").get(verifyJWT, checkStaffPermission('canManagePayments'), accountSummary)
router.route("/ledgerEntries").get(verifyJWT, checkStaffPermission('canManagePayments'), getLedgerEntries);
// Track Ledger page: account picker (self + downline) and the full statement
router.route("/ledger-statement/accounts").get(verifyJWT, checkStaffPermission('canManagePayments'), getStatementAccounts);
router.route("/ledger-statement").get(verifyJWT, checkStaffPermission('canManagePayments'), getLedgerStatement);
router.route("/bookings-search").get(verifyJWT, searchit)
router.route("/assign-single-test-price").post(verifyJWT, checkStaffPermission('canManageTest'), assignSingleTestPrice)
router.route("/get-booking-all").get(verifyJWT, getAllBookingsController);
router.route("/get-booking-for-dashboard").get(verifyJWT, getDashboardDataController);
router.route("/get-franchisee-all").get(verifyJWT, checkStaffPermission('canManageUsers'), fetchAllFranchisee)
router.route('/analytics').get(verifyJWT, getBusinessAnalytics)
router.route('/bookings/search').post(verifyJWT, SearchBookingController)
// Booking cancellation lifecycle: cancel with auto-delete timer, restore,
// instant / permanent delete (src/utils/bookingCancellation.js)
router.route('/bookings/cancel').post(verifyJWT, checkStaffPermission('canManageBookings'), cancelBookingsController)
router.route('/bookings/restore').post(verifyJWT, checkStaffPermission('canManageBookings'), restoreBookingsController)
router.route('/bookings/delete-permanently').post(verifyJWT, checkStaffPermission('canManageBookings'), deleteCancelledBookingsController)
router.route('/bookings/cancel-preview').post(verifyJWT, checkStaffPermission('canManageBookings'), cancelPreviewController)
router.route('/bookings/cancelled').post(verifyJWT, checkStaffPermission('canManageBookings'), cancelledBookingsListController)
router.route('/bookings/patient-lookup').get(verifyJWT, patientLookupController)
router.route('/bookings/:bookingId/payments')
  .get(verifyJWT, getBookingPaymentsController)
  .post(verifyJWT, addBookingPaymentController)
// Release / re-lock the patient's report while a due is pending
router.route('/bookings/:bookingId/report-release')
  .post(verifyJWT, checkStaffPermission('canManagePayments'), setReportReleaseController)
// Upload UPI Screenshot
export const uploadUpiScreenshot = async (req, res) => {
  try {
    const uploadedScreenshot = req.file || req.files?.screenshot?.[0];
    if (!uploadedScreenshot) {
      return res.status(400).json({
        success: false,
        message: 'No file uploaded'
      });
    }

    const userId = req.body.userId || req.user?._id;
    if (!userId) {
      return res.status(400).json({
        success: false,
        message: 'User ID is required'
      });
    }

    const result = await storeLocalFile(uploadedScreenshot.path, {
      category: 'documents',
      fileName: uploadedScreenshot.originalname,
    });

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    user.upiScreenshots.push({
      url: result.secure_url,
      publicId: result.public_id,
      uploadedAt: new Date(),
      status: 'pending'
    });

    await user.save({ validateBeforeSave: false });

    return res.status(200).json({
      success: true,
      message: 'Screenshot uploaded successfully. Waiting for SuperAdmin verification.',
      data: {
        url: result.secure_url,
        publicId: result.public_id,
        uploadedAt: new Date()
      }
    });
  } catch (error) {
    console.error('Upload screenshot error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
};

// Get all pending UPI screenshots (for SuperAdmin)
export const getPendingScreenshots = async (req, res) => {
  try {
    const User = require('../models/User');
    
    // Find all users with pending screenshots
    const users = await User.find({
      'upiScreenshots': { $exists: true, $ne: [] }
    }).select('username email fullName upiScreenshots subscription');

    // Filter users with pending screenshots
    const pendingUsers = users
      .map(user => {
        const pendingScreenshots = user.upiScreenshots.filter(
          screenshot => screenshot.status === 'pending'
        );
        
        if (pendingScreenshots.length > 0) {
          return {
            userId: user._id,
            username: user.username,
            email: user.email,
            fullName: user.fullName,
            screenshots: pendingScreenshots,
            subscriptionStatus: user.subscription?.isActive
          };
        }
        return null;
      })
      .filter(user => user !== null);

    return res.status(200).json({
      success: true,
      count: pendingUsers.length,
      data: pendingUsers
    });

  } catch (error) {
    console.error('Get pending screenshots error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch pending screenshots'
    });
  }
};

// Approve/Reject screenshot (for SuperAdmin)
export const verifyScreenshot = async (req, res) => {
  try {
    const { userId, screenshotId, action, remarks } = req.body;
    
    // action can be 'approve' or 'reject'
    if (!['approve', 'reject'].includes(action)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid action. Use "approve" or "reject"'
      });
    }

    const User = require('../models/User');
    const user = await User.findById(userId);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    // Find the screenshot
    const screenshot = user.upiScreenshots.id(screenshotId);
    if (!screenshot) {
      return res.status(404).json({
        success: false,
        message: 'Screenshot not found'
      });
    }

    // Update screenshot status
    screenshot.status = action === 'approve' ? 'approved' : 'rejected';
    screenshot.verifiedAt = new Date();
    screenshot.verifiedBy = req.user._id; // SuperAdmin ID
    if (remarks) screenshot.remarks = remarks;

    // If approved, activate subscription
    if (action === 'approve') {
      if (user.subscription) {
        user.subscription.isActive = true;
        user.subscription.paymentStatus = 'paid';
        user.subscription.activatedAt = new Date();
      } else {
        // Create new subscription
        user.subscription = {
          isActive: true,
          paymentStatus: 'paid',
          activatedAt: new Date()
        };
      }
    }

    await user.save();

    // Send notification to user (optional)
    const Notification = require('../models/Notification');
    await Notification.create({
      userId: user._id,
      title: action === 'approve' ? 'Payment Verified!' : 'Payment Verification Failed',
      message: action === 'approve' 
        ? 'Your payment has been verified. Your account is now active!'
        : `Your payment verification was rejected. ${remarks || 'Please contact support.'}`,
      type: 'payment_verification',
      read: false
    });

    return res.status(200).json({
      success: true,
      message: `Screenshot ${action}d successfully`,
      data: {
        userId: user._id,
        username: user.username,
        action: action,
        subscriptionActive: user.subscription?.isActive
      }
    });

  } catch (error) {
    console.error('Verify screenshot error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to verify screenshot'
    });
  }
};




router.route("/upload-upi-screenshot").post(
  verifyJWT,
  upload.single("screenshot"),
  uploadUpiScreenshot
);





















//kaif routes

// all pannels route
router.route('/all-packages').post(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), allPackagecontroller);
router.route('/all-packages-tenant').post(verifyJWT, tenantAllPackage);
// add package route
router.route('/add-package').post(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), addPackagecontroller);
router.route('/add-package-tenant').post(verifyJWT, checkStaffPermission("canManageTest"), addPackagecontrollerforadmin);

// fething editone pannel
router.route("/one-Pannel/:value1").post(onePannelcontroller);

// fething editone package
router.route("/one-Package/:value1").post(onePackagecontroller);

// edit pannels route
router.route("/edit-Pannel/:value1").post(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), editPannelController);
router.route("/edit-Pannel-tenant/:value1").post(verifyJWT, checkStaffPermission("canManageTest"), adminEditPannelController);
// edit pannels route
router
  .route("/edit-Package/:value1")
  .post(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), editPackageController);
router.route("/edit-Package-tenant/:value1").post(verifyJWT, checkStaffPermission("canManageTest"), adminEditPackageController);

// // add Test Package
router.route('/add-panels').post(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), addpannelcontroller)
router.route('/add-panels-tenant').post(verifyJWT, addpannelcontrollerforadmin)
router.route('/all-pannels').post(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), allPannelcontroller)
router.route('/all-pannels-tenant').post(verifyJWT, tenantAllPanel)
router.route("/models/tenant").get(verifySuperAdmin, countBookingsForAllTenants)

// booking related routes

router.route("/booking-doctor-catalog").get(
  verifyJWT,
  checkStaffPermission("canManageBookings"),
  getDoctorBookingCatalogController
);

router.route("/doctor-rate-card/:doctorId")
  .get(
    verifyJWT,
    checkStaffPermission("canManageBookings"),
    getDoctorRateCardController
  )
  .put(
    verifyJWT,
    checkStaffPermission("canManageBookings"),
    saveDoctorRateCardController
  );

router.route("/doctor-rate-card/:doctorId/copy").post(
  verifyJWT,
  checkStaffPermission("canManageBookings"),
  copyDoctorRateCardController
);

router.route("/booking-quick-groups")
  .get(
    verifyJWT,
    checkStaffPermission("canManageBookings"),
    getBookingQuickGroupsController
  )
  .post(
    verifyJWT,
    checkStaffPermission("canManageBookings"),
    createBookingQuickGroupController
  );

router.route("/booking-quick-groups/:groupId")
  .put(
    verifyJWT,
    checkStaffPermission("canManageBookings"),
    updateBookingQuickGroupController
  )
  .delete(
    verifyJWT,
    checkStaffPermission("canManageBookings"),
    deleteBookingQuickGroupController
  );












// find test controller
router.route("/findTest/:name/:shortName").post(findTestcontroller);

// update test
router.route("/editTest/:name/:shortName").post(updateTestcontroller);

// // for fetching all test data
router.route("/categoryById").post(verifySuperAdmin, categoryById);

router.route("/categoryById-tenant").post(verifyJWT, checkStaffPermission("canManageTest"), categoryById);

// for fetching all test data
router.route("/editTestOrdersuper").post(verifySuperAdmin, updateTestOrdersuper);
// for fetching all test data
router.route("/editTestOrder").post(verifyJWT, updateTestOrder);
// Lab Report inline drag-and-drop test & parameter reordering
router.route("/reorder-tests-from-report").post(verifyJWT, reorderTestsFromReport);
router.route("/reorder-test-parameters").post(verifyJWT, reorderTestParametersFromReport);
// Inline edits from Enter Result / Lab Report
router.route("/report-edit/categories").post(verifyJWT, listReportCategories);
router.route("/report-edit/rename-test").post(verifyJWT, checkStaffPermission("canManageTest"), renameTestFromReport);
router.route("/report-edit/rename-panel").post(verifyJWT, checkStaffPermission("canManageTest"), renamePanelFromReport);
router.route("/report-edit/change-category").post(verifyJWT, checkStaffPermission("canManageTest"), changeCategoryFromReport);

// // new booking controller
router.route("/new-booking").post(upload.fields([
  {
    name: "file",
    maxCount: 1
  }
]),
  verifyJWT, checkStaffPermission("canManageBookings"), NewBookingcontroller);

// // new booking controller
router.route("/editbookingbookedtests").post(upload.fields([
  {
    name: "file",
    maxCount: 1
  }
]),
  verifyJWT, checkStaffPermission("canManageBookings"), editbookingbookedtests);

// Edit Booking page: the booking, plus what this user may change on it
router.route("/bookings/edit-context").get(verifyJWT, checkStaffPermission("canManageBookings"), getBookingEditContextController);

// // fetching all-bookings from database
router.route("/last-booking").post(verifyJWT, allBookingsController)

// //addDoctorsController
router.route("/add-doctor").post(verifyJWT, checkStaffPermission("canManageBookings"), addDoctorsController)

// //all doctors fetching
router.route("/all-doctor").get(verifyJWT, allDoctorsController)
// get doctor by id
router.route("/doctors/:doctorId").get(verifyJWT, getDoctorById);
//  update doctor
router.route("/doctors/update").put(verifyJWT, updateDoctorController);
// delete doctor
router.route("/delete-doctor").delete(verifyJWT, deleteDoctorController);

// //addLabController
router.route("/add-Lab").post(verifyJWT, checkStaffPermission("canManageBookings"), addLabController)

router.route("/all-Lab").get(verifyJWT, allLabController)
// get lab by id
router.route("/labs/:labId").get(verifyJWT, getLabById);
// update lab
router.route("/labs/update").put(verifyJWT, updateLabController);
// delete lab
router.route("/delete-lab").delete(verifyJWT, deleteLabController);
// // get all bookings controller
router.route("/get-bookings").post(verifyJWT, checkStaffPermission("canViewReports"), getAllBookingsController)
router.route("/export-cases").post(verifyJWT, checkStaffPermission("canViewReports"), exportCasesDataController)
router.route("/bookings/:bookingId/trf-slip").get(verifyJWT, checkStaffPermission("canViewReports"), generateTrfSlipController)

// // get all cancelled bookings controller
router.route("/get-cancelled-bookings").post(verifyJWT, getAllCancelledBookingsController)

// // update booking status
router.route("/update-booking-status").post(verifyJWT, checkStaffPermission("canManageBookings"), checkStaffPermission("canViewReports"), updatebookingstatus)

// // reject booking status
router.route("/reject-booking").put(verifyJWT, checkStaffPermission("canManageBookings"), rejectBookingcontroller)

// // get booking by barcodeId
router.route("/get-barcode").post(verifyJWT, checkStaffPermission("canViewReports"), getbarcodebooking)

// // get booking by barcodeId
router.route("/testsByBarcode").post(verifyJWT, getbarcodetestsandpannels)

// // fetching all tests
router.route("/allTestdetails").post(verifyJWT, allTestdetails)

// // fetching selected test defaultresult
router.route("/edit-add-defaultresults").post(verifyJWT, defaultResultsGet);

// //editing selected tests defaultresult
router.route("/edit-defaultresults").post(verifyJWT, editdefaultresult);


// // recieving report-data
router.route("/saveReportData").post(verifyJWT, SaveReportController);

// // edit report-data
// router.route("/editReportData").post(editReportController);

// // // recieving report
router.route("/ReportData").post(verifyJWT, checkStaffPermission("canViewReports"), getReportController);

// // // recieving report
router.route("/ReportData-user").post(getReportControlleruser);

// may this report be printed / downloaded now? (negative booking wallet = held)
router.route("/report-download-check").post(verifyJWT, checkStaffPermission("canViewReports"), reportDownloadCheckController);

// live patient mobile for the shared Send Report dialog (WhatsApp prefill)
router.route("/bookings/:bookingId/contact").get(verifyJWT, checkStaffPermission("canViewReports"), getBookingContactController);

// report action counters
router.route("/report-action").post(verifyJWT, checkStaffPermission("canViewReports"), trackReportActionController);
router.route("/report-action-stats").post(verifyJWT, checkStaffPermission("canViewReports"), getReportActionStatsController);

// // recieving pdf
// router.route("/generate-pdf").post(pdfgeneratorcontroller);

// // // report by bookingId
// router.route("/report/:bookingId").post(getReportByBookingId);

// // report by bookingId
router.route("/isreportready").post(bookingreportgenOrnot);

// for fetching all test data
router.route("/test-database").post(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), allTest);

router.route("/test-database-tenant").post(verifyJWT, tenantTest);
router.route("/formulas").get(verifyJWT, checkStaffPermission("canManageTest"), listFormulas);
router.route("/formulas/active").get(verifyJWT, listActiveFormulas);
router.route("/formulas/catalog").get(verifyJWT, checkStaffPermission("canManageTest"), getFormulaCatalog);
router.route("/formulas/preview").post(verifyJWT, checkStaffPermission("canManageTest"), previewFormula);
router.route("/formulas").post(verifyJWT, checkStaffPermission("canManageTest"), saveFormula);
router.route("/formulas/:id").put(verifyJWT, checkStaffPermission("canManageTest"), updateFormula);
router.route("/formulas/:id").delete(verifyJWT, checkStaffPermission("canManageTest"), deleteFormula);
// // report by bookingId
// router.route("/thirty-days-bookings").post(getthirtydayspreviousBookingsController);

// // recieving pdf
// router.route("/generate-pdf2").post(pdfgeneratorcontroller2);

// // uploading template
router.route("/template").post(upload.fields([
  {
    name: "template",
    maxCount: 1
  }
]), verifyJWT, uploadImage);

// // getting template
router.route("/templates").post(verifyJWT, checkStaffPermission("canManageTest"), getAllTemplates);

// // getting template
router.route("/get-pdf").post(verifyJWT, getpdfcontroller)

// // getting template
router.route("/merge-pdfs").post(verifyJWT, mergePdfsController)

// getting user pdf
router.route("/get-pdf-user").post(getpdfcontrolleruser)

// // getting template
router.route("/delete-image").post(verifyJWT, checkStaffPermission("canManageTest"),  deleteImage)

// // getting template
router.route("/adding-pdf-data").post(verifyJWT, savingPdfDatacontroller)

// // getting template
router.route("/generate-barcode").post(verifyJWT,barcodegeneratecontroller)

// Barcode Studio & Tube Label Management (Pre-Printed + On-Demand)
router
  .route("/barcodes/settings")
  .get(verifyJWT, getBarcodeSettingsController)
  .put(verifyJWT, updateBarcodeSettingsController);
router.route("/barcodes/generate-batch").post(verifyJWT, generatePrePrintedBatchController);
router.route("/barcodes/next-auto").post(verifyJWT, generateAutoBookingBarcodesController);
router.route("/barcodes/pick-unused").post(verifyJWT, pickUnusedPreBarcodesController);
router.route("/barcodes/validate").post(verifyJWT, validateBarcodeLiveController);
router.route("/barcodes/batches").get(verifyJWT, getBarcodeBatchesController);
router.route("/barcodes/batches/:batchId").get(verifyJWT, getBatchBarcodesController);
router.route("/barcodes/pool").get(verifyJWT, getBarcodePoolController);
router.route("/barcodes/void").post(verifyJWT, toggleVoidBarcodesController);
router.route("/barcodes/booking-labels").post(verifyJWT, getBookingLabelsDataController);

// // getting template
router.route("/getting-pdf-data").post(verifyJWT, checkStaffPermission("canManageTest"), getCustomizationByReportId)

// // getting template
router.route("/generate-qr").post(verifyJWT,qrcodecontroller);

// offline report link endpoints (unauthenticated sync from desktop app)
router.route("/offline-report-link").post(saveOfflineReport);
router.route("/offline-reports").post(saveOfflineReport);

// // getting template
router.route("/reject-barcode").post(verifyJWT,deleteBarcode);

// // getting template
router.route("/getbarcodeTests").post(verifyJWT, checkStaffPermission("canViewReports"), getTestNameController);

// // adding category
router.route("/addCategory").post(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), addCategory);
// router.route("/addCategory-tenant").post(verifyJWT, addCategoryadmin);

// // adding category
router.route("/updatecategoryOrder").post(verifyJWT, checkStaffPermission("canManageTest"), updatecategoryOrder);

// // adding category
router.route("/updatecategoryOrdersuper").post(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), updatecategoryOrdersuper);

// adding category
router.route("/updatePannelOrder").post(verifyJWT, updatePannelOrder);
router.route("/updatePannelOrdersuper").post(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), updatePannelOrdersuper);
router.route("/updatePackageOrder").post(verifyJWT, updatePackageOrder);
router.route("/updatePackageOrdersuper").post(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), updatePackageOrdersuper);

// send sms
router.route("/send-sms").post(upload.fields([
  {
    name: "pdf",
    maxCount: 1
  }
]), sendSMS)

// send email
router.route("/send-email").post(upload.fields([
  {
    name: "pdf",
    maxCount: 1
  }
]), sendEmail)

// fetching all Categories
router.route("/getbooking").post(verifyJWT, getBookingcontroller);

// edit booking
router.route("/editBooking").post(upload.fields([
  {
    name: "file",
    maxCount: 1
  }
]),verifyJWT, editBookingController);

router.route("/editReportsignofffield").post(verifyJWT,editReportsignofffieldController);

router.route("/deleteLabInchargeSign").post(verifyJWT, checkStaffPermission("canManageTest"), deleteLabInchargeSign);

router.route("/saveTestTemplate").post(verifyJWT, saveTestTemplate);

router.route("/getTemplatesByTestId").post(verifyJWT, getTemplatesByTestId);

router.route("/deleteTemplateByName").post(verifyJWT, deleteTemplateByName);

// Text reference value management (per test/parameter)
router
  .route("/test-reference-values/list")
  .post(verifyJWT, listReferenceValues);
router
  .route("/test-reference-values")
  .post(verifyJWT, createReferenceValue);
// Result Values page (library management)
router
  .route("/test-reference-values/groups")
  .get(verifyJWT, listReferenceValueGroups);
router
  .route("/test-reference-values/bulk")
  .post(verifyJWT, checkStaffPermission("canManageTest"), bulkUpdateReferenceValues);
router
  .route("/test-reference-values/restore-defaults")
  .post(verifyJWT, checkStaffPermission("canManageTest"), restoreDefaultReferenceValues);
router
  .route("/test-reference-values/:id")
  .put(verifyJWT, updateReferenceValue)
  .delete(verifyJWT, deleteReferenceValue);

router.route("/updateTestInterpretation").post(verifyJWT, updateTestInterpretation);

router.route("/CompleteBookingcontroller").post(verifyJWT, CompleteBookingcontroller);

router.route("/saveConversation").post(verifyJWT, saveConversation);

router.route("/getConversationByBookingId").post(verifyJWT,getConversationByBookingId);

router.route("/statusBookingcontroller").post(verifyJWT,statusBookingcontroller);
//for saving current entered results
router.route("/saveOrUpdateBookedTest").post(verifyJWT,saveOrUpdateBookedTest);

// //for fetching entered results
router.route("/getBookedTestById").post(getBookedTestById);
router.route("/addsample").post(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), addsample);
router.route("/addsample-tenant").post(verifyJWT, addsampleadmin);
router.route("/fetchsample").get(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageTest"), fetchsample);
router.route("/fetchsample-tenant").get(verifyJWT, fetchsampleadmin);
// Check tenant subscription status (protected - requires auth)
router.route(
  "/check-subscription").post(
  verifyJWT,
  checkTenantSubscription
);
// Get full tenant details (protected - requires auth)
router.route(
  "/details").get(
  verifyJWT,
  getTenantDetails
);
















// kaif routes 
router.route("/HoldBookings").get(verifyJWT, HoldBookings);
router.route("/getnewnotificationforfranshisee").get(verifyJWT, getnewnotificationforfranshisee);
router.route("/getnewnotificationforadmin").get(verifyJWT, getnewnotificationforadmin);
router.route("/changewatchedstatus/:docId").get(verifyJWT, changewatchedstatus);
router.route("/editdoctorsvisibility").post(verifyJWT, editdoctorsvisibility);
router.route("/createProduct").post(verifyJWT, upload.fields([
  {
    name: "mainImage",
    maxCount: 1
  },
  {
    name: "additionalImages",
    maxCount: 5
  }
]), checkStaffPermission("canManageUsers"), createProduct);
router.route("/getAllProducts").get(verifyJWT, checkStaffPermission("canManageUsers"), getAllProducts);
router.route("/getLatestProduct").get(verifyJWT, getLatestProduct);
router.route("/getProductById/:id").get(verifyJWT, getProductById);
router.route("/saveAddress").post(verifyJWT, saveAddress);
router.route("/getAllAddresses").get(verifyJWT, getAllAddresses);
router.route("/saveInvoiceOrder").post(verifyJWT, saveInvoiceOrder);
router.route("/fetchAllOrders").get(verifyJWT, checkStaffPermission("canManageUsers"), fetchAllOrders);
router.route("/updateProduct/:id").put(verifyJWT, checkStaffPermission("canManageUsers"), updateProduct);
router.route("/cancelOrder/:id").patch(verifyJWT, checkStaffPermission("canManageUsers"), cancelOrder);
router.route("/addNewExpense").post(verifySuperAdmin, addNewExpense);
router.route("/fetchUserOrders").get(verifyJWT, fetchUserOrders);
//adding budget category superadmin
router.route("/addNewCategory").post(verifySuperAdmin, addNewCategory);
router.route("/getAllCategories").get(verifySuperAdmin, getAllCategories);
router.route("/getCategoryStats").get(verifySuperAdmin, getCategoryStats);
router.route("/searchCategories").get(verifySuperAdmin, searchCategories);
router.route("/getCategoryById/:id").get(verifySuperAdmin, getCategoryById);
router.route("/updateCategory/:id").put(verifySuperAdmin, updateCategory);
router.route("/deleteCategory/:id").delete(verifySuperAdmin, deleteCategory);

//adding budget category admin
router.route("/addNewCategory-tenant").post(verifyJWT, addNewCategory);
router.route("/getAllCategories-tenant").get(verifyJWT, checkStaffPermission("canManagePayments"), getAllCategories);
router.route("/getCategoryStats-tenant").get(verifyJWT, checkStaffPermission("canManagePayments"), getCategoryStats);
router.route("/searchCategories-tenant").get(verifyJWT, checkStaffPermission("canManagePayments"), searchCategories);
router.route("/getCategoryById-tenant/:id").get(verifyJWT, checkStaffPermission("canManagePayments"), getCategoryById);
router.route("/updateCategory-tenant/:id").put(verifyJWT, checkStaffPermission("canManagePayments"), updateCategory);
router.route("/deleteCategory-tenant/:id").delete(verifyJWT,checkStaffPermission("canManagePayments"), deleteCategory);

router.route("/fetchUserExpenses").get(verifySuperAdmin, fetchUserExpenses);
router.route("/editExpense/:id").put(verifySuperAdmin, editExpense);

router.route("/getAllCategoriesuser").get(verifyJWT, getAllCategories);
router.route("/addNewExpenseuser").post(verifyJWT, addNewExpense);
router.route("/addNewCategoryuser").post(verifyJWT, checkStaffPermission("canManagePayments"), addNewCategory);
router.route("/fetchUserExpensesuser").get(verifyJWT, checkStaffPermission("canManagePayments"), fetchUserExpenses);
router.route("/editExpenseuser/:id").put(verifyJWT, checkStaffPermission("canManagePayments"), editExpense);
router.route("/canceledBookings").get(verifyJWT, canceledBookings);
//for getting invoice pdf
router.route("/invoicepdfgenerator").post(verifyJWT, checkStaffPermission("canManageBookings"), invoicepdfgenerator);
//for updating field
router.route("/updategeneratedbillvariable/:bookingid").get(verifyJWT, updategeneratedbillvariable);
router.route("/forgotPassword").post(forgotPassword);
router.route("/resetPassword").post(resetPassword);
router.route("/getallbarcodesController").get(verifyJWT, getallbarcodesController);
router.route("/uploadDoctorsSign").post(upload.fields([
  {
    name: "labsign",
    maxCount: 1
  },
  {
    name: "firstdoctorsign",
    maxCount: 1
  },
  {
    name: "seconddoctorsign",
    maxCount: 1
  },
]), verifyJWT, checkStaffPermission("canManageTest"), uploadDoctorsSign);
router.route("/getDoctorsSign").get(verifyJWT, getDoctorsSign);
router.route("/findbookingId").get(verifyJWT, findbookingId);
router.route("/editBookingBarcodes").post(verifyJWT, editBookingBarcodes);
// Analyzers and bridges may post raw ASTM / HL7 / CSV text instead of JSON
const machineTextBody = express.text({
    type: (req) => !req.is("application/json") && !req.is("application/x-www-form-urlencoded") && !req.is("multipart/form-data"),
    limit: "10mb",
});

router.route("/get-result").post(machineTextBody, getresult);
// Lab Report "Get LIS": only the signed-in lab's own analyzer results
router.route("/getbarcoderesult").post(verifyJWT, getbarcoderesult);

// ─── Machine Connector Routes ─────────────────────────────────────────────────
// Public endpoints for the bridge / analyzer, secured by the connector's key
router.route("/machine-connectors/ingest/:connectorId").post(machineTextBody, ingestMachineData);
router.route("/machine-connectors/ingest/:connectorId/ping").post(bridgeHeartbeat);

// LabFlow Premium: plan state, free trial, upgrade request (before "/:id")
router.route("/machine-connectors/access")
    .get(verifyJWT, getMachineConnectorAccessState);
router.route("/machine-connectors/access/start-trial")
    .post(verifyJWT, checkStaffPermission("canManageTest"), startMachineConnectorTrialHandler);
router.route("/machine-connectors/access/request-upgrade")
    .post(verifyJWT, requestPremiumUpgrade);

// Protected CRUD endpoints (lab admin / staff only). Setting up and using a
// machine needs Premium or the free trial (402 otherwise); viewing, turning off
// and deleting always work.
router.route("/machine-connectors")
    .get(verifyJWT, checkStaffPermission("canManageTest"), listMachineConnectors)
    .post(verifyJWT, checkStaffPermission("canManageTest"), requireMachineConnectorAccess, createMachineConnector);

router.route("/machine-connectors/:id")
    .get(verifyJWT, checkStaffPermission("canManageTest"), getMachineConnectorById)
    .put(verifyJWT, checkStaffPermission("canManageTest"), requireMachineConnectorAccess, updateMachineConnector)
    .delete(verifyJWT, checkStaffPermission("canManageTest"), deleteMachineConnector);

router.route("/machine-connectors/:id/toggle")
    .patch(verifyJWT, checkStaffPermission("canManageTest"), toggleMachineConnector);

router.route("/machine-connectors/:id/test-connection")
    .post(verifyJWT, checkStaffPermission("canManageTest"), testMachineConnection);

router.route("/machine-connectors/:id/regenerate-key")
    .post(verifyJWT, checkStaffPermission("canManageTest"), requireMachineConnectorAccess, regenerateIngestKey);

// :id may be "all" for one bridge that serves every enabled machine
router.route("/machine-connectors/:id/bridge-package")
    .get(verifyJWT, checkStaffPermission("canManageTest"), requireMachineConnectorAccess, downloadBridgePackage);

router.route("/machine-connectors/:id/test")
    .post(verifyJWT, checkStaffPermission("canManageTest"), requireMachineConnectorAccess, testMachineData);

router.route("/machine-connectors/:id/recent-data")
    .get(verifyJWT, checkStaffPermission("canViewReports"), getRecentMachineData);
// ─────────────────────────────────────────────────────────────────────────────
router.route("/getAllInvoices").get(verifyJWT, getAllInvoices);
router.route("/handleRequest").post(handleRequest);
// Public "Book a Free Demo" form on the landing page
const demoRequestLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many demo requests from this network. Please call or WhatsApp us instead." },
});
router.route("/demo-request").post(demoRequestLimiter, createDemoRequest);
router.route("/addvideo").post(verifySuperAdmin, addvideo);
router.route("/getAllVideos").get(getAllVideos);
router.route("/deleteVideo/:id").delete(verifySuperAdmin, deletevideo);
router.route("/subscribe").post(subscribe);
router.route("/get-admin-assigned-models").post(verifySuperAdmin, adminAssign);
router.route("/get-all-addons").get(verifySuperAdmin, getAllAddOns);
router.route("/models/delete/:Id").delete(verifySuperAdmin, deleteAdminAndTenant);
router.route("/DeleteBookingByParamsController/:bookingId").delete(verifyJWT, DeleteBookingByParamsController);
router.route("/add-booking-wallet-amount").post(verifyJWT, checkStaffPermission("canManagePayments"), addBookingWalletAmount);
//for updating field
router.route("/certificatepdfgenerator").post(verifyJWT,certificatepdfgenerator);

router.route("/updateOrder/:id").put(verifyJWT, updateOrder);

// Delete Routes for Tests, Panels, Packages, Categories
router.route("/delete-tests").post(verifyJWT, checkStaffPermission("Edit Tests"), deleteTestsController);
router.route("/delete-panels").post(verifyJWT, checkStaffPermission("Edit Tests"), deletePanelsController);
router.route("/delete-packages").post(verifyJWT, checkStaffPermission("Edit Tests"), deletePackagesController);
router.route("/delete-categories").post(verifyJWT, checkStaffPermission("Edit Tests"), deleteCategoriesController);

// Persistent User UI Theme Preference (Light / Dark Mode)
router
  .route("/theme-preference")
  .get(verifyJWT, getThemePreference)
  .patch(verifyJWT, updateThemePreference)
  .post(verifyJWT, updateThemePreference)
  .put(verifyJWT, updateThemePreference);

export default router;
