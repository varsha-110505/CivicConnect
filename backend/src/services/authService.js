const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const pool = require("../config/db");


// --------------------------------------------------
// GET USER BY ID
// --------------------------------------------------

async function getUserById(userId) {
    const result = await pool.query(
        `
        SELECT
            id,
            name,
            email,
            role_id,
            department_id
        FROM users
        WHERE id = $1
        `,
        [userId]
    );

    return result.rows[0] || null;
}


// --------------------------------------------------
// REGISTER USER
// --------------------------------------------------

async function registerUser(
    data,
    emailArg,
    passwordArg
) {
    // Supports both:
    // registerUser({ name, email, password })
    // registerUser(name, email, password)

    let name;
    let email;
    let password;

    if (
        typeof data === "object" &&
        data !== null
    ) {
        name = data.name;
        email = data.email;
        password = data.password;
    } else {
        name = data;
        email = emailArg;
        password = passwordArg;
    }

    if (
        !name ||
        !email ||
        !password
    ) {
        throw new Error(
            "NAME_EMAIL_PASSWORD_REQUIRED"
        );
    }

    const normalizedEmail =
        email.trim().toLowerCase();

    // Check existing user
    const existingUser =
        await pool.query(
            `
            SELECT id
            FROM users
            WHERE email = $1
            `,
            [normalizedEmail]
        );

    if (existingUser.rows.length > 0) {
        throw new Error(
            "EMAIL_ALREADY_REGISTERED"
        );
    }

    const passwordHash =
        await bcrypt.hash(password, 10);

    // New registrations are citizens
    const result = await pool.query(
        `
        INSERT INTO users (
            name,
            email,
            password_hash,
            role_id,
            department_id
        )
        VALUES ($1, $2, $3, 1, NULL)
        RETURNING
            id,
            name,
            email,
            role_id,
            department_id
        `,
        [
            name.trim(),
            normalizedEmail,
            passwordHash
        ]
    );

    return result.rows[0];
}


// --------------------------------------------------
// LOGIN
// --------------------------------------------------

async function loginUser(
    data,
    passwordArg
) {
    // Supports:
    // loginUser({ email, password })
    // loginUser(email, password)

    let email;
    let password;

    if (
        typeof data === "object" &&
        data !== null
    ) {
        email = data.email;
        password = data.password;
    } else {
        email = data;
        password = passwordArg;
    }

    if (!email || !password) {
        throw new Error(
            "EMAIL_PASSWORD_REQUIRED"
        );
    }

    const normalizedEmail =
        email.trim().toLowerCase();

    const result = await pool.query(
        `
        SELECT
            id,
            name,
            email,
            password_hash,
            role_id,
            department_id
        FROM users
        WHERE email = $1
        `,
        [normalizedEmail]
    );

    if (result.rows.length === 0) {
        throw new Error(
            "INVALID_CREDENTIALS"
        );
    }

    const user = result.rows[0];

    const passwordMatches =
        await bcrypt.compare(
            password,
            user.password_hash
        );

    if (!passwordMatches) {
        throw new Error(
            "INVALID_CREDENTIALS"
        );
    }

    const token =
        jwt.sign(
            {
                id: user.id
            },
            process.env.JWT_SECRET,
            {
                expiresIn:
                    process.env.JWT_EXPIRES_IN ||
                    "1d"
            }
        );

    // Never return password hash
    delete user.password_hash;

    return {
        token,
        user
    };
}


// --------------------------------------------------
// ALIASES
// --------------------------------------------------

// These aliases make the service compatible
// with slightly different controller naming.

const register = registerUser;
const login = loginUser;
const authenticateUser = loginUser;
const getCurrentUser = getUserById;


// --------------------------------------------------
// EXPORTS
// --------------------------------------------------

module.exports = {
    registerUser,
    loginUser,
    getUserById,

    register,
    login,
    authenticateUser,
    getCurrentUser
};