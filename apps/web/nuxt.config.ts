import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import glsl from "vite-plugin-glsl";
import tailwindcss from "@tailwindcss/vite";
import { twSourcesPlugin } from "./build/tw-sources-plugin";

const coreSrc = resolve(dirname(fileURLToPath(import.meta.url)), "../../packages/core/src");

const appDir = dirname(fileURLToPath(import.meta.url));

export default defineNuxtConfig({
  devtools: { enabled: false },
  css: ["~/assets/css/app.css"],
  compatibilityDate: "latest",
  ssr: true,
  routeRules: {
    // The dashboard is behind login anyway; serving it as an SPA shell makes
    // GET / return 200 for anonymous requests (platform healthchecks probe /
    // and only accept 2xx — the SSR auth redirect was a 302). The auth
    // middleware still redirects logged-out visitors client-side.
    "/": { ssr: false },
  },
  future: { compatibilityVersion: 4 },
  fonts: {
    experimental: { disableLocalFallbacks: true },
    // Text layers rasterize with these on a canvas, so they must be loaded globally (not only when CSS uses them).
    families: [
      { name: "Geist", global: true, weights: ["100 900"] },
      { name: "Geist Mono", global: true, weights: ["100 900"] },
    ],
  },
  build: {
    transpile: ["@shader-lab/core"],
  },
  vite: {
    plugins: [
      tailwindcss(),
      glsl(),
      // Tailwind sources for project components (compiled in the browser).
      twSourcesPlugin({
        entry: resolve(appDir, "app/assets/css/app.css"),
        aliases: {},
      }),
    ],
    resolve: {
      alias: {
        "@shader-lab/core/server": resolve(coreSrc, "server.ts"),
        "@shader-lab/core": resolve(coreSrc, "index.ts"),
      },
    },
    optimizeDeps: {
      include: ["@heroicons/vue/16/solid", "reka-ui"],
      exclude: ["@shader-lab/core", "@shader-lab/core/server"],
    },
    ssr: {
      noExternal: ["@shader-lab/core"],
    },
  },
  nitro: {
    externals: {
      external: ["gl", "@napi-rs/canvas"],
      // Project components compile at runtime (server/utils/project-components.ts).
      traceInclude: [createRequire(import.meta.url).resolve("@vue/compiler-sfc")],
    },
    rollupConfig: {
      plugins: [glsl()],
    },
  },
  app: {
    head: {
      title: "Shader Lab",
      link: [
        { rel: "icon", type: "image/png", href: "/favicon.png" },
      ],
      meta: [
        { name: "description", content: "Shader experiments playground" },
        { property: "og:type", content: "website" },
        { property: "og:site_name", content: "Shader Lab" },
        { property: "og:url", content: "https://shader.zeitwork.com" },
        { name: "twitter:site", content: "@zeitwork" },
      ],
    },
  },
  // Tailwind (vite plugin below), fonts and VueUse were the Dokedu UI layer's; Shader Lab sets them up itself now.
  modules: ["nuxt-auth-utils", "@vueuse/nuxt", "@nuxt/fonts"],
  runtimeConfig: {
    oauth: {
      google: {
        clientId: "",
        clientSecret: "",
      },
    },
    aws: {
      region: "us-east-1",
      accessKeyId: "",
      secretAccessKey: "",
      s3Bucket: "shader-lab",
      s3Endpoint: "",
    },
  },
});
