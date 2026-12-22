import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import starlightLinksValidator from "starlight-links-validator";
import starlightLlmsTxt from "starlight-llms-txt";
import edge from "./integrations/edge.ts";
import llms from "./integrations/llms.ts";
import docsPages from "./integrations/docs-pages.ts";
import { groups } from "./src/sidebar.ts";
import { absolute, site } from "./src/site.ts";

const sidebar = groups.map(([label, slugs]) => ({ label, items: [...slugs] }));
const image = site.socialImage;

export default defineConfig({
  site: site.url,
  trailingSlash: "always",
  // Starlight would turn on prefetching everywhere; pages here are small and should not need scripts.
  prefetch: false,
  build: { format: "directory", inlineStylesheets: "never" },
  integrations: [
    starlight({
      title: site.name,
      description: site.description,
      disable404Route: true,
      customCss: ["./src/styles/tokens.css", "./src/styles/docs.css", "./src/styles/shell.css"],
      sidebar,
      components: {
        Head: "./src/components/starlight/Head.astro",
        Header: "./src/components/starlight/Header.astro",
        PageFrame: "./src/components/starlight/PageFrame.astro",
        TwoColumnContent: "./src/components/starlight/TwoColumnContent.astro",
        PageTitle: "./src/components/starlight/PageTitle.astro",
        Footer: "./src/components/starlight/Footer.astro",
        // Dark only: no theme switch, no theme script, and no empty preferences row in the phone menu.
        ThemeProvider: "./src/components/starlight/Nothing.astro",
        ThemeSelect: "./src/components/starlight/Nothing.astro",
        MobileMenuFooter: "./src/components/starlight/Nothing.astro",
      },
      expressiveCode: {
        themes: ["starlight-dark"],
        useStarlightDarkModeSwitch: false,
        // A terminal title bar would only repeat that the block is a command.
        defaultProps: { frame: "code" },
        styleOverrides: {
          borderRadius: "10px",
          borderColor: "#304044",
          codeBackground: "#0a1b1e",
          codeFontFamily: "var(--sg-mono)",
          codeFontSize: "0.875rem",
          codeLineHeight: "1.65",
          codePaddingBlock: "1.25rem",
          codePaddingInline: "1.25rem",
          uiFontFamily: "var(--sg-font)",
          frames: {
            editorBackground: "#0a1b1e",
            terminalBackground: "#0a1b1e",
            editorTabBarBackground: "#122326",
            editorActiveTabBackground: "#0a1b1e",
            frameBoxShadowCssValue: "none",
            inlineButtonBackground: "#1a3034",
            inlineButtonForeground: "#dceceb",
            inlineButtonBorder: "#354b4e",
          },
        },
      },
      head: [
        { tag: "meta", attrs: { property: "og:image", content: absolute(image.path) } },
        { tag: "meta", attrs: { property: "og:image:width", content: String(image.width) } },
        { tag: "meta", attrs: { property: "og:image:height", content: String(image.height) } },
        { tag: "meta", attrs: { property: "og:image:alt", content: image.alt } },
        { tag: "meta", attrs: { name: "twitter:image", content: absolute(image.path) } },
      ],
      plugins: [
        starlightLinksValidator({ errorOnInvalidHashes: true, errorOnLocalLinks: true, sameSitePolicy: "validate" }),
        starlightLlmsTxt({
          projectName: site.name,
          description: site.description,
          promote: ["docs"],
          // A frame's grid is a picture in text; llms files keep its description and caption, as the .md copies do.
          customSelectors: { all: [".sg-terminal__screen", ".sl-anchor-link"] },
        }),
      ],
    }),
    docsPages(),
    llms(),
    edge(),
  ],
});
