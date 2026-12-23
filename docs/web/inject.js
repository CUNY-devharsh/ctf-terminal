/* Runs first in every page that the lab browser shows. The page believes that
   it lives at http://10.0.0.N/…, and it really lives under a long prefix on
   this origin. Requests for files are put right by the service worker. This
   script puts right what the worker cannot see: a link or a form that leads
   to an address that starts with "/", and cookies. */
(function () {
    var me = document.currentScript, prefix = me && me.getAttribute("data-prefix");
    if (!prefix || window.__labBrowser) return;
    window.__labBrowser = prefix;
    var host = me.getAttribute("data-host");                    /* "10.0.0.3" or "10.0.0.3:8080" */

    /* an address as the page wrote it -> the address under the prefix, or null when it needs no change */
    function fix(value) {
        if (typeof value !== "string" || !value) return null;
        var u;
        try { u = new URL(value, document.baseURI); } catch (e) { return null; }
        if (u.protocol === "http:" && /^10\.0\.0\.\d{1,3}$/.test(u.hostname)) {          /* http://10.0.0.N/…, written in full */
            return prefix.replace(/[^/]+$/, u.hostname + ":" + (u.port || 80)) + u.pathname + u.search + u.hash;
        }
        if (u.origin !== location.origin) return null;
        if (u.pathname.indexOf(prefix.replace(/\/[^/]+\/[^/]+$/, "/")) === 0) return null;   /* under the "go/" of this lab browser already */
        return prefix + u.pathname + u.search + u.hash;
    }
    function mend(element, name) {
        var fixed = element.hasAttribute(name) ? fix(element.getAttribute(name)) : null;
        if (fixed) element.setAttribute(name, fixed);
    }
    /* The frame of the lab browser may not replace the lab browser itself, so "_top" and "_parent" must stop at the
       outermost page that came from the machine. This gives the name of the frame that such a target means. */
    function outermost() { var w = window; try { while (w.parent !== w && w.parent.__labBrowser) w = w.parent; } catch (e) { /* not ours */ } return w; }
    function retarget(element) {
        var target = (element.getAttribute("target") || (document.querySelector("base[target]") || { target: "" }).target || "").toLowerCase();
        if (target !== "_top" && target !== "_parent") return;
        var to = target === "_top" ? outermost() : (function () { try { return window.parent.__labBrowser ? window.parent : window; } catch (e) { return window; } })();
        if (to === window) { element.setAttribute("target", "_self"); return; }
        if (!to.name) to.name = "lab-frame-" + Math.random().toString(36).slice(2, 8);
        element.setAttribute("target", to.name);
    }
    document.addEventListener("click", function (event) {
        var a = event.target && event.target.closest ? event.target.closest("a[href], area[href]") : null;
        if (a) { mend(a, "href"); retarget(a); }
    }, true);
    document.addEventListener("submit", function (event) {
        var form = event.target;
        if (form && form.tagName === "FORM") { mend(form, "action"); retarget(form); if (event.submitter) mend(event.submitter, "formaction"); }
    }, true);
    var submit = HTMLFormElement.prototype.submit;
    HTMLFormElement.prototype.submit = function () { mend(this, "action"); retarget(this); return submit.apply(this, arguments); };
    var open = window.open;
    window.open = function (address) { var args = Array.prototype.slice.call(arguments); var fixed = fix(String(address || "")); if (fixed) args[0] = fixed; return open.apply(window, args); };

    /* A cookie that the page sets for "/" would be a cookie of the whole origin. Keep it to this machine. */
    var cookie = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
    if (cookie && cookie.set) {
        Object.defineProperty(document, "cookie", {
            configurable: true,
            get: function () { return cookie.get.call(document); },
            set: function (value) {
                var text = String(value), path = /;\s*path=([^;]*)/i.exec(text), wanted = path ? path[1].trim() : "";
                text = text.replace(/;\s*path=[^;]*/i, "").replace(/;\s*domain=[^;]*/i, "").replace(/;\s*secure\b/i, "");
                cookie.set.call(document, text + "; path=" + prefix + (wanted.charAt(0) === "/" && wanted !== "/" ? wanted : "/"));
            }
        });
    }
})();
