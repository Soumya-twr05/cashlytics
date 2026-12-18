const router = require("express").Router();
const ctrl = require("../controllers/intelligence.controller");
const { authMiddleware } = require("../middleware/auth.middleware");
const { recategorizeSchema } = require("../validators/transaction.validator");
const { fail } = require("../utils/response");

function validate(schema) {
  return (req, res, next) => {
    const { error, value } = schema.validate(req.body, { abortEarly: false, stripUnknown: true });
    if (error) return fail(res, "Validation failed", 422, error.details.map((d) => d.message));
    req.body = value;
    return next();
  };
}

router.use(authMiddleware);
router.get("/dashboard", ctrl.dashboard);
router.get("/snapshot", ctrl.snapshot);
router.get("/anomalies", ctrl.anomalies);
router.get("/trends", ctrl.trends);
router.get("/learning", ctrl.learning);
router.patch("/learning/:id", validate(recategorizeSchema), ctrl.updateLearning);
router.get("/forecast", ctrl.forecast);

module.exports = router;
