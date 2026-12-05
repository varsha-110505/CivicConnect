
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const pool = require("../config/db");

// =====================================================
// ACTIVATE OFFICER ACCOUNT
// POST /api/officer-onboarding/activate
// =====================================================

async function activateOfficer(req, res) {
    const {
        officerCode,
        activationCode,
        password
    } = req.body || {};

    const normalizedOfficerCode =
        typeof officerCode === "string"
            ? officerCode.trim().toUpperCase()
            : "";

    const normalizedActivationCode =
        typeof activationCode === "string"
            ? activationCode.trim()
            : "";

    if (
        !normalizedOfficerCode ||
        !normalizedActivationCode ||
        typeof password !== "string" ||
        !password
    ) {
        return res.status(400).json({
            success: false,
            message:
                "Officer ID, activation code and password are required."
        });
    }

    if (password.length < 8) {
        return res.status(400).json({
            success: false,
            message:
                "Password must contain at least 8 characters."
        });
    }

    const providedCodeHash = crypto
        .createHash("sha256")
        .update(normalizedActivationCode)
        .digest("hex");

    let client;
    let transactionStarted = false;

    try {
        client = await pool.connect();

        await client.query("BEGIN");
        transactionStarted = true;

        // Lock the profile and application to prevent
        // simultaneous activation attempts.
        const result = await client.query(
            `
            SELECT
                op.id AS officer_profile_id,
                op.officer_code,
                op.department_id,
                op.status AS profile_status,

                oa.id AS application_id,
                oa.full_name,
                oa.email,
                oa.status AS application_status,
                oa.activation_code_hash,
                oa.activation_expires_at,
                oa.activation_used_at

            FROM officer_profiles op

            INNER JOIN officer_applications oa
                ON oa.id = op.application_id

            WHERE UPPER(op.officer_code) = $1

            FOR UPDATE OF op, oa
            `,
            [normalizedOfficerCode]
        );

        if (result.rows.length === 0) {
            throw new Error("INVALID_ACTIVATION");
        }

        const officer = result.rows[0];

        // Verify approval, activation state and expiry.
        if (
            officer.profile_status !== "PENDING_ACTIVATION" ||
            officer.application_status !== "APPROVED" ||
            officer.activation_used_at ||
            !officer.activation_code_hash ||
            !officer.activation_expires_at ||
            new Date(officer.activation_expires_at).getTime()
                <= Date.now()
        ) {
            throw new Error("INVALID_ACTIVATION");
        }

        // Compare code hashes safely.
        const storedHashBuffer = Buffer.from(
            officer.activation_code_hash,
            "hex"
        );

        const providedHashBuffer = Buffer.from(
            providedCodeHash,
            "hex"
        );

        if (
            storedHashBuffer.length !== providedHashBuffer.length ||
            !crypto.timingSafeEqual(
                storedHashBuffer,
                providedHashBuffer
            )
        ) {
            throw new Error("INVALID_ACTIVATION");
        }

        const normalizedEmail =
            officer.email.trim().toLowerCase();

        // Prevent duplicate user accounts.
        const existingUser = await client.query(
            `
            SELECT id
            FROM users
            WHERE email = $1
            `,
            [normalizedEmail]
        );

        if (existingUser.rows.length > 0) {
            throw new Error("EMAIL_ALREADY_REGISTERED");
        }

        // Hash the officer's chosen password.
        const passwordHash = await bcrypt.hash(
            password,
            10
        );

        // Create the user with officer role.
        // Never accept the role from the request body.
        const userResult = await client.query(
            `
            INSERT INTO users (
                name,
                email,
                password_hash,
                role_id,
                department_id
            )
            VALUES ($1, $2, $3, 2, $4)

            RETURNING
                id,
                name,
                email,
                role_id,
                department_id
            `,
            [
                officer.full_name.trim(),
                normalizedEmail,
                passwordHash,
                officer.department_id
            ]
        );

        const user = userResult.rows[0];

        // Activate the officer profile.
        // Also populate the activated_at timestamp.
        const profileUpdate = await client.query(
            `
            UPDATE officer_profiles
            SET
                user_id = $1,
                status = 'ACTIVE',
                activated_at = CURRENT_TIMESTAMP,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $2
              AND status = 'PENDING_ACTIVATION'
            RETURNING id
            `,
            [
                user.id,
                officer.officer_profile_id
            ]
        );

        if (profileUpdate.rowCount !== 1) {
            throw new Error("INVALID_ACTIVATION");
        }

        // Mark application activated and permanently
        // invalidate its one-time activation code.
        const applicationUpdate = await client.query(
            `
            UPDATE officer_applications
            SET
                status = 'ACTIVATED',
                activation_used_at = CURRENT_TIMESTAMP,
                activation_code_hash = NULL,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
              AND status = 'APPROVED'
              AND activation_used_at IS NULL
            RETURNING id
            `,
            [officer.application_id]
        );

        if (applicationUpdate.rowCount !== 1) {
            throw new Error("INVALID_ACTIVATION");
        }

        await client.query("COMMIT");
        transactionStarted = false;

        return res.status(201).json({
            success: true,
            message:
                "Officer account activated successfully. You can now log in.",

            officer: {
                officerCode: officer.officer_code,
                name: user.name,
                email: user.email
            },

            user
        });

    } catch (error) {
        if (client && transactionStarted) {
            try {
                await client.query("ROLLBACK");
            } catch (rollbackError) {
                console.error(
                    "Officer activation rollback error:",
                    rollbackError
                );
            }

            transactionStarted = false;
        }

        if (error.message === "INVALID_ACTIVATION") {
            return res.status(400).json({
                success: false,
                message:
                    "The Officer ID or activation code is invalid, expired, or already used."
            });
        }

        if (error.message === "EMAIL_ALREADY_REGISTERED") {
            return res.status(409).json({
                success: false,
                message:
                    "An account with this email already exists. Please contact the administrator."
            });
        }

        console.error(
            "Officer activation error:",
            error
        );

        return res.status(500).json({
            success: false,
            message:
                "Officer account activation failed."
        });

    } finally {
        if (client) {
            client.release();
        }
    }
}

module.exports = {
    activateOfficer
};
