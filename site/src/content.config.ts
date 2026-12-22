import { docsLoader } from "@astrojs/starlight/loaders";
import { docsSchema } from "@astrojs/starlight/schema";
import { defineCollection } from "astro:content";
import { z } from "astro/zod";

export const collections = {
  // Every page needs its own description for search results and shared links.
  docs: defineCollection({ loader: docsLoader(), schema: docsSchema({ extend: z.object({ description: z.string().min(1) }) }) }),
};
