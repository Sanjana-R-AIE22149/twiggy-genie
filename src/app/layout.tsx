import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "Twiggy Genie — AI Food Ordering",
  description: "Dietary-safe AI food ordering assistant with MCP server and strict guardrails",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
