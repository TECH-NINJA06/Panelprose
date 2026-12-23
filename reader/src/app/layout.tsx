import type { Metadata, Viewport } from "next";
import { Bangers, Inter, JetBrains_Mono, Literata } from "next/font/google";
import "./globals.css";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"], display: "swap" });
const literata = Literata({
  variable: "--font-literata",
  subsets: ["latin"],
  display: "swap",
  style: ["normal", "italic"],
});
const jetbrains = JetBrains_Mono({ variable: "--font-jetbrains", subsets: ["latin"], display: "swap" });
const bangers = Bangers({ variable: "--font-bangers", subsets: ["latin"], weight: "400", display: "swap" });

export const metadata: Metadata = {
  title: "PanelProse",
  description:
    "Read webnovels as a paced, manhwa-style vertical scroll, without changing a word of the text.",
};

export const viewport: Viewport = {
  themeColor: "#0F1115",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${literata.variable} ${jetbrains.variable} ${bangers.variable} h-full antialiased`}
    >
      <body className="min-h-full">{children}</body>
    </html>
  );
}
