const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*'
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type'
        }
      });
    }

    if (!url.pathname.startsWith('/api/')) {
      return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not Found', { status: 404 });
    }

    const db = env.DB;
    if (!db) return json({ error: 'DB binding missing' }, 500);

    try {
      // 获取全部商品点赞数
      if (url.pathname === '/api/likes' && request.method === 'GET') {
        const { results } = await db.prepare('SELECT product_id, likes_count FROM product_stats').all();
        const stats = {};
        for (const r of results || []) stats[r.product_id] = r.likes_count;
        return json({ stats });
      }

      // 点赞 / 取消点赞
      if (url.pathname === '/api/like' && request.method === 'POST') {
        const body = await request.json();
        const productId = String(body.product_id || '').trim();
        const token = String(body.visitor_token || '').trim();
        const action = body.action === 'unlike' ? 'unlike' : 'like';
        if (!productId || !token) return json({ error: 'Missing product_id or visitor_token' }, 400);

        if (action === 'unlike') {
          const del = await db.prepare('DELETE FROM likes WHERE product_id = ? AND visitor_token = ?')
            .bind(productId, token).run();
          if (del.meta && del.meta.changes > 0) {
            await db.prepare('UPDATE product_stats SET likes_count = MAX(0, likes_count - 1), updated_at = CURRENT_TIMESTAMP WHERE product_id = ?')
              .bind(productId).run();
          }
        } else {
          const ins = await db.prepare('INSERT OR IGNORE INTO likes (product_id, visitor_token) VALUES (?, ?)')
            .bind(productId, token).run();
          if (ins.meta && ins.meta.changes > 0) {
            await db.prepare('INSERT INTO product_stats (product_id, likes_count) VALUES (?, 1) ON CONFLICT(product_id) DO UPDATE SET likes_count = likes_count + 1, updated_at = CURRENT_TIMESTAMP')
              .bind(productId).run();
          }
        }

        const row = await db.prepare('SELECT likes_count FROM product_stats WHERE product_id = ?')
          .bind(productId).first();
        return json({
          product_id: productId,
          likes_count: row ? row.likes_count : 0,
          liked: action === 'like'
        });
      }

      // 提交求购 / 无结果搜索记录
      if (url.pathname === '/api/request' && request.method === 'POST') {
        const body = await request.json();
        const queryText = String(body.query_text || '').trim().slice(0, 500);
        const contactType = String(body.contact_type || 'email').trim().slice(0, 30);
        const contactValue = String(body.contact_value || '').trim().slice(0, 200);
        if (!queryText) return json({ error: 'Empty query' }, 400);

        await db.prepare('INSERT INTO product_requests (query_text, contact_type, contact_value) VALUES (?, ?, ?)')
          .bind(queryText, contactType, contactValue).run();
        return json({ ok: true });
      }

      // 热门趋势关键词
      if (url.pathname === '/api/trending' && request.method === 'GET') {
        const { results } = await db.prepare(
          "SELECT keyword, trend_score, source, expires_at FROM trending_signals WHERE expires_at IS NULL OR expires_at > datetime('now') ORDER BY trend_score DESC LIMIT 50"
        ).all();
        return json({ keywords: results || [] });
      }

      // 管理端查看求购列表（JSON 或 CSV）
      if (url.pathname === '/api/admin/requests' && request.method === 'GET') {
        const token = url.searchParams.get('token');
        const adminToken = env.ADMIN_TOKEN || 'qcgallery-admin';
        if (token !== adminToken) return json({ error: 'Unauthorized' }, 401);

        const { results } = await db.prepare('SELECT * FROM product_requests ORDER BY id DESC LIMIT 500').all();

        if (url.searchParams.get('format') === 'csv') {
          const rows = [['id', 'query_text', 'contact_type', 'contact_value', 'status', 'created_at']];
          for (const r of results || []) {
            rows.push([r.id, r.query_text, r.contact_type, r.contact_value, r.status, r.created_at]);
          }
          const csv = rows.map(row =>
            row.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')
          ).join('\n');
          return new Response(csv, {
            headers: {
              'Content-Type': 'text/csv; charset=utf-8',
              'Content-Disposition': 'attachment; filename="requests.csv"'
            }
          });
        }
        return json({ requests: results || [] });
      }

      return json({ error: 'Not Found' }, 404);
    } catch (e) {
      return json({ error: String(e.message || e) }, 500);
    }
  }
};
