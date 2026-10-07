import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ATLAS · development intelligence",
  description: "Multi-agent real-estate development feasibility on a synthetic city: parallel due-diligence agents, deterministic zoning-envelope and pro forma calculators, scenario massing that morphs, and an investment committee that challenges its own assumptions. Model calls are simulated; routing and cost telemetry are real.",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#03050a" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
