const express = require("express");
const expenses = require("../controllers/vendorExpenseController");
const { requireVendorAccessFromExistingAuth } = require("../utils/vendorWriteAuth");

const router = express.Router();

router.use("/:vendorId", requireVendorAccessFromExistingAuth((req) => req.params.vendorId));

router.get("/:vendorId/categories", expenses.listCategories);
router.post("/:vendorId/categories", expenses.createCategory);
router.patch("/:vendorId/categories/:categoryId", expenses.renameCategory);
router.post("/:vendorId/categories/:categoryId/archive", expenses.archiveCategory);
router.post("/:vendorId/categories/:categoryId/restore", expenses.restoreCategory);

router.get("/:vendorId/summary", expenses.getSummary);
router.get("/:vendorId/csv", expenses.exportCsv);
router.get("/:vendorId", expenses.listExpenses);
router.post("/:vendorId", expenses.createExpense);
router.patch("/:vendorId/:expenseId", expenses.updateExpense);
router.delete("/:vendorId/:expenseId", expenses.deleteExpense);

module.exports = router;

