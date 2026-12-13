import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/apiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
// import { SuperFranchisee } from "../models/superFranchisee.model.js";
// import { Franchiseedb } from "../models/franchisee.model.js";
import { User } from "../models/user.model.js"
import { Ledger } from "../models/ledger.model.js"
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { Tenant } from "../models/tenant.model.js";
import { storeLocalFile } from "../utils/localStorage.js";
import {
    clearNetworkStatusCache,
    loadManagedUser,
    resolvePrincipal,
    sendApiError,
} from "../utils/franchiseHierarchy.js";

// fetch data for retrive or update and adit

const superFranchiseeUpdate = asyncHandler(async (req, res) => {
    try {
        let _id = req.query._id || req.body?._id || req.user?._id;
        if (!_id) {
            throw new ApiError(400, "User ID is required");
        }
        _id = _id.toString().trim();

        if (!mongoose.Types.ObjectId.isValid(_id)) {
            throw new ApiError(400, "Invalid ObjectId format");
        }

        const sFranchisee = await User.findById(_id)
            .populate("tenantId")
            .select("-password -refreshToken");

        if (!sFranchisee) {
            throw new ApiError(404, "User not found");
        }
        return res.status(200).json(
            new ApiResponse(200, sFranchisee, "User fetched successfully")
        );
    } catch (error) {
        throw new ApiError(error.statusCode || 500, error.message || "Something went wrong user not found");
    }
});

// Update a profile: your own (Update Profile) or one of your franchise
// network (Edit Franchise).
// - lab branding / logo belong to the whole lab: only the lab side may change them;
// - status (active / inactive) and password resets: only on accounts of your network;
// - "Can Manage Overdraft" is a lab permission: only the lab side may grant it.
const sfUpdate = asyncHandler(async (req, res) => {
    try {
        const principal = resolvePrincipal(req.user);
        const requestedId = String(req.query._id || req.body?._id || "").trim();
        const isOwnRow = !requestedId || requestedId === String(req.user._id);
        const _id = isOwnRow ? String(req.user._id) : requestedId;

        if (!mongoose.Types.ObjectId.isValid(_id)) {
            throw new ApiError(400, "Invalid user id.");
        }
        // Your own row, or an account of your network (throws otherwise).
        const managesTarget = !isOwnRow && _id !== principal.id;
        if (!isOwnRow) {
            await loadManagedUser(principal, _id, { allowSelf: true, projection: "_id" });
        }

        const superFranchisee = await User.findOne({ _id, tenantId: principal.tenantId });
        if (!superFranchisee) {
            throw new ApiError(404, "User not found");
        }

        const {
            fullName,
            email,
            username,
            password,
            state,
            city,
            district,
            postOffice,
            pinCode,
            address,
            phoneNo,
            isActive,
            clinicName
        } = req.body;

        // Check if email already exists (only if changed and valid)
        if (email && typeof email === "string" && email.trim() !== "") {
            const normalizedEmail = email.toLowerCase().trim();
            const currentEmail = (superFranchisee.email || "").toLowerCase().trim();
            if (normalizedEmail !== currentEmail) {
                if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalizedEmail)) {
                    throw new ApiError(400, "Please enter a valid email.");
                }
                const existingEmail = await User.findOne({ email: normalizedEmail }).select("_id").lean();
                if (existingEmail && existingEmail._id.toString() !== _id) {
                    throw new ApiError(400, "Email already registered. Please use a different email.");
                }
            }
        }

        // Check if username already exists (only if changed and valid)
        if (username && typeof username === "string" && username.trim() !== "") {
            const normalizedUsername = username.toLowerCase().trim();
            const currentUsername = (superFranchisee.username || "").toLowerCase().trim();
            if (normalizedUsername !== currentUsername) {
                // The login username carries the network path (lab/sf/f/...):
                // only the lab may rename an account.
                if (!principal.isLabSide) {
                    throw new ApiError(403, "Only the lab can change a login username.");
                }
                if (!/^[a-z0-9._@/-]{3,80}$/.test(normalizedUsername)) {
                    throw new ApiError(400, "Username can use letters, numbers and . _ - @ / only.");
                }
                const existingUsername = await User.findOne({ username: normalizedUsername }).select("_id").lean();
                if (existingUsername && existingUsername._id.toString() !== _id) {
                    throw new ApiError(400, "Username already taken. Please use a different username.");
                }
            }
        }

        // Check if phone already exists (only if changed and valid)
        if (phoneNo !== undefined && phoneNo !== null && phoneNo.toString().trim() !== "") {
            const normalizedPhone = phoneNo.toString().replace(/\D/g, "");
            const currentPhone = (superFranchisee.phoneNo || "").toString().trim();
            if (normalizedPhone !== currentPhone) {
                if (normalizedPhone.length < 10 || normalizedPhone.length > 13) {
                    throw new ApiError(400, "Phone number must have 10 digits.");
                }
                const existingPhone = await User.findOne({ phoneNo: Number(normalizedPhone) }).select("_id").lean();
                if (existingPhone && existingPhone._id.toString() !== _id) {
                    throw new ApiError(400, "Phone number already registered. Please use a different phone number.");
                }
            }
        }

        // Prepare object to update
        const updateData = {};
        const text = (value) => (typeof value === "string" ? value.trim() : value);
        if (fullName !== undefined && String(fullName).trim() !== "") updateData.fullName = text(fullName);
        if (email !== undefined && String(email).trim() !== "") updateData.email = String(email).toLowerCase().trim();
        if (username !== undefined && String(username).trim() !== "") updateData.username = String(username).toLowerCase().trim();
        if (state !== undefined) updateData.state = text(state);
        if (city !== undefined) updateData.city = text(city);
        if (district !== undefined) updateData.district = text(district);
        if (postOffice !== undefined) updateData.postOffice = text(postOffice);
        if (pinCode !== undefined) updateData.pinCode = text(pinCode);
        if (address !== undefined) updateData.address = text(address);
        if (phoneNo !== undefined) {
            const digits = String(phoneNo ?? "").replace(/\D/g, "");
            updateData.phoneNo = digits ? Number(digits) : null;
        }
        if (clinicName !== undefined) updateData.clinicName = text(clinicName);

        const activeFlag = isActive === true || isActive === "true"
            ? true
            : isActive === false || isActive === "false" ? false : undefined;
        if (activeFlag !== undefined && activeFlag !== superFranchisee.isActive) {
            if (!managesTarget) {
                throw new ApiError(403, "You cannot change the status of your own account.");
            }
            updateData.isActive = activeFlag;
        }

        if (req.body.canManageOverdraft !== undefined && managesTarget && principal.isLabSide) {
            updateData.canManageOverdraft = req.body.canManageOverdraft === true || req.body.canManageOverdraft === "true";
        }

        if (password && typeof password === "string" && password.trim() !== "") {
            if (!managesTarget) {
                throw new ApiError(400, "Use Change Password to change your own password.");
            }
            if (password.trim().length < 6) {
                throw new ApiError(400, "Password must be at least 6 characters.");
            }
            updateData.password = await bcrypt.hash(password.trim(), 10);
        }

        // Lab branding / logo are the lab's (tenant's), not a franchise's.
        const mayEditLabBranding = principal.isLabSide;
        let tenant = null;
        if (mayEditLabBranding) {
            tenant = await Tenant.findById(principal.tenantId);
        }

        // Handle branding configuration
        let brandingData = null;
        if (mayEditLabBranding && req.body.branding) {
            if (typeof req.body.branding === "string") {
                try {
                    brandingData = JSON.parse(req.body.branding);
                } catch (err) {
                    brandingData = {};
                }
            } else if (typeof req.body.branding === "object") {
                brandingData = req.body.branding;
            }
        }

        // Direct branding fields if sent individually
        const directBrandingFields = ["brandType", "labHeading", "labSlogan", "bgColor", "textColor", "sloganColor", "fontSize", "sloganSize", "fontFamily", "textAlign", "borderWidth", "borderColor"];
        let hasDirectBranding = false;
        const directBranding = {};
        for (const key of directBrandingFields) {
            if (mayEditLabBranding && req.body[key] !== undefined) {
                hasDirectBranding = true;
                if (key === "fontSize" || key === "sloganSize" || key === "borderWidth") {
                    directBranding[key] = Number(req.body[key]) || 0;
                } else {
                    directBranding[key] = req.body[key];
                }
            }
        }
        if (hasDirectBranding) {
            brandingData = { ...(brandingData || {}), ...directBranding };
        }

        const tenantUpdates = {};
        if (tenant) {
            if (tenant.status === "true" || tenant.status === true) {
                tenantUpdates.status = "active";
            }
            if (brandingData) {
                updateData.branding = brandingData;
                const currentBranding = tenant.branding?.toObject ? tenant.branding.toObject() : (tenant.branding || {});
                tenantUpdates.branding = { ...currentBranding, ...brandingData };
            }
        }

        // Persist profile and branding assets to the local uploads folder
        if (req.files) {
            if (req.files.logo && req.files.logo.length > 0) {
                if (!tenant) {
                    throw new ApiError(403, "Only the lab admin can change the lab logo.");
                }
                const logoResult = await storeLocalFile(req.files.logo[0].path, {
                    category: "logos",
                    fileName: req.files.logo[0].originalname,
                });
                if (logoResult?.secure_url) {
                    tenantUpdates.logo = logoResult.secure_url;
                    tenantUpdates.logopublicid = logoResult.public_id;
                    if (!tenantUpdates.branding) {
                        tenantUpdates.branding = tenant.branding?.toObject ? tenant.branding.toObject() : (tenant.branding || {});
                    }
                    tenantUpdates.branding.brandType = "image";
                }
            }

            if (req.files.profileImage && req.files.profileImage.length > 0) {
                const profileImageResult = await storeLocalFile(req.files.profileImage[0].path, {
                    category: "profiles",
                    fileName: req.files.profileImage[0].originalname,
                });
                if (profileImageResult?.secure_url) {
                    updateData.profileimage = profileImageResult.secure_url;
                    updateData.profileimagepublicid = profileImageResult.public_id;
                }
            }

            if (req.files.nablLogo && req.files.nablLogo.length > 0) {
                const nablLogoResult = await storeLocalFile(req.files.nablLogo[0].path, {
                    category: "logos",
                    fileName: req.files.nablLogo[0].originalname,
                });
                if (nablLogoResult?.secure_url) {
                    updateData.nabllogo = nablLogoResult.secure_url;
                    updateData.nabllogopublicid = nablLogoResult.public_id;
                }
            }
        }

        // Explicit removal flags
        if (req.body.removeLogo === "true" || req.body.removeLogo === true) {
            if (!tenant) {
                throw new ApiError(403, "Only the lab admin can change the lab logo.");
            }
            tenantUpdates.logo = "";
            tenantUpdates.logopublicid = "";
            if (!tenantUpdates.branding) {
                tenantUpdates.branding = tenant.branding?.toObject ? tenant.branding.toObject() : (tenant.branding || {});
            }
            if (tenantUpdates.branding?.brandType === "image") {
                tenantUpdates.branding.brandType = tenantUpdates.branding.labHeading ? "text" : "none";
            }
        }
        if (req.body.removeProfileImage === "true" || req.body.removeProfileImage === true) {
            updateData.profileimage = "";
            updateData.profileimagepublicid = "";
        }
        if (req.body.removeNablLogo === "true" || req.body.removeNablLogo === true) {
            updateData.nabllogo = "";
            updateData.nabllogopublicid = "";
        }

        if (tenant && Object.keys(tenantUpdates).length > 0) {
            await Tenant.findByIdAndUpdate(tenant._id, { $set: tenantUpdates });
        }

        // Update the account (updateOne: no full-document validation of old rows)
        await User.updateOne({ _id, tenantId: principal.tenantId }, { $set: updateData });

        if (updateData.isActive !== undefined) {
            // Deactivating an account blocks its whole network at once (login and
            // live sessions check every account above them); reactivating it
            // lets the network back in, except accounts deactivated on their own.
            clearNetworkStatusCache();
        }

        // Return response with the lab's public details
        const finalUser = await User.findById(_id)
            .select("-password -refreshToken -refreshTokenHashes -active_sessions -activities -withdrawalRequests -createdUsers -bookingLedger")
            .populate("tenantId", "name code logo branding modelType status isActive")
            .lean();

        return res.status(200).json(
            new ApiResponse(200, finalUser, "Profile updated successfully")
        );
    } catch (error) {
        return sendApiError(res, error, "Something went wrong; profile not updated.");
    }
});

// Change your own password (old password required).
const updatePassword = asyncHandler(async (req, res) => {
    try {
        const { password, newPassword } = req.body;
        if (!password || !newPassword) {
            throw new ApiError(400, "Old and new password are required.");
        }
        if (String(newPassword).trim().length < 6) {
            throw new ApiError(400, "New password must be at least 6 characters.");
        }
        const account = await User.findById(req.user._id).select("password");
        if (!account) {
            throw new ApiError(404, "User not found");
        }
        const isValidPassword = await bcrypt.compare(String(password), account.password);
        if (!isValidPassword) {
            throw new ApiError(401, "Old password is incorrect.");
        }
        const hashedPassword = await bcrypt.hash(String(newPassword).trim(), 10);
        await User.updateOne({ _id: account._id }, { $set: { password: hashedPassword } });
        return res.status(200).json({ success: true, statusCode: 200, message: "Password updated successfully" });
    } catch (error) {
        // a wrong old password must not look like an expired session to the portal
        if (Number(error?.statusCode) === 401) {
            return res.status(400).json({ success: false, message: error.message });
        }
        return sendApiError(res, error, "Could not change the password.");
    }
});


// Function to send money from SuperFranchisee to Franchisee

function generateTransactionNumber() {
    const prefix = "#CR";
    const timestamp = Date.now().toString(); // Current timestamp as a unique number
    return prefix + timestamp;
}
// Send money from SuperFranchisee to Franchisee

// Send money from Admin to Franchisee
const sendMoneyToFranchisee = asyncHandler(async (req, res) => {
    const { userId, franchiseeId, credits } = req.body;
    const amount = credits;
    const admin = await User.findById(userId);
    const franchisee = await User.findById(franchiseeId);


    if (!admin || !franchisee) {
        return res.status(404).json({ message: 'Admin or Franchisee not found' });
    }

    if (admin.wallet < amount) {
        return res.status(400).json({ message: 'Insufficient admin balance' });
    }

    admin.wallet -= amount;
    franchisee.wallet += amount;

    await admin.save();
    await franchisee.save();

    const transactionNumber = generateTransactionNumber();

    // Create ledger entry for Admin
    await Ledger.create({
        userId: admin._id,
        amount: amount,
        type: 'debit',
        description: `Transferred to Franchisee ID: ${franchisee._id}`,
        balanceAfterTransaction: admin.wallet,
        transactionId: transactionNumber,
        remarks: `Online Payment`,
        username: `${admin.username}/${franchisee.username}`
    });

    // Create ledger entry for Super Franchisee
    await Ledger.create({
        userId: franchisee._id,
        amount: amount,
        type: 'credit',
        description: `Received from Admin ID: ${admin._id}`,
        balanceAfterTransaction: franchisee.wallet,
        transactionId: transactionNumber,
        remarks: `Online Payment`,
        username: `${franchisee.username}/${admin.username}`
    });

    return res.status(200).json({ success: true, wallet: franchisee.wallet });
});

const franchisee = asyncHandler(async (req, res) => {

    const userId = req.query.userId;

    try {
        const franchisees = await User.find({ createdBy: userId })
            .select("-password -refreshToken") // Exclude sensitive info
        if (franchisees.length === 0) {
            return res.status(404).json({ success: false, message: 'No franchisees found' });
        }

        res.status(200).json({ success: true, franchisees });
    } catch (error) {
        console.error('Error fetching franchisees:', error);
        res.status(500).json({ success: false, message: 'Internal server error' });
    }
});

export { updatePassword, franchisee, sendMoneyToFranchisee, superFranchiseeUpdate, sfUpdate }
