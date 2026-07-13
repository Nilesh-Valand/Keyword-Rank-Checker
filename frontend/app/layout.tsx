import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Keyword App",
  description: "A Next.js frontend for the FastAPI keyword backend",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
