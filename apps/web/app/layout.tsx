import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "Sales Agent", description: "AI sales agent for Nigerian SMEs" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
