import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { request } from "./api.js";

// How the dashboard stays signed in:
//  * the access token (15 minutes) lives only in this page's memory, never in
//    localStorage or sessionStorage, where any script on the page could read it;
//  * the refresh token is an httpOnly cookie the browser sends to
//    /api/auth/refresh by itself. Page scripts can't read it at all.
// On page load, and whenever the server says the access token has expired,
// the dashboard asks /api/auth/refresh for a new one, so a session lasts as
// long as you keep using it (up to 30 days), even across reloads and tabs.

// Reads the token's claims for display decisions only. The server checks the
// signature; the dashboard just needs to know e.g. whether 2FA was used.
function readClaims(token) {
  try {
    const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(payload));
  } catch {
    return null;
  }
}

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [token, setTokenState] = useState(null);
  const tokenRef = useRef(null); // always the latest token, for calls already in flight
  const [restoring, setRestoring] = useState(true); // first refresh after page load
  const [sessionKey, setSessionKey] = useState(0); // changes on sign-in, not on refresh
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(false);
  // One-off message shown at the top of the next page (e.g. "Session ended").
  const [flash, setFlash] = useState(null);
  const refreshing = useRef(null);

  const applyToken = useCallback((next) => {
    tokenRef.current = next;
    setTokenState(next);
  }, []);

  // After a sign-in (or a password change): a new session.
  const setToken = useCallback(
    (next) => {
      applyToken(next);
      setSessionKey((k) => k + 1);
    },
    [applyToken],
  );

  // Gets a new access token with the refresh cookie. Calls that arrive while
  // one is running share it, so a page firing five requests refreshes once.
  const refresh = useCallback(() => {
    refreshing.current ??= request("/api/auth/refresh", { method: "POST" })
      .then(({ accessToken }) => accessToken)
      .catch(() => null)
      .finally(() => {
        refreshing.current = null;
      });
    return refreshing.current;
  }, []);

  const logout = useCallback(
    (message) => {
      request("/api/auth/logout", { method: "POST" }).catch(() => {}); // ends the refresh token too
      applyToken(null);
      setUser(null);
      setFlash(message ? { type: "info", text: message } : null);
    },
    [applyToken],
  );

  // API call with the current token. An expired token is renewed once and
  // the call repeated; if that fails, the session is over. Other errors
  // (e.g. a wrong 2FA code) are left to the calling page to show.
  const api = useCallback(
    async (path, options = {}) => {
      try {
        return await request(path, { ...options, token: tokenRef.current });
      } catch (err) {
        if (err.code === "SESSION_INVALID") {
          const next = await refresh();
          if (next) {
            applyToken(next);
            return request(path, { ...options, token: next });
          }
          logout("Your session ended. Please log in again.");
        }
        if (err.code === "MFA_SESSION_REQUIRED") logout("Please log in again with your two-factor code.");
        throw err;
      }
    },
    [refresh, applyToken, logout],
  );

  // On page load: still signed in from before?
  useEffect(() => {
    sessionStorage.removeItem("deviceGuardian.accessToken"); // where older versions kept it
    refresh().then((next) => {
      if (next) setToken(next);
      setRestoring(false);
    });
  }, [refresh, setToken]);

  const refreshUser = useCallback(async () => {
    const { user } = await api("/api/auth/me");
    setUser(user);
    return user;
  }, [api]);

  // On each new sign-in, load who it belongs to.
  useEffect(() => {
    if (!tokenRef.current) return;
    let cancelled = false;
    setLoading(true);
    api("/api/auth/me")
      .then(({ user }) => !cancelled && setUser(user))
      .catch(() => !cancelled && logout("Your session ended. Please log in again."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [sessionKey, api, logout]);

  const value = useMemo(
    () => ({
      token,
      user,
      loading,
      restoring,
      flash,
      setFlash,
      setToken,
      logout,
      api,
      refreshUser,
      sessionUsed2fa: token ? readClaims(token)?.mfa === true : false,
    }),
    [token, user, loading, restoring, flash, setToken, logout, api, refreshUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
