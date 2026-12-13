/* ==========================================================================
   Wallet Transfer page (admin "Assign Credit")
   --------------------------------------------------------------------------
   GET  /api/v1/user/wallet-transfer/accounts  own wallet + network accounts
   POST /api/v1/user/wallet-transfer           send / take back (one account)
   POST /api/v1/user/wallet-transfer/top-up    lab adds money to its wallet
   GET  /api/v1/user/wallet-transfer/recent    latest wallet movements

   The money logic lives in utils/walletTransfer.js; this file only shapes
   requests and answers for the page.
   ========================================================================== */
import { asyncHandler } from "../utils/asyncHandler.js";
import { User } from "../models/user.model.js";
import { Ledger } from "../models/ledger.model.js";
import { WalletTransfer } from "../models/walletTransfer.model.js";
import {
    NETWORK_ROLES,
    getDownlineIds,
    idOf,
    loadManagedUser,
    resolvePrincipal,
    sendApiError,
} from "../utils/franchiseHierarchy.js";
import { MAX_TRANSFER_AMOUNT, money, nameCase, topUpLabWallet, transferWithinNetwork } from "../utils/walletTransfer.js";

const displayName = (user) => (user?.fullName ? nameCase(user.fullName) : user?.username || "");
const formatRupees = (value) =>
    `₹${money(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// xss-clean stores "<" as "&lt;" in request bodies; the page escapes on its own.
const decodeStored = (value) => String(value || "").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

/* ------------------------------------------------------------ accounts */
export const getTransferAccounts = asyncHandler(async (req, res) => {
    try {
        const principal = resolvePrincipal(req.user);
        if (!principal.objectId) return res.status(401).json({ success: false, message: "Please sign in again." });

        const filter = { tenantId: principal.tenantId, role: { $in: NETWORK_ROLES } };
        if (!principal.isLabSide) {
            filter._id = { $in: await getDownlineIds(principal.id, principal.tenantId) };
        }
        const [self, rows] = await Promise.all([
            User.findOne({ _id: principal.objectId, tenantId: principal.tenantId })
                .select("fullName username role bookingWallet")
                .lean(),
            User.find(filter)
                .select("fullName username role bookingWallet isActive createdBy overdraftAllowed overdraftLimit")
                .sort({ fullName: 1, username: 1 })
                .lean(),
        ]);
        if (!self) return res.status(404).json({ success: false, message: "Your account was not found." });

        const nameById = new Map(rows.map((row) => [String(row._id), displayName(row)]));
        const accounts = rows.map((row) => {
            const parentId = idOf(row.createdBy);
            return {
                id: String(row._id),
                name: displayName(row),
                username: row.username || "",
                role: row.role,
                balance: money(row.bookingWallet),
                isActive: row.isActive !== false,
                parentId,
                parentName: parentId === principal.id ? "" : nameById.get(parentId) || "",
                overdraftAllowed: Boolean(row.overdraftAllowed),
                overdraftLimit: money(row.overdraftLimit),
            };
        });

        return res.status(200).json({
            success: true,
            data: {
                self: {
                    id: String(self._id),
                    name: displayName(self),
                    username: self.username || "",
                    role: self.role,
                    balance: money(self.bookingWallet),
                    canTopUp: principal.isLabSide,
                },
                accounts,
                maxAmount: MAX_TRANSFER_AMOUNT,
            },
        });
    } catch (error) {
        return sendApiError(res, error, "Could not load the accounts.");
    }
});

/* ------------------------------------------------------------ transfer */
export const postWalletTransfer = asyncHandler(async (req, res) => {
    try {
        const body = req.body || {};
        const direction = String(body.direction || "").trim();
        const result = await transferWithinNetwork({
            actorUser: req.user,
            targetId: body.targetId,
            amount: body.amount,
            direction,
            remarks: body.remarks,
            requestKey: body.requestKey,
        });
        const amountText = formatRupees(result.amount);
        const name = result.target?.name || "the account";
        const message = result.duplicate
            ? "This transfer was already saved. It was not done twice."
            : direction === "send"
                ? `${amountText} sent to ${name}.`
                : `${amountText} taken back from ${name}.`;
        return res.status(200).json({
            success: true,
            message,
            data: { ...result, remarks: decodeStored(result.remarks), accountWallet: result.actorWallet },
        });
    } catch (error) {
        return sendApiError(res, error, "Transfer failed. No money was moved, please try again.");
    }
});

/* ------------------------------------------------------------ top-up */
export const postLabTopUp = asyncHandler(async (req, res) => {
    try {
        const result = await topUpLabWallet({
            actorUser: req.user,
            amount: req.body?.amount,
            remarks: req.body?.remarks,
            requestKey: req.body?.requestKey,
        });
        return res.status(200).json({
            success: true,
            message: result.duplicate
                ? "This top-up was already saved. It was not added twice."
                : `${formatRupees(result.amount)} added to the lab wallet.`,
            data: { ...result, remarks: decodeStored(result.remarks) },
        });
    } catch (error) {
        return sendApiError(res, error, "Could not add the money. Nothing was changed, please try again.");
    }
});

/* ------------------------------------------------------------ recent */
const TRANSFER_DESCRIPTION =
    /(transferred|received from|deducted|amount assigned|amount received|amount added|amount increased|self amount|top.?up|recharge|withdraw)/i;
const ID_IN_TEXT = /ID:\s*([a-f0-9]{24})/i;
const DEFAULT_REMARKS = /^(wallet transfer|wallet top-up|amount added to booking wallet)$/i;
const ROLE_LEVEL = { admin: 1, superFranchisee: 2, franchisee: 3, subFranchisee: 4 };

export const getRecentTransfers = asyncHandler(async (req, res) => {
    try {
        const principal = resolvePrincipal(req.user);
        if (!principal.objectId) return res.status(401).json({ success: false, message: "Please sign in again." });
        const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 20, 1), 50);

        const filter = {
            userId: principal.objectId,
            caseId: null,
            transactionId: { $not: /^#(CNL|RST)/ },
            description: TRANSFER_DESCRIPTION,
        };
        const accountId = String(req.query.account || "").trim();
        if (accountId) {
            const account = await loadManagedUser(principal, accountId, { projection: "_id" });
            filter.description = new RegExp(`ID:\\s*${String(account._id)}\\b`);
        }

        const rows = await Ledger.find(filter).sort({ createdAt: -1, _id: -1 }).limit(limit).lean();

        const counterpartIds = [...new Set(rows.map((row) => (String(row.description || "").match(ID_IN_TEXT) || [])[1]).filter(Boolean))];
        const [people, journals] = await Promise.all([
            counterpartIds.length
                ? User.find({ _id: { $in: counterpartIds }, tenantId: principal.tenantId }).select("fullName username role").lean()
                : [],
            rows.length
                ? WalletTransfer.find({ tenantId: principal.tenantId, transactionId: { $in: rows.map((row) => row.transactionId) } })
                    .select("transactionId kind accountId remarks performedBy performedByName performedByRole")
                    .lean()
                : [],
        ]);
        const personById = new Map(people.map((p) => [String(p._id), p]));
        const journalByTxn = new Map(journals.map((j) => [j.transactionId, j]));

        const data = rows.map((row) => {
            const description = String(row.description || "");
            const counterpartId = (description.match(ID_IN_TEXT) || [])[1] || "";
            const person = counterpartId ? personById.get(counterpartId) : null;
            const journal = journalByTxn.get(row.transactionId);
            const mine = Boolean(journal) && idOf(journal.accountId) === principal.id;
            // Direction as seen by this account: what it did, or what was done to it.
            let kind;
            if (journal) kind = mine ? journal.kind : journal.kind === "send" ? "received" : "deducted";
            else if (row.type === "credit" && !counterpartId) kind = "topup";
            else if (row.type === "debit") kind = /^deducted by/i.test(description) ? "deducted" : "send";
            else kind = (ROLE_LEVEL[person?.role] || 9) < (ROLE_LEVEL[principal.role] || 9) ? "received" : "reclaim";
            const rawRemarks = decodeStored(journal ? journal.remarks : row.remarks);
            const byStaff = mine && journal.performedBy && journal.performedByRole === "staff" ? journal.performedByName : "";
            return {
                id: String(row._id),
                transactionId: row.transactionId,
                kind,
                type: row.type,
                amount: money(row.amount),
                balanceAfter: row.balanceAfterTransaction === undefined || row.balanceAfterTransaction === null
                    ? null
                    : money(row.balanceAfterTransaction),
                counterpart: counterpartId
                    ? { id: counterpartId, name: person ? displayName(person) : "Removed account", role: person?.role || "" }
                    : null,
                remarks: DEFAULT_REMARKS.test(rawRemarks.trim()) ? "" : rawRemarks,
                performedBy: byStaff,
                createdAt: row.createdAt,
            };
        });

        return res.status(200).json({ success: true, data });
    } catch (error) {
        return sendApiError(res, error, "Could not load recent transfers.");
    }
});
