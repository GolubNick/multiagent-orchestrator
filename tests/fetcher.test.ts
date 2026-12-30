import assert from "node:assert/strict";
import { test } from "node:test";
import { extractUrls, htmlToText } from "../src/fetcher.js";

test("htmlToText removes scripts/styles/comments and decodes entities", () => {
  const html =
    '<html><head><style>.a{color:red}</style><script>alert(1)</script></head>' +
    '<body><!-- hidden --><h1>Hello &amp; welcome</h1><p>Price &lt; 10&nbsp;$</p></body></html>';
  assert.equal(htmlToText(html), "Hello & welcome Price < 10 $");
});

test("extractUrls returns unique URLs", () => {
  const urls = extractUrls("Open https://a.test/x and http://b.test/y, then https://a.test/x again");
  assert.deepEqual(urls, ["https://a.test/x", "http://b.test/y"]);
});
