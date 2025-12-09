import type { Route } from "./+types/home";
import { MainPage } from "../src/components/pages/MainPage";

const APP_TITLE = "Arena Piedra, Papel o Tijera | Multiplayer v2";
const APP_DESCRIPTION =
  "Crea salas privadas, activa bots inteligentes y compite en partidas de piedra, papel o tijera en tiempo real.";
const APP_URL = "https://rock-paper-and-scissors-nine.vercel.app";
const APP_IMAGE = `${APP_URL}/logo.png`;

export function meta({}: Route.MetaArgs) {
  return [
    { title: APP_TITLE },
    { name: "description", content: APP_DESCRIPTION },
    {
      name: "keywords",
      content:
        "piedra papel tijera, multijugador, firebase, realtime, juegos react, arena rps",
    },
    { name: "author", content: "Arena Piedra, Papel o Tijera" },
    { name: "robots", content: "index,follow" },
    { property: "og:title", content: APP_TITLE },
    { property: "og:description", content: APP_DESCRIPTION },
    { property: "og:url", content: APP_URL },
    { property: "og:type", content: "website" },
    { property: "og:image", content: APP_IMAGE },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: APP_TITLE },
    { name: "twitter:description", content: APP_DESCRIPTION },
    { name: "twitter:image", content: APP_IMAGE },
  ];
}

export const links: Route.LinksFunction = () => [
  { rel: "icon", href: "/logo.png", type: "image/png" },
  { rel: "canonical", href: APP_URL },
];

export default function Home() {
  return <MainPage />;
}
