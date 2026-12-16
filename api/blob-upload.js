import { handleUpload } from '@vercel/blob/client';

const DESTRUCTIVE_ACTION_PIN = '1441';

function getBlobToken() {
  if (process.env.BLOB_READ_WRITE_TOKEN) return process.env.BLOB_READ_WRITE_TOKEN.trim();
  const entry = Object.entries(process.env).find(([k, v]) => k.endsWith('_READ_WRITE_TOKEN') && String(v || '').trim());
  return entry ? String(entry[1]).trim() : '';
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const blobToken = getBlobToken();
  if (!blobToken) {
    return res.status(500).json({ error: 'Vercel Blob 스토리지(BLOB_READ_WRITE_TOKEN)가 현재 프로젝트에 연결되어 있지 않습니다.' });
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

    const jsonResponse = await handleUpload({
      token: blobToken,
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
    });

    return res.status(200).json(jsonResponse);
  } catch (error) {
    console.error('Blob upload error:', error);
    return res.status(400).json({ error: error?.message || '파일 업로드 처리 중 오류가 발생했습니다.' });
  }
}
