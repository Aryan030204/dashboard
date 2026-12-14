import { useEffect, useState } from "react";

export function cursorPage(state, scope) {
  return state.scope === scope ? state : { scope, index: 0, cursors: [null] };
}

export function moveCursor(page, direction, nextCursor) {
  if (direction === "previous") return { ...page, index: Math.max(0, page.index - 1) };
  if (!nextCursor) return page;
  return { ...page, index: page.index + 1, cursors: [...page.cursors.slice(0, page.index + 1), nextCursor] };
}

export function useShopifyChangelog(brandKey, list) {
  const [resourceType, setResourceType] = useState("");
  const [dates, setDates] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [pagination, setPagination] = useState({ scope: null });
  const [result, setResult] = useState(null);
  const scope = JSON.stringify([brandKey, resourceType, dates?.from, dates?.to]);
  const page = cursorPage(pagination, scope);
  if (page !== pagination) {
    setPagination(page);
    setResult(null);
  }
  const cursor = page.cursors[page.index];
  const request = JSON.stringify([scope, cursor, attempt]);

  useEffect(() => {
    const controller = new AbortController();
    const [key, cursor] = JSON.parse(request);
    const [brand, type, from, to] = JSON.parse(key);
    list({ brandKey: brand, resourceType: type, from, to, cursor, signal: controller.signal }).then((response) => {
      if (controller.signal.aborted || response.aborted) return;
      setResult({ request, brand, response });
    }, () => {
      if (!controller.signal.aborted) setResult({ request, brand, response: { error: true } });
    });
    return () => controller.abort();
  }, [request, list]);

  const current = result?.request === request ? result.response : null;
  return {
    resourceType, setResourceType, dates, setDates, page,
    data: current && !current.error ? current.data : null,
    timezone: result?.brand === brandKey ? result.response.data?.storeTimezone : undefined,
    loading: !current, error: current?.error || false, status: current?.status,
    errorCode: current?.error ? current.data?.code : undefined,
    retry: () => setAttempt((value) => value + 1),
    goPrevious: () => setPagination(moveCursor(page, "previous")),
    goNext: () => setPagination(moveCursor(page, "next", current?.data?.nextCursor)),
  };
}
