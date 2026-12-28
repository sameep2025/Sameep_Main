const axios = require("axios");

const MSG91_SEND_URL = "https://control.msg91.com/api/v5/otp";
const MSG91_VERIFY_URL = "https://control.msg91.com/api/v5/otp/verify";
const MSG91_TIMEOUT_MS = 10_000;

function providerReference(response) {
  return String(
    response?.data?.request_id || response?.data?.requestId || response?.data?.message || ""
  ).slice(0, 200);
}

function classifyProviderResponse(response, successStatus) {
  const success = String(response?.data?.type || "").toLowerCase() === "success";
  return {
    status: success ? successStatus : "REJECTED",
    reference: providerReference(response),
  };
}

function classifyProviderError(error) {
  if (error?.response) {
    return { status: "REJECTED", reference: providerReference(error.response) };
  }
  return { status: "UNKNOWN", reference: "" };
}

async function sendCampaignOtp({ normalizedMobile }, dependencies = {}) {
  const post = dependencies.post || axios.post;
  try {
    const response = await post(
      MSG91_SEND_URL,
      {
        mobile: normalizedMobile,
        otp_length: 6,
        sender: process.env.MSG91_SENDER,
        template_id: process.env.MSG91_OTP_TEMPLATE_ID || "63e1e445d6fc0560d933a5e2",
      },
      {
        headers: { authkey: process.env.MSG91_AUTHKEY, "Content-Type": "application/json" },
        timeout: MSG91_TIMEOUT_MS,
      }
    );
    return classifyProviderResponse(response, "ACCEPTED");
  } catch (error) {
    return classifyProviderError(error);
  }
}

async function verifyCampaignOtp({ normalizedMobile, otp }, dependencies = {}) {
  const post = dependencies.post || axios.post;
  try {
    const response = await post(
      MSG91_VERIFY_URL,
      { mobile: normalizedMobile, otp },
      {
        headers: { authkey: process.env.MSG91_AUTHKEY, "Content-Type": "application/json" },
        timeout: MSG91_TIMEOUT_MS,
      }
    );
    return classifyProviderResponse(response, "VERIFIED");
  } catch (error) {
    return classifyProviderError(error);
  }
}

module.exports = {
  MSG91_SEND_URL,
  MSG91_TIMEOUT_MS,
  MSG91_VERIFY_URL,
  sendCampaignOtp,
  verifyCampaignOtp,
};
