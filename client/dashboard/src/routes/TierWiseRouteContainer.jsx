import { Suspense, lazy } from "react";
import { EmptyStateCard, SectionFallback } from "./shared/RouteUi.jsx";

const TierWisePage = lazy(() => import("../pages/TierWise/TierWisePage.jsx"));

// Visibility is decided in App.jsx (tier_wise_panel permission); the service enforces it again on every request.
export default function TierWiseRouteContainer({ hasBrand, activeBrandKey, start, end }) {
  if (!hasBrand) {
    return <EmptyStateCard message="Select a brand to view tier-wise data." />;
  }

  const from = start || end;
  const to = end || start;

  return (
    <Suspense fallback={<SectionFallback count={2} height={320} />}>
      <TierWisePage
        key={activeBrandKey}
        brandKey={activeBrandKey}
        startDate={from ? from.format("YYYY-MM-DD") : ""}
        endDate={to ? to.format("YYYY-MM-DD") : ""}
      />
    </Suspense>
  );
}
