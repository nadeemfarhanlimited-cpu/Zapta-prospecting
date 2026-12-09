import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "Zapta Prospector", description: "B2B prospecting & data extraction" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
