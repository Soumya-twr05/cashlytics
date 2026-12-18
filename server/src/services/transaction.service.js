const Transaction = require("../models/Transaction");
const MerchantPreference = require("../models/MerchantPreference");
const { findDuplicate } = require("./duplicate.service");
const { categorizeTransaction } = require("./categorization.service");
const { recordPredictionUsage, recordLowConfidencePending } = require("./learning.service");
const { normalizeMerchant } = require("../utils/fingerprint");
const { normalizeCategory } = require("../utils/constants");

function initialsFor(merchant) {
  const parts = String(merchant).trim().split(/\s+/);
  return parts.slice(0, 2).map((p) => p[0]).join("").toUpperCase();
}

function parsePagination(query = {}) {
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  let page = Math.max(1, Number(query.page) || 1);
  let skip = (page - 1) * limit;
  if (query.skip !== undefined && !query.page) {
    skip = Math.max(0, Number(query.skip) || 0);
    page = Math.floor(skip / limit) + 1;
  }
  return { page, limit, skip };
}

function paginated(items, total, page, limit) {
  return {
    items,
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit) || 1,
    },
  };
}

async function createTransaction(userId, input) {
  const { fingerprint, existing } = await findDuplicate(userId, input);
  if (existing) {
    const err = new Error("Duplicate transaction");
    err.status = 409;
    err.duplicateId = existing.id;
    throw err;
  }

  const classified = input.category
    ? { category: normalizeCategory(input.category), confidence: input.confidence ?? 1.0, source: "manual" }
    : await categorizeTransaction(userId, input.merchant, input.amount || 0);

  const doc = await Transaction.create({
    user: userId,
    merchant: input.merchant,
    initials: input.initials || initialsFor(input.merchant),
    amount: input.amount,
    type: input.type || "debit",
    category: normalizeCategory(classified.category),
    method: input.method || "UPI",
    source: input.source || "Manual",
    confidence: classified.confidence,
    verified: Boolean(input.verified),
    confirmed: Boolean(input.confirmed),
    stage: input.stage || "ready",
    fingerprint,
    occurredAt: input.occurredAt || new Date(),
    notes: input.notes,
  });

  if (classified.source === "learned") {
    await recordPredictionUsage(userId, input.merchant);
  } else if (input.category) {
    const pref = await MerchantPreference.findOne({
      user: userId,
      merchant: normalizeMerchant(input.merchant),
      status: { $in: ["learned", "predicting"] },
    }).lean();
    if (pref && pref.learnedCategory === doc.category) {
      await recordPredictionUsage(userId, input.merchant);
    } else if (!pref && doc.type !== "credit" && doc.confidence < 0.75) {
      await recordLowConfidencePending(userId, {
        merchant: input.merchant,
        predictedCategory: doc.category,
        confidence: doc.confidence,
      });
    }
  } else if (doc.type !== "credit" && doc.confidence < 0.75) {
    await recordLowConfidencePending(userId, {
      merchant: input.merchant,
      predictedCategory: doc.category,
      confidence: doc.confidence,
    });
  }

  return doc;
}

async function listTransactions(userId, query) {
  const { page, limit, skip } = parsePagination(query);
  const filter = { user: userId };
  if (query.category && query.category !== "All") filter.category = query.category;
  if (query.type) filter.type = query.type;
  if (query.search) filter.merchant = new RegExp(query.search, "i");
  if (query.verified === "true") filter.verified = true;
  if (query.verified === "false") filter.verified = false;

  if (query.startDate || query.endDate) {
    filter.occurredAt = {};
    if (query.startDate) {
      const s = new Date(query.startDate);
      if (!isNaN(s.getTime())) filter.occurredAt.$gte = s;
    }
    if (query.endDate) {
      const e = new Date(query.endDate);
      if (!isNaN(e.getTime())) filter.occurredAt.$lte = e;
    }
    if (Object.keys(filter.occurredAt).length === 0) {
      delete filter.occurredAt;
    }
  }

  const [items, total] = await Promise.all([
    Transaction.find(filter).sort({ occurredAt: -1 }).skip(skip).limit(limit),
    Transaction.countDocuments(filter),
  ]);
  return paginated(items, total, page, limit);
}

async function getTransaction(userId, id) {
  return Transaction.findOne({ _id: id, user: userId });
}

async function updateTransaction(userId, id, patch) {
  const updateData = { ...patch };
  if (updateData.category) {
    updateData.category = normalizeCategory(updateData.category);
  }
  return Transaction.findOneAndUpdate({ _id: id, user: userId }, updateData, { new: true });
}

async function deleteTransaction(userId, id) {
  return Transaction.findOneAndDelete({ _id: id, user: userId });
}

async function bulkVerify(userId, ids) {
  await Transaction.updateMany({ user: userId, _id: { $in: ids } }, { $set: { verified: true, confirmed: true } });
  return Transaction.find({ user: userId, _id: { $in: ids } });
}

module.exports = {
  createTransaction,
  listTransactions,
  getTransaction,
  updateTransaction,
  deleteTransaction,
  bulkVerify,
  initialsFor,
  normalizeMerchant,
};
