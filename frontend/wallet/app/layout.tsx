import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { Lora, Inter, Inconsolata, Anton } from "next/font/google";
import "./globals.css";
import "./styles";

// Loaded here rather than via an @import in globals.css: the production CSS
// bundle drops that @import, so the deployed wallet rendered every face in a
// fallback (Lora became Georgia, which reads noticeably wider and heavier).
// next/font self-hosts the files and emits @font-face into the build.
const lora = Lora({
  subsets: ["latin"],
  style: ["normal", "italic"],
  display: "swap",
  variable: "--font-lora",
});
const inter = Inter({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-inter",
});
const inconsolata = Inconsolata({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-inconsolata",
});
// Anton is single-weight and not variable, so the weight has to be named.
const anton = Anton({
  weight: "400",
  subsets: ["latin"],
  display: "swap",
  variable: "--font-anton",
});

const fontVars = [
  lora.variable,
  inter.variable,
  inconsolata.variable,
  anton.variable,
].join(" ");
import { InstallBanner } from "./InstallBanner";
import { SentryInit } from "./SentryInit";
import { BootnodeBanner } from "./BootnodeBanner";
import { ConnectResume } from "@/components/ConnectResume";
import { ModeSplash } from "@/components/ModeSplash";
import { PhraseKeyLock } from "@/components/PhraseKeyLock";
import { TestnetMark } from "@/components/TestnetMark";
import { UnlockReturn } from "@/components/UnlockReturn";
import { OLD_WORKER_BOOT_SCRIPT } from "@/lib/oldWorker";
import { SIDEBAR_BOOT_SCRIPT } from "@/lib/sidebarState";
import { WALLET_MODE_BOOT_SCRIPT } from "@/lib/walletMode";

export const metadata: Metadata = {
  // Absolute URLs for og:image and friends. Never derived from the deployment:
  // that is how the marketing site ended up with canonicals pointing at a
  // login-protected, noindex preview URL.
  metadataBase: new URL("https://app.useveilapp.xyz"),
  title: "Veil Wallet",
  description:
    "Your passkey-powered Stellar wallet. No seed phrases. No private keys. Just your passkey.",
  keywords: [
    "Stellar",
    "Soroban",
    "WebAuthn",
    "passkey",
    "wallet",
    "biometric",
  ],
  manifest: "/manifest.json",
  // iOS does not read the manifest's icons for a home-screen shortcut with any
  // reliability - it wants an apple-touch-icon, and without one it had been
  // falling back to an icon left over from before the Drape mark existed.
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  openGraph: {
    title: "Veil Wallet",
    description: "Passkey-powered Stellar smart wallet.",
    type: "website",
    url: "/",
    siteName: "Veil",
    images: [
      {
        url: "/og-passkey.png",
        width: 1200,
        height: 630,
        alt: "Veil — a passkey smart wallet on Stellar.",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Veil Wallet",
    description:
      "Passkey-powered Stellar smart wallet. No seed phrases. No private keys.",
    images: ["/og-passkey.png"],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0F0F0F",
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    <html lang="en" className={fontVars} data-scroll-behavior="smooth" suppressHydrationWarning>
      {/* Inline script runs before first paint to apply the stored theme,
          sidebar width and Basic/DeFi mode, so none of them flashes. Storage
          can throw when blocked. First of all it lets go of the old service
          worker, which may load the page again. */}
      <head>
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html: `${OLD_WORKER_BOOT_SCRIPT}(function(){try{var t=localStorage.getItem('veil_theme');document.documentElement.setAttribute('data-theme',t==='light'?'light':'dark');${SIDEBAR_BOOT_SCRIPT}${WALLET_MODE_BOOT_SCRIPT}}catch(e){document.documentElement.setAttribute('data-theme','dark');}})();`,
          }}
        />
      </head>
      <body>
        {/* First, so that the keyboard and a screen reader meet it before the page. */}
        <TestnetMark />
        {children}
        {/* Here, not in AppShell: every route mounts its own AppShell, and a
            change of mode that moves to another page must keep its splash. */}
        <ModeSplash />
        <BootnodeBanner />
        <ConnectResume />
        <UnlockReturn />
        <PhraseKeyLock />
        <InstallBanner />
        <SentryInit />
      </body>
    </html>
  );
}
