import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareHtml } from "../src/mail/html.js";
import { isPrivate, safeFetch } from "../src/mail/safeFetch.js";
import { htmlToText } from "../src/mail/text.js";

const prep = (h: string, images = true) => prepareHtml(h, { id: 7, inline: [{ cid: "logo@x", part: "2" }], images });

test("scripts, handlers and dangerous links go", () => {
  for (const h of [
    `<script>alert(1)</script>`,
    `<scr<script></script>ipt>alert(1)</script>`,
    `<img/src="x"/onerror=alert(1)>`,
    `<svg><a xlink:href="javascript:alert(1)">x</a></svg>`,
    `<iframe src="https://evil.example"></iframe>`,
    `<a href="java\tscript:alert(1)">x</a>`,
    `<a href="&#106;avascript:alert(1)">x</a>`,
    `<form action="https://evil.example"><input name=a></form>`,
    `<base href="https://evil.example/">`,
    `<meta http-equiv="refresh" content="0;url=https://evil.example">`,
    `<div onclick = "alert(1)">x</div>`,
  ]) {
    const { html } = prep(h);
    assert.doesNotMatch(html, /<script|onerror|onclick|javascript:|<iframe|<form|<base|<meta|<svg/i, h);
  }
});

test("pictures go through the proxy, embedded ones to their part, trackers disappear", () => {
  const h = `<img src="https://a.example/x.png?a=1&amp;b=2" srcset="https://a.example/2x.png 2x" alt="Hi"><img src="cid:logo@x"><img src="https://t.example/o.gif" width="1" height="1"><img src="https://x.list-manage.com/o.gif">`;
  const r = prep(h);
  assert.match(r.html, /src="\/api\/mail\/image\?u=https%3A%2F%2Fa\.example%2Fx\.png%3Fa%3D1%26b%3D2"/);
  assert.match(r.html, /src="\/api\/mail\/messages\/7\/parts\/2\?inline=1"/);
  assert.doesNotMatch(r.html, /srcset|t\.example|list-manage/);
  assert.equal(r.trackers, 2);
  const off = prep(h, false);
  assert.equal(off.blocked, 1);
  assert.match(off.html, /data-gone="1"/);
});

test("styles keep working, remote fonts and imports go", () => {
  const r = prep(`<html><head><title>T</title><style>@import url("https://f.example/a.css"); .a{color:red;background:url('https://a.example/b.png')} @font-face{font-family:x;src:url(https://f.example/f.woff)}</style></head><body bgcolor="#fff"><p class="a" style="background:url(&quot;https://a.example/c.png&quot;);color:blue">Hallo &amp; tsch&uuml;ss&nbsp;1 &lt; 2</p></body></html>`);
  assert.doesNotMatch(r.styles, /f\.example|@import|@font-face/);
  assert.match(r.styles, /\.a\{color:red;background:url\("\/api\/mail\/image/);
  assert.equal(r.html, `<p class="a" style="background:url(&quot;/api/mail/image?u=https%3A%2F%2Fa.example%2Fc.png&quot;);color:blue">Hallo &amp; tschüss&nbsp;1 &lt; 2</p>`);
});

test("a head that is never closed does not swallow the mail", () => {
  assert.match(prep(`<head><meta charset=utf-8><p>Text</p>`).html, /<p>Text<\/p>/);
});

test("misleading links are marked", () => {
  const r = prep(`<a href="https://evil.example/login">www.paypal.com</a> <a href="https://www.paypal.com/x">paypal.com</a> <a title="old" href="https://evil.example">paypal.com</a>`);
  assert.deepEqual(r.misleading.map((x) => x.target), ["evil.example", "evil.example"]);
  assert.equal(r.html.match(/data-photon-warn/g)?.length, 2);
  assert.doesNotMatch(r.html, /title="old"/);
});

test("crafted mails do not keep the server busy", () => {
  for (const unit of ["<svg ", "<img ", "<!--", "<a x>", "url(x", "<style>", "<div>", "</p>", "<table><tr><td>", '<p style="url(', " ", "\r"]) {
    const h = unit.repeat(Math.ceil(1_000_000 / unit.length));
    const t = performance.now();
    prep(h);
    prep(`<p style="background:${h.replace(/"/g, "'")}">`);
    prep(`<style>${h}`);
    htmlToText(h);
    const ms = performance.now() - t;
    assert.ok(ms < 1500, `${JSON.stringify(unit)}: ${ms.toFixed(0)} ms`);
  }
});

test("plain text from HTML", () => {
  assert.equal(htmlToText(`<head><title>x</title><style>p{}</style></head><body><p>Hallo&nbsp;Welt</p><ul><li>eins</li><li>zwei</li></ul>a<br>b &euro; &copy;</body>`), "Hallo Welt\n• eins\n• zwei\na\nb € ©");
});

test("only public addresses", async () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.178.1", "172.20.0.1", "169.254.169.254", "100.64.1.1", "0.0.0.0", "::1", "::", "fd00::1", "fe80::1", "febf::1", "::ffff:127.0.0.1", "::ffff:c0a8:b201", "64:ff9b::7f00:1", "quatsch"]) assert.ok(isPrivate(ip), ip);
  for (const ip of ["1.1.1.1", "93.184.216.34", "2606:4700:4700::1111", "::ffff:1.1.1.1"]) assert.ok(!isPrivate(ip), ip);
  for (const u of ["http://127.0.0.1:1/", "http://[::1]/", "http://localhost/", "http://2130706433/", "http://[::ffff:7f00:1]/", "file:///etc/passwd"]) await assert.rejects(safeFetch(u, { maxBytes: 10 }), (e: Error) => /forbidden/.test(e.message), u);
});
