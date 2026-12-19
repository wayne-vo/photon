import { chromium, devices } from "playwright-core";
const B = "http://localhost:3300";
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome" });
const errs = [];
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: "en-US", timezoneId: "Europe/Berlin" });
const p = await ctx.newPage(); p.on("pageerror", (e) => errs.push(e.message));
await p.goto(B); await p.locator("input").nth(0).fill("alex"); await p.locator('input[type="password"]').fill("demo-demo-123"); await p.keyboard.press("Enter");
await p.waitForTimeout(2500);
const api = (path, method, body) => p.evaluate(([path, method, body]) => fetch("/api" + path, { method, headers: { "content-type": "application/json", "x-photon": "1" }, body: JSON.stringify(body) }).then((r) => r.json()), [path, method, body]);
const mailId = async (subj) => (await p.evaluate((s) => fetch("/api/mail/list?box=inbox&area=all").then((r) => r.json()).then((d) => d.messages.find((m) => m.subject.includes(s))?.id), subj));
// sidebar: mailboxes order + scope iCloud
await p.evaluate(() => { localStorage.setItem("photon.mail.account", "1"); localStorage.setItem("photon.nav.mailOpen", "1"); });
const lena = await mailId("Hike"), bill = await mailId("invoice for December");
console.log("ids", lena, bill);
await p.goto(`${B}/m/inbox/${lena}`); await p.waitForTimeout(3000);
const sum = p.getByRole("button", { name: /Summar/i }).first();
if (!(await p.getByText("Lena suggests").count()) && (await sum.count())) { await sum.click(); await p.waitForTimeout(2500); }
await p.mouse.move(1200, 880);
await p.screenshot({ path: "desktop-light.png" });
await api("/me", "PATCH", { theme: "dark" });
await p.goto(`${B}/m/inbox/${bill}`); await p.waitForTimeout(3000);
await p.screenshot({ path: "desktop-dark.png" });
await api("/me", "PATCH", { theme: "light" });
// Claude + Paperless
await p.goto(`${B}/claude`); await p.waitForTimeout(1500);
await p.locator("textarea").first().fill("Check the mails of the last 30 days for PDFs worth keeping and file them in Paperless");
await p.keyboard.press("Enter"); await p.waitForTimeout(5000);
await p.screenshot({ path: "claude-paperless.png" });
// sidebar settings with icon picker
await p.goto(`${B}/settings/navigation`); await p.waitForTimeout(1500);
await p.screenshot({ path: "sidebar-settings.png" });
await p.locator('main button[title="Change symbol …"]').first().click(); await p.waitForTimeout(700);
await p.screenshot({ path: "icon-picker.png" });
// phone
const st = await ctx.storageState();
for (const theme of ["light", "dark"]) {
  await api("/me", "PATCH", { theme });
  const ph = await b.newContext({ ...devices["iPhone 15 Pro"], storageState: st, locale: "en-US", timezoneId: "Europe/Berlin" });
  const q = await ph.newPage(); q.on("pageerror", (e) => errs.push(e.message));
  await q.goto(B + "/"); await q.waitForTimeout(2500);
  await q.screenshot({ path: `phone-list${theme === "dark" ? "-dark" : ""}.png` });
  if (theme === "light") {
    await q.goto(`${B}/m/inbox/${lena}`); await q.waitForTimeout(2500);
    await q.screenshot({ path: "phone-reader.png" });
    await q.goto(`${B}/mailboxes`); await q.waitForTimeout(1500);
    await q.screenshot({ path: "phone-mailboxes.png" });
    const us = await q.evaluate(() => getComputedStyle(document.getElementById("tabbar")).webkitUserSelect || getComputedStyle(document.getElementById("tabbar")).userSelect);
    console.log("tabbar user-select", us);
  }
  await ph.close();
}
await api("/me", "PATCH", { theme: "light" });
console.log("errors", errs);
await b.close();
