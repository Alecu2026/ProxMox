import type { MetadataRoute } from "next";

/** Manifestul PWA: cu el, pe telefon apare „Adaugă pe ecranul principal / Instalează aplicația” și se deschide ca aplicație separată. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Proxmox Monitor",
    short_name: "Proxmox",
    description: "Monitorizare centralizată pentru mașinile virtuale Proxmox: CPU, RAM, disc, alerte și jurnale.",
    lang: "ro",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#111110",
    theme_color: "#1f66bf",
    categories: ["utilities", "productivity"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
