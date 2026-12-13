import { NavLink, Outlet } from "react-router";
import { useAuth } from "../auth.jsx";
import { Alert } from "./ui.jsx";

export default function Layout() {
  const { user, logout, flash, setFlash } = useAuth();
  return (
    <>
      <header className="topbar">
        <NavLink to="/" className="brand">
          <img src="/favicon.svg" alt="" width="22" height="22" /> Device Guardian
        </NavLink>
        <nav>
          <NavLink to="/" end>
            Devices
          </NavLink>
          <NavLink to="/activity">Activity</NavLink>
          <NavLink to="/account">Account</NavLink>
        </nav>
        <div className="topbar-user">
          <span className="muted">{user.email}</span>
          <button className="button-secondary" onClick={() => logout()}>
            Log out
          </button>
        </div>
      </header>
      <main className="container">
        {flash && (
          <Alert type={flash.type} onClose={() => setFlash(null)}>
            {flash.text}
          </Alert>
        )}
        <Outlet />
      </main>
    </>
  );
}
