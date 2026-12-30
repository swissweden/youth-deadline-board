// 온통청년(청년정책 Open API)에서 청년 인턴·일자리·지원금 공고를 받아
// data/programs.json에 병합하는 스크립트. 외부 패키지 없이 Node.js 내장 기능만 사용한다.
import fs from 'node:fs';
import path from 'node:path';

const API_URL = 'https://www.youthcenter.go.kr/opi/youthPlcyList.do';
const API_KEY = process.env.YOUTHCENTER_API_KEY;

if (!API_KEY) {
  console.log('YOUTHCENTER_API_KEY가 아직 설정되지 않아 건너뜁니다.');
  process.exit(0);
}

const ROOT = path.resolve(path.dirname(process.argv[1]), '..');
const DATA_FILE = path.join(ROOT, 'data', 'programs.json');
const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/;
const LOAN_RE = /버팀목|보증부월세|임차보증금\s*이자|전세자금대출|월세대출|대출/;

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

function loadExisting() {
  if (!fs.existsSync(DATA_FILE)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    if (!Array.isArray(parsed)) {
      console.error('data/programs.json이 배열이 아닙니다. 기존 파일을 건드리지 않고 종료합니다.');
      process.exit(1);
    }
    return parsed;
  } catch (error) {
    console.error('data/programs.json을 읽지 못했습니다: ' + error.message);
    process.exit(1);
  }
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
  const query = [
    'openApiVlak=' + encodeURIComponent(API_KEY),
    'pageIndex=1',
    'display=50',
    'bizTycdSel=023010,023020',
    'keyword=' + encodeURIComponent('인턴,일자리,지원금'),
  ].join('&');
  const requestUrl = API_URL + '?' + query;

  let xml;
  try {
    xml = await fetchXml(requestUrl);
  } catch (error) {
    console.error('온통청년 API 요청에 실패했습니다: ' + error.message);
    process.exit(1);
  }

  if (/<(?:returnAuthMsg|returnReasonCode)>/i.test(xml) || /<code>\s*INFO-100\s*<\/code>/i.test(xml)) {
    const authMsg = getTag(xml, ['returnAuthMsg', 'returnReasonCode']) || '인증 오류';
    console.error('온통청년 API가 오류를 반환했습니다: ' + authMsg);
    process.exit(1);
  }

  const blocks = extractBlocks(xml);
  const existing = loadExisting();
  const nowMs = Date.now();
  const skipped = { title: 0, date: 0, expired: 0, url: 0, summary: 0, loan: 0, duplicate: 0 };
  const added = [];

  for (let i = 0; i < blocks.length; i += 1) {
    const result = toProgram(blocks[i], nowMs);
    if (!result.program) {
      if (result.skip && skipped[result.skip] !== undefined) skipped[result.skip] += 1;
      continue;
    }
    const candidate = result.program;
    if (!DATE_TIME_RE.test(candidate.deadline)) {
      skipped.date += 1;
      continue;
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

  added.sort(function (a, b) {
    return new Date(a.deadline).getTime() - new Date(b.deadline).getTime();
  });

  console.log('온통청년 응답: ' + blocks.length + '건 확인');
  console.log(
    '신규 추가 ' +
      added.length +
      '건 (건너뜀 — 중복 ' +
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
    console.log('새로 추가할 공고가 없어 data/programs.json을 변경하지 않습니다.');
    return;
  }

  const merged = existing.concat(added);
  fs.writeFileSync(DATA_FILE, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  console.log('data/programs.json 갱신: ' + existing.length + '건 → ' + merged.length + '건');
  added.forEach(function (item) {
    console.log('  + [' + item.category + '] ' + item.title + ' (~' + item.deadline.slice(0, 10) + ')');
  });
}

main().catch(function (error) {
  console.error('자동 수집 중 오류: ' + (error && error.message ? error.message : String(error)));
  process.exit(1);
});
