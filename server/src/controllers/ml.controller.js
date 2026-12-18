const mlService = require("../services/ml.service");
const { categorizeTransaction } = require("../services/categorization.service");
const { success, fail } = require("../utils/response");

/**
 * POST /api/ml/predict-category
 *
 * Predicts transaction category. Checks user-learned merchant preferences first,
 * falling back to the FastAPI ML service and heuristic engine.
 */
async function predictCategory(req, res) {
  const { description, amount } = req.body;

  if (!description || typeof description !== "string" || !description.trim()) {
    return fail(res, "description is required", 422);
  }

  const numericAmount = Number(amount);
  if (isNaN(numericAmount) || numericAmount <= 0) {
    return fail(res, "amount must be a positive number", 422);
  }

  let result = null;
  try {
    if (req.userId) {
      result = await categorizeTransaction(
        req.userId,
        description.trim(),
        numericAmount
      );
    }
  } catch (err) {
    console.warn("Categorization service preference check failed:", err.message);
  }

  if (!result) {
    result = await mlService.predictCategory(
      description.trim(),
      numericAmount
    );
  }

  if (!result) {
    // ML service is down — return a safe fallback so the frontend can still
    // submit the transaction with "Other" as the category.
    return success(res, {
      category: "Other",
      confidence: 0,
      fallback: true,
    }, "ML service unavailable — using fallback");
  }

  return success(res, result, "Category predicted");
}

module.exports = { predictCategory };
