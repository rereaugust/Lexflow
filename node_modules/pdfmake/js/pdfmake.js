"use strict";

exports.__esModule = true;
exports.default = void 0;
var _base = _interopRequireDefault(require("./base.js"));
var _OutputDocumentServer = _interopRequireDefault(require("./OutputDocumentServer.js"));
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
class pdfmake extends _base.default {
  /**
   * @param {(path: string) => boolean} callback
   */
  setLocalAccessPolicy(callback) {
    if (callback !== undefined && typeof callback !== 'function') {
      throw new Error("Parameter 'callback' has an invalid type. Function or undefined expected.");
    }
    this.localAccessPolicy = callback;
  }
  _transformToDocument(doc) {
    return new _OutputDocumentServer.default(doc);
  }
}
var _default = exports.default = new pdfmake();