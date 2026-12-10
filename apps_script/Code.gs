/**
 * YEP WinMart Tây Bắc Bộ - Đổi đợt giữa 2 ngày (16/12 và 17/12/2026)
 * Dán toàn bộ file này vào Extensions > Apps Script của Google Sheet, rồi Deploy > New deployment > Web app.
 * Mã siêu thị CHỈ nằm trong tab ẩn "Mã siêu thị" của Sheet, không nằm trong file này.
 */

// ===================== CẤU HÌNH =====================
// Hạn chót đổi (giờ Việt Nam). Sau thời điểm này trang chuyển sang chỉ xem.
var LOCK_AT = '2026-12-12T23:59:59+07:00';
var SHEET_DATA = 'Danh sách';
var SHEET_LOG = 'Lịch sử đổi';
var SHEET_CODES = 'Mã siêu thị';
var TZ = 'Asia/Ho_Chi_Minh';
var MAX_FAILS = 10;          // số lần nhập sai mã tối đa
var FAIL_WINDOW_SEC = 600;   // trong 10 phút
var SWAP_FIELDS = ['Đợt đi', 'Ngày', 'Bàn', 'Tên bàn', 'Vai trò xe']; // 2 người đổi cho nhau các cột này (vai trò xe đi theo chỗ ngồi; Mã xe giữ nguyên vì cùng siêu thị thì cùng xe)
var LOG_HEADERS = ['Thời gian', 'Siêu thị', 'Mã NV (1)', 'Họ tên (1)', 'Đợt trước (1)', 'Đợt sau (1)', 'Bàn trước (1)', 'Bàn sau (1)',
  'Mã NV (2)', 'Họ tên (2)', 'Đợt trước (2)', 'Đợt sau (2)', 'Bàn trước (2)', 'Bàn sau (2)',
  'Vai trò trước (1)', 'Vai trò sau (1)', 'Vai trò trước (2)', 'Vai trò sau (2)'];
var GROUPS = ['Giám đốc', 'Giám sát & Trưởng ngành hàng', 'Ngành hàng', 'Thu ngân & DVKH', 'Thợ nghề', 'Khác (kỹ thuật, đặt hàng, QA...)'];

// ===================== HÀM THUẦN (test được bằng Node) =====================
function str_(v) { return v === null || v === undefined ? '' : String(v).trim(); }

/** Lý do một dòng KHÔNG được đổi, hoặc '' nếu được đổi. row: object theo tên cột. */
function lockReason_(row) {
  if (str_(row['Nhóm']) !== 'Nhân viên') return 'Giám đốc / Lãnh đạo / khách mời: cố định';
  return '';
}

var IS_ADMIN = false; // chỉ bật khi nhập đúng mật khẩu ADMIN (lưu trong tab Mã siêu thị, không nằm trong code)
function isLocked_(nowMs, lockAtMs) { return !IS_ADMIN && nowMs > lockAtMs; }

/** Kiểm tra một yêu cầu đổi. rows: mảng object. Trả {ok, error, a, b} (a = người Đợt 1, b = người Đợt 2). */
function validateSwap_(rows, store, id1, id2, nowMs, lockAtMs) {
  if (isLocked_(nowMs, lockAtMs)) return { ok: false, error: 'Đã quá hạn đổi. Trang chỉ còn chế độ xem.' };
  id1 = str_(id1); id2 = str_(id2);
  if (!id1 || !id2) return { ok: false, error: 'Vui lòng chọn đủ 2 người.' };
  if (id1 === id2) return { ok: false, error: 'Hai người được chọn phải khác nhau.' };
  var p1 = null, p2 = null;
  for (var i = 0; i < rows.length; i++) {
    var id = str_(rows[i]['Mã NV']);
    if (id === id1) p1 = rows[i];
    if (id === id2) p2 = rows[i];
  }
  if (!p1 || !p2) return { ok: false, error: 'Không tìm thấy nhân viên.' };
  if (str_(p1['Siêu thị']) !== store || str_(p2['Siêu thị']) !== store) return { ok: false, error: 'Chỉ được đổi nhân viên của siêu thị mình.' };
  if (str_(p1['Siêu thị']) !== str_(p2['Siêu thị'])) return { ok: false, error: 'Hai người phải cùng siêu thị.' };
  var r1 = lockReason_(p1), r2 = lockReason_(p2);
  if (r1) return { ok: false, error: str_(p1['Họ tên']) + ': ' + r1 + '.' };
  if (r2) return { ok: false, error: str_(p2['Họ tên']) + ': ' + r2 + '.' };
  var d1 = str_(p1['Đợt đi']), d2 = str_(p2['Đợt đi']);
  if (!((d1 === 'Đợt 1' && d2 === 'Đợt 2') || (d1 === 'Đợt 2' && d2 === 'Đợt 1'))) {
    return { ok: false, error: 'Phải chọn 1 người Đợt 1 và 1 người Đợt 2.' };
  }
  return d1 === 'Đợt 1' ? { ok: true, a: p1, b: p2 } : { ok: true, a: p2, b: p1 };
}

/** Hoán đổi các cột SWAP_FIELDS giữa hai object (thay đổi tại chỗ). Mã xe, Loại xe giữ nguyên. */
function applySwap_(a, b) {
  for (var i = 0; i < SWAP_FIELDS.length; i++) {
    var f = SWAP_FIELDS[i], t = a[f];
    a[f] = b[f]; b[f] = t;
  }
}

function viewRow_(row, locked) {
  var reason = lockReason_(row);
  return {
    maNV: str_(row['Mã NV']), hoTen: str_(row['Họ tên']), chucDanh: str_(row['Chức danh']),
    dot: str_(row['Đợt đi']), ngay: str_(row['Ngày']), maXe: str_(row['Mã xe']), loaiXe: str_(row['Loại xe']),
    vaiTro: str_(row['Vai trò xe']), nhomCD: str_(row['Nhóm chức danh']), ban: str_(row['Bàn']), tenBan: str_(row['Tên bàn']), nhom: str_(row['Nhóm']),
    swappable: !reason && !locked, lockReason: reason
  };
}

// ===================== TIỆN ÍCH SHEET =====================
function ss_() { return SpreadsheetApp.getActive(); }

function readTable_(sheet) {
  var vals = sheet.getDataRange().getValues();
  var head = vals[0].map(str_);
  var rows = [];
  for (var i = 1; i < vals.length; i++) {
    var o = {};
    for (var j = 0; j < head.length; j++) {
      var v = vals[i][j];
      if (v instanceof Date) v = Utilities.formatDate(v, TZ, 'dd/MM/yyyy');
      o[head[j]] = v;
    }
    o.__row = i + 1;
    rows.push(o);
  }
  return { head: head, rows: rows };
}

function checkCode_(store, code) {
  var cache = CacheService.getScriptCache();
  var key = 'fail_' + Utilities.base64EncodeWebSafe(store);
  if (Number(cache.get(key) || 0) >= MAX_FAILS) return 'Nhập sai quá nhiều lần. Vui lòng thử lại sau 10 phút.';
  var sh = ss_().getSheetByName(SHEET_CODES);
  if (!sh) return 'Chưa cài đặt hệ thống (thiếu tab Mã siêu thị). Liên hệ Ban tổ chức.';
  var vals = sh.getDataRange().getValues();
  var ok = false;
  code = str_(code).toUpperCase();
  for (var i = 1; i < vals.length; i++) {
    if (!code || str_(vals[i][1]).toUpperCase() !== code) continue;
    if (str_(vals[i][0]) === store) ok = true;
    if (str_(vals[i][0]) === 'ADMIN') { ok = true; IS_ADMIN = true; }
  }
  if (!ok) {
    cache.put(key, String(Number(cache.get(key) || 0) + 1), FAIL_WINDOW_SEC);
    return 'Sai siêu thị hoặc mã truy cập.';
  }
  cache.remove(key);
  return '';
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function storeList_() {
  var t = readTable_(ss_().getSheetByName(SHEET_DATA)), seen = {}, out = [];
  t.rows.forEach(function (r) {
    var s = str_(r['Siêu thị']);
    if (s && str_(r['Nhóm']) === 'Nhân viên' && !seen[s]) { seen[s] = 1; out.push(s); }
  });
  return out;
}

/** Thẻ vai trò theo từng đợt: Giám đốc là 1 (nếu có), rồi Trưởng xe, rồi Phó xe. Mutates rows: thuTu (số) */
function addChips_(rows) {
  [ 'Đợt 1', 'Đợt 2' ].forEach(function (d) {
    var seq = rows.filter(function (r) { return r.dot === d && r.nhom === 'Giám đốc'; })
      .concat(rows.filter(function (r) { return r.dot === d && r.vaiTro === 'Trưởng xe'; }))
      .concat(rows.filter(function (r) { return r.dot === d && r.vaiTro === 'Phó xe'; }));
    seq.forEach(function (r, i) { r.thuTu = i + 1; r.the = r.nhom === 'Giám đốc' ? 'GĐST' : r.vaiTro; });
  });
}

function buildView_(store) {
  var lockMs = new Date(LOCK_AT).getTime(), locked = isLocked_(Date.now(), lockMs);
  var t = readTable_(ss_().getSheetByName(SHEET_DATA));
  var rows = t.rows.filter(function (r) { return str_(r['Siêu thị']) === store; })
    .map(function (r) { return viewRow_(r, locked); });
  addChips_(rows);
  var c1 = 0, c2 = 0;
  rows.forEach(function (r) { if (r.dot === 'Đợt 1') c1++; else if (r.dot === 'Đợt 2') c2++; });
  return { ok: true, store: store, locked: locked, lockAt: LOCK_AT, count1: c1, count2: c2, groups: GROUPS, rows: rows };
}

/** Tổng quan toàn vùng: chỉ số liệu tổng hợp, KHÔNG có tên người. */
function buildOverview_() {
  var lockMs = new Date(LOCK_AT).getTime();
  var t = readTable_(ss_().getSheetByName(SHEET_DATA)), rows = t.rows;
  var o = { ok: true, locked: isLocked_(Date.now(), lockMs), lockAt: LOCK_AT, groups: GROUPS, total: rows.length, nv: 0, gd: 0, lanhdao: 0, dot1: 0, dot2: 0, stores: [], byGroup: {}, buses: [] };
  var st = {}, bus = {}, order = [];
  var swaps = {};
  var log = ss_().getSheetByName(SHEET_LOG);
  if (log && log.getLastRow() > 1) {
    log.getRange(2, 2, log.getLastRow() - 1, 1).getValues().forEach(function (r) { var k = str_(r[0]); swaps[k] = (swaps[k] || 0) + 1; });
  }
  rows.forEach(function (r) {
    var nhom = str_(r['Nhóm']), dot = str_(r['Đợt đi']), s = str_(r['Siêu thị']), g = str_(r['Nhóm chức danh']), xe = str_(r['Mã xe']), vt = str_(r['Vai trò xe']);
    if (nhom === 'Nhân viên') o.nv++; else if (nhom === 'Giám đốc') o.gd++; else o.lanhdao++;
    if (dot === 'Đợt 1') o.dot1++; else if (dot === 'Đợt 2') o.dot2++;
    if (!o.byGroup[g]) o.byGroup[g] = { d1: 0, d2: 0 };
    if (dot === 'Đợt 1') o.byGroup[g].d1++; else if (dot === 'Đợt 2') o.byGroup[g].d2++;
    if (nhom === 'Lãnh đạo') return;
    if (!st[s]) { st[s] = { store: s, d1: 0, d2: 0, xe: '', swaps: swaps[s] || 0 }; order.push(s); }
    if (dot === 'Đợt 1') st[s].d1++; else if (dot === 'Đợt 2') st[s].d2++;
    if (nhom === 'Nhân viên' && xe) st[s].xe = xe;
    if (xe && xe.charAt(0) === 'X') {
      if (!bus[xe]) bus[xe] = { xe: xe, t1: 0, p1: 0, t2: 0, p2: 0 };
      var k = (vt === 'Trưởng xe' ? 't' : vt === 'Phó xe' ? 'p' : '') + (dot === 'Đợt 1' ? '1' : '2');
      if (vt && bus[xe][k] !== undefined) bus[xe][k]++;
    }
  });
  o.stores = order.map(function (k) { return st[k]; });
  o.buses = Object.keys(bus).sort().map(function (k) {
    var b = bus[k]; return { xe: k, ok1: b.t1 === 1 && b.p1 === 1, ok2: b.t2 === 1 && b.p2 === 1 };
  });
  return o;
}

// Tra cứu cá nhân: chỉ trả về thông tin của đúng 1 người theo Mã NV (không liệt kê danh sách).
function lookup_(ma) {
  ma = str_(ma).replace(/\s+/g, '');
  if (!/^\d{3,10}$/.test(ma)) return { ok: false, error: 'Mã nhân viên chỉ gồm chữ số (3-10 số).' };
  var t = readTable_(ss_().getSheetByName(SHEET_DATA));
  for (var i = 0; i < t.rows.length; i++) {
    var r = t.rows[i];
    if (str_(r['Mã NV']) === ma) {
      return { ok: true, p: {
        maNV: ma, hoTen: str_(r['Họ tên']), chucDanh: str_(r['Chức danh']), sieuThi: str_(r['Siêu thị']),
        dot: str_(r['Đợt đi']), ngay: str_(r['Ngày']), maXe: str_(r['Mã xe']), loaiXe: str_(r['Loại xe']),
        vaiTro: str_(r['Vai trò xe']), ban: str_(r['Bàn']), tenBan: str_(r['Tên bàn']), nhom: str_(r['Nhóm'])
      } };
    }
  }
  return { ok: false, error: 'Không tìm thấy mã nhân viên này. Kiểm tra lại hoặc hỏi quản lý siêu thị.' };
}

// ===================== WEB APP =====================
function doGet(e) {
  IS_ADMIN = false;
  try {
    var p = (e && e.parameter) || {};
    if (p.action === 'overview') {
      var e0 = checkCode_('ADMIN', p.code);
      if (e0) return json_({ ok: false, error: e0 });
      return json_(buildOverview_());
    }
    if (p.action === 'lookup') return json_(lookup_(p.ma));
    if (!p.store) return json_({ ok: true, stores: storeList_() });
    var store = str_(p.store);
    if (store.toLowerCase() === 'admin') store = 'ADMIN';
    var err = checkCode_(store, p.code);
    if (err) return json_({ ok: false, error: err });
    if (store === 'ADMIN') return json_({ ok: true, admin: true, stores: storeList_() });
    return json_(buildView_(store));
  } catch (ex) {
    return json_({ ok: false, error: 'Lỗi hệ thống: ' + ex.message });
  }
}

function doPost(e) {
  IS_ADMIN = false;
  var lock = LockService.getScriptLock();
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var store = str_(body.store);
    var err = checkCode_(store, body.code);
    if (err) return json_({ ok: false, error: err });
    if (!lock.tryLock(20000)) return json_({ ok: false, error: 'Hệ thống đang bận, vui lòng thử lại sau vài giây.' });
    var sh = ss_().getSheetByName(SHEET_DATA);
    var t = readTable_(sh);
    var v = validateSwap_(t.rows, store, body.a, body.b, Date.now(), new Date(LOCK_AT).getTime());
    if (!v.ok) return json_({ ok: false, error: v.error });
    var a = v.a, b = v.b;
    var before = { a: copy_(a), b: copy_(b) };
    applySwap_(a, b);
    var cols = SWAP_FIELDS.map(function (f) { return t.head.indexOf(f) + 1; });
    [a, b].forEach(function (r) {
      cols.forEach(function (c, i) {
        var cell = sh.getRange(r.__row, c);
        cell.setNumberFormat('@');
        cell.setValue(r[SWAP_FIELDS[i]]);
      });
    });
    var log = ss_().getSheetByName(SHEET_LOG) || ss_().insertSheet(SHEET_LOG);
    if (log.getLastRow() === 0) log.appendRow(LOG_HEADERS);
    log.getRange('C:C').setNumberFormat('@'); log.getRange('I:I').setNumberFormat('@');
    log.appendRow([
      Utilities.formatDate(new Date(), TZ, 'dd/MM/yyyy HH:mm:ss'), store,
      str_(before.a['Mã NV']), str_(before.a['Họ tên']), before.a['Đợt đi'], a['Đợt đi'], before.a['Bàn'], a['Bàn'],
      str_(before.b['Mã NV']), str_(before.b['Họ tên']), before.b['Đợt đi'], b['Đợt đi'], before.b['Bàn'], b['Bàn'],
      str_(before.a['Vai trò xe']), str_(a['Vai trò xe']), str_(before.b['Vai trò xe']), str_(b['Vai trò xe'])
    ]);
    SpreadsheetApp.flush();
    var out = buildView_(store);
    out.message = 'Đã đổi: ' + str_(a['Họ tên']) + ' sang ' + a['Đợt đi'] + ', ' + str_(b['Họ tên']) + ' sang ' + b['Đợt đi'] + '.';
    [a, b].forEach(function (r) {
      var nv = str_(r['Vai trò xe']), cu = str_(r === a ? before.a['Vai trò xe'] : before.b['Vai trò xe']);
      if (nv !== cu) out.message += ' ' + str_(r['Họ tên']) + (nv ? ' nhận vai trò ' + nv + '.' : ' không còn là ' + cu + '.');
    });
    return json_(out);
  } catch (ex) {
    return json_({ ok: false, error: 'Lỗi hệ thống: ' + ex.message });
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

function copy_(o) { var c = {}; for (var k in o) c[k] = o[k]; return c; }

// ===================== CÀI ĐẶT (chạy 1 lần) =====================
/** Tạo các tab còn thiếu, định dạng cột Mã NV là văn bản. Nếu tab "Mã siêu thị" chưa có thì tạo mã ngẫu nhiên mới. */
function setup() {
  var ss = ss_();
  var data = ss.getSheetByName(SHEET_DATA);
  if (!data) throw new Error('Không thấy tab "' + SHEET_DATA + '".');
  var head = data.getRange(1, 1, 1, data.getLastColumn()).getValues()[0].map(str_);
  var idCol = head.indexOf('Mã NV') + 1;
  if (idCol > 0 && data.getLastRow() > 1) {
    var rng = data.getRange(2, idCol, data.getLastRow() - 1, 1);
    var vals = rng.getValues();
    rng.setNumberFormat('@');
    rng.setValues(vals.map(function (r) { return [str_(r[0])]; }));
  }
  var log = ss.getSheetByName(SHEET_LOG) || ss.insertSheet(SHEET_LOG);
  if (log.getLastRow() === 0) { log.appendRow(LOG_HEADERS); log.setFrozenRows(1); }
  var codes = ss.getSheetByName(SHEET_CODES);
  if (!codes) {
    codes = ss.insertSheet(SHEET_CODES);
    codes.appendRow(['Siêu thị', 'Mã truy cập']);
    var ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    storeList_().forEach(function (s) {
      var c = '';
      for (var i = 0; i < 6; i++) c += ALPHA.charAt(Math.floor(Math.random() * ALPHA.length));
      codes.appendRow([s, c]);
    });
    codes.getRange('B:B').setNumberFormat('@');
  }
  codes.hideSheet();
  SpreadsheetApp.getUi().alert('Đã cài đặt xong. Tab "Mã siêu thị" đang ẩn (chuột phải tên tab dưới cùng > Hiện sheet để xem mã).');
}
