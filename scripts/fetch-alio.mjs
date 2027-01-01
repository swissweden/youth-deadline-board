// 재정경제부 공공기관 채용정보 조회서비스(잡알리오)에서 청년인턴 공고를 받아
// data/programs.json에 병합하는 스크립트. 외부 패키지 없이 Node.js 내장 기능만 사용한다.
//
// 공식 API (공공데이터포털 데이터 15125273, https://www.data.go.kr/data/15125273/openapi.do)
// - 목록 : GET https://apis.data.go.kr/1051000/recruitment/list
//   필수 serviceKey, 선택 resultType=json, pageNo, numOfRows, hireTypeLst, recrutPbancTtl, ongoingYn, ...
//   응답 resultCode, resultMsg, totalCount, result[]
// - ongoingYn=Y로 현재 진행 중인 공고만 받는다. 이 값이 없으면 지난 마감 공고까지 1만 건 넘게 온다.
//   항목 : recrutPblntSn(채용공시일련번호), recrutPbancTtl(채용공고제목), instNm(기관명),
//          pbancBgngYmd·pbancEndYmd(공고시작·종료일자 YYYYMMDD), hireTypeNmLst(고용유형명목록),
//          recrutSeNm(채용구분명), workRgnNmLst(근무지역명목록), recrutNope(채용인원), srcUrl(출처URL)
// - 고용유형 코드 : R1050 청년인턴, R1060 청년인턴(체험형), R1070 청년인턴(채용형)
//   (recrutSe는 신입·경력 같은 채용구분이라 인턴 필터는 hireTypeLst로 건다.)
// - API는 공고 시각 없이 날짜만 주므로 마감일은 그날 23:59:59(KST), 시작일은 그날 00:00:00(KST)로 둔다.
//
// 동작
// - DATA_GO_KR_API_KEY가 없으면 "DATA_GO_KR_API_KEY 미설정 — 잡알리오 수집 건너뜀"을 출력하고 exit 0.
//   파일을 바꾸지 않는다.
// - 청년인턴 공고 중 마감된 공고와 대출 키워드가 있는 공고는 뺀다.
// - 중복 판정은 id·제목과 함께 URL을 normalizeUrl로 정규화해 비교한다. 호스트 대소문자·www.·
//   http/https·후행 슬래시·해시·빈 값 쿼리·페이지/추적 파라미터·쿼리 순서 차이만 다른 같은 공고를
//   중복으로 본다. 저장하는 url 필드는 원본 그대로 둔다.
// - 기존 data/programs.json은 지우지 않고 새 공고만 덧붙인다. 후보는 메모리에서 먼저 검증하고
//   .tmp 파일에 쓴 뒤 rename으로 원자적으로 교체한다. 실패하면 기존 파일을 그대로 둔다.
// - DATA_GO_KR_API_KEY 값은 로그·에러 메시지에 남기지 않는다.
// - 테스트용 환경변수 : DATA_FILE(데이터 경로), NOW_ISO(기준 시각)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const API_URL = 'https://apis.data.go.kr/1051000/recruitment/list';
export const ALIO_DETAIL_URL = 'https://job.alio.go.kr/recruitview.do?idx=';
export const HIRE_TYPE_CODES = ['R1050', 'R1060', 'R1070'];
export const PAGE_SIZE = 100;
export const MAX_PAGES = 20;
export const REQUEST_TIMEOUT_MS = 20000;

export const INTERN_RE = /청년\s*인턴|체험형\s*인턴|인턴/;
export const LOAN_RE = /버팀목|보증부월세|임차보증금\s*이자|전세자금대출|월세대출|대출/;
const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/;
const YMD_RE = /^(\d{4})[-.]?(\d{2})[-.]?(\d{2})$/;
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const URL_RE = /^https?:\/\/\S+$/i;
const CATEGORIES = ['인턴', '지원사업'];
const REQUIRED_FIELDS = ['id', 'title', 'category', 'org', 'deadline', 'summary', 'url'];
const SUCCESS_CODES = ['0', '00', '200'];

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function pad2(value) {
  return String(value).padStart(2, '0');
}

function decodeEntities(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

export function cleanText(value) {
  return decodeEntities(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getText(item, names) {
  for (let i = 0; i < names.length; i += 1) {
    const value = item[names[i]];
    if (value === undefined || value === null) continue;
    const text = cleanText(value);
    if (text !== '') return text;
  }
  return '';
}

function truncate(text, max) {
  if (text.length <= max) return text;
  return text.slice(0, max).trim() + '…';
}

function hashText(text) {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
}

// YYYYMMDD 또는 YYYY-MM-DD를 YYYY-MM-DD로 바꾼다. 실제 달력에 없는 날짜면 null.
export function parseYmd(value) {
  const text = String(value === undefined || value === null ? '' : value).trim();
  const match = YMD_RE.exec(text);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!year || !month || !day) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return String(year) + '-' + pad2(month) + '-' + pad2(day);
}

export function normalizeTitle(title) {
  let text = String(title || '');
  if (typeof text.normalize === 'function') text = text.normalize('NFKC');
  return text
    .toLowerCase()
    .replace(/^서울특별시|^서울시|^구로구/, '')
    .replace(/[（(]\s*\d{4}\s*[)）]/g, '')
    .replace(/[\s()[\]{}·・\-_~,./'"“”‘’]+/g, '')
    .replace(/(신청|모집|안내|공고|사업|지원|참여자)$/g, '');
}

// 페이지 이동·유입 추적용이라 같은 공고의 주소 차이만 만드는 쿼리 파라미터 이름(소문자 비교).
const IGNORED_QUERY_PARAMS = new Set(['npage', 'page', 'pageindex']);

// 같은 공고를 가리키는 URL을 비교용 문자열 하나로 맞춘다.
// 소문자 호스트, 선행 www. 제거, https로 통일, 후행 슬래시·해시 제거,
// 빈 값·페이지네이션(nPage, page, pageIndex)·추적(utm_*) 파라미터 제거 후 키 이름순 정렬.
export function normalizeUrl(rawUrl) {
  const text = String(rawUrl === undefined || rawUrl === null ? '' : rawUrl).trim();
  if (!text) return '';
  let parsed;
  try {
    parsed = new URL(text);
  } catch (error) {
    return text;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return text;

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const port = parsed.port ? ':' + parsed.port : '';
  const pathname = parsed.pathname.replace(/\/+$/, '');

  const pairs = [];
  parsed.searchParams.forEach(function (value, key) {
    if (value.trim() === '') return;
    const lower = key.toLowerCase();
    if (IGNORED_QUERY_PARAMS.has(lower) || lower.startsWith('utm_')) return;
    pairs.push([key, value]);
  });
  pairs.sort(function (a, b) {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
    return 0;
  });
  const search = new URLSearchParams(pairs).toString();
  return 'https://' + host + port + pathname + (search ? '?' + search : '');
}

export function isDuplicateTitle(a, b) {
  const left = normalizeTitle(a);
  const right = normalizeTitle(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  return shorter.length >= 8 && longer.indexOf(shorter) !== -1;
}

// serviceKey는 보통 Decoding 키를 넣으면 한 번 인코딩해서 보내고, 이미 인코딩된 키(%XX 포함)는 그대로 쓴다.
function encodeServiceKey(apiKey) {
  return /%[0-9A-Fa-f]{2}/.test(apiKey) ? apiKey : encodeURIComponent(apiKey);
}

export function buildListUrl(apiKey, pageNo, numOfRows) {
  const params = new URLSearchParams({
    resultType: 'json',
    pageNo: String(pageNo),
    numOfRows: String(numOfRows),
    hireTypeLst: HIRE_TYPE_CODES.join(','),
    ongoingYn: 'Y',
  });
  return API_URL + '?serviceKey=' + encodeServiceKey(String(apiKey)) + '&' + params.toString();
}

// API 키와 그 인코딩 형태가 로그·에러 메시지에 남지 않게 가린다.
export function redactSecrets(text, apiKey) {
  let out = String(text === undefined || text === null ? '' : text);
  const filled = String(apiKey || '').trim();
  if (filled) {
    const variants = new Set([filled, encodeURIComponent(filled)]);
    try {
      variants.add(decodeURIComponent(filled));
    } catch (error) {
      // 이미 깨진 인코딩이면 그대로 둔다.
    }
    variants.forEach(function (variant) {
      if (variant) out = out.split(variant).join('***');
    });
  }
  return out.replace(/([?&]serviceKey=)[^&\s"']+/gi, '$1***');
}

// 응답 JSON에서 목록과 상태 코드를 꺼낸다. 최상위 평면 구조와 response 래퍼 구조를 모두 받는다.
export function extractPayload(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, error: 'JSON 구조 오류 — 응답이 객체가 아닙니다.' };
  }
  if (data.OpenAPI_ServiceResponse) {
    const header = data.OpenAPI_ServiceResponse.cmmMsgHeader || {};
    const code = cleanText(header.returnReasonCode);
    const message = cleanText(header.returnAuthMsg || header.errMsg) || '알 수 없는 오류';
    return { ok: false, error: '공공데이터포털 인증·요청 오류 (' + (code || '?') + ') : ' + message };
  }
  const root = data.response && typeof data.response === 'object' ? data.response : data;
  const header = root.header && typeof root.header === 'object' ? root.header : {};
  const body = root.body && typeof root.body === 'object' ? root.body : {};
  const rawCode = root.resultCode !== undefined && root.resultCode !== null ? root.resultCode : header.resultCode;
  const code = rawCode === undefined || rawCode === null ? '' : String(rawCode).trim();
  const message = cleanText(root.resultMsg !== undefined ? root.resultMsg : header.resultMsg);
  if (code !== '' && SUCCESS_CODES.indexOf(code) === -1) {
    return { ok: false, error: 'API 오류 (' + code + ') : ' + (message || '응답 메시지 없음') };
  }
  const rawTotal = root.totalCount !== undefined ? root.totalCount : body.totalCount;
  const totalCount = Number(rawTotal);
  let raw = root.result !== undefined && root.result !== null ? root.result : undefined;
  if (raw === undefined) raw = body.items !== undefined && body.items !== null ? body.items : root.items;
  if (raw === undefined || raw === null) {
    return { ok: false, error: 'JSON 구조 오류 — 응답에서 result 목록을 찾지 못했습니다.' };
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    raw = raw.item !== undefined ? raw.item : [raw];
  }
  const items = Array.isArray(raw) ? raw : [raw];
  return {
    ok: true,
    items: items,
    totalCount: Number.isFinite(totalCount) ? totalCount : items.length,
    code: code || '0',
    message: message,
  };
}

function unwrapItem(entry) {
  if (entry && typeof entry === 'object' && entry.item && typeof entry.item === 'object') {
    return entry.item;
  }
  return entry;
}

export function buildSummary(item, title) {
  const parts = [];
  const hireType = getText(item, ['hireTypeNmLst']);
  const recruitSe = getText(item, ['recrutSeNm']);
  const region = getText(item, ['workRgnNmLst']);
  const headcount = Number(item.recrutNope);
  if (hireType) parts.push(hireType);
  if (recruitSe) parts.push(recruitSe);
  if (region) parts.push('근무지 ' + region);
  if (Number.isFinite(headcount) && headcount > 0) parts.push('채용 ' + headcount + '명');
  if (parts.length === 0) return truncate(title, 110);
  return truncate(parts.join(' · '), 110);
}

// 목록 항목 하나를 data/programs.json 스키마로 바꾼다.
// 넣지 않은 항목은 { program } 또는 { skip, structural }을 돌려준다.
export function toProgram(entry, nowMs) {
  const item = unwrapItem(entry);
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return { skip: 'title', structural: false };
  }
  const title = getText(item, ['recrutPbancTtl']);
  if (!title) return { skip: 'title', structural: false };

  const end = parseYmd(item.pbancEndYmd);
  if (!end) return { skip: 'date', structural: false };
  const structural = true;

  const hireType = getText(item, ['hireTypeNmLst']);
  if (!INTERN_RE.test(title + ' ' + hireType)) return { skip: 'notIntern', structural: structural };

  const start = parseYmd(item.pbancBgngYmd);
  const deadline = end + 'T23:59:59+09:00';
  let openAt = start ? start + 'T00:00:00+09:00' : null;
  if (openAt && Date.parse(openAt) > Date.parse(deadline)) return { skip: 'date', structural: structural };

  const reference = Number.isFinite(nowMs) ? nowMs : Date.now();
  if (Date.parse(deadline) < reference) return { skip: 'expired', structural: structural };

  const sn = getText(item, ['recrutPblntSn']);
  let url = getText(item, ['srcUrl']);
  if (!URL_RE.test(url)) url = '';
  if (!url && sn) url = ALIO_DETAIL_URL + encodeURIComponent(sn);
  if (!url) return { skip: 'url', structural: structural };

  const org = getText(item, ['instNm']) || '공공기관';
  const summary = buildSummary(item, title);
  const loanText = title + ' ' + summary + ' ' + getText(item, ['aplyQlfcCn']);
  if (LOAN_RE.test(loanText)) return { skip: 'loan', structural: structural };

  const safeSn = sn.replace(/[^0-9a-zA-Z_-]/g, '');
  const id = safeSn ? 'alio-' + safeSn : 'alio-' + hashText(title + '|' + org + '|' + end);

  return {
    structural: structural,
    program: {
      id: id,
      title: title,
      category: '인턴',
      org: org,
      openAt: openAt,
      deadline: deadline,
      summary: summary,
      url: url,
    },
  };
}

export function isValidKstDateTime(value) {
  if (typeof value !== 'string' || !DATE_TIME_RE.test(value)) return false;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return false;
  return new Date(time + 9 * 60 * 60 * 1000).toISOString().slice(0, 19) === value.slice(0, 19);
}

// 후보 데이터(또는 합친 데이터) 전체를 검증한다. 오류가 있으면 문자열 배열로 돌려준다.
export function validatePrograms(programs) {
  const errors = [];
  if (!Array.isArray(programs)) return ['데이터가 배열이 아닙니다.'];
  if (programs.length === 0) return ['데이터가 비어 있습니다.'];

  const seenIds = new Set();
  const seenUrls = new Set();
  const seenTitles = new Set();

  programs.forEach(function (item, index) {
    const label = item && typeof item === 'object' && item.id ? item.id : '#' + (index + 1);
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(label + ' : 항목이 객체가 아닙니다.');
      return;
    }
    REQUIRED_FIELDS.forEach(function (key) {
      if (typeof item[key] !== 'string' || item[key].trim() === '') {
        errors.push(label + ' : 필수 필드 "' + key + '" 누락');
      }
    });
    if (typeof item.id === 'string' && item.id.trim() !== '') {
      if (!ID_RE.test(item.id)) errors.push(label + ' : id 형식이 허용 범위를 벗어났습니다.');
      if (seenIds.has(item.id)) errors.push(label + ' : 중복 id');
      seenIds.add(item.id);
    }
    if (typeof item.category === 'string' && item.category.trim() !== '' && CATEGORIES.indexOf(item.category) === -1) {
      errors.push(label + ' : category가 "인턴" 또는 "지원사업"이 아닙니다 (' + item.category + ').');
    }
    if (typeof item.deadline === 'string' && item.deadline.trim() !== '') {
      if (!isValidKstDateTime(item.deadline)) {
        errors.push(label + ' : deadline 날짜 형식·유효성 오류 (' + item.deadline + ')');
      }
    }
    if (item.openAt !== null && item.openAt !== undefined) {
      if (!isValidKstDateTime(item.openAt)) {
        errors.push(label + ' : openAt 날짜 형식·유효성 오류 (' + item.openAt + ')');
      } else if (isValidKstDateTime(item.deadline)) {
        if (Date.parse(item.openAt) > Date.parse(item.deadline)) {
          errors.push(label + ' : openAt이 deadline보다 늦습니다.');
        }
      }
    }
    if (typeof item.url === 'string' && item.url.trim() !== '') {
      const trimmedUrl = item.url.trim();
      if (!URL_RE.test(trimmedUrl)) {
        errors.push(label + ' : URL 형식 오류');
      } else {
        const urlKey = normalizeUrl(trimmedUrl) || trimmedUrl;
        if (seenUrls.has(urlKey)) {
          errors.push(label + ' : 중복 URL');
        } else {
          seenUrls.add(urlKey);
        }
      }
    }
    if (typeof item.title === 'string' && item.title.trim() !== '') {
      const key = item.title.replace(/\s+/g, '').toLowerCase();
      if (seenTitles.has(key)) errors.push(label + ' : 중복 title');
      seenTitles.add(key);
    }
    if (LOAN_RE.test(String(item.title || '') + ' ' + String(item.summary || ''))) {
      errors.push(label + ' : 대출 키워드가 제목·요약에 들어 있습니다.');
    }
  });

  return errors;
}

export function resolveDataFile(env, rootDir) {
  const override = String((env && env.DATA_FILE) || '').trim();
  if (override) return path.resolve(override);
  return path.join(rootDir || ROOT, 'data', 'programs.json');
}

function resolveNow(env, warn) {
  const raw = String((env && env.NOW_ISO) || '').trim();
  if (!raw) return Date.now();
  const time = Date.parse(raw);
  if (Number.isNaN(time)) {
    warn('[fetch-alio] NOW_ISO 형식이 잘못되어 현재 시각을 사용합니다.');
    return Date.now();
  }
  return time;
}

function loadExisting(dataFile) {
  if (!fs.existsSync(dataFile)) return [];
  let raw;
  try {
    raw = fs.readFileSync(dataFile, 'utf8');
  } catch (error) {
    throw new Error('data/programs.json을 읽지 못했습니다 : ' + error.message);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error('JSON 구조 오류 — data/programs.json을 파싱하지 못했습니다. 기존 파일을 그대로 둡니다. (' + error.message + ')');
  }
  if (!Array.isArray(parsed)) {
    throw new Error('JSON 구조 오류 — data/programs.json이 배열이 아닙니다. 기존 파일을 그대로 둡니다.');
  }
  return parsed;
}

function describeErrorBody(text) {
  try {
    const data = JSON.parse(text);
    const header = data && data.OpenAPI_ServiceResponse ? data.OpenAPI_ServiceResponse.cmmMsgHeader : null;
    if (header) {
      return ' — ' + cleanText(header.returnAuthMsg || header.errMsg) + ' (' + cleanText(header.returnReasonCode) + ')';
    }
    const message = data ? (data.resultMsg || (data.response && data.response.header ? data.response.header.resultMsg : '')) : '';
    if (message) return ' — ' + cleanText(message);
  } catch (error) {
    // JSON이 아니면 본문을 붙이지 않는다.
  }
  return '';
}

async function fetchPage(url, fetchImpl) {
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      Accept: 'application/json',
      'User-Agent': 'youth-deadline-board-fetch/1.0',
    },
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error('HTTP ' + response.status + describeErrorBody(text));
  }
  return text;
}

export async function run(options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const log = options.log || function (message) { console.log(message); };
  const warn = options.warn || function (message) { console.warn(message); };
  const error = options.error || function (message) { console.error(message); };

  const apiKey = String(env.DATA_GO_KR_API_KEY || '').trim();
  if (!apiKey) {
    log('DATA_GO_KR_API_KEY 미설정 — 잡알리오 수집 건너뜀');
    return 0;
  }

  const fail = function (message) {
    error('[fetch-alio] FAILED — ' + redactSecrets(message, apiKey));
    return 1;
  };

  const dataFile = resolveDataFile(env);
  let existing;
  try {
    existing = loadExisting(dataFile);
  } catch (loadError) {
    return fail(loadError.message);
  }

  const nowMs = resolveNow(env, warn);

  let entries = [];
  let declaredTotal = NaN;
  for (let pageNo = 1; pageNo <= MAX_PAGES; pageNo += 1) {
    const url = buildListUrl(apiKey, pageNo, PAGE_SIZE);
    let text;
    try {
      text = await fetchPage(url, fetchImpl);
    } catch (fetchError) {
      return fail('잡알리오 API 요청에 실패했습니다 : ' + (fetchError && fetchError.message ? fetchError.message : String(fetchError)));
    }
    if (typeof text !== 'string' || text.trim() === '') {
      return fail('빈 응답 — 잡알리오 API가 빈 본문을 반환했습니다. 기존 데이터를 유지합니다.');
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch (parseError) {
      return fail('JSON 구조 오류 — 잡알리오 응답을 파싱하지 못했습니다. 기존 데이터를 유지합니다. (' + parseError.message + ')');
    }
    const payload = extractPayload(data);
    if (!payload.ok) {
      return fail('잡알리오 API 오류 : ' + payload.error + '. 기존 데이터를 유지합니다.');
    }
    if (pageNo === 1) {
      declaredTotal = payload.totalCount;
      if (payload.items.length === 0) {
        return fail('빈 응답 — 잡알리오 응답에 채용공고가 0건입니다. 기존 데이터를 유지합니다.');
      }
    }
    entries = entries.concat(payload.items);
    if (payload.items.length < PAGE_SIZE) break;
    if (Number.isFinite(declaredTotal) && entries.length >= declaredTotal) break;
  }

  const maxFetchable = PAGE_SIZE * MAX_PAGES;
  if (Number.isFinite(declaredTotal) && declaredTotal > maxFetchable) {
    return fail(
      '수집 상한 초과 — 선언 건수 ' +
        declaredTotal +
        '건이 한 번에 받을 수 있는 ' +
        maxFetchable +
        '건을 넘습니다. 기존 데이터를 유지합니다.'
    );
  }
  if (Number.isFinite(declaredTotal) && declaredTotal > 0 && entries.length < declaredTotal) {
    return fail(
      '불완전 수집(비정상 감소 의심) — 응답 선언 건수 ' +
        declaredTotal +
        '건 중 ' +
        entries.length +
        '건만 받았습니다. 기존 데이터를 유지합니다.'
    );
  }

  const skipped = { title: 0, notIntern: 0, date: 0, expired: 0, url: 0, loan: 0, duplicate: 0 };
  const added = [];
  let mapped = 0;
  let structural = 0;
  const seenNormalizedUrls = new Set();
  existing.forEach(function (item) {
    const key = normalizeUrl(item && item.url);
    if (key) seenNormalizedUrls.add(key);
  });

  for (let i = 0; i < entries.length; i += 1) {
    const result = toProgram(entries[i], nowMs);
    if (result.structural) structural += 1;
    if (!result.program) {
      if (result.skip && skipped[result.skip] !== undefined) skipped[result.skip] += 1;
      continue;
    }
    mapped += 1;
    const candidate = result.program;
    const candidateErrors = validatePrograms([candidate]);
    if (candidateErrors.length > 0) {
      return fail('후보 데이터 검증 실패 — ' + candidateErrors.join(' / ') + '. 기존 데이터를 유지합니다.');
    }
    const normalizedCandidateUrl = normalizeUrl(candidate.url);
    const duplicate =
      (normalizedCandidateUrl !== '' && seenNormalizedUrls.has(normalizedCandidateUrl)) ||
      existing.concat(added).some(function (item) {
        return (
          item &&
          (item.id === candidate.id || item.url === candidate.url || isDuplicateTitle(item.title, candidate.title))
        );
      });
    if (duplicate) {
      skipped.duplicate += 1;
      continue;
    }
    if (normalizedCandidateUrl) seenNormalizedUrls.add(normalizedCandidateUrl);
    added.push(candidate);
  }

  if (entries.length > 0 && structural === 0) {
    return fail(
      '응답 구조 오류 의심 — ' +
        entries.length +
        '개 항목에서 공고 제목과 마감일을 하나도 해석하지 못했습니다(필수 필드 누락 가능). 기존 데이터를 유지합니다.'
    );
  }

  added.sort(function (a, b) {
    const diff = Date.parse(a.deadline) - Date.parse(b.deadline);
    if (diff !== 0) return diff;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  log(
    '[fetch-alio] 잡알리오 응답 : ' +
      entries.length +
      '건 확인 (해석 ' +
      mapped +
      '건 · 신규 추가 ' +
      added.length +
      '건 · 건너뜀 — 중복 ' +
      skipped.duplicate +
      ' · 인턴 아님 ' +
      skipped.notIntern +
      ' · 이미 마감 ' +
      skipped.expired +
      ' · 날짜 없음 ' +
      skipped.date +
      ' · 대출 제외 ' +
      skipped.loan +
      ' · URL 없음 ' +
      skipped.url +
      ' · 제목 없음 ' +
      skipped.title +
      ')'
  );

  if (added.length === 0) {
    log('[fetch-alio] UNCHANGED — 새로 추가할 공고가 없어 data/programs.json을 변경하지 않습니다.');
    return 0;
  }

  // 후보 데이터는 메모리에서 먼저 만들고 검증한다. 검증 전에는 기존 파일을 건드리지 않는다.
  const merged = existing.concat(added);

  // 비정상 감소 방지 : 기존 항목이 하나라도 사라지거나 전체 건수가 줄면 실패로 본다.
  const mergedIds = new Set(merged.map(function (item) { return item && item.id; }));
  const lost = existing.filter(function (item) { return !item || !mergedIds.has(item.id); });
  if (lost.length > 0 || merged.length < existing.length) {
    return fail(
      '비정상 감소 — 기존 ' +
        existing.length +
        '건 중 ' +
        lost.length +
        '건이 병합 결과에서 사라졌습니다. 기존 데이터를 유지합니다.'
    );
  }

  const mergedErrors = validatePrograms(merged);
  if (mergedErrors.length > 0) {
    const shown = mergedErrors.slice(0, 5).join(' / ');
    const more = mergedErrors.length > 5 ? ' 외 ' + (mergedErrors.length - 5) + '건' : '';
    return fail('후보 데이터 검증 실패 — ' + shown + more + '. 기존 데이터를 유지합니다.');
  }

  const serialized = JSON.stringify(merged, null, 2) + '\n';
  let recheck;
  try {
    recheck = JSON.parse(serialized);
  } catch (serializeError) {
    return fail('후보 JSON 직렬화 오류 — ' + serializeError.message + '. 기존 데이터를 유지합니다.');
  }
  if (!Array.isArray(recheck) || recheck.length !== merged.length) {
    return fail('후보 JSON 구조 오류 — 기존 데이터를 유지합니다.');
  }

  // 임시 파일에 쓴 뒤 원자적으로 교체한다.
  const tmpFile = dataFile + '.tmp';
  try {
    fs.writeFileSync(tmpFile, serialized, 'utf8');
    fs.renameSync(tmpFile, dataFile);
  } catch (writeError) {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch (cleanupError) {
      // 정리 실패는 원래 오류를 덮지 않는다.
    }
    return fail('data/programs.json 쓰기 실패 — ' + writeError.message + '. 기존 데이터를 유지합니다.');
  }

  log('[fetch-alio] UPDATED — data/programs.json 갱신 : ' + existing.length + '건 → ' + merged.length + '건');
  added.forEach(function (item) {
    log('  + [' + item.category + '] ' + item.title + ' (~' + item.deadline.slice(0, 10) + ')');
  });
  return 0;
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (import.meta.url === invokedPath) {
  run({ env: process.env })
    .then(function (code) {
      process.exitCode = code;
    })
    .catch(function (err) {
      const detail = err && err.stack ? err.stack : String(err);
      console.error('[fetch-alio] FAILED — ' + redactSecrets(detail, String(process.env.DATA_GO_KR_API_KEY || '').trim()));
      process.exitCode = 1;
    });
}
