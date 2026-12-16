/*
 * Preview loader for demos: run on the brand's website (via the bookmark on /demo.html) to hide any
 * existing chat widget and load the course-advisor widget, in this browser tab only. Nothing on the site
 * changes; visitors still see the live site.
 */
(function () {
  var BASE = (document.currentScript && new URL(".", document.currentScript.src).href) || "/";
  if (location.hostname.replace(/^www\./, "") !== "{{brand.domain}}") {
    alert("Open {{brand.domain}} first, then click the bookmark.");
    return;
  }
  if (window.__courseChatWidget) return;

  // Hide common third-party chat widgets for this page view.
  var style = document.createElement("style");
  style.textContent = "#tidio-chat,#tidio-chat-iframe,iframe[title*='chat' i],#intercom-container,.intercom-lightweight-app," +
    "#crisp-chatbox,#hubspot-messages-iframe-container{display:none!important}";
  document.head.appendChild(style);

  var s = document.createElement("script");
  s.src = BASE + "widget.js?v=" + Date.now();
  document.body.appendChild(s);
})();
