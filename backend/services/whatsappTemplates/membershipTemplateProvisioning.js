const {
  buildMetaTemplatePayload,
  createTemplate,
  findTemplateByName,
} = require("../metaWhatsAppService");
const { validateMetaTemplateDefinition } = require("./masterTemplateLibrary");

async function provisionMembershipTemplate({
  template,
  metaTemplateName,
  wabaId,
  accessToken,
  dependencies = {},
}) {
  const findTemplate = dependencies.findTemplateByName || findTemplateByName;
  const create = dependencies.createTemplate || createTemplate;
  const buildPayload = dependencies.buildMetaTemplatePayload || buildMetaTemplatePayload;
  const existing = await findTemplate({
    wabaId,
    accessToken,
    name: metaTemplateName,
  });

  if (existing) {
    const validation = validateMetaTemplateDefinition(template, existing, metaTemplateName);
    if (!validation.ok) {
      const error = new Error(`Membership template mismatch: ${validation.mismatches.join(", ")}`);
      error.code = "meta_template_definition_mismatch";
      error.mismatches = validation.mismatches;
      throw error;
    }
    return { metaTemplate: existing, reused: true };
  }

  const payload = buildPayload({ name: metaTemplateName, template });
  const metaTemplate = await create({ wabaId, accessToken, payload });
  return { metaTemplate, reused: false };
}

module.exports = { provisionMembershipTemplate };
