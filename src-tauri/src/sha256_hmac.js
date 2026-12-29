// __SHA256_HMAC_BEGIN__
// Synchronous SHA-256 + HMAC-SHA256 (hex) for verifying signed
// isolation configs inside the page. The verification key lives
// only in the init-script closure, so page script cannot forge a
// config that weakens blockVoiceCall/geolocation, while native
// updates (signed in Rust with the same process key) still apply.
// Input is ASCII (the config JSON and hex key are ASCII by
// construction). Verified against node:crypto in
// tests/voice-call.test.mjs.
function museDeckSha256Bytes(bytes) {
  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b,
    0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
    0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7,
    0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
    0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152,
    0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
    0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
    0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
    0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f,
    0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  var H = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ];
  var msg = bytes.slice();
  var bitLen = msg.length * 8;
  msg.push(0x80);
  while (msg.length % 64 !== 56) msg.push(0);
  // 64-bit big-endian bit length; configs are far below 2^32 bits.
  msg.push(0, 0, 0, 0);
  msg.push((bitLen >>> 24) & 0xff, (bitLen >>> 16) & 0xff,
           (bitLen >>> 8) & 0xff, bitLen & 0xff);
  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
  var w = new Array(64);
  for (var block = 0; block < msg.length; block += 64) {
    var i;
    for (i = 0; i < 16; i++) {
      var j = block + i * 4;
      w[i] = ((msg[j] << 24) | (msg[j + 1] << 16) |
              (msg[j + 2] << 8) | msg[j + 3]) | 0;
    }
    for (i = 16; i < 64; i++) {
      var s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      var s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    var a = H[0], b = H[1], c = H[2], d = H[3];
    var e = H[4], f = H[5], g = H[6], h = H[7];
    for (i = 0; i < 64; i++) {
      var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      var ch = (e & f) ^ (~e & g);
      var t1 = (h + S1 + ch + K[i] + w[i]) | 0;
      var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      var maj = (a & b) ^ (a & c) ^ (b & c);
      var t2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0;
    H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0;
    H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
  var out = [];
  H.forEach(function (word) {
    out.push((word >>> 24) & 0xff, (word >>> 16) & 0xff,
             (word >>> 8) & 0xff, word & 0xff);
  });
  return out;
}
function museDeckHmacSha256Hex(keyHex, asciiText) {
  var key = [];
  for (var i = 0; i + 1 < keyHex.length; i += 2) {
    key.push(parseInt(keyHex.substr(i, 2), 16));
  }
  if (key.length > 64) key = museDeckSha256Bytes(key);
  while (key.length < 64) key.push(0);
  var inner = key.map(function (b) { return b ^ 0x36; });
  var outer = key.map(function (b) { return b ^ 0x5c; });
  var textBytes = [];
  for (var j = 0; j < asciiText.length; j++) {
    textBytes.push(asciiText.charCodeAt(j) & 0xff);
  }
  var digest = museDeckSha256Bytes(
    outer.concat(museDeckSha256Bytes(inner.concat(textBytes))));
  return digest.map(function (b) {
    return (b < 16 ? '0' : '') + b.toString(16);
  }).join('');
}
// __SHA256_HMAC_END__
