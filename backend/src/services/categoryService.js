const pool = require("../config/db");

async function getAllCategories() {
  const result = await pool.query(`
    SELECT id, name, description
    FROM issue_categories
    ORDER BY id ASC
  `);

  return result.rows;
}

// Compatibility alias for existing code using the old function name.
const getCategories = getAllCategories;

module.exports = {
  getAllCategories,
  getCategories,
};