// 온통청년(청년정책 Open API)에서 청년 인턴·일자리·지원금 공고를 받아
// data/programs.json에 병합하는 스크립트. 외부 패키지 없이 Node.js 내장 기능만 사용한다.
//
// 상태 구분
// - SKIPPED (승인 대기) : YOUTHCENTER_ENABLED가 'true'가 아닌 준비 단계. exit 0, 파일 변경 없음.
// - FAILED              : 운영 모드인데 키가 없거나, 응답·후보 데이터가 비정상. exit 1, 기존 data/programs.json 유지.
// - UNCHANGED / UPDATED : 정상 수집 후 변경 없음 / 병합 반영.
import fs from 'node:fs';
import path from 'node:path';

const API_URL = 'https://www.youthcenter.go.kr/opi/youthPlcyList.do';
const PAGE_DISPLAY = 50;
const ROOT = path.resolve(path.dirname(process.argv[1]), '..');
const DATA_FILE = path.join(ROOT, 'data', 'programs.json');
const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/;
const LOAN_RE = /버팀목|보증부월세|임차보증금\s*이자|전세자금대출|월세대출|대출/;
const CATEGORIES = ['인턴', '지원사업'];
const REQUIRED_FIELDS = ['id', 'title', 'category', 'org', 'deadline', 'summary', 'url'];
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

function fail(message) {
  console.error('[fetch-programs] FAILED — ' + message);
  process.exit(1);
}

function isEnabled() {
  const raw = process.env.YOUTHCENTER_ENABLED;
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'true';
}

function decodeXml(value) {
  return String(value)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function cleanText(value) {
  return decodeXml(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getTag(block, names) {
  for (let i = 0; i < names.length; i += 1) {
    const name = names[i];
    const re = new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>', 'i');
    const match = re.exec(block);
    if (match && match[1].trim() !== '') {
      return cleanText(match[1]);
    }
  }
  return '';
}

function extractBlocks(xml) {
  const wrappers = ['plcy', 'row', 'item'];
  for (let i = 0; i < wrappers.length; i += 1) {
    const tag = wrappers[i];
    const re = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'gi');
    const blocks = [];
    let match = re.exec(xml);
    while (match) {
      blocks.push(match[1]);
      match = re.exec(xml);
    }
    if (blocks.length > 0) return blocks;
  }
  // 태그 구조가 다를 때를 위한 대비: <plcyNo> 단위로 자른다.
  const parts = xml.split(/<plcyNo>/i).slice(1);
  return parts.map(function (part) {
    return '<plcyNo>' + part.split(/<\/?(?:plcyList|youthPlcyList)>/i)[0];
  });
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function toDateString(y, m, d) {
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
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

function extractDates(text) {
  const found = [];
  const re = /(\d{4})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{1,2})\.?|(\d{4})(\d{2})(\d{2})/g;
  let match = re.exec(text);
  while (match) {
    const value = match[1]
      ? toDateString(match[1], match[2], match[3])
      : toDateString(match[4], match[5], match[6]);
    if (value) found.push(value);
    match = re.exec(text);
  }
  return found;
}

function parsePeriod(periodText) {
  const dates = extractDates(String(periodText || ''));
  if (dates.length === 0) return null;
  const start = dates.length >= 2 ? dates[0] : null;
  const end = dates.length >= 2 ? dates[dates.length - 1] : dates[0];
  if (start && start > end) return null;
  return {
    openAt: start ? start + 'T00:00:00+09:00' : null,
    deadline: end + 'T18:00:00+09:00',
  };
}

function normalizeTitle(title) {
  let text = String(title || '');
  if (typeof text.normalize === 'function') text = text.normalize('NFKC');
  return text
    .toLowerCase()
    .replace(/^서울특별시|^서울시|^구로구/, '')
    .replace(/[（(]\s*\d{4}\s*[)）]/g, '')
    .replace(/[\s()[\]{}·・\-_~,./'"“”‘’]+/g, '')
    .replace(/(신청|모집|안내|공고|사업|지원|참여자)$/g, '');
}

function isDuplicateTitle(a, b) {
  const left = normalizeTitle(a);
  const right = normalizeTitle(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  return shorter.length >= 8 && longer.indexOf(shorter) !== -1;
}

function hashText(text) {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
}

function truncate(text, max) {
  if (text.length <= max) return text;
  return text.slice(0, max).trim() + '…';
}

function toProgram(block, nowMs) {
  const no = getTag(block, ['plcyNo', 'plcy_no', 'bizId']);
  const title = getTag(block, ['plcyNm', 'plcy_nm', 'title']);
  if (!title) return { skip: 'title' };

  const keyword = getTag(block, ['plcyKywdNm', 'plcyKywd']);
  const org =
    getTag(block, ['sprvsnInstCdNm', 'sprvsnInstNm', 'operInstCdNm', 'operInstNm', 'instNm']) ||
    '온통청년';
  const periodText =
    getTag(block, ['aplyYmd', 'aplyYmdCn', 'aplyPeriod']) ||
    [getTag(block, ['aplyBgngYmd']), getTag(block, ['aplyEndYmd'])].filter(Boolean).join(' ~ ');
  const period = parsePeriod(periodText);
  if (!period) return { skip: 'date' };
  if (new Date(period.deadline).getTime() < nowMs) return { skip: 'expired' };

  let url = getTag(block, ['plcUrl', 'plcyUrl', 'refUrl', 'url']);
  if (url && !/^https?:\/\//i.test(url)) url = '';
  if (!url && no) {
    url = 'https://www.youthcenter.go.kr/youthPolicy/ythPlcyTotalSearch/ythPlcyDetail/' + no;
  }
  if (!url) return { skip: 'url' };

  const support = getTag(block, ['plcySprtCn', 'sprtCn']);
  const explanation = getTag(block, ['plcyExplnCn']);
  const baseSummary = support || explanation;
  let summary = baseSummary ? truncate(baseSummary, 110) : truncate(title, 110);
  if (!summary) return { skip: 'summary' };

  // 대출 관련 제도는 넣지 않는다.
  if (LOAN_RE.test(title) || LOAN_RE.test(summary)) return { skip: 'loan' };

  const isIntern = /인턴/.test(title + ' ' + keyword);
  const id = no ? 'yc-' + String(no).replace(/[^0-9a-zA-Z_-]/g, '') : 'yc-' + hashText(title);

  return {
    program: {
      id: id,
      title: title,
      category: isIntern ? '인턴' : '지원사업',
      org: org,
      openAt: period.openAt,
      deadline: period.deadline,
      summary: summary,
      url: url,
    },
  };
}

function isValidKstDateTime(value) {
  if (typeof value !== 'string' || !DATE_TIME_RE.test(value)) return false;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return false;
  return new Date(time + 9 * 60 * 60 * 1000).toISOString().slice(0, 19) === value.slice(0, 19);
}

// 후보 데이터(또는 기존 데이터) 전체를 검증한다. 오류가 있으면 문자열 배열로 돌려준다.
function validatePrograms(programs) {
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
      if (!/^https?:\/\/\S+$/i.test(item.url.trim())) {
        errors.push(label + ' : URL 형식 오류');
      } else if (seenUrls.has(item.url.trim())) {
        errors.push(label + ' : 중복 URL');
      } else {
        seenUrls.add(item.url.trim());
      }
    }
    if (typeof item.title === 'string' && item.title.trim() !== '') {
      const key = item.title.replace(/\s+/g, '').toLowerCase();
      if (seenTitles.has(key)) errors.push(label + ' : 중복 title');
      seenTitles.add(key);
    }
  });

  return errors;
}

function loadExisting() {
  if (!fs.existsSync(DATA_FILE)) return [];
  let raw;
  try {
    raw = fs.readFileSync(DATA_FILE, 'utf8');
  } catch (error) {
    fail('data/programs.json을 읽지 못했습니다 : ' + error.message);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    fail('JSON 구조 오류 — data/programs.json을 파싱하지 못했습니다. 기존 파일을 그대로 둡니다. (' + error.message + ')');
  }
  if (!Array.isArray(parsed)) {
    fail('JSON 구조 오류 — data/programs.json이 배열이 아닙니다. 기존 파일을 그대로 둡니다.');
  }
  return parsed;
}

async function fetchXml(url) {
  const controller = new AbortController();
  const timer = setTimeout(function () {
    controller.abort();
  }, 20000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/xml, text/xml, */*',
        'User-Agent': 'youth-deadline-board-fetch/1.0',
      },
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error('HTTP ' + response.status);
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  // 준비 모드 vs 운영 모드 분리
  if (!isEnabled()) {
    console.log(
      '[fetch-programs] SKIPPED (승인 대기) — YOUTHCENTER_ENABLED가 "true"가 아니어서 온통청년 API 수집을 건너뜁니다. data/programs.json은 변경하지 않습니다.'
    );
    return;
  }

  const apiKey = String(process.env.YOUTHCENTER_API_KEY || '').trim();
  if (!apiKey) {
    fail('YOUTHCENTER_ENABLED=true(운영 모드)인데 YOUTHCENTER_API_KEY가 비어 있습니다. Secret 등록·설정을 확인하세요.');
  }

  const existing = loadExisting();

  const query = [
    'openApiVlak=' + encodeURIComponent(apiKey),
    'pageIndex=1',
    'display=' + PAGE_DISPLAY,
    'bizTycdSel=023010,023020',
    'keyword=' + encodeURIComponent('인턴,일자리,지원금'),
  ].join('&');
  const requestUrl = API_URL + '?' + query;

  let xml;
  try {
    xml = await fetchXml(requestUrl);
  } catch (error) {
    fail('온통청년 API 요청에 실패했습니다 : ' + (error && error.message ? error.message : String(error)));
  }

  if (typeof xml !== 'string' || xml.trim() === '') {
    fail('빈 응답 — 온통청년 API가 빈 본문을 반환했습니다. 기존 데이터를 유지합니다.');
  }

  if (/<(?:returnAuthMsg|returnReasonCode)>/i.test(xml) || /<code>\s*INFO-100\s*<\/code>/i.test(xml)) {
    const authMsg = getTag(xml, ['returnAuthMsg', 'returnReasonCode']) || '인증 오류';
    fail('온통청년 API가 오류를 반환했습니다 : ' + authMsg + '. 기존 데이터를 유지합니다.');
  }

  const blocks = extractBlocks(xml);
  if (blocks.length === 0) {
    fail('빈 응답 — 온통청년 응답에서 정책 항목을 찾지 못했습니다(0건). 응답 구조 변경 여부를 확인하세요. 기존 데이터를 유지합니다.');
  }

  // 선언된 전체 건수보다 받은 항목이 적으면 일부 누락(비정상 감소)으로 본다. (한 페이지에 담기는 건수까지는 검증 가능)
  const declaredRaw = getTag(xml, ['list_total_count', 'totalCount', 'total_count']);
  const declaredTotal = declaredRaw !== '' ? Number(declaredRaw) : NaN;
  if (Number.isFinite(declaredTotal) && declaredTotal > 0 && blocks.length < Math.min(declaredTotal, PAGE_DISPLAY)) {
    fail(
      '불완전 수집(비정상 감소 의심) — 응답 선언 건수 ' +
        declaredTotal +
        '건 중 ' +
        blocks.length +
        '건만 받았습니다. 기존 데이터를 유지합니다.'
    );
  }

  const nowMs = Date.now();
  const skipped = { title: 0, date: 0, expired: 0, url: 0, summary: 0, loan: 0, duplicate: 0 };
  const added = [];
  let parsedCount = 0;

  for (let i = 0; i < blocks.length; i += 1) {
    const result = toProgram(blocks[i], nowMs);
    if (!result.program) {
      if (result.skip && skipped[result.skip] !== undefined) skipped[result.skip] += 1;
      continue;
    }
    parsedCount += 1;
    const candidate = result.program;
    if (!DATE_TIME_RE.test(candidate.deadline)) {
      skipped.date += 1;
      continue;
    }
    const candidateErrors = validatePrograms([candidate]);
    if (candidateErrors.length > 0) {
      fail('후보 데이터 검증 실패 — ' + candidateErrors.join(' / ') + '. 기존 데이터를 유지합니다.');
    }
    const duplicate = existing.concat(added).some(function (item) {
      return (
        item.id === candidate.id ||
        item.url === candidate.url ||
        isDuplicateTitle(item.title, candidate.title)
      );
    });
    if (duplicate) {
      skipped.duplicate += 1;
      continue;
    }
    added.push(candidate);
  }

  if (parsedCount === 0) {
    fail(
      '응답 구조 오류 의심 — ' +
        blocks.length +
        '개 항목에서 유효한 정책을 하나도 해석하지 못했습니다(필수 필드 누락 가능). 기존 데이터를 유지합니다.'
    );
  }

  added.sort(function (a, b) {
    return new Date(a.deadline).getTime() - new Date(b.deadline).getTime();
  });

  console.log(
    '[fetch-programs] 온통청년 응답 : ' +
      blocks.length +
      '건 확인 (해석 ' +
      parsedCount +
      '건 · 신규 추가 ' +
      added.length +
      '건 · 건너뜀 — 중복 ' +
      skipped.duplicate +
      ' · 날짜 없음 ' +
      skipped.date +
      ' · 이미 마감 ' +
      skipped.expired +
      ' · 대출 제외 ' +
      skipped.loan +
      ' · URL 없음 ' +
      skipped.url +
      ')'
  );

  if (added.length === 0) {
    console.log('[fetch-programs] UNCHANGED — 새로 추가할 공고가 없어 data/programs.json을 변경하지 않습니다.');
    return;
  }

  // 후보 데이터는 메모리에서 먼저 만들고 검증한다. 검증 전에는 기존 파일을 건드리지 않는다.
  const merged = existing.concat(added);

  // 비정상 감소 방지 : 기존 항목이 하나라도 사라지거나 전체 건수가 줄면 실패로 본다.
  const mergedIds = new Set(merged.map(function (item) { return item && item.id; }));
  const lost = existing.filter(function (item) { return !item || !mergedIds.has(item.id); });
  if (lost.length > 0 || merged.length < existing.length) {
    fail(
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
    fail('후보 데이터 검증 실패 — ' + shown + more + '. 기존 데이터를 유지합니다.');
  }

  const serialized = JSON.stringify(merged, null, 2) + '\n';
  let recheck;
  try {
    recheck = JSON.parse(serialized);
  } catch (error) {
    fail('후보 JSON 직렬화 오류 — ' + error.message + '. 기존 데이터를 유지합니다.');
  }
  if (!Array.isArray(recheck) || recheck.length !== merged.length) {
    fail('후보 JSON 구조 오류 — 기존 데이터를 유지합니다.');
  }

  // 임시 파일에 쓴 뒤 원자적으로 교체한다.
  const tmpFile = DATA_FILE + '.tmp';
  try {
    fs.writeFileSync(tmpFile, serialized, 'utf8');
    fs.renameSync(tmpFile, DATA_FILE);
  } catch (error) {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch (cleanupError) {
      // 정리 실패는 원래 오류를 덮지 않는다.
    }
    fail('data/programs.json 쓰기 실패 — ' + error.message + '. 기존 데이터를 유지합니다.');
  }

  console.log('[fetch-programs] UPDATED — data/programs.json 갱신 : ' + existing.length + '건 → ' + merged.length + '건');
  added.forEach(function (item) {
    console.log('  + [' + item.category + '] ' + item.title + ' (~' + item.deadline.slice(0, 10) + ')');
  });
}

main().catch(function (error) {
  console.error('[fetch-programs] FAILED — ' + (error && error.message ? error.message : String(error)));
  process.exit(1);
});
