// Run with:  npm test      (Node 22.18+ runs the .ts files directly, no build needed)
//
// The shared helpers: UTF-8 / base64 / hex codecs, the "§" marker and the attachment naming
// conventions. The crypto itself is tested in test/v2.mjs against an independent implementation.
import assert from "node:assert/strict";
import { toHex, fromHex } from "../src/crypto/hex.ts";
import { base64Encode, base64Decode } from "../src/crypto/base64.ts";
import { utf8Encode, utf8Decode } from "../src/crypto/utf8.ts";
import { PREFIX, looksEncrypted } from "../src/crypto/v2.ts";
import { encryptedFileName, isEncryptedFileName, originalFileName, makeSizeTag, splitSizeTag } from "../src/crypto/files.ts";

let passed = 0;
const ok = (name) => { passed++; console.log("  ok  " + name); };

// --- primitives -----------------------------------------------------------------------
const samples = ["", "a", "hi there", "éè 日本語", "emoji 🔒😀 mix", "x".repeat(5000)];
for (const s of samples) {
  assert.deepEqual(Buffer.from(utf8Encode(s)), Buffer.from(s, "utf8"));
  assert.equal(utf8Decode(new Uint8Array(Buffer.from(s, "utf8"))), s);
}
for (let n = 0; n < 40; n++) {
  const b = new Uint8Array(n).map((_, i) => (i * 37 + n) & 255);
  assert.equal(base64Encode(b), Buffer.from(b).toString("base64"));
  assert.deepEqual(Buffer.from(base64Decode(Buffer.from(b).toString("base64"))), Buffer.from(b));
}
assert.equal(base64Decode("!!!!"), null);
ok("utf8 + base64 codecs match Node's");

assert.equal(toHex(fromHex("00ff10ab")), "00ff10ab");
assert.equal(fromHex("zz"), null);
ok("hex helpers");

// --- the § marker ---------------------------------------------------------------------
assert.equal(PREFIX, "§");
assert.equal(looksEncrypted("§abc"), true);
assert.equal(looksEncrypted("plain text"), false);
assert.equal(looksEncrypted(""), false);
assert.equal(looksEncrypted(undefined), false);
ok("only messages starting with § count as encrypted");

// --- attachment helpers ---------------------------------------------------------------
assert.equal(encryptedFileName("photo.png"), "photo.enc.png");
assert.equal(encryptedFileName("archive.tar.gz"), "archive.tar.enc.gz");
assert.equal(encryptedFileName("notes"), "notes.enc");
assert.equal(encryptedFileName(""), "file.enc");
assert.equal(isEncryptedFileName("photo.enc.png"), true);
assert.equal(isEncryptedFileName("photo.png"), false);
assert.equal(originalFileName("photo.enc.png"), "photo.png");
assert.equal(originalFileName("notes.enc"), "notes");
assert.deepEqual(splitSizeTag(makeSizeTag(640, 480) + "hey"), { width: 640, height: 480, text: "hey" });
assert.deepEqual(splitSizeTag("no tag"), { width: null, height: null, text: "no tag" });
ok("filename + [sz:W,H] helpers match Aegires' conventions");

console.log(`\nAll ${passed} groups passed.`);
