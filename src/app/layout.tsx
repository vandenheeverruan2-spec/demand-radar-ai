import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Demand Radar AI",
  description: "Global demand intelligence and deal execution workspace.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
