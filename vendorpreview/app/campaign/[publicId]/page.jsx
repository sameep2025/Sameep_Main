import CampaignRegistration from "./CampaignRegistration";

export const dynamic = "force-dynamic";

export default async function CampaignPage({ params }) {
  const { publicId } = await params;
  return <CampaignRegistration publicId={publicId} />;
}
