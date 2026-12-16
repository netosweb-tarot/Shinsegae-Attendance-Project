import { handleUpload } from '@vercel/blob/client';

const DESTRUCTIVE_ACTION_PIN = '1441';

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
  return s.startsWith('vercel_blob_rw_') ? s : '';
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

  const blobToken = getBlobToken();
  if (!blobToken) {
    return res.status(400).json({
      error: '4MB 초과 대용량 파일(동영상 등)은 Vercel 환경변수에 올바른 BLOB_READ_WRITE_TOKEN(vercel_blob_rw_...)이 필요합니다. (4MB 이하 파일은 바로 첨부 가능합니다.)',
    });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const host = req.headers?.host || 'shinsegae-attendance-project.vercel.app';
    const proto = req.headers?.['x-forwarded-proto'] || 'https';
    const webRequest = new Request(`${proto}://${host}${req.url || '/api/blob-upload'}`, {
      method: 'POST',
      headers: req.headers,
      body: JSON.stringify(body),
    });

    const uploadArgs = {
      body,
      request: webRequest,
      onBeforeGenerateToken: async (_pathname, clientPayload) => {
        let parsed = {};
        try {
          parsed = clientPayload ? JSON.parse(clientPayload) : {};
        } catch {
          parsed = {};
        }
        if (String(parsed.confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
          throw new Error('관리자 확인 비밀번호가 일치하지 않습니다.');
        }
        return {
          maximumSizeInBytes: 50 * 1024 * 1024,
          addRandomSuffix: true,
          tokenPayload: JSON.stringify({
            empId: parsed.empId || '',
          }),
        };
      },
      onUploadCompleted: async () => {},
    };
    if (blobToken) uploadArgs.token = blobToken;
    const jsonResponse = await handleUpload(uploadArgs);

    return res.status(200).json(jsonResponse);
  } catch (error) {
    console.error('Blob upload error:', error);
    return res.status(400).json({ error: error?.message || '파일 업로드 처리 중 오류가 발생했습니다.' });
  }
}
