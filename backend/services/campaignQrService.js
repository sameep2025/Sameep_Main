const QRCode = require("qrcode");
const { buildCampaignPublicUrl } = require("../utils/campaignPublicUrl");

async function generateCampaignQrPng({ campaign, vendor, env = process.env, toBuffer = QRCode.toBuffer }) {
  const publicUrl = buildCampaignPublicUrl({
    subdomain: vendor.subdomain,
    publicId: campaign.publicId,
    env,
  });
  const png = await toBuffer(publicUrl, {
    type: "png",
    errorCorrectionLevel: "H",
    margin: 4,
    width: 1200,
    color: { dark: "#000000ff", light: "#ffffffff" },
  });
  return { png, publicUrl };
}

function campaignQrFilename(campaign) {
  const slug = String(campaign?.name || "campaign")
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 60) || "campaign";
  return `${slug}-qr.png`;
}

module.exports = { campaignQrFilename, generateCampaignQrPng };
