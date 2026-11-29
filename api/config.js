// Vercel Serverless Function: 從 Vercel 環境變數提供公開的 Supabase 連線設定
// 在 Vercel Settings -> Environment Variables 設定 SUPABASE_URL 與 SUPABASE_ANON_KEY 後，
// 未來覆蓋更新 public/index.html 就不用再手動貼回 Key。
module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const supabaseUrl = (process.env.SUPABASE_URL || 'https://twwnibfzuznfkfukxofy.supabase.co').trim();
  const supabaseAnonKey = (process.env.SUPABASE_ANON_KEY || '').trim();
  res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
  return res.status(200).json({ supabaseUrl, supabaseAnonKey });
};
