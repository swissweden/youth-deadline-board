// scripts/notify-discord.mjs 단위·CLI 테스트 (node --test).
// 외부 패키지 없이 Node.js 내장 모듈(node:test, node:assert, child_process, fs, os, path, url)만 쓴다.
// CLI 테스트는 임시 폴더에 data/programs.json 픽스처와 fetch mock 프리로드 모듈을 만들어
// 자식 프로세스로 스크립트를 실행하고, 실제 종료 코드·출력·호출 횟수를 확인한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  BOARD_URL,
  buildMessages,
  formatBadge,
  formatKstDateTime,
  kstDayNumber,
  parseRetryAfterMs,
  redactSecrets,
  resolveNotifyDays,
  resolveNow,
  selectPrograms,
  sendPayload,
} from './notify-discord.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.join(SCRIPT_DIR, 'notify-discord.mjs');
const FAKE_WEBHOOK = 'https://discord.com/api/webhooks/123456789012345678/fake-token-for-test-only';
const FAKE_TOKEN = 'fake-token-for-test-only';
const NOW_ISO = '2027-01-01T14:00:00+09:00'; // 금요일 14:00 KST
const NOW = new Date(NOW_ISO);

function program(overrides) {
  return {
    id: 'p-default',
    title: '기본 공고',
    category: '인턴',
    org: '기본기관',
    openAt: null,
    deadline: '2027-01-04T10:00:00+09:00',
    summary: '요약',
    url: 'https://example.com/notice/1',
    ...overrides,
  };
}

// NOW(2027-01-01 14:00 KST) 기준으로 D-Day부터 D-10, 지난 공고, 형식 오류까지 섞은 픽스처.
function mixedPrograms() {
  return [
    program({ id: 'd3', title: 'D-3 공고', deadline: '2027-01-04T00:00:00+09:00', url: 'https://example.com/d3' }),
    program({ id: 'd1', title: 'D-1 공고', deadline: '2027-01-02T18:00:00+09:00', url: 'https://example.com/d1' }),
    program({ id: 'dday', title: 'D-Day 공고', deadline: '2027-01-01T18:00:00+09:00', url: 'https://example.com/dday' }),
    program({ id: 'd2', title: 'D-2 공고', deadline: '2027-01-03T10:00:00+09:00', url: 'https://example.com/d2' }),
    program({ id: 'd4', title: 'D-4 공고', deadline: '2027-01-05T00:00:00+09:00', url: 'https://example.com/d4' }),
    program({ id: 'd10', title: 'D-10 공고', deadline: '2027-01-11T10:00:00+09:00', url: 'https://example.com/d10' }),
    program({ id: 'past', title: '지난 공고', deadline: '2026-12-31T18:00:00+09:00', url: 'https://example.com/past' }),
    program({ id: 'closed-today', title: '오늘 오전 마감', deadline: '2027-01-01T10:00:00+09:00', url: 'https://example.com/closed' }),
    program({ id: 'bad-date', title: '날짜 오류', deadline: 'not-a-date', url: 'https://example.com/bad' }),
    program({ id: 'no-deadline', title: '마감 없음', deadline: '', url: 'https://example.com/none' }),
    null,
  ];
}

// ---------------------------------------------------------------- 단위 테스트

test('formatBadge : D-Day / D-1 / D-2 / D-3', () => {
  assert.equal(formatBadge(0), 'D-Day');
  assert.equal(formatBadge(1), 'D-1');
  assert.equal(formatBadge(2), 'D-2');
  assert.equal(formatBadge(3), 'D-3');
});

test('formatKstDateTime : KST 날짜·요일·시각 표기', () => {
  assert.equal(formatKstDateTime(new Date('2027-01-04T10:00:00+09:00')), '2027-01-04 (월) 10:00 KST');
  assert.equal(formatKstDateTime(new Date('2027-01-01T18:00:00+09:00')), '2027-01-01 (금) 18:00 KST');
  // UTC로는 1/4 23:30이지만 KST로는 1/5 08:30이다.
  assert.equal(formatKstDateTime(new Date('2027-01-04T23:30:00Z')), '2027-01-05 (화) 08:30 KST');
});

test('selectPrograms : D-Day ~ D-3만 포함, D-4 이상·지난 공고·형식 오류 제외, 마감 임박순 정렬', () => {
  const targets = selectPrograms(mixedPrograms(), NOW, 3);
  assert.deepEqual(
    targets.map((t) => t.program.id),
    ['dday', 'd1', 'd2', 'd3']
  );
  assert.deepEqual(
    targets.map((t) => t.daysLeft),
    [0, 1, 2, 3]
  );
  assert.deepEqual(
    targets.map((t) => formatBadge(t.daysLeft)),
    ['D-Day', 'D-1', 'D-2', 'D-3']
  );
  // 이미 마감 시각이 지난 공고는 같은 날이어도 빠진다.
  assert.ok(!targets.some((t) => t.program.id === 'closed-today'));
  assert.ok(!targets.some((t) => t.program.id === 'past'));
  assert.ok(!targets.some((t) => t.program.id === 'd4'));
});

test('selectPrograms : 마감이 같으면 id 순으로 정해진 순서를 유지한다', () => {
  const list = [
    program({ id: 'b-notice', deadline: '2027-01-03T18:00:00+09:00' }),
    program({ id: 'a-notice', deadline: '2027-01-03T18:00:00+09:00' }),
  ];
  const targets = selectPrograms(list, NOW, 3);
  assert.deepEqual(
    targets.map((t) => t.program.id),
    ['a-notice', 'b-notice']
  );
});

test('selectPrograms : NOTIFY_DAYS를 늘리면 D-4 이상도 포함된다', () => {
  const targets = selectPrograms(mixedPrograms(), NOW, 5);
  assert.deepEqual(
    targets.map((t) => t.program.id),
    ['dday', 'd1', 'd2', 'd3', 'd4']
  );
  const d4 = targets.find((t) => t.program.id === 'd4');
  assert.equal(d4.daysLeft, 4);
  assert.equal(formatBadge(d4.daysLeft), 'D-4');
  // 0일이면 D-Day만 남는다.
  const onlyToday = selectPrograms(mixedPrograms(), NOW, 0);
  assert.deepEqual(
    onlyToday.map((t) => t.program.id),
    ['dday']
  );
});

test('KST 날짜 경계 : UTC 자정 전후라도 Asia/Seoul 날짜 차이로 계산한다', () => {
  const deadline = new Date('2027-01-02T10:00:00+09:00'); // KST 1/2 10:00 = UTC 1/2 01:00

  // UTC 2027-01-01 15:30 = KST 2027-01-02 00:30 → 같은 KST 날짜이므로 D-Day
  const afterKstMidnight = new Date('2027-01-01T15:30:00Z');
  assert.equal(kstDayNumber(deadline) - kstDayNumber(afterKstMidnight), 0);
  const atDday = selectPrograms([program({ id: 'x', deadline: deadline.toISOString() })], afterKstMidnight, 3);
  assert.deepEqual(
    atDday.map((t) => [t.program.id, t.daysLeft, formatBadge(t.daysLeft)]),
    [['x', 0, 'D-Day']]
  );

  // UTC 2027-01-01 14:59:59 = KST 2027-01-01 23:59:59 → 1시간 전이지만 KST 날짜로는 하루 전이라 D-1
  const beforeKstMidnight = new Date('2027-01-01T14:59:59Z');
  assert.equal(kstDayNumber(deadline) - kstDayNumber(beforeKstMidnight), 1);
  const atD1 = selectPrograms([program({ id: 'x', deadline: deadline.toISOString() })], beforeKstMidnight, 3);
  assert.deepEqual(
    atD1.map((t) => [t.program.id, t.daysLeft, formatBadge(t.daysLeft)]),
    [['x', 1, 'D-1']]
  );

  // UTC 날짜가 같은 1/1끼리도 KST로는 1/2 00:30 마감이면 D-1 (UTC 날짜 차이 0이 아님)
  const nowKst2300 = new Date('2027-01-01T23:00:00+09:00'); // UTC 1/1 14:00
  const deadlineUtcSameDay = new Date('2027-01-01T15:30:00Z'); // KST 1/2 00:30
  const crossDay = selectPrograms([program({ id: 'y', deadline: deadlineUtcSameDay.toISOString() })], nowKst2300, 3);
  assert.deepEqual(
    crossDay.map((t) => [t.program.id, t.daysLeft, formatBadge(t.daysLeft)]),
    [['y', 1, 'D-1']]
  );

  // KST 자정 정각에 마감 시각이면 이미 마감으로 제외한다.
  const exact = new Date('2027-01-02T00:00:00+09:00');
  const closed = selectPrograms([program({ id: 'z', deadline: exact.toISOString() })], exact, 3);
  assert.equal(closed.length, 0);

  // KST 1/2 00:00 기준 D-3은 1/5 23:59:59까지, 1/6 00:00은 D-4로 제외한다.
  const now = new Date('2027-01-02T00:00:00+09:00');
  const edge = [
    program({ id: 'd3-edge', deadline: '2027-01-05T23:59:59+09:00' }),
    program({ id: 'd4-edge', deadline: '2027-01-06T00:00:00+09:00' }),
  ];
  const edges = selectPrograms(edge, now, 3);
  assert.deepEqual(
    edges.map((t) => [t.program.id, t.daysLeft]),
    [['d3-edge', 3]]
  );
});

test('resolveNotifyDays : NOTIFY_DAYS 조정과 잘못된 값의 기본값 3 폴백', () => {
  const warnings = [];
  const warn = (msg) => warnings.push(msg);
  assert.equal(resolveNotifyDays({}, warn), 3);
  assert.equal(resolveNotifyDays({ NOTIFY_DAYS: '' }, warn), 3);
  assert.equal(resolveNotifyDays({ NOTIFY_DAYS: '5' }, warn), 5);
  assert.equal(resolveNotifyDays({ NOTIFY_DAYS: ' 0 ' }, warn), 0);
  assert.equal(resolveNotifyDays({ NOTIFY_DAYS: '60' }, warn), 60);
  assert.equal(warnings.length, 0);

  for (const bad of ['abc', '-1', '3.5', '61', '9999', '3일', 'NaN']) {
    const before = warnings.length;
    assert.equal(resolveNotifyDays({ NOTIFY_DAYS: bad }, warn), 3, 'NOTIFY_DAYS=' + bad);
    assert.equal(warnings.length, before + 1);
  }
});

test('resolveNow : NOW_ISO 파싱, 잘못된 값이면 경고 후 현재 시각', () => {
  const warnings = [];
  const warn = (msg) => warnings.push(msg);
  assert.equal(resolveNow({ NOW_ISO }, warn).getTime(), NOW.getTime());
  // 같은 시각을 UTC로 적어도 동일하게 파싱한다. (2027-01-01T05:00:00Z = 14:00 KST)
  assert.equal(resolveNow({ NOW_ISO: '2027-01-01T05:00:00Z' }, warn).getTime(), NOW.getTime());
  assert.equal(warnings.length, 0);

  const before = Date.now();
  const fallback = resolveNow({ NOW_ISO: 'not-a-date' }, warn);
  assert.ok(fallback.getTime() >= before && fallback.getTime() <= Date.now());
  assert.equal(warnings.length, 1);

  const empty = resolveNow({}, warn);
  assert.ok(empty instanceof Date);
  assert.equal(warnings.length, 1);
});

test('buildMessages : 공고별 embed에 배지·카테고리·기관·마감(KST)·URL, 맨 아래 보드 링크', () => {
  const targets = selectPrograms(mixedPrograms(), NOW, 3);
  const messages = buildMessages(targets, NOW, 3);

  assert.equal(messages.length, 1);
  const payload = messages[0];
  assert.ok(payload.content.length <= 2000);
  assert.ok(payload.embeds.length <= 10);
  assert.deepEqual(payload.allowed_mentions, { parse: [] });

  // content 첫 줄은 기준 시각 헤더, 맨 아래 줄은 보드 라이브 링크.
  const lines = payload.content.split('\n');
  assert.equal(lines[0], '**마감 임박 공고 4건** · 2027-01-01 (금) 14:00 KST 기준 (D-3 이내)');
  assert.ok(lines[lines.length - 1].includes(BOARD_URL));
  assert.ok(lines[lines.length - 1].endsWith(BOARD_URL));

  assert.deepEqual(
    payload.embeds.map((e) => e.title),
    [
      'D-Day · D-Day 공고',
      'D-1 · D-1 공고',
      'D-2 · D-2 공고',
      'D-3 · D-3 공고',
    ]
  );
  assert.deepEqual(
    payload.embeds.map((e) => e.url),
    ['https://example.com/dday', 'https://example.com/d1', 'https://example.com/d2', 'https://example.com/d3']
  );

  const first = payload.embeds[0];
  const fields = Object.fromEntries(first.fields.map((f) => [f.name, f.value]));
  assert.deepEqual(fields, {
    구분: '인턴',
    기관: '기본기관',
    마감: '2027-01-01 (금) 18:00 KST',
  });
  assert.ok(first.fields.every((f) => f.value.length <= 1024));
  assert.ok(first.title.length <= 256);

  const third = payload.embeds[3];
  const thirdFields = Object.fromEntries(third.fields.map((f) => [f.name, f.value]));
  assert.equal(thirdFields['마감'], '2027-01-04 (월) 00:00 KST');
});

test('buildMessages : 지원사업 카테고리·긴 제목·멘션·잘못된 URL도 안전하게 다룬다', () => {
  const longTitle = '가'.repeat(400) + ' @everyone';
  const targets = selectPrograms(
    [
      program({
        id: 'long',
        title: longTitle,
        category: '지원사업',
        org: '서울특별시',
        deadline: '2027-01-02T10:00:00+09:00',
        url: 'javascript:alert(1)',
      }),
    ],
    NOW,
    3
  );
  const messages = buildMessages(targets, NOW, 3);
  const embed = messages[0].embeds[0];
  assert.ok(embed.title.length <= 256);
  assert.ok(!embed.title.includes('@everyone'));
  assert.equal(embed.url, undefined);
  const fields = Object.fromEntries(embed.fields.map((f) => [f.name, f.value]));
  assert.equal(fields['구분'], '지원사업');
  assert.ok(fields['기관'].length <= 1024);
});

test('buildMessages : embed 10개 제한으로 메시지를 나누고 초과분은 보드 링크로 안내한다', () => {
  const base = new Date('2027-01-01T00:30:00+09:00').getTime();
  const many = [];
  for (let i = 0; i < 23; i += 1) {
    many.push(
      program({
        id: 'p-' + String(i).padStart(2, '0'),
        title: '공고 ' + i,
        deadline: new Date(base + (i + 1) * 60 * 60 * 1000).toISOString(),
        url: 'https://example.com/p/' + i,
      })
    );
  }
  const now = new Date(base);
  const targets = selectPrograms(many, now, 3);
  assert.equal(targets.length, 23);

  const messages = buildMessages(targets, now, 3);
  assert.deepEqual(
    messages.map((m) => m.embeds.length),
    [10, 10, 3]
  );
  messages.forEach((m, index) => {
    assert.ok(m.embeds.length <= 10);
    assert.ok(m.content.length <= 2000);
    assert.ok(m.content.includes(' · ' + (index + 1) + '/3'));
    assert.ok(m.content.trim().split('\n').pop().endsWith(BOARD_URL));
    // 메시지 하나의 embed 합계는 6,000자 이하.
    const total = m.embeds.reduce((sum, e) => {
      return (
        sum +
        e.title.length +
        e.fields.reduce((s, f) => s + f.name.length + f.value.length, 0)
      );
    }, 0);
    assert.ok(total <= 6000);
  });

  // 최대 3개 메시지(30개 embed)를 넘으면 나머지 건수를 보드 링크로 안내한다.
  const lots = [];
  for (let i = 0; i < 35; i += 1) {
    lots.push(
      program({
        id: 'q-' + String(i).padStart(2, '0'),
        title: '대량 공고 ' + i,
        deadline: new Date(base + (i + 1) * 60 * 1000).toISOString(),
        url: 'https://example.com/q/' + i,
      })
    );
  }
  const lotTargets = selectPrograms(lots, now, 3);
  const lotMessages = buildMessages(lotTargets, now, 3);
  assert.equal(lotMessages.length, 3);
  assert.equal(lotMessages.reduce((sum, m) => sum + m.embeds.length, 0), 30);
  assert.ok(lotMessages[2].content.includes('그 외 5건은 보드에서 확인'));
  assert.ok(lotMessages[0].content.startsWith('**마감 임박 공고 35건**'));
});

test('parseRetryAfterMs : 초 단위·HTTP 날짜·상한·잘못된 값', () => {
  assert.equal(parseRetryAfterMs('2'), 2000);
  assert.equal(parseRetryAfterMs('0'), 0);
  assert.equal(parseRetryAfterMs('30'), 10000); // 최대 10초로 제한
  assert.equal(parseRetryAfterMs('-5'), null);
  assert.equal(parseRetryAfterMs('abc'), null);
  assert.equal(parseRetryAfterMs(''), null);
  assert.equal(parseRetryAfterMs(null), null);
  assert.equal(parseRetryAfterMs(undefined), null);

  const nowMs = Date.parse('2027-01-01T05:00:00Z');
  assert.equal(parseRetryAfterMs('Fri, 01 Jan 2027 05:00:03 GMT', nowMs), 3000);
  assert.equal(parseRetryAfterMs('Fri, 01 Jan 2027 04:59:00 GMT', nowMs), 0);
  assert.equal(parseRetryAfterMs('Fri, 01 Jan 2027 05:05:00 GMT', nowMs), 10000);
});

test('redactSecrets : 웹훅 URL과 토큰을 출력에 남기지 않는다', () => {
  const text = 'POST ' + FAKE_WEBHOOK + ' failed; token=' + FAKE_TOKEN;
  const out = redactSecrets(text, FAKE_WEBHOOK);
  assert.ok(!out.includes(FAKE_TOKEN));
  assert.ok(!out.includes('discord.com/api/webhooks/123456789012345678'));
  // URL 인자를 모르더라도 Discord 웹훅 형태는 가린다.
  const out2 = redactSecrets('url https://discord.com/api/webhooks/999/abcdefghijklmnop', '');
  assert.ok(!out2.includes('abcdefghijklmnop'));
});

test('sendPayload : 204 성공 시 1회 호출, POST·JSON·timeout signal 사용', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response(null, { status: 204 });
  };
  const result = await sendPayload(
    FAKE_WEBHOOK,
    { content: 'hello', embeds: [], allowed_mentions: { parse: [] } },
    { fetchImpl, sleep: async () => {}, log() {}, warn() {} }
  );
  assert.deepEqual(result, { ok: true, status: 204, attempts: 1 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, FAKE_WEBHOOK);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(calls[0].init.body), { content: 'hello', embeds: [], allowed_mentions: { parse: [] } });
});

test('sendPayload : 429는 Retry-After를 존중해 재시도하고 성공하면 ok', async () => {
  const sleeps = [];
  const warnings = [];
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) {
      return new Response(JSON.stringify({ message: 'You are being rate limited.' }), {
        status: 429,
        headers: { 'retry-after': '2' },
      });
    }
    return new Response(null, { status: 204 });
  };
  const result = await sendPayload(FAKE_WEBHOOK, { content: 'x' }, {
    fetchImpl,
    sleep: async (ms) => sleeps.push(ms),
    log() {},
    warn: (msg) => warnings.push(msg),
  });
  assert.deepEqual(result, { ok: true, status: 204, attempts: 2 });
  assert.equal(calls, 2);
  assert.deepEqual(sleeps, [2000]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /HTTP 429/);
  assert.ok(!warnings[0].includes(FAKE_TOKEN));
});

test('sendPayload : 5xx는 Retry-After가 없으면 백오프로 최대 2회 재시도 후 실패', async () => {
  const sleeps = [];
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return new Response(JSON.stringify({ message: 'Internal Server Error' }), { status: 503 });
  };
  const result = await sendPayload(FAKE_WEBHOOK, { content: 'x' }, {
    fetchImpl,
    sleep: async (ms) => sleeps.push(ms),
    log() {},
    warn() {},
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 503);
  assert.equal(result.attempts, 3);
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [1000, 2000]);
  assert.match(result.error, /HTTP 503/);
  assert.match(result.error, /최대 3회 시도 후 실패/);
  assert.ok(!result.error.includes(FAKE_TOKEN));
});

test('sendPayload : 404는 재시도하지 않고 즉시 실패하며 에러에 웹훅 URL·토큰을 남기지 않는다', async () => {
  const sleeps = [];
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return new Response(JSON.stringify({ message: 'Unknown Webhook', code: 10015 }), { status: 404 });
  };
  const result = await sendPayload(FAKE_WEBHOOK, { content: 'x' }, {
    fetchImpl,
    sleep: async (ms) => sleeps.push(ms),
    log() {},
    warn() {},
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 404);
  assert.equal(result.attempts, 1);
  assert.equal(calls, 1);
  assert.deepEqual(sleeps, []);
  assert.match(result.error, /HTTP 404/);
  assert.match(result.error, /웹훅을 찾을 수 없음/);
  assert.match(result.error, /Unknown Webhook/);
  assert.ok(!result.error.includes(FAKE_WEBHOOK));
  assert.ok(!result.error.includes(FAKE_TOKEN));
});

test('sendPayload : 400/401/403도 재시도하지 않는다', async () => {
  for (const status of [400, 401, 403]) {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return new Response(JSON.stringify({ message: 'mock error' }), { status });
    };
    const result = await sendPayload(FAKE_WEBHOOK, { content: 'x' }, {
      fetchImpl,
      sleep: async () => {},
      log() {},
      warn() {},
    });
    assert.equal(result.ok, false, 'status ' + status);
    assert.equal(result.attempts, 1);
    assert.equal(calls, 1);
    assert.match(result.error, new RegExp('HTTP ' + status));
  }
});

test('sendPayload : 시간 초과·네트워크 오류는 재시도하고 최종 실패 시 오류 메시지 반환', async () => {
  const sleeps = [];
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) {
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'TimeoutError';
      throw err;
    }
    return new Response(null, { status: 204 });
  };
  const recovered = await sendPayload(FAKE_WEBHOOK, { content: 'x' }, {
    fetchImpl,
    sleep: async (ms) => sleeps.push(ms),
    log() {},
    warn() {},
  });
  assert.deepEqual(recovered, { ok: true, status: 204, attempts: 2 });
  assert.deepEqual(sleeps, [1000]);

  let failingCalls = 0;
  const failing = async () => {
    failingCalls += 1;
    throw new TypeError('fetch failed');
  };
  const result = await sendPayload(FAKE_WEBHOOK, { content: 'x' }, {
    fetchImpl: failing,
    sleep: async () => {},
    log() {},
    warn() {},
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 0);
  assert.equal(result.attempts, 3);
  assert.equal(failingCalls, 3);
  assert.match(result.error, /네트워크 오류/);
  assert.match(result.error, /최대 3회 시도 후 실패/);
});

// ---------------------------------------------------------------- CLI 테스트

const MOCK_FETCH_SOURCE = [
  "import fs from 'node:fs';",
  '',
  'const logFile = process.env.MOCK_FETCH_LOG;',
  "const statuses = String(process.env.MOCK_FETCH_STATUSES || '204').split(',').map(function (s) { return s.trim(); });",
  'const retryAfter = process.env.MOCK_FETCH_RETRY_AFTER;',
  'let callCount = 0;',
  '',
  'globalThis.fetch = async function mockFetch(url, init) {',
  '  const index = callCount;',
  '  callCount += 1;',
  "  const rawStatus = statuses[Math.min(index, statuses.length - 1)] || '204';",
  '  const entry = {',
  '    url: String(url),',
  '    method: init && init.method,',
  "    contentType: init && init.headers ? init.headers['Content-Type'] : null,",
  '    hasSignal: Boolean(init && init.signal),',
  "    body: init && typeof init.body === 'string' ? init.body : null,",
  '  };',
  "  if (logFile) fs.appendFileSync(logFile, JSON.stringify(entry) + '\\n', 'utf8');",
  "  if (rawStatus === 'THROW') throw new TypeError('fetch failed (mock)');",
  '  const status = Number(rawStatus);',
  '  const headers = {};',
  "  if (retryAfter !== undefined && retryAfter !== '') headers['retry-after'] = retryAfter;",
  '  let body = null;',
  "  if (status === 429) body = JSON.stringify({ message: 'You are being rate limited.' });",
  "  if (status === 404) body = JSON.stringify({ message: 'Unknown Webhook', code: 10015 });",
  "  if (status >= 500) body = JSON.stringify({ message: 'Internal Server Error' });",
  '  return new Response(body, { status: status, headers: headers });',
  '};',
  '',
].join('\n');

function setup(t, programs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-discord-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dataFile = path.join(dir, 'programs.json');
  fs.writeFileSync(dataFile, JSON.stringify(programs), 'utf8');
  const mockFile = path.join(dir, 'mock-fetch.mjs');
  fs.writeFileSync(mockFile, MOCK_FETCH_SOURCE, 'utf8');
  return {
    dir,
    dataFile,
    mockFile,
    logFile: path.join(dir, 'fetch-log.jsonl'),
    summaryFile: path.join(dir, 'summary.md'),
  };
}

function readFetchCalls(logFile) {
  if (!fs.existsSync(logFile)) return [];
  return fs
    .readFileSync(logFile, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

function runCli(fx, overrides = {}) {
  const env = {
    PATH: process.env.PATH || '',
    DATA_FILE: fx.dataFile,
    NOW_ISO: NOW_ISO,
    MOCK_FETCH_LOG: fx.logFile,
    MOCK_FETCH_STATUSES: '204',
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(fx.mockFile).href, SCRIPT_PATH], {
    env,
    encoding: 'utf8',
  });
  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    output: (result.stdout || '') + (result.stderr || ''),
    fetchCalls: readFetchCalls(fx.logFile),
  };
}

// NOW(2027-01-01 14:00 KST) 기준 대상 3건(D-Day, D-1, D-3)과 제외 대상 2건.
function windowPrograms() {
  return [
    program({
      id: 'dday-today',
      title: '오늘 마감 청년인턴',
      category: '인턴',
      org: '오늘기관',
      deadline: '2027-01-01T18:00:00+09:00',
      url: 'https://example.com/dday',
    }),
    program({
      id: 'd1-intern',
      title: '내일 마감 청년인턴',
      category: '인턴',
      org: '내일기관',
      deadline: '2027-01-02T18:00:00+09:00',
      url: 'https://example.com/d1',
    }),
    program({
      id: 'd3-support',
      title: '3일 뒤 마감 지원사업',
      category: '지원사업',
      org: '지원기관',
      deadline: '2027-01-04T10:00:00+09:00',
      url: 'https://example.com/d3',
    }),
    program({
      id: 'd4-out',
      title: '4일 뒤 마감 공고',
      deadline: '2027-01-05T10:00:00+09:00',
      url: 'https://example.com/d4',
    }),
    program({
      id: 'past-out',
      title: '지난 공고',
      deadline: '2026-12-31T18:00:00+09:00',
      url: 'https://example.com/past',
    }),
  ];
}

test('CLI : DISCORD_WEBHOOK_URL이 없으면 경고만 남기고 exit 0, fetch를 호출하지 않는다', (t) => {
  const fx = setup(t, windowPrograms());
  const res = runCli(fx, { GITHUB_STEP_SUMMARY: fx.summaryFile });
  assert.equal(res.status, 0);
  assert.match(res.stderr, /경고/);
  assert.match(res.stderr, /DISCORD_WEBHOOK_URL/);
  assert.match(res.stdout, /대상 3건/);
  assert.equal(res.fetchCalls.length, 0);
  // 요약에는 생략 사유가 남는다.
  const summary = fs.readFileSync(fx.summaryFile, 'utf8');
  assert.match(summary, /생략 — DISCORD_WEBHOOK_URL 없음/);
  assert.match(summary, /대상 : 3건/);
});

test('CLI : D-3 이내 대상이 0건이면 안내 문구를 출력하고 exit 0, fetch를 호출하지 않는다', (t) => {
  const fx = setup(t, [
    program({ id: 'd4-out', title: '4일 뒤 마감', deadline: '2027-01-05T10:00:00+09:00' }),
    program({ id: 'past-out', title: '지난 공고', deadline: '2026-12-31T18:00:00+09:00' }),
  ]);
  const res = runCli(fx, { DISCORD_WEBHOOK_URL: FAKE_WEBHOOK, GITHUB_STEP_SUMMARY: fx.summaryFile });
  assert.equal(res.status, 0);
  assert.ok(res.stdout.includes('D-3 이내 마감 공고 없음 — Discord 알림 생략'));
  assert.match(res.stdout, /대상 0건/);
  assert.equal(res.fetchCalls.length, 0);
  assert.ok(!res.output.includes(FAKE_TOKEN));
  const summary = fs.readFileSync(fx.summaryFile, 'utf8');
  assert.match(summary, /대상 : 0건/);
  assert.match(summary, /생략 — D-3 이내 마감 공고 없음/);
  assert.ok(!summary.includes(FAKE_TOKEN));
});

test('CLI : DRY_RUN=true면 fetch 없이 payload 요약을 출력하고 exit 0', (t) => {
  const fx = setup(t, windowPrograms());
  const res = runCli(fx, {
    DISCORD_WEBHOOK_URL: FAKE_WEBHOOK,
    DRY_RUN: 'true',
    GITHUB_STEP_SUMMARY: fx.summaryFile,
  });
  assert.equal(res.status, 0);
  assert.equal(res.fetchCalls.length, 0);
  assert.match(res.stdout, /DRY_RUN/);
  assert.match(res.stdout, /대상 3건/);
  assert.match(res.stdout, /메시지 1\/1 · embeds 3개/);
  assert.ok(res.stdout.includes('**마감 임박 공고 3건** · 2027-01-01 (금) 14:00 KST 기준 (D-3 이내)'));
  assert.ok(res.stdout.includes('보드에서 전체 보기 : ' + BOARD_URL));
  assert.ok(res.stdout.includes('[1] D-Day · 오늘 마감 청년인턴'));
  assert.ok(res.stdout.includes('[2] D-1 · 내일 마감 청년인턴'));
  assert.ok(res.stdout.includes('[3] D-3 · 3일 뒤 마감 지원사업'));
  assert.ok(res.stdout.includes('구분 : 인턴 · 기관 : 오늘기관 · 마감 : 2027-01-01 (금) 18:00 KST'));
  assert.ok(res.stdout.includes('구분 : 지원사업 · 기관 : 지원기관 · 마감 : 2027-01-04 (월) 10:00 KST'));
  assert.ok(res.stdout.includes('링크 : https://example.com/d3'));
  assert.ok(!res.output.includes('4일 뒤 마감 공고'));
  assert.ok(!res.output.includes(FAKE_TOKEN));
  assert.ok(!res.output.includes(FAKE_WEBHOOK));
  const summary = fs.readFileSync(fx.summaryFile, 'utf8');
  assert.match(summary, /DRY_RUN/);
  assert.match(summary, /대상 : 3건/);
});

test('CLI : Mock fetch 204 정상 전송 — 1회 호출, payload 내용, 요약 기록, exit 0', (t) => {
  const fx = setup(t, windowPrograms());
  const res = runCli(fx, {
    DISCORD_WEBHOOK_URL: FAKE_WEBHOOK,
    GITHUB_STEP_SUMMARY: fx.summaryFile,
  });
  assert.equal(res.status, 0);
  assert.equal(res.fetchCalls.length, 1);
  assert.match(res.stdout, /전송 완료 — 대상 3건 · 메시지 1건 · HTTP 204/);

  const call = res.fetchCalls[0];
  assert.equal(call.url, FAKE_WEBHOOK);
  assert.equal(call.method, 'POST');
  assert.equal(call.contentType, 'application/json');
  assert.equal(call.hasSignal, true);

  const payload = JSON.parse(call.body);
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
  assert.ok(payload.content.startsWith('**마감 임박 공고 3건**'));
  assert.ok(payload.content.split('\n').pop().endsWith(BOARD_URL));
  assert.deepEqual(
    payload.embeds.map((e) => e.title),
    ['D-Day · 오늘 마감 청년인턴', 'D-1 · 내일 마감 청년인턴', 'D-3 · 3일 뒤 마감 지원사업']
  );
  assert.deepEqual(
    payload.embeds.map((e) => e.url),
    ['https://example.com/dday', 'https://example.com/d1', 'https://example.com/d3']
  );
  const fields = Object.fromEntries(payload.embeds[2].fields.map((f) => [f.name, f.value]));
  assert.deepEqual(fields, {
    구분: '지원사업',
    기관: '지원기관',
    마감: '2027-01-04 (월) 10:00 KST',
  });

  // 비밀값(웹훅 URL·토큰)은 출력과 요약에 남지 않는다.
  assert.ok(!res.output.includes(FAKE_TOKEN));
  assert.ok(!res.output.includes(FAKE_WEBHOOK));
  const summary = fs.readFileSync(fx.summaryFile, 'utf8');
  assert.match(summary, /## Discord 마감 D-3 알림/);
  assert.match(summary, /- 기준 시각 : 2027-01-01 \(금\) 14:00 KST/);
  assert.match(summary, /- 대상 : 3건 \(D-3 이내\)/);
  assert.match(summary, /- 결과 : 성공 — 메시지 1건 전송 · HTTP 204/);
  assert.match(summary, /- D-Day · \[인턴\] 오늘 마감 청년인턴 — 오늘기관 · 2027-01-01 \(금\) 18:00 KST/);
  assert.match(summary, /- D-3 · \[지원사업\] 3일 뒤 마감 지원사업 — 지원기관 · 2027-01-04 \(월\) 10:00 KST/);
  assert.ok(!summary.includes(FAKE_TOKEN));
  assert.ok(!summary.includes(FAKE_WEBHOOK));
});

test('CLI : Mock fetch 429 재시도 후 204 성공 — 2회 호출, exit 0', (t) => {
  const fx = setup(t, windowPrograms());
  const res = runCli(fx, {
    DISCORD_WEBHOOK_URL: FAKE_WEBHOOK,
    MOCK_FETCH_STATUSES: '429,204',
    MOCK_FETCH_RETRY_AFTER: '0',
  });
  assert.equal(res.status, 0);
  assert.equal(res.fetchCalls.length, 2);
  assert.match(res.stderr, /HTTP 429/);
  assert.match(res.stderr, /재시도 대기/);
  assert.match(res.stdout, /전송 완료 — 대상 3건 · 메시지 1건 · HTTP 204/);
  assert.equal(JSON.parse(res.fetchCalls[0].body).content, JSON.parse(res.fetchCalls[1].body).content);
  assert.ok(!res.output.includes(FAKE_TOKEN));
});

test('CLI : Mock fetch 404는 재시도 없이 실패(exit 1), 요약에 실패 기록, 비밀값 미노출', (t) => {
  const fx = setup(t, windowPrograms());
  const res = runCli(fx, {
    DISCORD_WEBHOOK_URL: FAKE_WEBHOOK,
    MOCK_FETCH_STATUSES: '404',
    GITHUB_STEP_SUMMARY: fx.summaryFile,
  });
  assert.equal(res.status, 1);
  assert.equal(res.fetchCalls.length, 1);
  assert.match(res.stderr, /실패 — Discord 알림 전송 실패 \(1\/1번째 메시지\)/);
  assert.match(res.stderr, /HTTP 404/);
  assert.match(res.stderr, /웹훅을 찾을 수 없음/);
  assert.match(res.stderr, /시도 1회/);
  assert.ok(!res.output.includes(FAKE_TOKEN));
  assert.ok(!res.output.includes(FAKE_WEBHOOK));
  const summary = fs.readFileSync(fx.summaryFile, 'utf8');
  assert.match(summary, /- 결과 : 실패 — HTTP 404/);
  assert.match(summary, /시도 1회/);
  assert.ok(!summary.includes(FAKE_TOKEN));
  assert.ok(!summary.includes(FAKE_WEBHOOK));
});

test('CLI : Mock fetch 5xx가 계속되면 3회 시도 후 exit 1', (t) => {
  const fx = setup(t, windowPrograms());
  const res = runCli(fx, {
    DISCORD_WEBHOOK_URL: FAKE_WEBHOOK,
    MOCK_FETCH_STATUSES: '500,500,500',
    MOCK_FETCH_RETRY_AFTER: '0',
  });
  assert.equal(res.status, 1);
  assert.equal(res.fetchCalls.length, 3);
  assert.match(res.stderr, /HTTP 500/);
  assert.match(res.stderr, /최대 3회 시도 후 실패/);
  assert.ok(!res.output.includes(FAKE_TOKEN));
});

test('CLI : NOTIFY_DAYS=5면 D-4 공고도 DRY_RUN payload에 포함된다', (t) => {
  const fx = setup(t, [
    program({ id: 'd4', title: '4일 뒤 마감 공고', deadline: '2027-01-05T10:00:00+09:00', url: 'https://example.com/d4' }),
  ]);
  const res = runCli(fx, { NOTIFY_DAYS: '5', DRY_RUN: 'true' });
  assert.equal(res.status, 0);
  assert.equal(res.fetchCalls.length, 0);
  assert.match(res.stdout, /D-5 이내 · 대상 1건/);
  assert.ok(res.stdout.includes('[1] D-4 · 4일 뒤 마감 공고'));
  assert.ok(res.stdout.includes('(D-5 이내)'));
});

test('CLI : NOTIFY_DAYS가 잘못되면 경고 후 기본 3일로 동작한다', (t) => {
  const fx = setup(t, [
    program({ id: 'd4', title: '4일 뒤 마감 공고', deadline: '2027-01-05T10:00:00+09:00' }),
  ]);
  const res = runCli(fx, { NOTIFY_DAYS: 'abc', DISCORD_WEBHOOK_URL: FAKE_WEBHOOK });
  assert.equal(res.status, 0);
  assert.equal(res.fetchCalls.length, 0);
  assert.match(res.stderr, /NOTIFY_DAYS 값이 올바르지 않아 기본값 3/);
  assert.ok(res.stdout.includes('D-3 이내 마감 공고 없음 — Discord 알림 생략'));
});
