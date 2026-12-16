// Builds the bookmarklet with this server's own address (kept out of inline script for the CSP).
(function () {
  var base = location.origin + "/";
  document.getElementById("bm").href =
    "javascript:(function(){var s=document.createElement('script');s.src='" + base +
    "preview.js?v='+Date.now();document.body.appendChild(s);})();";
})();
