'use strict';
/*
  Đo lượt xem website (tự làm, không dùng Google Analytics, không cookie).
  - Website gửi 1 lượt xem mỗi khi khách mở một mục (Trang chủ, Dịch vụ, So sánh cước…)
  - "Khách" được đếm bằng mã băm IP + trình duyệt, đổi muối mỗi ngày: không lưu IP, không theo dõi khách qua nhiều ngày
  - Lọc bớt bot (Google, Facebook preview, công cụ đo tốc độ…)
  - Trang quản trị xem ở tab "Thống kê"
*/
const crypto = require('crypto');
const express = require('express');

const VIEWS = ['trang-chu', 'dich-vu', 'cua-khau', 'bang-gia', 'tin-tuc', 'lien-he', 'tra-cuu', 'tai-khoan'];
const BOT = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|zalo.*(crawler|preview)|curl|wget|python|axios|node-fetch|go-http|java\//i;
const SELF_HOSTS = ['doortodoor.com.vn', 'www.doortodoor.com.vn'];

module.exports = function mountStats({ app, admin, pool, requireAdmin, rateLimit, publicCors, SESSION_SECRET }) {
  async function initTables() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS page_views (
        id BIGSERIAL PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        view TEXT NOT NULL,
        ref_host TEXT,
        device TEXT NOT NULL,
        visitor TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS page_views_time_idx ON page_views (created_at);
    `);
    await pool.query("DELETE FROM page_views WHERE created_at < now() - interval '400 days'");
  }

  const vnDay = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  function visitorId(req) {
    const salt = crypto.createHmac('sha256', SESSION_SECRET).update('d2d-pv-' + vnDay()).digest();
    return crypto.createHmac('sha256', salt).update((req.ip || '') + '|' + (req.headers['user-agent'] || '')).digest('base64url').slice(0, 16);
  }
  function refHost(r) {
    if (typeof r !== 'string' || !r) return null;
    try {
      const host = new URL(r).hostname.replace(/^www\./, '').toLowerCase().slice(0, 100);
      return SELF_HOSTS.some(h => h.replace(/^www\./, '') === host) ? null : host;
    } catch { return null; }
  }

  // text/plain để trình duyệt gửi thẳng, không cần hỏi trước (preflight)
  const pvLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 200 });
  app.post('/api/pv', publicCors, pvLimit, express.text({ type: '*/*', limit: '2kb' }), async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (BOT.test(req.headers['user-agent'] || '') || !req.headers['user-agent']) return res.sendStatus(204);
      let b = {}; try { b = JSON.parse(req.body || '{}'); } catch { return res.sendStatus(400); }
      const view = VIEWS.includes(b.v) ? b.v : 'khac';
      const w = Number(b.w) || 0;
      const device = w && w < 760 ? 'mobile' : w && w < 1100 ? 'tablet' : 'desktop';
      await pool.query('INSERT INTO page_views (view, ref_host, device, visitor) VALUES ($1, $2, $3, $4)', [view, refHost(b.r), device, visitorId(req)]);
      res.sendStatus(204);
    } catch (e) { console.error('pv', e.message); res.sendStatus(204); }
  });

  /* ---------- Quản trị: số liệu ---------- */
  admin.get('/stats', requireAdmin, async (req, res, next) => {
    try {
      const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
      const TZ = "AT TIME ZONE 'Asia/Ho_Chi_Minh'";
      // mốc bắt đầu: 0h ngày (days-1) trước, giờ Việt Nam
      const since = `(date_trunc('day', now() ${TZ}) - interval '${days - 1} days') AT TIME ZONE 'Asia/Ho_Chi_Minh'`;
      const todayStart = `date_trunc('day', now() ${TZ}) AT TIME ZONE 'Asia/Ho_Chi_Minh'`;
      const [series, top, refs, devices, totals, today, leads, chats, orders, signups] = await Promise.all([
        pool.query(`SELECT to_char(d, 'YYYY-MM-DD') AS day, coalesce(v.views, 0)::int AS views, coalesce(v.visitors, 0)::int AS visitors
                    FROM generate_series(date_trunc('day', now() ${TZ}) - interval '${days - 1} days', date_trunc('day', now() ${TZ}), interval '1 day') d
                    LEFT JOIN (SELECT date_trunc('day', created_at ${TZ}) AS day, count(*) AS views, count(DISTINCT visitor) AS visitors
                               FROM page_views WHERE created_at >= ${since} GROUP BY 1) v ON v.day = d ORDER BY d`),
        pool.query(`SELECT view, count(*)::int AS n FROM page_views WHERE created_at >= ${since} GROUP BY view ORDER BY n DESC`),
        pool.query(`SELECT coalesce(ref_host, '') AS ref, count(DISTINCT (visitor, date_trunc('day', created_at ${TZ})))::int AS n
                    FROM page_views WHERE created_at >= ${since} GROUP BY 1 ORDER BY n DESC LIMIT 12`),
        pool.query(`SELECT device, count(DISTINCT (visitor, date_trunc('day', created_at ${TZ})))::int AS n FROM page_views WHERE created_at >= ${since} GROUP BY device ORDER BY n DESC`),
        pool.query(`SELECT count(*)::int AS views, count(DISTINCT (visitor, date_trunc('day', created_at ${TZ})))::int AS visitors FROM page_views WHERE created_at >= ${since}`),
        pool.query(`SELECT count(*)::int AS views, count(DISTINCT visitor)::int AS visitors FROM page_views WHERE created_at >= ${todayStart}`),
        pool.query(`SELECT count(*)::int AS n FROM leads WHERE created_at >= ${since}`),
        pool.query(`SELECT count(*)::int AS n FROM chat_messages WHERE role = 'user' AND created_at >= ${since}`).catch(() => ({ rows: [{ n: 0 }] })),
        pool.query(`SELECT count(*)::int AS n FROM orders WHERE created_at >= ${since}`).catch(() => ({ rows: [{ n: 0 }] })),
        pool.query(`SELECT count(*)::int AS n FROM customers WHERE created_at >= ${since}`).catch(() => ({ rows: [{ n: 0 }] }))
      ]);
      const first = await pool.query('SELECT min(created_at) AS t FROM page_views');
      res.json({
        days, since_first: first.rows[0].t,
        today: today.rows[0], totals: totals.rows[0],
        series: series.rows, top: top.rows, refs: refs.rows, devices: devices.rows,
        leads: leads.rows[0].n, chats: chats.rows[0].n, orders: orders.rows[0].n, signups: signups.rows[0].n
      });
    } catch (e) { next(e); }
  });

  return { initTables };
};
