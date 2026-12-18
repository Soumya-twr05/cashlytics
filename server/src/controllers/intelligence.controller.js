const { computeHealth, detectAnomalies, getForecast, monthlyTrend, categoryTotals, startOfMonth, endOfMonth, rangeFromPreset } = require("../services/intelligence.service");
const { listLearning, correctLearningRule } = require("../services/learning.service");
const { success, fail } = require("../utils/response");

async function dashboard(req, res, next) {
  try {
    const health = await computeHealth(req.userId);
    const { start, end } = rangeFromPreset(req.query.range || "30D");
    const categories = await categoryTotals(req.userId, start, end);
    return success(res, { health, categories, range: req.query.range || "30D" });
  } catch (err) {
    return next(err);
  }
}

async function anomalies(req, res, next) {
  try {
    const items = await detectAnomalies(req.userId);
    return success(res, { items });
  } catch (err) {
    return next(err);
  }
}

async function trends(req, res, next) {
  try {
    const items = await monthlyTrend(req.userId, Number(req.query.months) || 6);
    return success(res, { items, trends: items });
  } catch (err) {
    return next(err);
  }
}

async function learning(req, res, next) {
  try {
    const items = await listLearning(req.userId);
    return success(res, { items });
  } catch (err) {
    return next(err);
  }
}

async function updateLearning(req, res, next) {
  try {
    const item = await correctLearningRule(req.userId, req.params.id, req.body.category);
    if (!item) return fail(res, "Learning rule not found", 404);
    return success(res, { item }, "Preference updated");
  } catch (err) {
    return next(err);
  }
}

async function snapshot(req, res, next) {
  try {
    const categories = await categoryTotals(req.userId, startOfMonth(), endOfMonth());
    const health = await computeHealth(req.userId);
    return success(res, { health, categories });
  } catch (err) {
    return next(err);
  }
}

async function forecast(req, res, next) {
  try {
    const data = await getForecast(req.userId);
    return success(res, data);
  } catch (err) {
    return next(err);
  }
}

module.exports = { dashboard, anomalies, trends, learning, updateLearning, snapshot, forecast };
