import { Suspense, lazy } from "react";
import { EmptyStateCard, SectionFallback } from "./shared/RouteUi.jsx";

const ShopifyChangelogPage = lazy(() => import("../pages/ShopifyChangelog/ShopifyChangelogPage.jsx"));

export default function ShopifyChangelogRouteContainer({ hasBrand, activeBrandKey }) {
  if (!hasBrand) return <EmptyStateCard message="Select a brand to view its Shopify changelog." />;
  return (
    <Suspense fallback={<SectionFallback count={2} height={100} />}>
      <ShopifyChangelogPage brandKey={activeBrandKey} />
    </Suspense>
  );
}
