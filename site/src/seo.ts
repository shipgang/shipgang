// schema.org data. Every value comes from site.ts, release.ts or the page itself: nothing here may claim more.
import { isPublic, release as current, type Release } from "./release.ts";
import { absolute, site } from "./site.ts";

type Node = Record<string, unknown>;
const graph = (...nodes: Node[]) => ({ "@context": "https://schema.org", "@graph": nodes });

const website: Node = {
  "@type": "WebSite",
  "@id": absolute("/#website"),
  name: site.name,
  url: absolute("/"),
  description: site.description,
  inLanguage: "en",
};

function software(release: Release = current): Node {
  return {
    "@type": "SoftwareApplication",
    name: site.name,
    description: site.description,
    url: absolute("/"),
    applicationCategory: "DeveloperApplication",
    operatingSystem: "macOS, Linux",
    softwareVersion: site.version,
    // No download, licence or source address exists until the source is published.
    ...(isPublic(release) && { license: `https://spdx.org/licenses/${release.licence}.html`, sameAs: release.repository }),
  };
}

/** The home page: the site name Google shows, and what ShipGang is. */
export const homeStructuredData = (release: Release = current) => graph(website, software(release));

/** ShipGang › Docs › page, with the names the header, footer and heading show. */
export function docsStructuredData(path: string, title: string) {
  const crumbs: Array<[string, string]> = [[site.name, "/"], ["Docs", "/docs/"]];
  if (path !== "/docs/") crumbs.push([title, path]);
  return graph({
    "@type": "BreadcrumbList",
    itemListElement: crumbs.map(([name, at], i) => ({ "@type": "ListItem", position: i + 1, name, item: absolute(at) })),
  });
}
