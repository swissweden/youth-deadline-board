// scripts/fetch-alio.mjs 단위·실행 테스트 (node --test).
// 외부 패키지 없이 Node.js 내장 모듈(node:test, node:assert, child_process, fs, os, path, url)만 쓴다.
// 대부분은 run()에 가짜 fetch를 넘겨 임시 파일에서 확인하고, CLI 진입점은 자식 프로세스로 확인한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  API_URL,
  HIRE_TYPE_CODES,
  PAGE_SIZE,
  REQUEST_TIMEOUT_MS,
  buildListUrl,
  buildSummary,
  extractPayload,
  isDuplicateTitle,
  isValidKstDateTime,
  normalizeUrl,
  parseYmd,
  redactSecrets,
  resolveDataFile,
  run,
  toProgram,
  validatePrograms,
} from './fetch-alio.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.join(SCRIPT_DIR, 'fetch-alio.mjs');
const NOW_ISO = '2027-01-01T14:00:00+09:00';
const NOW_MS = Date.parse(NOW_ISO);
const FAKE_KEY = 'fake-key+slash/equals=';
const FAKE_KEY_ENCODED = encodeURIComponent(FAKE_KEY);
const ENCODED_KEY = 'abc%2Bdef%2Fghi%3D';

function program(overrides = {}) {
  return {
    id: 'existing-1',
    title: '기존 청년인턴 공고',
    category: '인턴',
    org: '기존기관',
    openAt: '2026-12-20T09:00:00+09:00',
    deadline: '2027-01-05T18:00:00+09:00',
    summary: '기존 공고 요약',
    url: 'https://example.com/existing-1',
    ...overrides,
  };
}

function existingPrograms() {
  return [
    program(),
    program({
      id: 'existing-2',
      title: '기존 지원사업 공고',
      category: '지원사업',
      org: '기존기관2',
      openAt: null,
      deadline: '2027-01-20T18:00:00+09:00',
      summary: '기존 지원사업 요약',
      url: 'https://example.com/existing-2',
    }),
  ];
}

function alioItem(overrides = {}) {
  return {
    recrutPblntSn: 401001,
    recrutPbancTtl: '2027년 한국장학재단 청년인턴(체험형) 채용',
    instNm: '한국장학재단',
    pbancBgngYmd: '20261228',
    pbancEndYmd: '20270110',
    hireTypeLst: 'R1060',
    hireTypeNmLst: '청년인턴(체험형)',
    recrutSeNm: '신입',
    workRgnLst: 'R3014',
    workRgnNmLst: '부산',
    recrutNope: 5,
    srcUrl: 'https://www.kosaf.go.kr/recruit/401001',
    aplyQlfcCn: '만 15세 이상',
    ...overrides,
  };
}

function apiBody(items, totalCount = items.length) {
  return { resultCode: 200, resultMsg: 'Success', totalCount: totalCount, result: items };
}

function fakeFetch(specs) {
  const calls = [];
  const list = Array.isArray(specs) ? specs : [specs];
  const fn = async function (url, init) {
    const index = calls.length;
    calls.push({ url: String(url), init: init });
    const spec = typeof list[Math.min(index, list.length - 1)] === 'function'
      ? list[Math.min(index, list.length - 1)](index, String(url))
      : list[Math.min(index, list.length - 1)];
    if (spec.throwError) throw new TypeError(spec.throwError);
    const body = spec.rawText !== undefined ? spec.rawText : JSON.stringify(spec.body);
    return new Response(body, {
      status: spec.status || 200,
      headers: { 'content-type': spec.contentType || 'application/json' },
    });
  };
  fn.calls = calls;
  return fn;
}

function setup(t, programs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-alio-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dataFile = path.join(dir, 'data', 'programs.json');
  fs.mkdirSync(path.dirname(dataFile), { recursive: true });
  if (programs !== undefined) {
    fs.writeFileSync(dataFile, JSON.stringify(programs, null, 2) + '\n', 'utf8');
  }
  return { dir, dataFile };
}

function captureRun(fetchImpl, overrides = {}) {
  const logs = [];
  const warnings = [];
  const errors = [];
  const env = {
    DATA_GO_KR_API_KEY: FAKE_KEY,
    NOW_ISO: NOW_ISO,
    ...overrides,
  };
  return run({
    env: env,
    fetchImpl: fetchImpl,
    log: (m) => logs.push(m),
    warn: (m) => warnings.push(m),
    error: (m) => errors.push(m),
  }).then((code) => ({
    code,
    logs,
    warnings,
    errors,
    output: logs.concat(warnings, errors).join('\n'),
  }));
}

function readFileText(file) {
  return fs.readFileSync(file, 'utf8');
}

// ---------------------------------------------------------------- 단위 테스트

test('buildListUrl : 공식 목록 endpoint와 결과 형식·페이지·청년인턴 고용유형 코드·진행 중 필터를 넣는다', () => {
  const url = buildListUrl(FAKE_KEY, 2, 100);
  assert.ok(url.startsWith(API_URL + '?'));
  assert.equal(API_URL, 'https://apis.data.go.kr/1051000/recruitment/list');
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('serviceKey'), FAKE_KEY);
  assert.equal(parsed.searchParams.get('resultType'), 'json');
  assert.equal(parsed.searchParams.get('pageNo'), '2');
  assert.equal(parsed.searchParams.get('numOfRows'), '100');
  assert.equal(parsed.searchParams.get('hireTypeLst'), 'R1050,R1060,R1070');
  assert.equal(parsed.searchParams.get('ongoingYn'), 'Y');
  assert.deepEqual(HIRE_TYPE_CODES, ['R1050', 'R1060', 'R1070']);
});

test('buildListUrl : Decoding 키는 한 번 인코딩하고 이미 인코딩된 키는 그대로 쓴다', () => {
  const plain = buildListUrl(FAKE_KEY, 1, 10);
  assert.ok(plain.includes('serviceKey=' + FAKE_KEY_ENCODED + '&'));
  assert.ok(!plain.includes('serviceKey=' + FAKE_KEY + '&'));

  const already = buildListUrl(ENCODED_KEY, 1, 10);
  assert.ok(already.includes('serviceKey=' + ENCODED_KEY + '&'));
  assert.ok(!already.includes('%252B'));
});

test('extractPayload : 최상위 평면 응답 (resultCode, totalCount, result)', () => {
  const payload = extractPayload(apiBody([alioItem(), alioItem({ recrutPblntSn: 401002 })], 2));
  assert.equal(payload.ok, true);
  assert.equal(payload.items.length, 2);
  assert.equal(payload.totalCount, 2);
  assert.equal(payload.code, '200');
});

test('extractPayload : response 래퍼 구조와 items.item 구조도 받는다', () => {
  const wrapped = {
    response: {
      header: { resultCode: '00', resultMsg: 'NORMAL SERVICE.' },
      body: { items: { item: [alioItem()] }, totalCount: 1 },
    },
  };
  const payload = extractPayload(wrapped);
  assert.equal(payload.ok, true);
  assert.equal(payload.items.length, 1);
  assert.equal(payload.totalCount, 1);
  assert.equal(payload.items[0].recrutPblntSn, 401001);
});

test('extractPayload : 공공데이터포털 인증 오류(OpenAPI_ServiceResponse)를 알려준다', () => {
  const payload = extractPayload({
    OpenAPI_ServiceResponse: {
      cmmMsgHeader: {
        errMsg: 'SERVICE_KEY_IS_NOT_REGISTERED_ERROR',
        returnAuthMsg: '등록되지 않은 서비스키',
        returnReasonCode: '30',
      },
    },
  });
  assert.equal(payload.ok, false);
  assert.match(payload.error, /30/);
  assert.match(payload.error, /등록되지 않은 서비스키/);
});

test('extractPayload : 성공이 아닌 resultCode, 목록 없는 응답, 배열 응답은 실패로 본다', () => {
  assert.equal(extractPayload({ resultCode: '403', resultMsg: 'Forbidden' }).ok, false);
  assert.match(extractPayload({ resultCode: '403', resultMsg: 'Forbidden' }).error, /Forbidden/);
  assert.equal(extractPayload({ resultCode: 200, totalCount: 0 }).ok, false);
  assert.equal(extractPayload([]).ok, false);
  assert.equal(extractPayload(null).ok, false);
});

test('parseYmd : YYYYMMDD·구분자 있는 형식, 달력에 없는 날짜, 빈 값', () => {
  assert.equal(parseYmd('20261228'), '2026-12-28');
  assert.equal(parseYmd('2027-01-10'), '2027-01-10');
  assert.equal(parseYmd('2027.01.10'), '2027-01-10');
  assert.equal(parseYmd('20270230'), null);
  assert.equal(parseYmd('2027-13-01'), null);
  assert.equal(parseYmd(''), null);
  assert.equal(parseYmd(undefined), null);
  assert.equal(parseYmd('2027011'), null);
});

test('buildSummary : 고용유형·채용구분·근무지·인원을 짧게 묶고 없으면 제목을 쓴다', () => {
  assert.equal(
    buildSummary(alioItem(), '제목'),
    '청년인턴(체험형) · 신입 · 근무지 부산 · 채용 5명'
  );
  assert.equal(buildSummary({}, '제목만 있는 공고'), '제목만 있는 공고');
  assert.ok(buildSummary(alioItem({ workRgnNmLst: '서울, 경기, 부산, 대구, 광주, 대전, 울산, 세종, 강원, 충북, 충남, 전북, 전남, 경북, 경남, 제주, 인천' }), '제목').length <= 111);
});

test('toProgram : 청년인턴 공고를 data/programs.json 스키마로 바꾼다', () => {
  const result = toProgram(alioItem(), NOW_MS);
  assert.deepEqual(result.program, {
    id: 'alio-401001',
    title: '2027년 한국장학재단 청년인턴(체험형) 채용',
    category: '인턴',
    org: '한국장학재단',
    openAt: '2026-12-28T00:00:00+09:00',
    deadline: '2027-01-10T23:59:59+09:00',
    summary: '청년인턴(체험형) · 신입 · 근무지 부산 · 채용 5명',
    url: 'https://www.kosaf.go.kr/recruit/401001',
  });
  assert.equal(validatePrograms([result.program]).length, 0);
});

test('toProgram : 시작일이 없으면 openAt은 null이다', () => {
  const result = toProgram(alioItem({ pbancBgngYmd: '' }), NOW_MS);
  assert.equal(result.program.openAt, null);
});

test('toProgram : srcUrl이 없거나 http(s)가 아니면 잡알리오 상세 주소로 대체한다', () => {
  const empty = toProgram(alioItem({ srcUrl: '' }), NOW_MS);
  assert.equal(empty.program.url, 'https://job.alio.go.kr/recruitview.do?idx=401001');
  const script = toProgram(alioItem({ srcUrl: 'javascript:alert(1)' }), NOW_MS);
  assert.equal(script.program.url, 'https://job.alio.go.kr/recruitview.do?idx=401001');
});

test('toProgram : 일련번호가 없으면 제목·기관·마감일로 만든 해시 id를 쓴다', () => {
  const result = toProgram(alioItem({ recrutPblntSn: '' }), NOW_MS);
  assert.match(result.program.id, /^alio-[a-z0-9]+$/);
  assert.equal(result.program.id.length <= 80, true);
  assert.equal(toProgram(alioItem({ recrutPblntSn: '' }), NOW_MS).program.id, result.program.id);
});

test('toProgram : 이미 마감된 공고는 뺀다', () => {
  assert.equal(toProgram(alioItem({ pbancEndYmd: '20261231' }), NOW_MS).skip, 'expired');
  // 마감일 당일 23:59:59까지는 남긴다.
  const today = toProgram(alioItem({ pbancEndYmd: '20270101' }), NOW_MS);
  assert.equal(today.program.deadline, '2027-01-01T23:59:59+09:00');
});

test('toProgram : 대출 키워드가 제목·요약·자격 내용에 있으면 뺀다', () => {
  assert.equal(toProgram(alioItem({ recrutPbancTtl: '청년인턴 채용 및 전세자금대출 안내' }), NOW_MS).skip, 'loan');
  assert.equal(toProgram(alioItem({ aplyQlfcCn: '학자금대출 연체 없는 자' }), NOW_MS).skip, 'loan');
  assert.equal(toProgram(alioItem({ hireTypeNmLst: '청년인턴' }), NOW_MS).program.category, '인턴');
});

test('toProgram : 인턴 키워드가 없는 공고는 뺀다', () => {
  const result = toProgram(alioItem({ recrutPbancTtl: '2027년 사무직 신규 채용', hireTypeNmLst: '정규직' }), NOW_MS);
  assert.equal(result.skip, 'notIntern');
});

test('toProgram : 제목이나 마감일이 없으면 구조 해석 실패로 표시한다', () => {
  const noTitle = toProgram(alioItem({ recrutPbancTtl: '' }), NOW_MS);
  assert.equal(noTitle.skip, 'title');
  assert.equal(noTitle.structural, false);
  const noDate = toProgram(alioItem({ pbancEndYmd: '' }), NOW_MS);
  assert.equal(noDate.skip, 'date');
  assert.equal(noDate.structural, false);
  const brokenDate = toProgram(alioItem({ pbancEndYmd: '20270230' }), NOW_MS);
  assert.equal(brokenDate.skip, 'date');
  assert.equal(brokenDate.structural, false);
});

test('toProgram : { item: {...} } 래퍼와 HTML·공백이 섞인 문자열을 정리한다', () => {
  const result = toProgram(
    { item: alioItem({ recrutPbancTtl: '<b>청년인턴</b>&nbsp;  채용   공고', instNm: ' 한국장학재단 ' }) },
    NOW_MS
  );
  assert.equal(result.program.title, '청년인턴 채용 공고');
  assert.equal(result.program.org, '한국장학재단');
});

test('toProgram : start가 end보다 늦으면 날짜 오류로 뺀다', () => {
  const result = toProgram(alioItem({ pbancBgngYmd: '20270115', pbancEndYmd: '20270110' }), NOW_MS);
  assert.equal(result.skip, 'date');
});

test('redactSecrets : 원본 키, 인코딩 키, URL의 serviceKey를 모두 가린다', () => {
  const raw = 'error at https://apis.data.go.kr/x?serviceKey=' + FAKE_KEY_ENCODED + '&pageNo=1 key=' + FAKE_KEY;
  const masked = redactSecrets(raw, FAKE_KEY);
  assert.ok(!masked.includes(FAKE_KEY));
  assert.ok(!masked.includes(FAKE_KEY_ENCODED));
  assert.match(masked, /serviceKey=\*\*\*/);
  assert.equal(redactSecrets('plain', ''), 'plain');
  assert.match(redactSecrets('a?serviceKey=secret123&b=2', ''), /serviceKey=\*\*\*&b=2/);
});

test('validatePrograms : 정상 데이터는 통과, 중복·날짜·대출·형식 오류는 잡는다', () => {
  assert.deepEqual(validatePrograms(existingPrograms()), []);
  const dupId = [program(), program({ title: '다른 제목', url: 'https://example.com/other' })];
  assert.ok(validatePrograms(dupId).some((e) => e.includes('중복 id')));
  const dupUrl = [program(), program({ id: 'other', title: '다른 제목' })];
  assert.ok(validatePrograms(dupUrl).some((e) => e.includes('중복 URL')));
  const dupTitle = [program(), program({ id: 'other', url: 'https://example.com/other' })];
  assert.ok(validatePrograms(dupTitle).some((e) => e.includes('중복 title')));
  const loan = [program({ summary: '전세자금대출 지원' })];
  assert.ok(validatePrograms(loan).some((e) => e.includes('대출')));
  const badDate = [program({ deadline: '2027-01-05' })];
  assert.ok(validatePrograms(badDate).some((e) => e.includes('deadline')));
  const badOrder = [program({ openAt: '2027-01-06T00:00:00+09:00' })];
  assert.ok(validatePrograms(badOrder).some((e) => e.includes('openAt')));
  const badCategory = [program({ category: '행사' })];
  assert.ok(validatePrograms(badCategory).some((e) => e.includes('category')));
});

test('isValidKstDateTime : KST ISO 형식만 통과', () => {
  assert.equal(isValidKstDateTime('2027-01-10T23:59:59+09:00'), true);
  assert.equal(isValidKstDateTime('2027-01-10T23:59:59Z'), false);
  assert.equal(isValidKstDateTime('2027-02-30T10:00:00+09:00'), false);
});

test('isDuplicateTitle : 같은 제목과 포함 관계를 중복으로 본다', () => {
  assert.equal(isDuplicateTitle('2027년 청년인턴 모집 공고', '2027년 청년인턴'), true);
  assert.equal(isDuplicateTitle('청년인턴 A', '청년인턴 B'), false);
  assert.equal(isDuplicateTitle('', ''), false);
});

test('normalizeUrl : LH 실제 두 주소가 www.·빈 파라미터·페이지·쿼리 순서 차이만 남기고 같은 문자열이 된다', () => {
  const original = 'https://lh.or.kr/board.es?act=view&bid=0036&list_no=735790&mid=a10602050000';
  const variant = 'https://www.lh.or.kr/board.es?mid=a10602050000&bid=0036&act=view&list_no=735790&tag=&nPage=1';
  assert.equal(normalizeUrl(original), 'https://lh.or.kr/board.es?act=view&bid=0036&list_no=735790&mid=a10602050000');
  assert.equal(normalizeUrl(variant), normalizeUrl(original));
  // list_no가 다르면 다른 주소로 남는다.
  assert.notEqual(
    normalizeUrl(variant.replace('list_no=735790', 'list_no=735999')),
    normalizeUrl(original)
  );
});

test('normalizeUrl : http·대문자 호스트·후행 슬래시·해시·utm_*·page 파라미터를 정리한다', () => {
  assert.equal(
    normalizeUrl('HTTP://WWW.Example.COM:80/path/?utm_source=news&b=2&a=1&page=3#section'),
    'https://example.com/path?a=1&b=2'
  );
  assert.equal(normalizeUrl('https://example.com/'), 'https://example.com');
  assert.equal(normalizeUrl('https://example.com/a?pageIndex=2&nPage=1&utm_medium=x&x=1'), 'https://example.com/a?x=1');
  assert.equal(normalizeUrl('https://example.com/a?tag=&tag=real'), 'https://example.com/a?tag=real');
  assert.equal(normalizeUrl('https://example.com/a?b=1&a=1&a=0'), 'https://example.com/a?a=0&a=1&b=1');
  assert.equal(normalizeUrl(''), '');
  assert.equal(normalizeUrl('not a url'), 'not a url');
});

test('validatePrograms : www.·쿼리 순서만 다른 URL도 중복 URL로 잡는다', () => {
  const dupNormalized = [
    program({ url: 'https://example.com/notice?act=view&list_no=1&mid=a' }),
    program({ id: 'other', title: '다른 제목', url: 'https://www.example.com/notice?mid=a&list_no=1&act=view&nPage=1&tag=' }),
  ];
  assert.ok(validatePrograms(dupNormalized).some((e) => e.includes('중복 URL')));
});

test('resolveDataFile : DATA_FILE 우선, 없으면 루트의 data/programs.json', () => {
  assert.equal(resolveDataFile({ DATA_FILE: '/tmp/x/programs.json' }), '/tmp/x/programs.json');
  assert.equal(resolveDataFile({}, '/repo'), '/repo/data/programs.json');
  assert.equal(resolveDataFile({ DATA_FILE: '   ' }, '/repo'), '/repo/data/programs.json');
});

// ---------------------------------------------------------------- run() 실행 테스트

test('키 미설정 : 안내 문구를 출력하고 exit 0, fetch·파일 변경 없음', async (t) => {
  const fx = setup(t, existingPrograms());
  const before = readFileText(fx.dataFile);
  const fetchFake = fakeFetch({ body: apiBody([alioItem()]) });
  const res = await captureRun(fetchFake, { DATA_GO_KR_API_KEY: undefined, DATA_FILE: fx.dataFile });
  assert.equal(res.code, 0);
  assert.equal(res.logs.join('\n').trim(), 'DATA_GO_KR_API_KEY 미설정 — 잡알리오 수집 건너뜀');
  assert.equal(fetchFake.calls.length, 0);
  assert.equal(readFileText(fx.dataFile), before);
  assert.equal(fs.existsSync(fx.dataFile + '.tmp'), false);
});

test('정상 수집 : 통과한 청년인턴만 기존 데이터 뒤에 덧붙이고 기존 항목은 그대로 둔다', async (t) => {
  const fx = setup(t, existingPrograms());
  const existingBefore = JSON.parse(readFileText(fx.dataFile));
  const items = [
    alioItem({ recrutPblntSn: 500001, recrutPbancTtl: '2027 한국장학재단 청년인턴 채용', srcUrl: 'https://example.com/alio-500001' }),
    alioItem({ recrutPblntSn: 500002, recrutPbancTtl: '이미 마감된 청년인턴', pbancEndYmd: '20261231' }),
    alioItem({ recrutPblntSn: 500003, recrutPbancTtl: '청년인턴 및 전세자금대출 안내' }),
    alioItem({ recrutPblntSn: 500004, recrutPbancTtl: '2027 사무직 채용', hireTypeNmLst: '정규직' }),
    alioItem({ recrutPblntSn: 500005, recrutPbancTtl: '기존 공고와 같은 주소', srcUrl: 'https://example.com/existing-1' }),
    alioItem({ recrutPblntSn: 500006, recrutPbancTtl: '기존 지원사업 공고' }),
    alioItem({ recrutPblntSn: 500001, recrutPbancTtl: '2027 한국장학재단 청년인턴 채용', srcUrl: 'https://example.com/alio-500001' }),
  ];
  const fetchFake = fakeFetch({ body: apiBody(items) });
  const res = await captureRun(fetchFake, { DATA_FILE: fx.dataFile });
  assert.equal(res.code, 0, res.output);
  assert.equal(fetchFake.calls.length, 1);

  const merged = JSON.parse(readFileText(fx.dataFile));
  assert.equal(merged.length, existingBefore.length + 1);
  assert.deepEqual(merged.slice(0, existingBefore.length), existingBefore);
  assert.equal(merged[existingBefore.length].id, 'alio-500001');
  assert.equal(merged[existingBefore.length].category, '인턴');
  assert.equal(merged[existingBefore.length].deadline, '2027-01-10T23:59:59+09:00');
  assert.match(res.logs.join('\n'), /신규 추가 1건/);
  assert.match(res.logs.join('\n'), /UPDATED/);
  assert.equal(fs.existsSync(fx.dataFile + '.tmp'), false);
});

test('URL 정규화 중복 : LH 실제 두 주소처럼 www.·빈 파라미터·페이지·순서만 다르면 중복으로 거르고, list_no가 다르면 새로 넣는다', async (t) => {
  const lhUrl = 'https://lh.or.kr/board.es?act=view&bid=0036&list_no=735790&mid=a10602050000';
  const lhExisting = program({
    id: 'lh-2027-intern',
    title: 'LH 2027 체험형 청년인턴',
    org: '한국토지주택공사(LH)',
    url: lhUrl,
  });
  const fx = setup(t, [lhExisting]);
  const samePostingTitle = '2027년 LH 체험형 청년인턴 채용공고';
  const otherPostingTitle = '2027년 한국토지주택공사 청년인턴(체험형) 채용';
  // 제목만으로는 중복으로 잡히지 않아 URL 정규화가 판정을 맡는다.
  assert.equal(isDuplicateTitle(lhExisting.title, samePostingTitle), false);
  assert.equal(isDuplicateTitle(lhExisting.title, otherPostingTitle), false);
  const samePostingUrl = 'https://www.lh.or.kr/board.es?mid=a10602050000&bid=0036&act=view&list_no=735790&tag=&nPage=1';
  const otherPostingUrl = 'http://LH.or.kr/board.es?mid=a10602050000&act=view&list_no=735991&bid=0036&page=2#view';
  const items = [
    alioItem({
      recrutPblntSn: 308272,
      recrutPbancTtl: samePostingTitle,
      instNm: '한국토지주택공사',
      pbancEndYmd: '20270106',
      srcUrl: samePostingUrl,
    }),
    alioItem({
      recrutPblntSn: 308273,
      recrutPbancTtl: otherPostingTitle,
      instNm: '한국토지주택공사',
      pbancEndYmd: '20270106',
      srcUrl: otherPostingUrl,
    }),
  ];
  const res = await captureRun(fakeFetch({ body: apiBody(items) }), { DATA_FILE: fx.dataFile });
  assert.equal(res.code, 0, res.output);
  assert.match(res.logs.join('\n'), /신규 추가 1건/);
  assert.match(res.logs.join('\n'), /중복 1/);
  const merged = JSON.parse(readFileText(fx.dataFile));
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, 'lh-2027-intern');
  assert.equal(merged[0].url, lhUrl);
  assert.equal(merged[1].id, 'alio-308273');
  // 저장되는 url은 정규화하지 않고 원본 그대로 둔다.
  assert.equal(merged[1].url, otherPostingUrl);
  assert.equal(merged.some((item) => item.id === 'alio-308272'), false);
});

test('이미 받은 공고뿐이면 UNCHANGED를 출력하고 파일을 바이트 그대로 둔다', async (t) => {
  const fx = setup(t, existingPrograms());
  const body = apiBody([alioItem({ recrutPblntSn: 600001, recrutPbancTtl: '2027 청년인턴 신규', srcUrl: 'https://example.com/alio-600001' })]);
  const first = await captureRun(fakeFetch({ body }), { DATA_FILE: fx.dataFile });
  assert.equal(first.code, 0, first.output);
  const afterFirst = readFileText(fx.dataFile);
  assert.equal(JSON.parse(afterFirst).length, 3);

  const second = await captureRun(fakeFetch({ body }), { DATA_FILE: fx.dataFile });
  assert.equal(second.code, 0, second.output);
  assert.equal(readFileText(fx.dataFile), afterFirst);
  assert.match(second.logs.join('\n'), /UNCHANGED/);
  assert.match(second.logs.join('\n'), /중복 1/);
});

test('여러 페이지 : PAGE_SIZE를 채우면 다음 페이지를 pageNo=2로 이어 받는다', async (t) => {
  const fx = setup(t, existingPrograms());
  const page1 = [];
  for (let i = 0; i < PAGE_SIZE; i += 1) {
    page1.push(
      alioItem({
        recrutPblntSn: 700000 + i,
        recrutPbancTtl: '2027 청년인턴 공고 ' + String(i).padStart(3, '0'),
        srcUrl: 'https://example.com/alio-7' + i,
      })
    );
  }
  const page2 = [alioItem({ recrutPblntSn: 700999, recrutPbancTtl: '2027 청년인턴 마지막', srcUrl: 'https://example.com/alio-7999' })];
  const fetchFake = fakeFetch([
    { body: apiBody(page1, PAGE_SIZE + 1) },
    { body: apiBody(page2, PAGE_SIZE + 1) },
  ]);
  const res = await captureRun(fetchFake, { DATA_FILE: fx.dataFile });
  assert.equal(res.code, 0, res.output);
  assert.equal(fetchFake.calls.length, 2);
  assert.equal(new URL(fetchFake.calls[0].url).searchParams.get('pageNo'), '1');
  assert.equal(new URL(fetchFake.calls[1].url).searchParams.get('pageNo'), '2');
  const merged = JSON.parse(readFileText(fx.dataFile));
  assert.equal(merged.length, 2 + PAGE_SIZE + 1);
  assert.equal(merged.some((item) => item.id === 'alio-700999'), true);
});

test('요청은 타임아웃 AbortSignal과 Accept 헤더를 넘긴다', async (t) => {
  const fx = setup(t, existingPrograms());
  const fetchFake = fakeFetch({ body: apiBody([alioItem()]) });
  const res = await captureRun(fetchFake, { DATA_FILE: fx.dataFile });
  assert.equal(res.code, 0, res.output);
  const init = fetchFake.calls[0].init;
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(init.headers.Accept, 'application/json');
  assert.equal(REQUEST_TIMEOUT_MS, 20000);
});

test('불완전 수집 : 선언 건수보다 적게 받으면 실패(exit 1)하고 기존 파일을 유지한다', async (t) => {
  const fx = setup(t, existingPrograms());
  const before = readFileText(fx.dataFile);
  const fetchFake = fakeFetch({ body: apiBody([alioItem()], 3) });
  const res = await captureRun(fetchFake, { DATA_FILE: fx.dataFile });
  assert.equal(res.code, 1);
  assert.match(res.errors.join('\n'), /불완전 수집/);
  assert.equal(readFileText(fx.dataFile), before);
});

test('빈 응답 : 항목이 0건이면 실패(exit 1)하고 기존 파일을 유지한다', async (t) => {
  const fx = setup(t, existingPrograms());
  const before = readFileText(fx.dataFile);
  const empty = await captureRun(fakeFetch({ body: apiBody([], 0) }), { DATA_FILE: fx.dataFile });
  assert.equal(empty.code, 1);
  assert.match(empty.errors.join('\n'), /빈 응답/);
  assert.equal(readFileText(fx.dataFile), before);

  const blank = await captureRun(fakeFetch({ rawText: '   ' }), { DATA_FILE: fx.dataFile });
  assert.equal(blank.code, 1);
  assert.equal(readFileText(fx.dataFile), before);
});

test('인증 오류(HTTP 403 + OpenAPI_ServiceResponse) : exit 1, 파일 유지, 키 값은 출력에 남지 않는다', async (t) => {
  const fx = setup(t, existingPrograms());
  const before = readFileText(fx.dataFile);
  const errorBody = {
    OpenAPI_ServiceResponse: {
      cmmMsgHeader: {
        errMsg: 'SERVICE_KEY_IS_NOT_REGISTERED_ERROR',
        returnAuthMsg: '등록되지 않은 서비스키',
        returnReasonCode: '30',
      },
    },
  };
  const res = await captureRun(fakeFetch({ status: 403, body: errorBody }), { DATA_FILE: fx.dataFile });
  assert.equal(res.code, 1);
  assert.match(res.errors.join('\n'), /FAILED/);
  assert.match(res.errors.join('\n'), /등록되지 않은 서비스키/);
  assert.ok(!res.output.includes(FAKE_KEY));
  assert.ok(!res.output.includes(FAKE_KEY_ENCODED));
  assert.equal(readFileText(fx.dataFile), before);
});

test('HTTP 500·JSON 아님·네트워크 오류(키 포함 메시지) : exit 1, 파일 유지, 키 마스킹', async (t) => {
  const fx = setup(t, existingPrograms());
  const before = readFileText(fx.dataFile);

  const http500 = await captureRun(fakeFetch({ status: 500, body: { resultMsg: 'Internal Server Error' } }), { DATA_FILE: fx.dataFile });
  assert.equal(http500.code, 1);
  assert.match(http500.errors.join('\n'), /HTTP 500/);
  assert.equal(readFileText(fx.dataFile), before);

  const notJson = await captureRun(fakeFetch({ rawText: '<html>gateway error</html>' }), { DATA_FILE: fx.dataFile });
  assert.equal(notJson.code, 1);
  assert.match(notJson.errors.join('\n'), /JSON 구조 오류/);
  assert.equal(readFileText(fx.dataFile), before);

  const network = await captureRun(
    fakeFetch({ throwError: 'connect failed for https://apis.data.go.kr/x?serviceKey=' + FAKE_KEY_ENCODED + ' key=' + FAKE_KEY }),
    { DATA_FILE: fx.dataFile }
  );
  assert.equal(network.code, 1);
  assert.ok(!network.output.includes(FAKE_KEY));
  assert.ok(!network.output.includes(FAKE_KEY_ENCODED));
  assert.match(network.errors.join('\n'), /serviceKey=\*\*\*/);
  assert.equal(readFileText(fx.dataFile), before);
});

test('응답 구조가 바뀌어 제목·마감일을 하나도 못 읽으면 exit 1, 파일 유지', async (t) => {
  const fx = setup(t, existingPrograms());
  const before = readFileText(fx.dataFile);
  const odd = { resultCode: 200, totalCount: 1, result: [{ something: 'else' }] };
  const res = await captureRun(fakeFetch({ body: odd }), { DATA_FILE: fx.dataFile });
  assert.equal(res.code, 1);
  assert.match(res.errors.join('\n'), /응답 구조 오류 의심/);
  assert.equal(readFileText(fx.dataFile), before);
});

test('모든 항목이 마감·대출·비인턴이어도 구조가 읽히면 UNCHANGED로 끝난다', async (t) => {
  const fx = setup(t, existingPrograms());
  const before = readFileText(fx.dataFile);
  const items = [
    alioItem({ recrutPblntSn: 800001, pbancEndYmd: '20261201' }),
    alioItem({ recrutPblntSn: 800002, recrutPbancTtl: '청년인턴 대출 안내' }),
    alioItem({ recrutPblntSn: 800003, recrutPbancTtl: '정규직 채용', hireTypeNmLst: '정규직' }),
  ];
  const res = await captureRun(fakeFetch({ body: apiBody(items) }), { DATA_FILE: fx.dataFile });
  assert.equal(res.code, 0, res.output);
  assert.match(res.logs.join('\n'), /UNCHANGED/);
  assert.equal(readFileText(fx.dataFile), before);
});

test('기존 programs.json이 깨져 있으면 덮어쓰지 않고 exit 1', async (t) => {
  const fx = setup(t, undefined);
  fs.writeFileSync(fx.dataFile, '{ not json', 'utf8');
  const res = await captureRun(fakeFetch({ body: apiBody([alioItem()]) }), { DATA_FILE: fx.dataFile });
  assert.equal(res.code, 1);
  assert.match(res.errors.join('\n'), /JSON 구조 오류/);
  assert.equal(readFileText(fx.dataFile), '{ not json');
});

test('NOW_ISO가 잘못되면 경고하고 현재 시각으로 계속한다', async (t) => {
  const fx = setup(t, existingPrograms());
  const res = await captureRun(fakeFetch({ body: apiBody([alioItem({ pbancEndYmd: '20991231' })]) }), {
    DATA_FILE: fx.dataFile,
    NOW_ISO: 'not-a-date',
  });
  assert.equal(res.code, 0, res.output);
  assert.match(res.warnings.join('\n'), /NOW_ISO/);
});

// ---------------------------------------------------------------- CLI 테스트

const MOCK_FETCH_SOURCE = [
  "import fs from 'node:fs';",
  '',
  'const scenarioPath = process.env.MOCK_ALIO_SCENARIO;',
  'const logFile = process.env.MOCK_ALIO_LOG;',
  'let callCount = 0;',
  '',
  'globalThis.fetch = async function mockFetch(url, init) {',
  '  const scenario = JSON.parse(fs.readFileSync(scenarioPath, "utf8"));',
  '  const pages = scenario.pages || [];',
  '  const spec = pages[Math.min(callCount, pages.length - 1)] || {};',
  '  callCount += 1;',
  '  if (logFile) {',
  '    fs.appendFileSync(logFile, JSON.stringify({',
  '      url: String(url),',
  '      method: init && init.method,',
  '      hasSignal: Boolean(init && init.signal),',
  '      accept: init && init.headers ? init.headers.Accept : null,',
  '    }) + "\\n", "utf8");',
  '  }',
  '  if (spec.throwError) throw new TypeError(spec.throwError);',
  '  const body = spec.rawText !== undefined ? spec.rawText : JSON.stringify(spec.body);',
  '  return new Response(body, { status: spec.status || 200, headers: { "content-type": "application/json" } });',
  '};',
  '',
].join('\n');

function cliSetup(t, programs) {
  const fx = setup(t, programs);
  fx.scenarioFile = path.join(fx.dir, 'scenario.json');
  fx.logFile = path.join(fx.dir, 'fetch-log.jsonl');
  fx.mockFile = path.join(fx.dir, 'mock-fetch.mjs');
  fs.writeFileSync(fx.mockFile, MOCK_FETCH_SOURCE, 'utf8');
  return fx;
}

function runCli(fx, scenario, overrides = {}) {
  fs.writeFileSync(fx.scenarioFile, JSON.stringify(scenario), 'utf8');
  if (fs.existsSync(fx.logFile)) fs.unlinkSync(fx.logFile);
  const env = {
    PATH: process.env.PATH || '',
    DATA_FILE: fx.dataFile,
    NOW_ISO: NOW_ISO,
    DATA_GO_KR_API_KEY: FAKE_KEY,
    MOCK_ALIO_SCENARIO: fx.scenarioFile,
    MOCK_ALIO_LOG: fx.logFile,
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(fx.mockFile).href, SCRIPT_PATH], {
    env: env,
    encoding: 'utf8',
  });
  const calls = fs.existsSync(fx.logFile)
    ? readFileText(fx.logFile).split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l))
    : [];
  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    output: (result.stdout || '') + (result.stderr || ''),
    calls: calls,
  };
}

test('CLI : DATA_GO_KR_API_KEY가 없으면 안내 문구만 출력하고 exit 0, fetch 없음, 파일 그대로', (t) => {
  const fx = cliSetup(t, existingPrograms());
  const before = readFileText(fx.dataFile);
  const res = runCli(fx, { pages: [{ body: apiBody([alioItem()]) }] }, { DATA_GO_KR_API_KEY: undefined });
  assert.equal(res.status, 0);
  assert.equal(res.stdout, 'DATA_GO_KR_API_KEY 미설정 — 잡알리오 수집 건너뜀\n');
  assert.equal(res.calls.length, 0);
  assert.equal(readFileText(fx.dataFile), before);
});

test('CLI : Mock fetch 성공 — 공식 endpoint 호출, UPDATED 출력, 파일 반영, exit 0', (t) => {
  const fx = cliSetup(t, existingPrograms());
  const scenario = {
    pages: [{ body: apiBody([alioItem({ recrutPblntSn: 900001, recrutPbancTtl: '2027 진흥회 청년인턴', srcUrl: 'https://example.com/alio-900001' })]) }],
  };
  const res = runCli(fx, scenario);
  assert.equal(res.status, 0, res.output);
  assert.equal(res.calls.length, 1);
  assert.ok(res.calls[0].url.startsWith(API_URL + '?'));
  assert.equal(res.calls[0].hasSignal, true);
  const parsedUrl = new URL(res.calls[0].url);
  assert.equal(parsedUrl.searchParams.get('serviceKey'), FAKE_KEY);
  assert.equal(parsedUrl.searchParams.get('hireTypeLst'), 'R1050,R1060,R1070');
  assert.equal(parsedUrl.searchParams.get('ongoingYn'), 'Y');
  assert.match(res.stdout, /UPDATED/);
  assert.ok(!res.output.includes(FAKE_KEY));
  const merged = JSON.parse(readFileText(fx.dataFile));
  assert.equal(merged.length, 3);
  assert.equal(merged[2].id, 'alio-900001');
});

test('CLI : Mock fetch 인증 오류 — exit 1, FAILED 출력, 키 미노출, 파일 그대로', (t) => {
  const fx = cliSetup(t, existingPrograms());
  const before = readFileText(fx.dataFile);
  const scenario = {
    pages: [
      {
        status: 403,
        body: {
          OpenAPI_ServiceResponse: {
            cmmMsgHeader: {
              errMsg: 'SERVICE_KEY_IS_NOT_REGISTERED_ERROR',
              returnAuthMsg: '등록되지 않은 서비스키',
              returnReasonCode: '30',
            },
          },
        },
      },
    ],
  };
  const res = runCli(fx, scenario);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /FAILED/);
  assert.ok(!res.output.includes(FAKE_KEY));
  assert.ok(!res.output.includes(FAKE_KEY_ENCODED));
  assert.equal(readFileText(fx.dataFile), before);
});
