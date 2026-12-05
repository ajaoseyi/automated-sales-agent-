import type { MetadataRoute } from "next";
import { BRAND } from "@/lib/brand";

/**
 * Makes the dashboard installable ("Add to Home Screen"). On iPhone, web push
 * only works once it's installed this way (iOS 16.4+).
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: BRAND,
    short_name: BRAND,
    description: "Your sales agent's chats: reply to customers and get alerts when a chat needs you.",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    background_color: "#F6F3EC",
    theme_color: "#3340B0",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
