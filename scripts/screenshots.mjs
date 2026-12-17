// Captures README screenshots from a running stack with puppeteer-core and an installed Chromium browser
// (Microsoft Edge by default; nothing is downloaded).
//
//   node scripts/screenshots.mjs [baseUrl]        default http://localhost:8202
//   BROWSER_PATH=/path/to/chrome node scripts/screenshots.mjs
//   ADMIN_EMAIL=... ADMIN_PASSWORD=... for the admin shots (defaults: the compose demo login)

import { mkdir } from "node:fs/promises";
import puppeteer from "puppeteer-core";

const BASE = (process.argv[2] || "http://localhost:8202").replace(/\/$/, "");
const OUT = new URL("../docs/screenshots/", import.meta.url);
const BROWSER = process.env.BROWSER_PATH || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const EMAIL = process.env.ADMIN_EMAIL || "admin@brightpath.example";
const PASSWORD = process.env.ADMIN_PASSWORD || "brightpath-demo-2027";

await mkdir(OUT, { recursive: true });
const browser = await puppeteer.launch({ executablePath: BROWSER, headless: true, args: ["--no-first-run", "--hide-scrollbars"] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function shot(page, name) {
  await page.screenshot({ path: new URL(name, OUT).pathname.replace(/^\/([A-Za-z]:)/, "$1") });
  console.log("saved", name);
}

// Helpers that reach into the widget's shadow root.
const inWidget = (page, fn, ...args) =>
  page.evaluate((src, a) => new Function("root", "args", src)(document.querySelector("course-chat").shadowRoot, a), fn, args);
async function waitIdle(page) {
  // A reply is finished when the typing dots are gone and the send button is enabled again (or locked by the gate).
  for (let i = 0; i < 1200; i++) {
    const busy = await inWidget(page, "return !!root.querySelector('.typing')");
    if (!busy) return sleep(300);
    await sleep(100);
  }
}
async function ask(page, text) {
  await inWidget(page, `
    var t = root.querySelector('textarea'); t.value = args[0];
    t.dispatchEvent(new Event('input')); root.querySelector('form.send').requestSubmit();`, text);
  await sleep(300);
  await waitIdle(page);
}

try {
  // ---------- widget on the demo page (desktop) ----------
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 820, deviceScaleFactor: 1 });
  await page.goto(BASE + "/", { waitUntil: "networkidle2", timeout: 90000 });
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.reload({ waitUntil: "networkidle2", timeout: 90000 });
  await sleep(9000); // the welcome teaser shows after 8 s
  await shot(page, "01-launcher-and-welcome-teaser.png");

  await inWidget(page, "root.querySelector('.robot').click()");
  await sleep(900);
  await shot(page, "02-chat-open-welcome.png");

  await inWidget(page, "Array.from(root.querySelectorAll('.log .chip'))[0].click()");
  await sleep(400);
  await waitIdle(page);
  await shot(page, "03-first-answer-then-contact-step.png");

  await inWidget(page, `
    var f = root.querySelector('.gate form');
    f.elements.namedItem('name').value = 'Asha Verma';
    f.elements.namedItem('cc').value = '+91';
    f.elements.namedItem('phone').value = '9123456780';
    f.requestSubmit();`);
  await sleep(800);
  await ask(page, "I'm a Java developer with 3 years of experience and I want to build AI agents. Which course should I take?");
  await shot(page, "04-recommendation-with-course-cards.png");

  await ask(page, "What are the fees for the AI Engineer course?");
  await shot(page, "05-fees-answer-and-feedback-buttons.png");

  await ask(page, "I want to talk to a person");
  await inWidget(page, "var b = Array.from(root.querySelectorAll('.cb')).pop(); b && b.click();");
  await sleep(500);
  await inWidget(page, "var l = root.querySelector('.log'); l.scrollTop = l.scrollHeight;");
  await shot(page, "06-contact-card-and-callback-form.png");

  await ask(page, "I want to enrol in the Data Analyst course");
  await shot(page, "07-enrolment-box.png");

  // ---------- course page greeting ----------
  const course = await browser.newPage();
  await course.setViewport({ width: 1280, height: 820 });
  await course.goto(BASE + "/courses/ai-engineer-course", { waitUntil: "networkidle2", timeout: 90000 });
  await course.evaluate(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem("bp-chat-v2-welcomed", "true"); });
  await course.reload({ waitUntil: "networkidle2", timeout: 90000 });
  await inWidget(course, "root.querySelector('.robot').click()");
  await sleep(900);
  await shot(course, "08-course-page-greeting.png");

  // ---------- mobile ----------
  const mobile = await browser.newPage();
  await mobile.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await mobile.goto(BASE + "/", { waitUntil: "networkidle2", timeout: 90000 });
  await mobile.evaluate(() => { localStorage.clear(); localStorage.setItem("bp-chat-v2-welcomed", "true"); });
  await mobile.reload({ waitUntil: "networkidle2", timeout: 90000 });
  await inWidget(mobile, "root.querySelector('.robot').click()");
  await sleep(700);
  await ask(mobile, "Are classes live or recorded?");
  await shot(mobile, "09-mobile.png");

  // ---------- admin ----------
  const admin = await browser.newPage();
  await admin.setViewport({ width: 1366, height: 860 });
  await admin.goto(BASE + "/admin/", { waitUntil: "networkidle2", timeout: 90000 });
  await sleep(400);
  await shot(admin, "10-admin-sign-in.png");
  await admin.type("#login-form [name=email]", EMAIL);
  await admin.type("#login-form [name=password]", PASSWORD);
  await admin.click("#login-form button");
  await admin.waitForSelector("#stats .stat");
  await sleep(500);
  await shot(admin, "11-admin-overview.png");
  await admin.click('[data-tab="leads"]');
  await admin.waitForSelector("#leads-rows tr");
  await sleep(400);
  await shot(admin, "12-admin-leads.png");
  await admin.click('[data-tab="conversations"]');
  await admin.waitForSelector("#conv-list li[data-id]");
  await admin.click("#conv-list li[data-id]");
  await admin.waitForSelector("#conv-detail .bubbles");
  await sleep(400);
  await shot(admin, "13-admin-conversation.png");
  await admin.click('[data-tab="feedback"]');
  await admin.waitForSelector("#fb-rows tr");
  await sleep(300);
  await shot(admin, "14-admin-feedback.png");
} finally {
  await browser.close();
}
