export function createSessionRevalidationTracker() {
  let requestSequence = 0;
  let observedToken = "";

  return {
    begin(token, { blocking = false } = {}) {
      const normalizedToken = String(token || "");
      const request = {
        id: ++requestSequence,
        token: normalizedToken,
        blocking: Boolean(blocking),
        hadAuthenticatedSession: Boolean(observedToken),
      };
      if (normalizedToken) observedToken = normalizedToken;
      return request;
    },

    isCurrent(request, currentToken) {
      return Boolean(request)
        && request.id === requestSequence
        && request.token === String(currentToken || "");
    },

    clearObservedSession() {
      const hadAuthenticatedSession = Boolean(observedToken);
      observedToken = "";
      return hadAuthenticatedSession;
    },

    invalidate() {
      requestSequence += 1;
    },
  };
}
