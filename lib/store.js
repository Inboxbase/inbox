"use strict";
/* INBOX: tiny JSON file store with atomic writes.
   Every mutation is followed by a write to "<file>.tmp" and a rename over
   the real file, so a crash mid-write never leaves a torn store. The
   server is a single process and all handlers run synchronously, so no
   locking is needed. */

var fs = require("fs");

function createStore(file, defaults) {
  var data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    data = JSON.parse(JSON.stringify(defaults));
    persist();
  }
  function persist() {
    var tmp = file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  }
  return {
    get: function () { return data; },
    update: function (fn) {
      var result = fn(data);
      persist();
      return result;
    }
  };
}

module.exports = { createStore: createStore };
