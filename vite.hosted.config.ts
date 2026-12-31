import { defineConfig, type Plugin } from "vite";
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/**
 * The build the project server hands out: the same page, started by the list of
 * projects instead of by a drawing of one's own.
 */
function hostedPage(): Plugin {
  const own = 'src="./src/main.ts"';
  const editor = '<div id="app" class="shell">';
  return {
    name: "harness-hosted-page",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        for (const part of [own, editor]) {
          if (!html.includes(part)) throw new Error(`index.html: there is no ${part} any more`);
        }
        return (
          html
            .replace(own, 'src="/src/hosted/start.ts"')
            // there is nothing in it until a project is open
            .replace(editor, '<div id="app" class="shell" hidden>')
            // an installed copy would open without the server, which is where the drawings are
            .replace(/\s*<link rel="manifest"[^>]*>/, "")
        );
      },
    },
    async closeBundle() {
      // kept by a browser, the app would go on running after an update of the server
      for (const name of ["sw.js", "manifest.webmanifest"]) {
        await rm(fileURLToPath(new URL(`./dist-hosted/${name}`, import.meta.url)), { force: true });
      }
    },
  };
}

export default defineConfig({
  // a project is at /p/<id>, one folder down from the assets
  base: "/",
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  plugins: [hostedPage()],
  build: {
    target: "es2022",
    outDir: "dist-hosted",
    sourcemap: false,
    chunkSizeWarningLimit: 700,
  },
});
