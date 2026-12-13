import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { request } from "./api.js";

// Where the access token lives between page loads. sessionStorage survives a
// reload but is cleared when the tab closes, and unlike a cookie it is never
// sent automatically, so other sites can't make requests "as you" (CSRF).
const TOKEN_KEY = "deviceGuardian.accessToken";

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
  const [token, setTokenState] = useState(() => sessionStorage.getItem(TOKEN_KEY));
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(Boolean(token));
  // One-off message shown at the top of the next page (e.g. "Session ended").
  const [flash, setFlash] = useState(null);

  const setToken = useCallback((next) => {
    if (next) sessionStorage.setItem(TOKEN_KEY, next);
    else sessionStorage.removeItem(TOKEN_KEY);
    setTokenState(next);
  }, []);

  const logout = useCallback(
    (message) => {
      setToken(null);
      setUser(null);
      setFlash(message ? { type: "info", text: message } : null);
    },
    [setToken],
  );

  // API call with the current token. If the server says the session is no
  // longer valid, log out. Other errors (e.g. a wrong 2FA code) are left to
  // the calling page to show.
  const api = useCallback(
    async (path, options = {}) => {
      try {
        return await request(path, { ...options, token });
      } catch (err) {
        if (err.code === "SESSION_INVALID") logout("Your session ended. Please log in again.");
        if (err.code === "MFA_SESSION_REQUIRED") logout("Please log in again with your two-factor code.");
        throw err;
      }
    },
    [token, logout],
  );

  const refreshUser = useCallback(async () => {
    const { user } = await api("/api/auth/me");
    setUser(user);
    return user;
  }, [api]);

  // Whenever the token changes, load who it belongs to.
  useEffect(() => {
    if (!token) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    request("/api/auth/me", { token })
      .then(({ user }) => !cancelled && setUser(user))
      .catch(() => !cancelled && logout("Your session ended. Please log in again."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [token, logout]);

  const value = useMemo(
    () => ({
      token,
      user,
      loading,
      flash,
      setFlash,
      setToken,
      logout,
      api,
      refreshUser,
      sessionUsed2fa: token ? readClaims(token)?.mfa === true : false,
    }),
    [token, user, loading, flash, setToken, logout, api, refreshUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
