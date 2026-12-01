// Shows a build time in the visitor's own time zone. The page is built on a server and cannot
// know that zone, so it ships the UTC time and this rewrites it; without script, UTC stays.
// The format matches the page's UTC dates ("24 Nov 2026, 11:12 CET"); only the zone changes.
// A time marked data-age also gets its age ("10 hours ago"): the page can be hours old when
// GitHub delays its scheduled rebuild, and only the visitor's clock can tell.
(function () {
  function age(ms) {
    var min = Math.floor(ms / 60000);
    if (min < 1) return 'just now';
    if (min < 60) return min + (min === 1 ? ' minute ago' : ' minutes ago');
    var h = Math.floor(min / 60);
    if (h < 48) return h + (h === 1 ? ' hour ago' : ' hours ago');
    return Math.floor(h / 24) + ' days ago';
  }
  document.addEventListener('DOMContentLoaded', function () {
    var nodes = document.querySelectorAll('time[data-local]');
    for (var i = 0; i < nodes.length; i++) {
      var t = Date.parse(nodes[i].getAttribute('datetime') || '');
      if (isNaN(t)) continue;
      try {
        nodes[i].textContent = new Date(t).toLocaleString('en-GB', {
          day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
        });
      } catch (e) { /* an old browser without Intl options: keep the UTC time */ }
      // A clock behind the build time shows no age rather than a negative one.
      var ms = Date.now() - t;
      if (nodes[i].hasAttribute('data-age') && ms >= 0) {
        nodes[i].parentNode.insertBefore(document.createTextNode(' (' + age(ms) + ')'), nodes[i].nextSibling);
      }
    }
  });
})();
