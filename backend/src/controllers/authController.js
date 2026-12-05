const authService = require("../services/authService");

async function register(req, res) {
  try {
    const { name, email, password } = req.body;

    const user = await authService.registerUser({
      name,
      email,
      password,
    });

    return res.status(201).json({
      message: "User registered successfully",
      user,
    });
  } catch (error) {
    console.error("Registration error:", error);

    if (error.message === "EMAIL_ALREADY_REGISTERED") {
      return res.status(409).json({
        message: "Email is already registered.",
      });
    }

    if (error.message === "NAME_EMAIL_PASSWORD_REQUIRED") {
      return res.status(400).json({
        message: "Name, email and password are required.",
      });
    }

    return res.status(500).json({
      message: "Registration failed.",
    });
  }
}

async function login(req, res) {
  try {
    const { email, password } = req.body;

    const result = await authService.loginUser({
      email,
      password,
    });

    return res.status(200).json({
      message: "Login successful",
      token: result.token,
      user: result.user,
    });
  } catch (error) {
    console.error("Login error:", error);

    if (error.message === "EMAIL_PASSWORD_REQUIRED") {
      return res.status(400).json({
        message: "Email and password are required.",
      });
    }

    if (error.message === "INVALID_CREDENTIALS") {
      return res.status(401).json({
        message: "Invalid email or password.",
      });
    }

    return res.status(500).json({
      message: "Login failed.",
    });
  }
}

async function getMe(req, res) {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({
        message: "Unauthorized.",
      });
    }

    const user = await authService.getUserById(userId);

    if (!user) {
      return res.status(404).json({
        message: "User not found.",
      });
    }

    return res.status(200).json({
      user,
    });
  } catch (error) {
    console.error("Get current user error:", error);

    return res.status(500).json({
      message: "Failed to retrieve user.",
    });
  }
}

module.exports = {
  register,
  login,
  getMe,

  // Compatibility aliases in case existing routes use these names.
  registerUser: register,
  loginUser: login,
  getCurrentUser: getMe,
  me: getMe,
};