const MerchantPreference = require("../models/MerchantPreference");
const User = require("../models/User");
const { normalizeMerchant } = require("../utils/fingerprint");
const { normalizeCategory } = require("../utils/constants");

async function isAiLearningEnabled(userId) {
  if (!userId) return false;
  const user = await User.findById(userId).select("preferences.aiLearning").lean();
  return user?.preferences?.aiLearning !== false;
}

async function recordCorrection(userId, { merchant, fromCategory, toCategory }) {
  if (!(await isAiLearningEnabled(userId))) return null;

  const name = normalizeMerchant(merchant);
  if (!name) return null;

  const normalizedTo = normalizeCategory(toCategory);
  const normalizedFrom = normalizeCategory(fromCategory);
  const existing = await MerchantPreference.findOne({ user: userId, merchant: name });

  if (existing && existing.learnedCategory === normalizedTo) {
    const nextPredicted =
      existing.predictedCategory && existing.predictedCategory !== normalizedTo
        ? existing.predictedCategory
        : normalizedFrom;

    existing.predictedCategory = nextPredicted;
    existing.status = "learned";
    existing.lastSeen = new Date();
    existing.transactionCount = (existing.transactionCount || 0) + 1;
    existing.confidence = Math.min(99, Math.max(90, (existing.confidence || 90) + 2));
    await existing.save();
    return existing;
  }

  return MerchantPreference.findOneAndUpdate(
    { user: userId, merchant: name },
    {
      $set: {
        predictedCategory: normalizedFrom,
        learnedCategory: normalizedTo,
        status: "learned",
        lastSeen: new Date(),
        confidence: 90,
      },
      $inc: { transactionCount: 1 },
    },
    { upsert: true, new: true }
  );
}

async function recordPredictionUsage(userId, merchant) {
  if (!(await isAiLearningEnabled(userId))) return null;

  const name = normalizeMerchant(merchant);
  if (!name) return null;

  const pref = await MerchantPreference.findOne({
    user: userId,
    merchant: name,
    status: { $in: ["learned", "predicting"] },
  });
  if (!pref) return null;

  pref.transactionCount = (pref.transactionCount || 0) + 1;
  pref.lastSeen = new Date();
  pref.confidence = Math.min(99, Math.max(90, (pref.confidence || 90) + 1));
  await pref.save();
  return pref;
}

async function recordConfirmation(userId, { merchant, category }) {
  if (!(await isAiLearningEnabled(userId))) return null;

  const name = normalizeMerchant(merchant);
  if (!name) return null;

  const normalizedCategory = normalizeCategory(category);
  const existing = await MerchantPreference.findOne({ user: userId, merchant: name });

  if (existing) {
    if (existing.learnedCategory === normalizedCategory) {
      existing.status = existing.status === "pending" ? "predicting" : existing.status;
      existing.confidence = Math.min(99, Math.max(90, (existing.confidence || 90) + 2));
    } else {
      existing.predictedCategory = existing.learnedCategory || normalizedCategory;
      existing.learnedCategory = normalizedCategory;
      existing.status = "learned";
      existing.confidence = 90;
    }
    existing.transactionCount = (existing.transactionCount || 0) + 1;
    existing.lastSeen = new Date();
    await existing.save();
    return existing;
  }

  return MerchantPreference.create({
    user: userId,
    merchant: name,
    predictedCategory: normalizedCategory,
    learnedCategory: normalizedCategory,
    confidence: 92,
    transactionCount: 1,
    status: "predicting",
    lastSeen: new Date(),
  });
}

async function recordLowConfidencePending(userId, { merchant, predictedCategory, confidence }) {
  if (!(await isAiLearningEnabled(userId))) return null;

  const name = normalizeMerchant(merchant);
  if (!name) return null;

  const existing = await MerchantPreference.findOne({ user: userId, merchant: name });
  if (existing) return existing;

  const normalizedPred = normalizeCategory(predictedCategory);
  const pct = Math.min(89, Math.max(40, Math.round((Number(confidence) || 0.6) * 100)));

  return MerchantPreference.create({
    user: userId,
    merchant: name,
    predictedCategory: normalizedPred,
    learnedCategory: normalizedPred,
    confidence: pct,
    transactionCount: 1,
    status: "pending",
    lastSeen: new Date(),
  });
}

async function correctLearningRule(userId, ruleId, toCategory) {
  const normalizedTo = normalizeCategory(toCategory);
  const pref = await MerchantPreference.findOne({ _id: ruleId, user: userId });
  if (!pref) return null;

  if (pref.learnedCategory !== normalizedTo) {
    pref.predictedCategory = pref.predictedCategory || pref.learnedCategory || "Other";
    pref.learnedCategory = normalizedTo;
    pref.confidence = 90;
  } else {
    pref.confidence = Math.min(99, Math.max(90, (pref.confidence || 90) + 2));
  }
  pref.status = "learned";
  pref.lastSeen = new Date();
  await pref.save();
  return pref;
}

async function listLearning(userId) {
  return MerchantPreference.find({ user: userId }).sort({ lastSeen: -1 });
}

module.exports = {
  recordCorrection,
  recordPredictionUsage,
  recordConfirmation,
  recordLowConfidencePending,
  correctLearningRule,
  listLearning,
};
