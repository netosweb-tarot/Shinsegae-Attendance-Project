import { put } from '@vercel/blob';

const DESTRUCTIVE_ACTION_PIN = '1441';

export const config = {
  api: {
    bodyParser: false,
  },
};

function getBlobToken() {
  let raw = process.env.BLOB_READ_WRITE_TOKEN || '';
  if (!raw) {
    const entry = Object.entries(process.env).find(([k, v]) => k.endsWith('_READ_WRITE_TOKEN') && String(v || '').trim());
    raw = entry ? entry[1] : '';
  }
  let s = String(raw || '').trim();
  if (s.includes('=')) {
    const idx = s.indexOf('=');
    if (s.slice(0, idx).trim().endsWith('TOKEN')) {
      s = s.slice(idx + 1).trim();
    }
  }
  s = s.replace(/^["'`]+|["'`]+$/g, '').trim();
  if (!s.startsWith('vercel_blob_rw_')) {
    // 잘못된 토큰 값이 환경변수에 들어있으면 @vercel/blob이 OIDC 대신 잘못된 토큰을 읽지 않도록 제거
    if (process.env.BLOB_READ_WRITE_TOKEN) {
      delete process.env.BLOB_READ_WRITE_TOKEN;
    }
    return '';
  }
  return s;
}

function hasBlobStorageConfigured() {
  return Boolean(
    getBlobToken() ||
      process.env.BLOB_STORE_ID ||
      Object.keys(process.env).some((k) => k.endsWith('_STORE_ID'))
  );
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  if (!hasBlobStorageConfigured()) {
    return res.status(500).json({ error: 'Vercel Blob 스토리지가 현재 프로젝트에 연결되어 있지 않습니다.' });
  }
  const blobToken = getBlobToken();

  try {
    const confirmPin = String(req.headers['x-confirm-pin'] || '').trim();
    if (confirmPin !== DESTRUCTIVE_ACTION_PIN) {
      return res.status(401).json({ error: '관리자 확인 비밀번호가 일치하지 않습니다.' });
    }

    const folderRaw = String(req.query?.folder || 'interviews').replace(/[^a-zA-Z0-9_-]/g, '');
    const allowedFolders = new Set(['interviews', 'monthly_reports']);
    const folder = allowedFolders.has(folderRaw) ? folderRaw : 'interviews';
    const empId = String(req.query?.empId || 'common').replace(/[^a-zA-Z0-9_-]/g, '');
    const rawName = String(req.query?.filename || 'file');
    const safeName = rawName.replace(/[^\w.\-가-힣() ]+/g, '_').slice(0, 120) || 'file';
    const contentType = String(req.headers['content-type'] || 'application/octet-stream');

    const chunks = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const buffer = Buffer.concat(chunks);
    if (!buffer || buffer.length === 0) {
      return res.status(400).json({ error: '업로드할 파일 데이터가 비어 있습니다.' });
    }

    const pathname = `${folder}/${empId}/${Date.now()}_${safeName}`;
    const putOptions = {
      access: 'public',
      addRandomSuffix: true,
      contentType,
    };
    if (blobToken) putOptions.token = blobToken;
    const blob = await put(pathname, buffer, putOptions);

    return res.status(200).json({
      ok: true,
      url: blob.url,
      pathname: blob.pathname,
      contentType: blob.contentType || contentType,
      size: buffer.length,
    });
  } catch (err) {
    console.error('Direct blob upload error:', err);
    return res.status(500).json({ error: err?.message || '파일 업로드 중 서버 오류가 발생했습니다.' });
  }
}
