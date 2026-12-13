import { Navigate, Outlet, Route, Routes } from "react-router";
import { useAuth } from "./auth.jsx";
import Layout from "./components/Layout.jsx";
import { Spinner } from "./components/ui.jsx";
import Login from "./pages/Login.jsx";
import Signup from "./pages/Signup.jsx";
import Devices from "./pages/Devices.jsx";
import DeviceDetail from "./pages/DeviceDetail.jsx";
import Activity from "./pages/Activity.jsx";
import Account from "./pages/Account.jsx";
import Setup2fa from "./pages/Setup2fa.jsx";

// Route guards. They only decide what to *show*; the server enforces the same
// rules on every request.

// Signed-in pages.
function RequireAuth() {
  const { token, user, loading, restoring } = useAuth();
  if (restoring) return <Spinner />;
  if (!token) return <Navigate to="/login" replace />;
  if (loading || !user) return <Spinner />;
  return <Outlet />;
}

// Device pages: the account needs 2FA, and this session must come from a 2FA login.
function RequireDeviceAccess() {
  const { user, sessionUsed2fa, logout } = useAuth();
  if (!user.totpEnabled) return <Navigate to="/security/setup" replace />;
  if (!sessionUsed2fa) {
    return (
      <div className="card narrow">
        <h1>Log in again</h1>
        <p>Two-factor authentication is on. Log in again with your authenticator code to manage devices.</p>
        <button onClick={() => logout()}>Log in again</button>
      </div>
    );
  }
  return <Outlet />;
}

// Login/sign-up pages: skip them if already signed in.
function PublicOnly() {
  const { token, restoring } = useAuth();
  if (restoring) return <Spinner />;
  return token ? <Navigate to="/" replace /> : <Outlet />;
}

export default function App() {
  return (
    <Routes>
      <Route element={<PublicOnly />}>
        <Route path="/login" element={<Login />} />
        <Route path="/signup" element={<Signup />} />
      </Route>

      <Route element={<RequireAuth />}>
        <Route element={<Layout />}>
          <Route path="/account" element={<Account />} />
          <Route path="/security/setup" element={<Setup2fa />} />
          <Route element={<RequireDeviceAccess />}>
            <Route index element={<Devices />} />
            <Route path="/devices/:deviceId" element={<DeviceDetail />} />
            <Route path="/activity" element={<Activity />} />
          </Route>
        </Route>
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
