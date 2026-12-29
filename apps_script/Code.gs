/**
 * YEP WinMart Tây Bắc Bộ - Đổi đợt giữa 2 ngày (29/12 và 30/12/2026)
 * Dán toàn bộ file này vào Extensions > Apps Script của Google Sheet, rồi Deploy > New deployment > Web app.
 * Mã siêu thị CHỈ nằm trong tab ẩn "Mã siêu thị" của Sheet, không nằm trong file này.
 */

// ===================== CẤU HÌNH =====================
// Hạn chót đổi (giờ Việt Nam). Sau thời điểm này trang chuyển sang chỉ xem.
var LOCK_AT = '2026-12-25T23:59:59+07:00';
var SHEET_DATA = 'Danh sách';
var SHEET_LOG = 'Lịch sử đổi';
var SHEET_CODES = 'Mã siêu thị';
var TZ = 'Asia/Ho_Chi_Minh';
var MAX_FAILS = 10;          // số lần nhập sai mã tối đa
var FAIL_WINDOW_SEC = 600;   // trong 10 phút
var SWAP_FIELDS = ['Đợt đi', 'Ngày', 'Bàn', 'Tên bàn', 'Vai trò xe']; // 2 người đổi cho nhau các cột này (vai trò xe đi theo chỗ ngồi; Mã xe giữ nguyên vì cùng siêu thị thì cùng xe)
var SHEET_SUM = 'Tổng hợp đổi';
var SHEET_XN = 'Theo dõi xác nhận';
var DATA_EXTRA = ['Tên ban đầu', 'Ghi chú thay', 'Xác nhận', 'Thời gian xác nhận', 'Trạng thái tham gia']; // 2 cột tự thêm cuối tab Danh sách khi có người đổi tên
var ST_NO = 'Không tham gia', ST_SUB = 'Tham gia (người thay)';
var ST_LABEL = { xn: 'Đã xác nhận', thay: 'Tham gia (người thay)', khong: 'Không tham gia, chờ thay', chua: 'Chưa trả lời' };
var DOT_NGAY = { 'Đợt 1': '29/12', 'Đợt 2': '30/12' };
var NAME_RE = /^[\p{L}\p{M}][\p{L}\p{M} .'’\-]{1,59}$/u; // chỉ chữ, khoảng trắng, dấu chấm, gạch nối, nháy; 2-60 ký tự
var LOG_HEADERS = ['Mã giao dịch', 'Thời gian', 'Loại', 'Siêu thị', 'Người thực hiện',
  'Mã NV (1)', 'Họ tên (1)', 'Đợt trước (1)', 'Đợt sau (1)', 'Bàn trước (1)', 'Bàn sau (1)',
  'Mã NV (2)', 'Họ tên (2)', 'Đợt trước (2)', 'Đợt sau (2)', 'Bàn trước (2)', 'Bàn sau (2)',
  'Vai trò trước (1)', 'Vai trò sau (1)', 'Vai trò trước (2)', 'Vai trò sau (2)',
  'Tên cũ', 'Tên mới', 'Ghi chú', 'Trạng thái'];
var GROUPS = ['Giám đốc', 'Giám sát & Trưởng ngành hàng', 'Ngành hàng', 'Thu ngân & DVKH', 'Thợ nghề', 'Khác (kỹ thuật, đặt hàng, QA...)'];

// ===================== HÀM THUẦN (test được bằng Node) =====================
function str_(v) { return v === null || v === undefined ? '' : String(v).trim(); }

/** Lý do một dòng KHÔNG được đổi, hoặc '' nếu được đổi. row: object theo tên cột. */
function lockReason_(row) {
  if (str_(row['Nhóm']) !== 'Nhân viên') return 'Giám đốc / Lãnh đạo / khách mời: cố định';
  return '';
}

/** Trạng thái của 1 chỗ: 'xn' đã xác nhận, 'thay' tham gia (người thay), 'khong' không tham gia (chờ thay), 'chua' chưa trả lời.
 *  Chỗ đã có người thay (Tên ban đầu khác Họ tên) và chưa xác nhận thì tính là 'thay', người thay không phải xác nhận. */
function stateOf_(row) {
  var goc = str_(row['Tên ban đầu']), ten = str_(row['Họ tên']), tt = str_(row['Trạng thái tham gia']);
  if (str_(row['Xác nhận']) === 'Đã xác nhận') return 'xn';
  if ((goc && goc !== ten) || tt === ST_SUB) return 'thay';
  if (tt === ST_NO) return 'khong';
  return 'chua';
}

/** Nhóm hiển thị 4 loại: xn (người gốc xác nhận), thay (có người thay, đã hoặc chưa xác nhận), khong (không tham gia chưa có người thay), chua (chưa trả lời). */
function catOf_(row) {
  var z = stateOf_(row), goc = str_(row['Tên ban đầu']);
  if (z === 'khong') return 'khong';
  if (z === 'thay' || (z === 'xn' && goc && goc !== str_(row['Họ tên']))) return 'thay';
  return z === 'xn' ? 'xn' : 'chua';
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

/** Chuẩn hóa tên: gộp khoảng trắng. */
function cleanName_(v) { return str_(v).replace(/\s+/g, ' '); }

/** Kiểm tra yêu cầu đổi tên thay thế. Trả {ok, error, p, name, note}. */
function validateRename_(rows, store, id, newName, note, nowMs, lockAtMs) {
  if (isLocked_(nowMs, lockAtMs)) return { ok: false, error: 'Đã quá hạn đổi. Trang chỉ còn chế độ xem.' };
  id = str_(id);
  if (!id) return { ok: false, error: 'Chưa chọn người cần đổi tên.' };
  var p = null;
  for (var i = 0; i < rows.length; i++) if (str_(rows[i]['Mã NV']) === id) { p = rows[i]; break; }
  if (!p) return { ok: false, error: 'Không tìm thấy nhân viên.' };
  if (str_(p['Siêu thị']) !== store) return { ok: false, error: 'Chỉ được đổi tên nhân viên của siêu thị mình.' };
  var r = IS_ADMIN ? '' : lockReason_(p);
  if (r) return { ok: false, error: str_(p['Họ tên']) + ': ' + r + '.' };
  if (!IS_ADMIN && stateOf_(p) === 'xn') return { ok: false, error: str_(p['Họ tên']) + ' đã xác nhận tham gia nên chỉ admin được đổi tên. Vui lòng liên hệ admin.' };
  var name = cleanName_(newName);
  if (!NAME_RE.test(name)) return { ok: false, error: 'Tên mới chỉ gồm chữ cái và khoảng trắng, từ 2 đến 60 ký tự.' };
  if (name === str_(p['Họ tên'])) return { ok: false, error: 'Tên mới trùng tên hiện tại.' };
  var nt = str_(note).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ');
  if (nt.length > 100) return { ok: false, error: 'Ghi chú tối đa 100 ký tự.' };
  return { ok: true, p: p, name: name, note: nt };
}

/** Hoán đổi các cột SWAP_FIELDS giữa hai object (thay đổi tại chỗ). Mã xe, Loại xe giữ nguyên. */
function applySwap_(a, b) {
  for (var i = 0; i < SWAP_FIELDS.length; i++) {
    var f = SWAP_FIELDS[i], t = a[f];
    a[f] = b[f]; b[f] = t;
  }
}

function viewRow_(row, locked) {
  var reason = lockReason_(row), stt = stateOf_(row);
  return {
    maNV: str_(row['Mã NV']), hoTen: str_(row['Họ tên']), chucDanh: str_(row['Chức danh']),
    dot: str_(row['Đợt đi']), ngay: str_(row['Ngày']), maXe: str_(row['Mã xe']), loaiXe: str_(row['Loại xe']),
    vaiTro: str_(row['Vai trò xe']), nhomCD: str_(row['Nhóm chức danh']), ban: str_(row['Bàn']), tenBan: str_(row['Tên bàn']), nhom: str_(row['Nhóm']),
    swappable: !reason && !locked, lockReason: reason,
    renamable: !locked && (!reason || IS_ADMIN) && !(stt === 'xn' && !IS_ADMIN),
    xnKhoa: !locked && !reason && stt === 'xn' && !IS_ADMIN,
    hoanTac: IS_ADMIN && (stt === 'khong' || stt === 'thay'),
    trangThai: stt, nhomTT: catOf_(row), tgXN: str_(row['Thời gian xác nhận']), thamGiaThay: stt === 'thay',
    goc: str_(row['Tên ban đầu']), ghiChu: str_(row['Ghi chú thay']), thayThe: str_(row['Người thay thế']),
    xacNhan: stt === 'xn', khongThamGia: stt === 'khong',
    daThay: !!str_(row['Tên ban đầu']) && str_(row['Tên ban đầu']) !== str_(row['Họ tên'])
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
  var o = { xn: 0, thay: 0, khong: 0, chua: 0, ok: true, locked: isLocked_(Date.now(), lockMs), lockAt: LOCK_AT, groups: GROUPS, total: rows.length, nv: 0, gd: 0, lanhdao: 0, dot1: 0, dot2: 0, stores: [], byGroup: {}, buses: [] };
  var st = {}, bus = {}, order = [];
  var swaps = {}, renames = {};
  var log = ss_().getSheetByName(SHEET_LOG);
  if (log && log.getLastRow() > 1) {
    log.getRange(2, 3, log.getLastRow() - 1, 2).getValues().forEach(function (r) {
      var k = str_(r[1]);
      if (str_(r[0]) === 'Đổi tên') renames[k] = (renames[k] || 0) + 1; else if (str_(r[0]) === 'Đổi đợt') swaps[k] = (swaps[k] || 0) + 1;
    });
  }
  rows.forEach(function (r) {
    var nhom = str_(r['Nhóm']), dot = str_(r['Đợt đi']), s = str_(r['Siêu thị']), g = str_(r['Nhóm chức danh']), xe = str_(r['Mã xe']), vt = str_(r['Vai trò xe']);
    if (nhom === 'Nhân viên') o.nv++; else if (nhom === 'Giám đốc') o.gd++; else o.lanhdao++;
    if (dot === 'Đợt 1') o.dot1++; else if (dot === 'Đợt 2') o.dot2++;
    if (!o.byGroup[g]) o.byGroup[g] = { d1: 0, d2: 0 };
    if (dot === 'Đợt 1') o.byGroup[g].d1++; else if (dot === 'Đợt 2') o.byGroup[g].d2++;
    var stt = stateOf_(r), cat = catOf_(r), daXN = cat === 'xn'; o[cat]++;
    if (nhom === 'Lãnh đạo') return;
    if (!st[s]) { st[s] = { store: s, d1: 0, d2: 0, xe: '', xn: 0, thay: 0, swaps: swaps[s] || 0, renames: renames[s] || 0 }; order.push(s); }
    if (daXN) st[s].xn++; else if (cat === 'thay') st[s].thay++;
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

// Tra cứu cá nhân: chỉ trả về thông tin của đúng 1 người (theo Mã NV, hoặc theo STT khi chọn từ kết quả tìm tên).
function pOf_(r, hideMa) {
  var stt = stateOf_(r);
  return {
    maNV: hideMa ? '' : str_(r['Mã NV']), hoTen: str_(r['Họ tên']), chucDanh: str_(r['Chức danh']), sieuThi: str_(r['Siêu thị']),
    dot: str_(r['Đợt đi']), ngay: str_(r['Ngày']), maXe: str_(r['Mã xe']), loaiXe: str_(r['Loại xe']),
    vaiTro: str_(r['Vai trò xe']), ban: str_(r['Bàn']), tenBan: str_(r['Tên bàn']), nhom: str_(r['Nhóm']),
    xacNhan: stt === 'xn', thoiGianXN: str_(r['Thời gian xác nhận']), thayThe: str_(r['Người thay thế']), goc: str_(r['Tên ban đầu']),
    khongThamGia: stt === 'khong', thamGiaThay: stt === 'thay', trangThai: stt, ghiChu: str_(r['Ghi chú thay']),
    chiXem: !!hideMa
  };
}

// Người cùng bàn (cùng đợt, cùng số bàn) và bàn trưởng: ưu tiên Lãnh đạo, Giám đốc, Giám sát/Trưởng ngành; người đi thay xếp sau vì chức danh trên dòng là của người cũ.
function rank_(r) {
  var goc = str_(r['Tên ban đầu']), n = str_(r['Nhóm']), g = str_(r['Nhóm chức danh']);
  var k = n === 'Lãnh đạo' ? 0 : n === 'Giám đốc' ? 1 : /giám sát|trưởng/i.test(str_(r['Chức danh'])) ? 2 : g === 'Thu ngân & DVKH' ? 3 : /^Khác/.test(g) ? 4 : 5;
  if (n === 'Khách mời') k = 8;
  if (/nghỉ/i.test(str_(r['Họ tên']) + str_(r['Chức danh']))) k = 30;
  return goc && goc !== str_(r['Họ tên']) ? k + 10 : k;
}
function mates_(rows, me) {
  var ban = str_(me['Bàn']), dot = str_(me['Đợt đi']);
  if (!ban) return [];
  var a = rows.filter(function (r) { return str_(r['Đợt đi']) === dot && str_(r['Bàn']) === ban && str_(r['Trạng thái tham gia']) !== ST_NO; });
  var best = null;
  a.forEach(function (r) { if (!best || rank_(r) < rank_(best)) best = r; });
  return a.map(function (r) { return { ten: str_(r['Người thay thế']) || str_(r['Họ tên']), sieuThi: str_(r['Siêu thị']), truong: r === best, toi: r === me }; });
}

function lookup_(ma) {
  ma = str_(ma).replace(/\s+/g, '');
  if (!/^\d{3,10}$/.test(ma)) return { ok: false, error: 'Mã nhân viên chỉ gồm chữ số (3-10 số).' };
  var t = readTable_(ss_().getSheetByName(SHEET_DATA));
  for (var i = 0; i < t.rows.length; i++) {
    var r = t.rows[i];
    if (str_(r['Mã NV']) === ma) { var o = pOf_(r, false); o.cungBan = mates_(t.rows, r); return { ok: true, p: o }; }
  }
  return { ok: false, error: 'Không tìm thấy mã nhân viên này. Kiểm tra lại hoặc hỏi quản lý siêu thị.' };
}

function normVi_(x) {
  return str_(x).toLowerCase().replace(/đ/g, 'd').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
}

// Tìm theo họ tên (không dấu, một phần tên). Khớp cả Họ tên (người đi thực tế) và Tên ban đầu (người đã được thay).
// Chỉ trả tên, siêu thị, đợt và mã tham chiếu (STT). Không trả Mã NV.
function searchName_(qs, store) {
  var key = normVi_(qs);
  if (key.length < 2) return { ok: false, error: 'Gõ ít nhất 2 ký tự.' };
  var st = str_(store);
  var t = readTable_(ss_().getSheetByName(SHEET_DATA)), out = [];
  for (var i = 0; i < t.rows.length; i++) {
    var r = t.rows[i];
    if (st && str_(r['Siêu thị']) !== st) continue;
    var ten = str_(r['Họ tên']), goc = str_(r['Tên ban đầu']), daThay = !!goc && goc !== ten;
    var hitTen = normVi_(ten).indexOf(key) >= 0, hitGoc = daThay && normVi_(goc).indexOf(key) >= 0;
    if (!hitTen && !hitGoc) continue;
    out.push({
      ref: str_(r['STT']), ten: hitTen ? ten : goc, sieuThi: str_(r['Siêu thị']), dot: str_(r['Đợt đi']),
      loai: hitTen ? (daThay ? 'thay' : '') : 'bi-thay', doiVoi: hitTen ? (daThay ? goc : '') : ten
    });
  }
  out.sort(function (a, b) { return a.ten < b.ten ? -1 : a.ten > b.ten ? 1 : 0; });
  return { ok: true, total: out.length, items: out.slice(0, 30) };
}

function lookupRef_(ref) {
  ref = str_(ref);
  if (!/^\d{1,6}$/.test(ref)) return { ok: false, error: 'Mã tham chiếu không hợp lệ.' };
  var t = readTable_(ss_().getSheetByName(SHEET_DATA));
  for (var i = 0; i < t.rows.length; i++) if (str_(t.rows[i]['STT']) === ref) { var o = pOf_(t.rows[i], true); o.cungBan = mates_(t.rows, t.rows[i]); return { ok: true, p: o }; }
  return { ok: false, error: 'Không tìm thấy.' };
}

// Xuất danh sách trạng thái xác nhận (chỉ admin). Không trả Mã NV.
function exportRows_() {
  var t = readTable_(ss_().getSheetByName(SHEET_DATA)), out = [];
  t.rows.forEach(function (r) {
    out.push({
      sieuThi: str_(r['Siêu thị']), hoTen: str_(r['Họ tên']), chucDanh: str_(r['Chức danh']), dot: str_(r['Đợt đi']), ngay: str_(r['Ngày']),
      cat: catOf_(r), goc: str_(r['Tên ban đầu']), ghiChu: str_(r['Ghi chú thay']), tg: str_(r['Thời gian xác nhận']), nhom: str_(r['Nhóm'])
    });
  });
  return { ok: true, rows: out, at: Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'dd/MM/yyyy HH:mm') };
}

// Xuất danh sách từng siêu thị (chỉ admin). Có Mã NV, theo mẫu file YEP_Danh_sach_tung_sieu_thi.
function exportList_() {
  var t = readTable_(ss_().getSheetByName(SHEET_DATA)), out = [];
  t.rows.forEach(function (r) {
    var ten = str_(r['Họ tên']), goc = str_(r['Tên ban đầu']), da = !!goc && goc !== ten;
    out.push({
      stt: str_(r['STT']), maNV: str_(r['Mã NV']), hoTen: da ? goc : ten, thayThe: da ? ten : '', chucDanh: str_(r['Chức danh']), sieuThi: str_(r['Siêu thị']),
      dot: str_(r['Đợt đi']), ngay: str_(r['Ngày']), maXe: str_(r['Mã xe']), vaiTro: str_(r['Vai trò xe']), ban: str_(r['Bàn']),
      tenBan: str_(r['Tên bàn']), nhomCD: str_(r['Nhóm chức danh']), nhom: str_(r['Nhóm'])
    });
  });
  return { ok: true, rows: out, at: Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'dd/MM/yyyy HH:mm') };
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
    if (p.action === 'export') {
      var e1 = checkCode_('ADMIN', p.code);
      if (e1) return json_({ ok: false, error: e1 });
      return json_(exportRows_());
    }
    if (p.action === 'exportlist') {
      var e2 = checkCode_('ADMIN', p.code);
      if (e2) return json_({ ok: false, error: e2 });
      return json_(exportList_());
    }
    if (p.action === 'lookup') return json_(lookup_(p.ma));
    if (p.action === 'search') return json_(searchName_(p.q, p.store));
    if (p.action === 'ref') return json_(lookupRef_(p.ref));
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
    if (body.action === 'confirm' || body.action === 'decline') {
      if (!lock.tryLock(20000)) return json_({ ok: false, error: 'Hệ thống đang bận, vui lòng thử lại sau vài giây.' });
      return json_(body.action === 'decline' ? doDecline_(body.ma) : doConfirm_(body.ma));
    }
    var err = checkCode_(store, body.code);
    if (err) return json_({ ok: false, error: err });
    if (!lock.tryLock(20000)) return json_({ ok: false, error: 'Hệ thống đang bận, vui lòng thử lại sau vài giây.' });
    var sh = ss_().getSheetByName(SHEET_DATA);
    ensureDataCols_(sh); ensureLog_(); ensureSummary_(); ensureConfirmSheet_();
    var t = readTable_(sh);
    if (body.action === 'rename') return json_(doRename_(sh, t, store, body));
    if (body.action === 'undo') return json_(doUndo_(sh, t, store, body));
    return json_(doSwap_(sh, t, store, body));
  } catch (ex) {
    return json_({ ok: false, error: 'Lỗi hệ thống: ' + ex.message });
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

function nowStr_() { return Utilities.formatDate(new Date(), TZ, 'dd/MM/yyyy HH:mm:ss'); }
function newId_() {
  var A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', c = '';
  for (var i = 0; i < 3; i++) c += A.charAt(Math.floor(Math.random() * A.length));
  return 'YEP-' + Utilities.formatDate(new Date(), TZ, 'ddMM-HHmmss') + '-' + c;
}
function who_() { return IS_ADMIN ? 'Admin' : 'Siêu thị'; }

/** Ghi 1 dòng vào tab Lịch sử đổi. o: object theo tên cột LOG_HEADERS. */
function logRow_(o) {
  var log = ss_().getSheetByName(SHEET_LOG);
  log.appendRow(LOG_HEADERS.map(function (h) { var v = o[h]; return v === undefined || v === null ? '' : v; }));
}

/** Nhân viên tự xác nhận tham gia bằng Mã NV (không cần mã siêu thị). Chỉ ghi 'Đã xác nhận' + thời gian vào đúng dòng của người đó. */
function doConfirm_(ma) {
  ma = str_(ma).replace(/\s+/g, '');
  if (!/^\d{3,10}$/.test(ma)) return { ok: false, error: 'Mã nhân viên chỉ gồm chữ số (3-10 số).' };
  var sh = ss_().getSheetByName(SHEET_DATA);
  ensureDataCols_(sh); ensureConfirmSheet_();
  var t = readTable_(sh), p = null;
  for (var i = 0; i < t.rows.length; i++) if (str_(t.rows[i]['Mã NV']) === ma) { p = t.rows[i]; break; }
  if (!p) return { ok: false, error: 'Không tìm thấy mã nhân viên này.' };
  var when = str_(p['Thời gian xác nhận']);
  if (stateOf_(p) === 'thay') {
    return { ok: true, thamGiaThay: true, xacNhan: false, khongThamGia: false, hoTen: str_(p['Họ tên']), thayThe: str_(p['Người thay thế']), goc: str_(p['Tên ban đầu']), ghiChu: str_(p['Ghi chú thay']) };
  }
  if (str_(p['Trạng thái tham gia']) === ST_NO) {
    return { ok: true, khongThamGia: true, xacNhan: false, thoiGianXN: when, hoTen: str_(p['Họ tên']), thayThe: str_(p['Người thay thế']), goc: str_(p['Tên ban đầu']) };
  }
  if (str_(p['Xác nhận']) !== 'Đã xác nhận') {
    when = nowStr_();
    var put = function (col, val) { var c = sh.getRange(p.__row, t.head.indexOf(col) + 1); c.setNumberFormat('@'); c.setValue(val); };
    put('Xác nhận', 'Đã xác nhận'); put('Thời gian xác nhận', when);
    refreshTabs_();
    SpreadsheetApp.flush();
  }
  return { ok: true, xacNhan: true, thoiGianXN: when, hoTen: str_(p['Họ tên']) };
}

/** Nhân viên / giám đốc tự báo KHÔNG tham gia bằng Mã NV. Chỉ ghi 'Không tham gia' + thời gian vào đúng dòng. Đã xác nhận hoặc đã báo rồi thì khóa, không đổi. */
function doDecline_(ma) {
  ma = str_(ma).replace(/\s+/g, '');
  if (!/^\d{3,10}$/.test(ma)) return { ok: false, error: 'Mã nhân viên chỉ gồm chữ số (3-10 số).' };
  var sh = ss_().getSheetByName(SHEET_DATA);
  ensureDataCols_(sh); ensureConfirmSheet_();
  var t = readTable_(sh), p = null;
  for (var i = 0; i < t.rows.length; i++) if (str_(t.rows[i]['Mã NV']) === ma) { p = t.rows[i]; break; }
  if (!p) return { ok: false, error: 'Không tìm thấy mã nhân viên này.' };
  var when = str_(p['Thời gian xác nhận']);
  if (stateOf_(p) === 'thay') {
    return { ok: true, thamGiaThay: true, xacNhan: false, khongThamGia: false, hoTen: str_(p['Họ tên']), thayThe: str_(p['Người thay thế']), goc: str_(p['Tên ban đầu']), ghiChu: str_(p['Ghi chú thay']) };
  }
  if (str_(p['Xác nhận']) === 'Đã xác nhận') {
    return { ok: true, xacNhan: true, khongThamGia: false, locked: true, thoiGianXN: when, hoTen: str_(p['Họ tên']) };
  }
  if (str_(p['Trạng thái tham gia']) !== ST_NO) {
    when = nowStr_();
    var put = function (col, val) { var c = sh.getRange(p.__row, t.head.indexOf(col) + 1); c.setNumberFormat('@'); c.setValue(val); };
    put('Trạng thái tham gia', ST_NO); put('Thời gian xác nhận', when);
    refreshTabs_();
    SpreadsheetApp.flush();
  }
  return { ok: true, khongThamGia: true, xacNhan: false, thoiGianXN: when, hoTen: str_(p['Họ tên']), thayThe: str_(p['Người thay thế']), goc: str_(p['Tên ban đầu']) };
}

function doSwap_(sh, t, store, body) {
  var v = validateSwap_(t.rows, store, body.a, body.b, Date.now(), new Date(LOCK_AT).getTime());
  if (!v.ok) return { ok: false, error: v.error };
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
  var id = newId_(), when = nowStr_();
  logRow_({
    'Mã giao dịch': id, 'Thời gian': when, 'Loại': 'Đổi đợt', 'Siêu thị': store, 'Người thực hiện': who_(),
    'Mã NV (1)': str_(before.a['Mã NV']), 'Họ tên (1)': str_(before.a['Họ tên']), 'Đợt trước (1)': before.a['Đợt đi'], 'Đợt sau (1)': a['Đợt đi'], 'Bàn trước (1)': before.a['Bàn'], 'Bàn sau (1)': a['Bàn'],
    'Mã NV (2)': str_(before.b['Mã NV']), 'Họ tên (2)': str_(before.b['Họ tên']), 'Đợt trước (2)': before.b['Đợt đi'], 'Đợt sau (2)': b['Đợt đi'], 'Bàn trước (2)': before.b['Bàn'], 'Bàn sau (2)': b['Bàn'],
    'Vai trò trước (1)': str_(before.a['Vai trò xe']), 'Vai trò sau (1)': str_(a['Vai trò xe']), 'Vai trò trước (2)': str_(before.b['Vai trò xe']), 'Vai trò sau (2)': str_(b['Vai trò xe']),
    'Trạng thái': 'Thành công'
  });
  refreshTabs_();
  SpreadsheetApp.flush();
  var out = buildView_(store);
  out.message = 'Đã đổi: ' + str_(a['Họ tên']) + ' sang ' + a['Đợt đi'] + ', ' + str_(b['Họ tên']) + ' sang ' + b['Đợt đi'] + '.';
  var notes = [];
  [[a, before.a], [b, before.b]].forEach(function (pr) {
    var nv = str_(pr[0]['Vai trò xe']), cu = str_(pr[1]['Vai trò xe']);
    if (nv !== cu) notes.push(str_(pr[0]['Họ tên']) + (nv ? ' nhận vai trò ' + nv + '.' : ' không còn là ' + cu + '.'));
  });
  out.message += notes.length ? ' ' + notes.join(' ') : '';
  out.receipt = { ma: id, loai: 'Đổi đợt', time: when, notes: notes, lines: [
    str_(before.a['Họ tên']) + ': ' + before.a['Đợt đi'] + ' (' + DOT_NGAY[before.a['Đợt đi']] + ') → ' + a['Đợt đi'] + ' (' + DOT_NGAY[a['Đợt đi']] + '), bàn ' + str_(a['Bàn']),
    str_(before.b['Họ tên']) + ': ' + before.b['Đợt đi'] + ' (' + DOT_NGAY[before.b['Đợt đi']] + ') → ' + b['Đợt đi'] + ' (' + DOT_NGAY[b['Đợt đi']] + '), bàn ' + str_(b['Bàn'])
  ] };
  return out;
}

function doRename_(sh, t, store, body) {
  var v = validateRename_(t.rows, store, body.id, body.newName, body.note, Date.now(), new Date(LOCK_AT).getTime());
  if (!v.ok) return { ok: false, error: v.error };
  var p = v.p, oldName = str_(p['Họ tên']);
  var orig = str_(p['Tên ban đầu']) || oldName;
  function put(col, val) { var c = sh.getRange(p.__row, t.head.indexOf(col) + 1); c.setNumberFormat('@'); c.setValue(val); }
  var id = newId_(), when = nowStr_(), was = stateOf_(p);
  var auto = 'Thay ' + orig + ', lúc ' + when + (oldName !== orig ? ' (trước đó: ' + oldName + ')' : '') + ' [' + (IS_ADMIN ? 'admin' : 'siêu thị') + ']';
  put('Tên ban đầu', orig);
  put('Họ tên', v.name);
  put('Ghi chú thay', auto + (v.note ? ' - ' + v.note : ''));
  put('Trạng thái tham gia', ST_SUB);
  put('Xác nhận', '');
  put('Thời gian xác nhận', '');
  logRow_({
    'Mã giao dịch': id, 'Thời gian': when, 'Loại': 'Đổi tên', 'Siêu thị': store, 'Người thực hiện': who_(),
    'Mã NV (1)': str_(p['Mã NV']), 'Họ tên (1)': oldName, 'Đợt trước (1)': str_(p['Đợt đi']), 'Đợt sau (1)': str_(p['Đợt đi']), 'Bàn trước (1)': str_(p['Bàn']), 'Bàn sau (1)': str_(p['Bàn']),
    'Tên cũ': oldName, 'Tên mới': v.name, 'Ghi chú': (v.note ? v.note + ' | ' : '') + 'Trước đó: ' + ST_LABEL[was] + ' → ' + ST_LABEL.thay, 'Trạng thái': 'Thành công'
  });
  refreshTabs_();
  SpreadsheetApp.flush();
  var out = buildView_(store);
  out.message = 'Đã đổi tên: ' + oldName + ' → ' + v.name + '. Trạng thái: ' + ST_LABEL.thay + ', không cần người thay xác nhận.';
  out.receipt = { ma: id, loai: 'Đổi tên', time: when, notes: ['Mã NV ' + str_(p['Mã NV']) + ' giữ nguyên.', 'Trạng thái: ' + ST_LABEL.thay + '.'], lines: [
    oldName + ' → ' + v.name + ' (' + str_(p['Đợt đi']) + ', bàn ' + str_(p['Bàn']) + ')'
  ] };
  return out;
}

/** Hoàn tác: (1) 'Không tham gia, chờ thay' về Chưa trả lời để họ chọn lại: siêu thị (trước hạn khóa) hoặc admin; (2) chỗ đã có người thay: CHỈ admin, gỡ người thay và trả người gốc về chỗ cũ, trạng thái Chưa trả lời. */
function doUndo_(sh, t, store, body) {
  if (!IS_ADMIN) return { ok: false, error: 'Chỉ admin được hoàn tác để khóa danh sách đăng ký. Vui lòng liên hệ admin.' };
  if (isLocked_(Date.now(), new Date(LOCK_AT).getTime())) return { ok: false, error: 'Đã quá hạn đổi. Vui lòng liên hệ admin để hoàn tác.' };
  var id = str_(body.id), p = null;
  for (var i = 0; i < t.rows.length; i++) if (str_(t.rows[i]['Mã NV']) === id) { p = t.rows[i]; break; }
  if (!p) return { ok: false, error: 'Không tìm thấy nhân viên.' };
  if (!IS_ADMIN && str_(p['Siêu thị']) !== store) return { ok: false, error: 'Chỉ được hoàn tác người của siêu thị mình.' };
  var s = stateOf_(p), nm = str_(p['Họ tên']), st = IS_ADMIN ? str_(p['Siêu thị']) : store;
  if (s === 'chua') return { ok: false, error: nm + ' chưa báo không tham gia nên không có gì để hoàn tác.' };
  if (s === 'xn') return { ok: false, error: nm + ' đã xác nhận tham gia nên không cần hoàn tác.' };
  if (s === 'thay' && !IS_ADMIN) return { ok: false, error: 'Chỗ này đã có người thay thế nên chỉ admin được hoàn tác. Vui lòng liên hệ admin.' };
  function put(col, val) { var c = sh.getRange(p.__row, t.head.indexOf(col) + 1); c.setNumberFormat('@'); c.setValue(val); }
  var gid = newId_(), when = nowStr_(), goc = str_(p['Tên ban đầu']) || nm, line;
  if (s === 'khong') {
    put('Trạng thái tham gia', ''); put('Thời gian xác nhận', '');
    line = nm + ': về trạng thái Chưa trả lời, được chọn lại.';
  } else {
    put('Họ tên', goc); put('Tên ban đầu', ''); put('Ghi chú thay', ''); put('Trạng thái tham gia', ''); put('Xác nhận', ''); put('Thời gian xác nhận', '');
    line = 'Gỡ người thay ' + nm + ', trả lại ' + goc + ' (Chưa trả lời, xác nhận lại từ đầu).';
  }
  logRow_({
    'Mã giao dịch': gid, 'Thời gian': when, 'Loại': 'Hoàn tác', 'Siêu thị': st, 'Người thực hiện': who_(),
    'Mã NV (1)': id, 'Họ tên (1)': nm, 'Đợt trước (1)': str_(p['Đợt đi']), 'Đợt sau (1)': str_(p['Đợt đi']), 'Bàn trước (1)': str_(p['Bàn']), 'Bàn sau (1)': str_(p['Bàn']),
    'Tên cũ': s === 'thay' ? nm : '', 'Tên mới': s === 'thay' ? goc : '', 'Ghi chú': 'Trước đó: ' + ST_LABEL[s] + ' → ' + ST_LABEL.chua, 'Trạng thái': 'Thành công'
  });
  refreshTabs_();
  SpreadsheetApp.flush();
  var out = buildView_(st);
  out.message = 'Đã hoàn tác. ' + line;
  out.receipt = { ma: gid, loai: 'Hoàn tác', time: when, notes: ['Mã NV ' + id + ' giữ nguyên.'], lines: [line] };
  return out;
}

function copy_(o) { var c = {}; for (var k in o) c[k] = o[k]; return c; }

// ===================== TỰ TẠO CỘT / TAB THEO DÕI =====================
function colLetter_(n) { var s = ''; while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }

/** Thêm 2 cột Tên ban đầu / Ghi chú thay vào cuối tab Danh sách nếu chưa có. */
function ensureDataCols_(sh) {
  var n = sh.getLastColumn();
  var head = sh.getRange(1, 1, 1, n).getValues()[0].map(str_);
  DATA_EXTRA.forEach(function (h) {
    if (head.indexOf(h) < 0) {
      n++; head.push(h);
      sh.getRange(1, n).setValue(h);
      if (sh.getLastRow() > 1) sh.getRange(2, n, sh.getLastRow() - 1, 1).setNumberFormat('@');
    }
  });
}

/** Tab Lịch sử đổi: tạo mới hoặc cập nhật tiêu đề nếu tab còn trống. */
function ensureLog_() {
  var log = ss_().getSheetByName(SHEET_LOG);
  // Tab cũ có tiêu đề khác (bản trước): đổi tên giữ lại làm lưu trữ, tạo tab mới đúng cột.
  if (log && log.getLastRow() >= 1 && str_(log.getRange(1, 1).getValues()[0][0]) !== LOG_HEADERS[0]) {
    var oldName = SHEET_LOG + ' (cũ)';
    if (ss_().getSheetByName(oldName)) oldName += ' ' + Utilities.formatDate(new Date(), TZ, 'ddMMHHmmss');
    log.setName(oldName); log = null;
  }
  log = log || ss_().insertSheet(SHEET_LOG);
  var n = log.getLastRow();
  if (n === 0) { log.appendRow(LOG_HEADERS); log.setFrozenRows(1); }
  else if (n === 1 && str_(log.getRange(1, 1).getValues()[0][0]) !== LOG_HEADERS[0]) {
    LOG_HEADERS.forEach(function (h, i) { log.getRange(1, i + 1).setValue(h); });
    log.setFrozenRows(1);
  }
  ['A:B', 'F:F', 'L:L'].forEach(function (r) { log.getRange(r).setNumberFormat('@'); });
  return log;
}

/** Tạo 2 tab tổng hợp nếu chưa có. */
function ensureSummary_() { if (!ss_().getSheetByName(SHEET_SUM)) refreshTabs_(); }
function ensureConfirmSheet_() { if (!ss_().getSheetByName(SHEET_XN)) refreshTabs_(); }

/** Ghi lại 2 tab Tổng hợp đổi và Theo dõi xác nhận bằng GIÁ TRỊ tính sẵn (không dùng công thức vì cú pháp công thức phụ thuộc ngôn ngữ của Sheet).
 *  Được gọi sau mỗi lần đổi đợt, đổi tên, xác nhận. */
function refreshTabs_() {
  var ss = ss_(), d = ss.getSheetByName(SHEET_DATA), rows = readTable_(d).rows.filter(function (r) { return str_(r['Mã NV']); });
  var log = ss.getSheetByName(SHEET_LOG), lr = (log && log.getLastRow() > 1) ? log.getRange(2, 1, log.getLastRow() - 1, 4).getValues() : [];
  var stores = storeList_(), today = Utilities.formatDate(new Date(), TZ, 'dd/MM/yyyy');
  function sheet(n) { var s = ss.getSheetByName(n) || ss.insertSheet(n); s.clear(); return s; }
  function put(sh, r, c, arr) { if (arr.length) sh.getRange(r, c, arr.length, arr[0].length).setValues(arr); }
  function cnt(f) { var n = 0; lr.forEach(function (x) { if (f(str_(x[1]), str_(x[2]), str_(x[3]))) n++; }); return n; }

  // ---- Tổng hợp đổi
  var sm = sheet(SHEET_SUM), out = [['Siêu thị', 'Đợt 1 hiện tại', 'Đợt 2 hiện tại', 'Lượt đổi đợt', 'Lượt đổi tên', 'Tổng lượt', 'Lượt hôm nay']];
  var tot = [0, 0, 0, 0, 0, 0];
  stores.forEach(function (s) {
    var d1 = 0, d2 = 0;
    rows.forEach(function (r) { if (str_(r['Siêu thị']) === s) { var o = str_(r['Đợt đi']); if (o === 'Đợt 1') d1++; else if (o === 'Đợt 2') d2++; } });
    var sw = cnt(function (t, k, st) { return st === s && k === 'Đổi đợt'; }), rn = cnt(function (t, k, st) { return st === s && k === 'Đổi tên'; });
    var td = cnt(function (t, k, st) { return st === s && t.indexOf(today) === 0; });
    var v = [d1, d2, sw, rn, sw + rn, td]; v.forEach(function (x, i) { tot[i] += x; });
    out.push([s].concat(v));
  });
  out.push(['TỔNG'].concat(tot));
  out.push(['Lần đổi gần nhất', lr.length ? str_(lr[lr.length - 1][1]) : '-', '', '', '', '', '']);
  out.push(['', '', '', '', '', '', '']);
  out.push(['Theo ngày thực hiện', 'Lượt đổi đợt', 'Lượt đổi tên', '', '', '', '']);
  for (var day = 11; day <= 31; day++) {
    var ds = (day < 10 ? '0' : '') + day + '/12/2026';
    out.push([ds, cnt(function (t, k) { return k === 'Đổi đợt' && t.indexOf(ds) === 0; }), cnt(function (t, k) { return k === 'Đổi tên' && t.indexOf(ds) === 0; }), '', '', '', '']);
  }
  put(sm, 1, 1, out); sm.setFrozenRows(1);

  // ---- Theo dõi xác nhận
  var xs = sheet(SHEET_XN), o2 = [['Siêu thị', 'Tổng', 'Đã xác nhận tham gia', 'Tham gia (người thay)', 'Đã xác nhận không tham gia, chưa có người thay', 'Chưa xác nhận (chưa trả lời)', '% không tham gia (người gốc)', '% không tham gia (đã trừ người thay)']];
  function line_(name, L) {
    var n = L.length, c = { xn: 0, thay: 0, khong: 0, chua: 0 };
    L.forEach(function (r) { c[catOf_(r)]++; });
    return [name, n, c.xn, c.thay, c.khong, c.chua, n ? (c.khong + c.thay) / n : 0, n ? c.khong / n : 0];
  }
  stores.forEach(function (s) { o2.push(line_(s, rows.filter(function (r) { return str_(r['Siêu thị']) === s; }))); });
  o2.push(line_('TỔNG (cả Văn phòng chính)', rows));
  put(xs, 1, 1, o2);
  xs.getRange(2, 7, o2.length - 1, 2).setNumberFormat('0.0%');
  xs.setFrozenRows(1);
  var pend = [['Mã NV', 'Họ tên', 'Chức danh', 'Siêu thị', 'Đợt đi', 'Trạng thái']], kho = [['Mã NV', 'Họ tên', 'Chức danh', 'Siêu thị', 'Đợt đi', 'Lúc báo']], subs = [['Mã NV', 'Người đi (thay)', 'Tên ban đầu', 'Siêu thị', 'Đợt đi', 'Ghi chú']];
  rows.forEach(function (r) {
    var z = catOf_(r), base = [str_(r['Mã NV']), str_(r['Họ tên']), str_(r['Chức danh']), str_(r['Siêu thị']), str_(r['Đợt đi'])];
    if (z === 'chua') pend.push(base.concat(['Chưa trả lời']));
    else if (z === 'khong') kho.push(base.concat([str_(r['Thời gian xác nhận'])]));
    else if (z === 'thay') subs.push([base[0], base[1], str_(r['Tên ban đầu']), base[3], base[4], str_(r['Ghi chú thay'])]);
  });
  xs.getRange(1, 10).setValue('CHƯA XÁC NHẬN: ' + (pend.length - 1) + ' người');
  xs.getRange(2, 10, 1, 1).setNumberFormat('@');
  put(xs, 3, 10, pend);
  xs.getRange(1, 17).setValue('ĐÃ XÁC NHẬN KHÔNG THAM GIA, CHƯA CÓ NGƯỜI THAY: ' + (kho.length - 1) + ' người');
  put(xs, 3, 17, kho);
  xs.getRange(4, 17, Math.max(kho.length - 1, 1), 6).setFontColor('#C00000');
  xs.getRange(1, 24).setValue('THAM GIA (NGƯỜI THAY): ' + (subs.length - 1) + ' chỗ, người thay không cần xác nhận');
  put(xs, 3, 24, subs);
}

/** Xóa và tạo lại 2 tab tổng hợp (dùng khi cần sửa công thức). Không đụng tới Danh sách và Lịch sử đổi. */
function taoLaiTabTongHop() {
  ensureLog_();
  refreshTabs_();
}

/** Chạy 1 lần trong trình soạn Apps Script sau khi dán code mới: tạo cột, tab Lịch sử đổi và tab Tổng hợp đổi. */
function capNhat() {
  ensureDataCols_(ss_().getSheetByName(SHEET_DATA));
  ensureLog_();
  ensureSummary_();
  ensureConfirmSheet_();
}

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
