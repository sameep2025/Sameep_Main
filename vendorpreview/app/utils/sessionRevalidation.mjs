const INTENTIONAL_LOGOUT_KEY = "ynotIntentionalLogoutAt";
const INTENTIONAL_LOGOUT_TTL_MS = 5000;

export function markIntentionalLogout(storage, now = Date.now()) {
  storage?.setItem?.(INTENTIONAL_LOGOUT_KEY, String(now));
}

export function isRecentIntentionalLogout(storage, now = Date.now()) {
  const markedAt = Number(storage?.getItem?.(INTENTIONAL_LOGOUT_KEY));
  return Number.isFinite(markedAt) && markedAt > 0 && now - markedAt <= INTENTIONAL_LOGOUT_TTL_MS;
}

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
