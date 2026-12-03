/**
 * Reads the collar camera's MJPEG stream inside a (hidden) WebView and posts each newest
 * JPEG frame to React Native as a data URL. Used by the live camera view and by the on-phone
 * detector. Pure strings (no React Native imports).
 */

/** "http://172.20.10.2:81/stream" -> "http://172.20.10.2:81/" */
export function originOf(url: string): string {
  const match = /^https?:\/\/[^/]+/i.exec(url);
  return match ? `${match[0]}/` : url;
}

/**
 * The ESP32 sends MJPEG (multipart JPEG frames). React Native cannot read a streaming
 * response, so a hidden WebView reads it with fetch, cuts out each JPEG by its
 * Content-Length, and posts it to the app as a data URL; the app draws it with <Image>.
 * (The WebView itself is not shown: on iOS it ran but painted nothing.) Only the newest
 * frame is kept: while one is being sent, newer ones replace it, so the view never lags.
 */
export function streamHtml(url: string): string {
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;background:#000}</style></head><body>
<script>
(function () {
  var state = '';
  function report(next) {
    if (next !== state) { state = next; window.ReactNativeWebView.postMessage(next); }
  }
  function fail(detail) {
    if (state !== 'live') window.ReactNativeWebView.postMessage('error:' + detail);
    report('stopped');
  }
  var received = 0;
  var buf = new Uint8Array(0);
  var pending = null, sending = false;
  var decoder = new TextDecoder();

  function showNext() {
    if (!pending || sending) return;
    var frame = pending;
    pending = null;
    sending = true;
    var reader = new FileReader();
    reader.onloadend = function () {
      if (typeof reader.result === 'string') {
        window.ReactNativeWebView.postMessage('frame:' + reader.result);
        report('live');
      }
      // A short gap lets the app draw before the next frame; newer frames replace pending.
      setTimeout(function () { sending = false; showNext(); }, 30);
    };
    reader.readAsDataURL(new Blob([frame], { type: 'image/jpeg' }));
  }

  function headerEnd(a) {
    for (var i = 0; i + 3 < a.length; i++) {
      if (a[i] === 13 && a[i + 1] === 10 && a[i + 2] === 13 && a[i + 3] === 10) return i;
    }
    return -1;
  }

  // Frames that arrived from the camera in the last second, so the app can show the rate.
  var arrived = 0;
  setInterval(function () {
    window.ReactNativeWebView.postMessage('stat:' + arrived);
    arrived = 0;
  }, 1000);

  function parse() {
    for (;;) {
      var end = headerEnd(buf);
      if (end < 0) return;
      var match = /content-length:\\s*(\\d+)/i.exec(decoder.decode(buf.subarray(0, end)));
      var start = end + 4;
      if (!match) { buf = buf.slice(start); continue; }
      var length = Number(match[1]);
      if (buf.length < start + length) return;
      pending = buf.slice(start, start + length);  // Replaces any frame not yet shown.
      buf = buf.slice(start + length);
      arrived++;
      showNext();
    }
  }

  // raw=1 asks the camera to label the stream as plain binary: iOS splits a
  // multipart/x-mixed-replace response into separate responses and fetch() then stalls.
  // Older firmware ignores it and still sends multipart, which this parser also reads.
  fetch(${JSON.stringify(url + (url.includes('?') ? '&' : '?') + 'raw=1')}, { cache: 'no-store' })
    .then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      if (!response.body) throw new Error('this WebView cannot read streams');
      var reader = response.body.getReader();
      function pump() {
        return reader.read().then(function (chunk) {
          if (chunk.done) { fail('camera closed the stream after ' + received + ' bytes'); return; }
          received += chunk.value.length;
          var joined = new Uint8Array(buf.length + chunk.value.length);
          joined.set(buf);
          joined.set(chunk.value, buf.length);
          buf = joined;
          parse();
          return pump();
        });
      }
      return pump();
    })
    .catch(function (err) { fail(String((err && err.message) || err)); });

  // No picture after 8 s counts as stopped; a later frame still switches back to live.
  setTimeout(function () {
    if (state !== 'live') fail(received ? received + ' bytes arrived but no picture decoded' : 'no data after 8 s');
  }, 8000);
})();
</script></body></html>`;
}
