// Loads and validates config/brand.json: the single place for every brand string, colour, contact,
// course and URL. Swapping the brand means editing this file and the assets under public/brand/.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

const course = z.object({
  handle: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(2),
  kind: z.string().default("Course"),
  price: z.number().nonnegative(),
  compareAt: z.number().nullable().optional(),
  url: z.string().min(1),
  enrolUrl: z.string().optional(),
  image: z.string().nullable().optional(),
  about: z.string().default(""),
});

const dated = z.object({ ends: z.string().datetime(), text: z.string().min(1) });

const schema = z.object({
  name: z.string(),
  shortName: z.string(),
  tagline: z.string(),
  siteUrl: z.url(),
  domain: z.string(),
  logo: z.string(),
  botName: z.string(),
  advisorTitle: z.string(),
  timezone: z.string(),
  timezoneLabel: z.string(),
  locale: z.string(),
  currency: z.object({ code: z.string(), symbol: z.string(), locale: z.string() }),
  notifyEmail: z.email(),
  mailFrom: z.string(),
  contact: z.object({
    whatsapp: z.string().regex(/^\d{6,15}$/),
    primaryTel: z.string(),
    primaryLabel: z.string(),
    primaryRegion: z.string(),
    secondaryTel: z.string().optional().default(""),
    secondaryLabel: z.string().optional().default(""),
    secondaryRegion: z.string().optional().default(""),
    email: z.email(),
  }),
  links: z.record(z.string(), z.string()),
  colors: z.object({
    ink: z.string(),
    accent: z.string(),
    focus: z.string(),
    text: z.string(),
    muted: z.string(),
    panelTop: z.string(),
    panelMid: z.string(),
    panelBottom: z.string(),
    ring: z.array(z.string()).length(4),
  }),
  font: z.object({ family: z.string(), cssUrl: z.string() }),
  widget: z.object({
    storageKey: z.string(),
    defaultCountryCode: z.string(),
    coursePagePattern: z.string(),
    avoidSelector: z.string().optional().default(""),
    launcherTip: z.string(),
    greeting: z.string(),
    heroTitle: z.string(),
    heroText: z.string(),
    chips: z.array(z.tuple([z.string(), z.string()])),
    teasers: z.object({ welcome: z.string(), course: z.string(), exit: z.string() }),
    enrolLabel: z.string(),
  }),
  courses: z.array(course).min(1),
  offers: z.array(dated).default([]),
  webinars: z.array(dated).default([]),
  webinarFooter: z.string().default(""),
  prompt: z.object({ fitGuidance: z.string(), competitors: z.string(), hinglish: z.boolean().default(true) }),
  kbSiteUrl: z.url(),
});

export function loadBrand(file = "config/brand.json") {
  const raw = JSON.parse(readFileSync(resolve(file), "utf8"));
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid brand config (${file}):\n${lines.join("\n")}`);
  }
  const brand = parsed.data;
  brand.courses = brand.courses.map((c) => ({ ...c, enrolUrl: c.enrolUrl || c.url }));
  return Object.freeze(brand);
}

/** The subset of the brand the browser widget needs (no prompt text). */
export function widgetBrand(brand) {
  return {
    name: brand.name,
    shortName: brand.shortName,
    botName: brand.botName,
    siteUrl: brand.siteUrl,
    logo: brand.logo,
    contact: brand.contact,
    colors: brand.colors,
    font: brand.font,
    widget: brand.widget,
  };
}
