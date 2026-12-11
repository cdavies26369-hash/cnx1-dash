/* Phone dashboard: fetch the locked data file and unlock it on this phone with your password.
   Matches monitor/vault.py: PBKDF2-SHA256 -> HMAC-SHA256 counter stream + HMAC-SHA256 tag, zlib inside. */
(() => {
  "use strict";
  const STORE = "cnx1_pw";
  const $ = (id) => document.getElementById(id);
  const enc = new TextEncoder();
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

  class WrongPassword extends Error {}

  async function unlock(box, password) {
    const salt = b64(box.salt), nonce = b64(box.nonce), ct = b64(box.ct), tag = b64(box.tag);
    const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = new Uint8Array(await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations: box.iter }, base, 512));
    const hmacKey = (raw) => crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    const encKey = await hmacKey(bits.slice(0, 32));
    const macKey = await hmacKey(bits.slice(32, 64));

    const signed = new Uint8Array(nonce.length + ct.length);
    signed.set(nonce); signed.set(ct, nonce.length);
    if (!(await crypto.subtle.verify("HMAC", macKey, tag, signed))) throw new WrongPassword("wrong password");

    const blocks = Math.ceil(ct.length / 32);
    const jobs = [];
    for (let i = 0; i < blocks; i++) {
      const msg = new Uint8Array(nonce.length + 4);
      msg.set(nonce);
      new DataView(msg.buffer).setUint32(nonce.length, i, false);
      jobs.push(crypto.subtle.sign("HMAC", encKey, msg));
    }
    const stream = await Promise.all(jobs);
    const raw = new Uint8Array(ct.length);
    for (let i = 0; i < ct.length; i++) raw[i] = ct[i] ^ new Uint8Array(stream[i >> 5])[i & 31];

    const text = await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate"))).text();
    return JSON.parse(text);
  }

  function showGate(message) {
    document.body.classList.add("locked");
    $("gate").hidden = false;
    $("gate-msg").textContent = message || "";
    setTimeout(() => $("gate-pw").focus(), 50);
  }

  window.CNX1_PHONE = {
    async load() {
      const r = await fetch("data.json?t=" + Date.now(), { cache: "no-store" });
      if (!r.ok) throw new Error(`Couldn't load the latest data (error ${r.status}). Try again in a minute.`);
      const box = await r.json();
      const pw = localStorage.getItem(STORE);
      if (!pw) { showGate(); return null; }
      try {
        return await unlock(box, pw);
      } catch (e) {
        if (e instanceof WrongPassword) {
          localStorage.removeItem(STORE);
          showGate("That password didn't work. Please try again.");
          return null;
        }
        throw e;
      }
    },
  };

  document.addEventListener("DOMContentLoaded", () => {
    $("gate-form").addEventListener("submit", (ev) => {
      ev.preventDefault();
      const pw = $("gate-pw").value.trim().toLowerCase();
      if (!pw) return;
      localStorage.setItem(STORE, pw);
      document.body.classList.remove("locked");
      $("gate").hidden = true;
      $("gate-pw").value = "";
      if (window.CNX1_APP) window.CNX1_APP.reload();
    });
    $("btn-forget").addEventListener("click", () => {
      if (!confirm("Forget the password on this phone? You'll need to type it again next time.")) return;
      localStorage.removeItem(STORE);
      location.reload();
    });
  });
})();
