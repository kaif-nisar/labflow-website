/*
 * LFBookingCatalogCache: the booking page's test/panel/package catalog,
 * kept for this browser tab so New Booking can show it at once
 * (stale-while-revalidate: the page always fetches it again right away and
 * swaps in the fresh copy if anything changed).
 *
 * Safety rules
 * - sessionStorage only: the copy dies with the tab and never reaches another
 *   tab, browser profile or the next day's session.
 * - One entry, stamped with its owner (tenant, signed-in user, role, booking
 *   account). A read for any other owner deletes it instead of returning it,
 *   so it can never cross users, tenants or roles.
 * - Cleared on logout (the shells clear sessionStorage; the login page clears
 *   it as well) and whenever this tab saves a change to tests, panels,
 *   packages, prices, rate cards, quick groups or doctors.
 * - Only what was shown can be stale, never what is billed: the server prices
 *   every booking from the database, and the booking page keeps Save disabled
 *   until the fresh catalog has arrived.
 */
(function () {
  "use strict";

  if (window.LFBookingCatalogCache) {
    return;
  }

  var PREFIX = "lf.bookingCatalog.v1:";
  var TTL_MS = 30 * 60 * 1000;
  var MAX_CHARS = 2500000;

  function storage() {
    try {
      return window.sessionStorage;
    } catch (error) {
      return null;
    }
  }

  // FNV-1a, 32 bit: a cheap fingerprint to tell whether a fresh copy changed.
  function hash(text) {
    var value = 0x811c9dc5;
    var source = String(text || "");
    for (var i = 0; i < source.length; i += 1) {
      value ^= source.charCodeAt(i);
      value = (value + ((value << 1) + (value << 4) + (value << 7) + (value << 8) + (value << 24))) >>> 0;
    }
    return source.length.toString(36) + "-" + value.toString(36);
  }

  function keys(store) {
    var out = [];
    for (var i = 0; i < store.length; i += 1) {
      var key = store.key(i);
      if (key && key.indexOf(PREFIX) === 0) out.push(key);
    }
    return out;
  }

  function clear() {
    var store = storage();
    if (!store) return;
    try {
      keys(store).forEach(function (key) {
        store.removeItem(key);
      });
    } catch (error) {}
  }

  function entryKey(owner) {
    return PREFIX + hash(owner);
  }

  function read(owner) {
    var store = storage();
    if (!store || !owner) return null;
    try {
      var raw = store.getItem(entryKey(owner));
      if (!raw) {
        // an entry of somebody else (or another context) must not linger
        if (keys(store).length) clear();
        return null;
      }
      var entry = JSON.parse(raw);
      if (!entry || entry.owner !== owner || typeof entry.text !== "string" || Date.now() - Number(entry.savedAt || 0) > TTL_MS) {
        clear();
        return null;
      }
      return { text: entry.text, hash: entry.hash, savedAt: entry.savedAt };
    } catch (error) {
      clear();
      return null;
    }
  }

  function write(owner, text) {
    var store = storage();
    if (!store || !owner || typeof text !== "string" || text.length > MAX_CHARS) return false;
    var payload = JSON.stringify({ owner: owner, savedAt: Date.now(), hash: hash(text), text: text });
    try {
      clear();
      store.setItem(entryKey(owner), payload);
      return true;
    } catch (error) {
      // quota (e.g. a large screen snapshot): skip caching, never fail the page
      clear();
      return false;
    }
  }

  // Changes saved from any page of this tab make the copy obsolete.
  var MUTATION_PATH = /test|pann|panel|package|price|rate-card|quick-group|assign|doctor|catalog/i;
  var READ_ONLY_PATH = /\/(?:get-|getall|getbooked|getbarcode|search|list|all-doctor)|booking-doctor-catalog|new-booking|editbookingbookedtests|last-booking/i;

  function requestPath(input) {
    var url = typeof input === "string" ? input : (input && input.url) || "";
    try {
      return new URL(url, window.location.href).pathname;
    } catch (error) {
      return String(url);
    }
  }

  function requestMethod(input, init) {
    return String((init && init.method) || (input && typeof input === "object" && input.method) || "GET").toUpperCase();
  }

  if (typeof window.fetch === "function") {
    var originalFetch = window.fetch;
    window.fetch = function catalogAwareFetch(input, init) {
      var result = originalFetch.apply(this, arguments);
      try {
        var method = requestMethod(input, init);
        if (method !== "GET" && method !== "HEAD") {
          var path = requestPath(input);
          if (/\/api\//.test(path) && MUTATION_PATH.test(path) && !READ_ONLY_PATH.test(path)) {
            Promise.resolve(result).then(function (response) {
              if (response && response.ok) clear();
            }, function () {});
          }
        }
      } catch (error) {}
      return result;
    };
  }

  window.LFBookingCatalogCache = {
    read: read,
    write: write,
    clear: clear,
    hash: hash
  };
})();
