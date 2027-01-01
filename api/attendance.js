import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// Initial 6 employees from PPTX & XLSX
const DEFAULT_EMPLOYEES = [
  { empId: '25120101', name: '홍성진', department: '신세계 주차통합센터', seatNo: '2005', shiftType: '오전', hireDate: '2025-12-01' },
  { empId: '25120102', name: '박정현', department: '신세계 주차통합센터', seatNo: '2008', shiftType: '오전', hireDate: '2025-12-01' },
  { empId: '25120104', name: '김재혁', department: '신세계 주차통합센터', seatNo: '2004', shiftType: '오전', hireDate: '2025-12-01' },
  { empId: '26072201', name: '장새아', department: '신세계 주차통합센터', seatNo: '2003', shiftType: '석간', hireDate: '2026-07-22' },
  { empId: '26102001', name: '김상희', department: '신세계 주차통합센터', seatNo: '2001', shiftType: '석간', hireDate: '2026-10-20' },
  { empId: '26110201', name: '장혜선', department: '신세계 주차통합센터', seatNo: '2002', shiftType: '석간', hireDate: '2026-11-02' },
];

const DEFAULT_HIRE_DATE_BY_NAME = {
  홍성진: '2025-12-01',
  박정현: '2025-12-01',
  김재혁: '2025-12-01',
  권지영: '2025-12-01',
  장새아: '2026-07-22',
  김상희: '2026-10-20',
  장혜선: '2026-11-02',
};

const DEFAULT_ADMIN_PIN = '1440';
const DESTRUCTIVE_ACTION_PIN = '1441';
const SERVER_BUILD_ID = process.env.VERCEL_GIT_COMMIT_SHA || process.env.VERCEL_DEPLOYMENT_ID || 'local-dev';

function hashPassword(pw) {
  return crypto
    .createHash('sha256')
    .update(`ssg_parking_attendance_salt_v1:${String(pw || '').trim()}`)
    .digest('hex');
}

function loadEnvFromDisk() {
  const envVars = {};
  try {
    const candidates = [
      path.resolve(process.cwd(), '.env.local'),
      path.resolve(process.cwd(), '.env'),
      path.resolve(process.cwd(), '..', '..', 'AI 타로 관련', '.env.local'),
      path.resolve(process.cwd(), '..', '..', 'AI 타로 관련', '.env'),
    ];
    for (const fullPath of candidates) {
      if (fs.existsSync(fullPath)) {
        const content = fs.readFileSync(fullPath, 'utf-8');
        for (const line of content.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) continue;
          const idx = trimmed.indexOf('=');
          if (idx > 0) {
            const k = trimmed.slice(0, idx).trim();
            let v = trimmed.slice(idx + 1).trim();
            if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
              v = v.slice(1, -1);
            }
            if (!(k in envVars)) {
              envVars[k] = v;
            }
          }
        }
      }
    }
  } catch {
    // ignore
  }
  return envVars;
}

function getUpstashConfig() {
  const diskEnv = loadEnvFromDisk();
  const url = (
    process.env.KV_REST_API_URL ||
    process.env.UPSTASH_REDIS_REST_URL ||
    diskEnv.KV_REST_API_URL ||
    diskEnv.UPSTASH_REDIS_REST_URL ||
    ''
  ).trim();
  const token = (
    process.env.KV_REST_API_TOKEN ||
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    diskEnv.KV_REST_API_TOKEN ||
    diskEnv.UPSTASH_REDIS_REST_TOKEN ||
    ''
  ).trim();

  if (url && token) {
    return { url, token };
  }
  return null;
}

const LOCAL_DB_PATH = process.env.VERCEL
  ? path.join(os.tmpdir(), 'ssg_attendance_db.json')
  : path.resolve(process.cwd(), 'data', 'ssg_attendance_db.json');

function readLocalDb() {
  try {
    if (fs.existsSync(LOCAL_DB_PATH)) {
      const raw = fs.readFileSync(LOCAL_DB_PATH, 'utf-8');
      return JSON.parse(raw);
    }
  } catch (e) {
    console.warn('Failed to read local attendance db:', e);
  }
  return {};
}

function writeLocalDb(data) {
  try {
    const dir = path.dirname(LOCAL_DB_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(LOCAL_DB_PATH, JSON.stringify(data, null, 2), 'utf-8');
  } catch (e) {
    console.warn('Failed to write local attendance db:', e);
  }
}

let currentReqRedisOps = 0;

async function kvIncrBy(key, amount) {
  const n = Number(amount || 0);
  if (!n) return;
  const cfg = getUpstashConfig();
  if (cfg) {
    await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['INCRBY', key, n]),
    });
    return;
  }
  const db = readLocalDb();
  db[key] = Number(db[key] || 0) + n;
  writeLocalDb(db);
}

async function kvInfoMemory() {
  const cfg = getUpstashConfig();
  if (!cfg) return null;
  try {
    const resp = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['INFO', 'memory']),
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    const raw = String(data?.result || '');
    const m = raw.match(/used_memory:(\d+)/);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

async function fetchUpstashOfficialStats() {
  const email = String(process.env.UPSTASH_EMAIL || '').trim();
  const apiKey = String(process.env.UPSTASH_API_KEY || '').trim();
  if (!email || !apiKey) {
    return { available: false, error: '' };
  }
  const authHeader = `Basic ${Buffer.from(`${email}:${apiKey}`).toString('base64')}`;
  try {
    let dbId = String(process.env.UPSTASH_DB_ID || '').trim();
    let dbName = '';
    const cfg = getUpstashConfig();
    let targetHost = '';
    if (cfg?.url) {
      try {
        targetHost = new URL(cfg.url).hostname.toLowerCase();
      } catch {}
    }

    if (!dbId) {
      const listResp = await fetch('https://api.upstash.com/v2/redis/databases', {
        headers: { Authorization: authHeader },
      });
      if (!listResp.ok) {
        return { available: false, error: `Upstash DB 목록 조회 실패 (${listResp.status})` };
      }
      const dbs = await listResp.json();
      if (!Array.isArray(dbs) || dbs.length === 0) {
        return { available: false, error: 'Upstash DB를 찾을 수 없습니다.' };
      }
      const matched =
        (targetHost &&
          dbs.find((d) => String(d?.endpoint || '').toLowerCase() === targetHost)) ||
        dbs[0];
      dbId = String(matched?.database_id || '').trim();
      dbName = String(matched?.database_name || '').trim();
      if (!dbId) {
        return { available: false, error: 'Upstash DB ID를 확인하지 못했습니다.' };
      }
    }

    const statsResp = await fetch(`https://api.upstash.com/v2/redis/stats/${encodeURIComponent(dbId)}`, {
      headers: { Authorization: authHeader },
    });
    if (!statsResp.ok) {
      return { available: false, error: `Upstash 통계 조회 실패 (${statsResp.status})` };
    }
    const stats = await statsResp.json();
    const monthlyUsed =
      typeof stats?.total_monthly_requests === 'number'
        ? stats.total_monthly_requests
        : Number(stats?.total_monthly_read_requests || 0) + Number(stats?.total_monthly_write_requests || 0);
    const currentStorage =
      typeof stats?.current_storage === 'number' ? stats.current_storage : null;

    return {
      available: true,
      dbId,
      dbName,
      monthlyUsed,
      currentStorage,
      error: '',
    };
  } catch (err) {
    return { available: false, error: err?.message || 'Upstash API 연동 오류' };
  }
}

async function kvGet(key) {
  currentReqRedisOps += 1;
  const cfg = getUpstashConfig();
  if (cfg) {
    const resp = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['GET', key]),
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`Upstash GET error (${resp.status})${errText ? ': ' + errText.slice(0, 160) : ''}`);
    }
    const data = await resp.json();
    if (data.result === null || data.result === undefined) return null;
    if (typeof data.result === 'string') {
      try {
        return JSON.parse(data.result);
      } catch {
        return data.result;
      }
    }
    return data.result;
  }

  const db = readLocalDb();
  return db[key] ?? null;
}

async function kvSet(key, value) {
  currentReqRedisOps += 1;
  const cfg = getUpstashConfig();
  if (cfg) {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value);
    const resp = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['SET', key, serialized]),
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`Upstash SET error (${resp.status})${errText ? ': ' + errText.slice(0, 160) : ''}`);
    }
    return true;
  }

  const db = readLocalDb();
  db[key] = value;
  writeLocalDb(db);
  return true;
}

async function kvMGet(keys) {
  if (!keys || keys.length === 0) return [];
  currentReqRedisOps += 1;
  const cfg = getUpstashConfig();
  if (cfg) {
    const resp = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['MGET', ...keys]),
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`Upstash MGET error (${resp.status})${errText ? ': ' + errText.slice(0, 160) : ''}`);
    }
    const data = await resp.json();
    const list = Array.isArray(data.result) ? data.result : [];
    return list.map((item) => {
      if (item === null || item === undefined) return null;
      if (typeof item === 'string') {
        try {
          return JSON.parse(item);
        } catch {
          return item;
        }
      }
      return item;
    });
  }

  const db = readLocalDb();
  return keys.map((k) => db[k] ?? null);
}

async function kvDel(key) {
  currentReqRedisOps += 1;
  const cfg = getUpstashConfig();
  if (cfg) {
    const resp = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['DEL', key]),
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`Upstash DEL error (${resp.status})${errText ? ': ' + errText.slice(0, 160) : ''}`);
    }
    return true;
  }

  const db = readLocalDb();
  delete db[key];
  writeLocalDb(db);
  return true;
}

async function kvScanKeys(pattern) {
  const cfg = getUpstashConfig();
  if (cfg) {
    const found = [];
    let cursor = '0';
    let guard = 0;
    do {
      const resp = await fetch(cfg.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(['SCAN', cursor, 'MATCH', pattern, 'COUNT', 200]),
      });
      if (!resp.ok) {
        throw new Error(`Upstash SCAN error (${resp.status})`);
      }
      const data = await resp.json();
      const resArr = Array.isArray(data.result) ? data.result : ['0', []];
      cursor = String(resArr[0] ?? '0');
      const batch = Array.isArray(resArr[1]) ? resArr[1] : [];
      found.push(...batch);
      guard++;
    } while (cursor !== '0' && guard < 100);
    return found;
  }

  const db = readLocalDb();
  const regex = new RegExp(
    '^' +
      String(pattern)
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*') +
      '$'
  );
  return Object.keys(db).filter((k) => regex.test(k));
}

async function kvDelMany(keys) {
  if (!keys || keys.length === 0) return 0;
  const cfg = getUpstashConfig();
  if (cfg) {
    let deleted = 0;
    for (let i = 0; i < keys.length; i += 100) {
      const chunk = keys.slice(i, i + 100);
      const resp = await fetch(cfg.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(['DEL', ...chunk]),
      });
      if (!resp.ok) {
        throw new Error(`Upstash DEL error (${resp.status})`);
      }
      deleted += chunk.length;
    }
    return deleted;
  }

  const db = readLocalDb();
  let deleted = 0;
  for (const k of keys) {
    if (k in db) {
      delete db[k];
      deleted++;
    }
  }
  writeLocalDb(db);
  return deleted;
}

function isActiveEmp(emp) {
  return Boolean(emp && emp.status !== 'RESIGNED');
}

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
    if (process.env.BLOB_READ_WRITE_TOKEN) {
      delete process.env.BLOB_READ_WRITE_TOKEN;
    }
    return '';
  }
  return s;
}

async function deleteBlobUrls(urls) {
  const valid = (Array.isArray(urls) ? urls : [])
    .map((u) => String(u || '').trim())
    .filter((u) => u.startsWith('https://'));
  const blobToken = getBlobToken();
  const hasOidc = Boolean(process.env.BLOB_STORE_ID || Object.keys(process.env).some((k) => k.endsWith('_STORE_ID')));
  if (valid.length === 0 || (!blobToken && !hasOidc)) return;
  try {
    const { del } = await import('@vercel/blob');
    await del(valid, blobToken ? { token: blobToken } : undefined);
  } catch (err) {
    console.warn('Blob delete warning:', err?.message || err);
  }
}

// Get current KST Date and Time
function getKstNow() {
  const now = new Date();
  const kstMs = now.getTime() + 9 * 60 * 60 * 1000;
  const kst = new Date(kstMs);
  const yyyy = kst.getUTCFullYear();
  const mm = String(kst.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(kst.getUTCDate()).padStart(2, '0');
  const hh = String(kst.getUTCHours()).padStart(2, '0');
  const mi = String(kst.getUTCMinutes()).padStart(2, '0');
  const ss = String(kst.getUTCSeconds()).padStart(2, '0');
  return {
    dateStr: `${yyyy}-${mm}-${dd}`,
    timeStr: `${hh}:${mi}:${ss}`,
    timestampMs: now.getTime(),
  };
}

function timeStrToSeconds(timeStr) {
  if (!timeStr) return 0;
  const parts = String(timeStr).split(':').map(Number);
  const h = parts[0] || 0;
  const m = parts[1] || 0;
  const s = parts[2] || 0;
  return h * 3600 + m * 60 + s;
}

function calcDurationMinutes(startTime, endTime) {
  if (!startTime || !endTime) return 0;
  const s = timeStrToSeconds(startTime);
  const e = timeStrToSeconds(endTime);
  if (e < s && s - e <= 600) {
    return 0;
  }
  let diffSec = e - s;
  if (diffSec < 0) {
    diffSec += 24 * 3600;
  }
  return Math.floor(diffSec / 60);
}

// 식사 시작 시각을 정시(HH:00:00)로 자동 보정 (매시 50분~59분은 다음 정시, 00분~49분은 현재 시의 정시)
function snapMealStartToHour(timeStr) {
  const parts = String(timeStr || '').split(':').map(Number);
  if (parts.length < 2 || isNaN(parts[0]) || isNaN(parts[1])) return timeStr;
  let hh = parts[0];
  const mm = parts[1];
  if (mm >= 50) {
    hh = (hh + 1) % 24;
  }
  return `${String(hh).padStart(2, '0')}:00:00`;
}

async function getEmployees() {
  let emps = await kvGet('ssg_att:employees');
  if (!Array.isArray(emps) || emps.length === 0) {
    emps = DEFAULT_EMPLOYEES;
    await kvSet('ssg_att:employees', emps);
    return emps;
  }
  let changed = false;
  emps = emps.map((e) => {
    if (!e.hireDate && DEFAULT_HIRE_DATE_BY_NAME[e.name]) {
      changed = true;
      return { ...e, hireDate: DEFAULT_HIRE_DATE_BY_NAME[e.name] };
    }
    return e;
  });
  if (changed) {
    await kvSet('ssg_att:employees', emps);
  }
  return emps;
}

async function getAdminHash() {
  let adminObj = await kvGet('ssg_att:admin');
  if (!adminObj || !adminObj.pinHash) {
    adminObj = {
      pinHash: hashPassword(DEFAULT_ADMIN_PIN),
      updatedAt: new Date().toISOString(),
    };
    await kvSet('ssg_att:admin', adminObj);
  }
  return adminObj.pinHash;
}

async function verifyAdminPin(pin) {
  const savedHash = await getAdminHash();
  return savedHash === hashPassword(pin);
}

// 상담사별 독립 키(ssg_att:emp_daily:{date}:{empId}) 사용으로 동시 타각 시 타인 데이터 덮어쓰기(Race Condition) 원천 차단
function detectShiftAdjustmentReason(clockInTime, clockOutTime, shiftType) {
  if (!clockInTime || !clockOutTime) return '';
  const toSec = (t) => {
    const p = String(t).trim().split(':').map(Number);
    if (p.length < 2 || isNaN(p[0]) || isNaN(p[1])) return null;
    return p[0] * 3600 + p[1] * 60 + (p[2] || 0);
  };
  const inS = toSec(clockInTime);
  const outS = toSec(clockOutTime);
  if (inS === null || outS === null || outS <= inS) return '';
  const effIn = Math.ceil(inS / 1800) * 1800;
  const effOut = Math.floor((outS + 120) / 1800) * 1800;
  const stdIn = shiftType === '석간' ? 13 * 3600 : 10 * 3600;
  if (effIn === stdIn) return '';
  if (shiftType !== '석간' && effIn < 10 * 3600) return '';
  if (effOut - effIn !== 9 * 3600) return '';
  const fmtSlot = (s) => {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return m > 0 ? `${h}시 ${m}분` : `${h}시`;
  };
  return `근무시간 조정 (${fmtSlot(effIn)} ~ ${fmtSlot(effOut)})`;
}

function empDailyKey(dateStr, empId) {
  return `ssg_att:emp_daily:${dateStr}:${empId}`;
}

async function getEmployeeDailyRecord(dateStr, empId) {
  const empRec = await kvGet(empDailyKey(dateStr, empId));
  if (empRec !== null && empRec !== undefined) {
    return empRec && empRec._deleted ? null : empRec;
  }
  // 하위 호환: 기존 통합 키(ssg_att:daily:{date})에 저장된 데이터가 있으면 불러옴
  const legacyDaily = await kvGet(`ssg_att:daily:${dateStr}`);
  if (legacyDaily && legacyDaily[empId]) {
    return legacyDaily[empId];
  }
  return null;
}

async function setEmployeeDailyRecord(dateStr, empId, record) {
  if (record === null) {
    // 레거시 통합 키에 남아있을 수 있는 과거 데이터까지 확실히 덮어쓰기 위해 _deleted 마커 저장
    await kvSet(empDailyKey(dateStr, empId), { _deleted: true });
  } else {
    await kvSet(empDailyKey(dateStr, empId), record);
  }
}

async function getDailyData(dateStr, employeesList = null) {
  const employees = employeesList || (await getEmployees());
  const legacyKey = `ssg_att:daily:${dateStr}`;
  const empKeys = employees.map((e) => empDailyKey(dateStr, e.empId));
  const values = await kvMGet([legacyKey, ...empKeys]);

  const legacyDaily = (values[0] && typeof values[0] === 'object') ? values[0] : {};
  const merged = { ...legacyDaily };

  employees.forEach((emp, idx) => {
    const empVal = values[idx + 1];
    if (empVal !== null && empVal !== undefined) {
      if (empVal._deleted) {
        delete merged[emp.empId];
      } else {
        merged[emp.empId] = empVal;
      }
    }
  });

  return merged;
}

function getDateRangeArray(startDate, endDate) {
  const result = [];
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  if (isNaN(start.getTime()) || isNaN(end.getTime()) || start > end) {
    return [startDate];
  }
  const cur = new Date(start);
  let count = 0;
  while (cur <= end && count < 366) {
    const yyyy = cur.getUTCFullYear();
    const mm = String(cur.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(cur.getUTCDate()).padStart(2, '0');
    result.push(`${yyyy}-${mm}-${dd}`);
    cur.setUTCDate(cur.getUTCDate() + 1);
    count++;
  }
  return result;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const body = req.body || {};
  const { action } = body;
  const nowKst = getKstNow();
  currentReqRedisOps = 0;

  try {

    // 1. 초기 상태 조회 (자리번호 기반 상담사 인식 및 당일 근태 상태)
    if (action === 'init') {
      const dateStr = body.date || nowKst.dateStr;
      const employees = await getEmployees();
      const daily = await getDailyData(dateStr, employees);
      return res.status(200).json({
        ok: true,
        buildId: SERVER_BUILD_ID,
        serverDate: nowKst.dateStr,
        serverTime: nowKst.timeStr,
        serverTimestampMs: nowKst.timestampMs,
        employees,
        daily,
      });
    }

    // 2. 근태 타각 (출근 / 퇴근 / 휴식 토글 / 식사 토글) — 상담사별 독립 키에만 저장하여 동시 접속 덮어쓰기 0%
    if (action === 'punch') {
      const { empId, punchType, date } = body;
      // 관리자 일일 초기화(RESET_TODAY)만 지정 날짜 허용, 일반 타각은 항상 서버 표준 KST 오늘 날짜 강제 (밤샘 PC 어제 날짜 오기록 원천 차단)
      const targetDate = punchType === 'RESET_TODAY' ? (date || nowKst.dateStr) : nowKst.dateStr;
      // PC 시계 조작 방지를 위해 항상 표준 서버 시간(nowKst.timeStr)을 기준으로 기록
      const timeStr = nowKst.timeStr;

      const employees = await getEmployees();
      const emp = employees.find((e) => e.empId === empId);
      if (!emp) {
        return res.status(404).json({ error: '해당 상담사 정보를 찾을 수 없습니다.' });
      }

      const existingRec = await getEmployeeDailyRecord(targetDate, empId);
      const record = existingRec || {
        empId,
        workDate: targetDate,
        clockInDate: '',
        clockInTime: '',
        clockOutDate: '',
        clockOutTime: '',
        meals: [],
        rests: [],
      };

      if (!Array.isArray(record.meals)) record.meals = [];
      if (!Array.isArray(record.rests)) record.rests = [];

      if (punchType === 'CLOCK_IN') {
        if (!record.clockInTime) {
          record.clockInDate = targetDate;
          record.clockInTime = timeStr;
        } else {
          return res.status(400).json({ error: `이미 출근 처리되었습니다. (${record.clockInTime})` });
        }
      } else if (punchType === 'CLOCK_OUT') {
        if (!record.clockInTime) {
          return res.status(400).json({ error: '출근 기록이 없습니다. 먼저 출근 버튼을 눌러주세요.' });
        }
        // 진행 중인 휴식/식사가 있으면 자동 종료 처리
        const openRest = record.rests.find((r) => !r.endTime);
        if (openRest) {
          openRest.endTime = timeStr;
          openRest.durationMin = calcDurationMinutes(openRest.startTime, timeStr);
        }
        const openMeal = record.meals.find((m) => !m.endTime);
        if (openMeal) {
          openMeal.endTime = timeStr;
          openMeal.durationMin = calcDurationMinutes(openMeal.startTime, timeStr);
        }
        record.clockOutDate = nowKst.dateStr;
        record.clockOutTime = timeStr;
      } else if (punchType === 'CANCEL_CLOCK_OUT') {
        if (!record.clockOutTime) {
          return res.status(400).json({ error: '현재 퇴근 처리된 상태가 아닙니다.' });
        }
        record.clockOutDate = '';
        record.clockOutTime = '';
      } else if (punchType === 'REST_TOGGLE') {
        if (!record.clockInTime) {
          return res.status(400).json({ error: ' 먼저 출근 버튼을 눌러주세요.' });
        }
        if (record.clockOutTime) {
          return res.status(400).json({ error: '이미 퇴근 처리된 상태입니다.' });
        }
        const openMeal = record.meals.find((m) => !m.endTime);
        if (openMeal) {
          return res.status(400).json({ error: '현재 식사 중입니다. 식사를 먼저 종료해 주세요.' });
        }

        const openRest = record.rests.find((r) => !r.endTime);
        if (openRest) {
          // 휴식 종료
          openRest.endTime = timeStr;
          openRest.durationMin = calcDurationMinutes(openRest.startTime, timeStr);
        } else {
          // 휴식 시작
          record.rests.push({
            id: `rest_${Date.now()}`,
            startTime: timeStr,
            endTime: '',
            durationMin: 0,
          });
        }
      } else if (punchType === 'MEAL_TOGGLE') {
        if (!record.clockInTime) {
          return res.status(400).json({ error: '먼저 출근 버튼을 눌러주세요.' });
        }
        if (record.clockOutTime) {
          return res.status(400).json({ error: '이미 퇴근 처리된 상태입니다.' });
        }
        const openRest = record.rests.find((r) => !r.endTime);
        if (openRest) {
          return res.status(400).json({ error: '현재 휴식 중입니다. 휴식을 먼저 종료해 주세요.' });
        }

        const openMeal = record.meals.find((m) => !m.endTime);
        if (openMeal) {
          // 식사 종료
          openMeal.endTime = timeStr;
          openMeal.durationMin = calcDurationMinutes(openMeal.startTime, timeStr);
        } else {
          // 하루 1회 제한 체크
          if (record.meals.length >= 1) {
            return res.status(400).json({ error: '식사는 하루 1회만 기록할 수 있습니다.' });
          }
          // 식사 시작 (교대 식사 밀림 방지를 위해 시작 시각을 정시 HH:00:00 기준으로 기록)
          const mealStartHour = snapMealStartToHour(timeStr);
          record.meals = [
            {
              id: `meal_${Date.now()}`,
              startTime: mealStartHour,
              actualStartTime: timeStr,
              endTime: '',
              durationMin: 0,
            },
          ];
        }
      } else if (punchType === 'CANCEL_MEAL') {
        record.meals = [];
      } else if (punchType === 'RESET_TODAY') {
        // 당일 일일 근태 기록 초기화 (비밀번호 1441 확인)
        if (String(body.confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
          return res.status(401).json({ error: '초기화 비밀번호가 일치하지 않습니다.' });
        }
        await setEmployeeDailyRecord(targetDate, empId, null);
        const updatedDaily = await getDailyData(targetDate, employees);
        return res.status(200).json({ ok: true, record: null, daily: updatedDaily });
      } else {
        return res.status(400).json({ error: '알 수 없는 요청입니다.' });
      }

      await setEmployeeDailyRecord(targetDate, empId, record);
      const updatedDaily = await getDailyData(targetDate, employees);

      return res.status(200).json({
        ok: true,
        buildId: SERVER_BUILD_ID,
        record,
        daily: updatedDaily,
        serverDate: targetDate,
        serverTime: timeStr,
      });
    }

    // 3. 관리자 로그인 확인
    if (action === 'admin_login') {
      const { pin } = body;
      const isValid = await verifyAdminPin(pin);
      if (!isValid) {
        return res.status(401).json({ ok: false, error: '관리자 비밀번호가 일치하지 않습니다.' });
      }
      return res.status(200).json({ ok: true });
    }

    // 4. 관리자 기간별/상담사별 근태 통계 조회 (레거시 통합 키 + 상담사별 독립 키 모두 병합 조회)
    if (action === 'query_stats') {
      const { startDate, endDate } = body;
      const sDate = startDate || nowKst.dateStr;
      const eDate = endDate || sDate;
      const dates = getDateRangeArray(sDate, eDate);
      const employees = await getEmployees();

      const legacyKeys = dates.map((d) => `ssg_att:daily:${d}`);
      const empKeys = [];
      for (const d of dates) {
        for (const emp of employees) {
          empKeys.push(empDailyKey(d, emp.empId));
        }
      }

      const allKeys = [...legacyKeys, ...empKeys];
      const allValues = await kvMGet(allKeys);

      const recordsByDate = {};
      dates.forEach((d, dIdx) => {
        const legacyDaily = (allValues[dIdx] && typeof allValues[dIdx] === 'object') ? allValues[dIdx] : {};
        recordsByDate[d] = { ...legacyDaily };
      });

      let offset = legacyKeys.length;
      const empById = Object.fromEntries(employees.map((e) => [e.empId, e]));
      const autoSavePromises = [];
      for (const d of dates) {
        for (const emp of employees) {
          const empVal = allValues[offset++];
          if (empVal !== null && empVal !== undefined) {
            if (empVal._deleted) {
              delete recordsByDate[d][emp.empId];
            } else {
              recordsByDate[d][emp.empId] = empVal;
            }
          }
        }
        // 다음날 이후 과거 기록 중 9시간 근무시간 조정(예: 오전조 11시~20시, 석간조 12시~21시) 자동 사유 보정 및 DB 저장
        if (d < nowKst.dateStr) {
          for (const empId of Object.keys(recordsByDate[d] || {})) {
            const rec = recordsByDate[d][empId];
            const emp = empById[empId];
            if (!rec || !emp || rec.shiftAdjustmentApplied) continue;
            const adjReason = detectShiftAdjustmentReason(rec.clockInTime, rec.clockOutTime, emp.shiftType);
            if (adjReason) {
              const updated = {
                ...rec,
                clockInReason: adjReason,
                shiftAdjustmentApplied: true,
              };
              recordsByDate[d][empId] = updated;
              autoSavePromises.push(kvSet(empDailyKey(d, empId), updated));
            }
          }
        }
      }
      if (autoSavePromises.length > 0) {
        await Promise.all(autoSavePromises);
      }

      return res.status(200).json({
        ok: true,
        dates,
        employees,
        recordsByDate,
      });
    }

    // 5. 관리자 비밀번호 변경
    if (action === 'change_password') {
      const { currentPin, newPin } = body;
      const isValid = await verifyAdminPin(currentPin);
      if (!isValid) {
        return res.status(401).json({ error: '현재 비밀번호가 일치하지 않습니다.' });
      }
      if (!newPin || String(newPin).trim().length < 2) {
        return res.status(400).json({ error: '새 비밀번호를 2자리 이상 입력해 주세요.' });
      }
      await kvSet('ssg_att:admin', {
        pinHash: hashPassword(newPin),
        updatedAt: new Date().toISOString(),
      });
      return res.status(200).json({ ok: true });
    }

    // 6. 상담사 신규 등록 / 수정 / 삭제 / PC 최초 설정 잠금 및 관리자 설정 초기화
    if (action === 'bind_seat_device') {
      const { employee, clientLockToken } = body;
      if (!employee || !employee.name || !employee.seatNo) {
        return res.status(400).json({ error: '자리번호와 상담사 이름은 필수 입력 항목입니다.' });
      }

      const employees = await getEmployees();
      const seatNoStr = String(employee.seatNo).trim();
      const idx = employees.findIndex((e) => isActiveEmp(e) && String(e.seatNo) === seatNoStr);

      // 이미 다른 PC에서 잠금(lockToken)된 자리인지 확인
      if (idx !== -1 && employees[idx].lockToken && employees[idx].lockToken !== clientLockToken) {
        return res.status(403).json({
          error: `자리 ${seatNoStr}은(는) 이미 설정이 완료되어 잠금 상태입니다. 변경이 필요하면 관리자에게 [설정 초기화]를 요청해 주세요.`,
        });
      }

      const newLockToken = `lock_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      const existingBySeat = idx !== -1 ? employees[idx] : null;

      const cleanEmp = {
        empId: String(
          employee.empId ||
            existingBySeat?.empId ||
            `${new Date().getFullYear().toString().slice(2)}${String(new Date().getMonth() + 1).padStart(2, '0')}${seatNoStr}`
        ).trim(),
        name: String(employee.name).trim(),
        department: String(employee.department || existingBySeat?.department || '신세계 주차통합센터').trim(),
        seatNo: seatNoStr,
        shiftType:
          employee.shiftType === '석간'
            ? '석간'
            : employee.shiftType === '오전'
            ? '오전'
            : existingBySeat?.shiftType || '오전',
        hireDate: String(employee.hireDate || existingBySeat?.hireDate || DEFAULT_HIRE_DATE_BY_NAME[String(employee.name).trim()] || '').trim(),
        lockToken: newLockToken,
        lockedAt: new Date().toISOString(),
      };

      if (idx !== -1) {
        employees[idx] = cleanEmp;
      } else {
        employees.push(cleanEmp);
      }

      await kvSet('ssg_att:employees', employees);
      return res.status(200).json({
        ok: true,
        employees,
        savedEmployee: cleanEmp,
        lockToken: newLockToken,
      });
    }

    if (action === 'reset_employee_lock') {
      const { empId, seatNo, confirmPin } = body;
      if (String(confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
        return res.status(401).json({ error: '초기화 비밀번호가 일치하지 않습니다.' });
      }
      const employees = await getEmployees();
      const idx = empId
        ? employees.findIndex((e) => e.empId === empId)
        : employees.findIndex((e) => isActiveEmp(e) && seatNo && String(e.seatNo) === String(seatNo));
      if (idx === -1) {
        return res.status(404).json({ error: '해당 상담사를 찾을 수 없습니다.' });
      }
      employees[idx] = {
        ...employees[idx],
        lockToken: '',
        lockedAt: '',
      };
      await kvSet('ssg_att:employees', employees);
      return res.status(200).json({ ok: true, employees });
    }

    if (action === 'save_employee') {
      const { employee, originalEmpId, lookupBySeat } = body;
      const seatNoStr = String(employee?.seatNo || '').trim();
      if (!employee || !employee.name) {
        return res.status(400).json({ error: '이름은 필수 입력 항목입니다.' });
      }

      const employees = await getEmployees();
      const targetPrev = originalEmpId ? employees.find((e) => e.empId === originalEmpId) : null;
      const isEditingResigned = Boolean(targetPrev && !isActiveEmp(targetPrev));
      if (!isEditingResigned && !seatNoStr) {
        return res.status(400).json({ error: '재직 상담사의 자리번호는 필수 입력 항목입니다.' });
      }
      const existingBySeat = seatNoStr
        ? employees.find((e) => isActiveEmp(e) && String(e.seatNo) === seatNoStr)
        : null;
      if (!lookupBySeat && !isEditingResigned && seatNoStr) {
        const seatConflict = employees.find(
          (e) => isActiveEmp(e) && e.empId !== originalEmpId && String(e.seatNo) === seatNoStr
        );
        if (seatConflict) {
          return res.status(409).json({
            error: `자리 No. ${seatNoStr}은(는) 이미 재직 중인 ${seatConflict.name} 상담사가 사용 중입니다.`,
          });
        }
      }

      if (lookupBySeat) {
        // 자리번호 기준으로 기존 재직 상담사 정보를 업데이트하거나 새로 추가
        const cleanEmp = {
          empId: String(
            employee.empId ||
              existingBySeat?.empId ||
              `${new Date().getFullYear().toString().slice(2)}${String(new Date().getMonth() + 1).padStart(2, '0')}${seatNoStr}`
          ).trim(),
          name: String(employee.name).trim(),
          department: String(employee.department || existingBySeat?.department || '신세계 주차통합센터').trim(),
          seatNo: seatNoStr,
          shiftType: employee.shiftType === '석간' ? '석간' : employee.shiftType === '오전' ? '오전' : existingBySeat?.shiftType || '오전',
          hireDate: String(employee.hireDate || existingBySeat?.hireDate || DEFAULT_HIRE_DATE_BY_NAME[String(employee.name).trim()] || '').trim(),
          lockToken: existingBySeat?.lockToken || '',
          lockedAt: existingBySeat?.lockedAt || '',
          status: 'ACTIVE',
        };
        const idx = employees.findIndex((e) => isActiveEmp(e) && String(e.seatNo) === seatNoStr);
        if (idx !== -1) {
          const prevEmpId = employees[idx].empId;
          employees[idx] = cleanEmp;
          // ID(empId)가 그대로이고 이름만 바뀐 경우 기존 기록 유지
          if (!employee.empId) {
            employees[idx].empId = prevEmpId;
          }
        } else {
          employees.push(cleanEmp);
        }
      } else if (originalEmpId) {
        const idx = employees.findIndex((e) => e.empId === originalEmpId);
        if (idx === -1) {
          return res.status(404).json({ error: '수정할 상담사를 찾을 수 없습니다.' });
        }
        const prev = employees[idx];
        // 상담사 ID와 소속은 고유값이므로 수정 시 기존 값 유지
        employees[idx] = {
          ...prev,
          empId: prev.empId,
          department: prev.department || '신세계 주차통합센터',
          name: String(employee.name).trim(),
          seatNo: seatNoStr,
          shiftType: employee.shiftType === '석간' ? '석간' : employee.shiftType === '오전' ? '오전' : prev.shiftType || '오전',
          hireDate:
            employee.hireDate !== undefined
              ? String(employee.hireDate || '').trim()
              : prev.hireDate || '',
        };
      } else {
        const cleanEmp = {
          empId: String(
            employee.empId ||
              `${new Date().getFullYear().toString().slice(2)}${String(new Date().getMonth() + 1).padStart(2, '0')}${seatNoStr}`
          ).trim(),
          name: String(employee.name).trim(),
          department: '신세계 주차통합센터',
          seatNo: seatNoStr,
          shiftType: employee.shiftType === '석간' ? '석간' : '오전',
          hireDate: String(employee.hireDate || '').trim(),
          lockToken: '',
          lockedAt: '',
          status: 'ACTIVE',
        };
        if (employees.some((e) => e.empId === cleanEmp.empId)) {
          return res.status(409).json({ error: '이미 존재하는 상담사 ID입니다.' });
        }
        employees.push(cleanEmp);
      }

      await kvSet('ssg_att:employees', employees);
      const savedEmp =
        (originalEmpId ? employees.find((e) => e.empId === originalEmpId) : null) ||
        employees.find((e) => isActiveEmp(e) && String(e.seatNo) === seatNoStr) ||
        employees[employees.length - 1];
      return res.status(200).json({ ok: true, employees, savedEmployee: savedEmp });
    }

    if (action === 'resign_employee') {
      const { empId, confirmPin } = body;
      if (String(confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
        return res.status(401).json({ error: '퇴사 처리 비밀번호가 일치하지 않습니다.' });
      }
      const employees = await getEmployees();
      const idx = employees.findIndex((e) => e.empId === empId);
      if (idx === -1) {
        return res.status(404).json({ error: '해당 상담사를 찾을 수 없습니다.' });
      }
      employees[idx] = {
        ...employees[idx],
        status: 'RESIGNED',
        resignedAt: nowKst.dateStr,
        seatNo: '',
        lockToken: '',
        lockedAt: '',
      };
      await kvSet('ssg_att:employees', employees);
      return res.status(200).json({ ok: true, employees });
    }

    if (action === 'update_resigned_date') {
      const { empId, resignedAt } = body;
      const targetEmpId = String(empId || '').trim();
      const targetDate = String(resignedAt || '').trim();
      if (!targetEmpId) {
        return res.status(400).json({ error: '상담사 정보가 확인되지 않습니다.' });
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
        return res.status(400).json({ error: '올바른 퇴사일(YYYY-MM-DD)을 선택해 주세요.' });
      }
      const employees = await getEmployees();
      const idx = employees.findIndex((e) => e.empId === targetEmpId);
      if (idx === -1) {
        return res.status(404).json({ error: '해당 상담사를 찾을 수 없습니다.' });
      }
      employees[idx] = {
        ...employees[idx],
        resignedAt: targetDate,
      };
      await kvSet('ssg_att:employees', employees);
      return res.status(200).json({ ok: true, employees });
    }

    if (action === 'restore_employee') {
      const { empId, seatNo, confirmPin } = body;
      if (String(confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
        return res.status(401).json({ error: '복귀 처리 비밀번호가 일치하지 않습니다.' });
      }
      const targetEmpId = String(empId || '').trim();
      const employees = await getEmployees();
      const idx = employees.findIndex((e) => e.empId === targetEmpId);
      if (idx === -1) {
        return res.status(404).json({ error: '해당 상담사를 찾을 수 없습니다.' });
      }
      const target = employees[idx];
      // 자리번호가 비어 있으면 미배정('') 상태로 복귀 허용 (추후 수정으로 자리번호 부여 가능)
      const nextSeatNo = String(seatNo ?? '').trim();
      if (nextSeatNo) {
        const conflict = employees.find(
          (e) => e.empId !== targetEmpId && isActiveEmp(e) && String(e.seatNo) === nextSeatNo
        );
        if (conflict) {
          return res.status(409).json({
            error: `현재 재직 중인 ${conflict.name} 상담사가 No. ${nextSeatNo} 자리를 사용 중입니다. 다른 자리번호를 입력하거나 빈칸(미배정)으로 복귀해 주세요.`,
          });
        }
      }
      employees[idx] = {
        ...target,
        status: 'ACTIVE',
        resignedAt: '',
        seatNo: nextSeatNo,
        lockToken: '',
        lockedAt: '',
      };
      await kvSet('ssg_att:employees', employees);
      return res.status(200).json({ ok: true, employees });
    }

    if (action === 'delete_employee') {
      const { empId, confirmPin } = body;
      if (String(confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
        return res.status(401).json({ error: '삭제 비밀번호가 일치하지 않습니다.' });
      }
      const targetEmpId = String(empId || '').trim();
      let employees = await getEmployees();
      employees = employees.filter((e) => e.empId !== targetEmpId);
      await kvSet('ssg_att:employees', employees);

      // 해당 상담사의 모든 일일 근태 데이터(독립 키) 완전 삭제
      const empDailyKeys = await kvScanKeys(`ssg_att:emp_daily:*:${targetEmpId}`);
      const deletedCount = await kvDelMany(empDailyKeys);

      // 레거시 통합 일일 키(ssg_att:daily:*)에 남아있는 해당 상담사 데이터도 함께 제거
      const legacyDailyKeys = await kvScanKeys('ssg_att:daily:*');
      for (const lKey of legacyDailyKeys) {
        const dayObj = await kvGet(lKey);
        if (dayObj && typeof dayObj === 'object' && targetEmpId in dayObj) {
          delete dayObj[targetEmpId];
          await kvSet(lKey, dayObj);
        }
      }

      // 해당 상담사가 작성한 소원 수리 내역도 함께 정리
      const wishes = (await kvGet('ssg_att:wishes')) || [];
      if (Array.isArray(wishes) && wishes.some((w) => w.empId === targetEmpId)) {
        const filteredWishes = wishes.filter((w) => w.empId !== targetEmpId);
        await kvSet('ssg_att:wishes', filteredWishes);
      }

      // 해당 상담사의 면담 일지, 전체 총평, 첨부파일(Blob)도 함께 완전 삭제
      const empInterviews = (await kvGet(`ssg_att:interviews:${targetEmpId}`)) || [];
      if (Array.isArray(empInterviews)) {
        const blobUrls = [];
        for (const item of empInterviews) {
          if (Array.isArray(item?.attachments)) {
            for (const att of item.attachments) {
              if (att?.url) blobUrls.push(att.url);
            }
          }
        }
        await deleteBlobUrls(blobUrls);
      }
      await kvDel(`ssg_att:interviews:${targetEmpId}`);
      await kvDel(`ssg_att:interview_summary:${targetEmpId}`);

      return res.status(200).json({ ok: true, employees, deletedAttendanceCount: deletedCount });
    }

    // 7. 관리자 수동 근태 기록 수정 및 신규 등록 (비밀번호 1441 확인)
    if (action === 'admin_update_record') {
      const { confirmPin, pin, date, empId, updatedRecord } = body;
      const enteredPin = String(confirmPin ?? pin ?? '').trim();
      if (enteredPin !== DESTRUCTIVE_ACTION_PIN) {
        return res.status(401).json({ error: '관리자 확인 비밀번호가 일치하지 않습니다.' });
      }
      const targetDate = String(date || '').trim();
      const targetEmpId = String(empId || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
        return res.status(400).json({ error: '올바른 날짜 형식(YYYY-MM-DD)을 입력해 주세요.' });
      }
      if (!targetEmpId) {
        return res.status(400).json({ error: '상담사를 선택해 주세요.' });
      }

      const normalizeTime = (val) => {
        const s = String(val || '').trim();
        if (!s) return '';
        if (/^\d{2}:\d{2}$/.test(s)) return `${s}:00`;
        if (/^\d{2}:\d{2}:\d{2}$/.test(s)) return s;
        return null;
      };

      const prevRec = await getEmployeeDailyRecord(targetDate, targetEmpId);
      const raw = updatedRecord && typeof updatedRecord === 'object' ? updatedRecord : {};
      const clockInTime = normalizeTime(raw.clockInTime);
      const clockOutTime = normalizeTime(raw.clockOutTime);
      if (clockInTime === null || clockOutTime === null) {
        return res.status(400).json({ error: '출근/퇴근 시간 형식이 올바르지 않습니다. (예: 09:30:00)' });
      }

      const cleanMeals = [];
      const rawMeals = Array.isArray(raw.meals) ? raw.meals : [];
      for (let i = 0; i < rawMeals.length; i++) {
        const m = rawMeals[i] || {};
        const st = normalizeTime(m.startTime);
        const et = normalizeTime(m.endTime);
        if (st === null || et === null) {
          return res.status(400).json({ error: '식사 시간 형식이 올바르지 않습니다.' });
        }
        if (!st && !et) continue;
        if (!st && et) {
          return res.status(400).json({ error: '식사 시작 시간을 입력해 주세요.' });
        }
        const prevMeal = Array.isArray(prevRec?.meals)
          ? prevRec.meals.find((pm) => pm.id && pm.id === m.id) || prevRec.meals[i]
          : null;
        cleanMeals.push({
          id: m.id || `meal_${Date.now()}_${i}`,
          startTime: st,
          endTime: et,
          durationMin: et ? calcDurationMinutes(st, et) : 0,
          reason: typeof m.reason === 'string' ? m.reason.trim().slice(0, 300) : prevMeal?.reason || '',
        });
      }

      const cleanRests = [];
      const rawRests = Array.isArray(raw.rests) ? raw.rests : [];
      for (let i = 0; i < rawRests.length; i++) {
        const r = rawRests[i] || {};
        const st = normalizeTime(r.startTime);
        const et = normalizeTime(r.endTime);
        if (st === null || et === null) {
          return res.status(400).json({ error: '휴게 시간 형식이 올바르지 않습니다.' });
        }
        if (!st && !et) continue;
        if (!st && et) {
          return res.status(400).json({ error: '휴게 시작 시간을 입력해 주세요.' });
        }
        const prevRest = Array.isArray(prevRec?.rests)
          ? prevRec.rests.find((pr) => pr.id && pr.id === r.id) || prevRec.rests[i]
          : null;
        cleanRests.push({
          id: r.id || `rest_${Date.now()}_${i}`,
          startTime: st,
          endTime: et,
          durationMin: et ? calcDurationMinutes(st, et) : 0,
          reason: typeof r.reason === 'string' ? r.reason.trim().slice(0, 300) : prevRest?.reason || '',
        });
      }

      const hasAnyData = Boolean(clockInTime || clockOutTime || cleanMeals.length > 0 || cleanRests.length > 0);
      const cleanRecord = hasAnyData
        ? {
            empId: targetEmpId,
            clockInDate: clockInTime ? targetDate : '',
            clockInTime,
            clockInReason:
              typeof raw.clockInReason === 'string'
                ? raw.clockInReason.trim().slice(0, 300)
                : clockInTime
                ? prevRec?.clockInReason || ''
                : '',
            clockOutDate: clockOutTime ? targetDate : '',
            clockOutTime,
            meals: cleanMeals,
            rests: cleanRests,
          }
        : null;

      await setEmployeeDailyRecord(targetDate, targetEmpId, cleanRecord);
      const employees = await getEmployees();
      const daily = await getDailyData(targetDate, employees);
      return res.status(200).json({ ok: true, record: cleanRecord, daily });
    }

    // 7-2. 초과 사유 저장 (출근 / 식사 / 휴게 초과 시 상담사가 사유 입력·수정)
    if (action === 'save_overtime_reason') {
      const { date, empId, targetType, targetIndex, reason } = body;
      const targetDate = String(date || nowKst.dateStr).trim();
      const targetEmpId = String(empId || '').trim();
      const cleanReason = String(reason || '').trim().slice(0, 300);

      if (!targetEmpId) {
        return res.status(400).json({ error: '상담사 정보가 확인되지 않습니다.' });
      }
      const record = await getEmployeeDailyRecord(targetDate, targetEmpId);
      if (!record) {
        return res.status(404).json({ error: '해당 날짜의 근태 기록을 찾을 수 없습니다.' });
      }

      if (targetType === 'CLOCK_IN') {
        record.clockInReason = cleanReason;
      } else if (targetType === 'MEAL') {
        const idx = Number(targetIndex || 0);
        if (!Array.isArray(record.meals) || !record.meals[idx]) {
          return res.status(404).json({ error: '해당 식사 기록을 찾을 수 없습니다.' });
        }
        record.meals[idx].reason = cleanReason;
      } else if (targetType === 'REST') {
        const idx = Number(targetIndex || 0);
        if (!Array.isArray(record.rests) || !record.rests[idx]) {
          return res.status(404).json({ error: '해당 휴게 기록을 찾을 수 없습니다.' });
        }
        record.rests[idx].reason = cleanReason;
      } else {
        return res.status(400).json({ error: '올바르지 않은 초과 항목입니다.' });
      }

      await setEmployeeDailyRecord(targetDate, targetEmpId, record);
      const employees = await getEmployees();
      const daily = await getDailyData(targetDate, employees);
      return res.status(200).json({ ok: true, record, daily });
    }

    // 7-3. 상담사별 과거 미작성 초과 사유 목록 조회 (오늘 이전 날짜 기준)
    if (action === 'list_missing_reasons') {
      const { empId } = body;
      const targetEmpId = String(empId || '').trim();
      if (!targetEmpId) {
        return res.status(400).json({ error: '상담사 정보가 확인되지 않습니다.' });
      }
      const employees = await getEmployees();
      const emp = employees.find((e) => e.empId === targetEmpId);
      if (!emp) {
        return res.status(404).json({ error: '상담사 정보를 찾을 수 없습니다.' });
      }

      // 최근 31일(어제 ~ 31일 전) 키를 단일 MGET 1회로 조회 (SCAN 반복 제거로 Redis 요청 대폭 절감)
      const [cy, cm, cd] = nowKst.dateStr.split('-').map(Number);
      const pastDates = [];
      for (let back = 1; back <= 31; back++) {
        const dt = new Date(Date.UTC(cy, cm - 1, cd - back));
        const y = dt.getUTCFullYear();
        const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
        const day = String(dt.getUTCDate()).padStart(2, '0');
        pastDates.push(`${y}-${m}-${day}`);
      }
      const pastEmpKeys = pastDates.map((d) => empDailyKey(d, targetEmpId));
      const allVals = pastEmpKeys.length > 0 ? await kvMGet(pastEmpKeys) : [];

      const byDate = {};
      pastDates.forEach((d, idx) => {
        const val = allVals[idx];
        if (val && !val._deleted) {
          byDate[d] = val;
        }
      });

      const toSec = (t) => {
        if (!t) return null;
        const p = String(t).trim().split(':').map(Number);
        if (p.length < 2 || isNaN(p[0]) || isNaN(p[1])) return null;
        return p[0] * 3600 + p[1] * 60 + (p[2] || 0);
      };
      const diffSec = (sT, eT) => {
        const s = toSec(sT);
        const e = toSec(eT);
        if (s === null || e === null) return null;
        if (e < s && s - e <= 600) return 0;
        return e >= s ? e - s : e + 86400 - s;
      };
      const fmtMMSS = (sec) => {
        if (sec === null || sec < 0) return '00:00';
        const m = Math.floor(sec / 60);
        const s = sec % 60;
        return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
      };

      const items = [];
      const sortedDates = Object.keys(byDate).sort((a, b) => b.localeCompare(a));
      const inLimitSec = emp.shiftType === '석간' ? 13 * 3600 : 10 * 3600;

      for (const d of sortedDates) {
        const rec = byDate[d];
        if (!rec) continue;
        const isShiftAdj = Boolean(
          rec.shiftAdjustmentApplied ||
            detectShiftAdjustmentReason(rec.clockInTime, rec.clockOutTime, emp.shiftType)
        );
        if (!isShiftAdj && rec.clockInTime) {
          const inS = toSec(rec.clockInTime);
          if (inS !== null && inS > inLimitSec && !String(rec.clockInReason || '').trim()) {
            items.push({
              date: d,
              targetType: 'CLOCK_IN',
              targetIndex: 0,
              label: '출근 초과',
              timeText: rec.clockInTime,
            });
          }
        }
        const meals = Array.isArray(rec.meals) ? rec.meals : [];
        meals.forEach((m, idx) => {
          if (!m || !m.startTime || !m.endTime) return;
          const ds = diffSec(m.startTime, m.endTime);
          const isOver = ds !== null ? ds > 3600 : Number(m.durationMin || 0) > 60;
          if (isOver && !String(m.reason || '').trim()) {
            items.push({
              date: d,
              targetType: 'MEAL',
              targetIndex: idx,
              label: '식사 초과',
              timeText: `${m.startTime} ~ ${m.endTime} (${fmtMMSS(ds)})`,
            });
          }
        });
        const rests = Array.isArray(rec.rests) ? rec.rests : [];
        rests.forEach((r, idx) => {
          if (!r || !r.startTime || !r.endTime) return;
          const ds = diffSec(r.startTime, r.endTime);
          const isOver = ds !== null ? ds > 600 : Number(r.durationMin || 0) > 10;
          if (isOver && !String(r.reason || '').trim()) {
            items.push({
              date: d,
              targetType: 'REST',
              targetIndex: idx,
              label: `휴게 #${idx + 1} 초과`,
              timeText: `${r.startTime} ~ ${r.endTime} (${fmtMMSS(ds)})`,
            });
          }
        });
      }

      return res.status(200).json({ ok: true, items });
    }

    // 8. 소원 수리 (실명 건의함: 등록 / 조회 / 관리자 확인·답변 / 삭제)
    if (action === 'submit_wish') {
      const { empId, content } = body;
      const trimmedContent = String(content || '').trim();
      if (!empId) {
        return res.status(400).json({ error: '상담사 정보가 확인되지 않습니다. 먼저 자리 설정을 완료해 주세요.' });
      }
      if (!trimmedContent) {
        return res.status(400).json({ error: '소원 수리 내용을 입력해 주세요.' });
      }

      const employees = await getEmployees();
      const emp = employees.find((e) => e.empId === empId);
      if (!emp) {
        return res.status(404).json({ error: '등록된 상담사 정보를 찾을 수 없습니다.' });
      }

      const wishes = (await kvGet('ssg_att:wishes')) || [];
      const newWish = {
        id: `wish_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        empId: emp.empId,
        empName: emp.name,
        seatNo: emp.seatNo,
        content: trimmedContent.slice(0, 5000),
        createdDate: nowKst.dateStr,
        createdTime: nowKst.timeStr,
        status: 'NEW', // 'NEW' | 'CHECKED'
        adminReply: '',
        repliedAt: '',
      };

      wishes.unshift(newWish);
      await kvSet('ssg_att:wishes', wishes);
      return res.status(200).json({ ok: true, wish: newWish, wishes });
    }

    if (action === 'list_wishes') {
      const { empId } = body;
      const wishes = (await kvGet('ssg_att:wishes')) || [];
      const filtered = empId ? wishes.filter((w) => w.empId === empId) : wishes;
      return res.status(200).json({ ok: true, wishes: filtered });
    }

    if (action === 'reply_wish') {
      const { wishId, adminReply, status } = body;
      const wishes = (await kvGet('ssg_att:wishes')) || [];
      const idx = wishes.findIndex((w) => w.id === wishId);
      if (idx === -1) {
        return res.status(404).json({ error: '해당 소원 수리 내역을 찾을 수 없습니다.' });
      }
      const prev = wishes[idx];
      const existingReplies = Array.isArray(prev.replies)
        ? [...prev.replies]
        : prev.adminReply
        ? [{ id: `reply_legacy_${prev.id}`, content: prev.adminReply, createdAt: prev.repliedAt || '' }]
        : [];

      const trimmedReply = String(adminReply || '').trim().slice(0, 5000);
      const nowStr = `${nowKst.dateStr} ${nowKst.timeStr}`;
      if (trimmedReply) {
        existingReplies.push({
          id: `reply_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          content: trimmedReply,
          createdAt: nowStr,
        });
      }

      wishes[idx] = {
        ...prev,
        status: status || 'CHECKED',
        replies: existingReplies,
        adminReply: existingReplies.length > 0 ? existingReplies[existingReplies.length - 1].content : '',
        repliedAt: nowStr,
      };
      await kvSet('ssg_att:wishes', wishes);
      return res.status(200).json({ ok: true, wishes });
    }

    if (action === 'delete_wish_reply') {
      const { wishId, replyId } = body;
      const wishes = (await kvGet('ssg_att:wishes')) || [];
      const idx = wishes.findIndex((w) => w.id === wishId);
      if (idx === -1) {
        return res.status(404).json({ error: '해당 소원 수리 내역을 찾을 수 없습니다.' });
      }
      const prev = wishes[idx];
      const existingReplies = Array.isArray(prev.replies)
        ? [...prev.replies]
        : prev.adminReply
        ? [{ id: `reply_legacy_${prev.id}`, content: prev.adminReply, createdAt: prev.repliedAt || '' }]
        : [];
      const nextReplies = existingReplies.filter((r) => r.id !== replyId);
      wishes[idx] = {
        ...prev,
        replies: nextReplies,
        adminReply: nextReplies.length > 0 ? nextReplies[nextReplies.length - 1].content : '',
      };
      await kvSet('ssg_att:wishes', wishes);
      return res.status(200).json({ ok: true, wishes });
    }

    if (action === 'delete_wish') {
      const { wishId, confirmPin } = body;
      if (String(confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
        return res.status(401).json({ error: '삭제 비밀번호가 일치하지 않습니다.' });
      }
      let wishes = (await kvGet('ssg_att:wishes')) || [];
      wishes = wishes.filter((w) => w.id !== wishId);
      await kvSet('ssg_att:wishes', wishes);
      return res.status(200).json({ ok: true, wishes });
    }

    // 9. 관리자 전용 상담사 면담 일지 & 전체 총평 & 첨부파일 (열람·저장·삭제 모두 비밀번호 1441 확인)
    if (action === 'list_interviews') {
      const { empId, confirmPin } = body;
      if (String(confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
        return res.status(401).json({ error: '열람 비밀번호가 일치하지 않습니다.' });
      }
      const targetEmpId = String(empId || '').trim();
      if (!targetEmpId) {
        return res.status(400).json({ error: '상담사 정보가 확인되지 않습니다.' });
      }
      const [logs, summaryObj] = await Promise.all([
        kvGet(`ssg_att:interviews:${targetEmpId}`),
        kvGet(`ssg_att:interview_summary:${targetEmpId}`),
      ]);
      const sorted = Array.isArray(logs)
        ? [...logs].sort((a, b) => {
            const cmpDate = String(b.date || '').localeCompare(String(a.date || ''));
            if (cmpDate !== 0) return cmpDate;
            return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
          })
        : [];
      const summary =
        summaryObj && typeof summaryObj === 'object'
          ? { content: String(summaryObj.content || ''), updatedAt: String(summaryObj.updatedAt || '') }
          : { content: '', updatedAt: '' };
      return res.status(200).json({ ok: true, logs: sorted, summary });
    }

    if (action === 'save_interview_summary') {
      const { empId, content, confirmPin } = body;
      if (String(confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
        return res.status(401).json({ error: '관리자 확인 비밀번호가 일치하지 않습니다.' });
      }
      const targetEmpId = String(empId || '').trim();
      if (!targetEmpId) {
        return res.status(400).json({ error: '상담사 정보가 확인되지 않습니다.' });
      }
      const trimmed = String(content || '').trim().slice(0, 5000);
      const summary = {
        content: trimmed,
        updatedAt: trimmed ? `${nowKst.dateStr} ${nowKst.timeStr}` : '',
      };
      await kvSet(`ssg_att:interview_summary:${targetEmpId}`, summary);
      return res.status(200).json({ ok: true, summary });
    }

    if (action === 'save_interview') {
      const { empId, date, content, logId, attachments, confirmPin } = body;
      if (String(confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
        return res.status(401).json({ error: '관리자 확인 비밀번호가 일치하지 않습니다.' });
      }
      const targetEmpId = String(empId || '').trim();
      const targetDate = String(date || nowKst.dateStr).trim();
      const trimmedContent = String(content || '').trim().slice(0, 5000);
      const cleanAttachments = (Array.isArray(attachments) ? attachments : [])
        .filter((a) => a && typeof a.url === 'string' && a.url.startsWith('https://'))
        .slice(0, 5)
        .map((a) => ({
          url: String(a.url).trim(),
          name: String(a.name || '첨부파일').trim().slice(0, 200),
          size: Number(a.size || 0),
          contentType: String(a.contentType || '').trim().slice(0, 120),
        }));

      if (!targetEmpId) {
        return res.status(400).json({ error: '상담사 정보가 확인되지 않습니다.' });
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
        return res.status(400).json({ error: '올바른 면담 날짜를 선택해 주세요.' });
      }
      if (!trimmedContent && cleanAttachments.length === 0) {
        return res.status(400).json({ error: '면담 내용 또는 첨부파일을 입력해 주세요.' });
      }

      const key = `ssg_att:interviews:${targetEmpId}`;
      const logs = (await kvGet(key)) || [];
      const list = Array.isArray(logs) ? [...logs] : [];
      const nowStr = `${nowKst.dateStr} ${nowKst.timeStr}`;

      if (logId) {
        const idx = list.findIndex((item) => item.id === logId);
        if (idx === -1) {
          return res.status(404).json({ error: '수정할 면담 일지를 찾을 수 없습니다.' });
        }
        const prevUrls = Array.isArray(list[idx].attachments)
          ? list[idx].attachments.map((a) => a?.url).filter(Boolean)
          : [];
        const nextUrlSet = new Set(cleanAttachments.map((a) => a.url));
        const removedUrls = prevUrls.filter((u) => !nextUrlSet.has(u));
        if (removedUrls.length > 0) {
          await deleteBlobUrls(removedUrls);
        }

        list[idx] = {
          ...list[idx],
          date: targetDate,
          content: trimmedContent,
          attachments: cleanAttachments,
          updatedAt: nowStr,
        };
      } else {
        list.unshift({
          id: `intv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          empId: targetEmpId,
          date: targetDate,
          content: trimmedContent,
          attachments: cleanAttachments,
          createdAt: nowStr,
          updatedAt: '',
        });
      }

      list.sort((a, b) => {
        const cmpDate = String(b.date || '').localeCompare(String(a.date || ''));
        if (cmpDate !== 0) return cmpDate;
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      });

      await kvSet(key, list);
      return res.status(200).json({ ok: true, logs: list });
    }

    if (action === 'delete_interview') {
      const { empId, logId, confirmPin } = body;
      if (String(confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
        return res.status(401).json({ error: '삭제 비밀번호가 일치하지 않습니다.' });
      }
      const targetEmpId = String(empId || '').trim();
      const key = `ssg_att:interviews:${targetEmpId}`;
      const logs = (await kvGet(key)) || [];
      const targetLog = Array.isArray(logs) ? logs.find((item) => item.id === logId) : null;
      if (targetLog && Array.isArray(targetLog.attachments)) {
        await deleteBlobUrls(targetLog.attachments.map((a) => a?.url).filter(Boolean));
      }
      const nextLogs = Array.isArray(logs) ? logs.filter((item) => item.id !== logId) : [];
      await kvSet(key, nextLogs);
      return res.status(200).json({ ok: true, logs: nextLogs });
    }

    if (action === 'delete_blob_file') {
      const { url, confirmPin } = body;
      if (String(confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
        return res.status(401).json({ error: '관리자 확인 비밀번호가 일치하지 않습니다.' });
      }
      await deleteBlobUrls([url]);
      return res.status(200).json({ ok: true });
    }

    // 9-2. 월별 근태 현황 (인사팀 제출용 PDF/엑셀 보관함) — 열람은 비밀번호 불필요, 업로드/메모/삭제만 PIN(1441) 보호
    if (action === 'list_monthly_reports') {
      const rawMap = (await kvGet('ssg_att:monthly_reports')) || {};
      const reports = rawMap && typeof rawMap === 'object' ? rawMap : {};
      return res.status(200).json({ ok: true, reports });
    }

    if (action === 'save_monthly_report_file') {
      const { ym, file, memo, confirmPin } = body;
      if (String(confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
        return res.status(401).json({ error: '관리자 확인 비밀번호가 일치하지 않습니다.' });
      }
      const targetYm = String(ym || '').trim();
      if (!/^\d{4}-\d{2}$/.test(targetYm)) {
        return res.status(400).json({ error: '올바른 연·월(YYYY-MM)을 선택해 주세요.' });
      }
      if (!file || typeof file.url !== 'string' || !file.url.startsWith('https://')) {
        return res.status(400).json({ error: '업로드된 파일 정보가 올바르지 않습니다.' });
      }
      const rawMap = (await kvGet('ssg_att:monthly_reports')) || {};
      const reports = rawMap && typeof rawMap === 'object' ? { ...rawMap } : {};
      const existing =
        reports[targetYm] && typeof reports[targetYm] === 'object'
          ? { ...reports[targetYm], files: Array.isArray(reports[targetYm].files) ? [...reports[targetYm].files] : [] }
          : { ym: targetYm, memo: '', files: [], updatedAt: '' };
      if (existing.files.length >= 10) {
        return res.status(400).json({ error: '한 달에는 최대 10개까지 파일을 보관할 수 있습니다.' });
      }
      const nowStr = `${nowKst.dateStr} ${nowKst.timeStr}`;
      existing.files.unshift({
        id: `mrep_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        url: String(file.url).trim(),
        name: String(file.name || '근태현황 파일').trim().slice(0, 200),
        size: Number(file.size || 0),
        contentType: String(file.contentType || '').trim().slice(0, 120),
        uploadedAt: nowStr,
      });
      if (typeof memo === 'string' && memo.trim()) {
        existing.memo = memo.trim().slice(0, 300);
      }
      existing.updatedAt = nowStr;
      reports[targetYm] = existing;
      await kvSet('ssg_att:monthly_reports', reports);
      return res.status(200).json({ ok: true, reports });
    }

    if (action === 'save_monthly_report_memo') {
      const { ym, memo, confirmPin } = body;
      if (String(confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
        return res.status(401).json({ error: '관리자 확인 비밀번호가 일치하지 않습니다.' });
      }
      const targetYm = String(ym || '').trim();
      if (!/^\d{4}-\d{2}$/.test(targetYm)) {
        return res.status(400).json({ error: '올바른 연·월(YYYY-MM)을 선택해 주세요.' });
      }
      const rawMap = (await kvGet('ssg_att:monthly_reports')) || {};
      const reports = rawMap && typeof rawMap === 'object' ? { ...rawMap } : {};
      const existing =
        reports[targetYm] && typeof reports[targetYm] === 'object'
          ? { ...reports[targetYm], files: Array.isArray(reports[targetYm].files) ? [...reports[targetYm].files] : [] }
          : { ym: targetYm, memo: '', files: [], updatedAt: '' };
      const trimmed = String(memo || '').trim().slice(0, 300);
      existing.memo = trimmed;
      existing.updatedAt = `${nowKst.dateStr} ${nowKst.timeStr}`;
      if (existing.files.length === 0 && !existing.memo) {
        delete reports[targetYm];
      } else {
        reports[targetYm] = existing;
      }
      await kvSet('ssg_att:monthly_reports', reports);
      return res.status(200).json({ ok: true, reports });
    }

    if (action === 'delete_monthly_report_file') {
      const { ym, fileId, confirmPin } = body;
      if (String(confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
        return res.status(401).json({ error: '삭제 비밀번호가 일치하지 않습니다.' });
      }
      const targetYm = String(ym || '').trim();
      const rawMap = (await kvGet('ssg_att:monthly_reports')) || {};
      const reports = rawMap && typeof rawMap === 'object' ? { ...rawMap } : {};
      const existing = reports[targetYm];
      if (!existing || !Array.isArray(existing.files)) {
        return res.status(404).json({ error: '삭제할 파일을 찾을 수 없습니다.' });
      }
      const targetFile = existing.files.find((f) => f && f.id === fileId);
      if (targetFile?.url) {
        await deleteBlobUrls([targetFile.url]);
      }
      const nextFiles = existing.files.filter((f) => f && f.id !== fileId);
      if (nextFiles.length === 0 && !String(existing.memo || '').trim()) {
        delete reports[targetYm];
      } else {
        reports[targetYm] = {
          ...existing,
          files: nextFiles,
          updatedAt: `${nowKst.dateStr} ${nowKst.timeStr}`,
        };
      }
      await kvSet('ssg_att:monthly_reports', reports);
      return res.status(200).json({ ok: true, reports });
    }

    // 10. 기존 DB 식사 시작 시각을 정시(HH:00:00) 기준으로 일괄 보정 (관리자 비밀번호 1441 확인)
    if (action === 'migrate_meals_to_hour') {
      const { confirmPin } = body;
      if (String(confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
        return res.status(401).json({ error: '관리자 확인 비밀번호가 일치하지 않습니다.' });
      }
      const updateRecMeals = (rec) => {
        if (!rec || !Array.isArray(rec.meals) || rec.meals.length === 0) return false;
        let changed = false;
        for (const m of rec.meals) {
          if (!m || !m.startTime) continue;
          const oldStart = m.startTime;
          const newStart = snapMealStartToHour(oldStart);
          const newDur = m.endTime ? calcDurationMinutes(newStart, m.endTime) : 0;
          if (oldStart !== newStart || m.durationMin !== newDur) {
            if (!m.actualStartTime) m.actualStartTime = oldStart;
            m.startTime = newStart;
            m.durationMin = newDur;
            changed = true;
          }
        }
        return changed;
      };

      const empKeys = await kvScanKeys('ssg_att:emp_daily:*');
      const legacyKeys = await kvScanKeys('ssg_att:daily:*');
      let updatedEmpCount = 0;
      let updatedLegacyCount = 0;

      for (const k of empKeys) {
        const rec = await kvGet(k);
        if (!rec || rec._deleted) continue;
        if (updateRecMeals(rec)) {
          await kvSet(k, rec);
          updatedEmpCount++;
        }
      }

      for (const k of legacyKeys) {
        const dayMap = await kvGet(k);
        if (!dayMap || typeof dayMap !== 'object') continue;
        let mapChanged = false;
        for (const empId of Object.keys(dayMap)) {
          if (updateRecMeals(dayMap[empId])) {
            mapChanged = true;
            updatedLegacyCount++;
          }
        }
        if (mapChanged) {
          await kvSet(k, dayMap);
        }
      }

      return res.status(200).json({
        ok: true,
        scannedEmpKeys: empKeys.length,
        scannedLegacyKeys: legacyKeys.length,
        updatedEmpCount,
        updatedLegacyCount,
      });
    }

    // 11. 기존 DB 과거 기록 중 근무시간 조정(9시간 완근) 사유 일괄 자동 보정 (관리자 비밀번호 1441 확인)
    if (action === 'migrate_shift_adjustments') {
      const { confirmPin } = body;
      if (String(confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
        return res.status(401).json({ error: '관리자 확인 비밀번호가 일치하지 않습니다.' });
      }
      const employees = await getEmployees();
      const empById = Object.fromEntries(employees.map((e) => [e.empId, e]));
      const empKeys = await kvScanKeys('ssg_att:emp_daily:*');
      const legacyKeys = await kvScanKeys('ssg_att:daily:*');
      const updatedItems = [];

      for (const k of empKeys) {
        const parts = k.split(':'); // ssg_att:emp_daily:YYYY-MM-DD:empId
        const d = parts[2] || '';
        const empId = parts[3] || '';
        if (!d || d >= nowKst.dateStr) continue;
        const emp = empById[empId];
        if (!emp) continue;
        const rec = await kvGet(k);
        if (!rec || rec._deleted) continue;
        const adjReason = detectShiftAdjustmentReason(rec.clockInTime, rec.clockOutTime, emp.shiftType);
        if (adjReason && (rec.clockInReason !== adjReason || !rec.shiftAdjustmentApplied)) {
          const prevReason = rec.clockInReason || '';
          rec.clockInReason = adjReason;
          rec.shiftAdjustmentApplied = true;
          await kvSet(k, rec);
          updatedItems.push({ date: d, empName: emp.name, prevReason, nextReason: adjReason });
        }
      }

      for (const k of legacyKeys) {
        const d = k.split(':')[2] || '';
        if (!d || d >= nowKst.dateStr) continue;
        const dayMap = await kvGet(k);
        if (!dayMap || typeof dayMap !== 'object') continue;
        let mapChanged = false;
        for (const empId of Object.keys(dayMap)) {
          const emp = empById[empId];
          const rec = dayMap[empId];
          if (!emp || !rec || rec._deleted) continue;
          const adjReason = detectShiftAdjustmentReason(rec.clockInTime, rec.clockOutTime, emp.shiftType);
          if (adjReason && (rec.clockInReason !== adjReason || !rec.shiftAdjustmentApplied)) {
            const prevReason = rec.clockInReason || '';
            rec.clockInReason = adjReason;
            rec.shiftAdjustmentApplied = true;
            mapChanged = true;
            updatedItems.push({ date: d, empName: emp.name, prevReason, nextReason: adjReason, legacy: true });
          }
        }
        if (mapChanged) {
          await kvSet(k, dayMap);
        }
      }

      return res.status(200).json({
        ok: true,
        updatedCount: updatedItems.length,
        updatedItems,
      });
    }

    // 12. 특정 날짜 이전의 근태 기록만 완전 삭제 (상담사 명단·소원수리·면담일지·월별현황은 보존, PIN 1441 필수)
    if (action === 'purge_attendance_before') {
      const { beforeDate, confirmPin } = body;
      if (String(confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
        return res.status(401).json({ error: '삭제 비밀번호가 일치하지 않습니다.' });
      }
      const cutoff = String(beforeDate || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(cutoff)) {
        return res.status(400).json({ error: '올바른 기준 날짜(YYYY-MM-DD)를 입력해 주세요.' });
      }
      const [empKeys, legacyKeys] = await Promise.all([
        kvScanKeys('ssg_att:emp_daily:*'),
        kvScanKeys('ssg_att:daily:*'),
      ]);
      const targetEmpKeys = empKeys.filter((k) => {
        const d = k.split(':')[2] || '';
        return /^\d{4}-\d{2}-\d{2}$/.test(d) && d < cutoff;
      });
      const targetLegacyKeys = legacyKeys.filter((k) => {
        const d = k.split(':')[2] || '';
        return /^\d{4}-\d{2}-\d{2}$/.test(d) && d < cutoff;
      });

      for (const k of targetEmpKeys) {
        await kvDel(k);
      }
      for (const k of targetLegacyKeys) {
        await kvDel(k);
      }

      return res.status(200).json({
        ok: true,
        beforeDate: cutoff,
        deletedEmpKeyCount: targetEmpKeys.length,
        deletedLegacyKeyCount: targetLegacyKeys.length,
      });
    }

    // 13. 무료 한도 대비 현재 사용량 조회 (관리자 비밀번호 1441 확인 필수)
    if (action === 'get_usage_stats') {
      const { confirmPin } = body;
      if (String(confirmPin || '').trim() !== DESTRUCTIVE_ACTION_PIN) {
        return res.status(401).json({ error: '관리자 확인 비밀번호가 일치하지 않습니다.' });
      }
      const ym = nowKst.dateStr.slice(0, 7); // YYYY-MM
      const [rawMonthOps, redisUsedBytes, officialStats] = await Promise.all([
        kvGet(`ssg_att:usage:${ym}`),
        kvInfoMemory(),
        fetchUpstashOfficialStats(),
      ]);
      const appMonthRequests = Number(rawMonthOps || 0);
      const isOfficial = Boolean(officialStats?.available);
      const totalMonthRequests = isOfficial ? Number(officialStats.monthlyUsed || 0) : appMonthRequests;
      const finalMemUsed =
        officialStats?.currentStorage !== null && officialStats?.currentStorage !== undefined
          ? officialStats.currentStorage
          : redisUsedBytes;

      let blobUsedBytes = 0;
      let blobFileCount = 0;
      let blobAvailable = false;
      try {
        const blobToken = getBlobToken();
        const hasOidc = Boolean(
          process.env.BLOB_STORE_ID || Object.keys(process.env).some((k) => k.endsWith('_STORE_ID'))
        );
        if (blobToken || hasOidc) {
          const { list } = await import('@vercel/blob');
          let cursor = undefined;
          let guard = 0;
          do {
            const listOpts = { limit: 1000 };
            if (cursor) listOpts.cursor = cursor;
            if (blobToken) listOpts.token = blobToken;
            const page = await list(listOpts);
            const blobs = Array.isArray(page?.blobs) ? page.blobs : [];
            for (const b of blobs) {
              blobUsedBytes += Number(b?.size || 0);
              blobFileCount += 1;
            }
            cursor = page?.hasMore ? page.cursor : undefined;
            guard++;
          } while (cursor && guard < 10);
          blobAvailable = true;
        }
      } catch (err) {
        console.warn('Blob usage list warning:', err?.message || err);
      }

      return res.status(200).json({
        ok: true,
        month: ym,
        checkedAt: `${nowKst.dateStr} ${nowKst.timeStr}`,
        redis: {
          source: isOfficial ? 'upstash_official' : 'app_only',
          sourceError: officialStats?.error || '',
          dbName: officialStats?.dbName || '',
          monthlyLimit: 500000,
          monthlyUsed: totalMonthRequests,
          appMonthlyUsed: appMonthRequests,
          memoryLimitBytes: 256 * 1024 * 1024,
          memoryUsedBytes: finalMemUsed,
        },
        blob: {
          available: blobAvailable,
          storageLimitBytes: 1024 * 1024 * 1024,
          storageUsedBytes: blobUsedBytes,
          fileCount: blobFileCount,
        },
      });
    }

    return res.status(400).json({ error: '지원하지 않는 action입니다.' });
  } catch (err) {
    console.error('Attendance API error:', err);
    return res.status(500).json({ error: err.message || '서버 오류가 발생했습니다.' });
  } finally {
    if (action && action !== 'get_usage_stats' && currentReqRedisOps > 0) {
      const ym = nowKst.dateStr.slice(0, 7);
      await kvIncrBy(`ssg_att:usage:${ym}`, currentReqRedisOps + 1).catch(() => {});
    }
  }
}
