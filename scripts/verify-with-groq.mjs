// data/programs.json을 규칙으로 검사한 뒤, Groq API로 제목·요약·날짜·자격 누락이나
// 의심스러운 중복·오류를 교차 검수해 stdout과 GITHUB_STEP_SUMMARY에 남기는 스크립트.
import fs from 'node:fs';
import path from 'node:path';

const GROQ_API_KEY = process.env.GROQ_API_KEY;

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
const ROOT = path.resolve(path.dirname(process.argv[1]), '..');
const DATA_FILE = path.join(ROOT, 'data', 'programs.json');
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/;
const LOAN_RE = /버팀목|보증부월세|임차보증금\s*이자|전세자금대출|월세대출|대출/;

function kstToday() {
  return new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function checkRules(programs) {
  const issues = [];
  const stats = { total: programs.length, intern: 0, support: 0, ids: 0, titles: 0, urls: 0, dates: 0, emptyUrl: 0, loan: 0 };
  const seenIds = new Map();
  const seenTitles = new Map();
  const seenUrls = new Map();

  if (!Array.isArray(programs)) {
    return { issues: ['data/programs.json이 배열이 아닙니다.'], stats };
  }

  programs.forEach(function (item, index) {
    const label = item && item.id ? item.id : '#' + (index + 1);
    if (!item || typeof item !== 'object') {
      issues.push(label + ': 항목이 객체가 아닙니다.');
      return;
    }
    ['id', 'title', 'category', 'org', 'deadline', 'summary', 'url'].forEach(function (key) {
      if (typeof item[key] !== 'string' || item[key].trim() === '') {
        issues.push(label + ': 필수 값 "' + key + '"이 비어 있습니다.');
      }
    });
    if (item.category === '인턴') stats.intern += 1;
    else if (item.category === '지원사업') stats.support += 1;
    else issues.push(label + ': category가 "인턴" 또는 "지원사업"이 아닙니다 (' + item.category + ').');

    if (typeof item.id === 'string' && item.id.trim() !== '') {
      if (seenIds.has(item.id)) issues.push(label + ': 중복 id — ' + item.id + ' (' + seenIds.get(item.id) + '번째 항목과 겹침)');
      else seenIds.set(item.id, index + 1);
    }
    if (typeof item.title === 'string' && item.title.trim() !== '') {
      const key = item.title.replace(/\s+/g, '').toLowerCase();
      if (seenTitles.has(key)) issues.push(label + ': 중복 title — ' + item.title);
      else seenTitles.set(key, index + 1);
    }
    if (typeof item.url === 'string') {
      if (item.url.trim() === '') {
        stats.emptyUrl += 1;
        issues.push(label + ': 빈 URL');
      } else if (!/^https?:\/\//.test(item.url)) {
        stats.urls += 1;
        issues.push(label + ': URL 형식이 http(s)가 아닙니다 — ' + item.url);
      } else {
        const normalized = item.url.trim();
        if (seenUrls.has(normalized)) issues.push(label + ': URL 중복 — ' + normalized);
        else seenUrls.set(normalized, index + 1);
      }
    }
    if (typeof item.deadline === 'string') {
      if (!ISO_RE.test(item.deadline) || Number.isNaN(Date.parse(item.deadline))) {
        stats.dates += 1;
        issues.push(label + ': deadline 형식 오류(YYYY-MM-DDTHH:MM:SS+09:00 필요) — ' + item.deadline);
      }
    }
    if (item.openAt !== null && item.openAt !== undefined) {
      if (typeof item.openAt !== 'string' || !ISO_RE.test(item.openAt) || Number.isNaN(Date.parse(item.openAt))) {
        stats.dates += 1;
        issues.push(label + ': openAt 형식 오류 — ' + item.openAt);
      }
    }
    const text = String(item.title || '') + ' ' + String(item.summary || '');
    if (LOAN_RE.test(text)) {
      stats.loan += 1;
      issues.push(label + ': 대출 키워드가 제목·요약에 들어 있습니다 — ' + item.title);
    }
  });

  return { issues, stats };
}

function buildPrompt(programs) {
  const items = programs.map(function (item) {
    return {
      id: item.id,
      title: item.title,
      org: item.org,
      category: item.category,
      openAt: item.openAt,
      deadline: item.deadline,
      summary: item.summary,
      url: item.url,
    };
  });
  const instructions = [
    '다음은 청년 인턴·지원사업 마감 보드(youth-deadline-board)의 data/programs.json ' + programs.length + '건입니다.',
    '오늘은 ' + kstToday() + '(KST)입니다.',
    '목록에 적힌 내용만 근거로 교차 검수하고, 확인할 수 없는 사실은 지어내지 마세요.',
    '아래 4가지를 보고 3~5줄의 짧은 한국어 체크리스트로만 답하세요. 각 줄은 "- "로 시작합니다.',
    '1) 제목·요약·마감일·지원 자격(대상) 정보가 서로 어긋나거나 빠진 항목',
    '2) 의심스러운 중복 공고나 오류(기관명, 금액, 인원, 날짜 등)',
    '3) 대출 관련 제도의 혼입',
    '4) 그 밖에 지원자가 오해하기 쉬운 표현',
    '',
    '목록:',
    JSON.stringify(items),
  ];
  return instructions.join('\n');
}

async function callGroq(programs) {
  const controller = new AbortController();
  const timer = setTimeout(function () {
    controller.abort();
  }, 60000);
  try {
    const response = await fetch(GROQ_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: 'Bearer ' + GROQ_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0.1,
        max_completion_tokens: 1500,
        // gpt-oss 계열은 추론 토큰도 max_completion_tokens를 쓰므로 low로 낮춰야 본문이 비지 않는다.
        ...(/gpt-oss/i.test(MODEL) ? { reasoning_effort: 'low' } : {}),
        messages: [
          {
            role: 'system',
            content:
              '당신은 공공기관 청년 지원사업·인턴 공고 데이터 검수자입니다. 한국어로 간결하게 답하고, 입력에 없는 사실을 만들지 않습니다.',
          },
          { role: 'user', content: buildPrompt(programs) },
        ],
      }),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error('HTTP ' + response.status + ' — ' + text.slice(0, 200));
    }
    const payload = JSON.parse(text);
    const content =
      payload && payload.choices && payload.choices[0] && payload.choices[0].message
        ? payload.choices[0].message.content
        : '';
    if (!content) {
      const choice = payload && payload.choices && payload.choices[0];
      const finish = choice && choice.finish_reason ? choice.finish_reason : 'unknown';
      throw new Error('응답에 검수 내용이 없습니다. (finish_reason: ' + finish + ')');
    }
    return String(content).trim();
  } finally {
    clearTimeout(timer);
  }
}

function writeSummary(markdown) {
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryFile) return;
  try {
    fs.appendFileSync(summaryFile, markdown + '\n', 'utf8');
  } catch (error) {
    console.warn('GITHUB_STEP_SUMMARY 기록을 건너뜁니다: ' + error.message);
  }
}

async function main() {
  let programs;
  try {
    programs = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch (error) {
    console.error('data/programs.json을 읽지 못했습니다: ' + error.message);
    process.exit(1);
  }

  const { issues, stats } = checkRules(programs);
  const okLine =
    '총 ' + stats.total + '건 (인턴 ' + stats.intern + ' · 지원사업 ' + stats.support + ')';

  console.log('== youth-deadline-board 데이터 검수 ==');
  console.log('[규칙 검사] ' + okLine);
  if (issues.length === 0) {
    console.log('- 문제 없음 (중복 id·title·URL, 날짜 형식, 빈 URL, 대출 키워드 모두 통과)');
  } else {
    issues.forEach(function (line) {
      console.log('- ' + line);
    });
  }

  const mdLines = [];
  mdLines.push('## youth-deadline-board 데이터 검수');
  mdLines.push('');
  mdLines.push('### 규칙 검사');
  mdLines.push('- ' + okLine);
  if (issues.length === 0) {
    mdLines.push('- 문제 없음 (중복 id·title·URL, 날짜 형식, 빈 URL, 대출 키워드 모두 통과)');
  } else {
    issues.forEach(function (line) {
      mdLines.push('- ' + line);
    });
  }

  console.log('[Groq 교차 검수 · ' + MODEL + ']');
  let review = '';
  if (GROQ_API_KEY) {
    try {
      review = await callGroq(programs);
      console.log(review);
    } catch (error) {
      review = '- Groq 검수 호출에 실패했습니다: ' + (error && error.message ? error.message : String(error));
      console.warn(review);
    }
  } else {
    review = '- Groq 검수 생략';
    console.log(review);
  }

  mdLines.push('');
  mdLines.push('### Groq 교차 검수 (' + MODEL + ')');
  mdLines.push(review);

  writeSummary(mdLines.join('\n'));
  if (issues.length > 0) process.exitCode = 1;
}

main().catch(function (error) {
  console.error('검수 중 오류: ' + (error && error.message ? error.message : String(error)));
  process.exit(1);
});
