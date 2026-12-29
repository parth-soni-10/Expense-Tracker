/* Shared DOM helper for the standalone UI kits.
 * Loaded before inline-table.js and transaction-list.js by index.html so both
 * build the same nodes without importing app.js. */
(function (global) {
  'use strict';

  function el(tag, cls, text) {
    var node = global.document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  global.CentsKitDOM = { el: el };
})(typeof window !== 'undefined' ? window : this);
