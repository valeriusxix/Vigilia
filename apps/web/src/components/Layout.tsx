import { FOOTER_TEXT, PRODUCT_MOTTO_EN, PRODUCT_MOTTO_LATIN, PRODUCT_NAME } from "@vigilia/shared/brand";
import { NavLink, Outlet } from "react-router";
import { WalletButton } from "./WalletButton";

const nav = [
  { to: "/", label: "The Watch", end: true },
  { to: "/lab", label: "Risk Lab", end: false },
  { to: "/proof", label: "Ledger", end: false },
  { to: "/agents", label: "For agents", end: false },
];

export function Layout() {
  return (
    <div className="app">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="top">
        <div className="brand">
          <NavLink to="/" className="wordmark" aria-label={`${PRODUCT_NAME}, home`}>
            {PRODUCT_NAME}
          </NavLink>
          {/* The Latin shows first, marked as Latin so screen readers pronounce it as such; the
              translation appears on hover or focus, and screen readers always get it as text. */}
          <p className="motto" tabIndex={0}>
            <span className="motto-la" lang="la">
              {PRODUCT_MOTTO_LATIN}
            </span>
            <span className="motto-en" aria-hidden="true">
              {PRODUCT_MOTTO_EN}
            </span>
            <span className="visually-hidden"> ({PRODUCT_MOTTO_EN})</span>
          </p>
        </div>
        <nav className="nav" aria-label="Main">
          {nav.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className="nav-link">
              {n.label}
            </NavLink>
          ))}
        </nav>
        <WalletButton />
      </header>
      <main id="main" className="main">
        <Outlet />
      </main>
      <footer className="foot">{FOOTER_TEXT}</footer>
    </div>
  );
}
