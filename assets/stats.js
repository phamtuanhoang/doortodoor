/* Gửi lượt xem về máy chủ doortodoor (tab Thống kê trong trang quản trị).
   Không cookie, không lưu IP. Mỗi lần khách mở một mục của website tính 1 lượt xem. */
(function () {
  var API = (window.D2D_API || '').replace(/\/$/, '');
  if (!API || /^(localhost|127\.)/.test(location.hostname) && API.indexOf('localhost') < 0) return;
  var VIEWS = ['trang-chu', 'dich-vu', 'cua-khau', 'bang-gia', 'tin-tuc', 'lien-he', 'tra-cuu', 'tai-khoan'];
  var last = null, first = true;
  function current() {
    var h = location.hash.slice(1).split('/')[0];
    if (h.indexOf('nguon-') === 0) h = 'cua-khau';
    return VIEWS.indexOf(h) >= 0 ? h : 'trang-chu';
  }
  function send() {
    var v = current();
    if (v === last) return; // chuyển giữa các trang con của cùng một mục không tính thêm
    last = v;
    var body = JSON.stringify({ v: v, r: first ? document.referrer : '', w: window.innerWidth });
    first = false;
    try { fetch(API + '/api/pv', { method: 'POST', body: body, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(function () {}); } catch (e) {}
  }
  window.addEventListener('hashchange', send);
  send();
})();
