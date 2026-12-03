const { loadProfitLossReport, ProfitLossReportError } = require("../services/profitLossReportingService");

async function getProfitLoss(req, res) {
  try {
    const vendorId = String(req.vendorWriteAuth?.vendorId || "").trim();
    const data = await loadProfitLossReport({ vendorId, month: req.query.month });
    return res.json({ success: true, data });
  } catch (error) {
    if (error instanceof ProfitLossReportError) {
      return res.status(error.statusCode || 400).json({
        success: false,
        message: error.message,
        code: error.code,
      });
    }
    console.error("[ProfitLoss] report failed", { name: error?.name, code: error?.code });
    return res.status(500).json({
      success: false,
      message: "Unable to load the profit and loss report",
      code: "profit_loss_report_failed",
    });
  }
}

module.exports = { getProfitLoss };

