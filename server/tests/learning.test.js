const request = require("supertest");
const mongoose = require("mongoose");
const app = require("../src/app");
const User = require("../src/models/User");
const Transaction = require("../src/models/Transaction");
const MerchantPreference = require("../src/models/MerchantPreference");
const { signToken } = require("../src/middleware/auth.middleware");

beforeAll(async () => {
  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(process.env.MONGO_URI || "mongodb://127.0.0.1:27017/cashlytics_test");
  }
});

afterAll(async () => {
  await mongoose.disconnect();
});

describe("Adaptive Learning End-to-End Suite", () => {
  let userA;
  let userB;
  let tokenA;
  let tokenB;

  beforeEach(async () => {
    await Promise.all([
      User.deleteMany({}),
      Transaction.deleteMany({}),
      MerchantPreference.deleteMany({}),
    ]);

    userA = await User.create({
      name: "Learner A",
      email: "learnera@example.com",
      authProviders: ["email"],
      onboardingCompleted: true,
    });
    userB = await User.create({
      name: "Learner B",
      email: "learnerb@example.com",
      authProviders: ["email"],
      onboardingCompleted: true,
    });
    tokenA = signToken(userA);
    tokenB = signToken(userB);
  });

  it("learns from recategorization (including category aliases), keeps confidence in 0..1, and applies rule to future predictions & transactions", async () => {
    // 1. Create an unknown-merchant transaction (falls back to heuristic "Other", 0.62)
    const createRes = await request(app)
      .post("/api/transactions")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ merchant: "Mystery Cafe", amount: 250, occurredAt: "2026-12-01T10:00:00.000Z" });

    expect(createRes.statusCode).toBe(201);
    const txnId = createRes.body.data.item._id;
    expect(createRes.body.data.item.category).toBe("Other");
    expect(createRes.body.data.item.confidence).toBeLessThan(0.75);

    // Low-confidence auto-categorization creates a pending rule
    const pendingPref = await MerchantPreference.findOne({ user: userA._id, merchant: "MYSTERY CAFE" });
    expect(pendingPref).toBeTruthy();
    expect(pendingPref.status).toBe("pending");

    // Pending rule must NOT act as a learned override yet
    const prePredict = await request(app)
      .post("/api/ml/predict-category")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ description: "Mystery Cafe", amount: 300 });
    expect(prePredict.statusCode).toBe(200);
    expect(prePredict.body.data.source).not.toBe("learned");

    // 2. Recategorize using an alias ("Food" -> normalized to "Food & Dining")
    const recatRes = await request(app)
      .post(`/api/transactions/${txnId}/recategorize`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ category: "Food" });

    expect(recatRes.statusCode).toBe(200);
    expect(recatRes.body.data.item.category).toBe("Food & Dining");
    expect(recatRes.body.data.item.confidence).toBe(1);
    expect(recatRes.body.data.item.verified).toBe(true);

    // Check MerchantPreference stored normalized rule
    const learnedPref = await MerchantPreference.findOne({ user: userA._id, merchant: "MYSTERY CAFE" });
    expect(learnedPref.status).toBe("learned");
    expect(learnedPref.predictedCategory).toBe("Other");
    expect(learnedPref.learnedCategory).toBe("Food & Dining");
    expect(learnedPref.confidence).toBe(90);

    // 3. Future prediction for normalized merchant matches learned preference
    const predictRes = await request(app)
      .post("/api/ml/predict-category")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ description: "  mystery   cafe  ", amount: 420 });

    expect(predictRes.statusCode).toBe(200);
    expect(predictRes.body.data.category).toBe("Food & Dining");
    expect(predictRes.body.data.source).toBe("learned");
    expect(predictRes.body.data.confidence).toBeCloseTo(0.9, 2);

    // 4. Another user does NOT inherit User A's learned rule
    const userBPredict = await request(app)
      .post("/api/ml/predict-category")
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ description: "Mystery Cafe", amount: 420 });
    expect(userBPredict.body.data.source).not.toBe("learned");

    // 5. Creating a new transaction for User A applies the learned rule & increments usage/confidence
    const secondTxnRes = await request(app)
      .post("/api/transactions")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ merchant: "MYSTERY CAFE", amount: 500, occurredAt: "2026-12-02T10:00:00.000Z" });

    expect(secondTxnRes.statusCode).toBe(201);
    expect(secondTxnRes.body.data.item.category).toBe("Food & Dining");
    expect(secondTxnRes.body.data.item.confidence).toBeCloseTo(0.9, 2);

    const updatedPref = await MerchantPreference.findOne({ user: userA._id, merchant: "MYSTERY CAFE" });
    expect(updatedPref.transactionCount).toBe(3);
    expect(updatedPref.confidence).toBe(91);

    // 6. Re-correcting to the same category preserves original aiPrediction ("Other") & boosts confidence
    await request(app)
      .post(`/api/transactions/${secondTxnRes.body.data.item._id}/recategorize`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ category: "Food & Dining" });

    const reinforcedPref = await MerchantPreference.findOne({ user: userA._id, merchant: "MYSTERY CAFE" });
    expect(reinforcedPref.predictedCategory).toBe("Other");
    expect(reinforcedPref.confidence).toBe(93);
  });

  it("allows resolving pending rules directly via PATCH /api/intelligence/learning/:id", async () => {
    const createRes = await request(app)
      .post("/api/transactions")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ merchant: "Local Kirana", amount: 180, occurredAt: "2026-12-03T10:00:00.000Z" });

    expect(createRes.statusCode).toBe(201);

    const listRes = await request(app)
      .get("/api/intelligence/learning")
      .set("Authorization", `Bearer ${tokenA}`);

    expect(listRes.statusCode).toBe(200);
    expect(listRes.body.data.items).toHaveLength(1);
    const rule = listRes.body.data.items[0];
    expect(rule.status).toBe("pending");

    const patchRes = await request(app)
      .patch(`/api/intelligence/learning/${rule._id}`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ category: "Groceries" });

    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.body.data.item.status).toBe("learned");
    expect(patchRes.body.data.item.learnedCategory).toBe("Groceries");

    const predictRes = await request(app)
      .post("/api/ml/predict-category")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ description: "Local Kirana", amount: 220 });

    expect(predictRes.statusCode).toBe(200);
    expect(predictRes.body.data.category).toBe("Groceries");
    expect(predictRes.body.data.source).toBe("learned");
  });

  it("records and reinforces predicting preferences on Smart Capture confirm without double-counting", async () => {
    const createRes = await request(app)
      .post("/api/transactions")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ merchant: "Swiggy", amount: 350, occurredAt: "2026-12-04T10:00:00.000Z" });

    const txnId = createRes.body.data.item._id;
    expect(createRes.body.data.item.category).toBe("Food & Dining");

    const confirm1 = await request(app)
      .post(`/api/transactions/${txnId}/confirm`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(confirm1.statusCode).toBe(200);

    // Repeat confirm should not increment transactionCount twice
    const confirm2 = await request(app)
      .post(`/api/transactions/${txnId}/confirm`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(confirm2.statusCode).toBe(200);

    const pref = await MerchantPreference.findOne({ user: userA._id, merchant: "SWIGGY" });
    expect(pref).toBeTruthy();
    expect(pref.status).toBe("predicting");
    expect(pref.learnedCategory).toBe("Food & Dining");
    expect(pref.transactionCount).toBe(1);
  });

  it("respects User.preferences.aiLearning and User.preferences.autoCateg flags", async () => {
    await User.findByIdAndUpdate(userA._id, {
      $set: { "preferences.aiLearning": false, "preferences.autoCateg": false },
    });

    const createRes = await request(app)
      .post("/api/transactions")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ merchant: "Corner Shop", amount: 150, occurredAt: "2026-12-05T10:00:00.000Z" });

    await request(app)
      .post(`/api/transactions/${createRes.body.data.item._id}/recategorize`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ category: "Shopping" });

    const prefCount = await MerchantPreference.countDocuments({ user: userA._id });
    expect(prefCount).toBe(0);
  });
});
